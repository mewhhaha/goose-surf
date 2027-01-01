// TLS 1.3 (RFC 8446) for the HTTPS fixtures of a test. There is one way to do
// everything: X25519, TLS_AES_128_GCM_SHA256, and a certificate for RSA or P-256
// signed directly by the one authority that KS_FIXTURE_CA names. No older
// version, no resumption, and no way to go on when a certificate is wrong.
namespace ks_tls;

import std;
import os;
import binary;
import base64;
import ks_sha;
import ks_asym_crypto;

const MAX_PLAIN: i64 = 16384;
// The longest name that RFC 1035 allows, without its last dot.
const MAX_NAME: i64 = 253;

// Why a connection ended. ks_http1 tells them apart for the page's errors.
const BROKEN: i64 = -1;
const UNTRUSTED: i64 = -2;
const MISNAMED: i64 = -3;
const EXPIRED: i64 = -4;
const EARLY: i64 = -5;

// ------------------------------------------------------------ Certificates

// Places in the certificate that a Cert describes.
struct Part { start: i64 = 0, end: i64 = 0 }
struct Cert {
    body: Part = Part {}, issuer: Part = Part {}, subject: Part = Part {},
    key: Part = Part {}, signature: Part = Part {}, names: Part = Part {},
    rsa: bool = false, from: i64 = 0, until: i64 = 0,
    seen: u64 = 0, authority: bool = false, usage: u8 = 0, serves: bool = false,
}

var ca: u8[>..] = [];
var ca_cert: Cert = Cert {};
var ca_key: ks_asym_crypto::Key = ks_asym_crypto::Key {};

// Like take of ks_asym_crypto, a wrong element leaves pos at -1.
fn part(src: const u8[:], pos: i64&, tag: u8) -> Part {
    let n = ks_asym_crypto::take(src, pos, tag).len;
    return Part { pos - n, pos };
}

// Seconds since 1970 of a UTCTime or GeneralizedTime, or -1. RFC 5280 only
// allows whole seconds in UTC, and two digits for the years up to 2049.
fn moment(src: const u8[:], pos: i64&) -> i64 {
    if pos < 0 || pos >= src.len { pos = -1; return -1; }
    let long = src[pos] == 24;
    let text = ks_asym_crypto::take(src, pos, if long { 24 } else { 23 });
    let digits = if long { 14 } else { 12 };
    if text.len != digits + 1 || text[digits] != 'Z' { return -1; }
    var v: i64[7] = [0; 7];
    for i in digits / 2 {
        let a = text[2*i]; let b = text[2*i + 1];
        if !ascii::is_digit(a) || !ascii::is_digit(b) { return -1; }
        v[i + 7 - digits/2] = (a - '0') * 10 + (b - '0');
    }
    var year = v[0] * 100 + v[1];
    if !long { year = v[1] + (if v[1] < 50 { 2000 } else { 1900 }); }
    let month = v[2]; let day = v[3];
    if month < 1 || month > 12 || day < 1 || day > 31 || v[4] > 23 || v[5] > 59 || v[6] > 59 { return -1; }
    // Days before a date when the year starts in March.
    let y = if month < 3 { year - 1 } else { year };
    let m = (month + 9) % 12;
    let days = 365*y + y/4 - y/100 + y/400 + (153*m + 2)/5 + day - 1 - 719468;
    return max(0, ((days*24 + v[4])*60 + v[5])*60 + v[6]);
}

const SHA256_RSA: u8[13] = [6,9,42,134,72,134,247,13,1,1,11,5,0];
const SHA256_ECDSA: u8[10] = [6,8,42,134,72,206,61,4,3,2];
const SERVER_AUTH: u8[8] = [43,6,1,5,5,7,3,1];

const KEY_USAGE: u8 = 15;
const NAMES: u8 = 17;
const CONSTRAINTS: u8 = 19;
const PURPOSES: u8 = 37;
fn has(c: const Cert&, id: u8) -> bool { return (c.seen >> id) & 1 != 0; }

