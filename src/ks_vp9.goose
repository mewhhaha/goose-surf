// VP9 profile 0 (8 bits, 4:2:0). The rules follow libvpx 1.12.0, including
// where it differs from the written specification. Copyright (c) 2010, The
// WebM Project authors, BSD 3-clause: see codecs/licenses/libvpx-BSD.
//
// Pictures are offsets into one store per session, so a reference is a number
// and nothing moves. Pixels are worked on eight at a time in 64-bit words.
namespace ks_vp9;
import std;
import binary;
import ks_vp8;
import ks_vp9_tables;

const ID: i64 = 1;
const WIDTH: i64 = 2;
const HEIGHT: i64 = 3;
const KEY: i64 = 7;
const STAMP: i64 = 8;
const MODE: i64 = 11;

const MAX_SIDE: i64 = 2048;
const POOL: i64 = 10;

const M8: u64 = 0x00FF00FF00FF00FF;

// Block sizes, in the order of the bitstream: 4x4, 4x8, 8x4, 8x8, 8x16, 16x8,
// 16x16, 16x32, 32x16, 32x32, 32x64, 64x32, 64x64. BW and BH count 8 pixels.
const BW: u8[13] = [1,1,1,1,1,2,2,2,4,4,4,8,8];
const BH: u8[13] = [1,1,1,1,2,1,2,4,2,4,8,4,8];
const MAX_TX: u8[13] = [0,0,0,1,1,1,2,2,2,3,3,3,3];
const MAX_TX_UV: u8[13] = [0,0,0,0,0,0,1,1,1,2,2,2,3];
const SIZE_GROUP: u8[13] = [0,0,0,1,1,1,2,2,2,3,3,3,3];
const PART_ABOVE: u8[13] = [15,15,14,14,14,12,12,12,8,8,8,0,0];
const PART_LEFT: u8[13] = [15,14,15,14,12,14,12,8,12,8,0,8,0];
const SUB_INDEX: u8[8] = [1,2,1,3,3,2,3,3];
const MODE_COUNT: u8[16] = [9,9,9,9,9,9,9,9,9,9,0,0,3,1,0,0];
const MODE_CONTEXT: u8[19] = [2,3,4,1,3,0,0,0,0,5,5,0,5,0,0,0,0,0,6];
const TX_TYPE: u8[10] = [0,1,2,0,3,1,2,2,1,3];
const NEAREST: i64 = 10;
const NEARMV: i64 = 11;
const ZEROMV: i64 = 12;
const NEWMV: i64 = 13;

const INTRA_TREE: i8[18] = [0,2,-9,4,-1,6,8,12,-2,10,-4,-5,-3,14,-8,16,-6,-7];
const INTER_TREE: i8[6] = [-2,2,0,4,-1,-3];
const PART_TREE: i8[6] = [0,2,-1,4,-2,-3];
const FILTER_TREE: i8[4] = [0,2,-1,-2];
const JOINT_TREE: i8[6] = [0,2,-1,4,-2,-3];
const CLASS_TREE: i8[20] = [0,2,-1,4,6,8,-2,-3,10,12,-4,-5,-6,14,16,18,-7,-8,-9,-10];
const FP_TREE: i8[6] = [0,2,-1,4,-2,-3];
const TX_TREE: i8[6] = [0,2,-1,4,-2,-3];
const SEG_TREE: i8[14] = [2,4,6,8,10,12,0,-1,-2,-3,-4,-5,-6,-7];
const MERGE: u8[21] = [0,6,12,19,25,32,38,44,51,57,64,70,76,83,89,96,102,108,115,121,128];
const CAT6: u8[14] = [254,254,254,252,249,243,230,196,177,153,140,133,130,129];

// Counts of what a frame used, to adapt the probabilities after it.
const C_COEF: i64 = 0;
const C_EOB: i64 = 2304;
const C_BIN: i64 = 2880;
const C_INTER: i64 = 6960;
const C_FILTER: i64 = 6988;
const C_YMODE: i64 = 7000;
const C_UVMODE: i64 = 7040;
const C_PART: i64 = 7140;
const C_TX: i64 = 7204;
const C_JOINT: i64 = 7228;
const C_CLASS: i64 = 7232;
const C_FP0: i64 = 7254;
const C_FP: i64 = 7270;
const C_SIZE: i64 = 7278;

struct Bits { at: i64 = 0, end: i64 = 0, value: u64 = 0, range: i64 = 255, n: i64 = 0 }

struct Picture { at: i64 = 0, room: i64 = 0, w: i64 = 0, h: i64 = 0, colour: i64 = 0 }

struct Session {
    id: i64 = 0, used: i64 = 0, w: i64 = 0, h: i64 = 0,
    refs: i64[8] = [-1; 8],
    pool: Picture[10] = [Picture {}; 10],
    contexts: u8[8156] = [0; 8156],
    seg_features: i64[8] = [0; 8],
    seg_data: i64[32] = [0; 32],
    seg_absolute: bool = false,
    ref_delta: i64[4] = [0; 4],
    mode_delta: i64[2] = [0; 2],
    colour: i64 = 0,
    // About the frame before.
    last_w: i64 = 0, last_h: i64 = 0,
    last_shown: bool = false, last_key: bool = false, last_intra: bool = false,
    modes_turn: i64 = 0, seg_turn: i64 = 0,
    ready: bool = false
}
root struct Store {
    pix: u8[>..] = [],
    // What each 8x8 block decided, for this frame and the one before.
    info: u64[>..] = [],
    mv: u64[>..] = [],
    seg: u8[>..] = [],
}

struct Ref {
    y: i64 = 0, u: i64 = 0, v: i64 = 0, ys: i64 = 0,
    w: i64 = 0, h: i64 = 0,
    scaled: bool = false, valid: bool = false,
    sx: i64 = 0, sy: i64 = 0
}
struct Frame {
    w: i64 = 0, h: i64 = 0, rows: i64 = 0, cols: i64 = 0, sbs: i64 = 0,
    key: bool = false, intra: bool = false, resilient: bool = false, show: bool = false,
    refresh: i64 = 0, filter: i64 = 0, hp: bool = false,
    tx_mode: i64 = 0, lossless: bool = false,
    pairs: i64 = 0, fixed: i64 = 0, var0: i64 = 0, var1: i64 = 0,
    bias: i64[4] = [0; 4],
    seg_features: i64[8] = [0; 8], seg_refs: i64[8] = [0; 8],
    seg_on: bool = false, seg_map: bool = false, seg_time: bool = false,
    seg_tree: u8[8] = [255; 8], seg_pred: u8[3] = [255; 3],
    quant: i64[32] = [0; 32],
    level: i64 = 0, sharp: i64 = 0, levels: u8[64] = [0; 64],
    cur: i64 = 0, prev: i64 = 0, use_prev: bool = false,
    seg_cur: i64 = 0, seg_prev: i64 = 0,
    y0: i64 = 0, u0: i64 = 0, v0: i64 = 0, ys: i64 = 0,
    refs: Ref[4] = [Ref {}; 4],
    tile0: i64 = 0, tile1: i64 = 0,
    log_cols: i64 = 0, log_rows: i64 = 0,
    bad: bool = false
}
// The block being decoded.
struct Block {
    row: i64 = 0, col: i64 = 0, size: i64 = 0, bw: i64 = 0, bh: i64 = 0,
    at: i64 = 0, up: bool = false, left: bool = false,
    a: u64 = 0, l: u64 = 0,
    tx: i64 = 0, skip: bool = false, seg: i64 = 0, seg_pred: i64 = 0,
    ref0: i64 = 0, ref1: i64 = 0, filter: i64 = 0, mode: i64 = 0, uv: i64 = 0,
    sub: i64[4] = [0; 4],
    mv: u64[4] = [0; 4],
    lo_x: i64 = 0, hi_x: i64 = 0, lo_y: i64 = 0, hi_y: i64 = 0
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
var k: Block = Block {};
var probs: u8[2048] = [0; 2048];
var counts: u32[7278] = [0; 7278];
var tiles: Bits[8] = [Bits {}; 8];
// Scans with what each step needs: position, its two neighbours, its band.
var scans: u64[2032] = [0; 2032];
var scans_ready: bool = false;
var cache: u8[1024] = [0; 1024];
var coef: u64[512] = [0; 512];
var half: u64[512] = [0; 512];
var full: u64[512] = [0; 512];
var above_nz: u64[96] = [0; 96];
var left_nz: u64[3] = [0; 3];
var above_part: u8[264] = [0; 264];
var left_part: u8[8] = [0; 8];
var subs: u64[>..] = [];
var lfl: u8[>..] = [];
var masks: u64[>..] = [];
var edge: u8[96] = [0; 96];
var side: u8[40] = [0; 40];
var line: u8[128] = [0; 128];
var line2: u8[128] = [0; 128];
var mid: u8[9728] = [0; 9728];
var rim: u8[25856] = [0; 25856];

inline fn smaller(a: i64, b: i64) -> i64 { return if a < b { a } else { b }; }
inline fn limit(v: i64, lo: i64, hi: i64) -> i64 {
    return if v < lo { lo } else if v > hi { hi } else { v };
}

fn codec(args: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    if args.len != 12 || args[0] != -2 { return 0; }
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
    if data.len > 0 && data.len <= 16777216 {
        let shown = frames(v, s, data);
        if shown == -1 {
            a[KEY] = 0;
            if a[MODE] != 1 { a[WIDTH] = 0; }
            return 1;
        }
        if shown >= 0 {
            let p = v.pool[shown];
            let ys = stride(p.w);
            let y, u, w = planes(p);
            ks_vp8::colours(p.colour);
            let n = ks_vp8::pack(a, out, s.pix[..], p.w, p.h, y, u, w, ys, ys >> 1);
            if n > 0 { return n; }
        }
    }
    reset(v, s);
    return 0;
}

fn reset(v: Session&, s: Store&) {
    v = Session {};
    s.pix.clear();
    s.info.clear();
    s.mv.clear();
    s.seg.clear();
}

// A packet can hold several frames, with an index of their sizes at its end.
// Returns the picture to show, -1 for none, -2 for a damaged packet.
fn frames(v: Session&, s: Store&, data: const u8[:]) -> i64 {
    var shown = -1;
    let last = data[data.len - 1];
    if (last & 0xE0) == 0xC0 {
        let n: i64 = (last & 7) + 1;
        let size: i64 = ((last >> 3) & 3) + 1;
        let index = 2 + n * size;
        // Whole frames never end in such a byte.
        if data.len < index || data[data.len - index] != last { return -2; }
        var at = 0;
        var p = data.len - index + 1;
        for _ in n {
            var len = 0;
            for i in size { len |= (data[p + i] as i64) << (8 * i); }
            p += size;
            if len > data.len - index - at { return -2; }
            if len == 0 { continue; }
            let r = frame(v, s, data[at..at + len]);
            if r == -2 { return -2; }
            if r >= 0 { shown = r; }
            at += len;
        }
        return shown;
    }
    return frame(v, s, data);
}

// Pictures.

fn stride(w: i64) -> i64 {
    // One superblock more than the picture, so that eight pixels can be read
    // at any place, and rows of wide pictures don't share cache lines.
    return ((w + 63) & -64) + 64;
}
fn planes(p: Picture) -> i64, i64, i64 {
    let ys = stride(p.w);
    let h = (p.h + 63) & -64;
    let y = p.at + 64;
    let u = y + ys * h;
    return y, u, u + (ys >> 1) * (h >> 1);
}
fn take_picture(v: Session&, s: Store&, w: i64, h: i64) -> i64 {
    var free = 0;
    for i in POOL {
        var used = false;
        for r in 8 { if v.refs[r] == i { used = true; } }
        if !used { free = i; break; }
    }
    let p = &v.pool[free];
    let need = stride(w) * ((h + 63) & -64) * 3 / 2 + 128;
    if p.room < need {
        p.at = s.pix.len;
        p.room = if p.room == 0 { need } else { need + need / 2 };
        s.pix.resize(p.at + p.room, 0);
    }
    p.w = w;
    p.h = h;
    return free;
}

// The uncompressed header.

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
    let r = take(d, h, n);
    return if flag(d, h) { -r } else { r };
}

