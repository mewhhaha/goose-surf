// Nonblocking loopback transports for the Linux host.
namespace ks_http1;

import ks_linux;
import ks_tls;
import ks_http2;
import ks_codecs_bridge;
import std;
import binary;
import json;
import base64;

const MAX_HEAD: i64 = 65536;
const MAX_BODY: i64 = 67108864;
const IDLE_MS: i64 = 2000;
const REQ_TIMEOUT_MS: i64 = 60000;
const MAX_IDLE: i64 = 384;
const MAX_ACTIVE: i64 = 512;
const PER_ORIGIN: i64 = 24;

var poll_fd: i64 = -1;
var http_tag: i64 = 0;
var ws_tag: i64 = 0;

fn init(epfd: i64, tag_http1: i64, tag_ws: i64) {
    poll_fd = epfd;
    http_tag = tag_http1;
    ws_tag = tag_ws;
}

// Goose's reusable[] lowering disables sparse data stacks. Keep ordinary
// growable storage and recycle contiguous spans, merging adjacent holes.
struct Span { start: i64, end: i64 }
var pool: u8[>..] = [];
var holes: Span[>..] = [];

// The pool must not outgrow its 4 GiB data stack: that would end the process.
// The last GiB is for queued events, which don't stay.
const POOL_MAX: i64 = 3221225472;
fn has_span(n: i64) -> bool {
    if pool.len + n <= POOL_MAX { return true; }
    for h in holes { if h.end - h.start >= n { return true; } }
    return false;
}
fn extend_pool(end: i64) {
    while pool.len < end { pool.append(scratch[..min(end - pool.len, scratch.len)]); }
}
fn reserve_span(n: i64) -> i64 {
    if n == 0 { return 0; }
    for i in holes.len {
        let start = holes[i].start;
        if holes[i].end - start < n { continue; }
        holes[i].start += n;
        if holes[i].start == holes[i].end { remove_at(holes, i); }
        return start;
    }
    var start = pool.len;
    if holes.len > 0 && holes[holes.len-1].end == start {
        start = holes[holes.len-1].start;
        holes.pop();
    }
    extend_pool(start + n);
    return start;
}
fn recycle_span(start: i64, n: i64) {
    if n <= 0 { return; }
    let end = start + n;
    var i = 0;
    while i < holes.len && holes[i].start < start { i += 1; }
    if i > 0 && holes[i-1].end == start {
        holes[i-1].end = end;
        if i < holes.len && holes[i].start == end {
            holes[i-1].end = holes[i].end;
            remove_at(holes, i);
        }
    } else if i < holes.len && holes[i].start == end { holes[i].start = start; }
    else { insert_at(holes, i, Span { start, end }); }
}
// Give the memory back after large bodies.
fn shrink_pool() {
    if holes.len == 0 { return; }
    for h in holes { ks_linux::discard(pool[h.start..h.end]); }
    let last = holes[holes.len-1];
    if last.end != pool.len || last.end - last.start < 1048576 { return; }
    pool.resize(last.start);
    holes.pop();
}
fn grow(b: Buf&, cap: i64) {
    if b.cap != 0 {
        if b.start + b.cap == pool.len {
            extend_pool(b.start + cap);
            b.cap = cap;
            return;
        }
    }
    let dst = reserve_span(cap);
    if b.len > 0 { pool[dst..dst + b.len].move_from(pool[b.start..b.start + b.len]); }
    recycle_span(b.start, b.cap);
    b.start = dst;
    b.cap = cap;
}

fn hold_span(data: const u8[:]) -> i64 {
    if data.len == 0 { return 0; }
    let dst = reserve_span(data.len);
    pool[dst..dst + data.len].move_from(data);
    return dst;
}

struct Event { kind: i64, id: i64, start: i64, len: i64 }
var queue: Event[>..] = [];
var front: i64 = 0;
var queued_bytes: i64 = 0;

fn post(kind: i64, id: i64, data: const u8[:]) {
    let start = hold_span(data);
    queue.push(Event { kind, id, start, data.len });
    queued_bytes += data.len;
}

fn pop_event(out_kind: i64&, out_id: i64&, out_data: u8[>..]&) -> bool {
    if front == queue.len { return false; }
    let ev = queue[front];
    out_kind = ev.kind;
    out_id = ev.id;
    out_data.clear();
    if ev.len > 0 {
        out_data.append(pool[ev.start..ev.start + ev.len]);
        recycle_span(ev.start, ev.len);
        queued_bytes -= ev.len;
    }
    front += 1;
    if front == queue.len { queue.clear(); front = 0; }
    return true;
}

// Sockets and queued events own disjoint spans of the reusable byte pool.
struct Buf { start: i64 = 0, cap: i64 = 0, len: i64 = 0 }
fn bytes(b: Buf) -> u8[:] { return pool[b.start..b.start + b.len]; }
fn release(b: Buf&) {
    if b.cap > 0 { recycle_span(b.start, b.cap); }
    b = Buf {};
}
fn add(b: Buf&, data: const u8[:]) {
    let n = b.len + data.len;
    if n > b.cap { grow(b, next_pow2(n)); }
    if data.len > 0 { pool[b.start + b.len..b.start + n].move_from(data); }
    b.len = n;
}
fn fits(b: Buf, extra: i64) -> bool { return b.len + extra <= b.cap || has_span(next_pow2(b.len + extra)); }
fn consume(b: Buf&, n: i64) {
    b.len -= n;
    if b.len > 0 { pool[b.start..b.start + b.len].move_from(pool[b.start + n..b.start + n + b.len]); }
    else if b.cap >= 1048576 { release(b); }
}

fn lower(s: const u8[:]) -> u8[>..] {
    var tmp: u8[>..] = [];
    tmp.append(s);
    to_lower(tmp[..]);
    return tmp;
}
fn token(s: const u8[:]) -> bool {
    for ch in s {
        if !ascii::is_alnum(ch) && ch != 96 && !contains("!#$%&'*+-.^_|~", ch) { return false; }
    }
    return s.len > 0;
}
fn number(s: const u8[:], radix: i64) -> i64 {
    if s.len == 0 { return -1; }
    var n: i64 = 0;
    for ch in s {
        let d = ascii::hex_value(ch);
        if d < 0 || d >= radix || n > (9223372036854775807 - d) / radix { return -1; }
        n = n * radix + d;
    }
    return n;
}
fn quoted_latin(out: u8[>..]&, s: const u8[:]) {
    var utf: u8[>..] = [];
    for b in s { push_utf8(utf, b); }
    json::format_string(out, utf[..]);
}
fn header_pair(out: u8[>..]&, key: const u8[:], value: const u8[:]) {
    if out.len > 1 { out.push(','); }
    out.append("[\"");
    out.append(key);
    out.append("\",");
    quoted_latin(out, value);
    out.push(']');
}

const IPV4: i64 = 1;
const IPV6: i64 = 2;
const LOCAL: i64 = 3;
const NAMED: i64 = 4; // from here on, a place in `names`
struct Origin { host: i64 = 0, port: i64 = 80, secure: bool = false }
var allowed: Origin[>..] = [];
var filtered = false;
// The names of KS_FIXTURE_ORIGINS and KS_FIXTURE_PROXY. Nothing looks them up:
// the server of a listed name is always at 127.0.0.1.
var names: Span[>..] = [];
var names_text: u8[>..] = [];
fn text_of(name: Span) -> const u8[:] { return names_text[name.start..name.end]; }
fn remember(name: const u8[:]) -> Span {
    let start = names_text.len;
    names_text.append(name);
    return Span { start, names_text.len };
}
fn host_of(o: Origin) -> const u8[:] {
    if o.host >= NAMED { return text_of(names[o.host - NAMED]); }
    if o.host == IPV6 { return "[::1]"; }
    if o.host == LOCAL { return "localhost"; }
    return "127.0.0.1";
}
// The number of a host in an Origin, or 0 when it isn't on this machine or the list.
fn host_number(name: const u8[:]) -> i64 {
    if name == "127.0.0.1" { return IPV4; }
    if name == "localhost" { return LOCAL; }
    if name == "[::1]" { return IPV6; }
    for n, i in names { if text_of(n) == name { return NAMED + i; } }
    return 0;
}
// Whether a name can't be anyone's. RFC 6761 keeps `test` and `localhost` for
// that. Behind a proxy it may also be under `wpt`, as some web-platform-tests are.
fn made_up(name: const u8[:], proxied: bool) -> bool {
    if name.len > ks_tls::MAX_NAME { return false; }
    var reserved = false;
    for label in split(name, '.') {
        if label.len == 0 || label.len > 63 || label[0] == '-' || label[label.len-1] == '-' { return false; }
        for ch in label { if !ascii::is_alnum(ch) && ch != '-' && ch != '_' { return false; } }
        reserved = label == "test" || label == "localhost" || (proxied && label == "wpt");
    }
    return reserved;
}
// A secure origin never stands for the plain one at the same port, or back.
fn same(a: Origin, b: Origin) -> bool { return a.host == b.host && a.port == b.port && a.secure == b.secure; }
fn usual_port(o: Origin) -> i64 { return if o.secure { 443 } else { 80 }; }
fn permitted(origin: Origin) -> bool {
    if origin.host == 0 { return false; }
    // HTTPS needs both a list that names the origin and an authority to check it with.
    if origin.secure && (!filtered || !ks_tls::trusted()) { return false; }
    if !filtered { return true; }
    for a in allowed { if same(a, origin) { return true; } }
    return false;
}
// Leaves dest.host at 0 for a name that isn't listed. Only a setting adds names.
fn parse_url(url: const u8[:], ws: bool, setting: bool, dest: Origin&, host: u8[>..]&, target: u8[>..]&) -> bool {
    for b in url { if b <= 32 || b == 127 { return false; } }
    let scheme, rest, ok = split_once(url, "://");
    if !ok { return false; }
    let proto = lower(scheme);
    dest.secure = proto[..] == (if ws { "wss" } else { "https" });
    if !dest.secure && proto[..] != (if ws { "ws" } else { "http" }) { return false; }
    dest.port = usual_port(dest);
    var end = 0;
    while end < rest.len && !contains("/?#", rest[end]) { end += 1; }
    let auth = lower(rest[..end]);
    var i = 0;
    if starts_with(auth[..], "[::1]") { i = 5; }
    else { while i < auth.len && auth[i] != ':' { i += 1; } }
    host.append(auth[..i]);
    dest.host = host_number(host[..]);
    if i < auth.len {
        if auth[i] != ':' { return false; }
        dest.port = number(auth[i + 1..], 10);
        if dest.port < 1 || dest.port > 65535 { return false; }
    }
    let path, _, fragment = split_once(rest[end..], '#');
    if setting {
        if fragment || (path.len > 0 && path != "/") { return false; }
        if dest.host == 0 {
            if !made_up(host[..], false) { return false; }
            dest.host = NAMED + names.len;
            names.push(remember(host[..]));
        }
    }
    if path.len == 0 || path[0] == '?' { target.push('/'); }
    target.append(path);
    return true;
}

// Called only for a present environment variable. An invalid setting
// fails startup in ks_host_io and cannot silently disable the filter.
fn set_allowed_origins(env_val: const u8[:]) -> bool {
    allowed.clear();
    filtered = true;
    for group in split(env_val, ',') {
        if trim(group).len == 0 { allowed.clear(); return false; }
        for entry in words(group) {
            var a = Origin {};
            var host: u8[>..] = [];
            var path: u8[>..] = [];
            if !parse_url(entry, false, true, a, host, path) { allowed.clear(); return false; }
            allowed.push(a);
        }
    }
    return true;
}

