// The client's end of HTTP/2 (RFC 9113, and RFC 8441 for WebSockets), without the
// socket, which ks_http1 has. A connection carries one request after another, as
// it does for HTTP/1, so whatever comes belongs to the newest stream. What a
// server says goes on as the text that HTTP/1 would have, and anything that it
// may not say ends the connection.
namespace ks_http2;

import std;
import binary;

const MAX_FRAME: i64 = 16384;
const MAX_BLOCK: i64 = 65536;
const MAX_WINDOW: i64 = 2147483647;
// The socket already holds back a response that nobody reads.
const WINDOW: i64 = 4194304;

const DATA: u8 = 0;
const HEADERS: u8 = 1;
const PRIORITY: u8 = 2;
const RESET: u8 = 3;
const SETTINGS: u8 = 4;
const PROMISE: u8 = 5;
const PING: u8 = 6;
const GOAWAY: u8 = 7;
const GRANT: u8 = 8;
const MORE_HEADERS: u8 = 9;

const LAST: u8 = 1; // of a stream. For SETTINGS and PING it says that they arrived.
const WHOLE: u8 = 4;
const PADDED: u8 = 8;
const RANKED: u8 = 32;

// A field of the table has its two parts one after the other in the text.
struct Field { name: i64 = 0, value: i64 = 0 }
const TABLE: i64 = 4096;
const START = 65535;
struct Session {
    used: bool = false, greeted: bool = false, leaving: bool = false,
    stream: i64 = -1, headed: bool = false, ended: bool = true, given: bool = true,
    // From the server's settings, and how much it takes for now.
    settled: bool = false, sockets: bool = false, initial: i64 = 65535,
    window: i64 = 0, shared: i64 = START,
    // What came since the last time that we made room for more.
    taken: i64 = 0, taken_shared: i64 = 0,
    // The fields that HPACK (RFC 7541) remembers, oldest first. Each counts for 32 more bytes.
    text: u8[4096] = [0; 4096], fields: Field[128] = [Field {}; 128],
    count: i64 = 0, size: i64 = 0, limit: i64 = TABLE,
}
var sessions: Session[>..] = [];

fn start() -> i64 {
    var i = 0;
    while i < sessions.len && sessions[i].used { i += 1; }
    if i == sessions.len { sessions.push(Session {}); }
    sessions[i].used = true;
    return i;
}
fn stop(i: i64) { sessions[i] = Session {}; }
fn ended(i: i64) -> bool { return sessions[i].ended; }
// Whether the next request can go on the same connection.
fn idle(i: i64) -> bool { return sessions[i].ended && sessions[i].given && !sessions[i].leaving; }
// Whether that one need not wait for a server that makes no more room. A new
// connection starts with this much, and some servers never add to it.
fn has_room(i: i64, n: i64) -> bool { return sessions[i].shared >= min(n, START); }
// Whether the server has said if it takes WebSockets, and whether it does.
fn settled(i: i64) -> bool { return sessions[i].settled; }
fn takes_sockets(i: i64) -> bool { return sessions[i].sockets && !sessions[i].leaving; }

// ------------------------------------------------------------------- HPACK

// Fields 1 to 61. Later numbers are those of the session, from the newest on.
const KNOWN: const u8[:] = ":authority=\n:method=GET\n:method=POST\n:path=/\n:path=/index.html\n:scheme=http\n:scheme=https\n:status=200\n:status=204\n:status=206\n:status=304\n:status=400\n:status=404\n:status=500\naccept-charset=\naccept-encoding=gzip, deflate\naccept-language=\naccept-ranges=\naccept=\naccess-control-allow-origin=\nage=\nallow=\nauthorization=\ncache-control=\ncontent-disposition=\ncontent-encoding=\ncontent-language=\ncontent-length=\ncontent-location=\ncontent-range=\ncontent-type=\ncookie=\ndate=\netag=\nexpect=\nexpires=\nfrom=\nhost=\nif-match=\nif-modified-since=\nif-none-match=\nif-range=\nif-unmodified-since=\nlast-modified=\nlink=\nlocation=\nmax-forwards=\nproxy-authenticate=\nproxy-authorization=\nrange=\nreferer=\nrefresh=\nretry-after=\nserver=\nset-cookie=\nstrict-transport-security=\ntransfer-encoding=\nuser-agent=\nvary=\nvia=\nwww-authenticate=";

