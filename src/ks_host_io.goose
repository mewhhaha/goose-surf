// Pure-Goose Linux POSIX I/O, CDP WebSocket server, engine factory manager,
// body/expression cache, and transport() bridge for ks-serve.
// Replaces src/native/host.c with zero C code.
import ks_linux;
import ks_sha;
import ks_http1;
import ks_tls;
import ks_intl;
import os;
import std;
import binary;
import json;
import ks_json_parse;
import slice_pool;
import slice_pool_internal;

// Epoll tag kinds stored in upper 32 bits of epoll_event.data.
const EP_SERVER: i64 = 1;
const EP_CLIENT: i64 = 2;
const EP_PAGE: i64 = 3;
const EP_HTTP1: i64 = 4;
const EP_WS: i64 = 5;
const EP_PIPE_OUT: i64 = 6;
const EP_CRYPTO: i64 = 7;
const PIPE_IN: i64 = 3;
const PIPE_OUT: i64 = 4;

const MAX_WS_PAYLOAD: i64 = 67108864; // 64 MiB
const BODY_CACHE_SLOTS: i64 = 8192;
const BODY_CACHE_HASH_SIZE: i64 = 16384;
const BODY_CACHE_MAX_BYTES: i64 = 134217728; // 128 MiB
const BODY_CACHE_MAX_ITEM: i64 = 12582912;   // 12 MiB
const EXPR_CACHE_SLOTS: i64 = 16;

// A data stack that overflows ends the process, and with it every tab and
// client. These limits keep what pages and clients send well below the 4 GiB
// that build.sh reserves for each stack, and name the one that goes instead.
const POOL_MAX: i64 = 2147483648;        // host_pool: slice_pool takes no more than 2 GiB
const EVENTS_HIGH: i64 = 33554432;       // read no more sockets with this much queued
const BACKLOG_HIGH: i64 = 67108864;      // a page waits while its client is this far behind
const LARGE_MIN: i64 = 16777216;         // messages from here on come in one at a time
const MESSAGE_WEIGHT_MAX: i64 = 1073741824; // what one parsed message may take in the VM
const HEAVY_MIN: i64 = 67108864;         // too little to blame anyone for a full heap

// Reusable coalescing byte pool for dynamic client/page/cache buffers.
struct PoolBuf { off: i64 = -1, len: i64 = 0, cap: i64 = 0 }

var host_pool = slice_pool<u8> {};

fn pbuf_free(b: PoolBuf&) {
    if b.off >= 0 && b.cap > 0 {
        ks_linux::discard(host_pool.items[b.off..b.off + b.cap]);
        free_slice(host_pool, host_pool.items[b.off..b.off + b.cap]);
    }
    b.off = -1;
    b.len = 0;
    b.cap = 0;
}

fn pbuf_next_cap(b: PoolBuf, extra: i64) -> i64 {
    let need = b.len + extra;
    if b.off >= 0 && need <= b.cap { return b.cap; }
    var nc = if b.cap > 0 { b.cap * 2 } else { 256 };
    while nc < need { nc = nc * 2; }
    // A page's line stops at the limit, so don't double past it.
    let top = max_page_bytes + 65537;
    return if nc > top && need <= top { top } else { nc };
}

// Growing b in place or at the end stays within the pool's stack.
fn pbuf_grows(b: PoolBuf, nc: i64) -> bool {
    let len = host_pool.items.len;
    return len + nc <= POOL_MAX || b.off >= 0 && b.off + b.cap == len && b.off + nc <= POOL_MAX;
}

// Can `extra` more bytes go into b without the pool outgrowing its stack? Ask
// before adding what a page or a client sent.
fn pbuf_fits(b: PoolBuf, extra: i64) -> bool {
    let nc = pbuf_next_cap(b, extra);
    if nc == b.cap || pbuf_grows(b, nc) { return true; }
    let len = host_pool.items.len;
    // Only a free run can hold it now. Take the one that it would get, and
    // give it back.
    let at = slice_pool_detail::place(host_pool.nodes, host_pool.tree, len, nc);
    let had = min(nc, len - at);
    if had > 0 { slice_pool_detail::release_run(host_pool.nodes, host_pool.tree, at, had); }
    return at + nc <= POOL_MAX;
}

fn pbuf_reserve(b: PoolBuf&, extra: i64) {
    if extra <= 0 { return; }
    let nc = pbuf_next_cap(b, extra);
    if nc == b.cap { return; }
    if b.off < 0 {
        let s = alloc_slice(host_pool, nc);
        b.off = host_pool.items.range_index(s, "pbuf_alloc");
        b.cap = nc;
    } else if !pbuf_grows(b, nc) {
        // realloc_slice would extend the last run in place, past the end.
        var moved = PoolBuf {};
        let s = alloc_slice(host_pool, nc);
        moved.off = host_pool.items.range_index(s, "pbuf_move");
        moved.cap = nc;
        moved.len = b.len;
        host_pool.items[moved.off..moved.off + b.len].copy_from(host_pool.items[b.off..b.off + b.len]);
        pbuf_free(b);
        b = moved;
    } else {
        let old = b.off;
        let s = realloc_slice(host_pool, host_pool.items[old..old + b.cap], nc);
        b.off = host_pool.items.range_index(s, "pbuf_realloc");
        // The new place can begin before the old one and reach into it.
        let from = if b.off <= old { max(old, b.off + nc) } else { old };
        if from < old + b.cap { ks_linux::discard(host_pool.items[from..old + b.cap]); }
        b.cap = nc;
    }
}

fn pbuf_append(b: PoolBuf&, src: const u8[:]) {
    if src.len <= 0 { return; }
    pbuf_reserve(b, src.len);
    host_pool.items[b.off + b.len..b.off + b.len + src.len].copy_from(src);
    b.len += src.len;
}

fn pbuf_push(b: PoolBuf&, c: u8) {
    pbuf_reserve(b, 1);
    host_pool.items[b.off + b.len] = c;
    b.len += 1;
}

fn pbuf_consume(b: PoolBuf&, n: i64) {
    if n <= 0 { return; }
    if n >= b.len {
        if b.cap > 262144 { pbuf_free(b); }
        else { b.len = 0; }
        return;
    }
    let rem = b.len - n;
    host_pool.items[b.off..b.off + rem].move_from(host_pool.items[b.off + n..b.off + n + rem]);
    b.len = rem;
}

// ------------------------------------------------------------ Event queue
struct HostEvent {
    kind: i64 = 0,
    id: i64 = 0,
    off: i64 = 0,
    len: i64 = 0,
}

var ev_queue: HostEvent[>..] = [];
var ev_bytes: u8[>..] = [];
var ev_head: i64 = 0;

var cur_ev_id: i64 = 0;
var cur_ev_kind: i64 = 0;
var ev_taken: i64 = 0; // bytes of events since the last full collection
var heap_kept: i64 = 0; // what a collection left once all was quiet, until a page ends
var cur_payload: u8[>..] = [];
var raw_payload: u8[>..] = []; // the bytes behind the line of an event 21, until it is done

fn post_event(kind: i64, id: i64, data: const u8[:]) {
    let off = ev_bytes.len;
    if data.len > 0 { ev_bytes.append(data); }
    ev_queue.push(HostEvent { kind: kind, id: id, off: off, len: data.len });
}

fn clear_payload() {
    ks_linux::discard(cur_payload[..]);
    cur_payload.clear();
}

fn set_current_bytes(data: const u8[:]) {
    clear_payload();
    if data.len > 0 { cur_payload.append(data); }
}

fn pop_host_event() -> i64 {
    if ev_head >= ev_queue.len { return 0; }
    let e = ev_queue[ev_head];
    ev_head += 1;
    cur_ev_id = e.id;
    cur_ev_kind = e.kind;
    if e.kind == 8 || e.kind == 16 { reply_taken(find_page_idx(e.id)); }
    ev_taken += e.len;
    clear_payload();
    let data = ev_bytes[e.off..e.off + e.len];
    if e.kind == 21 || e.kind == 22 { // a line, and the bytes behind it
        let nl = position(data, '\n');
        raw_payload.clear();
        raw_payload.append(data[nl + 1..]);
        cur_payload.append(data[..nl]);
    } else if e.len > 0 { cur_payload.append(data); }
    if ev_head >= ev_queue.len {
        ev_queue.clear();
        ks_linux::discard(ev_bytes[..]);
        ev_bytes.clear();
        ev_head = 0;
    }
    return e.kind;
}

fn monotonic_ms() -> i64 { return ks_linux::monotonic_ms(); }
fn event_id() -> i64 { return cur_ev_id; }
fn payload_size() -> i64 { return cur_payload.len; }

// Roughly what parsed JSON takes beside its text. A few MB of brackets become
// GBs of objects.
fn json_weight(s: const u8[:]) -> i64 {
    var weight = s.len * 2;
    var quoted = false;
    var i: i64 = 0;
    while i < s.len {
        let c = s[i];
        i += 1;
        if quoted {
            if c == '\\' { i += 1; }
            else if c == '"' { quoted = false; }
        } else if c == '"' { quoted = true; weight += 32; }
        else if c == '{' || c == '[' { weight += 128; }
        else if c == ',' { weight += 17; }
    }
    return weight;
}
fn too_heavy(s: const u8[:]) -> bool { return s.len >= 1048576 && json_weight(s) > MESSAGE_WEIGHT_MAX; }

fn copy_payload(dst: u8[:]) {
    if dst.len > 0 && dst.len == cur_payload.len {
        dst.copy_from(cur_payload[..]);
    }
}

fn copy_payload_u16(dst: u16[:]) {
    if dst.len > 0 && dst.len == cur_payload.len {
        for b, i in cur_payload[..] { dst[i] = b as u16; }
    }
}

// ------------------------------------------------------------ JSON & UTF-8 helpers
fn append_json_escaped(out: u8[>..]&, s: const u8[:]) {
    out.push('"');
    let hex: const u8[:] = "0123456789abcdef";
    var i: i64 = 0;
    let n = s.len;
    while i < n {
        let run = i;
        while i < n {
            let c = s[i];
            if c < 0x20 || c == '"' || c == '\\' { break; }
            i += 1;
        }
        if i > run { out.append(s[run..i]); }
        if i >= n { break; }
        let c = s[i];
        i += 1;
        if c == '\n' { out.append("\\n"); }
        else if c == '"' { out.append("\\\""); }
        else if c == '\\' { out.append("\\\\"); }
        else if c == '\r' { out.append("\\r"); }
        else if c == '\t' { out.append("\\t"); }
        else if c == 8 { out.append("\\b"); }
        else if c == 12 { out.append("\\f"); }
        else {
            out.append("\\u00");
            out.push(hex[(c >> 4) as i64]);
            out.push(hex[(c & 15) as i64]);
        }
    }
    out.push('"');
}

fn utf8_valid_strict(s: const u8[:]) -> bool {
    var i: i64 = 0;
    let n = s.len;
    while i < n {
        let c = s[i] as i64;
        if c < 0x80 { i += 1; continue; }
        if c >= 0xC2 && c <= 0xDF {
            if i + 1 >= n || (s[i + 1] & 0xC0) != 0x80 { return false; }
            i += 2;
        } else if c >= 0xE0 && c <= 0xEF {
            if i + 2 >= n || (s[i + 1] & 0xC0) != 0x80 || (s[i + 2] & 0xC0) != 0x80 { return false; }
            if c == 0xE0 && s[i + 1] < 0xA0 { return false; }
            if c == 0xED && s[i + 1] >= 0xA0 { return false; }
            i += 3;
        } else if c >= 0xF0 && c <= 0xF4 {
            if i + 3 >= n || (s[i + 1] & 0xC0) != 0x80 || (s[i + 2] & 0xC0) != 0x80 || (s[i + 3] & 0xC0) != 0x80 { return false; }
            if c == 0xF0 && s[i + 1] < 0x90 { return false; }
            if c == 0xF4 && s[i + 1] >= 0x90 { return false; }
            i += 4;
        } else {
            return false;
        }
    }
    return true;
}

fn utf8_has_surrogate(s: const u8[:]) -> bool {
    var i: i64 = 0;
    while i + 2 < s.len {
        if s[i] == 0xED && (s[i + 1] & 0xE0) == 0xA0 { return true; }
        i += 1;
    }
    return false;
}

fn plain_text_ok(s: const u8[:]) -> bool {
    for b in s {
        if b < 32 || b == '"' || b == '\\' { return false; }
    }
    return utf8_valid_strict(s);
}

fn find_newline(s: const u8[:]) -> i64 {
    var at: i64 = 0;
    while at + 8 <= s.len {
        let x = binary::u64le(s, at) ^ 0x0A0A0A0A0A0A0A0A;
        // The high bit stays clear only in a byte that is zero.
        let other = ((x & 0x7F7F7F7F7F7F7F7F) + 0x7F7F7F7F7F7F7F7F) | x;
        if (other & 0x8080808080808080) != 0x8080808080808080 { break; }
        at += 8;
    }
    let rest = position(s[at..], '\n');
    return if rest < 0 { -1 } else { at + rest };
}

fn bytes_contains(hay: const u8[:], needle: const u8[:]) -> bool {
    if needle.len == 0 { return true; }
    if hay.len < needle.len { return false; }
    let first = needle[0];
    let lim = hay.len - needle.len + 1;
    var i: i64 = 0;
    while i < lim {
        if hay[i] == first && hay[i..i + needle.len] == needle { return true; }
        i += 1;
    }
    return false;
}

var b64_lut_ready: bool = false;
var b64_lut: u8[256] = [1; 256];

fn b64_lut_init() {
    for c in 'A'..'Z' + 1 { b64_lut[c] = 0; }
    for c in 'a'..'z' + 1 { b64_lut[c] = 0; }
    for c in '0'..'9' + 1 { b64_lut[c] = 0; }
    b64_lut['+'] = 0;
    b64_lut['/'] = 0;
    b64_lut['='] = 0;
    b64_lut_ready = true;
}

fn b64_valid_fast(s: const u8[:]) -> bool {
    if !b64_lut_ready { b64_lut_init(); }
    var bad: u8 = 0;
    var i: i64 = 0;
    let n = s.len;
    while i + 8 <= n {
        bad |= b64_lut[s[i]] | b64_lut[s[i + 1]] | b64_lut[s[i + 2]] | b64_lut[s[i + 3]] |
               b64_lut[s[i + 4]] | b64_lut[s[i + 5]] | b64_lut[s[i + 6]] | b64_lut[s[i + 7]];
        if bad != 0 { return false; }
        i += 8;
    }
    while i < n {
        if b64_lut[s[i]] != 0 { return false; }
        i += 1;
    }
    return true;
}

// ------------------------------------------------------------ Epoll table
var epoll_fd: i64 = -1;
var ep_mask: i64[>..] = [];
var ep_kind: i64[>..] = [];

fn ep_ensure(fd: i64) {
    if fd < ep_mask.len { return; }
    let need = max(fd + 1, if ep_mask.len > 0 { ep_mask.len * 2 } else { 256 });
    ep_mask.resize(need, 0);
    ep_kind.resize(need, 0);
}

fn ep_set(fd: i64, kind: i64, events: i64) {
    if epoll_fd < 0 || fd < 0 { return; }
    ep_ensure(fd);
    let old_m = ep_mask[fd];
    if events == 0 {
        if old_m != 0 {
            let _ = ks_linux::epoll_ctl(epoll_fd, ks_linux::EPOLL_CTL_DEL, fd, 0, 0);
            ep_mask[fd] = 0;
            ep_kind[fd] = 0;
        }
        return;
    }
    ep_kind[fd] = kind;
    if old_m == events { return; }
    let op = if old_m != 0 { ks_linux::EPOLL_CTL_MOD } else { ks_linux::EPOLL_CTL_ADD };
    let data = (kind << 32) | fd;
    let rc = ks_linux::epoll_ctl(epoll_fd, op, fd, events, data);
    if rc < 0 {
        if op == ks_linux::EPOLL_CTL_MOD && rc == ks_linux::ENOENT {
            let _ = ks_linux::epoll_ctl(epoll_fd, ks_linux::EPOLL_CTL_ADD, fd, events, data);
        } else if op == ks_linux::EPOLL_CTL_ADD && rc == ks_linux::EEXIST {
            let _ = ks_linux::epoll_ctl(epoll_fd, ks_linux::EPOLL_CTL_MOD, fd, events, data);
        }
    }
    ep_mask[fd] = events;
}

