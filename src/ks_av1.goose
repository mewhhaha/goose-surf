// AV1 with 8, 10 and 12 bits: every profile, up to 2048 pixels a side. The
// steps are those of the AV1 specification, mostly as libgav1 0.20.0 does
// them. Copyright 2019 The libgav1 Authors, Apache 2.0: see
// codecs/licenses/libgav1-APACHE-2.0.
//
// Pictures are offsets into one store per session, so a reference is a number
// and nothing moves. A pixel takes two bytes whatever its depth, and offsets
// count pixels.
namespace ks_av1;
import std;
import binary;
import ks_vp8;
import ks_av1_tables;
import ks_av1_pixels;

const ID: i64 = 1;
const WIDTH: i64 = 2;
const HEIGHT: i64 = 3;
const KEY: i64 = 7;
const STAMP: i64 = 8;
const WANTED: i64 = 9;
const MODE: i64 = 11;

const MAX_SIDE: i64 = 2048;
const MOST: i64 = 6;
const POOL: i64 = 10;

// Prediction modes.
const DC: i64 = 0;
const VERTICAL: i64 = 1;
const SMOOTH: i64 = 9;
const SMOOTH_H: i64 = 11;
const CFL: i64 = 13;
const NEAREST: i64 = 13;
const NEAR: i64 = 14;
const GLOBAL: i64 = 15;
const NEW: i64 = 16;
const NEAREST_NEAREST: i64 = 17;
const GLOBAL_GLOBAL: i64 = 23;
const NEW_NEW: i64 = 24;
// Which of them have a new vector, a near one, and which count as moving for
// the deblocking filter.
const HAS_NEW: i64 = 0x1790000;
const HAS_NEAR: i64 = 0x644000;
const HAS_MOVED: i64 = 0x17F6000;

// How two predictions become one.
const BY_WEDGE: i64 = 0;
const BY_DIFFERENCE: i64 = 1;
const BY_AVERAGE: i64 = 2;
const BY_INTRA: i64 = 3;
const BY_DISTANCE: i64 = 4;

// Block sizes in the order 4x4, 4x8, 4x16, 8x4, 8x8, 8x16, 8x32, 16x4, 16x8,
// 16x16, 16x32, 16x64, 32x8, 32x16, 32x32, 32x64, 64x16, 64x32, 64x64, 64x128,
// 128x64, 128x128. Transforms have the first 19 of them. WL and HL are the
// logarithms of their sides in units of 4.
const WL: i64[22] = [0,0,0,1,1,1,1,2,2,2,2,2,3,3,3,3,4,4,4,4,5,5];
const HL: i64[22] = [0,1,2,0,1,2,3,0,1,2,3,4,1,2,3,4,2,3,4,5,4,5];
// The size with those logarithms, 22 for none.
const SIZE_OF: i64[36] = [
    0, 1, 2, 22, 22, 22,  3, 4, 5, 6, 22, 22,  7, 8, 9, 10, 11, 22,
    22, 12, 13, 14, 15, 22,  22, 22, 16, 17, 18, 19,  22, 22, 22, 22, 20, 21
];
const B64X64: i64 = 18;
const B128: i64 = 21;
const T4X4: i64 = 0;
const T64X64: i64 = 18;
const SPLIT_TX: i64[19] = [0,0,1,0,0,4,5,3,4,4,9,10,8,9,9,14,13,14,14];
const SIZE_GROUP: i64[22] = [0,0,0,0,1,1,1,0,1,2,2,2,1,2,3,3,2,3,3,3,3,3];
const DEPTH_INDEX: i64[22] = [0,0,1,0,0,1,2,1,1,1,2,3,2,2,2,3,3,3,3,3,3,3];
const WARP_LIMIT: i64[22] = [16,16,16,16,16,16,32,16,16,16,32,64,32,32,32,64,64,64,64,112,112,112];
// Sizes that can have wedges.
const WEDGES: i64 = 0x7770;
const INTER_INTRA: i64 = 0x6730;
const Y_CONTEXT: i64[13] = [0,1,2,3,4,4,4,4,3,0,1,2,0];
const PAIR_CONTEXT: i64[15] = [0,1,1,1,1, 1,2,3,4,4, 4,4,5,6,7];
// 16384 / n, for vectors between frames that far apart.
const PROJECT: i64[32] = [
    0, 16384, 8192, 5461, 4096, 3276, 2730, 2340, 2048, 1820, 1638, 1489, 1365, 1260, 1170, 1092,
    1024, 963, 910, 862, 819, 780, 744, 712, 682, 655, 630, 606, 585, 564, 546, 528
];
const SEG_BITS: i64[8] = [8,6,6,6,6,3,0,0];
const SEG_MAX: i64[8] = [255,63,63,63,63,7,0,0];

// The features of segments.
const SEG_Q: i64 = 0;
const SEG_REF: i64 = 5;
const SEG_SKIP: i64 = 6;
const SEG_GLOBAL: i64 = 7;

struct Seq {
    ready: bool = false, profile: i64 = 0, reduced: bool = false,
    ops: i64 = 1, op_idc: i64[32] = [0; 32], op_model: bool[32] = [false; 32],
    equal_ticks: bool = false, model: bool = false, remove_bits: i64 = 0, time_bits: i64 = 0, delay_bits: i64 = 0,
    w_bits: i64 = 0, h_bits: i64 = 0, w: i64 = 0, h: i64 = 0,
    ids: bool = false, delta_id_bits: i64 = 0, id_bits: i64 = 0,
    big: bool = false, filter_intra: bool = false, edge_filter: bool = false,
    inter_intra: bool = false, masked: bool = false, warped: bool = false, dual: bool = false,
    order_bits: i64 = 0, distance: bool = false, ref_mvs: bool = false,
    screen: i64 = 2, whole: i64 = 2,
    superres: bool = false, cdef: bool = false, restore: bool = false,
    depth: i64 = 8, mono: bool = false, primaries: i64 = 2, transfer: i64 = 2, matrix: i64 = 2, full: bool = false,
    sx: i64 = 1, sy: i64 = 1, uv_deltas: bool = false, grain: bool = false
}
struct Segments {
    on: bool = false, update: bool = false, temporal: bool = false, data_new: bool = false,
    features: i64[8] = [0; 8], data: i64[64] = [0; 64], last: i64 = 0, early: bool = false
}
struct Picture {
    at: i64 = 0, room: i64 = 0, info: i64 = 0, info_room: i64 = 0,
    w: i64 = 0, h: i64 = 0, cols: i64 = 0, rows: i64 = 0,
    depth: i64 = 8, sx: i64 = 1, sy: i64 = 1, mono: bool = false,
    kind: i64 = 0, showable: bool = false, hint: i64 = 0, id: i64 = 0,
    hints: i64[8] = [0; 8], to: i64[8] = [0; 8],
    motion: i64[48] = [0; 48], lf: i64[10] = [0; 10],
    segs: Segments = Segments {}, grain: ks_av1_pixels::Grain = ks_av1_pixels::Grain {},
    primaries: i64 = 2, transfer: i64 = 2, matrix: i64 = 2, full: bool = false
}
struct Session {
    id: i64 = 0, used: i64 = 0, seq: Seq = Seq {}, frame_id: i64 = -1,
    refs: i64[8] = [-1; 8],
    pool: Picture[10] = [Picture {}; 10]
}
root struct Store {
    pix: u8[>..] = [],
    // The probabilities after each picture.
    cdf: u64[>..] = [],
    // What each 8x8 block of a picture moved by: the vector, then the frame.
    mv: u64[>..] = [],
    seg: u8[>..] = [],
}

struct Ref {
    y: i64 = 0, u: i64 = 0, v: i64 = 0, ys: i64 = 0, cs: i64 = 0, w: i64 = 0, h: i64 = 0,
    scaled: bool = false, sx: i64 = 0, sy: i64 = 0
}
struct Frame {
    bad: bool = false,
    kind: i64 = 0, intra: bool = false, show: bool = false, showable: bool = false, resilient: bool = false,
    adapt: bool = false, adapt_end: bool = false, screen: bool = false, whole: bool = false, hp: bool = false,
    hint: i64 = 0, primary: i64 = 7, refresh: i64 = 0, own_size: bool = false,
    w: i64 = 0, h: i64 = 0, up_w: i64 = 0, scale: i64 = 8, cols: i64 = 0, rows: i64 = 0,
    intrabc: bool = false,
    ref_at: i64[8] = [0; 8], refs: Ref[8] = [Ref {}; 8], bias: bool[8] = [false; 8],
    // How far each reference is: from it to this frame, and the other way.
    to: i64[8] = [0; 8], from: i64[8] = [0; 8], hints: i64[8] = [0; 8],
    filter: i64 = 0, switchable: bool = false, use_mvs: bool = false,
    tile_cols: i64 = 1, tile_rows: i64 = 1, col_log: i64 = 0, row_log: i64 = 0,
    col_at: i64[65] = [0; 65], row_at: i64[65] = [0; 65], context_tile: i64 = 0, size_bytes: i64 = 4,
    q: i64 = 0, dq: i64[6] = [0; 6], matrices: bool = false, qm: i64[3] = [15; 3],
    segs: Segments = Segments {}, seg_q: i64[8] = [0; 8], lossless: bool[8] = [false; 8], all_lossless: bool = false,
    delta_q: bool = false, q_scale: i64 = 0, delta_lf: bool = false, lf_scale: i64 = 0, lf_multi: bool = false,
    lf: i64[4] = [0; 4], sharp: i64 = 0, lf_deltas: bool = false, lf_delta: i64[10] = [0; 10],
    cdef_damping: i64 = 3, cdef_bits: i64 = 0, cdef: i64[32] = [0; 32], cdef_on: bool = false,
    lr: i64[3] = [0; 3], lr_log: i64[3] = [6; 3], lr_on: bool = false,
    lr_cols: i64[3] = [0; 3], lr_rows: i64[3] = [0; 3], lr_at: i64[3] = [0; 3],
    tx_select: bool = false, pairs: bool = false, skip_mode: bool = false, skip_ref: i64[2] = [0; 2],
    warped: bool = false, small_tx: bool = false,
    motion: i64[48] = [0; 48], motion_kind: i64[8] = [0; 8], shear: i64[32] = [0; 32], shear_ok: bool[8] = [false; 8],
    grain: ks_av1_pixels::Grain = ks_av1_pixels::Grain {},
    // The picture being made, and where its planes are.
    cur: i64 = 0, y: i64 = 0, u: i64 = 0, v: i64 = 0, ys: i64 = 0, cs: i64 = 0,
    mvs: i64 = 0, seg: i64 = 0, seg_before: i64 = -1,
    planes: i64 = 3, sx: i64 = 1, sy: i64 = 1, depth: i64 = 8, big: bool = false,
    tiles_done: i64 = 0
}

var sessions: Session[8] = [Session {}; 8];
var serial: i64 = 0;
var store0: Store = Store {};
var store1: Store = Store {};
var store2: Store = Store {};
var store3: Store = Store {};
var store4: Store = Store {};
var store5: Store = Store {};
var store6: Store = Store {};
var store7: Store = Store {};
var f: Frame = Frame {};
// How many pixels a picture may have, or 0 for the usual limit of films.
var most: i64 = 0;

inline fn smaller(a: i64, b: i64) -> i64 { return if a < b { a } else { b }; }
inline fn larger(a: i64, b: i64) -> i64 { return if a > b { a } else { b }; }
inline fn size_of(v: i64) -> i64 { return if v < 0 { -v } else { v }; }
inline fn limit(v: i64, lo: i64, hi: i64) -> i64 {
    return if v < lo { lo } else if v > hi { hi } else { v };
}
fn floor_log(v: i64) -> i64 {
    var n = 0;
    while (v >> (n + 1)) != 0 { n += 1; }
    return n;
}
fn ceil_log(v: i64) -> i64 {
    var n = 0;
    while (1 << n) < v { n += 1; }
    return n;
}
// Rounds away from zero at the half.
inline fn round_signed(v: i64, n: i64) -> i64 {
    return if n == 0 { v } else if v < 0 { -((-v + (1 << (n - 1))) >> n) } else { (v + (1 << (n - 1))) >> n };
}

fn codec(args: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    if args.len != 12 || args[0] != -4 { return 0; }
    var slot = 0;
    for i in 8 {
        if args[ID] != 0 && sessions[i].id == args[ID] { slot = i; break; }
        if sessions[i].used < sessions[slot].used { slot = i; }
    }
    if args[ID] != 0 && sessions[slot].id != args[ID] { return -1; }
    if data.len == 0 && args[ID] == 0 { return 0; }
    match slot {
        0 => { return packet(sessions[0], store0, args, data, out); },
        1 => { return packet(sessions[1], store1, args, data, out); },
        2 => { return packet(sessions[2], store2, args, data, out); },
        3 => { return packet(sessions[3], store3, args, data, out); },
        4 => { return packet(sessions[4], store4, args, data, out); },
        5 => { return packet(sessions[5], store5, args, data, out); },
        6 => { return packet(sessions[6], store6, args, data, out); },
        _ => { return packet(sessions[7], store7, args, data, out); },
    }
}

fn reset(v: Session&, s: Store&) {
    v = Session {};
    s.pix.clear();
    s.cdf.clear();
    s.mv.clear();
    s.seg.clear();
}

// Pictures.

// With room for whole superblocks, and for reading four pixels at any place.
fn strides(w: i64, sx: i64) -> i64, i64 {
    let ys = ((w + 127) & -128) + 32;
    return ys, ((((w + sx) >> sx) + 127) & -128) + 32;
}
fn planes(p: Picture&) -> i64, i64, i64, i64, i64 {
    let ys, cs = strides(p.w, p.sx);
    let h = (p.h + 127) & -128;
    let u = p.at + ys * h;
    return p.at, u, u + cs * (((((p.h + p.sy) >> p.sy) + 127) & -128)), ys, cs;
}
fn take_picture(v: Session&, s: Store&) -> bool {
    var free = -1;
    for i in POOL {
        var used = false;
        for r in 8 { if v.refs[r] == i { used = true; } }
        if !used { free = i; break; }
    }
    if free < 0 { return false; }
    let p = &v.pool[free];
    let q = &v.seq;
    let ys, cs = strides(f.up_w, q.sx);
    var need = ys * ((f.h + 127) & -128) + 64;
    if !q.mono { need += 2 * cs * ((((f.h + q.sy) >> q.sy) + 127) & -128); }
    if s.pix.len == 0 { s.pix.resize(SCRATCH * 2, 0); }
    if p.room < need {
        p.at = s.pix.len >> 1;
        p.room = if p.room == 0 { need } else { need + need / 2 };
        s.pix.resize((p.at + p.room) * 2, 0);
    }
    let cells = (f.cols + 32) * (f.rows + 32);
    if p.info_room < cells {
        p.info = s.seg.len;
        p.info_room = if p.info_room == 0 { cells } else { cells + cells / 2 };
        s.seg.resize(p.info + p.info_room, 0);
        s.mv.resize((p.info + p.info_room + 3) >> 2, 0);
    }
    if s.cdf.len < POOL * ks_av1_tables::WORDS { s.cdf.resize(POOL * ks_av1_tables::WORDS, 0); }
    p.w = f.up_w; p.h = f.h; p.cols = f.cols; p.rows = f.rows;
    p.depth = q.depth; p.sx = q.sx; p.sy = q.sy; p.mono = q.mono;
    p.kind = f.kind; p.showable = f.showable; p.hint = f.hint; p.id = v.frame_id;
    p.hints = f.hints; p.to = f.to;
    p.primaries = q.primaries; p.transfer = q.transfer; p.matrix = q.matrix; p.full = q.full;
    p.motion = f.motion;
    p.lf = f.lf_delta;
    p.segs = f.segs;
    p.grain = f.grain;
    f.cur = free;
    f.y, f.u, f.v, f.ys, f.cs = planes(p);
    f.seg = p.info;
    f.mvs = p.info >> 2;
    return true;
}

// Headers.

struct Head { at: i64 = 0 }

fn take(d: const u8[:], h: Head&, n: i64) -> i64 {
    var r = 0;
    for _ in n {
        let i = h.at >> 3;
        if i >= d.len { f.bad = true; return 0; }
        r = r * 2 + ((d[i] >> (7 - (h.at & 7))) & 1);
        h.at += 1;
    }
    return r;
}
fn flag(d: const u8[:], h: Head&) -> bool { return take(d, h, 1) != 0; }
fn signed(d: const u8[:], h: Head&, n: i64) -> i64 {
    let r = take(d, h, n + 1);
    return if (r >> n) != 0 { r - (2 << n) } else { r };
}
// A number below n, each as likely.
fn below(d: const u8[:], h: Head&, n: i64) -> i64 {
    if n <= 1 { return 0; }
    let w = floor_log(n) + 1;
    let m = (1 << w) - n;
    let r = take(d, h, w - 1);
    if r < m { return r; }
    return r * 2 - m + take(d, h, 1);
}
fn from_middle(r: i64, v: i64) -> i64 {
    return if v > 2 * r { v } else if (v & 1) != 0 { r - ((v + 1) >> 1) } else { r + (v >> 1) };
}
fn near_guess(count: i64, r: i64, v: i64) -> i64 {
    return if r * 2 <= count { from_middle(r, v) } else { count - 1 - from_middle(count - 1 - r, v) };
}
fn guessed(d: const u8[:], h: Head&, lo: i64, hi: i64, r: i64) -> i64 {
    let count = hi - lo;
    var i = 0;
    var from = 0;
    var got = 0;
    while !f.bad {
        let bits = if i != 0 { 2 + i } else { 3 };
        let step = 1 << bits;
        if count <= from + 3 * step { got = below(d, h, count - from) + from; break; }
        if !flag(d, h) { got = take(d, h, bits) + from; break; }
        i += 1;
        from += step;
    }
    return near_guess(count, r - lo, got) + lo;
}

// From frame b to frame a, by their counters that wrap around.
fn apart(a: i64, b: i64, bits: i64) -> i64 {
    if bits == 0 { return 0; }
    let m = 1 << (bits - 1);
    let d = a - b;
    return (d & (m - 1)) - (d & m);
}

fn sequence(v: Session&, s: Store&, d: const u8[:], h: Head&) -> bool {
    var q = Seq {};
    q.profile = take(d, h, 3);
    if q.profile > 2 { return false; }
    let still = flag(d, h);
    q.reduced = flag(d, h);
    if q.reduced {
        if !still { return false; }
        let _level = take(d, h, 5);
    } else {
        if flag(d, h) {
            if take(d, h, 32) == 0 || take(d, h, 32) == 0 { return false; }
            q.equal_ticks = flag(d, h);
            if q.equal_ticks {
                var zeros = 0;
                while !f.bad && !flag(d, h) { zeros += 1; if zeros == 32 { return false; } }
                let _ticks = take(d, h, zeros);
            }
            q.model = flag(d, h);
            if q.model {
                q.delay_bits = take(d, h, 5) + 1;
                let _tick = take(d, h, 32);
                q.remove_bits = take(d, h, 5) + 1;
                q.time_bits = take(d, h, 5) + 1;
            }
        }
        let delays = flag(d, h);
        q.ops = take(d, h, 5) + 1;
        for i in q.ops {
            q.op_idc[i] = take(d, h, 12);
            if take(d, h, 5) > 7 { let _tier = flag(d, h); }
            if q.model && flag(d, h) {
                q.op_model[i] = true;
                let _delay = take(d, h, 2 * q.delay_bits + 1);
            }
            if delays && flag(d, h) { let _wait = take(d, h, 4); }
        }
    }
    q.w_bits = take(d, h, 4) + 1;
    q.h_bits = take(d, h, 4) + 1;
    q.w = take(d, h, q.w_bits) + 1;
    q.h = take(d, h, q.h_bits) + 1;
    if !q.reduced { q.ids = flag(d, h); }
    if q.ids {
        q.delta_id_bits = take(d, h, 4) + 2;
        q.id_bits = q.delta_id_bits + take(d, h, 3) + 1;
        if q.id_bits > 16 { return false; }
    }
    q.big = flag(d, h);
    q.filter_intra = flag(d, h);
    q.edge_filter = flag(d, h);
    if !q.reduced {
        q.inter_intra = flag(d, h);
        q.masked = flag(d, h);
        q.warped = flag(d, h);
        q.dual = flag(d, h);
        let order = flag(d, h);
        if order {
            q.distance = flag(d, h);
            q.ref_mvs = flag(d, h);
        }
        q.screen = if flag(d, h) { 2 } else { take(d, h, 1) };
        if q.screen > 0 { q.whole = if flag(d, h) { 2 } else { take(d, h, 1) }; }
        if order { q.order_bits = take(d, h, 3) + 1; }
    }
    q.superres = flag(d, h);
    q.cdef = flag(d, h);
    q.restore = flag(d, h);
    // Colours.
    if flag(d, h) { q.depth = if q.profile == 2 && flag(d, h) { 12 } else { 10 }; }
    if q.profile != 1 { q.mono = flag(d, h); }
    if flag(d, h) {
        q.primaries = take(d, h, 8);
        q.transfer = take(d, h, 8);
        q.matrix = take(d, h, 8);
    }
    if q.mono {
        q.full = flag(d, h);
    } else {
        if q.primaries == 1 && q.transfer == 13 && q.matrix == 0 {
            q.full = true;
            q.sx = 0;
            q.sy = 0;
            if q.profile != 1 && (q.profile != 2 || q.depth != 12) { return false; }
        } else {
            q.full = flag(d, h);
            if q.profile == 1 { q.sx = 0; q.sy = 0; }
            if q.profile == 2 {
                q.sy = 0;
                if q.depth == 12 {
                    q.sx = take(d, h, 1);
                    if q.sx == 1 { q.sy = take(d, h, 1); }
                }
            }
            if q.sx == 1 && q.sy == 1 { let _place = take(d, h, 2); }
        }
        q.uv_deltas = flag(d, h);
        if q.matrix == 0 && (q.sx | q.sy) != 0 { return false; }
    }
    q.grain = flag(d, h);
    if f.bad { return false; }
    q.ready = true;
    let o = v.seq;
    if o.ready && (o.profile != q.profile || o.w != q.w || o.h != q.h || o.depth != q.depth || o.mono != q.mono || o.sx != q.sx ||
        o.sy != q.sy || o.order_bits != q.order_bits || o.big != q.big || o.ids != q.ids || o.id_bits != q.id_bits) {
        for i in 8 { v.refs[i] = -1; }
    }
    v.seq = q;
    return true;
}

fn superres_size(v: Session&, d: const u8[:], h: Head&) {
    f.up_w = f.w;
    f.scale = 8;
    if v.seq.superres && flag(d, h) {
        f.scale = take(d, h, 3) + 9;
        f.w = larger((f.up_w * 8 + (f.scale >> 1)) / f.scale, smaller(16, f.up_w));
    }
    f.cols = ((f.w + 7) >> 3) * 2;
    f.rows = ((f.h + 7) >> 3) * 2;
}
fn frame_size(v: Session&, d: const u8[:], h: Head&) {
    let q = &v.seq;
    f.w = q.w;
    f.h = q.h;
    if f.own_size {
        f.w = take(d, h, q.w_bits) + 1;
        f.h = take(d, h, q.h_bits) + 1;
    }
    superres_size(v, d, h);
    // Another size for the screen isn't used.
    if flag(d, h) { let _ = take(d, h, 32); }
}