fn frame(v: Session&, s: Store&, d: const u8[:]) -> i64 {
    init_scans();
    var h = Head {};
    f.bad = false;
    if take(d, h, 2) != 2 { return -2; }
    // Profile 0 only: others have more bits or colour pixels.
    if take(d, h, 2) != 0 { return -2; }
    if flag(d, h) {
        let r = v.refs[take(d, h, 3)];
        if f.bad || r < 0 { return -2; }
        v.last_w = v.w;
        v.last_h = v.h;
        return r;
    }
    let was_key = v.last_key;
    let was_intra = v.last_intra;
    f.key = !flag(d, h);
    f.show = flag(d, h);
    f.resilient = flag(d, h);
    var intra_only = false;
    var clear = 0;
    var w = 0;
    var hh = 0;
    var picked: i64[3] = [0; 3];
    var bias: i64[4] = [0; 4];
    f.filter = 0;
    f.hp = false;
    if !f.key {
        if !f.show { intra_only = flag(d, h); }
        if !f.resilient { clear = take(d, h, 2); }
        v.last_intra = intra_only;
    }
    f.intra = f.key || intra_only;
    if f.intra {
        if take(d, h, 24) != 0x498342 { return -2; }
        if f.key {
            let space = take(d, h, 3);
            // RGB needs profile 1.
            if space == 7 { return -2; }
            v.colour = (if space == 2 { 1 } else { 0 }) + 2 * take(d, h, 1);
            f.refresh = 255;
        } else {
            v.colour = 0;
            f.refresh = take(d, h, 8);
        }
        w = take(d, h, 16) + 1;
        hh = take(d, h, 16) + 1;
    } else {
        if !v.ready { return -2; }
        f.refresh = take(d, h, 8);
        for i in 3 {
            picked[i] = v.refs[take(d, h, 3)];
            if picked[i] < 0 { return -2; }
            bias[i + 1] = take(d, h, 1);
        }
        var found = false;
        for i in 3 {
            if !found && flag(d, h) {
                w = v.pool[picked[i]].w;
                hh = v.pool[picked[i]].h;
                found = true;
            }
        }
        if !found {
            w = take(d, h, 16) + 1;
            hh = take(d, h, 16) + 1;
        }
    }
    if f.bad || w > MAX_SIDE || hh > MAX_SIDE { return -2; }
    // The size it is meant to be shown at. Containers say that better.
    if flag(d, h) { let _size = take(d, h, 32); }
    if !f.intra {
        var any = false;
        for i in 3 {
            let p = v.pool[picked[i]];
            let ok = 2 * w >= p.w && 2 * hh >= p.h && w <= 16 * p.w && hh <= 16 * p.h;
            any = any || ok;
            let y, u, vv = planes(p);
            let sx = (p.w << 14) / w;
            let sy = (p.h << 14) / hh;
            f.refs[i + 1] = Ref {
                y: y, u: u, v: vv, ys: stride(p.w), w: p.w, h: p.h,
                scaled: sx != 16384 || sy != 16384, valid: ok, sx: sx, sy: sy
            };
        }
        if !any { return -2; }
        f.hp = flag(d, h);
        f.filter = if flag(d, h) { 4 } else {
            match take(d, h, 2) { 0 => 1, 1 => 0, 2 => 2, _ => 3 }
        };
    }
    var refresh_context = false;
    var parallel = true;
    if !f.resilient {
        refresh_context = flag(d, h);
        parallel = flag(d, h);
    }
    var context = take(d, h, 2);

    f.w = w;
    f.h = hh;
    f.rows = (hh + 7) >> 3;
    f.cols = (w + 7) >> 3;
    f.sbs = (f.cols + 7) >> 3;
    let units = f.rows * f.cols;
    if s.info.len < units * 2 {
        s.info.resize(units * 2, 0);
        s.mv.resize(units * 2, 0);
        s.seg.resize(units * 2, 0);
        v.seg_turn = 0;
    }
    if v.w != w || v.h != hh { s.seg[..].fill(0); }
    v.w = w;
    v.h = hh;

    if f.intra || f.resilient {
        v.seg_features = [0; 8];
        v.seg_data = [0; 32];
        v.seg_absolute = false;
        s.seg[..].fill(0);
        v.ref_delta = [1, 0, -1, -1];
        v.mode_delta = [0; 2];
        if f.key || f.resilient || clear == 3 {
            for i in 4 { v.contexts[i * P_SIZE..(i + 1) * P_SIZE].copy_from(DEFAULT_PROBS[..]); }
        } else if clear == 2 {
            v.contexts[context * P_SIZE..(context + 1) * P_SIZE].copy_from(DEFAULT_PROBS[..]);
        }
        // As in libvpx, this also undoes what this header just said of the
        // direction in time of its references.
        bias = [0; 4];
        context = 0;
        v.ready = true;
    }
    f.bias = bias;

    f.level = take(d, h, 6);
    f.sharp = take(d, h, 3);
    let deltas = flag(d, h);
    if deltas && flag(d, h) {
        for i in 4 { if flag(d, h) { v.ref_delta[i] = signed(d, h, 6); } }
        for i in 2 { if flag(d, h) { v.mode_delta[i] = signed(d, h, 6); } }
    }
    let base = take(d, h, 8);
    let ydc = if flag(d, h) { signed(d, h, 4) } else { 0 };
    let uvdc = if flag(d, h) { signed(d, h, 4) } else { 0 };
    let uvac = if flag(d, h) { signed(d, h, 4) } else { 0 };
    f.lossless = base == 0 && ydc == 0 && uvdc == 0 && uvac == 0;
    segments(v, d, h);
    f.seg_features = v.seg_features;
    for i in 8 {
        f.seg_refs[i] = v.seg_data[i * 4 + 2];
        var q = base;
        var level = f.level;
        if f.seg_on && (v.seg_features[i] & 1) != 0 {
            q = if v.seg_absolute { v.seg_data[i * 4] } else { limit(base + v.seg_data[i * 4], 0, 255) };
            q = limit(q, 0, 255);
        }
        if f.seg_on && (v.seg_features[i] & 2) != 0 {
            let e = v.seg_data[i * 4 + 1];
            level = limit(if v.seg_absolute { e } else { level + e }, 0, 63);
        }
        f.quant[i * 4] = DC_QUANT[limit(q + ydc, 0, 255)];
        f.quant[i * 4 + 1] = AC_QUANT[q];
        f.quant[i * 4 + 2] = DC_QUANT[limit(q + uvdc, 0, 255)];
        f.quant[i * 4 + 3] = AC_QUANT[limit(q + uvac, 0, 255)];
        for r in 4 {
            for m in 2 {
                var e = level;
                if deltas {
                    e += v.ref_delta[r] << (f.level >> 5);
                    if r > 0 { e += v.mode_delta[m] << (f.level >> 5); }
                }
                f.levels[i * 8 + r * 2 + m] = limit(e, 0, 63) as! u8;
            }
        }
    }
    var least = 0;
    while (64 << least) < f.sbs { least += 1; }
    var most = 1;
    while (f.sbs >> most) >= 4 { most += 1; }
    most -= 1;
    f.log_cols = least;
    while f.log_cols < most && flag(d, h) { f.log_cols += 1; }
    f.log_rows = take(d, h, 1);
    if f.log_rows != 0 { f.log_rows += take(d, h, 1); }
    let size = take(d, h, 16);
    let start = (h.at + 7) >> 3;
    if f.bad || size == 0 || start + size > d.len { return -2; }

    // Vectors of the frame before help only if nothing else changed.
    f.use_prev = !f.resilient && w == v.last_w && hh == v.last_h && !was_intra
        && v.last_shown && !was_key;
    f.prev = v.modes_turn * units;
    f.cur = (1 - v.modes_turn) * units;
    f.seg_prev = v.seg_turn * units;
    f.seg_cur = (1 - v.seg_turn) * units;

    let base_probs = context * P_SIZE;
    probs[..P_SIZE].copy_from(v.contexts[base_probs..base_probs + P_SIZE]);
    var b = Bits {};
    if !open_bits(d, b, start, start + size) { return -2; }
    compressed(d, b);
    if overrun(b) { return -2; }

    let pic = take_picture(v, s, w, hh);
    v.pool[pic].colour = v.colour;
    let y0, u0, v0 = planes(v.pool[pic]);
    f.y0 = y0;
    f.u0 = u0;
    f.v0 = v0;
    f.ys = stride(w);
    if !parallel { counts[..].fill(0); }
    if !tiles_of(s, d, start + size) { return -2; }
    if !parallel { adapt(v, base_probs, was_key); }
    if refresh_context { v.contexts[base_probs..base_probs + P_SIZE].copy_from(probs[..P_SIZE]); }

    v.last_key = f.key;
    v.last_w = w;
    v.last_h = hh;
    v.last_shown = f.show;
    v.modes_turn = 1 - v.modes_turn;
    if f.seg_on { v.seg_turn = 1 - v.seg_turn; }
    for i in 8 { if ((f.refresh >> i) & 1) != 0 { v.refs[i] = pic; } }
    return if f.show { pic } else { -1 };
}

fn segments(v: Session&, d: const u8[:], h: Head&) {
    f.seg_map = false;
    f.seg_time = false;
    f.seg_on = flag(d, h);
    if !f.seg_on { return; }
    f.seg_map = flag(d, h);
    if f.seg_map {
        for i in 7 { f.seg_tree[i] = (if flag(d, h) { take(d, h, 8) } else { 255 }) as! u8; }
        f.seg_time = flag(d, h);
        for i in 3 {
            f.seg_pred[i] = (if f.seg_time && flag(d, h) { take(d, h, 8) } else { 255 }) as! u8;
        }
    }
    if !flag(d, h) { return; }
    v.seg_absolute = flag(d, h);
    for i in 8 {
        v.seg_features[i] = 0;
        for j in 4 {
            var e = 0;
            if flag(d, h) {
                v.seg_features[i] |= 1 << j;
                e = match j {
                    0 => take(d, h, 8),
                    1 => take(d, h, 6),
                    2 => take(d, h, 2),
                    _ => 0,
                };
                if j < 2 && flag(d, h) { e = -e; }
            }
            v.seg_data[i * 4 + j] = e;
        }
    }
}

// The arithmetic decoder. `value` holds the next `n` bits at its top.

inline fn more(d: const u8[:], at: i64, end: i64, value: u64, n: i64) -> i64, u64, i64 {
    if at + 8 <= end {
        let c = (63 - n) >> 3;
        return at + c, value | (binary::u64be(d, at) >> (n as! u64)), n + c * 8;
    }
    return more_slow(d, at, end, value, n);
}
fn more_slow(d: const u8[:], at: i64, end: i64, value: u64, n: i64) -> i64, u64, i64 {
    var p = at;
    var v = value;
    var m = n;
    while m <= 56 {
        if p < end { v |= (d[p] as u64) << ((56 - m) as! u64); }
        p += 1;
        m += 8;
    }
    return p, v, m;
}
// Needs eight bits, takes at most seven.
inline fn step(value: u64, range: i64, n: i64, p: i64) -> i64, u64, i64, i64 {
    let split = 1 + (((range - 1) * p) >> 8);
    let big = (split as! u64) << 56;
    let on = (value >= big) as i64;
    let m = 0 - on;
    let r = split + ((range - 2 * split) & m);
    let sh = (clz(r as! u64) as! i64) - 56;
    return on, (value - (big & (m as! u64))) << (sh as! u64), r << sh, n - sh;
}
fn bit(d: const u8[:], b: Bits&, p: i64) -> i64 {
    if b.n < 8 {
        let at, value, n = more(d, b.at, b.end, b.value, b.n);
        b.at = at;
        b.value = value;
        b.n = n;
    }
    let on, value, range, n = step(b.value, b.range, b.n, p);
    b.value = value;
    b.range = range;
    b.n = n;
    return on;
}
fn number(d: const u8[:], b: Bits&, n: i64) -> i64 {
    var r = 0;
    for _ in n { r = r * 2 + bit(d, b, 128); }
    return r;
}
fn open_bits(d: const u8[:], b: Bits&, at: i64, end: i64) -> bool {
    b = Bits { at: at, end: end };
    return bit(d, b, 128) == 0;
}
// Did it use bits that aren't there? The last eight are always spare.
fn overrun(b: Bits&) -> bool { return b.end * 8 - (b.at * 8 - b.n) < 8; }

fn tree(d: const u8[:], b: Bits&, t: const i8[:], p: const u8[:]) -> i64 {
    var i: i64 = 0;
    while true {
        i = t[i + bit(d, b, p[i >> 1])];
        if i <= 0 { return -i; }
    }
    return 0;
}

// The compressed header: changes to the probabilities.

fn update(d: const u8[:], b: Bits&, at: i64) {
    if bit(d, b, 252) == 0 { return; }
    var e = 0;
    if bit(d, b, 128) == 0 { e = number(d, b, 4); }
    else if bit(d, b, 128) == 0 { e = number(d, b, 4) + 16; }
    else if bit(d, b, 128) == 0 { e = number(d, b, 5) + 32; }
    else {
        e = number(d, b, 7);
        if e >= 65 { e = e * 2 - 65 + bit(d, b, 128); }
        e += 64;
    }
    let r: i64 = REMAP[smaller(e, 253)];
    let m: i64 = (probs[at] as i64) - 1;
    probs[at] = (if m * 2 <= 255 { 1 + recentre(r, m) } else { 255 - recentre(r, 254 - m) }) as! u8;
}
fn recentre(v: i64, m: i64) -> i64 {
    if v > 2 * m { return v; }
    return if (v & 1) != 0 { m - ((v + 1) >> 1) } else { m + (v >> 1) };
}
fn updates(d: const u8[:], b: Bits&, at: i64, n: i64) { for i in n { update(d, b, at + i); } }
fn mv_updates(d: const u8[:], b: Bits&, at: i64, n: i64) {
    for i in n {
        if bit(d, b, 252) != 0 { probs[at + i] = (number(d, b, 7) * 2 + 1) as! u8; }
    }
}

fn compressed(d: const u8[:], b: Bits&) {
    f.tx_mode = 0;
    if !f.lossless {
        f.tx_mode = number(d, b, 2);
        if f.tx_mode == 3 { f.tx_mode += bit(d, b, 128); }
    }
    if f.tx_mode == 4 {
        updates(d, b, P_TX8, 2);
        updates(d, b, P_TX16, 4);
        updates(d, b, P_TX32, 6);
    }
    for t in smaller(f.tx_mode, 3) + 1 {
        if bit(d, b, 128) == 0 { continue; }
        for g in 24 {
            updates(d, b, t * 432 + g * 18, if g % 6 == 0 { 9 } else { 18 });
        }
    }
    updates(d, b, P_SKIP, 3);
    f.pairs = 0;
    if f.intra { return; }
    updates(d, b, P_INTER_MODE, 21);
    if f.filter == 4 { updates(d, b, P_FILTER, 8); }
    updates(d, b, P_IS_INTER, 4);
    if f.bias[2] != f.bias[1] || f.bias[3] != f.bias[1] {
        if bit(d, b, 128) != 0 { f.pairs = 1 + bit(d, b, 128); }
    }
    if f.bias[1] == f.bias[2] { f.fixed = 3; f.var0 = 1; f.var1 = 2; }
    else if f.bias[1] == f.bias[3] { f.fixed = 2; f.var0 = 1; f.var1 = 3; }
    else { f.fixed = 1; f.var0 = 2; f.var1 = 3; }
    if f.pairs == 2 { updates(d, b, P_COMP, 5); }
    if f.pairs != 1 { updates(d, b, P_SINGLE, 10); }
    if f.pairs != 0 { updates(d, b, P_COMP_REF, 5); }
    updates(d, b, P_YMODE, 36);
    updates(d, b, P_PART, 48);
    mv_updates(d, b, P_JOINT, 3);
    for i in 2 { mv_updates(d, b, P_MV + i * 33, 22); }
    for i in 2 { mv_updates(d, b, P_MV + i * 33 + 22, 9); }
    if f.hp { for i in 2 { mv_updates(d, b, P_MV + i * 33 + 31, 2); } }
}

// Adapting the probabilities to what the frame used.

fn share(a: i64, all: i64) -> i64 {
    return limit((a * 256 + (all >> 1)) / all, 1, 255);
}
fn merge(v: Session&, base: i64, p: i64, a: i64, b: i64) {
    let pre: i64 = v.contexts[base + p];
    let all = a + b;
    if all == 0 { probs[p] = pre as! u8; return; }
    let w: i64 = MERGE[smaller(all, 20)];
    probs[p] = ((pre * (256 - w) + share(a, all) * w + 128) >> 8) as! u8;
}
fn merge2(v: Session&, base: i64, p: i64) {
    merge(v, base, p, counts[C_BIN + p * 2], counts[C_BIN + p * 2 + 1]);
}
recursive fn merge_tree(v: Session&, base: i64, t: const i8[:], i: i64, p: i64, c: i64) -> i64 {
    let x: i64 = t[i];
    let y: i64 = t[i + 1];
    let a: i64 = if x <= 0 { counts[c - x] } else { merge_tree(v, base, t, x, p, c) };
    let b: i64 = if y <= 0 { counts[c - y] } else { merge_tree(v, base, t, y, p, c) };
    merge(v, base, p + (i >> 1), a, b);
    return a + b;
}