// How many codes of Huffman's there are of each length, and the symbols in the
// order of their codes. The last one is no byte but the end of a string.
const CODES: i64[31] = [0, 0, 0, 0, 0, 10, 26, 32, 6, 0, 5, 3, 2, 6, 2, 3, 0, 0, 0, 3, 8, 13, 26, 29, 12, 4, 15, 19, 29, 0, 4];
const SYMBOLS: u16[257] = [
    48, 49, 50, 97, 99, 101, 105, 111, 115, 116, 32, 37, 45, 46, 47, 51, 52, 53, 54, 55, 56, 57, 61, 65, 95,
    98, 100, 102, 103, 104, 108, 109, 110, 112, 114, 117, 58, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77,
    78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 89, 106, 107, 113, 118, 119, 120, 121, 122, 38, 42, 44, 59, 88,
    90, 33, 34, 40, 41, 63, 39, 43, 124, 35, 62, 0, 36, 64, 91, 93, 126, 94, 125, 60, 96, 123, 92, 195, 208,
    128, 130, 131, 162, 184, 194, 224, 226, 153, 161, 167, 172, 176, 177, 179, 209, 216, 217, 227, 229, 230,
    129, 132, 133, 134, 136, 146, 154, 156, 160, 163, 164, 169, 170, 173, 178, 181, 185, 186, 187, 189, 190,
    196, 198, 228, 232, 233, 1, 135, 137, 138, 139, 140, 141, 143, 147, 149, 150, 151, 152, 155, 157, 158,
    165, 166, 168, 174, 175, 180, 182, 183, 188, 191, 197, 231, 239, 9, 142, 144, 145, 148, 159, 171, 206,
    215, 225, 236, 237, 199, 207, 234, 235, 192, 193, 200, 201, 202, 205, 210, 213, 218, 219, 238, 240, 242,
    243, 255, 203, 204, 211, 212, 214, 221, 222, 223, 241, 244, 245, 246, 247, 248, 250, 251, 252, 253, 254,
    2, 3, 4, 5, 6, 7, 8, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 31, 127,
    220, 249, 10, 13, 22, 256,
];

// Like in ks_tls, something wrong leaves pos at -1.
fn number(src: const u8[:], pos: i64&, bits: i64) -> i64 {
    if pos < 0 || pos >= src.len { pos = -1; return 0; }
    let most = (1 << bits) - 1;
    var n = src[pos] & most;
    pos += 1;
    if n < most { return n; }
    var shift = 0;
    while pos < src.len && shift <= 21 {
        let b = src[pos] as i64;
        pos += 1;
        n += (b & 127) << shift;
        shift += 7;
        if b < 128 { return n; }
    }
    pos = -1;
    return 0;
}
fn unpack(src: const u8[:], out: u8[>..]&) -> bool {
    var code = 0;
    var n = 0;
    // The first code of this length, and its place among the symbols.
    var first = 0;
    var index = 0;
    for b in src {
        for i in 8 {
            code = (code << 1) | (((b as i64) >> (7 - i)) & 1);
            n += 1;
            let count = CODES[n];
            if code - first < count {
                let symbol = SYMBOLS[index + code - first] as i64;
                if symbol == 256 { return false; }
                out.push(symbol as! u8);
                code = 0; n = 0; first = 0; index = 0;
            } else {
                index += count;
                first = (first + count) << 1;
            }
        }
    }
    // Only the start of the end of a string may fill up the last byte.
    return n < 8 && code == (1 << n) - 1;
}
fn read_text(src: const u8[:], pos: i64&, out: u8[>..]&) {
    let packed = pos >= 0 && pos < src.len && src[pos] >= 128;
    let n = number(src, pos, 7);
    if pos < 0 || n > src.len - pos { pos = -1; return; }
    let raw = src[pos..pos + n];
    pos += n;
    if !packed { out.append(raw); }
    else if !unpack(raw, out) { pos = -1; }
}