// ------------------------------------------------------------ Global host config
var raw_opts_buf: u8[>..] = [];
var raw_opts_off: i64[>..] = [];
var raw_opts_len: i64[>..] = [];
var pipe_mode_enabled: bool = false;
var pipe_startup_page: bool = false;
var pipe_mode_ended: bool = false;
var listen_port: i64 = 8787;
var host_program: u8[>..] = [];
var host_assets: u8[>..] = [];
var host_socket_path: u8[>..] = [];
var host_inited_paths: bool = false;
var max_engines: i64 = 128;
var max_page_bytes: i64 = 134217728;
var host_serial: i64 = 0;
var server_fd: i64 = -1;
var factory_pid: i64 = -1;
var factory_stdin: i64 = -1;
var factory_stdout: i64 = -1;
var watch_factory_rss: bool = false;
var last_h1_tick: i64 = 0;

fn ensure_default_paths() {
    if host_inited_paths { return; }
    host_inited_paths = true;
    if host_program.len == 0 { host_program.append("out/ks-engine"); }
    if host_assets.len == 0 { host_assets.append("out/assets"); }
}

// ------------------------------------------------------------ Body & Expr caches
struct CachedBody {
    id: i64 = 0,
    buf: PoolBuf = PoolBuf {},
    raw_hash: u64 = 0,
    raw_len: i64 = 0,
    refs: i64 = 0,
    mode: i64 = 0, // see body_cache_put_inner
    gen: i64 = 0,
}

var body_cache: CachedBody[8192] = [CachedBody {}; 8192];
var body_hash_tab: i32[16384] = [-1; 16384];
var body_free_slots: i32[8192] = [0; 8192];
var body_free_top: i64 = 0;
var body_cache_hi: i64 = 0;
var body_cache_cursor: i64 = 0;
var body_hash_ready: bool = false;
var body_hash_used: i64 = 0;
var body_cache_evict: i64 = 0;
var body_cache_bytes: i64 = 0;

struct ExprSlot {
    id: i64 = 0,
    buf: PoolBuf = PoolBuf {},
    raw: PoolBuf = PoolBuf {},
    hash: u64 = 0,
}

var expr_cache: ExprSlot[16] = [ExprSlot {}; 16];
var expr_cache_ring: i64 = 0;
var expr_cache_seq: i64 = 1;

fn body_free_push(slot: i64) {
    if body_free_top < BODY_CACHE_SLOTS {
        body_free_slots[body_free_top] = slot as! i32;
        body_free_top += 1;
    }
}

fn body_hash_rebuild() {
    for i in BODY_CACHE_HASH_SIZE { body_hash_tab[i] = -1; }
    body_hash_used = 0;
    body_hash_ready = true;
    for s in body_cache_hi {
        if body_cache[s].buf.off < 0 { continue; }
        let rh = body_cache[s].raw_hash;
        var h = ((rh ^ (rh >> 32)) as! i64) & (BODY_CACHE_HASH_SIZE - 1);
        while body_hash_tab[h] >= 0 { h = (h + 1) & (BODY_CACHE_HASH_SIZE - 1); }
        body_hash_tab[h] = s as! i32;
        body_hash_used += 1;
    }
}

fn body_hash_remove_slot(slot: i64) {
    if !body_hash_ready || body_cache[slot].buf.off < 0 { return; }
    let rh = body_cache[slot].raw_hash;
    var h = ((rh ^ (rh >> 32)) as! i64) & (BODY_CACHE_HASH_SIZE - 1);
    for _ in BODY_CACHE_HASH_SIZE {
        let v = body_hash_tab[h] as i64;
        if v == -1 { return; }
        if v == slot { body_hash_tab[h] = -2; return; }
        h = (h + 1) & (BODY_CACHE_HASH_SIZE - 1);
    }
}

fn pbuf_free_large(b: PoolBuf&) {
    if b.off >= 0 && b.cap > 0 {
        if b.cap >= 1048576 { let _ = ks_linux::ksl_discard(host_pool.items[b.off..b.off + b.cap]); }
        free_slice(host_pool, host_pool.items[b.off..b.off + b.cap]);
    }
    b.off = -1;
    b.len = 0;
    b.cap = 0;
}

fn body_cache_evict_raw(slot: i64) {
    if body_cache[slot].buf.off < 0 { return; }
    body_hash_remove_slot(slot);
    body_cache_bytes -= body_cache[slot].buf.len;
    pbuf_free_large(body_cache[slot].buf);
    body_cache[slot].id = 0;
    body_cache[slot].refs = 0;
}

fn body_cache_evict_slot(slot: i64) {
    if body_cache[slot].buf.off < 0 { return; }
    body_cache_evict_raw(slot);
    body_free_push(slot);
}

fn body_cache_clear_unpinned() {
    body_free_top = 0;
    for i in body_cache_hi {
        if body_cache[i].buf.off >= 0 && body_cache[i].refs == 0 {
            body_cache_bytes -= body_cache[i].buf.len;
            pbuf_free_large(body_cache[i].buf);
            body_cache[i].id = 0;
            body_cache[i].refs = 0;
        }
        if body_cache[i].buf.off < 0 {
            body_free_push(i);
        }
    }
    body_hash_rebuild();
    body_cache_evict = 0;
    body_cache_cursor = 0;
}

fn release_idle_pool() {
    if host_pool.items.len == 0 {
        host_pool.items.push(0);
        let _ = ks_linux::ksl_release_u8(host_pool.items[0..], 2147483648 - 16777216);
        host_pool.items.pop();
    } else {
        let room = 2147483648 - 16777216 - host_pool.items.len;
        if room > 4096 {
            let _ = ks_linux::ksl_release_u8(host_pool.items[host_pool.items.len - 1..], room);
        }
    }
}

fn body_cache_clear_all() {
    for i in body_cache_hi {
        if body_cache[i].buf.off >= 0 { pbuf_free_large(body_cache[i].buf); }
        body_cache[i].id = 0;
        body_cache[i].refs = 0;
    }
    for i in BODY_CACHE_HASH_SIZE { body_hash_tab[i] = -1; }
    body_hash_ready = true;
    body_hash_used = 0;
    body_cache_bytes = 0;
    body_cache_evict = 0;
    body_cache_cursor = 0;
    body_free_top = 0;
    body_cache_hi = 0;
    release_idle_pool();
}

fn body_raw_hash(s: const u8[:], cmode: i64) -> u64 {
    var h: u64 = 14695981039346656037 ^ ((s.len as! u64) << 1) ^ (cmode as! u64);
    var i: i64 = 0;
    while i + 8 <= s.len {
        let w = binary::u64le(s, i);
        h = (h ^ w) * 0x9E3779B185EBCA87;
        h ^= h >> 31;
        i += 8;
    }
    while i < s.len {
        h = (h ^ (s[i] as u64)) * 1099511628211;
        i += 1;
    }
    h ^= h >> 33;
    h *= 0xFF51AFD7ED558CCD;
    h ^= h >> 33;
    return h;
}

fn json_matches_raw(json_s: const u8[:], s: const u8[:]) -> bool {
    let jlen = json_s.len;
    if jlen < 2 || json_s[0] != '"' || json_s[jlen - 1] != '"' { return false; }
    if jlen == s.len + 2 { return json_s[1..jlen - 1] == s; }
    var tmp: u8[>..] = [];
    append_json_escaped(tmp, s);
    return tmp[..] == json_s;
}

fn body_cache_slot(id: i64) -> i64 {
    if id <= 0 || (id & 0x80000000) != 0 { return -1; }
    let slot = id & (BODY_CACHE_SLOTS - 1);
    if body_cache[slot].id == id && body_cache[slot].buf.off >= 0 { return slot; }
    return -1;
}

fn expr_cache_slot(id: i64) -> i64 {
    if (id & 0x80000000) == 0 { return -1; }
    for i in EXPR_CACHE_SLOTS {
        if expr_cache[i].id == id && expr_cache[i].buf.off >= 0 { return i; }
    }
    return -1;
}

fn hex4_digit(b: u8) -> i64 {
    if b >= '0' && b <= '9' { return (b - '0') as i64; }
    if b >= 'a' && b <= 'f' { return 10 + ((b - 'a') as i64); }
    if b >= 'A' && b <= 'F' { return 10 + ((b - 'A') as i64); }
    return -1;
}

fn decode_hex4(s: const u8[:], pos: i64) -> i64 {
    if pos + 4 > s.len { return -1; }
    let a = hex4_digit(s[pos]);
    let b = hex4_digit(s[pos + 1]);
    let c = hex4_digit(s[pos + 2]);
    let d = hex4_digit(s[pos + 3]);
    if a < 0 || b < 0 || c < 0 || d < 0 { return -1; }
    return (a << 12) | (b << 8) | (c << 4) | d;
}

fn push_utf8_scalar(out: u8[>..]&, cp: i64) {
    if cp < 0x80 {
        out.push(cp as! u8);
    } else if cp < 0x800 {
        out.append([(0xC0 | (cp >> 6)) as! u8, (0x80 | (cp & 0x3F)) as! u8]);
    } else if cp < 0x10000 {
        out.append([(0xE0 | (cp >> 12)) as! u8, (0x80 | ((cp >> 6) & 0x3F)) as! u8, (0x80 | (cp & 0x3F)) as! u8]);
    } else {
        out.append([(0xF0 | (cp >> 18)) as! u8, (0x80 | ((cp >> 12) & 0x3F)) as! u8, (0x80 | ((cp >> 6) & 0x3F)) as! u8, (0x80 | (cp & 0x3F)) as! u8]);
    }
}

fn decode_json_str_utf8(json_str: const u8[:], out: u8[>..]&) -> bool {
    let n = json_str.len;
    if n < 2 || json_str[0] != '"' || json_str[n - 1] != '"' { return false; }
    out.clear();
    var i: i64 = 1;
    let end = n - 1;
    while i < end {
        let start = i;
        while i < end {
            let b = json_str[i];
            if b == '\\' || b == '"' || b < 0x20 { break; }
            i += 1;
        }
        if i > start { out.append(json_str[start..i]); }
        if i >= end { break; }
        let b = json_str[i];
        if b != '\\' { return false; }
        i += 1;
        if i >= end { return false; }
        let esc = json_str[i];
        i += 1;
        if esc == '"' { out.push('"'); }
        else if esc == '\\' { out.push('\\'); }
        else if esc == '/' { out.push('/'); }
        else if esc == 'b' { out.push(8); }
        else if esc == 'f' { out.push(12); }
        else if esc == 'n' { out.push(10); }
        else if esc == 'r' { out.push(13); }
        else if esc == 't' { out.push(9); }
        else if esc == 'u' {
            let u = decode_hex4(json_str, i);
            if u < 0 { return false; }
            i += 4;
            if u >= 0xD800 && u <= 0xDBFF {
                if i + 6 > end || json_str[i] != '\\' || json_str[i + 1] != 'u' { return false; }
                let lo = decode_hex4(json_str, i + 2);
                if lo < 0xDC00 || lo > 0xDFFF { return false; }
                i += 6;
                push_utf8_scalar(out, 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00));
            } else if u >= 0xDC00 && u <= 0xDFFF {
                return false;
            } else {
                push_utf8_scalar(out, u);
            }
        } else {
            return false;
        }
    }
    return true;
}

fn expr_cache_put_raw(json_str: const u8[:]) -> i64 {
    let n = json_str.len;
    if n < 2 || n > BODY_CACHE_MAX_ITEM * 2 { return 0; }
    var h: u64 = 14695981039346656037;
    for b in json_str { h = (h ^ (b as u64)) * 1099511628211; }
    for i in EXPR_CACHE_SLOTS {
        let b = expr_cache[i].buf;
        if b.off >= 0 && expr_cache[i].hash == h && b.len == n &&
           host_pool.items[b.off..b.off + b.len] == json_str {
            return expr_cache[i].id;
        }
    }
    let slot = expr_cache_ring & (EXPR_CACHE_SLOTS - 1);
    expr_cache_ring += 1;
    pbuf_free(expr_cache[slot].buf);
    pbuf_free(expr_cache[slot].raw);
    if !pbuf_fits(expr_cache[slot].buf, json_str.len) { return 0; }
    pbuf_append(expr_cache[slot].buf, json_str);
    var decoded: u8[>..] = [];
    if decode_json_str_utf8(json_str, decoded) && decoded.len > 0 && pbuf_fits(expr_cache[slot].raw, decoded.len) {
        pbuf_append(expr_cache[slot].raw, decoded[..]);
    }
    var seq = expr_cache_seq & 0x7FFFFFFF;
    expr_cache_seq += 1;
    if seq == 0 { seq = expr_cache_seq & 0x7FFFFFFF; expr_cache_seq += 1; }
    let id = 0x80000000 | seq;
    expr_cache[slot].id = id;
    expr_cache[slot].hash = h;
    return id;
}

// Mode 0 keeps text as JSON, 1 keeps bytes, 2 keeps UTF-8 text as it came.
fn body_cache_put_inner(src0: const u8[:], mode: i64, pin: bool, utf8_checked: bool) -> i64 {
    var src = src0;
    if src.len <= 0 || src.len > BODY_CACHE_MAX_ITEM { return 0; }
    if mode == 2 && !utf8_checked {
        if src.len >= 3 && src[0] == 0xEF && src[1] == 0xBB && src[2] == 0xBF {
            if pin { return 0; }
            src = src[3..];
        }
        if src.len <= 0 { return 0; }
    }
    let cmode = if mode == 1 { 1 } else if mode == 2 { 2 } else { 0 };
    if !body_hash_ready { body_hash_rebuild(); }
    let rh = body_raw_hash(src, cmode);
    var h = ((rh ^ (rh >> 32)) as! i64) & (BODY_CACHE_HASH_SIZE - 1);
    var first_tomb: i64 = -1;
    for _ in BODY_CACHE_HASH_SIZE {
        let s = body_hash_tab[h] as i64;
        if s == -1 { break; }
        if s == -2 {
            if first_tomb < 0 { first_tomb = h; }
        } else {
            let cb = body_cache[s];
            if cb.buf.off >= 0 && cb.raw_hash == rh && cb.raw_len == src.len && cb.mode == cmode {
                let stored = host_pool.items[cb.buf.off..cb.buf.off + cb.buf.len];
                let matched = if cmode != 0 { stored == src } else { json_matches_raw(stored, src) };
                if matched {
                    if pin { body_cache[s].refs += 1; }
                    return cb.id;
                }
            }
        }
        h = (h + 1) & (BODY_CACHE_HASH_SIZE - 1);
    }
    if !utf8_checked {
        if mode == 2 {
            if !utf8_valid_strict(src) { return 0; }
        } else if mode == 0 && utf8_has_surrogate(src) {
            return 0;
        }
    }

    var encoded: u8[>..] = [];
    if cmode == 0 {
        append_json_escaped(encoded, src);
        if encoded.len > BODY_CACHE_MAX_ITEM * 2 { return 0; }
    }
    let stored_len = if cmode != 0 { src.len } else { encoded.len };

    var slot: i64 = -1;
    while body_free_top > 0 {
        body_free_top -= 1;
        let s = body_free_slots[body_free_top] as i64;
        if body_cache[s].buf.off < 0 {
            slot = s;
            break;
        }
    }
    if slot < 0 && body_cache_hi < BODY_CACHE_SLOTS {
        slot = body_cache_hi;
        body_cache_hi += 1;
    }
    if slot < 0 {
        for _ in BODY_CACHE_SLOTS {
            let s = body_cache_cursor & (BODY_CACHE_SLOTS - 1);
            body_cache_cursor += 1;
            if body_cache[s].buf.off < 0 || body_cache[s].refs == 0 {
                slot = s;
                break;
            }
        }
    }
    if slot < 0 { return 0; }

    body_cache_evict_raw(slot);
    var tries: i64 = 0;
    let limit = body_cache_hi;
    while body_cache_bytes + stored_len > BODY_CACHE_MAX_BYTES && tries < limit {
        if body_cache_evict >= limit { body_cache_evict = 0; }
        let eslot = body_cache_evict;
        body_cache_evict += 1;
        if body_cache[eslot].buf.off >= 0 && body_cache[eslot].refs == 0 {
            body_cache_evict_slot(eslot);
        }
        tries += 1;
    }
    if body_cache_bytes + stored_len > BODY_CACHE_MAX_BYTES || !pbuf_fits(body_cache[slot].buf, stored_len) {
        body_free_push(slot);
        return 0;
    }

    var g = (body_cache[slot].gen + 1) & 0x3FFFF;
    if g == 0 {
        // The wire handle has only 18 generation bits. A page may still
        // remember this slot from any generation of the preceding cycle.
        for i in pages.len { pages[i].sent_body[slot & 511] = 0; }
        g = 1;
    }
    body_cache[slot].gen = g;
    let id = (g << 13) | slot;

    if cmode != 0 { pbuf_append(body_cache[slot].buf, src); }
    else { pbuf_append(body_cache[slot].buf, encoded[..]); }
    body_cache[slot].id = id;
    body_cache[slot].raw_hash = rh;
    body_cache[slot].raw_len = src.len;
    body_cache[slot].refs = if pin { 1 } else { 0 };
    body_cache[slot].mode = cmode;
    body_cache_bytes += stored_len;

    if body_hash_used >= (BODY_CACHE_HASH_SIZE * 3) / 4 {
        body_hash_rebuild();
    } else if first_tomb >= 0 {
        body_hash_tab[first_tomb] = slot as! i32;
    } else {
        var ih = ((rh ^ (rh >> 32)) as! i64) & (BODY_CACHE_HASH_SIZE - 1);
        while body_hash_tab[ih] >= 0 { ih = (ih + 1) & (BODY_CACHE_HASH_SIZE - 1); }
        if body_hash_tab[ih] == -1 { body_hash_used += 1; }
        body_hash_tab[ih] = slot as! i32;
    }
    return id;
}

