// AVIF: reading the file, and its AV1 pictures as RGBA pixels. The file's
// structure is that of ISO 14496-12 and 23008-12, the colours and the tone
// curve for HDR are as Chromium has them.
import es_core;
import es_math;
import ks_av1;
import ks_image;

// Most pixels a picture may have, and most tiles.
const AVIF_MOST: i64 = 40000000;
const AVIF_TILES: i64 = 1024;
// Names of boxes, as numbers.
const AV_META: i64 = 0x6D657461; const AV_MOOV: i64 = 0x6D6F6F76; const AV_PITM: i64 = 0x7069746D; const AV_IINF: i64 = 0x69696E66;
const AV_INFE: i64 = 0x696E6665; const AV_IREF: i64 = 0x69726566; const AV_ILOC: i64 = 0x696C6F63; const AV_IDAT: i64 = 0x69646174;
const AV_IPRP: i64 = 0x69707270; const AV_IPCO: i64 = 0x6970636F; const AV_IPMA: i64 = 0x69706D61; const AV_ISPE: i64 = 0x69737065;
const AV_AV1C: i64 = 0x61763143; const AV_COLR: i64 = 0x636F6C72; const AV_AUXC: i64 = 0x61757843; const AV_AUXL: i64 = 0x6175786C;
const AV_IROT: i64 = 0x69726F74; const AV_IMIR: i64 = 0x696D6972; const AV_CLLI: i64 = 0x636C6C69; const AV_DIMG: i64 = 0x64696D67;
const AV_GRID: i64 = 0x67726964; const AV_AV01: i64 = 0x61763031; const AV_PREM: i64 = 0x7072656D; const AV_NCLX: i64 = 0x6E636C78;
const AV_PROF: i64 = 0x70726F66; const AV_RICC: i64 = 0x72494343; const AV_TRAK: i64 = 0x7472616B; const AV_MDIA: i64 = 0x6D646961;
const AV_HDLR: i64 = 0x68646C72; const AV_PICT: i64 = 0x70696374; const AV_AUXV: i64 = 0x61757876; const AV_MINF: i64 = 0x6D696E66;
const AV_STBL: i64 = 0x7374626C; const AV_STSD: i64 = 0x73747364; const AV_STSZ: i64 = 0x7374737A; const AV_STSC: i64 = 0x73747363;
const AV_STCO: i64 = 0x7374636F; const AV_CO64: i64 = 0x636F3634; const AV_STTS: i64 = 0x73747473; const AV_STSS: i64 = 0x73747373;
const AV_MDHD: i64 = 0x6D646864; const AV_TKHD: i64 = 0x746B6864; const AV_TREF: i64 = 0x74726566; const AV_EDTS: i64 = 0x65647473;
const AV_ELST: i64 = 0x656C7374; const AV_AVIS: i64 = 0x61766973; const AV_AVIF: i64 = 0x61766966; const AV_FTYP: i64 = 0x66747970;

// A part of the file in es.isrc.
struct AvPart { at: i64 = -1, end: i64 = -1 }
// How the numbers of a picture stand for colours.
struct AvLook {
    w: i64 = 0, h: i64 = 0, depth: i64 = 8, sx: i64 = 0, sy: i64 = 0, full: bool = true,
    primaries: i64 = 2, transfer: i64 = 2, matrix: i64 = 2, told: bool = false, profile: bool = false,
    // The brightest light in nits.
    peak: i64 = 1000, orientation: i64 = 1, pre: bool = false
}

// Numbers of 8 to 64 bits, or 0 past the end.
fn av_8(es: const Es&, at: i64) -> i64 { return if at >= 0 && at < es.isrc.len { es.isrc[at] as i64 } else { 0 }; }
fn av_16(es: const Es&, at: i64) -> i64 { return av_8(es, at) * 256 + av_8(es, at + 1); }
fn av_32(es: const Es&, at: i64) -> i64 { return av_16(es, at) * 65536 + av_16(es, at + 2); }
fn av_wide(es: const Es&, at: i64) -> i64 {
    let high = av_32(es, at);
    return if high >= 65536 { -1 } else { high * 4294967296 + av_32(es, at + 4) };
}
// The box at `at`: its name, or -1 when it's damaged, and its content.
fn av_box(es: const Es&, at: i64, hi: i64) -> i64, AvPart {
    if at + 8 > hi { return -1, AvPart {}; }
    var n = av_32(es, at);
    var body = at + 8;
    if n == 1 { n = av_wide(es, at + 8); body = at + 16; }
    else if n == 0 { n = hi - at; }
    if n < body - at || n > hi - at { return -1, AvPart {}; }
    return av_32(es, at + 4), AvPart { at: body, end: at + n };
}
// The box of that name in a part, after `skip` others of it. Its first `inner` bytes aren't boxes.
fn av_find(es: const Es&, p: AvPart, name: i64, inner: i64 = 0, skip: i64 = 0) -> AvPart {
    if p.at < 0 { return p; }
    var at = p.at + inner;
    var left = skip;
    while at < p.end {
        let kind, b = av_box(es, at, p.end);
        if kind < 0 { break; }
        if kind == name { if left == 0 { return b; } left -= 1; }
        at = b.end;
    }
    return AvPart {};
}
fn av_file(es: const Es&) -> AvPart { return AvPart { at: 0, end: es.isrc.len }; }
// Is it an AVIF file, and does it start with a film?
fn avif_kind(es: const Es&) -> i64 {
    let kind, b = av_box(es, 0, min(es.isrc.len, 4096));
    if kind != AV_FTYP { return 0; }
    let major = av_32(es, b.at);
    if major == AV_AVIS { return 2; }
    if major == AV_AVIF { return 1; }
    var at = b.at + 8;
    while at + 4 <= b.end {
        let v = av_32(es, at);
        if v == AV_AVIF || v == AV_AVIS { return 1; }
        at += 4;
    }
    return 0;
}

