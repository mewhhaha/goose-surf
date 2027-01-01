// Images: PNG, GIF and JPEG decoding into RGBA pixels, drawing them, and the
// JPEG and WebP encoders.
import binary;
import es_core;
import es_math;
import ks_webp;
import ks_avif;
import ks_inflate;

// Grow `a` to n bytes. Copying blocks of zeros is much faster than resize,
// which stores one byte at a time.
fn zeros_to(a: u8[>..]&, n: i64) {
    let none: u8[4096] = [0; 4096];
    while a.len < n { a.append(none[..min(4096, n - a.len)]); }
}
// Room for a w x h image; image number `reuse` if it has the space.
fn img_new(es: Es&, w: i64, h: i64, reuse: i64) -> i64 {
    es.paint_serial += 1;
    assert(w >= 0 && h >= 0 && w <= 0x7fffffff && h <= 0x7fffffff);
    let need = w * h * 4;
    if reuse >= 0 && reuse < es.imgs.len && es.imgs[reuse].room >= need {
        es.imgs[reuse].serial = es.paint_serial;
        es.imgs[reuse].dirty_end = 0;
        es.imgs[reuse].orientation = 1;
        es.imgs[reuse].raw = -1;
        es.imgs[reuse].now = -1;
        es.imgs[reuse].file = JpegFile {};
        es.imgs[reuse].w = w;
        es.imgs[reuse].h = h;
        let at = es.imgs[reuse].at;
        let none: u8[4096] = [0; 4096];
        var i: i64 = 0;
        while i < need { let n = min(4096, need - i); es.ipix[at + i..at + i + n].copy_from(none[..n]); i += n; }
        return reuse;
    }
    let at = es.ipix.len;
    zeros_to(es.ipix, at + need);
    var id = es.imgs.len;
    let m = Img { w: w, h: h, at: at, room: need, serial: es.paint_serial };
    if es.img_free.len > 0 {
        id = es.img_free[es.img_free.len - 1];
        es.img_free.pop();
        es.imgs[id] = m;
    } else { es.imgs.push(m); }
    es.img_order.push(id);
    return id;
}
fn put_px(es: Es&, at: i64, r: i64, g: i64, b: i64, a: i64) {
    es.ipix[at] = r as! u8; es.ipix[at + 1] = g as! u8; es.ipix[at + 2] = b as! u8; es.ipix[at + 3] = a as! u8;
}
// The TIFF directory in a JPEG APP1 or PNG eXIf chunk. Only the
// primary image's inline SHORT orientation is relevant here.
fn exif_orientation(es: const Es&, base: i64, end: i64) -> i64 {
    if base + 8 > end { return 1; }
    let le = src_is(es, base, "II");
    if !le && !src_is(es, base, "MM") { return 1; }
    if (if le { le16(es, base + 2) } else { be16(es, base + 2) }) != 42 { return 1; }
    let offset = if le { le16(es, base + 4) + le16(es, base + 6) * 65536 } else { be32(es, base + 4) };
    let dir = base + offset;
    if offset < 8 || dir + 2 > end { return 1; }
    let count = if le { le16(es, dir) } else { be16(es, dir) };
    for i in min(count, (end - dir - 2) / 12) {
        let p = dir + 2 + i * 12;
        if le {
            if le16(es, p) != 274 || le16(es, p + 2) != 3 || be32(es, p + 4) != 0x01000000 { continue; }
        } else if be16(es, p) != 274 || be16(es, p + 2) != 3 || be32(es, p + 4) != 1 { continue; }
        let o = if le { le16(es, p + 8) } else { be16(es, p + 8) };
        if o >= 1 && o <= 8 { return o; }
    }
    return 1;
}
// Older PNG writers stored an EXIF application segment as a hex-encoded
// raw profile in compressed text. Bound this optional work separately
// from image decoding, and never infer orientation from arbitrary text.
fn png_profile_orientation(es: Es&, start: i64, end: i64) -> i64 {
    let z = start + 23; // keyword, NUL, compression method
    if end - z < 6 || end - z > 140000 || be16(es, z - 2) != 0 || (es.isrc[z] & 15) != 8 ||
       es.isrc[z] > 120 || be16(es, z) % 31 != 0 || (es.isrc[z + 1] & 32) != 0 { return 1; }
    es.idat.clear();
    if inflate_until(es, z + 2, end - 4, 140000) != end - 4 || adler32(es.idat[..]) != be32(es, end - 4) { return 1; }
    let n = es.idat.len;
    var i: i64 = 0;
    while i < n && is_space_unit(es.idat[i] as i64) { i += 1; }
    if i + 4 >= n || es.idat[i] != 'e' || es.idat[i+1] != 'x' || es.idat[i+2] != 'i' || es.idat[i+3] != 'f' { return 1; }
    i += 4;
    while i < n && is_space_unit(es.idat[i] as i64) { i += 1; }
    var count: i64 = 0;
    while i < n && is_digit_unit(es.idat[i] as i64) {
        count = count * 10 + (es.idat[i] as i64) - '0';
        if count > 65535 { return 1; }
        i += 1;
    }
    if count < 14 || i >= n || !is_space_unit(es.idat[i] as i64) { return 1; }
    let mark = es.isrc.len;
    var high: i64 = -1;
    for j in i..n {
        let c = es.idat[j] as i64;
        if is_space_unit(c) { continue; }
        let digit = hexv(c);
        if digit < 0 { es.isrc.resize(mark); return 1; }
        if high < 0 { high = digit; }
        else { es.isrc.push((high * 16 + digit) as! u8); high = -1; }
    }
    var o: i64 = 1;
    if high < 0 && es.isrc.len == mark + count && src_is(es, mark, "Exif") && be16(es, mark + 4) == 0 {
        o = exif_orientation(es, mark + 6, es.isrc.len);
    }
    es.isrc.resize(mark);
    return o;
}
fn oriented_pixel(o: i64, x: i64, y: i64, w: i64, h: i64) -> i64 {
    if o == 1 { return y * w + x; }
    let u = if o == 2 || o == 3 || o == 7 || o == 8 { w - 1 - x } else { x };
    let v = if o == 3 || o == 4 || o == 6 || o == 7 { h - 1 - y } else { y };
    return if o >= 5 { u * h + v } else { v * w + u };
}
// What an animated picture shows now.
fn shown_image(es: const Es&, id: i64) -> i64 { let now = es.imgs[id].now; return if now >= 0 { now } else { id }; }
// Only allocate a second raster when a style requests unrotated pixels.
// Both descriptors follow the decoded image owner's GC lifetime.
fn raw_image(es: Es&, id: i64) -> i64 {
    let m = es.imgs[id];
    let o = m.orientation;
    if o == 1 { return id; }
    if m.raw >= 0 { return m.raw; }
    let w = if o >= 5 { m.h } else { m.w };
    let h = if o >= 5 { m.w } else { m.h };
    let raw = img_new(es, w, h, -1);
    es.imgs[raw].owner = m.owner;
    es.imgs[id].raw = raw;
    let at = es.imgs[raw].at;
    for y in h { for x in w {
        let src = m.at + oriented_pixel(o, x, y, w, h) * 4;
        let dst = at + (y * w + x) * 4;
        for i in 4 { es.ipix[dst + i] = es.ipix[src + i]; }
    } }
    return raw;
}
struct PngLook { depth: i64 = 8, kind: i64 = 0, lace: i64 = 0, ch: i64 = 1, tr: i64 = -1, tg: i64 = -1, tb: i64 = -1, wide: bool = false }
// How a PNG's pixels are stored. Its palette goes to es.ipal.
fn png_look(es: Es&, depth: i64, kind: i64, lace: i64, pal: i64, pal_n: i64, trans: i64, trans_n: i64) -> PngLook, bool {
    if depth != 1 && depth != 2 && depth != 4 && depth != 8 && depth != 16 { return PngLook {}, false; }
    var ch: i64 = 1;
    if kind == 2 { ch = 3; } else if kind == 4 { ch = 2; } else if kind == 6 { ch = 4; } else if kind != 0 && kind != 3 { return PngLook {}, false; }
    // transparent colour, read before the source gives way to the data
    var tr: i64 = -1; var tg: i64 = -1; var tb: i64 = -1;
    if trans >= 0 && kind == 0 && trans_n >= 2 { tr = be16(es, trans); }
    if trans >= 0 && kind == 2 && trans_n >= 6 { tr = be16(es, trans); tg = be16(es, trans + 2); tb = be16(es, trans + 4); }
    es.ipal.clear();
    if kind == 3 {
        for i in 256 {
            var c: i64 = 255;
            if i < pal_n { c = (es.isrc[pal + i * 3] as i64) * 16777216 + (es.isrc[pal + i * 3 + 1] as i64) * 65536 + (es.isrc[pal + i * 3 + 2] as i64) * 256 + 255; }
            if trans >= 0 && i < trans_n { c = c - 255 + (es.isrc[trans + i] as i64); }
            es.ipal.push(c);
        }
    }
    return PngLook { depth: depth, kind: kind, lace: lace, ch: ch, tr: tr, tg: tg, tb: tb }, true;
}
// The last colour that was taken from Display P3 to sRGB.
struct Wide { on: bool, key: i64 = -1, r: i64 = 0, g: i64 = 0, b: i64 = 0 }
fn wide_linear(v: i64) -> f64 { let c = (v as f64) / 255.0; return if c <= 0.04045 { c / 12.92 } else { m_pow((c + 0.055) / 1.055, 2.4) }; }
fn wide_coded(v: f64) -> i64 { let c = max(0.0, min(1.0, v)); return ((if c <= 0.0031308 { c * 12.92 } else { 1.055 * m_pow(c, 1.0 / 2.4) - 0.055 }) * 255.0 + 0.5) as! i64; }
fn png_put(es: Es&, wide: Wide&, at: i64, r_: i64, g_: i64, b_: i64, a: i64, over: bool) {
    var r = r_; var g = g_; var b = b_;
    if wide.on {
        let key = r * 65536 + g * 256 + b;
        if key != wide.key {
            let x = wide_linear(r); let y = wide_linear(g); let z = wide_linear(b);
            wide.key = key;
            wide.r = wide_coded(1.2249401 * x - 0.2249404 * y); wide.g = wide_coded(1.0420571 * y - 0.0420569 * x);
            wide.b = wide_coded(1.0982735 * z - 0.0196376 * x - 0.0786361 * y);
        }
        r = wide.r; g = wide.g; b = wide.b;
    }
    if !over || a == 255 { put_px(es, at, r, g, b, a); return; }
    if a == 0 { return; }
    let below = (es.ipix[at + 3] as i64) * (255 - a);
    let all = a * 255 + below;
    put_px(es, at, (r * a * 255 + (es.ipix[at] as i64) * below + all / 2) / all, (g * a * 255 + (es.ipix[at + 1] as i64) * below + all / 2) / all,
        (b * a * 255 + (es.ipix[at + 2] as i64) * below + all / 2) / all, (all + 127) / 255);
}
// Undo filter f on the row of `stride` bytes at es.idat[cur], given the
// finished row above it at `prev` (-1: none, its bytes count as 0). An
// unknown filter leaves the row alone. A row holds at least bpp bytes.
fn png_unfilter(es: Es&, f: i64, cur: i64, prev: i64, stride: i64, bpp: i64) {
    let line = es.idat[cur..cur + stride];
    if f == 1 {
        for i in bpp..stride { line[i] = ((line[i] as i64) + (line[i - bpp] as i64)) as! u8; }
        return;
    }
    if prev < 0 {
        // without a row above, up adds nothing and Paeth always picks the left byte
        if f == 3 { for i in bpp..stride { line[i] = ((line[i] as i64) + (line[i - bpp] as i64) / 2) as! u8; } }
        else if f == 4 { for i in bpp..stride { line[i] = ((line[i] as i64) + (line[i - bpp] as i64)) as! u8; } }
        return;
    }
    let up = es.idat[prev..prev + stride];
    if f == 2 {
        for i in stride { line[i] = ((line[i] as i64) + (up[i] as i64)) as! u8; }
    } else if f == 3 {
        for i in bpp { line[i] = ((line[i] as i64) + (up[i] as i64) / 2) as! u8; }
        for i in bpp..stride { line[i] = ((line[i] as i64) + ((line[i - bpp] as i64) + (up[i] as i64)) / 2) as! u8; }
    } else if f == 4 {
        // with nothing to the left, Paeth always picks the byte above
        for i in bpp { line[i] = ((line[i] as i64) + (up[i] as i64)) as! u8; }
        for i in bpp..stride {
            // paeth() with its choices made by masks: which byte wins is
            // close to random in photos, and a wrong guess costs more than the sums
            let a = line[i - bpp] as i64; let b = up[i] as i64; let c = up[i - bpp] as i64;
            let da = b - c; let db = a - c; let dc = da + db;
            let pa = (da ^ (da >> 63)) - (da >> 63);
            let pb = (db ^ (db >> 63)) - (db >> 63);
            let pc = (dc ^ (dc >> 63)) - (dc >> 63);
            let not_a = ((pb - pa) | (pc - pa)) >> 63; // -1 when b or c is nearer than a
            let not_b = (pc - pb) >> 63;               // -1 when c is nearer than b
            let near = b ^ ((b ^ c) & not_b);
            line[i] = ((line[i] as i64) + (a ^ ((a ^ near) & not_a))) as! u8;
        }
    }
}
// Store a finished row of w 8-bit gray, RGB, gray+alpha or RGBA pixels at
// es.ipix[to]: what put_px writes for each, without its per-pixel choices.
fn png_store_row(es: Es&, kind: i64, cur: i64, to: i64, w: i64) {
    let dst = es.ipix[to..to + w * 4];
    if kind == 6 { dst.copy_from(es.idat[cur..cur + w * 4]); }
    else if kind == 2 {
        let src = es.idat[cur..cur + w * 3];
        for x in w {
            let d = x * 4; let q = x * 3;
            dst[d] = src[q]; dst[d + 1] = src[q + 1]; dst[d + 2] = src[q + 2]; dst[d + 3] = 255;
        }
    } else if kind == 4 {
        let src = es.idat[cur..cur + w * 2];
        for x in w {
            let d = x * 4; let v = src[x * 2];
            dst[d] = v; dst[d + 1] = v; dst[d + 2] = v; dst[d + 3] = src[x * 2 + 1];
        }
    } else {
        let src = es.idat[cur..cur + w];
        for x in w {
            let d = x * 4; let v = src[x];
            dst[d] = v; dst[d + 1] = v; dst[d + 2] = v; dst[d + 3] = 255;
        }
    }
}
// Writes the pixels whose compressed data is in es.isrc into a picture of cw x ch, at fx, fy.
fn png_pixels(es: Es&, look: PngLook&, w: i64, h: i64, out_: i64, orientation: i64, cw: i64, ch_: i64, fx: i64, fy: i64, over: bool) {
    let depth = look.depth; let kind = look.kind; let lace = look.lace; let ch = look.ch;
    // Colour bits that a shallow picture can't have don't count.
    let bits = (1 << depth) - 1;
    let tr = if look.tr < 0 { -1 } else { look.tr & bits };
    let tg = if look.tg < 0 { -1 } else { look.tg & bits };
    let tb = if look.tb < 0 { -1 } else { look.tb & bits };
    var wide = Wide { on: look.wide };
    let _whole = inflate(es, 2, es.isrc.len);
    let px_bits = ch * depth;
    let bpp = max(1, px_bits / 8);
    var row: i64 = 0; // start of the next filtered row in es.idat
    let sx: i64[7] = [0, 4, 0, 2, 0, 1, 0]; let sy: i64[7] = [0, 0, 4, 0, 2, 0, 1];
    let dx: i64[7] = [8, 8, 4, 4, 2, 2, 1]; let dy: i64[7] = [8, 8, 8, 4, 4, 2, 2];
    var passes: i64 = 1;
    if lace == 1 { passes = 7; }
    // rows whose bytes are the pixels' own, in order: no palette, colour key,
    // interlacing, turning, wide colours or blending
    let direct = lace != 1 && depth == 8 && kind != 3 && tr < 0 && orientation == 1 && !wide.on && !over;
    for p in passes {
        var x0: i64 = 0; var y0: i64 = 0; var xs: i64 = 1; var ys: i64 = 1;
        if lace == 1 { x0 = sx[p]; y0 = sy[p]; xs = dx[p]; ys = dy[p]; }
        let pw = (w - x0 + xs - 1) / xs;
        let ph = (h - y0 + ys - 1) / ys;
        if pw < 1 || ph < 1 { continue; }
        let stride = (pw * px_bits + 7) / 8;
        var prev: i64 = -1;
        for y in ph {
            if row + 1 + stride > es.idat.len { return; }
            let f = es.idat[row] as i64;
            let cur = row + 1;
            png_unfilter(es, f, cur, prev, stride, bpp);
            if direct {
                png_store_row(es, kind, cur, out_ + ((fy + y) * cw + fx) * 4, w);
                prev = cur;
                row = cur + stride;
                continue;
            }
            for x in pw {
                let to = out_ + oriented_pixel(orientation, fx + x0 + x * xs, fy + y0 + y * ys, cw, ch_) * 4;
                if depth < 8 {
                    let bit = x * depth;
                    let v = ((es.idat[cur + bit / 8] as i64) >> (8 - depth - bit % 8)) & ((1 << depth) - 1);
                    if kind == 3 { let c = es.ipal[v]; png_put(es, wide, to, (c >> 24) & 255, (c >> 16) & 255, (c >> 8) & 255, c & 255, over); }
                    else { let g = v * 255 / ((1 << depth) - 1); var al: i64 = 255; if v == tr { al = 0; } png_put(es, wide, to, g, g, g, al, over); }
                    continue;
                }
                let q = cur + x * px_bits / 8;
                let step = depth / 8;
                let v0 = es.idat[q] as i64;
                if kind == 3 { let c = es.ipal[v0]; png_put(es, wide, to, (c >> 24) & 255, (c >> 16) & 255, (c >> 8) & 255, c & 255, over); }
                else if kind == 0 { var al: i64 = 255; if tr >= 0 && (if step == 1 { v0 } else { v0 * 256 + (es.idat[q + 1] as i64) }) == tr { al = 0; } png_put(es, wide, to, v0, v0, v0, al, over); }
                else if kind == 4 { let al = es.idat[q + step] as i64; png_put(es, wide, to, v0, v0, v0, al, over); }
                else {
                    let g = es.idat[q + step] as i64; let b = es.idat[q + 2 * step] as i64;
                    var al: i64 = 255;
                    if kind == 6 { al = es.idat[q + 3 * step] as i64; }
                    else if step == 1 && v0 == tr && g == tg && b == tb { al = 0; }
                    else if step == 2 && tr >= 0 && be16_of(es, q) == tr && be16_of(es, q + 2) == tg && be16_of(es, q + 4) == tb { al = 0; }
                    png_put(es, wide, to, v0, g, b, al, over);
                }
            }
            prev = cur;
            row = cur + stride;
        }
    }
}
fn be16_of(es: const Es&, at: i64) -> i64 { return (es.idat[at] as i64) * 256 + (es.idat[at + 1] as i64); }