fn body_cache_put_ex(src0: const u8[:], mode: i64, pin: bool) -> i64 {
    return body_cache_put_inner(src0, mode, pin, false);
}

var cache_u16_tmp: u8[>..] = [];
fn cache_body_u16(mode: i64, data: const u16[:]) -> i64 {
    if data.len <= 0 || data.len > BODY_CACHE_MAX_ITEM { return 0; }
    cache_u16_tmp.resize(data.len, 0);
    for i in data.len { cache_u16_tmp[i] = (data[i] & 255) as! u8; }
    let res = body_cache_put_ex(cache_u16_tmp[..], mode, false);
    if cache_u16_tmp.len > 262144 { ks_linux::discard(cache_u16_tmp[..]); cache_u16_tmp.clear(); }
    return res;
}

fn cache_body_from_raw(raw_id: i64) -> i64 {
    let slot = body_cache_slot(raw_id);
    if slot < 0 || body_cache[slot].mode != 2 { return 0; }
    let b = body_cache[slot].buf;
    if b.off < 0 || b.len <= 0 || b.len > BODY_CACHE_MAX_ITEM { return 0; }
    cache_u16_tmp.clear();
    cache_u16_tmp.append(host_pool.items[b.off..b.off + b.len]);
    let res = body_cache_put_inner(cache_u16_tmp[..], 1, false, true);
    if cache_u16_tmp.len > 262144 { ks_linux::discard(cache_u16_tmp[..]); cache_u16_tmp.clear(); }
    return res;
}

fn body_cache_retain(id: i64) {
    let slot = body_cache_slot(id);
    if slot >= 0 { body_cache[slot].refs += 1; }
}

fn body_cache_release(id: i64) {
    let slot = body_cache_slot(id);
    if slot < 0 { return; }
    if body_cache[slot].refs > 0 { body_cache[slot].refs -= 1; }
    if body_cache[slot].refs == 0 && (pages_active == 0 || body_cache_bytes > (BODY_CACHE_MAX_BYTES / 2)) {
        body_cache_evict_slot(slot);
    }
}

// ------------------------------------------------------------ CDP WS Clients
struct WsClient {
    live: bool = false,
    id: i64 = 0,
    fd: i64 = -1,
    ws_open: bool = false,
    closing: bool = false,
    is_pipe: bool = false,
    in_buf: PoolBuf = PoolBuf {},
    in_off: i64 = 0,
    out_buf: PoolBuf = PoolBuf {},
    out_off: i64 = 0,
    frag: PoolBuf = PoolBuf {},
    frag_op: i64 = 0,
    heavy: i64 = 0, // bytes it sent since the heap was last small
}

var clients: WsClient[>..] = [];
var clients_active: i64 = 0;

fn find_client_idx(id: i64) -> i64 {
    if id <= 0 { return -1; }
    for i in clients.len {
        if clients[i].live && clients[i].id == id { return i; }
    }
    return -1;
}

fn find_client_by_fd(fd: i64) -> i64 {
    for i in clients.len {
        if clients[i].live && clients[i].fd == fd { return i; }
    }
    return -1;
}

fn client_ep_sync(idx: i64) {
    let fd = clients[idx].fd;
    if fd < 0 { return; }
    if clients[idx].is_pipe {
        ep_set(PIPE_IN, EP_CLIENT, ks_linux::EPOLLIN);
        if clients[idx].out_off < clients[idx].out_buf.len || clients[idx].closing {
            ep_set(PIPE_OUT, EP_PIPE_OUT, ks_linux::EPOLLOUT);
        } else {
            ep_set(PIPE_OUT, 0, 0);
        }
        return;
    }
    var ev = ks_linux::EPOLLIN;
    if clients[idx].out_off < clients[idx].out_buf.len { ev |= ks_linux::EPOLLOUT; }
    ep_set(fd, EP_CLIENT, ev);
}

fn drop_client(idx: i64, notify0: bool) {
    if !clients[idx].live { return; }
    let cid = clients[idx].id;
    let was_open = clients[idx].ws_open;
    let fd = clients[idx].fd;
    let was_pipe = clients[idx].is_pipe;
    var notify = notify0;
    clients[idx].live = false;
    clients[idx].id = 0;
    clients[idx].fd = -1;
    clients[idx].ws_open = false;
    clients[idx].closing = false;
    clients[idx].is_pipe = false;
    clients[idx].in_off = 0;
    clients[idx].out_off = 0;
    pbuf_free(clients[idx].in_buf);
    pbuf_free(clients[idx].out_buf);
    pbuf_free(clients[idx].frag);
    clients_active -= 1;
    unblock_pages(cid);
    if was_pipe {
        pipe_mode_ended = true;
        notify = true;
        ep_set(PIPE_OUT, 0, 0);
        let _ = ks_linux::close(PIPE_OUT);
    }
    if notify && was_open && cid > 0 { post_event(3, cid, ""); }
    if fd >= 0 {
        ep_set(fd, 0, 0);
        let _ = ks_linux::close(fd);
    }
    if clients_active == 0 && pages_active == 0 { body_cache_clear_all(); }
}

fn client_flush(idx: i64) {
    while clients[idx].out_off < clients[idx].out_buf.len {
        let b = clients[idx].out_buf;
        let span = host_pool.items[b.off + clients[idx].out_off..b.off + b.len];
        let n = if clients[idx].is_pipe {
            ks_linux::write(PIPE_OUT, span)
        } else {
            ks_linux::send_nosig(clients[idx].fd, span)
        };
        if n > 0 {
            clients[idx].out_off += n;
            continue;
        }
        if n == ks_linux::EAGAIN { break; }
        clients[idx].closing = true;
        break;
    }
    if clients[idx].out_off >= clients[idx].out_buf.len {
        if clients[idx].out_buf.cap > 262144 { pbuf_free(clients[idx].out_buf); }
        else { clients[idx].out_buf.len = 0; }
        clients[idx].out_off = 0;
    }
    if clients[idx].out_buf.len - clients[idx].out_off < BACKLOG_HIGH / 2 { unblock_pages(clients[idx].id); }
    client_ep_sync(idx);
}

// What was sent goes before more is added. A reader that never catches up
// entirely would otherwise keep all of it here.
fn drop_sent(b: PoolBuf&, off: i64&) {
    if off < 1048576 || off < b.len / 2 { return; }
    pbuf_consume(b, off);
    off = 0;
}

// A client that is far behind, when there's no room for more, has to go. A
// page that fills its client's backlog waits before it gets that far.
fn client_room(idx: i64, n: i64) -> bool {
    drop_sent(clients[idx].out_buf, clients[idx].out_off);
    if pbuf_fits(clients[idx].out_buf, n + 16) { return true; }
    clients[idx].out_off = clients[idx].out_buf.len;
    clients[idx].closing = true;
    return false;
}

fn client_queue_bytes(idx: i64, data: const u8[:]) {
    if data.len <= 0 { return; }
    var off: i64 = 0;
    if clients[idx].out_off == clients[idx].out_buf.len {
        let n = ks_linux::send_nosig(clients[idx].fd, data);
        if n > 0 {
            if n == data.len { return; }
            off = n;
        } else if n < 0 && n != ks_linux::EAGAIN {
            clients[idx].closing = true;
            return;
        }
    }
    pbuf_append(clients[idx].out_buf, data[off..]);
    client_ep_sync(idx);
}

fn ws_make_hdr(hdr: u8[10]&, first_byte: u8, payload_len: i64) -> i64 {
    hdr[0] = first_byte;
    if payload_len < 126 {
        hdr[1] = payload_len as! u8;
        return 2;
    }
    if payload_len <= 65535 {
        hdr[1] = 126;
        hdr[2] = ((payload_len >> 8) & 255) as! u8;
        hdr[3] = (payload_len & 255) as! u8;
        return 4;
    }
    hdr[1] = 127;
    for i in 8 { hdr[9 - i] = ((payload_len >> (i * 8)) & 255) as! u8; }
    return 10;
}

fn ws_send_reply(idx: i64, hdr: const u8[:], prefix: const u8[:], payload: PoolBuf, suffix: const u8[:]) {
    let total = hdr.len + prefix.len + payload.len + suffix.len;
    if !clients[idx].live || !clients[idx].ws_open || clients[idx].closing || !client_room(idx, total) { return; }
    if clients[idx].is_pipe {
        pbuf_reserve(clients[idx].out_buf, total + 1);
        pbuf_append(clients[idx].out_buf, hdr);
        pbuf_append(clients[idx].out_buf, prefix);
        if payload.len > 0 {
            let dst = clients[idx].out_buf.off + clients[idx].out_buf.len;
            host_pool.items[dst..dst + payload.len].copy_from(host_pool.items[payload.off..payload.off + payload.len]);
            clients[idx].out_buf.len += payload.len;
        }
        pbuf_append(clients[idx].out_buf, suffix);
        pbuf_push(clients[idx].out_buf, 0);
        client_flush(idx);
        return;
    }
    var whdr: u8[10] = [0; 10];
    let hlen = ws_make_hdr(whdr, 0x81, total);
    let head_len = hlen + hdr.len + prefix.len;
    if clients[idx].out_off >= clients[idx].out_buf.len && head_len <= 256 && payload.len >= 4096 {
        var head: u8[256] = [0; 256];
        head[..hlen].copy_from(whdr[..hlen]);
        head[hlen..hlen + hdr.len].copy_from(hdr);
        head[hlen + hdr.len..head_len].copy_from(prefix);
        let fd = clients[idx].fd;
        let w0 = ks_linux::send_nosig(fd, head[..head_len]);
        if w0 == head_len {
            let w1 = ks_linux::send_nosig(fd, host_pool.items[payload.off..payload.off + payload.len]);
            if w1 == payload.len {
                let w2 = ks_linux::send_nosig(fd, suffix);
                if w2 == suffix.len { return; }
                if w2 >= 0 || w2 == ks_linux::EAGAIN {
                    let s2 = if w2 > 0 { w2 } else { 0 };
                    pbuf_append(clients[idx].out_buf, suffix[s2..]);
                    client_ep_sync(idx);
                    return;
                }
                clients[idx].closing = true;
                return;
            }
            if w1 >= 0 || w1 == ks_linux::EAGAIN {
                let s1 = if w1 > 0 { w1 } else { 0 };
                let rem1 = payload.len - s1;
                pbuf_reserve(clients[idx].out_buf, rem1 + suffix.len);
                if rem1 > 0 {
                    let dst = clients[idx].out_buf.off + clients[idx].out_buf.len;
                    host_pool.items[dst..dst + rem1].copy_from(host_pool.items[payload.off + s1..payload.off + payload.len]);
                    clients[idx].out_buf.len += rem1;
                }
                pbuf_append(clients[idx].out_buf, suffix);
                client_ep_sync(idx);
                return;
            }
            clients[idx].closing = true;
            return;
        }
        if w0 >= 0 || w0 == ks_linux::EAGAIN {
            let s0 = if w0 > 0 { w0 } else { 0 };
            pbuf_reserve(clients[idx].out_buf, (head_len - s0) + payload.len + suffix.len);
            pbuf_append(clients[idx].out_buf, head[s0..head_len]);
            let dst = clients[idx].out_buf.off + clients[idx].out_buf.len;
            host_pool.items[dst..dst + payload.len].copy_from(host_pool.items[payload.off..payload.off + payload.len]);
            clients[idx].out_buf.len += payload.len;
            pbuf_append(clients[idx].out_buf, suffix);
            client_ep_sync(idx);
            return;
        }
        clients[idx].closing = true;
        return;
    }
    pbuf_reserve(clients[idx].out_buf, hlen + total);
    pbuf_append(clients[idx].out_buf, whdr[..hlen]);
    pbuf_append(clients[idx].out_buf, hdr);
    pbuf_append(clients[idx].out_buf, prefix);
    if payload.len > 0 {
        let dst = clients[idx].out_buf.off + clients[idx].out_buf.len;
        host_pool.items[dst..dst + payload.len].copy_from(host_pool.items[payload.off..payload.off + payload.len]);
        clients[idx].out_buf.len += payload.len;
    }
    pbuf_append(clients[idx].out_buf, suffix);
    client_flush(idx);
}

fn ws_send_frame(idx: i64, opcode: u8, data: const u8[:]) {
    if !clients[idx].live || !clients[idx].ws_open || clients[idx].closing || !client_room(idx, data.len) { return; }
    if clients[idx].is_pipe {
        if data.len > 0 { pbuf_append(clients[idx].out_buf, data); }
        pbuf_push(clients[idx].out_buf, 0);
        client_flush(idx);
        return;
    }
    var hdr: u8[10] = [0; 10];
    let hlen = ws_make_hdr(hdr, 0x80 | opcode, data.len);
    pbuf_append(clients[idx].out_buf, hdr[..hlen]);
    if data.len > 0 { pbuf_append(clients[idx].out_buf, data); }
    client_flush(idx);
}

fn ws_queue_frame(idx: i64, opcode: u8, data: const u8[:]) {
    if !clients[idx].live || !clients[idx].ws_open || clients[idx].closing || !client_room(idx, data.len) { return; }
    if clients[idx].is_pipe {
        if data.len > 0 { pbuf_append(clients[idx].out_buf, data); }
        pbuf_push(clients[idx].out_buf, 0);
        if clients[idx].out_buf.len - clients[idx].out_off >= 16384 { client_flush(idx); }
        return;
    }
    if data.len >= 65536 {
        if clients[idx].out_off < clients[idx].out_buf.len { client_flush(idx); }
        ws_send_frame(idx, opcode, data);
        return;
    }
    var hdr: u8[10] = [0; 10];
    let hlen = ws_make_hdr(hdr, 0x80 | opcode, data.len);
    pbuf_append(clients[idx].out_buf, hdr[..hlen]);
    if data.len > 0 { pbuf_append(clients[idx].out_buf, data); }
    if clients[idx].out_buf.len - clients[idx].out_off >= 65536 { client_flush(idx); }
}

fn pipe_stop(idx: i64, problem: const u8[:]) {
    if problem.len > 0 {
        write_stderr("ks-serve: a CDP message ");
        write_stderr(problem);
        write_stderr("\n");
    }
    clients[idx].out_off = clients[idx].out_buf.len;
    clients[idx].closing = true;
}