// The references that follow from the last and the golden one.
fn short_refs(v: Session&, last: i64, gold: i64) -> bool {
    let bits = v.seq.order_bits;
    for i in 1..8 { f.ref_at[i] = -1; }
    f.ref_at[1] = last;
    f.ref_at[4] = gold;
    var used: bool[8] = [false; 8];
    used[last] = true;
    used[gold] = true;
    var far: i64[8] = [0; 8];
    for i in 8 { far[i] = apart(if v.refs[i] >= 0 { v.pool[v.refs[i]].hint } else { 0 }, f.hint, bits); }
    if far[last] >= 0 || far[gold] >= 0 { return false; }
    // The latest one after this frame, then the two next.
    var at = -1;
    for i in 8 { if !used[i] && far[i] >= 0 && (at < 0 || far[i] >= far[at]) { at = i; } }
    if at >= 0 { f.ref_at[7] = at; used[at] = true; }
    for k in 5..7 {
        at = -1;
        for i in 8 { if !used[i] && far[i] >= 0 && (at < 0 || far[i] < far[at]) { at = i; } }
        if at >= 0 { f.ref_at[k] = at; used[at] = true; }
    }
    let order: i64[5] = [2, 3, 5, 6, 7];
    for k in 5 {
        if f.ref_at[order[k]] >= 0 { continue; }
        at = -1;
        for i in 8 { if !used[i] && far[i] < 0 && (at < 0 || far[i] >= far[at]) { at = i; } }
        if at >= 0 { f.ref_at[order[k]] = at; used[at] = true; }
    }
    at = 0;
    for i in 8 { if far[i] < far[at] { at = i; } }
    for i in 1..8 { if f.ref_at[i] < 0 { f.ref_at[i] = at; } }
    return true;
}

fn tile_info(d: const u8[:], h: Head&) -> bool {
    let shift = if f.big { 5 } else { 4 };
    let cols = (f.cols + (1 << shift) - 1) >> shift;
    let rows = (f.rows + (1 << shift) - 1) >> shift;
    let widest = 4096 >> (shift + 2);
    let area = (4096 * 2304) >> (2 * (shift + 2));
    var low = 0;
    while (widest << low) < cols { low += 1; }
    let high = ceil_log(smaller(cols, 64));
    let high_rows = ceil_log(smaller(rows, 64));
    var least = 0;
    while (area << least) < rows * cols { least += 1; }
    least = larger(least, low);
    if flag(d, h) {
        f.col_log = low;
        while f.col_log < high && flag(d, h) { f.col_log += 1; }
        let step = (cols + (1 << f.col_log) - 1) >> f.col_log;
        var n = 0;
        while n * step < cols { f.col_at[n] = (n * step) << shift; n += 1; }
        f.tile_cols = n;
        f.row_log = larger(least - f.col_log, 0);
        while f.row_log < high_rows && flag(d, h) { f.row_log += 1; }
        let down = (rows + (1 << f.row_log) - 1) >> f.row_log;
        n = 0;
        while n * down < rows { f.row_at[n] = (n * down) << shift; n += 1; }
        f.tile_rows = n;
    } else {
        var at = 0;
        var n = 0;
        var most = 1;
        while at < cols {
            if n >= 64 { return false; }
            f.col_at[n] = at << shift;
            let w = below(d, h, smaller(cols - at, widest)) + 1;
            most = larger(most, w);
            at += w;
            n += 1;
        }
        f.tile_cols = n;
        f.col_log = ceil_log(n);
        var room = rows * cols;
        if least > 0 { room = room >> (least + 1); }
        let tallest = larger(room / most, 1);
        at = 0;
        n = 0;
        while at < rows {
            if n >= 64 { return false; }
            f.row_at[n] = at << shift;
            at += below(d, h, smaller(rows - at, tallest)) + 1;
            n += 1;
        }
        f.tile_rows = n;
        f.row_log = ceil_log(n);
    }
    f.col_at[f.tile_cols] = f.cols;
    f.row_at[f.tile_rows] = f.rows;
    if f.col_log + f.row_log > 0 {
        f.context_tile = take(d, h, f.col_log + f.row_log);
        f.size_bytes = take(d, h, 2) + 1;
        if f.context_tile >= f.tile_cols * f.tile_rows { return false; }
    }
    return true;
}

fn delta(d: const u8[:], h: Head&) -> i64 { return if flag(d, h) { signed(d, h, 6) } else { 0 }; }

// The steps for luma DC, U DC, U AC, V DC, V AC. Luma AC has no delta.
fn quantizer(v: Session&, d: const u8[:], h: Head&) {
    let q = &v.seq;
    f.q = take(d, h, 8);
    f.dq[0] = delta(d, h);
    if !q.mono {
        let differ = q.uv_deltas && flag(d, h);
        f.dq[1] = delta(d, h);
        f.dq[2] = delta(d, h);
        f.dq[3] = if differ { delta(d, h) } else { f.dq[1] };
        f.dq[4] = if differ { delta(d, h) } else { f.dq[2] };
    }
    f.matrices = flag(d, h);
    if f.matrices {
        f.qm[0] = take(d, h, 4);
        f.qm[1] = take(d, h, 4);
        f.qm[2] = if q.uv_deltas { take(d, h, 4) } else { f.qm[1] };
    }
}

fn segments(v: Session&, d: const u8[:], h: Head&) {
    let g = &f.segs;
    g = Segments {};
    g.on = flag(d, h);
    if !g.on { return; }
    g.update = true;
    g.data_new = true;
    if f.primary != 7 {
        g.update = flag(d, h);
        if g.update { g.temporal = flag(d, h); }
        g.data_new = flag(d, h);
    }
    if !g.data_new {
        let old = v.pool[v.refs[f.ref_at[f.primary + 1]]].segs;
        g.features = old.features;
        g.data = old.data;
        g.last = old.last;
        g.early = old.early;
        return;
    }
    for i in 8 {
        for j in 8 {
            if !flag(d, h) { continue; }
            g.features[i] |= 1 << j;
            g.data[i * 8 + j] = if j < 5 { limit(signed(d, h, SEG_BITS[j]), -SEG_MAX[j], SEG_MAX[j]) }
                else { smaller(take(d, h, SEG_BITS[j]), SEG_MAX[j]) };
            g.last = i;
            if j >= SEG_REF { g.early = true; }
        }
    }
}
inline fn has(segment: i64, feature: i64) -> bool { return ((f.segs.features[segment] >> feature) & 1) != 0; }

fn segment_q(segment: i64, base: i64) -> i64 {
    if has(segment, SEG_Q) { return limit(base + f.segs.data[segment * 8], 0, 255); }
    return base;
}

fn loop_filter(v: Session&, d: const u8[:], h: Head&) {
    f.lf_delta = [1, 0, 0, 0, -1, 0, -1, -1, 0, 0];
    if f.all_lossless || f.intrabc { return; }
    if f.primary != 7 { f.lf_delta = v.pool[v.refs[f.ref_at[f.primary + 1]]].lf; }
    f.lf[0] = take(d, h, 6);
    f.lf[1] = take(d, h, 6);
    if !v.seq.mono && (f.lf[0] | f.lf[1]) != 0 {
        f.lf[2] = take(d, h, 6);
        f.lf[3] = take(d, h, 6);
    }
    f.sharp = take(d, h, 3);
    f.lf_deltas = flag(d, h);
    if f.lf_deltas && flag(d, h) {
        for i in 10 { if flag(d, h) { f.lf_delta[i] = signed(d, h, 6); } }
    }
}

fn cdef_info(v: Session&, d: const u8[:], h: Head&) {
    if f.all_lossless || f.intrabc || !v.seq.cdef { return; }
    f.cdef_on = true;
    f.cdef_damping = take(d, h, 2) + 3;
    f.cdef_bits = take(d, h, 2);
    for i in 1 << f.cdef_bits {
        for p in 2 {
            if p == 1 && v.seq.mono { continue; }
            f.cdef[i * 4 + p * 2] = take(d, h, 4);
            let s = take(d, h, 2);
            f.cdef[i * 4 + p * 2 + 1] = if s == 3 { 4 } else { s };
        }
    }
}

// Which filters restore each plane: 0 none, 1 either, 2 Wiener, 3 self-guided.
fn restoration(v: Session&, d: const u8[:], h: Head&) {
    if (f.all_lossless && f.w == f.up_w) || f.intrabc || !v.seq.restore { return; }
    var chroma = false;
    for i in f.planes {
        f.lr[i] = take(d, h, 2);
        if f.lr[i] != 0 { f.lr_on = true; if i > 0 { chroma = true; } }
    }
    if !f.lr_on { return; }
    var shift = take(d, h, 1);
    if f.big { shift += 1; } else if shift != 0 { shift += take(d, h, 1); }
    f.lr_log[0] = 6 + shift;
    f.lr_log[1] = f.lr_log[0];
    if f.sx == 1 && f.sy == 1 && chroma { f.lr_log[1] -= take(d, h, 1); }
    f.lr_log[2] = f.lr_log[1];
}

// The two references of blocks in skip mode: the nearest ones on both sides,
// or the two nearest before this frame.
fn skip_mode_refs(v: Session&) -> bool {
    let bits = v.seq.order_bits;
    if f.intra || !f.pairs || bits == 0 { return false; }
    var before = 0;
    var after = 0;
    for i in 1..8 {
        let far = f.from[i];
        if far < 0 && (before == 0 || apart(f.hints[i], f.hints[before], bits) > 0) { before = i; }
        if far > 0 && (after == 0 || apart(f.hints[i], f.hints[after], bits) < 0) { after = i; }
    }
    if before == 0 { return false; }
    if after == 0 {
        for i in 1..8 {
            if apart(f.hints[i], f.hints[before], bits) < 0 && (after == 0 || apart(f.hints[i], f.hints[after], bits) > 0) { after = i; }
        }
        if after == 0 { return false; }
    }
    f.skip_ref[0] = smaller(before, after);
    f.skip_ref[1] = larger(before, after);
    return true;
}

fn global_motion(v: Session&, d: const u8[:], h: Head&) {
    for r in 8 {
        for i in 6 { f.motion[r * 6 + i] = if i % 3 == 2 { 65536 } else { 0 }; }
    }
    if f.intra { return; }
    let old = if f.primary == 7 { f.motion } else { v.pool[v.refs[f.ref_at[f.primary + 1]]].motion };
    for r in 1..8 {
        var kind = 0;
        if flag(d, h) { kind = if flag(d, h) { 2 } else if flag(d, h) { 1 } else { 3 }; }
        f.motion_kind[r] = kind;
        let m = r * 6;
        for n in 6 {
            // First the matrix, then the shift.
            let i = if n < 4 { n + 2 } else { n - 4 };
            if (i >= 2 && kind < 2) || (i >= 4 && kind < 3) || kind == 0 { continue; }
            var bits = 12;
            var fine = 15;
            if i < 2 {
                let low = (!f.hp) as i64;
                if kind == 1 { bits = 9 - low; fine = 3 - low; } else { fine = 6; }
            }
            let shift = 16 - fine;
            let one = i % 3 == 2;
            let guess = (old[m + i] >> shift) - (if one { 1 << fine } else { 0 });
            f.motion[m + i] = (guessed(d, h, -(1 << bits), (1 << bits) + 1, guess) << shift) + (if one { 65536 } else { 0 });
            if kind == 2 && i == 3 {
                f.motion[m + 4] = -f.motion[m + 3];
                f.motion[m + 5] = f.motion[m + 2];
            }
        }
        if kind >= 2 { f.shear_ok[r] = shear(f.motion[m..m + 6], f.shear[r * 4..r * 4 + 4]); }
    }
}

fn points(d: const u8[:], h: Head&, most: i64, to: i64[:]) -> i64 {
    let n = take(d, h, 4);
    if n > most { f.bad = true; return 0; }
    for i in n {
        to[i * 2] = take(d, h, 8);
        to[i * 2 + 1] = take(d, h, 8);
        if i > 0 && to[i * 2] <= to[i * 2 - 2] { f.bad = true; }
    }
    return n;
}

fn film_grain(v: Session&, d: const u8[:], h: Head&) {
    if !v.seq.grain || (!f.show && !f.showable) { return; }
    let g = &f.grain;
    g.on = flag(d, h);
    if !g.on { return; }
    let seed = take(d, h, 16);
    if f.kind == 1 && !flag(d, h) {
        let r = take(d, h, 3);
        var found = false;
        for i in 1..8 { if f.ref_at[i] == r { found = true; } }
        if !found || v.refs[r] < 0 { f.bad = true; return; }
        g = v.pool[v.refs[r]].grain;
        g.seed = seed;
        return;
    }
    g.seed = seed;
    g.points[0] = points(d, h, 14, g.at[0..28]);
    if !v.seq.mono { g.from_luma = flag(d, h); }
    if !v.seq.mono && !g.from_luma && !(f.sx == 1 && f.sy == 1 && g.points[0] == 0) {
        g.points[1] = points(d, h, 10, g.at[28..56]);
        g.points[2] = points(d, h, 10, g.at[56..84]);
        if f.sx == 1 && f.sy == 1 && (g.points[1] == 0) != (g.points[2] == 0) { f.bad = true; }
    }
    g.scaling = take(d, h, 2) + 8;
    g.lag = take(d, h, 2);
    let n = 2 * g.lag * (g.lag + 1);
    if g.points[0] > 0 { for i in n { g.ar[i] = take(d, h, 8) - 128; } }
    for p in 1..3 {
        if !g.from_luma && g.points[p] == 0 { continue; }
        for i in n + (g.points[0] > 0) as i64 { g.ar[p * 25 + i] = take(d, h, 8) - 128; }
    }
    g.ar_shift = take(d, h, 2) + 6;
    g.scale_shift = take(d, h, 2);
    for p in 1..3 {
        if g.points[p] == 0 { continue; }
        g.mult[p] = take(d, h, 8) - 128;
        g.luma_mult[p] = take(d, h, 8) - 128;
        g.offset[p] = take(d, h, 9) - 256;
    }
    g.overlap = flag(d, h);
    g.clip = flag(d, h);
}

// Returns the picture to show for a header that only repeats one, -1 for a
// frame that follows, -2 for a damaged header.
fn frame_header(v: Session&, s: Store&, d: const u8[:], h: Head&, temporal: i64, spatial: i64) -> i64 {
    let q = &v.seq;
    if !q.ready { return -2; }
    f = Frame {};
    f.show = true;
    f.resilient = true;
    if !q.reduced {
        if flag(d, h) {
            let r = take(d, h, 3);
            if q.model && !q.equal_ticks { let _time = take(d, h, q.time_bits); }
            let id = if q.ids { take(d, h, q.id_bits) } else { 0 };
            let p = v.refs[r];
            if f.bad || p < 0 || !v.pool[p].showable || (q.ids && v.pool[p].id != id) { return -2; }
            if v.pool[p].kind == 0 {
                // Showing a key frame late starts anew from it.
                v.pool[p].showable = false;
                v.frame_id = v.pool[p].id;
                for i in 8 { v.refs[i] = p; }
            }
            return p;
        }
        f.kind = take(d, h, 2);
        f.show = flag(d, h);
        if f.show {
            if q.model && !q.equal_ticks { let _time = take(d, h, q.time_bits); }
            f.showable = f.kind != 0;
        } else { f.showable = flag(d, h); }
        f.resilient = f.kind == 3 || (f.kind == 0 && f.show) || flag(d, h);
    }
    f.intra = f.kind == 0 || f.kind == 2;
    let anew = f.kind == 0 && f.show;
    if anew { for i in 8 { v.refs[i] = -1; } }
    f.adapt = !flag(d, h);
    f.screen = if q.screen == 2 { flag(d, h) } else { q.screen != 0 };
    if f.screen { f.whole = if q.whole == 2 { flag(d, h) } else { q.whole != 0 }; }
    if f.intra { f.whole = true; }
    if q.ids {
        let before = v.frame_id;
        v.frame_id = take(d, h, q.id_bits);
        if !anew {
            let m = 1 << q.id_bits;
            if before >= 0 {
                let step = (v.frame_id - before + m) & (m - 1);
                if step == 0 || step >= m / 2 { return -2; }
            }
            for i in 8 {
                if v.refs[i] >= 0 && ((v.frame_id - v.pool[v.refs[i]].id + m) & (m - 1)) > (1 << q.delta_id_bits) { v.refs[i] = -1; }
            }
        }
    } else { v.frame_id = 0; }
    f.own_size = f.kind == 3 || (!q.reduced && flag(d, h));
    f.hint = take(d, h, q.order_bits);
    f.primary = if f.intra || f.resilient { 7 } else { take(d, h, 3) };
    if q.model && flag(d, h) {
        for i in q.ops {
            let idc = q.op_idc[i];
            if q.op_model[i] && (idc == 0 || (((idc >> temporal) & 1) != 0 && ((idc >> (spatial + 8)) & 1) != 0)) {
                let _time = take(d, h, q.remove_bits);
            }
        }
    }
    f.refresh = 255;
    if !(f.kind == 3 || anew) {
        f.refresh = take(d, h, 8);
        if f.kind == 2 && f.refresh == 255 { return -2; }
    }
    if (!f.intra || f.refresh != 255) && f.resilient && q.order_bits > 0 {
        for i in 8 {
            let hint = take(d, h, q.order_bits);
            if v.refs[i] >= 0 && v.pool[v.refs[i]].hint != hint { v.refs[i] = -1; }
        }
    }
    f.planes = if q.mono { 1 } else { 3 };
    f.sx = q.sx;
    f.sy = q.sy;
    f.depth = q.depth;
    f.big = q.big;
    if f.intra {
        frame_size(v, d, h);
        if f.screen && f.w == f.up_w { f.intrabc = flag(d, h); }
    } else {
        let brief = q.order_bits > 0 && flag(d, h);
        if brief {
            let last = take(d, h, 3);
            let gold = take(d, h, 3);
            if !short_refs(v, last, gold) { return -2; }
        }
        for i in 1..8 {
            if !brief { f.ref_at[i] = take(d, h, 3); }
            let p = v.refs[f.ref_at[i]];
            if p < 0 { return -2; }
            if q.ids {
                let m = 1 << q.id_bits;
                let back = take(d, h, q.delta_id_bits) + 1;
                if v.pool[p].id != ((v.frame_id + m - back) & (m - 1)) { return -2; }
            }
        }
        var found = false;
        if f.own_size && !f.resilient {
            for i in 1..8 {
                if !found && flag(d, h) {
                    found = true;
                    let p = &v.pool[v.refs[f.ref_at[i]]];
                    f.w = p.w;
                    f.h = p.h;
                    superres_size(v, d, h);
                }
            }
        }
        if !found { frame_size(v, d, h); }
        f.hp = !f.whole && flag(d, h);
        f.filter = if flag(d, h) { 4 } else { take(d, h, 2) };
        f.switchable = flag(d, h);
        f.use_mvs = !f.resilient && q.ref_mvs && flag(d, h);
        for i in 1..8 {
            let p = &v.pool[v.refs[f.ref_at[i]]];
            if 2 * f.w < p.w || 2 * f.h < p.h || f.w > 16 * p.w || f.h > 16 * p.h { return -2; }
            if p.depth != f.depth || p.sx != f.sx || p.sy != f.sy || p.mono != q.mono { return -2; }
            f.hints[i] = p.hint;
            f.from[i] = apart(p.hint, f.hint, q.order_bits);
            f.to[i] = apart(f.hint, p.hint, q.order_bits);
            f.bias[i] = f.from[i] > 0;
            let y, u, vv, ys, cs = planes(p);
            f.refs[i] = Ref {
                y: y, u: u, v: vv, ys: ys, cs: cs, w: p.w, h: p.h,
                scaled: p.w != f.w || p.h != f.h,
                sx: ((p.w << 14) + (f.w >> 1)) / f.w, sy: ((p.h << 14) + (f.h >> 1)) / f.h
            };
        }
    }
    if f.bad || (if most > 0 { f.up_w * f.h > most } else { f.up_w > MAX_SIDE || f.h > MAX_SIDE }) { return -2; }
    f.adapt_end = f.adapt && !q.reduced && !flag(d, h);
    if !tile_info(d, h) { return -2; }
    quantizer(v, d, h);
    segments(v, d, h);
    if f.q > 0 && flag(d, h) {
        f.delta_q = true;
        f.q_scale = take(d, h, 2);
        if !f.intrabc { f.delta_lf = flag(d, h); }
        if f.delta_lf {
            f.lf_scale = take(d, h, 2);
            f.lf_multi = flag(d, h);
        }
    }
    f.all_lossless = true;
    for i in 8 {
        f.seg_q[i] = segment_q(i, f.q);
        f.lossless[i] = f.seg_q[i] == 0 && (f.dq[0] | f.dq[1] | f.dq[2] | f.dq[3] | f.dq[4]) == 0;
        if !f.lossless[i] { f.all_lossless = false; }
    }
    if f.all_lossless && f.delta_q { return -2; }
    loop_filter(v, d, h);
    cdef_info(v, d, h);
    restoration(v, d, h);
    f.tx_select = !f.all_lossless && flag(d, h);
    f.pairs = !f.intra && flag(d, h);
    f.skip_mode = skip_mode_refs(v) && flag(d, h);
    f.warped = !f.intra && !f.resilient && q.warped && flag(d, h);
    f.small_tx = flag(d, h);
    global_motion(v, d, h);
    film_grain(v, d, h);
    if f.bad || !take_picture(v, s) { return -2; }
    return -1;
}

// Symbols.

// `value` has the 15 bits that the range is compared with from bit 48 on, and
// `n` counts the bits after them. All bits are the other way round.
struct Bits { at: i64 = 0, end: i64 = 0, value: u64 = 0, range: i64 = 32768, n: i64 = -15 }

var b: Bits = Bits {};
// The probabilities that the tile has now.
var cdf: u64[2119] = [0; 2119];
// Ones in the lanes before one of them, for the four words of a table.
const ALL: u64 = 0xFFFFFFFFFFFFFFFF;
const BEFORE: u64[5] = [0, 0xFFFF, 0xFFFFFFFF, 0xFFFFFFFFFFFF, 0xFFFFFFFFFFFFFFFF];
// What a lane can hold after a shift by the rate.
const RATE_MASK: u64[8] = [
    0xFFFFFFFFFFFFFFFF, 0x7FFF7FFF7FFF7FFF, 0x3FFF3FFF3FFF3FFF, 0x1FFF1FFF1FFF1FFF,
    0x0FFF0FFF0FFF0FFF, 0x07FF07FF07FF07FF, 0x03FF03FF03FF03FF, 0x01FF01FF01FF01FF
];