// -------------------------------------------------------------------- items
fn av_item_kind(es: const Es&, meta: AvPart, id: i64) -> i64 {
    let list = av_find(es, meta, AV_IINF, 4);
    if list.at < 0 { return -1; }
    var at = list.at + (if av_8(es, list.at) == 0 { 6 } else { 8 });
    while at < list.end {
        let kind, b = av_box(es, at, list.end);
        if kind < 0 { break; }
        let wide = av_8(es, b.at) == 3;
        if kind == AV_INFE && av_8(es, b.at) >= 2 && (if wide { av_32(es, b.at + 4) } else { av_16(es, b.at + 4) }) == id {
            return av_32(es, b.at + (if wide { 10 } else { 8 }));
        }
        at = b.end;
    }
    return -1;
}
// The nth item that `id` refers to in that way, or with `back` the nth that refers to it. -1 for none.
fn av_ref(es: const Es&, meta: AvPart, name: i64, id: i64, nth: i64, back: bool = false) -> i64 {
    let list = av_find(es, meta, AV_IREF, 4);
    if list.at < 0 { return -1; }
    let size = if av_8(es, list.at) == 0 { 2 } else { 4 };
    var at = list.at + 4;
    var left = nth;
    while at < list.end {
        let kind, b = av_box(es, at, list.end);
        if kind < 0 { break; }
        at = b.end;
        if kind != name { continue; }
        let from = if size == 2 { av_16(es, b.at) } else { av_32(es, b.at) };
        let n = min(av_16(es, b.at + size), (b.end - b.at - size - 2) / size);
        if !back && from != id { continue; }
        for i in n {
            let p = b.at + size + 2 + i * size;
            let to = if size == 2 { av_16(es, p) } else { av_32(es, p) };
            if back && to != id { continue; }
            if left == 0 { return if back { from } else { to }; }
            left -= 1;
        }
    }
    return -1;
}
// Where the properties in a file's `ipco` box are, as avif_decode finds them.
var av_props: AvPart[>..] = [];
var av_kinds: i64[>..] = [];
fn av_list_props(es: const Es&, meta: AvPart) {
    av_props.clear(); av_kinds.clear();
    let all = av_find(es, av_find(es, meta, AV_IPRP, 4), AV_IPCO);
    var at = all.at;
    while at >= 0 && at < all.end && av_kinds.len < 32767 {
        let kind, b = av_box(es, at, all.end);
        if kind < 0 { break; }
        av_kinds.push(kind); av_props.push(b);
        at = b.end;
    }
}
// What an item says about itself under that name.
fn av_prop(es: const Es&, meta: AvPart, id: i64, name: i64, skip: i64 = 0) -> AvPart {
    let all = av_find(es, meta, AV_IPRP, 4);
    // There can be one box for each way to write the numbers, and an item is only in one of them.
    for k in 4 {
        let map = av_find(es, all, AV_IPMA, 0, k);
        if map.at < 0 { break; }
        let long = av_8(es, map.at) > 0;
        let wide = (av_8(es, map.at + 3) & 1) != 0;
        var at = map.at + 8;
        for i in av_32(es, map.at + 4) {
            if at >= map.end { break; }
            let item = if long { av_32(es, at) } else { av_16(es, at) };
            at += if long { 4 } else { 2 };
            let n = av_8(es, at);
            at += 1;
            if item == id {
                var left = skip;
                for j in n {
                    let index = if wide { av_16(es, at + j * 2) & 32767 } else { av_8(es, at + j) & 127 };
                    if index > 0 && index <= av_kinds.len && av_kinds[index - 1] == name {
                        if left == 0 { return av_props[index - 1]; }
                        left -= 1;
                    }
                }
                return AvPart {};
            }
            at += if wide { n * 2 } else { n };
        }
    }
    return AvPart {};
}
// Puts the bytes of an item after those in `out`.
fn av_item(es: const Es&, meta: AvPart, id: i64, out: u8[>..]&) -> bool {
    let loc = av_find(es, meta, AV_ILOC, 4);
    if loc.at < 0 { return false; }
    let version = av_8(es, loc.at);
    if version > 2 { return false; }
    let sizes = av_8(es, loc.at + 4); let bases = av_8(es, loc.at + 5);
    let long = if version == 2 { 4 } else { 2 };
    var at = loc.at + 6;
    let count = if long == 4 { av_32(es, at) } else { av_16(es, at) };
    at += long;
    let step = (if version > 0 { bases & 15 } else { 0 }) + (sizes >> 4) + (sizes & 15);
    for i in count {
        if at >= loc.end { return false; }
        let item = if long == 4 { av_32(es, at) } else { av_16(es, at) };
        at += long;
        var how = 0;
        if version > 0 { how = av_16(es, at) & 15; at += 2; }
        let file = av_16(es, at);
        let base = av_sized(es, at + 2, bases >> 4);
        at += 2 + (bases >> 4);
        let n = av_16(es, at);
        at += 2;
        if item != id { at += n * step; continue; }
        if file != 0 || how > 1 || at + n * step > loc.end { return false; }
        let room = if how == 1 { av_find(es, meta, AV_IDAT, 4) } else { av_file(es) };
        for j in n {
            at += if version > 0 { bases & 15 } else { 0 };
            let from = av_sized(es, at, sizes >> 4);
            var len = av_sized(es, at + (sizes >> 4), sizes & 15);
            at += (sizes >> 4) + (sizes & 15);
            if room.at < 0 || base < 0 || from < 0 || len < 0 { return false; }
            let start = room.at + base + from;
            if start > room.end { return false; }
            if len == 0 { len = room.end - start; }
            if len > room.end - start || out.len + len > es.isrc.len { return false; }
            out.append(es.isrc[start..start + len]);
        }
        return n > 0;
    }
    return false;
}
fn av_sized(es: const Es&, at: i64, n: i64) -> i64 { return if n == 4 { av_32(es, at) } else if n == 8 { av_wide(es, at) } else { 0 }; }
// The item with the transparency of another one, or -1.
fn av_alpha_of(es: const Es&, meta: AvPart, id: i64) -> i64 {
    // Depth and gain maps can come first.
    for i in 16 {
        let other = av_ref(es, meta, AV_AUXL, id, i, true);
        if other < 0 { break; }
        if av_is_alpha(es, av_prop(es, meta, other, AV_AUXC), 4) { return other; }
    }
    return -1;
}
fn av_is_alpha(es: const Es&, p: AvPart, skip: i64) -> bool {
    return p.at >= 0 && (src_is(es, p.at + skip, "urn:mpeg:mpegB:cicp:systems:auxiliary:alpha") || src_is(es, p.at + skip, "urn:mpeg:hevc:2015:auxid:1"));
}
// Takes what a `colr` box says. A profile goes to es.icc.
fn av_colours(es: Es&, p: AvPart, look: AvLook&) {
    if p.at < 0 { return; }
    let kind = av_32(es, p.at);
    if kind == AV_NCLX && p.end - p.at >= 11 {
        look.primaries = av_16(es, p.at + 4); look.transfer = av_16(es, p.at + 6); look.matrix = av_16(es, p.at + 8);
        look.full = av_8(es, p.at + 10) >= 128;
        look.told = true;
    } else if (kind == AV_PROF || kind == AV_RICC) && p.end - p.at > 132 && p.end - p.at <= ICC_MOST {
        es.icc.clear();
        es.icc.append(es.isrc[p.at + 4..p.end]);
        look.profile = true;
    }
}

