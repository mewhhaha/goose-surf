// Pixels of AV1: transforms, predictions and filters, with the steps of the
// AV1 specification. Written after libgav1 0.20.0 (Copyright 2019 The libgav1
// Authors, Apache 2.0) and, for the transforms, dav1d 1.5.5 (Copyright 2018
// VideoLAN and dav1d authors, BSD 2-Clause): see codecs/licenses.
//
// Pixels take two bytes each. Offsets and strides count pixels.
namespace ks_av1_pixels;
import std;
import binary;
import ks_vp8;
import ks_av1_tables;

inline fn smaller(a: i64, b: i64) -> i64 { return if a < b { a } else { b }; }
inline fn larger(a: i64, b: i64) -> i64 { return if a > b { a } else { b }; }
inline fn size_of(v: i64) -> i64 { return if v < 0 { -v } else { v }; }
inline fn clip(v: i64, lo: i64, hi: i64) -> i64 { return if v < lo { lo } else if v > hi { hi } else { v }; }
inline fn get(p: const u8[:], at: i64) -> i64 { return binary::u16le(p, at * 2); }
inline fn put(p: u8[:], at: i64, v: i64) {
    p[at * 2] = v as! u8;
    p[at * 2 + 1] = (v >> 8) as! u8;
}
inline fn get4(p: const u8[:], at: i64) -> u64 { return binary::u64le(p, at * 2); }
inline fn put4(p: u8[:], at: i64, v: u64) { ks_vp8::store64(p, at * 2, v); }
struct Grain {
    on: bool = false, seed: i64 = 0, points: i64[3] = [0; 3],
    // For each plane: brightness and strength, in turns.
    at: i64[84] = [0; 84], from_luma: bool = false, scaling: i64 = 8, lag: i64 = 0,
    ar: i64[75] = [0; 75], ar_shift: i64 = 6, scale_shift: i64 = 0,
    mult: i64[3] = [0; 3], luma_mult: i64[3] = [0; 3], offset: i64[3] = [0; 3],
    overlap: bool = false, clip: bool = false
}
const EACH: u64 = 0x0001000100010001;

// Transforms.

// The coefficients of a block, row by row. Rows have at most 32.
var coefs: i32[1024] = [0; 1024];
var work: i32[4096] = [0; 4096];
// For the 16 kinds: DCT, ADST, ADST flipped or nothing, along rows and columns.
const ROW_KIND: i64[16] = [0,1,0,1,2,0,2,1,2,3,3,0,3,1,3,2];
const COL_KIND: i64[16] = [0,0,1,1,0,2,2,2,1,3,0,3,1,3,2,3];

fn one_way(c: i32[:], at: i64, s: i64, log: i64, kind: i64, lo: i64, hi: i64) {
    if kind == 0 {
        match log {
            2 => { dct4(c, at, s, lo, hi); },
            3 => { dct8(c, at, s, lo, hi); },
            4 => { dct16(c, at, s, lo, hi); },
            5 => { dct32(c, at, s, lo, hi); },
            _ => { dct64(c, at, s, lo, hi); },
        }
        return;
    }
    if kind == 3 {
        let n = 1 << log;
        for i in n {
            let v: i64 = c[at + i * s];
            c[at + i * s] = (match log {
                2 => v + ((v * 1697 + 2048) >> 12),
                3 => v * 2,
                4 => 2 * v + ((v * 1697 + 1024) >> 11),
                _ => v * 4,
            }) as! i32;
        }
        return;
    }
    let to = if kind == 2 { at + ((1 << log) - 1) * s } else { at };
    let by = if kind == 2 { -s } else { s };
    match log {
        2 => { adst4(c, at, s, to, by, lo, hi); },
        3 => { adst8(c, at, s, to, by, lo, hi); },
        _ => { adst16(c, at, s, to, by, lo, hi); },
    }
}

// Adds what the coefficients stand for to a block of 1 << wl by 1 << hl
// pixels, and clears them. Only the first `rows` rows have any.
fn add_residual(p: u8[:], at: i64, stride: i64, wl: i64, hl: i64, kind: i64, rows: i64, depth: i64) {
    let w = 1 << wl;
    let h = 1 << hl;
    let cw = smaller(w, 32);
    let most = (1 << depth) - 1;
    let shift = if wl + hl <= 5 { 0 } else if w == h || size_of(wl - hl) == 2 { if wl + hl <= 6 { 1 } else { 2 } } else { 1 };
    let half = (1 << shift) >> 1;
    let uneven = size_of(wl - hl) == 1;
    let r_hi = (1 << (depth + 7)) - 1;
    let c_hi = (1 << (larger(depth + 6, 16) - 1)) - 1;
    for y in rows {
        let from = coefs[y * cw..y * cw + cw];
        let to = work[y * w..y * w + w];
        for x in cw {
            let v: i64 = from[x];
            to[x] = clip(if uneven { (v * 181 + 128) >> 8 } else { v }, -r_hi - 1, r_hi) as! i32;
            from[x] = 0;
        }
        for x in cw..w { to[x] = 0; }
        one_way(work[..], y * w, 1, wl, ROW_KIND[kind], -r_hi - 1, r_hi);
        for x in w { to[x] = clip(((to[x] as i64) + half) >> shift, -c_hi - 1, c_hi) as! i32; }
    }
    for i in rows * w..w * h { work[i] = 0; }
    for x in w { one_way(work[..], x, w, hl, COL_KIND[kind], -c_hi - 1, c_hi); }
    for y in h {
        let line = p[(at + y * stride) * 2..(at + y * stride + w) * 2];
        let r = work[y * w..y * w + w];
        for x in w { put(line, x, clip(get(line, x) + (((r[x] as i64) + 8) >> 4), 0, most)); }
    }
}
fn hadamard(c: i32[:], at: i64, s: i64, shift: i64) {
    var a = (c[at] as i64) >> shift;
    let m = (c[at + s] as i64) >> shift;
    var e = (c[at + 2 * s] as i64) >> shift;
    let n = (c[at + 3 * s] as i64) >> shift;
    a += m;
    e -= n;
    let half = (a - e) >> 1;
    let y = half - n;
    let z = half - m;
    c[at] = (a - y) as! i32;
    c[at + s] = y as! i32;
    c[at + 2 * s] = z as! i32;
    c[at + 3 * s] = (e + z) as! i32;
}
fn add_exact(p: u8[:], at: i64, stride: i64, depth: i64) {
    for y in 4 { hadamard(coefs[..], y * 4, 1, 2); }
    for x in 4 { hadamard(coefs[..], x, 4, 0); }
    for i in 16 {
        let to = at + (i >> 2) * stride + (i & 3);
        put(p, to, clip(get(p, to) + coefs[i], 0, (1 << depth) - 1));
        coefs[i] = 0;
    }
}