fn more(d: const u8[:]) {
    // Bits that were already there come again, with the same value.
    let n = b.n;
    if b.at + 8 <= b.end {
        b.value = b.value | ((binary::u64be(d, b.at) ^ ALL) >> ((16 + n) as! u64));
        let bytes = (48 - n) >> 3;
        b.at += bytes;
        b.n = n + bytes * 8;
        return;
    }
    var at = 40 - n;
    while at >= 0 {
        let v: u64 = if b.at < b.end { (d[b.at] ^ 255) as u64 } else { 255 };
        b.value = b.value | (v << (at as! u64));
        b.at += 1;
        b.n += 8;
        at -= 8;
    }
}
fn begin_symbols(d: const u8[:], from: i64, to: i64) {
    b = Bits { at: from, end: to };
    more(d);
}
inline fn shrink(d: const u8[:], value: u64, range: i64) {
    let k = clz(range as! u64) - 48;
    b.range = range << k;
    b.value = value << (k as! u64);
    b.n -= k;
    if b.n < 0 { more(d); }
}

// One of n symbols, at most 16.
fn symbol(d: const u8[:], at: i64, n: i64) -> i64 {
    let r = b.range >> 8;
    let top = (b.value >> 48) as! i64;
    var before = b.range;
    var low = 0;
    var i = 0;
    while i < n - 1 {
        let p = ((cdf[at + (i >> 2)] >> (((i & 3) * 16) as! u64)) & 0xFFFF) as! i64;
        low = ((r * (p >> 6)) >> 1) + 4 * (n - 1 - i);
        if top >= low { break; }
        before = low;
        low = 0;
        i += 1;
    }
    shrink(d, b.value - ((low as! u64) << 48), before - low);
    if f.adapt { learn(at, n, i); }
    return i;
}
fn learn(at: i64, n: i64, got: i64) {
    let last = (n + 3) >> 2;
    let count = cdf[at + last - 1] >> 48;
    let rate = 4 + (count >> 4) + ((n > 3) as u64);
    let m = RATE_MASK[rate as! i64];
    for w in last {
        let c = cdf[at + w];
        let lanes = smaller(n - 1 - w * 4, 4);
        let used = BEFORE[lanes];
        let up = BEFORE[limit(got - w * 4, 0, 4)];
        cdf[at + w] = c + ((((0x8000800080008000 - (c & used)) >> rate) & m) & up & used) - (((c >> rate) & m) & used & ~up);
    }
    if count < 32 { cdf[at + last - 1] += 1 << 48; }
}
fn flip(d: const u8[:], at: i64) -> bool {
    let c = cdf[at];
    let p = (c & 0xFFFF) as! i64;
    let low = (((b.range >> 8) * (p >> 6)) >> 1) + 4;
    let off = (b.value >> 48) as! i64 >= low;
    if off { shrink(d, b.value - ((low as! u64) << 48), b.range - low); } else { shrink(d, b.value, low); }
    if f.adapt {
        let count = c >> 48;
        let rate = (4 + (count >> 4)) as! i64;
        let q = if off { p - (p >> rate) } else { p + ((32768 - p) >> rate) };
        cdf[at] = (q as! u64) | ((count + ((count < 32) as u64)) << 48);
    }
    return !off;
}
// A bit that comes with probability p of 32768, without learning.
fn chance(d: const u8[:], p: i64) -> bool {
    let low = (((b.range >> 8) * (p >> 6)) >> 1) + 4;
    if (b.value >> 48) as! i64 >= low { shrink(d, b.value - ((low as! u64) << 48), b.range - low); return false; }
    shrink(d, b.value, low);
    return true;
}
fn bit(d: const u8[:]) -> i64 { return chance(d, 16384) as i64; }
fn bits(d: const u8[:], n: i64) -> i64 {
    var r = 0;
    for _ in n { r = r * 2 + bit(d); }
    return r;
}
fn bits_below(d: const u8[:], n: i64) -> i64 {
    if n <= 1 { return 0; }
    let w = floor_log(n) + 1;
    let m = (1 << w) - n;
    let r = bits(d, w - 1);
    if r < m { return r; }
    return r * 2 - m + bit(d);
}
fn bits_guessed(d: const u8[:], lo: i64, hi: i64, r: i64, k: i64) -> i64 {
    let count = hi - lo;
    var i = 0;
    var from = 0;
    var got = 0;
    while true {
        let n = if i != 0 { k + i - 1 } else { k };
        let step = 1 << n;
        if count <= from + 3 * step { got = bits_below(d, count - from) + from; break; }
        if bit(d) == 0 { got = bits(d, n) + from; break; }
        i += 1;
        from += step;
    }
    return near_guess(count, r - lo, got) + lo;
}

// The next frame that starts from these counts anew.
fn clear_counts(c: u64[:]) {
    var i = 0;
    let t = ks_av1_tables::COUNTERS[..];
    while i < t.len {
        for j in t[i + 1] as i64 {
            let w = j * t[i + 2] + t[i] + t[i + 3];
            c[w] = c[w] & 0xFFFFFFFFFFFF;
        }
        i += 4;
    }
}

// Blocks.

// What later blocks and the filters want to know about a block. A vector is
// 16 bits down, then 16 bits to the right, in eighths of a pixel.
struct Mode {
    mv0: u32 = 0, mv1: u32 = 0, pal: u32 = 0,
    size: u8 = 0, skip: bool = false, inter: bool = false, mode: u8 = 0,
    ref0: i8 = 0, ref1: i8 = -1, filter0: u8 = 0, filter1: u8 = 0,
    seg: u8 = 0, uv: u8 = 0, uv_tx: u8 = 0, skip_mode: bool = false,
    seg_pred: bool = false, masked: bool = false, average: bool = false,
    pal_y: u8 = 0, pal_uv: u8 = 0,
    level: u8[4] = [0; 4]
}
root struct Work {
    modes: Mode[>..] = [],
    // For each 4x4: its block's number plus one, or 0 when it has none yet.
    cells: u32[>..] = [],
    // The size of its luma transform.
    tx: u8[>..] = [],
    palettes: u16[>..] = [],
    // For each 64x64: which CDEF strengths, 255 for none.
    cdef: u8[>..] = [],
    // For each unit: kind, then what the filter needs.
    lr: i16[>..] = [],
    // Vectors of the references, moved to where they cross this frame, and
    // over how many frames they went.
    field: u64[>..] = [],
    // Whether transforms beside had coefficients, for each plane.
    above: u8[>..] = [],
    // Pictures between filters, and the one that is shown.
    mid: u8[>..] = [],
    side: u8[>..] = [],
    show: u8[>..] = [],
    // The same with 8 bits.
    thin: u8[>..] = [],
}
var w: Work = Work {};

struct Tile {
    row0: i64 = 0, row1: i64 = 0, col0: i64 = 0, col1: i64 = 0,
    q: i64 = 0, lf: i64[4] = [0; 4], lf_any: bool = false, deltas: bool = false,
    lr: i64[24] = [0; 24], cells: i64 = 0
}
var t: Tile = Tile {};
// Levels and signs of the coefficients to the left, for each plane.
var beside: u8[384] = [0; 384];

struct Block {
    row: i64 = 0, col: i64 = 0, size: i64 = 0, wl: i64 = 0, hl: i64 = 0, w4: i64 = 0, h4: i64 = 0,
    at: i64 = 0, cell: i64 = 0, chroma: bool = false, uv_size: i64 = 0,
    up: bool = false, left: bool = false, up_uv: bool = false, left_uv: bool = false,
    // The numbers of the blocks above and to the left.
    a: i64 = 0, l: i64 = 0,
    seg: i64 = 0, skip: bool = false, skip_mode: bool = false, inter: bool = false, copy: bool = false,
    mode: i64 = 0, uv: i64 = 0, angle: i64 = 0, angle_uv: i64 = 0, cfl_u: i64 = 0, cfl_v: i64 = 0,
    filter_mode: i64 = -1, smooth_uv: bool = false,
    pal_y: i64 = 0, pal_uv: i64 = 0, colours: u16[24] = [0; 24],
    ref0: i64 = 0, ref1: i64 = -1,
    mv: u32[2] = [0; 2], global: u32[2] = [0; 2],
    // Candidates, two vectors each, with their weights.
    stack: u64[9] = [0; 9], weights: i64[9] = [0; 9], found: i64 = 0, nearest: i64 = 0, pick: i64 = 0,
    new_context: i64 = 0, zero_context: i64 = 0, ref_context: i64 = 0,
    ii_mode: i64 = -1, ii_wedge: bool = false, wedge: i64 = 0, wedge_sign: i64 = 0, inverse: bool = false,
    motion: i64 = 0, blend: i64 = 2, samples: i64 = 0, sample: i64[32] = [0; 32],
    local: i64[6] = [0; 6], local_shear: i64[4] = [0; 4], local_ok: bool = false,
    filter0: i64 = 0, filter1: i64 = 0,
    tx: i64 = 0, uv_tx: i64 = 0, luma_w: i64 = 0, luma_h: i64 = 0, luma_ready: bool = false
}
var k: Block = Block {};
// The colour numbers of blocks with palettes, 64 a row: luma, then chroma.
var numbers: u8[8192] = [0; 8192];

inline fn down(v: u32) -> i64 { return v as! i16; }
inline fn across(v: u32) -> i64 { return (v >> 16) as! i16; }
inline fn vector(y: i64, x: i64) -> u32 { return ((y & 0xFFFF) | ((x & 0xFFFF) << 16)) as! u32; }
inline fn mode_at(row: i64, col: i64) -> i64 { return w.cells[row * t.cells + col] as! i64 - 1; }
inline fn is_smooth(mode: i64) -> bool { return mode >= SMOOTH && mode <= SMOOTH_H; }
inline fn thin(size: i64) -> bool { return WL[size] == 0 || HL[size] == 0; }

fn one_block(s: Store&, d: const u8[:], row: i64, col: i64, size: i64) -> bool {
    if row >= f.rows || col >= f.cols { return true; }
    k.row = row;
    k.col = col;
    k.size = size;
    k.wl = WL[size];
    k.hl = HL[size];
    k.w4 = 1 << k.wl;
    k.h4 = 1 << k.hl;
    k.cell = row * t.cells + col;
    k.chroma = f.planes > 1 && ((row & 1) != 0 || f.sy == 0 || k.h4 > 1) && ((col & 1) != 0 || f.sx == 0 || k.w4 > 1);
    k.uv_size = SIZE_OF[larger(k.wl - f.sx, 0) * 6 + larger(k.hl - f.sy, 0)];
    k.up = row > t.row0;
    k.left = col > t.col0;
    k.up_uv = row - (f.sy & k.h4) > t.row0;
    k.left_uv = col - (f.sx & k.w4) > t.col0;
    k.a = if k.up { mode_at(row - 1, col) } else { -1 };
    k.l = if k.left { mode_at(row, col - 1) } else { -1 };
    k.at = w.modes.len;
    k.copy = false;
    k.skip_mode = false;
    k.pal_y = 0;
    k.pal_uv = 0;
    k.filter_mode = -1;
    k.angle = 0;
    k.angle_uv = 0;
    k.uv = 0;
    k.ref0 = 0;
    k.ref1 = -1;
    k.mv = [0, 0];
    k.ii_mode = -1;
    k.motion = 0;
    k.blend = BY_AVERAGE;
    k.filter0 = 0;
    k.filter1 = 0;
    k.luma_ready = false;
    w.modes.push(Mode { size: size as! u8 });
    // Later blocks look for it here, at first this one's own transforms.
    let mark = (k.at + 1) as! u32;
    for y in k.h4 {
        let line = w.cells[k.cell + y * t.cells..];
        for x in k.w4 { line[x] = mark; }
    }
    if f.intra { if !intra_info(s, d) { return false; } } else if !inter_info(s, d) { return false; }
    let m = &w.modes[k.at];
    m.skip = k.skip;
    m.inter = k.inter;
    m.mode = k.mode as! u8;
    m.ref0 = k.ref0 as! i8;
    m.ref1 = k.ref1 as! i8;
    m.mv0 = k.mv[0];
    m.mv1 = k.mv[1];
    m.filter0 = k.filter0 as! u8;
    m.filter1 = k.filter1 as! u8;
    m.seg = k.seg as! u8;
    m.uv = k.uv as! u8;
    m.skip_mode = k.skip_mode;
    m.pal_y = k.pal_y as! u8;
    m.pal_uv = k.pal_uv as! u8;
    if (k.pal_y | k.pal_uv) != 0 {
        m.pal = w.palettes.len as! u32;
        for i in 16 { w.palettes.push(k.colours[i]); }
        if k.pal_y != 0 { colour_numbers(d, 0, k.pal_y); }
        if k.pal_uv != 0 { colour_numbers(d, 4096, k.pal_uv); }
    }
    if (f.lf[0] | f.lf[1]) != 0 {
        let moved = ((HAS_MOVED >> k.mode) & 1) * (k.ref0 > 0) as i64;
        for i in 4 { m.level[i] = level_of(i, k.seg, k.ref0, moved) as! u8; }
    }
    transform_sizes(d);
    k.uv_tx = if f.lossless[k.seg] { T4X4 } else { let u = k.uv_size;
        // No side of 64 for chroma.
        SIZE_OF[smaller(WL[u], 3) * 6 + smaller(HL[u], 3)] };
    m.uv_tx = k.uv_tx as! u8;
    if k.skip { forget_levels(); }
    if k.inter && !predict_inter(s) { return false; }
    if !residual(s, d) { return false; }
    if f.segs.on && f.segs.update {
        let wide = smaller(f.cols - col, k.w4);
        for y in smaller(f.rows - row, k.h4) {
            let line = s.seg[f.seg + (row + y) * f.cols + col..];
            for x in wide { line[x] = k.seg as! u8; }
        }
    }
    if !f.intra && f.refresh != 0 { keep_vectors(s); }
    return true;
}

// The levels of the deblocking filter, for luma across and down, U and V.
fn level_of(i: i64, segment: i64, ref: i64, moved: i64) -> i64 {
    var v = f.lf[i];
    if t.lf_any { v = limit(v + t.lf[if f.lf_multi { i } else { 0 }], 0, 63); }
    if has(segment, i + 1) { v = limit(v + f.segs.data[segment * 8 + i + 1], 0, 63); }
    if f.lf_deltas {
        let shift = v >> 5;
        if ref == 0 { v += f.lf_delta[0] << shift; }
        else { v += (f.lf_delta[ref] << shift) + (f.lf_delta[8 + moved] << shift); }
        v = limit(v, 0, 63);
    }
    return v;
}

// Which segment.

fn read_segment(s: Store&, d: const u8[:]) -> bool {
    let at = f.seg + k.row * f.cols + k.col;
    let up: i64 = if k.up { s.seg[at - f.cols] } else { -1 };
    let left: i64 = if k.left { s.seg[at - 1] } else { -1 };
    let corner: i64 = if k.up && k.left { s.seg[at - f.cols - 1] } else { -1 };
    let guess = if up < 0 { larger(left, 0) } else if left < 0 { up } else if corner == up { up } else { left };
    k.seg = guess;
    if k.skip { return true; }
    let context = if corner < 0 { 0 } else if corner == up && corner == left { 2 }
        else { (corner == up || corner == left || up == left) as i64 };
    let got = symbol(d, ks_av1_tables::SEGMENT + context * 2, 8);
    let count = f.segs.last + 1;
    var v = got;
    if guess >= count - 1 { v = if guess == 0 { got } else { count - got - 1 }; }
    else if guess != 0 {
        let near = if (got & 1) != 0 { guess + ((got + 1) >> 1) } else { guess - (got >> 1) };
        if guess * 2 < count { if got <= guess * 2 { v = near; } }
        else { v = if got <= (count - guess - 1) * 2 { near } else { count - got - 1 }; }
    }
    k.seg = v;
    return v >= 0 && v < count;
}
fn old_segment(s: Store&) -> i64 {
    if f.seg_before < 0 { return 0; }
    var least = 7;
    for y in smaller(f.rows - k.row, k.h4) {
        let line = s.seg[f.seg_before + (k.row + y) * f.cols + k.col..];
        for x in smaller(f.cols - k.col, k.w4) { least = smaller(least, line[x]); }
    }
    return least;
}
fn inter_segment(s: Store&, d: const u8[:], first: bool) -> bool {
    if !f.segs.on { k.seg = 0; return true; }
    if !f.segs.update { k.seg = old_segment(s); return true; }
    if first {
        if !f.segs.early { k.seg = 0; return true; }
    } else if k.skip { return read_segment(s, d); }
    if f.segs.temporal {
        let context = (k.up && w.modes[k.a].seg_pred) as i64 + (k.left && w.modes[k.l].seg_pred) as i64;
        if flip(d, ks_av1_tables::SEG_PRED + context) {
            w.modes[k.at].seg_pred = true;
            k.seg = old_segment(s);
            return true;
        }
    }
    return read_segment(s, d);
}

fn read_skip(d: const u8[:]) {
    if f.segs.early && has(k.seg, SEG_SKIP) { k.skip = true; return; }
    let context = (k.up && w.modes[k.a].skip) as i64 + (k.left && w.modes[k.l].skip) as i64;
    k.skip = flip(d, ks_av1_tables::SKIP + context);
}
fn cdef_strength(d: const u8[:]) {
    if k.skip || !f.cdef_on { return; }
    let wide = (f.cols + 47) >> 4;
    let at = (k.row >> 4) * wide + (k.col >> 4);
    if w.cdef[at] != 255 { return; }
    let v = bits(d, f.cdef_bits) as! u8;
    w.cdef[at] = v;
    if k.w4 > 16 { w.cdef[at + 1] = v; }
    if k.h4 > 16 { w.cdef[at + wide] = v; }
    if k.w4 > 16 && k.h4 > 16 { w.cdef[at + wide + 1] = v; }
}
fn read_delta(d: const u8[:], at: i64, scale: i64) -> i64 {
    var v = symbol(d, at, 4);
    if v == 3 {
        let n = bits(d, 3) + 1;
        v = bits(d, n) + (1 << n) + 1;
    }
    if v == 0 { return 0; }
    return if bit(d) != 0 { -(v << scale) } else { v << scale };
}
fn superblock_deltas(d: const u8[:]) {
    if !t.deltas { return; }
    t.deltas = false;
    if k.skip && k.size == (if f.big { B128 } else { B64X64 }) { return; }
    let by = read_delta(d, ks_av1_tables::DELTA_Q, f.q_scale);
    if by != 0 { t.q = limit(t.q + by, 1, 255); }
    if !f.delta_lf { return; }
    let n = if f.lf_multi { if f.planes > 1 { 4 } else { 2 } } else { 1 };
    for i in n {
        let more = read_delta(d, if f.lf_multi { ks_av1_tables::DELTA_LFS + i } else { ks_av1_tables::DELTA_LF }, f.lf_scale);
        t.lf[i] = limit(t.lf[i] + more, -63, 63);
    }
    t.lf_any = (t.lf[0] | t.lf[1] | t.lf[2] | t.lf[3]) != 0;
}

// Blocks from pixels around them.

fn intra_info(s: Store&, d: const u8[:]) -> bool {
    k.skip = false;
    k.seg = 0;
    if f.segs.on && f.segs.early && !read_segment(s, d) { return false; }
    read_skip(d);
    if f.segs.on && !f.segs.early && !read_segment(s, d) { return false; }
    cdef_strength(d);
    superblock_deltas(d);
    if f.intrabc && flip(d, ks_av1_tables::INTRABC) {
        k.copy = true;
        k.inter = true;
        k.mode = DC;
        k.filter0 = 3;
        k.filter1 = 3;
        find_vectors(s, false);
        return copied_vector(d);
    }
    k.inter = false;
    let up: i64 = if k.up { w.modes[k.a].mode } else { DC };
    let left: i64 = if k.left { w.modes[k.l].mode } else { DC };
    k.mode = symbol(d, ks_av1_tables::KEY_MODE + (Y_CONTEXT[up] * 5 + Y_CONTEXT[left]) * 4, 13);
    intra_rest(d);
    return true;
}
fn read_angle(d: const u8[:], mode: i64) -> i64 {
    if mode < VERTICAL || mode > 8 || k.wl + k.hl < 2 || (thin(k.size) && k.wl + k.hl < 2) { return 0; }
    return symbol(d, ks_av1_tables::ANGLE + (mode - VERTICAL) * 2, 7) - 3;
}
fn intra_rest(d: const u8[:]) {
    k.angle = read_angle(d, k.mode);
    if k.chroma {
        let with_luma = if f.lossless[k.seg] { k.uv_size == 0 } else { k.wl <= 3 && k.hl <= 3 };
        k.uv = symbol(d, ks_av1_tables::UV_MODE + (with_luma as i64 * 13 + k.mode) * 4, if with_luma { 14 } else { 13 });
        if k.uv == CFL { luma_factors(d); }
        k.smooth_uv = false;
        if k.left_uv {
            let m = &w.modes[mode_at(k.row + (~k.row & f.sy), k.col - 1 - (k.col & f.sx))];
            if m.ref0 <= 0 && is_smooth(m.uv) { k.smooth_uv = true; }
        }
        if k.up_uv {
            let m = &w.modes[mode_at(k.row - 1 - (k.row & f.sy), k.col + (~k.col & f.sx))];
            if m.ref0 <= 0 && is_smooth(m.uv) { k.smooth_uv = true; }
        }
        k.angle_uv = read_angle(d, k.uv);
    }
    if f.screen && k.wl + k.hl >= 2 && k.size <= B64X64 { read_palettes(d); }
    if filter_allowed() && flip(d, ks_av1_tables::USE_FILTER + k.size) { k.filter_mode = symbol(d, ks_av1_tables::FILTER_MODE, 5); }
}
fn filter_allowed() -> bool { return filter_on && k.mode == DC && k.pal_y == 0 && k.wl <= 3 && k.hl <= 3; }
var filter_on: bool = false;

fn luma_factors(d: const u8[:]) {
    let signs = symbol(d, ks_av1_tables::CFL_SIGN, 8) + 1;
    let u = signs / 3;
    let v = signs % 3;
    k.cfl_u = 0;
    k.cfl_v = 0;
    // 1 is negative, 2 positive.
    if u != 0 {
        let n = symbol(d, ks_av1_tables::CFL_ALPHA + ((u - 1) * 3 + v) * 4, 16) + 1;
        k.cfl_u = if u == 1 { -n } else { n };
    }
    if v != 0 {
        let n = symbol(d, ks_av1_tables::CFL_ALPHA + ((v - 1) * 3 + u) * 4, 16) + 1;
        k.cfl_v = if v == 1 { -n } else { n };
    }
}