// ----------------------------------------------------------------- pictures
// Decodes AV1 into es.itmp, as planes with all their bits. `config` is the
// av1C box. Gives how many bytes they take, or 0. `look` gets its size and depth.
fn av_planes(es: Es&, data: const u8[:], config: AvPart, session: i64&, look: AvLook&) -> i64 {
    if config.at < 0 || data.len == 0 || look.w < 1 || look.h < 1 || look.w > 65536 || look.h > 65536 || look.w * look.h > AVIF_MOST { return 0; }
    let bits = av_8(es, config.at + 2);
    let cw = (look.w + 1) >> ((bits >> 3) & 1); let ch = (look.h + 1) >> ((bits >> 2) & 1);
    let room = (look.w * look.h + 2 * cw * ch) * (if (bits & 64) != 0 { 2 } else { 1 });
    zeros_to(es.itmp, room);
    var args: i64[12] = [0; 12];
    args[0] = -4; args[1] = session; args[2] = look.w; args[3] = look.h; args[6] = look.w * look.h; args[11] = 3;
    let got = ks_av1::codec(args[..], data, es.itmp[..room]);
    if got <= 0 || args[2] == 0 { session = 0; return 0; }
    session = args[1];
    let flags = args[7];
    look.depth = flags & 15; look.sx = (flags >> 4) & 1; look.sy = (flags >> 5) & 1;
    if !look.told {
        look.full = (flags & 64) != 0;
        look.primaries = (flags >> 8) & 255; look.transfer = (flags >> 16) & 255; look.matrix = (flags >> 24) & 255;
    }
    return got;
}
fn av_close(session: i64) {
    if session == 0 { return; }
    var args: i64[12] = [0; 12];
    var none: u8[1] = [0];
    args[0] = -4; args[1] = session;
    let _ = ks_av1::codec(args[..], none[..0], none[..0]);
}
// Decodes an item, which can consist of tiles, into `out`. With `of` it's the
// transparency of each tile of that item.
fn av_picture(es: Es&, meta: AvPart, id: i64, of: i64, look: AvLook&, out: u8[>..]&) -> bool {
    var data: u8[>..] = [];
    var session = 0;
    let whole = if of >= 0 { of } else { id };
    let kind = av_item_kind(es, meta, whole);
    if kind == AV_AV01 {
        let size = av_prop(es, meta, whole, AV_ISPE);
        look.w = av_32(es, size.at + 4); look.h = av_32(es, size.at + 8);
        if size.at < 0 || !av_item(es, meta, whole, data) { return false; }
        let n = av_planes(es, data[..], av_prop(es, meta, whole, AV_AV1C), session, look);
        av_close(session);
        out.append(es.itmp[..n]);
        return n > 0;
    }
    if kind != AV_GRID || !av_item(es, meta, whole, data) || data.len < 8 { return false; }
    let rows = (data[2] as i64) + 1; let cols = (data[3] as i64) + 1;
    let wide = (data[1] & 1) != 0;
    if wide && data.len < 12 || rows * cols > AVIF_TILES { return false; }
    let w = if wide { av_of(data[..], 4) * 65536 + av_of(data[..], 6) } else { av_of(data[..], 4) };
    let h = if wide { av_of(data[..], 8) * 65536 + av_of(data[..], 10) } else { av_of(data[..], 6) };
    if w < 1 || h < 1 || w > 65536 || h > 65536 || w * h > AVIF_MOST { return false; }
    var first = AvLook {};
    for i in rows * cols {
        var tile = av_ref(es, meta, AV_DIMG, whole, i);
        if tile >= 0 && of >= 0 { tile = av_alpha_of(es, meta, tile); }
        if tile < 0 || av_item_kind(es, meta, tile) != AV_AV01 { av_close(session); return false; }
        var one = look;
        let size = av_prop(es, meta, tile, AV_ISPE);
        one.w = av_32(es, size.at + 4); one.h = av_32(es, size.at + 8);
        data.clear();
        if size.at < 0 || !av_item(es, meta, tile, data) || av_planes(es, data[..], av_prop(es, meta, tile, AV_AV1C), session, one) == 0 { av_close(session); return false; }
        if i == 0 {
            first = one;
            // Each tile starts on a whole colour sample, and none is outside of the picture.
            if one.w * cols < w || one.h * rows < h || one.w * (cols - 1) >= w || one.h * (rows - 1) >= h || one.w * one.h * rows * cols > AVIF_MOST * 2 || (cols > 1 && one.sx == 1 && (one.w & 1) != 0) || (rows > 1 && one.sy == 1 && (one.h & 1) != 0) { av_close(session); return false; }
        } else if one.w != first.w || one.h != first.h || one.depth != first.depth || one.sx != first.sx || one.sy != first.sy { av_close(session); return false; }
        let unit = if one.depth > 8 { 2 } else { 1 };
        let sx = one.sx; let sy = one.sy;
        if i == 0 { zeros_to(out, (w * h + 2 * ((w + sx) >> sx) * ((h + sy) >> sy)) * unit); }
        var from = 0; var to = 0;
        for p in 3 {
            let px = if p > 0 { sx } else { 0 }; let py = if p > 0 { sy } else { 0 };
            let tw = (one.w + px) >> px; let th = (one.h + py) >> py;
            let fw = (w + px) >> px; let fh = (h + py) >> py;
            let x = i % cols * tw; let y = i / cols * th;
            let n = min(tw, fw - x) * unit;
            if n > 0 { for r in min(th, fh - y) {
                let a = (from + r * tw) * unit; let b = (to + (y + r) * fw + x) * unit;
                out[b..b + n].copy_from(es.itmp[a..a + n]);
            } }
            from += tw * th; to += fw * fh;
        }
    }
    av_close(session);
    first.w = w; first.h = h;
    look = first;
    return true;
}
fn av_of(d: const u8[:], at: i64) -> i64 { return (d[at] as i64) * 256 + (d[at + 1] as i64); }