fn dct4(c: i32[:], at: i64, s: i64, lo: i64, hi: i64) {
    let in0: i64 = c[at]; let in1: i64 = c[at + s]; let in2: i64 = c[at + 2 * s]; let in3: i64 = c[at + 3 * s];
    let t0 = ((in0 + in2) * 181 + 128) >> 8; let t1 = ((in0 - in2) * 181 + 128) >> 8;
    let t2 = (in1 * 1567 - in3 * 3784 + 2048) >> 12; let t3 = (in1 * 3784 + in3 * 1567 + 2048) >> 12;
    c[at] = clip(t0 + t3, lo, hi) as! i32; c[at + s] = clip(t1 + t2, lo, hi) as! i32;
    c[at + 2 * s] = clip(t1 - t2, lo, hi) as! i32; c[at + 3 * s] = clip(t0 - t3, lo, hi) as! i32;
}
fn dct8(c: i32[:], at: i64, s: i64, lo: i64, hi: i64) {
    dct4(c, at, s * 2, lo, hi); let in1: i64 = c[at + s]; let in3: i64 = c[at + 3 * s];
    let in5: i64 = c[at + 5 * s]; let in7: i64 = c[at + 7 * s]; let t4a = (in1 * 799 - in7 * 4017 + 2048) >> 12;
    var t5a = (in5 * 1703 - in3 * 1138 + 1024) >> 11; var t6a = (in5 * 1138 + in3 * 1703 + 1024) >> 11;
    let t7a = (in1 * 4017 + in7 * 799 + 2048) >> 12; let t4 = clip(t4a + t5a, lo, hi);
    t5a = clip(t4a - t5a, lo, hi); let t7 = clip(t7a + t6a, lo, hi); t6a = clip(t7a - t6a, lo, hi);
    let t5 = ((t6a - t5a) * 181 + 128) >> 8; let t6 = ((t6a + t5a) * 181 + 128) >> 8; let t0: i64 = c[at];
    let t1: i64 = c[at + 2 * s]; let t2: i64 = c[at + 4 * s]; let t3: i64 = c[at + 6 * s];
    c[at] = clip(t0 + t7, lo, hi) as! i32; c[at + s] = clip(t1 + t6, lo, hi) as! i32;
    c[at + 2 * s] = clip(t2 + t5, lo, hi) as! i32; c[at + 3 * s] = clip(t3 + t4, lo, hi) as! i32;
    c[at + 4 * s] = clip(t3 - t4, lo, hi) as! i32; c[at + 5 * s] = clip(t2 - t5, lo, hi) as! i32;
    c[at + 6 * s] = clip(t1 - t6, lo, hi) as! i32; c[at + 7 * s] = clip(t0 - t7, lo, hi) as! i32;
}
fn dct16(c: i32[:], at: i64, s: i64, lo: i64, hi: i64) {
    dct8(c, at, s * 2, lo, hi); let in1: i64 = c[at + s]; let in3: i64 = c[at + 3 * s];
    let in5: i64 = c[at + 5 * s]; let in7: i64 = c[at + 7 * s]; let in9: i64 = c[at + 9 * s];
    let in11: i64 = c[at + 11 * s]; let in13: i64 = c[at + 13 * s]; let in15: i64 = c[at + 15 * s];
    var t8a = (in1 * 401 - in15 * 4076 + 2048) >> 12; var t9a = (in9 * 1583 - in7 * 1299 + 1024) >> 11;
    var t10a = (in5 * 1931 - in11 * 3612 + 2048) >> 12; var t11a = (in13 * 3920 - in3 * 1189 + 2048) >> 12;
    var t12a = (in13 * 1189 + in3 * 3920 + 2048) >> 12; var t13a = (in5 * 3612 + in11 * 1931 + 2048) >> 12;
    var t14a = (in9 * 1299 + in7 * 1583 + 1024) >> 11; var t15a = (in1 * 4076 + in15 * 401 + 2048) >> 12;
    let t8 = clip(t8a + t9a, lo, hi); var t9 = clip(t8a - t9a, lo, hi); var t10 = clip(t11a - t10a, lo, hi);
    var t11 = clip(t11a + t10a, lo, hi); var t12 = clip(t12a + t13a, lo, hi);
    var t13 = clip(t12a - t13a, lo, hi); var t14 = clip(t15a - t14a, lo, hi);
    let t15 = clip(t15a + t14a, lo, hi); t9a = (t14 * 1567 - t9 * 3784 + 2048) >> 12;
    t14a = (t14 * 3784 + t9 * 1567 + 2048) >> 12; t10a = (-(t13 * 3784 + t10 * 1567) + 2048) >> 12;
    t13a = (t13 * 1567 - t10 * 3784 + 2048) >> 12; t8a = clip(t8 + t11, lo, hi); t9 = clip(t9a + t10a, lo, hi);
    t10 = clip(t9a - t10a, lo, hi); t11a = clip(t8 - t11, lo, hi); t12a = clip(t15 - t12, lo, hi);
    t13 = clip(t14a - t13a, lo, hi); t14 = clip(t14a + t13a, lo, hi); t15a = clip(t15 + t12, lo, hi);
    t10a = ((t13 - t10) * 181 + 128) >> 8; t13a = ((t13 + t10) * 181 + 128) >> 8;
    t11 = ((t12a - t11a) * 181 + 128) >> 8; t12 = ((t12a + t11a) * 181 + 128) >> 8; let t0: i64 = c[at];
    let t1: i64 = c[at + 2 * s]; let t2: i64 = c[at + 4 * s]; let t3: i64 = c[at + 6 * s];
    let t4: i64 = c[at + 8 * s]; let t5: i64 = c[at + 10 * s]; let t6: i64 = c[at + 12 * s];
    let t7: i64 = c[at + 14 * s]; c[at] = clip(t0 + t15a, lo, hi) as! i32;
    c[at + s] = clip(t1 + t14, lo, hi) as! i32; c[at + 2 * s] = clip(t2 + t13a, lo, hi) as! i32;
    c[at + 3 * s] = clip(t3 + t12, lo, hi) as! i32; c[at + 4 * s] = clip(t4 + t11, lo, hi) as! i32;
    c[at + 5 * s] = clip(t5 + t10a, lo, hi) as! i32; c[at + 6 * s] = clip(t6 + t9, lo, hi) as! i32;
    c[at + 7 * s] = clip(t7 + t8a, lo, hi) as! i32; c[at + 8 * s] = clip(t7 - t8a, lo, hi) as! i32;
    c[at + 9 * s] = clip(t6 - t9, lo, hi) as! i32; c[at + 10 * s] = clip(t5 - t10a, lo, hi) as! i32;
    c[at + 11 * s] = clip(t4 - t11, lo, hi) as! i32; c[at + 12 * s] = clip(t3 - t12, lo, hi) as! i32;
    c[at + 13 * s] = clip(t2 - t13a, lo, hi) as! i32; c[at + 14 * s] = clip(t1 - t14, lo, hi) as! i32;
    c[at + 15 * s] = clip(t0 - t15a, lo, hi) as! i32;
}
fn dct32(c: i32[:], at: i64, s: i64, lo: i64, hi: i64) {
    dct16(c, at, s * 2, lo, hi); let in1: i64 = c[at + s]; let in3: i64 = c[at + 3 * s];
    let in5: i64 = c[at + 5 * s]; let in7: i64 = c[at + 7 * s]; let in9: i64 = c[at + 9 * s];
    let in11: i64 = c[at + 11 * s]; let in13: i64 = c[at + 13 * s]; let in15: i64 = c[at + 15 * s];
    let in17: i64 = c[at + 17 * s]; let in19: i64 = c[at + 19 * s]; let in21: i64 = c[at + 21 * s];
    let in23: i64 = c[at + 23 * s]; let in25: i64 = c[at + 25 * s]; let in27: i64 = c[at + 27 * s];
    let in29: i64 = c[at + 29 * s]; let in31: i64 = c[at + 31 * s];
    var t16a = (in1 * 201 - in31 * 4091 + 2048) >> 12; var t17a = (in17 * 3035 - in15 * 2751 + 2048) >> 12;
    var t18a = (in9 * 1751 - in23 * 3703 + 2048) >> 12; var t19a = (in25 * 3857 - in7 * 1380 + 2048) >> 12;
    var t20a = (in5 * 995 - in27 * 3973 + 2048) >> 12; var t21a = (in21 * 3513 - in11 * 2106 + 2048) >> 12;
    var t22a = (in13 * 1220 - in19 * 1645 + 1024) >> 11; var t23a = (in29 * 4052 - in3 * 601 + 2048) >> 12;
    var t24a = (in29 * 601 + in3 * 4052 + 2048) >> 12; var t25a = (in13 * 1645 + in19 * 1220 + 1024) >> 11;
    var t26a = (in21 * 2106 + in11 * 3513 + 2048) >> 12; var t27a = (in5 * 3973 + in27 * 995 + 2048) >> 12;
    var t28a = (in25 * 1380 + in7 * 3857 + 2048) >> 12; var t29a = (in9 * 3703 + in23 * 1751 + 2048) >> 12;
    var t30a = (in17 * 2751 + in15 * 3035 + 2048) >> 12; var t31a = (in1 * 4091 + in31 * 201 + 2048) >> 12;
    var t16 = clip(t16a + t17a, lo, hi); var t17 = clip(t16a - t17a, lo, hi);
    var t18 = clip(t19a - t18a, lo, hi); var t19 = clip(t19a + t18a, lo, hi);
    var t20 = clip(t20a + t21a, lo, hi); var t21 = clip(t20a - t21a, lo, hi);
    var t22 = clip(t23a - t22a, lo, hi); var t23 = clip(t23a + t22a, lo, hi);
    var t24 = clip(t24a + t25a, lo, hi); var t25 = clip(t24a - t25a, lo, hi);
    var t26 = clip(t27a - t26a, lo, hi); var t27 = clip(t27a + t26a, lo, hi);
    var t28 = clip(t28a + t29a, lo, hi); var t29 = clip(t28a - t29a, lo, hi);
    var t30 = clip(t31a - t30a, lo, hi); var t31 = clip(t31a + t30a, lo, hi);
    t17a = (t30 * 799 - t17 * 4017 + 2048) >> 12; t30a = (t30 * 4017 + t17 * 799 + 2048) >> 12;
    t18a = (-(t29 * 4017 + t18 * 799) + 2048) >> 12; t29a = (t29 * 799 - t18 * 4017 + 2048) >> 12;
    t21a = (t26 * 1703 - t21 * 1138 + 1024) >> 11; t26a = (t26 * 1138 + t21 * 1703 + 1024) >> 11;
    t22a = (-(t25 * 1138 + t22 * 1703) + 1024) >> 11; t25a = (t25 * 1703 - t22 * 1138 + 1024) >> 11;
    t16a = clip(t16 + t19, lo, hi); t17 = clip(t17a + t18a, lo, hi); t18 = clip(t17a - t18a, lo, hi);
    t19a = clip(t16 - t19, lo, hi); t20a = clip(t23 - t20, lo, hi); t21 = clip(t22a - t21a, lo, hi);
    t22 = clip(t22a + t21a, lo, hi); t23a = clip(t23 + t20, lo, hi); t24a = clip(t24 + t27, lo, hi);
    t25 = clip(t25a + t26a, lo, hi); t26 = clip(t25a - t26a, lo, hi); t27a = clip(t24 - t27, lo, hi);
    t28a = clip(t31 - t28, lo, hi); t29 = clip(t30a - t29a, lo, hi); t30 = clip(t30a + t29a, lo, hi);
    t31a = clip(t31 + t28, lo, hi); t18a = (t29 * 1567 - t18 * 3784 + 2048) >> 12;
    t29a = (t29 * 3784 + t18 * 1567 + 2048) >> 12; t19 = (t28a * 1567 - t19a * 3784 + 2048) >> 12;
    t28 = (t28a * 3784 + t19a * 1567 + 2048) >> 12; t20 = (-(t27a * 3784 + t20a * 1567) + 2048) >> 12;
    t27 = (t27a * 1567 - t20a * 3784 + 2048) >> 12; t21a = (-(t26 * 3784 + t21 * 1567) + 2048) >> 12;
    t26a = (t26 * 1567 - t21 * 3784 + 2048) >> 12; t16 = clip(t16a + t23a, lo, hi);
    t17a = clip(t17 + t22, lo, hi); t18 = clip(t18a + t21a, lo, hi); t19a = clip(t19 + t20, lo, hi);
    t20a = clip(t19 - t20, lo, hi); t21 = clip(t18a - t21a, lo, hi); t22a = clip(t17 - t22, lo, hi);
    t23 = clip(t16a - t23a, lo, hi); t24 = clip(t31a - t24a, lo, hi); t25a = clip(t30 - t25, lo, hi);
    t26 = clip(t29a - t26a, lo, hi); t27a = clip(t28 - t27, lo, hi); t28a = clip(t28 + t27, lo, hi);
    t29 = clip(t29a + t26a, lo, hi); t30a = clip(t30 + t25, lo, hi); t31 = clip(t31a + t24a, lo, hi);
    t20 = ((t27a - t20a) * 181 + 128) >> 8; t27 = ((t27a + t20a) * 181 + 128) >> 8;
    t21a = ((t26 - t21) * 181 + 128) >> 8; t26a = ((t26 + t21) * 181 + 128) >> 8;
    t22 = ((t25a - t22a) * 181 + 128) >> 8; t25 = ((t25a + t22a) * 181 + 128) >> 8;
    t23a = ((t24 - t23) * 181 + 128) >> 8; t24a = ((t24 + t23) * 181 + 128) >> 8; let t0: i64 = c[at];
    let t1: i64 = c[at + 2 * s]; let t2: i64 = c[at + 4 * s]; let t3: i64 = c[at + 6 * s];
    let t4: i64 = c[at + 8 * s]; let t5: i64 = c[at + 10 * s]; let t6: i64 = c[at + 12 * s];
    let t7: i64 = c[at + 14 * s]; let t8: i64 = c[at + 16 * s]; let t9: i64 = c[at + 18 * s];
    let t10: i64 = c[at + 20 * s]; let t11: i64 = c[at + 22 * s]; let t12: i64 = c[at + 24 * s];
    let t13: i64 = c[at + 26 * s]; let t14: i64 = c[at + 28 * s]; let t15: i64 = c[at + 30 * s];
    c[at] = clip(t0 + t31, lo, hi) as! i32; c[at + s] = clip(t1 + t30a, lo, hi) as! i32;
    c[at + 2 * s] = clip(t2 + t29, lo, hi) as! i32; c[at + 3 * s] = clip(t3 + t28a, lo, hi) as! i32;
    c[at + 4 * s] = clip(t4 + t27, lo, hi) as! i32; c[at + 5 * s] = clip(t5 + t26a, lo, hi) as! i32;
    c[at + 6 * s] = clip(t6 + t25, lo, hi) as! i32; c[at + 7 * s] = clip(t7 + t24a, lo, hi) as! i32;
    c[at + 8 * s] = clip(t8 + t23a, lo, hi) as! i32; c[at + 9 * s] = clip(t9 + t22, lo, hi) as! i32;
    c[at + 10 * s] = clip(t10 + t21a, lo, hi) as! i32; c[at + 11 * s] = clip(t11 + t20, lo, hi) as! i32;
    c[at + 12 * s] = clip(t12 + t19a, lo, hi) as! i32; c[at + 13 * s] = clip(t13 + t18, lo, hi) as! i32;
    c[at + 14 * s] = clip(t14 + t17a, lo, hi) as! i32; c[at + 15 * s] = clip(t15 + t16, lo, hi) as! i32;
    c[at + 16 * s] = clip(t15 - t16, lo, hi) as! i32; c[at + 17 * s] = clip(t14 - t17a, lo, hi) as! i32;
    c[at + 18 * s] = clip(t13 - t18, lo, hi) as! i32; c[at + 19 * s] = clip(t12 - t19a, lo, hi) as! i32;
    c[at + 20 * s] = clip(t11 - t20, lo, hi) as! i32; c[at + 21 * s] = clip(t10 - t21a, lo, hi) as! i32;
    c[at + 22 * s] = clip(t9 - t22, lo, hi) as! i32; c[at + 23 * s] = clip(t8 - t23a, lo, hi) as! i32;
    c[at + 24 * s] = clip(t7 - t24a, lo, hi) as! i32; c[at + 25 * s] = clip(t6 - t25, lo, hi) as! i32;
    c[at + 26 * s] = clip(t5 - t26a, lo, hi) as! i32; c[at + 27 * s] = clip(t4 - t27, lo, hi) as! i32;
    c[at + 28 * s] = clip(t3 - t28a, lo, hi) as! i32; c[at + 29 * s] = clip(t2 - t29, lo, hi) as! i32;
    c[at + 30 * s] = clip(t1 - t30a, lo, hi) as! i32; c[at + 31 * s] = clip(t0 - t31, lo, hi) as! i32;
}
fn dct64(c: i32[:], at: i64, s: i64, lo: i64, hi: i64) {
    dct32(c, at, s * 2, lo, hi); let in1: i64 = c[at + s]; let in3: i64 = c[at + 3 * s];
    let in5: i64 = c[at + 5 * s]; let in7: i64 = c[at + 7 * s]; let in9: i64 = c[at + 9 * s];
    let in11: i64 = c[at + 11 * s]; let in13: i64 = c[at + 13 * s]; let in15: i64 = c[at + 15 * s];
    let in17: i64 = c[at + 17 * s]; let in19: i64 = c[at + 19 * s]; let in21: i64 = c[at + 21 * s];
    let in23: i64 = c[at + 23 * s]; let in25: i64 = c[at + 25 * s]; let in27: i64 = c[at + 27 * s];
    let in29: i64 = c[at + 29 * s]; let in31: i64 = c[at + 31 * s]; var t32a = (in1 * 101 + 2048) >> 12;
    var t33a = (in31 * -2824 + 2048) >> 12; var t34a = (in17 * 1660 + 2048) >> 12;
    var t35a = (in15 * -1474 + 2048) >> 12; var t36a = (in9 * 897 + 2048) >> 12;
    var t37a = (in23 * -2191 + 2048) >> 12; var t38a = (in25 * 2359 + 2048) >> 12;
    var t39a = (in7 * -700 + 2048) >> 12; var t40a = (in5 * 501 + 2048) >> 12;
    var t41a = (in27 * -2520 + 2048) >> 12; var t42a = (in21 * 2019 + 2048) >> 12;
    var t43a = (in11 * -1092 + 2048) >> 12; var t44a = (in13 * 1285 + 2048) >> 12;
    var t45a = (in19 * -1842 + 2048) >> 12; var t46a = (in29 * 2675 + 2048) >> 12;
    var t47a = (in3 * -301 + 2048) >> 12; var t48a = (in3 * 4085 + 2048) >> 12;
    var t49a = (in29 * 3102 + 2048) >> 12; var t50a = (in19 * 3659 + 2048) >> 12;
    var t51a = (in13 * 3889 + 2048) >> 12; var t52a = (in11 * 3948 + 2048) >> 12;
    var t53a = (in21 * 3564 + 2048) >> 12; var t54a = (in27 * 3229 + 2048) >> 12;
    var t55a = (in5 * 4065 + 2048) >> 12; var t56a = (in7 * 4036 + 2048) >> 12;
    var t57a = (in25 * 3349 + 2048) >> 12; var t58a = (in23 * 3461 + 2048) >> 12;
    var t59a = (in9 * 3996 + 2048) >> 12; var t60a = (in15 * 3822 + 2048) >> 12;
    var t61a = (in17 * 3745 + 2048) >> 12; var t62a = (in31 * 2967 + 2048) >> 12;
    var t63a = (in1 * 4095 + 2048) >> 12; var t32 = clip(t32a + t33a, lo, hi);
    var t33 = clip(t32a - t33a, lo, hi); var t34 = clip(t35a - t34a, lo, hi);
    var t35 = clip(t35a + t34a, lo, hi); var t36 = clip(t36a + t37a, lo, hi);
    var t37 = clip(t36a - t37a, lo, hi); var t38 = clip(t39a - t38a, lo, hi);
    var t39 = clip(t39a + t38a, lo, hi); var t40 = clip(t40a + t41a, lo, hi);
    var t41 = clip(t40a - t41a, lo, hi); var t42 = clip(t43a - t42a, lo, hi);
    var t43 = clip(t43a + t42a, lo, hi); var t44 = clip(t44a + t45a, lo, hi);
    var t45 = clip(t44a - t45a, lo, hi); var t46 = clip(t47a - t46a, lo, hi);
    var t47 = clip(t47a + t46a, lo, hi); var t48 = clip(t48a + t49a, lo, hi);
    var t49 = clip(t48a - t49a, lo, hi); var t50 = clip(t51a - t50a, lo, hi);
    var t51 = clip(t51a + t50a, lo, hi); var t52 = clip(t52a + t53a, lo, hi);
    var t53 = clip(t52a - t53a, lo, hi); var t54 = clip(t55a - t54a, lo, hi);
    var t55 = clip(t55a + t54a, lo, hi); var t56 = clip(t56a + t57a, lo, hi);
    var t57 = clip(t56a - t57a, lo, hi); var t58 = clip(t59a - t58a, lo, hi);
    var t59 = clip(t59a + t58a, lo, hi); var t60 = clip(t60a + t61a, lo, hi);
    var t61 = clip(t60a - t61a, lo, hi); var t62 = clip(t63a - t62a, lo, hi);
    var t63 = clip(t63a + t62a, lo, hi); t33a = (t33 * -4076 + t62 * 401 + 2048) >> 12;
    t34a = (t34 * -401 - t61 * 4076 + 2048) >> 12; t37a = (t37 * -1299 + t58 * 1583 + 1024) >> 11;
    t38a = (t38 * -1583 - t57 * 1299 + 1024) >> 11; t41a = (t41 * -3612 + t54 * 1931 + 2048) >> 12;
    t42a = (t42 * -1931 - t53 * 3612 + 2048) >> 12; t45a = (t45 * -1189 + t50 * 3920 + 2048) >> 12;
    t46a = (t46 * -3920 - t49 * 1189 + 2048) >> 12; t49a = (t46 * -1189 + t49 * 3920 + 2048) >> 12;
    t50a = (t45 * 3920 + t50 * 1189 + 2048) >> 12; t53a = (t42 * -3612 + t53 * 1931 + 2048) >> 12;
    t54a = (t41 * 1931 + t54 * 3612 + 2048) >> 12; t57a = (t38 * -1299 + t57 * 1583 + 1024) >> 11;
    t58a = (t37 * 1583 + t58 * 1299 + 1024) >> 11; t61a = (t34 * -4076 + t61 * 401 + 2048) >> 12;
    t62a = (t33 * 401 + t62 * 4076 + 2048) >> 12; t32a = clip(t32 + t35, lo, hi);
    t33 = clip(t33a + t34a, lo, hi); t34 = clip(t33a - t34a, lo, hi); t35a = clip(t32 - t35, lo, hi);
    t36a = clip(t39 - t36, lo, hi); t37 = clip(t38a - t37a, lo, hi); t38 = clip(t38a + t37a, lo, hi);
    t39a = clip(t39 + t36, lo, hi); t40a = clip(t40 + t43, lo, hi); t41 = clip(t41a + t42a, lo, hi);
    t42 = clip(t41a - t42a, lo, hi); t43a = clip(t40 - t43, lo, hi); t44a = clip(t47 - t44, lo, hi);
    t45 = clip(t46a - t45a, lo, hi); t46 = clip(t46a + t45a, lo, hi); t47a = clip(t47 + t44, lo, hi);
    t48a = clip(t48 + t51, lo, hi); t49 = clip(t49a + t50a, lo, hi); t50 = clip(t49a - t50a, lo, hi);
    t51a = clip(t48 - t51, lo, hi); t52a = clip(t55 - t52, lo, hi); t53 = clip(t54a - t53a, lo, hi);
    t54 = clip(t54a + t53a, lo, hi); t55a = clip(t55 + t52, lo, hi); t56a = clip(t56 + t59, lo, hi);
    t57 = clip(t57a + t58a, lo, hi); t58 = clip(t57a - t58a, lo, hi); t59a = clip(t56 - t59, lo, hi);
    t60a = clip(t63 - t60, lo, hi); t61 = clip(t62a - t61a, lo, hi); t62 = clip(t62a + t61a, lo, hi);
    t63a = clip(t63 + t60, lo, hi); t34a = (t34 * -4017 + t61 * 799 + 2048) >> 12;
    t35 = (t35a * -4017 + t60a * 799 + 2048) >> 12; t36 = (t36a * -799 - t59a * 4017 + 2048) >> 12;
    t37a = (t37 * -799 - t58 * 4017 + 2048) >> 12; t42a = (t42 * -1138 + t53 * 1703 + 1024) >> 11;
    t43 = (t43a * -1138 + t52a * 1703 + 1024) >> 11; t44 = (t44a * -1703 - t51a * 1138 + 1024) >> 11;
    t45a = (t45 * -1703 - t50 * 1138 + 1024) >> 11; t50a = (t45 * -1138 + t50 * 1703 + 1024) >> 11;
    t51 = (t44a * -1138 + t51a * 1703 + 1024) >> 11; t52 = (t43a * 1703 + t52a * 1138 + 1024) >> 11;
    t53a = (t42 * 1703 + t53 * 1138 + 1024) >> 11; t58a = (t37 * -4017 + t58 * 799 + 2048) >> 12;
    t59 = (t36a * -4017 + t59a * 799 + 2048) >> 12; t60 = (t35a * 799 + t60a * 4017 + 2048) >> 12;
    t61a = (t34 * 799 + t61 * 4017 + 2048) >> 12; t32 = clip(t32a + t39a, lo, hi);
    t33a = clip(t33 + t38, lo, hi); t34 = clip(t34a + t37a, lo, hi); t35a = clip(t35 + t36, lo, hi);
    t36a = clip(t35 - t36, lo, hi); t37 = clip(t34a - t37a, lo, hi); t38a = clip(t33 - t38, lo, hi);
    t39 = clip(t32a - t39a, lo, hi); t40 = clip(t47a - t40a, lo, hi); t41a = clip(t46 - t41, lo, hi);
    t42 = clip(t45a - t42a, lo, hi); t43a = clip(t44 - t43, lo, hi); t44a = clip(t44 + t43, lo, hi);
    t45 = clip(t45a + t42a, lo, hi); t46a = clip(t46 + t41, lo, hi); t47 = clip(t47a + t40a, lo, hi);
    t48 = clip(t48a + t55a, lo, hi); t49a = clip(t49 + t54, lo, hi); t50 = clip(t50a + t53a, lo, hi);
    t51a = clip(t51 + t52, lo, hi); t52a = clip(t51 - t52, lo, hi); t53 = clip(t50a - t53a, lo, hi);
    t54a = clip(t49 - t54, lo, hi); t55 = clip(t48a - t55a, lo, hi); t56 = clip(t63a - t56a, lo, hi);
    t57a = clip(t62 - t57, lo, hi); t58 = clip(t61a - t58a, lo, hi); t59a = clip(t60 - t59, lo, hi);
    t60a = clip(t60 + t59, lo, hi); t61 = clip(t61a + t58a, lo, hi); t62a = clip(t62 + t57, lo, hi);
    t63 = clip(t63a + t56a, lo, hi); t36 = (t36a * -3784 + t59a * 1567 + 2048) >> 12;
    t37a = (t37 * -3784 + t58 * 1567 + 2048) >> 12; t38 = (t38a * -3784 + t57a * 1567 + 2048) >> 12;
    t39a = (t39 * -3784 + t56 * 1567 + 2048) >> 12; t40a = (t40 * -1567 - t55 * 3784 + 2048) >> 12;
    t41 = (t41a * -1567 - t54a * 3784 + 2048) >> 12; t42a = (t42 * -1567 - t53 * 3784 + 2048) >> 12;
    t43 = (t43a * -1567 - t52a * 3784 + 2048) >> 12; t52 = (t43a * -3784 + t52a * 1567 + 2048) >> 12;
    t53a = (t42 * -3784 + t53 * 1567 + 2048) >> 12; t54 = (t41a * -3784 + t54a * 1567 + 2048) >> 12;
    t55a = (t40 * -3784 + t55 * 1567 + 2048) >> 12; t56a = (t39 * 1567 + t56 * 3784 + 2048) >> 12;
    t57 = (t38a * 1567 + t57a * 3784 + 2048) >> 12; t58a = (t37 * 1567 + t58 * 3784 + 2048) >> 12;
    t59 = (t36a * 1567 + t59a * 3784 + 2048) >> 12; t32a = clip(t32 + t47, lo, hi);
    t33 = clip(t33a + t46a, lo, hi); t34a = clip(t34 + t45, lo, hi); t35 = clip(t35a + t44a, lo, hi);
    t36a = clip(t36 + t43, lo, hi); t37 = clip(t37a + t42a, lo, hi); t38a = clip(t38 + t41, lo, hi);
    t39 = clip(t39a + t40a, lo, hi); t40 = clip(t39a - t40a, lo, hi); t41a = clip(t38 - t41, lo, hi);
    t42 = clip(t37a - t42a, lo, hi); t43a = clip(t36 - t43, lo, hi); t44 = clip(t35a - t44a, lo, hi);
    t45a = clip(t34 - t45, lo, hi); t46 = clip(t33a - t46a, lo, hi); t47a = clip(t32 - t47, lo, hi);
    t48a = clip(t63 - t48, lo, hi); t49 = clip(t62a - t49a, lo, hi); t50a = clip(t61 - t50, lo, hi);
    t51 = clip(t60a - t51a, lo, hi); t52a = clip(t59 - t52, lo, hi); t53 = clip(t58a - t53a, lo, hi);
    t54a = clip(t57 - t54, lo, hi); t55 = clip(t56a - t55a, lo, hi); t56 = clip(t56a + t55a, lo, hi);
    t57a = clip(t57 + t54, lo, hi); t58 = clip(t58a + t53a, lo, hi); t59a = clip(t59 + t52, lo, hi);
    t60 = clip(t60a + t51a, lo, hi); t61a = clip(t61 + t50, lo, hi); t62 = clip(t62a + t49a, lo, hi);
    t63a = clip(t63 + t48, lo, hi); t40a = ((t55 - t40) * 181 + 128) >> 8;
    t41 = ((t54a - t41a) * 181 + 128) >> 8; t42a = ((t53 - t42) * 181 + 128) >> 8;
    t43 = ((t52a - t43a) * 181 + 128) >> 8; t44a = ((t51 - t44) * 181 + 128) >> 8;
    t45 = ((t50a - t45a) * 181 + 128) >> 8; t46a = ((t49 - t46) * 181 + 128) >> 8;
    t47 = ((t48a - t47a) * 181 + 128) >> 8; t48 = ((t47a + t48a) * 181 + 128) >> 8;
    t49a = ((t46 + t49) * 181 + 128) >> 8; t50 = ((t45a + t50a) * 181 + 128) >> 8;
    t51a = ((t44 + t51) * 181 + 128) >> 8; t52 = ((t43a + t52a) * 181 + 128) >> 8;
    t53a = ((t42 + t53) * 181 + 128) >> 8; t54 = ((t41a + t54a) * 181 + 128) >> 8;
    t55a = ((t40 + t55) * 181 + 128) >> 8; let t0: i64 = c[at]; let t1: i64 = c[at + 2 * s];
    let t2: i64 = c[at + 4 * s]; let t3: i64 = c[at + 6 * s]; let t4: i64 = c[at + 8 * s];
    let t5: i64 = c[at + 10 * s]; let t6: i64 = c[at + 12 * s]; let t7: i64 = c[at + 14 * s];
    let t8: i64 = c[at + 16 * s]; let t9: i64 = c[at + 18 * s]; let t10: i64 = c[at + 20 * s];
    let t11: i64 = c[at + 22 * s]; let t12: i64 = c[at + 24 * s]; let t13: i64 = c[at + 26 * s];
    let t14: i64 = c[at + 28 * s]; let t15: i64 = c[at + 30 * s]; let t16: i64 = c[at + 32 * s];
    let t17: i64 = c[at + 34 * s]; let t18: i64 = c[at + 36 * s]; let t19: i64 = c[at + 38 * s];
    let t20: i64 = c[at + 40 * s]; let t21: i64 = c[at + 42 * s]; let t22: i64 = c[at + 44 * s];
    let t23: i64 = c[at + 46 * s]; let t24: i64 = c[at + 48 * s]; let t25: i64 = c[at + 50 * s];
    let t26: i64 = c[at + 52 * s]; let t27: i64 = c[at + 54 * s]; let t28: i64 = c[at + 56 * s];
    let t29: i64 = c[at + 58 * s]; let t30: i64 = c[at + 60 * s]; let t31: i64 = c[at + 62 * s];
    c[at] = clip(t0 + t63a, lo, hi) as! i32; c[at + s] = clip(t1 + t62, lo, hi) as! i32;
    c[at + 2 * s] = clip(t2 + t61a, lo, hi) as! i32; c[at + 3 * s] = clip(t3 + t60, lo, hi) as! i32;
    c[at + 4 * s] = clip(t4 + t59a, lo, hi) as! i32; c[at + 5 * s] = clip(t5 + t58, lo, hi) as! i32;
    c[at + 6 * s] = clip(t6 + t57a, lo, hi) as! i32; c[at + 7 * s] = clip(t7 + t56, lo, hi) as! i32;
    c[at + 8 * s] = clip(t8 + t55a, lo, hi) as! i32; c[at + 9 * s] = clip(t9 + t54, lo, hi) as! i32;
    c[at + 10 * s] = clip(t10 + t53a, lo, hi) as! i32; c[at + 11 * s] = clip(t11 + t52, lo, hi) as! i32;
    c[at + 12 * s] = clip(t12 + t51a, lo, hi) as! i32; c[at + 13 * s] = clip(t13 + t50, lo, hi) as! i32;
    c[at + 14 * s] = clip(t14 + t49a, lo, hi) as! i32; c[at + 15 * s] = clip(t15 + t48, lo, hi) as! i32;
    c[at + 16 * s] = clip(t16 + t47, lo, hi) as! i32; c[at + 17 * s] = clip(t17 + t46a, lo, hi) as! i32;
    c[at + 18 * s] = clip(t18 + t45, lo, hi) as! i32; c[at + 19 * s] = clip(t19 + t44a, lo, hi) as! i32;
    c[at + 20 * s] = clip(t20 + t43, lo, hi) as! i32; c[at + 21 * s] = clip(t21 + t42a, lo, hi) as! i32;
    c[at + 22 * s] = clip(t22 + t41, lo, hi) as! i32; c[at + 23 * s] = clip(t23 + t40a, lo, hi) as! i32;
    c[at + 24 * s] = clip(t24 + t39, lo, hi) as! i32; c[at + 25 * s] = clip(t25 + t38a, lo, hi) as! i32;
    c[at + 26 * s] = clip(t26 + t37, lo, hi) as! i32; c[at + 27 * s] = clip(t27 + t36a, lo, hi) as! i32;
    c[at + 28 * s] = clip(t28 + t35, lo, hi) as! i32; c[at + 29 * s] = clip(t29 + t34a, lo, hi) as! i32;
    c[at + 30 * s] = clip(t30 + t33, lo, hi) as! i32; c[at + 31 * s] = clip(t31 + t32a, lo, hi) as! i32;
    c[at + 32 * s] = clip(t31 - t32a, lo, hi) as! i32; c[at + 33 * s] = clip(t30 - t33, lo, hi) as! i32;
    c[at + 34 * s] = clip(t29 - t34a, lo, hi) as! i32; c[at + 35 * s] = clip(t28 - t35, lo, hi) as! i32;
    c[at + 36 * s] = clip(t27 - t36a, lo, hi) as! i32; c[at + 37 * s] = clip(t26 - t37, lo, hi) as! i32;
    c[at + 38 * s] = clip(t25 - t38a, lo, hi) as! i32; c[at + 39 * s] = clip(t24 - t39, lo, hi) as! i32;
    c[at + 40 * s] = clip(t23 - t40a, lo, hi) as! i32; c[at + 41 * s] = clip(t22 - t41, lo, hi) as! i32;
    c[at + 42 * s] = clip(t21 - t42a, lo, hi) as! i32; c[at + 43 * s] = clip(t20 - t43, lo, hi) as! i32;
    c[at + 44 * s] = clip(t19 - t44a, lo, hi) as! i32; c[at + 45 * s] = clip(t18 - t45, lo, hi) as! i32;
    c[at + 46 * s] = clip(t17 - t46a, lo, hi) as! i32; c[at + 47 * s] = clip(t16 - t47, lo, hi) as! i32;
    c[at + 48 * s] = clip(t15 - t48, lo, hi) as! i32; c[at + 49 * s] = clip(t14 - t49a, lo, hi) as! i32;
    c[at + 50 * s] = clip(t13 - t50, lo, hi) as! i32; c[at + 51 * s] = clip(t12 - t51a, lo, hi) as! i32;
    c[at + 52 * s] = clip(t11 - t52, lo, hi) as! i32; c[at + 53 * s] = clip(t10 - t53a, lo, hi) as! i32;
    c[at + 54 * s] = clip(t9 - t54, lo, hi) as! i32; c[at + 55 * s] = clip(t8 - t55a, lo, hi) as! i32;
    c[at + 56 * s] = clip(t7 - t56, lo, hi) as! i32; c[at + 57 * s] = clip(t6 - t57a, lo, hi) as! i32;
    c[at + 58 * s] = clip(t5 - t58, lo, hi) as! i32; c[at + 59 * s] = clip(t4 - t59a, lo, hi) as! i32;
    c[at + 60 * s] = clip(t3 - t60, lo, hi) as! i32; c[at + 61 * s] = clip(t2 - t61a, lo, hi) as! i32;
    c[at + 62 * s] = clip(t1 - t62, lo, hi) as! i32; c[at + 63 * s] = clip(t0 - t63a, lo, hi) as! i32;
}
fn adst4(c: i32[:], at: i64, s: i64, to: i64, by: i64, lo: i64, hi: i64) {
    let in0: i64 = c[at]; let in1: i64 = c[at + s]; let in2: i64 = c[at + 2 * s]; let in3: i64 = c[at + 3 * s];
    c[to] = ((1321 * in0 + 3803 * in2 + 2482 * in3 + 3344 * in1 + 2048) >> 12) as! i32;
    c[to + by] = ((2482 * in0 - 1321 * in2 - 3803 * in3 + 3344 * in1 + 2048) >> 12) as! i32;
    c[to + 2 * by] = ((209 * (in0 - in2 + in3) + 128) >> 8) as! i32;
    c[to + 3 * by] = ((3803 * in0 + 2482 * in2 - 1321 * in3 - 3344 * in1 + 2048) >> 12) as! i32;
}
fn adst8(c: i32[:], at: i64, s: i64, to: i64, by: i64, lo: i64, hi: i64) {
    let in0: i64 = c[at]; let in1: i64 = c[at + s]; let in2: i64 = c[at + 2 * s]; let in3: i64 = c[at + 3 * s];
    let in4: i64 = c[at + 4 * s]; let in5: i64 = c[at + 5 * s]; let in6: i64 = c[at + 6 * s];
    let in7: i64 = c[at + 7 * s]; let t0a = (4076 * in7 + 401 * in0 + 2048) >> 12;
    let t1a = (401 * in7 - 4076 * in0 + 2048) >> 12; let t2a = (3612 * in5 + 1931 * in2 + 2048) >> 12;
    let t3a = (1931 * in5 - 3612 * in2 + 2048) >> 12; var t4a = (1299 * in3 + 1583 * in4 + 1024) >> 11;
    var t5a = (1583 * in3 - 1299 * in4 + 1024) >> 11; var t6a = (1189 * in1 + 3920 * in6 + 2048) >> 12;
    var t7a = (3920 * in1 - 1189 * in6 + 2048) >> 12; let t0 = clip(t0a + t4a, lo, hi);
    let t1 = clip(t1a + t5a, lo, hi); var t2 = clip(t2a + t6a, lo, hi); var t3 = clip(t3a + t7a, lo, hi);
    let t4 = clip(t0a - t4a, lo, hi); let t5 = clip(t1a - t5a, lo, hi); var t6 = clip(t2a - t6a, lo, hi);
    var t7 = clip(t3a - t7a, lo, hi); t4a = (3784 * t4 + 1567 * t5 + 2048) >> 12;
    t5a = (1567 * t4 - 3784 * t5 + 2048) >> 12; t6a = (3784 * t7 - 1567 * t6 + 2048) >> 12;
    t7a = (1567 * t7 + 3784 * t6 + 2048) >> 12; c[to] = clip(t0 + t2, lo, hi) as! i32;
    c[to + 7 * by] = (-clip(t1 + t3, lo, hi)) as! i32; t2 = clip(t0 - t2, lo, hi); t3 = clip(t1 - t3, lo, hi);
    c[to + by] = (-clip(t4a + t6a, lo, hi)) as! i32; c[to + 6 * by] = clip(t5a + t7a, lo, hi) as! i32;
    t6 = clip(t4a - t6a, lo, hi); t7 = clip(t5a - t7a, lo, hi);
    c[to + 3 * by] = (-(((t2 + t3) * 181 + 128) >> 8)) as! i32;
    c[to + 4 * by] = (((t2 - t3) * 181 + 128) >> 8) as! i32;
    c[to + 2 * by] = (((t6 + t7) * 181 + 128) >> 8) as! i32;
    c[to + 5 * by] = (-(((t6 - t7) * 181 + 128) >> 8)) as! i32;
}
fn adst16(c: i32[:], at: i64, s: i64, to: i64, by: i64, lo: i64, hi: i64) {
    let in0: i64 = c[at]; let in1: i64 = c[at + s]; let in2: i64 = c[at + 2 * s]; let in3: i64 = c[at + 3 * s];
    let in4: i64 = c[at + 4 * s]; let in5: i64 = c[at + 5 * s]; let in6: i64 = c[at + 6 * s];
    let in7: i64 = c[at + 7 * s]; let in8: i64 = c[at + 8 * s]; let in9: i64 = c[at + 9 * s];
    let in10: i64 = c[at + 10 * s]; let in11: i64 = c[at + 11 * s]; let in12: i64 = c[at + 12 * s];
    let in13: i64 = c[at + 13 * s]; let in14: i64 = c[at + 14 * s]; let in15: i64 = c[at + 15 * s];
    var t0 = (in15 * 4091 + in0 * 201 + 2048) >> 12; var t1 = (in15 * 201 - in0 * 4091 + 2048) >> 12;
    var t2 = (in13 * 3973 + in2 * 995 + 2048) >> 12; var t3 = (in13 * 995 - in2 * 3973 + 2048) >> 12;
    var t4 = (in11 * 3703 + in4 * 1751 + 2048) >> 12; var t5 = (in11 * 1751 - in4 * 3703 + 2048) >> 12;
    var t6 = (in9 * 1645 + in6 * 1220 + 1024) >> 11; var t7 = (in9 * 1220 - in6 * 1645 + 1024) >> 11;
    var t8 = (in7 * 2751 + in8 * 3035 + 2048) >> 12; var t9 = (in7 * 3035 - in8 * 2751 + 2048) >> 12;
    var t10 = (in5 * 2106 + in10 * 3513 + 2048) >> 12; var t11 = (in5 * 3513 - in10 * 2106 + 2048) >> 12;
    var t12 = (in3 * 1380 + in12 * 3857 + 2048) >> 12; var t13 = (in3 * 3857 - in12 * 1380 + 2048) >> 12;
    var t14 = (in1 * 601 + in14 * 4052 + 2048) >> 12; var t15 = (in1 * 4052 - in14 * 601 + 2048) >> 12;
    let t0a = clip(t0 + t8, lo, hi); let t1a = clip(t1 + t9, lo, hi); var t2a = clip(t2 + t10, lo, hi);
    var t3a = clip(t3 + t11, lo, hi); var t4a = clip(t4 + t12, lo, hi); var t5a = clip(t5 + t13, lo, hi);
    var t6a = clip(t6 + t14, lo, hi); var t7a = clip(t7 + t15, lo, hi); var t8a = clip(t0 - t8, lo, hi);
    var t9a = clip(t1 - t9, lo, hi); var t10a = clip(t2 - t10, lo, hi); var t11a = clip(t3 - t11, lo, hi);
    var t12a = clip(t4 - t12, lo, hi); var t13a = clip(t5 - t13, lo, hi); var t14a = clip(t6 - t14, lo, hi);
    var t15a = clip(t7 - t15, lo, hi); t8 = (t8a * 4017 + t9a * 799 + 2048) >> 12;
    t9 = (t8a * 799 - t9a * 4017 + 2048) >> 12; t10 = (t10a * 2276 + t11a * 3406 + 2048) >> 12;
    t11 = (t10a * 3406 - t11a * 2276 + 2048) >> 12; t12 = (t13a * 4017 - t12a * 799 + 2048) >> 12;
    t13 = (t13a * 799 + t12a * 4017 + 2048) >> 12; t14 = (t15a * 2276 - t14a * 3406 + 2048) >> 12;
    t15 = (t15a * 3406 + t14a * 2276 + 2048) >> 12; t0 = clip(t0a + t4a, lo, hi); t1 = clip(t1a + t5a, lo, hi);
    t2 = clip(t2a + t6a, lo, hi); t3 = clip(t3a + t7a, lo, hi); t4 = clip(t0a - t4a, lo, hi);
    t5 = clip(t1a - t5a, lo, hi); t6 = clip(t2a - t6a, lo, hi); t7 = clip(t3a - t7a, lo, hi);
    t8a = clip(t8 + t12, lo, hi); t9a = clip(t9 + t13, lo, hi); t10a = clip(t10 + t14, lo, hi);
    t11a = clip(t11 + t15, lo, hi); t12a = clip(t8 - t12, lo, hi); t13a = clip(t9 - t13, lo, hi);
    t14a = clip(t10 - t14, lo, hi); t15a = clip(t11 - t15, lo, hi); t4a = (t4 * 3784 + t5 * 1567 + 2048) >> 12;
    t5a = (t4 * 1567 - t5 * 3784 + 2048) >> 12; t6a = (t7 * 3784 - t6 * 1567 + 2048) >> 12;
    t7a = (t7 * 1567 + t6 * 3784 + 2048) >> 12; t12 = (t12a * 3784 + t13a * 1567 + 2048) >> 12;
    t13 = (t12a * 1567 - t13a * 3784 + 2048) >> 12; t14 = (t15a * 3784 - t14a * 1567 + 2048) >> 12;
    t15 = (t15a * 1567 + t14a * 3784 + 2048) >> 12; c[to] = clip(t0 + t2, lo, hi) as! i32;
    c[to + 15 * by] = (-clip(t1 + t3, lo, hi)) as! i32; t2a = clip(t0 - t2, lo, hi);
    t3a = clip(t1 - t3, lo, hi); c[to + 3 * by] = (-clip(t4a + t6a, lo, hi)) as! i32;
    c[to + 12 * by] = clip(t5a + t7a, lo, hi) as! i32; t6 = clip(t4a - t6a, lo, hi);
    t7 = clip(t5a - t7a, lo, hi); c[to + by] = (-clip(t8a + t10a, lo, hi)) as! i32;
    c[to + 14 * by] = clip(t9a + t11a, lo, hi) as! i32; t10 = clip(t8a - t10a, lo, hi);
    t11 = clip(t9a - t11a, lo, hi); c[to + 2 * by] = clip(t12 + t14, lo, hi) as! i32;
    c[to + 13 * by] = (-clip(t13 + t15, lo, hi)) as! i32; t14a = clip(t12 - t14, lo, hi);
    t15a = clip(t13 - t15, lo, hi); c[to + 7 * by] = (-(((t2a + t3a) * 181 + 128) >> 8)) as! i32;
    c[to + 8 * by] = (((t2a - t3a) * 181 + 128) >> 8) as! i32;
    c[to + 4 * by] = (((t6 + t7) * 181 + 128) >> 8) as! i32;
    c[to + 11 * by] = (-(((t6 - t7) * 181 + 128) >> 8)) as! i32;
    c[to + 6 * by] = (((t10 + t11) * 181 + 128) >> 8) as! i32;
    c[to + 9 * by] = (-(((t10 - t11) * 181 + 128) >> 8)) as! i32;
    c[to + 5 * by] = (-(((t14a + t15a) * 181 + 128) >> 8)) as! i32;
    c[to + 10 * by] = (((t14a - t15a) * 181 + 128) >> 8) as! i32;
}