fn png_decode(es: Es&, reuse: i64, orient: bool = false) -> i64 {
    var orientation: i64 = 1;
    es.img_moves = false;
    var saw_exif = false;
    var saw_data = false;
    let n = es.isrc.len;
    var at: i64 = 8;
    var w: i64 = 0; var h: i64 = 0; var depth: i64 = 8; var kind: i64 = 0; var lace: i64 = 0;
    var pal: i64 = -1; var pal_n: i64 = 0; var trans: i64 = -1; var trans_n: i64 = 0;
    var p3 = false;
    es.itmp.clear();
    while at + 12 <= n {
        let len = be32(es, at);
        let body = at + 8;
        if len < 0 { break; }
        if body + len > n {
            // Show what there is of a file that ends too early.
            if src_is(es, at + 4, "IDAT") { es.itmp.append(es.isrc[body..n]); }
            break;
        }
        if src_is(es, at + 4, "IHDR") && len >= 13 { w = be32(es, body); h = be32(es, body + 4); depth = es.isrc[body + 8] as i64; kind = es.isrc[body + 9] as i64; lace = es.isrc[body + 12] as i64; }
        else if orient && !saw_data && src_is(es, at + 4, "eXIf") {
            orientation = exif_orientation(es, body, body + len);
            saw_exif = true;
        }
        else if orient && !saw_exif && !saw_data && src_is(es, at + 4, "zTXt") && len >= 23 && src_is(es, body, "Raw profile type exif") {
            orientation = png_profile_orientation(es, body, body + len);
            saw_exif = true;
        }
        else if src_is(es, at + 4, "PLTE") { pal = body; pal_n = len / 3; }
        else if src_is(es, at + 4, "tRNS") { trans = body; trans_n = len; }
        else if src_is(es, at + 4, "cICP") && len >= 4 { p3 = es.isrc[body] == 12 && es.isrc[body + 1] == 13 && es.isrc[body + 2] == 0; }
        else if src_is(es, at + 4, "acTL") && !saw_data && len >= 8 { es.img_moves = true; }
        else if src_is(es, at + 4, "IDAT") { saw_data = true; es.itmp.append(es.isrc[body..body + len]); }
        else if src_is(es, at + 4, "IEND") { break; }
        at = body + len + 4;
    }
    // Not w * h: the product of two 32-bit numbers can wrap to a small one.
    if w < 1 || h < 1 || w > 100000000 / h || es.itmp.len < 6 { return -1; }
    var look, known = png_look(es, depth, kind, lace, pal, pal_n, trans, trans_n);
    if !known { return -1; }
    look.wide = p3;
    es.isrc.clear();
    es.isrc.append(es.itmp[..]);
    es.idat.clear();
    let id = if orientation >= 5 { img_new(es, h, w, reuse) } else { img_new(es, w, h, reuse) };
    es.imgs[id].orientation = orientation;
    png_pixels(es, look, w, h, es.imgs[id].at, orientation, w, h, 0, 0, false);
    return id;
}

// Reads the next frame of an animated PNG into its picture. False at the end.
fn png_step(es: Es&, reel: Reel&) -> bool {
    let n = es.isrc.len;
    var at: i64 = 8;
    var w: i64 = 0; var h: i64 = 0; var depth: i64 = 8; var kind: i64 = 0; var lace: i64 = 0;
    var pal: i64 = -1; var pal_n: i64 = 0; var trans: i64 = -1; var trans_n: i64 = 0;
    var p3 = false;
    if reel.at < 8 { reel.at = 8; }
    while at + 12 <= n {
        let len = be32(es, at); let body = at + 8;
        if len < 0 || body + len > n || src_is(es, at + 4, "IDAT") { break; }
        if src_is(es, at + 4, "IHDR") && len >= 13 { w = be32(es, body); h = be32(es, body + 4); depth = es.isrc[body + 8] as i64; kind = es.isrc[body + 9] as i64; lace = es.isrc[body + 12] as i64; }
        else if src_is(es, at + 4, "PLTE") { pal = body; pal_n = len / 3; }
        else if src_is(es, at + 4, "tRNS") { trans = body; trans_n = len; }
        else if src_is(es, at + 4, "cICP") && len >= 4 { p3 = es.isrc[body] == 12 && es.isrc[body + 1] == 13 && es.isrc[body + 2] == 0; }
        else if src_is(es, at + 4, "acTL") && len >= 8 && reel.shows < 0 { reel.shows = be32(es, body + 4); }
        at = body + len + 4;
    }
    if w != es.imgs[reel.now].w || h != es.imgs[reel.now].h { return false; }
    var look, known = png_look(es, depth, kind, lace, pal, pal_n, trans, trans_n);
    if !known { return false; }
    look.wide = p3;
    es.itmp.clear();
    var found = false;
    at = reel.at;
    while at + 12 <= n {
        let len = be32(es, at); let body = at + 8;
        if len < 0 || body + len > n { break; }
        if src_is(es, at + 4, "fcTL") && len >= 26 {
            if found && es.itmp.len > 0 { break; }
            reel_drop(es, reel);
            reel.w = be32(es, body + 4); reel.h = be32(es, body + 8); reel.x = be32(es, body + 12); reel.y = be32(es, body + 16);
            var under = be16(es, body + 22);
            if under == 0 { under = 100; }
            reel.wait = be16(es, body + 20) * 1000 / under;
            let drop = es.isrc[body + 24] as i64;
            reel.drop = if drop == 1 { 2 } else if drop == 2 { if reel.frame == 0 { 2 } else { 3 } } else { 0 };
            reel.clear = es.isrc[body + 25] as i64;
            found = reel.w > 0 && reel.h > 0 && reel.x >= 0 && reel.y >= 0 && reel.x + reel.w <= w && reel.y + reel.h <= h;
            if !found { return false; }
        }
        else if src_is(es, at + 4, "IDAT") { if found { es.itmp.append(es.isrc[body..body + len]); } }
        else if src_is(es, at + 4, "fdAT") && len >= 4 { if found { es.itmp.append(es.isrc[body + 4..body + len]); } }
        else if src_is(es, at + 4, "IEND") { break; }
        at = body + len + 4;
    }
    reel.at = at;
    if !found || es.itmp.len < 6 { return false; }
    reel_keep(es, reel);
    var file: u8[>..] = [];
    file.append(es.isrc[..]);
    es.isrc.clear(); es.isrc.append(es.itmp[..]);
    es.idat.clear();
    png_pixels(es, look, reel.w, reel.h, es.imgs[reel.now].at, 1, w, h, reel.x, reel.y, reel.clear == 1);
    es.isrc.clear(); es.isrc.append(file[..]);
    return true;
}
// Keeps what a frame covers, when it is to come back after it.
fn reel_keep(es: Es&, reel: Reel&) {
    if reel.drop != 3 { return; }
    let m = es.imgs[reel.now];
    if reel.saved < 0 { reel.saved = img_new(es, m.w, m.h, -1); es.imgs[reel.saved].owner = m.owner; }
    let from = es.imgs[reel.now].at; let to = es.imgs[reel.saved].at;
    for i in m.w * m.h * 4 { es.ipix[to + i] = es.ipix[from + i]; }
}
// Takes the last frame away, as it asked for.
fn reel_drop(es: Es&, reel: Reel&) {
    let m = es.imgs[reel.now];
    if reel.drop == 2 {
        for y in max(0, min(reel.h, m.h - reel.y)) { for x in max(0, min(reel.w, m.w - reel.x)) { put_px(es, m.at + ((reel.y + y) * m.w + reel.x + x) * 4, 0, 0, 0, 0); } }
    } else if reel.drop == 3 && reel.saved >= 0 {
        let from = es.imgs[reel.saved].at;
        for i in m.w * m.h * 4 { es.ipix[m.at + i] = es.ipix[from + i]; }
    }
}
// Brings an animated picture to a time since its start. Gives the time of its next frame, or -1 when it stays. Its file is in es.isrc.
fn reel_run(es: Es&, reel: Reel&, time: i64) -> i64 {
    let png = src_is(es, 1, "PNG\r\n"); let avif = src_is(es, 4, "ftyp");
    loop {
        if reel.frame > 0 {
            if reel.wait < 0 { return -1; }
            if reel.since + reel.wait > time { return reel.since + reel.wait; }
            reel.since += reel.wait;
        }
        let more = if png { png_step(es, reel) } else if avif { avif_step(es, reel) } else { gif_step(es, reel) };
        if more {
            // Frames that say they are shorter than this aren't meant to be.
            if reel.wait <= 10 { reel.wait = 100; }
            reel.frame += 1;
            continue;
        }
        if reel.frame <= 1 { reel.wait = -1; if reel.frame == 0 { reel.frame = 1; } return -1; }
        // The last frame stays when it has been shown often enough.
        reel.round += 1;
        if reel.shows > 0 && reel.round >= reel.shows { reel.wait = -1; return -1; }
        let all = reel.since - reel.start;
        if all > 0 && time > reel.since + all {
            var skip = (time - reel.since) / all;
            if reel.shows > 0 { skip = min(skip, reel.shows - reel.round - 1); }
            reel.since += skip * all; reel.round += skip;
        }
        reel.start = reel.since;
        reel_clear(es, reel);
    }
}
fn reel_clear(es: Es&, reel: Reel&) {
    let m = es.imgs[reel.now];
    for i in m.w * m.h * 4 { es.ipix[m.at + i] = 0; }
    reel.at = 0; reel.drop = 0; reel.frame = 0; reel.clear = -1;
}