fn avif_decode(es: Es&, reuse: i64) -> i64 {
    es.img_moves = false;
    let file = av_file(es);
    if avif_kind(es) == 2 {
        let trak = av_track(es, AV_PICT);
        let w, h = av_entry_size(es, trak);
        if w < 1 || h < 1 || w * h > AVIF_MOST { return -1; }
        let id = img_new(es, w, h, reuse);
        var reel = Reel { now: id, at: 0, shows: -1 };
        let some = avif_step(es, reel);
        av_close(reel.x); av_close(reel.y);
        es.img_moves = some && av_samples(es, trak) > 1;
        return if some { id } else { -1 };
    }
    let meta = av_find(es, file, AV_META);
    av_list_props(es, meta);
    let first = av_find(es, meta, AV_PITM, 4);
    if first.at < 0 { return -1; }
    let id = if av_8(es, first.at) == 0 { av_16(es, first.at + 4) } else { av_32(es, first.at + 4) };
    var look = AvLook {};
    for i in 2 { av_colours(es, av_prop(es, meta, id, AV_COLR, i), look); }
    let light = av_prop(es, meta, id, AV_CLLI);
    if light.at >= 0 && av_16(es, light.at) > 0 { look.peak = av_16(es, light.at); }
    let turn = av_prop(es, meta, id, AV_IROT); let mirror = av_prop(es, meta, id, AV_IMIR);
    // The turns are against the clock, and the mirror comes after them.
    let turned: i64[12] = [1, 8, 3, 6,  4, 5, 2, 7,  2, 7, 4, 5];
    look.orientation = turned[(if turn.at >= 0 { av_8(es, turn.at) & 3 } else { 0 }) + (if mirror.at >= 0 { 4 + (av_8(es, mirror.at) & 1) * 4 } else { 0 })];

    var planes: u8[>..] = [];
    if !av_picture(es, meta, id, -1, look, planes) { return -1; }
    var alpha: u8[>..] = [];
    var other = AvLook {};
    let veil = av_alpha_of(es, meta, id);
    var clear_ = false;
    if veil >= 0 {
        // A file whose transparency is damaged doesn't show.
        if !av_picture(es, meta, veil, -1, other, alpha) { return -1; }
        clear_ = true;
        look.pre = av_ref(es, meta, AV_PREM, id, 0) == veil;
    } else if av_item_kind(es, meta, id) == AV_GRID && av_alpha_of(es, meta, av_ref(es, meta, AV_DIMG, id, 0)) >= 0 {
        if !av_picture(es, meta, -1, id, other, alpha) { return -1; }
        clear_ = true;
    }
    es.itmp.clear();
    let sides = look.orientation >= 5;
    let img = img_new(es, if sides { look.h } else { look.w }, if sides { look.w } else { look.h }, reuse);
    es.imgs[img].orientation = look.orientation;
    let at = es.imgs[img].at;
    let out = es.ipix[at..at + look.w * look.h * 4];
    if clear_ { av_veil(other, alpha[..], look, out); }
    av_paint(look, planes[..], out, clear_);
    return img;
}

