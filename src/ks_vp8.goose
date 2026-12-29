// VP8 elementary frames (RFC 6386). Each session owns four padded I420
// pictures. References are offsets, so refresh and copy never move pixels.
namespace ks_vp8;
import std;

const ID: i64 = 1;
const WIDTH: i64 = 2;
const HEIGHT: i64 = 3;
const KEY: i64 = 7;
const STAMP: i64 = 8;
const WANTED: i64 = 9;
const MODE: i64 = 11;

struct Entropy {
    coeff: i64[1056] = [0; 1056],
    mv: i64[38] = [
        162,128,225,146,172,147,214,39,156,128,129,132,75,145,178,206,239,254,254,
        164,128,204,170,119,235,140,230,228,128,130,130,74,148,180,203,236,254,254
    ],
    y: i64[4] = [112,86,140,37],
    uv: i64[3] = [162,101,204]
}
struct MV { x: i64 = 0, y: i64 = 0 }
// Retain the right and bottom edge vectors for subsequent split blocks.
struct Neighbor {
    frame: i64 = 0, split: bool = false,
    bottom: MV[4] = [MV {}; 4], right: MV[4] = [MV {}; 4]
}
struct Session {
    id: i64 = 0, used: i64 = 0, w: i64 = 0, h: i64 = 0,
    refs: i64[4] = [0; 4],
    probs: Entropy = Entropy {},
    absolute: bool = false,
    quant: i64[4] = [0; 4], filter: i64[4] = [0; 4],
    delta: i64[8] = [0; 8],
    segments: u8[16384] = [0; 16384],
    // Reused reconstruction scratch.
    levels: u8[16384] = [0; 16384],
    coeff: i64[400] = [0; 400],
    ac: bool[24] = [false; 24],
    temp: u8[336] = [0; 336]
}
var sessions: Session[8] = [Session {}; 8];
var serial: i64 = 0;
// Goose arrays require fixed-size elements. Keep each growable picture
// store independent so a small film only allocates its own resolution.
var store0: u8[>..] = [];
var store1: u8[>..] = [];
var store2: u8[>..] = [];
var store3: u8[>..] = [];
var store4: u8[>..] = [];
var store5: u8[>..] = [];
var store6: u8[>..] = [];
var store7: u8[>..] = [];

fn available() -> i64 { return 1; }