// Predictions from pixels around a block.

// The pixels above and to the left. The corner is at EDGE - 1.
const EDGE: i64 = 16;
var top: i64[208] = [0; 208];
var side: i64[208] = [0; 208];
const EDGE_KERNEL: i64[15] = [0,4,8,4,0, 0,5,6,5,0, 2,4,4,4,2];
const ANGLES: i64[9] = [0, 90, 180, 45, 135, 113, 157, 203, 67];
// For sides of 4, 8, 16, 32 and 64.
const SMOOTH: u8[124] = [
    255,149,85,64,
    255,197,146,105,73,50,37,32,
    255,225,196,170,145,123,102,84,68,54,43,33,26,20,17,16,
    255,240,225,210,196,182,169,157,145,133,122,111,101,92,83,74,66,59,52,45,39,34,29,25,21,17,14,12,10,9,8,8,
    255,248,240,233,225,218,210,203,196,189,182,176,169,163,156,150,144,138,133,127,121,116,111,106,101,96,91,86,
    82,77,73,69,65,61,57,54,50,47,44,41,38,35,32,29,27,25,22,20,18,16,15,13,12,10,9,8,7,6,6,5,5,4,4,4
];
// Seven weights for each of eight pixels.
const FILTER_TAPS: i8[280] = [
    -6,10,0,0,0,12,0, -5,2,10,0,0,9,0, -3,1,1,10,0,7,0, -3,1,1,2,10,5,0,
    -4,6,0,0,0,2,12, -3,2,6,0,0,2,9, -3,2,2,6,0,2,7, -3,1,2,2,6,3,5,
    -10,16,0,0,0,10,0, -6,0,16,0,0,6,0, -4,0,0,16,0,4,0, -2,0,0,0,16,2,0,
    -10,16,0,0,0,0,10, -6,0,16,0,0,0,6, -4,0,0,16,0,0,4, -2,0,0,0,16,0,2,
    -8,8,0,0,0,16,0, -8,0,8,0,0,16,0, -8,0,0,8,0,16,0, -8,0,0,0,8,16,0,
    -4,4,0,0,0,0,16, -4,0,4,0,0,0,16, -4,0,0,4,0,0,16, -4,0,0,0,4,0,16,
    -2,8,0,0,0,10,0, -1,3,8,0,0,6,0, -1,2,3,8,0,4,0, 0,1,2,3,8,2,0,
    -1,4,0,0,0,3,10, -1,3,4,0,0,4,6, -1,2,3,4,0,4,4, -1,2,2,3,4,3,3,
    -12,14,0,0,0,14,0, -10,0,14,0,0,12,0, -9,0,0,14,0,11,0, -8,0,0,0,14,10,0,
    -10,12,0,0,0,0,14, -9,1,12,0,0,0,12, -8,0,0,12,0,1,11, -7,0,0,1,12,1,9
];