// Copies the field with a number and returns where its value starts, or -1.
fn recall(s: const Session&, index: i64, out: u8[>..]&) -> i64 {
    if index <= 0 || index > 61 + s.count { return -1; }
    if index <= 61 {
        let lines = split(KNOWN, '\n');
        let name, value, _ = split_once(lines[index - 1], '=');
        out.append(name);
        out.append(value);
        return name.len;
    }
    let place = s.count - (index - 61);
    var at = 0;
    for f in s.fields[..place] { at += f.name + f.value; }
    let f = s.fields[place];
    out.append(s.text[at..at + f.name + f.value]);
    return f.name;
}
// Forgets the oldest fields until the others are no larger than this.
fn forget(s: Session&, most: i64) {
    var n = 0;
    var gone = 0;
    while n < s.count && s.size > most {
        let length = s.fields[n].name + s.fields[n].value;
        gone += length;
        s.size -= length + 32;
        n += 1;
    }
    if n == 0 { return; }
    s.count -= n;
    for i in s.count { s.fields[i] = s.fields[i + n]; }
    let left = s.size - 32 * s.count;
    s.text[..left].move_from(s.text[gone..gone + left]);
}
fn remember(s: Session&, field: const u8[:], cut: i64) {
    forget(s, s.limit - field.len - 32);
    if field.len + 32 > s.limit { return; }
    let at = s.size - 32 * s.count;
    s.text[at..at + field.len].copy_from(field);
    s.fields[s.count] = Field { cut, field.len - cut };
    s.count += 1;
    s.size += field.len + 32;
}

// What HTTP/1 would be able to say, and nothing that only concerns its connections.
fn proper(name: const u8[:], value: const u8[:]) -> bool {
    if name.len == 0 { return false; }
    for ch in name { if ch <= 32 || ch >= 127 || ch == ':' || (ch >= 'A' && ch <= 'Z') { return false; } }
    for ch in value { if ch == 0 || ch == '\r' || ch == '\n' { return false; } }
    return name != "connection" && name != "keep-alive" && name != "proxy-connection" &&
           name != "transfer-encoding" && name != "upgrade";
}
// Reads the fields of a response, or those after its body, as lines of text.
// Returns the status, 0 after a body, or -1. A session never goes on after that.
fn read_fields(s: Session&, coded: const u8[:], trailers: bool, lines: u8[>..]&) -> i64 {
    var pos = 0;
    var status = 0;
    var size = 0;
    while pos < coded.len {
        let b = coded[pos];
        var field: u8[>..] = [];
        var cut = 0;
        if b >= 128 {
            cut = recall(s, number(coded, pos, 7), field);
            if pos < 0 || cut < 0 { return -1; }
        } else if b >= 32 && b < 64 {
            let limit = number(coded, pos, 5);
            if pos < 0 || limit > TABLE || size > 0 { return -1; }
            s.limit = limit;
            forget(s, limit);
            continue;
        } else {
            let index = number(coded, pos, if b >= 64 { 6 } else { 4 });
            if index == 0 {
                read_text(coded, pos, field);
                cut = field.len;
            } else {
                cut = recall(s, index, field);
                if cut < 0 { return -1; }
                field.resize(cut);
            }
            read_text(coded, pos, field);
            if pos < 0 { return -1; }
            if b >= 64 { remember(s, field[..], cut); }
        }
        size += field.len + 32;
        if size > MAX_BLOCK { return -1; }
        let name = field[..cut];
        let value = field[cut..];
        if name == ":status" {
            if trailers || status != 0 || lines.len > 0 || value.len != 3 { return -1; }
            for ch in value {
                if ch < '0' || ch > '9' { return -1; }
                status = status * 10 + (ch - '0');
            }
            // There is no switching to another protocol.
            if status < 100 || status == 101 { return -1; }
            continue;
        }
        if !proper(name, value) { return -1; }
        lines.append(name); lines.append(": "); lines.append(value); lines.append("\r\n");
    }
    return if trailers || status > 0 { status } else { -1 };
}

fn write_text(out: u8[>..]&, text: const u8[:]) {
    if text.len < 127 { out.push(text.len as! u8); }
    else {
        out.push(127);
        var n = text.len - 127;
        while n >= 128 { out.push((n & 127) as! u8 | 128); n >>= 7; }
        out.push(n as! u8);
    }
    out.append(text);
}
// The server is never asked to remember one.
fn write_field(out: u8[>..]&, name: const u8[:], value: const u8[:]) {
    out.push(0);
    write_text(out, name);
    write_text(out, value);
}

// ------------------------------------------------------------------ Frames