// ------------------------------------------------------------------- colours
// Puts the brightness of a picture into the fourth byte of each pixel.
fn av_veil(a: AvLook, planes: const u8[:], look: AvLook, out: u8[:]) {
    let most = (1 << a.depth) - 1;
    let least = if a.full { 0 } else { 16 << (a.depth - 8) };
    let range = if a.full { most } else { 219 << (a.depth - 8) };
    for y in look.h {
        let row = y * a.h / look.h * a.w;
        var to = oriented_pixel(look.orientation, 0, y, look.w, look.h) * 4;
        let step = oriented_pixel(look.orientation, 1, y, look.w, look.h) * 4 - to;
        for x in look.w {
            let i = row + (if a.w == look.w { x } else { x * a.w / look.w });
            let v = if a.depth > 8 { (planes[i * 2] as i64) + (planes[i * 2 + 1] as i64) * 256 } else { planes[i] as i64 };
            out[to + 3] = max(0, min(255, ((v - least) * 255 + range / 2) / range)) as! u8;
            to += step;
        }
    }
}
// Where red, green, blue and white are, by the number of the primaries.
fn av_places(kind: i64) -> f64[8] {
    return match kind {
        4 => [0.67, 0.33, 0.21, 0.71, 0.14, 0.08, 0.31, 0.316],
        5 => [0.64, 0.33, 0.29, 0.6, 0.15, 0.06, 0.3127, 0.329],
        6, 7 => [0.63, 0.34, 0.31, 0.595, 0.155, 0.07, 0.3127, 0.329],
        8 => [0.681, 0.319, 0.243, 0.692, 0.145, 0.049, 0.31, 0.316],
        9 => [0.708, 0.292, 0.17, 0.797, 0.131, 0.046, 0.3127, 0.329],
        10 => [1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.3333333, 0.3333333],
        11 => [0.68, 0.32, 0.265, 0.69, 0.15, 0.06, 0.314, 0.351],
        12 => [0.68, 0.32, 0.265, 0.69, 0.15, 0.06, 0.3127, 0.329],
        22 => [0.63, 0.34, 0.295, 0.605, 0.155, 0.077, 0.3127, 0.329],
        _ => [0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.3127, 0.329],
    };
}
fn av_times(a: f64[9], b: f64[9]) -> f64[9] {
    var m: f64[9] = [0.0; 9];
    for i in 3 { for j in 3 { m[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]; } }
    return m;
}
fn av_back(m: f64[9]) -> f64[9] {
    let a = m[4] * m[8] - m[5] * m[7]; let b = m[5] * m[6] - m[3] * m[8]; let c = m[3] * m[7] - m[4] * m[6];
    let d = 1.0 / (m[0] * a + m[1] * b + m[2] * c);
    return [a * d, (m[2] * m[7] - m[1] * m[8]) * d, (m[1] * m[5] - m[2] * m[4]) * d,
        b * d, (m[0] * m[8] - m[2] * m[6]) * d, (m[2] * m[3] - m[0] * m[5]) * d,
        c * d, (m[1] * m[6] - m[0] * m[7]) * d, (m[0] * m[4] - m[1] * m[3]) * d];
}
fn av_apply(m: f64[9], x: f64, y: f64, z: f64) -> f64, f64, f64 {
    return m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z;
}
// From light in those primaries to CIE XYZ, for white of D65 (by Bradford's way).
fn av_to_xyz(kind: i64) -> f64[9] {
    let p = av_places(kind);
    var m: f64[9] = [0.0; 9];
    for i in 3 { m[i] = p[i * 2]; m[3 + i] = p[i * 2 + 1]; m[6 + i] = 1.0 - p[i * 2] - p[i * 2 + 1]; }
    let wx = p[6] / p[7]; let wz = (1.0 - p[6] - p[7]) / p[7];
    let r, g, b = av_apply(av_back(m), wx, 1.0, wz);
    for i in 3 { m[i * 3] *= r; m[i * 3 + 1] *= g; m[i * 3 + 2] *= b; }
    if p[6] == 0.3127 { return m; }
    let cone: f64[9] = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
    let x0, y0, z0 = av_apply(cone, wx, 1.0, wz);
    let x1, y1, z1 = av_apply(cone, 0.3127 / 0.329, 1.0, 0.3583 / 0.329);
    let scale: f64[9] = [x1 / x0, 0.0, 0.0, 0.0, y1 / y0, 0.0, 0.0, 0.0, z1 / z0];
    return av_times(av_back(cone), av_times(scale, av_times(cone, m)));
}
// The light that a coded value from 0 to 1 stands for. For PQ 1 is 203 nits, for HLG it's the light of the scene.
fn av_light(transfer: i64, v: f64) -> f64 {
    if transfer == 4 { return m_pow(v, 2.2); }
    if transfer == 5 { return m_pow(v, 2.8); }
    if transfer == 8 { return v; }
    if transfer == 17 { return m_pow(v, 2.6) * 52.37 / 48.0; }
    if transfer == 16 {
        let p = m_pow(v, 1.0 / 78.84375);
        return m_pow(max(p - 0.8359375, 0.0) / (18.8515625 - 18.6875 * p), 1.0 / 0.1593017578125) * 10000.0 / 203.0;
    }
    if transfer == 18 { return if v <= 0.5 { v * v / 3.0 } else { (m_exp((v - 0.55991073) / 0.17883277) + 0.28466892) / 12.0 }; }
    return if v <= 0.04045 { v / 12.92 } else { m_pow((v + 0.055) / 1.055, 2.4) };
}
// Brings bright light into what a screen shows. Up to 203 nits it's only made
// darker, and from there a curve leads to the brightest one.
struct AvTone { knee: f64 = 0.5, top: f64 = 4.926, mx: f64 = 0.0, my: f64 = 0.0 }
fn av_tone(peak: i64) -> AvTone {
    let top = max(1.0, (peak as f64) / 203.0);
    let part = min(1.0, m_log(top) / m_log(1000.0 / 203.0));
    let knee = 1.0 - 0.5 * part;
    return AvTone { knee: knee, top: top, mx: 0.35 + 0.65 / knee, my: 0.35 * knee + 0.65 };
}
fn av_dim(t: AvTone&, v: f64) -> f64 {
    if v <= 1.0 { return t.knee; }
    if v >= t.top { return 1.0 / v; }
    // Where the curve has this light: a x^2 + 2 b x + 1 = v.
    let a = 1.0 - 2.0 * t.mx + t.top; let b = t.mx - 1.0;
    let root = sqrt(max(0.0, b * b + a * (v - 1.0)));
    let x = (v - 1.0) / (b + root);
    return (t.knee + x * (2.0 * (t.my - t.knee) + x * (t.knee - 2.0 * t.my + 1.0))) / v;
}