fn adapt(v: Session&, base: i64, was_key: bool) {
    let factor = if !f.intra && was_key { 128 } else { 112 };
    for g in 576 {
        if g % 36 >= 3 && g % 36 < 6 { continue; }
        let c = C_COEF + g * 4;
        let zero: i64 = counts[c];
        let one: i64 = counts[c + 1];
        let two: i64 = counts[c + 2];
        let end: i64 = counts[c + 3];
        coef_merge(v, base, g * 3, end, counts[C_EOB + g] - end, factor);
        coef_merge(v, base, g * 3 + 1, zero, one + two, factor);
        coef_merge(v, base, g * 3 + 2, one, two, factor);
    }
    if f.intra { return; }
    for i in 4 { merge2(v, base, P_IS_INTER + i); }
    for i in 5 { merge2(v, base, P_COMP + i); }
    for i in 5 { merge2(v, base, P_COMP_REF + i); }
    for i in 10 { merge2(v, base, P_SINGLE + i); }
    for i in 3 { merge2(v, base, P_SKIP + i); }
    for i in 7 { let _n = merge_tree(v, base, INTER_TREE[..], 0, P_INTER_MODE + i * 3, C_INTER + i * 4); }
    for i in 4 { let _n = merge_tree(v, base, INTRA_TREE[..], 0, P_YMODE + i * 9, C_YMODE + i * 10); }
    for i in 10 { let _n = merge_tree(v, base, INTRA_TREE[..], 0, P_UVMODE + i * 9, C_UVMODE + i * 10); }
    for i in 16 { let _n = merge_tree(v, base, PART_TREE[..], 0, P_PART + i * 3, C_PART + i * 4); }
    if f.filter == 4 {
        for i in 4 { let _n = merge_tree(v, base, FILTER_TREE[..], 0, P_FILTER + i * 2, C_FILTER + i * 3); }
    }
    if f.tx_mode == 4 {
        for i in 2 {
            // Counted as [largest size][context][size].
            merge(v, base, P_TX8 + i, counts[C_TX + i * 4], counts[C_TX + i * 4 + 1]);
            let c = C_TX + 8 + i * 4;
            let c1: i64 = counts[c + 1];
            let c2: i64 = counts[c + 2];
            merge(v, base, P_TX16 + i * 2, counts[c], c1 + c2);
            merge(v, base, P_TX16 + i * 2 + 1, c1, c2);
            let _n = merge_tree(v, base, TX_TREE[..], 0, P_TX32 + i * 3, C_TX + 16 + i * 4);
        }
    }
    let _j = merge_tree(v, base, JOINT_TREE[..], 0, P_JOINT, C_JOINT);
    for i in 2 {
        let p = P_MV + i * 33;
        merge2(v, base, p);
        let _c = merge_tree(v, base, CLASS_TREE[..], 0, p + 1, C_CLASS + i * 11);
        for j in 11 { merge2(v, base, p + 11 + j); }
        for j in 2 { let _n = merge_tree(v, base, FP_TREE[..], 0, p + 22 + j * 3, C_FP0 + i * 8 + j * 4); }
        let _f = merge_tree(v, base, FP_TREE[..], 0, p + 28, C_FP + i * 4);
        if f.hp {
            merge2(v, base, p + 31);
            merge2(v, base, p + 32);
        }
    }
}
fn coef_merge(v: Session&, base: i64, p: i64, a: i64, b: i64, factor: i64) {
    let pre: i64 = v.contexts[base + p];
    let all = a + b;
    if all == 0 { probs[p] = pre as! u8; return; }
    let w = factor * smaller(all, 24) / 24;
    probs[p] = ((pre * (256 - w) + share(a, all) * w + 128) >> 8) as! u8;
}

// Tiles, superblocks and partitions.

fn tile_edge(i: i64, units: i64, log: i64) -> i64 {
    return smaller(((i * ((units + 7) >> 3)) >> log) << 3, units);
}

fn tiles_of(s: Store&, d: const u8[:], from: i64) -> bool {
    let units = f.rows * f.cols;
    let across = 1 << f.log_cols;
    let down = 1 << f.log_rows;
    let sb_rows = (f.rows + 7) >> 3;
    if subs.len < units * 4 { subs.resize(units * 4, 0); }
    if lfl.len < units { lfl.resize(units, 0); }
    let marks = sb_rows * f.sbs * 18;
    if masks.len < marks { masks.resize(marks, 0); }
    if f.level != 0 {
        set_limits();
        lfl[..units].fill(0);
        masks[..marks].fill(0);
    }
    above_nz[..].fill(0);
    above_part[..].fill(0);
    var at = from;
    for tr in down {
        for tc in across {
            var end = d.len;
            if tr != down - 1 || tc != across - 1 {
                if at + 4 > d.len { return false; }
                let n: i64 = binary::u32be(d, at);
                at += 4;
                if n > d.len - at { return false; }
                end = at + n;
            }
            if at >= end || !open_bits(d, tiles[tc], at, end) { return false; }
            at = end;
        }
        let r1 = tile_edge(tr + 1, f.rows, f.log_rows);
        var row = tile_edge(tr, f.rows, f.log_rows);
        while row < r1 {
            for tc in across {
                f.tile0 = tile_edge(tc, f.cols, f.log_cols);
                f.tile1 = tile_edge(tc + 1, f.cols, f.log_cols);
                left_nz = [0; 3];
                left_part = [0; 8];
                var col = f.tile0;
                while col < f.tile1 {
                    partition(s, d, tiles[tc], row, col, 3);
                    col += 8;
                }
                if f.bad || overrun(tiles[tc]) { return false; }
            }
            // One row behind, because prediction reads unfiltered pixels.
            if f.level != 0 && row > 0 { deblock_row(s.pix[..], row - 8); }
            row += 8;
        }
    }
    if f.level != 0 { deblock_row(s.pix[..], (sb_rows - 1) * 8); }
    return true;
}

recursive fn partition(s: Store&, d: const u8[:], b: Bits&, row: i64, col: i64, log: i64) {
    if row >= f.rows || col >= f.cols { return; }
    let n = 1 << log;
    let hbs = n >> 1;
    let has_rows = row + hbs < f.rows;
    let has_cols = col + hbs < f.cols;
    let up = (above_part[col] >> log) & 1;
    let left = (left_part[row & 7] >> log) & 1;
    let ctx: i64 = left * 2 + up + log * 4;
    let p = probs[P_PART + ctx * 3..];
    assert(p.len >= 3);
    let q: const u8[:] = if f.intra { KEY_PART[ctx * 3..ctx * 3 + 3] } else { p };
    var kind = 3;
    if has_rows && has_cols { kind = tree(d, b, PART_TREE[..], q); }
    else if has_cols { kind = if bit(d, b, q[1]) != 0 { 3 } else { 1 }; }
    else if has_rows { kind = if bit(d, b, q[2]) != 0 { 3 } else { 2 }; }
    counts[C_PART + ctx * 4 + kind] += 1;
    let whole = log * 3 + 3;
    var size = whole;
    if log == 0 {
        size = if kind == 3 { 0 } else { 3 - kind };
        leaf(s, d, b, row, col, size);
    } else if kind == 0 {
        leaf(s, d, b, row, col, size);
    } else if kind == 1 {
        size = whole - 1;
        leaf(s, d, b, row, col, size);
        if has_rows { leaf(s, d, b, row + hbs, col, size); }
    } else if kind == 2 {
        size = whole - 2;
        leaf(s, d, b, row, col, size);
        if has_cols { leaf(s, d, b, row, col + hbs, size); }
    } else {
        partition(s, d, b, row, col, log - 1);
        partition(s, d, b, row, col + hbs, log - 1);
        partition(s, d, b, row + hbs, col, log - 1);
        partition(s, d, b, row + hbs, col + hbs, log - 1);
        return;
    }
    let y = row & 7;
    above_part[col..col + n].fill(PART_ABOVE[size]);
    left_part[y..y + n].fill(PART_LEFT[size]);
}

// One word says what a block decided:
// size 0..3, transform 4..5, skip 6, segment id predicted 7, first reference
// 8..9 (0 is intra), second 10..11 (0 is none), filter 12..13 (3 for intra),
// mode 16..19, intra modes of the four quarters 32..47 (0 for inter).
inline fn i_size(x: u64) -> i64 { return (x & 15) as! i64; }
inline fn i_tx(x: u64) -> i64 { return ((x >> 4) & 3) as! i64; }
inline fn i_skip(x: u64) -> i64 { return ((x >> 6) & 1) as! i64; }
inline fn i_ref0(x: u64) -> i64 { return ((x >> 8) & 3) as! i64; }
inline fn i_ref1(x: u64) -> i64 { return ((x >> 10) & 3) as! i64; }
inline fn i_filter(x: u64) -> i64 { return ((x >> 12) & 3) as! i64; }
inline fn i_mode(x: u64) -> i64 { return ((x >> 16) & 15) as! i64; }

fn leaf(s: Store&, d: const u8[:], b: Bits&, row: i64, col: i64, size: i64) {
    k.row = row;
    k.col = col;
    k.size = size;
    k.bw = BW[size];
    k.bh = BH[size];
    k.at = row * f.cols + col;
    k.up = row > 0;
    k.left = col > f.tile0;
    k.a = if k.up { s.info[f.cur + k.at - f.cols] } else { 0 };
    k.l = if k.left { s.info[f.cur + k.at - 1] } else { 0 };
    let xm = smaller(k.bw, f.cols - col);
    let ym = smaller(k.bh, f.rows - row);
    k.sub = [0; 4];
    k.ref0 = 0;
    k.ref1 = 0;
    k.filter = 3;
    k.seg_pred = 0;
    if f.intra { intra_frame_modes(s, d, b, xm, ym); }
    else { inter_frame_modes(s, d, b, xm, ym); }

    let sb = col >> 3;
    let x8 = col & 7;
    let y8 = row & 7;
    if k.skip {
        let aw = (((1 << (k.bw * 2)) - 1) << (x8 * 2)) as! u64;
        let lw = (((1 << (k.bh * 2)) - 1) << (y8 * 2)) as! u64;
        let ac = (((1 << k.bw) - 1) << x8) as! u64;
        let lc = (((1 << k.bh) - 1) << y8) as! u64;
        above_nz[sb * 3] &= ~aw;
        left_nz[0] &= ~lw;
        for p in 1..3 {
            above_nz[sb * 3 + p] &= ~ac;
            left_nz[p] &= ~lc;
        }
    }
    let uv_tx = smaller(k.tx, MAX_TX_UV[size]);
    if k.ref0 == 0 {
        intra_plane(s, d, b, 0, k.tx);
        intra_plane(s, d, b, 1, uv_tx);
        intra_plane(s, d, b, 2, uv_tx);
    } else {
        predict(s, k.ref0, 0, false);
        if k.ref1 != 0 { predict(s, k.ref1, 32, true); }
        if !k.skip {
            var some = inter_plane(s, d, b, 0, k.tx);
            some += inter_plane(s, d, b, 1, uv_tx);
            some += inter_plane(s, d, b, 2, uv_tx);
            if some == 0 && size >= 3 { k.skip = true; }
        }
    }

    var x = (size | (k.tx << 4) | ((k.skip as i64) << 6) | (k.seg_pred << 7) | (k.ref0 << 8)
        | (k.ref1 << 10) | (k.filter << 12) | (k.mode << 16)) as! u64;
    if k.ref0 == 0 {
        x |= ((k.sub[0] | (k.sub[1] << 4) | (k.sub[2] << 8) | (k.sub[3] << 12)) as! u64) << 32;
    }
    var at = f.cur + k.at;
    let m = k.mv[3];
    for _ in ym {
        s.info[at..at + xm].fill(x);
        if !f.intra { s.mv[at..at + xm].fill(m); }
        at += f.cols;
    }
    if size < 3 && k.ref0 != 0 { for i in 4 { subs[k.at * 4 + i] = k.mv[i]; } }
    if f.level != 0 { mark_edges(xm, ym, uv_tx); }
}

// Modes.

fn read_segment(d: const u8[:], b: Bits&) -> i64 { return tree(d, b, SEG_TREE[..], f.seg_tree[..]); }

fn keep_segment(s: Store&, xm: i64, ym: i64, id: i64) {
    var at = f.seg_cur + k.at;
    for _ in ym {
        s.seg[at..at + xm].fill(id as! u8);
        at += f.cols;
    }
}
fn copy_segment(s: Store&, xm: i64, ym: i64) {
    var at = k.at;
    for _ in ym {
        for i in xm { s.seg[f.seg_cur + at + i] = s.seg[f.seg_prev + at + i]; }
        at += f.cols;
    }
}
inline fn feature(i: i64, bitmask: i64) -> bool { return f.seg_on && (f.seg_features[i] & bitmask) != 0; }

fn read_skip(d: const u8[:], b: Bits&) {
    if feature(k.seg, 8) { k.skip = true; return; }
    let ctx = i_skip(k.a) + i_skip(k.l);
    let r = bit(d, b, probs[P_SKIP + ctx]);
    counts[C_BIN + (P_SKIP + ctx) * 2 + r] += 1;
    k.skip = r != 0;
}
fn read_tx(d: const u8[:], b: Bits&, choose: bool) {
    let most: i64 = MAX_TX[k.size];
    if !choose || f.tx_mode != 4 || k.size < 3 {
        k.tx = smaller(most, f.tx_mode);
        if f.tx_mode == 4 { k.tx = most; }
        return;
    }
    var a = if k.up && i_skip(k.a) == 0 { i_tx(k.a) } else { most };
    var l = if k.left && i_skip(k.l) == 0 { i_tx(k.l) } else { most };
    if !k.left { l = a; }
    if !k.up { a = l; }
    let ctx = (a + l > most) as i64;
    let p = match most { 1 => P_TX8 + ctx, 2 => P_TX16 + ctx * 2, _ => P_TX32 + ctx * 3 };
    var tx = bit(d, b, probs[p]);
    if tx != 0 && most > 1 {
        tx += bit(d, b, probs[p + 1]);
        if tx == 2 && most > 2 { tx += bit(d, b, probs[p + 2]); }
    }
    counts[C_TX + (most - 1) * 8 + ctx * 4 + tx] += 1;
    k.tx = tx;
}

fn quarter(x: u64, i: i64) -> i64 { return ((x >> ((32 + i * 4) as! u64)) & 15) as! i64; }
fn key_mode(d: const u8[:], b: Bits&, i: i64) -> i64 {
    let a = if i >= 2 { k.sub[i - 2] } else { quarter(k.a, i + 2) };
    let l = if (i & 1) != 0 { k.sub[i - 1] } else { quarter(k.l, i + 1) };
    let at = (a * 10 + l) * 9;
    return tree(d, b, INTRA_TREE[..], KEY_YMODE[at..at + 9]);
}
fn intra_frame_modes(s: Store&, d: const u8[:], b: Bits&, xm: i64, ym: i64) {
    k.seg = 0;
    if f.seg_on {
        if f.seg_map {
            k.seg = read_segment(d, b);
            keep_segment(s, xm, ym, k.seg);
        } else { copy_segment(s, xm, ym); }
    }
    read_skip(d, b);
    read_tx(d, b, true);
    four_modes(d, b, -1);
    k.uv = tree(d, b, INTRA_TREE[..], KEY_UVMODE[k.mode * 9..k.mode * 9 + 9]);
}
// By the count for the block's size, or as key frames do for -1.
fn one_mode(d: const u8[:], b: Bits&, group: i64, i: i64) -> i64 {
    return if group < 0 { key_mode(d, b, i) } else { inter_intra_mode(d, b, group) };
}
fn four_modes(d: const u8[:], b: Bits&, group: i64) {
    k.sub[0] = one_mode(d, b, group, 0);
    match k.size {
        0 => { for i in 1..4 { k.sub[i] = one_mode(d, b, group, i); } },
        1 => { k.sub[2] = k.sub[0]; k.sub[1] = one_mode(d, b, group, 1); k.sub[3] = k.sub[1]; },
        2 => { k.sub[1] = k.sub[0]; k.sub[2] = one_mode(d, b, group, 2); k.sub[3] = k.sub[2]; },
        _ => { k.sub = [k.sub[0]; 4]; },
    }
    k.mode = k.sub[3];
}
fn inter_intra_mode(d: const u8[:], b: Bits&, group: i64) -> i64 {
    let r = tree(d, b, INTRA_TREE[..], probs[P_YMODE + group * 9..P_YMODE + group * 9 + 9]);
    counts[C_YMODE + group * 10 + r] += 1;
    return r;
}