fn read_palettes(d: const u8[:]) {
    let size = k.wl + k.hl - 2;
    if k.mode == DC {
        let context = (k.up && w.modes[k.a].pal_y != 0) as i64 + (k.left && w.modes[k.l].pal_y != 0) as i64;
        if flip(d, ks_av1_tables::PAL_Y + size * 3 + context) {
            k.pal_y = symbol(d, ks_av1_tables::PAL_Y_SIZE + size * 2, 7) + 2;
            read_colours(d, 0, k.pal_y);
        }
    }
    if k.chroma && k.uv == DC {
        if flip(d, ks_av1_tables::PAL_UV + (k.pal_y != 0) as i64) {
            k.pal_uv = symbol(d, ks_av1_tables::PAL_UV_SIZE + size * 2, 7) + 2;
            read_colours(d, 1, k.pal_uv);
        }
    }
}
fn read_colours(d: const u8[:], p: i64, n: i64) {
    // First those of the blocks above and to the left, in order.
    var known: u16[17] = [0; 17];
    var count = 0;
    var ua = 0;
    var ue = 0;
    var la = 0;
    var le = 0;
    if k.up && (k.row & 15) != 0 {
        let m = &w.modes[k.a];
        ua = (m.pal as i64) + p * 8;
        ue = ua + ((if p == 0 { m.pal_y } else { m.pal_uv }) as i64);
    }
    if k.left {
        let m = &w.modes[k.l];
        la = (m.pal as i64) + p * 8;
        le = la + ((if p == 0 { m.pal_y } else { m.pal_uv }) as i64);
    }
    while ua < ue || la < le {
        var c: u16 = 0;
        if la >= le || (ua < ue && w.palettes[ua] <= w.palettes[la]) { c = w.palettes[ua]; ua += 1; }
        else { c = w.palettes[la]; la += 1; }
        if count == 0 || known[count - 1] != c { known[count] = c; count += 1; }
    }
    let to = k.colours[p * 8..p * 8 + 8];
    var got = 0;
    for i in count { if got < n && bit(d) != 0 { to[got] = known[i]; got += 1; } }
    let own = got;
    let depth = f.depth;
    let most = (1 << depth) - 1;
    if got < n { to[got] = bits(d, depth) as! u16; got += 1; }
    if got < n {
        let least = (p == 0) as i64;
        var size = depth - 3 + bits(d, 2);
        while got < n {
            let v = smaller((to[got - 1] as i64) + bits(d, size) + least, most);
            to[got] = v as! u16;
            got += 1;
            if v + least >= most {
                while got < n { to[got] = most as! u16; got += 1; }
                break;
            }
            size = smaller(size, ceil_log(most + 1 - v - least));
        }
    }
    // Both parts are in order: put them together.
    if own > 0 {
        for i in own..n {
            let c = to[i];
            var j = i;
            while j > 0 && to[j - 1] > c { to[j] = to[j - 1]; j -= 1; }
            to[j] = c;
        }
    }
    if p == 0 { return; }
    let v = k.colours[16..24];
    if bit(d) != 0 {
        let size = depth - 4 + bits(d, 2);
        v[0] = bits(d, depth) as! u16;
        for i in 1..n {
            var by = bits(d, size);
            if by != 0 && bit(d) != 0 { by = -by; }
            v[i] = (((v[i - 1] as i64) + by) & most) as! u16;
        }
    } else { for i in n { v[i] = bits(d, depth) as! u16; } }
}
// Reads which colour each pixel has, diagonal by diagonal.
fn colour_numbers(d: const u8[:], base: i64, n: i64) {
    let map = numbers[base..base + 4096];
    var wide = 4 << k.wl;
    var high = 4 << k.hl;
    var in_w = smaller(wide, 4 * (f.cols - k.col));
    var in_h = smaller(high, 4 * (f.rows - k.row));
    if base != 0 {
        wide = wide >> f.sx; high = high >> f.sy; in_w = in_w >> f.sx; in_h = in_h >> f.sy;
        if wide < 4 { wide += 2; in_w += 2; }
        if high < 4 { high += 2; in_h += 2; }
    }
    let probs = ks_av1_tables::PAL_INDEX + ((base != 0) as i64 * 7 + n - 2) * 10;
    map[0] = bits_below(d, n) as! u8;
    for i in 1..in_w + in_h - 1 {
        var x = smaller(i, in_w - 1);
        let end = larger(0, i - in_h + 1);
        while x >= end {
            let at = (i - x) * 64 + x;
            // The colours beside it come first.
            var first = 0;
            var second = -1;
            var third = -1;
            var context = 0;
            if x == 0 { first = map[at - 64]; }
            else if x == i { first = map[at - 1]; }
            else {
                let up: i64 = map[at - 64];
                let left: i64 = map[at - 1];
                let corner: i64 = map[at - 65];
                if up == left {
                    first = up;
                    if up == corner { context = 4; } else { context = 3; second = corner; }
                } else if up == corner { context = 2; first = corner; second = left; }
                else if left == corner { context = 2; first = corner; second = up; }
                else { context = 1; first = smaller(up, left); second = larger(up, left); third = corner; }
            }
            var got = symbol(d, probs + context * 2, n);
            if got == 0 { got = first; }
            else if got == 1 && second >= 0 { got = second; }
            else if got == 2 && third >= 0 { got = third; }
            else {
                // One of the others, in order.
                got -= 1 + (second >= 0) as i64 + (third >= 0) as i64;
                var c = 0;
                while true {
                    if c != first && c != second && c != third { if got == 0 { break; } got -= 1; }
                    c += 1;
                }
                got = c;
            }
            map[at] = got as! u8;
            x -= 1;
        }
    }
    for y in in_h { for x in in_w..wide { map[y * 64 + x] = map[y * 64 + in_w - 1]; } }
    for y in in_h..high { for x in wide { map[y * 64 + x] = map[(in_h - 1) * 64 + x]; } }
}

// Blocks from other pictures.

inline fn behind(ref: i64) -> bool { return ref >= 5; }

// How often the two blocks beside use each reference.
var uses: i64[8] = [0; 8];
fn more_used(a: i64, b1: i64, c: i64, e: i64) -> i64 {
    var x = 0;
    var y = 0;
    for i in a..b1 + 1 { x += uses[i]; }
    for i in c..e + 1 { y += uses[i]; }
    return if x < y { 0 } else if x == y { 1 } else { 2 };
}

fn pair_context(ua: i64, ub: i64, la: i64, lb: i64) -> i64 {
    if k.up && k.left {
        if ub <= 0 && lb <= 0 { return (behind(ua) != behind(la)) as i64; }
        if ub <= 0 { return 2 + (behind(ua) || ua == 0) as i64; }
        if lb <= 0 { return 2 + (behind(la) || la == 0) as i64; }
        return 4;
    }
    if k.up { return if ub <= 0 { behind(ua) as i64 } else { 3 }; }
    if k.left { return if lb <= 0 { behind(la) as i64 } else { 3 }; }
    return 1;
}
fn pair_type_context(ua: i64, ub: i64, la: i64, lb: i64) -> i64 {
    let two_up = k.up && ua > 0 && ub > 0;
    let two_left = k.left && la > 0 && lb > 0;
    let one_up = two_up && behind(ua) == behind(ub);
    let one_left = two_left && behind(la) == behind(lb);
    if k.up && ua > 0 && k.left && la > 0 {
        let same = (behind(ua) == behind(la)) as i64;
        if !two_up && !two_left { return 1 + 2 * same; }
        if !two_up { return if one_left { 3 + same } else { 1 }; }
        if !two_left { return if one_up { 3 + same } else { 1 }; }
        if !one_up && !one_left { return 0; }
        if !one_up || !one_left { return 2; }
        return 3 + ((ua == 5) == (la == 5)) as i64;
    }
    if k.up && k.left {
        return if two_up { 1 + 2 * one_up as i64 } else if two_left { 1 + 2 * one_left as i64 } else { 2 };
    }
    if two_up { return 4 * one_up as i64; }
    if two_left { return 4 * one_left as i64; }
    return 2;
}

fn read_refs(d: const u8[:]) {
    k.ref1 = -1;
    if k.skip_mode { k.ref0 = f.skip_ref[0]; k.ref1 = f.skip_ref[1]; return; }
    if has(k.seg, SEG_REF) { k.ref0 = f.segs.data[k.seg * 8 + SEG_REF]; return; }
    if has(k.seg, SEG_SKIP) || has(k.seg, SEG_GLOBAL) { k.ref0 = 1; return; }
    var ua = -1;
    var ub = -1;
    var la = -1;
    var lb = -1;
    for i in 8 { uses[i] = 0; }
    if k.up {
        ua = w.modes[k.a].ref0;
        ub = w.modes[k.a].ref1;
        uses[ua] += 1;
        if ub > 0 { uses[ub] += 1; }
    }
    if k.left {
        la = w.modes[k.l].ref0;
        lb = w.modes[k.l].ref1;
        uses[la] += 1;
        if lb > 0 { uses[lb] += 1; }
    }
    if f.pairs && k.wl > 0 && k.hl > 0 && flip(d, ks_av1_tables::COMP + pair_context(ua, ub, la, lb)) {
        if !flip(d, ks_av1_tables::COMP_TYPE + pair_type_context(ua, ub, la, lb)) {
            // Both on the same side.
            if flip(d, ks_av1_tables::COMP_REF + more_used(1, 4, 5, 7) * 3) { k.ref0 = 5; k.ref1 = 7; return; }
            k.ref0 = 1;
            if !flip(d, ks_av1_tables::COMP_REF + more_used(2, 2, 3, 4) * 3 + 1) { k.ref1 = 2; return; }
            k.ref1 = if flip(d, ks_av1_tables::COMP_REF + more_used(3, 3, 4, 4) * 3 + 2) { 4 } else { 3 };
            return;
        }
        let at = ks_av1_tables::COMP_REF + 9;
        if flip(d, at + more_used(1, 2, 3, 4) * 3) {
            k.ref0 = if flip(d, at + more_used(3, 3, 4, 4) * 3 + 2) { 4 } else { 3 };
        } else { k.ref0 = if flip(d, at + more_used(1, 1, 2, 2) * 3 + 1) { 2 } else { 1 }; }
        if flip(d, ks_av1_tables::COMP_BACK + more_used(5, 6, 7, 7) * 2) { k.ref1 = 7; }
        else { k.ref1 = if flip(d, ks_av1_tables::COMP_BACK + more_used(5, 5, 6, 6) * 2 + 1) { 6 } else { 5 }; }
        return;
    }
    if flip(d, ks_av1_tables::REF + more_used(1, 4, 5, 7) * 6) {
        if flip(d, ks_av1_tables::REF + more_used(5, 6, 7, 7) * 6 + 1) { k.ref0 = 7; return; }
        k.ref0 = if flip(d, ks_av1_tables::REF + more_used(5, 5, 6, 6) * 6 + 5) { 6 } else { 5 };
        return;
    }
    if flip(d, ks_av1_tables::REF + more_used(1, 2, 3, 4) * 6 + 2) {
        k.ref0 = if flip(d, ks_av1_tables::REF + more_used(3, 3, 4, 4) * 6 + 4) { 4 } else { 3 };
        return;
    }
    k.ref0 = if flip(d, ks_av1_tables::REF + more_used(1, 1, 2, 2) * 6 + 3) { 2 } else { 1 };
}

fn inter_info(s: Store&, d: const u8[:]) -> bool {
    k.skip = false;
    if !inter_segment(s, d, true) { return false; }
    if f.skip_mode && (f.segs.features[k.seg] & 0xE0) == 0 && !thin(k.size) {
        let context = (k.up && w.modes[k.a].skip_mode) as i64 + (k.left && w.modes[k.l].skip_mode) as i64;
        k.skip_mode = flip(d, ks_av1_tables::SKIP_MODE + context);
    }
    if k.skip_mode { k.skip = true; } else { read_skip(d); }
    if !f.segs.early && !inter_segment(s, d, false) { return false; }
    cdef_strength(d);
    superblock_deltas(d);
    if k.skip_mode { k.inter = true; }
    else if has(k.seg, SEG_REF) { k.inter = f.segs.data[k.seg * 8 + SEG_REF] != 0; }
    else if has(k.seg, SEG_GLOBAL) { k.inter = true; }
    else {
        let up = k.up && w.modes[k.a].ref0 <= 0;
        let left = k.left && w.modes[k.l].ref0 <= 0;
        let context = if k.up && k.left { if up && left { 3 } else { (up || left) as i64 } } else { 2 * (up || left) as i64 };
        k.inter = flip(d, ks_av1_tables::IS_INTER + context);
    }
    if !k.inter {
        k.mode = symbol(d, ks_av1_tables::Y_MODE + SIZE_GROUP[k.size] * 4, 13);
        intra_rest(d);
        return true;
    }
    read_refs(d);
    let pair = k.ref1 > 0;
    find_vectors(s, pair);
    read_inter_mode(d, pair);
    read_pick(d);
    if !assign_vectors(d, pair) { return false; }
    read_inter_intra(d, pair);
    read_motion(d, pair);
    read_blend(d, pair);
    read_filters(d);
    return true;
}

fn read_inter_mode(d: const u8[:], pair: bool) {
    if k.skip_mode { k.mode = NEAREST_NEAREST; return; }
    if has(k.seg, SEG_SKIP) || has(k.seg, SEG_GLOBAL) { k.mode = GLOBAL; return; }
    if pair {
        let context = PAIR_CONTEXT[(k.ref_context >> 1) * 5 + smaller(k.new_context, 4)];
        k.mode = NEAREST_NEAREST + symbol(d, ks_av1_tables::COMP_MODE + context * 2, 8);
        return;
    }
    if !flip(d, ks_av1_tables::NEW_MV + k.new_context) { k.mode = NEW; }
    else if !flip(d, ks_av1_tables::ZERO_MV + k.zero_context) { k.mode = GLOBAL; }
    else { k.mode = if flip(d, ks_av1_tables::REF_MV + k.ref_context) { NEAR } else { NEAREST }; }
}
fn read_pick(d: const u8[:]) {
    k.pick = 0;
    let near = ((HAS_NEAR >> k.mode) & 1) != 0;
    if k.mode != NEW && k.mode != NEW_NEW && !near { return; }
    let first = near as i64;
    k.pick = first;
    for i in first..first + 2 {
        if k.found <= i + 1 { return; }
        let context = if i + 1 < k.nearest { 0 } else if i + 1 == k.nearest { 1 } else { 2 };
        if !flip(d, ks_av1_tables::DRL + context) { k.pick = i; return; }
        k.pick = i + 1;
    }
}

fn read_part(d: const u8[:], at: i64) -> i64 {
    let minus = flip(d, at + ks_av1_tables::MV_SIGN);
    let class = symbol(d, at + ks_av1_tables::MV_CLASS, 11);
    var v = 0;
    var from = 1;
    var eighth = 0;
    var last = 0;
    if class == 0 {
        v = flip(d, at + ks_av1_tables::MV_BIT0) as i64;
        eighth = at + ks_av1_tables::MV_FR0 + v;
        last = at + ks_av1_tables::MV_HP0;
    } else {
        for i in class { v |= (flip(d, at + ks_av1_tables::MV_BITS + i) as i64) << i; }
        from += 2 << (class + 2);
        eighth = at + ks_av1_tables::MV_FR;
        last = at + ks_av1_tables::MV_HP;
    }
    let fine = if f.whole { 3 } else { symbol(d, eighth, 4) };
    let finest = if f.hp { flip(d, last) as i64 } else { 1 };
    from += (v << 3) | (fine << 1) | finest;
    return if minus { -from } else { from };
}
fn read_vector(d: const u8[:], from: u32) -> i64, i64 {
    let at = ks_av1_tables::MV_JOINT + k.copy as i64 * ks_av1_tables::MV_ALL;
    let joint = symbol(d, at, 4);
    var y = down(from);
    var x = across(from);
    if joint >= 2 { y += read_part(d, at); }
    if (joint & 1) != 0 { x += read_part(d, at + ks_av1_tables::MV_PART); }
    return y, x;
}
fn clamped(v: u32) -> u32 {
    let y = limit(down(v), -32 * (k.row + k.h4 + 4), 32 * (f.rows - k.row + 4));
    let x = limit(across(v), -32 * (k.col + k.w4 + 4), 32 * (f.cols - k.col + 4));
    return vector(y, x);
}
// What each half of the modes with two vectors stands for.
const HALVES: i64[16] = [13,13, 14,14, 13,16, 16,13, 14,16, 16,14, 15,15, 16,16];
fn assign_vectors(d: const u8[:], pair: bool) -> bool {
    for i in 1 + pair as i64 {
        let mode = if pair { HALVES[(k.mode - NEAREST_NEAREST) * 2 + i] } else { k.mode };
        var v = k.global[i];
        if mode != GLOBAL {
            let n = if mode == NEAREST || (mode == NEW && k.found <= 1) { 0 } else { k.pick };
            v = (k.stack[n] >> ((i * 32) as! u64)) as! u32;
            if n < k.found { v = clamped(v); }
        }
        if mode == NEW {
            let y, x = read_vector(d, v);
            if size_of(y) >= 16384 || size_of(x) >= 16384 { return false; }
            v = vector(y, x);
        }
        if size_of(down(v)) >= 16384 || size_of(across(v)) >= 16384 { return false; }
        k.mv[i] = v;
    }
    return true;
}
// The vector to pixels of this same picture that are done already.
fn copied_vector(d: const u8[:]) -> bool {
    var from = k.stack[0] as! u32;
    if from == 0 { from = k.stack[1] as! u32; }
    let side = if f.big { 32 } else { 16 };
    if from != 0 { from = clamped(from); }
    else if k.row - side < t.row0 { from = vector(0, -32 * side - 2048); }
    else { from = vector(-32 * side, 0); }
    let y, x = read_vector(d, from);
    if size_of(y) >= 16384 || size_of(x) >= 16384 || ((y | x) & 7) != 0 { return false; }
    k.mv[0] = vector(y, x);
    var top = k.row * 4 + (y >> 3);
    var left = k.col * 4 + (x >> 3);
    let bottom = top + 4 * k.h4;
    let right = left + 4 * k.w4;
    if k.chroma {
        if k.w4 == 1 && f.sx != 0 { left -= 4; }
        if k.h4 == 1 && f.sy != 0 { top -= 4; }
    }
    if top < t.row0 * 4 || left < t.col0 * 4 || bottom > t.row1 * 4 || right > t.col1 * 4 { return false; }
    let shift = if f.big { 7 } else { 6 };
    let here_row = (k.row * 4) >> shift;
    let here = k.col >> 4;
    let from_row = (bottom - 1) >> shift;
    let there = (right - 1) >> 6;
    let wide = ((t.col1 - t.col0 - 1) >> 4) + 1;
    if from_row * wide + there >= here_row * wide + here - 4 || from_row > here_row { return false; }
    return there < here - 4 + (5 + f.big as i64) * (here_row - from_row);
}

fn read_inter_intra(d: const u8[:], pair: bool) {
    if k.skip_mode || !inter_intra_on || pair || ((INTER_INTRA >> k.size) & 1) == 0 { return; }
    let group = SIZE_GROUP[k.size] - 1;
    if !flip(d, ks_av1_tables::II + group) { return; }
    k.ii_mode = symbol(d, ks_av1_tables::II_MODE + group, 4);
    k.ref1 = 0;
    k.ii_wedge = flip(d, ks_av1_tables::II_WEDGE + k.size);
    if k.ii_wedge {
        k.wedge = symbol(d, ks_av1_tables::WEDGE + k.size * 4, 16);
        k.wedge_sign = 0;
    }
}
var inter_intra_on: bool = false;
var masked_on: bool = false;
var distance_on: bool = false;
var dual_on: bool = false;

// Whether a block above or to the left moved too.
fn moved_beside() -> bool {
    if k.up {
        var x = k.col | 1;
        let end = x + smaller(f.cols - k.col, k.w4);
        while x < end { if w.modes[mode_at(k.row - 1, x)].ref0 > 0 { return true; } x += 2; }
    }
    if k.left {
        var y = k.row | 1;
        let end = y + smaller(f.rows - k.row, k.h4);
        while y < end { if w.modes[mode_at(y, k.col - 1)].ref0 > 0 { return true; } y += 2; }
    }
    return false;
}
fn read_motion(d: const u8[:], pair: bool) {
    if k.skip_mode || !f.switchable || thin(k.size) || pair || k.ref1 == 0 { return; }
    if !f.whole && k.mode == GLOBAL && f.motion_kind[k.ref0] > 1 { return; }
    if !moved_beside() { return; }
    warp_samples();
    if f.whole || k.samples == 0 || !f.warped || f.refs[k.ref0].scaled {
        k.motion = flip(d, ks_av1_tables::OBMC + k.size) as i64;
    } else { k.motion = symbol(d, ks_av1_tables::MOTION + k.size, 3); }
}
fn read_blend(d: const u8[:], pair: bool) {
    let m = &w.modes[k.at];
    m.masked = false;
    m.average = true;
    if k.skip_mode { return; }
    if !pair {
        if k.ii_mode >= 0 { k.blend = if k.ii_wedge { BY_WEDGE } else { BY_INTRA }; }
        return;
    }
    if masked_on {
        var context = 0;
        if k.up {
            let a = &w.modes[k.a];
            if a.ref1 > 0 { context += a.masked as i64; } else if a.ref0 == 7 { context += 3; }
        }
        if k.left {
            let a = &w.modes[k.l];
            if a.ref1 > 0 { context += a.masked as i64; } else if a.ref0 == 7 { context += 3; }
        }
        m.masked = flip(d, ks_av1_tables::MASKED + smaller(context, 5));
    }
    if m.masked {
        k.blend = BY_DIFFERENCE;
        if ((WEDGES >> k.size) & 1) != 0 && !flip(d, ks_av1_tables::DIFFWTD + k.size) { k.blend = BY_WEDGE; }
        if k.blend == BY_WEDGE {
            k.wedge = symbol(d, ks_av1_tables::WEDGE + k.size * 4, 16);
            k.wedge_sign = bit(d);
        } else { k.inverse = bit(d) != 0; }
        return;
    }
    if !distance_on { return; }
    var context = if size_of(f.from[k.ref0]) == size_of(f.from[k.ref1]) { 3 } else { 0 };
    if k.up {
        let a = &w.modes[k.a];
        if a.ref1 > 0 { context += a.average as i64; } else if a.ref0 == 7 { context += 1; }
    }
    if k.left {
        let a = &w.modes[k.l];
        if a.ref1 > 0 { context += a.average as i64; } else if a.ref0 == 7 { context += 1; }
    }
    m.average = flip(d, ks_av1_tables::AVERAGE + context);
    if !m.average { k.blend = BY_DISTANCE; }
}
fn read_filters(d: const u8[:]) {
    k.filter0 = f.filter;
    k.filter1 = f.filter;
    if f.filter != 4 { return; }
    k.filter0 = 0;
    k.filter1 = 0;
    if k.skip_mode || k.motion == 2 { return; }
    if !thin(k.size) {
        if k.mode == GLOBAL && f.motion_kind[k.ref0] != 1 { return; }
        if k.mode == GLOBAL_GLOBAL && f.motion_kind[k.ref0] != 1 && f.motion_kind[k.ref1] != 1 { return; }
    }
    for i in 1 + dual_on as i64 {
        var up = 3;
        var left = 3;
        if k.up {
            let a = &w.modes[k.a];
            if a.ref0 == k.ref0 || a.ref1 == k.ref0 { up = if i == 0 { a.filter0 } else { a.filter1 }; }
        }
        if k.left {
            let a = &w.modes[k.l];
            if a.ref0 == k.ref0 || a.ref1 == k.ref0 { left = if i == 0 { a.filter0 } else { a.filter1 }; }
        }
        let kind = if left == up { left } else if left == 3 { up } else if up == 3 { left } else { 3 };
        let got = symbol(d, ks_av1_tables::FILTER + i * 8 + (k.ref1 > 0) as i64 * 4 + kind, 3);
        if i == 0 { k.filter0 = got; } else { k.filter1 = got; }
    }
    if !dual_on { k.filter1 = k.filter0; }
}

