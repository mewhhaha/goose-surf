// The CDP host runs the shared browser modules on our own VM. The native
// adapter owns file descriptors. Never compile client or page messages here.
import es_lib;
import es_lib2;
import es_lib3;
import es_regex;
import es_run;
import es_gc;
import es_jit;
import ks_discard;
import ks_encoding;
import ks_prelude;
import ks_prelude_io;
import ks_host_io;
import ks_linux;
import ks_http1;
import os;

fn host_leaf(es: Es&, op: i64, base: i64, argc: i64) -> bool { return false; }
fn host_style_get(es: Es&, p: i64, key: i64) -> Val, bool { return v_undef(), false; }
fn host_init(es: Es&) {
    let _f = def_fn(es, es.global, "bridge", 2000, 3);
}
recursive fn host_pause(es: Es&, exception: bool, rejection: bool, handled: i64, bp_pc: i64) {}
fn host_script_event(es: Es&, file: i64, world: i64, failed: bool) {}
fn host_timer_ran(es: Es&) {}
fn vt_forget(es: Es&, i: i64) {}
fn host_timer_start(es: Es&) -> i64 { return -1; }
recursive fn host_timer_done(es: Es&, start: i64, repeat: bool, handler: Val) {}
fn host_job_start(es: const Es&) -> i64 { return -1; }
recursive fn host_job_done(es: Es&, start: i64, rejected: bool) -> i64 { return -1; }
fn host_clock(es: Es&) { es.now_ticks = ks_linux::clock_ticks_100us(); }
fn host_timer_base(es: Es&) -> i64 { return ks_linux::clock_ticks_100us() + 1; }
fn host_now_ms(es: Es&) -> f64 { return (time_ns() / 1000000) as f64; }
fn host_now_ms_fast() -> f64 { return (time_ns() / 1000000) as f64; }
fn console_call(es: Es&, id: i64, ab: i64, argc: i64) {}
recursive fn host_report(es: Es&, e: Val) { report_uncaught(es, e); }
recursive fn host_report_of(es: Es&, callback: Val, e: Val) { report_uncaught(es, e); }
fn host_muted(es: Es&) -> bool { return false; }
recursive fn host_eval(es: Es&, realm: i64, code: Val, parts: Val) -> Val, bool { return code, true; }
recursive fn host_code(es: Es&, realm: i64, part: Val) -> Val, bool { return part, true; }

// How much of the heap stays in use before someone has to go, and how much text
// one event may leave behind. The largest message fits in the rest of the 4 GiB.
const HEAP_FULL: i64 = 2147483648;
const HEAP_NORMAL: i64 = 8388608;
const HEAP_SMALL: i64 = 134217728;
const EVENT_UNITS_MAX: i64 = 1610612736;
const EVENTS_COLLECT: i64 = 16777216; // collect after this many bytes of events when heap grew

var heap_due: i64 = HEAP_NORMAL * 2;
var pages_dirty: bool = false;
var host_in_buf: u8[>..] = [];
var host_out_buf: u8[>..] = [];
var host_hdr_buf: u8[>..] = [];
var host_a_headers: i64 = -1;
var host_a_statusText: i64 = -1;
var host_a_mime: i64 = -1;
var host_a_charset: i64 = -1;
var host_a_headerBytes: i64 = -1;
var host_off_headers: i64 = -1;
var host_off_statusText: i64 = -1;
var host_off_mime: i64 = -1;
var host_off_charset: i64 = -1;
var host_off_headerBytes: i64 = -1;

fn host_own_prop_fast(es: const Es&, o: i64, key_id: i64, cached_off: i64&) -> Val {
    let first: i64 = es.objs[o].first;
    let last: i64 = es.objs[o].last;
    if first >= 0 && last - first + 1 == (es.objs[o].count as i64) {
        if cached_off >= 0 {
            let p = first + cached_off;
            if p <= last && (es.props[p].key as i64) == key_id && (es.props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                return val_unpack(es.props[p].v);
            }
        }
        var p = first;
        while p <= last {
            if (es.props[p].key as i64) == key_id && (es.props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                cached_off = p - first;
                return val_unpack(es.props[p].v);
            }
            p += 1;
        }
        return v_undef();
    }
    var p: i64 = first;
    while p >= 0 {
        if (es.props[p].key as i64) == key_id && (es.props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
            return val_unpack(es.props[p].v);
        }
        p = es.props[p].next as i64;
    }
    return v_undef();
}

fn host_append_url_json(es: const Es&, sid: i64, out: u8[>..]&) {
    let s = es.strs[sid];
    if s.len > 0 && es.units[s.start] == '"' {
        str_utf8(es, sid, out);
    } else {
        out.push('"');
        str_utf8(es, sid, out);
        out.push('"');
    }
}

fn host_append_sec_val(es: Es&, v: Val, out: u8[>..]&) {
    if v.k == VK_STR {
        str_utf8(es, v.r, out);
        return;
    }
    let ms = v.n as! i64;
    if ms >= 0 && (ms as f64) == v.n {
        let sec = ms / 1000;
        let rem = ms % 1000;
        format_int(out, sec);
        if rem > 0 {
            out.push('.');
            let d1 = rem / 100;
            let d2 = (rem / 10) % 10;
            let d3 = rem % 10;
            out.push((48 + d1) as! u8);
            if d2 != 0 || d3 != 0 { out.push((48 + d2) as! u8); }
            if d3 != 0 { out.push((48 + d3) as! u8); }
        }
        return;
    }
    host_append_num(es, v.n / 1000.0, out);
}

fn host_append_ms_val(es: Es&, v: Val, out: u8[>..]&) {
    if v.k == VK_STR {
        str_utf8(es, v.r, out);
        return;
    }
    host_append_num(es, v.n, out);
}

// Cached atoms for host-side fast ASCII HTTP(S) URL parser (ks-serve only).
var hu_init: bool = false;
var hu_scheme: i64 = -1; var hu_user: i64 = -1; var hu_pass: i64 = -1;
var hu_host: i64 = -1; var hu_port: i64 = -1; var hu_path: i64 = -1;
var hu_p: i64 = -1; var hu_query: i64 = -1; var hu_frag: i64 = -1;
var hu_orig: i64 = -1; var hu_href: i64 = -1; var hu_ro: i64 = -1;
var hu_http: i64 = -1; var hu_https: i64 = -1; var hu_slash: i64 = -1;