fn inter_frame_modes(s: Store&, d: const u8[:], b: Bits&, xm: i64, ym: i64) {
    k.seg = 0;
    if f.seg_on {
        var old = 7;
        var at = f.seg_prev + k.at;
        for _ in ym {
            for i in xm { old = smaller(old, s.seg[at + i]); }
            at += f.cols;
        }
        if !f.seg_map {
            copy_segment(s, xm, ym);
            k.seg = old;
        } else {
            if f.seg_time {
                let ctx = (((k.a >> 7) & 1) + ((k.l >> 7) & 1)) as! i64;
                k.seg_pred = bit(d, b, f.seg_pred[ctx]);
            }
            k.seg = if k.seg_pred != 0 { old } else { read_segment(d, b) };
            keep_segment(s, xm, ym, k.seg);
        }
    }
    read_skip(d, b);
    var inter = true;
    if feature(k.seg, 4) { inter = f.seg_refs[k.seg] != 0; }
    else {
        let ai = k.up && i_ref0(k.a) == 0;
        let li = k.left && i_ref0(k.l) == 0;
        var ctx = 0;
        if k.up && k.left { ctx = if ai && li { 3 } else { (ai || li) as i64 }; }
        else if ai || li { ctx = 2; }
        let r = bit(d, b, probs[P_IS_INTER + ctx]);
        counts[C_BIN + (P_IS_INTER + ctx) * 2 + r] += 1;
        inter = r != 0;
    }
    read_tx(d, b, !k.skip || !inter);
    if inter { inter_modes(s, d, b); return; }
    let group: i64 = if k.size < 3 { 0 } else { SIZE_GROUP[k.size] };
    four_modes(d, b, group);
    let p = P_UVMODE + k.mode * 9;
    k.uv = tree(d, b, INTRA_TREE[..], probs[p..p + 9]);
    counts[C_UVMODE + k.mode * 10 + k.uv] += 1;
    k.mv = [0; 4];
}

fn count2(p: i64, r: i64) { counts[C_BIN + p * 2 + r] += 1; }

fn read_refs(d: const u8[:], b: Bits&) {
    if feature(k.seg, 4) { k.ref0 = f.seg_refs[k.seg]; return; }
    var two = f.pairs;
    if two == 2 {
        let p = P_COMP + pair_context();
        two = bit(d, b, probs[p]);
        count2(p, two);
    }
    if two != 0 {
        let p = P_COMP_REF + pair_ref_context();
        let r = bit(d, b, probs[p]);
        count2(p, r);
        let other = if r != 0 { f.var1 } else { f.var0 };
        if f.bias[f.fixed] == 0 { k.ref0 = f.fixed; k.ref1 = other; }
        else { k.ref0 = other; k.ref1 = f.fixed; }
        return;
    }
    let p = P_SINGLE + first_ref_context() * 2;
    let r = bit(d, b, probs[p]);
    count2(p, r);
    if r == 0 { k.ref0 = 1; return; }
    let q = P_SINGLE + second_ref_context() * 2 + 1;
    let r2 = bit(d, b, probs[q]);
    count2(q, r2);
    k.ref0 = 2 + r2;
}
fn pair_context() -> i64 {
    let a0 = i_ref0(k.a); let a1 = i_ref1(k.a);
    let l0 = i_ref0(k.l); let l1 = i_ref1(k.l);
    if k.up && k.left {
        if a1 == 0 && l1 == 0 { return ((a0 == f.fixed) != (l0 == f.fixed)) as i64; }
        if a1 == 0 { return 2 + ((a0 == f.fixed || a0 == 0) as i64); }
        if l1 == 0 { return 2 + ((l0 == f.fixed || l0 == 0) as i64); }
        return 4;
    }
    if !k.up && !k.left { return 1; }
    let e0 = if k.up { a0 } else { l0 };
    let e1 = if k.up { a1 } else { l1 };
    return if e1 == 0 { (e0 == f.fixed) as i64 } else { 3 };
}
fn pair_ref_context() -> i64 {
    let fix_second = f.bias[f.fixed] != 0;
    let a0 = i_ref0(k.a); let a1 = i_ref1(k.a);
    let l0 = i_ref0(k.l); let l1 = i_ref1(k.l);
    // The reference that varies: the only one, or the one that isn't fixed.
    let av = if a1 == 0 || fix_second { a0 } else { a1 };
    let lv = if l1 == 0 || fix_second { l0 } else { l1 };
    if k.up && k.left {
        if a0 == 0 && l0 == 0 { return 2; }
        if a0 == 0 || l0 == 0 {
            let e = if a0 == 0 { lv } else { av };
            return 1 + 2 * ((e != f.var1) as i64);
        }
        if av == lv && av == f.var1 { return 0; }
        if a1 == 0 && l1 == 0 {
            if (av == f.fixed && lv == f.var0) || (lv == f.fixed && av == f.var0) { return 4; }
            return if av == lv { 3 } else { 1 };
        }
        if a1 == 0 || l1 == 0 {
            let both = if l1 == 0 { av } else { lv };
            let one = if a1 == 0 { av } else { lv };
            if both == f.var1 && one != f.var1 { return 1; }
            if one == f.var1 && both != f.var1 { return 2; }
            return 4;
        }
        return if av == lv { 4 } else { 2 };
    }
    if !k.up && !k.left { return 2; }
    let e0 = if k.up { a0 } else { l0 };
    let e1 = if k.up { a1 } else { l1 };
    let ev = if k.up { av } else { lv };
    if e0 == 0 { return 2; }
    return (if e1 != 0 { 4 } else { 3 }) * ((ev != f.var1) as i64);
}
fn first_ref_context() -> i64 {
    let a0 = i_ref0(k.a); let a1 = i_ref1(k.a);
    let l0 = i_ref0(k.l); let l1 = i_ref1(k.l);
    if k.up && k.left && a0 != 0 && l0 != 0 {
        let any = a0 == 1 || a1 == 1;
        let lny = l0 == 1 || l1 == 1;
        if a1 != 0 && l1 != 0 { return 1 + ((any || lny) as i64); }
        if a1 != 0 || l1 != 0 {
            let one = if a1 == 0 { a0 } else { l0 };
            let two = if a1 != 0 { any } else { lny };
            return (if one == 1 { 3 } else { 0 }) + (two as i64);
        }
        return 2 * ((a0 == 1) as i64) + 2 * ((l0 == 1) as i64);
    }
    // At most one of them is there and not intra.
    let e0 = if a0 != 0 { a0 } else { l0 };
    let e1 = if a0 != 0 { a1 } else { l1 };
    if e0 == 0 { return 2; }
    if e1 == 0 { return 4 * ((e0 == 1) as i64); }
    return 1 + ((e0 == 1 || e1 == 1) as i64);
}
fn second_ref_context() -> i64 {
    let a0 = i_ref0(k.a); let a1 = i_ref1(k.a);
    let l0 = i_ref0(k.l); let l1 = i_ref1(k.l);
    let ag = a0 == 2 || a1 == 2;
    let lg = l0 == 2 || l1 == 2;
    if k.up && k.left {
        if a0 == 0 && l0 == 0 { return 2; }
        if a0 == 0 || l0 == 0 {
            let e0 = if a0 != 0 { a0 } else { l0 };
            let e1 = if a0 != 0 { a1 } else { l1 };
            if e1 == 0 { return if e0 == 1 { 3 } else { 4 * ((e0 == 2) as i64) }; }
            return 1 + 2 * ((ag || lg) as i64);
        }
        if a1 != 0 && l1 != 0 {
            return if a0 == l0 && a1 == l1 { 3 * ((ag || lg) as i64) } else { 2 };
        }
        if a1 != 0 || l1 != 0 {
            let one = if a1 == 0 { a0 } else { l0 };
            let two = (if a1 != 0 { ag } else { lg }) as i64;
            return match one { 2 => 3 + two, 3 => two, _ => 1 + 2 * two };
        }
        if a0 == 1 && l0 == 1 { return 3; }
        if a0 == 1 || l0 == 1 {
            let e = if a0 == 1 { l0 } else { a0 };
            return 4 * ((e == 2) as i64);
        }
        return 2 * ((a0 == 2) as i64) + 2 * ((l0 == 2) as i64);
    }
    if !k.up && !k.left { return 2; }
    let e0 = if k.up { a0 } else { l0 };
    let e1 = if k.up { a1 } else { l1 };
    if e0 == 0 || (e0 == 1 && e1 == 0) { return 2; }
    if e1 == 0 { return 4 * ((e0 == 2) as i64); }
    return 3 * ((e0 == 2 || e1 == 2) as i64);
}

// Motion vectors are in eighths of a pixel, packed as two 16-bit halves:
// down in the low half, right in the high one.
inline fn mv_y(m: i64) -> i64 { return m << 48 >> 48; }
inline fn mv_x(m: i64) -> i64 { return m << 32 >> 48; }
inline fn mv_of(y: i64, x: i64) -> i64 { return (y & 0xFFFF) | ((x & 0xFFFF) << 16); }
inline fn mv_half(pair: u64, second: bool) -> i64 {
    return (if second { pair >> 32 } else { pair & 0xFFFFFFFF }) as! i64;
}

// The two best vectors around the block for this reference. `quarter` >= 0
// looks at the nearest quarters of smaller blocks. Without `two` the second
// one isn't searched.
fn search(s: Store&, ref: i64, two: bool, quarter: i64) -> i64, i64 {
    let t = NEAR[k.size * 16..];
    assert(t.len >= 16);
    var first = -1;
    var seen = false;
    for i in 8 {
        let r = k.row + t[i * 2];
        let c = k.col + t[i * 2 + 1];
        if r < 0 || r >= f.rows || c < f.tile0 || c >= f.tile1 { continue; }
        seen = true;
        let at = r * f.cols + c;
        let x = s.info[f.cur + at];
        let second = i_ref0(x) != ref;
        if second && i_ref1(x) != ref { continue; }
        var pair = s.mv[f.cur + at];
        if quarter >= 0 && i < 2 && i_size(x) < 3 {
            pair = subs[at * 4 + SUB_INDEX[quarter * 2 + ((t[i * 2 + 1] == 0) as i64)]];
        }
        let m = mv_half(pair, second);
        if first < 0 {
            first = m;
            if !two { return first, 0; }
        } else if m != first { return first, m; }
    }
    var x: u64 = 0;
    var pair: u64 = 0;
    if f.use_prev {
        x = s.info[f.prev + k.at];
        pair = s.mv[f.prev + k.at];
        let second = i_ref0(x) != ref;
        if !second || i_ref1(x) == ref {
            let m = mv_half(pair, second);
            if first < 0 {
                first = m;
                if !two { return first, 0; }
            } else if m != first { return first, m; }
        }
    }
    if seen {
        for i in 8 {
            let r = k.row + t[i * 2];
            let c = k.col + t[i * 2 + 1];
            if r < 0 || r >= f.rows || c < f.tile0 || c >= f.tile1 { continue; }
            let at = f.cur + r * f.cols + c;
            let m0, m1 = other_refs(s.info[at], s.mv[at], ref);
            if m0 >= 0 {
                if first < 0 {
                    first = m0;
                    if !two { return first, 0; }
                } else if m0 != first { return first, m0; }
            }
            if m1 >= 0 {
                if first < 0 {
                    first = m1;
                    if !two { return first, 0; }
                } else if m1 != first { return first, m1; }
            }
        }
    }
    if f.use_prev {
        let m0, m1 = other_refs(x, pair, ref);
        if m0 >= 0 {
            if first < 0 {
                first = m0;
                if !two { return first, 0; }
            } else if m0 != first { return first, m0; }
        }
        if m1 >= 0 {
            if first < 0 { first = m1; } else if m1 != first { return first, m1; }
        }
    }
    return (if first < 0 { 0 } else { first }), 0;
}
// Vectors to other references, turned around when those lie the other way in
// time; -1 for none.
fn other_refs(x: u64, pair: u64, ref: i64) -> i64, i64 {
    let r0 = i_ref0(x);
    if r0 == 0 { return -1, -1; }
    let r1 = i_ref1(x);
    var m0 = -1;
    var m1 = -1;
    if r0 != ref { m0 = turned(mv_half(pair, false), r0, ref); }
    if r1 != 0 && r1 != ref && (pair >> 32) != (pair & 0xFFFFFFFF) {
        m1 = turned(mv_half(pair, true), r1, ref);
    }
    return m0, m1;
}
inline fn turned(m: i64, from: i64, to: i64) -> i64 {
    if f.bias[from] == f.bias[to] { return m; }
    return mv_of(-mv_y(m), -mv_x(m));
}
fn confined(m: i64) -> i64 {
    return mv_of(limit(mv_y(m), k.lo_y, k.hi_y), limit(mv_x(m), k.lo_x, k.hi_x));
}
fn precise(y: i64, x: i64) -> bool { return f.hp && y > -64 && y < 64 && x > -64 && x < 64; }
fn coarser(m: i64) -> i64 {
    var y = mv_y(m);
    var x = mv_x(m);
    if precise(y, x) { return m; }
    if (y & 1) != 0 { y += if y > 0 { -1 } else { 1 }; }
    if (x & 1) != 0 { x += if x > 0 { -1 } else { 1 }; }
    return mv_of(y, x);
}

fn read_part(d: const u8[:], b: Bits&, i: i64, hp: bool) -> i64 {
    let at = P_MV + i * 33;
    let p = probs[at..];
    assert(p.len >= 33);
    let sign = bit(d, b, p[0]);
    let class = tree(d, b, CLASS_TREE[..], p[1..11]);
    var whole = 0;
    var base = 0;
    count2(at, sign);
    counts[C_CLASS + i * 11 + class] += 1;
    if class == 0 {
        whole = bit(d, b, p[11]);
        count2(at + 11, whole);
    } else {
        for j in class {
            let r = bit(d, b, p[12 + j]);
            count2(at + 12 + j, r);
            whole |= r << j;
        }
        base = 2 << (class + 2);
    }
    var fr = 0;
    if class == 0 {
        fr = tree(d, b, FP_TREE[..], p[22 + whole * 3..25 + whole * 3]);
        counts[C_FP0 + i * 8 + whole * 4 + fr] += 1;
    } else {
        fr = tree(d, b, FP_TREE[..], p[28..31]);
        counts[C_FP + i * 4 + fr] += 1;
    }
    let h = if class == 0 { 31 } else { 32 };
    let last = if hp { bit(d, b, p[h]) } else { 1 };
    count2(at + h, last);
    let r = base + ((whole << 3) | (fr << 1) | last) + 1;
    return if sign != 0 { -r } else { r };
}
fn read_mv(d: const u8[:], b: Bits&, near: i64) -> i64 {
    var y = mv_y(near);
    var x = mv_x(near);
    let hp = precise(y, x);
    let joint = tree(d, b, JOINT_TREE[..], probs[P_JOINT..P_JOINT + 3]);
    counts[C_JOINT + joint] += 1;
    if joint >= 2 { y += read_part(d, b, 0, hp); }
    if (joint & 1) != 0 { x += read_part(d, b, 1, hp); }
    if y <= -16384 || y >= 16384 || x <= -16384 || x >= 16384 { f.bad = true; }
    return mv_of(y, x);
}

fn read_inter_mode(d: const u8[:], b: Bits&, ctx: i64) -> i64 {
    let r = tree(d, b, INTER_TREE[..], probs[P_INTER_MODE + ctx * 3..P_INTER_MODE + ctx * 3 + 3]);
    counts[C_INTER + ctx * 4 + r] += 1;
    return NEAREST + r;
}