fn length24(data: const u8[:], at: i64) -> i64 {
    return ((data[at] as i64) << 16) | ((data[at + 1] as i64) << 8) | data[at + 2];
}
fn word(data: const u8[:], at: i64) -> i64 { return binary::u32be(data, at) as i64; }
fn head(out: u8[>..]&, n: i64, kind: u8, flags: u8, stream: i64) {
    out.push((n >> 16) as! u8);
    binary::write_u16be(out, n as! u16);
    out.push(kind);
    out.push(flags);
    binary::write_u32be(out, stream as! u32);
}
fn grant(out: u8[>..]&, stream: i64, n: i64) {
    head(out, 4, GRANT, 0, stream);
    binary::write_u32be(out, n as! u32);
}
// Every connection starts with this.
fn greet(i: i64, out: u8[>..]&) {
    if sessions[i].greeted { return; }
    sessions[i].greeted = true;
    out.append("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n");
    head(out, 18, SETTINGS, 0, 0);
    // No responses that nobody asked for, a wide window, and a limit for fields.
    binary::write_u16be(out, 2); binary::write_u32be(out, 0);
    binary::write_u16be(out, 4); binary::write_u32be(out, WINDOW as! u32);
    binary::write_u16be(out, 6); binary::write_u32be(out, MAX_BLOCK as! u32);
    grant(out, 0, WINDOW - 65535);
}

fn lower(s: const u8[:]) -> u8[>..] {
    var tmp: u8[>..] = [];
    tmp.append(s);
    to_lower(tmp[..]);
    return tmp;
}
// Starts a stream with the head of a request as ks_http1 writes it for HTTP/1:
// a line, the host, and the other fields. That host can be what a DevTools client
// wants, but `authority` is the server's. `last` tells that no body follows.
fn request(i: i64, authority: const u8[:], text: const u8[:], socket: bool, last: bool, out: u8[>..]&) {
    let s .= sessions[i];
    s.stream += 2;
    s.headed = false; s.ended = false; s.given = last;
    s.window = s.initial; s.taken = 0;
    let line, rest, _ = split_once(text, "\r\n");
    let method, more, _ = split_once(line, ' ');
    let path, _, _ = split_once(more, ' ');
    let _, fields, _ = split_once(rest, "\r\n");
    var coded: u8[>..] = [];
    write_field(coded, ":method", if socket { "CONNECT" } else { method });
    if socket { write_field(coded, ":protocol", "websocket"); }
    write_field(coded, ":scheme", "https");
    write_field(coded, ":authority", authority);
    write_field(coded, ":path", path);
    for row in split(fields, "\r\n") {
        let key, value, found = split_once(row, ": ");
        if !found { continue; }
        let name = lower(key);
        if name[..] == "sec-websocket-key" || (name[..] == "te" && value != "trailers") || !proper(name[..], value) { continue; }
        write_field(coded, name[..], value);
    }
    var at = 0;
    loop {
        let n = min(coded.len - at, MAX_FRAME);
        let whole = at + n == coded.len;
        let flags: u8 = (if whole { WHOLE } else { 0 }) | (if last && at == 0 { LAST } else { 0 });
        head(out, n, if at == 0 { HEADERS } else { MORE_HEADERS }, flags, s.stream);
        out.append(coded[at..at + n]);
        at += n;
        if whole { break; }
    }
}
// Writes as much as the server has room for, and returns how much that is.
// `last` tells that nothing follows all of it.
fn send(i: i64, data: const u8[:], last: bool, out: u8[>..]&) -> i64 {
    let s .= sessions[i];
    var at = 0;
    while at < data.len && !s.ended {
        let n = min(min(data.len - at, MAX_FRAME), min(s.window, s.shared));
        if n <= 0 { break; }
        s.given = last && at + n == data.len;
        head(out, n, DATA, if s.given { LAST } else { 0 }, s.stream);
        out.append(data[at..at + n]);
        at += n;
        s.window -= n;
        s.shared -= n;
    }
    return at;
}