fn pipe_read(idx: i64) {
    var tmp: u8[65536] = [0; 65536];
    let n = ks_linux::read(PIPE_IN, tmp[..]);
    if n == ks_linux::EAGAIN { return; }
    if n <= 0 { pipe_stop(idx, ""); return; }
    clients[idx].heavy += n;
    var at: i64 = 0;
    while at < n {
        var end = at;
        while end < n && tmp[end] != 0 { end += 1; }
        let len = end - at;
        if !pbuf_fits(clients[idx].in_buf, len) {
            pipe_stop(idx, "finds no more room");
            return;
        }
        if clients[idx].in_buf.len + len > MAX_WS_PAYLOAD {
            pipe_stop(idx, "is larger than 64 MiB");
            return;
        }
        if len > 0 { pbuf_append(clients[idx].in_buf, tmp[at..end]); }
        if end >= n { return; }
        let b = clients[idx].in_buf;
        if b.off >= 0 && b.len > 0 {
            var msg: u8[>..] = [];
            msg.append(host_pool.items[b.off..b.off + b.len]);
            if !utf8_valid_strict(msg[..]) {
                pipe_stop(idx, "is not UTF-8");
                return;
            }
            if too_heavy(msg[..]) {
                pipe_stop(idx, "has too many values");
                return;
            }
            post_ws_client_text(clients[idx].id, msg[..]);
            ks_linux::discard(msg[..]);
        }
        if clients[idx].in_buf.cap > 262144 { pbuf_free(clients[idx].in_buf); }
        else { clients[idx].in_buf.len = 0; }
        at = end + 1;
    }
}

fn check_pipe() -> bool {
    for fd in 3..5 {
        let fl = ks_linux::fcntl(fd, ks_linux::F_GETFL, 0);
        if fl < 0 ||
           ks_linux::fcntl(fd, ks_linux::F_SETFL, fl | ks_linux::O_NONBLOCK) < 0 ||
           ks_linux::fcntl(fd, ks_linux::F_SETFD, ks_linux::FD_CLOEXEC) < 0 {
            write_stderr("ks-serve: --remote-debugging-pipe needs open file descriptors 3 and 4\n");
            return false;
        }
    }
    return true;
}

fn open_pipe() {
    host_serial += 1;
    var slot: i64 = -1;
    for i in clients.len {
        if !clients[i].live { slot = i; break; }
    }
    if slot < 0 {
        slot = clients.len;
        clients.push(WsClient {});
    }
    clients[slot] = WsClient { live: true, id: host_serial, fd: PIPE_IN, ws_open: true, is_pipe: true };
    clients_active += 1;
    client_ep_sync(slot);
    post_event(1, clients[slot].id, if pipe_startup_page { "about:blank" } else { "" });
}

fn ascii_eq_ci(a: const u8[:], b: const u8[:]) -> bool {
    if a.len != b.len { return false; }
    for i in a.len {
        var ca = a[i];
        var cb = b[i];
        if ca >= 'A' && ca <= 'Z' { ca += 32; }
        if cb >= 'A' && cb <= 'Z' { cb += 32; }
        if ca != cb { return false; }
    }
    return true;
}

fn is_browser_ws_path(path: const u8[:]) -> bool {
    if !starts_with(path, "/devtools/browser") { return false; }
    if path.len == 17 { return true; }
    if path[17] != '/' { return false; }
    for i in 18..path.len {
        let c = path[i];
        let ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                 (c >= '0' && c <= '9') || c == '_' || c == '-';
        if !ok { return false; }
    }
    return true;
}

fn send_http_reply(idx: i64, code: i64, reason: const u8[:], body: const u8[:]) {
    var hdr: u8[>..] = [];
    hdr.append("HTTP/1.1 ");
    format_int(hdr, code);
    hdr.push(' ');
    hdr.append(reason);
    hdr.append("\r\n");
    if body.len > 0 { hdr.append("Content-Type: application/json\r\n"); }
    hdr.append("Content-Length: ");
    format_int(hdr, body.len);
    hdr.append("\r\nConnection: close\r\n\r\n");
    client_queue_bytes(idx, hdr[..]);
    if body.len > 0 { client_queue_bytes(idx, body); }
    clients[idx].closing = true;
}

// Fast JSON scanner to intercept large Runtime.evaluate expressions.
fn jscan_ws(s: const u8[:], p0: i64) -> i64 {
    var p = p0;
    while p < s.len && (s[p] == ' ' || s[p] == '\t' || s[p] == '\r' || s[p] == '\n') { p += 1; }
    return p;
}

fn jscan_str(s: const u8[:], p0: i64) -> i64 {
    if p0 >= s.len || s[p0] != '"' { return s.len + 1; }
    var p = p0 + 1;
    while p < s.len {
        let c = s[p];
        p += 1;
        if c == '"' { return p; }
        if c == '\\' {
            if p >= s.len { return s.len + 1; }
            p += 1;
        }
    }
    return s.len + 1;
}

recursive fn jscan_val(s: const u8[:], p0: i64, depth: i64) -> i64 {
    if depth > 32 { return s.len + 1; }
    var p = jscan_ws(s, p0);
    if p >= s.len { return s.len + 1; }
    let c = s[p];
    if c == '"' { return jscan_str(s, p); }
    if c == '{' || c == '[' {
        let close: u8 = if c == '{' { '}' } else { ']' };
        p = jscan_ws(s, p + 1);
        if p < s.len && s[p] == close { return p + 1; }
        loop {
            if c == '{' {
                p = jscan_str(s, p);
                if p > s.len { return s.len + 1; }
                p = jscan_ws(s, p);
                if p >= s.len || s[p] != ':' { return s.len + 1; }
                p += 1;
            }
            p = jscan_val(s, p, depth + 1);
            if p > s.len { return s.len + 1; }
            p = jscan_ws(s, p);
            if p >= s.len { return s.len + 1; }
            if s[p] == close { return p + 1; }
            if s[p] != ',' { return s.len + 1; }
            p = jscan_ws(s, p + 1);
        }
    }
    while p < s.len && s[p] != ',' && s[p] != '}' && s[p] != ']' &&
          s[p] != ' ' && s[p] != '\t' && s[p] != '\r' && s[p] != '\n' { p += 1; }
    return p;
}

fn post_ws_client_text(client_id: i64, payload: const u8[:]) {
    let plen = payload.len;
    if plen < 4096 || plen > BODY_CACHE_MAX_ITEM * 2 {
        post_event(2, client_id, payload);
        return;
    }
    // Fast pre-check: Runtime.evaluate method must appear near the start (or end if params came first).
    let head_end = min(plen, 512);
    if find(payload[..head_end], "Runtime.evaluate") < 0 &&
       (plen <= 512 || find(payload[plen - 512..], "Runtime.evaluate") < 0) {
        post_event(2, client_id, payload);
        return;
    }
    var pos = jscan_ws(payload, 0);
    if pos >= plen || payload[pos] != '{' {
        post_event(2, client_id, payload);
        return;
    }
    pos = jscan_ws(payload, pos + 1);
    var is_eval = false;
    var key_start: i64 = 0;
    var val_start: i64 = 0;
    var val_end: i64 = 0;
    var has_expr = false;
    var has_ks_expr = false;
    while pos < plen && payload[pos] != '}' {
        let ks = pos;
        let ke = jscan_str(payload, ks);
        if ke > plen { has_expr = false; break; }
        let key = payload[ks..ke];
        pos = jscan_ws(payload, ke);
        if pos >= plen || payload[pos] != ':' { has_expr = false; break; }
        pos = jscan_ws(payload, pos + 1);
        if key == "\"method\"" {
            let ve = jscan_str(payload, pos);
            if ve > plen { has_expr = false; break; }
            if payload[pos..ve] != "\"Runtime.evaluate\"" {
                post_event(2, client_id, payload);
                return;
            }
            is_eval = true;
            pos = ve;
        } else if key == "\"params\"" && pos < plen && payload[pos] == '{' {
            pos = jscan_ws(payload, pos + 1);
            while pos < plen && payload[pos] != '}' {
                let pks = pos;
                let pke = jscan_str(payload, pks);
                if pke > plen { has_expr = false; pos = plen + 1; break; }
                let pkey = payload[pks..pke];
                pos = jscan_ws(payload, pke);
                if pos >= plen || payload[pos] != ':' { has_expr = false; pos = plen + 1; break; }
                pos = jscan_ws(payload, pos + 1);
                if pkey == "\"expression\"" && pos < plen && payload[pos] == '"' {
                    let ve = jscan_str(payload, pos);
                    if ve > plen { has_expr = false; pos = plen + 1; break; }
                    if ve - pos >= 4096 {
                        key_start = pks;
                        val_start = pos;
                        val_end = ve;
                        has_expr = true;
                    }
                    pos = ve;
                } else {
                    if pkey == "\"_ksExpr\"" {
                        post_event(2, client_id, payload);
                        return;
                    }
                    pos = jscan_val(payload, pos, 1);
                    if pos > plen { has_expr = false; break; }
                }
                pos = jscan_ws(payload, pos);
                if pos < plen && payload[pos] == ',' { pos = jscan_ws(payload, pos + 1); continue; }
                break;
            }
            if pos >= plen || payload[pos] != '}' { has_expr = false; break; }
            pos += 1;
        } else {
            pos = jscan_val(payload, pos, 0);
            if pos > plen { has_expr = false; break; }
        }
        pos = jscan_ws(payload, pos);
        if pos < plen && payload[pos] == ',' { pos = jscan_ws(payload, pos + 1); continue; }
        break;
    }
    if is_eval && has_expr && !has_ks_expr && pos < plen && payload[pos] == '}' {
        let handle = expr_cache_put_raw(payload[val_start..val_end]);
        if handle != 0 {
            var out: u8[>..] = [];
            out.append(payload[..key_start]);
            out.append("\"_ksExpr\":");
            format_int(out, handle);
            out.append(payload[val_end..]);
            post_event(2, client_id, out[..]);
            return;
        }
    }
    post_event(2, client_id, payload);
}