fn inter_modes(s: Store&, d: const u8[:], b: Bits&) {
    read_refs(d, b);
    k.lo_x = -k.col * 64 - 128;
    k.hi_x = (f.cols - k.bw - k.col) * 64 + 128;
    k.lo_y = -k.row * 64 - 128;
    k.hi_y = (f.rows - k.bh - k.row) * 64 + 128;
    let two = k.ref1 != 0;

    var around = 0;
    for i in 2 {
        let r = k.row + NEAR[k.size * 16 + i * 2];
        let c = k.col + NEAR[k.size * 16 + i * 2 + 1];
        if r < 0 || r >= f.rows || c < f.tile0 || c >= f.tile1 { continue; }
        around += MODE_COUNT[i_mode(s.info[f.cur + r * f.cols + c])];
    }
    let ctx: i64 = MODE_CONTEXT[around];
    k.mode = ZEROMV;
    if feature(k.seg, 8) {
        if k.size < 3 { f.bad = true; return; }
    } else if k.size >= 3 { k.mode = read_inter_mode(d, b, ctx); }

    k.filter = f.filter;
    if f.filter == 4 {
        let a = if k.up { i_filter(k.a) } else { 3 };
        let l = if k.left { i_filter(k.l) } else { 3 };
        let fc = if l == a { l } else if l == 3 { a } else if a == 3 { l } else { 3 };
        k.filter = tree(d, b, FILTER_TREE[..], probs[P_FILTER + fc * 2..P_FILTER + fc * 2 + 2]);
        counts[C_FILTER + fc * 3 + k.filter] += 1;
    }

    var m0 = 0;
    var m1 = 0;
    if k.size >= 3 {
        if k.mode != ZEROMV {
            m0 = whole_vector(s, k.ref0);
            if two { m1 = whole_vector(s, k.ref1); }
            if k.mode == NEWMV {
                m0 = read_mv(d, b, m0);
                if two { m1 = read_mv(d, b, m1); }
            }
        }
        k.mv = [(m0 | (m1 << 32)) as! u64; 4];
        return;
    }
    var best0 = 0;
    var best1 = 0;
    var have_best = false;
    let across = if k.size == 2 { 2 } else { 1 };
    let down = if k.size == 1 { 2 } else { 1 };
    var j = 0;
    while j < 4 {
        k.mode = read_inter_mode(d, b, ctx);
        m0 = 0;
        m1 = 0;
        if k.mode == NEAREST || k.mode == NEARMV {
            m0 = quarter_vector(s, j, k.ref0, false);
            if two { m1 = quarter_vector(s, j, k.ref1, true); }
        } else if k.mode == NEWMV {
            if !have_best {
                have_best = true;
                let c0, _c1 = search(s, k.ref0, false, -1);
                best0 = coarser(confined(c0));
                if two {
                    let c2, _c3 = search(s, k.ref1, false, -1);
                    best1 = coarser(confined(c2));
                }
            }
            m0 = read_mv(d, b, best0);
            if two { m1 = read_mv(d, b, best1); }
        }
        let pair = (m0 | (m1 << 32)) as! u64;
        k.mv[j] = pair;
        if across == 2 { k.mv[j + 1] = pair; }
        if down == 2 { k.mv[j + 2] = pair; }
        j += across;
        if down == 2 && j == 2 { break; }
    }
}
fn whole_vector(s: Store&, ref: i64) -> i64 {
    let near = k.mode == NEARMV;
    let m0, m1 = search(s, ref, near, -1);
    return coarser(confined(if near { m1 } else { m0 }));
}
fn quarter_vector(s: Store&, j: i64, ref: i64, second: bool) -> i64 {
    let near = k.mode == NEARMV;
    if j == 0 {
        let m0, m1 = search(s, ref, near, 0);
        return confined(if near { m1 } else { m0 });
    }
    let q0 = mv_half(k.mv[0], second);
    if j < 3 {
        if !near { return q0; }
        let m0, m1 = search(s, ref, true, j);
        let c0 = confined(m0);
        if c0 != q0 { return c0; }
        let c1 = confined(m1);
        return if c1 != q0 { c1 } else { 0 };
    }
    let q1 = mv_half(k.mv[1], second);
    let q2 = mv_half(k.mv[2], second);
    if !near { return q2; }
    if q2 != q1 { return q1; }
    if q2 != q0 { return q0; }
    let m0, m1 = search(s, ref, true, 3);
    let c0 = confined(m0);
    if c0 != q2 { return c0; }
    let c1 = confined(m1);
    return if c1 != q2 { c1 } else { 0 };
}

// Coefficients.

fn init_scans() {
    if scans_ready { return; }
    scans_ready = true;
    var at = 0;
    for tx in 4 {
        let n = 4 << tx;
        for kind in 3 {
            if tx == 3 && kind > 0 { break; }
            for i in n * n {
                let p: i64 = SCANS[at + i];
                let up = p >= n;
                let left = p % n != 0;
                var a = 0;
                var b = 0;
                if up && left && kind == 0 { a = p - n; b = p - 1; }
                else if up && (!left || kind == 2) { a = p - n; b = a; }
                else if left { a = p - 1; b = a; }
                let band = if tx == 0 { BAND4[i] } else if i < 21 { BAND8[i] } else { 5 };
                scans[at + i] = (p | (a << 16) | (b << 32) | ((band as i64) * 18 << 48)) as! u64;
            }
            at += n * n;
        }
    }
}
const BAND4: u8[16] = [0,1,1,2,2,2,3,3,3,3,4,4,4,5,5,5];
const BAND8: u8[21] = [0,1,1,2,2,2,3,3,3,3,4,4,4,4,4,4,4,4,4,4,4];
const SCAN_AT: i64[12] = [0,16,32, 48,112,176, 240,496,752, 1008,1008,1008];

// Reads the coefficients of one transform into `coef`. Returns how many the
// scan reached, and all positions ORed, which bounds the used columns and rows.
fn tokens(d: const u8[:], b: Bits&, group: i64, ctx0: i64, tx: i64, scan_at: i64,
          dc: i64, ac: i64) -> i64, i64 {
    let most = 16 << (tx * 2);
    let scan = scans[scan_at..scan_at + most];
    let pr = probs[group * 3..group * 3 + 108];
    assert(pr.len == 108);
    let used = counts[C_COEF + group * 4..C_COEF + group * 4 + 144];
    assert(used.len == 144);
    let ends = counts[C_EOB + group..C_EOB + group + 36];
    assert(ends.len == 36);
    let shift = (tx == 3) as i64;
    var at = b.at;
    let end = b.end;
    var value = b.value;
    var range = b.range;
    var n = b.n;
    var on: i64 = 0;
    var c = 0;
    var ors: i64 = 0;
    var dq = dc;
    var e = scan[0];
    var ctx = ctx0;
    while c < most {
        if n < 36 { at, value, n = more(d, at, end, value, n); }
        var p = ((e >> 48) as! i64) + ctx * 3;
        var g = (((e >> 48) as! i64) * 21846 >> 16) + ctx;
        ends[g] += 1;
        on, value, range, n = step(value, range, n, pr[p]);
        if on == 0 { used[g * 4 + 3] += 1; break; }
        var full = false;
        while true {
            on, value, range, n = step(value, range, n, pr[p + 1]);
            if on != 0 { break; }
            used[g * 4] += 1;
            cache[(e & 1023) as! i64] = 0;
            dq = ac;
            c += 1;
            if c >= most { full = true; break; }
            e = scan[c];
            ctx = (1 + (cache[((e >> 16) & 1023) as! i64] as i64) + cache[((e >> 32) & 1023) as! i64]) >> 1;
            p = ((e >> 48) as! i64) + ctx * 3;
            g = (((e >> 48) as! i64) * 21846 >> 16) + ctx;
            if n < 29 { at, value, n = more(d, at, end, value, n); }
        }
        if full { break; }
        let pos = (e & 1023) as! i64;
        var v = 1;
        let q: i64 = pr[p + 2];
        on, value, range, n = step(value, range, n, q);
        if on == 0 {
            used[g * 4 + 1] += 1;
            cache[pos] = 1;
        } else {
            used[g * 4 + 2] += 1;
            if n < 43 { at, value, n = more(d, at, end, value, n); }
            let t = PARETO[(q - 1) * 8..];
            assert(t.len >= 8);
            on, value, range, n = step(value, range, n, t[0]);
            if on == 0 {
                on, value, range, n = step(value, range, n, t[1]);
                if on == 0 {
                    cache[pos] = 2;
                    v = 2;
                } else {
                    cache[pos] = 3;
                    on, value, range, n = step(value, range, n, t[2]);
                    v = 3 + on;
                }
            } else {
                on, value, range, n = step(value, range, n, t[3]);
                if on == 0 {
                    cache[pos] = 4;
                    on, value, range, n = step(value, range, n, t[4]);
                    if on == 0 {
                        on, value, range, n = step(value, range, n, 159);
                        v = 5 + on;
                    } else {
                        on, value, range, n = step(value, range, n, 165);
                        v = 7 + 2 * on;
                        if n < 15 { at, value, n = more(d, at, end, value, n); }
                        on, value, range, n = step(value, range, n, 145);
                        v += on;
                    }
                } else {
                    cache[pos] = 5;
                    on, value, range, n = step(value, range, n, t[5]);
                    let high = on;
                    on, value, range, n = step(value, range, n, if high != 0 { t[7] } else { t[6] });
                    at, value, n = more(d, at, end, value, n);
                    let cat = high * 2 + on;
                    v = 0;
                    if cat == 3 {
                        for i in 14 {
                            if n < 8 { at, value, n = more(d, at, end, value, n); }
                            on, value, range, n = step(value, range, n, CAT6[i]);
                            v = v * 2 + on;
                        }
                        v += 67;
                    } else {
                        let first = cat * 5;
                        for i in 3 + cat {
                            on, value, range, n = step(value, range, n, CATS[first + i]);
                            v = v * 2 + on;
                        }
                        v += 3 + (8 << cat);
                    }
                }
                if n < 15 { at, value, n = more(d, at, end, value, n); }
            }
        }
        on, value, range, n = step(value, range, n, 128);
        v = (v * dq) >> shift;
        v = (v ^ (0 - on)) + on;
        coef[pos >> 1] += (v as! u64) << (((pos & 1) << 5) as! u64);
        ors |= pos;
        dq = ac;
        c += 1;
        if c >= most { break; }
        e = scan[c];
        ctx = (1 + (cache[((e >> 16) & 1023) as! i64] as i64) + cache[((e >> 32) & 1023) as! i64]) >> 1;
    }
    b.at = at;
    b.value = value;
    b.range = range;
    b.n = n;
    return c, ors;
}
const CATS: u8[15] = [173,148,140,0,0, 176,155,140,135,0, 180,157,141,134,130];

// Inverse transforms, added to the picture.

inline fn add8(px: u64, even: u64, odd: u64) -> u64 {
    return bound(even + (px & M8)) | (bound(odd + ((px >> 8) & M8)) << 8);
}
// Lanes hold a pixel plus 2048: takes that off and keeps 0 to 255.
inline fn bound(t: u64) -> u64 {
    let ge = (t + 0x7800780078007800) & 0x8000800080008000;
    let gt = (t + 0x7700770077007700) & 0x8000800080008000;
    return (t & ((ge >> 7) - (ge >> 15))) | ((gt >> 7) - (gt >> 15));
}

fn inverse(pic: u8[:], at: i64, ps: i64, tx: i64, kind: i64, eob: i64, ors: i64) {
    let n = 4 << tx;
    if f.lossless { walsh(pic, at, ps); return; }
    let shift: i64 = match tx { 0 => 4, 1 => 5, _ => 6 };
    if eob == 1 && kind == 0 {
        let dc = low(coef[0]) as! i64;
        coef[0] = 0;
        let a = (((dc * 11585 + 8192) >> 14) * 11585 + 8192) >> 14;
        flat(pic, at, ps, n, (a + ((1 << shift) >> 1)) >> shift);
        return;
    }
    let words = n >> 1;
    let col_adst = (kind & 1) != 0;
    let row_adst = (kind & 2) != 0;
    let wide = needed((ors & (n - 1)) + 1, tx == 0 || row_adst);
    let high = needed((ors >> (tx + 2)) + 1, tx == 0 || col_adst);
    pass(coef[..], half[..], tx, row_adst, wide, high);
    var r = 0;
    while r < high {
        coef[r * words..r * words + (wide >> 1)].fill(0);
        r += 1;
    }
    pass(half[..], full[..], tx, col_adst, high, n);
    // Rounding, and 2048 so that nothing is negative.
    let one = ((2048 << shift) + ((1 << shift) >> 1)) as! u64;
    let bias = one | (one << 32);
    let sh = shift as! u64;
    let keep: u64 = 0x00000FFF00000FFF;
    var p = at;
    if tx == 0 {
        for y in 4 {
            let t = (((full[y * 2] + bias) >> sh) & keep) | ((((full[y * 2 + 1] + bias) >> sh) & keep) << 16);
            let px: u64 = binary::u32le(pic, p);
            let r4 = bound(t + ((px & 0x00FF00FF) | (((px >> 8) & 0x00FF00FF) << 32)));
            ks_vp8::store32(pic, p, ((r4 & 0x00FF00FF) | ((r4 >> 24) & 0xFF00FF00)) as! u32);
            p += ps;
        }
        return;
    }
    for y in n {
        let row = full[y * words..y * words + words];
        var x = 0;
        while x < words {
            let w = row[x..];
            assert(w.len >= 4);
            let a = (((w[0] + bias) >> sh) & keep) | ((((w[1] + bias) >> sh) & keep) << 16);
            let c = (((w[2] + bias) >> sh) & keep) | ((((w[3] + bias) >> sh) & keep) << 16);
            let q = p + x * 2;
            ks_vp8::store64(pic, q, add8(binary::u64le(pic, q),
                (a & 0xFFFFFFFF) | (c << 32), (a >> 32) | (c & 0xFFFFFFFF00000000)));
            x += 4;
        }
        p += ps;
    }
}
fn needed(n: i64, four: bool) -> i64 {
    var r = if four { 4 } else { 2 };
    while r < n { r *= 2; }
    return r;
}
// Transforms rows 0 to `rows`, two at a time, of which `used` columns aren't
// zero, and turns the result by a quarter.
fn pass(src: const u64[:], dst: u64[:], tx: i64, adst: bool, used: i64, rows: i64) {
    let step = (4 << tx);
    var r = 0;
    var at = 0;
    while r < rows {
        let to = r >> 1;
        match tx {
            0 => { if adst { iadst4_4(src, dst, at, to); } else { idct4_4(src, dst, at, to); } },
            1 => {
                if adst { if used == 4 { iadst8_4(src, dst, at, to); } else { iadst8_8(src, dst, at, to); } }
                else { match used {
                    2 => { idct8_2(src, dst, at, to); },
                    4 => { idct8_4(src, dst, at, to); },
                    _ => { idct8_8(src, dst, at, to); },
                } }
            },
            2 => {
                if adst { match used {
                    4 => { iadst16_4(src, dst, at, to); },
                    8 => { iadst16_8(src, dst, at, to); },
                    _ => { iadst16_16(src, dst, at, to); },
                } }
                else { match used {
                    2 => { idct16_2(src, dst, at, to); },
                    4 => { idct16_4(src, dst, at, to); },
                    8 => { idct16_8(src, dst, at, to); },
                    _ => { idct16_16(src, dst, at, to); },
                } }
            },
            _ => { match used {
                2 => { idct32_2(src, dst, at, to); },
                4 => { idct32_4(src, dst, at, to); },
                8 => { idct32_8(src, dst, at, to); },
                16 => { idct32_16(src, dst, at, to); },
                _ => { idct32_32(src, dst, at, to); },
            } },
        }
        r += 2;
        at += step;
    }
}
// Adds one number to a square.
fn flat(pic: u8[:], at: i64, ps: i64, n: i64, by: i64) {
    let v = limit(by, -255, 255);
    let k = ((if v < 0 { -v } else { v }) as! u64) * 0x0001000100010001;
    var p = at;
    for _ in n {
        var x = 0;
        while x < n {
            let px: u64 = if n == 4 { binary::u32le(pic, p) } else { binary::u64le(pic, p + x) };
            let e = px & M8;
            let o = (px >> 8) & M8;
            var r: u64 = 0;
            if v >= 0 { r = over(e + k) | (over(o + k) << 8); }
            else { r = under(e + 0x0100010001000100 - k) | (under(o + 0x0100010001000100 - k) << 8); }
            if n == 4 { ks_vp8::store32(pic, p, r as! u32); } else { ks_vp8::store64(pic, p + x, r); }
            x += 8;
        }
        p += ps;
    }
}
inline fn over(t: u64) -> u64 {
    let c = t & 0x0100010001000100;
    return (t | (c - (c >> 8))) & M8;
}
inline fn under(t: u64) -> u64 {
    let c = t & 0x0100010001000100;
    return t & (c - (c >> 8));
}
fn walsh(pic: u8[:], at: i64, ps: i64) {
    var t: i64[16] = [0; 16];
    for i in 4 {
        let w0 = coef[i * 2];
        let w1 = coef[i * 2 + 1];
        var a = (low(w0) as! i64) >> 2;
        var c = (high(w0 - low(w0)) as! i64) >> 2;
        var e = (low(w1) as! i64) >> 2;
        var b = (high(w1 - low(w1)) as! i64) >> 2;
        a += c;
        e -= b;
        let m = (a - e) >> 1;
        b = m - b;
        c = m - c;
        t[i * 4] = a - b;
        t[i * 4 + 1] = b;
        t[i * 4 + 2] = c;
        t[i * 4 + 3] = e + c;
    }
    coef[..8].fill(0);
    for i in 4 {
        var a = t[i];
        var c = t[4 + i];
        var e = t[8 + i];
        var b = t[12 + i];
        a += c;
        e -= b;
        let m = (a - e) >> 1;
        b = m - b;
        c = m - c;
        put(pic, at + i, a - b);
        put(pic, at + ps + i, b);
        put(pic, at + ps * 2 + i, c);
        put(pic, at + ps * 3 + i, e + c);
    }
}
fn put(pic: u8[:], at: i64, v: i64) { pic[at] = limit(pic[at] + v, 0, 255) as! u8; }