fn extension(der: const u8[:], item: Part, c: Cert&) -> bool {
    let inside = der[..item.end];
    var at = item.start;
    let id = ks_asym_crypto::take(inside, at, 6);
    var critical = false;
    if at >= 0 && at < item.end && inside[at] == 1 {
        let flag = ks_asym_crypto::take(inside, at, 1);
        if flag.len != 1 || flag[0] != 255 { return false; }
        critical = true;
    }
    let value = part(inside, at, 4);
    if at != item.end { return false; }
    // 2.5.29 is where RFC 5280 keeps its own.
    if id.len != 3 || id[0] != 85 || id[1] != 29 || id[2] >= 64 { return !critical; }
    if has(c, id[2]) { return false; }
    let one: u64 = 1;
    c.seen |= one << id[2];
    let data = der[value.start..value.end];
    if id[2] == KEY_USAGE {
        let bits = ks_asym_crypto::single(data, 3);
        if bits.len < 2 { return false; }
        c.usage = bits[1];
        return true;
    }
    if id[2] != NAMES && id[2] != CONSTRAINTS && id[2] != PURPOSES { return !critical; }
    at = value.start;
    let list = part(der[..value.end], at, 48);
    if at != value.end { return false; }
    if id[2] == NAMES { c.names = list; return true; }
    if id[2] == CONSTRAINTS {
        let yes: u8[3] = [1,1,255];
        c.authority = starts_with(der[list.start..list.end], yes[..]);
        return true;
    }
    at = list.start;
    while at < list.end {
        let purpose = ks_asym_crypto::take(der[..list.end], at, 6);
        if at < 0 { return false; }
        if purpose == SERVER_AUTH[..] { c.serves = true; }
    }
    return true;
}

fn read_cert(der: const u8[:], c: Cert&) -> bool {
    var at = 0;
    let all = part(der, at, 48);
    if at != der.len { return false; }
    at = all.start;
    let body = part(der, at, 48);
    if at < 0 { return false; }
    c.body = Part { all.start, at };
    let algorithm = ks_asym_crypto::take(der, at, 48);
    c.signature = part(der, at, 3);
    if at != all.end || c.signature.end - c.signature.start < 2 || der[c.signature.start] != 0 { return false; }
    c.signature.start += 1;
    c.rsa = algorithm == SHA256_RSA[..];
    if !c.rsa && algorithm != SHA256_ECDSA[..] { return false; }

    let inside = der[..body.end];
    at = body.start;
    let v3: u8[3] = [2,1,2];
    if ks_asym_crypto::take(inside, at, 160) != v3[..] { return false; }
    let _ = ks_asym_crypto::take(inside, at, 2);
    if ks_asym_crypto::take(inside, at, 48) != algorithm { return false; }
    c.issuer = part(inside, at, 48);
    let dates = part(inside, at, 48);
    c.subject = part(inside, at, 48);
    let key = at;
    let _ = part(inside, at, 48);
    if at < 0 { return false; }
    c.key = Part { key, at };
    let more = part(inside, at, 163);
    if at != body.end { return false; }

    at = dates.start;
    c.from = moment(der[..dates.end], at);
    c.until = moment(der[..dates.end], at);
    if at != dates.end || c.from < 0 || c.until < c.from { return false; }

    at = more.start;
    let list = part(der[..more.end], at, 48);
    if at != more.end { return false; }
    at = list.start;
    while at < list.end {
        let item = part(der[..list.end], at, 48);
        if at < 0 || !extension(der, item, c) { return false; }
    }
    return true;
}

fn read_key(spki: const u8[:], k: ks_asym_crypto::Key&) -> bool {
    if !ks_asym_crypto::read_der(spki, false, k) { return false; }
    if k.id == 256 { return true; }
    let bits = ks_asym_crypto::bits(k.rsa.parts[0]);
    return k.id == ks_asym_crypto::RSA && ks_asym_crypto::rsa_valid(k.rsa, false) && bits >= 2048 && bits <= 4096;
}