// KS_FIXTURE_H2 names the listed HTTPS origins that may pick HTTP/2. Like
// set_allowed_origins, with both other settings before it.
var choosers: Origin[>..] = [];
fn set_choosers(env_val: const u8[:]) -> bool {
    for group in split(env_val, ',') {
        if trim(group).len == 0 { return false; }
        for entry in words(group) {
            var a = Origin {};
            var host: u8[>..] = [];
            var path: u8[>..] = [];
            if !parse_url(entry, false, true, a, host, path) || !a.secure || !permitted(a) { return false; }
            choosers.push(a);
        }
    }
    return true;
}
fn may_choose(origin: Origin) -> bool {
    for a in choosers { if same(a, origin) { return true; } }
    return false;
}

// KS_FIXTURE_PROXY names hosts that are asked for through a proxy. The proxy is
// at a listed origin, so the host still connects to nothing outside the list.
struct Rule { name: Span, below: bool, port: i64, proxy: Origin }
var rules: Rule[>..] = [];
// HOST=ORIGIN or *.HOST=ORIGIN, with :PORT after the host when only that one counts.
fn add_rule(entry: const u8[:]) -> bool {
    let pattern, url, ok = split_once(entry, '=');
    var proxy = Origin {};
    var host: u8[>..] = [];
    var path: u8[>..] = [];
    if !ok || !parse_url(url, false, true, proxy, host, path) || !permitted(proxy) { return false; }
    let text = lower(pattern);
    let place, digits, numbered = split_once(text[..], ':');
    let port = if numbered { number(digits, 10) } else { 0 };
    if numbered && (port < 1 || port > 65535) { return false; }
    let below = starts_with(place, "*.");
    let name = if below { place[2..] } else { place };
    if !made_up(name, true) && (below || name != "127.0.0.1") { return false; }
    rules.push(Rule { remember(name), below, port, proxy });
    return true;
}
// Like set_allowed_origins. Both other settings come first.
fn set_proxy(env_val: const u8[:]) -> bool {
    for group in split(env_val, ',') {
        if trim(group).len == 0 { return false; }
        for entry in words(group) { if !add_rule(entry) { return false; } }
    }
    return true;
}
// The first rule for a host, or -1.
fn rule_for(host: const u8[:], port: i64) -> i64 {
    for r, i in rules {
        let name = text_of(r.name);
        if r.port != 0 && r.port != port { continue; }
        if !r.below {
            if host == name { return i; }
        } else if host.len > name.len && ends_with(host, name) && host[host.len - name.len - 1] == '.' && made_up(host, true) { return i; }
    }
    return -1;
}

const QUEUED: i64 = 0;
const CONNECTING: i64 = 1;
const TUNNELING: i64 = 2;
const SECURING: i64 = 3;
const WRITING: i64 = 4;
const HEAD: i64 = 5;
const PAUSED: i64 = 6;
const READING: i64 = 7;
const OPEN: i64 = 8;
const CLOSING: i64 = 9;
const DEAD: i64 = 10;

struct Socket {
    fd: i64 = -1, watch: i64 = 0, serial: i64 = 0, v6: bool = false,
    origin: Origin = Origin {}, ctx_hash: u64 = 0, context: Buf = Buf {},
    // For HTTPS and WSS: the session of ks_tls, and what came of its next record.
    tls: i64 = -1, sealed: Buf = Buf {},
    // For HTTP/2: the session of ks_http2, and the start of its next frame.
    h2: i64 = -1, framed: Buf = Buf {},
}
struct Idle { sock: Socket, expires: i64 }
struct Bucket {
    used: bool = false,
    origin: Origin = Origin {},
    ctx_hash: u64 = 0,
    context: Buf = Buf {},
    active_count: i64 = 0,
    wait_head: i64 = -1,
    wait_tail: i64 = -1,
}
struct Conn {
    id: i64 = 0, sock: Socket = Socket {}, state: i64 = QUEUED,
    deadline: i64 = 0, reused: bool = false, keep: bool = false,
    bucket: i64 = -1, next_wait: i64 = -1,
    output: Buf = Buf {}, sent: i64 = 0, input: Buf = Buf {}, scanned: i64 = 0,
    // On HTTP/2 this keeps what the server has no room for yet, after the part
    // that it was given. A socket's frames come here too.
    request: Buf = Buf {}, given: i64 = 0, asked: bool = false, length: i64 = -1,
    // The server that a proxy is to connect to, until it has, and whether that speaks TLS.
    tunnel: Buf = Buf {}, sealed_within: bool = false,
    request_headers: Buf = Buf {}, head_only: bool = false, interim: i64 = 0,
    left: i64 = 0, chunked: bool = false, separator: bool = false,
    trailers: bool = false, budget: i64 = MAX_HEAD, eof_mode: bool = false,
    wire: i64 = 0, framing: i64 = 0, coding: i64 = 0, decoded: bool = false,
    payload: Buf = Buf {}, offset: i64 = 0,
    whole: bool = false, omit_req_headers: bool = false,
    ws: bool = false, accept: Buf = Buf {}, protocols: Buf = Buf {},
    opcode: i64 = 0, peer_closed: bool = false,
}
var active: Conn[>..] = [];
var waiting: Conn[>..] = [];
var wait_free: i64[>..] = [];
var wait_live: i64 = 0;
var buckets: Bucket[>..] = [];
var idle: Idle[>..] = [];
var serial: i64 = 0;
var max_explicit_id: i64 = 0;
var next_socket: i64 = 0;
var running: i64 = 0;

// O(1) fd -> active/idle lookup for fd < 4096 (0 = absent, +(i+1) = active[i], -(i+1) = idle[i]).
const FD_TAB_SIZE: i64 = 4096;
var fd_tab: i32[4096] = [0; 4096];

// O(1) verified hint for active id -> active index.
const ID_HINT_SIZE: i64 = 1024;
var id_hint: i32[1024] = [0; 1024];

// Lower bound on the earliest expiry/deadline so tick() skips full scans when nothing is due.
var cached_next_ms: i64 = -1;
var last_tick_ms: i64 = 0;
var tick_synced: bool = false;

inline fn fd_set_active(fd: i64, idx: i64) {
    if fd >= 0 && fd < FD_TAB_SIZE { fd_tab[fd] = (idx + 1) as! i32; }
}
inline fn fd_set_idle(fd: i64, idx: i64) {
    if fd >= 0 && fd < FD_TAB_SIZE { fd_tab[fd] = (-(idx + 1)) as! i32; }
}
inline fn fd_clear(fd: i64) {
    if fd >= 0 && fd < FD_TAB_SIZE { fd_tab[fd] = 0; }
}
inline fn note_deadline(t: i64) {
    if cached_next_ms < 0 || t < cached_next_ms { cached_next_ms = t; }
}

fn find_id(id: i64, ws: bool) -> i64 {
    let h = id_hint[id & (ID_HINT_SIZE - 1)] as i64;
    if h >= 0 && h < active.len && active[h].id == id && active[h].ws == ws { return h; }
    for c, i in active {
        if c.id == id && c.ws == ws {
            id_hint[id & (ID_HINT_SIZE - 1)] = i as! i32;
            return i;
        }
    }
    return -1;
}
fn hash_ctx(s: const u8[:]) -> u64 {
    var h: u64 = 14695981039346656037;
    for b in s { h = (h ^ b) * 1099511628211; }
    return h;
}
fn queued(id: i64) -> i64 {
    if wait_live == 0 { return -1; }
    for i in waiting.len {
        if waiting[i].state != DEAD && waiting[i].id == id { return i; }
    }
    return -1;
}
fn has(id: i64) -> bool { return find_id(id, false) >= 0 || queued(id) >= 0; }