// Planes of a block.

inline fn plane_at(p: i64) -> i64, i64 {
    return (match p { 0 => f.y0, 1 => f.u0, _ => f.v0 }), (if p == 0 { f.ys } else { f.ys >> 1 });
}

fn inter_plane(s: Store&, d: const u8[:], b: Bits&, p: i64, tx: i64) -> i64 {
    let ss = (p > 0) as i64;
    let units = 2 >> ss;
    let wide = smaller(k.bw, f.cols - k.col) * units;
    let high = smaller(k.bh, f.rows - k.row) * units;
    let base, ps = plane_at(p);
    let start = base + (k.row * ps + k.col) * (8 >> ss);
    let group = tx * 144 + ss * 72 + 36;
    let q = k.seg * 4 + ss * 2;
    let dc = f.quant[q];
    let ac = f.quant[q + 1];
    let n = 1 << tx;
    let one = ((1 << n) - 1) as! u64;
    let x0 = (k.col & 7) * units;
    let y0 = (k.row & 7) * units;
    let a = &above_nz[(k.col >> 3) * 3 + p];
    let l = &left_nz[p];
    let seen_a = visible((f.cols - (k.col & -8)) * units);
    let seen_l = visible((f.rows - (k.row & -8)) * units);
    let scan = SCAN_AT[tx * 3];
    var some = 0;
    var y = 0;
    while y < high {
        let lm = one << ((y0 + y) as! u64);
        var x = 0;
        while x < wide {
            let am = one << ((x0 + x) as! u64);
            let ctx = (((a & am) != 0) as i64) + (((l & lm) != 0) as i64);
            let eob, ors = tokens(d, b, group, ctx, tx, scan, dc, ac);
            if eob > 0 {
                a |= am & seen_a;
                l |= lm & seen_l;
                some += eob;
                inverse(s.pix[..], start + (y * ps + x) * 4, ps, tx, 0, eob, ors);
            } else {
                a &= ~am;
                l &= ~lm;
            }
            x += n;
        }
        y += n;
    }
    return some;
}
inline fn visible(n: i64) -> u64 { return if n >= 16 { 0xFFFF } else { ((1 << n) - 1) as! u64 }; }

fn intra_plane(s: Store&, d: const u8[:], b: Bits&, p: i64, tx: i64) {
    let ss = (p > 0) as i64;
    let units = 2 >> ss;
    let bw = k.bw * units;
    let wide = smaller(k.bw, f.cols - k.col) * units;
    let high = smaller(k.bh, f.rows - k.row) * units;
    let base, ps = plane_at(p);
    let px = k.col * (8 >> ss);
    let py = k.row * (8 >> ss);
    let start = base + py * ps + px;
    let group = tx * 144 + ss * 72;
    let q = k.seg * 4 + ss * 2;
    let dc = f.quant[q];
    let ac = f.quant[q + 1];
    let n = 1 << tx;
    let one = ((1 << n) - 1) as! u64;
    let x0 = (k.col & 7) * units;
    let y0 = (k.row & 7) * units;
    let a = &above_nz[(k.col >> 3) * 3 + p];
    let l = &left_nz[p];
    let seen_a = visible((f.cols - (k.col & -8)) * units);
    let seen_l = visible((f.rows - (k.row & -8)) * units);
    let fw = f.cols * (8 >> ss);
    let fh = f.rows * (8 >> ss);
    var y = 0;
    while y < high {
        let lm = one << ((y0 + y) as! u64);
        var x = 0;
        while x < wide {
            var mode = k.uv;
            if p == 0 { mode = if k.size < 3 { k.sub[y * 2 + x] } else { k.mode }; }
            let at = start + (y * ps + x) * 4;
            intra(s.pix[..], at, ps, n * 4, mode, y > 0 || k.up, x > 0 || k.left, x + n < bw,
                fw - px - x * 4, fh - py - y * 4);
            if !k.skip {
                let am = one << ((x0 + x) as! u64);
                let ctx = (((a & am) != 0) as i64) + (((l & lm) != 0) as i64);
                var kind: i64 = 0;
                if p == 0 && tx < 3 && !f.lossless { kind = TX_TYPE[mode]; }
                // Vertical detail comes first by rows, and the other way round.
                let scan = SCAN_AT[tx * 3 + (if kind == 3 { 0 } else { kind })];
                let eob, ors = tokens(d, b, group, ctx, tx, scan, dc, ac);
                if eob > 0 {
                    a |= am & seen_a;
                    l |= lm & seen_l;
                    inverse(s.pix[..], at, ps, tx, kind, eob, ors);
                } else {
                    a &= ~am;
                    l &= ~lm;
                }
            }
            x += n;
        }
        y += n;
    }
}

// Intra prediction from the row above (`edge`, from 16 on, with the corner at
// 15) and the column to the left (`side`).

inline fn mean2(a: u8, b: u8) -> u8 { return (((a as i64) + b + 1) >> 1) as! u8; }
inline fn mean3(a: u8, b: u8, c: u8) -> u8 { return ((a + (b as i64) * 2 + c + 2) >> 2) as! u8; }

fn intra(pic: u8[:], at: i64, ps: i64, n: i64, mode: i64, up: bool, left: bool, right: bool,
         room_x: i64, room_y: i64) {
    if up {
        let want = if n == 4 && right { 8 } else { n };
        let have = smaller(want, room_x);
        edge[16..16 + have].copy_from(pic[at - ps..at - ps + have]);
        edge[16 + have..16 + n * 2].fill(edge[15 + have]);
        edge[15] = if left { pic[at - ps - 1] } else { 129 };
    } else { edge[15..16 + n * 2].fill(127); }
    if left {
        let have = smaller(n, room_y);
        var q = at - 1;
        for i in have { side[i] = pic[q]; q += ps; }
        if have < n { side[have..n].fill(side[have - 1]); }
    } else { side[..n].fill(129); }

    match mode {
        0 => {
            var sum = 0;
            var v = 128;
            if up { for i in n { sum += edge[16 + i]; } }
            if left { for i in n { sum += side[i]; } }
            let log = (64 - (clz(n as! u64) as! i64)) - 1 + ((up && left) as i64);
            if up || left { v = (sum + (1 << log >> 1)) >> log; }
            for y in n { pic[at + y * ps..at + y * ps + n].fill(v as! u8); }
        },
        1 => { for y in n { row_of(pic, at + y * ps, n, edge[..], 16); } },
        2 => { for y in n { pic[at + y * ps..at + y * ps + n].fill(side[y]); } },
        3 => {
            for i in n * 2 - 2 { line[i] = mean3(edge[16 + i], edge[17 + i], edge[18 + i]); }
            line[n * 2 - 2] = edge[15 + n * 2];
            for y in n { row_of(pic, at + y * ps, n, line[..], y); }
        },
        4 => {
            join_edges(n);
            for i in n * 2 - 1 { line[i] = mean3(line2[i], line2[i + 1], line2[i + 2]); }
            for y in n { row_of(pic, at + y * ps, n, line[..], n - 1 - y); }
        },
        5 => {
            // Even rows are means of two, odd rows of three, each half a pixel
            // further; what comes in from the left are means of three.
            join_edges(n);
            let h = n >> 1;
            for i in n {
                line[h + i] = mean2(edge[15 + i], edge[16 + i]);
                line[64 + h + i] = mean3(line2[n - 1 + i], line2[n + i], line2[n + 1 + i]);
            }
            for j in 1..h {
                // Rows 2j and 2j + 1.
                line[h - j] = mean3(line2[n - 2 * j + 2], line2[n - 2 * j + 1], line2[n - 2 * j]);
                line[64 + h - j] = mean3(line2[n - 2 * j + 1], line2[n - 2 * j], line2[n - 2 * j - 1]);
            }
            for j in h {
                row_of(pic, at + 2 * j * ps, n, line[..], h - j);
                row_of(pic, at + (2 * j + 1) * ps, n, line[..], 64 + h - j);
            }
        },
        6 => {
            join_edges(n);
            for i in n {
                line[i * 2] = mean2(line2[i], line2[i + 1]);
                line[i * 2 + 1] = mean3(line2[i], line2[i + 1], line2[i + 2]);
            }
            for i in n - 2 { line[n * 2 + i] = mean3(line2[n + i], line2[n + 1 + i], line2[n + 2 + i]); }
            for y in n { row_of(pic, at + y * ps, n, line[..], (n - 1 - y) * 2); }
        },
        7 => {
            for i in n - 1 {
                line[i * 2] = mean2(side[i], side[i + 1]);
                line[i * 2 + 1] = mean3(side[i], side[i + 1], side[if i + 2 < n { i + 2 } else { n - 1 }]);
            }
            line[n * 2 - 2..n * 3].fill(side[n - 1]);
            for y in n { row_of(pic, at + y * ps, n, line[..], y * 2); }
        },
        8 => {
            let h = n >> 1;
            for i in n + h {
                line[i] = mean2(edge[16 + i], edge[17 + i]);
                line2[i] = mean3(edge[16 + i], edge[17 + i], edge[18 + i]);
            }
            for j in h {
                row_of(pic, at + 2 * j * ps, n, line[..], j);
                row_of(pic, at + (2 * j + 1) * ps, n, line2[..], j);
            }
        },
        _ => {
            for y in n {
                let q = at + y * ps;
                let by = ((side[y] as i64) - edge[15] + 256) as! u64 * 0x0001000100010001;
                if n == 4 {
                    let t = ks_vp8::swar_clip256(ks_vp8::unpack4(binary::u32le(edge[..], 16)) + by);
                    let e = t | (t >> 8);
                    ks_vp8::store32(pic, q, ((e & 0xFFFF) | ((e >> 16) & 0xFFFF0000)) as! u32);
                } else {
                    var x = 0;
                    while x < n {
                        let w = binary::u64le(edge[..], 16 + x);
                        ks_vp8::store64(pic, q + x, ks_vp8::swar_clip256((w & M8) + by)
                            | (ks_vp8::swar_clip256(((w >> 8) & M8) + by) << 8));
                        x += 8;
                    }
                }
            }
        },
    }
}
// `line2` goes from the bottom of the left column over the corner (at n) to
// the end of the row above.
fn join_edges(n: i64) {
    for i in n { line2[i] = side[n - 1 - i]; }
    line2[n..n * 2 + 1].copy_from(edge[15..16 + n]);
}
inline fn row_of(pic: u8[:], at: i64, n: i64, from: const u8[:], i: i64) {
    if n == 4 { ks_vp8::store32(pic, at, binary::u32le(from, i)); return; }
    var x = 0;
    while x < n { ks_vp8::store64(pic, at + x, binary::u64le(from, i + x)); x += 8; }
}

// Inter prediction.

fn predict(s: Store&, ref: i64, half: i64, blend: bool) {
    let r = &f.refs[ref];
    if !r.valid { f.bad = true; return; }
    let second = half != 0;
    for p in 3 {
        let ss = (p > 0) as i64;
        let unit = 8 >> ss;
        let x0 = k.col * unit;
        let y0 = k.row * unit;
        if k.size >= 3 {
            let m = mv_half(k.mv[0], second);
            predict_one(s.pix[..], r, p, x0, y0, k.bw * unit, k.bh * unit, m, blend);
        } else if p == 0 {
            for i in 4 {
                let m = mv_half(k.mv[i], second);
                predict_one(s.pix[..], r, 0, x0 + (i & 1) * 4, y0 + (i >> 1) * 4, 4, 4, m, blend);
            }
        } else {
            var y = 0;
            var x = 0;
            for i in 4 {
                let m = mv_half(k.mv[i], second);
                y += mv_y(m);
                x += mv_x(m);
            }
            predict_one(s.pix[..], r, p, x0, y0, 4, 4, mv_of(quarter_of(y), quarter_of(x)), blend);
        }
    }
}
fn quarter_of(v: i64) -> i64 { return if v < 0 { -((2 - v) >> 2) } else { (v + 2) >> 2 }; }