fn host_url_atoms_init(es: Es&) {
    if hu_init { return; }
    hu_scheme = atom(es, "scheme");
    hu_user = atom(es, "username");
    hu_pass = atom(es, "password");
    hu_host = atom(es, "host");
    hu_port = atom(es, "port");
    hu_path = atom(es, "path");
    hu_p = atom(es, "_p");
    hu_query = atom(es, "query");
    hu_frag = atom(es, "fragment");
    hu_orig = atom(es, "_orig");
    hu_href = atom(es, "_href");
    hu_ro = atom(es, "_ro");
    hu_http = atom(es, "http");
    hu_https = atom(es, "https");
    hu_slash = atom(es, "/");
    hu_init = true;
}
inline fn url_is_host(c: i64) -> bool { return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-'; }
inline fn url_is_path(c: i64) -> bool {
    return c >= 33 && c <= 126 && c != 34 && c != 35 && c != 37 && c != 60 && c != 62 && c != 63 && c != 92 && c != 94 && c != 96 && c != 123 && c != 125;
}
inline fn url_is_query(c: i64) -> bool {
    return c >= 33 && c <= 126 && c != 34 && c != 35 && c != 39 && c != 60 && c != 62;
}
inline fn url_is_frag(c: i64) -> bool {
    return c >= 33 && c <= 126 && c != 34 && c != 60 && c != 62 && c != 96;
}
fn host_url_host_ok(es: const Es&, lo: i64, hi: i64) -> bool {
    var last_dot = -1;
    var k = hi - 1;
    while k >= lo {
        if es.units[k] as i64 == '.' { last_dot = k; break; }
        k -= 1;
    }
    let first_c = es.units[if last_dot >= 0 { last_dot + 1 } else { lo }] as i64;
    if first_c < '0' || first_c > '9' { return true; }
    // Numeric last label: require strict 4-octet decimal IPv4 (no leading zeros, <= 255).
    var p = lo;
    for oct in 4 {
        if p >= hi { return false; }
        let c0 = es.units[p] as i64;
        if c0 < '0' || c0 > '9' { return false; }
        var v = c0 - '0';
        var digits = 1;
        p += 1;
        if c0 != '0' {
            while p < hi && digits < 3 {
                let c = es.units[p] as i64;
                if c < '0' || c > '9' { break; }
                v = v * 10 + (c - '0');
                digits += 1;
                p += 1;
            }
        }
        if v > 255 { return false; }
        if oct < 3 {
            if p >= hi || es.units[p] as i64 != '.' { return false; }
            p += 1;
        }
    }
    return p == hi;
}
fn host_make_url_obj(es: Es&, scheme: Val, user: Val, pass: Val, host: Val, port: Val, p_val: Val, query: Val, frag: Val, orig: Val, href: Val) -> Val {
    let o = obj_new(es, es.realms[0].intrinsics[P_OBJECT], OC_PLAIN);
    let _ = add_prop(es, o, hu_scheme, scheme, PF_DEFAULT);
    let _ = add_prop(es, o, hu_user, user, PF_DEFAULT);
    let _ = add_prop(es, o, hu_pass, pass, PF_DEFAULT);
    let _ = add_prop(es, o, hu_host, host, PF_DEFAULT);
    let _ = add_prop(es, o, hu_port, port, PF_DEFAULT);
    let _ = add_prop(es, o, hu_path, v_null(), PF_DEFAULT);
    let _ = add_prop(es, o, hu_p, p_val, PF_DEFAULT);
    let _ = add_prop(es, o, hu_query, query, PF_DEFAULT);
    let _ = add_prop(es, o, hu_frag, frag, PF_DEFAULT);
    let _ = add_prop(es, o, hu_orig, orig, PF_DEFAULT);
    let _ = add_prop(es, o, hu_href, href, PF_DEFAULT);
    let _ = add_prop(es, o, hu_ro, v_bool(false), PF_DEFAULT);
    return v_obj(o);
}
fn host_parse_fast_http(es: Es&, input_id: i64, base_v: Val) -> Val {
    host_url_atoms_init(es);
    let st = es.strs[input_id];
    let u0 = st.start;
    let slen = st.len;
    if slen <= 0 { return v_undef(); }
    let c0 = es.units[u0] as i64;
    if c0 == 'h' && slen >= 8 {
        var i: i64 = -1;
        var is_https = false;
        if es.units[u0 + 1] == 't' && es.units[u0 + 2] == 't' && es.units[u0 + 3] == 'p' {
            if es.units[u0 + 4] == ':' && es.units[u0 + 5] == '/' && es.units[u0 + 6] == '/' {
                i = 7;
            } else if es.units[u0 + 4] == 's' && es.units[u0 + 5] == ':' && es.units[u0 + 6] == '/' && es.units[u0 + 7] == '/' {
                i = 8; is_https = true;
            }
        }
        if i < 0 { return v_undef(); }
        let h_start = i;
        var lbl: i64 = 0;
        while i < slen {
            let ch = es.units[u0 + i] as i64;
            if url_is_host(ch) { lbl += 1; i += 1; }
            else if ch == '.' { if lbl == 0 { return v_undef(); } lbl = 0; i += 1; }
            else { break; }
        }
        if lbl == 0 { return v_undef(); }
        let h_end = i;
        var has_port = false;
        var pv: i64 = 0;
        var p_start: i64 = -1;
        if i < slen && es.units[u0 + i] as i64 == ':' {
            i += 1;
            p_start = i;
            while i < slen {
                let ch = es.units[u0 + i] as i64;
                if ch >= '0' && ch <= '9' { pv = pv * 10 + (ch - '0'); i += 1; }
                else { break; }
            }
            let pd = i - p_start;
            if pd < 1 || pd > 5 { return v_undef(); }
            if pv > 65535 { return v_bool(false); }
            let def_p = if is_https { 443 } else { 80 };
            if pv != def_p { has_port = true; }
        }
        var path_start: i64 = -1;
        var path_end: i64 = -1;
        if i < slen && es.units[u0 + i] as i64 == '/' {
            path_start = i;
            var prev: i64 = '/';
            i += 1;
            while i < slen {
                let ch = es.units[u0 + i] as i64;
                if url_is_path(ch) {
                    if ch == '.' && prev == '/' { return v_undef(); }
                    prev = ch; i += 1;
                } else { break; }
            }
            path_end = i;
        }
        var q_start: i64 = -1; var q_end: i64 = -1;
        if i < slen && es.units[u0 + i] as i64 == '?' {
            i += 1; q_start = i;
            while i < slen && url_is_query(es.units[u0 + i] as i64) { i += 1; }
            q_end = i;
        }
        var f_start: i64 = -1; var f_end: i64 = -1;
        if i < slen && es.units[u0 + i] as i64 == '#' {
            i += 1; f_start = i;
            while i < slen && url_is_frag(es.units[u0 + i] as i64) { i += 1; }
            f_end = i;
        }
        if i != slen { return v_undef(); }
        if !host_url_host_ok(es, u0 + h_start, u0 + h_end) { return v_undef(); }
        let host_s = str_slice(es, input_id, h_start, h_end);
        let p_s = if path_start >= 0 && path_end > path_start { str_slice(es, input_id, path_start, path_end) } else { hu_slash };
        let q_v = if q_start >= 0 { v_str(str_slice(es, input_id, q_start, q_end)) } else { v_null() };
        let f_v = if f_start >= 0 { v_str(str_slice(es, input_id, f_start, f_end)) } else { v_null() };
        let sch_id = if is_https { hu_https } else { hu_http };
        let port_v = if has_port { v_int(pv) } else { v_null() };
        var orig_id: i64 = -1;
        if !has_port {
            orig_id = str_slice(es, input_id, 0, h_end);
        } else if es.units[u0 + p_start] as i64 != '0' {
            orig_id = str_slice(es, input_id, 0, if path_start >= 0 { path_start } else if q_start >= 0 { q_start - 1 } else if f_start >= 0 { f_start - 1 } else { slen });
        } else {
            let base_o = str_slice(es, input_id, 0, h_end);
            let colon_p = str_concat_num(es, str_concat(es, base_o, atom(es, ":")), pv as f64);
            orig_id = colon_p;
        }
        let href_v = if path_start >= 0 && path_end > path_start && (p_start < 0 || (has_port && es.units[u0 + p_start] as i64 != '0')) { v_str(input_id) } else { v_undef() };
        return host_make_url_obj(es, v_str(sch_id), v_str(A_EMPTY), v_str(A_EMPTY), v_str(host_s), port_v, v_str(p_s), q_v, f_v, v_str(orig_id), href_v);
    }
    if c0 == '/' && base_v.k == VK_OBJ && (slen == 1 || (es.units[u0 + 1] as i64 != '/' && es.units[u0 + 1] as i64 != '\\')) {
        let bo = base_v.r;
        let ps = own_prop(es, bo, hu_scheme);
        if ps < 0 || (es.props[ps].flags & PF_ACCESSOR) != 0 { return v_undef(); }
        let sch_v = val_unpack(es.props[ps].v);
        if sch_v.k != VK_STR || (sch_v.r != hu_http && sch_v.r != hu_https && !str_eq_ascii(es, sch_v.r, "http") && !str_eq_ascii(es, sch_v.r, "https")) { return v_undef(); }
        var i: i64 = 1;
        var prev: i64 = '/';
        while i < slen {
            let ch = es.units[u0 + i] as i64;
            if url_is_path(ch) {
                if ch == '.' && prev == '/' { return v_undef(); }
                prev = ch; i += 1;
            } else { break; }
        }
        let path_end = i;
        var q_start: i64 = -1; var q_end: i64 = -1;
        if i < slen && es.units[u0 + i] as i64 == '?' {
            i += 1; q_start = i;
            while i < slen && url_is_query(es.units[u0 + i] as i64) { i += 1; }
            q_end = i;
        }
        var f_start: i64 = -1; var f_end: i64 = -1;
        if i < slen && es.units[u0 + i] as i64 == '#' {
            i += 1; f_start = i;
            while i < slen && url_is_frag(es.units[u0 + i] as i64) { i += 1; }
            f_end = i;
        }
        if i != slen { return v_undef(); }
        let po = own_prop(es, bo, hu_orig);
        if po < 0 || (es.props[po].flags & PF_ACCESSOR) != 0 { return v_undef(); }
        let orig_v = val_unpack(es.props[po].v);
        if orig_v.k != VK_STR { return v_undef(); }
        let pu = own_prop(es, bo, hu_user);
        let pp = own_prop(es, bo, hu_pass);
        let ph = own_prop(es, bo, hu_host);
        let ppt = own_prop(es, bo, hu_port);
        if pu < 0 || pp < 0 || ph < 0 || ppt < 0 { return v_undef(); }
        let user_v = val_unpack(es.props[pu].v);
        let pass_v = val_unpack(es.props[pp].v);
        let host_v = val_unpack(es.props[ph].v);
        let port_v = val_unpack(es.props[ppt].v);
        let p_s = if path_end == slen { input_id } else { str_slice(es, input_id, 0, path_end) };
        let q_v = if q_start >= 0 { v_str(str_slice(es, input_id, q_start, q_end)) } else { v_null() };
        let f_v = if f_start >= 0 { v_str(str_slice(es, input_id, f_start, f_end)) } else { v_null() };
        let no_auth = user_v.k == VK_STR && es.strs[user_v.r].len == 0 && pass_v.k == VK_STR && es.strs[pass_v.r].len == 0;
        let href_v = if no_auth { v_str(str_concat(es, orig_v.r, input_id)) } else { v_undef() };
        return host_make_url_obj(es, sch_v, user_v, pass_v, host_v, port_v, v_str(p_s), q_v, f_v, orig_v, href_v);
    }
    return v_undef();
}

struct U8JsonP { pos: i64 = 0 }

inline fn json_u8_ws(b: const u8[:], p: U8JsonP&) {
    let n = b.len;
    while p.pos < n {
        let c = b[p.pos];
        if c == 32 || c == 9 || c == 10 || c == 13 { p.pos += 1; } else { break; }
    }
}

fn json_u8_hex(c: u8) -> i64 {
    if c >= '0' && c <= '9' { return (c - '0') as i64; }
    if c >= 'a' && c <= 'f' { return (c - 'a') as i64 + 10; }
    if c >= 'A' && c <= 'F' { return (c - 'A') as i64 + 10; }
    return -1;
}

fn json_u8_string(es: Es&, b: const u8[:], p: U8JsonP&) -> i64, bool {
    p.pos += 1;
    let start = p.pos;
    let n = b.len;
    while p.pos < n {
        let c = b[p.pos];
        if c == 34 {
            let end = p.pos;
            p.pos += 1;
            let slen = end - start;
            if slen == 0 { return A_EMPTY, true; }
            if slen <= 32 {
                var oh: i64[2] = [0, 0];
                let hit = jit_find_atom_ascii(b[start..end], es.strs[..], es.units[..], es.base_atoms[..], es.atom_buckets[..], oh[..]);
                if hit >= 0 { return hit, true; }
            }
            let ustart = es.units.len;
            es.units.resize(ustart + slen, 0);
            for i in slen { es.units[ustart + i] = b[start + i] as u16; }
            return js_tail(es, ustart), true;
        }
        if c < 32 { return A_EMPTY, false; }
        if c == 92 || c >= 128 { break; }
        p.pos += 1;
    }
    let ustart = es.units.len;
    if p.pos > start {
        let pre = p.pos - start;
        es.units.resize(ustart + pre, 0);
        for i in pre { es.units[ustart + i] = b[start + i] as u16; }
    }
    while p.pos < n {
        let run0 = p.pos;
        while p.pos < n {
            let ch = b[p.pos];
            if ch < 32 || ch == 34 || ch == 92 || ch >= 128 { break; }
            p.pos += 1;
        }
        if p.pos > run0 {
            let rlen = p.pos - run0;
            let dst0 = es.units.len;
            es.units.resize(dst0 + rlen, 0);
            for i in rlen { es.units[dst0 + i] = b[run0 + i] as u16; }
        }
        if p.pos >= n { es.units.resize(ustart); return A_EMPTY, false; }
        let c = b[p.pos];
        if c == 34 {
            p.pos += 1;
            if es.units.len == ustart { return A_EMPTY, true; }
            return js_tail(es, ustart), true;
        }
        if c < 32 { es.units.resize(ustart); return A_EMPTY, false; }
        if c == 92 {
            p.pos += 1;
            if p.pos >= n { es.units.resize(ustart); return A_EMPTY, false; }
            let e = b[p.pos];
            p.pos += 1;
            if e == 34 { es.units.push(34); }
            else if e == 92 { es.units.push(92); }
            else if e == 47 { es.units.push(47); }
            else if e == 98 { es.units.push(8); }
            else if e == 102 { es.units.push(12); }
            else if e == 110 { es.units.push(10); }
            else if e == 114 { es.units.push(13); }
            else if e == 116 { es.units.push(9); }
            else if e == 117 {
                if p.pos + 4 > n { es.units.resize(ustart); return A_EMPTY, false; }
                let h0 = json_u8_hex(b[p.pos]);
                let h1 = json_u8_hex(b[p.pos + 1]);
                let h2 = json_u8_hex(b[p.pos + 2]);
                let h3 = json_u8_hex(b[p.pos + 3]);
                if h0 < 0 || h1 < 0 || h2 < 0 || h3 < 0 { es.units.resize(ustart); return A_EMPTY, false; }
                p.pos += 4;
                es.units.push(((h0 << 12) | (h1 << 8) | (h2 << 4) | h3) as! u16);
            } else { es.units.resize(ustart); return A_EMPTY, false; }
        } else {
            let b0 = c as i64;
            if b0 >= 0xC2 && b0 <= 0xDF {
                if p.pos + 1 >= n || (b[p.pos + 1] & 0xC0) != 0x80 { es.units.resize(ustart); return A_EMPTY, false; }
                let cp = ((b0 & 31) << 6) | ((b[p.pos + 1] & 63) as i64);
                es.units.push(cp as! u16);
                p.pos += 2;
            } else if b0 >= 0xE0 && b0 <= 0xEF {
                if p.pos + 2 >= n || (b[p.pos + 1] & 0xC0) != 0x80 || (b[p.pos + 2] & 0xC0) != 0x80 { es.units.resize(ustart); return A_EMPTY, false; }
                let b1 = b[p.pos + 1] as i64;
                if (b0 == 0xE0 && b1 < 0xA0) || (b0 == 0xED && b1 >= 0xA0) { es.units.resize(ustart); return A_EMPTY, false; }
                let cp = ((b0 & 15) << 12) | ((b1 & 63) << 6) | ((b[p.pos + 2] & 63) as i64);
                es.units.push(cp as! u16);
                p.pos += 3;
            } else if b0 >= 0xF0 && b0 <= 0xF4 {
                if p.pos + 3 >= n || (b[p.pos + 1] & 0xC0) != 0x80 || (b[p.pos + 2] & 0xC0) != 0x80 || (b[p.pos + 3] & 0xC0) != 0x80 { es.units.resize(ustart); return A_EMPTY, false; }
                let b1 = b[p.pos + 1] as i64;
                if (b0 == 0xF0 && b1 < 0x90) || (b0 == 0xF4 && b1 >= 0x90) { es.units.resize(ustart); return A_EMPTY, false; }
                let cp = (((b0 & 7) << 18) | ((b1 & 63) << 12) | (((b[p.pos + 2] & 63) as i64) << 6) | ((b[p.pos + 3] & 63) as i64)) - 0x10000;
                es.units.push((0xD800 + (cp >> 10)) as! u16);
                es.units.push((0xDC00 + (cp & 1023)) as! u16);
                p.pos += 4;
            } else {
                es.units.resize(ustart);
                return A_EMPTY, false;
            }
        }
    }
    es.units.resize(ustart);
    return A_EMPTY, false;
}

fn json_u8_key(es: Es&, b: const u8[:], p: U8JsonP&) -> i64, bool {
    let saved = p.pos;
    p.pos += 1;
    let start = p.pos;
    let n = b.len;
    while p.pos < n {
        let c = b[p.pos];
        if c == 34 {
            let end = p.pos;
            p.pos += 1;
            let slen = end - start;
            if slen == 0 { return A_EMPTY, true; }
            var oh: i64[2] = [0, 0];
            let hit = jit_find_atom_ascii(b[start..end], es.strs[..], es.units[..], es.base_atoms[..], es.atom_buckets[..], oh[..]);
            if hit >= 0 { return permanent_atom(es, hit), true; }
            let ustart = es.units.len;
            es.units.resize(ustart + slen, 0);
            for i in slen { es.units[ustart + i] = b[start + i] as u16; }
            return intern(es, str_from_tail(es, ustart)), true;
        }
        if c < 32 || c == 92 || c >= 128 { break; }
        p.pos += 1;
    }
    p.pos = saved;
    let k, ok = json_u8_string(es, b, p);
    if !ok { return A_EMPTY, false; }
    return intern(es, k), true;
}

recursive fn json_u8_value(es: Es&, b: const u8[:], p: U8JsonP&, depth: i64) -> Val, bool {
    json_u8_ws(b, p);
    let n = b.len;
    if p.pos >= n || depth > 500 { return v_undef(), false; }
    let c = b[p.pos];
    if c == 123 { // '{'
        p.pos += 1;
        let o = plain_obj(es);
        json_u8_ws(b, p);
        if p.pos < n && b[p.pos] == 125 { p.pos += 1; return v_obj(o), true; }
        loop {
            json_u8_ws(b, p);
            if p.pos >= n || b[p.pos] != 34 { return v_undef(), false; }
            let key, ok = json_u8_key(es, b, p);
            if !ok { return v_undef(), false; }
            json_u8_ws(b, p);
            if p.pos >= n || b[p.pos] != 58 { return v_undef(), false; }
            p.pos += 1;
            let v, ok2 = json_u8_value(es, b, p, depth + 1);
            if !ok2 { return v_undef(), false; }
            let cnt: i64 = es.objs[o].count;
            if cnt == 0 {
                add_prop(es, o, key, v, PF_DEFAULT);
            } else if !es.objs[o].indexed && es.objs[o].first >= 0 && (es.objs[o].last - es.objs[o].first + 1) == cnt {
                var dup = false;
                let f0: i64 = es.objs[o].first;
                let l0: i64 = es.objs[o].last;
                for q in f0..l0 + 1 {
                    if es.props[q].key == key { es.props[q].v = val_pack(v); dup = true; break; }
                }
                if !dup { add_prop(es, o, key, v, PF_DEFAULT); }
            } else {
                put_prop(es, o, key, v, PF_DEFAULT);
            }
            json_u8_ws(b, p);
            if p.pos >= n { return v_undef(), false; }
            let d = b[p.pos];
            p.pos += 1;
            if d == 44 { continue; }
            if d == 125 { break; }
            return v_undef(), false;
        }
        return v_obj(o), true;
    }
    if c == 91 { // '['
        p.pos += 1;
        let a = array_new(es);
        json_u8_ws(b, p);
        if p.pos < n && b[p.pos] == 93 { p.pos += 1; return v_obj(a), true; }
        loop {
            let v, ok = json_u8_value(es, b, p, depth + 1);
            if !ok { return v_undef(), false; }
            el_push(es, a, v);
            json_u8_ws(b, p);
            if p.pos >= n { return v_undef(), false; }
            let d = b[p.pos];
            p.pos += 1;
            if d == 44 { continue; }
            if d == 93 { break; }
            return v_undef(), false;
        }
        return v_obj(a), true;
    }
    if c == 34 {
        let s, ok = json_u8_string(es, b, p);
        return v_str(s), ok;
    }
    if c == 116 && p.pos + 4 <= n && b[p.pos + 1] == 114 && b[p.pos + 2] == 117 && b[p.pos + 3] == 101 {
        p.pos += 4; return v_bool(true), true;
    }
    if c == 102 && p.pos + 5 <= n && b[p.pos + 1] == 97 && b[p.pos + 2] == 108 && b[p.pos + 3] == 115 && b[p.pos + 4] == 101 {
        p.pos += 5; return v_bool(false), true;
    }
    if c == 110 && p.pos + 4 <= n && b[p.pos + 1] == 117 && b[p.pos + 2] == 108 && b[p.pos + 3] == 108 {
        p.pos += 4; return v_null(), true;
    }
    if c == 45 || (c >= 48 && c <= 57) {
        let st = p.pos;
        var neg = false;
        if c == 45 { neg = true; p.pos += 1; }
        if p.pos >= n { return v_undef(), false; }
        let first = b[p.pos];
        var acc: i64 = 0;
        var digits: i64 = 0;
        if first == 48 {
            p.pos += 1;
            digits = 1;
        } else if first >= 49 && first <= 57 {
            while p.pos < n {
                let d = b[p.pos];
                if d < 48 || d > 57 { break; }
                if digits < 15 { acc = acc * 10 + ((d - 48) as i64); }
                digits += 1;
                p.pos += 1;
            }
        } else { return v_undef(), false; }
        var is_flt = false;
        if p.pos < n && b[p.pos] == 46 {
            is_flt = true;
            p.pos += 1;
            if p.pos >= n || b[p.pos] < 48 || b[p.pos] > 57 { return v_undef(), false; }
            while p.pos < n && b[p.pos] >= 48 && b[p.pos] <= 57 { p.pos += 1; }
        }
        if p.pos < n && (b[p.pos] == 101 || b[p.pos] == 69) {
            is_flt = true;
            p.pos += 1;
            if p.pos < n && (b[p.pos] == 43 || b[p.pos] == 45) { p.pos += 1; }
            if p.pos >= n || b[p.pos] < 48 || b[p.pos] > 57 { return v_undef(), false; }
            while p.pos < n && b[p.pos] >= 48 && b[p.pos] <= 57 { p.pos += 1; }
        }
        if !is_flt && digits <= 15 {
            if neg {
                if acc == 0 { return v_num(-0.0), true; }
                return v_num(-(acc as f64)), true;
            }
            return v_num(acc as f64), true;
        }
        let d0 = if neg { st + 1 } else { st };
        let fv, fok = parse_flt(b[d0..p.pos]);
        if !fok { return v_num(0.0 / 0.0), true; }
        if neg { return v_num(-fv), true; }
        return v_num(fv), true;
    }
    return v_undef(), false;
}

fn json_parse_utf8(es: Es&, b: const u8[:]) -> Val, bool {
    var p = U8JsonP { pos: 0 };
    let v, ok = json_u8_value(es, b, p, 0);
    if !ok { return v_undef(), false; }
    json_u8_ws(b, p);
    if p.pos != b.len { return v_undef(), false; }
    return v, true;
}

fn json_quote_utf8(es: const Es&, sid: i64, out: u8[>..]&) {
    let st = es.strs[sid];
    let base: i64 = st.start;
    let slen: i64 = st.len;
    out.push(34);
    let hex: const u8[:] = "0123456789abcdef";
    var i: i64 = 0;
    while i < slen {
        let from_ = i;
        while i < slen {
            let u = es.units[base + i];
            if u < 32 || u >= 128 || u == 34 || u == 92 { break; }
            i += 1;
        }
        if i > from_ {
            let rlen = i - from_;
            let dst = out.len;
            out.resize(dst + rlen, 0);
            for k in rlen { out[dst + k] = es.units[base + from_ + k] as! u8; }
        }
        if i >= slen { break; }
        let c = es.units[base + i] as i64;
        if c == 34 { out.push(92); out.push(34); i += 1; }
        else if c == 92 { out.push(92); out.push(92); i += 1; }
        else if c == 10 { out.push(92); out.push(110); i += 1; }
        else if c == 13 { out.push(92); out.push(114); i += 1; }
        else if c == 9 { out.push(92); out.push(116); i += 1; }
        else if c == 8 { out.push(92); out.push(98); i += 1; }
        else if c == 12 { out.push(92); out.push(102); i += 1; }
        else if c < 32 {
            out.append("\\u00");
            out.push(hex[(c >> 4) & 15]);
            out.push(hex[c & 15]);
            i += 1;
        } else if c < 0x800 {
            out.push((0xC0 | (c >> 6)) as! u8);
            out.push((0x80 | (c & 63)) as! u8);
            i += 1;
        } else if c >= 0xD800 && c < 0xDC00 && i + 1 < slen {
            let c2 = es.units[base + i + 1] as i64;
            if c2 >= 0xDC00 && c2 < 0xE000 {
                let cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
                out.push((0xF0 | (cp >> 18)) as! u8);
                out.push((0x80 | ((cp >> 12) & 63)) as! u8);
                out.push((0x80 | ((cp >> 6) & 63)) as! u8);
                out.push((0x80 | (cp & 63)) as! u8);
                i += 2;
            } else {
                out.append("\\u");
                out.push(hex[(c >> 12) & 15]); out.push(hex[(c >> 8) & 15]);
                out.push(hex[(c >> 4) & 15]); out.push(hex[c & 15]);
                i += 1;
            }
        } else if c >= 0xD800 && c < 0xE000 {
            out.append("\\u");
            out.push(hex[(c >> 12) & 15]); out.push(hex[(c >> 8) & 15]);
            out.push(hex[(c >> 4) & 15]); out.push(hex[c & 15]);
            i += 1;
        } else {
            out.push((0xE0 | (c >> 12)) as! u8);
            out.push((0x80 | ((c >> 6) & 63)) as! u8);
            out.push((0x80 | (c & 63)) as! u8);
            i += 1;
        }
    }
    out.push(34);
}

fn json_num_utf8(es: Es&, n: f64, out: u8[>..]&) {
    if !num_is_finite(n) { out.append("null"); return; }
    if n == 0.0 { out.push('0'); return; }
    if n > -9007199254740992.0 && n < 9007199254740992.0 && n == floor(n) {
        format_int(out, n as! i64);
        return;
    }
    let j0 = es.jout.len;
    es.buf.clear();
    num_to_units(es.jout, n, es.buf);
    let m = es.jout.len - j0;
    let dst = out.len;
    out.resize(dst + m, 0);
    for i in m { out[dst + i] = es.jout[j0 + i] as! u8; }
    es.jout.resize(j0);
}

recursive fn json_ser_utf8(es: Es&, u: u64, plain_arr_ok: bool, out: u8[>..]&) -> i64 {
    if u < PV_TAG { json_num_utf8(es, binary::f64_of_bits(u), out); return 1; }
    if u == PV_NULL { out.append("null"); return 1; }
    if u == PV_TRUE { out.append("true"); return 1; }
    if u == PV_FALSE { out.append("false"); return 1; }
    if u == PV_UNDEF { return 0; }
    let k = (u >> 32) & 0xFFFF;
    if k == VK_STR { json_quote_utf8(es, ((u as! u32) as! i32) as i64, out); return 1; }
    if k == VK_SYM { return 0; }
    if k != VK_OBJ { return -1; }
    let o = ((u as! u32) as! i32) as i64;
    let obj = es.objs[o];
    if obj.callable { return 0; }
    if obj.seed_idx >= 0 { return -1; }
    let cls = obj.cls;
    if cls != OC_PLAIN && cls != OC_ARRAY { return -1; }
    for x in es.jstk { if x == o { return -1; } }
    if es.jstk.len > 500 { return -1; }
    if cls == OC_ARRAY {
        if !plain_arr_ok || obj.proto != P_ARRAY || obj.el_len > obj.el_cap { return -1; }
        if obj.count != 0 {
            var ap: i64 = obj.first;
            while ap >= 0 {
                let pr = es.props[ap];
                if (pr.flags & PF_DELETED) == 0 {
                    let pk: i64 = pr.key;
                    if !key_is_sym(pk) {
                        if pk == A_TO_JSON || (pr.flags & PF_ACCESSOR) != 0 { return -1; }
                        let ks = es.strs[pk];
                        if ks.len > 0 { let c0 = es.units[ks.start]; if c0 >= 48 && c0 <= 57 { return -1; } }
                    }
                }
                ap = pr.next as i64;
            }
        }
        es.jstk.push(o);
        out.push(91);
        let el_start: i64 = obj.el_start;
        let el_len: i64 = obj.el_len;
        for i in el_len {
            if i > 0 { out.push(44); }
            let eu = es.els[el_start + i];
            if eu < PV_TAG { json_num_utf8(es, binary::f64_of_bits(eu), out); }
            else if eu == PV_NULL || eu == PV_UNDEF || eu == PV_HOLE { out.append("null"); }
            else if eu == PV_TRUE { out.append("true"); }
            else if eu == PV_FALSE { out.append("false"); }
            else {
                let ek = (eu >> 32) & 0xFFFF;
                if ek == VK_STR { json_quote_utf8(es, ((eu as! u32) as! i32) as i64, out); }
                else if ek == VK_SYM { out.append("null"); }
                else {
                    let rc = json_ser_utf8(es, eu, plain_arr_ok, out);
                    if rc < 0 { es.jstk.pop(); return -1; }
                    if rc == 0 { out.append("null"); }
                }
            }
        }
        out.push(93);
        es.jstk.pop();
        return 1;
    }
    if obj.proto != P_OBJECT && obj.proto >= 0 { return -1; }
    let obj_mark = out.len;
    es.jstk.push(o);
    out.push(123);
    var any = false;
    var p: i64 = obj.first;
    while p >= 0 {
        let pr = es.props[p];
        if (pr.flags & PF_DELETED) == 0 {
            let pk: i64 = pr.key;
            if !key_is_sym(pk) {
                if pk == A_TO_JSON { out.resize(obj_mark); es.jstk.pop(); return -1; }
                if (pr.flags & PF_ENUM) != 0 {
                    if (pr.flags & PF_ACCESSOR) != 0 { out.resize(obj_mark); es.jstk.pop(); return -1; }
                    let ks = es.strs[pk];
                    if ks.len > 0 {
                        let c0 = es.units[ks.start];
                        if c0 >= 48 && c0 <= 57 { out.resize(obj_mark); es.jstk.pop(); return -1; }
                    }
                    let vu = pr.v;
                    if vu != PV_UNDEF {
                        var skip = false;
                        if vu >= PV_TAG {
                            let vk = (vu >> 32) & 0xFFFF;
                            if vk == VK_SYM || (vk == VK_OBJ && es.objs[((vu as! u32) as! i32) as i64].callable) { skip = true; }
                        }
                        if !skip {
                            let mark = out.len;
                            if any { out.push(44); }
                            json_quote_utf8(es, pk, out);
                            out.push(58);
                            if vu < PV_TAG { json_num_utf8(es, binary::f64_of_bits(vu), out); any = true; }
                            else if vu == PV_NULL { out.append("null"); any = true; }
                            else if vu == PV_TRUE { out.append("true"); any = true; }
                            else if vu == PV_FALSE { out.append("false"); any = true; }
                            else if ((vu >> 32) & 0xFFFF) == VK_STR { json_quote_utf8(es, ((vu as! u32) as! i32) as i64, out); any = true; }
                            else {
                                let rc = json_ser_utf8(es, vu, plain_arr_ok, out);
                                if rc < 0 { out.resize(obj_mark); es.jstk.pop(); return -1; }
                                if rc == 0 { out.resize(mark); } else { any = true; }
                            }
                        }
                    }
                }
            }
        }
        p = pr.next as i64;
    }
    out.push(125);
    es.jstk.pop();
    return 1;
}

fn json_stringify_utf8(es: Es&, v_u: u64, out: u8[>..]&) -> bool {
    if (es.kept_any && prelude_runs(es)) || es.jstk.len != 0 { return false; }
    if es.objs[P_OBJECT].proto >= 0 || es.objs[P_ARRAY].proto != P_OBJECT ||
       own_prop(es, P_OBJECT, A_TO_JSON) >= 0 || own_prop(es, P_ARRAY, A_TO_JSON) >= 0 {
        return false;
    }
    let plain_arr_ok = es.objs[P_ARRAY].el_len == 0 && (es.array_proto_ver == es.proto_ver || plain_array_prototypes(es));
    let o0 = out.len;
    let j0 = es.jstk.len;
    let rc = json_ser_utf8(es, v_u, plain_arr_ok, out);
    if rc == 1 { return true; }
    out.resize(o0);
    es.jstk.resize(j0);
    return false;
}

fn incoming_json(es: Es&, kind: i64) -> Val {
    let n = payload_size();
    if n == 0 { return v_str(A_EMPTY); }
    host_in_buf.resize(n, 0);
    copy_payload(host_in_buf[..]);
    let b = host_in_buf[..];
    if kind == 4 && n <= 18 {
        if n == 11 && b == "{\"idle\":-1}" { return v_int(-1); }
        if n == 10 && b == "{\"idle\":0}" { return v_int(0); }
        if n == 18 && b == "{\"committed\":true}" { return v_bool(true); }
    }
    if n >= 2 && b[0] == '{' {
        let v, ok = json_parse_utf8(es, b);
        if ok && v.k == VK_OBJ && es.objs[v.r].cls == OC_PLAIN {
            if n > 262144 { ks_linux::discard(host_in_buf[..]); host_in_buf.clear(); }
            return v;
        }
    }
    let start = es.units.len;
    utf8_to_units(es.units, host_in_buf[..]);
    if n > 262144 { ks_linux::discard(host_in_buf[..]); host_in_buf.clear(); }
    return v_str(js_tail(es, start));
}

fn incoming(es: Es&) -> Val {
    let n = payload_size();
    if n == 0 { return v_str(A_EMPTY); }
    host_in_buf.resize(n, 0);
    copy_payload(host_in_buf[..]);
    let start = es.units.len;
    utf8_to_units(es.units, host_in_buf[..]);
    if n > 262144 { ks_linux::discard(host_in_buf[..]); host_in_buf.clear(); }
    return v_str(js_tail(es, start));
}
fn incoming_latin1(es: Es&) -> Val {
    let n = payload_size();
    if n == 0 { return v_str(A_EMPTY); }
    let start = es.units.len;
    es.units.resize(start + n, 0);
    copy_payload_u16(es.units[start..start + n]);
    return v_str(js_tail(es, start));
}
// The bytes of the current event as a buffer that lasts as long as it is used.
fn keep_raw(es: Es&) -> Val {
    let o = obj_new(es, -1, OC_BUFFER);
    es.objs[o].a = es.bytes.len;
    es.objs[o].b = raw_payload.len;
    es.bytes.append(raw_payload[..]);
    return v_obj(o);
}
fn host_append_json_str(es: const Es&, sid: i64, out: u8[>..]&, quote: bool) -> bool {
    let s = es.strs[sid];
    let st: i64 = s.start;
    let n: i64 = s.len;
    var plain = true;
    for i in n {
        let u = es.units[st + i];
        if u < 0x20 || u >= 0x80 || u == '"' || u == '\\' {
            plain = false;
            if u >= 0xD800 && u <= 0xDFFF { return false; }
        }
    }
    if plain {
        if quote { out.push('"'); }
        let base = out.len;
        out.resize(base + n, 0);
        for i in n { out[base + i] = es.units[st + i] as u8; }
        if quote { out.push('"'); }
        return true;
    }
    var tmp: u8[>..] = [];
    str_utf8(es, sid, tmp);
    if quote {
        append_json_escaped(out, tmp[..]);
    } else {
        var esc: u8[>..] = [];
        append_json_escaped(esc, tmp[..]);
        if esc.len >= 2 { out.append(esc[1..esc.len - 1]); }
    }
    return true;
}
fn host_append_num(es: Es&, x: f64, out: u8[>..]&) {
    if x >= -9007199254740991.0 && x <= 9007199254740991.0 {
        let iv = x as! i64;
        if (iv as f64) == x { format_int(out, iv); return; }
    }
    let ns = number_text(es, x, false);
    str_utf8(es, ns, out);
}
recursive fn native_host(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    if id != 2000 { return v_undef(), true; }
    let op = arg(es, ab, argc, 0).n as! i64;
    let channel = arg(es, ab, argc, 1).n as! i64;
    let data = arg(es, ab, argc, 2);
    let large = if argc > 3 && (op == 8 || op == 13 || op == 18 || op == 35 || op == 62 || op == 63) && arg(es, ab, argc, 3).k == VK_STR { arg(es, ab, argc, 3) } else { data }; // raw-body ops put a short head in arg 2
    if es.units.len > EVENT_UNITS_MAX && (op == 15 || large.k == VK_STR && es.strs[large.r].len >= 65536) {
        end_sender();
        throw_range(es, "The message needs too much memory");
        return v_undef(), false;
    }
    if op == 8 && argc >= 8 {
        // Zero-UTF16-concat HTTP GET dispatch: bridge(8, flags, urlJson, ctxJson, outHead, refJson, outTail, condOutSuffix)
        let v_url = arg(es, ab, argc, 2);
        let v_ctx = arg(es, ab, argc, 3);
        let v_head = arg(es, ab, argc, 4);
        let v_ref = arg(es, ab, argc, 5);
        let v_tail = arg(es, ab, argc, 6);
        let v_cond = arg(es, ab, argc, 7);
        if v_url.k != VK_STR || v_ctx.k != VK_STR || v_head.k != VK_STR || v_tail.k != VK_STR { return v_int(-1), true; }
        host_out_buf.clear();
        host_out_buf.append("{\"url\":"); host_append_url_json(es, v_url.r, host_out_buf);
        host_out_buf.append(",\"method\":\"GET\",\"contextId\":"); str_utf8(es, v_ctx.r, host_out_buf);
        host_out_buf.append(",\"headers\":"); str_utf8(es, v_head.r, host_out_buf);
        if v_ref.k == VK_STR && es.strs[v_ref.r].len > 0 {
            host_out_buf.append(",[\"Referer\","); str_utf8(es, v_ref.r, host_out_buf); host_out_buf.push(']');
        }
        str_utf8(es, v_tail.r, host_out_buf);
        if v_cond.k == VK_STR && es.strs[v_cond.r].len > 0 {
            str_utf8(es, v_cond.r, host_out_buf);
        }
        if (channel & 1) != 0 { host_out_buf.append(",\"whole\":true"); }
        if (channel & 2) != 0 { host_out_buf.append(",\"omitReqHeaders\":true"); }
        host_out_buf.push('}');
        let r8 = transport(8, 0, host_out_buf[..]);
        if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
        return v_int(r8), true;
    }
    if op == 49 && argc >= 19 {
        // Unified flat-arg fetched 200/hit/304 delivery (zero JS objects, zero JS header JSON stringify).
        // bridge(49, pageId, handle, reqId, place, flags, statusText, asked, headersMs, endMs,
        //        encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body)
        // flags: bit0=burst, bit1=secure, bits2..3=kept (0=net 200, 1=cache hit, 2=304)
        if data.k != VK_NUM { return v_int(-1), true; }
        let handle = data.n as! i64;
        let req_id = arg(es, ab, argc, 3).n as! i64;
        let place = arg(es, ab, argc, 4).n as! i64;
        let flags = arg(es, ab, argc, 5).n as! i64;
        let v_st = arg(es, ab, argc, 6);
        let asked = arg(es, ab, argc, 7).n;
        let hdr_ms = arg(es, ab, argc, 8).n;
        let end_ms = arg(es, ab, argc, 9).n;
        let encoded = arg(es, ab, argc, 10).n as! i64;
        let decoded = arg(es, ab, argc, 11).n as! i64;
        let v_proto = arg(es, ab, argc, 12);
        let v_mime = arg(es, ab, argc, 13);
        let v_enc = arg(es, ab, argc, 14);
        let v_srv = arg(es, ab, argc, 15);
        let v_url = arg(es, ab, argc, 16);
        let v_list = arg(es, ab, argc, 17);
        let v_body = arg(es, ab, argc, 18);
        if v_st.k != VK_STR || v_proto.k != VK_STR || v_mime.k != VK_STR ||
           v_enc.k != VK_STR || v_srv.k != VK_STR || v_url.k != VK_STR || v_list.k != VK_OBJ {
            return v_int(-1), true;
        }
        if handle <= 0 && v_body.k != VK_STR { return v_int(-1), true; }
        let lo = v_list.r;
        if es.objs[lo].cls != OC_ARRAY || es.objs[lo].el_len > es.objs[lo].el_cap { return v_int(-1), true; }
        let llen: i64 = es.objs[lo].el_len;
        let lstart: i64 = es.objs[lo].el_start;
        host_out_buf.clear();
        if handle > 0 { format_int(host_out_buf, handle); }
        host_out_buf.append("{\"t\":\"fetched\",\"id\":"); format_int(host_out_buf, req_id);
        if place >= 0 { host_out_buf.append(",\"place\":"); format_int(host_out_buf, place); }
        if (flags & 1) != 0 { host_out_buf.append(",\"burst\":true"); }
        host_out_buf.append(",\"r\":{\"status\":200,\"statusText\":");
        json_quote_utf8(es, v_st.r, host_out_buf);
        host_out_buf.append(",\"timed\":{\"pass\":true,\"readable\":true,\"hops\":0,\"from\":0,\"asked\":");
        json_num_utf8(es, asked, host_out_buf);
        host_out_buf.append(",\"headers\":"); json_num_utf8(es, hdr_ms, host_out_buf);
        host_out_buf.append(",\"end\":"); json_num_utf8(es, end_ms, host_out_buf);
        host_out_buf.append(",\"encoded\":"); format_int(host_out_buf, encoded);
        host_out_buf.append(",\"decoded\":"); format_int(host_out_buf, decoded);
        host_out_buf.append(",\"kept\":"); format_int(host_out_buf, (flags >> 2) & 3);
        host_out_buf.append(",\"protocol\":"); json_quote_utf8(es, v_proto.r, host_out_buf);
        host_out_buf.append(",\"status\":200,\"mime\":"); json_quote_utf8(es, v_mime.r, host_out_buf);
        host_out_buf.append(",\"encoding\":"); json_quote_utf8(es, v_enc.r, host_out_buf);
        host_out_buf.append(",\"server\":"); json_quote_utf8(es, v_srv.r, host_out_buf);
        host_out_buf.append(if (flags & 2) != 0 { ",\"secure\":true},\"headers\":[" } else { ",\"secure\":false},\"headers\":[" });
        for i in llen {
            if i > 0 { host_out_buf.push(','); }
            let pu = es.els[lstart + i];
            if pu < PV_TAG || ((pu >> 32) & 0xFFFF) != VK_OBJ { host_out_buf.clear(); return v_int(-1), true; }
            let po: i64 = pv_r(pu);
            if es.objs[po].cls != OC_ARRAY || es.objs[po].el_len < 2 || es.objs[po].el_len > es.objs[po].el_cap {
                host_out_buf.clear(); return v_int(-1), true;
            }
            let ps: i64 = es.objs[po].el_start;
            let ku = es.els[ps];
            let vu = es.els[ps + 1];
            if ku < PV_TAG || ((ku >> 32) & 0xFFFF) != VK_STR || vu < PV_TAG || ((vu >> 32) & 0xFFFF) != VK_STR {
                host_out_buf.clear(); return v_int(-1), true;
            }
            host_out_buf.push('[');
            json_quote_utf8(es, pv_r(ku), host_out_buf);
            host_out_buf.push(',');
            json_quote_utf8(es, pv_r(vu), host_out_buf);
            host_out_buf.push(']');
        }
        host_out_buf.append("],\"url\":"); host_append_url_json(es, v_url.r, host_out_buf);
        host_out_buf.append(",\"redirected\":false,\"crossed\":false,\"cors\":false,\"muted\":false,\"cookies\":[]");
        var res49: i64 = 0;
        if handle > 0 {
            host_out_buf.append("}}");
            res49 = transport(35, channel, host_out_buf[..]);
        } else {
            host_out_buf.append(",\"body\":");
            json_quote_utf8(es, v_body.r, host_out_buf);
            host_out_buf.append("}}");
            res49 = transport(6, channel, host_out_buf[..]);
        }
        if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
        return v_int(res49), true;
    }
    if op == 40 {
        if data.k != VK_STR { return v_undef(), true; }
        let base_v = if channel != 0 && argc > 3 { arg(es, ab, argc, 3) } else { v_null() };
        return host_parse_fast_http(es, data.r, base_v), true;
    }
    if op == 29 { return charset_encode(es, data, arg(es, ab, argc, 3)), true; }
    if op == 28 {
        let bytes = arg(es, ab, argc, 3);
        if data.k != VK_STR || bytes.k != VK_STR { return v_null(), true; }
        let kind = charset_kind(es, data.r);
        let state = if argc > 4 { arg(es, ab, argc, 4).n as! i64 } else { 0 };
        return charset_decode(es, kind, bytes.r, (channel & 1) != 0, (channel & 2) != 0, state), true;
    }
    if op == 44 && argc >= 17 {
        // Zero-UTF16-allocation emission of the 5 fast disk-cache Network.* CDP frames.
        let v_sid = arg(es, ab, argc, 2);
        let v_id = arg(es, ab, argc, 3);
        let v_ldr = arg(es, ab, argc, 4);
        let v_doc = arg(es, ab, argc, 5);
        let v_url = arg(es, ab, argc, 6);
        let v_reqh = arg(es, ab, argc, 7);
        let v_type = arg(es, ab, argc, 8);
        let v_fid = arg(es, ab, argc, 9);
        let v_rp = arg(es, ab, argc, 10);
        let v_ts = arg(es, ab, argc, 11);
        let v_now = arg(es, ab, argc, 12);
        let v_proto = arg(es, ab, argc, 13);
        let v_sec = arg(es, ab, argc, 14);
        let v_blen = arg(es, ab, argc, 15);
        let v_enc = arg(es, ab, argc, 16);
        var rp_is_entry = false;
        var e_st = v_undef();
        var e_mime = v_undef();
        var e_cs = v_undef();
        var e_hb: i64 = 0;
        if v_rp.k == VK_OBJ {
            let eo = v_rp.r;
            if es.objs[eo].cls != OC_PLAIN { return v_int(-1), true; }
            if host_a_headers < 0 {
                host_a_headers = atom(es, "headers");
                host_a_statusText = atom(es, "statusText");
                host_a_mime = atom(es, "_mime");
                host_a_charset = atom(es, "_charset");
                host_a_headerBytes = atom(es, "_headerBytes");
            }
            let e_list = host_own_prop_fast(es, eo, host_a_headers, host_off_headers);
            e_st = host_own_prop_fast(es, eo, host_a_statusText, host_off_statusText);
            e_mime = host_own_prop_fast(es, eo, host_a_mime, host_off_mime);
            e_cs = host_own_prop_fast(es, eo, host_a_charset, host_off_charset);
            let v_hb = host_own_prop_fast(es, eo, host_a_headerBytes, host_off_headerBytes);
            if e_list.k != VK_OBJ || e_st.k != VK_STR || e_mime.k != VK_STR || e_cs.k != VK_STR || v_hb.k != VK_NUM {
                return v_int(-1), true;
            }
            e_hb = v_hb.n as! i64;
            let lo = e_list.r;
            if es.objs[lo].cls != OC_ARRAY || es.objs[lo].el_len > es.objs[lo].el_cap { return v_int(-1), true; }
            let llen: i64 = es.objs[lo].el_len;
            if llen > 64 { return v_int(-1), true; }
            let lstart: i64 = es.objs[lo].el_start;
            var ks: i64[64] = [0; 64];
            var vs: i64[64] = [0; 64];
            for i in llen {
                let pu = es.els[lstart + i];
                if pu < PV_TAG || ((pu >> 32) & 0xFFFF) != VK_OBJ { return v_int(-1), true; }
                let po: i64 = pv_r(pu);
                if es.objs[po].cls != OC_ARRAY || es.objs[po].el_len < 2 || es.objs[po].el_len > es.objs[po].el_cap { return v_int(-1), true; }
                let ps: i64 = es.objs[po].el_start;
                let ku = es.els[ps];
                let vu = es.els[ps + 1];
                if ku < PV_TAG || ((ku >> 32) & 0xFFFF) != VK_STR || vu < PV_TAG || ((vu >> 32) & 0xFFFF) != VK_STR { return v_int(-1), true; }
                let kid: i64 = pv_r(ku);
                let vid: i64 = pv_r(vu);
                for j in i {
                    if str_eq(es, ks[j], kid) { return v_int(-1), true; }
                }
                ks[i] = kid;
                vs[i] = vid;
            }
            host_hdr_buf.clear();
            host_hdr_buf.push('{');
            for i in llen {
                if i > 0 { host_hdr_buf.push(','); }
                if !host_append_json_str(es, ks[i], host_hdr_buf, true) { return v_int(-1), true; }
                host_hdr_buf.push(':');
                if !host_append_json_str(es, vs[i], host_hdr_buf, true) { return v_int(-1), true; }
            }
            host_hdr_buf.push('}');
            rp_is_entry = true;
        } else if v_rp.k != VK_STR {
            return v_int(-1), true;
        }
        host_out_buf.clear();
        // Frame 1: Network.requestWillBeSent
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.requestWillBeSent\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"loaderId\":"); str_utf8(es, v_ldr.r, host_out_buf);
        host_out_buf.append(",\"documentURL\":"); str_utf8(es, v_doc.r, host_out_buf);
        host_out_buf.append(",\"request\":{\"url\":"); host_append_url_json(es, v_url.r, host_out_buf);
        host_out_buf.append(",\"method\":\"GET\",\"headers\":"); str_utf8(es, v_reqh.r, host_out_buf);
        host_out_buf.append(",\"mixedContentType\":\"none\",\"initialPriority\":\"High\",\"referrerPolicy\":\"strict-origin-when-cross-origin\",\"isSameSite\":true},\"timestamp\":"); host_append_sec_val(es, v_ts, host_out_buf);
        host_out_buf.append(",\"wallTime\":"); host_append_sec_val(es, v_ts, host_out_buf);
        host_out_buf.append(",\"initiator\":{\"type\":\"parser\"},\"redirectHasExtraInfo\":false,\"type\":\""); str_utf8(es, v_type.r, host_out_buf);
        host_out_buf.append("\",\"frameId\":\""); str_utf8(es, v_fid.r, host_out_buf);
        host_out_buf.append("\",\"hasUserGesture\":false}}\n");
        // Frame 2: Network.requestServedFromCache
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.requestServedFromCache\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\"}}\n");
        // Frame 3: Network.responseReceived
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.responseReceived\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"loaderId\":"); str_utf8(es, v_ldr.r, host_out_buf);
        host_out_buf.append(",\"timestamp\":"); host_append_sec_val(es, v_ts, host_out_buf);
        host_out_buf.append(",\"type\":\""); str_utf8(es, v_type.r, host_out_buf);
        if rp_is_entry {
            host_out_buf.append("\",\"response\":{\"url\":"); host_append_url_json(es, v_url.r, host_out_buf);
            host_out_buf.append(",\"status\":200,\"statusText\":");
            if !host_append_json_str(es, e_st.r, host_out_buf, true) { return v_int(-1), true; }
            host_out_buf.append(",\"headers\":"); host_out_buf.append(host_hdr_buf[..]);
            host_out_buf.append(",\"mimeType\":");
            if !host_append_json_str(es, e_mime.r, host_out_buf, true) { return v_int(-1), true; }
            host_out_buf.append(",\"charset\":");
            if !host_append_json_str(es, e_cs.r, host_out_buf, true) { return v_int(-1), true; }
            host_out_buf.append(",\"connectionReused\":false,\"connectionId\":0,\"fromDiskCache\":true,\"fromServiceWorker\":false,\"fromPrefetchCache\":false,\"encodedDataLength\":");
            format_int(host_out_buf, e_hb);
            host_out_buf.append(",\"timing\":{\"requestTime\":");
        } else {
            host_out_buf.append("\",\"response\":"); str_utf8(es, v_rp.r, host_out_buf);
        }
        host_append_sec_val(es, v_ts, host_out_buf);
        host_out_buf.append(",\"proxyStart\":-1,\"proxyEnd\":-1,\"dnsStart\":-1,\"dnsEnd\":-1,\"connectStart\":-1,\"connectEnd\":-1,\"sslStart\":-1,\"sslEnd\":-1,\"workerStart\":-1,\"workerReady\":-1,\"workerFetchStart\":-1,\"workerRespondWithSettled\":-1,\"sendStart\":0,\"sendEnd\":0,\"pushStart\":0,\"pushEnd\":0,\"receiveHeadersStart\":0,\"receiveHeadersEnd\":0},\"responseTime\":"); host_append_ms_val(es, v_now, host_out_buf);
        host_out_buf.append(",\"protocol\":\""); str_utf8(es, v_proto.r, host_out_buf);
        host_out_buf.append("\",\"alternateProtocolUsage\":\"unspecifiedReason\",\"securityState\":\""); str_utf8(es, v_sec.r, host_out_buf);
        host_out_buf.append("\"},\"hasExtraInfo\":false,\"frameId\":\""); str_utf8(es, v_fid.r, host_out_buf);
        host_out_buf.append("\"}}\n");
        // Frame 4: Network.dataReceived
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.dataReceived\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"timestamp\":"); host_append_sec_val(es, v_ts, host_out_buf);
        host_out_buf.append(",\"dataLength\":");
        if v_blen.k == VK_NUM { format_int(host_out_buf, v_blen.n as! i64); } else { str_utf8(es, v_blen.r, host_out_buf); }
        host_out_buf.append(",\"encodedDataLength\":");
        if v_blen.k == VK_NUM { format_int(host_out_buf, v_blen.n as! i64); } else { str_utf8(es, v_blen.r, host_out_buf); }
        host_out_buf.append("}}\n");
        // Frame 5: Network.loadingFinished
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.loadingFinished\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"timestamp\":"); host_append_sec_val(es, v_ts, host_out_buf);
        host_out_buf.append(",\"encodedDataLength\":");
        if v_enc.k == VK_NUM { format_int(host_out_buf, v_enc.n as! i64); } else { str_utf8(es, v_enc.r, host_out_buf); }
        host_out_buf.append("}}");
        let r44 = transport(44, channel, host_out_buf[..]);
        if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
        if host_hdr_buf.len > 65536 { ks_linux::discard(host_hdr_buf[..]); host_hdr_buf.clear(); }
        return v_int(r44), true;
    }
    if op == 48 && argc >= 13 {
        // Zero-UTF16-allocation emission of fast Network.requestWillBeSent CDP frame.
        host_out_buf.clear();
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, arg(es, ab, argc, 2).r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.requestWillBeSent\",\"params\":{\"requestId\":\""); str_utf8(es, arg(es, ab, argc, 3).r, host_out_buf);
        host_out_buf.append("\",\"loaderId\":"); str_utf8(es, arg(es, ab, argc, 4).r, host_out_buf);
        host_out_buf.append(",\"documentURL\":"); str_utf8(es, arg(es, ab, argc, 5).r, host_out_buf);
        host_out_buf.append(",\"request\":{\"url\":"); host_append_url_json(es, arg(es, ab, argc, 6).r, host_out_buf);
        host_out_buf.append(",\"method\":\"GET\",\"headers\":"); str_utf8(es, arg(es, ab, argc, 7).r, host_out_buf);
        host_out_buf.append(",\"mixedContentType\":\"none\",\"initialPriority\":\"High\",\"referrerPolicy\":\"strict-origin-when-cross-origin\",\"isSameSite\":true},\"timestamp\":"); host_append_sec_val(es, arg(es, ab, argc, 8), host_out_buf);
        host_out_buf.append(",\"wallTime\":"); host_append_sec_val(es, arg(es, ab, argc, 9), host_out_buf);
        host_out_buf.append(",\"initiator\":{\"type\":\""); str_utf8(es, arg(es, ab, argc, 10).r, host_out_buf);
        host_out_buf.append("\"},\"redirectHasExtraInfo\":false,\"type\":\""); str_utf8(es, arg(es, ab, argc, 11).r, host_out_buf);
        host_out_buf.append("\",\"frameId\":\""); str_utf8(es, arg(es, ab, argc, 12).r, host_out_buf);
        host_out_buf.append("\",\"hasUserGesture\":false}}");
        let r48 = transport(3, channel, host_out_buf[..]);
        if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
        return v_int(r48), true;
    }
    if op == 47 && argc >= 20 {
        // Zero-UTF16-allocation emission of live HTTP 200 CDP Network frames (3 or 5 frames).
        let v_list = arg(es, ab, argc, 7);
        if v_list.k != VK_OBJ { return v_int(-1), true; }
        let lo = v_list.r;
        if es.objs[lo].cls != OC_ARRAY || es.objs[lo].el_len > es.objs[lo].el_cap { return v_int(-1), true; }
        let llen: i64 = es.objs[lo].el_len;
        if llen > 64 { return v_int(-1), true; }
        let lstart: i64 = es.objs[lo].el_start;
        var ks: i64[64] = [0; 64];
        var vs: i64[64] = [0; 64];
        for i in llen {
            let pu = es.els[lstart + i];
            if pu < PV_TAG || ((pu >> 32) & 0xFFFF) != VK_OBJ { return v_int(-1), true; }
            let po: i64 = pv_r(pu);
            if es.objs[po].cls != OC_ARRAY || es.objs[po].el_len < 2 || es.objs[po].el_len > es.objs[po].el_cap { return v_int(-1), true; }
            let ps: i64 = es.objs[po].el_start;
            let ku = es.els[ps];
            let vu = es.els[ps + 1];
            if ku < PV_TAG || ((ku >> 32) & 0xFFFF) != VK_STR || vu < PV_TAG || ((vu >> 32) & 0xFFFF) != VK_STR { return v_int(-1), true; }
            let kid: i64 = pv_r(ku);
            let vid: i64 = pv_r(vu);
            for j in i {
                if str_eq(es, ks[j], kid) { return v_int(-1), true; }
            }
            ks[i] = kid;
            vs[i] = vid;
        }
        host_hdr_buf.clear();
        host_hdr_buf.push('{');
        for i in llen {
            if i > 0 { host_hdr_buf.push(','); }
            if !host_append_json_str(es, ks[i], host_hdr_buf, true) { return v_int(-1), true; }
            host_hdr_buf.push(':');
            if !host_append_json_str(es, vs[i], host_hdr_buf, true) { return v_int(-1), true; }
        }
        host_hdr_buf.push('}');
        let v_sid = arg(es, ab, argc, 2);
        let v_id = arg(es, ab, argc, 3);
        let v_ldr = arg(es, ab, argc, 4);
        let v_url = arg(es, ab, argc, 5);
        let v_reqh = arg(es, ab, argc, 6);
        let v_type = arg(es, ab, argc, 8);
        let v_fid = arg(es, ab, argc, 9);
        let v_st = arg(es, ab, argc, 10);
        let v_mime = arg(es, ab, argc, 11);
        let v_cs = arg(es, ab, argc, 12);
        let flags = arg(es, ab, argc, 13).n as! i64;
        let conn_reused = (flags & 1) != 0;
        let is_https = (flags & 2) != 0;
        let is_h2 = (flags & 4) != 0;
        let has_body = (flags & 8) != 0;
        let is_http10 = (flags & 16) != 0;
        let conn_id = arg(es, ab, argc, 14).n as! i64;
        let hdr_bytes = arg(es, ab, argc, 15).n as! i64;
        let v_started = arg(es, ab, argc, 16);
        let end_ms = arg(es, ab, argc, 17).n;
        let v_ts = arg(es, ab, argc, 18);
        let v_now = arg(es, ab, argc, 19);
        host_out_buf.clear();
        // Frame 1: Network.requestWillBeSentExtraInfo
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.requestWillBeSentExtraInfo\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"associatedCookies\":[],\"headers\":"); str_utf8(es, v_reqh.r, host_out_buf);
        host_out_buf.append("}}\n");
        // Frame 2: Network.responseReceivedExtraInfo
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.responseReceivedExtraInfo\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"blockedCookies\":[],\"headers\":"); host_out_buf.append(host_hdr_buf[..]);
        if !is_h2 {
            host_out_buf.append(",\"headersText\":\"");
            host_out_buf.append(if is_http10 { "HTTP/1.0 200 " } else { "HTTP/1.1 200 " });
            if !host_append_json_str(es, v_st.r, host_out_buf, false) { return v_int(-1), true; }
            host_out_buf.append("\\r\\n");
            for i in llen {
                if !host_append_json_str(es, ks[i], host_out_buf, false) { return v_int(-1), true; }
                host_out_buf.append(": ");
                if !host_append_json_str(es, vs[i], host_out_buf, false) { return v_int(-1), true; }
                host_out_buf.append("\\r\\n");
            }
            host_out_buf.append("\\r\\n\"");
        }
        host_out_buf.append(",\"resourceIPAddressSpace\":\"Local\",\"statusCode\":200}}\n");
        // Frame 3: Network.responseReceived
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.responseReceived\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"loaderId\":"); str_utf8(es, v_ldr.r, host_out_buf);
        host_out_buf.append(",\"timestamp\":"); host_append_sec_val(es, v_ts, host_out_buf);
        host_out_buf.append(",\"type\":\""); str_utf8(es, v_type.r, host_out_buf);
        host_out_buf.append("\",\"response\":{\"url\":"); host_append_url_json(es, v_url.r, host_out_buf);
        host_out_buf.append(",\"status\":200,\"statusText\":");
        if !host_append_json_str(es, v_st.r, host_out_buf, true) { return v_int(-1), true; }
        host_out_buf.append(",\"headers\":"); host_out_buf.append(host_hdr_buf[..]);
        host_out_buf.append(",\"mimeType\":");
        if !host_append_json_str(es, v_mime.r, host_out_buf, true) { return v_int(-1), true; }
        host_out_buf.append(",\"charset\":");
        if !host_append_json_str(es, v_cs.r, host_out_buf, true) { return v_int(-1), true; }
        host_out_buf.append(",\"connectionReused\":"); host_out_buf.append(if conn_reused { "true" } else { "false" });
        host_out_buf.append(",\"connectionId\":"); format_int(host_out_buf, conn_id);
        host_out_buf.append(",\"fromDiskCache\":false,\"fromServiceWorker\":false,\"fromPrefetchCache\":false,\"encodedDataLength\":");
        format_int(host_out_buf, hdr_bytes);
        host_out_buf.append(",\"timing\":{\"requestTime\":"); host_append_sec_val(es, v_started, host_out_buf);
        host_out_buf.append(",\"proxyStart\":-1,\"proxyEnd\":-1,\"dnsStart\":-1,\"dnsEnd\":-1,\"connectStart\":-1,\"connectEnd\":-1,\"sslStart\":-1,\"sslEnd\":-1,\"workerStart\":-1,\"workerReady\":-1,\"workerFetchStart\":-1,\"workerRespondWithSettled\":-1,\"sendStart\":0,\"sendEnd\":0,\"pushStart\":0,\"pushEnd\":0,\"receiveHeadersStart\":0,\"receiveHeadersEnd\":");
        host_append_num(es, end_ms, host_out_buf);
        host_out_buf.append("},\"responseTime\":"); host_append_ms_val(es, v_now, host_out_buf);
        host_out_buf.append(",\"protocol\":\""); host_out_buf.append(if is_h2 { "h2" } else if is_http10 { "http/1.0" } else { "http/1.1" });
        host_out_buf.append("\",\"alternateProtocolUsage\":\"unspecifiedReason\",\"securityState\":\"");
        host_out_buf.append(if is_https { "secure" } else { "insecure" });
        host_out_buf.append("\"},\"hasExtraInfo\":true,\"frameId\":\""); str_utf8(es, v_fid.r, host_out_buf);
        host_out_buf.append("\"}}");
        if has_body && argc >= 22 {
            let blen = arg(es, ab, argc, 20).n as! i64;
            let body_bytes = arg(es, ab, argc, 21).n as! i64;
            host_out_buf.append("\n{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
            host_out_buf.append("\",\"method\":\"Network.dataReceived\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
            host_out_buf.append("\",\"timestamp\":"); host_append_sec_val(es, v_ts, host_out_buf);
            host_out_buf.append(",\"dataLength\":"); format_int(host_out_buf, blen);
            host_out_buf.append(",\"encodedDataLength\":"); format_int(host_out_buf, body_bytes);
            host_out_buf.append("}}\n{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
            host_out_buf.append("\",\"method\":\"Network.loadingFinished\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
            host_out_buf.append("\",\"timestamp\":"); host_append_sec_val(es, v_ts, host_out_buf);
            host_out_buf.append(",\"encodedDataLength\":"); format_int(host_out_buf, hdr_bytes + body_bytes);
            host_out_buf.append("}}");
        }
        let r47 = transport(44, channel, host_out_buf[..]);
        if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
        if host_hdr_buf.len > 65536 { ks_linux::discard(host_hdr_buf[..]); host_hdr_buf.clear(); }
        return v_int(r47), true;
    }
    if (op == 3 || op == 6) && data.k == VK_OBJ {
        host_out_buf.clear();
        if !json_stringify_utf8(es, val_pack(data), host_out_buf) { return v_int(-9), true; }
        let res = transport(op, channel, host_out_buf[..]);
        if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
        return v_int(res), true;
    }
    if op == 35 && argc >= 4 && data.k == VK_NUM {
        let env_v = arg(es, ab, argc, 3);
        if env_v.k == VK_OBJ {
            host_out_buf.clear();
            format_int(host_out_buf, data.n as! i64);
            if !json_stringify_utf8(es, val_pack(env_v), host_out_buf) { return v_int(-9), true; }
            let res = transport(35, channel, host_out_buf[..]);
            if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
            return v_int(res), true;
        }
    }
    if op == 64 { return keep_raw(es), true; }
    if op == 65 { // a buffer's bytes as text
        let b = es.objs[data.r];
        let start = es.units.len;
        es.units.resize(start + b.b, 0);
        for u, i in es.bytes[b.a..b.a + b.b] { es.units[start + i] = u; }
        return v_str(js_tail(es, start)), true;
    }
    if op == 34 && channel == 3 {
        if data.k != VK_NUM { return v_int(0), true; }
        return v_int(cache_body_from_raw(data.n as! i64)), true;
    }
    if op == 34 && (channel == 1 || channel == 2) {
        if data.k != VK_STR { return v_int(0), true; }
        let s = es.strs[data.r];
        return v_int(cache_body_u16(channel, es.units[s.start..s.start + s.len])), true;
    }
    host_out_buf.clear();
    if data.k == VK_STR {
        if (op == 37 && (channel & 2) != 0) || op == 39 || op == 13 || op == 18 || (op == 8 || op == 35 || op == 62 || op == 63) && argc > 3 {
            str_utf8(es, data.r, host_out_buf);
            let raw = arg(es, ab, argc, 3);
            if op == 8 && raw.k == VK_OBJ {
                let b = es.objs[raw.r];
                return v_int(ks_http1::send_request_json(host_out_buf[..], es.bytes[b.a..b.a + b.b], true)), true;
            }
            host_out_buf.push(10);
            if raw.k == VK_OBJ {
                let b = es.objs[raw.r];
                host_out_buf.append(es.bytes[b.a..b.a + b.b]);
            } else if raw.k == VK_STR {
                let rs = es.strs[raw.r];
                let base = host_out_buf.len;
                host_out_buf.resize(base + rs.len, 0);
                let to = host_out_buf[base..base + rs.len];
                for u, i in es.units[rs.start..rs.start + rs.len] { to[i] = u as u8; }
            }
        } else {
            str_utf8(es, data.r, host_out_buf);
        }
    }
    let result = transport(op, channel, host_out_buf[..]);
    if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
    if result == -2 { return incoming(es), true; }
    if result == -3 { return incoming_latin1(es), true; }
    return v_int(result), true;
}
const STACK: i64 = 4294901760; // what one growable array can use
const STACK_SAFE: i64 = STACK - 16777216;
extern fn ksl_release_obj(last: Obj[:], room: i64) -> i64;
fn release_host_tails(es: Es&) {
    es.jout.push(0);
    es.gc_index.push(0);
    es.gc_drop.push(0);
    es.gc_live.push(false);
    es.gc_strings.push(false);
    es.gc_env.push(0);
    es.gc_tables.push(0);
    es.gc_work.push(0);
    es.bytes.push(0);
    es.src.push(0);
    es.ktmp.push(0);
    es.wire_text.push(0);
    es.wire_ids.push(0);
    host_in_buf.push(0);
    host_out_buf.push(0);
    let _ = ks_linux::ksl_release_u16(es.units[es.units.len - 1..], STACK_SAFE - es.units.len * 2);
    let _ = ks_linux::ksl_release_u16(es.jout[es.jout.len - 1..], STACK_SAFE - es.jout.len * 2);
    let _ = ks_linux::ksl_release_u64(es.els[es.els.len - 1..], STACK_SAFE - es.els.len * 8);
    if es.env_vals.len > 0 { let _ = ks_linux::ksl_release_u64(es.env_vals[es.env_vals.len - 1..], STACK_SAFE - es.env_vals.len * 8); }
    let _ = ks_linux::ksl_release_i64(es.gc_index[es.gc_index.len - 1..], STACK_SAFE - es.gc_index.len * 8);
    let _ = ks_linux::ksl_release_u64(es.gc_drop[es.gc_drop.len - 1..], STACK_SAFE - es.gc_drop.len * 8);
    let _ = ks_linux::ksl_release_bool(es.gc_live[es.gc_live.len - 1..], STACK_SAFE - es.gc_live.len);
    let _ = ks_linux::ksl_release_bool(es.gc_strings[es.gc_strings.len - 1..], STACK_SAFE - es.gc_strings.len);
    let _ = ks_linux::ksl_release_i64(es.gc_env[es.gc_env.len - 1..], STACK_SAFE - es.gc_env.len * 8);
    let _ = ks_linux::ksl_release_i64(es.gc_tables[es.gc_tables.len - 1..], STACK_SAFE - es.gc_tables.len * 8);
    let _ = ks_linux::ksl_release_i64(es.gc_work[es.gc_work.len - 1..], STACK_SAFE - es.gc_work.len * 8);
    let _ = ks_linux::ksl_release_u8(es.bytes[es.bytes.len - 1..], STACK_SAFE - es.bytes.len);
    let _ = ks_linux::ksl_release_u8(es.src[es.src.len - 1..], STACK_SAFE - es.src.len);
    let _ = ks_linux::ksl_release_i64(es.ktmp[es.ktmp.len - 1..], STACK_SAFE - es.ktmp.len * 8);
    let _ = ks_linux::ksl_release_u16(es.wire_text[es.wire_text.len - 1..], STACK_SAFE - es.wire_text.len * 2);
    let _ = ks_linux::ksl_release_i64(es.wire_ids[es.wire_ids.len - 1..], STACK_SAFE - es.wire_ids.len * 8);
    let _ = ks_linux::ksl_release_u8(host_in_buf[host_in_buf.len - 1..], STACK_SAFE - host_in_buf.len);
    let _ = ks_linux::ksl_release_u8(host_out_buf[host_out_buf.len - 1..], STACK_SAFE - host_out_buf.len);
    let _ = ksl_release_obj(es.objs[es.objs.len - 1..], STACK_SAFE - es.objs.len * 128);
    if es.props.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.props[es.props.len - 1].key, STACK_SAFE - es.props.len * 32); }
    if es.strs.len > 0 { let _ = ks_linux::ksl_release_past_i64(es.strs[es.strs.len - 1].start, STACK_SAFE - es.strs.len * 32); }
    if es.envs.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.envs[es.envs.len - 1].parent, STACK_SAFE - es.envs.len * 16); }
    if es.pmap_slots.len > 0 {
        let _ = ks_linux::ksl_release_past_u64(es.pmap_slots[es.pmap_slots.len - 1].key, STACK_SAFE - es.pmap_slots.len * 16);
    } else {
        es.pmap_slots.push(PMapSlot {});
        let _ = ks_linux::ksl_release_past_u64(es.pmap_slots[0].key, STACK_SAFE - 16);
        es.pmap_slots.pop();
    }
    if es.maptabs.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.maptabs[es.maptabs.len - 1].first, STACK_SAFE - es.maptabs.len * 16); }
    if es.mapents.len > 0 { let _ = ks_linux::ksl_release_past_u64(es.mapents[es.mapents.len - 1].key, STACK_SAFE - es.mapents.len * 32); }
    if es.accessors.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.accessors[es.accessors.len - 1].getter, STACK_SAFE - es.accessors.len * 16); }
    es.jout.pop();
    es.gc_index.pop();
    es.gc_drop.pop();
    es.gc_live.pop();
    es.gc_strings.pop();
    es.gc_env.pop();
    es.gc_tables.pop();
    es.gc_work.pop();
    es.bytes.pop();
    es.src.pop();
    es.ktmp.pop();
    es.wire_text.pop();
    es.wire_ids.pop();
    host_in_buf.pop();
    host_out_buf.pop();
    release_idle_pool();
}
// Large messages leave garbage in GBs before the usual limits are due.
fn relieve(es: Es&, idle: bool) {
    ev_taken = 0;
    set_current_bytes("");
    ks_http1::shrink_pool();
    es.gc_finish = true;
    gc_idle(es);
    let left = gc_weight(es);
    heap_kept = left;
    heap_due = min(HEAP_FULL, max(HEAP_NORMAL, left) * 2);
    if left < HEAP_SMALL { forgive_all(); }
    else if left >= HEAP_FULL { end_heaviest(); }
    if left >= HEAP_SMALL || idle {
        pages_dirty = false;
        release_host_tails(es);
    } else {
        pages_dirty = true;
    }
}
fn flush_logs(es: Es&) {
    if es.console.len > 0 { write_stderr(es.console[..]); es.console.clear(); }
}
// Compile only. Top-level code reads launch-specific options and must run
// once in the serving process, with a live transport.
// Save the initialized controller like the first window. Launch settings
// such as KS_TOUCH are read by accessors when a page needs them.
recursive fn record_host(es: Es&, source: const u8[:]) -> bool {
    let base = prelude_base(es);
    let start = es.src.len;
    es.src.append(source);
    es.ktmp.clear();
    let entry = compile_source(es, start, es.src.len, false);
    if entry < 0 { return prelude_error("cannot compile host.js"); }
    es.quiet_tmpls = es.tmpls.len;
    es.prelude = entry;
    let f = closure_in_world(es, entry, -1, 0);
    es.objs[f].ctor = false;
    let _v, ran = call0(es, v_obj(f), v_obj(realm_this(es, 0)));
    if !ran { return prelude_error("cannot initialize host.js"); }
    run_microtasks(es);
    let dispatch, found = get(es, v_obj(es.global), atom(es, "dispatch"));
    if !found || dispatch.k != VK_OBJ { return prelude_error("missing host dispatch"); }
    gc_init(es, base.objects);
    return prelude_record(es, base, source);
}
recursive fn start_host(es: Es&, directory: const u8[:], recording: bool, used_snapshot: bool&) -> bool {
    var path: u8[>..] = [];
    path.append(directory);
    path.append("/host.js");
    var src: u8[>..] = [];
    let found = ks_linux::read_file_raw(path[..], src);
    if !recording { ks_prelude_init(directory, "host.snapshot"); }
    if !recording && use_snapshot(directory, src[..], found, "/host.seal") {
        let base = prelude_base(es);
        let ok = prelude_load(es, base);
        if src.len >= 4096 { let _ = ks_linux::ksl_discard(src[..]); }
        src.clear();
        if !ok {
            write_stderr("ks-serve: cannot restore the embedded controller\n");
            return false;
        }
        used_snapshot = true;
        return true;
    }
    if !found {
        write_stderr("ks-serve: expected host.js or the matching host.seal\n");
        return false;
    }
    if recording { return record_host(es, src[..]); }
    let _v, ran = run_script_text(es, src[..]);
    if src.len >= 4096 { let _ = ks_linux::ksl_discard(src[..]); }
    src.clear();
    if ran { let roots = es.objs.len; gc_init(es, roots); }
    return ran;
}
fn main() {
    let _ = ks_linux::prctl(ks_linux::PR_SET_THP_DISABLE, 1);
    var dir: u8[>..] = [];
    var mode: u8[>..] = [];
    // Always allocate both pre-Es scratch regions before var es = Es {} so
    // VM region indices match --record-pages regardless of CLI arguments.
    dir.push(0); dir.clear();
    mode.push(0); mode.clear();
    if arg_count() == 3 { arg(1, mode); }
    let recording = mode[..] == "--record-host";
    let record_pages = mode[..] == "--record-pages";
    if recording || record_pages { arg(2, dir); }
    else {
        for i in 1..arg_count() {
            mode.clear();
            arg(i, mode);
            let _arg = transport(-1, i, mode[..]);
        }
        let status = transport(0, 0, "");
        if status < 0 { return; }
        dir.resize(payload_size(), 0);
        copy_payload(dir[..]);
    }
    var es = Es {};
    es_init(es);
    es.gc_host = true;
    host_clock(es);
    var used_snapshot = false;
    let ok = start_host(es, dir[..], recording, used_snapshot);
    encoding_dir.append(dir[..]);
    flush_logs(es);
    if recording || !ok { return; }
    let dispatch, found = get(es, v_obj(es.global), atom(es, "dispatch"));
    if !found || dispatch.k != VK_OBJ { return; }
    // Release temporary decoding or compiler pages before the first client.
    let _trimmed = trim_memory();
    if record_pages {
        if used_snapshot { ks_prelude_release(-2, 0); }
        return;
    }
    if used_snapshot { ks_prelude_release(-1, 0); }
    else { ks_prelude_release(-3, 0); }
    if transport(1, 0, "") < 0 { return; }
    var gc_spins: i64 = 0;
    var prev_pages: i64 = 0;
    var idle_due: i64 = -1;
    loop {
        var due: i64 = -1;
        for t in es.timers { if t.live && (due < 0 || t.due < due) { due = t.due; } }
        if idle_due >= 0 && (due < 0 || due > idle_due) { due = idle_due; }
        // Garbage of large messages doesn't wait for the next event.
        let litter = gc_weight(es) >= heap_kept + HEAP_NORMAL;
        if (litter || pages_dirty) && (due < 0 || due > es.now_ticks + 10000) { due = es.now_ticks + 10000; }
        var kind = transport(2, due, "");
        if kind < 0 { break; }
        host_clock(es);
        var burst: i64 = 0;
        var collect = false;
        while kind > 0 {
            // The heap check above predates this event. Finish large messages
            // separately so their temporary text is released before the next one.
            collect = payload_size() + raw_payload.len >= LARGE_MIN || (ev_taken >= EVENTS_COLLECT && litter);
            let msg = if kind == 11 || kind == 17 || kind == 19 { incoming_latin1(es) }
                      else if kind == 2 || kind == 4 || kind == 6 { incoming_json(es, kind) }
                      else { incoming(es) };
            let result, success = call4(es, dispatch, v_undef(), v_int(kind), v_int(event_id()), msg, v_int(raw_payload.len));
            if kind == 21 { ks_linux::discard(raw_payload[..]); raw_payload.clear(); }
            if !success { let e = es.exc; host_report(es, e); }
            run_microtasks(es);
            // The answer to a page is made of these after a few promises.
            if kind == 22 { ks_linux::discard(raw_payload[..]); raw_payload.clear(); }
            burst += 1;
            if collect || burst >= 32 { break; }
            kind = transport(31, 0, "");
        }
        run_event_loop(es, 0);
        // Deliver queued CDP replies before host GC or HTTP pool shrinking.
        flush_clients();
        flush_logs(es);
        gc_spins += 1;
        if pages_active > 0 {
            idle_due = -1;
        } else if prev_pages > 0 {
            idle_due = es.now_ticks + 200;
        }
        prev_pages = pages_active;
        let idle_now = idle_due >= 0 && es.now_ticks >= idle_due;
        if collect || idle_now || gc_weight(es) >= heap_due || (litter || pages_dirty) && kind == 0 && burst == 0 {
            idle_due = -1;
            relieve(es, burst == 0 || idle_now);
            gc_spins = 0;
        } else if kind == 0 || gc_spins >= 128 {
            let cols = es.collections;
            gc_idle(es);
            if es.collections != cols { release_host_tails(es); }
            ks_http1::shrink_pool();
            gc_spins = 0;
        }
    }
}

fn node_interface(es: Es&, n: i64, nr: i64) -> i64 { return -1; }