// Vectors that blocks beside have, as guesses for this one.

fn lower(v: u32) -> u32 {
    if f.hp { return v; }
    var y = down(v);
    var x = across(v);
    if f.whole {
        y = (y + 3 + (y < 0) as i64) & ~7;
        x = (x + 3 + (x < 0) as i64) & ~7;
    } else {
        y = (y + (y < 0) as i64) & ~1;
        x = (x + (x < 0) as i64) & ~1;
    }
    return vector(y, x);
}
fn global_vector(ref: i64) -> u32 {
    let kind = f.motion_kind[ref];
    if ref <= 0 || kind == 0 { return 0; }
    let m = f.motion[ref * 6..ref * 6 + 6];
    if kind == 1 { return lower(vector(m[0] >> 13, m[1] >> 13)); }
    let x = k.col * 4 + k.w4 * 2 - 1;
    let y = k.row * 4 + k.h4 * 2 - 1;
    let xc = (m[2] - 65536) * x + m[3] * y + m[0];
    let yc = m[4] * x + (m[5] - 65536) * y + m[1];
    if f.hp { return vector(round_signed(yc, 13), round_signed(xc, 13)); }
    return lower(vector(2 * round_signed(yc, 14), 2 * round_signed(xc, 14)));
}

var seen_new: bool = false;
var seen_match: bool = false;

fn add_vectors(v: u64, weight: i64) {
    for i in k.found { if k.stack[i] == v { k.weights[i] += weight; return; } }
    if k.found >= 8 { return; }
    k.stack[k.found] = v;
    k.weights[k.found] = weight;
    k.found += 1;
}
fn consider(at: i64, pair: bool, weight: i64) {
    let m = &w.modes[at];
    if !m.inter { return; }
    let fixed = (m.mode == GLOBAL || m.mode == GLOBAL_GLOBAL) && !thin(m.size);
    if pair {
        if m.ref0 != k.ref0 || m.ref1 != k.ref1 { return; }
        let a = if fixed && f.motion_kind[k.ref0] > 1 { k.global[0] } else { m.mv0 };
        let c = if fixed && f.motion_kind[k.ref1] > 1 { k.global[1] } else { m.mv1 };
        if ((HAS_NEW >> m.mode) & 1) != 0 { seen_new = true; }
        seen_match = true;
        add_vectors(a | ((c as u64) << 32), weight);
        return;
    }
    for i in 2 {
        if (if i == 0 { m.ref0 } else { m.ref1 }) != k.ref0 { continue; }
        let a = if fixed && f.motion_kind[k.ref0] > 1 { k.global[0] } else if i == 0 { m.mv0 } else { m.mv1 };
        if ((HAS_NEW >> m.mode) & 1) != 0 { seen_new = true; }
        seen_match = true;
        add_vectors(a, weight);
    }
}
fn scan_row(col: i64, by: i64, pair: bool) {
    let row = k.row + by;
    if row < t.row0 { return; }
    let least = if k.w4 >= 16 { 4 } else if by < -1 { 2 } else { 0 };
    var x = 0;
    let end = smaller(smaller(k.w4, f.cols - k.col), 16);
    while x < end && col + x < t.col1 {
        let at = mode_at(row, col + x);
        let step = larger(smaller(k.w4, 1 << WL[w.modes[at].size]), least);
        consider(at, pair, 2 * step);
        x += step;
    }
}
fn scan_col(row: i64, by: i64, pair: bool) {
    let col = k.col + by;
    if col < t.col0 { return; }
    let least = if k.h4 >= 16 { 4 } else if by < -1 { 2 } else { 0 };
    var y = 0;
    let end = smaller(smaller(k.h4, f.rows - k.row), 16);
    while y < end && row + y < t.row1 {
        let at = mode_at(row + y, col);
        let step = larger(smaller(k.h4, 1 << HL[w.modes[at].size]), least);
        consider(at, pair, 2 * step);
        y += step;
    }
}
fn known(row: i64, col: i64) -> bool {
    return row >= t.row0 && row < t.row1 && col >= t.col0 && col < t.col1 && mode_at(row, col) >= 0;
}
fn scan_point(by_row: i64, by_col: i64, pair: bool) {
    if known(k.row + by_row, k.col + by_col) { consider(mode_at(k.row + by_row, k.col + by_col), pair, 4); }
}

inline fn project_part(v: i64, top: i64, over: i64) -> i64 {
    return limit(round_signed(v * top * PROJECT[over], 14), -16383, 16383);
}
fn project(v: u32, top: i64, over: i64) -> u32 {
    return vector(project_part(down(v), top, over), project_part(across(v), top, over));
}
const NO_VECTOR: u64 = 0x8000;
fn from_field(row: i64, col: i64, pair: bool, first: bool) {
    if row >= t.row1 || col >= t.col1 { return; }
    let e = w.field[(row >> 1) * (f.cols >> 1) + (col >> 1)];
    if e == NO_VECTOR { if first { k.zero_context = 1; } return; }
    let v = e as! u32;
    let over = (e >> 32) as! i64;
    let far0 = limit(f.to[k.ref0], -31, 31);
    let a = if far0 == 0 { 0 } else { lower(project(v, far0, over)) };
    var c: u32 = 0;
    if pair {
        let far1 = limit(f.to[k.ref1], -31, 31);
        if far1 != 0 { c = lower(project(v, far1, over)); }
    }
    if k.zero_context < 0 {
        var most = larger(size_of(down(a) - down(k.global[0])), size_of(across(a) - across(k.global[0])));
        if pair { most = larger(most, larger(size_of(down(c) - down(k.global[1])), size_of(across(c) - across(k.global[1])))); }
        k.zero_context = (most >= 16) as i64;
    }
    add_vectors(a | ((c as u64) << 32), 2);
}
fn scan_field(pair: bool) {
    let step_w = if k.w4 >= 16 { 4 } else { 2 };
    let step_h = if k.h4 >= 16 { 4 } else { 2 };
    let row = k.row | 1;
    let col = k.col | 1;
    var y = 0;
    while y < smaller(k.h4, 16) {
        var x = 0;
        while x < smaller(k.w4, 16) {
            from_field(row + y, col + x, pair, x == 0 && y == 0);
            x += step_w;
        }
        y += step_h;
    }
    if k.w4 < 2 || k.h4 < 2 || k.w4 >= 16 || k.h4 >= 16 { return; }
    let r = k.row & 15;
    let c = k.col & 15;
    if r + k.h4 < 16 && c >= 2 { from_field(row + k.h4, col - 2, pair, false); }
    if r + k.h4 < 16 && c + k.w4 < 16 { from_field(row + k.h4, col + k.w4, pair, false); }
    if r + k.h4 - 2 < 16 && c + k.w4 < 16 { from_field(row + k.h4 - 2, col + k.w4, pair, false); }
}

inline fn turned(v: u32, a: i64, c: i64) -> u32 {
    return if f.bias[a] != f.bias[c] { vector(-down(v), -across(v)) } else { v };
}
fn scan_others(pair: bool) {
    let n = smaller(smaller(smaller(k.w4, f.cols - k.col), smaller(k.h4, f.rows - k.row)), 16);
    var same: u32[4] = [0; 4];
    var other: u32[4] = [0; 4];
    var n_same: i64[2] = [0; 2];
    var n_other: i64[2] = [0; 2];
    for pass in 2 {
        if k.found >= 2 { break; }
        var i = 0;
        while i < n {
            let row = if pass == 0 { k.row - 1 } else { k.row + i };
            let col = if pass == 0 { k.col + i } else { k.col - 1 };
            if row < t.row0 || col < t.col0 { break; }
            let m = &w.modes[mode_at(row, col)];
            for j in 2 {
                let ref: i64 = if j == 0 { m.ref0 } else { m.ref1 };
                if ref <= 0 { continue; }
                let v = if j == 0 { m.mv0 } else { m.mv1 };
                if pair {
                    for e in 2 {
                        let own = if e == 0 { k.ref0 } else { k.ref1 };
                        if ref == own && n_same[e] < 2 { same[e * 2 + n_same[e]] = v; n_same[e] += 1; }
                        else if n_other[e] < 2 { other[e * 2 + n_other[e]] = turned(v, ref, own); n_other[e] += 1; }
                    }
                } else {
                    let own: u64 = turned(v, ref, k.ref0);
                    if (k.found != 0 && k.stack[0] == own) || (k.found == 2 && k.stack[1] == own) { continue; }
                    k.stack[k.found] = own;
                    k.weights[k.found] = 0;
                    k.found += 1;
                }
            }
            if !pair && k.found >= 2 { break; }
            i += if pass == 0 { 1 << WL[m.size] } else { 1 << HL[m.size] };
        }
    }
    if !pair {
        for i in k.found..2 { k.stack[i] = k.global[0]; }
        return;
    }
    var both: u64[2] = [0; 2];
    for e in 2 {
        var count = 0;
        for j in n_same[e] { both[count] |= (same[e * 2 + j] as u64) << ((e * 32) as! u64); count += 1; }
        for j in n_other[e] { if count < 2 { both[count] |= (other[e * 2 + j] as u64) << ((e * 32) as! u64); count += 1; } }
        while count < 2 { both[count] |= (k.global[e] as u64) << ((e * 32) as! u64); count += 1; }
    }
    if k.found == 1 { k.stack[1] = if both[0] == k.stack[0] { both[1] } else { both[0] }; }
    else { k.stack[0] = both[0]; k.stack[1] = both[1]; }
    k.found = 2;
}
fn sort_vectors(from: i64, to: i64) {
    for i in from + 1..to {
        let v = k.stack[i];
        let n = k.weights[i];
        var j = i;
        while j > from && k.weights[j - 1] < n { k.stack[j] = k.stack[j - 1]; k.weights[j] = k.weights[j - 1]; j -= 1; }
        k.stack[j] = v;
        k.weights[j] = n;
    }
}
fn find_vectors(s: Store&, pair: bool) {
    k.global[0] = global_vector(k.ref0);
    k.global[1] = if pair { global_vector(k.ref1) } else { 0 };
    k.found = 0;
    seen_new = false;
    seen_match = false;
    scan_row(k.col, -1, pair);
    var rows = seen_match;
    seen_match = false;
    scan_col(k.row, -1, pair);
    var cols = seen_match;
    seen_match = rows;
    if larger(k.w4, k.h4) <= 16 { scan_point(-1, k.w4, pair); }
    rows = seen_match;
    let near = rows as i64 + cols as i64;
    let new = seen_new;
    k.nearest = k.found;
    k.zero_context = 0;
    if f.use_mvs {
        k.zero_context = -1;
        scan_field(pair);
        if k.zero_context < 0 { k.zero_context = 0; }
    }
    scan_point(-1, -1, pair);
    rows = seen_match;
    for i in 2 {
        let by = if i == 0 { -3 } else { -5 };
        if i == 0 || k.h4 > 1 {
            seen_match = rows;
            scan_row(k.col | 1, by + (k.row & 1), pair);
            rows = seen_match;
        }
        if i == 0 || k.w4 > 1 {
            seen_match = cols;
            scan_col(k.row | 1, by + (k.col & 1), pair);
            cols = seen_match;
        }
    }
    let all = rows as i64 + cols as i64;
    if k.found < 2 { scan_others(pair); }
    else {
        sort_vectors(0, k.nearest);
        sort_vectors(k.nearest, k.found);
    }
    k.new_context = if near == 0 { smaller(all, 1) } else if near == 1 { 3 - new as i64 } else { 5 - new as i64 };
    k.ref_context = if near == 0 { all } else if near == 1 { 2 + all } else { 5 };
}

// Where blocks beside went, to tell how this one is warped.
fn add_sample(by_row: i64, by_col: i64) {
    if scanned >= 8 { return; }
    let row = k.row + by_row;
    let col = k.col + by_col;
    if !known(row, col) { return; }
    let m = &w.modes[mode_at(row, col)];
    if m.ref0 != k.ref0 || m.ref1 != -1 { return; }
    scanned += 1;
    let high = 1 << HL[m.size];
    let wide = 1 << WL[m.size];
    let y = (row & ~(high - 1)) * 4 + high * 2 - 1;
    let x = (col & ~(wide - 1)) * 4 + wide * 2 - 1;
    let vy = down(m.mv0);
    let vx = across(m.mv0);
    let good = size_of(vy - down(k.mv[0])) + size_of(vx - across(k.mv[0])) <= WARP_LIMIT[k.size];
    if !good && scanned > 1 { return; }
    let to = k.sample[k.samples * 4..];
    to[0] = y * 8;
    to[1] = x * 8;
    to[2] = y * 8 + vy;
    to[3] = x * 8 + vx;
    if good { k.samples += 1; }
}
var scanned: i64 = 0;
fn warp_samples() {
    scanned = 0;
    k.samples = 0;
    var corner = true;
    var right = true;
    if k.up {
        let wide = 1 << WL[w.modes[k.a].size];
        if k.w4 <= wide {
            let off = k.col & (wide - 1);
            if off > 0 { corner = false; }
            if wide - off > k.w4 { right = false; }
            add_sample(-1, 0);
        } else {
            var i = 0;
            while i < smaller(k.w4, f.cols - k.col) {
                let step = smaller(k.w4, 1 << WL[w.modes[mode_at(k.row - 1, k.col + i)].size]);
                add_sample(-1, i);
                i += step;
            }
        }
    }
    if k.left {
        let high = 1 << HL[w.modes[k.l].size];
        if k.h4 <= high {
            if (k.row & (high - 1)) > 0 { corner = false; }
            add_sample(0, -1);
        } else {
            var i = 0;
            while i < smaller(k.h4, f.rows - k.row) {
                let step = smaller(k.h4, 1 << HL[w.modes[mode_at(k.row + i, k.col - 1)].size]);
                add_sample(i, -1);
                i += step;
            }
        }
    }
    if corner { add_sample(-1, -1); }
    if right && k.size <= B64X64 { add_sample(-1, k.w4); }
    if k.samples == 0 && scanned > 0 { k.samples = 1; }
}

// What this block moved by, for later pictures. A vector of a reference that
// is shown after this picture is left out.
fn keep_vectors(s: Store&) {
    let row = k.row | 1;
    let col = k.col | 1;
    let row1 = smaller(k.row + k.h4, f.rows);
    let col1 = smaller(k.col + k.w4, f.cols);
    if row >= row1 || col >= col1 { return; }
    var e: u64 = 0;
    for i in 2 {
        let ref = if i == 0 { k.ref1 } else { k.ref0 };
        if ref <= 0 || f.from[ref] >= 0 { continue; }
        let v = k.mv[1 - i];
        if size_of(down(v)) > 4095 || size_of(across(v)) > 4095 { continue; }
        e = v | ((ref as! u64) << 32);
        break;
    }
    let wide = f.cols >> 1;
    for y in (row >> 1)..(row1 >> 1) {
        let line = s.mv[f.mvs + y * wide..];
        for x in (col >> 1)..(col1 >> 1) { line[x] = e; }
    }
}

// Moves the vectors of a reference to where they cross this frame.
fn project_field(v: Session&, s: Store&, ref: i64, far: i64, back: bool) -> bool {
    let p = &v.pool[v.refs[f.ref_at[ref]]];
    if p.rows != f.rows || p.cols != f.cols || p.kind == 0 || p.kind == 2 { return false; }
    if far > 31 { return true; }
    let wide = f.cols >> 1;
    let from = p.info >> 2;
    for tr in f.tile_rows { for tc in f.tile_cols {
        let y0 = f.row_at[tr] >> 1;
        let y1 = f.row_at[tr + 1] >> 1;
        let x0 = f.col_at[tc] >> 1;
        let x1 = f.col_at[tc + 1] >> 1;
        for y in y0..y1 {
            let low = y & ~7;
            let high = smaller(low + 8, y1);
            for x in larger(x0 - 8, 0)..smaller(x1 + 8, wide) {
                let e = s.mv[from + y * wide + x];
                let r = (e >> 32) as! i64;
                if r == 0 { continue; }
                let over = p.to[r];
                if over > 31 || over <= 0 { continue; }
                let m = project(e as! u32, far, over);
                let py = toward_zero(down(m));
                let px = toward_zero(across(m));
                let ty = if back { y - py } else { y + py };
                let tx = if back { x - px } else { x + px };
                let base = x & ~7;
                if ty < low || ty >= high || tx < larger(x0, base - 8) || tx >= smaller(x1, base + 16) { continue; }
                w.field[ty * wide + tx] = (e & 0xFFFFFFFF) | ((over as! u64) << 32);
            }
        }
    } }
    return true;
}
inline fn toward_zero(v: i64) -> i64 { return if v < 0 { -(-v >> 6) } else { v >> 6 }; }
fn motion_field(v: Session&, s: Store&) {
    let n = (f.cols >> 1) * (f.rows >> 1);
    w.field.resize(n, 0);
    for i in n { w.field[i] = NO_VECTOR; }
    let last = &v.pool[v.refs[f.ref_at[1]]];
    if last.kind != 0 && last.kind != 2 && last.hints[7] != f.hints[4] && size_of(f.from[1]) <= 31 {
        let _done = project_field(v, s, 1, -f.from[1], true);
    }
    var left = 1;
    if f.from[5] > 0 && project_field(v, s, 5, f.from[5], false) { left -= 1; }
    if f.from[6] > 0 && project_field(v, s, 6, f.from[6], false) { left -= 1; }
    if left >= 0 && f.from[7] > 0 && project_field(v, s, 7, f.from[7], false) { left -= 1; }
    if left >= 0 && size_of(f.from[2]) <= 31 { let _done = project_field(v, s, 2, -f.from[2], true); }
}

// Coefficients.

const MODE_KIND: i64[14] = [0,2,1,0,3,2,1,1,2,3,2,1,3,0];
const FILTER_KIND: i64[5] = [0,1,2,6,0];
const INTRA_KINDS: i64[12] = [9,0,10,11,3,2,1, 9,0,3,2,1];
const INTER_KINDS: i64[28] = [9,10,11,12,13,14,15,0,2,1,5,4,3,6,8,7, 9,10,11,0,2,1,5,4,3,6,8,7];
// Which kinds chroma may take over, for sets that are for blocks inside a
// picture and between pictures: only DCT, five or seven, two to sixteen.
const ZERO_CONTEXT: i64[25] = [1,2,2,2,3, 2,4,4,4,5, 2,4,4,4,5, 2,4,4,4,5, 3,5,5,5,6];
// How the context of a place grows towards the far corner: for squares, tall
// and wide blocks, by row and column up to 4.
const PLACE: i64[75] = [
    0,1,6,6,21, 1,6,6,21,21, 6,6,21,21,21, 6,21,21,21,21, 21,21,21,21,21,
    0,11,11,11,11, 11,11,11,11,11, 6,6,21,21,21, 6,21,21,21,21, 21,21,21,21,21,
    0,16,6,6,21, 16,16,6,21,21, 16,16,21,21,21, 16,16,21,21,21, 16,16,21,21,21
];
const QM_AT: i64[19] = [0,16,48,112,144,208,336,592,656,784,1040,1040,1552,1808,2320,2320,1808,2320,2320];
const QM_ALL: i64 = 3344;

// The order of coefficients for each size, and for smaller ones by columns and
// by rows: the place, 65536 times its context, 2^24 times the other context.
var scans: i32[9008] = [0; 9008];
var scan_at: i64[57] = [0; 57];
var scans_ready: bool = false;
// Weights of the quantizer for the three planes.
var weights: u8[10032] = [0; 10032];
var weights_of: i64[3] = [-1; 3];

fn make_scans() {
    var to = 0;
    for class in 3 { for tx in 19 {
        let wl = 2 + smaller(WL[tx], 3);
        let hl = 2 + smaller(HL[tx], 3);
        if class != 0 && (wl > 4 || hl > 4) { continue; }
        scan_at[class * 19 + tx] = to;
        let w = 1 << wl;
        let h = 1 << hl;
        let shape = if WL[tx] == HL[tx] { 0 } else if WL[tx] < HL[tx] { 25 } else { 50 };
        if class != 0 {
            for i in w * h {
                let x = if class == 1 { i >> hl } else { i & (w - 1) };
                let y = if class == 1 { i & (h - 1) } else { i >> wl };
                let along = if class == 1 { x } else { y };
                let range = if x + y == 0 { 0 } else if along == 0 { 7 } else { 14 };
                scans[to] = ((y * w + x) | ((26 + 5 * smaller(along, 2)) << 16) | (range << 24)) as! i32;
                to += 1;
            }
            continue;
        }
        for diagonal in w + h - 1 {
            let up = wl > hl || (wl == hl && (diagonal & 1) == 0);
            for i in h {
                let y = if up { h - 1 - i } else { i };
                let x = diagonal - y;
                if x < 0 || x >= w { continue; }
                let range = if diagonal == 0 { 0 } else if (x | y) < 2 { 7 } else { 14 };
                scans[to] = ((y * w + x) | (PLACE[shape + smaller(y, 4) * 5 + smaller(x, 4)] << 16) | (range << 24)) as! i32;
                to += 1;
            }
        }
    } }
    scans_ready = true;
}
recursive fn weight_at(level: i64, chroma: i64, wl: i64, hl: i64, x: i64, y: i64) -> i64 {
    let base = (level * 2 + chroma) * 1040;
    if wl == hl {
        let off = match wl { 0 => 3, 1 => 1, _ => 0 };
        let a = off + (x << (3 - wl));
        let c = off + (y << (3 - wl));
        let lo = smaller(a, c);
        let hi = larger(a, c);
        return ks_av1_tables::QM[base + hi * (hi + 1) / 2 + lo];
    }
    if wl > hl { return weight_at(level, chroma, hl, wl, y, x); }
    let col = (x << (2 - wl)) + (wl == 0) as i64;
    let row = (y << (3 - hl)) + (wl == 0 && hl == 1) as i64;
    return ks_av1_tables::QM[base + 528 + row * 16 + col];
}
fn make_weights() {
    for p in f.planes {
        let level = f.qm[p];
        if level >= 15 || weights_of[p] == level { continue; }
        weights_of[p] = level;
        for tx in 15 {
            let wl = WL[tx];
            let hl = HL[tx];
            if wl > 3 || hl > 3 { continue; }
            let to = weights[p * QM_ALL + QM_AT[tx]..];
            for y in 4 << hl { for x in 4 << wl { to[y * (4 << wl) + x] = weight_at(level, (p > 0) as i64, wl, hl, x, y) as! u8; } }
        }
    }
}