// RSA signs a certificate with PKCS #1 padding and a handshake with PSS.
fn signed(k: const ks_asym_crypto::Key&, rsa: bool, probabilistic: bool, data: const u8[:], signature: const u8[:]) -> bool {
    var raw: u8[>..] = [];
    if (k.id == ks_asym_crypto::RSA) != rsa { return false; }
    if rsa {
        var sum: u8[32] = [0; 32];
        ks_sha::sha256(data, sum);
        raw.append(signature);
        if !probabilistic { return ks_asym_crypto::rsa_signature(k.rsa, null, 256, sum[..], true, raw); }
        let width = ks_asym_crypto::bits(k.rsa.parts[0]);
        return raw.len == (width + 7) / 8 && ks_asym_crypto::rsa_apply(k.rsa, raw[..], false) &&
            ks_asym_crypto::pss(256, sum[..], 32, width - 1, raw[..], true);
    }
    // Two integers in DER, which ks_asym_crypto takes as 32 bytes each.
    let pair = ks_asym_crypto::single(signature, 48);
    var at = 0;
    for _ in 2 {
        var v = ks_asym_crypto::take(pair, at, 2);
        if v.len == 0 || v[0] >= 128 { return false; }
        if v[0] == 0 { v = v[1..]; }
        if v.len > 32 { return false; }
        raw.resize(raw.len + 32 - v.len, 0);
        raw.append(v);
    }
    return at == pair.len && ks_asym_crypto::signature(k, null, 256, data, true, raw);
}

fn trusted() -> bool { return ca.len > 0; }

// Takes the certificate in a PEM file as the only authority. Anything else than
// exactly one that can sign others is refused.
fn trust(pem: const u8[:]) -> bool {
    let before, rest, begins = split_once(pem, "-----BEGIN CERTIFICATE-----");
    let text, after, ends = split_once(rest, "-----END CERTIFICATE-----");
    if !begins || !ends || find(before, "-----BEGIN") >= 0 || find(after, "-----BEGIN") >= 0 { return false; }
    var packed: u8[>..] = [];
    for ch in text { if !is_space(ch) { packed.push(ch); } }
    var c = Cert {};
    ca.clear();
    if !base64::decode(ca, packed[..]) || !read_cert(ca[..], c) ||
       !c.authority || (has(c, KEY_USAGE) && c.usage & 4 == 0) ||
       !read_key(ca[c.key.start..c.key.end], ca_key) {
        ca.clear();
        return false;
    }
    ca_cert = c;
    return true;
}

// Names are compared as they are: no wildcards, and never the common name.
fn named(der: const u8[:], c: const Cert&, name: const u8[:], address: bool) -> bool {
    var at = c.names.start;
    while at < c.names.end {
        let tag = der[at];
        let value = ks_asym_crypto::take(der[..c.names.end], at, tag);
        if at < 0 { return false; }
        if address {
            if tag == 135 && value == name { return true; }
        } else if tag == 130 {
            var lower: u8[>..] = [];
            lower.append(value);
            to_lower(lower[..]);
            if lower[..] == name { return true; }
        }
    }
    return false;
}

fn vet(der: const u8[:], c: Cert&, name: const u8[:], address: bool, now: i64) -> i64 {
    if !read_cert(der, c) { return UNTRUSTED; }
    if c.authority || der[c.issuer.start..c.issuer.end] != ca[ca_cert.subject.start..ca_cert.subject.end] ||
       !signed(ca_key, c.rsa, false, der[c.body.start..c.body.end], der[c.signature.start..c.signature.end]) ||
       (has(c, KEY_USAGE) && c.usage & 128 == 0) || (has(c, PURPOSES) && !c.serves) { return UNTRUSTED; }
    if now < max(c.from, ca_cert.from) { return EARLY; }
    if now > min(c.until, ca_cert.until) { return EXPIRED; }
    if !named(der, c, name, address) { return MISNAMED; }
    return 0;
}