// The inside of a frame that may have padding and, for HEADERS, a rank.
fn inside(data: const u8[:], flags: u8, ranked: bool) -> const u8[:], bool {
    var from = 0;
    var end = data.len;
    if flags & PADDED != 0 {
        if data.len == 0 { return data, false; }
        end -= data[0];
        from = 1;
    }
    if ranked && flags & RANKED != 0 { from += 5; }
    if from > end { return data, false; }
    return data[from..end], true;
}
fn settings(s: Session&, data: const u8[:]) -> bool {
    if data.len % 6 != 0 { return false; }
    for i in data.len / 6 {
        let id = binary::u16be(data, 6 * i);
        let value = word(data, 6 * i + 2);
        if id == 2 && value != 0 { return false; }
        if id == 4 {
            s.window += value - s.initial;
            s.initial = value;
            if value > MAX_WINDOW || s.window > MAX_WINDOW { return false; }
        }
        if id == 5 && (value < MAX_FRAME || value > 16777215) { return false; }
        if id == 8 {
            if value > 1 || (s.sockets && value == 0) { return false; }
            s.sockets = value == 1;
        }
    }
    s.settled = true;
    return true;
}
// A frame that isn't DATA or HEADERS. Tells whether the connection can go on.
fn control(s: Session&, kind: u8, flags: u8, stream: i64, data: const u8[:], out: u8[>..]&) -> bool {
    if kind == SETTINGS {
        if stream != 0 { return false; }
        if flags & LAST != 0 { return data.len == 0; }
        if !settings(s, data) { return false; }
        head(out, 0, SETTINGS, LAST, 0);
        return true;
    }
    if kind == PING {
        if stream != 0 || data.len != 8 { return false; }
        if flags & LAST == 0 { head(out, 8, PING, LAST, 0); out.append(data); }
        return true;
    }
    if kind == GOAWAY {
        if stream != 0 || data.len < 8 { return false; }
        s.leaving = true;
        return s.ended || (word(data, 0) & MAX_WINDOW) >= s.stream;
    }
    if kind == GRANT {
        if data.len != 4 || stream > max(s.stream, 0) { return false; }
        let n = word(data, 0) & MAX_WINDOW;
        if stream == 0 { s.shared += n; } else if stream == s.stream { s.window += n; }
        return n > 0 && s.shared <= MAX_WINDOW && s.window <= MAX_WINDOW;
    }
    if kind == RESET {
        // After its response, a server may say that it needs no more of the request.
        if data.len != 4 || stream == 0 || stream > s.stream || (stream == s.stream && !s.ended) { return false; }
        if !s.given { s.leaving = true; }
        return true;
    }
    if kind == PRIORITY { return data.len == 5 && stream != 0; }
    return kind != PROMISE && kind != MORE_HEADERS;
}

// Reads the whole frames at the front of `data` and returns how many bytes they
// take, or -1. `text` gets what the server says on the newest stream, and `out`
// what belongs to the connection.
fn receive(i: i64, data: const u8[:], text: u8[>..]&, out: u8[>..]&) -> i64 {
    let s .= sessions[i];
    var at = 0;
    while at + 9 <= data.len {
        let n = length24(data, at);
        let kind = data[at + 3];
        let flags = data[at + 4];
        let stream = word(data, at + 5) & MAX_WINDOW;
        if n > MAX_FRAME || (!s.settled && kind != SETTINGS) { return -1; }
        var next = at + 9 + n;
        if next > data.len { break; }
        let sent = data[at + 9..next];
        if kind == DATA {
            let part, good = inside(sent, flags, false);
            if !good || stream != s.stream || !s.headed || s.ended { return -1; }
            text.append(part);
            s.ended = flags & LAST != 0;
            s.taken += n;
            s.taken_shared += n;
            if s.taken_shared >= WINDOW / 2 { grant(out, 0, s.taken_shared); s.taken_shared = 0; }
            if s.taken >= WINDOW / 2 && !s.ended { grant(out, stream, s.taken); s.taken = 0; }
        } else if kind == HEADERS {
            let part, good = inside(sent, flags, true);
            if !good || stream != s.stream || s.ended { return -1; }
            var coded: u8[>..] = [];
            coded.append(part);
            // Nothing else may come before the rest of the fields.
            var whole = flags & WHOLE != 0;
            while !whole {
                if next - at > 2 * MAX_BLOCK { return -1; }
                if next + 9 > data.len { return at; }
                let m = length24(data, next);
                if data[next + 3] != MORE_HEADERS || (word(data, next + 5) & MAX_WINDOW) != stream || m > MAX_FRAME { return -1; }
                if next + 9 + m > data.len { return at; }
                coded.append(data[next + 9..next + 9 + m]);
                whole = data[next + 4] & WHOLE != 0;
                next += 9 + m;
            }
            var lines: u8[>..] = [];
            let last = flags & LAST != 0;
            let status = read_fields(s, coded[..], s.headed, lines);
            if status < 0 || (!last && s.headed) || (last && status > 0 && status < 200) { return -1; }
            if !s.headed {
                text.append(str("HTTP/2 ", status, "\r\n", lines[..], "\r\n"));
                s.headed = status >= 200;
            }
            s.ended = last;
        } else if !control(s, kind, flags, stream, sent, out) { return -1; }
        at = next;
    }
    return at;
}
