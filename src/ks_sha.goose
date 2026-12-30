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

// The digest is as long as width(bits), which must not be 0.
fn digest(bits: i64, data: const u8[:], out: u8[64]&) { finish(initial(bits), 0, data, out[..]); }

fn digest_b64(bits: i64, b64_in: const u8[:], out: u8[>..]&) -> bool {
    let n = width(bits);
    var raw: u8[>..] = [];
    if n == 0 || !b64_decode(b64_in, raw) { return false; }
    var sum: u8[64] = [0; 64];
    digest(bits, raw[..], sum);
    b64_encode(sum[..n], out);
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

// The data to work on: base64 in the request, or the bytes that came behind it.
fn input_of(obj: json::Node?, raw: const u8[:], dst: u8[>..]&) -> bool {
    if raw.len == 0 { return field(obj, "input", dst); }
    dst.append(raw);
    return true;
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

// AES works on four blocks at once, with no lookup or branch that depends on
// secret data. Bit i of every byte is in word i, 16 bits for each row of the
// blocks, 4 for each column of a row and one for each block of a column.
type Slices = u64[8];

// Swap the bits under `mask << shift` in a with those under `mask` in b.
inline fn exchange(a: u64&, b: u64&, mask: u64, shift: i64) {
    let v = ((a >> shift) ^ b) & mask;
    b ^= v;
    a ^= v << shift;
}

// Turn the bits of eight words into eight words of bits, or back.
fn transpose(q: Slices&) {
    for i in 4 { exchange(q[2*i], q[2*i+1], 0x5555555555555555, 1); }
    for i in 4 { exchange(q[i + (i & 2)], q[i + (i & 2) + 2], 0x3333333333333333, 2); }
    for i in 4 { exchange(q[i], q[i+4], 0x0f0f0f0f0f0f0f0f, 4); }
}

// The bytes of half a word 16 bits apart, and back.
inline fn spread(x: u32) -> u64 {
    var v: u64 = x;
    v = (v | (v << 16)) & 0x0000ffff0000ffff;
    return (v | (v << 8)) & 0x00ff00ff00ff00ff;
}
inline fn gather(x: u64) -> u32 {
    var v = x & 0x00ff00ff00ff00ff;
    v = (v | (v >> 8)) & 0x0000ffff0000ffff;
    return (v | (v >> 16)) as! u32;
}

fn load(q: Slices&, src: const u8[:]) {
    for i in 4 {
        let part = src[16*i..16*i + 16];
        q[i] = spread(binary::u32le(part, 0)) | (spread(binary::u32le(part, 8)) << 8);
        q[i+4] = spread(binary::u32le(part, 4)) | (spread(binary::u32le(part, 12)) << 8);
    }
    transpose(q);
}

fn put32le(dst: u8[:], at: i64, v: u32) {
    for i in 4 { dst[at + i] = (v >> (i * 8)) as! u8; }
}
fn store(q: Slices&, dst: u8[:]) {
    transpose(q);
    for i in 4 {
        let part = dst[16*i..16*i + 16];
        put32le(part, 0, gather(q[i]));
        put32le(part, 4, gather(q[i+4]));
        put32le(part, 8, gather(q[i] >> 8));
        put32le(part, 12, gather(q[i+4] >> 8));
    }
}

// The S-box as the circuit of 113 gates by Boyar and Peralta. Their bits
// count from the most significant one.
fn substitute(q: Slices&) {
    let x0 = q[7]; let x1 = q[6]; let x2 = q[5]; let x3 = q[4];
    let x4 = q[3]; let x5 = q[2]; let x6 = q[1]; let x7 = q[0];
    let y14 = x3 ^ x5; let y13 = x0 ^ x6; let y9 = x0 ^ x3; let y8 = x0 ^ x5;
    let t0 = x1 ^ x2; let y1 = t0 ^ x7; let y4 = y1 ^ x3; let y12 = y13 ^ y14;
    let y2 = y1 ^ x0; let y5 = y1 ^ x6; let y3 = y5 ^ y8; let t1 = x4 ^ y12;
    let y15 = t1 ^ x5; let y20 = t1 ^ x1; let y6 = y15 ^ x7; let y10 = y15 ^ t0;
    let y11 = y20 ^ y9; let y7 = x7 ^ y11; let y17 = y10 ^ y11; let y19 = y10 ^ y8;
    let y16 = t0 ^ y11; let y21 = y13 ^ y16; let y18 = x0 ^ y16;

    let t2 = y12 & y15; let t4 = (y3 & y6) ^ t2; let t6 = (y4 & x7) ^ t2;
    let t7 = y13 & y16; let t9 = (y5 & y1) ^ t7; let t11 = (y2 & y7) ^ t7;
    let t12 = y9 & y11; let t14 = (y14 & y17) ^ t12; let t16 = (y8 & y10) ^ t12;
    let t21 = t4 ^ t14 ^ y20; let t22 = t6 ^ t16 ^ y19;
    let t23 = t9 ^ t14 ^ y21; let t24 = t11 ^ t16 ^ y18;
    let t25 = t21 ^ t22; let t26 = t21 & t23; let t27 = t24 ^ t26;
    let t29 = (t25 & t27) ^ t22; let t30 = t23 ^ t24; let t31 = t22 ^ t26;
    let t33 = (t31 & t30) ^ t24; let t34 = t23 ^ t33; let t35 = t27 ^ t33;
    let t36 = t24 & t35; let t37 = t36 ^ t34; let t38 = t27 ^ t36;
    let t40 = t25 ^ (t29 & t38); let t41 = t40 ^ t37; let t42 = t29 ^ t33;
    let t43 = t29 ^ t40; let t44 = t33 ^ t37; let t45 = t42 ^ t41;

    let z0 = t44 & y15; let z1 = t37 & y6; let z2 = t33 & x7; let z3 = t43 & y16;
    let z4 = t40 & y1; let z5 = t29 & y7; let z6 = t42 & y11; let z7 = t45 & y17;
    let z8 = t41 & y10; let z9 = t44 & y12; let z10 = t37 & y3; let z11 = t33 & y4;
    let z12 = t43 & y13; let z13 = t40 & y5; let z14 = t29 & y2; let z15 = t42 & y9;
    let z16 = t45 & y14; let z17 = t41 & y8;

    let t46 = z15 ^ z16; let t48 = z5 ^ z13; let t53 = z0 ^ z3; let t54 = z6 ^ z7;
    let t57 = z2 ^ z12 ^ t53; let t58 = z4 ^ t46; let t59 = z3 ^ t54;
    let t60 = t46 ^ t57; let t61 = z14 ^ t57; let t62 = z7 ^ z8 ^ t58;
    let t63 = z9 ^ z10 ^ t58; let t64 = z4 ^ t59; let t65 = t61 ^ t62;
    let t66 = z1 ^ t63; let s3 = t53 ^ t66;
    q[7] = t59 ^ t63;
    q[6] = t64 ^ ~s3;
    q[5] = z16 ^ z17 ^ ~(t64 ^ t65);
    q[4] = s3;
    q[3] = z2 ^ z5 ^ t66;
    q[2] = z10 ^ z11 ^ t65;
    q[1] = z12 ^ t48 ^ ~t62;
    q[0] = t48 ^ ~t60;
}

// The S-box is inversion followed by an affine map. The inverse of that
// map before and after the S-box leaves the inverse S-box.
fn undo_affine(q: Slices&) {
    let old = q;
    for i in 8 { q[i] = old[(i+2)&7] ^ old[(i+5)&7] ^ old[(i+7)&7]; }
    q[0] = ~q[0];
    q[2] = ~q[2];
}
fn substitute_back(q: Slices&) {
    undo_affine(q);
    substitute(q);
    undo_affine(q);
}

fn shift_rows(q: Slices&) {
    for i in 8 {
        let x = q[i];
        q[i] = (x & 0x000000000000ffff)
            | ((x & 0x00000000fff00000) >> 4) | ((x & 0x00000000000f0000) << 12)
            | ((x & 0x0000ff0000000000) >> 8) | ((x & 0x000000ff00000000) << 8)
            | ((x & 0xf000000000000000) >> 12) | ((x & 0x0fff000000000000) << 4);
    }
}
fn shift_rows_back(q: Slices&) {
    for i in 8 {
        let x = q[i];
        q[i] = (x & 0x000000000000ffff)
            | ((x & 0x000000000fff0000) << 4) | ((x & 0x00000000f0000000) >> 12)
            | ((x & 0x0000ff0000000000) >> 8) | ((x & 0x000000ff00000000) << 8)
            | ((x & 0x000f000000000000) << 12) | ((x & 0xfff0000000000000) >> 4);
    }
}

// Rows are 16 bits apart, so turning a word by 16 moves every byte one row.
fn mix_columns(q: Slices&) {
    let old = q;
    var up = old[7] ^ rotr(old[7], 16);
    let top = up;
    for i in 8 {
        let r = rotr(old[i], 16);
        let v = old[i] ^ r;
        q[i] = up ^ r ^ rotr(v, 32);
        if i == 0 || i == 2 || i == 3 { up = v ^ top; } else { up = v; }
    }
}
// The inverse matrix is the same one after adding 4*(x + x two rows on).
fn mix_columns_back(q: Slices&) {
    var u = q;
    for i in 8 { u[i] ^= rotr(u[i], 32); }
    q[0] ^= u[6];
    q[1] ^= u[6] ^ u[7];
    q[2] ^= u[0] ^ u[7];
    q[3] ^= u[1] ^ u[6];
    q[4] ^= u[2] ^ u[6] ^ u[7];
    q[5] ^= u[3] ^ u[7];
    q[6] ^= u[4];
    q[7] ^= u[5];
    mix_columns(q);
}

struct Aes { rounds: i64, keys: Slices[15] = [[0; 8]; 15] }

fn schedule(key: const u8[:]) -> Aes {
    let n = key.len / 4;
    var aes = Aes { rounds: n + 6, .. };
    var words: u32[60] = [0; 60];
    for i in n { words[i] = binary::u32le(key, i * 4); }
    var rc: u32 = 1;
    for i in n..4 * (aes.rounds + 1) {
        var t = words[i-1];
        if i % n == 0 || (n == 8 && i % n == 4) {
            var q: Slices = [0; 8];
            q[0] = t;
            transpose(q);
            substitute(q);
            transpose(q);
            t = q[0] as! u32;
        }
        if i % n == 0 {
            t = rotr(t, 8) ^ rc;
            rc = (rc << 1) ^ ((rc >> 7) * 0x11b);
        }
        words[i] = words[i-n] ^ t;
    }
    for round in aes.rounds + 1 {
        var same: u8[64] = [0; 64];
        for i in 16 { put32le(same[..], i * 4, words[4*round + i%4]); }
        load(aes.keys[round], same[..]);
    }
    return aes;
}

inline fn add_key(q: Slices&, key: const Slices&) {
    for i in 8 { q[i] ^= key[i]; }
}

fn cipher4(aes: const Aes&, buf: u8[:], decrypt: bool) {
    var q: Slices = [0; 8];
    load(q, buf);
    if decrypt {
        add_key(q, aes.keys[aes.rounds]);
        for i in aes.rounds {
            shift_rows_back(q);
            substitute_back(q);
            let round = aes.rounds - 1 - i;
            add_key(q, aes.keys[round]);
            if round > 0 { mix_columns_back(q); }
        }
    } else {
        add_key(q, aes.keys[0]);
        for i in aes.rounds {
            substitute(q);
            shift_rows(q);
            if i + 1 < aes.rounds { mix_columns(q); }
            add_key(q, aes.keys[i+1]);
        }
    }
    store(q, buf);
}
fn cipher(aes: const Aes&, buf: u8[:], decrypt: bool) {
    var four: u8[64] = [0; 64];
    four[..16].copy_from(buf);
    cipher4(aes, four[..], decrypt);
    buf.copy_from(four[..16]);
}

// The first bytes hold the high half.
struct Element { hi: u64, lo: u64 }
fn element(src: const u8[:]) -> Element {
    return Element { binary::u64be(src, 0), binary::u64be(src, 8) };
}
fn write_element(dst: u8[:], x: Element) {
    put64(dst, 0, x.hi);
    put64(dst, 8, x.lo);
}

// Only the low bits form the counter. Preserve any nonce bits above them.
fn increment(counter: Element&, bits: i64) {
    let all: u64 = 0xffffffffffffffff;
    let next = counter.lo + 1;
    let carry = ((next | (0 - next)) >> 63) ^ 1;
    if bits < 64 {
        let mask = all >> (64 - bits);
        counter.lo = (counter.lo & ~mask) | (next & mask);
        return;
    }
    counter.lo = next;
    if bits > 64 {
        let mask = all >> (128 - bits);
        counter.hi = (counter.hi & ~mask) | ((counter.hi + carry) & mask);
    }
}

fn gctr(aes: const Aes&, start: const u8[:], bits: i64, buf: u8[:]) {
    var counter = element(start);
    var at = 0;
    while at < buf.len {
        var stream: u8[64] = [0; 64];
        for i in 4 {
            write_element(stream[16*i..16*i + 16], counter);
            increment(counter, bits);
        }
        cipher4(aes, stream[..], false);
        let part = buf[at..min(at + 64, buf.len)];
        for i in part.len { part[i] ^= stream[i]; }
        at += 64;
    }
}

fn cbc_decrypt(aes: const Aes&, iv: const u8[:], dst: u8[>..]&) -> bool {
    if dst.len == 0 || dst.len % 16 != 0 { return false; }
    // The ciphertext before each block, which decryption overwrites.
    var before: u8[80] = [0; 80];
    before[64..].copy_from(iv);
    var at = 0;
    while at < dst.len {
        let n = min(64, dst.len - at);
        before[..16].copy_from(before[64..]);
        before[16..16+n].copy_from(dst[at..at+n]);
        var four: u8[64] = [0; 64];
        four[..].copy_from(before[16..]);
        cipher4(aes, four[..], true);
        for i in n { dst[at+i] = four[i] ^ before[i]; }
        at += n;
    }
    // Check the whole final block, including every claimed padding byte.
    let count = dst[dst.len-1];
    var diff: u8 = 0;
    for i in 16 {
        let mask = ((i - count) >> 63) as! u8;
        diff |= (dst[dst.len-1-i] ^ count) & mask;
    }
    if diff != 0 || count == 0 || count > 16 { return false; }
    dst.resize(dst.len - count);
    return true;
}
fn cbc(aes: const Aes&, iv: const u8[:], decrypt: bool, dst: u8[>..]&) -> bool {
    if iv.len != 16 { return false; }
    if decrypt { return cbc_decrypt(aes, iv, dst); }
    let count = 16 - dst.len % 16;
    dst.resize(dst.len + count, count as u8);
    var last: u8[16] = [0; 16];
    last[..].copy_from(iv);
    for i in dst.len / 16 {
        let part = dst[i*16..i*16 + 16];
        for j in 16 { last[j] ^= part[j]; }
        cipher(aes, last[..], false);
        part.copy_from(last[..]);
    }
    return true;
}

// Multiply without carries and keep the low half. With only every fourth
// bit set, the carries of an ordinary product stay in the holes between.
fn carryless(x: u64, y: u64) -> u64 {
    let m0: u64 = 0x1111111111111111;
    let m1 = m0 << 1; let m2 = m0 << 2; let m3 = m0 << 3;
    let x0 = x & m0; let x1 = x & m1; let x2 = x & m2; let x3 = x & m3;
    let y0 = y & m0; let y1 = y & m1; let y2 = y & m2; let y3 = y & m3;
    return (((x0*y0) ^ (x1*y3) ^ (x2*y2) ^ (x3*y1)) & m0)
        | (((x0*y1) ^ (x1*y0) ^ (x2*y3) ^ (x3*y2)) & m1)
        | (((x0*y2) ^ (x1*y1) ^ (x2*y0) ^ (x3*y3)) & m2)
        | (((x0*y3) ^ (x1*y2) ^ (x2*y1) ^ (x3*y0)) & m3);
}
fn reverse_bits(x: u64) -> u64 {
    var v = byte_swap(x);
    v = ((v & 0x0f0f0f0f0f0f0f0f) << 4) | ((v >> 4) & 0x0f0f0f0f0f0f0f0f);
    v = ((v & 0x3333333333333333) << 2) | ((v >> 2) & 0x3333333333333333);
    return ((v & 0x5555555555555555) << 1) | ((v >> 1) & 0x5555555555555555);
}

// GHASH writes the coefficient of 1 as the most significant bit. The high
// half of a product is the low half of the product of reversed words.
fn product(x: Element, h: Element) -> Element {
    let xr = Element { reverse_bits(x.hi), reverse_bits(x.lo) };
    let hr = Element { reverse_bits(h.hi), reverse_bits(h.lo) };
    let low = carryless(x.lo, h.lo);
    let high = carryless(x.hi, h.hi);
    let mid = carryless(x.lo ^ x.hi, h.lo ^ h.hi) ^ low ^ high;
    let low_r = carryless(xr.lo, hr.lo);
    let high_r = carryless(xr.hi, hr.hi);
    let mid_r = carryless(xr.lo ^ xr.hi, hr.lo ^ hr.hi) ^ low_r ^ high_r;
    var v0 = low;
    var v1 = (reverse_bits(low_r) >> 1) ^ mid;
    var v2 = high ^ (reverse_bits(mid_r) >> 1);
    var v3 = reverse_bits(high_r) >> 1;
    // The product has 255 bits. Align it, then fold x^128 = x^7 + x^2 + x + 1.
    v3 = (v3 << 1) | (v2 >> 63);
    v2 = (v2 << 1) | (v1 >> 63);
    v1 = (v1 << 1) | (v0 >> 63);
    v0 <<= 1;
    v2 ^= v0 ^ (v0 >> 1) ^ (v0 >> 2) ^ (v0 >> 7);
    v1 ^= (v0 << 63) ^ (v0 << 62) ^ (v0 << 57);
    v3 ^= v1 ^ (v1 >> 1) ^ (v1 >> 2) ^ (v1 >> 7);
    v2 ^= (v1 << 63) ^ (v1 << 62) ^ (v1 << 57);
    return Element { v3, v2 };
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
    write_element(dst, product(y, h));
}

fn gcm(aes: const Aes&, iv: const u8[:], aad: const u8[:], tag: i64, decrypt: bool, dst: u8[>..]&) -> bool {
    if iv.len == 0 || (tag != 4 && tag != 8 && (tag < 12 || tag > 16)) { return false; }
    if decrypt && dst.len < tag { return false; }
    var zero: u8[16] = [0; 16];
    cipher(aes, zero[..], false);
    let h = element(zero[..]);
    var j0: u8[16] = [0; 16];
    if iv.len == 12 {
        j0[..12].copy_from(iv);
        j0[15] = 1;
    } else { ghash(h, "", iv, j0[..]); }

    var first = element(j0[..]);
    increment(first, 32);
    var counter: u8[16] = [0; 16];
    write_element(counter[..], first);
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
fn key_wrap(aes: const Aes&, decrypt: bool, obj: json::Node?, raw: const u8[:], dst: u8[>..]&) -> bool {
    let iv: u8[8] = [0xa6; 8];
    if !decrypt { dst.append(iv[..]); }
    if !input_of(obj, raw, dst) || dst.len < 24 || dst.len % 8 != 0 { return false; }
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

fn aes_op(obj: json::Node?, raw: const u8[:], key: const u8[:], decrypt: bool, bits: i64, dst: u8[>..]&) -> bool {
    if key.len != 16 && key.len != 24 && key.len != 32 { return false; }
    let aes = schedule(key);
    let mode_node = json::member(obj, "mode");
    let mode, _ = json::as_string(mode_node);
    if mode == "KW" { return key_wrap(aes, decrypt, obj, raw, dst); }
    var iv: u8[>..] = [];
    if !field(obj, "iv", iv) || !input_of(obj, raw, dst) { return false; }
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

fn dispatch(obj: json::Node?, raw: const u8[:], method: const u8[:], key: const u8[:], dst: u8[>..]&) -> bool {
    let bits, _ = json::as_i64(json::member(obj, "bits"));
    if method == "generateKey" { return generate(obj, dst); }
    if method == "deriveBits" || method == "deriveKey" { return derive(obj, bits, key, dst); }
    if method == "encrypt" || method == "decrypt" {
        return aes_op(obj, raw, key, method == "decrypt", bits, dst);
    }
    if method == "digest" {
        if width(bits) == 0 { return false; }
        var sum: u8[64] = [0; 64];
        digest(bits, raw, sum);
        dst.append(sum[..width(bits)]);
        return true;
    }
    if method == "sign" || method == "verify" {
        var input: u8[>..] = [];
        if key.len == 0 || width(bits) == 0 { return false; }
        if raw.len == 0 && !field(obj, "input", input) { return false; }
        var k = keyed(bits, key);
        dst.resize(k.size, 0);
        hmac(k, if raw.len > 0 { raw } else { input[..] }, dst[..]);
        return true;
    }
    return false;
}

// Transport 26. Only commit a response after the whole operation succeeds.
// A leading '+' distinguishes a successful empty binary result from failure.
// With bytes behind the request, encrypted and decrypted data comes back as
// bytes too, behind the line "+".
fn crypto_op(req_json: const u8[:], raw: const u8[:], out: u8[>..]&) -> bool {
    if req_json.len >= 2147483647 { return false; }
    var doc: json::Node[>..] = [];
    var decoded: u8[>..] = [];
    let obj, parsed = ks_json_parse(req_json, doc, decoded);
    if !parsed { return false; }
    let method, ok = json::as_string(json::member(obj, "method"));
    if !ok { return false; }
    if method == "asymmetric" { return ks_asym_crypto::run(obj, raw, out); }
    var key: u8[>..] = [];
    var dst: u8[>..] = [];
    var success = field(obj, "key", key) && dispatch(obj, raw, method, key[..], dst);
    if success && method == "verify" {
        var sig: u8[>..] = [];
        success = field(obj, "sig", sig);
        if success {
            if equal_tag(sig[..], dst[..]) { out.append("yes"); }
            else { out.append("no"); }
        }
    } else if success {
        out.push('+');
        if raw.len > 0 && (method == "encrypt" || method == "decrypt") {
            out.push('\n');
            out.append(dst[..]);
        } else { b64_encode(dst[..], out); }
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

fn start_job(id: i64, request: const u8[:], raw: const u8[:]) -> i64 {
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
        let _ = crypto_op(request, raw, out);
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