// ------------------------------------------------------------ Keys

// The hash over all handshake messages so far.
struct Log { hash: ks_sha::Hash = ks_sha::initial(256), rest: u8[64] = [0; 64], n: i64 = 0, whole: i64 = 0 }
fn note(l: Log&, data: const u8[:]) {
    var at = 0;
    while at < data.len {
        let n = min(64 - l.n, data.len - at);
        l.rest[l.n..l.n + n].copy_from(data[at..at + n]);
        l.n += n;
        at += n;
        if l.n == 64 {
            ks_sha::compress(l.hash, l.rest[..]);
            l.whole += 64;
            l.n = 0;
        }
    }
}
fn sum_of(l: const Log&, out: u8[32]&) { ks_sha::finish(l.hash, l.whole, l.rest[..l.n], out[..]); }

fn mac(key: const u8[:], data: const u8[:], out: u8[:]) {
    var k = ks_sha::keyed(256, key);
    ks_sha::hmac(k, data, out);
}
// HKDF-Expand-Label. Nothing here is longer than one block of the hash.
fn expand(secret: const u8[:], label: const u8[:], context: const u8[:], out: u8[:]) {
    var info: u8[>..] = [];
    binary::write_u16be(info, out.len as! u16);
    info.push((6 + label.len) as! u8);
    info.append("tls13 ");
    info.append(label);
    info.push(context.len as! u8);
    info.append(context);
    info.push(1);
    var sum: u8[32] = [0; 32];
    mac(secret, info[..], sum[..]);
    out.copy_from(sum[..out.len]);
}

// One direction of a connection.
struct Keys { secret: u8[32] = [0; 32], aes: ks_sha::Aes = ks_sha::Aes { rounds: 10, .. }, iv: u8[12] = [0; 12], count: u64 = 0 }
fn use_secret(k: Keys&) {
    var key: u8[16] = [0; 16];
    expand(k.secret[..], "key", "", key[..]);
    expand(k.secret[..], "iv", "", k.iv[..]);
    k.aes = ks_sha::schedule(key[..]);
    k.count = 0;
}
fn renew(k: Keys&) {
    var next: u8[32] = [0; 32];
    expand(k.secret[..], "traffic upd", "", next[..]);
    k.secret = next;
    use_secret(k);
}
fn protect(k: Keys&, head: const u8[:], decrypt: bool, data: u8[>..]&) -> bool {
    var nonce = k.iv;
    for i in 8 { nonce[4 + i] ^= (k.count >> (56 - 8*i)) as! u8; }
    k.count += 1;
    return ks_sha::gcm(k.aes, nonce[..], head, 16, decrypt, data);
}

// ------------------------------------------------------------ Connections

const HELLO: i64 = 0;
const EXTRAS: i64 = 1;
const CERTIFICATE: i64 = 2;
const PROOF: i64 = 3;
const FINISHED: i64 = 4;
const READY: i64 = 5;

struct Session {
    used: bool = false, step: i64 = HELLO, closed: bool = false, owes_update: bool = false,
    name: u8[MAX_NAME] = [0; MAX_NAME], name_len: i64 = 0, address: bool = false,
    choice: bool = false, http2: bool = false,
    own: u8[32] = [0; 32], master: u8[32] = [0; 32],
    receiving: Keys = Keys {}, sending: Keys = Keys {}, log: Log = Log {},
    key: u8[600] = [0; 600], key_len: i64 = 0,
    // A handshake message can take several records.
    hand: u8[16384] = [0; 16384], have: i64 = 0,
}
var sessions: Session[>..] = [];
var record: u8[>..] = [];