// SHA-1 over exactly 24 bytes of base64 nonce plus the 36-byte WS GUID.
// The 60-byte message and its padding always occupy two blocks.
fn ws_sha1(key: const u8[:], out: u8[>..]&) {
    var msg: u8[128] = [0; 128];
    msg[..24].move_from(key);
    msg[24..60].move_from("258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    msg[60] = 128;
    msg[126] = 1;
    msg[127] = 224;
    var h: u32[5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    for part in 2 {
        var w: u32[80] = [0; 80];
        for i in 16 { w[i] = binary::u32be(msg[..], 64 * part + 4 * i); }
        for i in 16..80 { w[i] = rotl(w[i-3] ^ w[i-8] ^ w[i-14] ^ w[i-16], 1); }
        var a = h[0]; var b = h[1]; var c = h[2]; var d = h[3]; var e = h[4];
        for i in 80 {
            var f = b ^ c ^ d;
            var k: u32 = 0xca62c1d6;
            if i < 20 { f = d ^ (b & (c ^ d)); k = 0x5a827999; }
            else if i < 40 { k = 0x6ed9eba1; }
            else if i < 60 { f = (b & c) | ((b | c) & d); k = 0x8f1bbcdc; }
            let t = rotl(a, 5) + f + e + k + w[i];
            e = d; d = c; c = rotl(b, 30); b = a; a = t;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    var digest: u8[>..] = [];
    for v in h { binary::write_u32be(digest, v); }
    base64::encode(out, digest[..]);
}

fn header(req: u8[>..]&, pairs: u8[>..]&, key: const u8[:], val: const u8[:]) {
    req.append(key); req.append(": "); req.append(val); req.append("\r\n");
    header_pair(pairs, key, val);
}
fn header_value(r: json::Reader&, raw: u8[>..]&) {
    var tmp: u8[>..] = [];
    each_utf8(json::read_string(r, tmp)) { cp =>
        if (cp < 32 && cp != 9) || cp == 127 || cp > 255 { json::fail(r, "bad header value"); }
        else { raw.push(cp as! u8); }
    }
}
fn user_header(r: json::Reader&, key: const u8[:], ws: bool, req: u8[>..]&, pairs: u8[>..]&, enc: bool&) {
    var raw: u8[>..] = [];
    header_value(r, raw);
    if !token(key) { json::fail(r, "bad header name"); return; }
    let name = lower(key);
    if name[..] == "host" || name[..] == "connection" || name[..] == "content-length" ||
       name[..] == "transfer-encoding" { return; }
    if ws && (name[..] == "upgrade" || starts_with(name[..], "sec-websocket-")) { return; }
    if name[..] == "accept-encoding" { enc = true; }
    header(req, pairs, key, raw[..]);
}
fn read_headers(r: json::Reader&, ws: bool, req: u8[>..]&, pairs: u8[>..]&, enc: bool&) {
    if json::peek(r) == '{' {
        json::each_member(r) { name => user_header(r, name, ws, req, pairs, enc); }
        return;
    }
    json::each_element(r) {
        var key: u8[>..] = [];
        var count = 0;
        json::each_element(r) {
            if count == 0 {
                var tmp: u8[>..] = [];
                key.append(json::read_string(r, tmp));
            } else { user_header(r, key[..], ws, req, pairs, enc); }
            count += 1;
        }
        if count != 2 { json::fail(r, "expected header pair"); }
    }
}

// What a DevTools client has every request say for Host and Connection. These
// are never among the headers of a page. They change only what the request
// says: where it goes, and the certificate there, are up to its URL.
fn read_client_fields(r: json::Reader&, host: u8[>..]&, has_host: bool&, connection: u8[>..]&, has_connection: bool&) {
    json::each_member(r) { name =>
        if name == "host" && !has_host { header_value(r, host); has_host = true; }
        else if name == "connection" && !has_connection { header_value(r, connection); has_connection = true; }
        else { json::fail(r, "not a field of the client"); json::skip(r); }
    }
}

fn prepare(c: Conn&, data: const u8[:], body: const u8[:], has_body: bool) -> bool {
    var r = json::reader(data);
    var method: u8[>..] = [];
    var url: u8[>..] = [];
    var context: u8[>..] = [];
    var protocols: u8[>..] = [];
    var fields: u8[>..] = [];
    var extra = str("[");
    var enc = false;
    var host: u8[>..] = [];
    var connection: u8[>..] = [];
    var has_host = false; var has_connection = false;
    json::each_member(r) { key =>
        var tmp: u8[>..] = [];
        if key == "id" {
            c.id = json::read_int(r);
            if c.id <= 0 { json::fail(r, "bad id"); }
        } else if key == "url" { url.append(json::read_string(r, tmp)); }
        else if key == "method" && !c.ws { method.append(json::read_string(r, tmp)); }
        else if (key == "context" || key == "contextId") && json::peek(r) == '"' {
            context.append(json::read_string(r, tmp));
        } else if key == "headers" && json::peek(r) != 'n' {
            read_headers(r, c.ws, fields, extra, enc);
        } else if key == "client" && !c.ws && json::peek(r) == '{' {
            read_client_fields(r, host, has_host, connection, has_connection);
        } else if key == "protocols" && c.ws && json::peek(r) != 'n' {
            json::each_element(r) {
                let name = json::read_string(r, tmp);
                if !token(name) { json::fail(r, "bad protocol"); }
                if protocols.len > 0 { protocols.append(", "); }
                protocols.append(name);
            }
        } else if key == "whole" && !c.ws && (json::peek(r) == 't' || json::peek(r) == 'f') {
            c.whole = json::read_bool(r);
        } else if key == "omitReqHeaders" && !c.ws && (json::peek(r) == 't' || json::peek(r) == 'f') {
            c.omit_req_headers = json::read_bool(r);
        } else { json::skip(r); }
    }
    if !json::finish(r) { return false; }
    if c.ws { method.append("GET"); }
    if !token(method[..]) { return false; }
    var target: u8[>..] = [];
    var a = Origin {};
    var authority: u8[>..] = [];
    if !parse_url(url[..], c.ws, false, a, authority, target) { return false; }
    let rule = rule_for(authority[..], a.port);
    c.sock.origin = if rule < 0 { a } else { rules[rule].proxy };
    if !permitted(c.sock.origin) { return false; }
    if rule >= 0 && (a.secure || c.ws) {
        // No fixture needs TLS inside of TLS.
        if a.secure && (c.sock.origin.secure || !ks_tls::trusted()) { return false; }
        c.sealed_within = a.secure;
        add(c.tunnel, str(authority[..], ":", a.port));
        // Another server's requests can't share this connection.
        context.append(if a.secure { "\nhttps " } else { "\nhttp " });
        context.append(bytes(c.tunnel));
    }
    if a.port != usual_port(a) { authority.push(':'); format(authority, a.port); }
    var req = str(method[..], " ");
    if rule >= 0 && c.tunnel.len == 0 { req.append("http://"); req.append(authority[..]); }
    req.append(target[..]); req.append(" HTTP/1.1\r\n");
    var pairs = str("[");
    if !has_host { host.append(authority[..]); }
    header(req, pairs, "Host", host[..]);
    if has_connection { header(req, pairs, "Connection", connection[..]); }
    req.append(fields[..]);
    if extra.len > 1 { pairs.push(','); pairs.append(extra[1..]); }
    if c.ws {
        var nonce: u8[16] = [0; 16];
        if ks_linux::getrandom(nonce[..]) != 16 { return false; }
        var key: u8[>..] = [];
        base64::encode(key, nonce[..]);
        var expected: u8[>..] = [];
        ws_sha1(key[..], expected);
        add(c.accept, expected[..]);
        add(c.protocols, protocols[..]);
        req.append("Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ");
        req.append(key[..]); req.append("\r\n");
        if protocols.len > 0 {
            req.append("Sec-WebSocket-Protocol: "); req.append(protocols[..]); req.append("\r\n");
        }
    } else {
        if !enc { header(req, pairs, "Accept-Encoding", "gzip, deflate, br, zstd"); }
        if has_body || method[..] == "POST" || method[..] == "PUT" {
            header(req, pairs, "Content-Length", str(body.len));
        }
        if !c.omit_req_headers {
            pairs.push(']');
            add(c.request_headers, pairs[..]);
        }
        add(c.sock.context, context[..]);
        c.sock.ctx_hash = hash_ctx(context[..]);
        c.head_only = method[..] == "HEAD";
    }
    req.append("\r\n");
    if !fits(c.output, req.len + body.len) { return false; }
    add(c.output, req[..]);
    add(c.output, body);
    return true;
}

fn watch(s: Socket&, events: i64, ws: bool) -> bool {
    if events == s.watch { return true; }
    var op = ks_linux::EPOLL_CTL_ADD;
    if s.watch != 0 { op = ks_linux::EPOLL_CTL_MOD; }
    if events == 0 { op = ks_linux::EPOLL_CTL_DEL; }
    var tag = http_tag;
    if ws { tag = ws_tag; }
    let data = (tag << 32) | s.fd;
    var rc = ks_linux::epoll_ctl(poll_fd, op, s.fd, events, data);
    if op == ks_linux::EPOLL_CTL_MOD && rc == ks_linux::ENOENT {
        rc = ks_linux::epoll_ctl(poll_fd, ks_linux::EPOLL_CTL_ADD, s.fd, events, data);
    } else if op == ks_linux::EPOLL_CTL_ADD && rc == ks_linux::EEXIST {
        rc = ks_linux::epoll_ctl(poll_fd, ks_linux::EPOLL_CTL_MOD, s.fd, events, data);
    }
    if rc < 0 && !(events == 0 && rc == ks_linux::ENOENT) { return false; }
    s.watch = events;
    return true;
}
// Ends the session of a socket that is about to close. Nothing can follow a
// record that went out only in part.
fn unsecure(s: Socket&, error: i64, midway: bool) {
    if s.tls >= 0 {
        var last: u8[>..] = [];
        if !midway {
            ks_tls::farewell(s.tls, error, last);
            let _ = ks_linux::send_nosig(s.fd, last[..]);
        }
        ks_tls::stop(s.tls);
        s.tls = -1;
    }
    release(s.sealed);
    if s.h2 >= 0 { ks_http2::stop(s.h2); s.h2 = -1; }
    release(s.framed);
}
fn disconnect(s: Socket&, ws: bool) {
    if s.fd >= 0 {
        fd_clear(s.fd);
        let _ = watch(s, 0, ws);
        let _ = ks_linux::close(s.fd);
        s.fd = -1;
        s.watch = 0;
    }
}
fn quiet(fd: i64) -> bool {
    var p: i32[2] = [fd as! i32, 1];
    return ks_linux::ppoll_ms(p[..], 0) == 0;
}
fn idle_remove(i: i64) {
    let last = idle.len - 1;
    if i != last {
        idle[i] = idle[last];
        fd_set_idle(idle[i].sock.fd, i);
    }
    idle.pop();
}
fn discard(i: i64) {
    unsecure(idle[i].sock, 0, false);
    disconnect(idle[i].sock, false);
    release(idle[i].sock.context);
    idle_remove(i);
}
fn discard_oldest() {
    if idle.len == 0 { return; }
    var best: i64 = 0;
    var exp = idle[0].expires;
    for i in 1..idle.len {
        if idle[i].expires < exp { exp = idle[i].expires; best = i; }
    }
    discard(best);
}
fn retire(c: Conn&) {
    unsecure(c.sock, 0, c.output.len > 0);
    disconnect(c.sock, c.ws);
    release(c.sock.context);
    release(c.output);
    release(c.request);
    release(c.tunnel);
    release(c.request_headers);
    release(c.input);
    release(c.payload);
    release(c.accept);
    release(c.protocols);
    c.state = DEAD;
}
fn fail(c: Conn&, error: const u8[:]) {
    if !c.ws { post(7, c.id, error); }
    else if c.state < OPEN { post(13, c.id, ""); }
    else if !c.peer_closed { post(12, c.id, "{\"code\":1006,\"reason\":\"\",\"wasClean\":false}"); }
    retire(c);
}
// Whether another request can follow on the connection.
fn can_follow(c: const Conn&) -> bool {
    if c.input.len > 0 || (c.sock.tls >= 0 && (c.sock.sealed.len > 0 || ks_tls::closed(c.sock.tls))) { return false; }
    if c.sock.h2 >= 0 { return ks_http2::idle(c.sock.h2) && c.sock.framed.len == 0 && c.output.len == 0; }
    return c.keep && !c.eof_mode && !c.chunked && c.left == 0;
}
fn complete(c: Conn&, final_data: bool) {
    if !final_data {
        if c.framing == 0 { post(15, c.id, str(c.wire)); }
        else { post(15, c.id, str(c.wire, " ", c.framing)); }
    }
    if can_follow(c) && (c.sock.watch == ks_linux::EPOLLIN || quiet(c.sock.fd)) && watch(c.sock, ks_linux::EPOLLIN, false) {
        if idle.len == MAX_IDLE { discard_oldest(); }
        let exp = ks_linux::monotonic_ms() + IDLE_MS;
        let idx = idle.len;
        idle.push(Idle { c.sock, exp });
        fd_set_idle(idle[idx].sock.fd, idx);
        note_deadline(exp);
        c.sock = Socket {};
    }
    retire(c);
}
fn interest(c: Conn&, events: i64) {
    var mask = events;
    // HTTP/2 writes while it reads.
    if mask != 0 && c.sock.h2 >= 0 && c.output.len > c.sent { mask |= ks_linux::EPOLLOUT; }
    if !watch(c.sock, mask, c.ws) { fail(c, "ECONNRESET"); }
}
fn refresh(c: Conn&) {
    let d = ks_linux::monotonic_ms() + REQ_TIMEOUT_MS;
    c.deadline = d;
    note_deadline(d);
}

// Replaces the end of the output, from a place on, by the records that carry it.
fn seal(c: Conn&, from: i64) -> bool {
    if c.sock.tls < 0 { return true; }
    var records: u8[>..] = [];
    ks_tls::seal(c.sock.tls, bytes(c.output)[from..], records);
    c.output.len = from;
    if !fits(c.output, records.len) { return false; }
    add(c.output, records[..]);
    return true;
}
const HERE4: u8[4] = [127, 0, 0, 1];
const HERE6: u8[16] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
// Starts TLS with a host. The certificate has to be for that name or address.
fn begin_tls(c: Conn&, host: const u8[:], choice: bool) {
    var hello: u8[>..] = [];
    if host == "127.0.0.1" { c.sock.tls = ks_tls::start(HERE4[..], true, choice, hello); }
    else if host == "[::1]" { c.sock.tls = ks_tls::start(HERE6[..], true, choice, hello); }
    else { c.sock.tls = ks_tls::start(host, false, choice, hello); }
    if c.sock.tls < 0 { fail(c, "ERR_SSL_CLIENT"); return; }
    add(c.output, hello[..]);
    c.state = SECURING;
}
// The other end is there. The request waits until a proxy has gone on to the
// server, and on HTTPS until that has shown who it is.
fn connected(c: Conn&) {
    if !c.sock.origin.secure && c.tunnel.len == 0 { c.state = WRITING; return; }
    c.request = c.output;
    c.output = Buf {};
    if c.sock.origin.secure { begin_tls(c, host_of(c.sock.origin), c.tunnel.len == 0 && may_choose(c.sock.origin)); } else { proceed(c); }
}
// Gives an HTTP/2 connection what it can send now of the request and of a socket's
// frames. Those wait until the server has said that it takes them.
fn pump(c: Conn&) -> bool {
    let h2 = c.sock.h2;
    var out: u8[>..] = [];
    ks_http2::greet(h2, out);
    if !c.asked && (!c.ws || ks_http2::settled(h2)) {
        if c.ws && !ks_http2::takes_sockets(h2) { return false; }
        let text = bytes(c.request);
        let end = find(text, "\r\n\r\n") + 4;
        let origin = c.sock.origin;
        var authority: u8[>..] = [];
        authority.append(host_of(origin));
        if origin.port != usual_port(origin) { authority.push(':'); format(authority, origin.port); }
        ks_http2::request(h2, authority[..], text[..end - 2], c.ws, !c.ws && end == text.len, out);
        c.asked = true;
        c.given = end;
    }
    if c.asked && c.given < c.request.len { c.given += ks_http2::send(h2, bytes(c.request)[c.given..], !c.ws, out); }
    if c.request.len > 0 && c.given == c.request.len { release(c.request); c.given = 0; }
    if out.len == 0 { return true; }
    let from = c.output.len;
    if !fits(c.output, out.len) { return false; }
    add(c.output, out[..]);
    return seal(c, from);
}
// Nothing else has to come before this: the request, or the one for a tunnel.
fn proceed(c: Conn&) {
    if c.sock.h2 >= 0 {
        // The answer can come before all of the request is out.
        c.state = HEAD;
        if !pump(c) { fail(c, ""); }
        return;
    }
    let from = c.output.len;
    c.state = WRITING;
    var data: u8[>..] = [];
    if c.tunnel.len > 0 {
        c.state = TUNNELING;
        data = str("CONNECT ", bytes(c.tunnel), " HTTP/1.1\r\nHost: ", bytes(c.tunnel), "\r\n\r\n");
    } else {
        data.append(bytes(c.request));
        release(c.request);
    }
    if !fits(c.output, data.len) { fail(c, ""); return; }
    add(c.output, data[..]);
    if !seal(c, from) { fail(c, ""); }
}
// What the proxy says about the tunnel. The server behind it waits for us, so
// more than one head is as wrong as a refusal.
fn tunnel(c: Conn&) {
    let n = receive(c);
    if n == ks_linux::EAGAIN { return; }
    let said = bytes(c.input);
    let end = find(said, "\r\n\r\n");
    if n > 0 && end < 0 && said.len < MAX_HEAD { return; }
    if n <= 0 || end < 12 || end + 4 != said.len || !starts_with(said, "HTTP/1.") || said[8] != ' ' ||
       number(said[9..12], 10) / 100 != 2 { fail(c, "ERR_TUNNEL"); return; }
    release(c.input);
    let host, _, _ = split_once(bytes(c.tunnel), ':');
    if c.sealed_within { begin_tls(c, host, false); }
    release(c.tunnel);
    if !c.sealed_within { proceed(c); }
    if c.state != DEAD { flush(c); }
}
// Names that Node has for the same errors, where it has one.
fn insecure(c: Conn&, error: i64) {
    unsecure(c.sock, error, c.output.len > 0);
    var name: const u8[:] = "ERR_SSL_PROTOCOL";
    if error == ks_tls::UNTRUSTED { name = "UNABLE_TO_VERIFY_LEAF_SIGNATURE"; }
    if error == ks_tls::MISNAMED { name = "ERR_TLS_CERT_ALTNAME_INVALID"; }
    if error == ks_tls::EXPIRED { name = "CERT_HAS_EXPIRED"; }
    if error == ks_tls::EARLY { name = "CERT_NOT_YET_VALID"; }
    fail(c, name);
}
fn secure(c: Conn&) {
    let n = ks_linux::recv(c.sock.fd, scratch[..]);
    if n == ks_linux::EAGAIN { return; }
    if n <= 0 { fail(c, "ECONNRESET"); return; }
    if !fits(c.sock.sealed, n) { fail(c, ""); return; }
    refresh(c);
    add(c.sock.sealed, scratch[..n]);
    var plain: u8[>..] = [];
    var reply: u8[>..] = [];
    let used = ks_tls::receive(c.sock.tls, bytes(c.sock.sealed), plain, reply);
    if used < 0 { insecure(c, used); return; }
    consume(c.sock.sealed, used);
    if !ks_tls::ready(c.sock.tls) { return; }
    if ks_tls::picked_http2(c.sock.tls) {
        c.sock.h2 = ks_http2::start();
        if !fits(c.sock.framed, plain.len) { fail(c, ""); return; }
        add(c.sock.framed, plain[..]);
    } else if plain.len > 0 { insecure(c, ks_tls::BROKEN); return; }
    if !fits(c.output, reply.len) { fail(c, ""); return; }
    add(c.output, reply[..]);
    proceed(c);
    if c.state != DEAD { flush(c); }
}

fn flush(c: Conn&) {
    while c.sent < c.output.len {
        let n = ks_linux::send_nosig(c.sock.fd, bytes(c.output)[c.sent..]);
        if n == ks_linux::EAGAIN {
            var mask = ks_linux::EPOLLOUT;
            if (c.state >= OPEN || c.sock.h2 >= 0) && !c.peer_closed { mask |= ks_linux::EPOLLIN; }
            interest(c, mask);
            return;
        }
        if n <= 0 { fail(c, "EMPTY_RESPONSE"); return; }
        c.sent += n;
        if c.state == WRITING { refresh(c); }
    }
    release(c.output);
    c.sent = 0;
    if c.peer_closed { retire(c); return; }
    if c.state == WRITING { c.state = HEAD; }
    interest(c, ks_linux::EPOLLIN);
}

fn dial(idx: i64, v6: bool) -> i64 {
    var family = ks_linux::AF_INET;
    if v6 { family = ks_linux::AF_INET6; }
    let fd = ks_linux::socket(family, ks_linux::SOCK_STREAM | ks_linux::SOCK_NONBLOCK | ks_linux::SOCK_CLOEXEC);
    if fd < 0 { return -fd; }
    active[idx].sock.fd = fd;
    active[idx].sock.v6 = v6;
    fd_set_active(fd, idx);
    let _ = ks_linux::setsockopt_i32(fd, ks_linux::IPPROTO_TCP, ks_linux::TCP_NODELAY, 1);
    var rc = 0;
    if v6 {
        var addr: u8[28] = [0; 28];
        ks_linux::sockaddr_in6_loopback(active[idx].sock.origin.port, addr);
        rc = ks_linux::connect(fd, addr[..]);
    } else {
        var addr: u8[16] = [0; 16];
        ks_linux::sockaddr_in4(127, 0, 0, 1, active[idx].sock.origin.port, addr);
        rc = ks_linux::connect(fd, addr[..]);
    }
    if rc < 0 && rc != ks_linux::EINPROGRESS { return -rc; }
    next_socket += 1;
    active[idx].sock.serial = next_socket;
    if rc == 0 {
        connected(active[idx]);
        if active[idx].state != DEAD { flush(active[idx]); }
    }
    else { active[idx].state = CONNECTING; interest(active[idx], ks_linux::EPOLLOUT); }
    return 0;
}
fn connect_error(idx: i64, err: i64) {
    var code = err;
    if active[idx].sock.origin.host == LOCAL && !active[idx].sock.v6 && (code == 111 || code == 101) {
        disconnect(active[idx].sock, active[idx].ws);
        code = dial(idx, true);
        if code == 0 { return; }
    }
    if code == 110 { fail(active[idx], "ETIMEDOUT"); }
    else if code == 104 || code == 32 { fail(active[idx], "EMPTY_RESPONSE"); }
    else { fail(active[idx], "ECONNREFUSED"); }
}
fn start(idx: i64) {
    refresh(active[idx]);
    if !active[idx].ws {
        let now = ks_linux::monotonic_ms();
        let orig = active[idx].sock.origin;
        let chash = active[idx].sock.ctx_hash;
        var i = idle.len;
        while i > 0 {
            i -= 1;
            let s = idle[i].sock;
            if s.ctx_hash != chash || !same(s.origin, orig) || bytes(s.context) != bytes(active[idx].sock.context) { continue; }
            if idle[i].expires <= now || !quiet(s.fd) { discard(i); continue; }
            if s.h2 >= 0 && !ks_http2::has_room(s.h2, active[idx].output.len) { continue; }
            release(active[idx].sock.context);
            active[idx].sock = s;
            idle_remove(i);
            fd_set_active(s.fd, idx);
            active[idx].reused = true;
            if s.h2 >= 0 {
                active[idx].request = active[idx].output;
                active[idx].output = Buf {};
                proceed(active[idx]);
                if active[idx].state == DEAD { return; }
            } else {
                if !seal(active[idx], 0) { fail(active[idx], ""); return; }
                active[idx].state = WRITING;
            }
            flush(active[idx]);
            return;
        }
        if idle.len + running > MAX_ACTIVE { discard_oldest(); }
    }
    let err = dial(idx, active[idx].sock.origin.host == IPV6);
    if err != 0 { connect_error(idx, err); }
}

fn find_or_add_bucket(origin: Origin, ctx_hash: u64, ctx: const u8[:]) -> i64 {
    var free_slot: i64 = -1;
    for i in buckets.len {
        if !buckets[i].used {
            if free_slot < 0 { free_slot = i; }
            continue;
        }
        if buckets[i].ctx_hash == ctx_hash && same(buckets[i].origin, origin) &&
           bytes(buckets[i].context) == ctx {
            return i;
        }
    }
    if free_slot < 0 {
        free_slot = buckets.len;
        buckets.push(Bucket {});
    }
    buckets[free_slot] = Bucket { used: true, origin: origin, ctx_hash: ctx_hash };
    add(buckets[free_slot].context, ctx);
    return free_slot;
}
fn bucket_maybe_release(bi: i64) {
    if bi < 0 || bi >= buckets.len || !buckets[bi].used { return; }
    if buckets[bi].active_count == 0 && buckets[bi].wait_head < 0 {
        release(buckets[bi].context);
        buckets[bi] = Bucket {};
    }
}
fn wait_enqueue(bi: i64, c: Conn) {
    var wi: i64 = -1;
    if wait_free.len > 0 {
        wi = wait_free[wait_free.len - 1];
        wait_free.pop();
        waiting[wi] = c;
    } else {
        wi = waiting.len;
        waiting.push(c);
    }
    waiting[wi].next_wait = -1;
    if buckets[bi].wait_tail >= 0 {
        waiting[buckets[bi].wait_tail].next_wait = wi;
    } else {
        buckets[bi].wait_head = wi;
    }
    buckets[bi].wait_tail = wi;
    wait_live += 1;
}
fn wait_pop_bucket(bi: i64) -> i64 {
    while buckets[bi].wait_head >= 0 {
        let wi = buckets[bi].wait_head;
        let nxt = waiting[wi].next_wait;
        buckets[bi].wait_head = nxt;
        if nxt < 0 { buckets[bi].wait_tail = -1; }
        waiting[wi].next_wait = -1;
        if waiting[wi].state != DEAD { return wi; }
        wait_free.push(wi);
    }
    return -1;
}
fn admit_from_bucket(bi: i64) {
    while running < MAX_ACTIVE && buckets[bi].active_count < PER_ORIGIN && buckets[bi].wait_head >= 0 {
        let wi = wait_pop_bucket(bi);
        if wi < 0 { break; }
        let slot = active.len;
        active.push(waiting[wi]);
        waiting[wi] = Conn { state: DEAD };
        wait_free.push(wi);
        wait_live -= 1;
        id_hint[active[slot].id & (ID_HINT_SIZE - 1)] = slot as! i32;
        running += 1;
        buckets[bi].active_count += 1;
        start(slot);
        if active[slot].state == DEAD {
            active.pop();
            running -= 1;
            buckets[bi].active_count -= 1;
        }
    }
    bucket_maybe_release(bi);
}
// Defer removal until the current callback releases its connection reference.
fn schedule() {
    let was_full = running >= MAX_ACTIVE;
    var freed_buckets: i64[16] = [-1; 16];
    var n_freed: i64 = 0;
    var overflow = false;
    var j = active.len;
    while j > 0 {
        j -= 1;
        if active[j].state == DEAD {
            if !active[j].ws {
                running -= 1;
                let bi = active[j].bucket;
                if bi >= 0 && bi < buckets.len {
                    buckets[bi].active_count -= 1;
                    if n_freed < 16 { freed_buckets[n_freed] = bi; n_freed += 1; }
                    else { overflow = true; }
                }
            }
            let last = active.len - 1;
            if j != last {
                active[j] = active[last];
                if active[j].sock.fd >= 0 { fd_set_active(active[j].sock.fd, j); }
                id_hint[active[j].id & (ID_HINT_SIZE - 1)] = j as! i32;
            }
            active.pop();
        }
    }
    if wait_live > 0 {
        if was_full || overflow {
            for bi in buckets.len {
                if buckets[bi].used && buckets[bi].wait_head >= 0 {
                    admit_from_bucket(bi);
                    if running >= MAX_ACTIVE { break; }
                }
            }
            for k in n_freed { bucket_maybe_release(freed_buckets[k]); }
        } else {
            for k in n_freed {
                let bi = freed_buckets[k];
                if bi >= 0 && buckets[bi].used { admit_from_bucket(bi); }
            }
        }
    } else {
        for k in n_freed { bucket_maybe_release(freed_buckets[k]); }
    }
    if wait_live == 0 && waiting.len > 0 {
        for bi in buckets.len {
            if buckets[bi].used {
                buckets[bi].wait_head = -1;
                buckets[bi].wait_tail = -1;
                bucket_maybe_release(bi);
            }
        }
        waiting.clear();
        wait_free.clear();
    }
}
fn submit(data: const u8[:], body: const u8[:], has_body: bool, ws: bool) -> i64 {
    var c = Conn { ws: ws };
    if !prepare(c, data, body, has_body) { retire(c); return -1; }
    var result = 0;
    // The JS bridge omits id and expects the host-assigned handle back.
    if c.id == 0 {
        serial += 1;
        if serial <= max_explicit_id {
            while has(serial) || find_id(serial, true) >= 0 { serial += 1; }
        }
        c.id = serial;
        result = serial;
    } else {
        if has(c.id) || find_id(c.id, true) >= 0 { retire(c); return -1; }
        if c.id > max_explicit_id { max_explicit_id = c.id; }
    }
    if !ws {
        let bi = find_or_add_bucket(c.sock.origin, c.sock.ctx_hash, bytes(c.sock.context));
        c.bucket = bi;
        if running >= MAX_ACTIVE || buckets[bi].active_count >= PER_ORIGIN {
            wait_enqueue(bi, c);
            return result;
        }
        buckets[bi].active_count += 1;
        running += 1;
    }
    let i = active.len;
    active.push(c);
    id_hint[c.id & (ID_HINT_SIZE - 1)] = i as! i32;
    start(i);
    if active[i].state == DEAD { schedule(); }
    return result;
}
fn send_request_json(req_json: const u8[:], body: const u8[:], has_body: bool) -> i64 { return submit(req_json, body, has_body, false); }
fn ws_open_json(req_json: const u8[:]) -> i64 { return submit(req_json, "", false, true); }
fn cancel(id: i64) -> i64 {
    let i = find_id(id, false);
    if i >= 0 { fail(active[i], ""); schedule(); return 0; }
    let j = queued(id);
    if j < 0 { return -1; }
    let bi = waiting[j].bucket;
    fail(waiting[j], "");
    wait_live -= 1;
    if bi >= 0 && bi < buckets.len && buckets[bi].used {
        while buckets[bi].wait_head >= 0 && waiting[buckets[bi].wait_head].state == DEAD {
            let wi = buckets[bi].wait_head;
            let nxt = waiting[wi].next_wait;
            buckets[bi].wait_head = nxt;
            if nxt < 0 { buckets[bi].wait_tail = -1; }
            waiting[wi].next_wait = -1;
            wait_free.push(wi);
        }
        bucket_maybe_release(bi);
    }
    if wait_live == 0 {
        for b in buckets.len {
            if buckets[b].used {
                buckets[b].wait_head = -1;
                buckets[b].wait_tail = -1;
                bucket_maybe_release(b);
            }
        }
        waiting.clear();
        wait_free.clear();
    }
    return 0;
}

// Bounded RFC 1951 decoder adapted from ks_inflate.goose. Keep the
// input borrowed so decoding a large response needs only one output.
root struct Inflater {
    isrc: Buf, idat: u8[>..] = [],
    huf: i64[>..] = [], hlen: i64[>..] = [],
}
struct BitIn { pos: i64, acc: i64 = 0, n: i64 = 0, eof: bool = false }
// A canonical Huffman table takes HUF numbers of es.huf: how many codes there
// are of each length, then the symbols in order.
const HUF: i64 = 16 + 288;

// Build table t from the code lengths in es.hlen.
fn huf_build(es: Inflater&, t: i64, lengths: const i64[:]) {
    let base = t * HUF;
    for i in 16 { es.huf[base + i] = 0; }
    for l in lengths { let q = base + l; es.huf[q] = es.huf[q] + 1; }
    es.huf[base] = 0;
    var next: i64[17] = [0; 17];
    for i in 1..16 { next[i + 1] = next[i] + es.huf[base + i]; }
    for s in lengths.len {
        let l = lengths[s];
        if l > 0 { es.huf[base + 16 + next[l]] = s; next[l] = next[l] + 1; }
    }
}

// ----------------------------------------------------------------- inflate
fn bi_bits(es: const Inflater&, b: BitIn&, k: i64) -> i64 {
    while b.n < k {
        if b.pos == es.isrc.len { b.eof = true; return 0; }
        b.acc = b.acc | ((pool[es.isrc.start + b.pos] as i64) << b.n);
        b.pos += 1;
        b.n += 8;
    }
    let v = b.acc & ((1 << k) - 1);
    b.acc = b.acc >> k;
    b.n -= k;
    return v;
}
fn bi_code(es: const Inflater&, b: BitIn&, t: i64) -> i64 {
    let base = t * HUF;
    var code: i64 = 0; var first: i64 = 0; var index: i64 = 0;
    for l in 1..16 {
        if b.n == 0 {
            code = code | bi_bits(es, b, 1);
            if b.eof { return -1; }
        } else { code = code | (b.acc & 1); b.acc = b.acc >> 1; b.n -= 1; }
        let count = es.huf[base + l];
        if code - count < first { return es.huf[base + 16 + index + (code - first)]; }
        index += count;
        first = (first + count) << 1;
        code = code << 1;
    }
    return -1;
}
// Return the first byte after the final block, or -1 for malformed data.
// Like the native HTTP decoder, keep completed output if input runs out.
fn inflate_until(es: Inflater&, from: i64) -> i64 {
    let len_base: i64[29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
    let len_bits: i64[29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
    let dist_base: i64[30] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
    let order: i64[19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    es.huf.resize(HUF * 3, 0);
    var b = BitIn { pos: from };
    let src = bytes(es.isrc);
    loop {
        let last = bi_bits(es, b, 1);
        let kind = bi_bits(es, b, 2);
        if b.eof { return src.len; }
        if kind == 3 { return -1; }
        if kind == 0 {
            b.acc = 0;
            b.n = 0;
            if b.pos + 4 > src.len { return src.len; }
            let n = binary::u16le(src, b.pos) as i64;
            if n + (binary::u16le(src, b.pos + 2) as i64) != 65535 { return -1; }
            b.pos += 4;
            let available = min(n, src.len - b.pos);
            if es.idat.len + available > MAX_BODY { return -1; }
            es.idat.append(src[b.pos..b.pos + available]);
            b.pos += available;
        } else {
            es.hlen.clear();
            if kind == 1 {
                for i in 288 { if i < 144 { es.hlen.push(8); } else if i < 256 { es.hlen.push(9); } else if i < 280 { es.hlen.push(7); } else { es.hlen.push(8); } }
                huf_build(es, 0, es.hlen[..]);
                es.hlen.clear();
                for i in 32 { es.hlen.push(5); }
                huf_build(es, 1, es.hlen[..]);
            } else {
                let nl = bi_bits(es, b, 5) + 257;
                let nd = bi_bits(es, b, 5) + 1;
                let nc = bi_bits(es, b, 4) + 4;
                if b.eof { return src.len; }
                if nl > 286 || nd > 30 { return -1; }
                for i in 19 { es.hlen.push(0); }
                for i in nc { let v = bi_bits(es, b, 3); es.hlen[order[i]] = v; }
                if b.eof { return src.len; }
                huf_build(es, 2, es.hlen[..]);
                if !valid_lengths(es, 2) { return -1; }
                es.hlen.clear();
                while es.hlen.len < nl + nd {
                    let s = bi_code(es, b, 2);
                    if b.eof { return src.len; }
                    if s < 0 { return -1; }
                    if s < 16 { es.hlen.push(s); continue; }
                    var rep: i64 = 0;
                    var v: i64 = 0;
                    if s == 16 {
                        if es.hlen.len == 0 { return -1; }
                        v = es.hlen[es.hlen.len - 1];
                        rep = 3 + bi_bits(es, b, 2);
                    } else if s == 17 { rep = 3 + bi_bits(es, b, 3); } else { rep = 11 + bi_bits(es, b, 7); }
                    if b.eof { return src.len; }
                    for i in rep { es.hlen.push(v); }
                }
                if es.hlen[256] == 0 || es.hlen.len > nl + nd { return -1; }
                huf_build(es, 0, es.hlen[..nl]);
                huf_build(es, 1, es.hlen[nl..]);
                if !valid_lengths(es, 0) || !valid_lengths(es, 1) { return -1; }
            }
            loop {
                let s = bi_code(es, b, 0);
                if b.eof { return src.len; }
                if s < 0 { return -1; }
                if s < 256 { if es.idat.len >= MAX_BODY { return -1; } es.idat.push(s as! u8); continue; }
                if s == 256 { break; }
                if s > 285 { return -1; }
                let n = len_base[s - 257] + bi_bits(es, b, len_bits[s - 257]);
                let ds = bi_code(es, b, 1);
                if b.eof { return src.len; }
                if ds < 0 || ds > 29 { return -1; }
                let d = dist_base[ds] + bi_bits(es, b, max(0, ds / 2 - 1));
                if b.eof { return src.len; }
                if d > es.idat.len || es.idat.len + n > MAX_BODY { return -1; }
                // With overlapping matches, bytes already copied extend the
                // repeating pattern. Double the available prefix each time.
                let at = es.idat.len;
                if n < 12 {
                    for i in n { let v = es.idat[at - d + i]; es.idat.push(v); }
                } else if d == 1 {
                    let v = es.idat[at - 1];
                    es.idat.resize(at + n, v);
                } else {
                    var written: i64 = 0;
                    while written < n {
                        let amount = min(n - written, d + written);
                        es.idat.append(es.idat[at - d..at - d + amount]);
                        written += amount;
                    }
                }
            }
        }
        if last == 1 { return b.pos; }
    }
    return -1;
}


fn valid_lengths(es: const Inflater&, t: i64) -> bool {
    var left: i64 = 1;
    var count: i64 = 0;
    for i in 1..16 {
        let n = es.huf[t * HUF + i];
        count += n;
        left = left * 2 - n;
        if left < 0 { return false; }
    }
    return left == 0 || (t == 1 && count == 0) || (t != 2 && count == 1 && es.huf[t * HUF + 1] == 1);
}

fn crc32(data: const u8[:]) -> u32 {
    var table: u32[256] = [0; 256];
    for i in 256 {
        var v = i as! u32;
        for j in 8 {
            let bit = v & 1;
            v = v >> 1;
            if bit != 0 { v ^= 0xedb88320; }
        }
        table[i] = v;
    }
    var crc: u32 = 0xffffffff;
    for ch in data { crc = (crc >> 8) ^ table[(crc ^ ch) & 255]; }
    return crc ^ 0xffffffff;
}
fn adler32(data: const u8[:]) -> u32 {
    var a: u32 = 1;
    var b: u32 = 0;
    for ch in data { a = (a + ch) % 65521; b = (b + a) % 65521; }
    return (b << 16) | a;
}
fn gunzip(z: Inflater&) -> bool {
    let src = bytes(z.isrc);
    if src[0] != 31 || (src.len >= 2 && src[1] != 139) { return false; }
    if src.len < 4 { return true; }
    let flags = src[3];
    if src[2] != 8 || flags >= 32 { return false; }
    var pos = 10;
    if pos >= src.len { return true; }
    if flags & 4 != 0 {
        if pos + 2 > src.len { return true; }
        pos += 2 + (binary::u16le(src, pos) as i64);
        if pos >= src.len { return true; }
    }
    for bit in 3..5 {
        if flags & (1 << bit) != 0 {
            while pos < src.len && src[pos] != 0 { pos += 1; }
            if pos == src.len { return true; }
            pos += 1;
        }
    }
    if flags & 2 != 0 {
        if pos + 2 > src.len { return true; }
        if (crc32(src[..pos]) & 65535) != binary::u16le(src, pos) { return false; }
        pos += 2;
    }
    // Chromium stops before the gzip trailer, even for multiple members.
    return inflate_until(z, pos) >= 0;
}
fn deflate(z: Inflater&) -> bool {
    let s = bytes(z.isrc);
    if s[0] & 15 != 8 { return inflate_until(z, 0) >= 0; }
    if s.len < 2 { return true; }
    if s[0] >= 128 || binary::u16be(s, 0) % 31 != 0 || s[1] & 32 != 0 { return false; }
    let end = inflate_until(z, 2);
    if end < 0 { return false; }
    // Check a complete Adler-32 at the stream boundary, ignoring later bytes.
    return end + 4 > s.len || adler32(z.idat[..]) == binary::u32be(s, end);
}

// Pack three bits per coding so the outermost layer is popped first.
const GZIP: i64 = 1;
const DEFLATE: i64 = 2;
const BR: i64 = 3;
const ZSTD: i64 = 4;

fn decode_body(c: Conn&) -> i64 {
    while c.coding > 0 && c.payload.len > 0 {
        var z = Inflater { isrc: c.payload };
        let coding = c.coding & 7;
        if coding == GZIP {
            if !gunzip(z) { return -1; }
        } else if coding == DEFLATE {
            if !deflate(z) { return -1; }
        } else if coding == BR {
            if ks_codecs::http_br(bytes(c.payload), z.idat, MAX_BODY) < 0 { return -1; }
        } else {
            let rc = ks_codecs::http_zstd(bytes(c.payload), z.idat, MAX_BODY);
            if rc < 0 { return rc; }
        }
        release(c.payload);
        if !fits(c.payload, z.idat.len) { return -1; }
        add(c.payload, z.idat[..]);
        c.coding >>= 3;
    }
    c.decoded = true;
    return 0;
}

// Response heads. No body bytes are dispatched until read_more grants
// one read, even when the head and the first body bytes arrived together.
fn contains_token(list: const u8[:], name: const u8[:]) -> bool {
    for item in split(list, ',') { if trim(item) == name { return true; } }
    return false;
}
// Only spaces and tabs around a header's value aren't part of it. trim() takes more.
fn field_value(s: const u8[:]) -> const u8[:] {
    var from = 0;
    var end = s.len;
    while from < end && contains(" \t", s[from]) { from += 1; }
    while end > from && contains(" \t", s[end-1]) { end -= 1; }
    return s[from..end];
}
fn valid_utf8_no_bom(s: const u8[:]) -> bool {
    if s.len >= 3 && s[0] == 0xEF && s[1] == 0xBB && s[2] == 0xBF { return false; }
    return valid_utf8(s);
}
fn parse_head(c: Conn&, head: const u8[:], out_info: u8[>..]&, out_status: i64&) -> bool {
    if contains(head, 0) { return false; }
    let lines = split(head, '\n');
    if lines.len == 0 { return false; }
    let status_line = trim_end(lines[0]);
    let http10 = starts_with(status_line, "HTTP/1.0 ");
    // This one only comes from ks_http2.
    let h2 = c.sock.h2 >= 0;
    if !http10 && !starts_with(status_line, if h2 { "HTTP/2 " } else { "HTTP/1.1 " }) { return false; }
    let status_text = trim_start(status_line[if h2 { 7 } else { 9 }..]);
    if status_text.len < 3 || (status_text.len > 3 && !contains(" \t", status_text[3])) { return false; }
    let status = number(status_text[..3], 10);
    if status < 100 { return false; }
    let reason = trim(status_text[3..]);
    if contains(reason, '\r') { return false; }
    if status < 200 && status != 101 {
        c.interim += 1;
        return c.interim <= 16;
    }
    var keep = !http10 && c.interim == 0 && status >= 200 && status <= 599 && ends_with(head, "\r\n\r\n");
    var pairs = str("[");
    var length: const u8[:] = "";
    var has_length = false;
    var upgrade = false;
    var connection = false;
    var accepted = false;
    var protocol: const u8[:] = "";
    for line, i in lines {
        if line.len == 0 { continue; }
        var end = line.len;
        if line[end-1] == '\r' { end -= 1; } else { keep = false; }
        let row = line[..end];
        if contains(row, '\r') { return false; }
        if i == 0 || row.len == 0 { continue; }
        let key, raw, found = split_once(row, ':');
        if !found || !token(key) { return false; }
        let value = field_value(raw);
        header_pair(pairs, key, value);
        let name = lower(key);
        if name[..] == "connection" {
            let v = lower(value);
            if v[..] != "keep-alive" { keep = false; }
            if contains_token(v[..], "upgrade") { connection = true; }
        } else if name[..] == "upgrade" {
            keep = false;
            upgrade = lower(value)[..] == "websocket";
        } else if c.ws {
            if name[..] == "sec-websocket-accept" {
                if accepted || value != bytes(c.accept) { return false; }
                accepted = true;
            } else if name[..] == "sec-websocket-protocol" {
                if protocol.len != 0 || !token(value) || !contains_token(bytes(c.protocols), value) { return false; }
                protocol = value;
            } else if name[..] == "sec-websocket-extensions" { return false; }
        } else if name[..] == "content-length" {
            for part in split(value, ',') {
                let v = trim(part);
                if has_length {
                    keep = false;
                    if length != v { return false; }
                }
                length = v;
                has_length = true;
            }
        } else if name[..] == "transfer-encoding" {
            if c.chunked || lower(value)[..] != "chunked" { return false; }
            c.chunked = true;
        } else if name[..] == "content-encoding" {
            for item in split(value, ',') {
                let coding = lower(trim(item));
                if c.coding < 0 || coding[..] == "identity" { continue; }
                // The network layer rejects chains longer than ten before reading.
                if c.coding >= 1 << (3 * 9) { c.coding = -1; continue; }
                c.coding <<= 3;
                if coding[..] == "gzip" || coding[..] == "x-gzip" { c.coding |= GZIP; }
                else if coding[..] == "deflate" { c.coding |= DEFLATE; }
                else if coding[..] == "br" { c.coding |= BR; }
                else if coding[..] == "zstd" { c.coding |= ZSTD; }
                else { c.coding = -1; }
            }
        }
    }
    pairs.push(']');
    if c.ws {
        if h2 { if status / 100 != 2 { return false; } }
        else if status != 101 || http10 || !accepted || !upgrade || !connection { return false; }
        var info = str("{\"protocol\":");
        json::format_string(info, protocol);
        if h2 { info.append(str(",\"status\":", status)); }
        info.append(",\"headers\":"); info.append(pairs[..]); info.push('}');
        post(9, c.id, info[..]);
        c.state = OPEN;
        release(c.accept); release(c.protocols);
        return true;
    }
    if has_length && c.chunked { return false; }
    let empty = c.head_only || status == 101 || status == 204 || status == 205 || status == 304;
    if empty { c.chunked = false; }
    else if !c.chunked {
        if has_length {
            c.left = number(length, 10);
            if c.left < 0 { return false; }
        } else { c.eof_mode = true; }
        // The stream has an end of its own, which has to be in the right place.
        if h2 { c.length = if has_length { c.left } else { -1 }; c.left = 0; c.eof_mode = true; }
    }
    c.keep = keep;
    out_status = status;
    out_info.clear();
    out_info.append(str("{\"status\":", status, ",\"statusText\":"));
    quoted_latin(out_info, reason);
    out_info.append(",\"headers\":"); out_info.append(pairs[..]);
    if !c.omit_req_headers {
        out_info.append(",\"requestHeaders\":"); out_info.append(bytes(c.request_headers));
    }
    out_info.append(",\"protocol\":");
    out_info.append(if h2 { "\"h2\"" } else if http10 { "\"http/1.0\"" } else { "\"http/1.1\"" });
    out_info.append(",\"remoteIPAddress\":");
    if c.sock.v6 { out_info.append("\"::1\""); } else { out_info.append("\"127.0.0.1\""); }
    out_info.append(str(",\"remotePort\":", c.sock.origin.port, ",\"connectionId\":", c.sock.serial,
                        ",\"headerBytes\":", head.len, ",\"connectionReused\":"));
    json::format_bool(out_info, c.reused);
    if empty { out_info.append(",\"noBody\":true"); }
    release(c.request_headers);
    c.head_only = empty;
    c.state = PAUSED;
    return true;
}

var scratch: u8[65536] = [0; 65536];
// Reads records until one has something for the page. What is left of the last
// one waits in `sealed`, so a whole record never does.
fn receive_sealed(c: Conn&, plain: u8[>..]&) -> i64 {
    if ks_tls::closed(c.sock.tls) { return 0; }
    var reply: u8[>..] = [];
    // Records without any data can't keep the host here for long.
    for _ in 64 {
        let n = ks_linux::recv(c.sock.fd, scratch[..]);
        if n == 0 && c.sock.sealed.len > 0 { return ks_linux::ECONNRESET; }
        if n <= 0 { return n; }
        if !fits(c.sock.sealed, n) { return ks_linux::ENOBUFS; }
        add(c.sock.sealed, scratch[..n]);
        let used = ks_tls::receive(c.sock.tls, bytes(c.sock.sealed), plain, reply);
        if used < 0 { return ks_linux::ECONNRESET; }
        consume(c.sock.sealed, used);
        if plain.len > 0 {
            if c.state < OPEN { refresh(c); }
            return plain.len;
        }
        if ks_tls::closed(c.sock.tls) { return 0; }
    }
    return ks_linux::EAGAIN;
}
// Sends what it can and goes on reading, unlike flush.
fn send_along(c: Conn&) -> bool {
    while c.sent < c.output.len {
        let n = ks_linux::send_nosig(c.sock.fd, bytes(c.output)[c.sent..]);
        if n == ks_linux::EAGAIN { return watch(c.sock, ks_linux::EPOLLIN | ks_linux::EPOLLOUT, c.ws); }
        if n <= 0 { return false; }
        c.sent += n;
    }
    release(c.output);
    c.sent = 0;
    return c.sock.watch & ks_linux::EPOLLOUT == 0 || watch(c.sock, ks_linux::EPOLLIN, c.ws);
}
// Reads what belongs to the newest stream. Only the end of that is an end: a
// connection that closes before it is broken.
fn receive_stream(c: Conn&) -> i64 {
    let h2 = c.sock.h2;
    // Ends with what it has read: no event would tell of that again.
    for turn in 65 {
        var text: u8[>..] = [];
        var reply: u8[>..] = [];
        let used = ks_http2::receive(h2, bytes(c.sock.framed), text, reply);
        if used < 0 { return ks_linux::ECONNRESET; }
        consume(c.sock.framed, used);
        if reply.len > 0 {
            let from = c.output.len;
            if !fits(c.output, reply.len) { return ks_linux::ENOBUFS; }
            add(c.output, reply[..]);
            if !seal(c, from) { return ks_linux::ENOBUFS; }
        }
        if !pump(c) || !send_along(c) { return ks_linux::ECONNRESET; }
        if text.len > 0 {
            if !fits(c.input, text.len) { return ks_linux::ENOBUFS; }
            add(c.input, text[..]);
            return text.len;
        }
        if c.asked && ks_http2::ended(h2) { return 0; }
        if turn == 64 { break; }
        var plain: u8[>..] = [];
        let n = receive_sealed(c, plain);
        if n <= 0 { return if n == 0 { ks_linux::ECONNRESET } else { n }; }
        if !fits(c.sock.framed, n) { return ks_linux::ENOBUFS; }
        add(c.sock.framed, plain[..]);
    }
    return ks_linux::EAGAIN;
}
fn receive(c: Conn&) -> i64 {
    if c.sock.h2 >= 0 { return receive_stream(c); }
    if c.sock.tls >= 0 {
        var plain: u8[>..] = [];
        let n = receive_sealed(c, plain);
        if n > 0 {
            if !fits(c.input, n) { return ks_linux::ENOBUFS; }
            add(c.input, plain[..]);
        }
        return n;
    }
    if !fits(c.input, scratch.len) { return ks_linux::ENOBUFS; }
    let n = ks_linux::recv(c.sock.fd, scratch[..]);
    if n > 0 {
        add(c.input, scratch[..n]);
        if c.state < OPEN { refresh(c); }
    }
    return n;
}
fn read_head(c: Conn&) {
    let n = receive(c);
    if n == ks_linux::EAGAIN { return; }
    if n < 0 { fail(c, "EMPTY_RESPONSE"); return; }
    var head_info: u8[>..] = [];
    var head_status: i64 = 0;
    while c.state == HEAD {
        let data = bytes(c.input);
        var end = 0;
        for i in c.scanned..min(data.len, MAX_HEAD) {
            if data[i] == '\n' && ((i > 0 && data[i-1] == '\n') || (i >= 3 && data[i-3..i+1] == "\r\n\r\n")) {
                end = i + 1;
                break;
            }
        }
        if end == 0 && n == 0 && data.len > 0 && data[data.len-1] == '\n' { end = data.len; }
        if end == 0 {
            if n == 0 || data.len >= MAX_HEAD { fail(c, "EMPTY_RESPONSE"); }
            else { c.scanned = data.len; }
            return;
        }
        if !parse_head(c, data[..end], head_info, head_status) { fail(c, "EMPTY_RESPONSE"); return; }
        consume(c.input, end);
        c.scanned = 0;
    }
    if c.ws { return; }
    if c.head_only {
        head_info.push('}');
        post(6, c.id, head_info[..]);
        complete(c, true);
        return;
    }
    if c.whole && head_status == 200 && !c.chunked && !c.eof_mode && c.coding == 0 &&
       c.left >= 1 && c.left <= 12582912 {
        var reads = 0;
        while c.input.len < c.left && reads < 64 {
            let rn = receive(c);
            if rn <= 0 { break; }
            reads += 1;
        }
        if c.input.len >= c.left && valid_utf8_no_bom(bytes(c.input)[..c.left]) {
            head_info.push('\n');
            head_info.append(bytes(c.input)[..c.left]);
            post(28, c.id, head_info[..]);
            c.wire = c.left;
            c.left = 0;
            consume(c.input, c.wire);
            complete(c, true);
            return;
        }
    }
    head_info.push('}');
    post(6, c.id, head_info[..]);
    interest(c, 0);
}

// Consume one chunk delimiter, size line or trailer. Preserve partial
// lines across readiness notifications, including a split CRLF.
fn chunk_line(c: Conn&) -> i64 {
    let buf = bytes(c.input)[c.offset..];
    let nl = position(buf[c.scanned..], '\n');
    if nl < 0 {
        if buf.len >= c.budget { return -1; }
        c.scanned = buf.len;
        return 0;
    }
    let count = c.scanned + nl + 1;
    if count > c.budget || count < 2 || buf[count-2] != '\r' { return -1; }
    let line = buf[..count-2];
    if contains(line, 0) || contains(line, '\r') { return -1; }
    c.scanned = 0;
    c.offset += count;
    c.framing += count;
    c.budget -= count;
    if c.trailers {
        if line.len == 0 { c.chunked = false; }
    } else if c.separator {
        if line.len != 0 { return -1; }
        c.separator = false;
    } else {
        let size, _, _ = split_once(line, ';');
        c.left = number(size, 16);
        if c.left < 0 { return -1; }
        if c.left == 0 { c.trailers = true; }
        else { c.separator = true; c.budget = MAX_HEAD; }
    }
    return 1;
}
fn pause_body(c: Conn&, part: const u8[:]) {
    post(17, c.id, part);
    c.state = PAUSED;
    interest(c, 0);
}
fn decoded_part(c: Conn&) {
    if c.offset == c.payload.len { complete(c, false); return; }
    let end = min(c.payload.len, c.offset + 262144);
    pause_body(c, bytes(c.payload)[c.offset..end]);
    c.offset = end;
}
fn pull(c: Conn&) {
    if c.decoded { decoded_part(c); return; }
    let compressed = c.coding > 0;
    if c.whole && !compressed && !c.eof_mode {
        var wreads = 0;
        loop {
            if c.chunked && c.left == 0 {
                let rc = chunk_line(c);
                if rc < 0 { fail(c, "ECONNRESET"); return; }
                if rc > 0 { continue; }
            } else if !c.chunked && c.left == 0 { break; }
            else if c.offset < c.input.len {
                let n = min(c.input.len - c.offset, c.left);
                if c.payload.len + n > 12582912 || !fits(c.payload, n) {
                    consume(c.input, c.offset);
                    c.offset = 0;
                    c.whole = false;
                    if c.payload.len > 0 {
                        pause_body(c, bytes(c.payload));
                        release(c.payload);
                        return;
                    }
                    break;
                }
                c.wire += n;
                if c.wire > MAX_BODY { fail(c, ""); return; }
                add(c.payload, bytes(c.input)[c.offset..c.offset + n]);
                c.offset += n;
                c.left -= n;
                continue;
            }
            consume(c.input, c.offset);
            c.offset = 0;
            var n = ks_linux::EAGAIN;
            if wreads < 256 { n = receive(c); wreads += 1; }
            if n > 0 { continue; }
            if n == ks_linux::EAGAIN { interest(c, ks_linux::EPOLLIN); return; }
            fail(c, "ECONNRESET");
            return;
        }
        if c.whole {
            consume(c.input, c.offset);
            c.offset = 0;
            if c.payload.len >= 1 && valid_utf8_no_bom(bytes(c.payload)) {
                if c.framing == 0 && c.payload.len == c.wire {
                    post(29, c.id, bytes(c.payload));
                } else {
                    var pkt = str(c.wire, " ", c.framing, "\n");
                    pkt.append(bytes(c.payload));
                    post(27, c.id, pkt[..]);
                }
                complete(c, true);
                return;
            }
            if c.payload.len > 0 {
                if c.framing == 0 {
                    post(19, c.id, bytes(c.payload));
                    complete(c, true);
                    return;
                }
                c.whole = false;
                pause_body(c, bytes(c.payload));
                release(c.payload);
                return;
            }
            complete(c, false);
            return;
        }
    }
    var limit = 262144;
    if c.wire == 0 && !c.chunked && c.left > limit && c.left <= 12582912 { limit = c.left; }
    let max_reads = if !c.chunked && limit > 262144 { 256 } else { 32 };
    var part: u8[>..] = [];
    var reads = 0;
    loop {
        if c.chunked && c.left == 0 {
            let rc = chunk_line(c);
            if rc < 0 { fail(c, "ECONNRESET"); return; }
            if rc > 0 { continue; }
        } else if !c.eof_mode && c.left == 0 { break; }
        else if c.offset < c.input.len {
            var n = c.input.len - c.offset;
            if !c.eof_mode { n = min(n, c.left); }
            if !compressed { n = min(n, limit - part.len); }
            c.wire += n;
            if c.wire > MAX_BODY { fail(c, ""); return; }
            let data = bytes(c.input)[c.offset..c.offset+n];
            if compressed {
                if !fits(c.payload, n) { fail(c, ""); return; }
                add(c.payload, data);
            }
            else { part.append(data); }
            c.offset += n;
            if !c.eof_mode { c.left -= n; }
            if !compressed && (c.chunked || part.len == limit) && (c.chunked || c.eof_mode || c.left > 0) {
                pause_body(c, part[..]);
                return;
            }
            continue;
        }
        consume(c.input, c.offset);
        c.offset = 0;
        var n = ks_linux::EAGAIN;
        // A stream that has ended leaves nothing on the connection to wait for.
        if reads < max_reads || (c.sock.h2 >= 0 && ks_http2::ended(c.sock.h2)) { n = receive(c); reads += 1; }
        if n > 0 { continue; }
        if part.len > 0 { pause_body(c, part[..]); return; }
        if n == ks_linux::EAGAIN { interest(c, ks_linux::EPOLLIN); return; }
        if n == 0 && c.eof_mode && (c.length < 0 || c.length == c.wire) { break; }
        fail(c, "ECONNRESET");
        return;
    }
    consume(c.input, c.offset);
    c.offset = 0;
    if compressed {
        let rc = decode_body(c);
        if rc == ks_codecs::WINDOW_TOO_BIG { fail(c, "ZSTD_WINDOW_SIZE_TOO_BIG"); return; }
        if rc < 0 { fail(c, "CONTENT_DECODING_FAILED"); return; }
        decoded_part(c);
        return;
    }
    if part.len > 0 {
        let evk = if part.len == c.wire && c.framing == 0 && part.len >= 256 { 29 } else { 19 };
        post(evk, c.id, part[..]);
    }
    complete(c, part.len > 0);
}
fn read_more(id: i64) -> i64 {
    let i = find_id(id, false);
    if i < 0 || active[i].state != PAUSED { return -1; }
    active[i].state = READING;
    refresh(active[i]);
    pull(active[i]);
    if active[i].state == DEAD { schedule(); }
    return 0;
}

fn tick(now_ms: i64) -> i64 {
    if idle.len == 0 && active.len == 0 {
        cached_next_ms = -1;
        tick_synced = true;
        return -1;
    }
    if tick_synced {
        if cached_next_ms < 0 { return -1; }
        if cached_next_ms > now_ms { return cached_next_ms - now_ms; }
    }
    var next: i64 = -1;
    var i = idle.len;
    while i > 0 {
        i -= 1;
        if idle[i].expires <= now_ms { discard(i); }
        else if next < 0 || idle[i].expires < next { next = idle[i].expires; }
    }
    var expired = false;
    for j in active.len {
        let c = active[j];
        if c.state != PAUSED && c.state != OPEN {
            if c.deadline <= now_ms {
                fail(active[j], "ETIMEDOUT");
                expired = true;
            } else if next < 0 || c.deadline < next {
                next = c.deadline;
            }
        }
    }
    if expired {
        schedule();
        next = -1;
        for k in idle.len {
            if next < 0 || idle[k].expires < next { next = idle[k].expires; }
        }
        for c in active {
            if c.state == PAUSED || c.state == OPEN { continue; }
            if next < 0 || c.deadline < next { next = c.deadline; }
        }
    }
    cached_next_ms = next;
    last_tick_ms = now_ms;
    tick_synced = true;
    if next < 0 { return -1; }
    return max(0, next - now_ms);
}
fn ready(idx: i64) {
    if active[idx].state == CONNECTING {
        let err = ks_linux::getsockopt_i32(active[idx].sock.fd, ks_linux::SOL_SOCKET, ks_linux::SO_ERROR);
        if err != 0 { connect_error(idx, abs(err)); return; }
        connected(active[idx]);
    }
    if active[idx].state == WRITING || (active[idx].state <= SECURING && active[idx].output.len > 0) { flush(active[idx]); }
    else if active[idx].state == TUNNELING { tunnel(active[idx]); }
    else if active[idx].state == SECURING { secure(active[idx]); }
    else if active[idx].state == HEAD { read_head(active[idx]); }
    else if active[idx].state == READING { pull(active[idx]); }
}
fn handle_fd(fd: i64, events: i64) {
    if events == 0 { return; }
    if fd >= 0 && fd < FD_TAB_SIZE {
        let e = fd_tab[fd] as i64;
        if e < 0 {
            let ii = -e - 1;
            if ii < idle.len && idle[ii].sock.fd == fd { discard(ii); }
            return;
        }
        if e > 0 {
            let ai = e - 1;
            if ai < active.len && !active[ai].ws && active[ai].sock.fd == fd {
                ready(ai);
                if active[ai].state == DEAD { schedule(); }
            }
        }
        return;
    }
    for i in idle.len {
        if idle[i].sock.fd == fd { discard(i); return; }
    }
    for i in active.len {
        if !active[i].ws && active[i].sock.fd == fd {
            ready(i);
            if active[i].state == DEAD { schedule(); }
            return;
        }
    }
}

// RFC 6455.
fn valid_utf8(s: const u8[:]) -> bool {
    var i = 0;
    while i < s.len {
        let b = s[i];
        i += 1;
        if b < 128 { continue; }
        if b < 194 || b > 244 || i == s.len { return false; }
        let next = s[i];
        if (b == 224 && next < 160) || (b == 237 && next > 159) ||
           (b == 240 && next < 144) || (b == 244 && next > 143) { return false; }
        var n = 1;
        if b >= 240 { n = 3; } else if b >= 224 { n = 2; }
        if i + n > s.len { return false; }
        for j in n { if s[i+j] & 192 != 128 { return false; } }
        i += n;
    }
    return true;
}
// Stands for a closing frame that has no code. It never is in one.
const NO_CODE = 1005;
fn close_code(code: i64) -> bool {
    return (code >= 1000 && code <= 1014 && code != 1004 && code != 1005 && code != 1006) ||
           (code >= 3000 && code <= 4999);
}
fn framed_size(c: const Conn&, n: i64) -> i64 {
    return if c.sock.tls < 0 { n + 14 } else { ks_tls::sealed_size(n + 14) };
}
fn has_room(c: const Conn&, n: i64) -> bool {
    return fits(if c.sock.h2 < 0 { c.output } else { c.request }, framed_size(c, n));
}
fn masked(b: Buf&, prefix: const u8[:], data: const u8[:], mask: u8[4]) {
    add(b, prefix);
    let at = b.len;
    add(b, data);
    for i in data.len { pool[b.start + at + i] ^= mask[i & 3]; }
}
fn frame(c: Conn&, opcode: u8, data: const u8[:]) -> bool {
    var mask: u8[4] = [0; 4];
    if data.len > MAX_BODY || !has_room(c, data.len) || ks_linux::getrandom(mask[..]) != 4 { return false; }
    var prefix: u8[>..] = [];
    prefix.push(128 | opcode);
    if data.len < 126 { prefix.push(128 | (data.len as! u8)); }
    else if data.len <= 65535 { prefix.push(254); binary::write_u16be(prefix, data.len as! u16); }
    else { prefix.push(255); binary::write_u64be(prefix, data.len as! u64); }
    prefix.append(mask[..]);
    if c.sock.h2 >= 0 {
        if c.given > 0 { consume(c.request, c.given); c.given = 0; }
        masked(c.request, prefix[..], data, mask);
        return pump(c);
    }
    let from = c.output.len - c.sent;
    if c.sent > 0 { consume(c.output, c.sent); c.sent = 0; }
    masked(c.output, prefix[..], data, mask);
    return seal(c, from);
}
fn ws_send(id: i64, binary: bool, data: const u8[:]) -> i64 {
    let i = find_id(id, true);
    if i < 0 { return -1; }
    if active[i].state != OPEN { return 0; }
    // The other end reads too slowly, and there's no room to keep more for it.
    if !has_room(active[i], data.len) {
        fail(active[i], "");
        schedule();
        return -1;
    }
    if binary {
        if !frame(active[i], 2, data) { return -1; }
    } else if !valid_utf8(data) || !frame(active[i], 1, data) { return -1; }
    flush(active[i]);
    if active[i].state == DEAD { schedule(); }
    return 0;
}
fn ws_close(id: i64, code: i64, reason: const u8[:]) -> i64 {
    let i = find_id(id, true);
    if i < 0 { return -1; }
    if active[i].state == CLOSING { return 0; }
    if active[i].state < OPEN { fail(active[i], ""); }
    else {
        var buf: u8[>..] = [];
        if code != NO_CODE {
            if !close_code(code) || reason.len > 123 || !valid_utf8(reason) { return -1; }
            binary::write_u16be(buf, code as! u16);
            buf.append(reason);
        }
        if !frame(active[i], 8, buf[..]) { return -1; }
        active[i].state = CLOSING;
        refresh(active[i]);
        flush(active[i]);
    }
    if active[i].state == DEAD { schedule(); }
    return 0;
}
fn peer_close(c: Conn&, data: const u8[:]) -> bool {
    if data.len == 1 { return false; }
    var code = NO_CODE;
    var reason: const u8[:] = "";
    if data.len >= 2 {
        code = binary::u16be(data, 0) as i64;
        reason = data[2..];
        if !close_code(code) || !valid_utf8(reason) { return false; }
    }
    if c.state == OPEN && !frame(c, 8, data) { return false; }
    var info = str("{\"code\":", code, ",\"reason\":");
    json::format_string(info, reason);
    info.append(",\"wasClean\":true}");
    post(12, c.id, info[..]);
    c.state = CLOSING;
    c.peer_closed = true;
    refresh(c);
    return true;
}
fn ws_frame(c: Conn&, op: u8, fin: bool, data: const u8[:]) -> bool {
    if op >= 8 {
        if !fin || data.len > 125 { return false; }
        if op == 8 { return peer_close(c, data); }
        if op == 9 { return frame(c, 10, data); }
        return op == 10;
    }
    if op > 2 || (op == 0) != (c.opcode != 0) || c.payload.len + data.len > MAX_BODY || !fits(c.payload, data.len) { return false; }
    if op != 0 { c.opcode = op; }
    add(c.payload, data);
    if !fin { return true; }
    if c.opcode == 1 {
        if !valid_utf8(bytes(c.payload)) { return false; }
        post(10, c.id, bytes(c.payload));
    } else {
        post(11, c.id, bytes(c.payload));
    }
    c.opcode = 0;
    release(c.payload);
    return true;
}
fn frames(c: Conn&) -> bool {
    let data = bytes(c.input);
    var pos = 0;
    while pos + 2 <= data.len {
        let first = data[pos];
        let second = data[pos+1];
        if first & 112 != 0 || second >= 128 { return false; }
        var n = second as i64;
        var start = pos + 2;
        if n == 126 {
            if start + 2 > data.len { break; }
            n = binary::u16be(data, start) as i64;
            if n < 126 { return false; }
            start += 2;
        } else if n == 127 {
            if start + 8 > data.len { break; }
            n = binary::u64be(data, start) as! i64;
            if n < 65536 { return false; }
            start += 8;
        }
        if n > MAX_BODY || (first & 8 != 0 && n > 125) { return false; }
        if start + n > data.len { break; }
        pos = start + n;
        if !ws_frame(c, first & 15, first >= 128, data[start..pos]) { return false; }
        if c.peer_closed { break; }
    }
    if pos > 0 { consume(c.input, pos); }
    return true;
}
fn ws_ready(idx: i64, events: i64) {
    if active[idx].state < OPEN {
        ready(idx);
        if active[idx].state != OPEN { return; }
    } else if !active[idx].peer_closed && events & (ks_linux::EPOLLIN | ks_linux::EPOLLERR | ks_linux::EPOLLHUP) != 0 {
        let n = receive(active[idx]);
        if n <= 0 && n != ks_linux::EAGAIN { fail(active[idx], ""); return; }
    }
    if !active[idx].peer_closed && !frames(active[idx]) { fail(active[idx], ""); return; }
    // Nothing else tells of the end of a stream that came with the last frame.
    if !active[idx].peer_closed && active[idx].sock.h2 >= 0 && ks_http2::ended(active[idx].sock.h2) { fail(active[idx], ""); return; }
    if active[idx].output.len > 0 || active[idx].peer_closed { flush(active[idx]); }
}
fn ws_handle_fd(fd: i64, events: i64) {
    if events == 0 { return; }
    if fd >= 0 && fd < FD_TAB_SIZE {
        let e = fd_tab[fd] as i64;
        if e > 0 {
            let ai = e - 1;
            if ai < active.len && active[ai].ws && active[ai].sock.fd == fd {
                ws_ready(ai, events);
                if active[ai].state == DEAD { schedule(); }
            }
        }
        return;
    }
    for i in active.len {
        if active[i].ws && active[i].sock.fd == fd {
            ws_ready(i, events);
            if active[i].state == DEAD { schedule(); }
            return;
        }
    }
}