fn handle_client_http(idx: i64) {
    let b = clients[idx].in_buf;
    if b.off < 0 || b.len < 4 { return; }
    let data = host_pool.items[b.off..b.off + b.len];
    var hlen: i64 = -1;
    for i in 3..data.len {
        if data[i] == '\n' && data[i - 1] == '\r' && data[i - 2] == '\n' && data[i - 3] == '\r' {
            hlen = i + 1;
            break;
        }
    }
    if hlen < 0 {
        if data.len > 65536 { clients[idx].closing = true; }
        return;
    }
    var req: u8[>..] = [];
    req.append(data[..hlen]);

    let le = find(req[..], "\r\n");
    if le < 0 { send_http_reply(idx, 400, "Bad Request", ""); return; }
    let line0 = req[..le];
    let sp1 = position(line0, ' ');
    if sp1 < 0 { send_http_reply(idx, 400, "Bad Request", ""); return; }
    let rest0 = line0[sp1 + 1..];
    let sp2 = position(rest0, ' ');
    if sp2 < 0 { send_http_reply(idx, 400, "Bad Request", ""); return; }
    var path = rest0[..sp2];
    let qm = position(path, '?');
    if qm >= 0 { path = path[..qm]; }

    var has_upgrade = false;
    var has_origin = false;
    var ws_key: u8[>..] = [];
    var p = le + 2;
    while p + 1 < req.len && !(req[p] == '\r' && req[p + 1] == '\n') {
        let nxt = find(req[p..], "\r\n");
        if nxt < 0 { break; }
        let hline = req[p..p + nxt];
        let col = position(hline, ':');
        if col > 0 {
            let hk = hline[..col];
            let hv = trim(hline[col + 1..]);
            if ascii_eq_ci(hk, "Upgrade") { has_upgrade = true; }
            else if ascii_eq_ci(hk, "Origin") { has_origin = true; }
            else if ascii_eq_ci(hk, "Sec-WebSocket-Key") && hv.len < 128 {
                ws_key.clear();
                ws_key.append(hv);
            }
        }
        p += nxt + 2;
    }

    if has_upgrade {
        if has_origin {
            send_http_reply(idx, 403, "Forbidden", "");
        } else if !is_browser_ws_path(path) {
            send_http_reply(idx, 404, "Not Found", "");
        } else if ws_key.len == 0 {
            send_http_reply(idx, 400, "Bad Request", "");
        } else {
            var concat: u8[>..] = [];
            concat.append(ws_key[..]);
            concat.append("258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
            var digest: u8[20] = [0; 20];
            ks_sha::sha1(concat[..], digest);
            var acc: u8[>..] = [];
            ks_sha::b64_encode(digest[..], acc);
            var resp: u8[>..] = [];
            resp.append("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ");
            resp.append(acc[..]);
            resp.append("\r\n\r\n");
            client_queue_bytes(idx, resp[..]);
            pbuf_consume(clients[idx].in_buf, hlen);
            clients[idx].in_off = 0;
            clients[idx].ws_open = true;
            host_serial += 1;
            clients[idx].id = host_serial;
            post_event(1, clients[idx].id, "");
        }
        return;
    }

    if path == "/json/version" || path == "/json/version/" {
        var ver: u8[>..] = [];
        ver.append("{\"Browser\":\"Chrome/151.0.0.0\",\"Protocol-Version\":\"1.3\",\"User-Agent\":\"Kitesurf-Goose\",\"webSocketDebuggerUrl\":\"ws://127.0.0.1:");
        format_int(ver, listen_port);
        ver.append("/devtools/browser\"}");
        send_http_reply(idx, 200, "OK", ver[..]);
    } else if path == "/health" || path == "/" {
        send_http_reply(idx, 200, "OK", "{\"ok\":true}");
    } else if path == "/json" || path == "/json/" || path == "/json/list" || path == "/json/list/" {
        send_http_reply(idx, 200, "OK", "[]");
    } else {
        send_http_reply(idx, 404, "Not Found", "");
    }
}

fn handle_client_ws(idx: i64) {
    loop {
        let b = clients[idx].in_buf;
        if b.off < 0 { break; }
        let avail = b.len - clients[idx].in_off;
        if avail < 2 { break; }
        let base = b.off + clients[idx].in_off;
        let b0 = host_pool.items[base];
        let b1 = host_pool.items[base + 1];
        let fin = (b0 & 0x80) != 0;
        let op = (b0 & 0x0F) as i64;
        let masked = (b1 & 0x80) != 0;
        var plen = (b1 & 0x7F) as i64;
        var pos: i64 = 2;
        if plen == 126 {
            if avail < 4 { break; }
            plen = ((host_pool.items[base + 2] as i64) << 8) | (host_pool.items[base + 3] as i64);
            pos = 4;
        } else if plen == 127 {
            if avail < 10 { break; }
            plen = 0;
            for i in 8 { plen = (plen << 8) | (host_pool.items[base + 2 + i] as i64); }
            pos = 10;
        }
        if plen < 0 || plen > MAX_WS_PAYLOAD { clients[idx].closing = true; break; }
        let mlen = if masked { 4 } else { 0 };
        if avail < pos + mlen + plen { break; }
        var mask: u8[4] = [0; 4];
        if masked {
            for i in 4 { mask[i] = host_pool.items[base + pos + i]; }
            pos += 4;
        }
        let pay_at = base + pos;
        if masked {
            for i in plen { host_pool.items[pay_at + i] ^= mask[i & 3]; }
        }
        clients[idx].in_off += pos + plen;

        if op == 8 {
            let code: u8[2] = [0x03, 0xE8];
            ws_send_frame(idx, 8, code[..]);
            clients[idx].closing = true;
            break;
        } else if op == 9 {
            var pong: u8[>..] = [];
            if plen > 0 { pong.append(host_pool.items[pay_at..pay_at + plen]); }
            ws_send_frame(idx, 10, pong[..]);
        } else if op == 10 {
            // Pong ignored.
        } else if op == 1 || op == 2 || op == 0 {
            if op != 0 {
                clients[idx].frag.len = 0;
                clients[idx].frag_op = op;
            }
            if clients[idx].frag.len + plen > MAX_WS_PAYLOAD { clients[idx].closing = true; break; }
            if fin && clients[idx].frag.len == 0 {
                if clients[idx].frag_op == 1 {
                    if plen < 4096 {
                        if plen > 0 { post_event(2, clients[idx].id, host_pool.items[pay_at..pay_at + plen]); }
                        else { post_event(2, clients[idx].id, ""); }
                    } else {
                        var msg: u8[>..] = [];
                        msg.append(host_pool.items[pay_at..pay_at + plen]);
                        if too_heavy(msg[..]) { clients[idx].closing = true; break; }
                        post_ws_client_text(clients[idx].id, msg[..]);
                        ks_linux::discard(msg[..]);
                    }
                }
            } else {
                var chunk: u8[>..] = [];
                if plen > 0 { chunk.append(host_pool.items[pay_at..pay_at + plen]); }
                if !pbuf_fits(clients[idx].frag, plen) { clients[idx].closing = true; break; }
                pbuf_append(clients[idx].frag, chunk[..]);
                if fin {
                    if clients[idx].frag_op == 1 {
                        let fb = clients[idx].frag;
                        var msg: u8[>..] = [];
                        if fb.off >= 0 && fb.len > 0 { msg.append(host_pool.items[fb.off..fb.off + fb.len]); }
                        if too_heavy(msg[..]) { clients[idx].closing = true; break; }
                        post_ws_client_text(clients[idx].id, msg[..]);
                        ks_linux::discard(msg[..]);
                    }
                    if clients[idx].frag.cap > 262144 { pbuf_free(clients[idx].frag); }
                    else { clients[idx].frag.len = 0; }
                }
            }
        }
    }
    if clients[idx].in_off >= clients[idx].in_buf.len {
        if clients[idx].in_buf.cap > 262144 { pbuf_free(clients[idx].in_buf); }
        else { clients[idx].in_buf.len = 0; }
        clients[idx].in_off = 0;
    } else if clients[idx].in_off > 65536 {
        pbuf_consume(clients[idx].in_buf, clients[idx].in_off);
        clients[idx].in_off = 0;
    }
}

fn client_read(idx: i64) {
    var tmp: u8[32768] = [0; 32768];
    loop {
        if ev_bytes.len >= EVENTS_HIGH { return; }
        let n = ks_linux::recv(clients[idx].fd, tmp[..]);
        if n > 0 {
            if !pbuf_fits(clients[idx].in_buf, n) { clients[idx].closing = true; break; }
            clients[idx].heavy += n;
            pbuf_append(clients[idx].in_buf, tmp[..n]);
            if !clients[idx].ws_open { handle_client_http(idx); }
            if clients[idx].ws_open && !clients[idx].closing { handle_client_ws(idx); }
            if clients[idx].closing { break; }
            if n < 32768 { break; }
        } else if n == 0 {
            clients[idx].closing = true;
            break;
        } else if n == ks_linux::EAGAIN {
            break;
        } else {
            clients[idx].closing = true;
            break;
        }
    }
}

fn accept_clients() {
    loop {
        let fd = ks_linux::accept4(server_fd);
        if fd < 0 { break; }
        let _ = ks_linux::setsockopt_i32(fd, ks_linux::IPPROTO_TCP, ks_linux::TCP_NODELAY, 1);
        let _ = ks_linux::setsockopt_i32(fd, ks_linux::SOL_SOCKET, ks_linux::SO_SNDBUF, 1048576);
        let _ = ks_linux::setsockopt_i32(fd, ks_linux::SOL_SOCKET, ks_linux::SO_RCVBUF, 1048576);
        var slot: i64 = -1;
        for i in clients.len {
            if !clients[i].live { slot = i; break; }
        }
        if slot < 0 {
            slot = clients.len;
            clients.push(WsClient {});
        }
        clients[slot] = WsClient { live: true, fd: fd };
        clients_active += 1;
        ep_set(fd, EP_CLIENT, ks_linux::EPOLLIN);
    }
}

// ------------------------------------------------------------ Engine Pages
struct HostPage {
    live: bool = false,
    id: i64 = 0,
    fd: i64 = -1,
    pid: i64 = -1,
    started: bool = false,
    in_buf: PoolBuf = PoolBuf {},
    in_off: i64 = 0,
    raw_len: i64 = 0, // of the line at in_off with the bytes behind it, once it said how many
    out_buf: PoolBuf = PoolBuf {},
    out_off: i64 = 0,
    reply: PoolBuf = PoolBuf {},
    string_reply: bool = false,
    reply_queued: bool = false, // the event for `reply` is still queued
    client: i64 = 0,     // the last one that it sent to, or that sent to it
    blocked_on: i64 = 0, // the client whose backlog it waits for, or -1 for its turn
    heavy: i64 = 0,      // bytes to and from it since the heap was last small
    sent_body: i64[512] = [0; 512], // lockstep dedup handles already sent to this engine
}

var pages: HostPage[>..] = [];
var pages_active: i64 = 0;
var reserved_pages: i64 = 0;
var pages_blocked: i64 = 0;
var replies_held: i64 = 0; // bytes in `reply` of pages with reply_queued
var large_page: i64 = 0;   // whose large message is coming in

fn find_page_idx(id: i64) -> i64 {
    if id <= 0 { return -1; }
    for i in pages.len {
        if pages[i].live && pages[i].id == id { return i; }
    }
    return -1;
}

fn find_page_by_fd(fd: i64) -> i64 {
    for i in pages.len {
        if pages[i].live && pages[i].fd == fd { return i; }
    }
    return -1;
}

fn page_ep_sync(idx: i64) {
    let fd = pages[idx].fd;
    if fd < 0 { return; }
    var ev = if pages[idx].blocked_on == 0 { ks_linux::EPOLLIN } else { 0 };
    if pages[idx].out_off < pages[idx].out_buf.len { ev |= ks_linux::EPOLLOUT; }
    ep_set(fd, EP_PAGE, ev);
}

fn unblock_page(idx: i64) {
    if pages[idx].blocked_on == 0 { return; }
    pages[idx].blocked_on = 0;
    pages_blocked -= 1;
    page_ep_sync(idx);
}

fn unblock_pages(what: i64) {
    if pages_blocked == 0 || what == 0 { return; }
    for i in pages.len {
        if pages[i].live && pages[i].blocked_on == what { unblock_page(i); }
    }
}

fn reply_taken(idx: i64) {
    if idx < 0 || !pages[idx].reply_queued { return; }
    pages[idx].reply_queued = false;
    replies_held -= pages[idx].reply.len;
}

fn end_turn(idx: i64) {
    if large_page == 0 || large_page != pages[idx].id { return; }
    large_page = 0;
    unblock_pages(-1);
}

// Leave the rest of what it writes in its own socket.
fn block_page(idx: i64, what: i64) {
    if pages[idx].blocked_on != 0 { return; }
    end_turn(idx);
    pages[idx].blocked_on = what;
    pages_blocked += 1;
    page_ep_sync(idx);
}

fn far_behind(client_idx: i64) -> bool {
    return clients[client_idx].out_buf.len - clients[client_idx].out_off >= BACKLOG_HIGH;
}

// Many pages can answer at once with more than there's room for.
fn large_turn(idx: i64) -> bool {
    let ci = find_client_idx(pages[idx].client);
    if ci >= 0 && far_behind(ci) { block_page(idx, pages[idx].client); return false; }
    if large_page == 0 { large_page = pages[idx].id; }
    if large_page != pages[idx].id { block_page(idx, -1); return false; }
    return true;
}

fn current_page() -> i64 {
    return if cur_ev_kind == 4 || cur_ev_kind == 8 || cur_ev_kind == 16 || cur_ev_kind == 21 { find_page_idx(cur_ev_id) } else { -1 };
}

// A page waits while its client can't keep up.
fn pace_page(client_idx: i64) {
    let pi = current_page();
    if pi < 0 { return; }
    pages[pi].client = clients[client_idx].id;
    if far_behind(client_idx) { block_page(pi, pages[pi].client); }
}

fn drop_page(idx: i64) {
    if !pages[idx].live { return; }
    heap_kept = 0;
    unblock_page(idx);
    end_turn(idx);
    reply_taken(idx);
    let fd = pages[idx].fd;
    let pid = pages[idx].pid;
    pages[idx].live = false;
    pages[idx].id = 0;
    pages[idx].fd = -1;
    pages[idx].pid = -1;
    pages[idx].started = false;
    pages[idx].in_off = 0;
    pages[idx].raw_len = 0;
    pages[idx].out_off = 0;
    pages[idx].string_reply = false;
    pbuf_free(pages[idx].in_buf);
    pbuf_free(pages[idx].out_buf);
    pbuf_free(pages[idx].reply);
    for i in 512 { pages[idx].sent_body[i] = 0; }
    pages_active -= 1;
    if pid > 1 { let _ = ks_linux::kill(pid, ks_linux::SIGKILL); }
    if fd >= 0 {
        ep_set(fd, 0, 0);
        let _ = ks_linux::close(fd);
    }
    if pages_active == 0 {
        body_cache_clear_unpinned();
        if clients_active == 0 { body_cache_clear_all(); }
    }
}

fn page_ended(idx: i64) {
    let id = pages[idx].id;
    drop_page(idx);
    post_event(5, id, "");
}

// The host ran out of room in the middle of an event: whoever sent it goes.
fn end_sender() {
    let pi = current_page();
    if pi >= 0 { page_ended(pi); return; }
    let ci = if cur_ev_kind == 2 { find_client_idx(cur_ev_id) } else { -1 };
    if ci >= 0 { clients[ci].closing = true; }
}

// What pages and clients leave in the host has no other limit. Once all of it
// is too much, the one with the most traffic goes.
fn end_heaviest() {
    var most = HEAVY_MIN;
    var page: i64 = -1;
    var client: i64 = -1;
    for i in pages.len {
        if pages[i].live && pages[i].heavy > most { most = pages[i].heavy; page = i; }
    }
    for i in clients.len {
        if clients[i].live && !clients[i].closing && clients[i].heavy > most { most = clients[i].heavy; client = i; }
    }
    if client >= 0 { clients[client].closing = true; }
    else if page >= 0 { page_ended(page); }
}

fn forgive_all() {
    for i in pages.len { pages[i].heavy = 0; }
    for i in clients.len { clients[i].heavy = 0; }
}

fn page_flush(idx: i64) {
    while pages[idx].out_off < pages[idx].out_buf.len {
        let b = pages[idx].out_buf;
        let n = ks_linux::send_nosig(pages[idx].fd, host_pool.items[b.off + pages[idx].out_off..b.off + b.len]);
        if n > 0 {
            pages[idx].out_off += n;
            continue;
        }
        if n == ks_linux::EAGAIN {
            page_ep_sync(idx);
            return;
        }
        let _ = ks_linux::shutdown(pages[idx].fd, ks_linux::SHUT_RDWR);
        page_ep_sync(idx);
        return;
    }
    if pages[idx].out_buf.cap > 262144 { pbuf_free(pages[idx].out_buf); }
    else { pages[idx].out_buf.len = 0; }
    pages[idx].out_off = 0;
    page_ep_sync(idx);
}

fn page_send_bytes(idx: i64, data: const u8[:]) -> bool {
    let queued = pages[idx].out_buf.len - pages[idx].out_off;
    if data.len >= max_page_bytes - queued {
        page_ended(idx);
        return false;
    }
    drop_sent(pages[idx].out_buf, pages[idx].out_off);
    if !pbuf_fits(pages[idx].out_buf, data.len) {
        page_ended(idx);
        return false;
    }
    pages[idx].heavy += data.len;
    if cur_ev_kind == 2 { pages[idx].client = cur_ev_id; }
    var off: i64 = 0;
    if queued == 0 {
        let w = ks_linux::send_nosig(pages[idx].fd, data);
        if w == data.len { return true; }
        if w > 0 { off = w; }
        else if w < 0 && w != ks_linux::EAGAIN {
            let _ = ks_linux::shutdown(pages[idx].fd, ks_linux::SHUT_RDWR);
            return true;
        }
    }
    pbuf_append(pages[idx].out_buf, data[off..]);
    page_flush(idx);
    return true;
}

var wire_tmp: u8[>..] = [];

fn page_send_raw(idx: i64, line: const u8[:], raw: const u8[:]) -> i64 {
    wire_tmp.clear();
    wire_tmp.append("#B ");
    format_int(wire_tmp, raw.len);
    wire_tmp.push(' ');
    wire_tmp.append(line);
    // A few bytes go in one piece, so that the page wakes up once.
    if raw.len <= 65536 { wire_tmp.append(raw); return if send_wire_tmp(idx) { 0 } else { -1 }; }
    return if send_wire_tmp(idx) && page_send_bytes(idx, raw) { 0 } else { -1 };
}

fn send_wire(idx: i64, wire: u8[>..]&) -> bool {
    let sent = page_send_bytes(idx, wire[..]);
    ks_linux::discard(wire[..]);
    return sent;
}

fn send_wire_tmp(idx: i64) -> bool {
    let sent = page_send_bytes(idx, wire_tmp[..]);
    ks_linux::discard(wire_tmp[..]);
    wire_tmp.clear();
    return sent;
}

const IMAGE_PREFIX: const u8[:] = ",\"result\":{\"data\":\"";
const STRING_PREFIX: const u8[:] = ",\"result\":{\"result\":{\"type\":\"string\",\"value\":\"";

fn page_message_pool(idx: i64, off: i64, nl: i64) {
    let line = host_pool.items[off..off + nl];
    if nl >= 4096 && pages[idx].reply.len == 0 && starts_with(line, "{\"id\":") {
        var sep: i64 = 6;
        while sep < nl && line[sep] >= '0' && line[sep] <= '9' { sep += 1; }
        if sep > 6 && sep - 6 < 16 {
            let rem = line[sep..];
            let is_str = starts_with(rem, STRING_PREFIX);
            let is_img = !is_str && starts_with(rem, IMAGE_PREFIX);
            if is_str || is_img {
                let pfx_len = if is_str { STRING_PREFIX.len } else { IMAGE_PREFIX.len };
                let sfx: const u8[:] = if is_str { "\"}}}" } else { "\"}}" };
                if rem.len >= pfx_len + sfx.len && ends_with(rem, sfx) {
                    let payload_len = rem.len - pfx_len - sfx.len;
                    let payload = rem[pfx_len..rem.len - sfx.len];
                    let ok = if is_str { plain_text_ok(payload) } else { b64_valid_fast(payload) };
                    if ok {
                        if !pbuf_fits(PoolBuf {}, payload_len) { page_ended(idx); return; }
                        var id_buf: u8[16] = [0; 16];
                        let id_len = sep - 6;
                        id_buf[..id_len].copy_from(line[6..sep]);
                        pbuf_reserve(pages[idx].reply, payload_len);
                        let src_off = off + sep + pfx_len;
                        let dst_off = pages[idx].reply.off;
                        host_pool.items[dst_off..dst_off + payload_len].copy_from(host_pool.items[src_off..src_off + payload_len]);
                        pages[idx].reply.len = payload_len;
                        pages[idx].string_reply = is_str;
                        pages[idx].reply_queued = true;
                        replies_held += payload_len;
                        post_event(if is_str { 16 } else { 8 }, pages[idx].id, id_buf[..id_len]);
                        return;
                    }
                }
            }
        }
    }
    if too_heavy(line) { page_ended(idx); return; }
    post_event(4, pages[idx].id, line);
}

// "#B <length> <line>": the length, or -1, and where the line starts.
fn raw_length(line: const u8[:]) -> i64, i64 {
    let n, digits = parse_leading_u32(line[3..min(line.len, 13)]);
    let at = 3 + digits;
    if digits == 0 || at >= line.len || line[at] != ' ' { return -1, 0; }
    return n, at + 1;
}

fn page_raw_message(idx: i64, data: const u8[:]) {
    let _n, at = raw_length(data);
    if too_heavy(data[at..position(data, '\n')]) { page_ended(idx); return; }
    post_event(21, pages[idx].id, data[at..]);
}

fn page_read(idx: i64) {
    loop {
        if !pages[idx].live || ev_bytes.len + replies_held >= EVENTS_HIGH { return; }
        if pages[idx].in_off > 0 {
            if pages[idx].in_off >= pages[idx].in_buf.len {
                if pages[idx].in_buf.cap > 262144 { pbuf_free(pages[idx].in_buf); }
                else { pages[idx].in_buf.len = 0; }
                pages[idx].in_off = 0;
            } else if pages[idx].in_off >= 65536 {
                pbuf_consume(pages[idx].in_buf, pages[idx].in_off);
                pages[idx].in_off = 0;
            }
        }
        let want: i64 = if pages[idx].in_buf.cap >= 65536 { min(262144, pages[idx].in_buf.cap) } else { 65536 };
        let free = pages[idx].in_buf.cap - pages[idx].in_buf.len;
        let need = if free >= 65536 { 0 } else { want };
        if need > 0 {
            if !pbuf_fits(pages[idx].in_buf, need) {
                if pages[idx].in_off > 0 {
                    pbuf_consume(pages[idx].in_buf, pages[idx].in_off);
                    pages[idx].in_off = 0;
                }
                if !pbuf_fits(pages[idx].in_buf, need) { page_ended(idx); return; }
            }
            pbuf_reserve(pages[idx].in_buf, need);
        }
        let b0 = pages[idx].in_buf;
        let avail = b0.cap - b0.len;
        let start_scan = b0.len;
        let n = ks_linux::read(pages[idx].fd, host_pool.items[b0.off + b0.len..b0.off + b0.cap]);
        if n == ks_linux::EAGAIN {
            if pages[idx].in_buf.len == 0 && pages[idx].in_buf.cap > 262144 { pbuf_free(pages[idx].in_buf); }
            return;
        }
        if n <= 0 { page_ended(idx); return; }
        pages[idx].in_buf.len += n;
        pages[idx].heavy += n;
        var scan = start_scan;
        loop {
            let b = pages[idx].in_buf;
            let off = pages[idx].in_off;
            if b.off < 0 { break; }
            let base = b.off;
            let raw_len = pages[idx].raw_len;
            if raw_len > 0 {
                if b.len - off < raw_len { break; }
                pages[idx].raw_len = 0;
                pages[idx].in_off = off + raw_len;
                scan = off + raw_len;
                page_raw_message(idx, host_pool.items[base + off..base + scan]);
                if !pages[idx].live { return; }
                continue;
            }
            let found = find_newline(host_pool.items[base + scan..base + b.len]);
            if found < 0 { break; }
            let nl = scan + found;
            let line_len = nl - off;
            if line_len > max_page_bytes { page_ended(idx); return; }
            if pages[idx].started && starts_with(host_pool.items[base + off..base + nl], "#B ") {
                let n, _at = raw_length(host_pool.items[base + off..base + nl]);
                if n < 0 || n > max_page_bytes - line_len - 1 { page_ended(idx); return; }
                pages[idx].raw_len = line_len + 1 + n;
                continue;
            }
            pages[idx].in_off = nl + 1;
            scan = nl + 1;
            if !pages[idx].started {
                pages[idx].started = true;
                if line_len >= 7 && starts_with(host_pool.items[base + off..base + nl], "{\"pid\":") {
                    var p: i64 = off + 7;
                    var pid: i64 = 0;
                    while p < nl && host_pool.items[base + p] >= '0' && host_pool.items[base + p] <= '9' {
                        pid = pid * 10 + ((host_pool.items[base + p] - '0') as i64);
                        p += 1;
                    }
                    if pid > 1 { pages[idx].pid = pid; }
                }
            } else if line_len > 0 {
                if line_len < 4096 {
                    post_event(4, pages[idx].id, host_pool.items[base + off..base + nl]);
                } else {
                    page_message_pool(idx, base + off, line_len);
                    if !pages[idx].live { return; }
                }
            }
        }
        // Compact once per read after draining all complete lines.
        if pages[idx].in_off >= pages[idx].in_buf.len {
            if pages[idx].in_buf.cap > 262144 { pbuf_free(pages[idx].in_buf); }
            else { pages[idx].in_buf.len = 0; }
            pages[idx].in_off = 0;
        } else if pages[idx].in_off > 0 {
            pbuf_consume(pages[idx].in_buf, pages[idx].in_off);
            pages[idx].in_off = 0;
        }
        let rem = pages[idx].in_buf.len - pages[idx].in_off;
        if rem > max_page_bytes { page_ended(idx); return; }
        if rem < LARGE_MIN { end_turn(idx); }
        else if !large_turn(idx) { return; }
        if n < avail {
            if pages[idx].in_buf.len == 0 && pages[idx].in_buf.cap > 262144 { pbuf_free(pages[idx].in_buf); }
            return;
        }
    }
}

fn open_page(from_reserved: bool) -> i64 {
    if from_reserved {
        if reserved_pages == 0 || pages_active >= max_engines { return -1; }
    } else if pages_active + reserved_pages >= max_engines {
        return -1;
    }
    var addr: u8[110] = [0; 110];
    let alen = ks_linux::sockaddr_un(host_socket_path[..], addr);
    if alen < 0 { return -1; }
    let fd = ks_linux::socket(ks_linux::AF_UNIX, ks_linux::SOCK_STREAM | ks_linux::SOCK_CLOEXEC);
    if fd < 0 { return -1; }
    if ks_linux::connect(fd, addr[..alen]) < 0 || ks_linux::set_nonblocking(fd) < 0 {
        let _ = ks_linux::close(fd);
        return -1;
    }
    let _ = ks_linux::setsockopt_i32(fd, ks_linux::SOL_SOCKET, ks_linux::SO_RCVBUF, 1048576);
    let _ = ks_linux::setsockopt_i32(fd, ks_linux::SOL_SOCKET, ks_linux::SO_SNDBUF, 1048576);
    if from_reserved { reserved_pages -= 1; }
    host_serial += 1;
    var slot: i64 = -1;
    for i in pages.len {
        if !pages[i].live { slot = i; break; }
    }
    if slot < 0 {
        slot = pages.len;
        pages.push(HostPage {});
    }
    pages[slot] = HostPage { live: true, id: host_serial, fd: fd, pid: -1 };
    pages_active += 1;
    ep_set(fd, EP_PAGE, ks_linux::EPOLLIN);
    return pages[slot].id;
}

// ------------------------------------------------------------ Event loop
fn drain_http1_events() {
    var k: i64 = 0;
    var id: i64 = 0;
    var data: u8[>..] = [];
    var out: u8[>..] = [];
    while ks_http1::pop_event(k, id, data) {
        if k == 28 {
            let nl = position(data[..], '\n');
            if nl > 0 {
                let head = data[..nl];
                let body = data[nl + 1..];
                let h = body_cache_put_inner(body, 2, true, true);
                out.clear();
                out.append(head);
                if h > 0 {
                    out.append(",\"rawHandle\":");
                    format_int(out, h);
                    out.append(",\"rawLen\":");
                    format_int(out, body.len);
                    out.push('}');
                } else {
                    out.append(",\"rawB64\":\"");
                    ks_sha::b64_encode(body, out);
                    out.append("\",\"rawLen\":");
                    format_int(out, body.len);
                    out.push('}');
                }
                post_event(6, id, out[..]);
                ks_linux::discard(out[..]);
                ks_linux::discard(data[..]);
                data.clear();
                continue;
            }
        }
        if k == 27 {
            let nl = position(data[..], '\n');
            if nl > 0 {
                let hdr = data[..nl];
                let body = data[nl + 1..];
                let h = body_cache_put_inner(body, 2, true, true);
                if h > 0 {
                    let meta = str(h, " ", body.len, " ", hdr);
                    post_event(20, id, meta[..]);
                } else {
                    post_event(19, id, body);
                }
                ks_linux::discard(data[..]);
                data.clear();
                continue;
            }
        }
        if k == 29 {
            let h = body_cache_put_inner(data[..], 2, true, false);
            if h > 0 {
                let meta = str(h, " ", data.len, " ", data.len, " 0");
                post_event(20, id, meta[..]);
                ks_linux::discard(data[..]);
                data.clear();
                continue;
            }
            k = 19;
        }
        post_event(k, id, data[..]);
        ks_linux::discard(data[..]);
        data.clear();
    }
}

// ------------------------------------------------------------ Async WebCrypto jobs
struct CryptoPending { id: i64 = 0, buf: PoolBuf = PoolBuf {}, request: i64 = 0 } // how much of buf comes before the bytes
struct ActiveCrypto { id: i64 = 0, fd: i64 = -1 }
var crypto_queue: CryptoPending[>..] = [];
var crypto_qhead: i64 = 0;
var crypto_active: ActiveCrypto[>..] = [];

fn crypto_clear_ep(jid: i64) {
    for i in crypto_active.len {
        if crypto_active[i].id == jid {
            let fd = crypto_active[i].fd;
            if fd >= 0 && fd < ep_mask.len {
                ep_mask[fd] = 0;
                ep_kind[fd] = 0;
            }
            let last = crypto_active.len - 1;
            if i != last { crypto_active[i] = crypto_active[last]; }
            crypto_active.pop();
            return;
        }
    }
}

fn crypto_start_queued() {
    while crypto_qhead < crypto_queue.len && ks_sha::jobs.len < 16 {
        let jid = crypto_queue[crypto_qhead].id;
        var buf = crypto_queue[crypto_qhead].buf;
        let request = crypto_queue[crypto_qhead].request;
        crypto_queue[crypto_qhead] = CryptoPending {};
        crypto_qhead += 1;
        if jid <= 0 {
            pbuf_free(buf);
            continue;
        }
        var payload: u8[>..] = [];
        if buf.off >= 0 && buf.len > 0 {
            payload.append(host_pool.items[buf.off..buf.off + buf.len]);
        }
        pbuf_free(buf);
        if ks_sha::start_job(jid, payload[..request], payload[request..]) == 0 {
            let jfd = ks_sha::jobs[ks_sha::jobs.len - 1].fd;
            crypto_active.push(ActiveCrypto { id: jid, fd: jfd });
            ep_set(jfd, EP_CRYPTO, ks_linux::EPOLLIN);
        } else {
            post_event(18, jid, "");
        }
    }
    if crypto_qhead >= crypto_queue.len {
        crypto_queue.clear();
        crypto_qhead = 0;
    } else if crypto_qhead >= 32 {
        let rem = crypto_queue.len - crypto_qhead;
        for i in rem { crypto_queue[i] = crypto_queue[crypto_qhead + i]; }
        crypto_queue.resize(rem);
        crypto_qhead = 0;
    }
}

fn drain_crypto_jobs() {
    loop {
        var out: u8[>..] = [];
        let jid = ks_sha::poll_jobs(out);
        if jid <= 0 { break; }
        crypto_clear_ep(jid);
        post_event(if starts_with(out[..], "+\n") { 22 } else { 18 }, jid, out[..]);
        crypto_start_queued();
    }
}

fn crypto_queue_job(id: i64, request: const u8[:], raw: const u8[:]) -> i64 {
    if crypto_qhead >= crypto_queue.len && ks_sha::jobs.len < 16 {
        if ks_sha::start_job(id, request, raw) < 0 { return -1; }
        let jfd = ks_sha::jobs[ks_sha::jobs.len - 1].fd;
        crypto_active.push(ActiveCrypto { id: id, fd: jfd });
        ep_set(jfd, EP_CRYPTO, ks_linux::EPOLLIN);
        return 0;
    }
    var buf = PoolBuf {};
    if !pbuf_fits(buf, request.len + raw.len) { return -1; }
    pbuf_append(buf, request);
    pbuf_append(buf, raw);
    crypto_queue.push(CryptoPending { id: id, buf: buf, request: request.len });
    return 0;
}

fn crypto_cancel_job(id: i64) {
    var i = crypto_qhead;
    while i < crypto_queue.len {
        if crypto_queue[i].id == id {
            pbuf_free(crypto_queue[i].buf);
            crypto_queue[i] = CryptoPending {};
            post_event(18, id, "");
            return;
        }
        i += 1;
    }
    for k in crypto_active.len {
        if crypto_active[k].id == id {
            let fd = crypto_active[k].fd;
            if fd >= 0 { ep_set(fd, 0, 0); }
            let last = crypto_active.len - 1;
            if k != last { crypto_active[k] = crypto_active[last]; }
            crypto_active.pop();
            ks_sha::cancel_job(id);
            post_event(18, id, "");
            crypto_start_queued();
            return;
        }
    }
}

fn flush_clients() {
    for i in clients.len {
        if clients[i].live && clients[i].out_off < clients[i].out_buf.len {
            client_flush(i);
        }
        if clients[i].live && clients[i].closing && clients[i].out_off >= clients[i].out_buf.len { drop_client(i, true); }
    }
}

// `due` is in tenths of a millisecond, or -1.
fn poll_event(due: i64) -> i64 {
    flush_clients();
    drain_http1_events();
    drain_crypto_jobs();
    var evs: i64[128] = [0; 128];
    while ev_head >= ev_queue.len {
        if pipe_mode_ended { return -1; }
        if watch_factory_rss && factory_pid > 0 {
            let w = ks_linux::wait4_nohang(factory_pid);
            if w == factory_pid || w == ks_linux::ECHILD { ks_linux::exit(70); }
        }
        let now = monotonic_ms();
        var timeout: i64 = -1;
        if due >= 0 {
            let rem = due - ks_linux::clock_ticks_100us();
            if rem <= 0 { return 0; }
            timeout = min(rem, 2147483647);
        }
        let h1_wait = ks_http1::tick(now);
        if h1_wait >= 0 && (timeout < 0 || h1_wait * 10 < timeout) {
            timeout = h1_wait * 10;
        }
        drain_http1_events();
        drain_crypto_jobs();
        if ev_head < ev_queue.len { break; }
        if watch_factory_rss && (timeout < 0 || timeout > 2500) { timeout = 2500; }
        let rc = ks_linux::epoll_wait(epoll_fd, evs[..], timeout);
        if rc < 0 { ks_linux::exit(70); }
        for i in rc {
            let ev = evs[i * 2];
            let udata = evs[i * 2 + 1];
            let kind = udata >> 32;
            let fd = udata & 0xffffffff;
            if kind == EP_SERVER {
                if (ev & ks_linux::EPOLLIN) != 0 { accept_clients(); }
            } else if kind == EP_CLIENT {
                let ci = find_client_by_fd(fd);
                if ci < 0 { continue; }
                if clients[ci].is_pipe {
                    if fd == PIPE_IN && ev != 0 { pipe_read(ci); }
                } else {
                    if (ev & ks_linux::EPOLLOUT) != 0 { client_flush(ci); }
                    if clients[ci].live && !clients[ci].closing && (ev & (ks_linux::EPOLLIN | ks_linux::EPOLLHUP | ks_linux::EPOLLERR)) != 0 {
                        client_read(ci);
                    }
                }
                if clients[ci].live && clients[ci].closing {
                    client_flush(ci);
                    if clients[ci].out_off >= clients[ci].out_buf.len || (ev & (ks_linux::EPOLLERR | ks_linux::EPOLLHUP)) != 0 {
                        drop_client(ci, true);
                    }
                }
            } else if kind == EP_PIPE_OUT {
                let ci = find_client_by_fd(PIPE_IN);
                if ci < 0 { continue; }
                if (ev & ks_linux::EPOLLOUT) != 0 { client_flush(ci); }
                if clients[ci].live && (ev & (ks_linux::EPOLLERR | ks_linux::EPOLLHUP)) != 0 {
                    pipe_stop(ci, "");
                }
                if clients[ci].live && clients[ci].closing && clients[ci].out_off >= clients[ci].out_buf.len {
                    drop_client(ci, true);
                }
            } else if kind == EP_PAGE {
                let pi = find_page_by_fd(fd);
                if pi < 0 { continue; }
                if (ev & ks_linux::EPOLLOUT) != 0 { page_flush(pi); }
                if pages[pi].live && pages[pi].fd == fd && (ev & (ks_linux::EPOLLIN | ks_linux::EPOLLHUP | ks_linux::EPOLLERR)) != 0 {
                    unblock_page(pi);
                    page_read(pi);
                }
            } else if kind == EP_HTTP1 {
                ks_http1::handle_fd(fd, ev);
            } else if kind == EP_WS {
                // Each message can be 64 MiB, so leave the others for later.
                if ks_http1::queued_bytes < EVENTS_HIGH { ks_http1::ws_handle_fd(fd, ev); }
            } else if kind == EP_CRYPTO {
                drain_crypto_jobs();
            }
        }
        for i in clients.len {
            if clients[i].live && clients[i].closing && clients[i].out_off >= clients[i].out_buf.len {
                drop_client(i, true);
            }
        }
        let after = monotonic_ms();
        if rc == 0 || after - last_h1_tick >= 500 {
            let _ = ks_http1::tick(after);
            last_h1_tick = after;
        }
        drain_http1_events();
        drain_crypto_jobs();
        if due >= 0 && ev_head >= ev_queue.len && ks_linux::clock_ticks_100us() >= due { return 0; }
    }
    return pop_host_event();
}

// ------------------------------------------------------------ Startup & factory launch
fn parse_env_range(name: const u8[:], lo: i64, hi: i64, val: i64&) -> bool {
    var s: u8[>..] = [];
    if !ks_linux::getenv(name, s) { return true; }
    if s.len == 0 || s[0] < '0' || s[0] > '9' { return false; }
    let v, ok = parse_int(s[..]);
    if !ok || v < lo || v > hi { return false; }
    val = v;
    return true;
}

fn beside_exe(name: const u8[:], out: u8[>..]&) -> bool {
    var exe: u8[>..] = [];
    if !ks_linux::readlink("/proc/self/exe", exe) { return false; }
    let slash = rfind(exe[..], "/");
    if slash < 0 { return false; }
    out.clear();
    out.append(exe[..slash + 1]);
    out.append(name);
    return true;
}

fn read_options() {
    ensure_default_paths();
    let n = raw_opts_off.len;
    for i in n {
        let a = raw_opts_buf[raw_opts_off[i]..raw_opts_off[i] + raw_opts_len[i]];
        if a == "--remote-debugging-pipe" { pipe_mode_enabled = true; }
        if a == "about:blank" { pipe_startup_page = true; }
    }
    if pipe_mode_enabled {
        let _ = beside_exe("ks-engine", host_program);
        let _ = beside_exe("assets", host_assets);
    }
    var i: i64 = 0;
    while i + 1 < n {
        let opt = raw_opts_buf[raw_opts_off[i]..raw_opts_off[i] + raw_opts_len[i]];
        let val = raw_opts_buf[raw_opts_off[i + 1]..raw_opts_off[i + 1] + raw_opts_len[i + 1]];
        if opt == "--assets" {
            host_assets.clear();
            host_assets.append(val);
            i += 2;
        } else if opt == "--engine" {
            host_program.clear();
            host_program.append(val);
            i += 2;
        } else if pipe_mode_enabled {
            i += 1;
        } else if opt == "--port" {
            let v, ok = parse_int(val);
            if ok { listen_port = v; }
            i += 2;
        } else if opt == "--host" && val == "127.0.0.1" {
            i += 2;
        } else {
            write_stderr("ks-serve: invalid argument ");
            write_stderr(opt);
            write_stderr("\n");
            ks_linux::exit(1);
        }
    }
}

fn start_host() -> i64 {
    read_options();
    if pipe_mode_enabled && !check_pipe() { return -1; }
    ks_linux::ignore_sig(ks_linux::SIGPIPE);
    let _ = ks_linux::prctl(ks_linux::PR_SET_THP_DISABLE, 1);

    var origins: u8[>..] = [];
    if ks_linux::getenv("KS_FIXTURE_ORIGINS", origins) {
        if !ks_http1::set_allowed_origins(origins[..]) {
            write_stderr("KS_FIXTURE_ORIGINS requires comma-separated HTTP(S) origins on loopback or under .test or .localhost\n");
            return -1;
        }
    }
    var authority: u8[>..] = [];
    if ks_linux::getenv("KS_FIXTURE_CA", authority) {
        var pem: u8[>..] = [];
        if !ks_http1::filtered || !ks_linux::read_file_raw(authority[..], pem) || !ks_tls::trust(pem[..]) {
            write_stderr("KS_FIXTURE_CA requires KS_FIXTURE_ORIGINS and a PEM file with one certificate authority\n");
            return -1;
        }
    }
    var choosers: u8[>..] = [];
    if ks_linux::getenv("KS_FIXTURE_H2", choosers) {
        if !ks_http1::filtered || !ks_http1::set_choosers(choosers[..]) {
            write_stderr("KS_FIXTURE_H2 requires KS_FIXTURE_CA and comma-separated HTTPS origins listed in KS_FIXTURE_ORIGINS\n");
            return -1;
        }
    }
    var proxy: u8[>..] = [];
    if ks_linux::getenv("KS_FIXTURE_PROXY", proxy) {
        if !ks_http1::filtered || !ks_http1::set_proxy(proxy[..]) {
            write_stderr("KS_FIXTURE_PROXY requires KS_FIXTURE_ORIGINS and rules like *.example.test=ORIGIN with an origin listed there\n");
            return -1;
        }
    }
    if !parse_env_range("KS_MAX_ENGINES", 1, 2147483647, max_engines) ||
       !parse_env_range("KS_MAX_PAGE_BYTES", 1024, 2147483647, max_page_bytes) {
        write_stderr("Invalid native engine limit\n");
        return -1;
    }

    var tmpdir: u8[>..] = [];
    if !ks_linux::getenv("TMPDIR", tmpdir) || tmpdir.len == 0 {
        tmpdir.clear();
        tmpdir.append("/tmp");
    }
    var dir: u8[>..] = [];
    var made = false;
    var rnd: u8[4] = [0; 4];
    for attempt in 32 {
        let _ = ks_linux::getrandom(rnd[..]);
        dir.clear();
        dir.append(tmpdir[..]);
        dir.append("/ks-engine-");
        format_int(dir, ks_linux::getpid());
        dir.push('-');
        let tag = ((rnd[0] as i64) << 16) | ((rnd[1] as i64) << 8) | (rnd[2] as i64) | attempt;
        format_int(dir, tag);
        if ks_linux::mkdir(dir[..], 448) == 0 { made = true; break; }
    }
    if !made {
        write_stderr("ks-serve: cannot create temp socket dir\n");
        return -1;
    }
    host_socket_path.clear();
    host_socket_path.append(dir[..]);
    host_socket_path.append("/engine");

    var in_pipe: i32[2] = [-1, -1];
    var out_pipe: i32[2] = [-1, -1];
    if ks_linux::pipe2(in_pipe, ks_linux::O_CLOEXEC) < 0 || ks_linux::pipe2(out_pipe, ks_linux::O_CLOEXEC) < 0 {
        write_stderr("ks-serve: pipe failed\n");
        return -1;
    }

    var child_env: u8[>..] = [];
    let limit_names: const u8[:][5] = [
        "KS_PAGE_RSS_MIB", "KS_FACTORY_RSS_MIB", "KS_BROWSER_RSS_MIB",
        "KS_PAGE_CPU_SECONDS", "KS_PAGE_WALL_SECONDS"
    ];
    for name in limit_names {
        var val: u8[>..] = [];
        if ks_linux::getenv(name, val) {
            child_env.append(name);
            child_env.push('=');
            child_env.append(val[..]);
            child_env.push(0);
        }
    }
    var abuf: u8[>..] = [];
    abuf.append(host_program[..]); abuf.push(0);
    abuf.append("--from"); abuf.push(0);
    abuf.append(host_socket_path[..]); abuf.push(0);
    abuf.append(host_assets[..]); abuf.push(0);

    let pid = ks_linux::fork();
    if pid < 0 {
        write_stderr("ks-serve: fork failed\n");
        return -1;
    }
    if pid == 0 {
        let _ = ks_linux::dup2(in_pipe[0] as i64, 0);
        let _ = ks_linux::dup2(out_pipe[1] as i64, 1);
        let _ = ks_linux::ksl_execve(host_program[..], abuf[..], child_env[..]);
        write_stderr("ks-serve: execve failed\n");
        ks_linux::exit(127);
    }
    let _ = ks_linux::close(in_pipe[0] as i64);
    let _ = ks_linux::close(out_pipe[1] as i64);
    factory_pid = pid;
    factory_stdin = in_pipe[1] as i64;
    factory_stdout = out_pipe[0] as i64;

    if !pipe_mode_enabled {
        server_fd = ks_linux::socket(ks_linux::AF_INET, ks_linux::SOCK_STREAM | ks_linux::SOCK_NONBLOCK | ks_linux::SOCK_CLOEXEC);
        if server_fd < 0 { write_stderr("ks-serve: socket failed\n"); return -1; }
        let _ = ks_linux::setsockopt_i32(server_fd, ks_linux::SOL_SOCKET, ks_linux::SO_REUSEADDR, 1);
        var addr: u8[16] = [0; 16];
        ks_linux::sockaddr_in4(127, 0, 0, 1, listen_port, addr);
        if ks_linux::bind(server_fd, addr[..]) < 0 || ks_linux::listen(server_fd, 64) < 0 {
            write_stderr("ks-serve: listen failed\n");
            return -1;
        }
        var bound: u8[16] = [0; 16];
        if ks_linux::getsockname(server_fd, bound[..]) >= 4 {
            listen_port = ((bound[2] as i64) << 8) | (bound[3] as i64);
        }
    }

    epoll_fd = ks_linux::epoll_create();
    if epoll_fd < 0 { write_stderr("ks-serve: epoll_create failed\n"); return -1; }
    if server_fd >= 0 { ep_set(server_fd, EP_SERVER, ks_linux::EPOLLIN); }
    ks_http1::init(epoll_fd, EP_HTTP1, EP_WS);

    set_current_bytes(host_assets[..]);
    return 0;
}

// ------------------------------------------------------------ File & Utility Ops
fn mkdir_p(path: const u8[:], mode: i64) -> bool {
    if path.len == 0 || path.len >= 4096 { return false; }
    for i in 1..path.len {
        if path[i] == '/' {
            let rc = ks_linux::mkdir(path[..i], mode);
            if rc < 0 && rc != ks_linux::EEXIST { return false; }
        }
    }
    let rc = ks_linux::mkdir(path, mode);
    return rc == 0 || rc == ks_linux::EEXIST;
}

// A line of JSON that says where the file goes, then its bytes.
fn handle_download(data: const u8[:]) -> i64 {
    let nl = position(data, '\n');
    if nl <= 0 { return -1; }
    let body = data[nl + 1..];
    var doc: json::Node[>..] = [];
    var dec: u8[>..] = [];
    let root, parsed = ks_json_parse(data[..nl], doc, dec);
    if !parsed || !root { return -1; }
    let dn = json::member(root, "dir");
    if !dn { return -1; }
    let fn_n = json::member(root, "file");
    if !fn_n { return -1; }
    let dir, ok1 = json::as_string(dn);
    let file, ok2 = json::as_string(fn_n);
    if !ok1 || !ok2 || file.len == 0 || file == "." || file == ".." { return -1; }
    if position(file, '/') >= 0 { return -1; }
    if !mkdir_p(dir, 448) { return -1; }
    var path: u8[>..] = [];
    path.append(dir);
    path.push('/');
    path.append(file);
    // Never over a file that is there, nor through a link.
    let fd = ks_linux::open_new(path[..], 384);
    if fd == ks_linux::EEXIST { return -17; }
    if fd < 0 { return -1; }
    let ok = ks_linux::write_all(fd, body);
    let rc = ks_linux::close(fd);
    return if ok && rc == 0 { 0 } else { -1 };
}

fn handle_list_dir(path: const u8[:]) -> i64 {
    let fd = ks_linux::open_dir(path);
    if fd < 0 { return -1; }
    var out: u8[>..] = [];
    out.push('[');
    var first = true;
    var buf: u8[8192] = [0; 8192];
    loop {
        let n = ks_linux::getdents64(fd, buf[..]);
        if n <= 0 { break; }
        var pos: i64 = 0;
        while pos + 19 <= n {
            let reclen = binary::u16le(buf[..], pos + 16) as i64;
            if reclen <= 19 || pos + reclen > n { break; }
            var end = pos + 19;
            while end < pos + reclen && buf[end] != 0 { end += 1; }
            let name = buf[pos + 19..end];
            pos += reclen;
            if name.len == 0 || name == "." || name == ".." { continue; }
            if !utf8_valid_strict(name) { continue; }
            var child: u8[>..] = [];
            child.append(path);
            child.push('/');
            child.append(name);
            let mode, _sz, ok = ks_linux::lstat_info(child[..]);
            if !ok { continue; }
            let ft = mode & ks_linux::S_IFMT;
            if ft != ks_linux::S_IFDIR && ft != ks_linux::S_IFREG { continue; }
            if !first { out.push(','); }
            first = false;
            out.push('[');
            append_json_escaped(out, name);
            if ft == ks_linux::S_IFDIR { out.append(",true]"); }
            else { out.append(",false]"); }
        }
    }
    let _ = ks_linux::close(fd);
    out.push(']');
    set_current_bytes(out[..]);
    return -2;
}

// System font lookup via fc-match subprocess (mirrors host/fonts.mjs, zero C fontconfig).
fn lookup_system_font(cp: i64, bold: bool, emoji: bool, mono: bool, out: u8[>..]&) -> bool {
    if cp < 0 || cp > 0x10ffff { return false; }
    var p: i32[2] = [-1, -1];
    if ks_linux::pipe2(p, ks_linux::O_CLOEXEC) < 0 { return false; }
    var pat: u8[>..] = [];
    if mono { pat.append(if bold { "monospace:bold" } else { "monospace" }); }
    else if emoji { pat.append("emoji"); }
    else { pat.append(if bold { ":scalable=true:bold" } else { ":scalable=true" }); }
    pat.append(":charset=");
    let hex: const u8[:] = "0123456789abcdef";
    var started = false;
    var sh: i64 = 20;
    while sh >= 0 {
        let d = (cp >> sh) & 15;
        if d != 0 || started || sh == 0 {
            pat.push(hex[d]);
            started = true;
        }
        sh -= 4;
    }
    var abuf: u8[>..] = [];
    abuf.append("/usr/bin/fc-match"); abuf.push(0);
    abuf.append("-f"); abuf.push(0);
    abuf.append("%{weight}|%{index}|%{file}\n"); abuf.push(0);
    abuf.append(pat[..]); abuf.push(0);

    let pid = ks_linux::fork();
    if pid < 0 {
        let _ = ks_linux::close(p[0] as i64);
        let _ = ks_linux::close(p[1] as i64);
        return false;
    }
    if pid == 0 {
        let _ = ks_linux::close(p[0] as i64);
        let _ = ks_linux::dup2(p[1] as i64, 1);
        let nullfd = ks_linux::open_rw("/dev/null");
        if nullfd >= 0 {
            let _ = ks_linux::dup2(nullfd, 0);
            let _ = ks_linux::dup2(nullfd, 2);
            let _ = ks_linux::close(nullfd);
        }
        let _ = ks_linux::execve_inherit("/usr/bin/fc-match", abuf[..]);
        ks_linux::exit(127);
    }
    let _ = ks_linux::close(p[1] as i64);
    var res: u8[>..] = [];
    var tmp: u8[1024] = [0; 1024];
    loop {
        let n = ks_linux::read(p[0] as i64, tmp[..]);
        if n <= 0 { break; }
        res.append(tmp[..n]);
        if res.len > 4096 { break; }
    }
    let _ = ks_linux::close(p[0] as i64);
    let _ = ks_linux::wait4_block(pid);
    let nl = position(res[..], '\n');
    let line = if nl >= 0 { res[..nl] } else { res[..] };
    let bar1 = position(line, '|');
    if bar1 <= 0 { return false; }
    let rest1 = line[bar1 + 1..];
    let bar2 = position(rest1, '|');
    if bar2 <= 0 { return false; }
    let weight, okw = parse_int(line[..bar1]);
    let index, oki = parse_int(rest1[..bar2]);
    let fpath = rest1[bar2 + 1..];
    if !okw || !oki { return false; }
    if !starts_with(fpath, "/usr/share/fonts/") && !starts_with(fpath, "/usr/local/share/fonts/") {
        return false;
    }
    out.push(if weight >= 180 { '1' } else { '0' });
    out.push('|');
    format_int(out, index & 0xffff);
    out.push('|');
    out.append(fpath);
    return true;
}

// ------------------------------------------------------------ transport(op, id, data)
fn parse_leading_u32(s: const u8[:]) -> i64, i64 {
    var pos: i64 = 0;
    var val: i64 = 0;
    while pos < s.len && s[pos] >= '0' && s[pos] <= '9' {
        val = val * 10 + ((s[pos] - '0') as i64);
        pos += 1;
    }
    return val, pos;
}

fn transport(op: i64, id: i64, data: const u8[:]) -> i64 {
    clear_payload();

    if op == -1 {
        raw_opts_off.push(raw_opts_buf.len);
        raw_opts_len.push(data.len);
        raw_opts_buf.append(data);
        return 0;
    }
    if op == 0 { return start_host(); }
    if op == 1 {
        var ready: u8[1] = [0];
        let n = ks_linux::read(factory_stdout, ready[..]);
        if factory_stdout >= 0 { let _ = ks_linux::close(factory_stdout); factory_stdout = -1; }
        if n != 1 {
            write_stderr("ks-serve: engine did not start\n");
            return -1;
        }
        var env_tmp: u8[>..] = [];
        watch_factory_rss = ks_linux::getenv("KS_BROWSER_RSS_MIB", env_tmp);
        if pipe_mode_enabled {
            open_pipe();
            return 0;
        }
        var banner: u8[>..] = [];
        banner.append("kitesurf-goose listening on ws://127.0.0.1:");
        format_int(banner, listen_port);
        banner.append("/devtools/browser\n");
        let _ = ks_linux::write_all(1, banner[..]);
        return 0;
    }
    if op == 2 { return poll_event(id); }
    if op == 31 {
        drain_http1_events();
        drain_crypto_jobs();
        return pop_host_event();
    }
    if op == 3 || op == 4 {
        let ci = find_client_idx(id);
        if ci >= 0 && clients[ci].ws_open && !clients[ci].closing {
            if op == 4 {
                if clients[ci].out_off < clients[ci].out_buf.len { client_flush(ci); }
                if !clients[ci].is_pipe {
                    let code: u8[2] = [0x03, 0xE8];
                    ws_send_frame(ci, 8, code[..]);
                }
                clients[ci].closing = true;
                if clients[ci].out_off >= clients[ci].out_buf.len { drop_client(ci, false); }
            } else {
                ws_queue_frame(ci, 1, data);
                pace_page(ci);
            }
        }
        return 0;
    }
    if op == 5 { return open_page(id != 0); }
    if op == 32 {
        if pages_active + reserved_pages >= max_engines { return -1; }
        reserved_pages += 1;
        return 0;
    }
    if op == 33 {
        if reserved_pages > 0 { reserved_pages -= 1; }
        return 0;
    }
    if op == 6 {
        let pi = find_page_idx(id);
        if pi >= 0 {
            wire_tmp.clear();
            wire_tmp.append(data);
            wire_tmp.push('\n');
            if !send_wire_tmp(pi) { return -1; }
        }
        return 0;
    }
    if op == 34 { return body_cache_put_ex(data, id, false); }
    if op == 60 { // the bytes of this event go on to a page, behind another line
        let pi = find_page_idx(id);
        return if pi < 0 { 0 } else { page_send_raw(pi, data, raw_payload[..]) };
    }
    if op == 61 { set_current_bytes(raw_payload[..]); return -3; }
    if op == 35 {
        let pi = find_page_idx(id);
        if pi < 0 { return 0; }
        if data.len > 0 && data[0] == '{' { // no handle: the bytes follow the header
            let nl = position(data, '\n');
            return if nl < 0 { -1 } else { page_send_raw(pi, data[..nl + 1], data[nl + 1..]) };
        }
        let handle, pos = parse_leading_u32(data);
        if pos == 0 || pos + 2 > data.len || data[pos] != '{' { return -1; }
        let hdr = data[pos..];
        if hdr.len < 2 || hdr[hdr.len - 2] != '}' || hdr[hdr.len - 1] != '}' { return -1; }
        var mode: i64 = 0;
        var b = PoolBuf {};
        if (handle & 0x80000000) != 0 {
            let es = expr_cache_slot(handle);
            if es < 0 { return -1; }
            b = expr_cache[es].buf;
        } else {
            let bs = body_cache_slot(handle);
            if bs < 0 { return -1; }
            b = body_cache[bs].buf;
            mode = body_cache[bs].mode;
        }
        let can_ref = mode == 2 && b.len > 128 && b.len <= 262144 && handle > 0 && (handle & 0x80000000) == 0 &&
            starts_with(hdr, "{\"t\":\"fetched\",") && !bytes_contains(hdr, "\"raw\"") && !bytes_contains(hdr, "\"buffer\"");
        let rslot = handle & 511;
        wire_tmp.clear();
        if can_ref && pages[pi].sent_body[rslot] == handle {
            let sep: const u8[:] = if hdr.len >= 3 && hdr[hdr.len - 3] == '{' { "" } else { "," };
            wire_tmp.append(hdr[..hdr.len - 2]);
            wire_tmp.append(sep);
            wire_tmp.append("\"bodyRef\":");
            format_int(wire_tmp, handle);
            wire_tmp.append("}}\n");
            return if send_wire_tmp(pi) { 0 } else { -1 };
        }
        if can_ref {
            let sep: const u8[:] = if hdr.len >= 3 && hdr[hdr.len - 3] == '{' { "" } else { "," };
            wire_tmp.append("#B ");
            format_int(wire_tmp, b.len);
            wire_tmp.push(' ');
            wire_tmp.append(hdr[..hdr.len - 2]);
            wire_tmp.append(sep);
            wire_tmp.append("\"bodyId\":");
            format_int(wire_tmp, handle);
            wire_tmp.append("}}\n");
            wire_tmp.append(host_pool.items[b.off..b.off + b.len]);
            if send_wire_tmp(pi) {
                pages[pi].sent_body[rslot] = handle;
                return 0;
            }
            return -1;
        }
        if mode != 0 {
            wire_tmp.append("#B ");
            format_int(wire_tmp, b.len);
            wire_tmp.push(' ');
            wire_tmp.append(hdr[..hdr.len - 2]);
            wire_tmp.append(if mode == 1 { ",\"raw\":\"body\"}}\n" } else { "}}\n" });
            wire_tmp.append(host_pool.items[b.off..b.off + b.len]);
        } else {
            wire_tmp.append(hdr[..hdr.len - 2]);
            wire_tmp.append(",\"body\":");
            wire_tmp.append(host_pool.items[b.off..b.off + b.len]);
            wire_tmp.append("}}\n");
        }
        return if send_wire_tmp(pi) { 0 } else { -1 };
    }
    if op == 36 {
        let pi = find_page_idx(id);
        if pi < 0 { return 0; }
        let handle, pos = parse_leading_u32(data);
        if pos == 0 || pos + 2 > data.len || data[pos] != '{' { return -1; }
        let hdr = data[pos..];
        if hdr.len < 3 || hdr[hdr.len - 2] != '}' || hdr[hdr.len - 1] != '}' { return -1; }
        var b = PoolBuf {};
        var raw = PoolBuf {};
        if (handle & 0x80000000) != 0 {
            let es = expr_cache_slot(handle);
            if es < 0 { return -1; }
            b = expr_cache[es].buf;
            raw = expr_cache[es].raw;
        } else {
            let bs = body_cache_slot(handle);
            if bs < 0 || body_cache[bs].mode != 0 { return -1; }
            b = body_cache[bs].buf;
        }
        wire_tmp.clear();
        if raw.off >= 0 && raw.len > 0 && hdr.len >= 16 && hdr[..16] == "{\"t\":\"cdp\",\"id\":" {
            wire_tmp.append("#E ");
            format_int(wire_tmp, raw.len);
            wire_tmp.push(' ');
            wire_tmp.append(hdr);
            wire_tmp.push('\n');
            wire_tmp.append(host_pool.items[raw.off..raw.off + raw.len]);
            return if send_wire_tmp(pi) { 0 } else { -1 };
        }
        wire_tmp.append(hdr[..hdr.len - 2]);
        if hdr[hdr.len - 3] == '{' { wire_tmp.append("\"expression\":"); }
        else { wire_tmp.append(",\"expression\":"); }
        wire_tmp.append(host_pool.items[b.off..b.off + b.len]);
        wire_tmp.append("}}\n");
        return if send_wire_tmp(pi) { 0 } else { -1 };
    }
    if op == 38 {
        var b = PoolBuf {};
        if (id & 0x80000000) != 0 {
            let es = expr_cache_slot(id);
            if es < 0 { return -1; }
            b = expr_cache[es].buf;
        } else {
            let bs = body_cache_slot(id);
            if bs < 0 || body_cache[bs].mode != 0 { return -1; }
            b = body_cache[bs].buf;
        }
        set_current_bytes(host_pool.items[b.off..b.off + b.len]);
        return -2;
    }
    if op == 45 { body_cache_retain(id); return 0; }
    if op == 46 { body_cache_release(id); return 0; }
    if op == 43 {
        let bs = body_cache_slot(id);
        if bs < 0 || body_cache[bs].mode != 2 { return -1; }
        let b = body_cache[bs].buf;
        set_current_bytes(host_pool.items[b.off..b.off + b.len]);
        return -3;
    }
    if op == 44 {
        let ci = find_client_idx(id);
        if ci >= 0 && clients[ci].ws_open && !clients[ci].closing && data.len > 0 {
            var p: i64 = 0;
            while p < data.len {
                let nl = position(data[p..], '\n');
                let flen = if nl >= 0 { nl } else { data.len - p };
                if flen > 0 { ws_queue_frame(ci, 1, data[p..p + flen]); }
                if nl < 0 { break; }
                p += nl + 1;
            }
            pace_page(ci);
        }
        return 0;
    }
    if op == 39 {
        let page_id = id >> 1;
        let streaming = (id & 1) != 0;
        let pi = find_page_idx(page_id);
        if pi < 0 { return 0; }
        let nl = position(data, '\n');
        if nl <= 0 { return -1; }
        let hdr = data[..nl];
        if hdr.len < 2 || hdr[0] != '{' || hdr[hdr.len - 1] != '}' { return -1; }
        var raw = data[nl + 1..];
        if raw.len >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF { raw = raw[3..]; }
        if streaming && raw.len > 0 && raw[raw.len - 1] == '\r' { return -1; }
        if !utf8_valid_strict(raw) { return -1; }
        var wire: u8[>..] = [];
        wire.append(hdr[..hdr.len - 1]);
        wire.append(",\"html\":");
        append_json_escaped(wire, raw);
        wire.append("}\n");
        return if send_wire(pi, wire) { 0 } else { -1 };
    }
    if op == 37 {
        let page_id = id >> 2;
        let is_end = (id & 1) != 0;
        let is_raw = (id & 2) != 0;
        let pi = find_page_idx(page_id);
        if pi < 0 { return 0; }
        let nl = position(data, '\n');
        if nl <= 0 { return -1; }
        let loader = data[..nl];
        let txt = data[nl + 1..];
        if is_raw {
            if !is_end && txt.len > 0 && txt[txt.len - 1] == '\r' { return -1; }
            if !utf8_valid_strict(txt) { return -1; }
        } else if utf8_has_surrogate(txt) { return -1; }
        var wire: u8[>..] = [];
        wire.append("{\"t\":\"fetched\",\"id\":-1,\"r\":{\"documentStream\":");
        append_json_escaped(wire, loader);
        wire.append(",\"text\":");
        append_json_escaped(wire, txt);
        wire.append(if is_end { ",\"end\":true}}\n" } else { ",\"end\":false}}\n" });
        return if send_wire(pi, wire) { 0 } else { -1 };
    }
    if op == 7 {
        let pi = find_page_idx(id);
        if pi >= 0 { drop_page(pi); }
        return 0;
    }
    if op == 8 { // the body, if there is one, follows the line
        let nl = position(data, '\n');
        return if nl < 0 { ks_http1::send_request_json(data, "", false) } else { ks_http1::send_request_json(data[..nl], data[nl + 1..], true) };
    }
    if op == 9 { return ks_http1::cancel(id); }
    if op == 22 { return ks_http1::read_more(id); }
    if op == 16 { return ks_http1::ws_open_json(data); }
    if op == 17 { return ks_http1::ws_send(id, false, data); }
    if op == 18 { return ks_http1::ws_send(id, true, data[1..]); } // after an empty header
    if op == 19 {
        let sp = position(data, ' ');
        let code_str = if sp >= 0 { data[..sp] } else { data };
        let reason = if sp >= 0 { data[sp + 1..] } else { "" };
        let code, ok = parse_int(code_str);
        return ks_http1::ws_close(id, if ok { code } else { ks_http1::NO_CODE }, reason);
    }
    if op == 21 {
        var r: u8[16] = [0; 16];
        let _ = ks_linux::getrandom(r[..]);
        r[6] = (r[6] & 0x0F) | 0x40;
        r[8] = (r[8] & 0x3F) | 0x80;
        let hex: const u8[:] = "0123456789ABCDEF";
        var uuid: u8[32] = [0; 32];
        for i in 16 {
            uuid[i * 2] = hex[(r[i] >> 4) as i64];
            uuid[i * 2 + 1] = hex[(r[i] & 15) as i64];
        }
        set_current_bytes(uuid[..]);
        return -2;
    }
    if op == 20 {
        var touch: u8[>..] = [];
        if !ks_linux::getenv("KS_TOUCH", touch) { return 0; }
        let v, ok = parse_int(touch[..]);
        return if ok { v } else { 0 };
    }
    if op == 24 {
        var out: u8[>..] = [];
        if !ks_sha::digest_b64(id, data, out) { return -1; }
        set_current_bytes(out[..]);
        return -2;
    }
    if op == 26 {
        if data.len == 0 { return 1; }
        var out: u8[>..] = [];
        if ks_sha::crypto_op(data, "", out) { set_current_bytes(out[..]); }
        return -2;
    }
    if op == 41 { return crypto_queue_job(id, data, ""); }
    if op == 62 || op == 63 { // the same with bytes behind the request, or with those of this event
        let nl = position(data, '\n');
        let request = if nl < 0 { data } else { data[..nl] };
        let raw = if nl < 0 { raw_payload[..] } else { data[nl + 1..] };
        if op == 63 { return crypto_queue_job(id, request, raw); }
        var out: u8[>..] = [];
        if ks_sha::crypto_op(request, raw, out) { set_current_bytes(out[..]); }
        return -3;
    }
    if op == 42 { crypto_cancel_job(id); return 0; }
    if op == 25 {
        var out: u8[>..] = [];
        if ks_intl::dispatch(data, out) { set_current_bytes(out[..]); }
        return -2;
    }
    if op == 23 {
        var out: u8[>..] = [];
        if lookup_system_font(id >> 3, (id & 1) != 0, (id & 2) != 0, (id & 4) != 0, out) {
            set_current_bytes(out[..]);
        }
        return -2;
    }
    if op == 30 { return handle_list_dir(data); }
    if op == 10 || op == 11 || op == 27 {
        var path: u8[>..] = [];
        if op == 11 {
            path.append(data);
        } else {
            ensure_default_paths();
            path.append(host_assets[..]);
            path.append(if op == 10 { "/editing.js" } else { "/scene_host.wasm" });
        }
        var raw: u8[>..] = [];
        if !ks_linux::read_file_raw(path[..], raw) {
            // -4: a file that was chosen isn't there at all.
            let _, _, there = ks_linux::lstat_info(path[..]);
            return if op == 11 && !there { -4 } else { -1 };
        }
        if op == 10 {
            set_current_bytes(raw[..]);
        } else {
            var b64: u8[>..] = [];
            ks_sha::b64_encode(raw[..], b64);
            set_current_bytes(b64[..]);
        }
        return -2;
    }
    if op == 14 || op == 15 {
        let pi = find_page_idx(id);
        if pi < 0 || pages[pi].reply.len == 0 { return -1; }
        let b = pages[pi].reply;
        let is_str = pages[pi].string_reply;
        if op == 15 {
            set_current_bytes(host_pool.items[b.off..b.off + b.len]);
            pbuf_free(pages[pi].reply);
            pages[pi].string_reply = false;
            return -2;
        }
        let cid, pos = parse_leading_u32(data);
        let ci = find_client_idx(cid);
        if ci >= 0 && clients[ci].ws_open && !clients[ci].closing && pos < data.len && data[pos] == '{' {
            let hdr = data[pos..];
            if hdr.len > 0 {
                ws_send_reply(ci, hdr[..hdr.len - 1], if is_str { STRING_PREFIX } else { IMAGE_PREFIX }, b, if is_str { "\"}}}" } else { "\"}}" });
                pbuf_free(pages[pi].reply);
                pages[pi].string_reply = false;
                pace_page(ci);
                return 0;
            }
        }
        pbuf_free(pages[pi].reply);
        pages[pi].string_reply = false;
        return 0;
    }
    if op == 13 { return handle_download(data); }
    if op == 12 {
        var out: u8[>..] = [];
        if ks_intl::domain_ascii(data, id != 0, out) { set_current_bytes(out[..]); }
        return -2;
    }
    return 0;
}