struct Around {
    // How many pixels there are above and to the left, none if they can't be
    // used, and how many the picture has from here.
    up: i64 = 0, left: i64 = 0, wide: i64 = 0, high: i64 = 0,
    // Whether to smooth the edges, and whether blocks beside are smooth.
    smooth: bool = false, beside: bool = false,
    depth: i64 = 8
}

fn fill(p: u8[:], at: i64, stride: i64, w: i64, h: i64, v: i64) {
    let four = (v as! u64) * EACH;
    for y in h {
        let line = p[(at + y * stride) * 2..(at + y * stride + w) * 2];
        var x = 0;
        while x < w { put4(line, x, four); x += 4; }
    }
}

fn edge_strength(sum: i64, smooth: bool, off: i64) -> i64 {
    let d = size_of(off);
    if !smooth {
        if sum <= 8 { return (d >= 56) as i64; }
        if sum <= 16 { return (d >= 40) as i64; }
        if sum <= 24 { return if d >= 32 { 3 } else if d >= 16 { 2 } else { (d >= 8) as i64 }; }
        if sum <= 32 { return if d >= 32 { 3 } else if d >= 4 { 2 } else { 1 }; }
        return 3;
    }
    if sum <= 8 { return if d >= 64 { 2 } else { (d >= 40) as i64 }; }
    if sum <= 16 { return if d >= 48 { 2 } else { (d >= 20) as i64 }; }
    if sum <= 24 { return if d >= 4 { 3 } else { 0 }; }
    return 3;
}
// Smooths n pixels from the corner on, which itself stays.
fn smooth_edge(e: i64[:], n: i64, strength: i64) {
    var old: i64[136] = [0; 136];
    for i in n { old[i] = e[EDGE - 1 + i]; }
    for i in 1..n {
        var sum = 8;
        for j in 5 { sum += EDGE_KERNEL[(strength - 1) * 5 + j] * old[clip(i + j - 2, 0, n - 1)]; }
        e[EDGE - 1 + i] = sum >> 4;
    }
}
fn double_edge(e: i64[:], n: i64, depth: i64) {
    var old: i64[24] = [0; 24];
    old[0] = e[EDGE - 1];
    for i in n + 1 { old[i + 1] = e[EDGE - 1 + i]; }
    old[n + 2] = e[EDGE - 1 + n];
    e[EDGE - 2] = old[0];
    for i in n {
        e[EDGE + 2 * i - 1] = clip((9 * (old[i + 1] + old[i + 2]) - old[i] - old[i + 3] + 8) >> 4, 0, (1 << depth) - 1);
        e[EDGE + 2 * i] = old[i + 2];
    }
}

// Mode 0 is the average, 1 to 8 are directions, then come the smooth ones and
// Paeth. `filter` is one of five other filters, or -1.
fn intra(p: u8[:], at: i64, stride: i64, w: i64, h: i64, mode: i64, turn: i64, filter: i64, r: const Around&) {
    let depth = r.depth;
    let up = r.up > 0;
    let left = r.left > 0;
    if mode == 0 && filter < 0 {
        var sum = 0;
        if up {
            let have = smaller(r.up, w);
            for x in have { sum += get(p, at - stride + x); }
            if have < w { sum += (w - have) * get(p, at - stride + have - 1); }
        }
        if left {
            let have = smaller(r.left, h);
            for y in have { sum += get(p, at + y * stride - 1); }
            if have < h { sum += (h - have) * get(p, at + (have - 1) * stride - 1); }
        }
        let n = (if up { w } else { 0 }) + (if left { h } else { 0 });
        fill(p, at, stride, w, h, if n == 0 { 1 << (depth - 1) } else { (sum + (n >> 1)) / n });
        return;
    }
    let turned = mode >= 1 && mode <= 8;
    let angle = if turned { ANGLES[mode] + turn * 3 } else { 0 };
    let far = if turned { w + h } else { 0 };
    let corner = if up { get(p, at - stride - left as i64) } else if left { get(p, at - 1) } else { 1 << (depth - 1) };
    top[EDGE - 1] = corner;
    side[EDGE - 1] = corner;
    if !turned || angle < 180 {
        let n = larger(far, w);
        let have = smaller(r.up, n);
        for x in have { top[EDGE + x] = get(p, at - stride + x); }
        let rest = if up { top[EDGE + have - 1] } else if left { get(p, at - 1) } else { (1 << (depth - 1)) - 1 };
        for x in have..n { top[EDGE + x] = rest; }
    }
    if !turned || angle > 90 {
        let n = larger(far, h);
        let have = smaller(r.left, n);
        for y in have { side[EDGE + y] = get(p, at + y * stride - 1); }
        let rest = if left { side[EDGE + have - 1] } else if up { get(p, at - stride) } else { (1 << (depth - 1)) + 1 };
        for y in have..n { side[EDGE + y] = rest; }
    }
    if filter >= 0 { filtered(p, at, stride, w, h, filter, depth); return; }
    if turned { direction(p, at, stride, w, h, angle, r); return; }
    let wx = SMOOTH[w - 4..];
    let wy = SMOOTH[h - 4..];
    let right = top[EDGE + w - 1];
    let bottom = side[EDGE + h - 1];
    for y in h {
        let line = p[(at + y * stride) * 2..(at + y * stride + w) * 2];
        let l = side[EDGE + y];
        if mode == 12 {
            let to_top = size_of(l - corner);
            for x in w {
                let t = top[EDGE + x];
                let to_left = size_of(t - corner);
                let to_corner = size_of(t + l - 2 * corner);
                put(line, x, if to_left <= to_top && to_left <= to_corner { l } else if to_top <= to_corner { t } else { corner });
            }
            continue;
        }
        let b: i64 = wy[y];
        for x in w {
            let a: i64 = wx[x];
            let t = top[EDGE + x];
            put(line, x, match mode {
                9 => (b * t + a * l + (256 - b) * bottom + (256 - a) * right + 256) >> 9,
                10 => (b * t + (256 - b) * bottom + 128) >> 8,
                _ => (a * l + (256 - a) * right + 128) >> 8,
            });
        }
    }
}
fn filtered(p: u8[:], at: i64, stride: i64, w: i64, h: i64, filter: i64, depth: i64) {
    let taps = FILTER_TAPS[filter * 56..filter * 56 + 56];
    var y = 0;
    while y < h {
        var x = 0;
        while x < w {
            var from: i64[7] = [0; 7];
            let here = at + y * stride + x;
            for i in 5 { from[i] = if y == 0 { top[EDGE - 1 + x + i] } else if x == 0 && i == 0 { side[EDGE + y - 1] } else { get(p, here - stride - 1 + i) }; }
            for i in 2 { from[5 + i] = if x == 0 { side[EDGE + y + i] } else { get(p, here + i * stride - 1) }; }
            for i in 8 {
                var sum = 8;
                for j in 7 { sum += taps[i * 7 + j] * from[j]; }
                put(p, here + (i >> 2) * stride + (i & 3), clip(sum >> 4, 0, (1 << depth) - 1));
            }
            x += 4;
        }
        y += 2;
    }
}
fn direction(p: u8[:], at: i64, stride: i64, w: i64, h: i64, angle: i64, r: const Around&) {
    if angle == 90 {
        for y in h { for x in w { put(p, at + y * stride + x, top[EDGE + x]); } }
        return;
    }
    if angle == 180 {
        for y in h { fill(p, at + y * stride, stride, w, 1, side[EDGE + y]); }
        return;
    }
    var top_log = 0;
    var side_log = 0;
    if r.smooth {
        if angle > 90 && angle < 180 && w + h >= 24 {
            let v = (side[EDGE] * 5 + top[EDGE - 1] * 6 + top[EDGE] * 5 + 8) >> 4;
            side[EDGE - 1] = v;
            top[EDGE - 1] = v;
        }
        if r.up > 0 && angle < 180 {
            let s = edge_strength(w + h, r.beside, angle - 90);
            if s > 0 { smooth_edge(top[..], smaller(w, r.wide) + (if angle < 90 { h } else { 0 }) + 1, s); }
        }
        if r.left > 0 && angle > 90 {
            let s = edge_strength(w + h, r.beside, angle - 180);
            if s > 0 { smooth_edge(side[..], smaller(h, r.high) + (if angle > 180 { w } else { 0 }) + 1, s); }
        }
        let small = w + h <= (if r.beside { 8 } else { 16 });
        if small && size_of(angle - 90) < 40 && angle < 180 {
            top_log = 1;
            double_edge(top[..], w + (if angle < 90 { h } else { 0 }), r.depth);
        }
        if small && size_of(angle - 180) < 40 && angle > 90 {
            side_log = 1;
            double_edge(side[..], h + (if angle > 180 { w } else { 0 }), r.depth);
        }
    }
    if angle < 90 {
        let step: i64 = ks_av1_tables::SLOPES[(angle >> 1) - 1];
        let end = (w + h - 1) << top_log;
        for y in h {
            let from = step * (y + 1);
            let part = ((from << top_log) & 63) >> 1;
            var i = from >> (6 - top_log);
            for x in w {
                put(p, at + y * stride + x,
                    if i >= end { top[EDGE + end] } else { (top[EDGE + i] * (32 - part) + top[EDGE + i + 1] * part + 16) >> 5 });
                i += 1 << top_log;
            }
        }
        return;
    }
    if angle > 180 {
        let step: i64 = ks_av1_tables::SLOPES[((270 - angle) >> 1) - 1];
        for x in w {
            let from = step * (x + 1);
            let part = ((from << side_log) & 63) >> 1;
            var i = EDGE + (from >> (6 - side_log));
            for y in h {
                put(p, at + y * stride + x, (side[i] * (32 - part) + side[i + 1] * part + 16) >> 5);
                i += 1 << side_log;
            }
        }
        return;
    }
    let dx: i64 = ks_av1_tables::SLOPES[((180 - angle) >> 1) - 1];
    let dy: i64 = ks_av1_tables::SLOPES[((angle - 90) >> 1) - 1];
    for y in h {
        let from = -dx * (y + 1);
        let part = ((from << top_log) & 63) >> 1;
        var i = from >> (6 - top_log);
        for x in w {
            if i >= -(1 << top_log) {
                put(p, at + y * stride + x, (top[EDGE + i] * (32 - part) + top[EDGE + i + 1] * part + 16) >> 5);
            } else {
                let down = y * 64 - dy * (x + 1);
                let j = EDGE + (down >> (6 - side_log));
                let q = ((down << side_log) & 63) >> 1;
                put(p, at + y * stride + x, (side[j] * (32 - q) + side[j + 1] * q + 16) >> 5);
            }
            i += 1 << top_log;
        }
    }
}

// Chroma from luma: how far each place is from the average, in eighths.
var luma: i64[1024] = [0; 1024];
fn sample_luma(p: const u8[:], at: i64, stride: i64, w: i64, h: i64, sx: i64, sy: i64, wide: i64, high: i64) {
    var sum = 0;
    for y in h {
        let line = at + smaller(y << sy, high - (1 << sy)) * stride;
        for x in w {
            let i = line + smaller(x << sx, wide - (1 << sx));
            var v = get(p, i);
            if sx != 0 { v += get(p, i + 1); }
            if sy != 0 { v += get(p, i + stride) + get(p, i + stride + 1); }
            v = v << (3 - sx - sy);
            luma[y * 32 + x] = v;
            sum += v;
        }
    }
    let average = (sum + ((w * h) >> 1)) / (w * h);
    for y in h { for x in w { luma[y * 32 + x] -= average; } }
}
fn add_luma(p: u8[:], at: i64, stride: i64, w: i64, h: i64, alpha: i64, depth: i64) {
    let base = get(p, at);
    for y in h { for x in w {
        let v = alpha * luma[y * 32 + x];
        put(p, at + y * stride + x, clip(base + (if v < 0 { -((-v + 32) >> 6) } else { (v + 32) >> 6 }), 0, (1 << depth) - 1));
    } }
}

// Predictions from other pictures.

// Two predictions with more bits, 128 a row, two bytes each and LIFT too high.
var raw: u8[65536] = [0; 65536];
const LIFT: i64 = 24576;
// After the first filter, 128 a row, and a place for narrow blocks.
var lanes: u8[34560] = [0; 34560];
var last: u8[4096] = [0; 4096];
var steps: i32[36864] = [0; 36864];
// How much of the first prediction to take, up to 64, 128 a row.
var mask: u8[16384] = [0; 16384];

// The rounding after the first and the second filter.
inline fn first_bits(depth: i64) -> i64 { return if depth == 12 { 5 } else { 3 }; }
inline fn second_bits(depth: i64, which: i64) -> i64 { return if which >= 0 { 7 } else if depth == 12 { 9 } else { 11 }; }
// Sides up to 4 have filters with fewer taps.
inline fn kernel_for(kind: i64, side: i64, part: i64) -> const i8[:] {
    let k = if side > 4 || kind == 3 { kind } else if kind == 1 { 5 } else { 4 };
    return ks_av1_tables::KERNELS[(k * 16 + part) * 8..(k * 16 + part) * 8 + 8];
}