const CHANGE_CIPHER: u8 = 20;
const ALERT: u8 = 21;
const HANDSHAKE: u8 = 22;
const DATA: u8 = 23;

fn seal_record(k: Keys&, kind: u8, data: const u8[:], out: u8[>..]&) {
    record.clear();
    record.append(data);
    record.push(kind);
    var head: u8[5] = [DATA, 3, 3, 0, 0];
    head[3] = ((record.len + 16) >> 8) as! u8;
    head[4] = (record.len + 16) as! u8;
    let _ = protect(k, head[..], false, record);
    out.append(head[..]);
    out.append(record[..]);
}
fn sealed_size(n: i64) -> i64 { return n + 22 * ((n + MAX_PLAIN - 1) / MAX_PLAIN) + 27; }
fn seal(i: i64, data: const u8[:], out: u8[>..]&) {
    if sessions[i].owes_update {
        let update: u8[5] = [24,0,0,1,0];
        seal_record(sessions[i].sending, HANDSHAKE, update[..], out);
        renew(sessions[i].sending);
        sessions[i].owes_update = false;
    }
    var at = 0;
    while at < data.len {
        let n = min(MAX_PLAIN, data.len - at);
        seal_record(sessions[i].sending, DATA, data[at..at + n], out);
        at += n;
    }
}
// What the other end hears last: that all is said, or what was wrong.
fn farewell(i: i64, error: i64, out: u8[>..]&) {
    var alert: u8[2] = [1, 0];
    if error != 0 {
        alert = [2, 40];
        if error == UNTRUSTED { alert[1] = 48; }
        if error == MISNAMED || error == EARLY { alert[1] = 42; }
        if error == EXPIRED { alert[1] = 45; }
    }
    if sessions[i].step == HELLO {
        if error == 0 { return; }
        out.push(ALERT); out.push(3); out.push(3); out.push(0); out.push(2);
        out.append(alert[..]);
    } else { seal_record(sessions[i].sending, ALERT, alert[..], out); }
}

fn offer(out: u8[>..]&, id: u16, data: const u8[:]) {
    binary::write_u16be(out, id);
    binary::write_u16be(out, data.len as! u16);
    out.append(data);
}
fn client_hello(s: Session&, out: u8[>..]&) -> bool {
    var random: u8[32] = [0; 32];
    var public: u8[32] = [0; 32];
    if !ks_sha::random_bytes(random[..]) || !ks_sha::random_bytes(s.own[..]) ||
       !ks_asym_crypto::okp_public(ks_asym_crypto::X25519, s.own[..], public[..]) { return false; }
    var extras: u8[>..] = [];
    if !s.address {
        var name: u8[>..] = [];
        binary::write_u16be(name, (s.name_len + 3) as! u16);
        name.push(0);
        binary::write_u16be(name, s.name_len as! u16);
        name.append(s.name[..s.name_len]);
        offer(extras, 0, name[..]);
    }
    let versions: u8[3] = [2, 3, 4];
    let groups: u8[4] = [0, 2, 0, 29];
    // For handshakes ECDSA and PSS, and PKCS #1 for certificates only.
    let signatures: u8[8] = [0, 6, 4, 3, 8, 4, 4, 1];
    offer(extras, 43, versions[..]);
    offer(extras, 10, groups[..]);
    offer(extras, 13, signatures[..]);
    var share: u8[>..] = [];
    let start: u8[6] = [0, 36, 0, 29, 0, 32];
    share.append(start[..]);
    share.append(public[..]);
    offer(extras, 51, share[..]);
    if s.choice { offer(extras, 16, "\0\x0c\x02h2\x08http/1.1"); }

    var hello: u8[>..] = [];
    let version: u8[2] = [3, 3];
    hello.append(version[..]);
    hello.append(random[..]);
    // No old session, one cipher and no compression.
    let choices: u8[7] = [0, 0, 2, 19, 1, 1, 0];
    hello.append(choices[..]);
    binary::write_u16be(hello, extras.len as! u16);
    hello.append(extras[..]);

    var message: u8[>..] = [];
    message.push(1); message.push(0);
    binary::write_u16be(message, hello.len as! u16);
    message.append(hello[..]);
    note(s.log, message[..]);
    out.push(HANDSHAKE); out.append(version[..]);
    binary::write_u16be(out, message.len as! u16);
    out.append(message[..]);
    return true;
}