// --------------------------------------------------------------------- GIF
fn gif_decode(es: Es&, reuse: i64, target: i64) -> i64 {
    es.img_moves = false;
    if es.isrc.len < 14 { return -1; }
    let w = le16(es, 6); let h = le16(es, 8);
    if w < 1 || h < 1 || w * h > 100000000 { return -1; }
    let id = img_new(es, w, h, reuse);
    var reel = Reel { now: id, at: 0, shows: -1 };
    for i in target + 1 {
        if !gif_step(es, reel) { return if target == 0 { id } else { -1 }; }
        reel.frame += 1;
    }
    // Something follows the first frame other than the end.
    es.img_moves = reel.at + 10 < es.isrc.len && es.isrc[reel.at] != 0x3B;
    return id;
}
// Reads the next frame of a GIF into its picture. False at the end.
fn gif_step(es: Es&, reel: Reel&) -> bool {
    let n = es.isrc.len;
    let w = es.imgs[reel.now].w; let h = es.imgs[reel.now].h;
    if n < 14 || le16(es, 6) != w || le16(es, 8) != h { return false; }
    let flags = es.isrc[10] as i64;
    var pal: i64 = -1; var pal_n: i64 = 0;
    if (flags & 128) != 0 { pal = 13; pal_n = 2 << (flags & 7); }
    if reel.at == 0 {
        reel.at = 13 + 3 * pal_n;
        if reel.shows < 0 { reel.shows = 1; }
    }
    var at = reel.at;
    var clear_ix: i64 = -1; var drop: i64 = 0; var wait: i64 = 0;
    while at < n {
        let k = es.isrc[at] as i64;
        if k == 0x21 && at + 2 < n {
            if es.isrc[at + 1] == 0xF9 && at + 7 < n {
                let mode = es.isrc[at + 3] as i64;
                drop = (mode >> 2) & 7;
                clear_ix = if (mode & 1) != 0 { es.isrc[at + 6] as i64 } else { -1 };
                wait = le16(es, at + 4) * 10;
            }
            else if es.isrc[at + 1] == 0xFF && at + 18 < n && (src_is(es, at + 3, "NETSCAPE2.0") || src_is(es, at + 3, "ANIMEXTS1.0")) && es.isrc[at + 14] == 3 && es.isrc[at + 15] == 1 {
                let more = le16(es, at + 16);
                reel.shows = if more == 0 { 0 } else { more + 1 };
            }
            at += 2;
            while at < n && es.isrc[at] != 0 { at += (es.isrc[at] as i64) + 1; }
            at += 1;
            continue;
        }
        if k != 0x2C || at + 10 >= n { return false; }
        let fx = le16(es, at + 1); let fy = le16(es, at + 3); let fw = le16(es, at + 5); let fh = le16(es, at + 7);
        let ff = es.isrc[at + 9] as i64;
        at += 10;
        if (ff & 128) != 0 { pal = at; pal_n = 2 << (ff & 7); at += 3 * pal_n; }
        if at >= n { return false; }
        let min_code = es.isrc[at] as i64;
        at += 1;
        es.itmp.clear();
        while at < n && es.isrc[at] != 0 {
            let l = es.isrc[at] as i64;
            for i in l { if at + 1 + i < n { es.itmp.push(es.isrc[at + 1 + i]); } }
            at += l + 1;
        }
        if min_code > 11 { return false; }
        // the dictionary: each code's prefix and last byte
        let clear_code = 1 << min_code;
        es.lz_pre.clear(); es.lz_byte.clear();
        for i in 4097 { es.lz_pre.push(-1); es.lz_byte.push(0); }
        for i in clear_code { es.lz_byte[i] = i; }
        var size = min_code + 1;
        var next = clear_code + 2;
        var old: i64 = -1; var first: i64 = 0;
        var acc: i64 = 0; var bits: i64 = 0; var pos: i64 = 0;
        es.idat.clear();
        loop {
            while bits < size && pos < es.itmp.len { acc = acc | ((es.itmp[pos] as i64) << bits); pos += 1; bits += 8; }
            if bits < size || es.idat.len >= fw * fh { break; }
            let code = acc & ((1 << size) - 1);
            acc = acc >> size;
            bits -= size;
            if code == clear_code { size = min_code + 1; next = clear_code + 2; old = -1; continue; }
            if code == clear_code + 1 { break; }
            var c = code;
            if old < 0 { if code >= clear_code { break; } es.idat.push(code as! u8); first = code; old = code; continue; }
            if code > next { break; }
            es.lz_stack.clear();
            if code == next { es.lz_stack.push(first); c = old; }
            while c >= clear_code { es.lz_stack.push(es.lz_byte[c]); c = es.lz_pre[c]; if c < 0 { break; } }
            first = max(c, 0);
            es.idat.push(first as! u8);
            var i = es.lz_stack.len - 1;
            while i >= 0 { es.idat.push(es.lz_stack[i] as! u8); i -= 1; }
            if next < 4096 {
                es.lz_pre[next] = old;
                es.lz_byte[next] = first;
                next += 1;
                if next == (1 << size) && size < 12 { size += 1; }
            }
            old = code;
        }
        reel_drop(es, reel);
        reel.at = at + 1; reel.wait = wait; reel.drop = drop; reel.clear = clear_ix;
        reel.x = fx; reel.y = fy; reel.w = fw; reel.h = fh;
        reel_keep(es, reel);
        let out_ = es.imgs[reel.now].at;
        var i: i64 = 0;
        let starts: i64[4] = [0, 4, 2, 1]; let steps: i64[4] = [8, 8, 4, 2];
        var passes: i64 = 1;
        if (ff & 64) != 0 { passes = 4; }
        for p in passes {
            var y: i64 = 0; var step: i64 = 1;
            if passes == 4 { y = starts[p]; step = steps[p]; }
            while y < fh {
                for x in fw {
                    if i >= es.idat.len { break; }
                    let v = es.idat[i] as i64;
                    i += 1;
                    if v == reel.clear || fx + x >= w || fy + y >= h || v >= pal_n { continue; }
                    put_px(es, out_ + ((fy + y) * w + fx + x) * 4, es.isrc[pal + v * 3] as i64, es.isrc[pal + v * 3 + 1] as i64, es.isrc[pal + v * 3 + 2] as i64, 255);
                }
                y += step;
            }
        }
        return true;
    }
    return false;
}