// Four lanes of 16 bits, each `off` too high and below 0x8000, kept between 0
// and `most`.
const TOP: u64 = 0x8000800080008000;
const HALF: u64 = 0x0000FFFF0000FFFF;
inline fn limit4(v: u64, off: u64, most: u64) -> u64 {
    let a = v + (TOP - off);
    let m = (a & TOP) >> 15;
    let e = a & ((m << 15) - m);
    let o = ((e + (0x7FFF7FFF7FFF7FFF - most)) & TOP) >> 15;
    return (e | ((o << 15) - o)) & most;
}
// Filters a block four pixels at a time: n taps of `k` from the first one on,
// `by` bytes apart. Adds `bias`, which also keeps the sums positive, and drops
// `shift` bits. Each row ends up in `out`, and if `most` isn't 0, `off` is taken
// off again. Sums have 16 bits here.
fn filter16(s: const u8[:], at: i64, by: i64, line: i64, out: u8[:], to: i64, oline: i64, words: i64, rows: i64, k: const i8[:], n: i64, bias: i64, shift: i64, off: u64, most: u64) {
    let b = (bias as! u64) * EACH;
    let sh = shift as! u64;
    let keep = (0xFFFF >> sh) * EACH;
    let k0 = (k[0] as i64) as! u64; let k1 = (k[1] as i64) as! u64; let k2 = (k[2] as i64) as! u64; let k3 = (k[3] as i64) as! u64;
    if n == 4 {
        for j in rows {
            let r = s[at + j * line..at + j * line + by * 3 + words * 8];
            let o = out[to + j * oline..to + j * oline + words * 8];
            var i = 0;
            while i < o.len {
                let v = ((b + binary::u64le(r, i) * k0 + binary::u64le(r, i + by) * k1 + binary::u64le(r, i + by * 2) * k2 + binary::u64le(r, i + by * 3) * k3) >> sh) & keep;
                ks_vp8::store64(o, i, if most != 0 { limit4(v, off, most) } else { v + off });
                i += 8;
            }
        }
        return;
    }
    let k4 = (k[4] as i64) as! u64; let k5 = (k[5] as i64) as! u64;
    if n == 6 {
        for j in rows {
            let r = s[at + j * line..at + j * line + by * 5 + words * 8];
            let o = out[to + j * oline..to + j * oline + words * 8];
            var i = 0;
            while i < o.len {
                let v = ((b + binary::u64le(r, i) * k0 + binary::u64le(r, i + by) * k1 + binary::u64le(r, i + by * 2) * k2 + binary::u64le(r, i + by * 3) * k3
                    + binary::u64le(r, i + by * 4) * k4 + binary::u64le(r, i + by * 5) * k5) >> sh) & keep;
                ks_vp8::store64(o, i, if most != 0 { limit4(v, off, most) } else { v + off });
                i += 8;
            }
        }
        return;
    }
    let k6 = (k[6] as i64) as! u64; let k7 = (k[7] as i64) as! u64;
    for j in rows {
        let r = s[at + j * line..at + j * line + by * 7 + words * 8];
        let o = out[to + j * oline..to + j * oline + words * 8];
        var i = 0;
        while i < o.len {
            let v = ((b + binary::u64le(r, i) * k0 + binary::u64le(r, i + by) * k1 + binary::u64le(r, i + by * 2) * k2 + binary::u64le(r, i + by * 3) * k3
                + binary::u64le(r, i + by * 4) * k4 + binary::u64le(r, i + by * 5) * k5 + binary::u64le(r, i + by * 6) * k6 + binary::u64le(r, i + by * 7) * k7) >> sh) & keep;
            ks_vp8::store64(o, i, if most != 0 { limit4(v, off, most) } else { v + off });
            i += 8;
        }
    }
}
inline fn low(v: u64) -> u64 { return v & HALF; }
inline fn high(v: u64) -> u64 { return (v >> 16) & HALF; }
// The same with sums of 32 bits. The results still fit 16.
fn filter32(s: const u8[:], at: i64, by: i64, line: i64, out: u8[:], to: i64, oline: i64, words: i64, rows: i64, k: const i8[:], n: i64, bias: i64, shift: i64, off: u64, most: u64) {
    let b = (bias as! u64) * 0x0000000100000001;
    let sh = shift as! u64;
    let k0 = (k[0] as i64) as! u64; let k1 = (k[1] as i64) as! u64; let k2 = (k[2] as i64) as! u64; let k3 = (k[3] as i64) as! u64;
    if n == 4 {
        for j in rows {
            let r = s[at + j * line..at + j * line + by * 3 + words * 8];
            let o = out[to + j * oline..to + j * oline + words * 8];
            var i = 0;
            while i < o.len {
                let v0 = binary::u64le(r, i); let v1 = binary::u64le(r, i + by); let v2 = binary::u64le(r, i + by * 2); let v3 = binary::u64le(r, i + by * 3);
                let e = (b + low(v0) * k0 + low(v1) * k1 + low(v2) * k2 + low(v3) * k3) >> sh;
                let d = (b + high(v0) * k0 + high(v1) * k1 + high(v2) * k2 + high(v3) * k3) >> sh;
                let v = low(e) | (low(d) << 16);
                ks_vp8::store64(o, i, if most != 0 { limit4(v, off, most) } else { v });
                i += 8;
            }
        }
        return;
    }
    let k4 = (k[4] as i64) as! u64; let k5 = (k[5] as i64) as! u64;
    if n == 6 {
        for j in rows {
            let r = s[at + j * line..at + j * line + by * 5 + words * 8];
            let o = out[to + j * oline..to + j * oline + words * 8];
            var i = 0;
            while i < o.len {
                let v0 = binary::u64le(r, i); let v1 = binary::u64le(r, i + by); let v2 = binary::u64le(r, i + by * 2); let v3 = binary::u64le(r, i + by * 3);
                let v4 = binary::u64le(r, i + by * 4); let v5 = binary::u64le(r, i + by * 5);
                let e = (b + low(v0) * k0 + low(v1) * k1 + low(v2) * k2 + low(v3) * k3 + low(v4) * k4 + low(v5) * k5) >> sh;
                let d = (b + high(v0) * k0 + high(v1) * k1 + high(v2) * k2 + high(v3) * k3 + high(v4) * k4 + high(v5) * k5) >> sh;
                let v = low(e) | (low(d) << 16);
                ks_vp8::store64(o, i, if most != 0 { limit4(v, off, most) } else { v });
                i += 8;
            }
        }
        return;
    }
    let k6 = (k[6] as i64) as! u64; let k7 = (k[7] as i64) as! u64;
    for j in rows {
        let r = s[at + j * line..at + j * line + by * 7 + words * 8];
        let o = out[to + j * oline..to + j * oline + words * 8];
        var i = 0;
        while i < o.len {
            let v0 = binary::u64le(r, i); let v1 = binary::u64le(r, i + by); let v2 = binary::u64le(r, i + by * 2); let v3 = binary::u64le(r, i + by * 3);
            let v4 = binary::u64le(r, i + by * 4); let v5 = binary::u64le(r, i + by * 5); let v6 = binary::u64le(r, i + by * 6); let v7 = binary::u64le(r, i + by * 7);
            let e = (b + low(v0) * k0 + low(v1) * k1 + low(v2) * k2 + low(v3) * k3 + low(v4) * k4 + low(v5) * k5 + low(v6) * k6 + low(v7) * k7) >> sh;
            let d = (b + high(v0) * k0 + high(v1) * k1 + high(v2) * k2 + high(v3) * k3 + high(v4) * k4 + high(v5) * k5 + high(v6) * k6 + high(v7) * k7) >> sh;
            let v = low(e) | (low(d) << 16);
            ks_vp8::store64(o, i, if most != 0 { limit4(v, off, most) } else { v });
            i += 8;
        }
    }
}
inline fn copy2(p: u8[:], to: i64, ts: i64, h: i64) {
    for j in h { put(p, to + j * ts, get(lanes[..], j * 128)); put(p, to + j * ts + 1, get(lanes[..], j * 128 + 1)); }
}
// The first tap that isn't 0, and how many follow. Kinds 4 and 5 have four.
inline fn taps_of(kind: i64, side: i64) -> i64, i64 {
    if kind == 3 || side <= 4 { return 2, 4; }
    return if kind == 2 { 0 } else { 1 }, if kind == 2 { 8 } else { 6 };
}

// Moves a block by whole pixels and x, y sixteenths. The result goes to pixels
// at `to`, or to one half of `raw` if `which` isn't negative.
fn convolve(p: u8[:], from: i64, fs: i64, w: i64, h: i64, x: i64, y: i64, across: i64, down: i64, to: i64, ts: i64, which: i64, depth: i64) {
    let words = (w + 3) >> 2;
    if (x | y) == 0 {
        if which >= 0 {
            let up: u64 = if depth == 12 { 2 } else { 4 };
            let o = raw[which * 32768..];
            for j in h {
                let r = p[(from + j * fs) * 2..(from + j * fs) * 2 + words * 8];
                for i in words { ks_vp8::store64(o, j * 256 + i * 8, (binary::u64le(r, i * 8) << up) + (LIFT as! u64) * EACH); }
            }
            return;
        }
        for j in h {
            if w == 2 { put(p, to + j * ts, get(p, from + j * fs)); put(p, to + j * ts + 1, get(p, from + j * fs + 1)); continue; }
            var i = 0;
            while i < w { put4(p, to + j * ts + i, get4(p, from + j * fs + i)); i += 4; }
        }
        return;
    }
    let a = first_bits(depth) - 1;
    let c = second_bits(depth, which) - 1;
    let most = if which >= 0 { 0 } else { (((1 << depth) - 1) as! u64) * EACH };
    let tx, nx = taps_of(across, w);
    let ty, ny = taps_of(down, h);
    let kx = kernel_for(across, w, x)[tx..];
    let ky = kernel_for(down, h, y)[ty..];
    if x == 0 || y == 0 {
        let k = if x == 0 { ky } else { kx };
        let n = if x == 0 { ny } else { nx };
        let by = if x == 0 { fs * 2 } else { 2 };
        let at = (if x == 0 { from + (ty - 3) * fs } else { from + tx - 3 }) * 2;
        let half = (1 << a) >> 1;
        if which >= 0 {
            let o = raw[which * 32768..];
            if depth == 8 { filter16(p, at, by, fs * 2, o, 0, 256, words, h, k, n, 32768 + half, a, 16384 * EACH, 0); }
            else { filter32(p, at, by, fs * 2, o, 0, 256, words, h, k, n, (LIFT << a) + half, a, 0, 0); }
            return;
        }
        let round = if x == 0 { 32 } else { 32 + half };
        if w == 2 {
            if depth == 8 { filter16(p, at, by, fs * 2, lanes[..], 0, 256, 1, h, k, n, 16384 + round, 6, 256 * EACH, most); }
            else { filter32(p, at, by, fs * 2, lanes[..], 0, 256, 1, h, k, n, (8192 << 6) + round, 6, 8192 * EACH, most); }
            copy2(p, to, ts, h);
            return;
        }
        if depth == 8 { filter16(p, at, by, fs * 2, p, to * 2, ts * 2, words, h, k, n, 16384 + round, 6, 256 * EACH, most); }
        else { filter32(p, at, by, fs * 2, p, to * 2, ts * 2, words, h, k, n, (8192 << 6) + round, 6, 8192 * EACH, most); }
        return;
    }
    let at = (from + (ty - 3) * fs + tx - 3) * 2;
    let bias = (8192 << a) + ((1 << a) >> 1);
    if depth == 8 { filter16(p, at, 2, fs * 2, lanes[..], 0, 256, words, h + ny - 1, kx, nx, bias, a, 0, 0); }
    else { filter32(p, at, 2, fs * 2, lanes[..], 0, 256, words, h + ny - 1, kx, nx, bias, a, 0, 0); }
    let round = ((1 << c) >> 1) - 8192 * 64;
    if which >= 0 { filter32(lanes[..], 0, 256, 256, raw[which * 32768..], 0, 256, words, h, ky, ny, (LIFT << c) + round, c, 0, 0); return; }
    if w == 2 { filter32(lanes[..], 0, 256, 256, last[..], 0, 256, 1, h, ky, ny, (8192 << c) + round, c, 8192 * EACH, most); for j in h { put(p, to + j * ts, get(last[..], j * 128)); put(p, to + j * ts + 1, get(last[..], j * 128 + 1)); } return; }
    filter32(lanes[..], 0, 256, 256, p, to * 2, ts * 2, words, h, ky, ny, (8192 << c) + round, c, 8192 * EACH, most);
}
// The same from a picture of another size. Positions have 10 bits after the
// point: x and y at the start, then steps.
fn rescale(p: u8[:], from: i64, fs: i64, w: i64, h: i64, x: i64, y: i64, dx: i64, dy: i64, across: i64, down: i64, to: i64, ts: i64, which: i64, depth: i64) {
    let a = first_bits(depth) - 1;
    let c = second_bits(depth, which) - 1;
    let rows = (((h - 1) * dy + 1023) >> 10) + 8;
    for j in rows {
        let line = from + (j - 3) * fs - 3;
        for i in w {
            let at = x + i * dx;
            let kx = kernel_for(across, w, (at >> 6) & 15);
            var sum = (1 << a) >> 1;
            for t in 8 { sum += kx[t] * get(p, line + (at >> 10) + t); }
            steps[j * 128 + i] = (sum >> a) as! i32;
        }
    }
    for j in h {
        let at = y + j * dy;
        let ky = kernel_for(down, h, (at >> 6) & 15);
        let row = at >> 10;
        for i in w {
            var sum = (1 << c) >> 1;
            for t in 8 { sum += (ky[t] as i64) * steps[(row + t) * 128 + i]; }
            let v = sum >> c;
            if which >= 0 { put(raw[..], which * 16384 + j * 128 + i, v + LIFT); }
            else { put(p, to + j * ts + i, clip(v, 0, (1 << depth) - 1)); }
        }
    }
}
// The filters for bent blocks, ready for sums of products by one multiplication:
// the top lane of a product of four lanes is the sum of four products, if the
// taps are in reverse. Two words with four taps each, then four words with the
// taps 0 and 2, 1 and 3, 4 and 6, 5 and 7 in lanes of 32 bits.
var bends: u64[1158] = [0; 1158];
var bends_ready: bool = false;
fn make_bends() {
    bends_ready = true;
    for i in 193 {
        let k = ks_av1_tables::WARP[i * 8..i * 8 + 8];
        for e in 2 {
            var v: u64 = 0;
            for t in 4 { v += ((k[e * 4 + t] as i64) as! u64) << (((3 - t) * 16) as! u64); }
            bends[i * 6 + e] = v;
        }
        for e in 4 {
            let t = (e >> 1) * 4 + (e & 1);
            bends[i * 6 + 2 + e] = ((k[t + 2] as i64) as! u64) + (((k[t] as i64) as! u64) << 32);
        }
    }
}
var span: u8[32] = [0; 32];
// 15 rows of 8 pixels after the first filter, column by column.
var bent: u8[256] = [0; 256];
// Bends 8x8 pixels at x, y of a plane. `m` says where they come from, `r` how
// that changes inside the block. The plane has wide by tall pixels.
fn warp(p: u8[:], plane: i64, ps: i64, wide: i64, tall: i64, m: const i64[:], r: const i64[:], sx: i64, sy: i64, x: i64, y: i64, to: i64, ts: i64, which: i64, depth: i64) {
    if !bends_ready { make_bends(); }
    let mx = (x + 4) << sx;
    let my = (y + 4) << sy;
    let px = (mx * m[2] + my * m[3] + m[0]) >> sx;
    let py = (mx * m[4] + my * m[5] + m[1]) >> sy;
    let ix = px >> 16;
    let iy = py >> 16;
    let a = first_bits(depth);
    let c = second_bits(depth, which);
    let near = depth == 8;
    // How much too high the first results are.
    let lift = if near { 2048 } else { 8192 };
    let bias = if near { ((lift << a) + ((1 << a) >> 1)) as! u64 << 48 | 0x400040004000 } else { ((lift << a) + ((1 << a) >> 1)) as! u64 << 32 | 0x40000000 };
    let within = ix >= 7 && ix + 8 < wide;
    for j in 15 {
        let line = plane + clip(iy + j - 7, 0, tall - 1) * ps;
        if !within { for i in 15 { put(span[..], i, get(p, line + clip(ix + i - 7, 0, wide - 1))); } }
        let s = if within { const_slice(p[(line + ix - 7) * 2..(line + ix + 9) * 2]) } else { const_slice(span[..]) };
        var at = (px & 0xFFFF) - r[0] * 4 + r[1] * (j - 7) + 512 + 65536;
        for i in 8 {
            let k = bends[(at >> 10) * 6..(at >> 10) * 6 + 6];
            let v0 = binary::u64le(s, i * 2);
            let v1 = binary::u64le(s, i * 2 + 8);
            let v = if near { (v0 * k[0] + v1 * k[1] + bias) >> ((48 + a) as! u64) }
                else { (low(v0) * k[2] + high(v0) * k[3] + low(v1) * k[4] + high(v1) * k[5] + bias) >> ((32 + a) as! u64) };
            put(bent[..], i * 16 + j, v as! i64);
            at += r[0];
        }
    }
    // Keeps the sums positive until the end.
    let far = 1 << 24;
    let bias2 = ((far - 128 * lift + ((1 << c) >> 1)) as! u64) << 32 | 0x40000000;
    let back = far >> c;
    for j in 8 {
        var at = (py & 0xFFFF) - r[2] * 4 + r[3] * (j - 4) + 512 + 65536;
        for i in 8 {
            let k = bends[(at >> 10) * 6..(at >> 10) * 6 + 6];
            let v0 = binary::u64le(bent[..], (i * 16 + j) * 2);
            let v1 = binary::u64le(bent[..], (i * 16 + j) * 2 + 8);
            let v = (((low(v0) * k[2] + high(v0) * k[3] + low(v1) * k[4] + high(v1) * k[5] + bias2) >> ((32 + c) as! u64)) as! i64) - back;
            if which >= 0 { put(raw[..], which * 16384 + to + j * 128 + i, v + LIFT); }
            else { put(p, to + j * ts + i, clip(v, 0, (1 << depth) - 1)); }
            at += r[2];
        }
    }
}
inline fn const_slice(p: const u8[:]) -> const u8[:] { return p; }

