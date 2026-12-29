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
fn host_now_ms(es: Es&) -> f64 { return (time_ns() as f64) / 1000000.0; }
fn console_call(es: Es&, id: i64, ab: i64, argc: i64) {}
recursive fn host_report(es: Es&, e: Val) { report_uncaught(es, e); }
recursive fn host_report_of(es: Es&, callback: Val, e: Val) { report_uncaught(es, e); }
fn host_muted(es: Es&) -> bool { return false; }
recursive fn host_eval(es: Es&, realm: i64, code: Val, parts: Val) -> Val, bool { return code, true; }
recursive fn host_code(es: Es&, realm: i64, part: Val) -> Val, bool { return part, true; }

// How much of the heap stays in use before someone has to go, and how much text
// one event may leave behind. The largest message fits in the rest of the 4 GiB.
const HEAP_FULL: i64 = 2147483648;
const HEAP_NORMAL: i64 = 33554432;
const HEAP_SMALL: i64 = 134217728;
const EVENT_UNITS_MAX: i64 = 1610612736;
const EVENTS_COLLECT: i64 = 16777216; // collect after this many bytes of events

var heap_due: i64 = HEAP_NORMAL * 2;
var host_in_buf: u8[>..] = [];
var host_out_buf: u8[>..] = [];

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
// The line of an event 21. The bytes behind it stay in raw_payload.
fn incoming_line(es: Es&) -> Val {
    let nl = position(cur_payload[..], '\n');
    let start = es.units.len;
    utf8_to_units(es.units, cur_payload[..nl]);
    raw_payload.append(cur_payload[nl + 1..]);
    return v_str(js_tail(es, start));
}
recursive fn native_host(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    if id != 2000 { return v_undef(), true; }
    let op = arg(es, ab, argc, 0).n as! i64;
    let channel = arg(es, ab, argc, 1).n as! i64;
    let data = arg(es, ab, argc, 2);
    let large = if op == 8 && argc > 3 { arg(es, ab, argc, 3) } else { data }; // an upload has a short head
    if es.units.len > EVENT_UNITS_MAX && (op == 15 || large.k == VK_STR && es.strs[large.r].len >= 65536) {
        end_sender();
        throw_range(es, "The message needs too much memory");
        return v_undef(), false;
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
        host_out_buf.clear();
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
        // Frame 1: Network.requestWillBeSent
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.requestWillBeSent\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"loaderId\":"); str_utf8(es, v_ldr.r, host_out_buf);
        host_out_buf.append(",\"documentURL\":"); str_utf8(es, v_doc.r, host_out_buf);
        host_out_buf.append(",\"request\":{\"url\":"); str_utf8(es, v_url.r, host_out_buf);
        host_out_buf.append(",\"method\":\"GET\",\"headers\":"); str_utf8(es, v_reqh.r, host_out_buf);
        host_out_buf.append(",\"mixedContentType\":\"none\",\"initialPriority\":\"High\",\"referrerPolicy\":\"strict-origin-when-cross-origin\",\"isSameSite\":true},\"timestamp\":"); str_utf8(es, v_ts.r, host_out_buf);
        host_out_buf.append(",\"wallTime\":"); str_utf8(es, v_ts.r, host_out_buf);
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
        host_out_buf.append(",\"timestamp\":"); str_utf8(es, v_ts.r, host_out_buf);
        host_out_buf.append(",\"type\":\""); str_utf8(es, v_type.r, host_out_buf);
        host_out_buf.append("\",\"response\":"); str_utf8(es, v_rp.r, host_out_buf);
        str_utf8(es, v_ts.r, host_out_buf);
        host_out_buf.append(",\"proxyStart\":-1,\"proxyEnd\":-1,\"dnsStart\":-1,\"dnsEnd\":-1,\"connectStart\":-1,\"connectEnd\":-1,\"sslStart\":-1,\"sslEnd\":-1,\"workerStart\":-1,\"workerReady\":-1,\"workerFetchStart\":-1,\"workerRespondWithSettled\":-1,\"sendStart\":0,\"sendEnd\":0,\"pushStart\":0,\"pushEnd\":0,\"receiveHeadersStart\":0,\"receiveHeadersEnd\":0},\"responseTime\":"); str_utf8(es, v_now.r, host_out_buf);
        host_out_buf.append(",\"protocol\":\""); str_utf8(es, v_proto.r, host_out_buf);
        host_out_buf.append("\",\"alternateProtocolUsage\":\"unspecifiedReason\",\"securityState\":\""); str_utf8(es, v_sec.r, host_out_buf);
        host_out_buf.append("\"},\"hasExtraInfo\":false,\"frameId\":\""); str_utf8(es, v_fid.r, host_out_buf);
        host_out_buf.append("\"}}\n");
        // Frame 4: Network.dataReceived
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.dataReceived\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"timestamp\":"); str_utf8(es, v_ts.r, host_out_buf);
        host_out_buf.append(",\"dataLength\":"); str_utf8(es, v_blen.r, host_out_buf);
        host_out_buf.append(",\"encodedDataLength\":"); str_utf8(es, v_blen.r, host_out_buf);
        host_out_buf.append("}}\n");
        // Frame 5: Network.loadingFinished
        host_out_buf.append("{\"sessionId\":\""); str_utf8(es, v_sid.r, host_out_buf);
        host_out_buf.append("\",\"method\":\"Network.loadingFinished\",\"params\":{\"requestId\":\""); str_utf8(es, v_id.r, host_out_buf);
        host_out_buf.append("\",\"timestamp\":"); str_utf8(es, v_ts.r, host_out_buf);
        host_out_buf.append(",\"encodedDataLength\":"); str_utf8(es, v_enc.r, host_out_buf);
        host_out_buf.append("}}");
        let r44 = transport(44, channel, host_out_buf[..]);
        if host_out_buf.len > 262144 { ks_linux::discard(host_out_buf[..]); host_out_buf.clear(); }
        return v_int(r44), true;
    }
    if op == 34 && (channel == 1 || channel == 2) {
        if data.k != VK_STR { return v_int(0), true; }
        let s = es.strs[data.r];
        return v_int(cache_body_u16(channel, es.units[s.start..s.start + s.len])), true;
    }
    host_out_buf.clear();
    if data.k == VK_STR {
        if (op == 37 && (channel & 2) != 0) || op == 39 || op == 13 || op == 18 || (op == 8 || op == 35) && argc > 3 {
            str_utf8(es, data.r, host_out_buf);
            host_out_buf.push(10);
            let raw = arg(es, ab, argc, 3);
            if raw.k == VK_STR {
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
extern fn ksl_release_obj(last: Obj[:], room: i64) -> i64;
// Large messages leave garbage in GBs before the usual limits are due.
fn relieve(es: Es&) {
    ev_taken = 0;
    set_current_bytes("");
    ks_http1::shrink_pool();
    es.gc_finish = true;
    gc_idle(es);
    let left = gc_weight(es);
    heap_kept = 0;
    heap_due = min(HEAP_FULL, max(HEAP_NORMAL, left) * 2);
    if left < HEAP_SMALL { forgive_all(); }
    else if left >= HEAP_FULL { end_heaviest(); }
    es.jout.push(0);
    es.gc_index.push(0);
    es.gc_drop.push(0);
    let _ = ks_linux::ksl_release_u16(es.units[es.units.len - 1..], STACK - es.units.len * 2);
    let _ = ks_linux::ksl_release_u16(es.jout[es.jout.len - 1..], STACK);
    let _ = ks_linux::ksl_release_u64(es.els[es.els.len - 1..], STACK - es.els.len * 8);
    let _ = ks_linux::ksl_release_i64(es.gc_index[es.gc_index.len - 1..], STACK);
    let _ = ks_linux::ksl_release_u64(es.gc_drop[es.gc_drop.len - 1..], STACK);
    let _ = ksl_release_obj(es.objs[es.objs.len - 1..], STACK - es.objs.len * 128);
    es.jout.pop();
    es.gc_index.pop();
    es.gc_drop.pop();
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
        if !prelude_load(es, base) {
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
    if ran { let roots = es.objs.len; gc_init(es, roots); }
    return ran;
}
fn main() {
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
    loop {
        var due: i64 = -1;
        for t in es.timers { if t.live && (due < 0 || t.due < due) { due = t.due; } }
        // Garbage of large messages doesn't wait for the next event.
        let litter = gc_weight(es) >= heap_kept + HEAP_NORMAL;
        if litter && (due < 0 || due > es.now_ticks + 10000) { due = es.now_ticks + 10000; }
        var kind = transport(2, due, "");
        if kind < 0 { break; }
        host_clock(es);
        var burst: i64 = 0;
        while kind > 0 {
            let msg = if kind == 21 { incoming_line(es) } else if kind == 11 || kind == 17 || kind == 19 { incoming_latin1(es) } else { incoming(es) };
            let result, success = call4(es, dispatch, v_undef(), v_int(kind), v_int(event_id()), msg, v_int(raw_payload.len));
            if kind == 21 { ks_linux::discard(raw_payload[..]); raw_payload.clear(); }
            if !success { let e = es.exc; host_report(es, e); }
            run_microtasks(es);
            burst += 1;
            if burst >= 128 || ev_taken >= EVENTS_COLLECT { break; }
            kind = transport(31, 0, "");
        }
        run_event_loop(es, 0);
        flush_logs(es);
        gc_spins += 1;
        if ev_taken >= EVENTS_COLLECT || gc_weight(es) >= heap_due || litter && kind == 0 && burst == 0 {
            relieve(es);
            if burst == 0 { heap_kept = gc_weight(es); }
            gc_spins = 0;
        } else if kind == 0 || gc_spins >= 32 {
            gc_idle(es);
            ks_http1::shrink_pool();
            gc_spins = 0;
        }
    }
}

fn node_interface(es: Es&, n: i64, nr: i64) -> i64 { return -1; }
