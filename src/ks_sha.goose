namespace ks_sha;

import std;
import binary;
import base64;
import json;
import ks_json_parse;
import ks_linux;
import ks_asym_crypto;

fn b64_encode(src: const u8[:], out: u8[>..]&) { base64::encode(out, src); }
fn b64_decode(src: const u8[:], out: u8[>..]&) -> bool { return base64::decode(out, src); }

fn put64(dst: u8[:], at: i64, v: u64) {
    for i in 8 { dst[at + i] = (v >> (56 - i * 8)) as! u8; }
}

fn width(bits: i64) -> i64 {
    if bits == 1 { return 20; }
    if bits == 256 || bits == 384 || bits == 512 { return bits / 8; }
    return 0;
}

// A chaining state at a block boundary. HMAC keeps the states after
// processing the two key pads, so PBKDF2 never hashes either pad twice.
struct Hash {
    bits: i64,
    block_size: i64,
    small: u32[8] = [0; 8],
    wide: u64[8] = [0; 8]
}

fn initial(bits: i64) -> Hash {
    var h = Hash { bits: bits, block_size: 64, .. };
    if bits == 1 {
        h.small = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0, 0, 0, 0];
    } else if bits == 256 {
        h.small = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                   0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    } else {
        h.block_size = 128;
        if bits == 384 {
            h.wide = [0xcbbb9d5dc1059ed8, 0x629a292a367cd507, 0x9159015a3070dd17, 0x152fecd8f70e5939,
                      0x67332667ffc00b31, 0x8eb44a8768581511, 0xdb0c2e0d64f98fa7, 0x47b5481dbefa4fa4];
        } else {
            h.wide = [0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
                      0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179];
        }
    }
    return h;
}

fn compress1(s: u32[8]&, chunk: const u8[:]) {
    var w: u32[80] = [0; 80];
    for i in 16 { w[i] = binary::u32be(chunk, i * 4); }
    for i in 16..80 { w[i] = rotl(w[i-3] ^ w[i-8] ^ w[i-14] ^ w[i-16], 1); }
    var a = s[0]; var b = s[1]; var c = s[2]; var d = s[3]; var e = s[4];
    for i in 80 {
        var t = rotl(a, 5) + e + w[i];
        if i < 20 { t += (d ^ (b & (c ^ d))) + 0x5a827999; }
        else if i < 40 { t += (b ^ c ^ d) + 0x6ed9eba1; }
        else if i < 60 { t += ((b & c) | ((b | c) & d)) + 0x8f1bbcdc; }
        else { t += (b ^ c ^ d) + 0xca62c1d6; }
        e = d; d = c; c = rotl(b, 30); b = a; a = t;
    }
    s[0] += a; s[1] += b; s[2] += c; s[3] += d; s[4] += e;
}

// SHA-256 uses the high halves of the first 64 SHA-512 round constants.
let K: u64[80] = [
    0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc,
    0x3956c25bf348b538, 0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118,
    0xd807aa98a3030242, 0x12835b0145706fbe, 0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2,
    0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235, 0xc19bf174cf692694,
    0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65,
    0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5,
    0x983e5152ee66dfab, 0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4,
    0xc6e00bf33da88fc2, 0xd5a79147930aa725, 0x06ca6351e003826f, 0x142929670a0e6e70,
    0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed, 0x53380d139d95b3df,
    0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
    0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30,
    0xd192e819d6ef5218, 0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8,
    0x19a4c116b8d2d0c8, 0x1e376c085141ab53, 0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8,
    0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373, 0x682e6ff3d6b2b8a3,
    0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec,
    0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b,
    0xca273eceea26619c, 0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178,
    0x06f067aa72176fba, 0x0a637dc5a2c898a6, 0x113f9804bef90dae, 0x1b710b35131c471b,
    0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc, 0x431d67c49c100d4c,
    0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817
];