// Sixteen times how large a coefficient is, up to 15, plus the same up to 3.
var levels: u8[1168] = [0; 1168];
// The kind of the transform at each 4x4 of the block.
var kinds: u8[1024] = [0; 1024];
// What the quantizer multiplies with, for the first coefficient and the rest.
var steps: i64[6] = [0; 6];

fn forget_levels() {
    for p in if k.chroma { f.planes } else { 1 } {
        let sx = if p > 0 { f.sx } else { 0 };
        let sy = if p > 0 { f.sy } else { 0 };
        let above = w.above[p * (f.cols + 32) + (k.col >> sx)..];
        for i in larger(k.w4 >> sx, 1) { above[i] = 0; }
        let left = beside[p * 128 + ((k.row & 31) >> sy)..];
        for i in larger(k.h4 >> sy, 1) { left[i] = 0; }
    }
}
fn kinds_set(chosen: i64, wl: i64, hl: i64) -> i64 {
    // 0 for DCT only, 1 and 2 inside a picture, 3 to 5 between pictures.
    let most = larger(wl, hl);
    if most == 4 { return 0; }
    if chosen != 0 {
        if f.small_tx || most == 3 { return 5; }
        return if smaller(wl, hl) == 2 { 4 } else { 3 };
    }
    if most == 3 { return 0; }
    return if f.small_tx || smaller(wl, hl) == 2 { 2 } else { 1 };
}
const IN_SET: i64[6] = [0x1, 0xE0F, 0x20F, 0xFFFF, 0xFFF, 0x201];

fn read_kind(d: const u8[:], tx: i64) -> i64 {
    let wl = WL[tx];
    let hl = HL[tx];
    let set = kinds_set(k.inter as i64, wl, hl);
    if set == 0 || f.seg_q[k.seg] == 0 { return 0; }
    let least = smaller(wl, hl);
    if k.inter {
        let at = ks_av1_tables::INTER_TX + ((set - 3) * 4 + least) * 4;
        return match set {
            3 => INTER_KINDS[symbol(d, at, 16)],
            4 => INTER_KINDS[16 + symbol(d, at, 12)],
            _ => if symbol(d, at, 2) == 0 { 9 } else { 0 },
        };
    }
    let mode = if k.filter_mode >= 0 { FILTER_KIND[k.filter_mode] } else { k.mode };
    let at = ks_av1_tables::INTRA_TX + (((set - 1) * 4 + least) * 13 + mode) * 2;
    return if set == 1 { INTRA_KINDS[symbol(d, at, 7)] } else { INTRA_KINDS[7 + symbol(d, at, 5)] };
}

fn read_range(d: const u8[:], at: i64) -> i64 {
    var level = 0;
    for _ in 4 {
        let more = symbol(d, at, 4);
        level += more;
        if more < 3 { break; }
    }
    return level;
}
// Reads the coefficients of one transform and adds what they stand for.
fn coefficients(s: Store&, d: const u8[:], p: i64, x4: i64, y4: i64, tx: i64) -> bool {
    let wl = WL[tx];
    let hl = HL[tx];
    let w4 = 1 << wl;
    let h4 = 1 << hl;
    let sx = if p > 0 { f.sx } else { 0 };
    let sy = if p > 0 { f.sy } else { 0 };
    let chroma = (p > 0) as i64;
    let above = w.above[p * (f.cols + 32) + x4..];
    let left = beside[p * 128 + (y4 & (31 >> sy))..];
    let in_w = smaller(w4, (f.cols >> sx) - x4);
    let in_h = smaller(h4, (f.rows >> sy) - y4);
    // Above and left: the level up to 4, plus 16 if the first coefficient is
    // negative and 32 if it is positive.
    var context = 0;
    let own = if p == 0 { k.size } else { k.uv_size };
    if p == 0 {
        if WL[own] != wl || HL[own] != hl {
            var a: i64 = 0;
            var l: i64 = 0;
            for i in in_w { a = larger(a, above[i] & 15); }
            for i in in_h { l = larger(l, left[i] & 15); }
            context = ZERO_CONTEXT[a * 5 + l];
        }
    } else {
        var a: u8 = 0;
        var l: u8 = 0;
        for i in in_w { a = a | above[i]; }
        for i in in_h { l = l | left[i]; }
        context = 7 + (a != 0) as i64 + (l != 0) as i64 + 3 * (WL[own] + HL[own] > wl + hl) as i64;
    }
    let tc = (smaller(wl, hl) + larger(wl, hl) + 1) >> 1;
    let none = flip(d, ks_av1_tables::HEAD + tc * 13 + context);
    let kind_at = if p == 0 { (y4 - k.row) * 32 + x4 - k.col } else { 0 };
    if none {
        if p == 0 { for y in h4 { for x in w4 { kinds[kind_at + y * 32 + x] = 0; } } }
        for i in w4 { above[i] = 0; }
        for i in h4 { left[i] = 0; }
        return true;
    }
    var kind = 0;
    if p == 0 {
        kind = read_kind(d, tx);
        for y in h4 { for x in w4 { kinds[kind_at + y * 32 + x] = kind as! u8; } }
    } else {
        kind = if k.inter { kinds[(larger(k.row, y4 << sy) - k.row) * 32 + larger(k.col, x4 << sx) - k.col] } else { MODE_KIND[k.uv] };
        if ((IN_SET[kinds_set(k.inter as i64, wl, hl)] >> kind) & 1) == 0 { kind = 0; }
    }
    let exact = f.lossless[k.seg];
    if exact { kind = 0; }
    let class = if kind < 10 { 0 } else { 2 - (kind & 1) };
    let cwl = 2 + smaller(wl, 3);
    let chl = 2 + smaller(hl, 3);
    let wide = 1 << cwl;
    let flat = (class != 0) as i64;
    // Where the last coefficient is.
    let size = cwl + chl - 4;
    let part = 1 + (match size {
        0 => symbol(d, ks_av1_tables::EOB16 + (chroma * 2 + flat) * 2, 5),
        1 => symbol(d, ks_av1_tables::EOB32 + (chroma * 2 + flat) * 2, 6),
        2 => symbol(d, ks_av1_tables::EOB64 + (chroma * 2 + flat) * 2, 7),
        3 => symbol(d, ks_av1_tables::EOB128 + (chroma * 2 + flat) * 2, 8),
        4 => symbol(d, ks_av1_tables::EOB256 + (chroma * 2 + flat) * 3, 9),
        5 => symbol(d, ks_av1_tables::EOB512 + chroma * 3, 10),
        _ => symbol(d, ks_av1_tables::EOB1024 + chroma * 3, 11),
    });
    var count = if part < 2 { part } else { (1 << (part - 2)) + 1 };
    if part >= 3 {
        if flip(d, ks_av1_tables::EOB_EXTRA + (tc * 2 + chroma) * 9 + part - 3) { count += 1 << (part - 3); }
        count += bits(d, part - 3);
    }
    let order = scans[scan_at[class * 19 + tx]..];
    let base = ks_av1_tables::BASE + (tc * 2 + chroma) * 42;
    let range = ks_av1_tables::RANGE + (smaller(tc, 3) * 2 + chroma) * 21;
    let all = 1 << (cwl + chl);
    // The one after which there are only zeros, then the others back to the
    // first.
    let end: i64 = order[count - 1];
    let end_context = if count == 1 { 0 } else if count - 1 <= all >> 3 { 1 } else if count - 1 <= all >> 2 { 2 } else { 3 };
    var level = 1 + symbol(d, ks_av1_tables::BASE_EOB + (tc * 2 + chroma) * 4 + end_context, 3);
    if level == 3 { level += read_range(d, range + (end >> 24)); }
    levels[end & 0xFFFF] = ((level << 4) | smaller(level, 3)) as! u8;
    var i = count - 2;
    if class == 0 {
        while i >= 0 {
            let e: i64 = order[i];
            let l = levels[e & 0xFFFF..];
            let near = (l[1] as i64) + l[wide] + l[wide + 1];
            let sum = (near + l[2] + l[2 * wide]) & 15;
            let c = if i == 0 { 0 } else { smaller((sum + 1) >> 1, 4) + ((e >> 16) & 255) };
            var v = symbol(d, base + c, 4);
            if v == 3 { v += read_range(d, range + smaller((1 + (near >> 4)) >> 1, 6) + (e >> 24)); }
            l[0] = ((v << 4) | smaller(v, 3)) as! u8;
            i -= 1;
        }
    } else {
        // In rows or columns. The next row starts beyond the right edge: its
        // coefficients count for rows only.
        while i >= 0 {
            let e: i64 = order[i];
            let l = levels[e & 0xFFFF..];
            let x = e & (wide - 1);
            var near = 0;
            var sum = 0;
            if class == 1 {
                near = (l[1] as i64) + l[wide] + l[2];
                sum = near + l[3] + (if x + 4 < wide { l[4] } else { 0 });
            } else {
                near = ((if x + 1 < wide { l[1] } else { 0 }) as i64) + l[wide] + l[2 * wide];
                sum = near + l[3 * wide] + l[4 * wide];
            }
            let c = smaller(((sum & 15) + 1) >> 1, 4) + ((e >> 16) & 255);
            var v = symbol(d, base + c, 4);
            if v == 3 { v += read_range(d, range + smaller((1 + (near >> 4)) >> 1, 6) + (e >> 24)); }
            l[0] = ((v << 4) | smaller(v, 3)) as! u8;
            i -= 1;
        }
    }
    // Signs, and what is above 14.
    let shift = if all <= 256 { 0 } else if WL[tx] + HL[tx] >= 7 { 2 } else { 1 };
    let most = (1 << (7 + f.depth)) - 1;
    let weighted = f.matrices && f.qm[p] < 15 && kind < 9 && !exact;
    let by = p * QM_ALL + QM_AT[tx];
    var total = 0;
    var sign_mark = 0;
    var last = 0;
    for i in count {
        let at = (order[i] as i64) & 0xFFFF;
        var v = (levels[at] >> 4) as i64;
        if v == 0 { continue; }
        var minus = 0;
        if i == 0 {
            var lean = 0;
            for j in in_w { lean += (above[j] >> 5) as i64 - ((above[j] >> 4) & 1) as i64; }
            for j in in_h { lean += (left[j] >> 5) as i64 - ((left[j] >> 4) & 1) as i64; }
            minus = flip(d, ks_av1_tables::DC_SIGN + chroma * 3 + (lean < 0) as i64 + 2 * (lean > 0) as i64) as i64;
            sign_mark = if minus != 0 { 16 } else { 32 };
        } else { minus = bit(d); }
        if v == 15 {
            var length = 1;
            while bit(d) == 0 {
                length += 1;
                if length > 20 { return false; }
            }
            v += (1 << (length - 1)) + bits(d, length - 1) - 1;
        }
        v = v & 0xFFFFF;
        total += v;
        var q = steps[p * 2 + (i > 0) as i64];
        if weighted { q = (q * weights[by + at] + 16) >> 5; }
        let r = smaller(((q * v) & 0xFFFFFF) >> shift, most + minus);
        ks_av1_pixels::coefs[at] = (if minus != 0 { -r } else { r }) as! i32;
        last = larger(last, at);
    }
    let rows = (last >> cwl) + 1;
    // The marks go back to zero, also those of rows after the last.
    for i in rows << cwl { levels[i] = 0; }
    let mark = (smaller(total, 4) | sign_mark) as! u8;
    for i in w4 { above[i] = mark; }
    for i in h4 { left[i] = mark; }
    let to, stride = plane_at(p);
    let at = to + y4 * 4 * stride + x4 * 4;
    if exact { ks_av1_pixels::add_exact(s.pix[..], at, stride, f.depth); }
    else { ks_av1_pixels::add_residual(s.pix[..], at, stride, wl + 2, hl + 2, kind, rows, f.depth); }
    return true;
}
inline fn plane_at(p: i64) -> i64, i64 {
    return (match p { 0 => f.y, 1 => f.u, _ => f.v }), (if p == 0 { f.ys } else { f.cs });
}

// Sizes of the transforms.

fn width_above(row: i64, col: i64, any: bool) -> i64 {
    if row == k.row {
        if !k.up { return 4; }
        let m = &w.modes[mode_at(row - 1, col)];
        if (any || m.skip) && m.inter { return smaller(WL[m.size], 5); }
    }
    return WL[w.tx[(row - 1) * t.cells + col]];
}
fn height_left(row: i64, col: i64, any: bool) -> i64 {
    if col == k.col {
        if !k.left { return 4; }
        let m = &w.modes[mode_at(row, col - 1)];
        if (any || m.skip) && m.inter { return smaller(HL[m.size], 5); }
    }
    return HL[w.tx[row * t.cells + col - 1]];
}
fn mark_size(row: i64, col: i64, w4: i64, h4: i64, tx: i64) {
    for y in h4 {
        let line = w.tx[(row + y) * t.cells + col..];
        for x in w4 { line[x] = tx as! u8; }
    }
}
recursive fn split_sizes(d: const u8[:], row: i64, col: i64, tx: i64, depth: i64) {
    if row >= f.rows || col >= f.cols { return; }
    let wl = WL[tx];
    let hl = HL[tx];
    if tx != T4X4 && depth < 2 {
        let most = smaller(larger(k.wl, k.hl), 4);
        let context = (width_above(row, col, false) < wl) as i64 + (height_left(row, col, false) < hl) as i64
            + (4 - most) * 6 + (if most > 1 && larger(wl, hl) != most { 3 } else { 0 });
        if flip(d, ks_av1_tables::TX_SPLIT + context) {
            let small = SPLIT_TX[tx];
            let sw = 1 << WL[small];
            let sh = 1 << HL[small];
            var y = 0;
            while y < 1 << hl {
                var x = 0;
                while x < 1 << wl {
                    split_sizes(d, row + y, col + x, small, depth + 1);
                    x += sw;
                }
                y += sh;
            }
            return;
        }
    }
    mark_size(row, col, 1 << wl, 1 << hl, tx);
}
fn transform_sizes(d: const u8[:]) {
    let most = smaller(k.size, T64X64);
    let exact = f.lossless[k.seg];
    if f.tx_select && k.size != 0 && k.inter && !k.skip && !exact {
        var y = 0;
        while y < k.h4 {
            var x = 0;
            while x < k.w4 { split_sizes(d, k.row + y, k.col + x, most, 0); x += 1 << WL[most]; }
            y += 1 << HL[most];
        }
        k.tx = w.tx[k.cell];
        return;
    }
    var tx = if exact { T4X4 } else { most };
    if f.tx_select && k.size != 0 && !exact && (!k.skip || !k.inter) {
        let context = (k.up && width_above(k.row, k.col, true) >= WL[most]) as i64
            + (k.left && height_left(k.row, k.col, true) >= HL[most]) as i64;
        let group = DEPTH_INDEX[k.size];
        let depth = symbol(d, ks_av1_tables::TX_DEPTH + group * 3 + context, if group == 0 { 2 } else { 3 });
        for _ in depth { tx = SPLIT_TX[tx]; }
    }
    k.tx = tx;
    mark_size(k.row, k.col, k.w4, k.h4, tx);
}

// Which 4x4 blocks of the superblock have pixels, with a row above and a
// column to the left: for each plane 34 rows of 34.
var done: bool[3468] = [false; 3468];

fn start_marks(row: i64, col: i64) {
    for i in 3468 { done[i] = false; }
    let side = if f.big { 32 } else { 16 };
    for p in f.planes {
        let sx = if p > 0 { f.sx } else { 0 };
        let sy = if p > 0 { f.sy } else { 0 };
        for i in smaller((side >> sx) + 1, (t.col1 - col) >> sx) + 1 { done[p * 1156 + i] = true; }
        for y in smaller(side >> sy, (t.row1 - row) >> sy) + 1 { done[p * 1156 + y * 34] = true; }
    }
}
fn mark_done(p: i64, x: i64, y: i64, w4: i64, h4: i64) {
    for j in h4 {
        let line = done[p * 1156 + (y + 1 + j) * 34 + x + 1..];
        for i in w4 { line[i] = true; }
    }
}

// A transform block at x4, y4 of its plane: first its prediction, if the block
// has none yet, then its coefficients.
fn transform_block(s: Store&, d: const u8[:], p: i64, x4: i64, y4: i64, tx: i64) -> bool {
    let sx = if p > 0 { f.sx } else { 0 };
    let sy = if p > 0 { f.sy } else { 0 };
    if x4 >= f.cols >> sx || y4 >= f.rows >> sy { return true; }
    if !k.inter { predict_intra(s, p, x4, y4, tx, sx, sy); }
    return k.skip || coefficients(s, d, p, x4, y4, tx);
}
fn predict_intra(s: Store&, p: i64, x4: i64, y4: i64, tx: i64, sx: i64, sy: i64) {
    let w4 = 1 << WL[tx];
    let h4 = 1 << HL[tx];
    let to, stride = plane_at(p);
    let at = to + y4 * 4 * stride + x4 * 4;
    let mask = if f.big { 31 } else { 15 };
    let bx = x4 & (mask >> sx);
    let by = y4 & (mask >> sy);
    let x = x4 - (k.col >> sx);
    let y = y4 - (k.row >> sy);
    if (if p == 0 { k.pal_y } else { k.pal_uv }) > 0 {
        let from = (if p > 0 { 4096 } else { 0 }) + y * 256 + x * 4;
        let colours = k.colours[p * 8..p * 8 + 8];
        for j in h4 * 4 { for i in w4 * 4 {
            ks_av1_pixels::put(s.pix[..], at + j * stride + i, colours[numbers[from + j * 64 + i]] as i64);
        } }
    } else {
        let left = x > 0 || (if p > 0 { k.left_uv } else { k.left });
        let up = y > 0 || (if p > 0 { k.up_uv } else { k.up });
        let marks = p * 1156 + (by + 1) * 34 + bx + 1;
        let wide = ((f.cols >> sx) - x4) * 4;
        let high = ((f.rows >> sy) - y4) * 4;
        let around = ks_av1_pixels::Around {
            up: if up { smaller(w4 * 4 * (1 + done[marks - 34 + w4] as i64), wide) } else { 0 },
            left: if left { smaller(h4 * 4 * (1 + done[marks + h4 * 34 - 1] as i64), high) } else { 0 },
            wide: wide, high: high, smooth: edge_filter_on,
            beside: if p > 0 { k.smooth_uv } else {
                (k.up && is_smooth(w.modes[k.a].mode)) || (k.left && is_smooth(w.modes[k.l].mode)) },
            depth: f.depth
        };
        let mode = if p == 0 { k.mode } else if k.uv == CFL { DC } else { k.uv };
        ks_av1_pixels::intra(s.pix[..], at, stride, w4 * 4, h4 * 4, mode, if p == 0 { k.angle } else { k.angle_uv },
            if p == 0 { k.filter_mode } else { -1 }, around);
        if p > 0 && k.uv == CFL {
            if !k.luma_ready {
                let lx = (x4 * 4) << sx;
                let ly = (y4 * 4) << sy;
                ks_av1_pixels::sample_luma(s.pix[..], f.y + ly * f.ys + lx, f.ys, w4 * 4, h4 * 4, sx, sy, k.luma_w - lx, k.luma_h - ly);
                k.luma_ready = true;
            }
            ks_av1_pixels::add_luma(s.pix[..], at, stride, w4 * 4, h4 * 4, if p == 1 { k.cfl_u } else { k.cfl_v }, f.depth);
        }
    }
    if p == 0 {
        k.luma_w = (x4 + w4) * 4;
        k.luma_h = (y4 + h4) * 4;
        k.luma_ready = false;
    }
    mark_done(p, bx, by, w4, h4);
}
var edge_filter_on: bool = false;

recursive fn transform_tree(s: Store&, d: const u8[:], row: i64, col: i64, tx: i64) -> bool {
    if row >= f.rows || col >= f.cols { return true; }
    let real: i64 = w.tx[row * t.cells + col];
    let wl = WL[tx];
    let hl = HL[tx];
    if wl <= WL[real] && hl <= HL[real] { return transform_block(s, d, 0, col, row, tx); }
    let small = SPLIT_TX[tx];
    let half_w = 1 << wl >> 1;
    let half_h = 1 << hl >> 1;
    if !transform_tree(s, d, row, col, small) { return false; }
    if wl >= hl && !transform_tree(s, d, row, col + half_w, small) { return false; }
    if hl >= wl && !transform_tree(s, d, row + half_h, col, small) { return false; }
    return wl != hl || transform_tree(s, d, row + half_h, col + half_w, small);
}
fn residual(s: Store&, d: const u8[:]) -> bool {
    let mask = if f.big { 31 } else { 15 };
    if k.inter {
        for p in if k.chroma { f.planes } else { 1 } {
            let sx = if p > 0 { f.sx } else { 0 };
            let sy = if p > 0 { f.sy } else { 0 };
            mark_done(p, (k.col & mask) >> sx, (k.row & mask) >> sy, larger(k.w4 >> sx, 1), larger(k.h4 >> sy, 1));
        }
        if k.skip { return true; }
    }
    let q = segment_q(k.seg, if f.delta_q { t.q } else { f.q });
    let depth = (f.depth - 8) * 128;
    for p in f.planes {
        let dc = if p == 0 { f.dq[0] } else { f.dq[p * 2 - 1] };
        let ac = if p == 0 { 0 } else { f.dq[p * 2] };
        steps[p * 2] = ks_av1_tables::DC_STEPS[depth + limit(q + dc, 0, 255)];
        steps[p * 2 + 1] = ks_av1_tables::AC_STEPS[depth + limit(q + ac, 0, 255)];
    }
    let exact = f.lossless[k.seg];
    var cy = 0;
    while cy < k.h4 {
        var cx = 0;
        while cx < k.w4 {
            for p in if k.chroma { f.planes } else { 1 } {
                if p == 0 && k.inter && !exact {
                    if !transform_tree(s, d, k.row + cy, k.col + cx, smaller(k.size, B64X64)) { return false; }
                    continue;
                }
                let sx = if p > 0 { f.sx } else { 0 };
                let sy = if p > 0 { f.sy } else { 0 };
                let tx = if p > 0 { k.uv_tx } else { k.tx };
                let x0 = (k.col >> sx) + (cx >> sx);
                let y0 = (k.row >> sy) + (cy >> sy);
                let w4 = larger(smaller(k.w4, 16) >> sx, 1);
                let h4 = larger(smaller(k.h4, 16) >> sy, 1);
                var y = 0;
                while y < h4 {
                    var x = 0;
                    while x < w4 {
                        if !transform_block(s, d, p, x0 + x, y0 + y, tx) { return false; }
                        x += 1 << WL[tx];
                    }
                    y += 1 << HL[tx];
                }
            }
            cx += 16;
        }
        cy += 16;
    }
    return true;
}