// Makes one of the two predictions, with weights out of 16.
fn blend(p: u8[:], to: i64, ts: i64, w: i64, h: i64, a: i64, c: i64, depth: i64) {
    let n = 4 + (if depth == 12 { 2 } else { 4 });
    let most = (((1 << depth) - 1) as! u64) * EACH;
    let off = ((LIFT * 16) >> n) as! u64 * EACH;
    let half = ((1 << (n - 1)) as! u64) * 0x0000000100000001;
    let sh = n as! u64;
    let m0 = a as! u64;
    let m1 = c as! u64;
    let even = a == 8 && depth == 8;
    for j in h {
        let r = raw[j * 256..j * 256 + 256];
        let q = raw[j * 256 + 32768..j * 256 + 32768 + 256];
        var i = 0;
        while i < w {
            let x = binary::u64le(r, i * 2);
            let y = binary::u64le(q, i * 2);
            var v: u64 = 0;
            if even { v = ((x + y + 16 * EACH) >> 5) & (0x07FF * EACH); }
            else {
                v = low((low(x) * m0 + low(y) * m1 + half) >> sh) | (low((high(x) * m0 + high(y) * m1 + half) >> sh) << 16);
            }
            v = limit4(v, off, most);
            if w == 2 { put(p, to + j * ts, (v & 0xFFFF) as! i64); put(p, to + j * ts + 1, ((v >> 16) & 0xFFFF) as! i64); }
            else { put4(p, to + j * ts + i, v); }
            i += 4;
        }
    }
}
inline fn mask_at(i: i64, j: i64, sx: i64, sy: i64) -> i64 {
    let at = ((j << sy) * 128) + (i << sx);
    if sx == 0 { return mask[at]; }
    let v = (mask[at] as i64) + mask[at + 1];
    if sy == 0 { return (v + 1) >> 1; }
    return (v + mask[at + 128] + mask[at + 129] + 2) >> 2;
}
fn blend_masked(p: u8[:], to: i64, ts: i64, w: i64, h: i64, sx: i64, sy: i64, depth: i64) {
    let n = if depth == 12 { 2 } else { 4 };
    for j in h { for i in w {
        let m = mask_at(i, j, sx, sy);
        let v = ((get(raw[..], j * 128 + i) * m + get(raw[..], 16384 + j * 128 + i) * (64 - m)) >> 6) - LIFT;
        put(p, to + j * ts + i, clip((v + (1 << (n - 1))) >> n, 0, (1 << depth) - 1));
    } }
}
// Takes from the pixels at `from` what the mask leaves of those at `to`.
fn mix(p: u8[:], to: i64, ts: i64, from: i64, fs: i64, w: i64, h: i64, sx: i64, sy: i64) {
    for j in h { for i in w {
        let m = mask_at(i, j, sx, sy);
        put(p, to + j * ts + i, (get(p, to + j * ts + i) * m + get(p, from + j * fs + i) * (64 - m) + 32) >> 6);
    } }
}
// Where the two predictions differ more, the first one counts more.
fn mask_by_difference(w: i64, h: i64, inverse: bool, depth: i64) {
    let n = depth - 8 + (if depth == 12 { 2 } else { 4 });
    for j in h { for i in w {
        let far = (size_of(get(raw[..], j * 128 + i) - get(raw[..], 16384 + j * 128 + i)) + (1 << (n - 1))) >> n;
        let m = smaller((far >> 4) + 38, 64);
        mask[j * 128 + i] = (if inverse { 64 - m } else { m }) as! u8;
    } }
}
// How much a prediction from inside the picture counts, by the distance.
const FADE: i64[32] = [60,52,45,39,34,30,26,22,19,17,15,13,11,10,8,7,6,6,5,4,4,3,3,2,2,2,2,1,1,1,1,1];
fn mask_fading(w: i64, h: i64, mode: i64) {
    let step = 32 / larger(w, h);
    for j in h { for i in w {
        mask[j * 128 + i] = (match mode { 0 => 32, 1 => FADE[j * step], 2 => FADE[i * step], _ => FADE[smaller(i, j) * step] }) as! u8;
    } }
}
// Six directions of wedges, 64 by 64 each.
var wedges: u8[24576] = [0; 24576];
var wedges_ready: bool = false;
const WEDGE_STEP: i64[8] = [0,2,7,21,43,57,62,64];
const WEDGE_ODD: i64[10] = [0,1,2,6,18,37,53,60,63,64];
const WEDGE_EVEN: i64[10] = [0,0,1,4,11,27,46,58,62,63];
// The direction and the place, in eighths, of the 16 wedges for tall, wide and
// square blocks: 100 times the direction, 10 times x, y.
const WEDGE_BOOK: i64[48] = [
    244,344,444,544, 42,44,46,144, 242,246,542,546, 324,364,424,464,
    244,344,444,544, 124,144,164,44, 242,246,542,546, 324,364,424,464,
    244,344,444,544, 42,46,124,164, 242,246,542,546, 324,364,424,464
];
fn make_wedges() {
    wedges_ready = true;
    for y in 64 { for x in 64 {
        let straight = WEDGE_STEP[clip(x - 28, 0, 7)];
        // Every two rows the edge moves by one.
        let i = x + (y >> 1);
        let slope = if (y & 1) != 0 { WEDGE_ODD[clip(i - 42, 0, 9)] } else { if i > 51 { 64 } else { WEDGE_EVEN[clip(i - 42, 0, 9)] } };
        wedges[4096 + y * 64 + x] = straight as! u8;
        wedges[x * 64 + y] = straight as! u8;
        wedges[3 * 4096 + y * 64 + x] = slope as! u8;
        wedges[2 * 4096 + x * 64 + y] = slope as! u8;
        wedges[4 * 4096 + y * 64 + 63 - x] = (64 - slope) as! u8;
        wedges[5 * 4096 + (63 - x) * 64 + y] = (64 - slope) as! u8;
    } }
}
fn mask_wedge(w: i64, h: i64, index: i64, sign: i64) {
    if !wedges_ready { make_wedges(); }
    let shape = if h > w { 0 } else if h < w { 1 } else { 2 };
    let e = WEDGE_BOOK[shape * 16 + index];
    let from = (e / 100) * 4096 + (32 - ((e % 10) * h >> 3)) * 64 + 32 - (((e / 10) % 10) * w >> 3);
    // Which of them count as the other sign depends on the size.
    let turned = match w * 100 + h {
        808 => 0xBBFF, 816 => 0xBBEF, 832 => 0xBAEF, 1608 => 0xBBEF, 1616 => 0xBBFF,
        1632 => 0xBBEF, 3208 => 0xABEF, 3216 => 0xBBEF, _ => 0xBBFF,
    };
    let own = ((turned >> index) & 1) == sign;
    for j in h { for i in w {
        let v = wedges[from + j * 64 + i];
        mask[j * 128 + i] = if own { v } else { 64 - v };
    } }
}
// Fades a neighbour's prediction in, from the top or from the left.
fn overlap(p: u8[:], to: i64, ts: i64, from: i64, fs: i64, w: i64, h: i64, down: bool) {
    let m = ks_av1_tables::OBMC_MASK[(if down { h } else { w }) - 2..];
    for j in h { for i in w {
        let v: i64 = m[if down { j } else { i }];
        put(p, to + j * ts + i, (get(p, to + j * ts + i) * v + get(p, from + j * fs + i) * (64 - v) + 32) >> 6);
    } }
}

// Filters for whole pictures.

// Four lanes of 16 bits each, with values below 0x8000. Masks are bit 15 of
// each lane until `whole` widens them.
inline fn whole(m: u64) -> u64 { return m | (m - (m >> 15)); }
inline fn near(a: u64, b: u64, by: u64) -> u64 { return ((a + by) | TOP) - b & ((b + by) | TOP) - a; }
inline fn pick(m: u64, a: u64, b: u64) -> u64 { return b ^ ((a ^ b) & m); }
inline fn gap(a: u64, b: u64) -> u64 {
    let d = (a | TOP) - b;
    let m = d & TOP;
    return ((d & (m - (m >> 15))) << 1) + b - a;
}
inline fn cross(a: u64, b: u64, s: u64, m: u64) -> u64, u64 {
    let t = ((a >> s) ^ b) & m;
    return a ^ (t << s), b ^ t;
}
// Turns four rows of four into columns.
inline fn turned(a: u64, b: u64, c: u64, d: u64) -> u64, u64, u64, u64 {
    let a0, b0 = cross(a, b, 16, HALF);
    let c0, d0 = cross(c, d, 16, HALF);
    let a1, c1 = cross(a0, c0, 32, 0xFFFFFFFF);
    let b1, d1 = cross(b0, d0, 32, 0xFFFFFFFF);
    return a1, b1, c1, d1;
}

// Smooths four pixels along an edge between transforms, which stands or lies.
// At most `reach` pixels on each side are looked at: 2, 3 (chroma), 4 or 7.
fn smooth_edge(p: u8[:], at: i64, stride: i64, lying: bool, reach: i64, level: i64, sharp: i64, depth: i64) {
    let up = depth - 8;
    let cut = if sharp > 0 { smaller(level >> (if sharp > 4 { 2 } else { 1 }), 9 - sharp) } else { level };
    let inner = ((larger(cut, 1) << up) as! u64) * EACH;
    let outer = (((2 * (level + 2) + larger(cut, 1)) << up) as! u64) * EACH;
    let steep = (((level >> 4) << up) as! u64) * EACH;
    let flat = ((1 << up) as! u64) * EACH;
    let top = (((1 << depth) - 1) as! u64) * EACH;
    let half = ((128 << up) as! u64) * EACH;
    var p3: u64 = 0; var p2: u64 = 0; var p1: u64 = 0; var p0: u64 = 0;
    var q0: u64 = 0; var q1: u64 = 0; var q2: u64 = 0; var q3: u64 = 0;
    if lying {
        p1 = get4(p, at - 2 * stride); p0 = get4(p, at - stride); q0 = get4(p, at); q1 = get4(p, at + stride);
        if reach > 2 { p2 = get4(p, at - 3 * stride); q2 = get4(p, at + 2 * stride); }
        if reach > 3 { p3 = get4(p, at - 4 * stride); q3 = get4(p, at + 3 * stride); }
    } else {
        p3, p2, p1, p0 = turned(get4(p, at - 4), get4(p, at + stride - 4), get4(p, at + 2 * stride - 4), get4(p, at + 3 * stride - 4));
        q0, q1, q2, q3 = turned(get4(p, at), get4(p, at + stride), get4(p, at + 2 * stride), get4(p, at + 3 * stride));
    }
    var on = near(p1, p0, inner) & near(q1, q0, inner) & (((outer | TOP) - gap(p0, q0) * 2) - ((gap(p1, q1) >> 1) & (0x7FFF * EACH))) & TOP;
    if reach > 2 { on &= near(p2, p1, inner) & near(q2, q1, inner); }
    if reach > 3 { on &= near(p3, p2, inner) & near(q3, q2, inner); }
    if on == 0 { return; }
    var even: u64 = 0;
    if reach > 2 {
        even = near(p1, p0, flat) & near(q1, q0, flat) & near(p2, p0, flat) & near(q2, q0, flat) & on;
        if reach > 3 { even &= near(p3, p0, flat) & near(q3, q0, flat); }
    }
    var n2 = p2;
    var n1 = p1;
    var n0 = p0;
    var o0 = q0;
    var o1 = q1;
    var o2 = q2;
    if even != on {
        let calm = near(p1, p0, steep) & near(q1, q0, steep) & TOP;
        let m = whole(calm);
        // Differences are kept `half` too high.
        let c = pick(m, half, limit4(p1 + 0x4000 * EACH - q1, 0x4000 * EACH - half, top));
        let a = q0 * 3 + 0x4000 * EACH + c - p0 * 3;
        let a1 = (limit4(a + 4 * EACH, 0x4000 * EACH, top) >> 3) & (0x1FFF * EACH);
        let a2 = (limit4(a + 3 * EACH, 0x4000 * EACH, top) >> 3) & (0x1FFF * EACH);
        let b1 = half >> 3;
        let b3 = half >> 4;
        let a3 = ((a1 + EACH) >> 1) & (0x7FFF * EACH);
        let some = whole(on);
        n0 = pick(some, limit4(p0 + a2, b1, top), p0);
        o0 = pick(some, limit4(q0 + b1 + 0x1000 * EACH - a1, 0x1000 * EACH, top), q0);
        n1 = pick(some & m, limit4(p1 + a3, b3, top), p1);
        o1 = pick(some & m, limit4(q1 + b3 + 0x1000 * EACH - a3, 0x1000 * EACH, top), q1);
    }
    if even != 0 {
        let m = whole(even);
        let r = 4 * EACH;
        let keep = 0x1FFF * EACH;
        if reach == 3 {
            n1 = pick(m, ((3 * p2 + 2 * (p1 + p0) + q0 + r) >> 3) & keep, n1);
            n0 = pick(m, ((p2 + 2 * (p1 + p0 + q0) + q1 + r) >> 3) & keep, n0);
            o0 = pick(m, ((p1 + 2 * (p0 + q0 + q1) + q2 + r) >> 3) & keep, o0);
            o1 = pick(m, ((p0 + 2 * (q0 + q1) + 3 * q2 + r) >> 3) & keep, o1);
        } else {
            n2 = pick(m, ((3 * p3 + 2 * p2 + p1 + p0 + q0 + r) >> 3) & keep, n2);
            n1 = pick(m, ((2 * p3 + p2 + 2 * p1 + p0 + q0 + q1 + r) >> 3) & keep, n1);
            n0 = pick(m, ((p3 + p2 + p1 + 2 * p0 + q0 + q1 + q2 + r) >> 3) & keep, n0);
            o0 = pick(m, ((p2 + p1 + p0 + 2 * q0 + q1 + q2 + q3 + r) >> 3) & keep, o0);
            o1 = pick(m, ((p1 + p0 + q0 + 2 * q1 + q2 + 2 * q3 + r) >> 3) & keep, o1);
            o2 = pick(m, ((p0 + q0 + q1 + 2 * q2 + 3 * q3 + r) >> 3) & keep, o2);
        }
        if reach == 7 {
            var p7: u64 = 0; var p6: u64 = 0; var p5: u64 = 0; var p4: u64 = 0;
            var q4: u64 = 0; var q5: u64 = 0; var q6: u64 = 0; var q7: u64 = 0;
            if lying {
                p4 = get4(p, at - 5 * stride); p5 = get4(p, at - 6 * stride); p6 = get4(p, at - 7 * stride);
                q4 = get4(p, at + 4 * stride); q5 = get4(p, at + 5 * stride); q6 = get4(p, at + 6 * stride);
            } else {
                p7, p6, p5, p4 = turned(get4(p, at - 8), get4(p, at + stride - 8), get4(p, at + 2 * stride - 8), get4(p, at + 3 * stride - 8));
                q4, q5, q6, q7 = turned(get4(p, at + 4), get4(p, at + stride + 4), get4(p, at + 2 * stride + 4), get4(p, at + 3 * stride + 4));
            }
            let far = near(p4, p0, flat) & near(q4, q0, flat) & near(p5, p0, flat) & near(q5, q0, flat) & near(p6, p0, flat) & near(q6, q0, flat) & even;
            if far != 0 {
                let m = whole(far);
                let r = 8 * EACH;
                let keep = 0x0FFF * EACH;
                let n5 = pick(m, ((p6 * 7 + (p5 + p4) * 2 + p3 + p2 + p1 + p0 + q0 + r) >> 4) & keep, p5);
                let n4 = pick(m, ((p6 * 5 + (p5 + p4 + p3) * 2 + p2 + p1 + p0 + q0 + q1 + r) >> 4) & keep, p4);
                let n3 = pick(m, ((p6 * 4 + p5 + (p4 + p3 + p2) * 2 + p1 + p0 + q0 + q1 + q2 + r) >> 4) & keep, p3);
                n2 = pick(m, ((p6 * 3 + p5 + p4 + (p3 + p2 + p1) * 2 + p0 + q0 + q1 + q2 + q3 + r) >> 4) & keep, n2);
                n1 = pick(m, ((p6 * 2 + p5 + p4 + p3 + (p2 + p1 + p0) * 2 + q0 + q1 + q2 + q3 + q4 + r) >> 4) & keep, n1);
                n0 = pick(m, ((p6 + p5 + p4 + p3 + p2 + (p1 + p0 + q0) * 2 + q1 + q2 + q3 + q4 + q5 + r) >> 4) & keep, n0);
                o0 = pick(m, ((p5 + p4 + p3 + p2 + p1 + (p0 + q0 + q1) * 2 + q2 + q3 + q4 + q5 + q6 + r) >> 4) & keep, o0);
                o1 = pick(m, ((p4 + p3 + p2 + p1 + p0 + (q0 + q1 + q2) * 2 + q3 + q4 + q5 + q6 * 2 + r) >> 4) & keep, o1);
                o2 = pick(m, ((p3 + p2 + p1 + p0 + q0 + (q1 + q2 + q3) * 2 + q4 + q5 + q6 * 3 + r) >> 4) & keep, o2);
                let o3 = pick(m, ((p2 + p1 + p0 + q0 + q1 + (q2 + q3 + q4) * 2 + q5 + q6 * 4 + r) >> 4) & keep, q3);
                let o4 = pick(m, ((p1 + p0 + q0 + q1 + q2 + (q3 + q4 + q5) * 2 + q6 * 5 + r) >> 4) & keep, q4);
                let o5 = pick(m, ((p0 + q0 + q1 + q2 + q3 + (q4 + q5) * 2 + q6 * 7 + r) >> 4) & keep, q5);
                p3 = n3;
                q3 = o3;
                if lying {
                    put4(p, at - 6 * stride, n5); put4(p, at - 5 * stride, n4); put4(p, at - 4 * stride, n3);
                    put4(p, at + 3 * stride, o3); put4(p, at + 4 * stride, o4); put4(p, at + 5 * stride, o5);
                } else {
                    let a, b, c, d = turned(p7, p6, n5, n4);
                    put4(p, at - 8, a); put4(p, at + stride - 8, b); put4(p, at + 2 * stride - 8, c); put4(p, at + 3 * stride - 8, d);
                    let e, g, h, i = turned(o4, o5, q6, q7);
                    put4(p, at + 4, e); put4(p, at + stride + 4, g); put4(p, at + 2 * stride + 4, h); put4(p, at + 3 * stride + 4, i);
                }
            }
        }
    }
    if lying {
        put4(p, at - 2 * stride, n1); put4(p, at - stride, n0); put4(p, at, o0); put4(p, at + stride, o1);
        if reach > 3 { put4(p, at - 3 * stride, n2); put4(p, at + 2 * stride, o2); }
        return;
    }
    let a, b, c, d = turned(p3, n2, n1, n0);
    put4(p, at - 4, a); put4(p, at + stride - 4, b); put4(p, at + 2 * stride - 4, c); put4(p, at + 3 * stride - 4, d);
    let e, g, h, i = turned(o0, o1, o2, q3);
    put4(p, at, e); put4(p, at + stride, g); put4(p, at + 2 * stride, h); put4(p, at + 3 * stride, i);
}