// -------------------------------------------------------------------- JPEG
struct JComp { id: i64 = 0, h: i64 = 1, v: i64 = 1, q: i64 = 0, bw: i64 = 0, bh: i64 = 0, at: i64 = 0, dc: i64 = 0, td: i64 = 0, ta: i64 = 0 }
const ZIGZAG: i64[64] = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
// The next n bits of a scan are the low ones of acc. At a marker and at the
// end of the file zeros follow, `zeros` of them so far, so the scan has run
// out of data once fewer than `zeros` bits are left.
struct JBits { pos: i64, end: i64, acc: i64 = 0, n: i64 = 0, zeros: i64 = 0, bad: bool = false }
// At least 32 bits: enough for a code and the number behind it.
inline fn jneed(src: const u8[:], b: JBits&) { if b.n < 32 { jfill(src, b); } }
fn jfill(src: const u8[:], b: JBits&) {
    if b.pos + 4 <= b.end {
        let x = binary::u32be(src, b.pos) as i64;
        // no byte is 0xFF
        if (((x ^ 0xFFFFFFFF) - 0x01010101) & x & 0x80808080) == 0 { b.acc = (b.acc << 32) | x; b.n += 32; b.pos += 4; return; }
    }
    while b.n < 48 {
        var v: i64 = 0;
        if b.pos < b.end && src[b.pos] != 0xFF { v = src[b.pos]; b.pos += 1; }
        else if b.pos + 1 < b.end && src[b.pos + 1] == 0 { v = 0xFF; b.pos += 2; }
        else { b.zeros += 8; }
        b.acc = (b.acc << 8) | v;
        b.n += 8;
    }
}
inline fn jout(b: const JBits&) -> bool { return b.bad || b.n < b.zeros; }
// Did the data last up to the marker after it, and no longer?
fn jexact(src: const u8[:], b: const JBits&) -> bool {
    return !jout(b) && b.n - b.zeros < 8 && b.pos + 1 < b.end && src[b.pos] == 0xFF && src[b.pos + 1] != 0;
}
inline fn jbits(b: JBits&, k: i64) -> i64 { b.n -= k; return (b.acc >> b.n) & ((1 << k) - 1); }
// The number of k bits that follows a code.
inline fn jext(b: JBits&, k: i64) -> i64 {
    let v = jbits(b, k);
    return v + ((((v << 1) - (1 << k)) >> 63) & (1 - (1 << k)));
}
// What the first JLOOK bits of a code decide: symbol * 32 + length, 0 when
// the code is longer.
const JLOOK: i64 = 10;
fn jlook(huf: const i64[:], out: i32[:]) {
    for &x in out { x = 0; }
    var code: i64 = 0; var k: i64 = 16;
    for l in 1..JLOOK + 1 {
        let span = 1 << (JLOOK - l);
        for i in huf[l] {
            if (code + 1) * span > out.len { return; }
            for &x in out[code * span..(code + 1) * span] { x = (huf[k] * 32 + l) as! i32; }
            code += 1; k += 1;
        }
        code = code << 1;
    }
}
inline fn jcode(b: JBits&, t: i64, huf: const i64[:], look: const i32[:]) -> i64 {
    let e = look[(t << JLOOK) + ((b.acc >> (b.n - JLOOK)) & ((1 << JLOOK) - 1))] as i64;
    if e == 0 { return jcode_long(b, huf[t * HUF..(t + 1) * HUF]); }
    b.n -= e & 31;
    return e >> 5;
}
fn jcode_long(b: JBits&, huf: const i64[:]) -> i64 {
    let bits = (b.acc >> (b.n - 16)) & 0xFFFF;
    var first: i64 = 0; var index: i64 = 0;
    for l in 1..17 {
        let code = bits >> (16 - l);
        let count = huf[if l < 16 { l } else { 0 }];
        if code - count < first { b.n -= l; return huf[16 + index + (code - first)]; }
        index += count;
        first = (first + count) << 1;
    }
    b.n -= 16;
    b.bad = true;
    return 0;
}
struct JScan { ss: i64, se: i64, ah: i64, al: i64, run: i64 = 0 }
// The change of the first coefficient.
inline fn jdc(src: const u8[:], b: JBits&, c: const JComp&, huf: const i64[:], look: const i32[:]) -> i64 {
    jneed(src, b);
    let t = jcode(b, c.td, huf, look);
    if t > 16 { b.bad = true; return 0; }
    return jext(b, t);
}
// One block of a baseline scan, in one go. The place in zigzag order of the
// last coefficient that it sets is returned.
fn jblock(src: const u8[:], b_: JBits&, c: JComp&, huf: const i64[:], look: const i32[:], to: i16[:]) -> i64 {
    var b = b_;
    c.dc += jdc(src, b, c, huf, look);
    to[0] = c.dc as! i16;
    var k: i64 = 1; var last: i64 = 0;
    while k < 64 {
        jneed(src, b);
        let rs = jcode(b, 4 + c.ta, huf, look);
        let z = rs & 15;
        k += rs >> 4;
        if z == 0 { if rs != 0xF0 { break; } k += 1; continue; }
        if k > 63 { break; }
        to[ZIGZAG[k]] = jext(b, z) as! i16;
        last = k;
        k += 1;
    }
    b_ = b;
    return last;
}
// One block of a progressive scan that starts after the first coefficient.
fn jblock_part(src: const u8[:], b: JBits&, c: const JComp&, huf: const i64[:], look: const i32[:], to: i16[:], s: JScan&) {
    if s.ah == 0 {
        if s.run > 0 { s.run -= 1; return; }
        var k = s.ss;
        while k <= s.se {
            jneed(src, b);
            let rs = jcode(b, 4 + c.ta, huf, look);
            let r = rs >> 4; let z = rs & 15;
            if z == 0 {
                if r < 15 { s.run = (1 << r) - 1 + jbits(b, r); break; }
                k += 16;
                continue;
            }
            k += r;
            if k > 63 { break; }
            to[ZIGZAG[k]] = (jext(b, z) << s.al) as! i16;
            k += 1;
        }
        return;
    }
    // refinement of coefficients already under way
    let bit = (1 << s.al) as! i16;
    var k = s.ss;
    if s.run == 0 {
        while k <= s.se {
            jneed(src, b);
            let rs = jcode(b, 4 + c.ta, huf, look);
            if jout(b) { return; }
            var r = rs >> 4;
            let z = rs & 15;
            var v: i16 = 0;
            if z == 0 {
                if r < 15 { s.run = (1 << r) + jbits(b, r); break; }
            } else if jbits(b, 1) == 1 { v = bit; } else { v = -bit; }
            while k <= s.se {
                let q = ZIGZAG[k];
                k += 1;
                if to[q] != 0 { jrefine(src, b, to, q, bit); }
                else { if r == 0 { if v != 0 { to[q] = v; } break; } r -= 1; }
            }
        }
    }
    if s.run > 0 {
        while k <= s.se { let q = ZIGZAG[k]; k += 1; if to[q] != 0 { jrefine(src, b, to, q, bit); } }
        s.run -= 1;
    }
}
fn jrefine(src: const u8[:], b: JBits&, to: i16[:], q: i64, bit: i16) {
    jneed(src, b);
    if jbits(b, 1) == 1 && (to[q] & bit) == 0 { if to[q] > 0 { to[q] = to[q] + bit; } else { to[q] = to[q] - bit; } }
}
// One pass of libjpeg's accurate whole-number inverse transform, so that
// pictures get the same samples as in Chromium. Every number holds the values
// of two rows or columns, x + (y << 32), which sums and products by a
// constant leave apart.
inline fn jinverse(i0: i64, i1: i64, i2: i64, i3: i64, i4: i64, i5: i64, i6: i64, i7: i64, half: i64) -> i64, i64, i64, i64, i64, i64, i64, i64 {
    let e = (i2 + i6) * 4433;
    let e2 = e - i6 * 15137; let e3 = e + i2 * 6270;
    let e0 = ((i0 + i4) << 13) + half; let e1 = ((i0 - i4) << 13) + half;
    let a0 = e0 + e3; let a3 = e0 - e3; let a1 = e1 + e2; let a2 = e1 - e2;
    let o = (i7 + i3 + i5 + i1) * 9633;
    let z1 = (i7 + i1) * -7373; let z2 = (i5 + i3) * -20995;
    let z3 = (i7 + i3) * -16069 + o; let z4 = (i5 + i1) * -3196 + o;
    let b0 = i7 * 2446 + z1 + z3; let b1 = i5 * 16819 + z2 + z4;
    let b2 = i3 * 25172 + z2 + z3; let b3 = i1 * 12299 + z1 + z4;
    return a0 + b3, a1 + b2, a2 + b1, a3 + b0, a3 - b0, a2 - b1, a1 - b2, a0 - b3;
}
inline fn jlow(x: i64, by: i64) -> i64 { return (x << 32) >> (32 + by); }
inline fn jhigh(x: i64, by: i64) -> i64 { return (x + 0x80000000) >> (32 + by); }
inline fn jsample(v: i64) -> u8 { return max(0, min(255, v)) as! u8; }
// The samples of the block of coefficients c, of which those after place
// `last` in zigzag order are 0, as 8 rows of `out` that are `stride` apart.
fn jsamples(c: const i16[:], quant: const i64[:], last: i64, out: u8[:], stride: i64) {
    if last == 0 {
        let v = jsample(((c[0] * quant[0] + 4) >> 3) + 128);
        for y in 8 { for &x in out[y * stride..y * stride + 8] { x = v; } }
        return;
    }
    // rows 0 and 1 of the first pass in one, then 2 and 3, ...
    var mid: i64[32] = [0; 32];
    var x: i64 = 0;
    while x < (if last < 10 { 4 } else { 8 }) {
        let v = c[x..x + 58]; let q = quant[x..x + 58];
        let i0 = v[0] * q[0] + ((v[1] * q[1]) << 32); let i1 = v[8] * q[8] + ((v[9] * q[9]) << 32);
        let i2 = v[16] * q[16] + ((v[17] * q[17]) << 32); let i3 = v[24] * q[24] + ((v[25] * q[25]) << 32);
        let i4 = v[32] * q[32] + ((v[33] * q[33]) << 32); let i5 = v[40] * q[40] + ((v[41] * q[41]) << 32);
        let i6 = v[48] * q[48] + ((v[49] * q[49]) << 32); let i7 = v[56] * q[56] + ((v[57] * q[57]) << 32);
        let r0, r1, r2, r3, r4, r5, r6, r7 = jinverse(i0, i1, i2, i3, i4, i5, i6, i7, 0x40000000400);
        let m = mid[x..x + 26];
        m[0] = jlow(r0, 11) + (jlow(r1, 11) << 32); m[1] = jhigh(r0, 11) + (jhigh(r1, 11) << 32);
        m[8] = jlow(r2, 11) + (jlow(r3, 11) << 32); m[9] = jhigh(r2, 11) + (jhigh(r3, 11) << 32);
        m[16] = jlow(r4, 11) + (jlow(r5, 11) << 32); m[17] = jhigh(r4, 11) + (jhigh(r5, 11) << 32);
        m[24] = jlow(r6, 11) + (jlow(r7, 11) << 32); m[25] = jhigh(r6, 11) + (jhigh(r7, 11) << 32);
        x += 2;
    }
    for y in 4 {
        let m = mid[y * 8..y * 8 + 8];
        // rounds, and adds the 128 that the encoder took away
        let r0, r1, r2, r3, r4, r5, r6, r7 = jinverse(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], 0x202000002020000);
        let d = out[y * 2 * stride..y * 2 * stride + 8];
        let e = out[(y * 2 + 1) * stride..(y * 2 + 1) * stride + 8];
        if ((r0 | r1 | r2 | r3 | r4 | r5 | r6 | r7) & (0xFC000000FC000000 as! i64)) == 0 {
            // all of them are samples already
            d[0] = (r0 >> 18) as! u8; d[1] = (r1 >> 18) as! u8; d[2] = (r2 >> 18) as! u8; d[3] = (r3 >> 18) as! u8;
            d[4] = (r4 >> 18) as! u8; d[5] = (r5 >> 18) as! u8; d[6] = (r6 >> 18) as! u8; d[7] = (r7 >> 18) as! u8;
            e[0] = (r0 >> 50) as! u8; e[1] = (r1 >> 50) as! u8; e[2] = (r2 >> 50) as! u8; e[3] = (r3 >> 50) as! u8;
            e[4] = (r4 >> 50) as! u8; e[5] = (r5 >> 50) as! u8; e[6] = (r6 >> 50) as! u8; e[7] = (r7 >> 50) as! u8;
        } else {
            let r: i64[8] = [r0, r1, r2, r3, r4, r5, r6, r7];
            for x in 8 { d[x] = jsample(jlow(r[x], 18)); e[x] = jsample(jhigh(r[x], 18)); }
        }
    }
}
// Row y of a component at the size of the picture, from its plane or, where
// the samples have to be stretched, in `out`. At half the width, half the
// height or both, libjpeg mixes three parts of the nearest sample with one
// part of the next.
fn jstretch(plane: const u8[:], c: const JComp&, hm: i64, vm: i64, w: i64, h: i64, y: i64, out: u8[:]) -> const u8[:] {
    let stride = c.bw * 8;
    let cw = (w * c.h + hm - 1) / hm; let ch = (h * c.v + vm - 1) / vm;
    let from = y * c.v / vm * stride;
    let near = plane[from..from + cw];
    if c.h == hm && c.v == vm { return near; }
    let wide = c.h * 2 == hm && cw > 2; let tall = c.v * 2 == vm;
    if !(wide || c.h == hm) || !(tall || c.v == vm) || (tall && c.h * 2 == hm && !wide) {
        for x in w { out[x] = near[x * c.h / hm]; }
        return out;
    }
    let row = max(0, min(ch - 1, y / 2 + (y & 1) * 2 - 1)) * stride;
    let next = plane[row..row + cw];
    if !wide { for x in w { out[x] = ((near[x] as i64 * 3 + next[x] + 1 + (y & 1)) >> 2) as! u8; } }
    else if tall { jwiden(near, next, 8, 7, out); }
    else { jwiden(near, near, 4, 8, out); }
    return out;
}
// Twice as many samples from the sums near * 3 + next, each mixed with the sum
// on its left, then on its right.
fn jwiden(near: const u8[:], next: const u8[:], left: i64, right: i64, out: u8[:]) {
    let one: i64 = 0x0001000100010001;
    let n = near.len;
    var x: i64 = 0;
    var a = near[0] as i64 * 3 + next[0]; var b = a;
    // eight at a time, as four numbers of 16 bits in `even` and four in `odd`
    while x + 9 <= n {
        let u = binary::u64le(near, x) as! i64; let v = binary::u64le(next, x) as! i64;
        let even = (u & (one * 255)) * 3 + (v & (one * 255));
        let odd = ((u >> 8) & (one * 255)) * 3 + ((v >> 8) & (one * 255));
        b = near[x + 8] as i64 * 3 + next[x + 8];
        let p = (((even * 3 + ((odd << 16) | a) + one * left) >> 4) & (one * 255)) | ((((even * 3 + odd + one * right) >> 4) & (one * 255)) << 8);
        let q = (((odd * 3 + even + one * left) >> 4) & (one * 255)) | ((((odd * 3 + ((even >> 16) | (b << 48)) + one * right) >> 4) & (one * 255)) << 8);
        let d = out[x * 2..x * 2 + 16];
        d[0] = p as! u8; d[1] = (p >> 8) as! u8; d[2] = q as! u8; d[3] = (q >> 8) as! u8;
        d[4] = (p >> 16) as! u8; d[5] = (p >> 24) as! u8; d[6] = (q >> 16) as! u8; d[7] = (q >> 24) as! u8;
        d[8] = (p >> 32) as! u8; d[9] = (p >> 40) as! u8; d[10] = (q >> 32) as! u8; d[11] = (q >> 40) as! u8;
        d[12] = (p >> 48) as! u8; d[13] = (p >> 56) as! u8; d[14] = (q >> 48) as! u8; d[15] = (q >> 56) as! u8;
        a = odd >> 48;
        x += 8;
    }
    while x < n {
        let i = min(x + 1, n - 1);
        let d = near[i] as i64 * 3 + next[i];
        out[x * 2] = ((b * 3 + a + left) >> 4) as! u8;
        if x * 2 + 1 < out.len { out[x * 2 + 1] = ((b * 3 + d + right) >> 4) as! u8; }
        a = b; b = d;
        x += 1;
    }
}
// One block of a scan into the coefficients at `at`.
fn jstep(es: Es&, b: JBits&, c: JComp&, at: i64, s: JScan&, prog: bool, look: const i32[:]) {
    let src = es.isrc[..]; let huf = es.huf[..]; let to = es.jcoef[at..at + 64];
    if !prog {
        if jout(b) { return; }
        es.idat[at / 64] = max(es.idat[at / 64], jblock(src, b, c, huf, look, to) as! u8);
    } else if s.ss > 0 {
        es.idat[at / 64] = max(es.idat[at / 64], s.se as! u8);
        jblock_part(src, b, c, huf, look, to, s);
    } else if s.ah == 0 {
        c.dc += jdc(src, b, c, huf, look);
        to[0] = (c.dc << s.al) as! i16;
    } else {
        jneed(src, b);
        if jbits(b, 1) == 1 { to[0] = to[0] | ((1 << s.al) as! i16); }
    }
}
// Two of the eight samples in w, the first at bit 0 and the second at bit 32.
inline fn jpair(w: i64, at: i64) -> i64 { let v = w >> at; return (v & 0xFF) | ((v & 0xFF00) << 24); }
// Two colour values of 16.16 bits as bytes at bits 0 and 32. They lie
// between -256 and 512.
inline fn jclamp2(v: i64) -> i64 {
    let one: i64 = 0x100000001;
    let t = v + (one << 30);
    return (((t >> 16) & (one * 255)) | (((t >> 24) & one) * 255)) & (((t >> 30) & one) * 255);
}
// A row of RGBA pixels from rows of luma and both chromas, two at a time with
// the numbers of libjpeg.
fn jcolours(ys: const u8[:], cbs: const u8[:], crs: const u8[:], out: u8[:]) {
    let one: i64 = 0x100000001;
    var x: i64 = 0;
    let w = ys.len;
    while x + 8 <= w {
        let yw = binary::u64le(ys, x) as! i64; let bw = binary::u64le(cbs, x) as! i64; let rw = binary::u64le(crs, x) as! i64;
        let d = out[x * 4..x * 4 + 32];
        for i in 4 {
            let y = (jpair(yw, i * 16) << 16) + one * 32768;
            let cb = jpair(bw, i * 16) - one * 128; let cr = jpair(rw, i * 16) - one * 128;
            let r = y + cr * 91881; let g = y - cb * 22554 - cr * 46802; let b = y + cb * 116130;
            var p: i64 = 0;
            if ((r | g | b) & (one * 0xFF000000)) == 0 {
                p = ((r >> 16) & (one * 255)) | ((g >> 8) & (one * 0xFF00)) | (b & (one * 0xFF0000));
            } else { p = jclamp2(r) | (jclamp2(g) << 8) | (jclamp2(b) << 16); }
            p = p | (one * 0xFF000000);
            let e = d[i * 8..i * 8 + 8];
            e[0] = p as! u8; e[1] = (p >> 8) as! u8; e[2] = (p >> 16) as! u8; e[3] = (p >> 24) as! u8;
            e[4] = (p >> 32) as! u8; e[5] = (p >> 40) as! u8; e[6] = (p >> 48) as! u8; e[7] = (p >> 56) as! u8;
        }
        x += 8;
    }
    while x < w {
        let y = ((ys[x] as i64) << 16) + 32768; let cb = cbs[x] as i64 - 128; let cr = crs[x] as i64 - 128;
        let d = out[x * 4..x * 4 + 4];
        d[0] = jsample((y + cr * 91881) >> 16); d[1] = jsample((y - cb * 22554 - cr * 46802) >> 16); d[2] = jsample((y + cb * 116130) >> 16); d[3] = 255;
        x += 1;
    }
}
// Row y of component k at the full width.
fn jrow(es: Es&, c: const JComp&, plane: i64, k: i64, hm: i64, vm: i64, w: i64, h: i64, y: i64) -> const u8[:] {
    return jstretch(es.idat[plane..plane + c.bw * c.bh * 64], c, hm, vm, w, h, y, es.itmp[k * w..k * w + w]);
}
fn jpeg_decode(es: Es&, reuse: i64, planar: bool) -> i64 {
    let n = es.isrc.len;
    huf_room(es);
    // The scratch tables are shared with other images and inflate. An
    // incomplete JPEG must not inherit codes from the previous stream.
    for t in 8 { for i in 16 { es.huf[t * HUF + i] = 0; } }
    var at: i64 = 2;
    var w: i64 = 0; var h: i64 = 0; var nc: i64 = 0; var restart: i64 = 0; var adobe: i64 = -1;
    var orientation: i64 = 1;
    var scans: i64 = 0;
    var prog = false;
    var whole = true;
    var comps: JComp[4] = [JComp {}; 4];
    var quant: i64[256] = [1; 256];
    var look: i32[8 << JLOOK] = [0; 8 << JLOOK];
    var hm: i64 = 1; var vm: i64 = 1; var mw: i64 = 0; var mh: i64 = 0;
    es.jcoef.clear();
    while at + 4 <= n {
        if es.isrc[at] != 0xFF { at += 1; continue; }
        let m = es.isrc[at + 1] as i64;
        if m == 0xFF { at += 1; continue; }
        if m == 0 || m == 1 || (m >= 0xD0 && m <= 0xD8) { at += 2; continue; }
        if m == 0xD9 { break; }
        let len = be16(es, at + 2);
        var p = at + 4;
        let end = min(n, at + 2 + len);
        at = end;
        // VideoFrame preserves coded dimensions and carries the transform
        // separately. An ordinary image is oriented as it is decoded.
        if !planar && m == 0xE1 && p + 14 <= end && src_is(es, p, "Exif\0\0") {
            orientation = exif_orientation(es, p + 6, end);
        } else if m == 0xDB {
            while p < end {
                let pq = (es.isrc[p] as i64) >> 4; let tq = (es.isrc[p] as i64) & 3;
                p += 1;
                if p + 64 * (1 + min(pq, 1)) > end { break; }
                for i in 64 { if pq == 0 { quant[tq * 64 + ZIGZAG[i]] = es.isrc[p] as i64; p += 1; } else { quant[tq * 64 + ZIGZAG[i]] = be16(es, p); p += 2; } }
            }
        } else if m == 0xC4 {
            while p + 17 <= end {
                let tc = (es.isrc[p] as i64) >> 4; let th = (es.isrc[p] as i64) & 3;
                let base = (min(tc, 1) * 4 + th) * HUF;
                var total: i64 = 0;
                for i in 16 { total += es.isrc[p + 1 + i]; }
                if p + 17 + total > end || total > 256 { break; }
                for i in 16 { es.huf[base + (i + 1) % 16] = es.isrc[p + 1 + i]; }
                p += 17;
                for i in total { es.huf[base + 16 + i] = es.isrc[p + i] as i64; }
                p += total;
            }
        } else if m == 0xDD {
            if p + 2 > end { return -1; }
            restart = be16(es, p);
        } else if m == 0xEE { if src_is(es, p, "Adobe") && p + 12 <= end { adobe = es.isrc[p + 11] as i64; } }
        else if m == 0xC0 || m == 0xC1 || m == 0xC2 {
            prog = m == 0xC2;
            if p + 6 > end { return -1; }
            if es.isrc[p] != 8 { whole = false; }
            h = be16(es, p + 1); w = be16(es, p + 3); nc = es.isrc[p + 5] as i64;
            if w < 1 || h < 1 || w * h > 100000000 || nc < 1 || nc > 4 || nc == 2 || p + 6 + nc * 3 > end { return -1; }
            for i in nc {
                let q = p + 6 + i * 3;
                let hv = es.isrc[q + 1] as i64;
                comps[i] = JComp { id: es.isrc[q] as i64, h: max(1, min(4, hv >> 4)), v: max(1, min(4, hv & 15)), q: (es.isrc[q + 2] as i64) & 3 };
                hm = max(hm, comps[i].h); vm = max(vm, comps[i].v);
            }
            mw = (w + 8 * hm - 1) / (8 * hm);
            mh = (h + 8 * vm - 1) / (8 * vm);
            es.jcoef.clear();
            var size: i64 = 0;
            for i in nc {
                let bw = mw * comps[i].h; let bh = mh * comps[i].v;
                comps[i].bw = bw; comps[i].bh = bh; comps[i].at = size;
                size += bw * bh * 64;
            }
            let none: i16[4096] = [0; 4096];
            while es.jcoef.len < size { es.jcoef.append(none[..min(4096, size - es.jcoef.len)]); }
            // the last coefficient set in each block, in zigzag order
            es.idat.clear();
            zeros_to(es.idat, size / 64);
        } else if m == 0xC3 || (m >= 0xC5 && m <= 0xCF && m != 0xC8 && m != 0xCC) { return -1; }
        else if m == 0xDA {
            if nc == 0 || p >= end { return -1; }
            let ns = es.isrc[p] as i64;
            if ns < 1 || ns > nc || p + 4 + ns * 2 > end { return -1; }
            // Each scan visits every block, whatever few bytes it has.
            scans += 1;
            if scans > 500 { break; }
            var which: i64[4] = [0; 4];
            for i in ns {
                let id = es.isrc[p + 1 + i * 2] as i64; let t = es.isrc[p + 2 + i * 2] as i64;
                for k in nc { if comps[k].id == id { which[i] = k; } }
                let k = which[i];
                comps[k].td = (t >> 4) & 3; comps[k].ta = t & 3; comps[k].dc = 0;
            }
            let q = p + 1 + ns * 2;
            var s = JScan { ss: es.isrc[q] as i64, se: min(63, es.isrc[q + 1] as i64), ah: (es.isrc[q + 2] as i64) >> 4, al: (es.isrc[q + 2] as i64) & 15 };
            var b = JBits { pos: end, end: n };
            for i in ns {
                let c = comps[which[i]];
                if !prog || s.ss == 0 { jlook(es.huf[c.td * HUF..(c.td + 1) * HUF], look[c.td << JLOOK..(c.td + 1) << JLOOK]); }
                if !prog || s.ss > 0 { jlook(es.huf[(4 + c.ta) * HUF..(5 + c.ta) * HUF], look[(4 + c.ta) << JLOOK..(5 + c.ta) << JLOOK]); }
            }
            var units: i64 = mw * mh;
            var uw: i64 = 0; var uh: i64 = 0;
            let c0 = which[0];
            if ns == 1 {
                uw = ((w * comps[c0].h + hm - 1) / hm + 7) / 8;
                uh = ((h * comps[c0].v + vm - 1) / vm + 7) / 8;
                units = uw * uh;
            }
            for u in units {
                if restart > 0 && u > 0 && u % restart == 0 {
                    // the next restart marker
                    if !jexact(es.isrc[..], b) { whole = false; }
                    b.bad = jout(b);
                    b.n = 0; b.zeros = 0;
                    while b.pos + 1 < n && !(es.isrc[b.pos] == 0xFF && es.isrc[b.pos + 1] >= 0xD0 && es.isrc[b.pos + 1] <= 0xD7) { if es.isrc[b.pos] == 0xFF && es.isrc[b.pos + 1] != 0 && es.isrc[b.pos + 1] != 0xFF { break; } b.pos += 1; }
                    if b.pos + 1 < n && es.isrc[b.pos + 1] >= 0xD0 && es.isrc[b.pos + 1] <= 0xD7 { b.pos += 2; b.bad = false; }
                    s.run = 0;
                    for k in 4 { comps[k].dc = 0; }
                }
                if ns == 1 {
                    let to = comps[c0].at + ((u / uw) * comps[c0].bw + u % uw) * 64;
                    jstep(es, b, comps[c0], to, s, prog, look[..]);
                } else {
                    for i in ns {
                        let k = which[i];
                        for v in comps[k].v { for x in comps[k].h {
                            let to = comps[k].at + (((u / mw) * comps[k].v + v) * comps[k].bw + (u % mw) * comps[k].h + x) * 64;
                            jstep(es, b, comps[k], to, s, prog, look[..]);
                        } }
                    }
                }
            }
            if !jexact(es.isrc[..], b) { whole = false; }
            at = b.pos;
        }
    }
    if nc == 0 || es.jcoef.len == 0 { return -1; }
    // each component's samples
    var planes: i64[4] = [0; 4];
    var top = es.idat.len;
    for k in nc { planes[k] = top; top += comps[k].bw * comps[k].bh * 64; }
    zeros_to(es.idat, top);
    for k in nc {
        let c = comps[k];
        let stride = c.bw * 8;
        for by in c.bh { for bx in c.bw {
            let src = c.at + (by * c.bw + bx) * 64;
            let to = planes[k] + by * 8 * stride + bx * 8;
            jsamples(es.jcoef[src..src + 64], quant[c.q * 64..c.q * 64 + 64], es.idat[src / 64], es.idat[to..to + 7 * stride + 8], stride);
        } }
    }
    let id = if orientation >= 5 { img_new(es, h, w, reuse) } else { img_new(es, w, h, reuse) };
    es.imgs[id].orientation = orientation;
    let ycc = nc > 1 && (adobe != 0 || nc == 3 && adobe < 0);
    if whole && nc != 4 { es.jpeg_channels = nc; es.jpeg_ycc = ycc; }
    // the stretched rows, then the pixels of a row when they are not stored as they are
    es.itmp.clear();
    es.itmp.resize(w * (nc + 4), 0);
    for y in h {
        let to = es.imgs[id].at + oriented_pixel(orientation, 0, y, w, h) * 4;
        let row = if orientation == 1 { es.ipix[to..to + w * 4] } else { es.itmp[w * nc..w * (nc + 4)] };
        if nc == 1 {
            let ys = jrow(es, comps[0], planes[0], 0, hm, vm, w, h, y);
            for x in w { let d = row[x * 4..x * 4 + 4]; let v = ys[x]; d[0] = v; d[1] = v; d[2] = v; d[3] = 255; }
        } else {
            let ys = jrow(es, comps[0], planes[0], 0, hm, vm, w, h, y);
            let cbs = jrow(es, comps[1], planes[1], 1, hm, vm, w, h, y);
            let crs = jrow(es, comps[2], planes[2], 2, hm, vm, w, h, y);
            if ycc { jcolours(ys, cbs, crs, row); }
            else { for x in w { let d = row[x * 4..x * 4 + 4]; d[0] = ys[x]; d[1] = cbs[x]; d[2] = crs[x]; d[3] = 255; } }
        }
        if nc == 4 {
            let ks = jrow(es, comps[3], planes[3], 3, hm, vm, w, h, y);
            for x in w { let d = row[x * 4..x * 4 + 3]; let k = ks[x] as i64; for &v in d { v = (v as i64 * k / 255) as! u8; } }
        }
        if orientation != 1 {
            let step = (oriented_pixel(orientation, 1, y, w, h) - oriented_pixel(orientation, 0, y, w, h)) * 4;
            var at = to;
            for x in w { es.ipix[at..at + 4].copy_from(row[x * 4..x * 4 + 4]); at += step; }
        }
    }
    // Keep the original samples for VideoFrame.copyTo. The RGBA image
    // above remains available for canvas drawing.
    if planar {
        es.itmp.clear();
        if nc == 3 && adobe != 0 && comps[0].h == hm && comps[0].v == vm &&
           comps[1].h * 2 == hm && comps[1].v * 2 == vm && comps[2].h * 2 == hm && comps[2].v * 2 == vm {
            for k in 3 {
                let width = if k == 0 { w } else { (w + 1) / 2 };
                let height = if k == 0 { h } else { (h + 1) / 2 };
                for y in height {
                    let row = planes[k] + y * comps[k].bw * 8;
                    es.itmp.append(es.idat[row..row + width]);
                }
            }
        }
    }
    es.jcoef.clear();
    es.idat.clear();
    return id;
}
// Most that the files kept for PDFs take together.
const JPEGS_MOST: i64 = 33554432;
// Keeps the JPEG in es.isrc, just decoded as picture `id`, for a PDF that
// shows it. What says how to show it, and all that has no part in the picture,
// is left out. A file that not every reader would take, or show as it is here,
// is not kept, and a PDF gets its pixels.
fn jpeg_keep(es: Es&, id: i64, turn: i64) {
    let nc = es.jpeg_channels;
    let m = es.imgs[id];
    let n = es.isrc.len;
    let mark = es.jpegs.len;
    if nc == 0 || n > m.w * m.h * 2 || mark + n + 18 > JPEGS_MOST { return; }
    es.jpegs.push(0xFF); es.jpegs.push(0xD8);
    // This wins over what else readers guess the colours from.
    if nc == 3 {
        let adobe: u8[16] = [0xFF, 0xEE, 0, 14, 'A', 'd', 'o', 'b', 'e', 0, 100, 0, 0, 0, 0, if es.jpeg_ycc { 1 } else { 0 }];
        es.jpegs.append(adobe[..]);
    }
    if jpeg_copy(es, nc) { es.imgs[id].file = JpegFile { at: mark, len: es.jpegs.len - mark, channels: nc, turn: turn }; }
    else { es.jpegs.resize(mark); }
}
// The tables, frame and scans of the file in es.isrc, onto es.jpegs. It must
// be in order from the first to the last byte: the decoder here puts up with
// more than others do.
fn jpeg_copy(es: Es&, nc: i64) -> bool {
    let n = es.isrc.len;
    var at: i64 = 2;
    var tables: i64 = 0; // bit k: quantization table k, 4 + k and 8 + k: codes for DC and AC
    var restart: i64 = 0;
    var frame = false; var prog = false;
    var ids: i64[3] = [-1; 3]; var blocks: i64[3] = [0; 3]; var quant: i64[3] = [0; 3];
    var left: i64[192] = [-1; 192]; // low bits still to come of each coefficient, or -1 for all
    var scans: i64 = 0;
    while at + 2 <= n {
        if es.isrc[at] != 0xFF { return false; }
        let m = es.isrc[at + 1] as i64;
        if m == 0xFF { at += 1; continue; }
        if m == 0xD9 {
            for i in nc * 64 { if left[i] != 0 { return false; } }
            es.jpegs.push(0xFF); es.jpegs.push(0xD9);
            return true;
        }
        if at + 4 > n { return false; }
        let end = at + 2 + be16(es, at + 2);
        if end < at + 4 || end > n { return false; }
        var p = at + 4;
        var to = end;
        if (m >= 0xE0 && m <= 0xEF) || m == 0xFE { at = end; continue; }
        if m == 0xDB {
            // Readers don't agree on whether earlier scans take a later table.
            if scans > 0 { return false; }
            while p < end {
                let t = es.isrc[p] as i64;
                if t > 31 || (t & 15) > 3 { return false; }
                tables |= 1 << (t & 3);
                p += 65 + (t >> 4) * 64;
            }
            if p != end { return false; }
        } else if m == 0xC4 {
            while p < end {
                let t = es.isrc[p] as i64;
                if t > 31 || (t & 15) > 3 || p + 17 > end { return false; }
                tables |= 1 << (4 + (t >> 4) * 4 + (t & 3));
                var total: i64 = 0;
                var code: i64 = 0;
                for i in 16 {
                    let some = es.isrc[p + 1 + i] as i64;
                    total += some;
                    code = code * 2 + some;
                    // No code is all ones.
                    if some > 0 && code >= 2 << i { return false; }
                }
                p += 17;
                if total > 256 || p + total > end { return false; }
                if t < 16 { for i in total { if es.isrc[p + i] > 15 { return false; } } }
                p += total;
            }
            if p != end { return false; }
        } else if m == 0xDD {
            if end != p + 2 { return false; }
            restart = be16(es, p);
        } else if m >= 0xC0 && m <= 0xC2 {
            if frame || end != p + 6 + nc * 3 || be16(es, p + 1) > 65500 || be16(es, p + 3) > 65500 { return false; }
            frame = true; prog = m == 0xC2;
            var hm: i64 = 1; var vm: i64 = 1;
            for i in nc { let hv = es.isrc[p + 7 + i * 3] as i64; hm = max(hm, hv >> 4); vm = max(vm, hv & 15); }
            for i in nc {
                let q = p + 6 + i * 3;
                let h = (es.isrc[q + 1] as i64) >> 4; let v = (es.isrc[q + 1] as i64) & 15;
                if h < 1 || h > 4 || v < 1 || v > 4 || hm % h != 0 || vm % v != 0 || es.isrc[q + 2] > 3 { return false; }
                ids[i] = es.isrc[q]; blocks[i] = h * v; quant[i] = es.isrc[q + 2];
                for k in i { if ids[k] == ids[i] { return false; } }
            }
        } else if m == 0xDA {
            let ns = es.isrc[p] as i64;
            if !frame || ns < 1 || ns > nc || end != p + 4 + ns * 2 { return false; }
            let q = p + 1 + ns * 2;
            let ss = es.isrc[q] as i64; let se = es.isrc[q + 1] as i64;
            let ah = (es.isrc[q + 2] as i64) >> 4; let al = (es.isrc[q + 2] as i64) & 15;
            if prog {
                if se < ss || se > 63 || (ss == 0) != (se == 0) || ss > 0 && ns > 1 || al > 13 || ah > 0 && ah != al + 1 { return false; }
            } else if ss != 0 || se != 63 || ah != 0 || al != 0 { return false; }
            var sum: i64 = 0;
            var used: i64 = 0;
            for i in ns {
                let t = es.isrc[p + 2 + i * 2] as i64;
                if (t >> 4) > 3 || (t & 15) > 3 { return false; }
                var k: i64 = 0;
                while k < nc && ids[k] != es.isrc[p + 1 + i * 2] { k += 1; }
                if k == nc || ss > 0 && left[k * 64] < 0 { return false; }
                for i in k * 64 + ss..k * 64 + se + 1 {
                    if left[i] != (if ah == 0 { -1 } else { ah }) { return false; }
                    left[i] = al;
                }
                sum += blocks[k];
                used |= 1 << quant[k];
                if ss == 0 && ah == 0 { used |= 16 << (t >> 4); }
                if se > 0 { used |= 256 << (t & 15); }
            }
            if ns > 1 && sum > 10 || (used & ~tables) != 0 { return false; }
            scans += 1;
            // The data goes on up to a marker that isn't a restart, and these count from 0 to 7.
            var count: i64 = 0;
            loop {
                while to < n && es.isrc[to] != 0xFF { to += 1; }
                if to + 1 >= n { return false; }
                let x = es.isrc[to + 1] as i64;
                if x == 0 { to += 2; continue; }
                if x < 0xD0 || x > 0xD7 { break; }
                if restart == 0 || x != 0xD0 + (count & 7) { return false; }
                count += 1;
                to += 2;
            }
        } else { return false; }
        es.jpegs.push(0xFF);
        es.jpegs.append(es.isrc[at + 1..to]);
        at = to;
    }
    return false;
}
fn clamp8(v: f64) -> i64 { return max(0.0, min(255.0, v + 0.5)) as! i64; }