// Tiles.

inline fn lane(at: i64, i: i64) -> i64 { return ((cdf[at + (i >> 2)] >> (((i & 3) * 16) as! u64)) & 0xFFFF) as! i64; }

recursive fn partition(s: Store&, d: const u8[:], row: i64, col: i64, log: i64) -> bool {
    if row >= f.rows || col >= f.cols { return true; }
    let whole = SIZE_OF[log * 7];
    if log == 0 { return one_block(s, d, row, col, whole); }
    let half = 1 << (log - 1);
    let rows = row + half < f.rows;
    let cols = col + half < f.cols;
    var kind = 3;
    if rows || cols {
        let up = row > t.row0 && WL[w.modes[mode_at(row - 1, col)].size] < log;
        let left = col > t.col0 && HL[w.modes[mode_at(row, col - 1)].size] < log;
        let at = ks_av1_tables::PARTITION + ((log - 1) * 4 + left as i64 * 2 + up as i64) * 3;
        if rows && cols { kind = symbol(d, at, if log == 1 { 4 } else if log == 5 { 8 } else { 10 }); }
        else if cols {
            var p = lane(at, 1) + lane(at, 5) - lane(at, 4);
            if log != 5 { p += lane(at, 8) - lane(at, 7); }
            kind = if chance(d, p) { 3 } else { 1 };
        } else {
            var p = lane(at, 0) - lane(at, 1) + lane(at, 2) - lane(at, 6);
            if log != 5 { p += lane(at, 7) - lane(at, 8); }
            kind = if chance(d, p) { 3 } else { 2 };
        }
    }
    let quarter = SIZE_OF[(log - 1) * 7];
    if kind == 3 {
        return partition(s, d, row, col, log - 1) && partition(s, d, row, col + half, log - 1)
            && partition(s, d, row + half, col, log - 1) && partition(s, d, row + half, col + half, log - 1);
    }
    let flat = SIZE_OF[log * 6 + log - 1];
    let tall = SIZE_OF[(log - 1) * 6 + log];
    // 4:2:2 has no chroma blocks for some of the tall ones.
    if f.sx != 0 && f.sy == 0 && f.planes > 1 && (kind == 9 || (log == 1 || log == 5) && (kind == 2 || kind == 6 || kind == 7)) { return false; }
    match kind {
        0 => { return one_block(s, d, row, col, whole); },
        1 => { return one_block(s, d, row, col, flat) && one_block(s, d, row + half, col, flat); },
        2 => { return one_block(s, d, row, col, tall) && one_block(s, d, row, col + half, tall); },
        4 => { return one_block(s, d, row, col, quarter) && one_block(s, d, row, col + half, quarter) && one_block(s, d, row + half, col, flat); },
        5 => { return one_block(s, d, row, col, flat) && one_block(s, d, row + half, col, quarter) && one_block(s, d, row + half, col + half, quarter); },
        6 => { return one_block(s, d, row, col, quarter) && one_block(s, d, row + half, col, quarter) && one_block(s, d, row, col + half, tall); },
        7 => { return one_block(s, d, row, col, tall) && one_block(s, d, row, col + half, quarter) && one_block(s, d, row + half, col + half, quarter); },
        _ => {
            let step = half >> 1;
            let size = if kind == 8 { SIZE_OF[log * 6 + log - 2] } else { SIZE_OF[(log - 2) * 6 + log] };
            for i in 4 {
                if !one_block(s, d, if kind == 8 { row + i * step } else { row }, if kind == 8 { col } else { col + i * step }, size) { return false; }
            }
            return true;
        },
    }
}

// What the restoration filter does with the units that start in a superblock.
fn restoration_units(d: const u8[:], row: i64, col: i64) {
    if !f.lr_on { return; }
    let side = if f.big { 32 } else { 16 };
    let scaled = f.w != f.up_w;
    for p in f.planes {
        if f.lr[p] == 0 { continue; }
        let sx = if p > 0 { f.sx } else { 0 };
        let sy = if p > 0 { f.sy } else { 0 };
        let by = if scaled { f.scale } else { 1 };
        let log = f.lr_log[p];
        let wide = log + (if scaled { 3 } else { 0 });
        let x0 = (((col * 4) >> sx) * by + (1 << wide) - 1) >> wide;
        let x1 = smaller((((((col + side) * 4) >> sx) * by) + (1 << wide) - 1) >> wide, f.lr_cols[p]);
        let y0 = (((row * 4) >> sy) + (1 << log) - 1) >> log;
        let y1 = smaller((((row + side) * 4 >> sy) + (1 << log) - 1) >> log, f.lr_rows[p]);
        for y in y0..larger(y1, y0) { for x in x0..larger(x1, x0) { restoration_unit(d, p, f.lr_at[p] + (y * f.lr_cols[p] + x) * 8); } }
    }
}
fn restoration_unit(d: const u8[:], p: i64, at: i64) {
    var kind = match f.lr[p] {
        1 => symbol(d, ks_av1_tables::LR_TYPE, 3),
        2 => flip(d, ks_av1_tables::WIENER) as i64,
        _ => 2 * flip(d, ks_av1_tables::SGRPROJ) as i64,
    };
    let to = w.lr[at..at + 8];
    let before = t.lr[p * 8..p * 8 + 8];
    to[0] = kind as! i16;
    if kind == 1 {
        for i in 2 {
            to[1 + i * 3] = 0;
            for j in (p > 0) as i64..3 {
                let v = bits_guessed(d, WIENER_LEAST[j], WIENER_MOST[j] + 1, before[i * 3 + j], j + 1);
                before[i * 3 + j] = v;
                to[1 + i * 3 + j] = v as! i16;
            }
        }
    } else if kind == 2 {
        let set = bits(d, 4);
        to[1] = set as! i16;
        for i in 2 {
            var v = if i == 0 { 0 } else { 95 };
            if ks_av1_tables::SGR[set * 4 + i * 2] != 0 { v = bits_guessed(d, if i == 0 { -96 } else { -32 }, if i == 0 { 32 } else { 96 }, before[6 + i], 4); }
            before[6 + i] = v;
            to[2 + i] = v as! i16;
        }
    }
}
const WIENER_LEAST: i64[3] = [-5, -23, -17];
const WIENER_MOST: i64[3] = [10, 8, 46];
const LR_START: i64[8] = [3, -7, 15, 3, -7, 15, -32, 31];

fn tile(s: Store&, d: const u8[:], from: i64, to: i64, number: i64) -> bool {
    let tr = number / f.tile_cols;
    let tc = number % f.tile_cols;
    t = Tile {
        row0: f.row_at[tr], row1: f.row_at[tr + 1], col0: f.col_at[tc], col1: f.col_at[tc + 1],
        q: f.q, cells: f.cols + 32
    };
    for i in 24 { t.lr[i] = LR_START[i & 7]; }
    begin_symbols(d, from, to);
    for p in f.planes { for i in t.col0..t.col1 + 32 { w.above[p * (f.cols + 32) + i] = 0; } }
    let log = if f.big { 5 } else { 4 };
    var row = t.row0;
    while row < t.row1 {
        for i in 384 { beside[i] = 0; }
        var col = t.col0;
        while col < t.col1 {
            t.deltas = f.delta_q;
            start_marks(row, col);
            restoration_units(d, row, col);
            if !partition(s, d, row, col, log) { return false; }
            col += 1 << log;
        }
        row += 1 << log;
    }
    return true;
}

// Predictions from other pictures.

// The start of the store has room for blocks at the edge of a picture, with
// the pixels that lie outside of it, and for one more prediction.
const RIM_STRIDE: i64 = 288;
const EXTRA: i64 = 82944;
const SCRATCH: i64 = 99328;

fn floor_log_wide(v: i64) -> i64 { return 63 - (clz(v as! u64) as! i64); }
fn divisor(v: i64) -> i64, i64 {
    let a = size_of(v);
    let n = floor_log_wide(a);
    let e = a - (1 << n);
    let i = if n > 8 { (e + (1 << (n - 9))) >> (n - 8) } else { e << (8 - n) };
    let d: i64 = ks_av1_tables::DIVISORS[i];
    return (if v < 0 { -d } else { d }), n + 14;
}
inline fn coarse(v: i64) -> i64 { return round_signed(limit(v, -32768, 32767), 6) * 64; }
// How a warp changes inside a block. False if it is too strong to be used.
fn shear(m: const i64[:], out: i64[:]) -> bool {
    if m[2] <= 0 { return false; }
    let d, n = divisor(m[2]);
    out[0] = coarse(m[2] - 65536);
    out[1] = coarse(m[3]);
    out[2] = coarse(round_signed(m[4] * 65536 * d, n));
    out[3] = coarse(m[5] - round_signed(m[3] * m[4] * d, n) - 65536);
    return 4 * size_of(out[0]) + 7 * size_of(out[1]) < 65536 && 4 * size_of(out[2]) + 4 * size_of(out[3]) < 65536;
}
inline fn least(a: i64, c: i64) -> i64 { return ((a * c) >> 2) + a + c; }
// The warp that fits best to where the blocks beside went.
fn fit_warp() -> bool {
    var a00 = 0;
    var a01 = 0;
    var a11 = 0;
    var bx0 = 0;
    var bx1 = 0;
    var by0 = 0;
    var by1 = 0;
    let my = k.row * 4 + k.h4 * 2 - 1;
    let mx = k.col * 4 + k.w4 * 2 - 1;
    let vy = down(k.mv[0]);
    let vx = across(k.mv[0]);
    for i in k.samples {
        let c = k.sample[i * 4..i * 4 + 4];
        let sy = c[0] - my * 8;
        let sx = c[1] - mx * 8;
        let dy = c[2] - my * 8 - vy;
        let dx = c[3] - mx * 8 - vx;
        if size_of(sx - dx) >= 256 || size_of(sy - dy) >= 256 { continue; }
        a00 += least(sx, sx) + 8;
        a01 += least(sx, sy) + 4;
        a11 += least(sy, sy) + 8;
        bx0 += least(sx, dx) + 8;
        bx1 += least(sy, dx) + 4;
        by0 += least(sx, dy) + 4;
        by1 += least(sy, dy) + 8;
    }
    let whole = a00 * a11 - a01 * a01;
    if whole == 0 { return false; }
    let d0, n0 = divisor(whole);
    var d = d0;
    var n = n0 - 16;
    if n < 0 { d = d << -n; n = 0; }
    let m = k.local[..];
    m[2] = limit(round_signed((a11 * bx0 - a01 * bx1) * d, n), 57345, 73727);
    m[3] = limit(round_signed((a00 * bx1 - a01 * bx0) * d, n), -8191, 8191);
    m[4] = limit(round_signed((a11 * by0 - a01 * by1) * d, n), -8191, 8191);
    m[5] = limit(round_signed((a00 * by1 - a01 * by0) * d, n), 57345, 73727);
    m[0] = limit(vx * 8192 - (mx * (m[2] - 65536) + my * m[3]), -8388608, 8388607);
    m[1] = limit(vy * 8192 - (mx * m[4] + my * (m[5] - 65536)), -8388608, 8388607);
    return shear(m, k.local_shear[..]);
}

// Copies pixels around a block into the rim, those outside as the nearest ones
// inside.
fn copy_rim(s: Store&, from: i64, fs: i64, x: i64, y: i64, w: i64, h: i64, last_x: i64, last_y: i64) {
    // The columns up to x0 and from x1 on are outside.
    let x0 = limit(-x, 0, w);
    let x1 = limit(last_x + 1 - x, x0, w);
    for j in h {
        let line = from + limit(y + j, 0, last_y) * fs;
        let to = j * RIM_STRIDE;
        var i = 0;
        if x0 > 0 {
            let e = (ks_av1_pixels::get(s.pix[..], line) as! u64) * ks_av1_pixels::EACH;
            while i < x0 { ks_av1_pixels::put4(s.pix[..], to + i, e); i += 4; }
        }
        i = x0;
        while i < x1 { ks_av1_pixels::put4(s.pix[..], to + i, ks_av1_pixels::get4(s.pix[..], line + x + i)); i += 4; }
        i = x1;
        if i < w {
            let e = (ks_av1_pixels::get(s.pix[..], line + last_x) as! u64) * ks_av1_pixels::EACH;
            while i < w { ks_av1_pixels::put4(s.pix[..], to + i, e); i += 4; }
        }
    }
}

// One prediction of w by h pixels at x, y of a plane, from reference `ref`, or
// from this picture for 0.
fn predict(s: Store&, p: i64, ref: i64, v: u32, x: i64, y: i64, w: i64, h: i64, down_kind: i64, across_kind: i64, to: i64, ts: i64, which: i64) {
    let sx = if p > 0 { f.sx } else { 0 };
    let sy = if p > 0 { f.sy } else { 0 };
    let r = &f.refs[ref];
    var from = match p { 0 => r.y, 1 => r.u, _ => r.v };
    var stride = if p == 0 { r.ys } else { r.cs };
    var last_x = ((r.w + sx) >> sx) - 1;
    var last_y = ((r.h + sy) >> sy) - 1;
    var px = x * 16 + ((2 * across(v)) >> sx);
    var py = y * 16 + ((2 * down(v)) >> sy);
    if ref == 0 {
        from = match p { 0 => f.y, 1 => f.u, _ => f.v };
        stride = if p == 0 { f.ys } else { f.cs };
        last_x = ((f.cols * 4) >> sx) - 1;
        last_y = ((f.rows * 4) >> sy) - 1;
    } else if r.scaled {
        px = place(px, r.sx);
        py = place(py, r.sy);
        let dx = round_signed(r.sx, 4);
        let dy = round_signed(r.sy, 4);
        let ix = px >> 10;
        let iy = py >> 10;
        let need_w = ((px + (w - 1) * dx) >> 10) - ix + 8;
        let need_h = (((h - 1) * dy + 1023) >> 10) + 8;
        var at = from + iy * stride + ix;
        if ix < 3 || iy < 3 || ix + need_w - 4 > last_x || iy + need_h - 4 > last_y {
            copy_rim(s, from, stride, ix - 3, iy - 3, need_w, need_h, last_x, last_y);
            at = 3 * RIM_STRIDE + 3;
            stride = RIM_STRIDE;
        }
        ks_av1_pixels::rescale(s.pix[..], at, stride, w, h, px & 1023, py & 1023, dx, dy, across_kind, down_kind, to, ts, which, f.depth);
        return;
    }
    let ix = px >> 4;
    let iy = py >> 4;
    var at = from + iy * stride + ix;
    if ix < 3 || iy < 3 || ix + w + 4 > last_x || iy + h + 4 > last_y {
        copy_rim(s, from, stride, ix - 3, iy - 3, w + 7, h + 7, last_x, last_y);
        at = 3 * RIM_STRIDE + 3;
        stride = RIM_STRIDE;
    }
    ks_av1_pixels::convolve(s.pix[..], at, stride, w, h, px & 15, py & 15, across_kind, down_kind, to, ts, which, f.depth);
}
// Where a place, in sixteenths, is in a picture of another size, in 1024ths.
fn place(v: i64, scale: i64) -> i64 {
    return round_signed((v + 8) * scale - 131072, 8) + 32;
}

// Both predictions of a part of a block, whose modes come from block `from`.
fn predict_part(s: Store&, p: i64, from: i64, x: i64, y: i64, w: i64, h: i64) {
    let sx = if p > 0 { f.sx } else { 0 };
    let sy = if p > 0 { f.sy } else { 0 };
    let base, stride = plane_at(p);
    let to = base + y * stride + x;
    let m = w_mode(from);
    let pair = m.ref1 > 0;
    let mixed = k.ii_mode >= 0;
    for i in 1 + pair as i64 {
        let ref: i64 = if i == 0 { m.ref0 } else { m.ref1 };
        let which = if pair { i } else { -1 };
        let out = if mixed { EXTRA } else { to };
        let os = if mixed { 128 } else { stride };
        var warped = 0;
        if w >= 8 && h >= 8 && !f.whole && !k.copy {
            if k.motion == 2 && k.local_ok { warped = 1; }
            else if !f.refs[ref].scaled && f.motion_kind[ref] > 1 && f.shear_ok[ref] && (k.mode == GLOBAL || k.mode == GLOBAL_GLOBAL) && !thin(k.size) { warped = 2; }
        }
        if warped == 0 {
            predict(s, p, ref, if i == 0 { m.mv0 } else { m.mv1 }, x, y, w, h, m.filter0, m.filter1, out, os, which);
            continue;
        }
        let r = &f.refs[ref];
        let plane = match p { 0 => r.y, 1 => r.u, _ => r.v };
        let ps = if p == 0 { r.ys } else { r.cs };
        let model = if warped == 1 { k.local[..] } else { f.motion[ref * 6..ref * 6 + 6] };
        let bend = if warped == 1 { k.local_shear[..] } else { f.shear[ref * 4..ref * 4 + 4] };
        var j = 0;
        while j < h {
            var c = 0;
            while c < w {
                ks_av1_pixels::warp(s.pix[..], plane, ps, (r.w + sx) >> sx, (r.h + sy) >> sy, model, bend, sx, sy, x + c, y + j,
                    if which < 0 { out + j * os + c } else { j * 128 + c }, os, which, f.depth);
                c += 8;
            }
            j += 8;
        }
    }
    if pair {
        if k.blend == BY_AVERAGE { ks_av1_pixels::blend(s.pix[..], to, stride, w, h, 8, 8, f.depth); return; }
        if k.blend == BY_DISTANCE {
            let a, c = distance_weights(smaller(size_of(f.from[m.ref1]), 31), smaller(size_of(f.from[m.ref0]), 31));
            ks_av1_pixels::blend(s.pix[..], to, stride, w, h, a, c, f.depth);
            return;
        }
        if p == 0 {
            if k.blend == BY_WEDGE { ks_av1_pixels::mask_wedge(w, h, k.wedge, k.wedge_sign); }
            else { ks_av1_pixels::mask_by_difference(w, h, k.inverse, f.depth); }
        }
        ks_av1_pixels::blend_masked(s.pix[..], to, stride, w, h, sx, sy, f.depth);
        return;
    }
    if k.motion == 1 { overlapped(s, p, w, h); return; }
    if mixed {
        if k.ii_wedge {
            if p == 0 { ks_av1_pixels::mask_wedge(w, h, k.wedge, 0); }
            ks_av1_pixels::mix(s.pix[..], to, stride, EXTRA, 128, w, h, sx, sy);
        } else {
            ks_av1_pixels::mask_fading(w, h, k.ii_mode);
            ks_av1_pixels::mix(s.pix[..], to, stride, EXTRA, 128, w, h, 0, 0);
        }
    }
}
inline fn w_mode(i: i64) -> Mode { return w.modes[i]; }
const NEAR_WEIGHTS: i64[8] = [2,3, 2,5, 2,7, 1,31];
const FAR_WEIGHTS: i64[8] = [9,7, 11,5, 12,4, 13,3];
fn distance_weights(a: i64, c: i64) -> i64, i64 {
    let order = (a <= c) as i64;
    var i = 0;
    if a == 0 || c == 0 { i = 3; }
    else {
        while i < 3 {
            let x = a * NEAR_WEIGHTS[i * 2 + order];
            let y = c * NEAR_WEIGHTS[i * 2 + 1 - order];
            if (order == 0 && x < y) || (order != 0 && x > y) { break; }
            i += 1;
        }
    }
    return FAR_WEIGHTS[i * 2 + order], FAR_WEIGHTS[i * 2 + 1 - order];
}
// Adds what the vectors of blocks above and to the left would give.
fn overlapped(s: Store&, p: i64, w0: i64, h0: i64) {
    let sx = if p > 0 { f.sx } else { 0 };
    let sy = if p > 0 { f.sy } else { 0 };
    let base, stride = plane_at(p);
    if k.up && ((11 >> (if p > 0 { k.uv_size } else { k.size })) & 1) == 0 {
        let h = smaller(h0 >> 1, 32 >> sy);
        let y = (k.row * 4) >> sy;
        var col = k.col;
        var n = 0;
        while n < smaller(4, k.wl) && col < smaller(k.col + k.w4, f.cols) {
            let m = w.modes[mode_at(k.row - 1, col | 1)];
            let step = limit(1 << WL[m.size], 2, 16);
            if m.ref0 > 0 {
                n += 1;
                let wide = smaller(w0, (step * 4) >> sx);
                let x = (col * 4) >> sx;
                predict(s, p, m.ref0, m.mv0, x, y, wide, h, m.filter0, m.filter1, EXTRA, 128, -1);
                ks_av1_pixels::overlap(s.pix[..], base + y * stride + x, stride, EXTRA, 128, wide, h, true);
            }
            col += step;
        }
    }
    if k.left {
        let wide = smaller(w0 >> 1, 32 >> sx);
        let x = (k.col * 4) >> sx;
        var row = k.row;
        var n = 0;
        while n < smaller(4, k.hl) && row < smaller(k.row + k.h4, f.rows) {
            let m = w.modes[mode_at(row | 1, k.col - 1)];
            let step = limit(1 << HL[m.size], 2, 16);
            if m.ref0 > 0 {
                n += 1;
                let h = smaller(h0, (step * 4) >> sy);
                let y = (row * 4) >> sy;
                predict(s, p, m.ref0, m.mv0, x, y, wide, h, m.filter0, m.filter1, EXTRA, 128, -1);
                ks_av1_pixels::overlap(s.pix[..], base + y * stride + x, stride, EXTRA, 128, wide, h, false);
            }
            row += step;
        }
    }
}
const FADE_MODE: i64[4] = [0, 1, 2, 9];
fn predict_inter(s: Store&) -> bool {
    k.local_ok = k.motion == 2 && !f.whole && fit_warp();
    for p in if k.chroma { f.planes } else { 1 } {
        let sx = if p > 0 { f.sx } else { 0 };
        let sy = if p > 0 { f.sy } else { 0 };
        let size = if p > 0 { k.uv_size } else { k.size };
        let wide = 4 << WL[size];
        let high = 4 << HL[size];
        let x = (k.col >> sx) * 4;
        let y = (k.row >> sy) * 4;
        if k.ii_mode >= 0 {
            let base, stride = plane_at(p);
            let around = ks_av1_pixels::Around {
                up: if (if p > 0 { k.up_uv } else { k.up }) { smaller(wide, ((f.cols * 4) >> sx) - x) } else { 0 },
                left: if (if p > 0 { k.left_uv } else { k.left }) { smaller(high, ((f.rows * 4) >> sy) - y) } else { 0 },
                depth: f.depth
            };
            ks_av1_pixels::intra(s.pix[..], base + y * stride + x, stride, wide, high, FADE_MODE[k.ii_mode], 0, -1, around);
        }
        // Chroma of small blocks takes the vectors of all blocks that it
        // belongs to, unless one of them has none.
        let row = if p > 0 { k.row >> sy << sy } else { k.row };
        let col = if p > 0 { k.col >> sx << sx } else { k.col };
        if (row != k.row || col != k.col) && !k.copy && w.modes[mode_at(row, col)].ref0 > 0
            && w.modes[mode_at(row, k.col)].ref0 > 0 && w.modes[mode_at(k.row, col)].ref0 > 0 {
            let part_w = (k.w4 * 4) >> sx;
            let part_h = (k.h4 * 4) >> sy;
            var j = 0;
            while j * part_h < high {
                var i = 0;
                while i * part_w < wide {
                    predict_part(s, p, mode_at(row + j, col + i), x + i * part_w, y + j * part_h, part_w, part_h);
                    i += 1;
                }
                j += 1;
            }
            continue;
        }
        predict_part(s, p, k.at, x, y, wide, high);
    }
    return true;
}