fn codec(args: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    if args.len == 0 { return 2; }
    if args.len != 12 || args[0] != -1 { return 0; }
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
fn packet(s: Session&, pixels: u8[>..]&, a: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    if data.len == 0 && a[STAMP] == -1 { a[KEY] = 0; return 1; }
    if a[ID] == 0 {
        serial += 1;
        s.id = serial;
        a[ID] = serial;
        s.w = 0;
    }
    serial += 1;
    s.used = serial;
    if data.len >= 3 && data.len <= 4194304 {
        let n = decode(s, pixels, a, data, out);
        if n > 0 { return n; }
    }
    s.id = 0;
    s.used = 0;
    s.w = 0;
    pixels.clear();
    return 0;
}

fn pack(a: i64[:], out: u8[:], pic: const u8[:], w: i64, h: i64,
        y0: i64, u0: i64, v0: i64, ys: i64, us: i64) -> i64 {
    if a[MODE] == 1 {
        a[KEY] = a[STAMP];
        if a[KEY] < a[WANTED] { return 1; }
        if a[WIDTH] != w || a[HEIGHT] != h {
            a[WIDTH] = w; a[HEIGHT] = h;
            return 1;
        }
        if out.len != w * h * 4 { return 0; }
        for y in h {
            for x in w {
                let p = (y * w + x) * 4;
                let uv = (y >> 1) * us + (x >> 1);
                let c = 298 * (pic[y0 + y * ys + x] as i64 - 16) + 128;
                let d = pic[u0 + uv] as i64 - 128;
                let e = pic[v0 + uv] as i64 - 128;
                out[p] = vp_clip((c + 409 * e) >> 8) as! u8;
                out[p + 1] = vp_clip((c - 100 * d - 208 * e) >> 8) as! u8;
                out[p + 2] = vp_clip((c + 516 * d) >> 8) as! u8;
                out[p + 3] = 255;
            }
        }
        return out.len;
    }
    let cw = (w + 1) >> 1;
    let ch = (h + 1) >> 1;
    let size = w * h + 2 * cw * ch;
    if out.len < size { return 0; }
    for y in h {
        let p = y0 + y * ys;
        out[y * w..y * w + w].copy_from(pic[p..p + w]);
    }
    for y in ch {
        let p = w * h + y * cw;
        let q = p + cw * ch;
        out[p..p + cw].copy_from(pic[u0 + y * us..u0 + y * us + cw]);
        out[q..q + cw].copy_from(pic[v0 + y * us..v0 + y * us + cw]);
    }
    a[WIDTH] = w; a[HEIGHT] = h;
    return size;
}

struct VpBits { at: i64, end: i64, value: i64 = 0, range: i64 = 255, n: i64 = 0 }
// The arithmetic coder must retain its eight-bit lookahead even after
// the final symbol. Normalization can consume it without another refill.
fn exhausted(b: const VpBits&) -> bool {
    return b.at > b.end || (b.at == b.end && b.n < 8);
}

fn vb(data: const u8[:], b: VpBits&, p: i64) -> i64 {
    if b.n < 8 {
        var x: i64 = 0;
        if b.at < b.end { x = data[b.at]; }
        b.at += 1;
        b.value = (b.value << 8) | x;
        b.n += 8;
    }
    let split = 1 + (((b.range - 1) * p) >> 8);
    let big = split << (b.n - 8);
    var r: i64 = 0;
    if b.value >= big { r = 1; b.value -= big; b.range -= split; } else { b.range = split; }
    if b.range < 128 {
        let shift = clz(b.range as! u64) - 56;
        b.range = b.range << shift;
        b.n -= shift;
    }
    return r;
}
fn vb_num(data: const u8[:], b: VpBits&, k: i64) -> i64 {
    var v = 0;
    for i in k { v = v * 2 + vb(data, b, 128); }
    return v;
}
fn vb_signed(data: const u8[:], b: VpBits&, k: i64) -> i64 {
    let v = vb_num(data, b, k);
    if vb(data, b, 128) != 0 { return -v; }
    return v;
}
fn vb_maybe(data: const u8[:], b: VpBits&, k: i64) -> i64 {
    if vb(data, b, 128) != 0 { return vb_signed(data, b, k); }
    return 0;
}

const VP_ZIGZAG: i64[16] = [0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15];
const VP_BANDS: i64[17] = [0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7, 0];
const VP_CAT3: i64[3] = [173, 148, 140];
const VP_CAT4: i64[4] = [176, 155, 140, 135];
const VP_CAT5: i64[5] = [180, 157, 141, 134, 130];
const VP_CAT6: i64[11] = [254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129];
// RFC 6386 keyframe prediction contexts, coefficient probabilities and quantizers.
const VP_MODES: u8[900] = [
    231, 120, 48, 89, 115, 113, 120, 152, 112, 152, 179, 64, 126, 170, 118, 46, 70, 95,
    175, 69, 143, 80, 85, 82, 72, 155, 103, 56, 58, 10, 171, 218, 189, 17, 13, 152,
    144, 71, 10, 38, 171, 213, 144, 34, 26, 114, 26, 17, 163, 44, 195, 21, 10, 173,
    121, 24, 80, 195, 26, 62, 44, 64, 85, 170, 46, 55, 19, 136, 160, 33, 206, 71,
    63, 20, 8, 114, 114, 208, 12, 9, 226, 81, 40, 11, 96, 182, 84, 29, 16, 36,
    134, 183, 89, 137, 98, 101, 106, 165, 148, 72, 187, 100, 130, 157, 111, 32, 75, 80,
    66, 102, 167, 99, 74, 62, 40, 234, 128, 41, 53, 9, 178, 241, 141, 26, 8, 107,
    104, 79, 12, 27, 217, 255, 87, 17, 7, 74, 43, 26, 146, 73, 166, 49, 23, 157,
    65, 38, 105, 160, 51, 52, 31, 115, 128, 87, 68, 71, 44, 114, 51, 15, 186, 23,
    47, 41, 14, 110, 182, 183, 21, 17, 194, 66, 45, 25, 102, 197, 189, 23, 18, 22,
    88, 88, 147, 150, 42, 46, 45, 196, 205, 43, 97, 183, 117, 85, 38, 35, 179, 61,
    39, 53, 200, 87, 26, 21, 43, 232, 171, 56, 34, 51, 104, 114, 102, 29, 93, 77,
    107, 54, 32, 26, 51, 1, 81, 43, 31, 39, 28, 85, 171, 58, 165, 90, 98, 64,
    34, 22, 116, 206, 23, 34, 43, 166, 73, 68, 25, 106, 22, 64, 171, 36, 225, 114,
    34, 19, 21, 102, 132, 188, 16, 76, 124, 62, 18, 78, 95, 85, 57, 50, 48, 51,
    193, 101, 35, 159, 215, 111, 89, 46, 111, 60, 148, 31, 172, 219, 228, 21, 18, 111,
    112, 113, 77, 85, 179, 255, 38, 120, 114, 40, 42, 1, 196, 245, 209, 10, 25, 109,
    100, 80, 8, 43, 154, 1, 51, 26, 71, 88, 43, 29, 140, 166, 213, 37, 43, 154,
    61, 63, 30, 155, 67, 45, 68, 1, 209, 142, 78, 78, 16, 255, 128, 34, 197, 171,
    41, 40, 5, 102, 211, 183, 4, 1, 221, 51, 50, 17, 168, 209, 192, 23, 25, 82,
    125, 98, 42, 88, 104, 85, 117, 175, 82, 95, 84, 53, 89, 128, 100, 113, 101, 45,
    75, 79, 123, 47, 51, 128, 81, 171, 1, 57, 17, 5, 71, 102, 57, 53, 41, 49,
    115, 21, 2, 10, 102, 255, 166, 23, 6, 38, 33, 13, 121, 57, 73, 26, 1, 85,
    41, 10, 67, 138, 77, 110, 90, 47, 114, 101, 29, 16, 10, 85, 128, 101, 196, 26,
    57, 18, 10, 102, 102, 213, 34, 20, 43, 117, 20, 15, 36, 163, 128, 68, 1, 26,
    138, 31, 36, 171, 27, 166, 38, 44, 229, 67, 87, 58, 169, 82, 115, 26, 59, 179,
    63, 59, 90, 180, 59, 166, 93, 73, 154, 40, 40, 21, 116, 143, 209, 34, 39, 175,
    57, 46, 22, 24, 128, 1, 54, 17, 37, 47, 15, 16, 183, 34, 223, 49, 45, 183,
    46, 17, 33, 183, 6, 98, 15, 32, 183, 65, 32, 73, 115, 28, 128, 23, 128, 205,
    40, 3, 9, 115, 51, 192, 18, 6, 223, 87, 37, 9, 115, 59, 77, 64, 21, 47,
    104, 55, 44, 218, 9, 54, 53, 130, 226, 64, 90, 70, 205, 40, 41, 23, 26, 57,
    54, 57, 112, 184, 5, 41, 38, 166, 213, 30, 34, 26, 133, 152, 116, 10, 32, 134,
    75, 32, 12, 51, 192, 255, 160, 43, 51, 39, 19, 53, 221, 26, 114, 32, 73, 255,
    31, 9, 65, 234, 2, 15, 1, 118, 73, 88, 31, 35, 67, 102, 85, 55, 186, 85,
    56, 21, 23, 111, 59, 205, 45, 37, 192, 55, 38, 70, 124, 73, 102, 1, 34, 98,
    102, 61, 71, 37, 34, 53, 31, 243, 192, 69, 60, 71, 38, 73, 119, 28, 222, 37,
    68, 45, 128, 34, 1, 47, 11, 245, 171, 62, 17, 19, 70, 146, 85, 55, 62, 70,
    75, 15, 9, 9, 64, 255, 184, 119, 16, 37, 43, 37, 154, 100, 163, 85, 160, 1,
    63, 9, 92, 136, 28, 64, 32, 201, 85, 86, 6, 28, 5, 64, 255, 25, 248, 1,
    56, 8, 17, 132, 137, 255, 55, 116, 128, 58, 15, 20, 82, 135, 57, 26, 121, 40,
    164, 50, 31, 137, 154, 133, 25, 35, 218, 51, 103, 44, 131, 131, 123, 31, 6, 158,
    86, 40, 64, 135, 148, 224, 45, 183, 128, 22, 26, 17, 131, 240, 154, 14, 1, 209,
    83, 12, 13, 54, 192, 255, 68, 47, 28, 45, 16, 21, 91, 64, 222, 7, 1, 197,
    56, 21, 39, 155, 60, 138, 23, 102, 213, 85, 26, 85, 85, 128, 128, 32, 146, 171,
    18, 11, 7, 63, 144, 171, 4, 4, 246, 35, 27, 10, 146, 174, 171, 12, 26, 128,
    190, 80, 35, 99, 180, 80, 126, 54, 45, 85, 126, 47, 87, 176, 51, 41, 20, 32,
    101, 75, 128, 139, 118, 146, 116, 128, 85, 56, 41, 15, 176, 236, 85, 37, 9, 62,
    146, 36, 19, 30, 171, 255, 97, 27, 20, 71, 30, 17, 119, 118, 255, 17, 18, 138,
    101, 38, 60, 138, 55, 70, 43, 26, 142, 138, 45, 61, 62, 219, 1, 81, 188, 64,
    32, 41, 20, 117, 151, 142, 20, 21, 163, 112, 19, 12, 61, 195, 128, 48, 4, 24
];
const VP_UPDATES: u8[1056] = [
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 176, 246, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    223, 241, 252, 255, 255, 255, 255, 255, 255, 255, 255, 249, 253, 253, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 244, 252, 255, 255, 255, 255, 255, 255, 255, 255, 234, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    253, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 246, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    239, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 248, 254, 255, 255, 255, 255, 255, 255, 255, 255, 251, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    251, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 254, 253, 255, 254, 255, 255, 255, 255, 255, 255, 250, 255, 254, 255, 254, 255, 255, 255, 255, 255, 255,
    254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    217, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 225, 252, 241, 253, 255, 255, 254, 255, 255, 255, 255,
    234, 250, 241, 250, 253, 255, 253, 254, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    223, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 238, 253, 254, 254, 255, 255, 255, 255, 255, 255, 255,
    255, 248, 254, 255, 255, 255, 255, 255, 255, 255, 255, 249, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 253, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    247, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255, 252, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    253, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 254, 253, 255, 255, 255, 255, 255, 255, 255, 255, 250, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    186, 251, 250, 255, 255, 255, 255, 255, 255, 255, 255, 234, 251, 244, 254, 255, 255, 255, 255, 255, 255, 255,
    251, 251, 243, 253, 254, 255, 254, 255, 255, 255, 255, 255, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    236, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255, 251, 253, 253, 254, 254, 255, 255, 255, 255, 255, 255,
    255, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 254, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    248, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 250, 254, 252, 254, 255, 255, 255, 255, 255, 255, 255,
    248, 254, 249, 253, 255, 255, 255, 255, 255, 255, 255, 255, 253, 253, 255, 255, 255, 255, 255, 255, 255, 255,
    246, 253, 253, 255, 255, 255, 255, 255, 255, 255, 255, 252, 254, 251, 254, 254, 255, 255, 255, 255, 255, 255,
    255, 254, 252, 255, 255, 255, 255, 255, 255, 255, 255, 248, 254, 253, 255, 255, 255, 255, 255, 255, 255, 255,
    253, 255, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 251, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    245, 251, 254, 255, 255, 255, 255, 255, 255, 255, 255, 253, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 251, 253, 255, 255, 255, 255, 255, 255, 255, 255, 252, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 252, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    249, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 253, 255, 255, 255, 255, 255, 255, 255, 255, 250, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
    254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255
];
const VP_PROBS: u8[1056] = [
    128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
    128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 253, 136, 254, 255, 228, 219, 128, 128, 128, 128, 128,
    189, 129, 242, 255, 227, 213, 255, 219, 128, 128, 128, 106, 126, 227, 252, 214, 209, 255, 255, 128, 128, 128,
    1, 98, 248, 255, 236, 226, 255, 255, 128, 128, 128, 181, 133, 238, 254, 221, 234, 255, 154, 128, 128, 128,
    78, 134, 202, 247, 198, 180, 255, 219, 128, 128, 128, 1, 185, 249, 255, 243, 255, 128, 128, 128, 128, 128,
    184, 150, 247, 255, 236, 224, 128, 128, 128, 128, 128, 77, 110, 216, 255, 236, 230, 128, 128, 128, 128, 128,
    1, 101, 251, 255, 241, 255, 128, 128, 128, 128, 128, 170, 139, 241, 252, 236, 209, 255, 255, 128, 128, 128,
    37, 116, 196, 243, 228, 255, 255, 255, 128, 128, 128, 1, 204, 254, 255, 245, 255, 128, 128, 128, 128, 128,
    207, 160, 250, 255, 238, 128, 128, 128, 128, 128, 128, 102, 103, 231, 255, 211, 171, 128, 128, 128, 128, 128,
    1, 152, 252, 255, 240, 255, 128, 128, 128, 128, 128, 177, 135, 243, 255, 234, 225, 128, 128, 128, 128, 128,
    80, 129, 211, 255, 194, 224, 128, 128, 128, 128, 128, 1, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128,
    246, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128, 255, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
    198, 35, 237, 223, 193, 187, 162, 160, 145, 155, 62, 131, 45, 198, 221, 172, 176, 220, 157, 252, 221, 1,
    68, 47, 146, 208, 149, 167, 221, 162, 255, 223, 128, 1, 149, 241, 255, 221, 224, 255, 255, 128, 128, 128,
    184, 141, 234, 253, 222, 220, 255, 199, 128, 128, 128, 81, 99, 181, 242, 176, 190, 249, 202, 255, 255, 128,
    1, 129, 232, 253, 214, 197, 242, 196, 255, 255, 128, 99, 121, 210, 250, 201, 198, 255, 202, 128, 128, 128,
    23, 91, 163, 242, 170, 187, 247, 210, 255, 255, 128, 1, 200, 246, 255, 234, 255, 128, 128, 128, 128, 128,
    109, 178, 241, 255, 231, 245, 255, 255, 128, 128, 128, 44, 130, 201, 253, 205, 192, 255, 255, 128, 128, 128,
    1, 132, 239, 251, 219, 209, 255, 165, 128, 128, 128, 94, 136, 225, 251, 218, 190, 255, 255, 128, 128, 128,
    22, 100, 174, 245, 186, 161, 255, 199, 128, 128, 128, 1, 182, 249, 255, 232, 235, 128, 128, 128, 128, 128,
    124, 143, 241, 255, 227, 234, 128, 128, 128, 128, 128, 35, 77, 181, 251, 193, 211, 255, 205, 128, 128, 128,
    1, 157, 247, 255, 236, 231, 255, 255, 128, 128, 128, 121, 141, 235, 255, 225, 227, 255, 255, 128, 128, 128,
    45, 99, 188, 251, 195, 217, 255, 224, 128, 128, 128, 1, 1, 251, 255, 213, 255, 128, 128, 128, 128, 128,
    203, 1, 248, 255, 255, 128, 128, 128, 128, 128, 128, 137, 1, 177, 255, 224, 255, 128, 128, 128, 128, 128,
    253, 9, 248, 251, 207, 208, 255, 192, 128, 128, 128, 175, 13, 224, 243, 193, 185, 249, 198, 255, 255, 128,
    73, 17, 171, 221, 161, 179, 236, 167, 255, 234, 128, 1, 95, 247, 253, 212, 183, 255, 255, 128, 128, 128,
    239, 90, 244, 250, 211, 209, 255, 255, 128, 128, 128, 155, 77, 195, 248, 188, 195, 255, 255, 128, 128, 128,
    1, 24, 239, 251, 218, 219, 255, 205, 128, 128, 128, 201, 51, 219, 255, 196, 186, 128, 128, 128, 128, 128,
    69, 46, 190, 239, 201, 218, 255, 228, 128, 128, 128, 1, 191, 251, 255, 255, 128, 128, 128, 128, 128, 128,
    223, 165, 249, 255, 213, 255, 128, 128, 128, 128, 128, 141, 124, 248, 255, 255, 128, 128, 128, 128, 128, 128,
    1, 16, 248, 255, 255, 128, 128, 128, 128, 128, 128, 190, 36, 230, 255, 236, 255, 128, 128, 128, 128, 128,
    149, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128, 1, 226, 255, 128, 128, 128, 128, 128, 128, 128, 128,
    247, 192, 255, 128, 128, 128, 128, 128, 128, 128, 128, 240, 128, 255, 128, 128, 128, 128, 128, 128, 128, 128,
    1, 134, 252, 255, 255, 128, 128, 128, 128, 128, 128, 213, 62, 250, 255, 255, 128, 128, 128, 128, 128, 128,
    55, 93, 255, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
    128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
    202, 24, 213, 235, 186, 191, 220, 160, 240, 175, 255, 126, 38, 182, 232, 169, 184, 228, 174, 255, 187, 128,
    61, 46, 138, 219, 151, 178, 240, 170, 255, 216, 128, 1, 112, 230, 250, 199, 191, 247, 159, 255, 255, 128,
    166, 109, 228, 252, 211, 215, 255, 174, 128, 128, 128, 39, 77, 162, 232, 172, 180, 245, 178, 255, 255, 128,
    1, 52, 220, 246, 198, 199, 249, 220, 255, 255, 128, 124, 74, 191, 243, 183, 193, 250, 221, 255, 255, 128,
    24, 71, 130, 219, 154, 170, 243, 182, 255, 255, 128, 1, 182, 225, 249, 219, 240, 255, 224, 128, 128, 128,
    149, 150, 226, 252, 216, 205, 255, 171, 128, 128, 128, 28, 108, 170, 242, 183, 194, 254, 223, 255, 255, 128,
    1, 81, 230, 252, 204, 203, 255, 192, 128, 128, 128, 123, 102, 209, 247, 188, 196, 255, 233, 128, 128, 128,
    20, 95, 153, 243, 164, 173, 255, 203, 128, 128, 128, 1, 222, 248, 255, 216, 213, 128, 128, 128, 128, 128,
    168, 175, 246, 252, 235, 205, 255, 255, 128, 128, 128, 47, 116, 215, 255, 211, 212, 255, 255, 128, 128, 128,
    1, 121, 236, 253, 212, 214, 255, 255, 128, 128, 128, 141, 84, 213, 252, 201, 202, 255, 219, 128, 128, 128,
    42, 80, 160, 240, 162, 185, 255, 205, 128, 128, 128, 1, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128,
    244, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128, 238, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128
];
const VP_DC: i64[128] = [
    4, 5, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 15, 16, 17, 17,
    18, 19, 20, 20, 21, 21, 22, 22, 23, 23, 24, 25, 25, 26, 27, 28,
    29, 30, 31, 32, 33, 34, 35, 36, 37, 37, 38, 39, 40, 41, 42, 43,
    44, 45, 46, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58,
    59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74,
    75, 76, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89,
    91, 93, 95, 96, 98, 100, 101, 102, 104, 106, 108, 110, 112, 114, 116, 118,
    122, 124, 126, 128, 130, 132, 134, 136, 138, 140, 143, 145, 148, 151, 154, 157
];
const VP_AC: i64[128] = [
    4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35,
    36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
    52, 53, 54, 55, 56, 57, 58, 60, 62, 64, 66, 68, 70, 72, 74, 76,
    78, 80, 82, 84, 86, 88, 90, 92, 94, 96, 98, 100, 102, 104, 106, 108,
    110, 112, 114, 116, 119, 122, 125, 128, 131, 134, 137, 140, 143, 146, 149, 152,
    155, 158, 161, 164, 167, 170, 173, 177, 181, 185, 189, 193, 197, 201, 205, 209,
    213, 217, 221, 225, 229, 234, 239, 245, 249, 254, 259, 264, 269, 274, 279, 284
];

fn vp_block(data: const u8[:], coeff: i64[:], probs: const i64[:], b: VpBits&, kind: i64, ctx: i64, first: i64, dc: i64, ac: i64, to: i64) -> i64 {
    var n = first;
    var p = ((kind * 8 + VP_BANDS[n]) * 3 + ctx) * 11;
    while n < 16 {
        if vb(data, b, probs[p]) == 0 { return n; }
        while vb(data, b, probs[p + 1]) == 0 {
            n += 1;
            if n == 16 { return 16; }
            p = ((kind * 8 + VP_BANDS[n]) * 3) * 11;
        }
        var v: i64 = 1;
        var next: i64 = 1;
        if vb(data, b, probs[p + 2]) != 0 {
            next = 2;
            if vb(data, b, probs[p + 3]) == 0 {
                if vb(data, b, probs[p + 4]) == 0 { v = 2; } else { v = 3 + vb(data, b, probs[p + 5]); }
            }
            else if vb(data, b, probs[p + 6]) == 0 {
                if vb(data, b, probs[p + 7]) == 0 { v = 5 + vb(data, b, 159); }
                else { v = 7 + 2 * vb(data, b, 165); v += vb(data, b, 145); }
            }
            else {
                let hi = vb(data, b, probs[p + 8]);
                let lo = vb(data, b, probs[p + 9 + hi]);
                let cat = hi * 2 + lo;
                v = 0;
                if cat == 0 { for x in VP_CAT3 { v = v * 2 + vb(data, b, x); } }
                else if cat == 1 { for x in VP_CAT4 { v = v * 2 + vb(data, b, x); } }
                else if cat == 2 { for x in VP_CAT5 { v = v * 2 + vb(data, b, x); } }
                else { for x in VP_CAT6 { v = v * 2 + vb(data, b, x); } }
                v += 3 + (8 << cat);
            }
        }
        if vb(data, b, 128) != 0 { v = -v; }
        coeff[to + VP_ZIGZAG[n]] = v * (if n > 0 { ac } else { dc });
        n += 1;
        p = ((kind * 8 + VP_BANDS[n]) * 3 + next) * 11;
    }
    return 16;
}

fn vp_clip(v: i64) -> i64 { if v < 0 { return 0; } if v > 255 { return 255; } return v; }
// Inverse DCT. A DC-only block adds a single constant to all samples.
fn vp_add(s: const Session&, pic: u8[:], k: i64, at: i64, stride: i64) {
    let c = k * 16;
    let coeff = s.coeff[..];
    if !s.ac[k] {
        let d = (coeff[c] + 4) >> 3;
        if d == 0 { return; }
        for y in 4 { for x in 4 {
            let p = at + y * stride + x;
            pic[p] = vp_clip(pic[p] + d) as! u8;
        } }
        return;
    }
    var t: i64[16] = [0; 16];
    for i in 4 {
        let z0 = coeff[c + i]; let z4 = coeff[c + 4 + i]; let z8 = coeff[c + 8 + i]; let z12 = coeff[c + 12 + i];
        let a = z0 + z8; let b = z0 - z8;
        let cc = ((z4 * 35468) >> 16) - (z12 + ((z12 * 20091) >> 16));
        let d = z4 + ((z4 * 20091) >> 16) + ((z12 * 35468) >> 16);
        t[i] = a + d; t[12 + i] = a - d; t[4 + i] = b + cc; t[8 + i] = b - cc;
    }
    for i in 4 {
        let z0 = t[i * 4]; let z1 = t[i * 4 + 1]; let z2 = t[i * 4 + 2]; let z3 = t[i * 4 + 3];
        let a = z0 + z2; let b = z0 - z2;
        let cc = ((z1 * 35468) >> 16) - (z3 + ((z3 * 20091) >> 16));
        let d = z1 + ((z1 * 20091) >> 16) + ((z3 * 35468) >> 16);
        let p = at + i * stride;
        let p0 = vp_clip(pic[p] + ((a + d + 4) >> 3)); let p1 = vp_clip(pic[p + 1] + ((b + cc + 4) >> 3));
        let p2 = vp_clip(pic[p + 2] + ((b - cc + 4) >> 3)); let p3 = vp_clip(pic[p + 3] + ((a - d + 4) >> 3));
        pic[p] = p0 as! u8; pic[p + 1] = p1 as! u8; pic[p + 2] = p2 as! u8; pic[p + 3] = p3 as! u8;
    }
}
// 16x16 luma and 8x8 chroma use DC, vertical, horizontal or true motion.
fn vp_square(pic: u8[:], mode: i64, at: i64, stride: i64, size: i64, top: bool, left: bool) {
    if mode == 0 {
        var sum: i64 = 0;
        var n: i64 = 0;
        if top { for i in size { sum += pic[at - stride + i]; } n += size; }
        if left { for i in size { sum += pic[at + i * stride - 1]; } n += size; }
        var v: i64 = 128;
        if n > 0 { v = (sum + n / 2) / n; }
        for y in size { for x in size { pic[at + y * stride + x] = v as! u8; } }
        return;
    }
    let corner = pic[at - stride - 1] as i64;
    for y in size {
        let l = pic[at + y * stride - 1];
        for x in size {
            let t = pic[at - stride + x];
            var v = t;
            if mode == 2 { v = l; }
            else if mode == 3 { v = vp_clip(l as i64 + t - corner) as! u8; }
            pic[at + y * stride + x] = v;
        }
    }
}
// B_PRED orders the boundary left edge bottom-up, corner, then eight above.
fn vp_small(pic: u8[:], mode: i64, at: i64, stride: i64, above: i64) {
    var e: i64[14] = [0; 14];
    for i in 4 { e[i] = pic[at + (3 - i) * stride - 1]; }
    for i in 5 { e[4 + i] = pic[at - stride - 1 + i]; }
    for i in 4 { e[9 + i] = pic[above + i]; }
    e[13] = e[12];
    var v: i64 = 0;
    if mode == 0 {
        v = 4;
        for i in 4 { v += e[i] + e[5 + i]; }
        v = v >> 3;
    }
    for y in 4 { for x in 4 {
        if mode == 1 { v = vp_clip(e[3 - y] + e[5 + x] - e[4]); }
        else if mode == 2 { v = vp_three(e, 5 + x); }
        else if mode == 3 { if y == 3 { v = (e[1] + e[0] + e[0] + e[0] + 2) >> 2; } else { v = vp_three(e, 3 - y); } }
        else if mode == 4 { v = vp_three(e, 6 + x + y); }
        else if mode == 5 { v = vp_three(e, 4 + x - y); }
        else if mode == 6 {
            let k = x * 2 - y;
            if k < -1 { v = vp_three(e, 5 - y); }
            else if k == -1 { v = vp_three(e, 4); }
            else if k % 2 == 0 { v = vp_two(e, 4 + k / 2); }
            else { v = vp_three(e, 4 + (k + 1) / 2); }
        }
        else if mode == 7 {
            if x == 3 && y == 2 { v = vp_three(e, 10); }
            else if x == 3 && y == 3 { v = vp_three(e, 11); }
            else if y % 2 == 0 { v = vp_two(e, 5 + x + y / 2); }
            else { v = vp_three(e, 6 + x + y / 2); }
        }
        else if mode == 8 {
            let k = y * 2 - x;
            if k < -1 { v = vp_three(e, 3 + x); }
            else if k == -1 { v = vp_three(e, 4); }
            else if k % 2 == 0 { v = vp_two(e, 3 - k / 2); }
            else { v = vp_three(e, 3 - (k - 1) / 2); }
        }
        else if mode == 9 {
            let k = x + y * 2;
            if k > 5 { v = e[0]; }
            else if k == 5 { v = (e[1] + 3 * e[0] + 2) >> 2; }
            else if k % 2 == 0 { v = vp_two(e, 2 - k / 2); }
            else { v = vp_three(e, 2 - k / 2); }
        }
        pic[at + y * stride + x] = v as! u8;
    } }
}
fn vp_three(e: const i64[:], i: i64) -> i64 { return (e[i - 1] + 2 * e[i] + e[i + 1] + 2) >> 2; }
fn vp_two(e: const i64[:], i: i64) -> i64 { return (e[i] + e[i + 1] + 1) >> 1; }
fn vp_s8(v: i64) -> i64 { if v < -128 { return -128; } if v > 127 { return 127; } return v; }
// Filter across an edge, moving along it one sample at a time.
// Kind 0 is simple, 1 is internal and 2 is a macroblock boundary.
fn vp_smooth(pic: u8[:], at: i64, step: i64, along: i64, n: i64, limit: i64, inner: i64, sharp: i64, kind: i64) {
    for i in n {
        let q = at + i * along;
        let p0 = pic[q - step] as i64; let q0 = pic[q] as i64;
        let p1 = pic[q - 2 * step] as i64; let q1 = pic[q + step] as i64;
        // Both candidate filter adjustments vanish on a flat boundary.
        let diff = q0 - p0;
        let outer = p1 - q1;
        if diff == 0 && outer == 0 { continue; }
        if abs(diff) * 2 + (abs(outer) >> 1) > limit { continue; }
        if kind == 0 {
            let a = vp_s8(vp_s8(outer) + 3 * diff);
            let f = vp_s8(a + 4) >> 3;
            let g = vp_s8(a + 3) >> 3;
            vp_set(pic, q, q0 - f);
            vp_set(pic, q - step, p0 + g);
            continue;
        }
        let p3 = pic[q - 4 * step] as i64; let p2 = pic[q - 3 * step] as i64;
        let q2 = pic[q + 2 * step] as i64; let q3 = pic[q + 3 * step] as i64;
        if abs(p3 - p2) > inner || abs(p2 - p1) > inner || abs(p1 - p0) > inner || abs(q1 - q0) > inner || abs(q2 - q1) > inner || abs(q3 - q2) > inner { continue; }
        let rough = abs(p1 - p0) > sharp || abs(q1 - q0) > sharp;
        if rough {
            let a = vp_s8(vp_s8(outer) + 3 * diff);
            vp_set(pic, q, q0 - (vp_s8(a + 4) >> 3));
            vp_set(pic, q - step, p0 + (vp_s8(a + 3) >> 3));
        }
        else if kind == 1 {
            let a = vp_s8(3 * diff);
            let f = vp_s8(a + 4) >> 3;
            vp_set(pic, q, q0 - f);
            vp_set(pic, q - step, p0 + (vp_s8(a + 3) >> 3));
            let h = (f + 1) >> 1;
            vp_set(pic, q + step, q1 - h);
            vp_set(pic, q - 2 * step, p1 + h);
        }
        else {
            let w = vp_s8(vp_s8(outer) + 3 * diff);
            let a = vp_s8((27 * w + 63) >> 7);
            vp_set(pic, q, q0 - a); vp_set(pic, q - step, p0 + a);
            let b = vp_s8((18 * w + 63) >> 7);
            vp_set(pic, q + step, q1 - b); vp_set(pic, q - 2 * step, p1 + b);
            let c = vp_s8((9 * w + 63) >> 7);
            vp_set(pic, q + 2 * step, q2 - c); vp_set(pic, q - 3 * step, p2 + c);
        }
    }
}
fn vp_set(pic: u8[:], at: i64, v: i64) { pic[at] = vp_clip(v) as! u8; }
fn vp_index(q: i64) -> i64 { return max(0, min(127, q)); }
// Inverse Walsh-Hadamard transform of the Y2 block into the sixteen Y DCs.
fn vp_means(coeff: i64[:]) {
    var t: i64[16] = [0; 16];
    for i in 4 {
        let z0 = coeff[384 + i]; let z4 = coeff[388 + i]; let z8 = coeff[392 + i]; let z12 = coeff[396 + i];
        let a = z0 + z12; let b = z4 + z8; let c = z4 - z8; let d = z0 - z12;
        t[i] = a + b; t[4 + i] = c + d; t[8 + i] = a - b; t[12 + i] = d - c;
    }
    for i in 4 {
        let a = t[i * 4] + t[i * 4 + 3]; let b = t[i * 4 + 1] + t[i * 4 + 2];
        let c = t[i * 4 + 1] - t[i * 4 + 2]; let d = t[i * 4] - t[i * 4 + 3];
        coeff[i * 64] = (a + b + 3) >> 3;
        coeff[i * 64 + 16] = (c + d + 3) >> 3;
        coeff[i * 64 + 32] = (a - b + 3) >> 3;
        coeff[i * 64 + 48] = (d - c + 3) >> 3;
    }
}

const MV_UPDATES: i64[38] = [
    237,246,253,253,254,254,254,254,254,254,254,254,254,254,250,250,252,254,254,
    231,243,245,253,254,254,254,254,254,254,254,254,254,254,251,251,254,254,254
];
const MV_CONTEXT: i64[24] = [
    7,1,1,143, 14,18,14,107, 135,64,57,68,
    60,56,128,65, 159,134,128,34, 234,188,128,28
];
const SUB_CONTEXT: i64[15] = [147,136,18, 106,145,1, 179,121,1, 223,1,34, 208,1,1];
const B_MODE: u8[9] = [120,90,79,133,87,85,80,111,151];

fn component(data: const u8[:], b: VpBits&, p: const i64[:]) -> i64 {
    var n = 0;
    if vb(data, b, p[0]) == 0 {
        let hi = vb(data, b, p[2]);
        let mid = vb(data, b, p[3 + hi * 3]);
        n = hi * 4 + mid * 2 + vb(data, b, p[4 + hi * 3 + mid]);
    } else {
        for i in 3 { n += vb(data, b, p[9 + i]) << i; }
        for i in 6 { n += vb(data, b, p[18 - i]) << (9 - i); }
        if n < 8 || vb(data, b, p[12]) != 0 { n += 8; }
    }
    if n != 0 && vb(data, b, p[1]) != 0 { return -2 * n; }
    return 2 * n;
}

fn new_mv(data: const u8[:], b: VpBits&, p: const i64[:], base: MV) -> MV {
    let y = base.y + component(data, b, p[..19]);
    let x = base.x + component(data, b, p[19..]);
    return MV { x: x, y: y };
}
fn zero(v: MV) -> bool { return v.x == 0 && v.y == 0; }
fn same(v: MV, w: MV) -> bool { return v.x == w.x && v.y == w.y; }

fn split_mv(data: const u8[:], b: VpBits&, p: const i64[:], best: MV,
            top: const Neighbor&, left: const Neighbor&, mv: MV[:]) {
    // Rectangular partitions in units of four luma samples.
    var w = 1;
    var h = 1;
    if vb(data, b, 110) != 0 {
        w = 2; h = 2;
        if vb(data, b, 111) != 0 {
            if vb(data, b, 150) == 0 { w = 4; } else { h = 4; }
        }
    }
    for row in (4 / h) { for col in (4 / w) {
        let x = col * w;
        let y = row * h;
        let k = y * 4 + x;
        var l = left.right[y];
        var t = top.bottom[x];
        if x > 0 { l = mv[k - 1]; }
        if y > 0 { t = mv[k - 4]; }
        var c = 0;
        if same(l, t) { c = 9; if zero(l) { c = 12; } }
        else if zero(l) { c = 3; }
        else if zero(t) { c = 6; }
        var v = l;
        if vb(data, b, SUB_CONTEXT[c]) != 0 {
            v = t;
            if vb(data, b, SUB_CONTEXT[c + 1]) != 0 {
                v = MV {};
                if vb(data, b, SUB_CONTEXT[c + 2]) != 0 { v = new_mv(data, b, p, best); }
            }
        }
        for j in h { for i in w { mv[k + j * 4 + i] = v; } }
    } }
}

struct Census {
    count: i64[4] = [0; 4], candidates: MV[4] = [MV {}; 4],
    last: i64 = 0, splits: i64 = 0
}
fn vote(c: Census&, n: const Neighbor&, weight: i64, bias: const i64[:], frame: i64) {
    if n.frame == 0 { return; }
    if n.split { c.splits += weight; }
    var v = n.bottom[3];
    if zero(v) { c.count[0] += weight; return; }
    if bias[n.frame] != bias[frame] { v.x = -v.x; v.y = -v.y; }
    if !same(v, c.candidates[c.last]) {
        c.last += 1;
        c.candidates[c.last] = v;
    }
    c.count[c.last] += weight;
}

fn clamp_mv(v: MV, x: i64, y: i64, mw: i64, mh: i64) -> MV {
    return MV { x: clamp(v.x, -(x + 1) * 128, (mw - x) * 128),
                y: clamp(v.y, -(y + 1) * 128, (mh - y) * 128) };
}

// Return the loop-filter mode class (zero, predicted/new, split).
fn motion(data: const u8[:], b: VpBits&, p: const i64[:], bias: const i64[:], frame: i64,
          top: const Neighbor&, left: const Neighbor&, corner: const Neighbor&,
          x: i64, y: i64, mw: i64, mh: i64, mv: MV[:]) -> i64 {
    var c = Census {};
    vote(c, top, 2, bias, frame);
    vote(c, left, 2, bias, frame);
    vote(c, corner, 1, bias, frame);
    if vb(data, b, MV_CONTEXT[c.count[0] * 4]) == 0 { mv[0] = MV {}; return 1; }
    if c.last == 3 && same(c.candidates[3], c.candidates[1]) { c.count[1] += 1; }
    var first = 1;
    var second = 2;
    if c.count[2] > c.count[1] { first = 2; second = 1; }
    let nearest = clamp_mv(c.candidates[first], x, y, mw, mh);
    if vb(data, b, MV_CONTEXT[c.count[first] * 4 + 1]) == 0 { mv[0] = nearest; return 2; }
    if vb(data, b, MV_CONTEXT[c.count[second] * 4 + 2]) == 0 {
        mv[0] = clamp_mv(c.candidates[second], x, y, mw, mh);
        return 2;
    }
    var best = nearest;
    if c.count[0] > c.count[first] { best = MV {}; }
    if vb(data, b, MV_CONTEXT[c.splits * 4 + 3]) == 0 {
        mv[0] = new_mv(data, b, p, best);
        return 2;
    }
    split_mv(data, b, p, best, top, left, mv);
    return 3;
}

// RFC 6386 §18.3, coefficients scaled by 128. Clip between the two passes.
const TAPS: i64[48] = [
    0,0,128,0,0,0, 0,-6,123,12,-1,0, 2,-11,108,36,-8,1, 0,-9,93,50,-6,0,
    3,-16,77,77,-16,3, 0,-6,50,93,-9,0, 1,-8,36,108,-11,2, 0,-1,12,123,-6,0
];
fn sample(pic: const u8[:], at: i64, step: i64, phase: i64, version: i64) -> u8 {
    if version != 0 {
        return ((pic[at] * (8 - phase) + pic[at + step] * phase + 4) >> 3) as! u8;
    }
    let i = phase * 6;
    let sum = TAPS[i] * pic[at - 2 * step] + TAPS[i + 1] * pic[at - step]
            + TAPS[i + 2] * pic[at] + TAPS[i + 3] * pic[at + step]
            + TAPS[i + 4] * pic[at + 2 * step] + TAPS[i + 5] * pic[at + 3 * step];
    return vp_clip((sum + 64) >> 7) as! u8;
}

fn predict(pic: u8[:], temp: u8[:], dst: i64, offset: i64, stride: i64, n: i64, v: MV, version: i64) {
    let src = dst + offset + (v.y >> 3) * stride + (v.x >> 3);
    let dx = v.x & 7;
    let dy = v.y & 7;
    if dx == 0 && dy == 0 {
        for y in n {
            let d = dst + y * stride;
            let p = src + y * stride;
            pic[d..d + n].copy_from(pic[p..p + n]);
        }
    } else if dx == 0 || dy == 0 {
        var step = 1;
        if dx == 0 { step = stride; }
        for y in n { for x in n {
            let i = y * stride + x;
            pic[dst + i] = sample(pic, src + i, step, dx + dy, version);
        } }
    } else {
        for y in (n + 5) { for x in n {
            temp[y * n + x] = sample(pic, src + (y - 2) * stride + x, 1, dx, version);
        } }
        for y in n { for x in n {
            pic[dst + y * stride + x] = sample(temp, (y + 2) * n + x, n, dy, version);
        } }
    }
}

// Limit only the sampling address. Later predictions still use the original
// coded vectors. Beyond these limits all taps see identical border pixels.
fn border(v: i64, pos: i64, count: i64, scale: i64) -> i64 {
    let lo = -pos * 128;
    let hi = (count - pos - 1) * 128;
    if v * scale < lo - 152 { return (lo - 128) / scale; }
    if v * scale > hi + 144 { return (hi + 128) / scale; }
    return v;
}
fn chroma(sum: i64) -> i64 {
    if sum < 0 { return -((-sum + 4) >> 3); }
    return (sum + 4) >> 3;
}
fn compensate(pic: u8[:], temp: u8[:], mv: const MV[:], split: bool, version: i64,
              mx: i64, my: i64, mw: i64, mh: i64, offset: i64,
              yp: i64, up: i64, vp: i64, ys: i64, us: i64) {
    var count = 1;
    var n = 16;
    if split { count = 16; n = 4; }
    var v = MV {};
    for i in count {
        v.x = border(mv[i].x, mx, mw, 1);
        v.y = border(mv[i].y, my, mh, 1);
        predict(pic, temp, yp + (i >> 2) * 4 * ys + (i & 3) * 4, offset, ys, n, v, version);
    }
    var uv = MV { x: v.x / 2, y: v.y / 2 };
    n = 8;
    if split { count = 4; n = 4; }
    for i in count {
        if split {
            let k = (i >> 1) * 8 + (i & 1) * 2;
            uv.x = chroma(mv[k].x + mv[k + 1].x + mv[k + 4].x + mv[k + 5].x);
            uv.y = chroma(mv[k].y + mv[k + 1].y + mv[k + 4].y + mv[k + 5].y);
        }
        if version == 3 { uv.x = uv.x & -8; uv.y = uv.y & -8; }
        uv.x = border(uv.x, mx, mw, 2);
        uv.y = border(uv.y, my, mh, 2);
        let pos = (i >> 1) * 4 * us + (i & 1) * 4;
        predict(pic, temp, up + pos, offset, us, n, uv, version);
        predict(pic, temp, vp + pos, offset, us, n, uv, version);
    }
}

fn prepare(pic: u8[:], base: i64, stride: i64, rows: i64, margin: i64) {
    let top = base - stride - margin;
    pic[top..top + stride].fill(127);
    for y in rows { pic[base + y * stride - 1] = 129; }
}
fn extend(pic: u8[:], base: i64, stride: i64, rows: i64, margin: i64) {
    for y in rows {
        let start = base + y * stride;
        let end = start + stride - 2 * margin;
        let l = pic[start];
        let r = pic[end - 1];
        pic[start - margin..start].fill(l);
        pic[end..end + margin].fill(r);
    }
    let first = base - margin;
    let last = first + (rows - 1) * stride;
    for i in 1..(margin + 1) {
        let top = first - i * stride;
        let bottom = last + i * stride;
        pic[top..top + stride].copy_from(pic[first..first + stride]);
        pic[bottom..bottom + stride].copy_from(pic[last..last + stride]);
    }
}

fn bmode(data: const u8[:], b: VpBits&, p: const u8[:]) -> i64 {
    if vb(data, b, p[0]) == 0 { return 0; }
    if vb(data, b, p[1]) == 0 { return 1; }
    if vb(data, b, p[2]) == 0 { return 2; }
    if vb(data, b, p[3]) == 0 {
        if vb(data, b, p[4]) == 0 { return 3; }
        return 5 + vb(data, b, p[5]);
    }
    if vb(data, b, p[6]) == 0 { return 4; }
    if vb(data, b, p[7]) == 0 { return 7; }
    return 8 + vb(data, b, p[8]);
}
fn intra(data: const u8[:], b: VpBits&, key: bool, probs: const Entropy&,
         above: i64[:], beside: i64[:], modes: i64[:]) -> i64, i64 {
    var mode = 4;
    if key {
        if vb(data, b, 145) != 0 {
            if vb(data, b, 156) == 0 { mode = vb(data, b, 163); }
            else { mode = 2 + vb(data, b, 128); }
        }
        if mode != 4 {
            let as_small = [0,2,3,1];
            for i in 4 { above[i] = as_small[mode]; beside[i] = as_small[mode]; }
        }
    } else {
        if vb(data, b, probs.y[0]) == 0 { mode = 0; }
        else if vb(data, b, probs.y[1]) == 0 { mode = 1 + vb(data, b, probs.y[2]); }
        else { mode = 3 + vb(data, b, probs.y[3]); }
    }
    if mode == 4 {
        for y in 4 { for x in 4 {
            var k = 0;
            if key {
                let p = (above[x] * 10 + beside[y]) * 9;
                k = bmode(data, b, VP_MODES[p..p + 9]);
                above[x] = k;
                beside[y] = k;
            } else { k = bmode(data, b, B_MODE); }
            modes[y * 4 + x] = k;
        } }
    }
    var uv = probs.uv;
    if key { uv = [142,114,183]; }
    var hue = 0;
    if vb(data, b, uv[0]) != 0 {
        hue = 1;
        if vb(data, b, uv[1]) != 0 { hue = 2 + vb(data, b, uv[2]); }
    }
    return mode, hue;
}

// Contexts 0..3 are Y, 4..7 are U/V and 8 is Y2. A block without
// a second-order transform leaves the preceding Y2 contexts intact.
fn tokens(data: const u8[:], t: VpBits&, coeff: i64[:], probs: const i64[:],
          ac: bool[:], left: i64[:], top: i64[:], mul: const i64[:], y2: bool, skip: bool) -> bool {
    if skip {
        for i in 8 { left[i] = 0; top[i] = 0; }
        if y2 { left[8] = 0; top[8] = 0; }
        return false;
    }
    coeff.fill(0);
    var some = false;
    var kind = 3;
    let first = y2 as i64;
    if y2 {
        let n = vp_block(data, coeff, probs, t, 1, left[8] + top[8], 0, mul[2], mul[3], 384);
        left[8] = (n > 0) as i64;
        top[8] = left[8];
        if n > 0 { some = true; vp_means(coeff); }
        kind = 0;
    }
    for y in 4 { for x in 4 {
        let n = vp_block(data, coeff, probs, t, kind, left[y] + top[x], first, mul[0], mul[1], (y * 4 + x) * 16);
        ac[y * 4 + x] = n > 1;
        left[y] = (n > first) as i64;
        top[x] = left[y];
        if n > first { some = true; }
    } }
    for c in 2 { for y in 2 { for x in 2 {
        let l = 4 + c * 2 + y;
        let h = 4 + c * 2 + x;
        let n = vp_block(data, coeff, probs, t, 2, left[l] + top[h], 0, mul[4], mul[5], (16 + c * 4 + y * 2 + x) * 16);
        ac[16 + c * 4 + y * 2 + x] = n > 1;
        left[l] = (n > 0) as i64;
        top[h] = left[l];
        if n > 0 { some = true; }
    } } }
    return some;
}

fn le24(data: const u8[:], at: i64) -> i64 {
    return data[at] | (data[at + 1] as i64 << 8) | (data[at + 2] as i64 << 16);
}

fn dequantizers(data: const u8[:], b: VpBits&, s: const Session&, segmented: bool,
                level: i64, mul: i64[:], strength: i64[:]) {
    let q0 = vb_num(data, b, 7);
    var qd: i64[5] = [0; 5];
    for i in 5 { qd[i] = vb_maybe(data, b, 4); }
    for i in 4 {
        var q = q0;
        var f = level;
        if segmented {
            if s.absolute { q = 0; f = 0; }
            q = vp_index(q + s.quant[i]);
            f = clamp(f + s.filter[i], 0, 63);
        }
        strength[i] = f;
        mul[i * 6] = VP_DC[vp_index(q + qd[0])];
        mul[i * 6 + 1] = VP_AC[q];
        mul[i * 6 + 2] = VP_DC[vp_index(q + qd[1])] * 2;
        mul[i * 6 + 3] = max(8, VP_AC[vp_index(q + qd[2])] * 155 / 100);
        mul[i * 6 + 4] = min(132, VP_DC[vp_index(q + qd[3])]);
        mul[i * 6 + 5] = VP_AC[vp_index(q + qd[4])];
    }
}

fn read_probabilities(data: const u8[:], b: VpBits&, probs: Entropy&, key: bool) -> bool, i64, i64, i64, i64 {
    for i in 1056 {
        if vb(data, b, VP_UPDATES[i]) != 0 { probs.coeff[i] = vb_num(data, b, 8); }
    }
    let skips = vb(data, b, 128) != 0;
    var skip_p = 0;
    if skips { skip_p = vb_num(data, b, 8); }
    var intra_p = 0;
    var last_p = 0;
    var golden_p = 0;
    if !key {
        intra_p = vb_num(data, b, 8);
        last_p = vb_num(data, b, 8);
        golden_p = vb_num(data, b, 8);
        if vb(data, b, 128) != 0 { for i in 4 { probs.y[i] = vb_num(data, b, 8); } }
        if vb(data, b, 128) != 0 { for i in 3 { probs.uv[i] = vb_num(data, b, 8); } }
        for i in 38 {
            if vb(data, b, MV_UPDATES[i]) != 0 { probs.mv[i] = max(1, vb_num(data, b, 7) * 2); }
        }
    }
    return skips, skip_p, intra_p, last_p, golden_p;
}

fn decode(s: Session&, pic: u8[>..]&, a: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    let tag = le24(data, 0);
    let key = (tag & 1) == 0;
    let version = (tag >> 1) & 7;
    let show = (tag & 16) != 0;
    if version > 3 { return 0; }
    var start = 3;
    if key {
        if data.len < 10 || le24(data, 3) != 0x2a019d { return 0; }
        s.w = le24(data, 6) & 16383;
        s.h = (le24(data, 7) >> 8) & 16383;
        if s.w == 0 || s.h == 0 || s.w > 2048 || s.h > 2048 { return 0; }
        start = 10;
    } else if s.w == 0 { return 0; }
    let sizes = start + (tag >> 5);
    if sizes <= start || sizes >= data.len { return 0; }
    let mw = (s.w + 15) / 16;
    let mh = (s.h + 15) / 16;
    var b = VpBits { at: start, end: sizes };
    if key {
        let _color = vb_num(data, b, 2);
        s.probs = Entropy {};
        for i in 1056 { s.probs.coeff[i] = VP_PROBS[i]; }
        s.segments[..mw * mh].fill(0);
        s.absolute = false;
        s.quant = [0; 4];
        s.filter = [0; 4];
        s.delta = [0; 8];
        s.refs = [0; 4];
    }

    let segmented = vb(data, b, 128) != 0;
    var update_map = false;
    var seg_p: i64[3] = [255; 3];
    if segmented {
        update_map = vb(data, b, 128) != 0;
        if vb(data, b, 128) != 0 {
            s.absolute = vb(data, b, 128) != 0;
            for i in 4 { s.quant[i] = vb_maybe(data, b, 7); }
            for i in 4 { s.filter[i] = vb_maybe(data, b, 6); }
        }
        if update_map {
            for i in 3 {
                if vb(data, b, 128) != 0 { seg_p[i] = vb_num(data, b, 8); }
            }
        }
    }
    let simple = vb(data, b, 128) != 0;
    let level = vb_num(data, b, 6);
    let sharpness = vb_num(data, b, 3);
    let lf_on = vb(data, b, 128) != 0;
    if lf_on && vb(data, b, 128) != 0 {
        for i in 8 {
            if vb(data, b, 128) != 0 { s.delta[i] = vb_signed(data, b, 6); }
        }
    }

    // The size table omits the last partition. Never let a Boolean
    // decoder borrow bytes from the next partition on a short packet.
    let parts: i64 = 1 << vb_num(data, b, 2);
    var tok: VpBits[8] = [VpBits { at: 0, end: 0 }; 8];
    var at = sizes + (parts - 1) * 3;
    if at > data.len { return 0; }
    for i in parts {
        var end = data.len;
        if i < parts - 1 { end = at + le24(data, sizes + i * 3); }
        if end > data.len || end <= at { return 0; }
        tok[i] = VpBits { at: at, end: end };
        at = end;
    }
    var mul: i64[24] = [0; 24];
    var strength: i64[4] = [0; 4];
    dequantizers(data, b, s, segmented, level, mul, strength);

    var golden = true;
    var alt = true;
    var copy_g = 0;
    var copy_a = 0;
    var bias: i64[4] = [0; 4];
    if !key {
        golden = vb(data, b, 128) != 0;
        alt = vb(data, b, 128) != 0;
        if !golden { copy_g = vb_num(data, b, 2); }
        if !alt { copy_a = vb_num(data, b, 2); }
        if copy_g == 3 || copy_a == 3 { return 0; }
        bias[2] = vb(data, b, 128);
        bias[3] = vb(data, b, 128);
    }
    // Per-frame updates become persistent only when refresh_entropy_probs is set.
    let keep = vb(data, b, 128) != 0;
    let last = key || vb(data, b, 128) != 0;
    var probs = s.probs;
    let skips, skip_p, intra_p, last_p, golden_p = read_probabilities(data, b, probs, key);
    if exhausted(b) { return 0; }
    if keep { s.probs = probs; }

    let ys = mw * 16 + 64;
    let us = ys / 2;
    let ysize = ys * (mh * 16 + 64);
    let usize = us * (mh * 8 + 32);
    let size = ysize + 2 * usize;
    pic.resize(4 * size, 0);
    // Pick the one free picture even when the three references are distinct.
    var base = 0;
    while base == s.refs[1] || base == s.refs[2] || base == s.refs[3] { base += size; }
    let y0 = base + 32 * ys + 32;
    let u0 = base + ysize + 16 * us + 16;
    let v0 = u0 + usize;
    prepare(pic, y0, ys, mh * 16, 32);
    prepare(pic, u0, us, mh * 8, 16);
    prepare(pic, v0, us, mh * 8, 16);

    // One row of mode and coefficient contexts, bounded by 2048 / 16 columns.
    var above: i64[512] = [0; 512];
    var had: i64[1152] = [0; 1152];
    var row: Neighbor[128] = [Neighbor {}; 128];
    var modes: i64[16] = [0; 16];
    var mv: MV[16] = [MV {}; 16];
    for my in mh {
        var beside: i64[4] = [0; 4];
        var left: i64[9] = [0; 9];
        var corner = Neighbor {};
        var prev = Neighbor {};
        let tp = my % parts;
        var t = tok[tp];
        for mx in mw {
            let index = my * mw + mx;
            var seg = 0;
            if update_map {
                let hi = vb(data, b, seg_p[0]);
                seg = hi * 2 + vb(data, b, seg_p[1 + hi]);
                s.segments[index] = seg as! u8;
            } else if segmented { seg = s.segments[index]; }
            let skip = skips && vb(data, b, skip_p) != 0;
            var frame = 0;
            var mode = 0;
            var hue = 0;
            var group = 0;
            if !key && vb(data, b, intra_p) != 0 {
                frame = 1;
                if vb(data, b, last_p) != 0 { frame = 2 + vb(data, b, golden_p); }
                group = motion(data, b, probs.mv, bias, frame, row[mx], prev, corner, mx, my, mw, mh, mv);
            } else {
                let ymode, uvmode = intra(data, b, key, probs, above[mx * 4..], beside, modes);
                mode = ymode;
                hue = uvmode;
                mv[0] = MV {};
            }
            let split = group == 3;
            if !key {
                corner = row[mx];
                prev.frame = frame;
                prev.split = split;
                for i in 4 {
                    if split { prev.bottom[i] = mv[12 + i]; prev.right[i] = mv[4 * i + 3]; }
                    else { prev.bottom[i] = mv[0]; prev.right[i] = mv[0]; }
                }
                row[mx] = prev;
            }
            let y2 = mode != 4 && !split;
            let some = tokens(data, t, s.coeff, probs.coeff, s.ac, left, had[mx * 9..], mul[seg * 6..], y2, skip);
            if exhausted(b) || exhausted(t) { return 0; }

            let yp = y0 + my * 16 * ys + mx * 16;
            let up = u0 + my * 8 * us + mx * 8;
            let vp = v0 + my * 8 * us + mx * 8;
            if frame != 0 {
                compensate(pic, s.temp, mv, split, version, mx, my, mw, mh, s.refs[frame] - base, yp, up, vp, ys, us);
            } else {
                if mode != 4 { vp_square(pic, mode, yp, ys, 16, my > 0, mx > 0); }
                vp_square(pic, hue, up, us, 8, my > 0, mx > 0);
                vp_square(pic, hue, vp, us, 8, my > 0, mx > 0);
            }
            if some || mode == 4 {
                for y in 4 { for x in 4 {
                    let p = yp + y * 4 * ys + x * 4;
                    if mode == 4 {
                        var next = p - ys + 4;
                        if x == 3 { next = yp - ys + 16; }
                        vp_small(pic, modes[y * 4 + x], p, ys, next);
                    }
                    if some { vp_add(s, pic, y * 4 + x, p, ys); }
                } }
            }
            if some {
                for i in 4 {
                    let p = (i >> 1) * 4 * us + (i & 1) * 4;
                    vp_add(s, pic, 16 + i, up + p, us);
                    vp_add(s, pic, 20 + i, vp + p, us);
                }
            }

            var f = strength[seg];
            if lf_on {
                f += s.delta[frame];
                if frame != 0 || mode == 4 { f += s.delta[4 + group]; }
            }
            s.levels[index] = (clamp(f, 0, 63) * 2 + ((!y2 || some) as i64)) as! u8;
        }
        tok[tp] = t;
        // Top-right samples for the next row's rightmost B_PRED block.
        let edge = y0 + (my * 16 + 15) * ys + mw * 16;
        let r = pic[edge - 1];
        pic[edge..edge + 4].fill(r);
    }
    // Delay filtering until every intra predictor has used unfiltered pixels.
    if level > 0 && version < 2 {
        deblock(pic, s.levels, key, simple, sharpness, mw, mh, y0, u0, v0, ys, us);
    }
    if golden || alt || last {
        extend(pic, y0, ys, mh * 16, 32);
        extend(pic, u0, us, mh * 8, 16);
        extend(pic, v0, us, mh * 8, 16);
    }
    // Buffer copies precede refreshes, with the alternate copy first.
    if copy_a != 0 { s.refs[3] = s.refs[copy_a]; }
    if copy_g == 1 { s.refs[2] = s.refs[1]; }
    if copy_g == 2 { s.refs[2] = s.refs[3]; }
    if golden { s.refs[2] = base; }
    if alt { s.refs[3] = base; }
    if last { s.refs[1] = base; }
    if !show {
        if a[MODE] == 1 { a[KEY] = 0; return 1; }
        return 0;
    }
    return pack(a, out, pic, s.w, s.h, y0, u0, v0, ys, us);
}

fn deblock(pic: u8[:], lev: const u8[:], key: bool, simple: bool, sharpness: i64,
           mw: i64, mh: i64, y0: i64, u0: i64, v0: i64, ys: i64, us: i64) {
    for my in mh { for mx in mw {
        let l: i64 = lev[my * mw + mx];
        let f = l >> 1;
        if f == 0 { continue; }
        let inside = (l & 1) != 0;
        var inner = f;
        if sharpness > 0 { inner = inner >> (if sharpness > 4 { 2 } else { 1 }); inner = min(inner, 9 - sharpness); }
        inner = max(inner, 1);
        let lim = f * 2 + inner;
        var sharp: i64 = 0;
        if f >= 40 { sharp = 2; } else if f >= 15 { sharp = 1; }
        if !key && f >= 20 { sharp += 1; }
        let yp = y0 + my * 16 * ys + mx * 16;
        let k: i64 = if simple { 0 } else { 2 };
        let k1: i64 = if simple { 0 } else { 1 };
        let up = u0 + my * 8 * us + mx * 8;
        let vp = v0 + my * 8 * us + mx * 8;
        if mx > 0 {
            vp_smooth(pic, yp, 1, ys, 16, lim + 4, inner, sharp, k);
            if !simple { vp_smooth(pic, up, 1, us, 8, lim + 4, inner, sharp, 2); vp_smooth(pic, vp, 1, us, 8, lim + 4, inner, sharp, 2); }
        }
        if inside {
            for i in 1..4 { vp_smooth(pic, yp + i * 4, 1, ys, 16, lim, inner, sharp, k1); }
            if !simple { vp_smooth(pic, up + 4, 1, us, 8, lim, inner, sharp, 1); vp_smooth(pic, vp + 4, 1, us, 8, lim, inner, sharp, 1); }
        }
        if my > 0 {
            vp_smooth(pic, yp, ys, 1, 16, lim + 4, inner, sharp, k);
            if !simple { vp_smooth(pic, up, us, 1, 8, lim + 4, inner, sharp, 2); vp_smooth(pic, vp, us, 1, 8, lim + 4, inner, sharp, 2); }
        }
        if inside {
            for i in 1..4 { vp_smooth(pic, yp + i * 4 * ys, ys, 1, 16, lim, inner, sharp, k1); }
            if !simple { vp_smooth(pic, up + 4 * us, us, 1, 8, lim, inner, sharp, 1); vp_smooth(pic, vp + 4 * us, us, 1, 8, lim, inner, sharp, 1); }
        }
    } }
}