// The image in es.isrc, or -1 when it is no kind known here.
fn image_decode(es: Es&, reuse: i64) -> i64 {
    icc_find(es);
    es.jpeg_channels = 0;
    es.img_moves = false;
    let id = image_decode_frame(es, reuse, 0, false);
    if id >= 0 && es.icc.len > 0 && icc_apply(es, id) { es.jpeg_channels = 0; }
    es.icc.clear();
    return id;
}

// ---------------------------------------------------------- colour profiles
// Most a file's profile may take, unpacked.
const ICC_MOST: i64 = 1048576;
// Takes the ICC profile of the file in es.isrc into es.icc.
fn icc_find(es: Es&) {
    es.icc.clear();
    let n = es.isrc.len;
    if src_is(es, 1, "PNG\r\n") {
        var at: i64 = 8;
        while at + 12 <= n {
            let len = be32(es, at); let body = at + 8;
            // How the colours are coded wins over a profile.
            if len < 0 || body + len > n || src_is(es, at + 4, "IDAT") { return; }
            if src_is(es, at + 4, "cICP") { es.icc.clear(); return; }
            if src_is(es, at + 4, "iCCP") {
                var z = body; let end = body + len;
                while z < end && es.isrc[z] != 0 { z += 1; }
                z += 2;
                if end - z >= 6 && (es.isrc[z] & 15) == 8 && be16(es, z) % 31 == 0 && (es.isrc[z + 1] & 32) == 0 {
                    es.idat.clear();
                    if inflate_until(es, z + 2, end - 4, ICC_MOST) >= 0 { es.icc.append(es.idat[..]); }
                    es.idat.clear();
                }
            }
            at = body + len + 4;
        }
    } else if n > 4 && es.isrc[0] == 0xFF && es.isrc[1] == 0xD8 {
        var at: i64 = 2;
        while at + 4 <= n && es.isrc[at] == 0xFF {
            let m = es.isrc[at + 1];
            if m == 0xFF { at += 1; continue; }
            if m == 0xDA || m == 0xD9 { return; }
            let end = at + 2 + be16(es, at + 2);
            if end > n || end < at + 4 { return; }
            if m == 0xE2 && at + 18 <= end && src_is(es, at + 4, "ICC_PROFILE\0") && es.icc.len < ICC_MOST { es.icc.append(es.isrc[at + 18..end]); }
            at = end;
        }
    } else if src_is(es, 0, "RIFF") && src_is(es, 8, "WEBP") {
        var at: i64 = 12;
        while at + 8 <= n {
            let len = (es.isrc[at + 4] as i64) + (es.isrc[at + 5] as i64) * 256 + (es.isrc[at + 6] as i64) * 65536 + (es.isrc[at + 7] as i64) * 16777216;
            if at + 8 + len > n { return; }
            if src_is(es, at, "ICCP") { if len <= ICC_MOST { es.icc.append(es.isrc[at + 8..at + 8 + len]); } return; }
            at += 8 + len + (len & 1);
        }
    }
}
fn icc_word(es: const Es&, at: i64) -> i64 {
    if at < 0 || at + 4 > es.icc.len { return 0; }
    return (es.icc[at] as i64) * 16777216 + (es.icc[at + 1] as i64) * 65536 + (es.icc[at + 2] as i64) * 256 + (es.icc[at + 3] as i64);
}
fn icc_half(es: const Es&, at: i64) -> i64 { return icc_word(es, at) >> 16; }
fn icc_fixed(es: const Es&, at: i64) -> f64 {
    let v = icc_word(es, at);
    return (if v >= 2147483648 { v - 4294967296 } else { v }) as f64 / 65536.0;
}
// Where a tag's data is, or -1.
fn icc_tag(es: const Es&, name: i64) -> i64 {
    for i in min(200, icc_word(es, 128)) {
        let at = 132 + i * 12;
        if icc_word(es, at) == name {
            let to = icc_word(es, at + 4);
            return if to + 12 <= es.icc.len { to } else { -1 };
        }
    }
    return -1;
}
// How bright each of the 256 values of a channel is, by the curve at `at`.
fn icc_curve(es: const Es&, at: i64, out: f64[256]&) -> bool {
    if at < 0 { return false; }
    let kind = icc_word(es, at);
    if kind == 0x63757276 {
        let n = icc_word(es, at + 8);
        if n > 1 && at + 12 + n * 2 > es.icc.len { return false; }
        for i in 256 {
            let x = (i as f64) / 255.0;
            if n == 0 { out[i] = x; }
            else if n == 1 { out[i] = m_pow(x, (icc_half(es, at + 12) as f64) / 256.0); }
            else {
                let p = x * ((n - 1) as f64);
                let k = min(n - 2, p as! i64);
                let a = icc_table(es, at + 12, k); let b = icc_table(es, at + 12, k + 1);
                out[i] = (a + (b - a) * (p - (k as f64))) / 65535.0;
            }
        }
        return true;
    }
    if kind != 0x70617261 { return false; }
    let form = icc_half(es, at + 8);
    if form > 4 { return false; }
    let count: i64[5] = [1, 3, 4, 5, 7];
    if at + 12 + count[form] * 4 > es.icc.len { return false; }
    var v: f64[7] = [1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0];
    for i in count[form] { v[i] = icc_fixed(es, at + 12 + i * 4); }
    if form == 1 || form == 2 {
        // Below -b/a it's the constant.
        if v[1] == 0.0 { return false; }
        v[4] = -v[2] / v[1];
        let c = if form == 2 { v[3] } else { 0.0 };
        v[3] = 0.0; v[5] = c; v[6] = c;
    }
    for i in 256 {
        let x = (i as f64) / 255.0;
        out[i] = if form == 0 { m_pow(x, v[0]) } else if x >= v[4] { m_pow(max(0.0, v[1] * x + v[2]), v[0]) + v[5] } else { v[3] * x + v[6] };
    }
    return true;
}
fn icc_table(es: const Es&, at: i64, i: i64) -> f64 { return ((es.icc[at + i * 2] as i64) * 256 + (es.icc[at + i * 2 + 1] as i64)) as f64; }
// Takes a picture's colours from those of its profile to sRGB. Were they others?
fn icc_apply(es: Es&, id: i64) -> bool {
    let space = icc_word(es, 16);
    if es.icc.len < 144 || icc_word(es, 36) != 0x61637370 || icc_word(es, 20) != 0x58595A20 { return false; }
    var red: f64[256] = [0.0; 256]; var green: f64[256] = [0.0; 256]; var blue: f64[256] = [0.0; 256];
    var m: f64[9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    if space == 0x47524159 {
        if !icc_curve(es, icc_tag(es, 0x6B545243), red) { return false; }
        green = red; blue = red;
    } else if space == 0x52474220 {
        if !icc_curve(es, icc_tag(es, 0x72545243), red) || !icc_curve(es, icc_tag(es, 0x67545243), green) || !icc_curve(es, icc_tag(es, 0x62545243), blue) { return false; }
        let names: i64[3] = [0x7258595A, 0x6758595A, 0x6258595A];
        // From the profile's white (D50) to the primaries of sRGB.
        let back: f64[9] = [3.1341359, -1.6172206, -0.4906860, -0.9787684, 1.9161415, 0.0334540, 0.0719453, -0.2289914, 1.4052427];
        for i in 3 {
            let at = icc_tag(es, names[i]);
            if at < 0 || at + 20 > es.icc.len { return false; }
            for j in 3 {
                var sum = 0.0;
                for k in 3 { sum += back[j * 3 + k] * icc_fixed(es, at + 8 + k * 4); }
                m[j * 3 + i] = sum;
            }
        }
    } else { return false; }
    let pic = es.imgs[id];
    // Leave a picture that is in sRGB, or nearly, as it is.
    var same = true;
    for i in 9 { if abs_f(m[i] - (if i % 4 == 0 { 1.0 } else { 0.0 })) > 0.003 { same = false; } }
    for i in 256 { if abs_i(wide_coded(red[i]) - i) > 1 || abs_i(wide_coded(green[i]) - i) > 1 || abs_i(wide_coded(blue[i]) - i) > 1 { same = false; } }
    if same { return false; }
    var last: i64 = -1;
    var r: i64 = 0; var g: i64 = 0; var b: i64 = 0;
    // The coded value of 4096 steps of brightness, by its root.
    var coded: u8[4097] = [0; 4097];
    for i in 4097 { let v = (i as f64) / 4096.0; coded[i] = wide_coded(v * v) as! u8; }
    for i in pic.w * pic.h {
        let at = pic.at + i * 4;
        let r0_ = es.ipix[at] as i64; let g0_ = es.ipix[at + 1] as i64; let b0_ = es.ipix[at + 2] as i64;
        let key = (r0_ * 256 + g0_) * 256 + b0_;
        if key != last {
            last = key;
            let x = red[r0_]; let y = green[g0_]; let z = blue[b0_];
            r = icc_step(m[0] * x + m[1] * y + m[2] * z); g = icc_step(m[3] * x + m[4] * y + m[5] * z); b = icc_step(m[6] * x + m[7] * y + m[8] * z);
        }
        es.ipix[at] = coded[r]; es.ipix[at + 1] = coded[g]; es.ipix[at + 2] = coded[b];
    }
    return true;
}
fn icc_step(v: f64) -> i64 { return if v > 0.0 { (min(1.0, sqrt(v)) * 4096.0 + 0.5) as! i64 } else { 0 }; }
// ------------------------------------------------------------- BMP and icons
fn src32(es: const Es&, at: i64) -> i64 { return if at + 4 <= es.isrc.len { le16(es, at) + le16(es, at + 2) * 65536 } else { 0 }; }
fn signed32(v: i64) -> i64 { return if v >= 2147483648 { v - 4294967296 } else { v }; }
// The part of v under a mask, as 0 to 255.
fn bmp_masked(v: i64, mask: i64) -> i64 {
    if mask == 0 { return 0; }
    var low: i64 = 1;
    while mask & low == 0 { low *= 2; }
    return (v & mask) / low * 255 / (mask / low);
}
// A picture whose header starts at `head` and whose pixels start at `body`, or
// right after the palette when that is 0. An icon's says twice its height: a
// mask of what is left out follows its colours.
fn bmp_decode(es: Es&, reuse: i64, head: i64, body: i64, icon: bool) -> i64 {
    let size = src32(es, head);
    if size < 12 || head + size > es.isrc.len || size > 1000 { return -1; }
    let old = size < 40;
    let w = if old { le16(es, head + 4) } else { signed32(src32(es, head + 4)) };
    var h = if old { le16(es, head + 6) } else { signed32(src32(es, head + 8)) };
    let down = h < 0;
    if down { h = -h; }
    if icon { h = h / 2; }
    let bits = if old { le16(es, head + 10) } else { le16(es, head + 14) };
    let how = if old { 0 } else { src32(es, head + 16) };
    if w < 1 || h < 1 || w > 65535 || h > 65535 || w * h > 100000000 { return -1; }
    if !(bits == 1 || bits == 4 || bits == 8 || bits == 16 || bits == 24 || bits == 32) { return -1; }
    if !(how == 0 || how == 1 && bits == 8 || how == 2 && bits == 4 || (how == 3 || how == 6) && (bits == 16 || bits == 32)) { return -1; }
    if (how == 1 || how == 2) && down { return -1; }
    var masks: i64[4] = if bits == 16 { [0x7C00, 0x3E0, 0x1F, 0] } else { [0xFF0000, 0xFF00, 0xFF, 0xFF000000] };
    var at = head + size;
    if how == 3 || how == 6 {
        for i in 3 { masks[i] = src32(es, head + 40 + i * 4); }
        masks[3] = if size >= 56 || how == 6 { src32(es, head + 52) } else { 0 };
        if size == 40 { at += if how == 6 { 16 } else { 12 }; }
    }
    // Only an icon has opacity without saying where it is.
    else if !icon { masks[3] = 0; }
    let entry = if old { 3 } else { 4 };
    let pal = at;
    var colors: i64 = 0;
    if bits <= 8 {
        colors = if old { 0 } else { src32(es, head + 32) };
        if colors == 0 || colors > 1 << bits { colors = 1 << bits; }
        at += colors * entry;
    }
    if body > 0 { at = body; }
    let id = img_new(es, w, h, reuse);
    // Pixels past the end of the file leave the picture empty.
    if at >= es.isrc.len { return id; }
    let to = es.imgs[id].at;
    let row = (w * bits + 31) / 32 * 4;
    var seen = false;
    if how == 1 || how == 2 {
        var x: i64 = 0; var y: i64 = 0;
        while at + 1 < es.isrc.len && y < h {
            let n = es.isrc[at] as i64; let v = es.isrc[at + 1] as i64;
            at += 2;
            if n > 0 {
                for i in n {
                    let c = if how == 1 { v } else if i % 2 == 0 { v >> 4 } else { v & 15 };
                    bmp_dot(es, to, w, h, x, y, pal, entry, colors, c);
                    x += 1;
                }
            } else if v == 0 { x = 0; y += 1; }
            else if v == 1 { break; }
            else if v == 2 { if at + 1 >= es.isrc.len { break; } x += es.isrc[at] as i64; y += es.isrc[at + 1] as i64; at += 2; }
            else {
                let bytes = if how == 1 { v } else { (v + 1) / 2 };
                if at + bytes > es.isrc.len { break; }
                for i in v {
                    let b = es.isrc[at + (if how == 1 { i } else { i / 2 })] as i64;
                    bmp_dot(es, to, w, h, x, y, pal, entry, colors, if how == 1 { b } else if i % 2 == 0 { b >> 4 } else { b & 15 });
                    x += 1;
                }
                at += bytes + bytes % 2;
            }
        }
        return id;
    }
    for y in h {
        let line = at + y * row;
        if line + (w * bits + 7) / 8 > es.isrc.len { break; }
        let out = to + (if down { y } else { h - 1 - y }) * w * 4;
        for x in w {
            let p = out + x * 4;
            if bits <= 8 {
                let per = 8 / bits;
                let c = (es.isrc[line + x / per] as i64) >> (8 - bits - x % per * bits) & (1 << bits) - 1;
                bmp_dot(es, to, w, h, x, if down { h - 1 - y } else { y }, pal, entry, colors, c);
            } else if bits == 24 {
                let s = line + x * 3;
                es.ipix[p] = es.isrc[s + 2]; es.ipix[p + 1] = es.isrc[s + 1]; es.ipix[p + 2] = es.isrc[s]; es.ipix[p + 3] = 255;
            } else {
                let v = if bits == 16 { le16(es, line + x * 2) } else { src32(es, line + x * 4) };
                let a = bmp_masked(v, masks[3]);
                if a != 0 { seen = true; }
                put_px(es, p, bmp_masked(v, masks[0]), bmp_masked(v, masks[1]), bmp_masked(v, masks[2]), a);
            }
        }
    }
    // No opacity anywhere means that nobody said it.
    if (bits == 16 || bits == 32) && !seen { for i in w * h { es.ipix[to + i * 4 + 3] = 255; } }
    if icon && !(bits == 32 && seen) {
        let mask = at + row * h; let wide = (w + 31) / 32 * 4;
        for y in h {
            let line = mask + y * wide;
            if line + wide > es.isrc.len { break; }
            for x in w { if ((es.isrc[line + x / 8] as i64) >> (7 - x % 8) & 1) != 0 { put_px(es, to + ((h - 1 - y) * w + x) * 4, 0, 0, 0, 0); } }
        }
    }
    return id;
}
// Pixel (x, y), counted from below, gets colour c of the palette.
fn bmp_dot(es: Es&, to: i64, w: i64, h: i64, x: i64, y: i64, pal: i64, entry: i64, colors: i64, c: i64) {
    if x >= w || y >= h { return; }
    let s = pal + c * entry;
    let known = c < colors && s + 3 <= es.isrc.len;
    let r = if known { es.isrc[s + 2] as i64 } else { 0 }; let g = if known { es.isrc[s + 1] as i64 } else { 0 }; let b = if known { es.isrc[s] as i64 } else { 0 };
    put_px(es, to + ((h - 1 - y) * w + x) * 4, r, g, b, 255);
}
// The largest picture of an icon, with the most colours.
fn ico_decode(es: Es&, reuse: i64) -> i64 {
    var best: i64 = -1; var score: i64 = -1;
    for i in le16(es, 4) {
        let e = 6 + i * 16;
        if e + 16 > es.isrc.len { break; }
        let w = es.isrc[e] as i64; let h = es.isrc[e + 1] as i64;
        let s = (if w == 0 { 256 } else { w }) * (if h == 0 { 256 } else { h }) * 256 + le16(es, e + 6);
        if s > score { score = s; best = e; }
    }
    if best < 0 { return -1; }
    let at = src32(es, best + 12); let len = min(src32(es, best + 8), es.isrc.len - at);
    if len < 16 { return -1; }
    if src_is(es, at + 1, "PNG\r\n") {
        for i in len { es.isrc[i] = es.isrc[at + i]; }
        es.isrc.resize(len);
        return png_decode(es, reuse, true);
    }
    return bmp_decode(es, reuse, at, 0, true);
}
fn image_decode_frame(es: Es&, reuse: i64, index: i64, planar: bool) -> i64 {
    if src_is(es, 1, "PNG\r\n") { return png_decode(es, reuse, !planar); }
    if src_is(es, 0, "GIF8") { return gif_decode(es, reuse, index); }
    if es.isrc.len > 4 && es.isrc[0] == 0xFF && es.isrc[1] == 0xD8 { return jpeg_decode(es, reuse, planar); }
    if src_is(es, 0, "RIFF") { return webp_decode(es, reuse, planar); }
    if src_is(es, 4, "ftyp") { return if avif_kind(es) > 0 { avif_decode(es, reuse) } else { -1 }; }
    if es.isrc.len > 26 && src_is(es, 0, "BM") { return bmp_decode(es, reuse, 14, src32(es, 10), false); }
    if es.isrc.len > 22 && es.isrc[0] == 0 && es.isrc[1] == 0 && (es.isrc[2] == 1 || es.isrc[2] == 2) && es.isrc[3] == 0 { return ico_decode(es, reuse); }
    return -1;
}


// Draw a packed, uncropped VideoFrame into a fresh bitmap. Do color
// conversion, rotation and mirroring together, without staging RGBA rows.
fn frame_sample(es: const Es&, at: i64, unit: i64) -> f64 {
    let v = es.bytes[at] as i64;
    if unit == 1 { return v as f64; }
    return (v + (es.bytes[at + 1] as i64) * 256) as f64;
}
fn frame_byte(value: f64) -> i64 {
    let v = max(0.0, min(255.0, value));
    let n = v as! i64;
    if v == (n as f64) + 0.5 { return n + (n & 1); }
    return (v + 0.5) as! i64;
}
fn frame_display(es: Es&, img: i64, buf: i64, p: i64[10]) -> bool {
    if img < 0 || img >= es.imgs.len || es.objs[buf].cls != OC_BUFFER { return false; }
    let m = es.imgs[img];
    let w = p[0]; let h = p[1]; let turn = p[2]; let flip = p[3] != 0;
    let kind = p[4]; let depth = p[5]; let dx = p[6]; let dy = p[7];
    let matrix = p[8]; let full = p[9] != 0;
    if w <= 0 || h <= 0 || w > 32767 || h > 32767 || turn < 0 || turn > 3 { return false; }
    if (turn & 1) != 0 {
        if m.w != h || m.h != w { return false; }
    } else if m.w != w || m.h != h { return false; }
    if (depth != 8 && depth != 10 && depth != 12) || dx < 1 || dx > 2 || dy < 1 || dy > 2 { return false; }
    let src = es.objs[buf].a; let size = es.objs[buf].b;
    let unit = if depth > 8 { 2 } else { 1 };
    let cw = (w + dx - 1) / dx; let ch = (h + dy - 1) / dy;
    if kind == 0 {
        if size < (w * h + 2 * cw * ch) * unit { return false; }
    } else if size < w * h * 4 { return false; }
    let scale = (1 << (depth - 8)) as f64;
    let maximum = 256.0 * scale - 1.0;
    let black = if full { 0.0 } else { 16.0 * scale };
    let ys = if full { 255.0 / maximum } else { 255.0 / (219.0 * scale) };
    let cs = if full { ys } else { 255.0 / (224.0 * scale) };
    let mid = 128.0 * scale;
    let kr = if matrix == 9 { 0.2627 } else if matrix == 6 { 0.299 } else { 0.2126 };
    let kb = if matrix == 9 { 0.0593 } else if matrix == 6 { 0.114 } else { 0.0722 };
    for y in h { for x in w {
        var u = x; var v = y;
        if turn == 1 { u = h - 1 - y; v = x; }
        else if turn == 2 { u = w - 1 - x; v = h - 1 - y; }
        else if turn == 3 { u = y; v = w - 1 - x; }
        if flip { u = m.w - 1 - u; }
        let to = m.at + (v * m.w + u) * 4;
        if kind != 0 {
            let at = src + (y * w + x) * 4;
            let r = if kind == 2 || kind == 4 { 2 } else { 0 };
            let a = if kind >= 3 { 255 } else { es.bytes[at + 3] as i64 };
            if a != 0 { put_px(es, to, es.bytes[at + r] as i64, es.bytes[at + 1] as i64, es.bytes[at + 2 - r] as i64, a); }
        } else {
            let l = frame_sample(es, src + (y * w + x) * unit, unit);
            let at = src + (w * h + y / dy * cw + x / dx) * unit;
            let cb = frame_sample(es, at, unit); let cr = frame_sample(es, at + cw * ch * unit, unit);
            if matrix == 0 {
                put_px(es, to, frame_byte(cr * ys), frame_byte(l * ys), frame_byte(cb * ys), 255);
            } else {
                let yy = (l - black) * ys;
                let red = yy + 2.0 * (1.0 - kr) * (cr - mid) * cs;
                let blue = yy + 2.0 * (1.0 - kb) * (cb - mid) * cs;
                let green = (yy - kr * red - kb * blue) / (1.0 - kr - kb);
                put_px(es, to, frame_byte(red), frame_byte(green), frame_byte(blue), 255);
            }
        }
    } }
    return true;
}

// ------------------------------------------------------------ JPEG encoder
// Pixels come from es.fb, es.pw x es.ph x 3.
const Q_LUMA: i64[64] = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const Q_CHROMA: i64[64] = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];
// Adds the low n bits of v, at most 32, to the scan. Fewer than 32 wait in b.
inline fn jw(es: Es&, b: BitIn&, v: i64, n: i64) {
    b.acc = (b.acc << n) | v;
    b.n += n;
    if b.n >= 32 { b.n -= 32; jword(es, b.acc >> b.n); }
}
fn jword(es: Es&, v: i64) {
    let x = v & 0xFFFFFFFF;
    // no byte is 0xFF
    if (((x ^ 0xFFFFFFFF) - 0x01010101) & x & 0x80808080) == 0 { binary::write_u32be(es.zout, x as! u32); return; }
    for i in 4 { jbyte(es, x >> (24 - i * 8)); }
}
fn jbyte(es: Es&, v: i64) { es.zout.push(v as! u8); if (v & 255) == 255 { es.zout.push(0); } }
fn jmark(es: Es&, m: i64, len: i64) { es.zout.push(0xFF); es.zout.push(m as! u8); es.zout.push((len >> 8) as! u8); es.zout.push((len & 255) as! u8); }
inline fn bit_size(v: i64) -> i64 { return 64 - clz(abs_i(v) as! u64); }
fn hex_at(s: const u8[:], i: i64) -> i64 { return nibble(s[i * 2]) * 16 + nibble(s[i * 2 + 1]); }
fn nibble(c: u8) -> i64 { if c >= 'a' { return (c as i64) - 87; } return (c as i64) - 48; }
// Counts of codes by length, then the symbols, of the four standard tables.
const JT_DC0 = "00010501010101010100000000000000000102030405060708090a0b";
const JT_DC1 = "00030101010101010101010000000000000102030405060708090a0b";
const JT_AC0 = "0002010303020403050504040000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa";
const JT_AC1 = "00020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa";