fn compress2<T>(s: T[8]&, chunk: const u8[:], wide: bool) {
    var w: T[80] = [0; 80];
    var rounds = 64;
    if wide {
        rounds = 80;
        for i in 16 { w[i] = binary::u64be(chunk, i * 8) as! T; }
    } else {
        for i in 16 { w[i] = binary::u32be(chunk, i * 4) as! T; }
    }
    for i in 16..rounds {
        let x = w[i-15]; let y = w[i-2];
        var v = w[i-16] + w[i-7];
        if wide {
            v += (rotr(x, 1) ^ rotr(x, 8) ^ (x >> 7)) + (rotr(y, 19) ^ rotr(y, 61) ^ (y >> 6));
        } else {
            v += (rotr(x, 7) ^ rotr(x, 18) ^ (x >> 3)) + (rotr(y, 17) ^ rotr(y, 19) ^ (y >> 10));
        }
        w[i] = v;
    }
    var a = s[0]; var b = s[1]; var c = s[2]; var d = s[3];
    var e = s[4]; var f = s[5]; var g = s[6]; var h = s[7];
    for i in rounds {
        var t1 = h + (g ^ (e & (f ^ g))) + w[i];
        var t2 = (a & b) | ((a | b) & c);
        if wide {
            t1 += (rotr(e, 14) ^ rotr(e, 18) ^ rotr(e, 41)) + (K[i] as! T);
            t2 += rotr(a, 28) ^ rotr(a, 34) ^ rotr(a, 39);
        } else {
            t1 += (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((K[i] >> 32) as! T);
            t2 += rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        }
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    s[0] += a; s[1] += b; s[2] += c; s[3] += d;
    s[4] += e; s[5] += f; s[6] += g; s[7] += h;
}

fn compress(h: Hash&, chunk: const u8[:]) {
    if h.bits == 1 { compress1(h.small, chunk); }
    else if h.bits == 256 { compress2(h.small, chunk, false); }
    else { compress2(h.wide, chunk, true); }
}

fn finish(state: Hash, prefix: i64, data: const u8[:], out: u8[:]) {
    var h = state;
    let size = h.block_size;
    var at = 0;
    while at + size <= data.len {
        compress(h, data[at..at + size]);
        at += size;
    }
    var tail: u8[256] = [0; 256];
    let left = data.len - at;
    tail[..left].copy_from(data[at..]);
    tail[left] = 0x80;
    var end = size;
    if left >= size - size / 8 { end += size; }
    let bytes = (data.len + prefix) as! u64;
    if size == 128 { put64(tail[..], end - 16, bytes >> 61); }
    put64(tail[..], end - 8, bytes << 3);
    compress(h, tail[..size]);
    if end > size { compress(h, tail[size..end]); }
    let n = width(h.bits);
    if size == 128 {
        for i in n / 8 { put64(out, i * 8, h.wide[i]); }
    } else {
        for i in n { out[i] = (h.small[i / 4] >> (24 - (i % 4) * 8)) as! u8; }
    }
}

fn sha1(data: const u8[:], out: u8[20]&) { finish(initial(1), 0, data, out[..]); }
fn sha256(data: const u8[:], out: u8[32]&) { finish(initial(256), 0, data, out[..]); }
fn sha384(data: const u8[:], out: u8[48]&) { finish(initial(384), 0, data, out[..]); }
fn sha512(data: const u8[:], out: u8[64]&) { finish(initial(512), 0, data, out[..]); }

fn digest_b64(bits: i64, b64_in: const u8[:], out: u8[>..]&) -> bool {
    let n = width(bits);
    var raw: u8[>..] = [];
    if n == 0 || !b64_decode(b64_in, raw) { return false; }
    var digest: u8[64] = [0; 64];
    finish(initial(bits), 0, raw[..], digest[..]);
    b64_encode(digest[..n], out);
    return true;
}

struct Hmac { inner: Hash, outer: Hash, size: i64 }

fn keyed(bits: i64, key: const u8[:]) -> Hmac {
    var inner = initial(bits);
    var outer = inner;
    let size = inner.block_size;
    var padded: u8[128] = [0; 128];
    if key.len > size { finish(inner, 0, key, padded[..]); }
    else { padded[..key.len].copy_from(key); }
    for i in size { padded[i] ^= 0x36; }
    compress(inner, padded[..size]);
    for i in size { padded[i] ^= 0x36 ^ 0x5c; }
    compress(outer, padded[..size]);
    padded[..].fill(0);
    return Hmac { inner, outer, width(bits) };
}

fn hmac(k: Hmac&, data: const u8[:], out: u8[:]) {
    var tmp: u8[64] = [0; 64];
    finish(k.inner, k.inner.block_size, data, tmp[..]);
    finish(k.outer, k.outer.block_size, tmp[..k.size], out);
}

// Lengths are public. Compare all bytes before testing for a mismatch.
fn equal_tag(a: const u8[:], b: const u8[:]) -> bool {
    if a.len != b.len { return false; }
    var diff: u8 = 0;
    for i in a.len { diff |= a[i] ^ b[i]; }
    return diff == 0;
}

fn pbkdf2(bits: i64, key: const u8[:], salt: u8[>..]&, iterations: i64, bytes: i64, dst: u8[>..]&) -> bool {
    if iterations <= 0 || iterations > 2147483647 || bytes < 0 || bytes > 2147483647 { return false; }
    var k = keyed(bits, key);
    var u: u8[64] = [0; 64];
    var sum: u8[64] = [0; 64];
    let sn = salt.len;
    var index: u32 = 1;
    while dst.len < bytes {
        salt.resize(sn);
        binary::write_u32be(salt, index);
        hmac(k, salt[..], u[..]);
        sum = u;
        for _ in 1..iterations {
            hmac(k, u[..k.size], u[..]);
            for i in k.size { sum[i] ^= u[i]; }
        }
        dst.append(sum[..min(k.size, bytes - dst.len)]);
        index += 1;
    }
    return true;
}

fn hkdf(bits: i64, key: const u8[:], salt: const u8[:], info: const u8[:], bytes: i64, dst: u8[>..]&) -> bool {
    if bytes <= 0 || bytes > 255 * width(bits) { return false; }
    var extract = keyed(bits, salt);
    var t: u8[64] = [0; 64];
    hmac(extract, key, t[..]);
    var expand = keyed(bits, t[..extract.size]);
    var input: u8[>..] = [];
    var index: u8 = 1;
    while dst.len < bytes {
        input.resize(0);
        if index > 1 { input.append(t[..expand.size]); }
        input.append(info);
        input.push(index);
        hmac(expand, input[..], t[..]);
        dst.append(t[..min(expand.size, bytes - dst.len)]);
        index += 1;
    }
    return true;
}

fn field(obj: json::Node?, name: const u8[:], dst: u8[>..]&) -> bool {
    let node = json::member(obj, name);
    if !node { return true; }
    let text, ok = json::as_string(node);
    return ok && b64_decode(text, dst);
}

fn derive(obj: json::Node?, bits: i64, key: const u8[:], dst: u8[>..]&) -> bool {
    let bytes, ok = json::as_i64(json::member(obj, "bytes"));
    var salt: u8[>..] = [];
    if !ok || width(bits) == 0 || !field(obj, "salt", salt) { return false; }
    let rounds = json::member(obj, "iterations");
    if rounds {
        let iterations, valid = json::as_i64(rounds);
        return valid && pbkdf2(bits, key, salt, iterations, bytes, dst);
    }
    var info: u8[>..] = [];
    return field(obj, "info", info) && hkdf(bits, key, salt[..], info[..], bytes, dst);
}

fn random_bytes(dst: u8[:]) -> bool {
    var pos = 0;
    while pos < dst.len {
        let n = ks_linux::getrandom(dst[pos..]);
        if n <= 0 { return false; }
        pos += n;
    }
    return true;
}

fn generate(obj: json::Node?, dst: u8[>..]&) -> bool {
    let bytes, ok = json::as_i64(json::member(obj, "bytes"));
    if !ok || bytes <= 0 || bytes > 65536 { return false; }
    dst.resize(bytes, 0);
    return random_bytes(dst[..]);
}

// AES. Compute the S-box on eight bytes in parallel, with no lookup
// indexed by secret data. Each byte is a polynomial modulo 0x11b.
let LOW: u64 = 0x0101010101010101;

inline fn twice(x: u64) -> u64 {
    return ((x << 1) & 0xfefefefefefefefe) ^ (((x >> 7) & LOW) * 0x1b);
}

fn multiply(x: u64, y: u64) -> u64 {
    var a = x;
    var z: u64 = 0;
    for i in 8 {
        z ^= a & (((y >> i) & LOW) * 255);
        a = twice(a);
    }
    return z;
}

// Squaring is linear. The coefficients are the squares of the eight
// basis elements 1, x, ..., x^7 reduced modulo the AES polynomial.
inline fn square(x: u64) -> u64 {
    return (x & LOW) ^ (((x >> 1) & LOW) * 4) ^ (((x >> 2) & LOW) * 0x10)
        ^ (((x >> 3) & LOW) * 0x40) ^ (((x >> 4) & LOW) * 0x1b)
        ^ (((x >> 5) & LOW) * 0x6c) ^ (((x >> 6) & LOW) * 0xab) ^ (((x >> 7) & LOW) * 0x9a);
}

fn inverse(x: u64) -> u64 {
    let x2 = square(x);
    let x3 = multiply(x2, x);
    let x12 = square(square(x3));
    let x15 = multiply(x12, x3);
    let x240 = square(square(square(square(x15))));
    return multiply(multiply(x240, x12), x2);
}

inline fn rol_byte(x: u64, n: i64) -> u64 {
    let mask = LOW * ((1 as u64 << n) - 1);
    return ((x << n) & ~mask) | ((x >> (8 - n)) & mask);
}

fn substitute(x: u64, decrypt: bool) -> u64 {
    if decrypt { return inverse(rol_byte(x, 1) ^ rol_byte(x, 3) ^ rol_byte(x, 6) ^ (LOW * 5)); }
    let y = inverse(x);
    return y ^ rol_byte(y, 1) ^ rol_byte(y, 2) ^ rol_byte(y, 3) ^ rol_byte(y, 4) ^ (LOW * 0x63);
}

struct Aes { rounds: i64, words: u32[60] = [0; 60] }

fn schedule(key: const u8[:]) -> Aes {
    let n = key.len / 4;
    var aes = Aes { rounds: n + 6, .. };
    for i in n { aes.words[i] = binary::u32be(key, i * 4); }
    var rc: u64 = 1;
    for i in n..4 * (aes.rounds + 1) {
        var t = aes.words[i-1];
        if i % n == 0 {
            t = (substitute(rotl(t, 8), false) as! u32) ^ ((rc as! u32) << 24);
            rc = twice(rc);
        } else if n == 8 && i % n == 4 {
            t = substitute(t, false) as! u32;
        }
        aes.words[i] = aes.words[i-n] ^ t;
    }
    return aes;
}

fn mix_column(x: u32, decrypt: bool) -> u32 {
    var v = x;
    if decrypt { v ^= twice(twice(x ^ rotl(x, 16))) as! u32; }
    let r = rotl(v, 8);
    return (twice(v ^ r) as! u32) ^ r ^ rotl(v, 16) ^ rotl(v, 24);
}

// Each big-endian word holds one column. ShiftRows selects the four
// bytes from consecutive columns, in reverse order for decryption.
fn cipher(aes: Aes&, buf: u8[:], decrypt: bool) {
    var at = 0;
    var step = 4;
    var shift = 1;
    if decrypt { at = 4 * aes.rounds; step = -4; shift = 3; }
    var s: u32[4] = [0; 4];
    for i in 4 { s[i] = binary::u32be(buf, i * 4) ^ aes.words[at+i]; }
    for round in aes.rounds {
        at += step;
        var sub: u32[4] = [0; 4];
        for i in 2 {
            let pair = (s[2*i] as u64 << 32) | s[2*i+1];
            let y = substitute(pair, decrypt);
            sub[2*i] = (y >> 32) as! u32;
            sub[2*i+1] = y as! u32;
        }
        for i in 4 {
            var v = (sub[i] & 0xff000000) | (sub[(i+shift)%4] & 0xff0000)
                  | (sub[(i+2)%4] & 0xff00) | (sub[(i+4-shift)%4] & 255);
            if decrypt { v ^= aes.words[at+i]; }
            if round + 1 < aes.rounds { v = mix_column(v, decrypt); }
            if !decrypt { v ^= aes.words[at+i]; }
            s[i] = v;
        }
    }
    for i in 16 { buf[i] = (s[i/4] >> (24 - (i%4) * 8)) as! u8; }
}

// Only the low bits form the counter. Carry through a fixed number of
// bytes and preserve any nonce bits in the most significant counter byte.
fn increment(counter: u8[:], bits: i64) {
    var carry: u32 = 1;
    for i in (bits + 7) / 8 {
        let n = min(8, bits - 8*i);
        let mask: u32 = (1 << n) - 1;
        let old: u32 = counter[15-i];
        let next = (old & mask) + carry;
        counter[15-i] = ((old & ~mask) | (next & mask)) as! u8;
        carry = next >> n;
    }
}

fn gctr(aes: Aes&, counter: u8[:], bits: i64, buf: u8[:]) {
    var at = 0;
    while at < buf.len {
        var stream: u8[16] = [0; 16];
        stream[..].copy_from(counter);
        cipher(aes, stream[..], false);
        for i in min(16, buf.len - at) { buf[at+i] ^= stream[i]; }
        increment(counter, bits);
        at += 16;
    }
}

fn cbc(aes: Aes&, iv: u8[:], decrypt: bool, dst: u8[>..]&) -> bool {
    if iv.len != 16 { return false; }
    if decrypt {
        if dst.len == 0 || dst.len % 16 != 0 { return false; }
    } else {
        let count = 16 - dst.len % 16;
        dst.resize(dst.len + count, count as u8);
    }
    for i in dst.len / 16 {
        let part = dst[i*16..i*16 + 16];
        var saved: u8[16] = [0; 16];
        if decrypt {
            saved[..].copy_from(part);
            cipher(aes, part, true);
        }
        for j in 16 { part[j] ^= iv[j]; }
        if decrypt { iv.copy_from(saved[..]); }
        else { cipher(aes, part, false); iv.copy_from(part); }
    }
    if decrypt {
        // Check the whole final block, including every claimed padding byte.
        let count = dst[dst.len-1];
        var diff: u8 = 0;
        for i in 16 {
            let mask = ((i - count) >> 63) as! u8;
            diff |= (dst[dst.len-1-i] ^ count) & mask;
        }
        if diff != 0 || count == 0 || count > 16 { return false; }
        dst.resize(dst.len - count);
    }
    return true;
}

// A GHASH element is two big-endian words. The most significant bit
// represents 1, so multiplication by x shifts right and reduces by 0xe1.
struct Element { hi: u64, lo: u64 }

fn product(x: Element, h: Element) -> Element {
    var v = h;
    var z = Element { 0, 0 };
    let words: u64[2] = [x.hi, x.lo];
    for j in 2 {
        var bits = words[j];
        for _ in 64 {
            let mask = 0 - (bits >> 63);
            z.hi ^= v.hi & mask;
            z.lo ^= v.lo & mask;
            let reduce = 0 - (v.lo & 1);
            v.lo = (v.lo >> 1) | (v.hi << 63);
            v.hi = (v.hi >> 1) ^ (reduce & 0xe100000000000000);
            bits <<= 1;
        }
    }
    return z;
}

fn absorb(h: Element, start: Element, data: const u8[:]) -> Element {
    var y = start;
    var at = 0;
    while at + 16 <= data.len {
        y.hi ^= binary::u64be(data, at);
        y.lo ^= binary::u64be(data, at + 8);
        y = product(y, h);
        at += 16;
    }
    if at < data.len {
        var tail: u8[16] = [0; 16];
        tail[..data.len-at].copy_from(data[at..]);
        y.hi ^= binary::u64be(tail[..], 0);
        y.lo ^= binary::u64be(tail[..], 8);
        y = product(y, h);
    }
    return y;
}

fn ghash(h: Element, aad: const u8[:], data: const u8[:], dst: u8[:]) {
    let a = absorb(h, Element { 0, 0 }, aad);
    var y = absorb(h, a, data);
    y.hi ^= (aad.len as! u64) << 3;
    y.lo ^= (data.len as! u64) << 3;
    let z = product(y, h);
    put64(dst, 0, z.hi);
    put64(dst, 8, z.lo);
}

fn gcm(aes: Aes&, iv: const u8[:], aad: const u8[:], tag: i64, decrypt: bool, dst: u8[>..]&) -> bool {
    if iv.len == 0 || (tag != 4 && tag != 8 && (tag < 12 || tag > 16)) { return false; }
    if decrypt && dst.len < tag { return false; }
    var zero: u8[16] = [0; 16];
    cipher(aes, zero[..], false);
    let h = Element { binary::u64be(zero[..], 0), binary::u64be(zero[..], 8) };
    var j0: u8[16] = [0; 16];
    if iv.len == 12 {
        j0[..12].copy_from(iv);
        j0[15] = 1;
    } else { ghash(h, "", iv, j0[..]); }

    var counter = j0;
    increment(counter[..], 32);
    cipher(aes, j0[..], false);
    var n = dst.len;
    if decrypt { n -= tag; }
    else { gctr(aes, counter[..], 32, dst[..]); }
    var mac: u8[16] = [0; 16];
    ghash(h, aad, dst[..n], mac[..]);
    for i in tag { mac[i] ^= j0[i]; }
    if decrypt {
        // Authenticate the ciphertext before producing any plaintext.
        if !equal_tag(mac[..tag], dst[n..]) { return false; }
        dst.resize(n);
        gctr(aes, counter[..], 32, dst[..]);
    } else { dst.append(mac[..tag]); }
    return true;
}

// RFC 3394. The first 64 bits hold A, followed by the n key words.
// Unwrapping visits the same 6n steps in reverse and checks A at the end.
fn key_wrap(aes: Aes&, decrypt: bool, obj: json::Node?, dst: u8[>..]&) -> bool {
    let iv: u8[8] = [0xa6; 8];
    if !decrypt { dst.append(iv[..]); }
    if !field(obj, "input", dst) || dst.len < 24 || dst.len % 8 != 0 { return false; }
    let n = dst.len / 8 - 1;
    var pair: u8[16] = [0; 16];
    pair[..8].copy_from(dst[..8]);
    for i in 6*n {
        var t = i+1;
        if decrypt { t = 6*n-i; }
        let at = 8 * (1 + (t-1) % n);
        pair[8..].copy_from(dst[at..at+8]);
        if decrypt { put64(pair[..], 0, binary::u64be(pair[..], 0) ^ (t as! u64)); }
        cipher(aes, pair[..], decrypt);
        if !decrypt { put64(pair[..], 0, binary::u64be(pair[..], 0) ^ (t as! u64)); }
        dst[at..at+8].copy_from(pair[8..]);
    }
    if decrypt {
        if !equal_tag(pair[..8], iv[..]) { return false; }
        dst[..dst.len-8].move_from(dst[8..]);
        dst.resize(dst.len-8);
    } else { dst[..8].copy_from(pair[..8]); }
    return true;
}

fn aes_op(obj: json::Node?, key: const u8[:], decrypt: bool, bits: i64, dst: u8[>..]&) -> bool {
    if key.len != 16 && key.len != 24 && key.len != 32 { return false; }
    var aes = schedule(key);
    let mode_node = json::member(obj, "mode");
    let mode, _ = json::as_string(mode_node);
    if mode == "KW" { return key_wrap(aes, decrypt, obj, dst); }
    var iv: u8[>..] = [];
    if !field(obj, "iv", iv) || !field(obj, "input", dst) { return false; }
    if mode == "CBC" { return cbc(aes, iv[..], decrypt, dst); }
    if mode == "CTR" {
        if iv.len != 16 || bits < 1 || bits > 128 { return false; }
        if bits < 32 && (dst.len + 15) / 16 > (1 << bits) { return false; }
        gctr(aes, iv[..], bits, dst[..]);
        return true;
    }
    // native-crypto.js omits mode for GCM and passes tag length in bytes.
    if !mode_node || mode == "GCM" {
        let tag, ok = json::as_i64(json::member(obj, "tag"));
        var aad: u8[>..] = [];
        return ok && field(obj, "aad", aad) && gcm(aes, iv[..], aad[..], tag, decrypt, dst);
    }
    return false;
}

fn dispatch(obj: json::Node?, method: const u8[:], key: const u8[:], dst: u8[>..]&) -> bool {
    let bits, _ = json::as_i64(json::member(obj, "bits"));
    if method == "generateKey" { return generate(obj, dst); }
    if method == "deriveBits" || method == "deriveKey" { return derive(obj, bits, key, dst); }
    if method == "encrypt" || method == "decrypt" {
        return aes_op(obj, key, method == "decrypt", bits, dst);
    }
    if method == "sign" || method == "verify" {
        var input: u8[>..] = [];
        if key.len == 0 || width(bits) == 0 || !field(obj, "input", input) { return false; }
        var k = keyed(bits, key);
        dst.resize(k.size, 0);
        hmac(k, input[..], dst[..]);
        return true;
    }
    return false;
}

// Transport 26. Only commit a response after the whole operation succeeds.
// A leading '+' distinguishes a successful empty binary result from failure.
fn crypto_op(req_json: const u8[:], out: u8[>..]&) -> bool {
    if req_json.len >= 2147483647 { return false; }
    var doc: json::Node[>..] = [];
    var decoded: u8[>..] = [];
    let obj, parsed = ks_json_parse(req_json, doc, decoded);
    if !parsed { return false; }
    let method, ok = json::as_string(json::member(obj, "method"));
    if !ok { return false; }
    if method == "asymmetric" { return ks_asym_crypto::run(obj, out); }
    var key: u8[>..] = [];
    var dst: u8[>..] = [];
    var success = field(obj, "key", key) && dispatch(obj, method, key[..], dst);
    if success && method == "verify" {
        var sig: u8[>..] = [];
        success = field(obj, "sig", sig);
        if success {
            if equal_tag(sig[..], dst[..]) { out.append("yes"); }
            else { out.append("no"); }
        }
    } else if success {
        out.push('+');
        b64_encode(dst[..], out);
    }
    key[..].fill(0);
    dst[..].fill(0);
    return success;
}

// Slow operations run in separate processes so closing a page can stop even
// a multi-billion-round PBKDF2. Only the parent touches the event queue.
struct Job {
    id: i64,
    pid: i64,
    fd: i64,
}
var jobs: Job[>..] = [];

fn start_job(id: i64, data: const u8[:]) -> i64 {
    if jobs.len >= 16 { return -1; }
    var pipe: i32[2] = [0; 2];
    if ks_linux::pipe2(pipe) < 0 { return -1; }
    let parent = ks_linux::getpid();
    let pid = ks_linux::fork();
    if pid == 0 {
        if ks_linux::prctl(ks_linux::PR_SET_PDEATHSIG, ks_linux::SIGKILL) < 0 ||
            ks_linux::getppid() != parent { ks_linux::exit(1); }
        let _ = ks_linux::close_range(0, pipe[1]-1);
        let _ = ks_linux::close_range(pipe[1]+1, 0xffffffff);
        var out: u8[>..] = [];
        let _ = crypto_op(data, out);
        var size: u8[8] = [0; 8];
        put64(size[..], 0, out.len as u64);
        if ks_linux::write_all(pipe[1], size[..]) { let _ = ks_linux::write_all(pipe[1], out[..]); }
        ks_linux::exit(0);
    }
    let _ = ks_linux::close(pipe[1]);
    if pid < 0 || ks_linux::set_nonblocking(pipe[0]) < 0 {
        let _ = ks_linux::close(pipe[0]);
        if pid > 0 {
            let _ = ks_linux::kill(pid, ks_linux::SIGKILL);
            let _ = ks_linux::wait4_block(pid);
        }
        return -1;
    }
    jobs.push(Job { id:id, pid:pid, fd:pipe[0], .. });
    return 0;
}

fn finish_job(i: i64) {
    let _ = ks_linux::close(jobs[i].fd);
    let _ = ks_linux::wait4_block(jobs[i].pid);
    let _ = swap_remove(jobs, i);
}

fn cancel_job(id: i64) {
    for i in jobs.len {
        if jobs[i].id == id {
            let _ = ks_linux::kill(jobs[i].pid, ks_linux::SIGKILL);
            finish_job(i);
            return;
        }
    }
}

// Positive = completed id, zero = pending, negative = no active jobs.
fn poll_jobs(out: u8[>..]&) -> i64 {
    if jobs.len == 0 { return -1; }
    var size: u8[8] = [0; 8];
    for i in jobs.len {
        let job = jobs[i];
        let n = ks_linux::read(job.fd, size[..]);
        if n == ks_linux::EAGAIN || n == -4 { continue; }
        out.clear();
        // The atomic size header is sent only once computation has ended.
        if n == 8 && ks_linux::fcntl(job.fd, ks_linux::F_SETFL, 0) >= 0 {
            out.resize(binary::u64be(size[..], 0) as i64, 0);
            var pos = 0;
            while pos < out.len {
                let got = ks_linux::read(job.fd, out[pos..]);
                if got == -4 { continue; }
                if got <= 0 { out.clear(); break; }
                pos += got;
            }
        }
        finish_job(i);
        return job.id;
    }
    return 0;
}
