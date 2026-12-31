// H.264 with 8 bits and 4:2:0 or grey pixels: the Baseline, Main and High
// profiles, without interlaced pictures or slice groups. The clauses are those
// of ITU-T H.264. The tables come from OpenH264 and goose-h264.
//
// Pictures are offsets into one store per session, so a reference is a number
// and nothing moves. Pixels are worked on eight at a time in 64-bit words.
namespace ks_h264;
import std;
import binary;
import ks_vp8;
import ks_h264_tables;

const ID: i64 = 1;
const WIDTH: i64 = 2;
const HEIGHT: i64 = 3;
const KEY: i64 = 7;
const STAMP: i64 = 8;
const WANTED: i64 = 9;
const MODE: i64 = 11;

const POOL: i64 = 40;
const M8: u64 = 0x00FF00FF00FF00FF;
const ONES: u64 = 0x0001000100010001;

struct Sps {
    id: i64 = 0, grey: bool = false, level: i64 = 0, intra_only: bool = false,
    num_bits: i64 = 0, poc_type: i64 = 0, poc_bits: i64 = 0,
    always_zero: bool = false, off_other: i64 = 0, off_bottom: i64 = 0,
    cycle: i64 = 0, cycle_sum: i64 = 0, offs: i32[256] = [0; 256],
    refs: i64 = 0, cols: i64 = 0, rows: i64 = 0,
    frames_only: bool = false, corners: bool = false,
    left: i64 = 0, right: i64 = 0, top: i64 = 0, bottom: i64 = 0,
    colour: i64 = 0, late: i64 = -1,
    matrix: bool = false, own: i64 = 0, preset: i64 = 0, lists: u8[224] = [0; 224]
}
struct Pps {
    id: i64 = 0, sps: i64 = 0, cabac: bool = false, extra: bool = false,
    n0: i64 = 1, n1: i64 = 1, weighted: bool = false, bipred: i64 = 0,
    qp: i64 = 0, cb: i64 = 0, cr: i64 = 0,
    deblock: bool = false, confined: bool = false, redundant: bool = false, t8: bool = false,
    matrix: bool = false, own: i64 = 0, preset: i64 = 0, lists: u8[224] = [0; 224]
}
// `at` is where its pixels begin, `m` where its vectors do, both with room for
// so many macroblocks. `stamp` is the place on the screen of a film's picture
// that waits to be shown, or 0.
struct Picture {
    at: i64 = 0, m: i64 = 0, room: i64 = 0, stamp: i64 = 0,
    cols: i64 = 0, rows: i64 = 0, x: i64 = 0, y: i64 = 0, w: i64 = 0, h: i64 = 0,
    colour: i64 = 0, grey: bool = false, turn: i64 = 0
}
// A picture that others may refer to.
struct Kept {
    slot: i64 = 0, num: i64 = 0, wrap: i64 = 0, poc: i64 = 0,
    long: bool = false, place: i64 = 0, gone: bool = false
}
struct Session {
    id: i64 = 0, used: i64 = 0,
    pool: Picture[40] = [Picture {}; 40],
    kept: Kept[18] = [Kept {}; 18], n_kept: i64 = 0,
    prev_num: i64 = 0, prev_ref_num: i64 = 0, prev_offset: i64 = 0,
    prev_msb: i64 = 0, prev_lsb: i64 = 0, prev_five: bool = false,
    cols: i64 = 0, rows: i64 = 0, started: bool = false,
    order_from: i64 = 65536, order_most: i64 = 0, turn: i64 = 0
}
root struct Store {
    pix: u8[>..] = [],
    mv: u32[>..] = [],
    // For each 8x8 block of a list: the index of its reference, and its slot.
    ref: i8[>..] = [],
    from: u8[>..] = [],
    sps: Sps[>..] = [],
    pps: Pps[>..] = [],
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

// The picture being decoded, and the slice.
struct Frame {
    open: bool = false, bad: bool = false, slot: i64 = 0,
    idr: bool = false, ref_idc: i64 = 0, num: i64 = 0, poc: i64 = 0, five: bool = false,
    lsb: i64 = 0, msb: i64 = 0, delta: i64 = 0, delta0: i64 = 0, offset: i64 = 0, top: i64 = 0,
    cols: i64 = 0, rows: i64 = 0, all: i64 = 0, done: i64 = 0,
    y0: i64 = 0, u0: i64 = 0, v0: i64 = 0, ys: i64 = 0, m0: i64 = 0,
    grey: bool = false, slices: i64 = 0, refs: i64 = 0, max_num: i64 = 0,
    long_idr: bool = false, n_mark: i64 = 0, level_key: i64 = -1, depth: i64 = 0
}
struct Slice {
    kind: i64 = 0, cabac: bool = false, qp: i64 = 0, n0: i64 = 0, n1: i64 = 0,
    spatial: bool = false, corners: bool = false, t8: bool = false, confined: bool = false,
    weights: i64 = 0, log_y: i64 = 0, log_c: i64 = 0,
    cb: i64 = 0, cr: i64 = 0, id: i64 = 0, dqp: i64 = 0,
    col_m: i64 = 0, col_long: bool = false
}
// The macroblock being decoded.
struct Block {
    x: i64 = 0, y: i64 = 0, at: i64 = 0,
    left: bool = false, up: bool = false, corner: bool = false, right: bool = false,
    left_word: i64 = 0, up_word: i64 = 0, first: bool = false,
    intra: bool = false, whole: i64 = 0, chroma: i64 = 0, t8: bool = false,
    shape: i64 = 0, direct: i64 = 0, cbp: i64 = 0, filled: i64 = 0, dc: i64 = 0,
    only_dc: i64 = 0,
    // Which neighbours intra prediction may use.
    pl: bool = false, pu: bool = false, pc: bool = false, pr: bool = false
}
struct Read { at: i64 = 0, end: i64 = 0 }
struct Coder { at: i64 = 0, end: i64 = 0, value: u64 = 0, range: i64 = 0, n: i64 = 0 }

var f: Frame = Frame {};
var h: Slice = Slice {};
var k: Block = Block {};
var r: Read = Read {};
var c: Coder = Coder {};
var bytes: u8[>..] = [];
var states: u8[512] = [0; 512];

// Lists of references of the slice, 32 for each.
var list_slot: i64[64] = [-1; 64];
var list_poc: i64[64] = [0; 64];
var list_long: u8[64] = [0; 64];
var list_at: i64[64] = [0; 64];
var slot_index: i64[40] = [-1; 40];
var weight: i64[384] = [0; 384]; // for each reference and plane, a factor and an offset
var weighs: u8[64] = [0; 64];
var implicit: i64[1024] = [0; 1024];
var scale: i64[32] = [0; 32];
var marks: i64[96] = [0; 96];

// About each macroblock of the picture. BITS of `info`:
const INTRA: i64 = 1;
const WHOLE: i64 = 2;    // intra 16x16
const PARTS: i64 = 4;    // intra 4x4 or 8x8
const PCM: i64 = 8;
const T8: i64 = 16;
const SKIP: i64 = 32;
const DIRECT: i64 = 64;  // skipped or direct as a whole, in a B slice
const EVEN: i64 = 128;   // one vector for all of it
const QUARTERS: i64 = 1073741824; // none smaller than a quarter of it
// 8 to 13 are the coded block pattern, 16 to 21 the quantizer, 22 to 24 the
// planes with DC, 25 a chroma mode other than 0 and 26 to 29 its direct parts.
// Vectors and references of the second list follow those of the first, this
// many vectors on.
var room4: i64 = 0;
var info: u32[>..] = [];
var cut: u16[>..] = [];
var coded: u16[>..] = [];
struct Border { off: bool = false, own: bool = false, alpha: i64 = 0, beta: i64 = 0, cb: i64 = 0, cr: i64 = 0 }
var borders: Border[>..] = [];

// The row above and the macroblock to the left, in 4x4 blocks.
var up_nz: u8[1536] = [0; 1536];
var left_nz: u8[12] = [0; 12];
var up_mode: u8[512] = [0; 512];
var left_mode: u8[4] = [0; 4];
var up_diff: u32[1024] = [0; 1024];
var left_diff: u32[8] = [0; 8];

// Caches of 5 rows of 8 with the blocks of the macroblock at PLACE and what is
// around it.
const PLACE: u8[16] = [12,13,20,21, 14,15,22,23, 28,29,36,37, 30,31,38,39];
const RASTER: u8[16] = [0,1,4,5, 2,3,6,7, 8,9,12,13, 10,11,14,15];
var nz: u8[128] = [0; 128];
var modes: u8[40] = [0; 40];
var refs: i8[80] = [-1; 80];
var vecs: u32[80] = [0; 80];
var diffs: u32[80] = [0; 80];
var direct_near: u8[40] = [0; 40];
var subs: i64[4] = [0; 4];
var sub_lists: i64[4] = [0; 4];

var coef: i32[416] = [0; 416];
var level: i32[64] = [0; 64];
var spots: u8[64] = [0; 64];
var dq4: i32[4992] = [0; 4992];
var dq8: i32[6656] = [0; 6656];
var lists_now: u8[224] = [0; 224];

var tokens: u16[384] = [0; 384];
var dc_tokens: u8[256] = [0; 256];
var zeros: u8[7680] = [0; 7680];
var dc_zeros: u8[24] = [0; 24];
var runs: u8[48] = [0; 48];
var ready: bool = false;

var rim: u8[1024] = [0; 1024];
var pre0: u8[384] = [0; 384];
var pre1: u8[384] = [0; 384];
var tmp0: u8[264] = [0; 264];
var wide: u64[88] = [0; 88];

inline fn smaller(a: i64, b: i64) -> i64 { return if a < b { a } else { b }; }
inline fn larger(a: i64, b: i64) -> i64 { return if a > b { a } else { b }; }
inline fn limit(v: i64, lo: i64, hi: i64) -> i64 {
    return if v < lo { lo } else if v > hi { hi } else { v };
}
inline fn pixel(v: i64) -> u8 { return limit(v, 0, 255) as! u8; }
inline fn size(v: i64) -> i64 { return if v < 0 { -v } else { v }; }

fn codec(args: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    if args.len != 12 || args[0] != -3 { return 0; }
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
    let flush = data.len == 0 && a[STAMP] == -1;
    if a[ID] == 0 {
        if flush { return 0; }
        serial += 1;
        reset(v, s);
        v.id = serial;
        a[ID] = serial;
    }
    serial += 1;
    v.used = serial;
    if flush || (data.len > 0 && data.len <= 16777216) {
        let made = if flush { -1 } else { units(v, s, data) };
        if made >= -1 {
            let n = if a[MODE] == 1 { film(v, s, a, made, out) } else { single(v, s, a, made, out) };
            if n > 0 { return n; }
        }
    }
    reset(v, s);
    return 0;
}

fn reset(v: Session&, s: Store&) {
    v = Session {};
    s.pix.clear();
    s.mv.clear();
    s.ref.clear();
    s.from.clear();
    s.sps.clear();
    s.pps.clear();
}

fn shown(p: Picture&, s: Store&, a: i64[:], out: u8[:]) -> i64 {
    let ys = stride(p.cols);
    let y = p.at + 64;
    let u = y + ys * p.rows * 16;
    let w = u + (ys >> 1) * p.rows * 8;
    let skip = p.y * ys + p.x;
    let skip_c = (p.y >> 1) * (ys >> 1) + (p.x >> 1);
    ks_vp8::colours(p.colour);
    return ks_vp8::pack(a, out, s.pix[..], p.w, p.h, y + skip, u + skip_c, w + skip_c, ys, ys >> 1);
}
fn single(v: Session&, s: Store&, a: i64[:], made: i64, out: u8[:]) -> i64 {
    a[KEY] = 0;
    // Each packet holds a picture.
    if made < 0 { return 0; }
    let n = shown(v.pool[made], s, a, out);
    // Where it belongs on the screen, and how many can come before it.
    a[KEY] = v.turn * 32 + f.depth;
    return n;
}
// A film knows the place of each picture, so none has to wait for the next.
// Pictures that are to be shown later stay here until they are asked for.
fn film(v: Session&, s: Store&, a: i64[:], made: i64, out: u8[:]) -> i64 {
    let wanted = a[WANTED];
    if made >= 0 { v.pool[made].stamp = a[STAMP]; }
    a[KEY] = 0;
    var found = -1;
    for i in POOL {
        let p = &v.pool[i];
        if p.stamp > 0 && p.stamp < wanted { p.stamp = 0; }
        if p.stamp == wanted && wanted > 0 { found = i; }
    }
    if found < 0 { return 1; }
    let p = &v.pool[found];
    if p.w == a[WIDTH] && p.h == a[HEIGHT] && out.len != p.w * p.h * 4 { return 1; }
    a[STAMP] = wanted;
    let n = shown(p, s, a, out);
    p.stamp = 0;
    return n;
}

// Packets and their units.

// Returns the slot of the picture, -1 for none, -2 for damaged data.
fn units(v: Session&, s: Store&, d: const u8[:]) -> i64 {
    init_tables();
    f.open = false;
    f.bad = false;
    var made = -1;
    var at = start_code(d, 0);
    while at < d.len {
        let next = start_code(d, at);
        var end = if next < d.len || next > d.len { next - 3 } else { d.len };
        if end > d.len { end = d.len; }
        while end > at && d[end - 1] == 0 { end -= 1; }
        if end > at {
            let kind = d[at] & 31;
            let idc: i64 = (d[at] >> 5) & 3;
            if kind == 1 || kind == 5 || kind == 7 || kind == 8 {
                unescape(d[at + 1..end]);
                r.at = 0;
                if kind == 7 { read_sps(s); }
                else if kind == 8 { read_pps(s); }
                else {
                    let n = slice(v, s, kind == 5, idc);
                    if n >= 0 { made = n; }
                }
                if f.bad { return -2; }
            } else if kind == 2 { return -2; }
        }
        at = next;
    }
    if f.open {
        made = finish(v, s);
        if f.bad { return -2; }
    }
    return made;
}
// The place after the next start code, or past the end by one without one.
fn start_code(d: const u8[:], from: i64) -> i64 {
    var i = from;
    while i + 3 <= d.len {
        let third = d[i + 2];
        if third > 1 { i += 3; continue; }
        if third == 1 && d[i] == 0 && d[i + 1] == 0 { return i + 3; }
        i += 1;
    }
    return d.len + 4;
}
fn unescape(d: const u8[:]) {
    bytes.resize(d.len + 24, 0);
    var to = 0;
    var i = 0;
    while i < d.len {
        // Copy up to the next two zeros.
        var j = i;
        while j + 2 < d.len {
            if d[j + 2] > 3 { j += 3; continue; }
            if d[j] == 0 && d[j + 1] == 0 && d[j + 2] == 3 { break; }
            j += 1;
        }
        if j + 2 >= d.len {
            bytes[to..to + d.len - i].copy_from(d[i..]);
            to += d.len - i;
            break;
        }
        bytes[to..to + j + 2 - i].copy_from(d[i..j + 2]);
        to += j + 2 - i;
        i = j + 3;
    }
    bytes[to..to + 24].fill(0);
    r.end = to * 8;
    bytes.resize(to + 24, 0);
}

// Reading bits.

inline fn peek(at: i64) -> u64 {
    let i = at >> 3;
    if i + 8 > bytes.len { return 0; }
    return binary::u64be(bytes[..], i) << ((at & 7) as! u64);
}
fn take(n: i64) -> i64 {
    if n == 0 { return 0; }
    let v = (peek(r.at) >> ((64 - n) as! u64)) as! i64;
    r.at += n;
    if r.at > r.end { f.bad = true; }
    return v;
}
fn flag() -> bool { return take(1) != 0; }
fn ue() -> i64 {
    let v = peek(r.at);
    let z = clz(v | 1) as! i64;
    if z > 28 {
        if z > 32 { f.bad = true; return 0; }
        r.at += z;
        return take(z + 1) - 1;
    }
    r.at += z * 2 + 1;
    if r.at > r.end { f.bad = true; }
    return ((v >> ((63 - z * 2) as! u64)) as! i64) - 1;
}
fn se() -> i64 {
    let v = ue();
    return if (v & 1) != 0 { (v + 1) >> 1 } else { -(v >> 1) };
}
fn check(ok: bool) { if !ok { f.bad = true; } }

// Parameter sets.

fn read_lists(n: i64, lists: u8[:]) -> i64, i64 {
    var own = 0;
    var preset = 0;
    for i in n {
        if !flag() { continue; }
        let small = i < 6;
        let many = if small { 16 } else { 64 };
        let to = if small { i * 16 } else { 96 + (i - 6) * 64 };
        var last = 8;
        var next = 8;
        own |= 1 << i;
        for j in many {
            if next != 0 {
                next = (last + se() + 256) & 255;
                if j == 0 && next == 0 { preset |= 1 << i; own &= ~(1 << i); }
            }
            if next != 0 { last = next; }
            let place: i64 = if small { ZIGZAG4[j & 15] } else { ks_h264_tables::ZIGZAG8[j & 63] };
            lists[to + place] = last as! u8;
        }
    }
    return own, preset;
}

fn read_sps(s: Store&) {
    var p = Sps {};
    let profile = take(8);
    let sets = take(8);
    p.level = take(8);
    if p.level == 11 && (sets & 16) != 0 && profile < 100 { p.level = 9; }
    p.id = ue();
    if p.id > 31 { f.bad = true; return; }
    var deep = false;
    if profile == 100 || profile == 110 || profile == 122 || profile == 244 || profile == 44
        || profile == 83 || profile == 86 || profile == 118 || profile == 128 || profile == 138 {
        let format = ue();
        p.grey = format == 0;
        deep = format > 1;
        if format == 3 { let _ = take(1); }
        if ue() != 0 { deep = true; }
        if ue() != 0 { deep = true; }
        if flag() { deep = true; }
        p.matrix = flag();
        if p.matrix { p.own, p.preset = read_lists(if format == 3 { 12 } else { 8 }, p.lists[..]); }
    }
    // Other sampling or more bits. Only a film that uses the set fails.
    if deep { p.cols = 0; keep_sps(s, p); f.bad = false; return; }
    p.num_bits = ue() + 4;
    p.poc_type = ue();
    check(p.num_bits <= 16 && p.poc_type <= 2);
    if p.poc_type == 0 {
        p.poc_bits = ue() + 4;
        check(p.poc_bits <= 16);
    } else if p.poc_type == 1 {
        p.always_zero = flag();
        p.off_other = se();
        p.off_bottom = se();
        p.cycle = ue();
        if p.cycle > 255 { f.bad = true; return; }
        for i in p.cycle {
            let by = se();
            p.offs[i] = by as! i32;
            p.cycle_sum += by;
        }
    }
    p.refs = ue();
    check(p.refs <= 16);
    let _ = take(1);
    p.cols = ue() + 1;
    p.rows = ue() + 1;
    p.frames_only = flag();
    // Neither are rows of macroblocks from two fields.
    if !p.frames_only { p.rows *= 2; deep = flag(); }
    if deep { p.cols = 0; keep_sps(s, p); f.bad = false; return; }
    p.corners = flag();
    if flag() {
        let over = if p.grey { 1 } else { 2 };
        let up = if p.frames_only { over } else { over * 2 };
        p.left = ue() * over;
        p.right = ue() * over;
        p.top = ue() * up;
        p.bottom = ue() * up;
    }
    check(p.cols <= 129 && p.rows <= 129);
    check(p.left + p.right < p.cols * 16 && p.top + p.bottom < p.rows * 16);
    if f.bad { return; }
    // Large films are in the colours of HD when they don't say.
    p.colour = (p.rows * 16 - p.top - p.bottom >= 720) as i64;
    p.intra_only = (sets & 16) != 0 && (profile == 100 || profile == 110 || profile == 44);
    if flag() { read_vui(p); }
    // Some films end their set early, in what is of no use here.
    f.bad = false;
    keep_sps(s, p);
}
fn read_vui(p: Sps&) {
    if flag() { if take(8) == 255 { let _ = take(32); } }
    if flag() { let _ = take(1); }
    if flag() {
        let _ = take(3);
        let full = take(1);
        // As in Chromium, a description with gaps counts for nothing.
        if flag() {
            let primaries = take(8);
            let transfer = take(8);
            let matrix = take(8);
            if primaries != 2 && transfer != 2 && matrix != 2 && !f.bad { p.colour = (matrix == 1) as i64 + full * 2; }
        } else if full != 0 { p.colour = 2; }
    }
    if flag() { let _ = ue(); let _ = ue(); }
    if flag() { let _ = take(32); let _ = take(32); let _ = take(1); }
    var timed = false;
    for _ in 2 {
        if !flag() { continue; }
        timed = true;
        let n = ue() + 1;
        if n > 32 { f.bad = true; return; }
        let _ = take(8);
        for _ in n { let _ = ue(); let _ = ue(); let _ = take(1); }
        let _ = take(20);
    }
    if timed { let _ = take(1); }
    let _ = take(1);
    if flag() {
        let _ = take(1);
        for _ in 4 { let _ = ue(); }
        let late = ue();
        if !f.bad && late <= 16 { p.late = late; }
    }
}
fn keep_sps(s: Store&, p: Sps&) {
    for i in s.sps.len { if s.sps[i].id == p.id { s.sps[i] = p; f.level_key = -1; return; } }
    s.sps.push(p);
    f.level_key = -1;
}

fn read_pps(s: Store&) {
    var p = Pps {};
    p.id = ue();
    p.sps = ue();
    if p.id > 255 || p.sps > 31 { f.bad = true; return; }
    p.cabac = flag();
    p.extra = flag();
    let groups = ue();
    // Slice groups scatter the macroblocks. Nothing on the web uses them.
    if groups != 0 { f.bad = true; return; }
    p.n0 = ue() + 1;
    p.n1 = ue() + 1;
    p.weighted = flag();
    p.bipred = take(2);
    p.qp = 26 + se();
    let _ = se();
    p.cb = se();
    p.cr = p.cb;
    p.deblock = flag();
    p.confined = flag();
    p.redundant = flag();
    check(p.n0 <= 32 && p.n1 <= 32 && p.bipred < 3 && p.qp >= 0 && p.qp <= 51 && p.cb >= -12 && p.cb <= 12);
    if f.bad { return; }
    // More follows unless only the stop bit is left.
    var last = (r.end >> 3) - 1;
    while last > 0 && bytes[last] == 0 { last -= 1; }
    let stop = last * 8 + 7 - (ctz(bytes[last] as u64 | 256) as! i64);
    if r.at < stop {
        p.t8 = flag();
        p.matrix = flag();
        if p.matrix { p.own, p.preset = read_lists(6 + 2 * (p.t8 as i64), p.lists[..]); }
        p.cr = se();
        check(p.cr >= -12 && p.cr <= 12);
        if f.bad { return; }
    }
    f.level_key = -1;
    for i in s.pps.len { if s.pps[i].id == p.id { s.pps[i] = p; return; } }
    s.pps.push(p);
}

// Quantizer steps of each list (clause 8.5.9), times 2 to the power of qP / 6.
const ZIGZAG4: u8[16] = [0,1,4,8, 5,2,3,6, 9,12,13,10, 7,11,14,15];
const STEP4: u8[18] = [10,16,13, 11,18,14, 13,20,16, 14,23,18, 16,25,20, 18,29,23];
const STEP8: u8[36] = [20,18,32,19,25,24, 22,19,35,21,28,26, 26,23,42,24,33,31,
    28,25,45,26,35,33, 32,28,51,30,40,38, 36,32,58,34,46,43];
fn quantizers(s: Sps&, p: Pps&) {
    for i in 224 { lists_now[i] = 16; }
    if s.matrix { fill_lists(s.own, s.preset, s.lists[..], false); }
    if p.matrix { fill_lists(p.own, p.preset, p.lists[..], s.matrix); }
    for l in 6 {
        for q in 52 {
            for i in 16 {
                let odd = ((i & 1) + ((i >> 2) & 1));
                let step: i64 = STEP4[(q % 6) * 3 + (if odd == 0 { 0 } else if odd == 2 { 1 } else { 2 })];
                dq4[(l * 52 + q) * 16 + i] = ((step * lists_now[l * 16 + i]) << (q / 6)) as! i32;
            }
        }
    }
    for l in 2 {
        for q in 52 {
            for i in 64 {
                let x = i & 7;
                let y = i >> 3;
                let t = if (x & 3) == 0 && (y & 3) == 0 { 0 } else if (x & 1) != 0 && (y & 1) != 0 { 1 }
                    else if (x & 3) == 2 && (y & 3) == 2 { 2 }
                    else if ((x & 3) == 0 && (y & 1) != 0) || ((x & 1) != 0 && (y & 3) == 0) { 3 }
                    else if ((x & 3) == 0 && (y & 3) == 2) || ((x & 3) == 2 && (y & 3) == 0) { 4 } else { 5 };
                let step: i64 = STEP8[(q % 6) * 6 + t];
                dq8[(l * 52 + q) * 64 + i] = ((step * lists_now[96 + l * 64 + i]) << (q / 6)) as! i32;
            }
        }
    }
}
fn fill_lists(own: i64, preset: i64, from: const u8[:], second: bool) {
    for i in 8 {
        let small = i < 6;
        let n = if small { 16 } else { 64 };
        let to = if small { i * 16 } else { 96 + (i - 6) * 64 };
        if (own >> i & 1) != 0 { lists_now[to..to + n].copy_from(from[to..to + n]); continue; }
        if (preset >> i & 1) == 0 {
            // Without its own list, one is as the list before it, and the
            // first ones are as in the other set or as the default.
            if small && i % 3 != 0 {
                for j in 16 { lists_now[to + j] = lists_now[to - 16 + j]; }
                continue;
            }
            if second { continue; }
        }
        if small {
            let d = (i / 3) * 16;
            lists_now[to..to + 16].copy_from(ks_h264_tables::FLAT4[d..d + 16]);
        } else {
            let d = (i - 6) * 64;
            lists_now[to..to + 64].copy_from(ks_h264_tables::FLAT8[d..d + 64]);
        }
    }
}

// Pictures.

fn stride(cols: i64) -> i64 {
    // Wider than the picture, so that eight pixels can be read at any place,
    // and rows of wide pictures don't share cache lines.
    return ((cols * 16 + 63) & -64) + 64;
}
fn take_picture(v: Session&, s: Store&, p: Sps&) -> i64 {
    var free = -1;
    var last = -1;
    for i in POOL {
        var used = false;
        for j in v.n_kept { if v.kept[j].slot == i { used = true; } }
        if used { continue; }
        if v.pool[i].stamp == 0 { if free < 0 || (v.pool[free].room == 0 && v.pool[i].room != 0) { free = i; } }
        else if last < 0 || v.pool[i].stamp > v.pool[last].stamp { last = i; }
    }
    if free < 0 { free = last; }
    if free < 0 { f.bad = true; return 0; }
    let q = &v.pool[free];
    // In units of the pixels of a macroblock, which is more than there are.
    let need = (stride(p.cols) * p.rows * 24 + 255) >> 8;
    if q.room < need {
        q.room = need;
        q.at = s.pix.len;
        q.m = s.ref.len / 8;
        s.pix.resize(q.at + need * 256 + 256, 0);
        s.mv.resize((q.m + q.room) * 32, 0);
        s.ref.resize((q.m + q.room) * 8, -1);
        s.from.resize((q.m + q.room) * 8, 255);
    }
    q.stamp = 0;
    q.cols = p.cols;
    q.rows = p.rows;
    q.x = p.left;
    q.y = p.top;
    q.w = p.cols * 16 - p.left - p.right;
    q.h = p.rows * 16 - p.top - p.bottom;
    q.colour = p.colour;
    q.grey = p.grey;
    return free;
}

// Slices.

fn slice(v: Session&, s: Store&, idr: bool, idc: i64) -> i64 {
    let first = ue();
    let kind = ue() % 5;
    let pid = ue();
    var pi = -1;
    for i in s.pps.len { if s.pps[i].id == pid { pi = i; } }
    if pi < 0 || kind > 2 || f.bad { f.bad = true; return -1; }
    let p = s.pps[pi];
    var si = -1;
    for i in s.sps.len { if s.sps[i].id == p.sps { si = i; } }
    if si < 0 || s.sps[si].cols == 0 { f.bad = true; return -1; }
    let q = s.sps[si];
    let num = take(q.num_bits);
    // Interlaced pictures aren't supported.
    if !q.frames_only && flag() { f.bad = true; return -1; }
    if idr { let _ = ue(); }
    var lsb = 0;
    var delta = 0;
    var delta0 = 0;
    if q.poc_type == 0 {
        lsb = take(q.poc_bits);
        if p.extra { delta = se(); }
    } else if q.poc_type == 1 && !q.always_zero {
        delta0 = se();
        if p.extra { delta = se(); }
    }
    if p.redundant && ue() > 0 { return -1; }
    if f.bad { return -1; }
    var made = -1;
    if f.open && (num != f.num || idr != f.idr || (idc == 0) != (f.ref_idc == 0)
        || lsb != f.lsb || delta != f.delta || delta0 != f.delta0) {
        made = finish(v, s);
        if f.bad { return -1; }
    }
    if !f.open {
        f.idr = idr; f.ref_idc = idc; f.num = num; f.lsb = lsb; f.delta = delta; f.delta0 = delta0;
        begin(v, s, q);
        if f.bad { return -1; }
    }
    if first >= f.all || q.cols != f.cols || q.rows != f.rows { f.bad = true; return -1; }

    h.kind = kind;
    h.spatial = kind == 1 && flag();
    h.n0 = p.n0;
    h.n1 = p.n1;
    if kind != 2 {
        if flag() {
            h.n0 = ue() + 1;
            if kind == 1 { h.n1 = ue() + 1; }
        }
        if h.n0 > 32 || h.n1 > 32 { f.bad = true; return -1; }
    } else { h.n0 = 0; }
    if kind != 1 { h.n1 = 0; }
    h.corners = q.corners;
    h.t8 = p.t8;
    h.confined = p.confined;
    if kind != 2 {
        ref_lists(v);
        if f.bad { return -1; }
        for i in 64 {
            if list_slot[i] < 0 || i >= 32 + h.n1 || (i < 32 && i >= h.n0) { continue; }
            let e = v.pool[list_slot[i]];
            if e.cols != f.cols || e.rows != f.rows { f.bad = true; return -1; }
            list_at[i] = e.at + 64;
        }
    }
    if f.bad { return -1; }
    h.weights = 0;
    if kind == 0 && p.weighted { h.weights = 1; }
    if kind == 1 { h.weights = p.bipred; }
    if h.weights == 1 { read_weights(kind == 1); }
    f.n_mark = 0;
    if idc != 0 {
        if idr {
            let _ = take(1);
            f.long_idr = flag();
        } else if flag() {
            while !f.bad {
                let op = ue();
                if op == 0 { break; }
                if op > 6 || f.n_mark >= 32 { f.bad = true; break; }
                marks[f.n_mark * 3] = op;
                marks[f.n_mark * 3 + 1] = if op == 5 { 0 } else { ue() };
                marks[f.n_mark * 3 + 2] = if op == 3 { ue() } else { 0 };
                f.n_mark += 1;
            }
        } else { f.n_mark = -1; }
    }
    h.cabac = p.cabac;
    var init = 0;
    if p.cabac && kind != 2 {
        init = ue() + 1;
        if init > 3 { f.bad = true; return -1; }
    }
    h.qp = p.qp + se();
    if h.qp < 0 || h.qp > 51 { f.bad = true; return -1; }
    h.cb = p.cb;
    h.cr = p.cr;
    var edge = Border { cb: p.cb, cr: p.cr };
    if p.deblock {
        let how = ue();
        edge.off = how == 1;
        edge.own = how == 2;
        if how != 1 {
            edge.alpha = se() * 2;
            edge.beta = se() * 2;
        }
        check(how < 3 && edge.alpha >= -12 && edge.alpha <= 12 && edge.beta >= -12 && edge.beta <= 12);
    }
    if f.bad || f.slices >= 65000 { f.bad = true; return -1; }
    f.slices += 1;
    h.id = f.slices;
    borders.push(edge);
    let key = (v.id * 256 + pi) * 32 + si;
    if f.level_key != key { quantizers(q, p); f.level_key = key; }
    if kind == 1 { prepare_direct(v, s); }
    macroblocks(s, first, init);
    return made;
}

fn begin(v: Session&, s: Store&, q: Sps&) {
    if q.cols > 128 || q.rows > 128 { f.bad = true; return; }
    if f.idr || q.cols != v.cols || q.rows != v.rows {
        if !f.idr && v.started { v.n_kept = 0; }
        if f.idr { v.n_kept = 0; }
        if q.cols != v.cols || q.rows != v.rows {
            var waits = false;
            for i in POOL { if v.pool[i].stamp != 0 { waits = true; } }
            if !waits {
                for i in POOL { v.pool[i] = Picture {}; }
                s.pix.clear();
                s.mv.clear();
                s.ref.clear();
                s.from.clear();
            }
        }
        v.cols = q.cols;
        v.rows = q.rows;
    }
    f.max_num = 1 << q.num_bits;
    f.refs = q.refs;
    f.five = false;
    if f.idr { v.prev_ref_num = 0; }
    else if v.started && f.num != v.prev_ref_num && f.num != ((v.prev_ref_num + 1) & (f.max_num - 1)) {
        fill_gap(v, q);
    }
    order(v, q);
    f.slot = take_picture(v, s, q);
    if f.bad { return; }
    v.started = true;
    let p = v.pool[f.slot];
    f.open = true;
    f.cols = q.cols;
    f.rows = q.rows;
    f.all = q.cols * q.rows;
    room4 = f.all * 16;
    f.done = 0;
    f.slices = 0;
    f.grey = q.grey;
    f.ys = stride(q.cols);
    f.y0 = p.at + 64;
    f.u0 = f.y0 + f.ys * f.rows * 16;
    f.v0 = f.u0 + (f.ys >> 1) * f.rows * 8;
    f.m0 = p.m;
    if q.grey { s.pix[f.u0..f.u0 + f.ys * f.rows * 8].fill(128); }
    info.resize(f.all, 0);
    cut.resize(f.all, 0);
    coded.resize(f.all, 0);
    cut[..].fill(0);
    borders.clear();
    coef[..].fill(0);
    f.depth = if q.late >= 0 { q.late } else if q.poc_type == 2 || q.intra_only { 0 } else { most_kept(q) };
}
// How many pictures of this size the level can hold (table A-1).
fn most_kept(q: Sps&) -> i64 {
    let most = match q.level {
        9 => 396, 10 => 396, 11 => 900, 12 => 2376, 13 => 2376, 20 => 2376, 21 => 4752, 22 => 8100,
        30 => 8100, 31 => 18000, 32 => 20480, 40 => 32768, 41 => 32768, 42 => 34816, 50 => 110400,
        51 => 184320, 52 => 184320, _ => 696320,
    };
    return smaller(16, most / (q.cols * q.rows));
}

// Clause 8.2.1: the order of pictures on the screen.
fn order(v: Session&, q: Sps&) {
    var top = 0;
    var bottom = 0;
    f.offset = 0;
    if q.poc_type == 0 {
        if f.idr { v.prev_msb = 0; v.prev_lsb = 0; }
        let most = 1 << q.poc_bits;
        f.msb = if f.lsb < v.prev_lsb && v.prev_lsb - f.lsb >= most / 2 { v.prev_msb + most }
            else if f.lsb > v.prev_lsb && f.lsb - v.prev_lsb > most / 2 { v.prev_msb - most }
            else { v.prev_msb };
        top = f.msb + f.lsb;
        bottom = top + f.delta;
    } else {
        let before = if v.prev_five { 0 } else { v.prev_offset };
        f.offset = if f.idr { 0 } else if v.prev_num > f.num { before + f.max_num } else { before };
        if q.poc_type == 1 {
            var n = if q.cycle != 0 { f.offset + f.num } else { 0 };
            if f.ref_idc == 0 && n > 0 { n -= 1; }
            var want = 0;
            if n > 0 {
                want = (n - 1) / q.cycle * q.cycle_sum;
                for i in (n - 1) % q.cycle + 1 { want += q.offs[i & 255]; }
            }
            if f.ref_idc == 0 { want += q.off_other; }
            top = want + f.delta0;
            bottom = top + q.off_bottom + f.delta;
        } else {
            top = if f.idr { 0 } else { 2 * (f.offset + f.num) - (f.ref_idc == 0) as i64 };
            bottom = top;
        }
    }
    f.poc = smaller(top, bottom);
    f.top = top - f.poc;
    if f.idr { v.order_from = v.order_most + 65536; }
}

// Pictures that were left out on purpose, or lost.
fn fill_gap(v: Session&, q: Sps&) {
    if v.n_kept == 0 { return; }
    var last = 0;
    for i in v.n_kept { if v.kept[i].num == v.prev_ref_num && !v.kept[i].long { last = i; } }
    let like = v.kept[last];
    var num = (v.prev_ref_num + 1) & (f.max_num - 1);
    let missing = (f.num - num + f.max_num) & (f.max_num - 1);
    if missing > 16 { num = (f.num - 16 + f.max_num) & (f.max_num - 1); }
    while num != f.num {
        slide(v, num);
        if v.n_kept < 17 {
            v.kept[v.n_kept] = Kept { slot: like.slot, num: num, poc: like.poc, gone: true };
            v.n_kept += 1;
        }
        if num < v.prev_num { v.prev_offset += f.max_num; }
        v.prev_num = num;
        v.prev_ref_num = num;
        num = (num + 1) & (f.max_num - 1);
    }
}
fn drop(v: Session&, i: i64) {
    for j in i..v.n_kept - 1 { v.kept[j] = v.kept[j + 1]; }
    v.n_kept -= 1;
}
fn wrap(v: Session&, num: i64) {
    for i in v.n_kept {
        let e = &v.kept[i];
        e.wrap = if e.num > num { e.num - f.max_num } else { e.num };
    }
}
fn slide(v: Session&, num: i64) {
    wrap(v, num);
    while v.n_kept >= larger(f.refs, 1) {
        var old = -1;
        for i in v.n_kept {
            if !v.kept[i].long && (old < 0 || v.kept[i].wrap < v.kept[old].wrap) { old = i; }
        }
        if old < 0 { old = 0; }
        drop(v, old);
    }
}

// Ends a picture: smooths its edges and decides what is kept (clause 8.2.5).
fn finish(v: Session&, s: Store&) -> i64 {
    f.open = false;
    if f.done != f.all { f.bad = true; return -1; }
    deblock(s);
    if f.ref_idc != 0 {
        var long = false;
        var place = 0;
        if f.idr { v.n_kept = 0; long = f.long_idr; }
        else if f.n_mark < 0 { slide(v, f.num); }
        else { long, place = mark(v); }
        if v.n_kept >= larger(f.refs, 1) { slide(v, f.num); }
        v.kept[v.n_kept] = Kept { slot: f.slot, num: f.num, poc: f.poc, long: long, place: place };
        v.n_kept += 1;
        v.prev_ref_num = f.num;
        v.prev_msb = f.msb;
        v.prev_lsb = f.lsb;
        if f.five { v.prev_msb = 0; v.prev_lsb = f.top; }
    }
    v.prev_num = f.num;
    v.prev_offset = f.offset;
    v.prev_five = f.five;
    let turn = v.order_from + f.poc;
    if turn > v.order_most { v.order_most = turn; }
    v.turn = turn;
    return f.slot;
}
fn mark(v: Session&) -> bool, i64 {
    var long = false;
    var place = 0;
    wrap(v, f.num);
    for i in f.n_mark {
        let op = marks[i * 3];
        let a = marks[i * 3 + 1];
        let b = marks[i * 3 + 2];
        if op == 1 || op == 3 {
            for j in v.n_kept {
                if v.kept[j].long || v.kept[j].wrap != f.num - a - 1 { continue; }
                if op == 1 { drop(v, j); break; }
                let slot = v.kept[j].slot;
                v.kept[j].long = true;
                v.kept[j].place = b;
                for n in v.n_kept { if n != j && v.kept[n].long && v.kept[n].place == b { drop(v, n); break; } }
                break;
            }
        } else if op == 2 {
            for j in v.n_kept { if v.kept[j].long && v.kept[j].place == a { drop(v, j); break; } }
        } else if op == 4 {
            var j = v.n_kept - 1;
            while j >= 0 { if v.kept[j].long && v.kept[j].place >= a { drop(v, j); } j -= 1; }
        } else if op == 5 {
            v.n_kept = 0;
            // The picture counts as if it came first.
            v.order_from = v.order_most + 65536;
            f.poc = 0;
            f.num = 0;
            f.offset = 0;
            f.five = true;
        } else {
            for j in v.n_kept { if v.kept[j].long && v.kept[j].place == a { drop(v, j); break; } }
            long = true;
            place = a;
        }
    }
    return long, place;
}

// Clause 8.2.4: which pictures the indices of a slice stand for.
fn ref_lists(v: Session&) {
    list_slot[..].fill(-1);
    wrap(v, f.num);
    let n = v.n_kept;
    var turn: i64[36] = [-1; 36];
    for l in 1 + (h.kind == 1) as i64 {
        var many = 0;
        // Short-term pictures: the latest first, or for B slices the closest
        // before and then after, the other way round for the second list.
        for pass in 2 {
            if h.kind == 0 && pass == 1 { break; }
            while many < n {
                var best = -1;
                for i in n {
                    let e = v.kept[i];
                    if e.long { continue; }
                    var used = false;
                    for j in many { if turn[j] == i { used = true; } }
                    if used { continue; }
                    if h.kind == 0 { if best < 0 || e.wrap > v.kept[best].wrap { best = i; } continue; }
                    let before = e.poc < f.poc;
                    if before != (pass == l) { continue; }
                    if best < 0 || (e.poc > v.kept[best].poc) == before { best = i; }
                }
                if best < 0 { break; }
                turn[many] = best;
                many += 1;
            }
        }
        while many < n {
            var best = -1;
            for i in n {
                let e = v.kept[i];
                if !e.long { continue; }
                var used = false;
                for j in many { if turn[j] == i { used = true; } }
                if !used && (best < 0 || e.place < v.kept[best].place) { best = i; }
            }
            if best < 0 { break; }
            turn[many] = best;
            many += 1;
        }
        if l == 1 && many > 1 {
            var same = true;
            for i in smaller(many, 32) { if turn[i] != list_kept[i] { same = false; } }
            if same { let t = turn[0]; turn[0] = turn[1]; turn[1] = t; }
        }
        // The changes come after both, because the first list was compared
        // as it was before them.
        for i in smaller(many, 32) { set_ref(v, l * 32 + i, turn[i]); }
    }
    for l in 1 + (h.kind == 1) as i64 {
        if !flag() { continue; }
        let count = if l == 0 { h.n0 } else { h.n1 };
        var now = f.num;
        var at = 0;
        while !f.bad {
            let op = ue();
            if op == 3 { break; }
            if op > 3 || at >= count { f.bad = true; return; }
            let by = ue();
            var found = -1;
            if op < 2 {
                now += if op == 0 { -by - 1 } else { by + 1 };
                now &= f.max_num - 1;
                let num = if now > f.num { now - f.max_num } else { now };
                for i in n { if !v.kept[i].long && v.kept[i].wrap == num { found = i; } }
            } else {
                for i in n { if v.kept[i].long && v.kept[i].place == by { found = i; } }
            }
            // A lost picture. The nearest thing is the one that is there.
            if found < 0 { at += 1; continue; }
            let e = v.kept[found];
            // Move the others up, over the place that this one had.
            var to = at;
            var i = at;
            var carry_slot = e.slot; var carry_poc = e.poc; var carry_long: i64 = e.long as i64; var carry = found;
            while i < count {
                let b = l * 32 + i;
                let s0 = list_slot[b]; let p0 = list_poc[b]; let l0: i64 = list_long[b]; let k0 = list_kept[b];
                list_slot[b] = carry_slot; list_poc[b] = carry_poc; list_long[b] = carry_long as! u8; list_kept[b] = carry;
                if s0 >= 0 && k0 == found { break; }
                carry_slot = s0; carry_poc = p0; carry_long = l0; carry = k0;
                i += 1;
            }
            at += 1;
        }
    }
    // An index without a picture stands for the first one that is there.
    for l in 2 {
        let count = if l == 0 { h.n0 } else if h.kind == 1 { h.n1 } else { 0 };
        for i in count {
            if list_slot[l * 32 + i] >= 0 { continue; }
            if n == 0 { f.bad = true; return; }
            set_ref(v, l * 32 + i, if list_slot[l * 32] >= 0 { list_kept[l * 32] } else { n - 1 });
        }
    }
}
var list_kept: i64[64] = [0; 64];
fn set_ref(v: Session&, at: i64, i: i64) {
    let e = v.kept[i];
    list_slot[at] = e.slot;
    list_poc[at] = e.poc;
    list_long[at] = e.long as! u8;
    list_kept[at] = i;
}

fn read_weights(two: bool) {
    h.log_y = ue();
    h.log_c = if f.grey { 0 } else { ue() };
    check(h.log_y < 8 && h.log_c < 8);
    if f.bad { return; }
    for l in 1 + two as i64 {
        for i in if l == 0 { h.n0 } else { h.n1 } {
            let e = l * 32 + i;
            let w = e * 6;
            weight[w] = 1 << h.log_y;
            weight[w + 1] = 0;
            for p in 1..3 { weight[w + p * 2] = 1 << h.log_c; weight[w + p * 2 + 1] = 0; }
            var on = 0;
            if flag() { on = 1; weight[w] = se(); weight[w + 1] = se(); }
            if !f.grey && flag() {
                on |= 2;
                for p in 1..3 { weight[w + p * 2] = se(); weight[w + p * 2 + 1] = se(); }
            }
            for p in 3 {
                check(weight[w + p * 2] >= -128 && weight[w + p * 2] <= 128 && size(weight[w + p * 2 + 1]) <= 128);
            }
            weighs[e] = on as! u8;
        }
    }
}

// What direct prediction and implicit weights need to know of the distances
// between pictures (clauses 8.4.1.2.3 and 8.4.2.3.1).
fn prepare_direct(v: Session&, s: Store&) {
    if list_slot[32] < 0 { f.bad = true; return; }
    let col = v.pool[list_slot[32]];
    if col.cols != f.cols || col.rows != f.rows { f.bad = true; return; }
    h.col_m = col.m;
    h.col_long = list_long[32] != 0;
    slot_index[..].fill(-1);
    for i in h.n0 {
        let slot = list_slot[i];
        if slot >= 0 && slot_index[slot] < 0 { slot_index[slot] = i; }
        let d, _ = distance(i, 0);
        scale[i] = d;
    }
    if h.weights != 2 { return; }
    for i in h.n0 {
        for j in h.n1 {
            let d, plain = distance(i, j);
            let w = d >> 2;
            implicit[i * 32 + j] = if plain || list_long[32 + j] != 0 || w < -64 || w > 128 { 32 } else { w };
        }
    }
}
fn distance(i: i64, j: i64) -> i64, bool {
    let from = list_poc[i];
    let tb = limit(f.poc - from, -128, 127);
    let td = limit(list_poc[32 + j] - from, -128, 127);
    if td == 0 || list_long[i] != 0 { return 256, true; }
    let tx = (16384 + size(td / 2)) / td;
    return limit((tb * tx + 32) >> 6, -1024, 1023), false;
}

// Macroblocks.

fn macroblocks(s: Store&, first: i64, init: i64) {
    var at = first;
    h.dqp = 0;
    if h.cabac {
        r.at = (r.at + 7) & -8;
        start_states(init);
        open_coder(r.at >> 3);
        while true {
            if at >= f.all { f.bad = true; return; }
            enter(at);
            var skipped = false;
            if h.kind != 2 { skipped = read_skip() != 0; }
            if skipped { skip(s); h.dqp = 0; } else { macroblock(s); }
            if f.bad || c.at - (c.n >> 3) > c.end + 8 { f.bad = true; return; }
            at += 1;
            if last_one() { return; }
        }
    }
    while true {
        if h.kind != 2 {
            var run = ue();
            if run > f.all - at { f.bad = true; return; }
            while run > 0 { enter(at); skip(s); at += 1; run -= 1; }
            if !more_data() { return; }
        }
        if at >= f.all { f.bad = true; return; }
        enter(at);
        macroblock(s);
        if f.bad || r.at > r.end { f.bad = true; return; }
        at += 1;
        if !more_data() { return; }
    }
}
fn more_data() -> bool {
    if r.at + 8 < r.end { return true; }
    if r.at >= r.end { return false; }
    // Is there more than the stop bit and zeros?
    let left = r.end - r.at;
    let v = peek(r.at) >> ((64 - left) as! u64);
    return v != 0 && v != (1 << (left - 1)) as! u64;
}

fn enter(at: i64) {
    let x = at % f.cols;
    k = Block { x: x, y: at / f.cols, at: at };
    if cut[at] == 0 { f.done += 1; }
    cut[at] = h.id as! u16;
    if x > 0 && cut[at - 1] == h.id { k.left = true; k.left_word = info[at - 1]; }
    if k.y > 0 {
        let up = at - f.cols;
        if cut[up] == h.id { k.up = true; k.up_word = info[up]; }
        if x > 0 && cut[up - 1] == h.id { k.corner = true; }
        if x + 1 < f.cols && cut[up + 1] == h.id { k.right = true; }
    }
}

// The last thing about a macroblock: what later ones need of it.
fn leave(kind: i64) {
    var word = kind;
    if k.shape != 3 || (subs[0] | subs[1] | subs[2] | subs[3]) == 0 { word |= QUARTERS; }
    info[k.at] = (word | (k.cbp << 8) | (h.qp << 16) | (k.dc << 22)) as! u32;
    coded[k.at] = k.filled as! u16;
}

fn skip(s: Store&) {
    k.direct = 0;
    var word = SKIP;
    if h.kind == 1 {
        word |= DIRECT | (15 << 26);
        vectors_near(s);
        k.shape = 3;
        k.direct = 15;
        direct(s, 15);
        if even() { word |= EVEN; }
    } else {
        vectors_near(s);
        k.shape = 0;
        let a: i64 = refs[11];
        let b: i64 = refs[4];
        var v: u32 = 0;
        if a != -2 && b != -2 && !(a == 0 && vecs[11] == 0) && !(b == 0 && vecs[4] == 0) { v = guess(0, 12, 4, 0); }
        fill_part(0, 0, 0, 4, 4, 0, v);
        word |= EVEN;
    }
    keep_vectors(s);
    inter(s);
    let x = k.x * 4;
    if h.cabac {
        up_diff[x..x + 4].fill(0);
        up_diff[512 + x..516 + x].fill(0);
        left_diff[..].fill(0);
    }
    clear_near();
    leave(word);
}
fn clear_near() {
    let x = k.x * 4;
    up_nz[x..x + 4].fill(0);
    up_nz[512 + x..514 + x].fill(0);
    up_nz[1024 + x..1026 + x].fill(0);
    left_nz[..].fill(0);
    let mode: u8 = if h.confined { 255 } else { 2 };
    up_mode[x..x + 4].fill(mode);
    left_mode[..].fill(mode);
}

fn macroblock(s: Store&) {
    var word = 0;
    var t = 0;
    var four = false;
    var list = 0; // which lists each part of a B macroblock uses
    if h.kind == 2 {
        k.intra = true;
        t = if h.cabac { read_intra_type(3, true) } else { ue() };
    } else if h.kind == 0 {
        t = if h.cabac { read_p_type() } else { ue() };
        if t >= 5 { k.intra = true; t -= 5; }
        else if t < 3 { k.shape = t; list = 5; }
        else { k.shape = 3; k.first = t == 4; }
    } else {
        t = if h.cabac { read_b_type() } else { ue() };
        if t >= 23 { k.intra = true; t -= 23; }
        else if t == 0 { k.shape = 3; k.direct = 15; word |= DIRECT; }
        else if t == 22 { k.shape = 3; }
        else { list = B_LISTS[t & 31]; k.shape = if t < 4 { 0 } else { 1 + (t & 1) }; }
    }
    if k.intra {
        if t > 25 || f.bad { f.bad = true; return; }
        if t == 25 { raw(s); return; }
    }
    let x4 = k.x * 4;
    if k.intra {
        word |= INTRA;
        k.pl = k.left && (!h.confined || (k.left_word & INTRA) != 0);
        k.pu = k.up && (!h.confined || (k.up_word & INTRA) != 0);
        k.pc = k.corner && (!h.confined || (info[k.at - f.cols - 1] & INTRA) != 0);
        k.pr = k.right && (!h.confined || (info[k.at - f.cols + 1] & INTRA) != 0);
        if t == 0 {
            word |= PARTS;
            if h.t8 { k.t8 = read_t8(); }
            read_modes();
        } else {
            word |= WHOLE;
            k.whole = 1 + ((t - 1) & 3);
            k.cbp = (((t - 1) / 4 % 3) << 4) | (if t > 12 { 15 } else { 0 });
            up_mode[x4..x4 + 4].fill(2);
            left_mode[..].fill(2);
        }
        if !f.grey {
            k.chroma = if h.cabac { read_chroma_mode() } else { ue() };
            if k.chroma > 3 { f.bad = true; return; }
            if k.chroma != 0 { word |= 1 << 25; }
        }
        no_vectors(s);
        if h.cabac {
            up_diff[x4..x4 + 4].fill(0);
            up_diff[512 + x4..516 + x4].fill(0);
            left_diff[..].fill(0);
        }
    } else {
        vectors_near(s);
        if h.cabac { diffs_near(); }
        if k.direct == 15 { direct(s, 15); }
        else if k.shape == 3 { parts_of_four(s); }
        else { parts(list); }
        if f.bad { return; }
        four = k.shape == 3;
        if even() { word |= EVEN; }
        word |= k.direct << 26;
        keep_vectors(s);
        if h.cabac { keep_diffs(); }
        let mode: u8 = if h.confined { 255 } else { 2 };
        up_mode[x4..x4 + 4].fill(mode);
        left_mode[..].fill(mode);
    }
    if k.whole == 0 {
        k.cbp = if h.cabac { read_pattern() } else {
            let n = ue();
            if n > (if f.grey { 15 } else { 47 }) { f.bad = true; return; }
            let i = n + (if f.grey { 48 } else { 0 });
            if k.intra { ks_h264_tables::CBP_INTRA[i & 63] } else { ks_h264_tables::CBP_INTER[i & 63] }
        };
        if !k.intra && (k.cbp & 15) != 0 && h.t8 {
            var may = true;
            if four {
                for i in 4 {
                    if (k.direct >> i & 1) != 0 { if !h.corners { may = false; } }
                    else if subs[i] != 0 { may = false; }
                }
            }
            if may { k.t8 = read_t8(); }
        }
    }
    if k.t8 { word |= T8; }
    if k.cbp != 0 || k.whole != 0 {
        let by = if h.cabac { read_dqp() } else { se() };
        if by < -26 || by > 25 { f.bad = true; return; }
        h.dqp = by;
        h.qp = (h.qp + by + 52) % 52;
        coefficients();
    } else {
        h.dqp = 0;
        let x = x4;
        up_nz[x..x + 4].fill(0);
        up_nz[512 + x..514 + x].fill(0);
        up_nz[1024 + x..1026 + x].fill(0);
        left_nz[..].fill(0);
    }
    if f.bad { return; }
    leave(word);
    if k.intra { intra(s.pix[..]); } else { inter(s); if (k.cbp & 15) != 0 { add_luma(s.pix[..]); } }
    if !f.grey {
        if k.intra { intra_chroma(s.pix[..]); }
        if (k.cbp >> 4) != 0 { add_chroma(s.pix[..]); }
    }
}
// For each B type, the lists of its first part and, two bits on, of its second.
const B_LISTS: u8[32] = [0, 1,2,3, 5,5, 10,10, 9,9, 6,6, 13,13, 14,14, 7,7, 11,11, 15,15, 0,0,0,0,0,0,0,0,0,0];

fn raw(s: Store&) {
    if h.cabac {
        // The coder has read nine bits more than it has used.
        let at = c.at * 8 - c.n;
        r.at = (at + 7) & -8;
    } else { r.at = (r.at + 7) & -8; }
    let from = r.at >> 3;
    let n = if f.grey { 256 } else { 384 };
    if from + n > (r.end >> 3) { f.bad = true; return; }
    let y = f.y0 + k.y * 16 * f.ys + k.x * 16;
    for i in 16 { s.pix[y + i * f.ys..y + i * f.ys + 16].copy_from(bytes[from + i * 16..from + i * 16 + 16]); }
    if !f.grey {
        let cs = f.ys >> 1;
        let d = k.y * 8 * cs + k.x * 8;
        for i in 8 {
            s.pix[f.u0 + d + i * cs..f.u0 + d + i * cs + 8].copy_from(bytes[from + 256 + i * 8..from + 264 + i * 8]);
            s.pix[f.v0 + d + i * cs..f.v0 + d + i * cs + 8].copy_from(bytes[from + 320 + i * 8..from + 328 + i * 8]);
        }
    }
    r.at += n * 8;
    if h.cabac { open_coder(r.at >> 3); }
    no_vectors(s);
    let x = k.x * 4;
    up_nz[x..x + 4].fill(16);
    up_nz[512 + x..514 + x].fill(16);
    up_nz[1024 + x..1026 + x].fill(16);
    left_nz[..].fill(16);
    up_mode[x..x + 4].fill(2);
    left_mode[..].fill(2);
    up_diff[x..x + 4].fill(0);
    up_diff[512 + x..516 + x].fill(0);
    left_diff[..].fill(0);
    k.cbp = 47;
    k.dc = 7;
    k.filled = 0xFFFF;
    h.dqp = 0;
    // Its edges are smoothed as with the finest quantizer.
    let qp = h.qp;
    h.qp = 0;
    leave(INTRA | PCM);
    h.qp = qp;
}

fn read_t8() -> bool {
    if !h.cabac { return flag(); }
    return bin(399 + ((k.left_word >> 4) & 1) + ((k.up_word >> 4) & 1)) != 0;
}

fn read_modes() {
    let x4 = k.x * 4;
    for i in 4 {
        modes[4 + i] = if k.up { up_mode[x4 + i] } else { 255 };
        modes[11 + i * 8] = if k.left { left_mode[i] } else { 255 };
    }
    var i = 0;
    while i < 16 {
        let p: i64 = PLACE[i];
        let a: i64 = modes[p - 1];
        let b: i64 = modes[p - 8];
        let near = if a == 255 || b == 255 { 2 } else { smaller(a, b) };
        var m = near;
        if h.cabac {
            if bin(68) == 0 {
                m = bin(69);
                m += bin(69) * 2;
                m += bin(69) * 4;
                if m >= near { m += 1; }
            }
        } else if !flag() {
            m = take(3);
            if m >= near { m += 1; }
        }
        modes[p] = m as! u8;
        if k.t8 {
            modes[p + 1] = m as! u8;
            modes[p + 8] = m as! u8;
            modes[p + 9] = m as! u8;
            i += 4;
        } else { i += 1; }
    }
    for i in 4 {
        up_mode[x4 + i] = modes[36 + i];
        left_mode[i] = modes[15 + i * 8];
    }
}

// Vectors.

inline fn vx(v: u32) -> i64 { return (v as i64) << 48 >> 48; }
inline fn vy(v: u32) -> i64 { return (v as i64) << 32 >> 48; }
inline fn vec(x: i64, y: i64) -> u32 { return ((x & 0xFFFF) | ((y & 0xFFFF) << 16)) as! u32; }
inline fn middle(a: i64, b: i64, d: i64) -> i64 {
    return larger(smaller(a, b), smaller(larger(a, b), d));
}

// Brings the vectors around the macroblock into the caches.
fn vectors_near(s: Store&) {
    let w4 = f.cols * 4;
    let w2 = f.cols * 2;
    let m = f.m0 * 32 + k.y * 4 * w4 + k.x * 4;
    let q = f.m0 * 8 + k.y * 2 * w2 + k.x * 2;
    for l in 1 + (h.kind == 1) as i64 {
        let o = l * 40;
        let mv = m + l * room4;
        let rf = q + l * (room4 >> 2);
        if k.up {
            for i in 4 { vecs[o + 4 + i] = s.mv[mv - w4 + i]; refs[o + 4 + i] = s.ref[rf - w2 + (i >> 1)]; }
        } else { for i in 4 { refs[o + 4 + i] = -2; vecs[o + 4 + i] = 0; } }
        if k.left {
            for i in 4 { vecs[o + 11 + i * 8] = s.mv[mv - 1 + i * w4]; refs[o + 11 + i * 8] = s.ref[rf - 1 + (i >> 1) * w2]; }
        } else { for i in 4 { refs[o + 11 + i * 8] = -2; vecs[o + 11 + i * 8] = 0; } }
        if k.corner { vecs[o + 3] = s.mv[mv - w4 - 1]; refs[o + 3] = s.ref[rf - w2 - 1]; }
        else { refs[o + 3] = -2; vecs[o + 3] = 0; }
        if k.right { vecs[o + 8] = s.mv[mv - w4 + 4]; refs[o + 8] = s.ref[rf - w2 + 2]; }
        else { refs[o + 8] = -2; vecs[o + 8] = 0; }
    }
    if h.kind == 0 { for i in 4 { refs[52 + i * 8] = -1; refs[53 + i * 8] = -1; refs[54 + i * 8] = -1; refs[55 + i * 8] = -1; } }
}
fn keep_vectors(s: Store&) {
    let w4 = f.cols * 4;
    let w2 = f.cols * 2;
    let m = f.m0 * 32 + k.y * 4 * w4 + k.x * 4;
    let q = f.m0 * 8 + k.y * 2 * w2 + k.x * 2;
    for l in 2 {
        let o = l * 40;
        let rf = q + l * (room4 >> 2);
        for i in 4 {
            let e: i64 = refs[o + 12 + (i & 1) * 2 + (i >> 1) * 16];
            let to = rf + (i & 1) + (i >> 1) * w2;
            s.ref[to] = e as! i8;
            s.from[to] = (if e < 0 { 255 } else { list_slot[(l * 32 + e) & 63] }) as! u8;
        }
        if l == 1 && h.kind == 0 { break; }
        for y in 4 {
            let to = s.mv[m + l * room4 + y * w4..];
            assert(to.len >= 4);
            let from = vecs[o + 12 + y * 8..];
            assert(from.len >= 4);
            to[0] = from[0]; to[1] = from[1]; to[2] = from[2]; to[3] = from[3];
        }
    }
}
fn no_vectors(s: Store&) {
    let w4 = f.cols * 4;
    let w2 = f.cols * 2;
    let m = f.m0 * 32 + k.y * 4 * w4 + k.x * 4;
    let q = f.m0 * 8 + k.y * 2 * w2 + k.x * 2;
    for l in 2 {
        let rf = q + l * (room4 >> 2);
        s.ref[rf..rf + 2].fill(-1);
        s.ref[rf + w2..rf + w2 + 2].fill(-1);
        s.from[rf..rf + 2].fill(255);
        s.from[rf + w2..rf + w2 + 2].fill(255);
        if h.kind == 2 { continue; }
        for y in 4 { let to = m + l * room4 + y * w4; s.mv[to..to + 4].fill(0); }
    }
}

// Which blocks inside a macroblock are decoded before which: bit w - 1 says
// that the one up and to the right of a part w blocks wide is.
const RIGHT_OF: u8[16] = [15,15,15,15, 1,0,1,0, 3,1,1,0, 1,0,1,0];

// Clause 8.4.1.3: the likely vector of a part, w blocks wide, whose first block
// has the place p in the caches.
fn guess(l: i64, p: i64, w: i64, ref: i64) -> u32 {
    let o = l * 40;
    let at = p - 12;
    let a: i64 = refs[o + p - 1];
    let b: i64 = refs[o + p - 8];
    var d: i64 = -2;
    var vd: u32 = 0;
    if (RIGHT_OF[((at >> 3) * 4 + (at & 7)) & 15] >> (w - 1) & 1) != 0 { d = refs[o + p - 8 + w]; vd = vecs[o + p - 8 + w]; }
    if d == -2 { d = refs[o + p - 9]; vd = vecs[o + p - 9]; }
    let va = vecs[o + p - 1];
    let vb = vecs[o + p - 8];
    let same = (a == ref) as i64 + (b == ref) as i64 + (d == ref) as i64;
    if same == 1 { return if a == ref { va } else if b == ref { vb } else { vd }; }
    if same == 0 && b == -2 && d == -2 && a != -2 { return va; }
    return vec(middle(vx(va), vx(vb), vx(vd)), middle(vy(va), vy(vb), vy(vd)));
}
fn fill_part(l: i64, x: i64, y: i64, w: i64, n: i64, ref: i64, v: u32) {
    for j in y..y + n {
        let o = l * 40 + 12 + j * 8;
        for i in x..x + w { refs[o + i] = ref as! i8; vecs[o + i] = v; }
    }
}
fn fill_refs(l: i64, x: i64, y: i64, w: i64, n: i64, ref: i64) {
    for j in y..y + n { for i in x..x + w { refs[l * 40 + 12 + j * 8 + i] = ref as! i8; } }
}

fn read_ref(l: i64, p: i64) -> i64 {
    let n = if l == 0 { h.n0 } else { h.n1 };
    if n == 1 { return 0; }
    var i = 0;
    if h.cabac {
        let o = l * 40 + p;
        var ctx = (refs[o - 1] > 0 && direct_near[p - 1] == 0) as i64 + ((refs[o - 8] > 0 && direct_near[p - 8] == 0) as i64) * 2;
        while bin(54 + ctx) != 0 {
            i += 1;
            ctx = (ctx >> 2) + 4;
            if i >= 32 { f.bad = true; return 0; }
        }
    } else if n == 2 { i = 1 - take(1); }
    else { i = ue(); }
    if i >= n { f.bad = true; return 0; }
    return i;
}
// Reads the difference from the likely vector, and fills the part with it.
fn read_vector(l: i64, x: i64, y: i64, w: i64, n: i64, near: u32) {
    let p = 12 + y * 8 + x;
    var dx = 0;
    var dy = 0;
    if h.cabac {
        let o = l * 40 + p;
        let a: i64 = diffs[o - 1];
        let b: i64 = diffs[o - 8];
        dx = read_diff(40, (a & 255) + (b & 255));
        dy = read_diff(47, (a >> 8) + (b >> 8));
        let both = (smaller(size(dx), 127) | (smaller(size(dy), 127) << 8)) as! u32;
        for j in n { for i in w { diffs[o + j * 8 + i] = both; } }
    } else {
        dx = se();
        dy = se();
    }
    let v = vec(vx(near) + dx, vy(near) + dy);
    for j in n { for i in w { vecs[l * 40 + p + j * 8 + i] = v; } }
}

fn parts(list: i64) {
    let two = k.shape != 0;
    let w = if k.shape == 2 { 2 } else { 4 };
    let n = if k.shape == 1 { 2 } else { 4 };
    let x1 = if k.shape == 2 { 2 } else { 0 };
    let y1 = if k.shape == 1 { 2 } else { 0 };
    var ref: i64[4] = [-1; 4];
    for l in 1 + (h.kind == 1) as i64 {
        for i in 1 + two as i64 {
            let x = x1 * i;
            let y = y1 * i;
            if (list >> (i * 2 + l) & 1) != 0 { ref[l * 2 + i] = read_ref(l, 12 + y * 8 + x); }
            fill_refs(l, x, y, w, n, ref[l * 2 + i]);
        }
    }
    if f.bad { return; }
    for l in 1 + (h.kind == 1) as i64 {
        for i in 1 + two as i64 {
            let x = x1 * i;
            let y = y1 * i;
            let e = ref[l * 2 + i];
            if e < 0 { fill_part(l, x, y, w, n, -1, 0); continue; }
            let o = l * 40;
            var near: u32 = 0;
            if k.shape == 1 && i == 0 && refs[o + 4] == e { near = vecs[o + 4]; }
            else if k.shape == 1 && i == 1 && refs[o + 27] == e { near = vecs[o + 27]; }
            else if k.shape == 2 && i == 0 && refs[o + 11] == e { near = vecs[o + 11]; }
            else if k.shape == 2 && i == 1 {
                // Up to the right, or up to the left when there is nothing.
                let q = if refs[o + 8] != -2 { o + 8 } else { o + 5 };
                near = if refs[q] == e { vecs[q] } else { guess(l, 14, 2, e) };
            } else { near = guess(l, 12 + y * 8 + x, w, e); }
            read_vector(l, x, y, w, n, near);
        }
    }
}

// For each B type of an 8x8 part: its shape and its lists.
const B_SUBS: u8[13] = [0, 4,8,12, 5,6, 9,10, 13,14, 7,11,15];
fn parts_of_four(s: Store&) {
    for i in 4 {
        if h.kind == 0 {
            let t = if h.cabac { read_p_sub() } else { ue() };
            if t > 3 { f.bad = true; return; }
            subs[i] = t;
            sub_lists[i] = 1;
        } else {
            let t = if h.cabac { read_b_sub() } else { ue() };
            if t > 12 { f.bad = true; return; }
            if t == 0 { k.direct |= 1 << i; }
            let e: i64 = B_SUBS[t & 15];
            subs[i] = e & 3;
            sub_lists[i] = e >> 2;
        }
    }
    if k.direct != 0 {
        direct(s, k.direct);
        if h.cabac {
            for i in 4 {
                let p = 12 + (i & 1) * 2 + (i >> 1) * 16;
                let on = (k.direct >> i & 1) as! u8;
                direct_near[p] = on; direct_near[p + 1] = on; direct_near[p + 8] = on; direct_near[p + 9] = on;
            }
        }
    }
    for l in 1 + (h.kind == 1) as i64 {
        for i in 4 {
            if (k.direct >> i & 1) != 0 { continue; }
            let x = (i & 1) * 2;
            let y = (i >> 1) * 2;
            let e = if (sub_lists[i] >> l & 1) == 0 { -1 } else if k.first { 0 } else { read_ref(l, 12 + y * 8 + x) };
            fill_refs(l, x, y, 2, 2, e);
        }
    }
    if f.bad { return; }
    for l in 1 + (h.kind == 1) as i64 {
        for i in 4 {
            if (k.direct >> i & 1) != 0 { continue; }
            let x = (i & 1) * 2;
            let y = (i >> 1) * 2;
            let e: i64 = refs[l * 40 + 12 + y * 8 + x];
            if e < 0 { fill_part(l, x, y, 2, 2, -1, 0); continue; }
            let w = 2 - (subs[i] >> 1);
            let n = 2 - (subs[i] & 1);
            var j = 0;
            while j < 2 {
                var q = 0;
                while q < 2 {
                    read_vector(l, x + q, y + j, w, n, guess(l, 12 + (y + j) * 8 + x + q, w, e));
                    q += w;
                }
                j += n;
            }
        }
    }
}

// Vector differences, for the contexts of the next ones.
fn diffs_near() {
    let x = k.x * 4;
    for l in 1 + (h.kind == 1) as i64 {
        let o = l * 40;
        for i in 4 {
            diffs[o + 4 + i] = if k.up { up_diff[l * 512 + x + i] } else { 0 };
            diffs[o + 11 + i * 8] = if k.left { left_diff[l * 4 + i] } else { 0 };
            for j in 4 { diffs[o + 12 + i * 8 + j] = 0; }
        }
    }
    for i in 4 {
        direct_near[4 + i] = ((k.up_word >> (28 + (i >> 1))) & 1) as! u8;
        direct_near[11 + i * 8] = ((k.left_word >> (27 + (i >> 1) * 2)) & 1) as! u8;
        for j in 4 { direct_near[12 + i * 8 + j] = 0; }
    }
}
fn keep_diffs() {
    let x = k.x * 4;
    for l in 1 + (h.kind == 1) as i64 {
        for i in 4 {
            up_diff[l * 512 + x + i] = diffs[l * 40 + 36 + i];
            left_diff[l * 4 + i] = diffs[l * 40 + 15 + i * 8];
        }
    }
}

// Does all of it have one vector?
fn even() -> bool {
    if k.shape == 0 { return true; }
    for l in 1 + (h.kind == 1) as i64 {
        let o = l * 40;
        let e = refs[o + 12];
        if refs[o + 14] != e || refs[o + 28] != e || refs[o + 30] != e { return false; }
        if e < 0 { continue; }
        let v = vecs[o + 12];
        for y in 4 {
            let q = vecs[o + 12 + y * 8..];
            assert(q.len >= 4);
            if q[0] != v || q[1] != v || q[2] != v || q[3] != v { return false; }
        }
    }
    k.shape = 0;
    return true;
}

// Clause 8.4.1.2: the vectors of the parts in `mask` follow from others.
fn direct(s: Store&, mask: i64) {
    let w4 = f.cols * 4;
    let w2 = f.cols * 2;
    let cm = h.col_m * 32 + k.y * 4 * w4 + k.x * 4;
    let cq = h.col_m * 8 + k.y * 2 * w2 + k.x * 2;
    var ref: i64[2] = [-1; 2];
    var v: u32[2] = [0; 2];
    if h.spatial {
        for l in 2 {
            let o = l * 40;
            var d: i64 = refs[o + 8];
            if d == -2 { d = refs[o + 3]; }
            let a: i64 = refs[o + 11];
            let b: i64 = refs[o + 4];
            // The smallest that isn't negative.
            var e = -1;
            if a >= 0 { e = a; }
            if b >= 0 && (e < 0 || b < e) { e = b; }
            if d >= 0 && (e < 0 || d < e) { e = d; }
            ref[l] = e;
        }
        if ref[0] < 0 && ref[1] < 0 { ref[0] = 0; ref[1] = 0; }
        else { for l in 2 { if ref[l] >= 0 { v[l] = guess(l, 12, 4, ref[l]); } } }
    }
    for i in 4 {
        if (mask >> i & 1) == 0 { continue; }
        let x = (i & 1) * 2;
        let y = (i >> 1) * 2;
        // What the first picture of the second list has in this place.
        let at = cq + (i & 1) + (i >> 1) * w2;
        var l = 0;
        if s.ref[at] < 0 { l = 1; }
        let ce: i64 = s.ref[at + l * (room4 >> 2)];
        let cf: i64 = s.from[at + l * (room4 >> 2)];
        subs[i] = if h.corners { 0 } else { 3 };
        if h.spatial {
            fill_part(0, x, y, 2, 2, ref[0], v[0]);
            fill_part(1, x, y, 2, 2, ref[1], v[1]);
            if ce != 0 || h.col_long || (ref[0] != 0 && ref[1] != 0) || (v[0] == 0 && v[1] == 0) { subs[i] = 0; continue; }
            var still = 0;
            for j in 4 {
                let qx = if h.corners { (i & 1) * 3 } else { x + (j & 1) };
                let qy = if h.corners { (i >> 1) * 3 } else { y + (j >> 1) };
                let cv = s.mv[cm + l * room4 + qy * w4 + qx];
                if vx(cv) < -1 || vx(cv) > 1 || vy(cv) < -1 || vy(cv) > 1 { continue; }
                still += 1;
                let p = 12 + (y + (j >> 1)) * 8 + x + (j & 1);
                if ref[0] == 0 { vecs[p] = 0; }
                if ref[1] == 0 { vecs[40 + p] = 0; }
            }
            if still == 0 || still == 4 { subs[i] = 0; }
            continue;
        }
        let e = if ce < 0 || cf >= POOL { 0 } else { larger(slot_index[cf], 0) };
        for j in 4 {
            var cv: u32 = 0;
            if ce >= 0 {
                let qx = if h.corners { (i & 1) * 3 } else { x + (j & 1) };
                let qy = if h.corners { (i >> 1) * 3 } else { y + (j >> 1) };
                cv = s.mv[cm + l * room4 + qy * w4 + qx];
            }
            let by = scale[e & 31];
            let mx = (by * vx(cv) + 128) >> 8;
            let my = (by * vy(cv) + 128) >> 8;
            let p = 12 + (y + (j >> 1)) * 8 + x + (j & 1);
            vecs[p] = vec(mx, my);
            vecs[40 + p] = vec(mx - vx(cv), my - vy(cv));
        }
        fill_refs(0, x, y, 2, 2, e);
        fill_refs(1, x, y, 2, 2, 0);
    }
}

// The arithmetic decoder (clause 9.3). The top nine bits of `value` are the
// offset of the standard and the n below them are read ahead.

fn start_states(init: i64) {
    let qp = limit(h.qp, 0, 51);
    for i in 460 {
        let m: i64 = ks_h264_tables::CONTEXTS[i * 8 + init * 2];
        let n: i64 = ks_h264_tables::CONTEXTS[i * 8 + init * 2 + 1];
        let p = limit(((m * qp) >> 4) + n, 1, 126);
        states[i] = (if p <= 63 { (63 - p) * 2 } else { (p - 64) * 2 + 1 }) as! u8;
    }
}
fn open_coder(at: i64) {
    c.at = at;
    c.end = bytes.len - 24;
    c.range = 510;
    c.value = 0;
    c.n = -9;
    let a, v, n = more(c.at, c.value, c.n);
    c.at = a;
    c.value = v;
    c.n = n;
}
inline fn more(at: i64, value: u64, n: i64) -> i64, u64, i64 {
    let by = (55 - n) >> 3;
    if at + 8 <= bytes.len { return at + by, value | (binary::u64be(bytes[..], at) >> ((9 + n) as! u64)), n + by * 8; }
    return at + by, value, n + by * 8;
}
// Decodes a bit with the state `st`. Needs seven bits.
inline fn step(st: i64, value: u64, range: i64, n: i64) -> i64, u64, i64, i64 {
    let less: i64 = ks_h264_tables::LPS[(((st >> 1) & 63) << 2) | ((range >> 6) & 3)];
    let most = range - less;
    let big = (most as! u64) << 55;
    let on = (value >= big) as i64;
    let m = 0 - on;
    let left = most + ((less - most) & m);
    let sh = (clz(left as! u64) as! i64) - 55;
    return on, (value - (big & (m as! u64))) << (sh as! u64), left << sh, n - sh;
}
fn bin(i: i64) -> i64 {
    if c.n < 8 {
        let a, v, n = more(c.at, c.value, c.n);
        c.at = a;
        c.value = v;
        c.n = n;
    }
    let st: i64 = states[i & 511];
    let on, value, range, n = step(st, c.value, c.range, c.n);
    c.value = value;
    c.range = range;
    c.n = n;
    states[i & 511] = ks_h264_tables::NEXT[((st & 127) << 1) | (on & 1)];
    return (st & 1) ^ on;
}
fn even_bin() -> i64 {
    if c.n < 8 {
        let a, v, n = more(c.at, c.value, c.n);
        c.at = a;
        c.value = v;
        c.n = n;
    }
    let big = (c.range as! u64) << 54;
    var on = 0;
    if c.value >= big { c.value -= big; on = 1; }
    c.value = c.value << 1;
    c.n -= 1;
    return on;
}
// The bit that ends a slice, or says that raw pixels follow.
fn last_one() -> bool {
    c.range -= 2;
    if c.value >= (c.range as! u64) << 55 { return true; }
    if c.range < 256 {
        if c.n < 8 {
            let a, v, n = more(c.at, c.value, c.n);
            c.at = a;
            c.value = v;
            c.n = n;
        }
        c.range = c.range << 1;
        c.value = c.value << 1;
        c.n -= 1;
    }
    return false;
}

fn read_skip() -> i64 {
    let a = (k.left && (k.left_word & SKIP) == 0) as i64;
    let b = (k.up && (k.up_word & SKIP) == 0) as i64;
    return bin((if h.kind == 0 { 11 } else { 24 }) + a + b);
}
fn read_intra_type(first: i64, own: bool) -> i64 {
    var at = first;
    if own {
        let a = (k.left && (k.left_word & PARTS) == 0) as i64;
        let b = (k.up && (k.up_word & PARTS) == 0) as i64;
        if bin(at + a + b) == 0 { return 0; }
        at += 2;
    } else if bin(at) == 0 { return 0; }
    let two = own as i64;
    if last_one() { return 25; }
    var t = 1 + 12 * bin(at + 1);
    if bin(at + 2) != 0 { t += 4 + 4 * bin(at + 2 + two); }
    t += 2 * bin(at + 3 + two);
    t += bin(at + 3 + two * 2);
    return t;
}
fn read_p_type() -> i64 {
    if bin(14) != 0 { return 5 + read_intra_type(17, false); }
    if bin(15) == 0 { return 3 * bin(16); }
    return 2 - bin(17);
}
fn read_b_type() -> i64 {
    let a = (k.left && (k.left_word & DIRECT) == 0) as i64;
    let b = (k.up && (k.up_word & DIRECT) == 0) as i64;
    if bin(27 + a + b) == 0 { return 0; }
    if bin(30) == 0 { return 1 + bin(32); }
    var t = bin(31) * 8;
    t += bin(32) * 4;
    t += bin(32) * 2;
    t += bin(32);
    if t < 8 { return t + 3; }
    if t == 13 { return 23 + read_intra_type(32, false); }
    if t == 14 { return 11; }
    if t == 15 { return 22; }
    return t * 2 + bin(32) - 4;
}
fn read_p_sub() -> i64 {
    if bin(21) != 0 { return 0; }
    if bin(22) == 0 { return 1; }
    return if bin(23) != 0 { 2 } else { 3 };
}
fn read_b_sub() -> i64 {
    if bin(36) == 0 { return 0; }
    if bin(37) == 0 { return 1 + bin(39); }
    var t = 3;
    if bin(38) != 0 {
        if bin(39) != 0 { return 11 + bin(39); }
        t += 4;
    }
    t += 2 * bin(39);
    return t + bin(39);
}
fn read_diff(first: i64, near: i64) -> i64 {
    if bin(first + (near > 2) as i64 + (near > 32) as i64) == 0 { return 0; }
    var v = 1;
    var at = first + 3;
    while v < 9 && bin(at) != 0 {
        if v < 4 { at += 1; }
        v += 1;
    }
    if v == 9 {
        var e = 3;
        while even_bin() != 0 {
            v += 1 << e;
            e += 1;
            if e > 20 { f.bad = true; return 0; }
        }
        while e > 0 { e -= 1; v += even_bin() << e; }
    }
    return if even_bin() != 0 { -v } else { v };
}
fn read_chroma_mode() -> i64 {
    if bin(64 + ((k.left_word >> 25) & 1) + ((k.up_word >> 25) & 1)) == 0 { return 0; }
    if bin(67) == 0 { return 1; }
    return 2 + bin(67);
}
fn read_pattern() -> i64 {
    let left = if k.left { k.left_word >> 8 } else { 15 };
    let up = if k.up { k.up_word >> 8 } else { 15 };
    var v = bin(76 - ((left >> 1) & 1) - ((up >> 2) & 1) * 2);
    v += bin(76 - (v & 1) - ((up >> 3) & 1) * 2) * 2;
    v += bin(76 - ((left >> 3) & 1) - (v & 1) * 2) * 4;
    v += bin(76 - ((v >> 2) & 1) - ((v >> 1) & 1) * 2) * 8;
    if f.grey { return v; }
    let a = if k.left { (left >> 4) & 3 } else { 0 };
    let b = if k.up { (up >> 4) & 3 } else { 0 };
    if bin(77 + (a != 0) as i64 + ((b != 0) as i64) * 2) == 0 { return v; }
    return v + 16 + 16 * bin(81 + (a == 2) as i64 + ((b == 2) as i64) * 2);
}
fn read_dqp() -> i64 {
    var ctx = (h.dqp != 0) as i64;
    var v = 0;
    while bin(60 + ctx) != 0 {
        ctx = 2 + (ctx >> 1);
        v += 1;
        if v > 60 { f.bad = true; return 0; }
    }
    return if (v & 1) != 0 { (v + 1) >> 1 } else { -(v >> 1) };
}

// Coefficients.

// Blocks of the caches, for luma at 0, and at 40 and 80 for the two others.
fn coefficients() {
    let x = k.x * 4;
    let none: u8 = if h.cabac { k.intra as! u8 } else { 64 };
    for i in 4 {
        nz[4 + i] = if k.up { up_nz[x + i] } else { none };
        nz[11 + i * 8] = if k.left { left_nz[i] } else { none };
        let row = nz[12 + i * 8..];
        assert(row.len >= 4);
        row[0] = 0; row[1] = 0; row[2] = 0; row[3] = 0;
    }
    if !f.grey {
        for p in 1..3 {
            for i in 2 {
                nz[p * 40 + 4 + i] = if k.up { up_nz[p * 512 + x + i] } else { none };
                nz[p * 40 + 11 + i * 8] = if k.left { left_nz[p * 4 + i] } else { none };
                nz[p * 40 + 12 + i * 8] = 0;
                nz[p * 40 + 13 + i * 8] = 0;
            }
        }
    }
    let table = if k.intra { 0 } else { 3 };
    if k.whole != 0 {
        let n = if h.cabac { cabac_block(0, dc_context(0), 384, 0, 16, 0, true) } else { cavlc_block(12, 384, 0, 16, 0, true) };
        if n > 0 { k.dc |= 1; luma_dc(); }
        if (k.cbp & 15) != 0 {
            for i in 16 { small_block(1, i, 1, (table * 52 + h.qp) * 16); }
        }
    } else if k.t8 {
        for b in 4 {
            if (k.cbp >> b & 1) == 0 { continue; }
            let p: i64 = PLACE[b * 4];
            let q = ((table / 3) * 52 + h.qp) * 64;
            var n = 0;
            if h.cabac {
                n = cabac_block8(b * 64, q);
                let e = n as! u8;
                nz[p] = e; nz[p + 1] = e; nz[p + 8] = e; nz[p + 9] = e;
            } else {
                for i in 4 {
                    let e = p + (i & 1) + (i >> 1) * 8;
                    let got = cavlc_block(e, b * 64, i, 64, q, false);
                    nz[e] = got as! u8;
                    n += got;
                }
            }
            if n > 0 { k.filled |= 0x33 << (((b & 1) * 2) + (b >> 1) * 8); }
            if n == 1 && coef[b * 64] != 0 { k.only_dc |= 1 << (b * 4); }
        }
    } else {
        for b in 4 {
            if (k.cbp >> b & 1) == 0 { continue; }
            for i in 4 { small_block(2, b * 4 + i, 0, (table * 52 + h.qp) * 16); }
        }
    }
    if (k.cbp >> 4) != 0 {
        for p in 2 {
            let n = if h.cabac { cabac_block(3, dc_context(p + 1), 400 + p * 4, 0, 4, 0, true) } else { cavlc_block(-1, 400 + p * 4, 0, 4, 0, true) };
            if n > 0 { k.dc |= 2 << p; }
        }
        for p in 2 {
            let q = chroma_qp(h.qp, if p == 0 { h.cb } else { h.cr });
            let steps = ((table + 1 + p) * 52 + q) * 16;
            if (k.dc >> (p + 1) & 1) != 0 { chroma_dc(p, dq4[steps]); }
            if (k.cbp >> 4) != 2 { continue; }
            for i in 4 {
                let e = 40 + p * 40 + 12 + (i & 1) + (i >> 1) * 8;
                let to = 256 + p * 64 + i * 16;
                let n = if h.cabac { cabac_block(4, 101 + near_context(e), to, 1, 16, steps, false) } else { cavlc_block(e, to, 1, 16, steps, false) };
                nz[e] = n as! u8;
                if n > 0 { k.only_dc |= 1 << (16 + p * 4 + i); }
            }
        }
    }
    for i in 4 {
        up_nz[x + i] = nz[36 + i];
        left_nz[i] = nz[15 + i * 8];
    }
    if !f.grey {
        for p in 1..3 {
            for i in 2 {
                up_nz[p * 512 + x + i] = nz[p * 40 + 20 + i];
                left_nz[p * 4 + i] = nz[p * 40 + 13 + i * 8];
            }
        }
    }
}
fn chroma_qp(qp: i64, by: i64) -> i64 { return ks_h264_tables::CHROMA_QP[limit(qp + by, 0, 51)]; }
fn small_block(cat: i64, i: i64, from: i64, steps: i64) {
    let p: i64 = PLACE[i & 15];
    let n = if h.cabac { cabac_block(cat, 85 + cat * 4 + near_context(p), i * 16, from, 16, steps, false) } else { cavlc_block(p, i * 16, from, 16, steps, false) };
    nz[p] = n as! u8;
    if n == 0 { return; }
    k.filled |= 1 << RASTER[i & 15];
    if n == 1 && from == 0 && coef[i * 16] != 0 { k.only_dc |= 1 << i; }
}
inline fn near_context(p: i64) -> i64 { return (nz[(p - 1) & 127] != 0) as i64 + ((nz[(p - 8) & 127] != 0) as i64) * 2; }
fn dc_context(p: i64) -> i64 {
    let none = k.intra as i64;
    let a = if k.left { (k.left_word >> (22 + p)) & 1 } else { none };
    let b = if k.up { (k.up_word >> (22 + p)) & 1 } else { none };
    return (if p == 0 { 85 } else { 97 }) + a + b * 2;
}

const SIG_AT: i64[5] = [0,15,29,44,47];
const BIG_AT: i64[5] = [0,10,20,30,39];
// Reads a block of kind `cat` into `coef` from `to` on. The coded flag has the
// context `flag_at`. `plain` ones aren't scaled yet.
fn cabac_block(cat: i64, flag_at: i64, to: i64, from: i64, end: i64, steps: i64, plain: bool) -> i64 {
    if bin(flag_at) == 0 { return 0; }
    let sig = 105 + SIG_AT[cat];
    let last = 166 + SIG_AT[cat];
    let most = end - from - 1;
    var n = 0;
    var i = 0;
    var at = c.at; var value = c.value; var range = c.range; var ahead = c.n;
    while i < most {
        if ahead < 16 { let a, v, m = more(at, value, ahead); at = a; value = v; ahead = m; }
        let e = (sig + i) & 511;
        let st: i64 = states[e];
        let on, v1, r1, n1 = step(st, value, range, ahead);
        value = v1; range = r1; ahead = n1;
        states[e] = ks_h264_tables::NEXT[((st & 127) << 1) | (on & 1)];
        if ((st & 1) ^ on) != 0 {
            spots[n & 63] = i as! u8;
            n += 1;
            let e2 = (last + i) & 511;
            let st2: i64 = states[e2];
            let on2, v2, r2, n2 = step(st2, value, range, ahead);
            value = v2; range = r2; ahead = n2;
            states[e2] = ks_h264_tables::NEXT[((st2 & 127) << 1) | (on2 & 1)];
            if ((st2 & 1) ^ on2) != 0 { break; }
        }
        i += 1;
    }
    c.at = at; c.value = value; c.range = range; c.n = ahead;
    if i == most { spots[n & 63] = most as! u8; n += 1; }
    read_levels(227 + BIG_AT[cat], if cat == 3 { 3 } else { 4 }, n);
    if plain {
        for j in n {
            let p = if cat == 3 { spots[j & 63] } else { ZIGZAG4[spots[j & 63] & 15] };
            coef[to + p] = level[j & 63];
        }
        return n;
    }
    let cells = coef[to..to + 16];
    let q = dq4[steps..steps + 16];
    assert(cells.len == 16 && q.len == 16);
    for j in n {
        let p: i64 = ZIGZAG4[(spots[j & 63] + from) & 15];
        cells[p] = ((level[j & 63] * (q[p] as i64) + 8) >> 4) as! i32;
    }
    return n;
}
fn cabac_block8(to: i64, steps: i64) -> i64 {
    var n = 0;
    var i = 0;
    var at = c.at; var value = c.value; var range = c.range; var ahead = c.n;
    while i < 63 {
        if ahead < 16 { let a, v, m = more(at, value, ahead); at = a; value = v; ahead = m; }
        let e = (402 + (ks_h264_tables::SIG8[i & 63] as i64)) & 511;
        let st: i64 = states[e];
        let on, v1, r1, n1 = step(st, value, range, ahead);
        value = v1; range = r1; ahead = n1;
        states[e] = ks_h264_tables::NEXT[((st & 127) << 1) | (on & 1)];
        if ((st & 1) ^ on) != 0 {
            spots[n & 63] = i as! u8;
            n += 1;
            let e2 = (417 + (ks_h264_tables::LAST8[i & 63] as i64)) & 511;
            let st2: i64 = states[e2];
            let on2, v2, r2, n2 = step(st2, value, range, ahead);
            value = v2; range = r2; ahead = n2;
            states[e2] = ks_h264_tables::NEXT[((st2 & 127) << 1) | (on2 & 1)];
            if ((st2 & 1) ^ on2) != 0 { break; }
        }
        i += 1;
    }
    c.at = at; c.value = value; c.range = range; c.n = ahead;
    if i == 63 { spots[n & 63] = 63; n += 1; }
    read_levels(426, 4, n);
    let cells = coef[to..to + 64];
    let q = dq8[steps..steps + 64];
    assert(cells.len == 64 && q.len == 64);
    for j in n {
        let p: i64 = ks_h264_tables::ZIGZAG8[spots[j & 63] & 63] & 63;
        cells[p] = ((level[j & 63] * (q[p] as i64) + 32) >> 6) as! i32;
    }
    return n;
}
// The sizes and signs of n levels, from the last one to the first.
fn read_levels(first: i64, most_big: i64, n: i64) {
    var ones = 1;
    var big = 0;
    var at = c.at; var value = c.value; var range = c.range; var ahead = c.n;
    var j = n - 1;
    while j >= 0 {
        if ahead < 16 { let a, v, m = more(at, value, ahead); at = a; value = v; ahead = m; }
        let e = (first + (if big != 0 { 0 } else { smaller(ones, 4) })) & 511;
        let st: i64 = states[e];
        let on, v1, r1, n1 = step(st, value, range, ahead);
        value = v1; range = r1; ahead = n1;
        states[e] = ks_h264_tables::NEXT[((st & 127) << 1) | (on & 1)];
        var v = 1;
        if ((st & 1) ^ on) == 0 { ones += 1; }
        else {
            v = 2;
            let e2 = (first + 5 + smaller(big, most_big)) & 511;
            while v < 15 {
                if ahead < 8 { let a, w, m = more(at, value, ahead); at = a; value = w; ahead = m; }
                let st2: i64 = states[e2];
                let on2, v2, r2, n2 = step(st2, value, range, ahead);
                value = v2; range = r2; ahead = n2;
                states[e2] = ks_h264_tables::NEXT[((st2 & 127) << 1) | (on2 & 1)];
                if ((st2 & 1) ^ on2) == 0 { break; }
                v += 1;
            }
            big += 1;
            if v == 15 {
                c.at = at; c.value = value; c.range = range; c.n = ahead;
                var s = 0;
                while even_bin() != 0 {
                    v += 1 << s;
                    s += 1;
                    if s > 20 { f.bad = true; return; }
                }
                while s > 0 { s -= 1; v += even_bin() << s; }
                at = c.at; value = c.value; range = c.range; ahead = c.n;
            }
        }
        if ahead < 8 { let a, w, m = more(at, value, ahead); at = a; value = w; ahead = m; }
        let half = (range as! u64) << 54;
        let minus = (value >= half) as i64;
        value = (value - (half & ((0 - minus) as! u64))) << 1;
        ahead -= 1;
        level[j & 63] = ((v ^ (0 - minus)) + minus) as! i32;
        j -= 1;
    }
    c.at = at; c.value = value; c.range = range; c.n = ahead;
}

// The codes with variable lengths (clause 9.2). Most tables are indexed by the
// zeros at the start of a code and the three bits after its first one.
fn init_tables() {
    if ready { return; }
    ready = true;
    for t in 3 {
        for total in 17 {
            for ones in 4 {
                let e = t * 68 + total * 4 + ones;
                let n: i64 = ks_h264_tables::TOKEN_SIZE[e];
                if n == 0 { continue; }
                let code: i64 = ks_h264_tables::TOKEN_CODE[e];
                let word = code << (19 - n);
                let z = (clz(word as! u64) as! i64) - 45;
                let free = larger(3 - (n - 1 - z), 0);
                let low = (word >> (15 - z)) & 7;
                for i in 1 << free { tokens[(t * 16 + z) * 8 + low + i] = (n | (total << 5) | (ones << 10)) as! u16; }
            }
        }
    }
    for total in 5 {
        for ones in 4 {
            let e = total * 4 + ones;
            let n: i64 = ks_h264_tables::DC_TOKEN_SIZE[e];
            if n == 0 { continue; }
            let from = (ks_h264_tables::DC_TOKEN_CODE[e] as i64) << (8 - n);
            for i in 1 << (8 - n) { dc_tokens[from + i] = (n | (total << 4)) as! u8; dc_ones[from + i] = ones as! u8; }
        }
    }
    for total in 15 {
        for z in 16 {
            let n: i64 = ks_h264_tables::ZEROS_SIZE[total * 16 + z];
            if n == 0 { continue; }
            let from = (ks_h264_tables::ZEROS_CODE[total * 16 + z] as i64) << (9 - n);
            for i in 1 << (9 - n) { zeros[total * 512 + from + i] = (n | (z << 4)) as! u8; }
        }
    }
    for total in 3 {
        for z in 4 {
            let n: i64 = ks_h264_tables::DC_ZEROS_SIZE[total * 4 + z];
            if n == 0 { continue; }
            let from = (ks_h264_tables::DC_ZEROS_CODE[total * 4 + z] as i64) << (3 - n);
            for i in 1 << (3 - n) { dc_zeros[total * 8 + from + i] = (n | (z << 4)) as! u8; }
        }
    }
    for left in 6 {
        for run in 7 {
            let n: i64 = ks_h264_tables::RUN_SIZE[left * 16 + run];
            if n == 0 { continue; }
            let from = (ks_h264_tables::RUN_CODE[left * 16 + run] as i64) << (3 - n);
            for i in 1 << (3 - n) { runs[left * 8 + from + i] = (n | (run << 4)) as! u8; }
        }
    }
}
var dc_ones: u8[256] = [0; 256];

// `place` is its place in the caches, or -1 for the DC of chroma. Of a block
// with `end` 64 it is every fourth coefficient from `from` on.
fn cavlc_block(place: i64, to: i64, from: i64, end: i64, steps: i64, plain: bool) -> i64 {
    var w = peek(r.at);
    var used = 0;
    var total = 0;
    var ones = 0;
    if place < 0 {
        let e = (w >> 56) as! i64;
        used = dc_tokens[e] & 15;
        total = dc_tokens[e] >> 4;
        ones = dc_ones[e];
        if used == 0 { f.bad = true; return 0; }
    } else {
        let near: i64 = nz[place - 1] + (nz[place - 8] as i64);
        let nc = if near < 64 { (near + 1) >> 1 } else { near & 63 };
        if nc >= 8 {
            let e = (w >> 58) as! i64;
            used = 6;
            if e != 3 { total = (e >> 2) + 1; ones = e & 3; }
            if ones > total { f.bad = true; return 0; }
        } else {
            let z = clz(w | 1) as! i64;
            if z > 14 { f.bad = true; return 0; }
            let t = if nc < 2 { 0 } else if nc < 4 { 1 } else { 2 };
            let e: i64 = tokens[(t * 16 + z) * 8 + (((w >> ((60 - z) as! u64)) & 7) as! i64)];
            used = e & 31;
            total = (e >> 5) & 31;
            ones = e >> 10;
            if used == 0 { f.bad = true; return 0; }
        }
    }
    if total == 0 { r.at += used; return 0; }
    let room = if end == 64 { 16 } else { end - from };
    if total > room { f.bad = true; return 0; }
    // Levels, from the last one to the first.
    var at = r.at + used;
    w = peek(at);
    for i in ones {
        level[i] = (1 - (((w >> 63) as! i64) << 1)) as! i32;
        w = w << 1;
    }
    at += ones;
    var bits = (total > 10 && ones < 3) as i64;
    for i in ones..total {
        w = peek(at);
        let z = clz(w | 1) as! i64;
        if z > 25 { f.bad = true; return 0; }
        var v = smaller(15, z) << bits;
        let n = if z == 14 && bits == 0 { 4 } else if z >= 15 { z - 3 } else { bits };
        if n > 0 { v += ((w << ((z + 1) as! u64)) >> ((64 - n) as! u64)) as! i64; }
        if z >= 15 && bits == 0 { v += 15; }
        if z >= 16 { v += (1 << (z - 3)) - 4096; }
        if i == ones && ones < 3 { v += 2; }
        at += z + 1 + n;
        if bits == 0 { bits = 1; }
        let big = (v + 2) >> 1;
        if big > (3 << (bits - 1)) && bits < 6 { bits += 1; }
        level[i & 63] = (if (v & 1) != 0 { -big } else { big }) as! i32;
    }
    var left = 0;
    w = peek(at);
    if total < room {
        if place < 0 {
            let e: i64 = dc_zeros[(total - 1) * 8 + ((w >> 61) as! i64)];
            left = e >> 4;
            at += e & 15;
            w = w << ((e & 15) as! u64);
        } else {
            // A block of 15 uses the tables for blocks of 16.
            let e: i64 = zeros[(total - 1) * 512 + ((w >> 55) as! i64)];
            if e == 0 { f.bad = true; return 0; }
            left = e >> 4;
            at += e & 15;
            w = w << ((e & 15) as! u64);
        }
        if left + total > room { f.bad = true; return 0; }
    }
    var p = left + total - 1;
    for i in total {
        let v: i64 = level[i & 63];
        if plain { coef[to + (if place < 0 { p } else { ZIGZAG4[p & 15] })] = v as! i32; }
        else if end == 64 {
            let q: i64 = ks_h264_tables::ZIGZAG8[(p * 4 + from) & 63];
            coef[to + q] = ((v * dq8[steps + q] + 32) >> 6) as! i32;
        } else {
            let q: i64 = ZIGZAG4[(p + from) & 15];
            coef[to + q] = ((v * dq4[steps + q] + 8) >> 4) as! i32;
        }
        p -= 1;
        if left > 0 && i + 1 < total {
            var run = 0;
            if left > 6 {
                run = 7 - ((w >> 61) as! i64);
                var n = 3;
                if run == 7 {
                    let z = clz(w | 1) as! i64;
                    if z > 10 { f.bad = true; return 0; }
                    run = z + 4;
                    n = z + 1;
                }
                at += n;
                w = w << (n as! u64);
            } else {
                let e: i64 = runs[(left - 1) * 8 + ((w >> 61) as! i64)];
                run = e >> 4;
                at += e & 15;
                w = w << ((e & 15) as! u64);
            }
            if run > left { f.bad = true; return 0; }
            left -= run;
            p -= run;
        }
    }
    r.at = at;
    return total;
}

// Clause 8.5.10: the DC of a 16x16 block.
fn luma_dc() {
    let d = coef[384..400];
    assert(d.len == 16);
    for i in 4 {
        let a: i64 = d[i * 4]; let b: i64 = d[i * 4 + 1]; let e: i64 = d[i * 4 + 2]; let g: i64 = d[i * 4 + 3];
        d[i * 4] = (a + b + e + g) as! i32;
        d[i * 4 + 1] = (a + b - e - g) as! i32;
        d[i * 4 + 2] = (a - b - e + g) as! i32;
        d[i * 4 + 3] = (a - b + e - g) as! i32;
    }
    let q: i64 = dq4[h.qp * 16];
    for i in 4 {
        let a: i64 = d[i]; let b: i64 = d[4 + i]; let e: i64 = d[8 + i]; let g: i64 = d[12 + i];
        let v0 = ((a + b + e + g) * q + 32) >> 6;
        let v1 = ((a + b - e - g) * q + 32) >> 6;
        let v2 = ((a - b - e + g) * q + 32) >> 6;
        let v3 = ((a - b + e - g) * q + 32) >> 6;
        coef[UNRASTER[i] * 16] = v0 as! i32;
        coef[UNRASTER[4 + i] * 16] = v1 as! i32;
        coef[UNRASTER[8 + i] * 16] = v2 as! i32;
        coef[UNRASTER[12 + i] * 16] = v3 as! i32;
    }
    d.fill(0);
}
const UNRASTER: i64[16] = [0,1,4,5, 2,3,6,7, 8,9,12,13, 10,11,14,15];
fn chroma_dc(p: i64, step: i64) {
    let d = coef[400 + p * 4..404 + p * 4];
    assert(d.len == 4);
    let a: i64 = d[0]; let b: i64 = d[1]; let e: i64 = d[2]; let g: i64 = d[3];
    let to = 256 + p * 64;
    coef[to] = (((a + b + e + g) * step) >> 5) as! i32;
    coef[to + 16] = (((a - b + e - g) * step) >> 5) as! i32;
    coef[to + 32] = (((a + b - e - g) * step) >> 5) as! i32;
    coef[to + 48] = (((a - b - e + g) * step) >> 5) as! i32;
    d.fill(0);
}

// Residuals.

fn add_luma(pic: u8[:]) {
    let y = f.y0 + k.y * 16 * f.ys + k.x * 16;
    if k.t8 {
        for b in 4 {
            if (k.cbp >> b & 1) != 0 { add_large(pic, y + (b >> 1) * 8 * f.ys + (b & 1) * 8, b); }
        }
        return;
    }
    for i in 16 {
        if (k.cbp >> (i >> 2) & 1) == 0 { continue; }
        let q: i64 = RASTER[i];
        if (k.filled >> q & 1) != 0 { add_small(pic, y + (q >> 2) * 4 * f.ys + (q & 3) * 4, f.ys, i); }
    }
}
fn add_large(pic: u8[:], at: i64, b: i64) {
    if (k.filled >> ((b & 1) * 2 + (b >> 1) * 8) & 1) == 0 { return; }
    if (k.only_dc >> (b * 4) & 1) != 0 {
        let v: i64 = coef[b * 64];
        coef[b * 64] = 0;
        flat(pic, at, f.ys, 8, (v + 32) >> 6);
    } else { inverse8(pic, at, f.ys, coef[b * 64..b * 64 + 64]); }
}
fn add_small(pic: u8[:], at: i64, ps: i64, i: i64) {
    if (k.only_dc >> i & 1) != 0 {
        let v: i64 = coef[i * 16];
        coef[i * 16] = 0;
        flat(pic, at, ps, 4, (v + 32) >> 6);
    } else { inverse4(pic, at, ps, coef[i * 16..i * 16 + 16]); }
}
fn add_chroma(pic: u8[:]) {
    let cs = f.ys >> 1;
    for p in 2 {
        let base = (if p == 0 { f.u0 } else { f.v0 }) + k.y * 8 * cs + k.x * 8;
        for i in 4 {
            let at = base + (i >> 1) * 4 * cs + (i & 1) * 4;
            let e = 16 + p * 4 + i;
            // Here the bits say that there is more than the DC.
            if (k.only_dc >> e & 1) != 0 { inverse4(pic, at, cs, coef[e * 16..e * 16 + 16]); continue; }
            let v: i64 = coef[e * 16];
            if v == 0 { continue; }
            coef[e * 16] = 0;
            flat(pic, at, cs, 4, (v + 32) >> 6);
        }
    }
}
fn flat(pic: u8[:], at: i64, ps: i64, n: i64, by: i64) {
    let v = limit(by, -255, 255);
    if v == 0 { return; }
    let e = (size(v) as! u64) * ONES;
    var p = at;
    for _ in n {
        let px: u64 = if n == 4 { binary::u32le(pic, p) } else { binary::u64le(pic, p) };
        let a = px & M8;
        let b = (px >> 8) & M8;
        let o = if v >= 0 { over(a + e) | (over(b + e) << 8) } else { under(a + 0x0100010001000100 - e) | (under(b + 0x0100010001000100 - e) << 8) };
        if n == 4 { ks_vp8::store32(pic, p, o as! u32); } else { ks_vp8::store64(pic, p, o); }
        p += ps;
    }
}
inline fn over(t: u64) -> u64 {
    let e = t & 0x0100010001000100;
    return (t | (e - (e >> 8))) & M8;
}
inline fn under(t: u64) -> u64 {
    let e = t & 0x0100010001000100;
    return t & (e - (e >> 8));
}
fn inverse4(pic: u8[:], at: i64, ps: i64, d: i32[:]) {
    assert(d.len == 16);
    for i in 4 {
        let a: i64 = d[i * 4]; let b: i64 = d[i * 4 + 1]; let e: i64 = d[i * 4 + 2]; let g: i64 = d[i * 4 + 3];
        let s0 = a + e; let s1 = a - e;
        let s2 = (b >> 1) - g; let s3 = b + (g >> 1);
        d[i * 4] = (s0 + s3) as! i32;
        d[i * 4 + 1] = (s1 + s2) as! i32;
        d[i * 4 + 2] = (s1 - s2) as! i32;
        d[i * 4 + 3] = (s0 - s3) as! i32;
    }
    for i in 4 {
        let a: i64 = d[i]; let b: i64 = d[4 + i]; let e: i64 = d[8 + i]; let g: i64 = d[12 + i];
        let s0 = a + e + 32; let s1 = a - e + 32;
        let s2 = (b >> 1) - g; let s3 = b + (g >> 1);
        pic[at + i] = pixel(pic[at + i] + ((s0 + s3) >> 6));
        pic[at + ps + i] = pixel(pic[at + ps + i] + ((s1 + s2) >> 6));
        pic[at + ps * 2 + i] = pixel(pic[at + ps * 2 + i] + ((s1 - s2) >> 6));
        pic[at + ps * 3 + i] = pixel(pic[at + ps * 3 + i] + ((s0 - s3) >> 6));
    }
    d.fill(0);
}
inline fn eight(a: i64, b: i64, e: i64, g: i64, i: i64, j: i64, l: i64, m: i64) -> i64, i64, i64, i64, i64, i64, i64, i64 {
    let a0 = a + i; let a2 = a - i;
    let a4 = (e >> 1) - l; let a6 = e + (l >> 1);
    let b0 = a0 + a6; let b2 = a2 + a4; let b4 = a2 - a4; let b6 = a0 - a6;
    let a1 = j - g - m - (m >> 1);
    let a3 = b + m - g - (g >> 1);
    let a5 = m - b + j + (j >> 1);
    let a7 = g + j + b + (b >> 1);
    let b1 = a1 + (a7 >> 2); let b7 = a7 - (a1 >> 2);
    let b3 = a3 + (a5 >> 2); let b5 = (a3 >> 2) - a5;
    return b0 + b7, b2 + b5, b4 + b3, b6 + b1, b6 - b1, b4 - b3, b2 - b5, b0 - b7;
}
fn inverse8(pic: u8[:], at: i64, ps: i64, d: i32[:]) {
    assert(d.len == 64);
    for i in 8 {
        let o = d[i * 8..];
        assert(o.len >= 8);
        let a, b, e, g, m, j, l, q = eight(o[0], o[1], o[2], o[3], o[4], o[5], o[6], o[7]);
        o[0] = a as! i32; o[1] = b as! i32; o[2] = e as! i32; o[3] = g as! i32;
        o[4] = m as! i32; o[5] = j as! i32; o[6] = l as! i32; o[7] = q as! i32;
    }
    for i in 8 {
        let a, b, e, g, m, j, l, q = eight(d[i] as i64 + 32, d[8 + i], d[16 + i], d[24 + i], d[32 + i], d[40 + i], d[48 + i], d[56 + i]);
        let o = at + i;
        pic[o] = pixel(pic[o] + (a >> 6));
        pic[o + ps] = pixel(pic[o + ps] + (b >> 6));
        pic[o + ps * 2] = pixel(pic[o + ps * 2] + (e >> 6));
        pic[o + ps * 3] = pixel(pic[o + ps * 3] + (g >> 6));
        pic[o + ps * 4] = pixel(pic[o + ps * 4] + (m >> 6));
        pic[o + ps * 5] = pixel(pic[o + ps * 5] + (j >> 6));
        pic[o + ps * 6] = pixel(pic[o + ps * 6] + (l >> 6));
        pic[o + ps * 7] = pixel(pic[o + ps * 7] + (q >> 6));
    }
    d.fill(0);
}

// Intra prediction. `edge` holds the pixels around a block of n by n: those to
// the left from the bottom up, the corner at n + 2, and those above it. `two`
// and `three` are the same after filters over two and three neighbours. All
// slanted predictions are rows of these.

var edge: u8[48] = [0; 48];
var two: u8[48] = [0; 48];
var three: u8[48] = [0; 48];
var slant: u8[48] = [0; 48];

inline fn mean2(a: i64, b: i64) -> u8 { return ((a + b + 1) >> 1) as! u8; }
inline fn mean3(a: i64, b: i64, d: i64) -> u8 { return ((a + b * 2 + d + 2) >> 2) as! u8; }
inline fn put_row(pic: u8[:], at: i64, n: i64, from: const u8[:], i: i64) {
    if n == 4 { ks_vp8::store32(pic, at, binary::u32le(from, i)); }
    else { ks_vp8::store64(pic, at, binary::u64le(from, i)); }
}

fn intra(pic: u8[:]) {
    let y = f.y0 + k.y * 16 * f.ys + k.x * 16;
    if k.whole != 0 {
        whole(pic, y, f.ys, 16, k.whole - 1);
        for i in 16 {
            let q: i64 = RASTER[i];
            let at = y + (q >> 2) * 4 * f.ys + (q & 3) * 4;
            if (k.filled >> q & 1) != 0 { inverse4(pic, at, f.ys, coef[i * 16..i * 16 + 16]); continue; }
            let v: i64 = coef[i * 16];
            if v == 0 { continue; }
            coef[i * 16] = 0;
            flat(pic, at, f.ys, 4, (v + 32) >> 6);
        }
        return;
    }
    if k.t8 {
        for b in 4 {
            let bx = b & 1;
            let by = b >> 1;
            let up = by > 0 || k.pu;
            let left = bx > 0 || k.pl;
            let corner = if bx == 0 { if by == 0 { k.pc } else { k.pl } } else { by > 0 || k.pu };
            let right = if b == 0 { k.pu } else if b == 1 { k.pr } else { b == 2 };
            let at = y + by * 8 * f.ys + bx * 8;
            slanted(pic, at, f.ys, 8, modes[PLACE[b * 4]], up, left, corner, right);
            if f.bad { return; }
            if (k.cbp >> b & 1) != 0 { add_large(pic, at, b); }
        }
        return;
    }
    for i in 16 {
        let q: i64 = RASTER[i];
        let bx = q & 3;
        let by = q >> 2;
        let up = by > 0 || k.pu;
        let left = bx > 0 || k.pl;
        let corner = if bx == 0 { if by == 0 { k.pc } else { k.pl } } else { by > 0 || k.pu };
        let right = if by == 0 { if bx == 3 { k.pr } else { k.pu } } else { (RIGHT_OF[q] & 1) != 0 };
        let at = y + by * 4 * f.ys + bx * 4;
        slanted(pic, at, f.ys, 4, modes[PLACE[i]], up, left, corner, right);
        if f.bad { return; }
        if (k.filled >> q & 1) != 0 { add_small(pic, at, f.ys, i); }
    }
}

fn slanted(pic: u8[:], at: i64, ps: i64, n: i64, mode: i64, up: bool, left: bool, corner: bool, right: bool) {
    let ok = match mode {
        0, 3, 7 => up,
        1, 8 => left,
        2 => true,
        _ => up && left && corner,
    };
    if !ok { f.bad = true; return; }
    let z = n + 2;
    if up {
        put_row(edge[..], z + 1, n, pic, at - ps);
        if right { put_row(edge[..], z + 1 + n, n, pic, at - ps + n); }
        else { let e = edge[z + n]; edge[z + 1 + n..z + 1 + n * 2].fill(e); }
    }
    if left { for i in n { edge[z - 1 - i] = pic[at + i * ps - 1]; } }
    if corner { edge[z] = pic[at - ps - 1]; }
    if n == 8 { soften(up, left, corner); }
    if mode == 0 { for i in n { put_row(pic, at + i * ps, n, edge[..], z + 1); } return; }
    if mode == 1 {
        for i in n {
            let v = (edge[z - 1 - i] as u64) * 0x0101010101010101;
            if n == 4 { ks_vp8::store32(pic, at + i * ps, v as! u32); } else { ks_vp8::store64(pic, at + i * ps, v); }
        }
        return;
    }
    if mode == 2 {
        var sum = 0;
        if up { for i in n { sum += edge[z + 1 + i]; } }
        if left { for i in n { sum += edge[z - 1 - i]; } }
        let half = n >> 1;
        let e = if up && left { (sum + n) / (n * 2) } else if up || left { (sum + half) / n } else { 128 };
        let v = (e as! u64) * 0x0101010101010101;
        for i in n { if n == 4 { ks_vp8::store32(pic, at + i * ps, v as! u32); } else { ks_vp8::store64(pic, at + i * ps, v); } }
        return;
    }
    // The last pixels at both ends go on.
    edge[0] = edge[2];
    edge[1] = edge[2];
    let end = z + 1 + n * 2;
    edge[end] = edge[end - 1];
    var a: i64 = edge[0];
    var b: i64 = edge[1];
    for i in 1..end {
        let d: i64 = edge[i + 1];
        two[i] = mean2(b, d);
        three[i] = mean3(a, b, d);
        a = b;
        b = d;
    }
    if mode == 3 { for i in n { put_row(pic, at + i * ps, n, three[..], z + 2 + i); } }
    else if mode == 4 { for i in n { put_row(pic, at + i * ps, n, three[..], z - i); } }
    else if mode == 7 {
        for i in n {
            if (i & 1) == 0 { put_row(pic, at + i * ps, n, two[..], z + 1 + (i >> 1)); }
            else { put_row(pic, at + i * ps, n, three[..], z + 2 + (i >> 1)); }
        }
    } else if mode == 5 {
        for i in n {
            let by = i >> 1;
            for x in by { slant[x] = three[z + 1 - i + 2 * x]; }
            put_row(slant[..], by, n, if (i & 1) == 0 { two[..] } else { three[..] }, z);
            put_row(pic, at + i * ps, n, slant[..], 0);
        }
    } else if mode == 6 {
        for i in n {
            let y = n - 1 - i;
            slant[i * 2] = two[z - 1 - y];
            slant[i * 2 + 1] = three[z - y];
        }
        put_row(slant[..], n * 2, n, three[..], z + 1);
        for i in n { put_row(pic, at + i * ps, n, slant[..], 2 * (n - 1 - i)); }
    } else {
        for i in n + 4 {
            let j = larger(z - 2 - i, 0);
            slant[i * 2] = if j == 0 { edge[2] } else { two[j] };
            slant[i * 2 + 1] = if j < 2 { edge[2] } else { three[j] };
        }
        for i in n { put_row(pic, at + i * ps, n, slant[..], i * 2); }
    }
}
// The edges of an 8x8 block are smoothed first (clause 8.3.2.2.1).
fn soften(up: bool, left: bool, corner: bool) {
    let z = 10;
    let m: i64 = edge[z];
    var a0: i64 = edge[z + 1];
    var l0: i64 = edge[z - 1];
    if up {
        var a = if corner { m } else { a0 };
        var b = a0;
        for i in z + 1..z + 17 {
            let d: i64 = if i == z + 16 { b } else { edge[i + 1] };
            edge[i] = mean3(a, b, d);
            a = b;
            b = d;
        }
    }
    if left {
        var a = if corner { m } else { l0 };
        var b = l0;
        for i in 8 {
            let d: i64 = if i == 7 { b } else { edge[z - 2 - i] };
            edge[z - 1 - i] = mean3(a, b, d);
            a = b;
            b = d;
        }
    }
    if corner {
        if !up { a0 = m; }
        if !left { l0 = m; }
        edge[z] = mean3(a0, m, l0);
    }
}

fn rows_of(pic: u8[:], at: i64, ps: i64, n: i64, v: i64) {
    let e = (v as! u64) * 0x0101010101010101;
    var p = at;
    for _ in n {
        ks_vp8::store64(pic, p, e);
        if n == 16 { ks_vp8::store64(pic, p + 8, e); }
        p += ps;
    }
}
// Predicts all of a luma macroblock.
fn whole(pic: u8[:], at: i64, ps: i64, n: i64, mode: i64) {
    let ok = match mode { 0 => k.pu, 1 => k.pl, 2 => true, _ => k.pu && k.pl && k.pc };
    if !ok { f.bad = true; return; }
    if mode == 0 { upward(pic, at, ps, n); }
    else if mode == 1 { sideward(pic, at, ps, n); }
    else if mode == 2 {
        var sum = 0;
        if k.pu { for i in 16 { sum += pic[at - ps + i]; } }
        if k.pl { for i in 16 { sum += pic[at + i * ps - 1]; } }
        rows_of(pic, at, ps, 16, if k.pu && k.pl { (sum + 16) >> 5 } else if k.pu || k.pl { (sum + 8) >> 4 } else { 128 });
    } else { sloping(pic, at, ps, 16); }
}
fn upward(pic: u8[:], at: i64, ps: i64, n: i64) {
    let a = binary::u64le(pic, at - ps);
    let b = binary::u64le(pic, at - ps + 8);
    for i in n {
        ks_vp8::store64(pic, at + i * ps, a);
        if n == 16 { ks_vp8::store64(pic, at + i * ps + 8, b); }
    }
}
fn sideward(pic: u8[:], at: i64, ps: i64, n: i64) {
    for i in n {
        let v = (pic[at + i * ps - 1] as u64) * 0x0101010101010101;
        ks_vp8::store64(pic, at + i * ps, v);
        if n == 16 { ks_vp8::store64(pic, at + i * ps + 8, v); }
    }
}
fn sloping(pic: u8[:], at: i64, ps: i64, n: i64) {
    let half = n >> 1;
    var across = 0;
    var down = 0;
    for i in half {
        across += (i + 1) * ((pic[at - ps + half + i] as i64) - pic[at - ps + half - 2 - i]);
        down += (i + 1) * ((pic[at - 1 + (half + i) * ps] as i64) - pic[at - 1 + (half - 2 - i) * ps]);
    }
    let by = if n == 16 { 5 } else { 34 };
    let b = (by * across + 32) >> 6;
    let d = (by * down + 32) >> 6;
    let a = 16 * ((pic[at - 1 + (n - 1) * ps] as i64) + pic[at - ps + n - 1]) + 16;
    for y in n {
        var v = a + d * (y - half + 1) - b * (half - 1);
        let row = pic[at + y * ps..at + y * ps + n];
        for x in n { row[x] = pixel(v >> 5); v += b; }
    }
}
fn intra_chroma(pic: u8[:]) {
    let cs = f.ys >> 1;
    let ok = match k.chroma { 0 => true, 1 => k.pl, 2 => k.pu, _ => k.pu && k.pl && k.pc };
    if !ok { f.bad = true; return; }
    for p in 2 {
        let at = (if p == 0 { f.u0 } else { f.v0 }) + k.y * 8 * cs + k.x * 8;
        if k.chroma == 1 { sideward(pic, at, cs, 8); continue; }
        if k.chroma == 2 { upward(pic, at, cs, 8); continue; }
        if k.chroma == 3 { sloping(pic, at, cs, 8); continue; }
        for i in 4 {
            let x = i & 1;
            let y = i >> 1;
            var a = 0;
            var l = 0;
            if k.pu { for j in 4 { a += pic[at - cs + x * 4 + j]; } }
            if k.pl { for j in 4 { l += pic[at - 1 + (y * 4 + j) * cs]; } }
            // Beside the corners, only the closer of the two counts.
            let v = if k.pu && k.pl {
                if x == y { (a + l + 4) >> 3 } else if x == 1 { (a + 2) >> 2 } else { (l + 2) >> 2 }
            } else if k.pu { (a + 2) >> 2 } else if k.pl { (l + 2) >> 2 } else { 128 };
            let e = ((v as! u64) * 0x01010101) as! u32;
            for j in 4 { ks_vp8::store32(pic, at + (y * 4 + j) * cs + x * 4, e); }
        }
    }
}

// Inter prediction (clause 8.4.2).

fn inter(s: Store&) {
    let pic = s.pix[..];
    if k.shape == 0 { piece(pic, 0, 0, 4, 4); return; }
    if k.shape == 1 { piece(pic, 0, 0, 4, 2); piece(pic, 0, 2, 4, 2); return; }
    if k.shape == 2 { piece(pic, 0, 0, 2, 4); piece(pic, 2, 0, 2, 4); return; }
    for i in 4 {
        let x = (i & 1) * 2;
        let y = (i >> 1) * 2;
        let w = 2 - (subs[i] >> 1);
        let n = 2 - (subs[i] & 1);
        piece(pic, x, y, w, n);
        if w == 1 { piece(pic, x + 1, y, w, n); }
        if n == 1 {
            piece(pic, x, y + 1, w, n);
            if w == 1 { piece(pic, x + 1, y + 1, w, n); }
        }
    }
}
fn piece(pic: u8[:], x: i64, y: i64, w: i64, n: i64) {
    let p = 12 + y * 8 + x;
    let a: i64 = refs[p];
    let b: i64 = refs[40 + p];
    let cs = f.ys >> 1;
    let dy = f.y0 + (k.y * 16 + y * 4) * f.ys + k.x * 16 + x * 4;
    let dc = (k.y * 8 + y * 2) * cs + k.x * 8 + x * 2;
    if a >= 0 && b >= 0 {
        fetch(pic, a & 31, vecs[p], x, y, w, n, pre0[..], 0, 256, 320, 16, 8);
        fetch(pic, 32 + (b & 31), vecs[40 + p], x, y, w, n, pre1[..], 0, 256, 320, 16, 8);
        var w0 = 32; var w1 = 32;
        if h.weights == 2 {
            w1 = implicit[(a & 31) * 32 + (b & 31)];
            w0 = 64 - w1;
        }
        let odd = h.weights == 1 && (weighs[a & 31] | weighs[32 + (b & 31)]) != 0;
        join(pic, dy, f.ys, 0, 16, w * 4, n * 4, a & 31, 32 + (b & 31), 0, w0, w1, odd);
        if f.grey { return; }
        join(pic, f.u0 + dc, cs, 256, 8, w * 2, n * 2, a & 31, 32 + (b & 31), 1, w0, w1, odd);
        join(pic, f.v0 + dc, cs, 320, 8, w * 2, n * 2, a & 31, 32 + (b & 31), 2, w0, w1, odd);
        return;
    }
    let e = if a >= 0 { a & 31 } else { 32 + (b & 31) };
    if a < 0 && b < 0 { f.bad = true; return; }
    fetch(pic, e, vecs[if a >= 0 { p } else { 40 + p }], x, y, w, n, pic, dy, f.u0 + dc, f.v0 + dc, f.ys, cs);
    if h.weights != 1 || weighs[e] == 0 { return; }
    if (weighs[e] & 1) != 0 { weigh(pic, dy, f.ys, w * 4, n * 4, weight[e * 6], weight[e * 6 + 1], h.log_y); }
    if (weighs[e] & 2) != 0 {
        weigh(pic, f.u0 + dc, cs, w * 2, n * 2, weight[e * 6 + 2], weight[e * 6 + 3], h.log_c);
        weigh(pic, f.v0 + dc, cs, w * 2, n * 2, weight[e * 6 + 4], weight[e * 6 + 5], h.log_c);
    }
}
var weigh_table: u8[256] = [0; 256];
fn weigh(pic: u8[:], at: i64, ps: i64, w: i64, n: i64, by: i64, more: i64, log: i64) {
    let round = if log > 0 { 1 << (log - 1) } else { 0 };
    if w * n < 128 {
        for y in n {
            let row = pic[at + y * ps..at + y * ps + w];
            for x in w { row[x] = pixel(((row[x] * by + round) >> log) + more); }
        }
        return;
    }
    for i in 256 { weigh_table[i] = pixel(((i * by + round) >> log) + more); }
    for y in n {
        let row = pic[at + y * ps..at + y * ps + w];
        for x in w { row[x] = weigh_table[row[x]]; }
    }
}
fn join(pic: u8[:], at: i64, ps: i64, from: i64, fs: i64, w: i64, n: i64, a: i64, b: i64, plane: i64,
        w0: i64, w1: i64, odd: bool) {
    if odd {
        let log = if plane == 0 { h.log_y } else { h.log_c };
        let wa = weight[a * 6 + plane * 2];
        let wb = weight[b * 6 + plane * 2];
        let more = (weight[a * 6 + plane * 2 + 1] + weight[b * 6 + plane * 2 + 1] + 1) >> 1;
        for y in n {
            for x in w {
                let e = from + y * fs + x;
                pic[at + y * ps + x] = pixel(((pre0[e] * wa + pre1[e] * wb + (1 << log)) >> (log + 1)) + more);
            }
        }
        return;
    }
    let plain = w0 == 32;
    let e0 = w0 as! u64;
    let e1 = w1 as! u64;
    for y in n {
        var x = 0;
        while x < w {
            let p = binary::u64le(pre0[..], from + y * fs + x);
            let q = binary::u64le(pre1[..], from + y * fs + x);
            var v = mean8(p, q);
            if !plain {
                // Kept positive by 256 times 64, which the limits take off.
                let even = ((p & M8) * e0 + (q & M8) * e1 + 0x4020402040204020) >> 6;
                let odds = (((p >> 8) & M8) * e0 + ((q >> 8) & M8) * e1 + 0x4020402040204020) >> 6;
                v = ks_vp8::swar_clip256(even & 0x03FF03FF03FF03FF) | (ks_vp8::swar_clip256(odds & 0x03FF03FF03FF03FF) << 8);
            }
            let to = at + y * ps + x;
            if w >= 8 { ks_vp8::store64(pic, to, v); }
            else if w == 4 { ks_vp8::store32(pic, to, v as! u32); }
            else { pic[to] = v as! u8; pic[to + 1] = (v >> 8) as! u8; }
            x += 8;
        }
    }
}
inline fn mean8(a: u64, b: u64) -> u64 { return (a | b) - (((a ^ b) >> 1) & 0x7F7F7F7F7F7F7F7F); }

// Brings a part, w by n blocks, of the reference `e` as the vector v says.
fn fetch(pic: const u8[:], e: i64, v: u32, x: i64, y: i64, w: i64, n: i64,
         out: u8[:], oy: i64, ou: i64, ov: i64, os: i64, ocs: i64) {
    let base = list_at[e];
    let ys = f.ys;
    let bw = w * 4;
    let bn = n * 4;
    let px = k.x * 16 + x * 4 + (vx(v) >> 2);
    let py = k.y * 16 + y * 4 + (vy(v) >> 2);
    let fw = f.cols * 16;
    let fh = f.rows * 16;
    let dx = vx(v) & 3;
    let dy = vy(v) & 3;
    if px < 2 || py < 2 || px + bw + 3 > fw || py + bn + 3 > fh {
        rim_of(pic, base, ys, fw, fh, px - 2, py - 2, bw + 5, bn + 5);
        luma(rim[..], 2 * 32 + 2, 32, out, oy, os, bw, bn, dx, dy);
    } else { luma(pic, base + py * ys + px, ys, out, oy, os, bw, bn, dx, dy); }
    if f.grey { return; }
    let cs = ys >> 1;
    let cx = k.x * 8 + x * 2 + (vx(v) >> 3);
    let cy = k.y * 8 + y * 2 + (vy(v) >> 3);
    let ex = vx(v) & 7;
    let ey = vy(v) & 7;
    let cb = base + ys * fh;
    let cr = cb + cs * (fh >> 1);
    if cx < 0 || cy < 0 || cx + w * 2 + 1 > fw >> 1 || cy + n * 2 + 1 > fh >> 1 {
        rim_of(pic, cb, cs, fw >> 1, fh >> 1, cx, cy, w * 2 + 1, n * 2 + 1);
        slope(rim[..], 0, 32, out, ou, ocs, w * 2, n * 2, ex, ey);
        rim_of(pic, cr, cs, fw >> 1, fh >> 1, cx, cy, w * 2 + 1, n * 2 + 1);
        slope(rim[..], 0, 32, out, ov, ocs, w * 2, n * 2, ex, ey);
    } else {
        slope(pic, cb + cy * cs + cx, cs, out, ou, ocs, w * 2, n * 2, ex, ey);
        slope(pic, cr + cy * cs + cx, cs, out, ov, ocs, w * 2, n * 2, ex, ey);
    }
}
// Copies a part of a picture, with its edge pixels repeated outside it.
fn rim_of(pic: const u8[:], from: i64, rs: i64, rw: i64, rh: i64, x: i64, y: i64, w: i64, n: i64) {
    let before = limit(-x, 0, w);
    let inside = limit(rw - x, 0, w);
    for i in n {
        let row = from + limit(y + i, 0, rh - 1) * rs;
        let o = rim[i * 32..i * 32 + w];
        if before > 0 { o[..before].fill(pic[row]); }
        if inside > before { o[before..inside].copy_from(pic[row + x + before..row + x + inside]); }
        if inside < w { o[if inside > before { inside } else { before }..].fill(pic[row + rw - 1]); }
    }
}
fn slope(src: const u8[:], sp: i64, ss: i64, out: u8[:], op: i64, os: i64, w: i64, n: i64, ex: i64, ey: i64) {
    if ex == 0 && ey == 0 { copy(src, sp, ss, out, op, os, w, n); return; }
    let a = ((8 - ex) * (8 - ey)) as! u64;
    let b = (ex * (8 - ey)) as! u64;
    let d = ((8 - ex) * ey) as! u64;
    let e = (ex * ey) as! u64;
    var p = sp;
    var to = op;
    var r0 = binary::u64le(src, p);
    var r1 = binary::u64le(src, p + 1);
    for _ in n {
        p += ss;
        let s0 = binary::u64le(src, p);
        let s1 = binary::u64le(src, p + 1);
        let even = (r0 & M8) * a + (r1 & M8) * b + (s0 & M8) * d + (s1 & M8) * e + ONES * 32;
        let odd = ((r0 >> 8) & M8) * a + ((r1 >> 8) & M8) * b + ((s0 >> 8) & M8) * d + ((s1 >> 8) & M8) * e + ONES * 32;
        let v = ((even >> 6) & M8) | (((odd >> 6) & M8) << 8);
        if w == 8 { ks_vp8::store64(out, to, v); }
        else if w == 4 { ks_vp8::store32(out, to, v as! u32); }
        else { out[to] = v as! u8; out[to + 1] = (v >> 8) as! u8; }
        r0 = s0;
        r1 = s1;
        to += os;
    }
}
fn copy(src: const u8[:], sp: i64, ss: i64, out: u8[:], op: i64, os: i64, w: i64, n: i64) {
    var p = sp;
    var to = op;
    for _ in n {
        let v = binary::u64le(src, p);
        if w >= 8 {
            ks_vp8::store64(out, to, v);
            if w == 16 { ks_vp8::store64(out, to + 8, binary::u64le(src, p + 8)); }
        } else if w == 4 { ks_vp8::store32(out, to, v as! u32); }
        else { out[to] = v as! u8; out[to + 1] = (v >> 8) as! u8; }
        p += ss;
        to += os;
    }
}
fn blend(src: const u8[:], sp: i64, ss: i64, out: u8[:], op: i64, os: i64, w: i64, n: i64) {
    for y in n {
        var x = 0;
        while x < w {
            let to = op + y * os + x;
            let v = mean8(binary::u64le(src, sp + y * ss + x), if w == 4 { binary::u32le(out, to) } else { binary::u64le(out, to) });
            if w == 4 { ks_vp8::store32(out, to, v as! u32); } else { ks_vp8::store64(out, to, v); }
            x += 8;
        }
    }
}

// Clause 8.4.2.2.1: whole and half places, and the means of two of those.
fn luma(src: const u8[:], sp: i64, ss: i64, out: u8[:], op: i64, os: i64, w: i64, n: i64, dx: i64, dy: i64) {
    if dx == 0 && dy == 0 { copy(src, sp, ss, out, op, os, w, n); return; }
    if dy == 0 {
        six_across(src, sp, ss, out, op, os, w, n);
        if dx != 2 { blend(src, sp + (dx >> 1), ss, out, op, os, w, n); }
        return;
    }
    if dx == 0 {
        six_down(src, sp, ss, out, op, os, w, n);
        if dy != 2 { blend(src, sp + (dy >> 1) * ss, ss, out, op, os, w, n); }
        return;
    }
    if dx == 2 || dy == 2 {
        six_both(src, sp, ss, out, op, os, w, n);
        if dy != 2 { six_across(src, sp + (dy >> 1) * ss, ss, tmp0[..], 0, 16, w, n); }
        else if dx != 2 { six_down(src, sp + (dx >> 1), ss, tmp0[..], 0, 16, w, n); }
        else { return; }
    } else {
        six_across(src, sp + (dy >> 1) * ss, ss, out, op, os, w, n);
        six_down(src, sp + (dx >> 1), ss, tmp0[..], 0, 16, w, n);
    }
    blend(tmp0[..], 0, 16, out, op, os, w, n);
}
// The factors are 1, -5, 20, 20, -5 and 1. Lanes stay positive by 256 times 32.
inline fn six(a: u64, b: u64, d: u64) -> u64 {
    return ks_vp8::swar_clip256(((a + d * 20 + 0x2010201020102010 - b * 5) >> 5) & 0x07FF07FF07FF07FF);
}
fn six_across(src: const u8[:], sp: i64, ss: i64, out: u8[:], op: i64, os: i64, w: i64, n: i64) {
    for y in n {
        var x = 0;
        while x < w {
            let s = src[sp + y * ss + x - 2..];
            assert(s.len >= 16);
            let r0 = binary::u64le(s, 0); let r1 = binary::u64le(s, 1); let r2 = binary::u64le(s, 2);
            let r3 = binary::u64le(s, 3); let r4 = binary::u64le(s, 4); let r5 = binary::u64le(s, 5);
            let even = six((r0 & M8) + (r5 & M8), (r1 & M8) + (r4 & M8), (r2 & M8) + (r3 & M8));
            let odd = six(((r0 >> 8) & M8) + ((r5 >> 8) & M8), ((r1 >> 8) & M8) + ((r4 >> 8) & M8), ((r2 >> 8) & M8) + ((r3 >> 8) & M8));
            let v = even | (odd << 8);
            let to = op + y * os + x;
            if w == 4 { ks_vp8::store32(out, to, v as! u32); } else { ks_vp8::store64(out, to, v); }
            x += 8;
        }
    }
}
fn six_down(src: const u8[:], sp: i64, ss: i64, out: u8[:], op: i64, os: i64, w: i64, n: i64) {
    var x = 0;
    while x < w {
        var p = sp + x - 2 * ss;
        var r0 = binary::u64le(src, p);
        var r1 = binary::u64le(src, p + ss);
        var r2 = binary::u64le(src, p + ss * 2);
        var r3 = binary::u64le(src, p + ss * 3);
        var r4 = binary::u64le(src, p + ss * 4);
        p += ss * 5;
        var to = op + x;
        for _ in n {
            let r5 = binary::u64le(src, p);
            let even = six((r0 & M8) + (r5 & M8), (r1 & M8) + (r4 & M8), (r2 & M8) + (r3 & M8));
            let odd = six(((r0 >> 8) & M8) + ((r5 >> 8) & M8), ((r1 >> 8) & M8) + ((r4 >> 8) & M8), ((r2 >> 8) & M8) + ((r3 >> 8) & M8));
            let v = even | (odd << 8);
            if w == 4 { ks_vp8::store32(out, to, v as! u32); } else { ks_vp8::store64(out, to, v); }
            r0 = r1; r1 = r2; r2 = r3; r3 = r4; r4 = r5;
            p += ss;
            to += os;
        }
        x += 8;
    }
}
inline fn six_raw(a: u64, b: u64, d: u64) -> u64 { return a + d * 20 + ONES * 2560 - b * 5; }
// The same filter over its own results. Those are 2560 too large each, so that
// they are positive, and the sum is rounded a part at a time to fit 16 bits.
inline fn six_again(a: u64, b: u64, d: u64) -> u64 {
    let u = ((a + 0x8000800080008000 - b) >> 2) & 0x3FFF3FFF3FFF3FFF;
    let v = d + 0x8000800080008000 - b;
    let t = ((u + (v & 0x0003000300030003)) >> 2) & 0x3FFF3FFF3FFF3FFF;
    let z = ((v >> 2) & 0x3FFF3FFF3FFF3FFF) + t + d;
    return ks_vp8::swar_clip256((((z + ONES * 32) >> 6) & 0x03FF03FF03FF03FF) + ONES * 16);
}
fn six_both(src: const u8[:], sp: i64, ss: i64, out: u8[:], op: i64, os: i64, w: i64, n: i64) {
    var x = 0;
    while x < w {
        for y in n + 5 {
            let s = src[sp + (y - 2) * ss + x - 2..];
            assert(s.len >= 16);
            let r0 = binary::u64le(s, 0); let r1 = binary::u64le(s, 1); let r2 = binary::u64le(s, 2);
            let r3 = binary::u64le(s, 3); let r4 = binary::u64le(s, 4); let r5 = binary::u64le(s, 5);
            wide[y * 2] = six_raw((r0 & M8) + (r5 & M8), (r1 & M8) + (r4 & M8), (r2 & M8) + (r3 & M8));
            wide[y * 2 + 1] = six_raw(((r0 >> 8) & M8) + ((r5 >> 8) & M8), ((r1 >> 8) & M8) + ((r4 >> 8) & M8), ((r2 >> 8) & M8) + ((r3 >> 8) & M8));
        }
        for y in n {
            let q = wide[y * 2..];
            assert(q.len >= 12);
            let v = six_again(q[0] + q[10], q[2] + q[8], q[4] + q[6]) | (six_again(q[1] + q[11], q[3] + q[9], q[5] + q[7]) << 8);
            let to = op + y * os + x;
            if w == 4 { ks_vp8::store32(out, to, v as! u32); } else { ks_vp8::store64(out, to, v); }
        }
        x += 8;
    }
}

// Smoothing the edges of blocks (clause 8.7), after the whole picture.

var force: i64[4] = [0; 4];

fn deblock(s: Store&) {
    for i in f.all {
        let b = borders[cut[i] - 1];
        if b.off { continue; }
        let x = i % f.cols;
        let y = i / f.cols;
        let word: i64 = info[i];
        let qp = (word >> 16) & 63;
        let bits: i64 = coded[i];
        let own = (word & INTRA) != 0;
        let at = f.y0 + y * 16 * f.ys + x * 16;
        let to = y * 8 * (f.ys >> 1) + x * 8;
        let calm = !own && bits == 0 && (word & EVEN) != 0;
        for pass in 2 {
            let across = pass == 0;
            let far = if across { 1 } else { f.cols };
            let here = if across { x > 0 } else { y > 0 };
            if here && (!b.own || cut[i - far] == cut[i]) {
                let other: i64 = info[i - far];
                if own || (other & INTRA) != 0 { force[..].fill(4); }
                else { outer(s, x, y, across, bits, coded[i - far]); }
                edges(s.pix[..], at, to, across, 0, qp, (other >> 16) & 63, b);
            }
            if calm { continue; }
            for e in 1..4 {
                if (word & T8) != 0 && e != 2 { continue; }
                if own { force[..].fill(3); }
                else if !inner(s, x, y, e, across, bits, word) { continue; }
                edges(s.pix[..], at, to, across, e, qp, qp, b);
            }
        }
    }
}
// How strong the edge between two macroblocks is, for each block along it.
fn outer(s: Store&, x: i64, y: i64, across: bool, bits: i64, others: i64) {
    let w4 = f.cols * 4;
    let q = f.m0 * 32 + y * 4 * w4 + x * 4;
    let e = f.m0 * 8 + y * 2 * (w4 >> 1) + x * 2;
    for j in 4 {
        let a = if across { (bits >> (j * 4)) | (others >> (j * 4 + 3)) } else { (bits >> j) | (others >> (12 + j)) };
        if (a & 1) != 0 { force[j] = 2; continue; }
        force[j] = if across { differs(s, q + j * w4, 1, e + (j >> 1) * (w4 >> 1), 1) as i64 }
            else { differs(s, q + j, w4, e + (j >> 1), w4 >> 1) as i64 };
    }
}
fn inner(s: Store&, x: i64, y: i64, i: i64, across: bool, bits: i64, word: i64) -> bool {
    var any = 0;
    for j in 4 {
        let a = if across { (bits >> (j * 4 + i)) | (bits >> (j * 4 + i - 1)) } else { (bits >> (i * 4 + j)) | (bits >> (i * 4 + j - 4)) };
        force[j] = (a & 1) * 2;
        any |= a & 1;
    }
    // Vectors of whole quarters only differ in the middle.
    if (word & EVEN) != 0 || ((word & QUARTERS) != 0 && i != 2) { return any != 0; }
    let w4 = f.cols * 4;
    let q = f.m0 * 32 + y * 4 * w4 + x * 4 + (if across { i } else { i * w4 });
    let e = f.m0 * 8 + y * 2 * (w4 >> 1) + x * 2 + (if across { i >> 1 } else { (i >> 1) * (w4 >> 1) });
    // The references of a quarter are the same throughout.
    let back = if i == 2 { 1 } else { 0 };
    for j in 4 {
        if force[j] != 0 { continue; }
        if if across { differs(s, q + j * w4, 1, e + (j >> 1) * (w4 >> 1), back) } else { differs(s, q + j, w4, e + (j >> 1), back * (w4 >> 1)) } {
            force[j] = 1;
            any = 1;
        }
    }
    return any != 0;
}
inline fn apart(a: u32, b: u32) -> bool {
    if a == b { return false; }
    let dx = vx(a) - vx(b);
    let dy = vy(a) - vy(b);
    return dx >= 4 || dx <= -4 || dy >= 4 || dy <= -4;
}
// Does a block have other references than the one before it, or vectors a pixel
// or more apart? The places are those of its vector and its reference.
fn differs(s: Store&, q: i64, by: i64, e: i64, back: i64) -> bool {
    let p = q - by;
    let g = e - back;
    let a0 = s.mv[p];
    let b0 = s.mv[q];
    let p0 = s.from[g];
    let q0 = s.from[e];
    let more = room4 >> 2;
    let p1 = s.from[g + more];
    let q1 = s.from[e + more];
    if p1 == 255 && q1 == 255 { return p0 != q0 || apart(a0, b0); }
    if !((p0 == q0 && p1 == q1) || (p0 == q1 && p1 == q0)) { return true; }
    let a1 = s.mv[room4 + p];
    let b1 = s.mv[room4 + q];
    if p0 != p1 {
        // One picture each, or two different ones.
        if p0 == q0 { return (p0 != 255 && apart(a0, b0)) || (p1 != 255 && apart(a1, b1)); }
        return (p0 != 255 && apart(a0, b1)) || (p1 != 255 && apart(a1, b0));
    }
    return (apart(a0, b0) || apart(a1, b1)) && (apart(a0, b1) || apart(a1, b0));
}

fn edges(pic: u8[:], at: i64, to: i64, across: bool, e: i64, qa: i64, qb: i64, b: Border&) {
    let qp = (qa + qb + 1) >> 1;
    let ia = limit(qp + b.alpha, 0, 51);
    let ib = limit(qp + b.beta, 0, 51);
    if ks_h264_tables::ALPHA[ia] != 0 && ks_h264_tables::BETA[ib] != 0 {
        let strong = force[0] == 4;
        let q = at + (if across { e * 4 } else { e * 4 * f.ys });
        for j in 2 {
            let one = force[j * 2];
            let two = force[j * 2 + 1];
            if (one | two) == 0 { continue; }
            var t: u64 = 0;
            var on: u64 = 0;
            if !strong {
                if one != 0 { t = (ks_h264_tables::TC0[ia * 3 + one - 1] as u64) * 0x00010001; on = 0x00FF00FF; }
                if two != 0 { t |= (ks_h264_tables::TC0[ia * 3 + two - 1] as u64) << 32 | (ks_h264_tables::TC0[ia * 3 + two - 1] as u64) << 48; on |= 0x00FF00FF00000000; }
            } else { on = M8; }
            smooth(pic, q + j * 8 * (if across { f.ys } else { 1 }), f.ys, across, ks_h264_tables::ALPHA[ia], ks_h264_tables::BETA[ib], t, on, strong, false);
        }
    }
    if f.grey || (e & 1) != 0 { return; }
    let cs = f.ys >> 1;
    for p in 2 {
        let by = if p == 0 { b.cb } else { b.cr };
        let qc = (chroma_qp(qa, by) + chroma_qp(qb, by) + 1) >> 1;
        let ja = limit(qc + b.alpha, 0, 51);
        let jb = limit(qc + b.beta, 0, 51);
        if ks_h264_tables::ALPHA[ja] == 0 || ks_h264_tables::BETA[jb] == 0 { continue; }
        let strong = force[0] == 4;
        var t: u64 = 0;
        var on: u64 = 0;
        for j in 4 {
            if force[j] == 0 { continue; }
            on |= 0xFF << ((j * 16) as! u64);
            if !strong { t |= (ks_h264_tables::TC0[ja * 3 + force[j] - 1] as u64) << ((j * 16) as! u64); }
        }
        let q = to + (if p == 0 { f.u0 } else { f.v0 }) + (if across { e * 2 } else { e * 2 * cs });
        smooth(pic, q, cs, across, ks_h264_tables::ALPHA[ja], ks_h264_tables::BETA[jb], t, on, strong, true);
    }
}

inline fn cross(a: u64, b: u64, s: u64, m: u64) -> u64, u64 {
    let t = ((a >> s) ^ b) & m;
    return a ^ (t << s), b ^ t;
}
// Turns eight rows of eight pixels into columns.
inline fn turn(w0: u64, w1: u64, w2: u64, w3: u64, w4: u64, w5: u64, w6: u64, w7: u64) -> u64, u64, u64, u64, u64, u64, u64, u64 {
    let a0, a1 = cross(w0, w1, 8, M8);
    let a2, a3 = cross(w2, w3, 8, M8);
    let a4, a5 = cross(w4, w5, 8, M8);
    let a6, a7 = cross(w6, w7, 8, M8);
    let b0, b2 = cross(a0, a2, 16, 0x0000FFFF0000FFFF);
    let b1, b3 = cross(a1, a3, 16, 0x0000FFFF0000FFFF);
    let b4, b6 = cross(a4, a6, 16, 0x0000FFFF0000FFFF);
    let b5, b7 = cross(a5, a7, 16, 0x0000FFFF0000FFFF);
    let c0, c4 = cross(b0, b4, 32, 0x00000000FFFFFFFF);
    let c1, c5 = cross(b1, b5, 32, 0x00000000FFFFFFFF);
    let c2, c6 = cross(b2, b6, 32, 0x00000000FFFFFFFF);
    let c3, c7 = cross(b3, b7, 32, 0x00000000FFFFFFFF);
    return c0, c1, c2, c3, c4, c5, c6, c7;
}
// Bit 9 of a lane is set where the two differ by no more than the limit in it.
inline fn near(a: u64, b: u64, by: u64) -> u64 { return ((a + by) - b) & ((b + by) - a); }
inline fn spread(bits: u64) -> u64 {
    let e = (bits >> 1) & 0x0100010001000100;
    return e - (e >> 8);
}
inline fn pick(m: u64, a: u64, b: u64) -> u64 { return b ^ ((a ^ b) & m); }
// Keeps lanes of 256 plus a number within that number plus or minus t.
inline fn within(v: u64, t: u64) -> u64 {
    let lo = 0x0100010001000100 - t;
    let hi = 0x0100010001000100 + t;
    let under_lo = ((lo | 0x8000800080008000) - v) & 0x8000800080008000;
    let a = pick(under_lo | (under_lo - (under_lo >> 15)), lo, v);
    let over_hi = ((a | 0x8000800080008000) - hi) & 0x8000800080008000;
    return pick(over_hi | (over_hi - (over_hi >> 15)), hi, a);
}

// Smooths eight places along an edge, those whose lanes in `on` are set. The
// even and the odd ones have a word each.
fn smooth(pic: u8[:], at: i64, ps: i64, across: bool, alpha: i64, beta: i64, tc: u64, on: u64, strong: bool, chroma: bool) {
    let ka = ((alpha + 0x01FF) as! u64) * ONES;
    let kb = ((beta + 0x01FF) as! u64) * ONES;
    if !across {
        let p1 = binary::u64le(pic, at - 2 * ps);
        let p0 = binary::u64le(pic, at - ps);
        let q0 = binary::u64le(pic, at);
        let q1 = binary::u64le(pic, at + ps);
        let m0 = on & rough(p1, p0, q0, q1, ka, kb);
        let m1 = on & rough(p1 >> 8, p0 >> 8, q0 >> 8, q1 >> 8, ka, kb);
        if (m0 | m1) == 0 { return; }
        if chroma {
            let b, d = smooth_two(p1, p0, q0, q1, m0, m1, tc, strong);
            ks_vp8::store64(pic, at - ps, b);
            ks_vp8::store64(pic, at, d);
            return;
        }
        let p2 = binary::u64le(pic, at - 3 * ps);
        let q2 = binary::u64le(pic, at + 2 * ps);
        if strong {
            let a, b, c1, d, e, g = strongly(binary::u64le(pic, at - 4 * ps), p2, p1, p0, q0, q1, q2, binary::u64le(pic, at + 3 * ps), m0, m1, alpha, kb);
            ks_vp8::store64(pic, at - 3 * ps, a);
            ks_vp8::store64(pic, at - 2 * ps, b);
            ks_vp8::store64(pic, at - ps, c1);
            ks_vp8::store64(pic, at, d);
            ks_vp8::store64(pic, at + ps, e);
            ks_vp8::store64(pic, at + 2 * ps, g);
            return;
        }
        let a, b, d, e = weakly(p2, p1, p0, q0, q1, q2, m0, m1, tc, kb);
        ks_vp8::store64(pic, at - 2 * ps, a);
        ks_vp8::store64(pic, at - ps, b);
        ks_vp8::store64(pic, at, d);
        ks_vp8::store64(pic, at + ps, e);
        return;
    }
    let s = pic[at - 4..at + 4 + 7 * ps];
    let p3, p2, p1, p0, q0, q1, q2, q3 = turn(binary::u64le(s, 0), binary::u64le(s, ps), binary::u64le(s, ps * 2), binary::u64le(s, ps * 3),
        binary::u64le(s, ps * 4), binary::u64le(s, ps * 5), binary::u64le(s, ps * 6), binary::u64le(s, ps * 7));
    let m0 = on & rough(p1, p0, q0, q1, ka, kb);
    let m1 = on & rough(p1 >> 8, p0 >> 8, q0 >> 8, q1 >> 8, ka, kb);
    if (m0 | m1) == 0 { return; }
    var a = p2; var b = p1; var c1 = p0; var d = q0; var e = q1; var g = q2;
    if chroma { c1, d = smooth_two(p1, p0, q0, q1, m0, m1, tc, strong); }
    else if strong { a, b, c1, d, e, g = strongly(p3, p2, p1, p0, q0, q1, q2, q3, m0, m1, alpha, kb); }
    else { b, c1, d, e = weakly(p2, p1, p0, q0, q1, q2, m0, m1, tc, kb); }
    let r0, r1, r2, r3, r4, r5, r6, r7 = turn(p3, a, b, c1, d, e, g, q3);
    ks_vp8::store64(s, 0, r0);
    ks_vp8::store64(s, ps, r1);
    ks_vp8::store64(s, ps * 2, r2);
    ks_vp8::store64(s, ps * 3, r3);
    ks_vp8::store64(s, ps * 4, r4);
    ks_vp8::store64(s, ps * 5, r5);
    ks_vp8::store64(s, ps * 6, r6);
    ks_vp8::store64(s, ps * 7, r7);
}
// Where the step at the edge is small enough to be a fault of the encoder.
inline fn rough(p1: u64, p0: u64, q0: u64, q1: u64, ka: u64, kb: u64) -> u64 {
    return spread(near(p0 & M8, q0 & M8, ka) & near(p1 & M8, p0 & M8, kb) & near(q1 & M8, q0 & M8, kb));
}
inline fn move_by(p1: u64, p0: u64, q0: u64, q1: u64, t: u64) -> u64 {
    return within(((q0 * 4 + p1 + ONES * 2052 - p0 * 4 - q1) >> 3) & 0x01FF01FF01FF01FF, t);
}
inline fn two_lanes(x1: u64, x0: u64, y0: u64, y1: u64, m: u64, tc: u64, strong: bool) -> u64, u64 {
    let p1 = x1 & M8; let p0 = x0 & M8; let q0 = y0 & M8; let q1 = y1 & M8;
    if strong {
        return pick(m, ((p1 * 2 + p0 + q1 + ONES * 2) >> 2) & M8, p0), pick(m, ((q1 * 2 + q0 + p1 + ONES * 2) >> 2) & M8, q0);
    }
    let by = move_by(p1, p0, q0, q1, tc + ONES);
    return pick(m, ks_vp8::swar_clip256(p0 + by), p0), pick(m, ks_vp8::swar_clip256(q0 + ONES * 512 - by), q0);
}
fn smooth_two(p1: u64, p0: u64, q0: u64, q1: u64, m0: u64, m1: u64, tc: u64, strong: bool) -> u64, u64 {
    let a, b = two_lanes(p1, p0, q0, q1, m0, tc, strong);
    let d, e = two_lanes(p1 >> 8, p0 >> 8, q0 >> 8, q1 >> 8, m1, tc, strong);
    return a | (d << 8), b | (e << 8);
}
inline fn weak_lanes(x2: u64, x1: u64, x0: u64, y0: u64, y1: u64, y2: u64, m: u64, tc: u64, kb: u64) -> u64, u64, u64, u64 {
    let p2 = x2 & M8; let p1 = x1 & M8; let p0 = x0 & M8;
    let q0 = y0 & M8; let q1 = y1 & M8; let q2 = y2 & M8;
    let mp = m & spread(near(p2, p0, kb));
    let mq = m & spread(near(q2, q0, kb));
    let by = move_by(p1, p0, q0, q1, tc + (mp & ONES) + (mq & ONES));
    let half = ((p0 + q0 + ONES) >> 1) & M8;
    let np = within(((p2 + half + ONES * 512 - p1 * 2) >> 1) & 0x03FF03FF03FF03FF, tc);
    let nq = within(((q2 + half + ONES * 512 - q1 * 2) >> 1) & 0x03FF03FF03FF03FF, tc);
    return pick(mp, (p1 + np - ONES * 256) & M8, p1), pick(m, ks_vp8::swar_clip256(p0 + by), p0),
        pick(m, ks_vp8::swar_clip256(q0 + ONES * 512 - by), q0), pick(mq, (q1 + nq - ONES * 256) & M8, q1);
}
fn weakly(p2: u64, p1: u64, p0: u64, q0: u64, q1: u64, q2: u64, m0: u64, m1: u64, tc: u64, kb: u64) -> u64, u64, u64, u64 {
    let a, b, d, e = weak_lanes(p2, p1, p0, q0, q1, q2, m0, tc, kb);
    let g, i, j, l = weak_lanes(p2 >> 8, p1 >> 8, p0 >> 8, q0 >> 8, q1 >> 8, q2 >> 8, m1, tc, kb);
    return a | (g << 8), b | (i << 8), d | (j << 8), e | (l << 8);
}
inline fn strong_lanes(x3: u64, x2: u64, x1: u64, x0: u64, y0: u64, y1: u64, y2: u64, y3: u64, m: u64, alpha: i64, kb: u64) -> u64, u64, u64, u64, u64, u64 {
    let p3 = x3 & M8; let p2 = x2 & M8; let p1 = x1 & M8; let p0 = x0 & M8;
    let q0 = y0 & M8; let q1 = y1 & M8; let q2 = y2 & M8; let q3 = y3 & M8;
    let close = m & spread(near(p0, q0, (((alpha >> 2) + 0x0201) as! u64) * ONES));
    let mp = close & spread(near(p2, p0, kb));
    let mq = close & spread(near(q2, q0, kb));
    let mid = p0 + q0;
    let less_p = pick(m, ((p1 * 2 + p0 + q1 + ONES * 2) >> 2) & M8, p0);
    let less_q = pick(m, ((q1 * 2 + q0 + p1 + ONES * 2) >> 2) & M8, q0);
    return pick(mp, ((p3 * 2 + p2 * 3 + p1 + mid + ONES * 4) >> 3) & M8, p2),
        pick(mp, ((p2 + p1 + mid + ONES * 2) >> 2) & M8, p1),
        pick(mp, ((p2 + (p1 + mid) * 2 + q1 + ONES * 4) >> 3) & M8, less_p),
        pick(mq, ((q2 + (q1 + mid) * 2 + p1 + ONES * 4) >> 3) & M8, less_q),
        pick(mq, ((q2 + q1 + mid + ONES * 2) >> 2) & M8, q1),
        pick(mq, ((q3 * 2 + q2 * 3 + q1 + mid + ONES * 4) >> 3) & M8, q2);
}
fn strongly(p3: u64, p2: u64, p1: u64, p0: u64, q0: u64, q1: u64, q2: u64, q3: u64, m0: u64, m1: u64, alpha: i64, kb: u64) -> u64, u64, u64, u64, u64, u64 {
    let a, b, d, e, g, i = strong_lanes(p3, p2, p1, p0, q0, q1, q2, q3, m0, alpha, kb);
    let a1, b1, d1, e1, g1, i1 = strong_lanes(p3 >> 8, p2 >> 8, p1 >> 8, p0 >> 8, q0 >> 8, q1 >> 8, q2 >> 8, q3 >> 8, m1, alpha, kb);
    return a | (a1 << 8), b | (b1 << 8), d | (d1 << 8), e | (e1 << 8), g | (g1 << 8), i | (i1 << 8);
}