// A standard table's codes into es.jcodes[256 * t..], each code * 32 + length,
// and its segment into the output.
fn jtable(es: Es&, t: i64, class: i64, s: const u8[:]) {
    let n = s.len / 2 - 16;
    jmark(es, 0xC4, n + 19);
    es.zout.push(class as! u8);
    for i in s.len / 2 { let v = hex_at(s, i); es.zout.push(v as! u8); }
    for i in 256 { es.jcodes.push(0); }
    var code: i64 = 0;
    var k: i64 = 16;
    for l in 16 {
        let count = hex_at(s, l);
        for i in count { es.jcodes[t * 256 + hex_at(s, k)] = code * 32 + l + 1; code += 1; k += 1; }
        code = code << 1;
    }
}
// Symbol `sym` of table t, then the n bits that stand for v.
inline fn jput(es: Es&, b: BitIn&, t: i64, sym: i64, v: i64, n: i64) {
    let c = es.jcodes[t * 256 + sym];
    jw(es, b, ((c >> 5) << n) | ((v + (v >> 63)) & ((1 << n) - 1)), (c & 31) + n);
}
// One pass of the fast transform of Arai, Agui and Nakajima. Output k comes
// out JSCALE[k] times as large as in the plain transform with factors 1.
const JSCALE: f64[8] = [1.0, 1.3870398453221475, 1.3065629648763766, 1.1758756024193588, 1.0, 0.7856949583871022, 0.541196100146197, 0.2758993792829431];
inline fn jforward(d: f64[64]&, at: i64, by: i64) {
    let v = d[at..at + by * 7 + 1];
    let i0 = v[0]; let i1 = v[by]; let i2 = v[by * 2]; let i3 = v[by * 3];
    let i4 = v[by * 4]; let i5 = v[by * 5]; let i6 = v[by * 6]; let i7 = v[by * 7];
    let a0 = i0 + i7; let a1 = i1 + i6; let a2 = i2 + i5; let a3 = i3 + i4;
    let b0 = i0 - i7; let b1 = i1 - i6; let b2 = i2 - i5; let b3 = i3 - i4;
    let c0 = a0 + a3; let c1 = a1 + a2; let c3 = a0 - a3;
    let e = (a1 - a2 + c3) * 0.7071067811865476;
    v[0] = c0 + c1; v[by * 4] = c0 - c1; v[by * 2] = c3 + e; v[by * 6] = c3 - e;
    let o0 = b3 + b2; let o1 = (b2 + b1) * 0.7071067811865476; let o2 = b1 + b0;
    let z = (o0 - o2) * 0.3826834323650898;
    let p = o0 * 0.541196100146197 + z; let q = o2 * 1.3065629648763766 + z;
    let r = b0 + o1; let s = b0 - o1;
    v[by * 5] = s + p; v[by * 3] = s - p; v[by] = r + q; v[by * 7] = r - q;
}
inline fn jround(v: f64) -> i64 { return if v < 0.0 { -((0.5 - v) as! i64) } else { (v + 0.5) as! i64 }; }
// Whether the 8 x 8 pixels at s are all of one colour.
fn jplain(s: const u8[:], stride: i64) -> bool {
    let a = binary::u64le(s, 0); let b = binary::u64le(s, 8); let c = binary::u64le(s, 16);
    if a != binary::u64le(s, 3) || b != binary::u64le(s, 11) || c != binary::u64le(s, 13) { return false; }
    for y in 1..8 {
        let r = s[y * stride..y * stride + 24];
        if binary::u64le(r, 0) != a || binary::u64le(r, 8) != b || binary::u64le(r, 16) != c { return false; }
    }
    return true;
}
// The first coefficient of a block, as the change from the one before.
fn jfirst(es: Es&, b: BitIn&, t: i64, v: i64, dc: i64&) {
    let d = v - dc;
    dc = v;
    let n = bit_size(d);
    jput(es, b, t * 2, n, d, n);
}
// The framebuffer as a JPEG file in es.zout.
fn jpeg_encode(es: Es&, quality: i64) {
    es.zout.clear();
    es.jcodes.clear();
    let q = max(1, min(100, quality));
    var scale = 200 - 2 * q;
    if q < 50 { scale = 5000 / q; }
    var quant: i64[128] = [1; 128];
    for i in 64 {
        quant[i] = max(1, min(255, (Q_LUMA[i] * scale + 50) / 100));
        quant[64 + i] = max(1, min(255, (Q_CHROMA[i] * scale + 50) / 100));
    }
    es.zout.push(0xFF); es.zout.push(0xD8);
    jmark(es, 0xE0, 16);
    es.zout.append("JFIF");
    let rest: u8[10] = [0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
    es.zout.append(rest[..]);
    for t in 2 {
        jmark(es, 0xDB, 67);
        es.zout.push(t as! u8);
        for i in 64 { es.zout.push(quant[t * 64 + ZIGZAG[i]] as! u8); }
    }
    jmark(es, 0xC0, 17);
    es.zout.push(8);
    es.zout.push((es.ph >> 8) as! u8); es.zout.push((es.ph & 255) as! u8);
    es.zout.push((es.pw >> 8) as! u8); es.zout.push((es.pw & 255) as! u8);
    es.zout.push(3);
    for c in 3 { es.zout.push((c + 1) as! u8); es.zout.push(0x11); es.zout.push((min(c, 1)) as! u8); }
    jtable(es, 0, 0x00, JT_DC0);
    jtable(es, 1, 0x10, JT_AC0);
    jtable(es, 2, 0x01, JT_DC1);
    jtable(es, 3, 0x11, JT_AC1);
    jmark(es, 0xDA, 12);
    let scan: u8[10] = [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0];
    es.zout.append(scan[..]);
    var b = BitIn { pos: 0, end: 0 };
    var dc: i64[3] = [0; 3];
    var px: f64[64][3] = [[0.0; 64]; 3];
    var edge: u8[192] = [0; 192];
    // what a coefficient is multiplied by
    var share: f64[128] = [0.0; 128];
    for t in 2 { for y in 8 { for x in 8 { share[t * 64 + y * 8 + x] = 1.0 / (quant[t * 64 + y * 8 + x] as f64 * 8.0 * JSCALE[y] * JSCALE[x]); } } }
    var by: i64 = 0;
    while by < es.ph {
        var bx: i64 = 0;
        while bx < es.pw {
            let inside = by + 8 <= es.ph && bx + 8 <= es.pw;
            // repeat the last column and row
            if !inside { for y in 8 { for x in 8 { for c in 3 { edge[(y * 8 + x) * 3 + c] = es.fb[(min(by + y, es.ph - 1) * es.pw + min(bx + x, es.pw - 1)) * 3 + c]; } } } }
            let stride = if inside { es.pw * 3 } else { 24 };
            let at = (by * es.pw + bx) * 3;
            let from = if inside { es.fb[at..at + stride * 7 + 24] } else { edge[..] };
            bx += 8;
            if jplain(from, stride) {
                let r = from[0] as f64; let g = from[1] as f64; let bl = from[2] as f64;
                jfirst(es, b, 0, jround((0.299 * r + 0.587 * g + 0.114 * bl - 128.0) * 64.0 * share[0]), dc[0]);
                jput(es, b, 1, 0, 0, 0);
                jfirst(es, b, 1, jround((-0.168736 * r - 0.331264 * g + 0.5 * bl) * 64.0 * share[64]), dc[1]);
                jput(es, b, 3, 0, 0, 0);
                jfirst(es, b, 1, jround((0.5 * r - 0.418688 * g - 0.081312 * bl) * 64.0 * share[64]), dc[2]);
                jput(es, b, 3, 0, 0, 0);
                continue;
            }
            var tint: i64 = 0; // 0 when every pixel is gray
            for y in 8 {
                let row = from[y * stride..y * stride + 24];
                for x in 8 {
                    let ri = row[x * 3] as i64; let gi = row[x * 3 + 1] as i64; let bi = row[x * 3 + 2] as i64;
                    tint = tint | (ri ^ gi) | (gi ^ bi);
                    let r = ri as f64; let g = gi as f64; let bl = bi as f64;
                    let k = y * 8 + x;
                    px[0][k] = 0.299 * r + 0.587 * g + 0.114 * bl - 128.0;
                    px[1][k] = -0.168736 * r - 0.331264 * g + 0.5 * bl;
                    px[2][k] = 0.5 * r - 0.418688 * g - 0.081312 * bl;
                }
            }
            for c in 3 {
                let t = min(c, 1);
                if c > 0 && tint == 0 { jfirst(es, b, 1, 0, dc[c]); jput(es, b, 3, 0, 0, 0); continue; }
                let d .= px[c];
                for y in 8 { jforward(d, y * 8, 1); }
                for x in 8 { jforward(d, x, 8); }
                let factor = share[t * 64..t * 64 + 64];
                jfirst(es, b, t, jround(d[0] * factor[0]), dc[c]);
                var run: i64 = 0;
                for i in 1..64 {
                    let z = ZIGZAG[i];
                    let f = d[z] * factor[z];
                    if f < 0.5 && f > -0.5 { run += 1; continue; }
                    while run > 15 { jput(es, b, t * 2 + 1, 0xF0, 0, 0); run -= 16; }
                    let v = jround(f);
                    let n = bit_size(v);
                    jput(es, b, t * 2 + 1, run * 16 + n, v, n);
                    run = 0;
                }
                if run > 0 { jput(es, b, t * 2 + 1, 0, 0, 0); }
            }
        }
        by += 8;
    }
    // the last bits, filled up with ones
    while b.n >= 8 { b.n -= 8; jbyte(es, b.acc >> b.n); }
    if b.n > 0 { jbyte(es, (b.acc << (8 - b.n)) | ((1 << (8 - b.n)) - 1)); }
    es.zout.push(0xFF); es.zout.push(0xD9);
}

// ------------------------------------------------------------ WebP encoder
// Lossless (VP8L): subtracted green, back references, one set of codes.
fn vbits(es: Es&, b: BitIn&, v: i64, n: i64) {
    b.acc = b.acc | (v << b.n);
    b.n += n;
    while b.n >= 8 { es.zout.push((b.acc & 255) as! u8); b.acc = b.acc >> 8; b.n -= 8; }
}
fn vprefix(v: i64) -> i64, i64, i64 {
    let d = v - 1;
    if d < 4 { return d, 0, 0; }
    var h: i64 = 0;
    while (d >> (h + 1)) > 0 { h += 1; }
    let extra = h - 1;
    return 2 * h + ((d >> (h - 1)) & 1), extra, d & ((1 << extra) - 1);
}
// Code lengths of at most 15 for the counts es.vcount[from..from + n], and
// the codes themselves (bit-reversed) into es.vcode, as code * 32 + length.
fn vcodes(es: Es&, from: i64, n: i64) {
    var div: i64 = 1;
    loop {
        es.vweight.clear(); es.vparent.clear();
        for i in n { var c = es.vcount[from + i]; if c > 0 { c = max(1, c / div); } es.vweight.push(c); es.vparent.push(-1); }
        // the two lightest trees join until one is left
        var live: i64 = 0;
        for i in n { if es.vweight[i] > 0 { live += 1; } }
        while live > 1 {
            var a: i64 = -1; var c: i64 = -1;
            for i in es.vweight.len {
                let w = es.vweight[i];
                if w <= 0 { continue; }
                if a < 0 || w < es.vweight[a] { c = a; a = i; }
                else if c < 0 || w < es.vweight[c] { c = i; }
            }
            let id = es.vweight.len;
            let sum = es.vweight[a] + es.vweight[c];
            es.vweight.push(sum);
            es.vparent.push(-1);
            es.vweight[a] = 0; es.vweight[c] = 0;
            es.vparent[a] = id; es.vparent[c] = id;
            live -= 1;
        }
        var deep: i64 = 0;
        es.hlen.clear();
        for i in n {
            var l: i64 = 0;
            var k = es.vparent[i];
            while k >= 0 { l += 1; k = es.vparent[k]; }
            es.hlen.push(l);
            deep = max(deep, l);
        }
        if deep <= 15 { break; }
        div = div * 4;
    }
    var code: i64 = 0;
    for l in 1..16 {
        for i in n { if es.hlen[i] == l {
            var rev: i64 = 0;
            for k in l { if ((code >> k) & 1) == 1 { rev = rev | (1 << (l - 1 - k)); } }
            es.vcode[from + i] = rev * 32 + l;
            code += 1;
        } }
        code = code << 1;
    }
}
fn vtable(es: Es&, b: BitIn&, from: i64, n: i64) {
    var used: i64 = 0;
    var one: i64 = 0;
    for i in n { es.vcode[from + i] = 0; if es.vcount[from + i] > 0 { used += 1; one = i; } }
    if used <= 1 && one < 256 {
        vbits(es, b, 1, 1); vbits(es, b, 0, 1); vbits(es, b, 1, 1); vbits(es, b, one, 8);
        return;
    }
    vcodes(es, from, n);
    // the lengths themselves, as sixteen 4-bit codes
    vbits(es, b, 0, 1);
    vbits(es, b, 15, 4);
    let order: i64[19] = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    for i in 19 { if order[i] < 16 { vbits(es, b, 4, 3); } else { vbits(es, b, 0, 3); } }
    vbits(es, b, 0, 1);
    for i in n {
        let l = es.hlen[i];
        vbits(es, b, ((l & 1) << 3) | ((l & 2) << 1) | ((l & 4) >> 1) | (l >> 3), 4);
    }
}
fn vput(es: Es&, b: BitIn&, at: i64) { let c = es.vcode[at]; vbits(es, b, c >> 5, c & 31); }
// The framebuffer, with alpha from es.fa when `alpha`, as a WebP in es.zout.
fn webp_encode(es: Es&, alpha: bool) {
    let n = es.pw * es.ph;
    // pixels as ARGB numbers after subtracting green
    es.vpix.clear();
    for i in n {
        let r = es.fb[i * 3] as i64; let g = es.fb[i * 3 + 1] as i64; let bl = es.fb[i * 3 + 2] as i64;
        var a: i64 = 255;
        if alpha { a = es.fa[i] as i64; }
        es.vpix.push(a * 16777216 + ((r - g) & 255) * 65536 + g * 256 + ((bl - g) & 255));
    }
    // tokens: a pixel, or -(length * 2^32 + distance)
    es.vtok.clear();
    es.zhash.clear();
    es.zhash.resize(65536, -1);
    es.vcount.clear(); es.vcode.clear();
    for i in 280 + 256 * 3 + 40 { es.vcount.push(0); es.vcode.push(0); }
    var i: i64 = 0;
    while i < n {
        var best: i64 = 0;
        var dist: i64 = 0;
        if i >= es.pw {
            let l = vmatch(es, i, i - es.pw, n);
            if l > 3 { best = l; dist = es.pw; }
        }
        if i > 0 && best < 4096 { let l = vmatch(es, i, i - 1, n); if l > 3 && l > best { best = l; dist = 1; } }
        if i + 1 < n {
            let h = ((es.vpix[i] * 2654435761 + es.vpix[i + 1] * 40503) >> 12) & 65535;
            let at = es.zhash[h] as i64;
            es.zhash[h] = i as i32;
            if at >= 0 && best < 4096 && i - at < 1000000 { let l = vmatch(es, i, at, n); if l > 3 && l > best { best = l; dist = i - at; } }
        }
        if best > 0 {
            es.vtok.push(-(best * 4294967296 + dist));
            let c, e, v = vprefix(best);
            let d, e2, v2 = vprefix(dist + 120);
            es.vcount[256 + c] = es.vcount[256 + c] + 1;
            es.vcount[1048 + d] = es.vcount[1048 + d] + 1;
            i += best;
        } else {
            let p = es.vpix[i];
            es.vtok.push(p);
            let g = (p >> 8) & 255; let r = 280 + ((p >> 16) & 255); let bl = 536 + (p & 255); let a = 792 + (p >> 24);
            es.vcount[g] = es.vcount[g] + 1; es.vcount[r] = es.vcount[r] + 1; es.vcount[bl] = es.vcount[bl] + 1; es.vcount[a] = es.vcount[a] + 1;
            i += 1;
        }
    }
    es.zout.clear();
    let head: u8[21] = ['R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'E', 'B', 'P', 'V', 'P', '8', 'L', 0, 0, 0, 0, 0x2F];
    es.zout.append(head[..]);
    var b = BitIn { pos: 0, end: 0 };
    vbits(es, b, es.pw - 1, 14);
    vbits(es, b, es.ph - 1, 14);
    if alpha { vbits(es, b, 1, 1); } else { vbits(es, b, 0, 1); }
    vbits(es, b, 0, 3);
    vbits(es, b, 1, 1); vbits(es, b, 2, 2); // subtract green
    vbits(es, b, 0, 1);
    vbits(es, b, 0, 1); // no colour cache
    vbits(es, b, 0, 1); // one set of codes
    vtable(es, b, 0, 280);
    vtable(es, b, 280, 256);
    vtable(es, b, 536, 256);
    vtable(es, b, 792, 256);
    vtable(es, b, 1048, 40);
    for t in es.vtok {
        if t >= 0 {
            vput(es, b, (t >> 8) & 255); vput(es, b, 280 + ((t >> 16) & 255)); vput(es, b, 536 + (t & 255)); vput(es, b, 792 + (t >> 24));
        } else {
            let x = -t;
            let c, e, v = vprefix(x / 4294967296);
            vput(es, b, 256 + c);
            vbits(es, b, v, e);
            let d, e2, v2 = vprefix(x % 4294967296 + 120);
            vput(es, b, 1048 + d);
            vbits(es, b, v2, e2);
        }
    }
    if b.n > 0 { vbits(es, b, 0, 8 - b.n); }
    let size = es.zout.len - 20;
    if es.zout.len % 2 == 1 { es.zout.push(0); }
    let whole = es.zout.len - 8;
    for k in 4 { es.zout[4 + k] = ((whole >> (8 * k)) & 255) as! u8; es.zout[16 + k] = ((size >> (8 * k)) & 255) as! u8; }
    es.vpix.clear(); es.vtok.clear();
}
fn vmatch(es: const Es&, i: i64, at: i64, n: i64) -> i64 {
    var l: i64 = 0;
    let lim = min(4096, n - i);
    while l < lim && es.vpix[at + l] == es.vpix[i + l] { l += 1; }
    return l;
}