// Packets and frames.

// The probabilities that every tile starts with.
var start: u64[2119] = [0; 2119];

fn copy_words(to: u64[:], from: const u64[:]) { for i in from.len { to[i] = from[i]; } }

fn packet(v: Session&, s: Store&, a: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    if data.len == 0 && a[STAMP] == -1 { a[KEY] = 0; return 1; }
    if a[ID] == 0 {
        serial += 1;
        reset(v, s);
        v.id = serial;
        a[ID] = serial;
    }
    serial += 1;
    v.used = serial;
    most = if a[MODE] == 3 { a[MOST] } else { 0 };
    if data.len > 0 && (most > 0 || data.len <= 16777216) {
        let shown = frames(v, s, data);
        if shown == -1 {
            a[KEY] = 0;
            if a[MODE] != 1 { a[WIDTH] = 0; }
            return 1;
        }
        if shown >= 0 {
            let n = show(v, s, shown, a, out);
            if n > 0 { return n; }
        }
    }
    reset(v, s);
    return 0;
}

// Decodes the frames of a packet. Returns the picture to show, -1 for none,
// -2 for a damaged packet.
fn frames(v: Session&, s: Store&, data: const u8[:]) -> i64 {
    var shown = -1;
    var at = 0;
    var open = false;
    var spent = 0;
    while at < data.len {
        let head: i64 = data[at];
        at += 1;
        if (head & 0x80) != 0 { return -2; }
        let kind = (head >> 3) & 15;
        var temporal = 0;
        var spatial = 0;
        if (head & 4) != 0 {
            if at >= data.len { return -2; }
            temporal = data[at] >> 5;
            spatial = (data[at] >> 3) & 3;
            at += 1;
        }
        var size = data.len - at;
        if (head & 2) != 0 {
            size = 0;
            var i = 0;
            while true {
                if at >= data.len || i == 5 { return -2; }
                let e: i64 = data[at];
                at += 1;
                size |= (e & 127) << (7 * i);
                i += 1;
                if e < 128 { break; }
            }
            if size > data.len - at { return -2; }
        }
        let d = data[at..at + size];
        at += size;
        if kind != 1 && kind != 2 && v.seq.ready && (head & 4) != 0 {
            // Layers that the first way to play the film leaves out.
            let idc = v.seq.op_idc[0];
            if idc != 0 && (((idc >> temporal) & 1) == 0 || ((idc >> (spatial + 8)) & 1) == 0) { continue; }
        }
        var h = Head {};
        match kind {
            1 => {
                if open { return -2; }
                f = Frame {};
                if !sequence(v, s, d, h) { return -2; }
            },
            3, 6 => {
                if open { return -2; }
                let r = frame_header(v, s, d, h, temporal, spatial);
                if r == -2 { return -2; }
                if r >= 0 {
                    if kind == 6 { return -2; }
                    shown = r;
                    continue;
                }
                // A small picture file could ask for hours of work with hidden frames.
                spent += f.up_w * f.h;
                if most > 0 && spent > most * 8 { return -2; }
                begin_frame(v, s);
                open = true;
                if kind == 6 {
                    if !aligned(d, h) || !tiles(v, s, d, h) { return -2; }
                }
            },
            4 => { if !open || !tiles(v, s, d, h) { return -2; } },
            8 => { return -2; },
            _ => {},
        }
        if open && f.tiles_done == f.tile_cols * f.tile_rows {
            open = false;
            finish(v, s);
            if f.show { shown = f.cur; }
        }
    }
    return if open { -2 } else { shown };
}

fn begin_frame(v: Session&, s: Store&) {
    let q = &v.seq;
    filter_on = q.filter_intra;
    inter_intra_on = q.inter_intra;
    masked_on = q.masked;
    distance_on = q.distance;
    dual_on = q.dual;
    edge_filter_on = q.edge_filter;
    if !scans_ready { make_scans(); }
    if f.matrices { make_weights(); }
    if f.primary == 7 {
        copy_words(start[..ks_av1_tables::HEAD], ks_av1_tables::CDF[..]);
        let set = if f.q <= 20 { 0 } else if f.q <= 60 { 1 } else if f.q <= 120 { 2 } else { 3 };
        copy_words(start[ks_av1_tables::HEAD..], ks_av1_tables::CDF_COEF[set * 887..set * 887 + 887]);
    } else {
        let from = v.refs[f.ref_at[f.primary + 1]];
        copy_words(start[..], s.cdf[from * ks_av1_tables::WORDS..(from + 1) * ks_av1_tables::WORDS]);
        let p = &v.pool[from];
        if p.cols == f.cols && p.rows == f.rows { f.seg_before = p.info; }
    }
    copy_words(s.cdf[f.cur * ks_av1_tables::WORDS..(f.cur + 1) * ks_av1_tables::WORDS], start[..]);

    let cells = (f.cols + 32) * (f.rows + 32);
    w.modes.clear();
    w.palettes.clear();
    w.cells.clear();
    w.cells.resize(cells, 0);
    w.tx.resize(cells, 0);
    w.above.resize(f.planes * (f.cols + 32) + 32, 0);
    w.cdef.clear();
    w.cdef.resize(((f.cols + 47) >> 4) * ((f.rows + 47) >> 4), 255);
    var units = 0;
    for i in f.planes {
        let pw = if i > 0 { (f.up_w + f.sx) >> f.sx } else { f.up_w };
        let ph = if i > 0 { (f.h + f.sy) >> f.sy } else { f.h };
        let half = (1 << f.lr_log[i]) >> 1;
        f.lr_cols[i] = larger((pw + half) >> f.lr_log[i], 1);
        f.lr_rows[i] = larger((ph + half) >> f.lr_log[i], 1);
        f.lr_at[i] = units;
        units += f.lr_cols[i] * f.lr_rows[i] * 8;
    }
    w.lr.clear();
    w.lr.resize(units, 0);

    let seg = s.seg[f.seg..f.seg + f.cols * f.rows];
    if f.segs.on && !f.segs.update && f.seg_before >= 0 {
        for i in seg.len { seg[i] = s.seg[f.seg_before + i]; }
    } else { seg.fill(0); }
    s.mv[f.mvs..f.mvs + (f.cols >> 1) * (f.rows >> 1)].fill(0);
    if f.use_mvs { motion_field(v, s); }
}

// Goes on to the next byte. Only zeros may be left out.
fn aligned(d: const u8[:], h: Head&) -> bool { return (h.at & 7) == 0 || take(d, h, 8 - (h.at & 7)) == 0; }
// A group of tiles.
fn tiles(v: Session&, s: Store&, d: const u8[:], h: Head&) -> bool {
    let count = f.tile_cols * f.tile_rows;
    var from = 0;
    var to = count - 1;
    if count > 1 && flag(d, h) {
        from = take(d, h, f.col_log + f.row_log);
        to = take(d, h, f.col_log + f.row_log);
    }
    if !aligned(d, h) || f.bad || from != f.tiles_done || to < from || to >= count { return false; }
    var at = h.at >> 3;
    for i in from..to + 1 {
        var size = d.len - at;
        if i < to {
            if size < f.size_bytes { return false; }
            size = 1;
            for j in f.size_bytes { size += (d[at + j] as i64) << (8 * j); }
            at += f.size_bytes;
        }
        if size <= 0 || size > d.len - at { return false; }
        cdf = start;
        if !tile(s, d, at, at + size, i) { return false; }
        if i == f.context_tile && f.adapt_end {
            clear_counts(cdf[..]);
            copy_words(s.cdf[f.cur * ks_av1_tables::WORDS..(f.cur + 1) * ks_av1_tables::WORDS], cdf[..]);
        }
        at += size;
    }
    f.tiles_done = to + 1;
    return true;
}

fn finish(v: Session&, s: Store&) {
    filter_frame(s);
    for i in 8 { if ((f.refresh >> i) & 1) != 0 { v.refs[i] = f.cur; } }
}

// Filters, and the picture that is shown.

// Edges of transforms in one direction: 0 those that stand, 1 those that lie.
fn deblock_plane(s: Store&, p: i64, lying: i64) {
    let sx = if p > 0 { f.sx } else { 0 };
    let sy = if p > 0 { f.sy } else { 0 };
    let which = if p == 0 { lying } else { p + 1 };
    if (p > 0 && f.lf[which] == 0) || (f.lf[0] | f.lf[1]) == 0 { return; }
    let base, stride = plane_at(p);
    let rows = ((f.h + 3) >> 2);
    let cols = ((f.w + 3) >> 2);
    let wide = f.cols + 32;
    let back = if lying != 0 { wide << sy } else { 1 << sx };
    var row = 0;
    while row < rows {
        var col = 0;
        while col < cols {
            let cell = (row | sy) * wide + (col | sx);
            let m = &w.modes[w.cells[cell] as! i64 - 1];
            let tx: i64 = if p == 0 { w.tx[cell] } else { m.uv_tx };
            let side = if lying != 0 { HL[tx] } else { WL[tx] };
            let place = if lying != 0 { row >> sy } else { col >> sx };
            if place > 0 && (place & ((1 << side) - 1)) == 0 {
                let other = w.cells[cell - back] as! i64 - 1;
                let o = &w.modes[other];
                var level: i64 = m.level[which];
                if level == 0 { level = o.level[which]; }
                if level > 0 && (!m.skip || !m.inter || w.cells[cell] != w.cells[cell - back]) {
                    let before: i64 = if p == 0 { w.tx[cell - back] } else { o.uv_tx };
                    let short = smaller(side, if lying != 0 { HL[before] } else { WL[before] });
                    let reach = if short == 0 { 2 } else if p > 0 { 3 } else if short == 1 { 4 } else { 7 };
                    ks_av1_pixels::smooth_edge(s.pix[..], base + (row >> sy) * 4 * stride + (col >> sx) * 4, stride, lying != 0, reach, level, f.sharp, f.depth);
                }
            }
            col += 1 << sx;
        }
        row += 1 << sy;
    }
}

const CHROMA_WAY: i64[16] = [1,2,2,2,3,4,6,0, 7,0,2,4,5,6,6,6];
// Cleans the picture, which w.mid has a copy of.
fn clean_frame(s: Store&) {
    let wide = f.cols + 32;
    let squares = (f.cols + 47) >> 4;
    let up = f.depth - 8;
    for y in f.rows >> 1 { for x in f.cols >> 1 {
        let index = w.cdef[(y >> 3) * squares + (x >> 3)];
        if index == 255 { continue; }
        let c = w.cells[y * 2 * wide + x * 2..];
        if w.modes[c[0] - 1].skip && w.modes[c[1] - 1].skip && w.modes[c[wide] - 1].skip && w.modes[c[wide + 1] - 1].skip { continue; }
        let set = f.cdef[(index as i64) * 4..(index as i64) * 4 + 4];
        var way = 0;
        var clear = 0;
        if (set[0] | set[2]) != 0 { way, clear = ks_av1_pixels::direction(w.mid[..], y * 8 * f.ys + x * 8, f.ys, f.depth); }
        for p in f.planes {
            let sx = if p > 0 { f.sx } else { 0 };
            let sy = if p > 0 { f.sy } else { 0 };
            var strong = set[if p > 0 { 2 } else { 0 }] << up;
            let weak = set[if p > 0 { 3 } else { 1 }];
            if p == 0 && strong != 0 {
                let n = if (clear >> 6) != 0 { smaller(floor_log(clear >> 6), 12) } else { 0 };
                strong = if clear != 0 { (strong * (4 + n) + 8) >> 4 } else { 0 };
            }
            if (strong | weak) == 0 { continue; }
            var turn = way;
            if set[if p > 0 { 2 } else { 0 }] == 0 { turn = 0; }
            else if p > 0 && sx != sy { turn = CHROMA_WAY[sx * 8 + way]; }
            let base, stride = plane_at(p);
            ks_av1_pixels::clean(w.mid[..], base - f.y, s.pix[..], base, stride, (x * 8) >> sx, (y * 8) >> sy, 8 >> sx, 8 >> sy,
                (f.cols * 4) >> sx, (f.rows * 4) >> sy, strong, weak << up, f.cdef_damping + up - (p > 0) as i64, turn, f.depth);
        }
    } }
}
fn restore_frame(s: Store&) {
    for p in f.planes {
        if f.lr[p] == 0 { continue; }
        let sx = if p > 0 { f.sx } else { 0 };
        let sy = if p > 0 { f.sy } else { 0 };
        let wide = (f.up_w + sx) >> sx;
        let high = (f.h + sy) >> sy;
        let base, stride = plane_at(p);
        var band = 0;
        while true {
            let y0 = larger(((band * 64 - 8) >> sy), 0);
            let y1 = smaller((band * 64 + 56) >> sy, high);
            if y0 >= high { break; }
            let line = smaller(((band * 64) >> sy) >> f.lr_log[p], f.lr_rows[p] - 1);
            var x = 0;
            while x < wide {
                let unit = smaller(x >> f.lr_log[p], f.lr_cols[p] - 1);
                let info = w.lr[f.lr_at[p] + (line * f.lr_cols[p] + unit) * 8..];
                let n = smaller(wide - x, smaller(64, 1 << f.lr_log[p]));
                if info[0] != 0 {
                    ks_av1_pixels::take_stripe(w.side[..], base - f.y, w.mid[..], base - f.y, stride, x, y0, n, y1 - y0,
                        (band * 64 - 8) >> sy, ((band * 64 + 56) >> sy) - 1, wide, high);
                    if info[0] == 1 { ks_av1_pixels::wiener(s.pix[..], base + y0 * stride + x, stride, n, y1 - y0, info, f.depth); }
                    else { ks_av1_pixels::guided(s.pix[..], base + y0 * stride + x, stride, n, y1 - y0, info, f.depth); }
                }
                x += n;
            }
            band += 1;
        }
    }
}
fn copy_picture(s: Store&, to: u8[>..]&) {
    let _ys, cs = strides(f.up_w, f.sx);
    let size = (if f.planes > 1 { f.v - f.y + cs * ((((f.h + f.sy) >> f.sy) + 127) & -128) } else { f.ys * ((f.h + 127) & -128) }) * 2;
    to.resize(size + 16, 0);
    let from = s.pix[f.y * 2..f.y * 2 + size];
    var i = 0;
    while i < size { ks_vp8::store64(to[..], i, binary::u64le(from, i)); i += 8; }
}
fn widen_frame(p: u8[:], base: i64) {
    for i in f.planes {
        let sx = if i > 0 { f.sx } else { 0 };
        let sy = if i > 0 { f.sy } else { 0 };
        let at, stride = plane_at(i);
        ks_av1_pixels::widen(p, at - base, stride, (f.h + sy) >> sy, (f.cols * 4) >> sx, (f.w + sx) >> sx, (f.up_w + sx) >> sx, f.depth);
    }
}
fn filter_frame(s: Store&) {
    for p in f.planes { for lying in 2 { deblock_plane(s, p, lying); } }
    if f.cdef_on || f.lr_on { copy_picture(s, w.mid); }
    if f.cdef_on { clean_frame(s); }
    if f.w != f.up_w {
        widen_frame(s.pix[..], 0);
        if f.lr_on { widen_frame(w.mid[..], f.y); }
    }
    if f.lr_on {
        copy_picture(s, w.side);
        restore_frame(s);
    }
}

// Gives a picture away: as planes with all their bits (MODE 3), as RGBA for
// films (1), or as 4:2:0 with 8 bits.
fn show(v: Session&, s: Store&, shown: i64, a: i64[:], out: u8[:]) -> i64 {
    let p = &v.pool[shown];
    if a[MODE] == 1 && (a[STAMP] < a[WANTED] || a[WIDTH] != p.w || a[HEIGHT] != p.h) {
        a[KEY] = a[STAMP];
        if a[STAMP] >= a[WANTED] { a[WIDTH] = p.w; a[HEIGHT] = p.h; }
        return 1;
    }
    let g = &p.grain;
    if g.on && (g.points[0] | g.points[1] | g.points[2] | g.from_luma as i64) != 0 {
        sprinkle(p, s);
        return give(p, w.show[..], p.at, a, out);
    }
    return give(p, s.pix[..], 0, a, out);
}
// Copies a picture to w.show, with its film grain.
fn sprinkle(p: Picture&, s: Store&) {
    let y, u, vv, ys, cs = planes(p);
    let g = &p.grain;
    w.show.resize((vv - y + cs * (p.h + 128)) * 2, 0);
    for i in if p.mono { 1 } else { 3 } {
        let from = match i { 0 => y, 1 => u, _ => vv };
        let stride = if i == 0 { ys } else { cs };
        let sx = if i > 0 { p.sx } else { 0 };
        let sy = if i > 0 { p.sy } else { 0 };
        let pw = (p.w + sx) >> sx;
        let ph = (p.h + sy) >> sy;
        if g.points[i] > 0 || (i > 0 && g.from_luma) {
            ks_av1_pixels::make_grains(g, i, sx, sy, p.depth);
            ks_av1_pixels::make_strengths(g, i, p.depth);
            ks_av1_pixels::add_grain(g, s.pix[..], from, stride, y, ys, p.w, pw, ph, w.show[..], from - y, i, sx, sy, p.matrix == 0, p.depth);
        } else {
            for r in ph { w.show[(from - y + r * stride) * 2..(from - y + r * stride + pw) * 2].copy_from(s.pix[(from + r * stride) * 2..(from + r * stride + pw) * 2]); }
        }
    }
}
// `base` is where the planes in `pic` start from.
fn give(p: Picture&, pic: const u8[:], base: i64, a: i64[:], out: u8[:]) -> i64 {
    let y0, u0, v0, ys, cs = planes(p);
    let pw = p.w;
    let ph = p.h;
    let names = p.matrix == 0 && !p.mono && p.sx == 0 && p.sy == 0;
    let up = (p.depth - 8) as! u64;
    if a[MODE] == 3 {
        if a[WIDTH] != 0 && (a[WIDTH] != pw || a[HEIGHT] != ph) { return 0; }
        a[WIDTH] = pw;
        a[HEIGHT] = ph;
    }
    if names && (a[MODE] == 1 || (a[MODE] == 3 && a[10] != 0)) {
        // The planes are green, blue and red. Films want red first, images blue.
        if out.len < pw * ph * 4 { return if a[MODE] == 1 { 1 } else { 0 }; }
        a[KEY] = if a[MODE] == 1 { a[STAMP] } else { 0 };
        let first = (if a[MODE] == 1 { v0 } else { u0 }) - base;
        let last = (if a[MODE] == 1 { u0 } else { v0 }) - base;
        for y in ph {
            let o = out[y * pw * 4..y * pw * 4 + pw * 4];
            for x in pw {
                o[x * 4] = (ks_av1_pixels::get(pic, first + y * cs + x) >> up) as! u8;
                o[x * 4 + 1] = (ks_av1_pixels::get(pic, y0 - base + y * ys + x) >> up) as! u8;
                o[x * 4 + 2] = (ks_av1_pixels::get(pic, last + y * cs + x) >> up) as! u8;
                o[x * 4 + 3] = 255;
            }
        }
        return pw * ph * 4;
    }
    let cw = (pw + p.sx) >> p.sx;
    let ch = (ph + p.sy) >> p.sy;
    if a[MODE] == 3 {
        let unit = if up > 0 { 2 } else { 1 };
        let size = (pw * ph + 2 * cw * ch) * unit;
        if out.len < size { return 0; }
        var n = 0;
        for i in 3 {
            let from = (match i { 0 => y0, 1 => u0, _ => v0 }) - base;
            let stride = if i == 0 { ys } else { cs };
            let wide = (if i == 0 { pw } else { cw }) * unit;
            for r in if i == 0 { ph } else { ch } {
                let o = out[n..n + wide];
                if i > 0 && p.mono { if unit == 1 { for x in wide { o[x] = 128; } } else { for x in cw { ks_av1_pixels::put(o, x, 128 << up); } } }
                else if unit == 2 { o.copy_from(pic[(from + r * stride) * 2..(from + r * stride) * 2 + wide]); }
                else { ks_av1_pixels::narrow(pic, from + r * stride, 0, o); }
                n += wide;
            }
        }
        a[KEY] = p.depth | (p.sx << 4) | (p.sy << 5) | ((p.full as i64) << 6) | (p.primaries << 8) | (p.transfer << 16) | (p.matrix << 24);
        return size;
    }
    // 8 bits and a quarter of the colours are enough for the screen.
    let ts = (pw + 7) & -8;
    let hw = (pw + 1) >> 1;
    let hh = (ph + 1) >> 1;
    w.thin.resize(ts * (ph + 2 * hh), 0);
    for r in ph { ks_av1_pixels::narrow(pic, y0 - base + r * ys, up, w.thin[r * ts..r * ts + pw]); }
    for i in 2 {
        let from = (if i == 0 { u0 } else { v0 }) - base;
        for r in hh {
            let o = w.thin[(ph + i * hh + r) * ts..(ph + i * hh + r) * ts + hw];
            if p.mono { o.fill(128); }
            else if p.sx != 0 && p.sy != 0 { ks_av1_pixels::narrow(pic, from + r * cs, up, o); }
            else {
                // The mean of two or four.
                let r0 = from + (if p.sy != 0 { r } else { r * 2 }) * cs;
                let r1 = if p.sy == 0 && r * 2 + 1 < ch { r0 + cs } else { r0 };
                for x in hw {
                    let x0 = if p.sx != 0 { x } else { x * 2 };
                    let x1 = if p.sx == 0 && x0 + 1 < cw { x0 + 1 } else { x0 };
                    let sum = ks_av1_pixels::get(pic, r0 + x0) + ks_av1_pixels::get(pic, r0 + x1) + ks_av1_pixels::get(pic, r1 + x0) + ks_av1_pixels::get(pic, r1 + x1);
                    o[x] = ((sum + 2) >> (up + 2)) as! u8;
                }
            }
        }
    }
    let told = p.primaries != 2 && p.transfer != 2 && p.matrix != 2;
    // Without a whole description, Chromium takes AV1 for BT.601 of limited range.
    let kind = if told { (p.matrix == 1 || p.matrix == 9) as i64 + (if p.full { 2 } else { 0 }) } else { 0 };
    ks_vp8::colours(kind);
    a[KEY] = 0;
    return ks_vp8::pack(a, out, w.thin[..], pw, ph, 0, ph * ts, (ph + hh) * ts, ts, ts);
}