fn predict_one(pic: u8[:], r: Ref&, p: i64, px: i64, py: i64, bw: i64, bh: i64, m: i64, blend: bool) {
    let base, ps = plane_at(p);
    let to = base + py * ps + px;
    let ss = (p > 0) as i64;
    let from = match p { 0 => r.y, 1 => r.u, _ => r.v };
    let rs = r.ys >> ss;
    let rw = (r.w + ss) >> ss;
    let rh = (r.h + ss) >> ss;
    let mx = mv_x(m) << (1 - ss);
    let my = mv_y(m) << (1 - ss);
    if r.scaled { predict_scaled(pic, r, p, px, py, bw, bh, mx, my, from, rs, rw, rh, to, ps, blend); return; }
    // Nothing beyond the picture is ever looked at.
    var w = smaller(bw, f.cols * (8 >> ss) - px);
    if w > 4 { w = (w + 7) & -8; }
    let h = smaller(bh, f.rows * (8 >> ss) - py);
    let x = px + (mx >> 4);
    let y = py + (my >> 4);
    let kx = k.filter * 128 + (mx & 15) * 8;
    let ky = k.filter * 128 + (my & 15) * 8;
    let dx = (mx & 15) != 0;
    let dy = (my & 15) != 0;
    if x < 3 || y < 3 || x + w + 4 > rw || y + h + 4 > rh {
        rim_of(pic, from, rs, rw, rh, x - 3, y - 3, w + 7, h + 7, 80);
        convolve(rim[..], 3 * 80 + 3, 80, pic, to, ps, w, h, kx, ky, dx, dy, blend);
    } else {
        convolve(pic, from + y * rs + x, rs, pic, to, ps, w, h, kx, ky, dx, dy, blend);
    }
}
// Copies a part of a picture, with its edge pixels repeated outside it.
fn rim_of(pic: const u8[:], from: i64, rs: i64, rw: i64, rh: i64, x: i64, y: i64, w: i64, h: i64, wide: i64) {
    let before = limit(-x, 0, w);
    let inside = limit(rw - x, 0, w);
    for i in h {
        let row = from + limit(y + i, 0, rh - 1) * rs;
        let o = rim[i * wide..i * wide + w];
        if before > 0 { o[..before].fill(pic[row]); }
        if inside > before { o[before..inside].copy_from(pic[row + x + before..row + x + inside]); }
        if inside < w { o[if inside > before { inside } else { before }..].fill(pic[row + rw - 1]); }
    }
}

fn convolve(src: const u8[:], sp: i64, ss: i64, dst: u8[:], dp: i64, ds: i64, w: i64, h: i64,
            kx: i64, ky: i64, dx: bool, dy: bool, blend: bool) {
    if dx && dy {
        across(src, sp - 3 * ss, ss, mid[..], 0, 64, w, h + 7, kx, false);
        down(mid[..], 3 * 64, 64, dst, dp, ds, w, h, ky, blend);
    } else if dx { across(src, sp, ss, dst, dp, ds, w, h, kx, blend); }
    else if dy { down(src, sp, ss, dst, dp, ds, w, h, ky, blend); }
    else {
        for y in h {
            let a = sp + y * ss;
            let b = dp + y * ds;
            if !blend && w > 4 {
                let from = src[a..a + w];
                let to = dst[b..b + w];
                var x = 0;
                while x < w { ks_vp8::store64(to, x, binary::u64le(from, x)); x += 8; }
            } else if w == 4 {
                let v: u64 = binary::u32le(src, a);
                ks_vp8::store32(dst, b, (if blend { mean8(v, binary::u32le(dst, b)) } else { v }) as! u32);
            } else {
                var x = 0;
                while x < w {
                    ks_vp8::store64(dst, b + x, mean8(binary::u64le(src, a + x), binary::u64le(dst, b + x)));
                    x += 8;
                }
            }
        }
    }
}
inline fn mean8(a: u64, b: u64) -> u64 { return (a | b) - (((a ^ b) >> 1) & 0x7F7F7F7F7F7F7F7F); }

// Lanes hold a sum of eight products, whose factors add up to 128. The bias
// keeps every lane positive: half of 128 for rounding, and 128 times 128.
const BIAS: u64 = 0x4040404040404040;
inline fn settle(t: u64) -> u64 {
    return ks_vp8::swar_clip256(((t >> 7) & 0x01FF01FF01FF01FF) + 0x0080008000800080);
}
fn across(src: const u8[:], sp: i64, ss: i64, dst: u8[:], dp: i64, ds: i64, w: i64, h: i64,
          kernel: i64, blend: bool) {
    let t = KERNELS[kernel..];
    assert(t.len >= 8);
    let k0 = (t[0] as i64) as! u64; let k1 = (t[1] as i64) as! u64;
    let k2 = (t[2] as i64) as! u64; let k3 = (t[3] as i64) as! u64;
    let k4 = (t[4] as i64) as! u64; let k5 = (t[5] as i64) as! u64;
    let k6 = (t[6] as i64) as! u64; let k7 = (t[7] as i64) as! u64;
    for y in h {
        var a = sp + y * ss - 3;
        var b = dp + y * ds;
        var x = 0;
        while x < w {
            let s = src[a..];
            assert(s.len >= 16);
            let e0 = binary::u64le(s, 0) & M8;
            let e1 = binary::u64le(s, 1) & M8;
            let e2 = binary::u64le(s, 2) & M8;
            let e3 = binary::u64le(s, 3) & M8;
            let e4 = binary::u64le(s, 4) & M8;
            let e5 = binary::u64le(s, 5) & M8;
            let e6 = binary::u64le(s, 6) & M8;
            let e7 = binary::u64le(s, 7) & M8;
            let e8 = binary::u64le(s, 8) & M8;
            let even = settle(e0 * k0 + e1 * k1 + e2 * k2 + e3 * k3 + e4 * k4 + e5 * k5 + e6 * k6 + e7 * k7 + BIAS);
            let odd = settle(e1 * k0 + e2 * k1 + e3 * k2 + e4 * k3 + e5 * k4 + e6 * k5 + e7 * k6 + e8 * k7 + BIAS);
            var v = even | (odd << 8);
            if w == 4 {
                if blend { v = mean8(v & 0xFFFFFFFF, binary::u32le(dst, b)); }
                ks_vp8::store32(dst, b, v as! u32);
            } else {
                if blend { v = mean8(v, binary::u64le(dst, b)); }
                ks_vp8::store64(dst, b, v);
            }
            a += 8;
            b += 8;
            x += 8;
        }
    }
}
fn down(src: const u8[:], sp: i64, ss: i64, dst: u8[:], dp: i64, ds: i64, w: i64, h: i64,
        kernel: i64, blend: bool) {
    let t = KERNELS[kernel..];
    assert(t.len >= 8);
    let k0 = (t[0] as i64) as! u64; let k1 = (t[1] as i64) as! u64;
    let k2 = (t[2] as i64) as! u64; let k3 = (t[3] as i64) as! u64;
    let k4 = (t[4] as i64) as! u64; let k5 = (t[5] as i64) as! u64;
    let k6 = (t[6] as i64) as! u64; let k7 = (t[7] as i64) as! u64;
    // Down a column at a time, so that each step only loads one new row.
    var x = 0;
    while x < w {
        var a = sp + x - 3 * ss;
        var b = dp + x;
        var r0 = binary::u64le(src, a);
        var r1 = binary::u64le(src, a + ss);
        var r2 = binary::u64le(src, a + ss * 2);
        var r3 = binary::u64le(src, a + ss * 3);
        var r4 = binary::u64le(src, a + ss * 4);
        var r5 = binary::u64le(src, a + ss * 5);
        var r6 = binary::u64le(src, a + ss * 6);
        a += ss * 7;
        for _ in h {
            let r7 = binary::u64le(src, a);
            let even = settle((r0 & M8) * k0 + (r1 & M8) * k1 + (r2 & M8) * k2 + (r3 & M8) * k3
                + (r4 & M8) * k4 + (r5 & M8) * k5 + (r6 & M8) * k6 + (r7 & M8) * k7 + BIAS);
            var v = even;
            let odd = settle(((r0 >> 8) & M8) * k0 + ((r1 >> 8) & M8) * k1 + ((r2 >> 8) & M8) * k2
                + ((r3 >> 8) & M8) * k3 + ((r4 >> 8) & M8) * k4 + ((r5 >> 8) & M8) * k5
                + ((r6 >> 8) & M8) * k6 + ((r7 >> 8) & M8) * k7 + BIAS);
            v |= odd << 8;
            if w == 4 {
                if blend { v = mean8(v & 0xFFFFFFFF, binary::u32le(dst, b)); }
                ks_vp8::store32(dst, b, v as! u32);
            } else {
                if blend { v = mean8(v, binary::u64le(dst, b)); }
                ks_vp8::store64(dst, b, v);
            }
            r0 = r1; r1 = r2; r2 = r3; r3 = r4; r4 = r5; r5 = r6; r6 = r7;
            a += ss;
            b += ds;
        }
        x += 8;
    }
}

// From a picture of another size: steps through it in sixteenths of a pixel.
fn predict_scaled(pic: u8[:], r: Ref&, p: i64, px: i64, py: i64, bw: i64, bh: i64, mx0: i64, my0: i64,
                  from: i64, rs: i64, rw: i64, rh: i64, to: i64, ps: i64, blend: bool) {
    let ss = (p > 0) as i64;
    let unit = 8 >> ss;
    // The limits are those of the whole block, not of its quarters.
    let cw = k.bw * unit;
    let ch = k.bh * unit;
    let mx = limit(mx0, -(k.col * unit + 4 + cw) * 16, (f.cols - k.bw - k.col) * unit * 16 + (4 + cw) * 16 - 16);
    let my = limit(my0, -(k.row * unit + 4 + ch) * 16, (f.rows - k.bh - k.row) * unit * 16 + (4 + ch) * 16 - 16);
    let ix = px - k.col * unit;
    let iy = py - k.row * unit;
    let vx = ((mx * r.sx) >> 14) + ((((k.col * 8 + ix) * 16 * r.sx) >> 14) & 15);
    let vy = ((my * r.sy) >> 14) + ((((k.row * 8 + iy) * 16 * r.sy) >> 14) & 15);
    let x = ((px * r.sx) >> 14) + (vx >> 4);
    let y = ((py * r.sy) >> 14) + (vy >> 4);
    let xs = (16 * r.sx) >> 14;
    let ys = (16 * r.sy) >> 14;
    let fx = vx & 15;
    let fy = vy & 15;
    let need_w = ((fx + (bw - 1) * xs) >> 4) + 8;
    let need_h = ((fy + (bh - 1) * ys) >> 4) + 8;
    rim_of(pic, from, rs, rw, rh, x - 3, y - 3, need_w, need_h, 160);
    let kernels = k.filter * 128;
    for i in need_h {
        let row = rim[i * 160..i * 160 + 160];
        var q = fx;
        for j in bw {
            let t = KERNELS[kernels + (q & 15) * 8..];
            assert(t.len >= 8);
            let a = row[q >> 4..];
            assert(a.len >= 8);
            var sum = 64;
            for e in 8 { sum += (a[e] as i64) * t[e]; }
            mid[i * 64 + j] = limit(sum >> 7, 0, 255) as! u8;
            q += xs;
        }
    }
    let w = smaller(bw, f.cols * unit - px);
    let h = smaller(bh, f.rows * unit - py);
    var q = fy;
    for i in h {
        let t = KERNELS[kernels + (q & 15) * 8..];
        assert(t.len >= 8);
        let a = (q >> 4) * 64;
        for j in w {
            var sum = 64;
            for e in 8 { sum += (mid[a + e * 64 + j] as i64) * t[e]; }
            var v = limit(sum >> 7, 0, 255);
            let o = to + i * ps + j;
            if blend { v = (v + pic[o] + 1) >> 1; }
            pic[o] = v as! u8;
        }
        q += ys;
    }
}

// The loop filter. Which edges to filter is kept as one bit per 8x8 block, in
// 18 words per superblock: left edges by transform size (0..3), top edges
// (4..7) and inner edges (8) of luma, then the same of chroma (9..17).

fn mark_edges(xm: i64, ym: i64, uv_tx: i64) {
    let m = if k.ref0 > 0 && k.mode != ZEROMV { 1 } else { 0 };
    let level = f.levels[k.seg * 8 + k.ref0 * 2 + m];
    if level == 0 { return; }
    var at = k.at;
    for _ in ym {
        lfl[at..at + xm].fill(level);
        at += f.cols;
    }
    let sb = ((k.row >> 3) * f.sbs + (k.col >> 3)) * 18;
    let e = masks[sb..sb + 18];
    assert(e.len == 18);
    let quiet = k.skip && k.ref0 != 0;
    let tx = k.tx;
    let sh = ((k.col & 7) + (k.row & 7) * 8) as! u64;
    let left: u64 = 0x0101010101010101 >> ((64 - k.bh * 8) as! u64);
    let top = ((1 << k.bw) - 1) as! u64;
    let all = left * top;
    e[tx] |= (if quiet { left } else { left | (all & LEFT_EDGES[tx]) }) << sh;
    e[4 + tx] |= (if quiet { top } else { top | (all & TOP_EDGES[tx]) }) << sh;
    if tx == 0 && !quiet { e[8] |= all << sh; }
    if ((k.col | k.row) & 1) != 0 { return; }
    let shc = (((k.col & 7) >> 1) + ((k.row & 7) >> 1) * 4) as! u64;
    let lc: u64 = 0x1111 >> ((16 - ((k.bh + 1) >> 1) * 4) as! u64);
    let tc = ((1 << ((k.bw + 1) >> 1)) - 1) as! u64;
    let ac = lc * tc;
    e[9 + uv_tx] |= (if quiet { lc } else { lc | (ac & LEFT_EDGES[uv_tx]) }) << shc;
    e[13 + uv_tx] |= (if quiet { tc } else { tc | (ac & TOP_EDGES_UV[uv_tx]) }) << shc;
    if uv_tx == 0 && !quiet { e[17] |= ac << shc; }
}
const LEFT_EDGES: u64[4] = [0xFFFFFFFFFFFFFFFF, 0xFFFFFFFFFFFFFFFF, 0x5555555555555555, 0x1111111111111111];
const TOP_EDGES: u64[4] = [0xFFFFFFFFFFFFFFFF, 0xFFFFFFFFFFFFFFFF, 0x00FF00FF00FF00FF, 0x000000FF000000FF];
const TOP_EDGES_UV: u64[4] = [0xFFFF, 0xFFFF, 0x0F0F, 0x000F];

var limits: u64[192] = [0; 192];
fn set_limits() {
    for level in 64 {
        var inner = level >> (((f.sharp > 0) as i64) + ((f.sharp > 4) as i64));
        if f.sharp > 0 { inner = smaller(inner, 9 - f.sharp); }
        if inner < 1 { inner = 1; }
        limits[level * 3] = ((inner + 0x0200) as! u64) * 0x0001000100010001;
        limits[level * 3 + 1] = ((2 * (level + 2) + inner + 0x0400) as! u64) * 0x0001000100010001;
        limits[level * 3 + 2] = (((level >> 4) + 0x0200) as! u64) * 0x0001000100010001;
    }
}