// The direction of the edges in 8x8 pixels, and how clear it is.
const SHARE: i64[8] = [840, 420, 280, 210, 168, 140, 120, 105];
inline fn flipped(v: u64) -> u64 {
    let x = (v >> 32) | (v << 32);
    return ((x >> 16) & HALF) | ((x & HALF) << 16);
}
// Adds eight lanes to 16, from lane n on.
inline fn add_shifted(t: u64[:], n: i64, a: u64, b: u64) {
    let o = n >> 2;
    let s = ((n & 3) * 16) as! u64;
    t[o] += a << s;
    t[o + 1] += (b << s) | ((a >> 1) >> (63 - s));
    t[o + 2] += (b >> 1) >> (63 - s);
}
fn direction(p: const u8[:], at: i64, stride: i64, depth: i64) -> i64, i64 {
    // 15 sums of up to 8 pixels for each direction, in lanes.
    var t: u64[32] = [0; 32];
    var sums: i64[128] = [0; 128];
    let keep = 0x00FF * EACH;
    let down = (depth - 8) as! u64;
    for i in 8 {
        let v0 = (get4(p, at + i * stride) >> down) & keep;
        let v1 = (get4(p, at + i * stride + 4) >> down) & keep;
        add_shifted(t[0..4], i, v0, v1);
        add_shifted(t[16..20], i, flipped(v1), flipped(v0));
        let h = i >> 1;
        add_shifted(t[20..24], 3 - h, v0, v1);
        add_shifted(t[28..32], h, v0, v1);
        t[24] += v0;
        t[25] += v1;
        // Pairs of neighbours.
        let e0 = (v0 & HALF) + ((v0 >> 16) & HALF);
        let e1 = (v1 & HALF) + ((v1 >> 16) & HALF);
        let e = ((e0 | (e0 >> 16)) & 0xFFFFFFFF) | (((e1 | (e1 >> 16)) & 0xFFFFFFFF) << 32);
        add_shifted(t[4..8], i, e, 0);
        add_shifted(t[12..16], i, flipped(e), 0);
        let r = (e & HALF) + ((e >> 16) & HALF);
        sums[32 + i] = ((r + (r >> 32)) & 0xFFFF) as! i64 - 1024;
    }
    for i in 32 {
        if i >= 8 && i < 12 { continue; }
        let v = t[i];
        for k in 4 { sums[i * 4 + k] = ((v >> ((k * 16) as! u64)) & 0xFFFF) as! i64; }
    }
    for i in 8 { sums[96 + i] -= 1024; }
    for i in 15 { let n = 128 * (8 - size_of(i - 7)); sums[i] -= n; sums[64 + i] -= n; }
    for i in 11 { let n = 128 * smaller(8, 2 * smaller(i + 1, 11 - i)); sums[16 + i] -= n; sums[48 + i] -= n; sums[80 + i] -= n; sums[112 + i] -= n; }
    var cost: i64[8] = [0; 8];
    for i in 8 {
        cost[2] += sums[32 + i] * sums[32 + i] * 105;
        cost[6] += sums[96 + i] * sums[96 + i] * 105;
    }
    for d in 2 {
        let s = sums[d * 64..d * 64 + 15];
        for i in 7 { cost[d * 4] += (s[i] * s[i] + s[14 - i] * s[14 - i]) * SHARE[i]; }
        cost[d * 4] += s[7] * s[7] * 105;
    }
    for d in 4 {
        let s = sums[16 + d * 32..31 + d * 32];
        for j in 5 { cost[d * 2 + 1] += s[3 + j] * s[3 + j] * 105; }
        for j in 3 { cost[d * 2 + 1] += (s[j] * s[j] + s[10 - j] * s[10 - j]) * SHARE[2 * j + 1]; }
    }
    var best = 0;
    for i in 8 { if cost[i] > cost[best] { best = i; } }
    return best, (cost[best] - cost[(best + 4) & 7]) >> 10;
}
// Down and across to the two pixels in each direction.
const WAYS: i64[32] = [-1,1,-2,2, 0,1,-1,2, 0,1,0,2, 0,1,1,2, 1,1,2,2, 1,0,2,1, 1,0,2,0, 1,0,2,-1];
inline fn pulled(v: i64, strength: i64, damping: i64) -> i64 {
    let a = size_of(v);
    let r = clip(strength - (a >> damping), 0, a);
    return if v < 0 { -r } else { r };
}
inline fn log_of(v: i64) -> i64 { return 63 - (clz(v as! u64) as! i64); }
// The pixels of a block with two more around it as bytes, 16 a row, and which
// of them are in the picture.
var hold: u8[208] = [0; 208];
var inside: u8[208] = [0; 208];
const ONES: u64 = 0x0101010101010101;
const TOPS: u64 = 0x8080808080808080;
inline fn packed(v: u64) -> u64 {
    let x = (v | (v >> 8)) & HALF;
    return (x | (x >> 16)) & 0xFFFFFFFF;
}
// Pixels in one byte each, without their `up` lowest bits.
fn narrow(p: const u8[:], at: i64, up: u64, o: u8[:]) {
    let keep = 0x00FF * EACH;
    var i = 0;
    while i + 8 <= o.len {
        ks_vp8::store64(o, i, packed((get4(p, at + i) >> up) & keep) | (packed((get4(p, at + i + 4) >> up) & keep) << 32));
        i += 8;
    }
    while i < o.len { o[i] = (get(p, at + i) >> up) as! u8; i += 1; }
}
inline fn unpacked(v: u64) -> u64 {
    let x = (v | (v << 16)) & HALF;
    return (x | (x << 8)) & 0x00FF00FF00FF00FF;
}
// How far eight pixels are drawn towards others: the strength less the
// distance without its low bits, but no more than the distance. Subtracted
// where the others are smaller. Distances from 128 on never count. Also tells
// which ones are 15 or more above, and below.
inline fn pulled8(v: u64, q: u64, top: u64, damp: u64, keep: u64) -> u64, u64, u64 {
    let d = (q | TOPS) - (v & ~TOPS);
    let x = d ^ (~(q ^ v) & TOPS);
    let less = ((~q & v) | ((~q | v) & x)) & TOPS;
    let one = less >> 7;
    let under = (less << 1) - one;
    let far = (x ^ under) + one;
    let near = far & ~TOPS;
    let e = top - ((near >> damp) & keep);
    let g = e & ~far & TOPS;
    let want = e & (g - (g >> 7));
    let f = (far | TOPS) - want;
    let m = f & TOPS;
    let r = near - (f & (m - (m >> 7)));
    let much = ((near + 113 * ONES) | far) & TOPS;
    return r - ((r & under) << 1), much & ~less, much & less;
}
inline fn eight(s: const u8[:], at: i64, slim: bool) -> u64 {
    // Narrow blocks take two rows at once.
    if slim { return (binary::u32le(s, at) as u64) | ((binary::u32le(s, at + 16) as u64) << 32); }
    return binary::u64le(s, at);
}
inline fn held(at: i64, v: u64, edge: bool, slim: bool) -> u64 {
    let q = eight(hold[..], at, slim);
    if !edge { return q; }
    let on = eight(inside[..], at, slim);
    return (q & on) | (v & ~on);
}
inline fn larger4(a: u64, b: u64) -> u64 {
    let d = (a | TOP) - b;
    let m = d & TOP;
    return b + (d & (m - (m >> 15)));
}
inline fn smaller4(a: u64, b: u64) -> u64 {
    let d = (a | TOP) - b;
    let m = d & TOP;
    return a - (d & (m - (m >> 15)));
}
// Takes small steps out of w by h pixels at x, y of a plane with wide by high
// pixels, from one store into another with the same strides.
fn clean(p: const u8[:], from: i64, out: u8[:], to: i64, stride: i64, x: i64, y: i64, w: i64, h: i64, wide: i64, high: i64, strong: i64, weak: i64, damping: i64, way: i64, depth: i64) {
    if depth > 8 { clean_deep(p, from, out, to, stride, x, y, w, h, wide, high, strong, weak, damping, way, depth); return; }
    let edge = x == 0 || y == 0 || x + w >= wide || y + h >= high;
    let at = from + y * stride + x;
    if !edge {
        for j in h + 4 {
            let r = p[(at + (j - 2) * stride - 2) * 2..(at + (j - 2) * stride + 10) * 2];
            let o = hold[j * 16..j * 16 + 16];
            ks_vp8::store64(o, 0, packed(binary::u64le(r, 0)) | (packed(binary::u64le(r, 8)) << 32));
            ks_vp8::store64(o, 8, packed(binary::u64le(r, 16)));
        }
    } else {
        for j in h + 4 { for i in 12 {
            let yy = y + j - 2;
            let xx = x + i - 2;
            let on = yy >= 0 && yy < high && xx >= 0 && xx < wide;
            inside[j * 16 + i] = if on { 255 } else { 0 };
            hold[j * 16 + i] = if on { get(p, from + yy * stride + xx) as! u8 } else { 0 };
        } }
    }
    let damp1 = (if strong > 0 { larger(0, damping - log_of(strong)) } else { 0 }) as! u64;
    let damp2 = (if weak > 0 { larger(0, damping - log_of(weak)) } else { 0 }) as! u64;
    let keep1 = (0xFF >> damp1) * ONES;
    let keep2 = (0xFF >> damp2) * ONES;
    let top1 = (strong as! u64) * ONES | TOPS;
    let top2 = (weak as! u64) * ONES | TOPS;
    let odd = (strong & 1) != 0;
    let a0 = WAYS[way * 4] * 16 + WAYS[way * 4 + 1];
    let a1 = WAYS[way * 4 + 2] * 16 + WAYS[way * 4 + 3];
    let d1 = (way + 2) & 7;
    let d2 = (way + 6) & 7;
    let b0 = WAYS[d1 * 4] * 16 + WAYS[d1 * 4 + 1];
    let b1 = WAYS[d1 * 4 + 2] * 16 + WAYS[d1 * 4 + 3];
    let c0 = WAYS[d2 * 4] * 16 + WAYS[d2 * 4 + 1];
    let c1 = WAYS[d2 * 4 + 2] * 16 + WAYS[d2 * 4 + 3];
    let times: u64 = if odd { 3 } else { 2 };
    let slim = w == 4;
    var j = 0;
    while j < h {
        let here = j * 16 + 34;
        let v = eight(hold[..], here, slim);
        // Each at most 90 away from 128, as the strengths are at most 15 and 4.
        var one = TOPS;
        var two = TOPS;
        var above: u64 = 0;
        var below: u64 = 0;
        if strong != 0 {
            let s0, u0, l0 = pulled8(v, held(here + a0, v, edge, slim), top1, damp1, keep1);
            let s1, u1, l1 = pulled8(v, held(here - a0, v, edge, slim), top1, damp1, keep1);
            let s2, u2, l2 = pulled8(v, held(here + a1, v, edge, slim), top1, damp1, keep1);
            let s3, u3, l3 = pulled8(v, held(here - a1, v, edge, slim), top1, damp1, keep1);
            one += (if odd { s0 + s1 } else { (s0 + s1) << 1 }) + s2 + s3;
            above = u0 | u1 | u2 | u3;
            below = l0 | l1 | l2 | l3;
        }
        if weak != 0 {
            let s0, u0, l0 = pulled8(v, held(here + b0, v, edge, slim), top2, damp2, keep2);
            let s1, u1, l1 = pulled8(v, held(here - b0, v, edge, slim), top2, damp2, keep2);
            let s2, u2, l2 = pulled8(v, held(here + b1, v, edge, slim), top2, damp2, keep2);
            let s3, u3, l3 = pulled8(v, held(here - b1, v, edge, slim), top2, damp2, keep2);
            let s4, u4, l4 = pulled8(v, held(here + c0, v, edge, slim), top2, damp2, keep2);
            let s5, u5, l5 = pulled8(v, held(here - c0, v, edge, slim), top2, damp2, keep2);
            let s6, u6, l6 = pulled8(v, held(here + c1, v, edge, slim), top2, damp2, keep2);
            let s7, u7, l7 = pulled8(v, held(here - c1, v, edge, slim), top2, damp2, keep2);
            two += ((s0 + s1 + s4 + s5) << 1) + s2 + s3 + s6 + s7;
            above |= u0 | u1 | u2 | u3 | u4 | u5 | u6 | u7;
            below |= l0 | l1 | l2 | l3 | l4 | l5 | l6 | l7;
        }
        let line = (to + (y + j) * stride + x) * 2;
        for half in 2 {
            let sh = (half * 32) as! u64;
            let low = unpacked((v >> sh) & 0xFFFFFFFF);
            // Bit 15 says that the sum isn't negative.
            let sum = unpacked((one >> sh) & 0xFFFFFFFF) * times + unpacked((two >> sh) & 0xFFFFFFFF) + (0x8000 - 128 * times - 128) * EACH;
            var r = low + (((sum + 7 * EACH + ((sum >> 15) & EACH)) >> 4) & (0x0FFF * EACH));
            // Steps of up to 14 can only leave the range of the pixels around
            // where none of those is further away.
            if strong != 0 && weak != 0 {
                let up = (sum & TOP) >> 8;
                let a = unpacked((above >> sh) & 0xFFFFFFFF);
                let b = unpacked((below >> sh) & 0xFFFFFFFF);
                if ((a & up) | (b & ~up & (0x80 * EACH))) != 0x80 * EACH {
                    var most = low;
                    var least = low;
                    for e in 12 {
                        let o = match e >> 1 { 0 => a0, 1 => a1, 2 => b0, 3 => b1, 4 => c0, _ => c1 };
                        let q = unpacked((held(here + (if (e & 1) != 0 { -o } else { o }), v, edge, slim) >> sh) & 0xFFFFFFFF);
                        most = larger4(most, q);
                        least = smaller4(least, q);
                    }
                    r = smaller4(larger4(r, least + 2048 * EACH), most + 2048 * EACH);
                }
            }
            ks_vp8::store64(out, line + half * (if slim { stride * 2 } else { 8 }), r & (0xFF * EACH));
        }
        j += if slim { 2 } else { 1 };
    }
}
fn clean_deep(p: const u8[:], from: i64, out: u8[:], to: i64, stride: i64, x: i64, y: i64, w: i64, h: i64, wide: i64, high: i64, strong: i64, weak: i64, damping: i64, way: i64, depth: i64) {
    let up = depth - 8;
    let damp1 = if strong > 0 { larger(0, damping - log_of(strong)) } else { 0 };
    let damp2 = if weak > 0 { larger(0, damping - log_of(weak)) } else { 0 };
    let odd = (strong >> up) & 1;
    for j in h { for i in w {
        let at = (y + j) * stride + x + i;
        let v = get(p, from + at);
        var sum = 0;
        var most = v;
        var least = v;
        for e in 12 {
            // Four pixels in the direction, eight in the two beside it.
            let n = e & 1;
            let side = e >> 2;
            if (if side == 0 { strong } else { weak }) == 0 { continue; }
            let d = (way + (match side { 0 => 0, 1 => 2, _ => 6 })) & 7;
            let sign = if (e & 2) != 0 { -1 } else { 1 };
            let yy = y + j + sign * WAYS[d * 4 + n * 2];
            let xx = x + i + sign * WAYS[d * 4 + n * 2 + 1];
            if yy < 0 || yy >= high || xx < 0 || xx >= wide { continue; }
            let q = get(p, from + yy * stride + xx);
            most = larger(most, q);
            least = smaller(least, q);
            if side == 0 { sum += pulled(q - v, strong, damp1) * (if odd != 0 { 3 } else { 4 - 2 * n }); }
            else { sum += pulled(q - v, weak, damp2) * (2 - n); }
        }
        put(out, to + at, clip(v + ((8 + sum - (sum < 0) as i64) >> 4), least, most));
    } }
}