// Sums of the planes for the usual pictures, see av_paint.
var av_y: i64[1024] = [0; 1024];
var av_u: i64[16384] = [0; 16384];
var av_v: i64[16384] = [0; 16384];
var av_near: u8[2048] = [0; 2048];
fn av_three(r: i64, g: i64, b: i64) -> i64 { return r + (g << 21) + (b << 42); }
// Paints planes as RGBA. Without `clear_` every pixel is opaque, else its
// transparency is there already.
fn av_paint(look: AvLook, planes: const u8[:], out: u8[:], clear_: bool) {
    let w = look.w; let h = look.h; let deep = look.depth > 8;
    let most = ((1 << look.depth) - 1) as f64; let k = (1 << (look.depth - 8)) as f64;
    // These show as sRGB does.
    let usual = look.primaries <= 3;
    let tr = look.transfer;
    let light = tr == 4 || tr == 5 || tr == 8 || (tr >= 16 && tr <= 18);
    let direct = look.profile || (usual && !light);
    let top = if direct { 255.0 } else { 4095.0 };

    // Each colour as a sum of the three planes, which are 16 times as large.
    let ys = top / (if look.full { most } else { 219.0 * k }); let yo = if look.full { 0.0 } else { 16.0 * k };
    var cs = top / (if look.full { most } else { 224.0 * k }); var co = 128.0 * k;
    var m: f64[9] = [0.0; 9];
    if look.matrix == 0 {
        cs = ys; co = yo;
        m = [0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    } else if look.matrix == 8 {
        m = [1.0, -1.0, 1.0, 1.0, 1.0, 0.0, 1.0, -1.0, -1.0];
    } else {
        var kr = 0.299; var kb = 0.114;
        if look.matrix == 1 { kr = 0.2126; kb = 0.0722; }
        else if look.matrix == 4 { kr = 0.3; kb = 0.11; }
        else if look.matrix == 7 { kr = 0.212; kb = 0.087; }
        else if look.matrix == 9 || look.matrix == 10 { kr = 0.2627; kb = 0.0593; }
        else if look.matrix == 12 || look.matrix == 13 { let xyz = av_to_xyz(look.primaries); kr = xyz[3]; kb = xyz[5]; }
        let r = 2.0 * (1.0 - kr); let b = 2.0 * (1.0 - kb); let kg = 1.0 - kr - kb;
        m = [1.0, 0.0, r, 1.0, -kb * b / kg, -kr * r / kg, 1.0, b, 0.0];
    }
    var f: i64[12] = [0; 12];
    for i in 3 {
        let one = 65536.0;
        f[i * 4] = floor(m[i * 3] * ys * one + 0.5) as! i64;
        f[i * 4 + 1] = floor(m[i * 3 + 1] * cs * one + 0.5) as! i64;
        f[i * 4 + 2] = floor(m[i * 3 + 2] * cs * one + 0.5) as! i64;
        f[i * 4 + 3] = floor((0.5 - m[i * 3] * ys * yo - (m[i * 3 + 1] + m[i * 3 + 2]) * cs * co) * 1048576.0 + 0.5) as! i64;
    }

    // For other colours: the light of each value, where it goes, and its code.
    var bright: f64[>..] = [];
    var coded: u8[>..] = [];
    var to_srgb: f64[9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    var to_wide = to_srgb;
    var luma: f64[3] = [0.0; 3];
    let hdr = tr == 16 || tr == 18;
    if !direct {
        for i in 4096 { bright.push(av_light(tr, (i as f64) / 4095.0)); }
        for i in 16385 {
            let v = (i as f64) / 16384.0;
            let c = if v <= 0.0031308 { v * 12.92 } else { 1.055 * m_pow(v, 1.0 / 2.4) - 0.055 };
            coded.push((c * 255.0 + 0.5) as! u8);
        }
        let xyz = av_to_xyz(look.primaries);
        to_srgb = av_times(av_back(av_to_xyz(1)), xyz);
        to_wide = av_times(av_back(av_to_xyz(9)), xyz);
        luma = [xyz[3], xyz[4], xyz[5]];
    }
    let tone = av_tone(look.peak);
    let most_ = top as! i64;
    var last = -1; var shown: i64[3] = [0; 3];

    let cw = (w + look.sx) >> look.sx; let ch = (h + look.sy) >> look.sy;
    // Like Chromium, which has no smooth way for colours with 12 bits.
    let smooth = look.depth < 12;
    let quick = direct && look.depth <= 10;
    if quick {
        // What each value of a plane adds to red, green and blue, 21 bits for each.
        let bias = (512 << 20) | (1 << 9);
        for l in 1 << look.depth { av_y[l] = av_three((f[0] * l * 16 + f[3] + bias) >> 10, (f[4] * l * 16 + f[7] + bias) >> 10, (f[8] * l * 16 + f[11] + bias) >> 10); }
        for c in 16 << look.depth {
            av_u[c] = av_three((f[1] * c + 512) >> 10, (f[5] * c + 512) >> 10, (f[9] * c + 512) >> 10);
            av_v[c] = av_three((f[2] * c + 512) >> 10, (f[6] * c + 512) >> 10, (f[10] * c + 512) >> 10);
        }
        for i in 2048 { av_near[i] = max(0, min(255, i - 512)) as! u8; }
    }
    // A row of both colour planes at the height of a row of pixels, with one more sample at each end.
    var u: i32[>..] = []; var v: i32[>..] = [];
    u.resize(cw + 2, 0); v.resize(cw + 2, 0);
    var hue: i64[>..] = [];
    if quick { hue.resize(w + 1, 0); }
    for y in h {
        let c0 = y >> look.sy;
        let c1 = if look.sy == 0 || !smooth { c0 } else if (y & 1) != 0 { min(ch - 1, c0 + 1) } else { max(0, c0 - 1) };
        av_row(planes, w * h + c0 * cw, w * h + c1 * cw, cw, deep, u[..]);
        av_row(planes, w * h + cw * ch + c0 * cw, w * h + cw * ch + c1 * cw, cw, deep, v[..]);
        var to = oriented_pixel(look.orientation, 0, y, w, h) * 4;
        let step = oriented_pixel(look.orientation, 1, y, w, h) * 4 - to;
        if quick && !look.pre {
            let unit = if deep { 2 } else { 1 };
            let luma_ = planes[y * w * unit..(y * w + w) * unit];
            let us = u[..]; let vs = v[..];
            // What the colours add, for each pixel of the row.
            if look.sx == 0 {
                for x in w { hue[x] = av_u[((us[x + 1] as i64) * 4) & 16383] + av_v[((vs[x + 1] as i64) * 4) & 16383]; }
            } else {
                for x in cw {
                    let u3 = us[x..x + 3]; let v3 = vs[x..x + 3];
                    let u1 = (u3[1] as i64) * 3; let v1 = (v3[1] as i64) * 3;
                    let o = hue[x * 2..x * 2 + 2];
                    o[0] = av_u[(u1 + (u3[0] as i64)) & 16383] + av_v[(v1 + (v3[0] as i64)) & 16383];
                    o[1] = av_u[(u1 + (u3[2] as i64)) & 16383] + av_v[(v1 + (v3[2] as i64)) & 16383];
                }
            }
            let hues = hue[..w];
            if step == 4 && !clear_ && !deep {
                let row = out[to..to + w * 4];
                for x in w {
                    let sum = av_y[luma_[x]] + hues[x];
                    let o = row[x * 4..]; assert(o.len >= 4);
                    o[0] = av_near[(sum >> 10) & 2047]; o[1] = av_near[(sum >> 31) & 2047]; o[2] = av_near[(sum >> 52) & 2047]; o[3] = 255;
                }
                continue;
            }
            for x in w {
                let l = if deep { ((luma_[x * 2] as i64) + (luma_[x * 2 + 1] as i64) * 256) & 1023 } else { luma_[x] as i64 };
                let sum = av_y[l] + hues[x];
                let o = out[to..]; assert(o.len >= 4);
                o[0] = av_near[(sum >> 10) & 2047]; o[1] = av_near[(sum >> 31) & 2047]; o[2] = av_near[(sum >> 52) & 2047];
                if !clear_ { o[3] = 255; }
                to += step;
            }
            continue;
        }
        for x in w {
            let i = y * w + x;
            let l = (if deep { (planes[i * 2] as i64) + (planes[i * 2 + 1] as i64) * 256 } else { planes[i] as i64 }) * 16;
            let p = (x >> look.sx) + 1;
            let q = if look.sx == 0 || !smooth { p } else if (x & 1) != 0 { p + 1 } else { p - 1 };
            let cu = (u[p] as i64) * 3 + (u[q] as i64); let cv = (v[p] as i64) * 3 + (v[q] as i64);
            var r = max(0, min(most_, (f[0] * l + f[1] * cu + f[2] * cv + f[3]) >> 20));
            var g = max(0, min(most_, (f[4] * l + f[5] * cu + f[6] * cv + f[7]) >> 20));
            var b = max(0, min(most_, (f[8] * l + f[9] * cu + f[10] * cv + f[11]) >> 20));
            if !direct {
                let key = (r << 24) | (g << 12) | b;
                if key != last {
                    last = key;
                    var x0 = bright[r]; var y0 = bright[g]; var z0 = bright[b];
                    if hdr {
                        if tr == 18 {
                            let s = m_pow(luma[0] * x0 + luma[1] * y0 + luma[2] * z0, 0.2) * 1000.0 / 203.0;
                            x0 *= s; y0 *= s; z0 *= s;
                        }
                        let x1, y1, z1 = av_apply(to_wide, x0, y0, z0);
                        let s = av_dim(tone, max(x1, max(y1, z1)));
                        x0 *= s; y0 *= s; z0 *= s;
                    }
                    let x2, y2, z2 = av_apply(to_srgb, x0, y0, z0);
                    shown = [coded[av_step(x2)] as i64, coded[av_step(y2)] as i64, coded[av_step(z2)] as i64];
                }
                r = shown[0]; g = shown[1]; b = shown[2];
            }
            if !clear_ { out[to + 3] = 255; }
            else if look.pre {
                let a = out[to + 3] as i64;
                if a == 0 { r = 0; g = 0; b = 0; }
                else if a < 255 { r = min(255, (r * 255 + a / 2) / a); g = min(255, (g * 255 + a / 2) / a); b = min(255, (b * 255 + a / 2) / a); }
            }
            out[to] = r as! u8; out[to + 1] = g as! u8; out[to + 2] = b as! u8;
            to += step;
        }
    }
}
fn av_step(v: f64) -> i64 { return if v > 0.0 { (min(1.0, v) * 16384.0 + 0.5) as! i64 } else { 0 }; }
// Three times one row of samples and once the other.
fn av_row(planes: const u8[:], near: i64, far: i64, n: i64, deep: bool, out: i32[:]) {
    for x in n {
        let a = near + x; let b = far + x;
        out[x + 1] = (if deep { ((planes[a * 2] as i64) + (planes[a * 2 + 1] as i64) * 256) * 3 + (planes[b * 2] as i64) + (planes[b * 2 + 1] as i64) * 256 }
            else { (planes[a] as i64) * 3 + (planes[b] as i64) }) as! i32;
    }
    out[0] = out[1];
    out[n + 1] = out[n];
}

// --------------------------------------------------------- pictures that move
// The track with the pictures, or with their transparency.
fn av_track(es: const Es&, kind: i64) -> AvPart {
    let moov = av_find(es, av_file(es), AV_MOOV);
    for i in 16 {
        let t = av_find(es, moov, AV_TRAK, 0, i);
        if t.at < 0 { break; }
        let name = av_find(es, av_find(es, t, AV_MDIA), AV_HDLR);
        if name.at >= 0 && av_32(es, name.at + 8) == kind { return t; }
    }
    return AvPart {};
}
fn av_table(es: const Es&, trak: AvPart, name: i64) -> AvPart {
    return av_find(es, av_find(es, av_find(es, av_find(es, trak, AV_MDIA), AV_MINF), AV_STBL), name);
}
// The description of the pictures in a track.
fn av_entry(es: const Es&, trak: AvPart) -> AvPart { return av_find(es, av_table(es, trak, AV_STSD), AV_AV01, 8); }
fn av_entry_size(es: const Es&, trak: AvPart) -> i64, i64 {
    let e = av_entry(es, trak);
    return if e.at < 0 { 0 } else { av_16(es, e.at + 24) }, if e.at < 0 { 0 } else { av_16(es, e.at + 26) };
}
fn av_samples(es: const Es&, trak: AvPart) -> i64 {
    let t = av_table(es, trak, AV_STSZ);
    return if t.at < 0 { 0 } else { av_32(es, t.at + 8) };
}
// Where the nth sample of a track is.
fn av_sample(es: const Es&, trak: AvPart, nth: i64) -> AvPart {
    let sizes = av_table(es, trak, AV_STSZ); let runs = av_table(es, trak, AV_STSC);
    var chunks = av_table(es, trak, AV_STCO);
    let long = chunks.at < 0;
    if long { chunks = av_table(es, trak, AV_CO64); }
    if sizes.at < 0 || runs.at < 0 || chunks.at < 0 || nth >= av_32(es, sizes.at + 8) { return AvPart {}; }
    let same = av_32(es, sizes.at + 4);
    if same == 0 && sizes.at + 16 + nth * 4 > sizes.end { return AvPart {}; }
    let count = min(av_32(es, runs.at + 4), (runs.end - runs.at - 8) / 12);
    // The first sample of each run of chunks with as many samples.
    var before = 0;
    for i in count {
        let p = runs.at + 8 + i * 12;
        let from = av_32(es, p); let each = av_32(es, p + 4);
        let to = if i + 1 < count { av_32(es, p + 12) } else { av_32(es, chunks.at + 4) + 1 };
        if each == 0 || from == 0 || to < from { return AvPart {}; }
        if nth >= before + (to - from) * each { before += (to - from) * each; continue; }
        let chunk = from - 1 + (nth - before) / each;
        let start = chunks.at + 8 + chunk * (if long { 8 } else { 4 });
        if start + (if long { 8 } else { 4 }) > chunks.end { return AvPart {}; }
        var at = if long { av_wide(es, start) } else { av_32(es, start) };
        for j in (nth - before) % each { at += if same > 0 { same } else { av_32(es, sizes.at + 12 + (nth - 1 - j) * 4) }; }
        let len = if same > 0 { same } else { av_32(es, sizes.at + 12 + nth * 4) };
        if at < 0 || len == 0 || at > es.isrc.len || len > es.isrc.len - at { return AvPart {}; }
        return AvPart { at: at, end: at + len };
    }
    return AvPart {};
}
// When the nth sample shows, in milliseconds.
fn av_time(es: const Es&, trak: AvPart, nth: i64) -> i64 {
    let clock = av_find(es, av_find(es, trak, AV_MDIA), AV_MDHD); let runs = av_table(es, trak, AV_STTS);
    if clock.at < 0 || runs.at < 0 { return 0; }
    let scale = max(1, av_32(es, clock.at + (if av_8(es, clock.at) == 1 { 20 } else { 12 })));
    var left = nth; var ticks = 0;
    for i in min(av_32(es, runs.at + 4), (runs.end - runs.at - 8) / 8) {
        let n = min(left, av_32(es, runs.at + 8 + i * 8));
        ticks = min(1099511627776, ticks + n * min(av_32(es, runs.at + 12 + i * 8), 2147483647));
        left -= n;
        if left == 0 { break; }
    }
    return min(ticks * 1000 / scale, 1099511627776);
}
// The last sample up to the nth that needs none before it.
fn av_key(es: const Es&, trak: AvPart, nth: i64) -> i64 {
    let t = av_table(es, trak, AV_STSS);
    if t.at < 0 { return nth; }
    var key = 0;
    for i in min(av_32(es, t.at + 4), (t.end - t.at - 8) / 4) { let n = av_32(es, t.at + 8 + i * 4) - 1; if n <= nth && n > key { key = n; } }
    return key;
}
// How often it's all shown, 0 for without end.
fn av_shows(es: const Es&, trak: AvPart) -> i64 {
    let edits = av_find(es, av_find(es, trak, AV_EDTS), AV_ELST); let head = av_find(es, trak, AV_TKHD);
    if edits.at < 0 || head.at < 0 { return 0; }
    if (av_8(es, edits.at + 3) & 1) == 0 { return 1; }
    let long = av_8(es, edits.at) == 1; let wide = av_8(es, head.at) == 1;
    let one = if long { av_wide(es, edits.at + 8) } else { av_32(es, edits.at + 8) };
    let all = if wide { av_wide(es, head.at + 28) } else { av_32(es, head.at + 20) };
    if all < 0 || (!wide && all == 4294967295) || one <= 0 { return 0; }
    return max(1, (all + one - 1) / one);
}
// Decodes the nth sample of a track into es.itmp. `session` is the decoder that
// had the one before, if it's still there.
fn av_moment(es: Es&, trak: AvPart, nth: i64, session: i64&, look: AvLook&) -> i64 {
    let e = av_entry(es, trak);
    let config = av_find(es, e, AV_AV1C, 78);
    look.w, look.h = av_entry_size(es, trak);
    var data: u8[>..] = [];
    if nth == 0 { av_close(session); session = 0; }
    var at = if session == 0 { av_key(es, trak, nth) } else { nth };
    var again = false;
    loop {
        let s = av_sample(es, trak, at);
        data.clear();
        if s.at >= 0 { data.append(es.isrc[s.at..s.end]); }
        let held = session != 0 && at == nth;
        let got = av_planes(es, data[..], config, session, look);
        if got == 0 {
            // Others needed the decoder since: start again from a whole picture.
            let key = av_key(es, trak, nth);
            if !held || again || key == nth { return 0; }
            again = true;
            at = key;
            continue;
        }
        if at == nth { return got; }
        at += 1;
    }
}
// Shows the next picture of a file with many. False at the end.
fn avif_step(es: Es&, reel: Reel&) -> bool {
    let trak = av_track(es, AV_PICT);
    if trak.at < 0 || reel.at >= av_samples(es, trak) { return false; }
    let m = es.imgs[reel.now];
    let e = av_entry(es, trak);
    var look = AvLook {};
    for i in 2 { av_colours(es, av_find(es, e, AV_COLR, 78, i), look); }
    let light = av_find(es, e, AV_CLLI, 78);
    if light.at >= 0 && av_16(es, light.at) > 0 { look.peak = av_16(es, light.at); }
    if reel.shows < 0 { reel.shows = av_shows(es, trak); }
    let veil = av_track(es, AV_AUXV);
    let out_at = m.at;
    var other = AvLook {};
    var clear_ = false;
    if veil.at >= 0 && reel.at < av_samples(es, veil) {
        let n = av_moment(es, veil, reel.at, reel.y, other);
        let w, h = av_entry_size(es, trak);
        if n == 0 || w != m.w || h != m.h { return false; }
        look.w = w; look.h = h;
        av_veil(other, es.itmp[..n], look, es.ipix[out_at..out_at + w * h * 4]);
        clear_ = true;
        look.pre = av_find(es, av_find(es, trak, AV_TREF), AV_PREM).at >= 0;
    }
    let n = av_moment(es, trak, reel.at, reel.x, look);
    if n == 0 || look.w != m.w || look.h != m.h { return false; }
    av_paint(look, es.itmp[..n], es.ipix[out_at..out_at + look.w * look.h * 4], clear_);
    reel.wait = av_time(es, trak, reel.at + 1) - av_time(es, trak, reel.at);
    reel.at += 1;
    return true;
}