// Starts a connection to a host with this name or address, or returns -1. With
// `choice` the server may pick HTTP/2.
fn start(name: const u8[:], address: bool, choice: bool, out: u8[>..]&) -> i64 {
    if name.len == 0 || name.len > MAX_NAME { return -1; }
    var i = 0;
    while i < sessions.len && sessions[i].used { i += 1; }
    if i == sessions.len { sessions.push(Session {}); }
    sessions[i].used = true;
    sessions[i].address = address;
    sessions[i].choice = choice;
    sessions[i].name_len = name.len;
    sessions[i].name[..name.len].copy_from(name);
    if client_hello(sessions[i], out) { return i; }
    stop(i);
    return -1;
}
// Nothing of the keys stays behind.
fn stop(i: i64) { sessions[i] = Session {}; }
fn ready(i: i64) -> bool { return sessions[i].step == READY; }
fn picked_http2(i: i64) -> bool { return sessions[i].http2; }
fn closed(i: i64) -> bool { return sessions[i].closed; }

// The extensions of a message: a list with its length before it. Calls back
// with each, and tells whether all of it was well-formed.
fn each_extension<F>(data: const u8[:]) -> bool {
    if data.len < 2 || (binary::u16be(data, 0) as i64) != data.len - 2 { return false; }
    var at = 2;
    while at < data.len {
        if at + 4 > data.len { return false; }
        let n: i64 = binary::u16be(data, at + 2);
        if at + 4 + n > data.len { return false; }
        if !F(binary::u16be(data, at), data[at + 4..at + 4 + n]) { return false; }
        at += 4 + n;
    }
    return true;
}

fn next_secret(s: const Session&, secret: const u8[:], label: const u8[:], out: u8[32]&) {
    var sum: u8[32] = [0; 32];
    sum_of(s.log, sum);
    expand(secret, label, sum[..], out[..]);
}
// The secret from which the next stage starts, mixed with what is new by then.
fn advance(secret: u8[32]&, fresh: const u8[:]) {
    var nothing: u8[32] = [0; 32];
    var salt: u8[32] = [0; 32];
    ks_sha::sha256("", nothing);
    expand(secret[..], "derived", nothing[..], salt[..]);
    mac(salt[..], fresh, secret[..]);
}

fn server_hello(s: Session&, message: const u8[:]) -> i64 {
    // Version, random, no session to echo, our cipher and no compression. A
    // request for another hello has a random of its own, and no usable key.
    if message.len < 44 || message[4] != 3 || message[5] != 3 || message[38] != 0 ||
       message[39] != 19 || message[40] != 1 || message[41] != 0 { return BROKEN; }
    var versions = 0;
    var shares = 0;
    var peer: u8[32] = [0; 32];
    let whole = each_extension(message[42..]) { id, data =>
        if id == 43 && data.len == 2 && binary::u16be(data, 0) == 0x304 {
            versions += 1;
            true
        } else if id == 51 && data.len == 36 && data[0] == 0 && data[1] == 29 && data[2] == 0 && data[3] == 32 {
            shares += 1;
            peer[..].copy_from(data[4..]);
            true
        } else { false }
    };
    if !whole || versions != 1 || shares != 1 { return BROKEN; }
    var shared: u8[32] = [0; 32];
    if !ks_asym_crypto::x25519(s.own[..], ks_asym_crypto::decode<ks_asym_crypto::Short>(peer[..], true), shared[..]) { return BROKEN; }
    s.own[..].fill(0);
    note(s.log, message);
    let zero: u8[32] = [0; 32];
    var secret: u8[32] = [0; 32];
    mac(zero[..], zero[..], secret[..]);
    advance(secret, shared[..]);
    next_secret(s, secret[..], "c hs traffic", s.sending.secret);
    next_secret(s, secret[..], "s hs traffic", s.receiving.secret);
    use_secret(s.sending);
    use_secret(s.receiving);
    advance(secret, zero[..]);
    s.master = secret;
    s.step = EXTRAS;
    return 0;
}