fn deblock_row(pic: u8[:], row: i64) {
    for sb in f.sbs {
        let col = sb * 8;
        let at = ((row >> 3) * f.sbs + sb) * 18;
        let e = masks[at..at + 18];
        assert(e.len == 18);
        // The widest filter is for transforms of 16 pixels and more. Every
        // 32 pixels it is one for transforms of at least 8.
        e[2] |= e[3];
        e[6] |= e[7];
        e[11] |= e[12];
        e[15] |= e[16];
        widen(e, 0, 0x1111111111111111);
        widen(e, 4, 0x000000FF000000FF);
        widen(e, 9, 0x1111);
        widen(e, 13, 0x000F);
        let rows = f.rows - row;
        let cols = f.cols - col;
        var luma: u64 = 0xFFFFFFFFFFFFFFFF;
        var chroma: u64 = 0xFFFF;
        var chroma_in: u64 = 0xFFFF;
        if rows < 8 {
            luma = ((1 << (rows * 8)) - 1) as! u64;
            chroma = ((1 << (((rows + 1) >> 1) * 4)) - 1) as! u64;
            chroma_in = chroma;
            // No wide filter where the picture ends four chroma rows on.
            if rows == 1 { e[14] |= e[15]; e[15] = 0; }
            if rows == 5 { e[14] |= e[15] & 0xFF00; e[15] &= 0x00FF; }
        }
        if cols < 8 {
            luma &= (((1 << cols) - 1) as! u64) * 0x0101010101010101;
            chroma &= (((1 << ((cols + 1) >> 1)) - 1) as! u64) * 0x1111;
            chroma_in &= (((1 << (cols >> 1)) - 1) as! u64) * 0x1111;
            if cols == 1 { e[10] |= e[11]; e[11] = 0; }
            if cols == 5 { e[10] |= e[11] & 0xCCCC; e[11] &= 0x3333; }
        }
        // The picture's own edges are never filtered.
        let vl = if col == 0 { luma & 0xFEFEFEFEFEFEFEFE } else { luma };
        let vc = if col == 0 { chroma & 0xEEEE } else { chroma };
        let hl = if row == 0 { luma & 0xFFFFFFFFFFFFFF00 } else { luma };
        let hc = if row == 0 { chroma & 0xFFF0 } else { chroma };
        // Inner rows of chroma end with the last whole block.
        let hc_in = if rows < 8 && (rows & 1) != 0 {
            chroma_in & (((1 << ((rows >> 1) * 4)) - 1) as! u64)
        } else { chroma_in };

        let y = f.y0 + row * 8 * f.ys + col * 8;
        let l = row * f.cols + col;
        edges(pic, y, f.ys, true, 8, e[2] & vl, e[1] & vl, e[0] & vl, e[8] & luma, l, 1);
        edges(pic, y, f.ys, false, 8, e[6] & hl, e[5] & hl, e[4] & hl, e[8] & luma, l, 1);
        let c = row * 4 * (f.ys >> 1) + col * 4;
        for p in 2 {
            let q = (if p == 0 { f.u0 } else { f.v0 }) + c;
            edges(pic, q, f.ys >> 1, true, 4, e[11] & vc, e[10] & vc, e[9] & vc, e[17] & chroma_in, l, 2);
            edges(pic, q, f.ys >> 1, false, 4, e[15] & hc, e[14] & hc, e[13] & hc, e[17] & hc_in, l, 2);
        }
    }
}
fn widen(e: u64[:], i: i64, border: u64) {
    e[i + 1] |= e[i] & border;
    e[i] &= ~border;
}

// Filters edges of one plane of a superblock. `across` is the number of 8x8
// blocks in a row of the masks.
fn edges(pic: u8[:], at: i64, ps: i64, upright: bool, across: i64,
         wide: u64, eight: u64, four: u64, inner: u64, level_at: i64, level_step: i64) {
    var any = wide | eight | four | inner;
    while any != 0 {
        let i = ctz(any) as! i64;
        let one = any & (0 - any);
        any ^= one;
        let x = i & (across - 1);
        let y = i >> (if across == 8 { 3 } else { 2 });
        let level: i64 = lfl[level_at + (y * f.cols + x) * level_step];
        let q = at + y * 8 * ps + x * 8;
        let kind = if (wide & one) != 0 { 16 } else if (eight & one) != 0 { 8 } else if (four & one) != 0 { 4 } else { 0 };
        if kind != 0 { if upright { upright_edge(pic, q, ps, kind, level); } else { level_edge(pic, q, ps, kind, level); } }
        if (inner & one) != 0 {
            if upright { upright_edge(pic, q + 4, ps, 4, level); } else { level_edge(pic, q + 4 * ps, ps, 4, level); }
        }
    }
}

// Eight pixels on each side of an edge, nearest ones in the middle: 0 to 7
// before it and 8 to 15 after it. Each word is one distance, eight places.
var w: u64[16] = [0; 16];

fn level_edge(pic: u8[:], at: i64, ps: i64, kind: i64, level: i64) {
    var p = at - 4 * ps;
    for i in 4..12 { w[i] = binary::u64le(pic, p); p += ps; }
    if kind == 16 {
        p = at - 8 * ps;
        for i in 4 { w[i] = binary::u64le(pic, p); p += ps; }
        p = at + 4 * ps;
        for i in 12..16 { w[i] = binary::u64le(pic, p); p += ps; }
    }
    let far = smooth(kind, level);
    p = at - far * ps;
    for i in 8 - far..8 + far { ks_vp8::store64(pic, p, w[i]); p += ps; }
}
fn upright_edge(pic: u8[:], at: i64, ps: i64, kind: i64, level: i64) {
    if kind < 16 {
        var p = at - 4;
        for i in 4..12 { w[i] = binary::u64le(pic, p); p += ps; }
        turn(4);
        if smooth(kind, level) == 0 { return; }
        turn(4);
        p = at - 4;
        for i in 4..12 { ks_vp8::store64(pic, p, w[i]); p += ps; }
        return;
    }
    var p = at - 8;
    for i in 8 { w[i] = binary::u64le(pic, p); w[i + 8] = binary::u64le(pic, p + 8); p += ps; }
    turn(0);
    turn(8);
    if smooth(kind, level) == 0 { return; }
    turn(0);
    turn(8);
    p = at - 8;
    for i in 8 { ks_vp8::store64(pic, p, w[i]); ks_vp8::store64(pic, p + 8, w[i + 8]); p += ps; }
}
inline fn cross(a: u64, b: u64, s: u64, m: u64) -> u64, u64 {
    let t = ((a >> s) ^ b) & m;
    return a ^ (t << s), b ^ t;
}
// Rows to columns, in place.
fn turn(from: i64) {
    let r = w[from..from + 8];
    assert(r.len == 8);
    let a0, a1 = cross(r[0], r[1], 8, M8);
    let a2, a3 = cross(r[2], r[3], 8, M8);
    let a4, a5 = cross(r[4], r[5], 8, M8);
    let a6, a7 = cross(r[6], r[7], 8, M8);
    let b0, b2 = cross(a0, a2, 16, 0x0000FFFF0000FFFF);
    let b1, b3 = cross(a1, a3, 16, 0x0000FFFF0000FFFF);
    let b4, b6 = cross(a4, a6, 16, 0x0000FFFF0000FFFF);
    let b5, b7 = cross(a5, a7, 16, 0x0000FFFF0000FFFF);
    let c0, c4 = cross(b0, b4, 32, 0x00000000FFFFFFFF);
    let c1, c5 = cross(b1, b5, 32, 0x00000000FFFFFFFF);
    let c2, c6 = cross(b2, b6, 32, 0x00000000FFFFFFFF);
    let c3, c7 = cross(b3, b7, 32, 0x00000000FFFFFFFF);
    r[0] = c0; r[1] = c1; r[2] = c2; r[3] = c3;
    r[4] = c4; r[5] = c5; r[6] = c6; r[7] = c7;
}

// Bit 9 of a lane is set where the two differ by no more than the limit in it.
inline fn near(a: u64, b: u64, by: u64) -> u64 { return ((a + by) - b) & ((b + by) - a); }
inline fn spread(bits: u64) -> u64 {
    let c = (bits >> 1) & 0x0100010001000100;
    return c - (c >> 8);
}
inline fn pick(m: u64, a: u64, b: u64) -> u64 { return b ^ ((a ^ b) & m); }

// Filters `w`. Returns how many pixels on each side may have changed.
fn smooth(kind: i64, level: i64) -> i64 {
    let inside = limits[level * 3];
    let outside = limits[level * 3 + 1];
    let rough = limits[level * 3 + 2];
    var far = 0;
    var sh: u64 = 0;
    while sh < 16 {
        let p3 = (w[4] >> sh) & M8; let p2 = (w[5] >> sh) & M8;
        let p1 = (w[6] >> sh) & M8; let p0 = (w[7] >> sh) & M8;
        let q0 = (w[8] >> sh) & M8; let q1 = (w[9] >> sh) & M8;
        let q2 = (w[10] >> sh) & M8; let q3 = (w[11] >> sh) & M8;
        let gap = (ks_vp8::swar_abs4(p0, q0) << 1) + ((ks_vp8::swar_abs4(p1, q1) >> 1) & 0x007F007F007F007F);
        let on = spread(near(p3, p2, inside) & near(p2, p1, inside) & near(p1, p0, inside)
            & near(q1, q0, inside) & near(q2, q1, inside) & near(q3, q2, inside) & ((outside - gap) >> 1));
        if on == 0 { sh += 8; continue; }
        var level_on: u64 = 0;
        if kind > 4 {
            let k1: u64 = 0x0201020102010201;
            level_on = on & spread(near(p1, p0, k1) & near(q1, q0, k1) & near(p2, p0, k1)
                & near(q2, q0, k1) & near(p3, p0, k1) & near(q3, q0, k1));
        }
        let keep = ~(M8 << sh);
        var n1p = p1; var n0p = p0; var n0q = q0; var n1q = q1;
        if level_on != on {
            let m = on & ~level_on;
            let calm = spread(near(p1, p0, rough) & near(q1, q0, rough));
            let step3 = q0 * 3 + 0x0800080008000800 - p0 * 3;
            let outer = ks_vp8::swar_s8(p1 + 0x0800080008000800 - q1);
            let a = pick(calm, ks_vp8::swar_s8(step3), ks_vp8::swar_s8(outer + step3 - 0x0080008000800080));
            let a4 = a + 0x0004000400040004;
            let o4 = a4 & 0x0100010001000100;
            let f4 = (((a4 | (o4 - (o4 >> 8))) & M8) >> 3) & 0x001F001F001F001F;
            let a3 = a + 0x0003000300030003;
            let o3 = a3 & 0x0100010001000100;
            let f3 = (((a3 | (o3 - (o3 >> 8))) & M8) >> 3) & 0x001F001F001F001F;
            n0q = pick(m, ks_vp8::swar_clip256(q0 + 0x0110011001100110 - f4), q0);
            n0p = pick(m, ks_vp8::swar_clip256(p0 + 0x00F000F000F000F0 + f3), p0);
            let mo = m & calm;
            let h = ((f4 + 0x0001000100010001) >> 1) & 0x001F001F001F001F;
            n1q = pick(mo, ks_vp8::swar_clip256(q1 + 0x0108010801080108 - h), q1);
            n1p = pick(mo, ks_vp8::swar_clip256(p1 + 0x00F800F800F800F8 + h), p1);
            if far < 2 { far = 2; }
        }
        if level_on != 0 {
            var flat_on: u64 = 0;
            if kind == 16 {
                let k1: u64 = 0x0201020102010201;
                let p7 = (w[0] >> sh) & M8; let p6 = (w[1] >> sh) & M8;
                let p5 = (w[2] >> sh) & M8; let p4 = (w[3] >> sh) & M8;
                let q4 = (w[12] >> sh) & M8; let q5 = (w[13] >> sh) & M8;
                let q6 = (w[14] >> sh) & M8; let q7 = (w[15] >> sh) & M8;
                flat_on = level_on & spread(near(p4, p0, k1) & near(q4, q0, k1) & near(p5, p0, k1)
                    & near(q5, q0, k1) & near(p6, p0, k1) & near(q6, q0, k1) & near(p7, p0, k1) & near(q7, q0, k1));
                if flat_on != 0 {
                    // A window of 16 that moves on by one pixel at a time.
                    let m = flat_on;
                    var t = p7 * 7 + p6 * 2 + p5 + p4 + p3 + p2 + p1 + p0 + q0 + 0x0008000800080008;
                    w[1] = (w[1] & keep) | (pick(m, (t >> 4) & M8, p6) << sh);
                    t += p5 + q1 - p7 - p6;
                    w[2] = (w[2] & keep) | (pick(m, (t >> 4) & M8, p5) << sh);
                    t += p4 + q2 - p7 - p5;
                    w[3] = (w[3] & keep) | (pick(m, (t >> 4) & M8, p4) << sh);
                    t += p3 + q3 - p7 - p4;
                    let f3p = (t >> 4) & M8;
                    t += p2 + q4 - p7 - p3;
                    let f2p = (t >> 4) & M8;
                    t += p1 + q5 - p7 - p2;
                    let f1p = (t >> 4) & M8;
                    t += p0 + q6 - p7 - p1;
                    let f0p = (t >> 4) & M8;
                    t += q0 + q7 - p7 - p0;
                    let f0q = (t >> 4) & M8;
                    t += q1 + q7 - p6 - q0;
                    let f1q = (t >> 4) & M8;
                    t += q2 + q7 - p5 - q1;
                    let f2q = (t >> 4) & M8;
                    t += q3 + q7 - p4 - q2;
                    let f3q = (t >> 4) & M8;
                    t += q4 + q7 - p3 - q3;
                    w[12] = (w[12] & keep) | (pick(m, (t >> 4) & M8, q4) << sh);
                    t += q5 + q7 - p2 - q4;
                    w[13] = (w[13] & keep) | (pick(m, (t >> 4) & M8, q5) << sh);
                    t += q6 + q7 - p1 - q5;
                    w[14] = (w[14] & keep) | (pick(m, (t >> 4) & M8, q6) << sh);
                    far = 7;
                    w[4] = (w[4] & keep) | (pick(m, f3p, p3) << sh);
                    w[11] = (w[11] & keep) | (pick(m, f3q, q3) << sh);
                    n1p = pick(m, f1p, n1p);
                    n0p = pick(m, f0p, n0p);
                    n0q = pick(m, f0q, n0q);
                    n1q = pick(m, f1q, n1q);
                    w[5] = (w[5] & keep) | (pick(m, f2p, p2) << sh);
                    w[10] = (w[10] & keep) | (pick(m, f2q, q2) << sh);
                }
            }
            let m = level_on & ~flat_on;
            if m != 0 {
                var t = p3 * 3 + p2 * 2 + p1 + p0 + q0 + 0x0004000400040004;
                let g2p = (t >> 3) & M8;
                t += p1 + q1 - p3 - p2;
                n1p = pick(m, (t >> 3) & M8, n1p);
                t += p0 + q2 - p3 - p1;
                n0p = pick(m, (t >> 3) & M8, n0p);
                t += q0 + q3 - p3 - p0;
                n0q = pick(m, (t >> 3) & M8, n0q);
                t += q1 + q3 - p2 - q0;
                n1q = pick(m, (t >> 3) & M8, n1q);
                t += q2 + q3 - p1 - q1;
                let g2q = (t >> 3) & M8;
                let c2p = (w[5] >> sh) & M8;
                let c2q = (w[10] >> sh) & M8;
                w[5] = (w[5] & keep) | (pick(m, g2p, c2p) << sh);
                w[10] = (w[10] & keep) | (pick(m, g2q, c2q) << sh);
                if far < 3 { far = 3; }
            }
        }
        w[6] = (w[6] & keep) | (n1p << sh);
        w[7] = (w[7] & keep) | (n0p << sh);
        w[8] = (w[8] & keep) | (n0q << sh);
        w[9] = (w[9] & keep) | (n1q << sh);
        sh += 8;
    }
    return far;
}