// Makes rows wider, in place.
var row: i64[2056] = [0; 2056];
fn widen(p: u8[:], at: i64, stride: i64, high: i64, have: i64, w0: i64, w1: i64, depth: i64) {
    let step = ((w0 << 14) + (w1 >> 1)) / w1;
    let miss = w1 * step - (w0 << 14);
    let first = (-((w1 - w0) << 13) + (w1 >> 1)) / w1 + 128 - miss / 2;
    for j in high {
        let line = at + j * stride;
        for i in have { row[i] = get(p, line + i); }
        var x = (first & 16383) - 16384;
        for i in w1 {
            let k = ks_av1_tables::UPSCALE[((x & 16383) >> 8) * 8..((x & 16383) >> 8) * 8 + 8];
            let px = (x >> 14) - 3;
            var sum = 64;
            for t in 8 { sum += k[t] * row[clip(px + t, 0, have - 1)]; }
            put(p, line + i, clip(sum >> 7, 0, (1 << depth) - 1));
            x += step;
        }
    }
}

// Restoring: up to 64 by 64 pixels with three more around them, 72 a row and two
// bytes each.
const WIDE: i64 = 72;
var stripe: u8[10080] = [0; 10080];
var between: u8[10080] = [0; 10080];
var moved0: i32[4608] = [0; 4608];
var moved1: i32[4608] = [0; 4608];

// Fills `stripe` for w by h pixels at x, y. Rows up to two beyond the stripe
// come from `raw`, which CDEF hasn't changed.
fn take_stripe(p: const u8[:], from: i64, raw: const u8[:], other: i64, stride: i64, x: i64, y: i64, w: i64, h: i64, top: i64, bottom: i64, wide: i64, high: i64) {
    for j in h + 6 {
        let yy = clip(y + j - 3, 0, high - 1);
        if yy >= top && yy <= bottom { take_row(p, from + yy * stride, j, x, w, wide); }
        else { take_row(raw, other + clip(yy, top - 2, bottom + 2) * stride, j, x, w, wide); }
    }
}
fn take_row(p: const u8[:], line: i64, j: i64, x: i64, w: i64, wide: i64) {
    let o = stripe[j * WIDE * 2..j * WIDE * 2 + WIDE * 2];
    var i = if x == 0 { 3 } else { 0 };
    let end = smaller(w + 6, wide - x + 3);
    while i + 4 <= end { ks_vp8::store64(o, i * 2, get4(p, line + x + i - 3)); i += 4; }
    while i < end { put(o, i, get(p, line + x + i - 3)); i += 1; }
    if x == 0 { let v = get(p, line); for k in 3 { put(o, k, v); } }
    if end < w + 6 { let v = get(p, line + wide - 1); while i < w + 6 { put(o, i, v); i += 1; } }
}
// Like limit4, for two lanes of 32 bits. `most` has to be all ones.
inline fn limit2(v: u64, off: u64, most: u64) -> u64 {
    let a = v + (0x8000000080000000 - off);
    let m = (a & 0x8000000080000000) >> 31;
    let e = a & ((m << 31) - m);
    let o = ((e + (0x7FFFFFFF7FFFFFFF - most)) & 0x8000000080000000) >> 31;
    return (e | ((o << 31) - o)) & most;
}
// Seven taps, the same on both sides.
inline fn seven(s: const u8[:], i: i64, by: i64, k0: u64, k1: u64, k2: u64, k3: u64, bias: u64, shift: u64, keep: u64, off: u64, most: u64) -> u64 {
    let a = binary::u64le(s, i) + binary::u64le(s, i + by * 6);
    let b = binary::u64le(s, i + by) + binary::u64le(s, i + by * 5);
    let c = binary::u64le(s, i + by * 2) + binary::u64le(s, i + by * 4);
    let d = binary::u64le(s, i + by * 3);
    let e = ((low(a) * k0 + low(b) * k1 + low(c) * k2 + low(d) * k3 + bias) >> shift) & keep;
    let g = ((high(a) * k0 + high(b) * k1 + high(c) * k2 + high(d) * k3 + bias) >> shift) & keep;
    return limit2(e, off, most) | (limit2(g, off, most) << 16);
}
fn wiener(out: u8[:], to: i64, stride: i64, w: i64, h: i64, info: const i16[:], depth: i64) {
    let two: u64 = 0x0000000100000001;
    let a = first_bits(depth);
    let c = second_bits(depth, -1);
    // The first results lie between -least and three times that.
    let least = 1 << (depth + 7 - a - 1);
    var k: u64[8] = [0; 8];
    for i in 2 {
        var sum = 0;
        for j in 3 { let v: i64 = info[1 + i * 3 + j]; k[i * 4 + j] = v as! u64; sum += v; }
        k[i * 4 + 3] = (128 - 2 * sum) as! u64;
    }
    // Each sum is raised by more than it can be below 0.
    let far = 1 << 22;
    let bias = ((far + ((1 << a) >> 1)) as! u64) * two;
    let off = (((far >> a) - least) as! u64) * two;
    let most = ((least * 4 - 1) as! u64) * two;
    let keep = (0xFFFFFFFF >> (a as! u64)) * two;
    for j in h + 6 {
        let s = stripe[j * WIDE * 2..j * WIDE * 2 + WIDE * 2];
        let o = between[j * WIDE * 2..j * WIDE * 2 + WIDE * 2];
        var i = 0;
        while i < w * 2 {
            ks_vp8::store64(o, i, seven(s, i, 2, k[4], k[5], k[6], k[7], bias, a as! u64, keep, off, most));
            i += 8;
        }
    }
    let higher = 1 << 27;
    let bias2 = ((higher - 128 * least + ((1 << c) >> 1)) as! u64) * two;
    let off2 = ((higher >> c) as! u64) * two;
    let most2 = (((1 << depth) - 1) as! u64) * two;
    let keep2 = (0xFFFFFFFF >> (c as! u64)) * two;
    for j in h {
        let s = between[j * WIDE * 2..(j + 7) * WIDE * 2];
        var i = 0;
        while i < w {
            put4(out, to + j * stride + i, seven(s, i * 2, WIDE * 2, k[0], k[1], k[2], k[3], bias2, c as! u64, keep2, off2, most2));
            i += 4;
        }
    }
}
// Two numbers in one: sums of squares above sums of pixels, later how much of a
// pixel to keep above what comes in its place.
var columns: u64[72] = [0; 72];
var marks: u64[4896] = [0; 4896];
var line0: u64[72] = [0; 72];
var line1: u64[72] = [0; 72];
// How much to keep, for how even the surroundings are.
var kept: u16[256] = [0; 256];
inline fn squared(s: const u8[:], i: i64) -> u64 {
    let v: u64 = binary::u16le(s, i * 2);
    return v * ((v << 32) | 1);
}
// How far pixels should move to what is usual around them, in sixteenths.
fn guide(out: i32[:], w: i64, h: i64, r: i64, eps: i64, depth: i64) {
    if kept[0] == 0 {
        for z in 256 { kept[z] = (if z >= 255 { 0 } else if z == 0 { 255 } else { 256 - ((z << 8) + (z >> 1)) / (z + 1) }) as! u16; }
    }
    let n = (2 * r + 1) * (2 * r + 1);
    let s = ((1 << 20) + ((n * n * eps) >> 1)) / (n * n * eps);
    let one = (4096 + (n >> 1)) / n;
    let up = depth - 8;
    let side = 2 * r + 1;
    let cols = w + 2 * r + 2;
    for i in columns.len { columns[i] = 0; }
    // Columns start at 2 - r of the stripe.
    for dy in side {
        let t = stripe[((2 + dy - r) * WIDE + 2 - r) * 2..((2 + dy - r) * WIDE + 2 - r + cols) * 2];
        for i in cols { columns[i] += squared(t, i); }
    }
    for j in h + 2 {
        if j > 0 {
            let gone = stripe[((j + 1 - r) * WIDE + 2 - r) * 2..((j + 1 - r) * WIDE + 2 - r + cols) * 2];
            let come = stripe[((j + 2 + r) * WIDE + 2 - r) * 2..((j + 2 + r) * WIDE + 2 - r + cols) * 2];
            for i in cols { columns[i] += squared(come, i) - squared(gone, i); }
            if r == 2 && (j & 1) != 0 { continue; }
        }
        var sum: u64 = 0;
        for i in side - 1 { sum += columns[i]; }
        let o = marks[j * WIDE..j * WIDE + w + 2];
        for i in o.len {
            sum += columns[i + side - 1];
            let c = (sum & 0xFFFFFFFF) as! i64;
            let d = (c + ((1 << up) >> 1)) >> up;
            let b = (((sum >> 32) as! i64) + ((1 << (2 * up)) >> 1)) >> (2 * up);
            let z = (larger(b * n - d * d, 0) * s + (1 << 19)) >> 20;
            let m: i64 = kept[smaller(z, 255)];
            o[i] = ((m << 32) | ((m * c * one + 2048) >> 12)) as! u64;
            sum -= columns[i];
        }
    }
    for j in h {
        let px = stripe[((j + 3) * WIDE + 3) * 2..((j + 3) * WIDE + 3 + w) * 2];
        let o = out[j * WIDE..j * WIDE + w];
        var n = 9;
        let t = marks[j * WIDE..j * WIDE + w + 2];
        let x = marks[(j + 1) * WIDE..(j + 1) * WIDE + w + 2];
        let y = marks[(j + 2) * WIDE..(j + 2) * WIDE + w + 2];
        if r == 1 {
            for i in w + 2 { let e = t[i] + y[i]; line0[i] = 3 * e + 4 * x[i]; line1[i] = 4 * (e + x[i]); }
        } else if (j & 1) == 0 {
            for i in w + 2 { let e = t[i] + y[i]; line0[i] = 5 * e; line1[i] = 6 * e; }
        } else {
            n = 8;
            for i in w + 2 { line0[i] = 5 * x[i]; line1[i] = 6 * x[i]; }
        }
        for i in w {
            let v = line0[i] + line1[i + 1] + line0[i + 2];
            o[i] = ((((v & 0xFFFFFFFF) as! i64) - ((v >> 32) as! i64) * get(px, i) + (1 << (n - 1))) >> n) as! i32;
        }
    }
}
fn guided(out: u8[:], to: i64, stride: i64, w: i64, h: i64, info: const i16[:], depth: i64) {
    let set = (info[1] as i64) * 4;
    let g = ks_av1_tables::SGR[set..set + 4];
    let w0: i64 = if g[0] != 0 { info[2] } else { 0 };
    let w2: i64 = if g[2] != 0 { 128 - (info[2] as i64) - info[3] } else { 0 };
    if g[0] != 0 { guide(moved0[..], w, h, 2, g[1], depth); }
    if g[2] != 0 { guide(moved1[..], w, h, 1, g[3], depth); }
    for j in h {
        let a = moved0[j * WIDE..j * WIDE + w];
        let b = moved1[j * WIDE..j * WIDE + w];
        let px = stripe[((j + 3) * WIDE + 3) * 2..((j + 3) * WIDE + 3 + w) * 2];
        let o = out[(to + j * stride) * 2..(to + j * stride + w) * 2];
        for i in w { put(o, i, clip(get(px, i) + ((1024 + w0 * a[i] + w2 * b[i]) >> 11), 0, (1 << depth) - 1)); }
    }
}

// Film grain: 73 by 82 values for each plane.
var grains: i32[17958] = [0; 17958];
var strengths: u8[12291] = [0; 12291];
var dice: i64 = 0;
fn random(bits: i64) -> i64 {
    let v = dice;
    let bit = (v ^ (v >> 1) ^ (v >> 3) ^ (v >> 12)) & 1;
    dice = (v >> 1) | (bit << 15);
    return (dice >> (16 - bits)) & ((1 << bits) - 1);
}
inline fn halved(v: i64, n: i64) -> i64 { return (v + ((1 << n) >> 1)) >> n; }
fn make_grains(g: Grain&, p: i64, sx: i64, sy: i64, depth: i64) {
    let seeds: i64[3] = [0, 0xB524, 0x49D8];
    dice = g.seed ^ seeds[p];
    let shift = 12 - depth + g.scale_shift;
    let most = (128 << (depth - 8)) - 1;
    let w = if sx != 0 { 44 } else { 82 };
    let h = if sy != 0 { 38 } else { 73 };
    let out = grains[p * 5986..p * 5986 + 5986];
    for y in h { for x in w { out[y * 82 + x] = halved(ks_av1_tables::GAUSS[random(11)], shift) as! i32; } }
    let lag = g.lag;
    for y in 3..h { for x in 3..w - 3 {
        var sum = 0;
        var i = p * 25;
        for dy in -lag..1 { for dx in -lag..lag + 1 {
            if dy == 0 && dx >= 0 { break; }
            sum += g.ar[i] * out[(y + dy) * 82 + x + dx];
            i += 1;
        } }
        if p > 0 && g.points[0] > 0 {
            var light = 0;
            for dy in 1 + sy { for dx in 1 + sx { light += grains[(((y - 3) << sy) + 3 + dy) * 82 + ((x - 3) << sx) + 3 + dx]; } }
            sum += g.ar[i] * halved(light, sx + sy);
        }
        out[y * 82 + x] = clip(out[y * 82 + x] + halved(sum, g.ar_shift), -most - 1, most) as! i32;
    } }
}
fn make_strengths(g: Grain&, p: i64, depth: i64) {
    let n = g.points[p];
    let up = depth - 8;
    let out = strengths[p * 4097..p * 4097 + 4097];
    let at = g.at[p * 28..p * 28 + 28];
    if n == 0 { for i in out.len { out[i] = 0; } return; }
    for i in at[0] << up { out[i] = at[1] as! u8; }
    for i in n - 1 {
        let wide = at[i * 2 + 2] - at[i * 2];
        let delta = (at[i * 2 + 3] - at[i * 2 + 1]) * ((65536 + (wide >> 1)) / wide);
        for x in wide { out[(at[i * 2] + x) << up] = (at[i * 2 + 1] + ((32768 + x * delta) >> 16)) as! u8; }
    }
    for i in at[n * 2 - 2] << up..(1 << depth) + 1 { out[i] = at[n * 2 - 1] as! u8; }
    if up == 0 { return; }
    for x in at[0]..at[n * 2 - 2] {
        let a: i64 = out[x << up];
        let by = (out[(x + 1) << up] as i64) - a;
        for i in 1..1 << up { out[(x << up) + i] = (a + halved(i * by, up)) as! u8; }
    }
}
inline fn grain_at(p: i64, r: i64, bx: i64, by: i64, sx: i64, sy: i64, x: i64, y: i64) -> i64 {
    let gx = 3 + (2 >> sx) * (3 + (r >> 4)) + x + (32 >> sx) * bx;
    let gy = 3 + (2 >> sy) * (3 + (r & 15)) + y + (32 >> sy) * by;
    return grains[p * 5986 + gy * 82 + gx];
}
// Adds grain to one plane of a picture, 32 by 32 pixels of luma at a time.
fn add_grain(g: Grain&, pic: const u8[:], from: i64, stride: i64, luma: i64, luma_stride: i64, wide: i64, w: i64, h: i64, out: u8[:], to: i64, p: i64, sx: i64, sy: i64, named: bool, depth: i64) {
    let up = depth - 8;
    let most = (128 << up) - 1;
    let low = if g.clip { 16 << up } else { 0 };
    let high = if g.clip { (if p == 0 || named { 235 } else { 240 }) << up } else { (1 << depth) - 1 };
    let table = strengths[(if g.from_luma { 0 } else { p }) * 4097..];
    let old: i64[3] = [27, 17, 23];
    let new: i64[3] = [17, 27, 22];
    var spin: i64[4] = [0; 4];
    var seeds: i64[2] = [0; 2];
    let side_y = 32 >> sy;
    let side_x = 32 >> sx;
    var band = 0;
    while band * side_y < h {
        let above = g.overlap && band > 0;
        for i in 1 + above as i64 {
            let r = band - i;
            seeds[i] = g.seed ^ (((r * 37 + 178) & 255) << 8) ^ ((r * 173 + 105) & 255);
        }
        var spot = 0;
        while spot * side_x < w {
            let before = g.overlap && spot > 0;
            for i in 1 + above as i64 {
                spin[2 + i] = spin[i];
                dice = seeds[i];
                spin[i] = random(8);
                seeds[i] = dice;
            }
            for y in smaller(side_y, h - band * side_y) {
                let line = (band * side_y + y) * stride + spot * side_x;
                let light = luma + ((band * side_y + y) << sy) * luma_stride;
                for x in smaller(side_x, w - spot * side_x) {
                    var e = grain_at(p, spin[0], 0, 0, sx, sy, x, y);
                    let fade_x = before && x < (2 >> sx);
                    let fade_y = above && y < (2 >> sy);
                    let kx = if sx != 0 { 2 } else { x };
                    let ky = if sy != 0 { 2 } else { y };
                    if fade_x { e = clip(halved(grain_at(p, spin[2], 1, 0, sx, sy, x, y) * old[kx] + e * new[kx], 5), -most - 1, most); }
                    if fade_y {
                        var a = grain_at(p, spin[1], 0, 1, sx, sy, x, y);
                        if fade_x { a = clip(halved(grain_at(p, spin[3], 1, 1, sx, sy, x, y) * old[kx] + a * new[kx], 5), -most - 1, most); }
                        e = clip(halved(a * old[ky] + e * new[ky], 5), -most - 1, most);
                    }
                    let v = get(pic, from + line + x);
                    var i = v;
                    if p > 0 {
                        let lx = (spot * side_x + x) << sx;
                        i = get(pic, light + lx);
                        if sx != 0 { i = (i + get(pic, light + smaller(lx + 1, wide - 1)) + 1) >> 1; }
                        if !g.from_luma { i = clip(((i * g.luma_mult[p] + v * g.mult[p]) >> 6) + (g.offset[p] << up), 0, (1 << depth) - 1); }
                    }
                    put(out, to + line + x, clip(v + halved(table[i] * e, g.scaling), low, high));
                }
            }
            spot += 1;
        }
        band += 1;
    }
}