fn length24(data: const u8[:], at: i64) -> i64 {
    return ((data[at] as i64) << 16) | ((data[at + 1] as i64) << 8) | data[at + 2];
}

fn certificate(s: Session&, data: const u8[:]) -> i64 {
    // No context, then a list with the server's own certificate first.
    if data.len < 9 || data[0] != 0 || length24(data, 1) != data.len - 4 { return BROKEN; }
    let n = length24(data, 4);
    if n == 0 || 7 + n + 2 > data.len { return BROKEN; }
    let der = data[7..7 + n];
    var c = Cert {};
    let error = vet(der, c, s.name[..s.name_len], s.address, time_ns() / 1000000000);
    if error != 0 { return error; }
    let key = der[c.key.start..c.key.end];
    if key.len > s.key.len { return UNTRUSTED; }
    s.key_len = key.len;
    s.key[..key.len].copy_from(key);
    return 0;
}

fn proof(s: const Session&, data: const u8[:]) -> bool {
    if data.len < 4 || (binary::u16be(data, 2) as i64) != data.len - 4 { return false; }
    var k = ks_asym_crypto::Key {};
    if !read_key(s.key[..s.key_len], k) { return false; }
    let rsa = k.id == ks_asym_crypto::RSA;
    if binary::u16be(data, 0) != (if rsa { 0x804 } else { 0x403 }) { return false; }
    var text: u8[>..] = [];
    text.resize(64, 32);
    text.append("TLS 1.3, server CertificateVerify");
    text.push(0);
    var sum: u8[32] = [0; 32];
    sum_of(s.log, sum);
    text.append(sum[..]);
    return signed(k, rsa, true, text[..], data[4..]);
}

fn finished(s: const Session&, secret: const u8[:], out: u8[32]&) {
    var key: u8[32] = [0; 32];
    expand(secret, "finished", "", key[..]);
    var sum: u8[32] = [0; 32];
    sum_of(s.log, sum);
    mac(key[..], sum[..], out[..]);
}

fn finish(s: Session&, message: const u8[:], out: u8[>..]&) -> i64 {
    var expected: u8[32] = [0; 32];
    finished(s, s.receiving.secret[..], expected);
    if !ks_sha::equal_tag(expected[..], message[4..]) { return BROKEN; }
    note(s.log, message);
    var ours: u8[36] = [0; 36];
    ours[0] = 20;
    ours[3] = 32;
    var tag: u8[32] = [0; 32];
    finished(s, s.sending.secret[..], tag);
    ours[4..].copy_from(tag[..]);
    seal_record(s.sending, HANDSHAKE, ours[..], out);
    next_secret(s, s.master[..], "c ap traffic", s.sending.secret);
    next_secret(s, s.master[..], "s ap traffic", s.receiving.secret);
    use_secret(s.sending);
    use_secret(s.receiving);
    s.master[..].fill(0);
    s.step = READY;
    return 0;
}

// One handshake message. `last` tells that its record ends with it, which has
// to be so where the keys change.
fn message(s: Session&, text: const u8[:], last: bool, out: u8[>..]&) -> i64 {
    let kind = text[0];
    let data = text[4..];
    if s.step == HELLO {
        if kind != 2 || !last { return BROKEN; }
        return server_hello(s, text);
    }
    if s.step == READY {
        // Tickets for a later connection, which has no use for them.
        if kind == 4 { return 0; }
        if kind != 24 || !last || data.len != 1 || data[0] > 1 { return BROKEN; }
        renew(s.receiving);
        if data[0] == 1 { s.owes_update = true; }
        return 0;
    }
    if s.step == FINISHED {
        if kind != 20 || !last { return BROKEN; }
        return finish(s, text, out);
    }
    if s.step == EXTRAS {
        // The server may answer the name, list its groups and pick a protocol, when
        // it had a choice. Nothing else was offered.
        let known = each_extension(data) { id, value =>
            if id == 16 && s.choice {
                s.choice = false;
                s.http2 = value == "\0\x03\x02h2";
                s.http2 || value == "\0\x09\x08http/1.1"
            } else { (id == 0 && value.len == 0) || id == 10 }
        };
        if kind != 8 || !known { return BROKEN; }
        s.step = CERTIFICATE;
    } else if s.step == CERTIFICATE {
        if kind != 11 { return BROKEN; }
        let error = certificate(s, data);
        if error != 0 { return error; }
        s.step = PROOF;
    } else {
        if kind != 15 || !proof(s, data) { return BROKEN; }
        s.step = FINISHED;
    }
    note(s.log, text);
    return 0;
}

fn handshake(s: Session&, data: const u8[:], out: u8[>..]&) -> i64 {
    if data.len == 0 || s.have + data.len > s.hand.len { return BROKEN; }
    s.hand[s.have..s.have + data.len].copy_from(data);
    s.have += data.len;
    var at = 0;
    while s.have - at >= 4 {
        let n = 4 + length24(s.hand[..], at + 1);
        if n > s.hand.len { return BROKEN; }
        if s.have - at < n { break; }
        let error = message(s, s.hand[at..at + n], at + n == s.have, out);
        if error != 0 { return error; }
        at += n;
    }
    s.have -= at;
    s.hand[..s.have].move_from(s.hand[at..at + s.have]);
    return 0;
}

// Reads the complete records at the front of `data` and returns how many bytes
// they take, or why the connection must end. Page data goes to `plain`, and an
// answer that belongs to the handshake to `out`.
fn receive(i: i64, data: const u8[:], plain: u8[>..]&, out: u8[>..]&) -> i64 {
    let s .= sessions[i];
    var at = 0;
    while !s.closed && at + 5 <= data.len {
        let head = data[at..at + 5];
        let n: i64 = binary::u16be(head, 3);
        if head[1] != 3 || n > MAX_PLAIN + 256 { return BROKEN; }
        if at + 5 + n > data.len { break; }
        let sent = data[at + 5..at + 5 + n];
        at += 5 + n;
        // Middleboxes like to see this one. It means nothing.
        if head[0] == CHANGE_CIPHER && s.step != READY && n == 1 && sent[0] == 1 { continue; }
        if s.step == HELLO {
            if head[0] != HANDSHAKE || n > MAX_PLAIN { return BROKEN; }
            let error = handshake(s, sent, out);
            if error != 0 { return error; }
            continue;
        }
        if head[0] != DATA { return BROKEN; }
        record.clear();
        record.append(sent);
        if !protect(s.receiving, head, true, record) { return BROKEN; }
        // The kind comes last, before any padding of zeros.
        var end = record.len;
        while end > 0 && record[end-1] == 0 { end -= 1; }
        if end == 0 || end > MAX_PLAIN + 1 { return BROKEN; }
        let kind = record[end-1];
        end -= 1;
        if kind == HANDSHAKE {
            var part: u8[>..] = [];
            part.append(record[..end]);
            let error = handshake(s, part[..], out);
            if error != 0 { return error; }
        } else if s.have != 0 { return BROKEN; }
        else if kind == DATA && s.step == READY { plain.append(record[..end]); }
        else if kind == ALERT && end == 2 && record[1] == 0 && s.step == READY { s.closed = true; }
        else { return BROKEN; }
    }
    return at;
}
