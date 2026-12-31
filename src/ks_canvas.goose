// Canvas: paths, strokes, paints and compositing, onto images (Es.imgs, four
// bytes a pixel, not multiplied by alpha). The interfaces are in
// web/9-canvas.js; what they pass is lists of numbers, kept in Es.cv_num while
// a call runs. A path is its commands one after the other: 0 x y moves, 1 x y
// draws a line, 2 and 3 curves with one and two control points, 4 closes, and
// 5 face glyph size x y draws a letter from the glyph cache at that pen.
import ks_paint;
import ks_svg;
import ks_bidi;
import ks_draw;
import ks_sandbox;

const CV_SOLID: i64 = 0;
const CV_LINEAR: i64 = 1;
const CV_RADIAL: i64 = 2;
const CV_CONIC: i64 = 3;
const CV_IMAGE: i64 = 4;
const CV_AREA: i64 = 1 << 24; // how many pixels are worked on at a time
const CV_BLUR: f64 = 532.0; // how far Chromium blurs at most, and the shadows of shapes and text
const CV_SHAPE_BLUR: f64 = 135.0;
const CV_SMOOTH: f64 = 0.92; // the cosine of the sharpest turn inside a curve

// Reads a list into Es.cv_num: where it starts, and how long it is.
fn cv_read(es: Es&, v: Val) -> i64, i64 {
    let from = es.cv_num.len;
    if v.k != VK_OBJ { return from, 0; }
    let n = es.objs[v.r].el_len;
    for i in n { let x = el_get(es, v.r, i); es.cv_num.push(if x.k == VK_NUM { x.n } else { 0.0 }); }
    return from, n;
}
fn cv_seg(es: Es&, x0: f64, y0: f64, x1: f64, y1: f64) { es.segs.push(x0); es.segs.push(y0); es.segs.push(x1); es.segs.push(y1); }
fn cv_steps(d: f64) -> i64 { return max(6, min(96, ceil_f(sqrt(d) * 1.6) as! i64)); }
fn cv_nan() -> f64 { let z = 0.0; return z / z; }
// How many numbers follow a command.
fn cv_args(op: f64) -> i64 {
    if op == 2.0 { return 4; }
    if op == 3.0 { return 6; }
    if op == 4.0 { return 0; }
    if op == 5.0 { return 5; }
    return 2;
}
// The path's edges as segments. (`close`: every subpath, as filling does;
// otherwise segments of x0 = NaN part the subpaths, with y0 = 1 when closed.)
fn cv_flatten(es: Es&, from: i64, n: i64, close: bool) {
    es.segs.clear();
    var i = from;
    var x = 0.0; var y = 0.0; var sx = 0.0; var sy = 0.0;
    var open = false;
    while i < from + n {
        let op = es.cv_num[i];
        let k = cv_args(op);
        if i + k >= from + n { break; }
        if op == 0.0 {
            if open {
                if close { cv_seg(es, x, y, sx, sy); } else { cv_seg(es, cv_nan(), 0.0, 0.0, 0.0); }
            }
            x = es.cv_num[i + 1]; y = es.cv_num[i + 2];
            sx = x; sy = y;
            open = true;
        } else if op == 1.0 {
            let a = es.cv_num[i + 1]; let b = es.cv_num[i + 2];
            cv_seg(es, x, y, a, b);
            x = a; y = b;
        } else if op == 4.0 {
            cv_seg(es, x, y, sx, sy);
            x = sx; y = sy;
            if !close { cv_seg(es, cv_nan(), 1.0, 0.0, 0.0); }
            // what follows without a move starts here again
            open = false;
            if i + 1 < from + n && es.cv_num[i + 1] != 0.0 { open = true; }
        } else if op == 5.0 {
            // has no edges: cv_letters looks after it
        } else {
            let a = es.cv_num[i + 1]; let b = es.cv_num[i + 2]; let c = es.cv_num[i + 3]; let d = es.cv_num[i + 4];
            var e = c; var f = d;
            var len = abs_f(a - x) + abs_f(b - y) + abs_f(c - a) + abs_f(d - b);
            if op == 3.0 { e = es.cv_num[i + 5]; f = es.cv_num[i + 6]; len += abs_f(e - c) + abs_f(f - d); }
            var m = cv_steps(len);
            if len == 0.0 { m = 0; }
            // a stroke starts and ends in the curve's own direction
            if !close && m > 0 { m += 2; }
            var px = x; var py = y;
            for s in 1..m + 1 {
                var t = (s as f64) / (m as f64);
                if !close {
                    t = ((s - 1) as f64) / ((m - 2) as f64);
                    if s == 1 { t = 0.0005; } else if s == m - 1 { t = 0.9995; } else if s == m { t = 1.0; }
                }
                let u = 1.0 - t;
                var qx = u * u * x + 2.0 * u * t * a + t * t * c;
                var qy = u * u * y + 2.0 * u * t * b + t * t * d;
                if op == 3.0 {
                    qx = u * u * u * x + 3.0 * u * u * t * a + 3.0 * u * t * t * c + t * t * t * e;
                    qy = u * u * u * y + 3.0 * u * u * t * b + 3.0 * u * t * t * d + t * t * t * f;
                }
                cv_seg(es, px, py, qx, qy);
                px = qx; py = qy;
            }
            x = e; y = f;
        }
        i += k + 1;
    }
    if open { if close { cv_seg(es, x, y, sx, sy); } else { cv_seg(es, cv_nan(), 0.0, 0.0, 0.0); } }
}
// How much of each pixel of the w x h region at (x0, y0) the segments' inside
// covers, pushed onto Es.cv_cov (or multiplied with its last part).
fn cv_cover(es: Es&, x0: f64, y0: f64, w: i64, h: i64, evenodd: bool, also: bool) { cv_cover_part(es, x0, y0, w, 0, 0, w, h, evenodd, also); }
// The same for the columns l..r and rows t..b of a region w wide, with the
// numbers that the whole region would have there.
fn cv_cover_part(es: Es&, x0: f64, y0: f64, w: i64, l: i64, t: i64, r: i64, b: i64, evenodd: bool, also: bool) {
    let rows = max(1, CV_AREA / 4 / (w + 2));
    let from = es.cv_cov.len - (r - l) * (b - t);
    var top = t;
    while top < b {
        let end = min(b, top + rows);
        cv_cover_rows(es, x0, y0, w, l, top, r, end, evenodd, also, from + (top - t) * (r - l));
        top = end;
    }
}
// Some of its rows. What they are multiplied with starts at Es.cv_cov[at].
fn cv_cover_rows(es: Es&, x0: f64, y0: f64, w: i64, l: i64, t: i64, r: i64, b: i64, evenodd: bool, also: bool, at: i64) {
    let row = w + 2;
    let n = r - l;
    let start = if also { at } else { es.cv_cov.len };
    if !also { es.cv_cov.resize(start + n * (b - t), 0.0); }
    let cov = es.cv_cov[start..start + n * (b - t)];
    cv_edges(es, x0, y0, row, t, b);
    for y in b - t {
        let line = es.cv_rows[y * row..(y + 1) * row];
        let out_ = cov[y * n..(y + 1) * n];
        var run = cv_first_run(es, line, y, l);
        if also { out_[0..min(n, run.end - l)].fill(0.0); }
        while run.end < r {
            cv_next_run(line, run, r, evenodd);
            let part = out_[run.from - l..run.end - l];
            if !also { if run.cover > 0.0 { part.fill(run.cover); } }
            else if run.cover <= 0.0 { part.fill(0.0); }
            else if run.cover != 1.0 { for x in part.len { part[x] = part[x] * run.cover; } }
        }
        cv_row_done(line, run);
    }
}
// Adds up the edges in Es.segs for the rows t..b, `row` numbers each, into
// Es.cv_rows. Only what an edge touches is looked at and cleared again: the
// box around a thin line is mostly empty.
fn cv_edges(es: Es&, x0: f64, y0: f64, row: i64, t: i64, b: i64) {
    let size = row * (b - t);
    if es.cv_rows.len < size { es.cv_rows.resize(size, 0.0); }
    es.cv_spans.clear();
    for y in b - t { es.cv_spans.push(row); es.cv_spans.push(-1); }
    let acc = es.cv_rows[0..size]; let spans = es.cv_spans[..];
    var i: i64 = 0;
    while i < es.segs.len {
        acc_edge(acc, spans, row, t, b, es.segs[i] - x0, es.segs[i + 1] - y0, es.segs[i + 2] - x0, es.segs[i + 3] - y0);
        i += 4;
    }
}
// Neighbours in a row of Es.cv_rows that are covered alike: from..end. lo and hi
// are the first and last number that isn't zero there.
struct CvRun { from: i64 = 0, end: i64 = 0, cover: f64 = 0.0, sum: f64 = 0.0, lo: i64 = 0, hi: i64 = -1 }
// What comes before the first edge from l on, where nothing is covered.
fn cv_first_run(es: const Es&, line: const f64[:], y: i64, l: i64) -> CvRun {
    var run = CvRun { lo: es.cv_spans[y * 2], hi: es.cv_spans[y * 2 + 1] };
    for x in run.lo..min(l, run.hi + 1) { run.sum += line[x]; }
    run.end = max(l, run.lo);
    return run;
}
fn cv_next_run(line: const f64[:], run: CvRun&, r: i64, evenodd: bool) {
    run.from = run.end;
    if run.from <= run.hi { run.sum += line[run.from]; }
    let stop = min(r, run.hi + 1);
    var x = run.from + 1;
    while x < stop && line[x] == 0.0 { x += 1; }
    run.end = if x > run.hi { r } else { x };
    var c = abs_f(run.sum);
    if evenodd { c = c - 2.0 * floor(c / 2.0); if c > 1.0 { c = 2.0 - c; } }
    else { c = min(c, 1.0); }
    if c < 0.0005 { c = 0.0; }
    run.cover = c;
}
fn cv_row_done(line: f64[:], run: const CvRun&) { if run.lo <= run.hi { line[run.lo..run.hi + 1].fill(0.0); } }
// The pictures of the letters in the path at Es.cv_num[from..from + n], moved by
// (dx, dy), as three numbers each at the end of Es.cv_num: which, and where its
// corner goes. They are at quarters of a pixel across and at whole ones down, as
// in Chromium. How many there are.
fn cv_letters(es: Es&, from: i64, n: i64, dx: f64, dy: f64) -> i64 {
    var many: i64 = 0;
    var i = from;
    while i < from + n {
        let op = es.cv_num[i];
        if op == 5.0 && i + 5 < from + n {
            let x = es.cv_num[i + 4] + dx; let y = es.cv_num[i + 5] + dy;
            if abs_f(x) < 1.0e8 && abs_f(y) < 1.0e8 {
                let quarters = r0(x * 4.0);
                let left = floor(quarters / 4.0);
                let picture = glyph_image(es, es.cv_num[i + 1] as! i64, es.cv_num[i + 2] as! i64, es.cv_num[i + 3], (quarters - left * 4.0) as! i64);
                let m = es.gimgs[picture];
                if m.w > 0 {
                    es.cv_num.push(picture as f64);
                    es.cv_num.push(left + (m.left as f64));
                    es.cv_num.push(r0(y) - (m.top as f64));
                    many += 1;
                }
            }
        }
        i += cv_args(op) + 1;
    }
    return many;
}
// Adds letters from cv_letters to the w x h numbers at the end of Es.cv_cov,
// whose corner is the pixel (x0, y0).
fn cv_cover_letters(es: Es&, from: i64, many: i64, x0: i64, y0: i64, w: i64, h: i64) {
    let at = es.cv_cov.len - w * h;
    for i in many {
        let m = es.gimgs[es.cv_num[from + i * 3] as! i64];
        let x = (es.cv_num[from + i * 3 + 1] as! i64) - x0; let y = (es.cv_num[from + i * 3 + 2] as! i64) - y0;
        for yy in max(0, -y)..min(m.h, h - y) { for xx in max(0, -x)..min(m.w, w - x) {
            let ink = es.gcov[m.at + yy * m.w + xx];
            if ink == 0 { continue; }
            let k = at + (y + yy) * w + x + xx;
            let there = es.cv_cov[k];
            es.cv_cov[k] = there + (1.0 - there) * (ink as f64) / 255.0;
        } }
    }
}
// The colour at paint position t: red, green, blue and alpha, not multiplied.
fn cv_stop(es: const Es&, from: i64, n: i64, t: f64) -> f64, f64, f64, f64 {
    let k = n / 5;
    if k == 0 { return 0.0, 0.0, 0.0, 0.0; }
    var i: i64 = 0;
    while i < k && es.cv_num[from + i * 5] <= t { i += 1; }
    if i == 0 { return es.cv_num[from + 1], es.cv_num[from + 2], es.cv_num[from + 3], es.cv_num[from + 4]; }
    let a = from + (i - 1) * 5;
    if i == k { return es.cv_num[a + 1], es.cv_num[a + 2], es.cv_num[a + 3], es.cv_num[a + 4]; }
    let b = a + 5;
    let f = (t - es.cv_num[a]) / (es.cv_num[b] - es.cv_num[a]);
    let g = 1.0 - f;
    return es.cv_num[a + 1] * g + es.cv_num[b + 1] * f, es.cv_num[a + 2] * g + es.cv_num[b + 2] * f, es.cv_num[a + 3] * g + es.cv_num[b + 3] * f, es.cv_num[a + 4] * g + es.cv_num[b + 4] * f;
}
fn cv_wrap(v: i64, n: i64, again: bool) -> i64 {
    if v >= 0 && v < n { return v; }
    if !again { return -1; }
    let m = v % n;
    if m < 0 { return m + n; }
    return m;
}
// The paint's colour at the device point (x, y), multiplied by its alpha.
// q: [kind, alpha, operation, rule, device to paint matrix (6), what the kind needs].
fn cv_paint(es: const Es&, q: i64, stops: i64, n_stops: i64, dx: f64, dy: f64, source: i64) -> f64, f64, f64, f64 {
    let kind = es.cv_num[q] as! i64;
    let o = q + 10;
    if kind == CV_SOLID { let a = es.cv_num[o + 3]; return es.cv_num[o] * a, es.cv_num[o + 1] * a, es.cv_num[o + 2] * a, a; }
    let x = es.cv_num[q + 4] * dx + es.cv_num[q + 6] * dy + es.cv_num[q + 8];
    let y = es.cv_num[q + 5] * dx + es.cv_num[q + 7] * dy + es.cv_num[q + 9];
    if kind == CV_IMAGE {
        // [image, across, down, smooth, part (4), filling]
        let m = es.imgs[es.cv_num[o] as! i64];
        let fill = es.cv_num[o + 8] != 0.0;  // stay inside the part, to its edges
        let rx = es.cv_num[o + 1] != 0.0; let ry = es.cv_num[o + 2] != 0.0;
        let lx = es.cv_num[o + 4] as! i64; let ly = es.cv_num[o + 5] as! i64;
        let hx = (es.cv_num[o + 4] + es.cv_num[o + 6]) as! i64; let hy = (es.cv_num[o + 5] + es.cv_num[o + 7]) as! i64;
        if m.w < 1 || m.h < 1 { return 0.0, 0.0, 0.0, 0.0; }
        let kx = sqrt(es.cv_num[q + 4] * es.cv_num[q + 4] + es.cv_num[q + 5] * es.cv_num[q + 5]);
        let ky = sqrt(es.cv_num[q + 6] * es.cv_num[q + 6] + es.cv_num[q + 7] * es.cv_num[q + 7]);
        let smooth = es.cv_num[o + 3] != 0.0;
        var r = 0.0; var g = 0.0; var b = 0.0; var a = 0.0;
        var grid: i64 = 1;
        if smooth && max(kx, ky) > 1.0 { grid = min(8, ceil_f(max(kx, ky)) as! i64); }
        for j in grid { for i in grid {
            let ox = ((i as f64) + 0.5) / (grid as f64) - 0.5; let oy = ((j as f64) + 0.5) / (grid as f64) - 0.5;
            let u = x + ox * es.cv_num[q + 4] + oy * es.cv_num[q + 6];
            let v = y + ox * es.cv_num[q + 5] + oy * es.cv_num[q + 7];
            let soft = smooth && grid == 1;
            // Right between two pixels the first one counts.
            var fu = floor(u - 0.00001); var fv = floor(v - 0.00001);
            if soft { fu = floor(u - 0.5); fv = floor(v - 0.5); }
            if abs_f(fu) > 1.0e9 || abs_f(fv) > 1.0e9 { continue; }
            let pts: i64 = if soft { 4 } else { 1 };
            for c in pts {
                var w = 1.0;
                if soft {
                    let wx = u - 0.5 - fu; let wy = v - 0.5 - fv;
                    w = (if (c & 1) == 0 { 1.0 - wx } else { wx }) * (if (c >> 1) == 0 { 1.0 - wy } else { wy });
                    if w < 0.0001 { continue; }
                }
                var sx = (fu as! i64) + (c & 1); var sy = (fv as! i64) + (c >> 1);
                if fill { sx = max(lx, min(hx - 1, sx)); sy = max(ly, min(hy - 1, sy)); if sx < 0 || sy < 0 || sx >= m.w || sy >= m.h { continue; } }
                else { sx = cv_wrap(sx, m.w, rx); sy = cv_wrap(sy, m.h, ry); if sx < 0 || sy < 0 { continue; } }
                if source >= 0 {
                    let pos = source + (sy * m.w + sx) * 16;
                    let pa = w * typed_read_num(es, pos + 12, TK_F32);
                    r += pa * typed_read_num(es, pos, TK_F32);
                    g += pa * typed_read_num(es, pos + 4, TK_F32);
                    b += pa * typed_read_num(es, pos + 8, TK_F32);
                    a += pa;
                } else {
                    let at = m.at + (sy * m.w + sx) * 4;
                    let pa = w * (es.ipix[at + 3] as f64) / 255.0;
                    r += pa * (es.ipix[at] as f64) / 255.0; g += pa * (es.ipix[at + 1] as f64) / 255.0; b += pa * (es.ipix[at + 2] as f64) / 255.0; a += pa;
                }
            }
        } }
        let k = 1.0 / ((grid * grid) as f64);
        return r * k, g * k, b * k, a * k;
    }
    let t = cv_place(es, q, x, y);
    if t != t { return 0.0, 0.0, 0.0, 0.0; }
    let r, g, b, a = cv_stop(es, stops, n_stops, t);
    return r * a, g * a, b * a, a;
}
// How far along the gradient at Es.cv_num[q] a point is, or NaN where it has none.
fn cv_place(es: const Es&, q: i64, x: f64, y: f64) -> f64 {
    let kind = es.cv_num[q] as! i64;
    let o = q + 10;
    var t = 0.0;
    if kind == CV_LINEAR {
        let gx = es.cv_num[o + 2] - es.cv_num[o]; let gy = es.cv_num[o + 3] - es.cv_num[o + 1];
        let l = gx * gx + gy * gy;
        if l == 0.0 { return cv_nan(); }
        t = ((x - es.cv_num[o]) * gx + (y - es.cv_num[o + 1]) * gy) / l;
    } else if kind == CV_RADIAL {
        let x0 = es.cv_num[o]; let y0 = es.cv_num[o + 1]; let r0_ = es.cv_num[o + 2];
        let cx = es.cv_num[o + 3] - x0; let cy = es.cv_num[o + 4] - y0; let dr = es.cv_num[o + 5] - r0_;
        if cx == 0.0 && cy == 0.0 && dr == 0.0 { return cv_nan(); }
        let px = x - x0; let py = y - y0;
        // the largest t whose circle passes here, with a radius that is not negative
        let a = cx * cx + cy * cy - dr * dr;
        let b = px * cx + py * cy + r0_ * dr;
        let c = px * px + py * py - r0_ * r0_;
        var ok = false;
        if abs_f(a) < 0.0000001 {
            if b != 0.0 { t = c / (2.0 * b); ok = r0_ + t * dr >= 0.0; }
        } else {
            let d = b * b - a * c;
            if d >= 0.0 {
                let s = sqrt(d);
                let t1 = max((b + s) / a, (b - s) / a); let t2 = min((b + s) / a, (b - s) / a);
                if r0_ + t1 * dr >= 0.0 { t = t1; ok = true; } else if r0_ + t2 * dr >= 0.0 { t = t2; ok = true; }
            }
        }
        if !ok { return cv_nan(); }
    } else {
        t = (m_atan2(y - es.cv_num[o + 2], x - es.cv_num[o + 1]) - es.cv_num[o]) / 6.283185307179586;
        t = t - floor(t);
    }
    return t;
}
// A gradient that is painted over what is there. Large ones have far more
// pixels than colours, so they go by steps (ks_draw) where they are opaque.
// Coverage starts at Es.cv_cov[body], what the clips let through at [clip].
fn cv_gradient(es: Es&, m: Img, q: i64, stops: i64, n_stops: i64, alpha: f64, x0: i64, y0: i64, w: i64, h: i64, body: i64, clip: i64) {
    let kind = es.cv_num[q] as! i64;
    let turns = kind == CV_CONIC;
    var opaque = false;
    for i in 1..n_stops / 5 { if min(es.cv_num[stops + i * 5 - 1], es.cv_num[stops + i * 5 + 4]) >= 1.0 { opaque = true; } }
    // its matrix, and up to four of its own numbers
    var p: f64[10] = [0.0; 10];
    for i in min(10, es.cv_num.len - q - 4) { p[i] = es.cv_num[q + 4 + i]; }
    let near = opaque && turns && abs_f(p[6]) < 1.0e4;
    var lo = 0.0; var hi = 1.0;
    if n_stops >= 5 && !turns { lo = es.cv_num[stops]; hi = es.cv_num[stops + (n_stops / 5 - 1) * 5]; }
    var steps = steps_new(lo, hi, 1.0, if near { TURN_SLACK } else { 0.0 }, if opaque { w * h } else { 0 });
    let count = steps.n as f64; let scale = steps.scale;
    let before = cv_even(es, stops, n_stops, lo - 2.0, lo - 1.0); let after = cv_even(es, stops, n_stops, hi + 1.0, hi + 2.0);
    let gx = p[8] - p[6]; let gy = p[9] - p[7]; let l = gx * gx + gy * gy;
    var places: f64[>..] = [];
    places.resize(w, 0.0);
    for y in h {
        let cover = es.cv_cov[body + y * w..body + (y + 1) * w];
        var from: i64 = 0; var to = w;
        while from < to && cover[from] <= 0.0 { from += 1; }
        while to > from && cover[to - 1] <= 0.0 { to -= 1; }
        let dy = ((y0 + y) as f64) + 0.5;
        let ux = p[2] * dy; let vx = p[3] * dy;
        if kind == CV_LINEAR {
            // as cv_place does it
            for x in from..to {
                let dx = ((x0 + x) as f64) + 0.5;
                places[x] = ((p[0] * dx + ux + p[4] - p[6]) * gx + (p[1] * dx + vx + p[5] - p[7]) * gy) / l;
            }
        } else if !near {
            for x in from..to {
                let dx = ((x0 + x) as f64) + 0.5;
                places[x] = cv_place(es, q, p[0] * dx + ux + p[4], p[1] * dx + vx + p[5]);
            }
        }
        let row = m.at + ((y0 + y) * m.w + x0) * 4;
        for x in from..to {
            let k = cover[x] * alpha;
            if k <= 0.0 { continue; }
            let c = if clip >= 0 { es.cv_cov[clip + y * w + x] } else { 1.0 };
            if c <= 0.0 { continue; }
            var t = 0.0;
            if near { let dx = ((x0 + x) as f64) + 0.5; t = turn_near(p[1] * dx + vx + p[5] - p[8], p[7] - (p[0] * dx + ux + p[4]), p[6]); }
            else { t = places[x]; }
            let at = row + x * 4;
            var one = STEP_MIXED;
            let place = (t - lo) * scale;
            if !(k > 0.9999999999 && c > 0.9999999999) { }
            else if place >= 0.0 && place < count {
                let i = place as! i64;
                one = steps.c[i];
                if one == 0 {
                    // The ends of a conic gradient are the same place.
                    if !turns || i > 0 && i < steps.n - 1 { one = cv_even(es, stops, n_stops, lo + (i as f64) / scale - steps.slack, lo + ((i + 1) as f64) / scale + steps.slack); }
                    else { one = STEP_MIXED; }
                    steps.c[i] = one;
                }
            }
            else if !turns && t < lo { one = before; }
            else if !turns && t >= hi { one = after; }
            if (one & STEP_PLAIN) != 0 {
                put_px(es, at, (one >> 16) & 255, (one >> 8) & 255, one & 255, 255);
                continue;
            }
            if near { let dx = ((x0 + x) as f64) + 0.5; t = cv_place(es, q, p[0] * dx + ux + p[4], p[1] * dx + vx + p[5]); }
            var r = 0.0; var g = 0.0; var b = 0.0; var a = 0.0;
            if t == t { let sr, sg, sb, sa = cv_stop(es, stops, n_stops, t); r = sr * sa * k; g = sg * sa * k; b = sb * sa * k; a = sa * k; }
            if c < 1.0 || es.ipix[at + 3] != 255 { cv_mix(es, at, -1, 0, r, g, b, a, c); continue; }
            // what cv_mix does with an opaque pixel
            let na = min(1.0, a + (1.0 - a));
            const for <S> in [0, 1, 2] {
                let v = [r, g, b][S] + (es.ipix[at + S] as f64) / 255.0 * (1.0 - a);
                es.ipix[at + S] = clamp8(min(na, v) / na * 255.0) as! u8;
            }
            es.ipix[at + 3] = clamp8(na * 255.0) as! u8;
        }
    }
}
// The step (ks_draw) of all places from lo to hi: the colour if they are
// opaque and come out the same.
fn cv_even(es: const Es&, stops: i64, n: i64, lo: f64, hi: f64) -> i64 {
    for i in n / 5 { let p = es.cv_num[stops + i * 5]; if p >= lo && p <= hi { return STEP_MIXED; } }
    // Between two stops each part only rises or only falls.
    let r0_, g0, b0, a0 = cv_stop(es, stops, n, lo); let r1, g1, b1, a1 = cv_stop(es, stops, n, hi);
    if min(a0, a1) < 0.9999999999 { return STEP_MIXED; }
    var c: i64 = 0;
    for pair in [[r0_, r1], [g0, g1], [b0, b1]] {
        let v = clamp8(min(pair[0], pair[1]) * 255.0 - 1.0e-6);
        if v != clamp8(max(pair[0], pair[1]) * 255.0 + 1.0e-6) { return STEP_MIXED; }
        c = c * 256 + v;
    }
    return STEP_PLAIN | c;
}
// How a blend mode mixes one channel, below b and above s.
fn cv_blend(op: i64, b: f64, s: f64) -> f64 {
    if op == 11 { return b * s; }
    if op == 12 { return b + s - b * s; }
    if op == 13 { return cv_blend_hard(s, b); }
    if op == 14 { return min(b, s); }
    if op == 15 { return max(b, s); }
    if op == 16 { if b <= 0.0 { return 0.0; } if s >= 1.0 { return 1.0; } return min(1.0, b / (1.0 - s)); }
    if op == 17 { if b >= 1.0 { return 1.0; } if s <= 0.0 { return 0.0; } return 1.0 - min(1.0, (1.0 - b) / s); }
    if op == 18 { return cv_blend_hard(b, s); }
    if op == 19 {
        if s <= 0.5 { return b - (1.0 - 2.0 * s) * b * (1.0 - b); }
        var d = sqrt(b);
        if b <= 0.25 { d = ((16.0 * b - 12.0) * b + 4.0) * b; }
        return b + (2.0 * s - 1.0) * (d - b);
    }
    if op == 20 { return abs_f(b - s); }
    return b + s - 2.0 * b * s; // 21
}
fn cv_blend_hard(b: f64, s: f64) -> f64 { if s <= 0.5 { return b * 2.0 * s; } let t = 2.0 * s - 1.0; return b + t - b * t; }
fn cv_lum(r: f64, g: f64, b: f64) -> f64 { return 0.3 * r + 0.59 * g + 0.11 * b; }
// The colour with another luminosity.
fn cv_set_lum(r0_: f64, g0: f64, b0: f64, l: f64) -> f64, f64, f64 {
    let d = l - cv_lum(r0_, g0, b0);
    var r = r0_ + d; var g = g0 + d; var b = b0 + d;
    let m = cv_lum(r, g, b);
    let n = min(r, min(g, b)); let x = max(r, max(g, b));
    if n < 0.0 { r = m + (r - m) * m / (m - n); g = m + (g - m) * m / (m - n); b = m + (b - m) * m / (m - n); }
    if x > 1.0 { r = m + (r - m) * (1.0 - m) / (x - m); g = m + (g - m) * (1.0 - m) / (x - m); b = m + (b - m) * (1.0 - m) / (x - m); }
    return r, g, b;
}
fn cv_set_sat(r: f64, g: f64, b: f64, s: f64) -> f64, f64, f64 {
    let n = min(r, min(g, b)); let x = max(r, max(g, b));
    if x <= n { return 0.0, 0.0, 0.0; }
    return (r - n) * s / (x - n), (g - n) * s / (x - n), (b - n) * s / (x - n);
}
// Puts a colour (multiplied by its alpha) onto the pixel at es.ipix[at],
// as far as the clip lets it through.
fn cv_mix(es: Es&, at: i64, fp: i64, op: i64, r: f64, g: f64, b: f64, a: f64, clip: f64) {
    if clip <= 0.0 { return; }
    var da = 0.0; var dr = 0.0; var dg = 0.0; var db = 0.0;
    if fp >= 0 {
        dr = typed_read_num(es, fp, TK_F32); dg = typed_read_num(es, fp + 4, TK_F32);
        db = typed_read_num(es, fp + 8, TK_F32); da = typed_read_num(es, fp + 12, TK_F32);
    } else {
        da = (es.ipix[at + 3] as f64) / 255.0;
        dr = (es.ipix[at] as f64) / 255.0; dg = (es.ipix[at + 1] as f64) / 255.0; db = (es.ipix[at + 2] as f64) / 255.0;
    }
    var fa = 1.0; var fb = 1.0 - a;
    var nr = 0.0; var ng = 0.0; var nb = 0.0; var na = 0.0;
    if op == 26 {
        na = 0.0; nr = 0.0; ng = 0.0; nb = 0.0;
    } else if op >= 11 {
        na = a + da * (1.0 - a);
        var sr = 0.0; var sg = 0.0; var sb = 0.0;
        if a > 0.0 { sr = min(1.0, r / a); sg = min(1.0, g / a); sb = min(1.0, b / a); }
        var br = 0.0; var bg = 0.0; var bb = 0.0;
        if op <= 21 { br = cv_blend(op, dr, sr); bg = cv_blend(op, dg, sg); bb = cv_blend(op, db, sb); }
        else if op == 22 { // hue
            let hr, hg, hb = cv_set_sat(sr, sg, sb, max(dr, max(dg, db)) - min(dr, min(dg, db)));
            let xr, xg, xb = cv_set_lum(hr, hg, hb, cv_lum(dr, dg, db));
            br = xr; bg = xg; bb = xb;
        } else if op == 23 { // saturation
            let hr, hg, hb = cv_set_sat(dr, dg, db, max(sr, max(sg, sb)) - min(sr, min(sg, sb)));
            let xr, xg, xb = cv_set_lum(hr, hg, hb, cv_lum(dr, dg, db));
            br = xr; bg = xg; bb = xb;
        } else if op == 24 { let xr, xg, xb = cv_set_lum(sr, sg, sb, cv_lum(dr, dg, db)); br = xr; bg = xg; bb = xb; }
        else { let xr, xg, xb = cv_set_lum(dr, dg, db, cv_lum(sr, sg, sb)); br = xr; bg = xg; bb = xb; }
        nr = r * (1.0 - da) + dr * da * (1.0 - a) + a * da * br;
        ng = g * (1.0 - da) + dg * da * (1.0 - a) + a * da * bg;
        nb = b * (1.0 - da) + db * da * (1.0 - a) + a * da * bb;
    } else {
        match op {
            1 => { fa = da; fb = 0.0; },
            2 => { fa = 1.0 - da; fb = 0.0; },
            3 => { fa = da; },
            4 => { fa = 1.0 - da; fb = 1.0; },
            5 => { fa = 0.0; fb = a; },
            6 => { fa = 0.0; },
            7 => { fa = 1.0 - da; fb = a; },
            8 => { fb = 1.0; },
            9 => { fb = 0.0; },
            10 => { fa = 1.0 - da; },
            _ => {},
        }
        na = min(1.0, a * fa + da * fb);
        nr = r * fa + dr * da * fb; ng = g * fa + dg * da * fb; nb = b * fa + db * da * fb;
        if fp < 0 { nr = min(na, nr); ng = min(na, ng); nb = min(na, nb); }
    }
    if clip < 1.0 {
        let keep = 1.0 - clip;
        nr = nr * clip + dr * da * keep; ng = ng * clip + dg * da * keep; nb = nb * clip + db * da * keep; na = na * clip + da * keep;
    }
    if fp >= 0 {
        let scale = if na > 0.0 { 1.0 / na } else { 0.0 };
        typed_write_num(es, fp, TK_F32, nr * scale);
        typed_write_num(es, fp + 4, TK_F32, ng * scale);
        typed_write_num(es, fp + 8, TK_F32, nb * scale);
        typed_write_num(es, fp + 12, TK_F32, na);
        return;
    }
    if na < 0.001 { put_px(es, at, 0, 0, 0, 0); return; }
    put_px(es, at, clamp8(nr / na * 255.0), clamp8(ng / na * 255.0), clamp8(nb / na * 255.0), clamp8(na * 255.0));
}
// Blurs `many` lines of `cov` from `at` on, `apart` from each other, along
// themselves: `n` numbers of each, `step` apart, of which only from..to are not
// zero. Three averages are near enough to a Gaussian, and as fast for any size.
// They have room beyond both ends, so that nothing gets lost there in between.
fn cv_blur_lines(es: Es&, cov: f64[:], at: i64, many: i64, apart: i64, n: i64, step: i64, from: i64, to: i64, sigma: f64) {
    const TOGETHER: i64 = 16; // lines at a time
    let d = floor(sigma * 3.0 * 2.5066282746310002 / 4.0 + 0.5) as! i64;
    let reach = d * 3 / 2;
    // Place 0 of the room stands for the number `first`.
    let first = from - reach - d;
    let len = to - from + (reach + d) * 2;
    es.acc.clear();
    es.acc.resize((len * 2 + 1) * TOGETHER, 0.0);
    let half = len * TOGETHER;
    let sums = es.acc[half * 2..half * 2 + TOGETHER];
    var done: i64 = 0;
    while done < many {
        let lines = min(TOGETHER, many - done);
        let start = at + done * apart;
        for i in half { es.acc[i] = 0.0; }
        for i in from..to { for k in lines { es.acc[(i - first) * TOGETHER + k] = cov[start + i * step + k * apart]; } }
        for turn in 3 {
            // An even average has no middle: one leans left, the next one right,
            // and the last one is wider by one.
            var lo = d / 2; var hi = d - lo - 1;
            if d % 2 == 0 && turn == 1 { lo = d / 2 - 1; hi = d / 2; }
            if d % 2 == 0 && turn == 2 { hi = d / 2; }
            let share = 1.0 / ((lo + hi + 1) as f64);
            let a = es.acc[if turn == 1 { half } else { 0 }..if turn == 1 { half * 2 } else { half }];
            let b = es.acc[if turn == 1 { 0 } else { half }..if turn == 1 { half } else { half * 2 }];
            for k in TOGETHER { sums[k] = 0.0; }
            for i in lo..len - hi {
                let enter = a[(i + hi) * TOGETHER..(i + hi + 1) * TOGETHER];
                let leave = a[(i - lo) * TOGETHER..(i - lo + 1) * TOGETHER];
                let out_ = b[i * TOGETHER..(i + 1) * TOGETHER];
                for k in TOGETHER {
                    let sum = sums[k] + enter[k];
                    out_[k] = sum * share;
                    sums[k] = sum - leave[k];
                }
            }
        }
        for i in max(0, from - reach)..min(n, to + reach) { for k in lines {
            let v = es.acc[half + (i - first) * TOGETHER + k];
            // what is left of the sums where there is nothing
            cov[start + i * step + k * apart] = if v < 0.000001 { 0.0 } else { v };
        } }
        done += lines;
    }
}
// How much of a blurred edge at 0 is still there at x: three averages, each two
// sigma wide, as one curve.
fn cv_soft_edge(x: f64, sigma: f64) -> f64 {
    let t = x / (sigma * 2.0);
    if t >= 1.5 { return 0.0; }
    if t <= -1.5 { return 1.0; }
    if t > 0.5 { let u = 1.5 - t; return u * u * u / 6.0; }
    if t < -0.5 { let u = 1.5 + t; return 1.0 - u * u * u / 6.0; }
    return 0.5 - 0.75 * t + t * t * t / 3.0;
}
// The strength of a rectangle's blurred shadow, pushed onto Es.cv_cov for the
// w x h pixels from (x0, y0) on. It is that of a row times that of a column.
fn cv_soft_rect(es: Es&, left: f64, top: f64, right: f64, bottom: f64, x0: f64, y0: f64, w: i64, h: i64, sigma: f64, alpha: f64) {
    es.acc.clear();
    for x in w {
        let at = x0 + (x as f64) + 0.5;
        es.acc.push(cv_soft_edge(at - right, sigma) - cv_soft_edge(at - left, sigma));
    }
    for y in h {
        let at = y0 + (y as f64) + 0.5;
        let part = (cv_soft_edge(at - bottom, sigma) - cv_soft_edge(at - top, sigma)) * alpha;
        for x in w { es.cv_cov.push(es.acc[x] * part); }
    }
}
// Blurs the w x h numbers at the end of Es.cv_cov, no further than Chromium does.
fn cv_blur(es: Es&, w: i64, h: i64, wanted: f64) {
    let sigma = min(wanted, CV_BLUR);
    let reach = ceil_f(sigma * 3.0) as! i64;
    let at = es.cv_cov.len - w * h;
    let cov = es.cv_cov[at..at + w * h];
    var ix0 = w; var iy0 = h; var ix1: i64 = 0; var iy1: i64 = 0;
    for y in h {
        let row = y * w;
        var l: i64 = 0;
        while l < w && cov[row + l] == 0.0 { l += 1; }
        if l < w {
            var r = w;
            while r > l && cov[row + r - 1] == 0.0 { r -= 1; }
            if l < ix0 { ix0 = l; }
            if r > ix1 { ix1 = r; }
            if y < iy0 { iy0 = y; }
            iy1 = y + 1;
        }
    }
    if ix1 <= ix0 || iy1 <= iy0 { return; }
    if sigma >= 2.0 {
        cv_blur_lines(es, cov, iy0 * w, iy1 - iy0, w, w, 1, ix0, ix1, sigma);
        let left = max(0, ix0 - reach);
        cv_blur_lines(es, cov, left, min(w, ix1 + reach) - left, 1, h, w, iy0, iy1, sigma);
        return;
    }
    es.acc.clear();
    var total = 0.0;
    for i in reach * 2 + 1 { let d = (i - reach) as f64; let k = m_exp(-d * d / (2.0 * sigma * sigma)); es.acc.push(k); total += k; }
    let tmp = es.acc.len;
    es.acc.resize(tmp + max(w, h), 0.0);
    let kern = es.acc[0..tmp];
    let buf = es.acc[tmp..tmp + max(w, h)];
    let hx0 = max(0, ix0 - reach);
    let hx1 = min(w, ix1 + reach);
    for y in iy0..iy1 {
        let row = y * w;
        for x in ix0..ix1 { buf[x] = cov[row + x]; }
        for x in hx0..hx1 {
            var s = 0.0;
            let k0 = max(ix0, x - reach);
            let k1 = min(ix1, x + reach + 1);
            for xx in k0..k1 { s += kern[xx - x + reach] * buf[xx]; }
            cov[row + x] = s / total;
        }
    }
    let vy0 = max(0, iy0 - reach);
    let vy1 = min(h, iy1 + reach);
    for x in hx0..hx1 {
        for y in iy0..iy1 { buf[y] = cov[y * w + x]; }
        for y in vy0..vy1 {
            var s = 0.0;
            let k0 = max(iy0, y - reach);
            let k1 = min(iy1, y + reach + 1);
            for yy in k0..k1 { s += kern[yy - y + reach] * buf[yy]; }
            cov[y * w + x] = s / total;
        }
    }
}
// The part of l, t, r, b that the clip path at Es.cv_num[from..from + n] can
// let through. Its control points hold all of it. Far away ones may round to
// other pixels, so those don't count.
fn cv_clip_box(es: const Es&, from: i64, n: i64, l: i64, t: i64, r: i64, b: i64) -> i64, i64, i64, i64 {
    var ax = 1.0e9; var ay = 1.0e9; var bx = -1.0e9; var by = -1.0e9;
    var i = from;
    while i < from + n {
        let k = cv_args(es.cv_num[i]);
        if i + k >= from + n { break; }
        var j = i + 1;
        while j < i + k {
            let x = es.cv_num[j]; let y = es.cv_num[j + 1];
            if !(abs_f(x) < 1.0e8 && abs_f(y) < 1.0e8) { return l, t, r, b; }
            ax = min(ax, x); bx = max(bx, x); ay = min(ay, y); by = max(by, y);
            j += 2;
        }
        i += k + 1;
    }
    if bx < ax { return l, t, l, t; }
    return max(l, (floor(ax) as! i64) - 1), max(t, (floor(ay) as! i64) - 1), min(r, (floor(bx) as! i64) + 2), min(b, (floor(by) as! i64) + 2);
}
// Are the segments a rectangle of whole pixels? With its sides, which can lie
// outside the canvas.
fn cv_whole_rect(es: const Es&) -> bool, i64, i64, i64, i64 {
    let upright, x0, y0, x1, y1 = cv_upright_rect(es);
    let whole = upright &&
                x0 == floor(x0) && x1 == floor(x1) && y0 == floor(y0) && y1 == floor(y1) &&
                abs_f(x0) < 1.0e8 && abs_f(x1) < 1.0e8 && abs_f(y0) < 1.0e8 && abs_f(y1) < 1.0e8;
    if !whole { return false, 0, 0, 0, 0; }
    return true, x0 as! i64, y0 as! i64, x1 as! i64, y1 as! i64;
}
// Are the segments one rectangle that isn't turned? Its left, top, right and
// bottom.
fn cv_upright_rect(es: const Es&) -> bool, f64, f64, f64, f64 {
    if es.segs.len != 16 { return false, 0.0, 0.0, 0.0, 0.0; }
    let s = es.segs[0..16];
    let closed = s[2] == s[4] && s[3] == s[5] && s[6] == s[8] && s[7] == s[9] &&
                 s[10] == s[12] && s[11] == s[13] && s[14] == s[0] && s[15] == s[1];
    let rect_hv = (s[1] == s[3] && s[0] != s[2] && s[4] == s[6] && s[5] != s[7] &&
                   s[9] == s[11] && s[8] != s[10] && s[12] == s[14] && s[13] != s[15]) ||
                  (s[0] == s[2] && s[1] != s[3] && s[5] == s[7] && s[4] != s[6] &&
                   s[8] == s[10] && s[9] != s[11] && s[13] == s[15] && s[12] != s[14]);
    if !closed || !rect_hv { return false, 0.0, 0.0, 0.0, 0.0; }
    let x0 = min(s[0], s[8]); let x1 = max(s[0], s[8]);
    let y0 = min(s[1], s[9]); let y1 = max(s[1], s[9]);
    return x1 > x0 && y1 > y0, x0, y0, x1, y1;
}
// Draws an image whose pixels fall on those of the canvas, without shadow or
// clip, over what is there or (op 9) in place of it. The path is in es.segs, the
// paint at Es.cv_num[q]. False when it is something else, and nothing is done.
fn cv_draw_pixels(es: Es&, img: i64, q: i64, op: i64, alpha: f64) -> bool {
    let o = q + 10;
    if es.cv_num[q + 4] != 1.0 || es.cv_num[q + 5] != 0.0 || es.cv_num[q + 6] != 0.0 || es.cv_num[q + 7] != 1.0 || es.cv_num[o + 8] == 0.0 { return false; }
    let mx = es.cv_num[q + 8]; let my = es.cv_num[q + 9];
    if mx != floor(mx) || my != floor(my) || abs_f(mx) >= 1.0e8 || abs_f(my) >= 1.0e8 { return false; }
    let whole, rx0, ry0, rx1, ry1 = cv_whole_rect(es);
    let from = es.cv_num[o] as! i64;
    if !whole || from == img { return false; }
    let m = es.imgs[img]; let f = es.imgs[from];
    // the part on the canvas, which can be empty
    let x0 = max(0, min(m.w, rx0)); let y0 = max(0, min(m.h, ry0));
    let x1 = max(x0, min(m.w, rx1)); let y1 = max(y0, min(m.h, ry1));
    // from the image's pixel to the canvas's
    let dx = mx as! i64; let dy = my as! i64;
    let px = es.cv_num[o + 4]; let py = es.cv_num[o + 5];
    let any = x1 > x0 && y1 > y0;
    if any && (x0 + dx < max(0, px as! i64) || y0 + dy < max(0, py as! i64) ||
       x1 + dx > min(f.w, (px + es.cv_num[o + 6]) as! i64) || y1 + dy > min(f.h, (py + es.cv_num[o + 7]) as! i64)) { return false; }
    let place = op == 9;
    if place {
        bitmap_written(es, img, 0, m.h);
        for y in m.h {
            let row = m.at + y * m.w * 4;
            if y < y0 || y >= y1 { es.ipix[row..row + m.w * 4].fill(0); continue; }
            es.ipix[row..row + x0 * 4].fill(0);
            es.ipix[row + x1 * 4..row + m.w * 4].fill(0);
        }
    } else if any { bitmap_written(es, img, y0, y1); }
    if !any { return true; }
    let n = (x1 - x0) * 4;
    for y in y0..y1 {
        let to = m.at + (y * m.w + x0) * 4;
        let at = f.at + ((y + dy) * f.w + x0 + dx) * 4;
        let dst = es.ipix[to..to + n];
        let src = es.ipix[at..at + n];
        var i: i64 = 0;
        while i < n {
            let a8 = src[i + 3];
            if alpha == 1.0 && a8 == 255 {
                let start = i;
                while i < n && src[i + 3] == 255 { i += 4; }
                dst[start..i].copy_from(src[start..i]);
                continue;
            }
            if a8 == 0 {
                if place || dst[i + 3] == 0 { dst[i] = 0; dst[i + 1] = 0; dst[i + 2] = 0; dst[i + 3] = 0; }
                i += 4;
                continue;
            }
            // as cv_mix does it, to the last bit
            let k = (a8 as f64) / 255.0;
            let a = k * alpha;
            let da = (dst[i + 3] as f64) / 255.0;
            let fb = if place { 0.0 } else { 1.0 - a };
            let na = min(1.0, a + da * fb);
            if na < 0.001 { dst[i] = 0; dst[i + 1] = 0; dst[i + 2] = 0; dst[i + 3] = 0; }
            else {
                const for <C> in [0, 1, 2] {
                    let v = k * (src[i + C] as f64) / 255.0 * alpha + (dst[i + C] as f64) / 255.0 * da * fb;
                    dst[i + C] = clamp8(min(na, v) / na * 255.0) as! u8;
                }
                dst[i + 3] = clamp8(na * 255.0) as! u8;
            }
            i += 4;
        }
    }
    return true;
}
// Fills the path in es.segs with the colour or image at Es.cv_num[q], in the
// columns l..r and rows t..b of the region w wide at (x0, y0): what the end of
// cv_draw does, without a table of the whole region. For operations that change
// nothing outside the path, and no shadow or clip.
fn cv_fill_runs(es: Es&, m: Img, q: i64, op: i64, alpha: f64, x0: i64, y0: i64, w: i64, l: i64, t: i64, r: i64, b: i64, evenodd: bool) {
    let row = w + 2;
    let solid = es.cv_num[q] == 0.0;
    var pr = 0.0; var pg = 0.0; var pb = 0.0; var pa = 0.0;
    var picture = CvPicture {};
    // An opaque colour, whose bytes don't depend on the last bits.
    var plain = false;
    var c8: u8[3] = [0; 3];
    if solid {
        let sr, sg, sb, sa = cv_paint(es, q, 0, 0, 0.0, 0.0, -1);
        pr = sr; pg = sg; pb = sb; pa = sa;
        plain = op == 0 && pa * alpha >= 0.9999999999;
        const for <C> in [0, 1, 2] {
            let v = [pr, pg, pb][C] * alpha * 255.0;
            if clamp8(v - 0.000001) != clamp8(v + 0.000001) { plain = false; }
            c8[C] = clamp8(v) as! u8;
        }
    } else { picture = cv_picture(es, q); }
    let many = max(1, CV_AREA / 4 / row);
    var top = t;
    while top < b {
        let end = min(b, top + many);
        cv_edges(es, x0 as f64, y0 as f64, row, top, end);
        for y in end - top {
            let line = es.cv_rows[y * row..(y + 1) * row];
            let to = m.at + ((y0 + top + y) * m.w + x0) * 4;
            var run = cv_first_run(es, line, y, l);
            while run.end < r {
                cv_next_run(line, run, r, evenodd);
                let k = run.cover * alpha;
                if k <= 0.0 { continue; }
                if !solid { cv_picture_run(es, picture, q, op, k, x0 + run.from, x0 + run.end, y0 + top + y, to + run.from * 4); continue; }
                let a = pa * k;
                let dst = es.ipix[to + run.from * 4..to + run.end * 4];
                var i: i64 = 0;
                if plain && a >= 0.9999999999 {
                    while i < dst.len { dst[i] = c8[0]; dst[i + 1] = c8[1]; dst[i + 2] = c8[2]; dst[i + 3] = 255; i += 4; }
                    continue;
                }
                while i < dst.len {
                    if op == 0 { cv_over(dst, i, pr * k, pg * k, pb * k, a); }
                    else { cv_mix(es, to + run.from * 4 + i, -1, op, pr * k, pg * k, pb * k, a, 1.0); }
                    i += 4;
                }
            }
            cv_row_done(line, run);
        }
        top = end;
    }
}
// cv_mix with operation 0 and no clip, to the last bit.
inline fn cv_over(dst: u8[:], at: i64, r: f64, g: f64, b: f64, a: f64) {
    let da = if dst[at + 3] == 255 { 1.0 } else { (dst[at + 3] as f64) / 255.0 };
    let fb = 1.0 - a;
    let na = min(1.0, a + da * fb);
    if na < 0.001 { dst[at] = 0; dst[at + 1] = 0; dst[at + 2] = 0; dst[at + 3] = 0; return; }
    const for <C> in [0, 1, 2] {
        var v = [r, g, b][C];
        if dst[at + C] != 0 { v += (dst[at + C] as f64) / 255.0 * da * fb; }
        v = min(na, v);
        if na != 1.0 { v = v / na; }
        dst[at + C] = cv_byte(v * 255.0);
    }
    dst[at + 3] = cv_byte(na * 255.0);
}
// A whole number that isn't negative, without a checked conversion: it is in the
// low bits of 2^52 + v.
inline fn cv_index(v: f64) -> i64 { return (f64_bits(v + 4503599627370496.0) & 0xffffffff) as i64; }
inline fn cv_byte(v: f64) -> u8 {
    return (cv_index(floor(max(0.0, min(255.0, v + 0.5)))) & 255) as! u8;
}
// What cv_paint works out from an image paint, once for all pixels. l, t, r and
// b are the sides of the image, or of the part of it that is drawn.
struct CvPicture { l: i64 = 0, t: i64 = 0, r: i64 = 0, b: i64 = 0, at: i64 = 0, w: i64 = 0, h: i64 = 0, m: f64[6] = [0.0; 6], smooth: bool = false, grid: i64 = 0 }
fn cv_picture(es: const Es&, q: i64) -> CvPicture {
    let o = q + 10;
    let m = es.imgs[es.cv_num[o] as! i64];
    var p = CvPicture { r: m.w, b: m.h, at: m.at, w: m.w, h: m.h, smooth: es.cv_num[o + 3] != 0.0, grid: 1 };
    if es.cv_num[o + 8] != 0.0 {
        p.l = max(0, es.cv_num[o + 4] as! i64); p.t = max(0, es.cv_num[o + 5] as! i64);
        p.r = min(m.w, (es.cv_num[o + 4] + es.cv_num[o + 6]) as! i64); p.b = min(m.h, (es.cv_num[o + 5] + es.cv_num[o + 7]) as! i64);
    }
    for i in 6 { p.m[i] = es.cv_num[q + 4 + i]; }
    let kx = sqrt(p.m[0] * p.m[0] + p.m[1] * p.m[1]);
    let ky = sqrt(p.m[2] * p.m[2] + p.m[3] * p.m[3]);
    if p.smooth && max(kx, ky) > 1.0 { p.grid = min(8, ceil_f(max(kx, ky)) as! i64); }
    return p;
}
// The pixels x0..x1 of row y, from es.ipix[to] on, get the image with the
// strength k. One after the other: the image can be the canvas itself.
fn cv_picture_run(es: Es&, p: const CvPicture&, q: i64, op: i64, k: f64, x0: i64, x1: i64, y: i64, to: i64) {
    let dy = (y as f64) + 0.5;
    let ux = p.m[2] * dy; let vx = p.m[3] * dy;
    let dst = es.ipix[to..to + (x1 - x0) * 4];
    let src = es.ipix[p.at..p.at + p.w * p.h * 4];
    // One sample between four pixels, or four samples of one pixel each. Near
    // the sides of the image cv_paint does it.
    let soft = p.smooth && p.grid == 1;
    let quick = soft || p.grid == 2;
    let ax = 0.25 * p.m[0]; let ay = 0.25 * p.m[2]; let bx = 0.25 * p.m[1]; let by = 0.25 * p.m[3];
    let ex = if soft { 0.51 } else { abs_f(ax) + abs_f(ay) + 0.01 }; let ey = if soft { 0.51 } else { abs_f(bx) + abs_f(by) + 0.01 };
    let left = (p.l as f64) + ex; let top = (p.t as f64) + ey;
    let right = (p.r as f64) - ex; let bottom = (p.b as f64) - ey;
    let whole = op == 0 && k >= 0.9999999999;
    var i: i64 = 0;
    for x in x0..x1 {
        let dx = (x as f64) + 0.5;
        let u = p.m[0] * dx + ux + p.m[4]; let v = p.m[1] * dx + vx + p.m[5];
        var r = 0.0; var g = 0.0; var b = 0.0; var a = 0.0;
        if !quick || !(u > left && u < right && v > top && v < bottom) {
            let sr, sg, sb, sa = cv_paint(es, q, 0, 0, dx, dy, -1);
            r = sr; g = sg; b = sb; a = sa;
        } else {
            var fu = 0.0; var fv = 0.0;
            var p0: i64 = 0; var p1: i64 = 0; var p2: i64 = 0; var p3: i64 = 0;
            if soft {
                fu = floor(u - 0.5); fv = floor(v - 0.5);
                p0 = (cv_index(fv) * p.w + cv_index(fu)) * 4;
                p1 = p0 + 4; p2 = p0 + p.w * 4; p3 = p2 + 4;
            } else {
                p0 = (cv_index(floor(v - bx - by - 0.00001)) * p.w + cv_index(floor(u - ax - ay - 0.00001))) * 4;
                p1 = (cv_index(floor(v + bx - by - 0.00001)) * p.w + cv_index(floor(u + ax - ay - 0.00001))) * 4;
                p2 = (cv_index(floor(v - bx + by - 0.00001)) * p.w + cv_index(floor(u - ax + ay - 0.00001))) * 4;
                p3 = (cv_index(floor(v + bx + by - 0.00001)) * p.w + cv_index(floor(u + ax + ay - 0.00001))) * 4;
            }
            let c0 = binary::u32le(src, p0); let c1 = binary::u32le(src, p1); let c2 = binary::u32le(src, p2); let c3 = binary::u32le(src, p3);
            // The same pixel four times gives that pixel, whatever the shares.
            if whole && c0 == c1 && c0 == c2 && c0 == c3 {
                if c0 >= 0xff000000 {
                    dst[i] = (c0 & 255) as! u8; dst[i + 1] = ((c0 >> 8) & 255) as! u8; dst[i + 2] = ((c0 >> 16) & 255) as! u8; dst[i + 3] = 255;
                    i += 4;
                    continue;
                }
                if c0 < 0x1000000 {
                    if dst[i + 3] == 0 { dst[i] = 0; dst[i + 1] = 0; dst[i + 2] = 0; }
                    i += 4;
                    continue;
                }
            }
            var share: f64[4] = [1.0; 4];
            if soft {
                let wx = u - 0.5 - fu; let wy = v - 0.5 - fv;
                share = [(1.0 - wx) * (1.0 - wy), wx * (1.0 - wy), (1.0 - wx) * wy, wx * wy];
            }
            const for <S> in [0, 1, 2, 3] {
                if share[S] >= 0.0001 {
                    let c = [c0, c1, c2, c3][S];
                    let pa = share[S] * ((c >> 24) as f64) / 255.0;
                    r += pa * ((c & 255) as f64) / 255.0; g += pa * (((c >> 8) & 255) as f64) / 255.0; b += pa * (((c >> 16) & 255) as f64) / 255.0; a += pa;
                }
            }
            if !soft { r *= 0.25; g *= 0.25; b *= 0.25; a *= 0.25; }
        }
        if op == 0 { cv_over(dst, i, r * k, g * k, b * k, a * k); }
        else { cv_mix(es, to + i, -1, op, r * k, g * k, b * k, a * k, 1.0); }
        i += 4;
    }
}
// draw(image, path, paint, stops, clips, shadow): fills a path. clips: one
// list for each, [rule, path...]. shadow: [x, y, blur, r, g, b, a] or none.
fn bitmap_written(es: Es&, img: i64, first: i64, end: i64) {
    let m = es.imgs[img];
    let y = max(0, first);
    let z = min(m.h, end);
    if y >= z { return; }
    // A transform may retain the pixels even after the flat painter has
    // consumed the dirty rows. Keep a monotonic revision for those layers.
    es.paint_serial += 1;
    es.imgs[img].previous_write = m.written;
    es.imgs[img].write_y0 = y;
    es.imgs[img].write_y1 = z;
    es.imgs[img].written = es.paint_serial;
    es.imgs[img].dirty_start = if m.dirty_end == 0 { y } else { min(m.dirty_start, y) };
    es.imgs[img].dirty_end = max(m.dirty_end, z);
}
fn cv_float_surface(es: const Es&, buf: Val, img: i64) -> i64 {
    if buf.k != VK_OBJ || es.objs[buf.r].cls != OC_BUFFER || img < 0 || img >= es.imgs.len { return -1; }
    let m = es.imgs[img];
    if es.objs[buf.r].b != m.w * m.h * 16 { return -1; }
    return es.objs[buf.r].a;
}
// An sRGB colour in Display P3 (1), linear sRGB (2) or linear Display P3 (3).
fn cv_to_space(r0: f64, g0: f64, b0: f64, space: i64) -> f64, f64, f64 {
    let r = to_linear(max(0.0, r0)); let g = to_linear(max(0.0, g0)); let b = to_linear(max(0.0, b0));
    if space == 2 { return r, g, b; }
    let x = 0.8224619687 * r + 0.1775380313 * g;
    let y = 0.0331941989 * r + 0.9668058011 * g;
    let z = 0.0170826307 * r + 0.0723974407 * g + 0.9105199286 * b;
    if space == 3 { return x, y, z; }
    return to_gamma(x), to_gamma(y), to_gamma(z);
}
// from and to: only these rows, counted from the top of what can change.
recursive fn cv_draw(es: Es&, img: i64, path: Val, paint: Val, stop_list: Val, clips: Val, shadow: Val, dst_buf: Val, src_buf: Val, space: i64, from: i64 = 0, to: i64 = -1) {
    es.cv_num.clear();
    es.cv_cov.clear();
    let m = es.imgs[img];
    let pf, pn = cv_read(es, path);
    let q, qn = cv_read(es, paint);
    let sf, sn = cv_read(es, stop_list);
    let hf, hn = cv_read(es, shadow);
    if qn < 10 || m.w < 1 || m.h < 1 { return; }
    // Images and patterns have the limit of filters.
    if hn > 0 { es.cv_num[hf + 2] = min(es.cv_num[hf + 2], if es.cv_num[q] as! i64 == CV_IMAGE { CV_BLUR } else { CV_SHAPE_BLUR }); }
    let hdr = cv_float_surface(es, dst_buf, img);
    let solid = qn == 17 && es.cv_num[q] == 0.0;
    var source: i64 = -1;
    if hdr >= 0 && qn >= 19 && es.cv_num[q] == 4.0 {
        source = cv_float_surface(es, src_buf, es.cv_num[q + 10] as! i64);
    }
    let alpha = es.cv_num[q + 1];
    let op = es.cv_num[q + 2] as! i64;
    let evenodd = es.cv_num[q + 3] != 0.0;
    // Making a picture needs Es.segs and Es.acc, so the letters go first.
    let letters = es.cv_num.len;
    let letters_n = cv_letters(es, pf, pn, 0.0, 0.0);
    let cast = es.cv_num.len;
    let cast_n = if hn > 0 && letters_n > 0 { cv_letters(es, pf, pn, es.cv_num[hf], es.cv_num[hf + 1]) } else { 0 };
    cv_flatten(es, pf, pn, true);
    // Fast path for integer axis-aligned solid fillRect / clearRect without shadow or active clip.
    var no_clip = clips.k != VK_OBJ || es.objs[clips.r].el_len == 0;
    if letters_n == 0 && hdr < 0 && hn == 0 && no_clip && qn >= 14 && (es.cv_num[q] as! i64) == CV_SOLID &&
       (op == 0 || (op == 6 && alpha == 1.0 && es.cv_num[q + 13] == 1.0)) {
        let whole, rx0, ry0, rx1, ry1 = cv_whole_rect(es);
        if whole {
            let ix0 = max(0, rx0); let ix1 = min(m.w, rx1);
            let iy0 = max(0, ry0); let iy1 = min(m.h, ry1);
            if ix1 <= ix0 || iy1 <= iy0 { return; }
            let eff_a = alpha * es.cv_num[q + 13];
            if op == 0 && eff_a <= 0.0 { return; }
            bitmap_written(es, img, iy0, iy1);
            let sr_f = min(1.0, es.cv_num[q + 10]);
            let sg_f = min(1.0, es.cv_num[q + 11]);
            let sb_f = min(1.0, es.cv_num[q + 12]);
            let rw = ix1 - ix0;
            let row_bytes = rw * 4;
            if op == 6 || eff_a >= 1.0 {
                let r8 = if op == 6 { 0 as u8 } else { clamp8(sr_f * 255.0) as! u8 };
                let g8 = if op == 6 { 0 as u8 } else { clamp8(sg_f * 255.0) as! u8 };
                let b8 = if op == 6 { 0 as u8 } else { clamp8(sb_f * 255.0) as! u8 };
                let a8 = if op == 6 { 0 as u8 } else { 255 as u8 };
                for y in iy0..iy1 {
                    let base = m.at + (y * m.w + ix0) * 4;
                    let dst = es.ipix[base..base + row_bytes];
                    var off: i64 = 0;
                    if op == 6 {
                        while off + 16 <= row_bytes {
                            let d = dst[off..off + 16];
                            const for <J> in [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15] { d[J] = 0; }
                            off += 16;
                        }
                        while off < row_bytes { dst[off] = 0; off += 1; }
                    } else {
                        while off + 16 <= row_bytes {
                            let d = dst[off..off + 16];
                            const for <J> in [0, 4, 8, 12] {
                                d[J] = r8; d[J + 1] = g8; d[J + 2] = b8; d[J + 3] = a8;
                            }
                            off += 16;
                        }
                        while off < row_bytes {
                            dst[off] = r8; dst[off + 1] = g8; dst[off + 2] = b8; dst[off + 3] = a8;
                            off += 4;
                        }
                    }
                }
            } else {
                let pr = sr_f * eff_a;
                let pg = sg_f * eff_a;
                let pb = sb_f * eff_a;
                let inv_a = 1.0 - eff_a;
                let r8_0 = clamp8(sr_f * 255.0) as! u8;
                let g8_0 = clamp8(sg_f * 255.0) as! u8;
                let b8_0 = clamp8(sb_f * 255.0) as! u8;
                let a8_0 = clamp8(eff_a * 255.0) as! u8;
                for y in iy0..iy1 {
                    let base = m.at + (y * m.w + ix0) * 4;
                    let dst = es.ipix[base..base + row_bytes];
                    var off: i64 = 0;
                    while off < row_bytes {
                        let da8 = dst[off + 3];
                        if da8 == 0 {
                            if eff_a >= 0.001 {
                                dst[off] = r8_0; dst[off + 1] = g8_0; dst[off + 2] = b8_0; dst[off + 3] = a8_0;
                            }
                        } else if da8 == 255 {
                            let nr = pr + ((dst[off] as f64) / 255.0) * inv_a;
                            let ng = pg + ((dst[off + 1] as f64) / 255.0) * inv_a;
                            let nb = pb + ((dst[off + 2] as f64) / 255.0) * inv_a;
                            dst[off] = clamp8(min(1.0, nr) * 255.0) as! u8;
                            dst[off + 1] = clamp8(min(1.0, ng) * 255.0) as! u8;
                            dst[off + 2] = clamp8(min(1.0, nb) * 255.0) as! u8;
                            dst[off + 3] = 255;
                        } else {
                            let da = (da8 as f64) / 255.0;
                            let na = min(1.0, eff_a + da * inv_a);
                            if na < 0.001 {
                                dst[off] = 0; dst[off + 1] = 0; dst[off + 2] = 0; dst[off + 3] = 0;
                            } else {
                                let daf = da * inv_a;
                                let nr = min(na, pr + ((dst[off] as f64) / 255.0) * daf);
                                let ng = min(na, pg + ((dst[off + 1] as f64) / 255.0) * daf);
                                let nb = min(na, pb + ((dst[off + 2] as f64) / 255.0) * daf);
                                dst[off] = clamp8(nr / na * 255.0) as! u8;
                                dst[off + 1] = clamp8(ng / na * 255.0) as! u8;
                                dst[off + 2] = clamp8(nb / na * 255.0) as! u8;
                                dst[off + 3] = clamp8(na * 255.0) as! u8;
                            }
                        }
                        off += 4;
                    }
                }
            }
            return;
        }
    }
    if letters_n == 0 && hdr < 0 && hn == 0 && no_clip && qn >= 19 && (es.cv_num[q] as! i64) == CV_IMAGE && (op == 0 || op == 9) && alpha > 0.0 &&
       cv_draw_pixels(es, img, q, op, alpha) { return; }
    // the part of the image that can change
    var x0: i64 = 0; var y0: i64 = 0; var x1 = m.w; var y1 = m.h;
    let wide = op == 1 || op == 2 || op == 5 || op == 7 || op == 9;
    if !wide {
        var ax = 1.0e9; var ay = 1.0e9; var bx = -1.0e9; var by = -1.0e9;
        var i: i64 = 0;
        while i < es.segs.len { ax = min(ax, es.segs[i]); bx = max(bx, es.segs[i]); ay = min(ay, es.segs[i + 1]); by = max(by, es.segs[i + 1]); i += 2; }
        for k in letters_n {
            let m = es.gimgs[es.cv_num[letters + k * 3] as! i64];
            let x = es.cv_num[letters + k * 3 + 1]; let y = es.cv_num[letters + k * 3 + 2];
            ax = min(ax, x); bx = max(bx, x + (m.w as f64)); ay = min(ay, y); by = max(by, y + (m.h as f64));
        }
        if hn > 0 {
            let edge = es.cv_num[hf + 2] * 3.0 + 1.0;
            let ox = es.cv_num[hf]; let oy = es.cv_num[hf + 1];
            ax = min(ax, ax + ox - edge); bx = max(bx, bx + ox + edge); ay = min(ay, ay + oy - edge); by = max(by, by + oy + edge);
        }
        if bx < ax { return; }
        x0 = max(0, floor(max(ax, -1.0e8)) as! i64); y0 = max(0, floor(max(ay, -1.0e8)) as! i64);
        x1 = min(m.w, (floor(min(bx, 1.0e8)) as! i64) + 1); y1 = min(m.h, (floor(min(by, 1.0e8)) as! i64) + 1);
        if x1 <= x0 || y1 <= y0 { return; }
    }
    // Only what the clips let through is worked on: the columns l..r and rows
    // t..b of that part. What is there still counts from the part's corner.
    let w0 = x1 - x0;
    let fx = x0 as f64; let fy = y0 as f64;
    var l: i64 = 0; var t: i64 = 0; var r_ = w0; var b_ = y1 - y0;
    let clip_from = es.cv_num.len;
    var flat = true;
    if !no_clip {
        var whole = true;
        for i in es.objs[clips.r].el_len {
            let one = el_get(es, clips.r, i);
            let cf, cn = cv_read(es, one);
            if cn < 1 { continue; }
            let cl, ct, cr, cb = cv_clip_box(es, cf + 1, cn - 1, l + x0, t + y0, r_ + x0, b_ + y0);
            l = cl - x0; t = ct - y0; r_ = cr - x0; b_ = cb - y0;
            // Rectangles of whole pixels leave nothing more to do than that.
            if whole && cn <= 20 {
                cv_flatten(es, cf + 1, cn - 1, true);
                flat = false;
                let is, wl, wt, wr, wb = cv_whole_rect(es);
                whole = is;
                if is {
                    l = max(l, wl - x0); t = max(t, wt - y0); r_ = min(r_, wr - x0); b_ = min(b_, wb - y0);
                }
            } else { whole = false; }
            if r_ <= l || b_ <= t { return; }
        }
        no_clip = whole;
    }
    if to >= 0 {
        t = max(t, from); b_ = min(b_, to);
        if b_ <= t { return; }
    } else {
        // A large area goes in bands: these numbers take more memory than its
        // pixels. A shadow needs what is within its reach of a band as well.
        let edge = if hn > 0 { ceil_f(es.cv_num[hf + 2] * 3.0) as! i64 } else { 0 };
        let many = max(max(1, edge), CV_AREA / (r_ - l + edge * 2) - edge * 2);
        if b_ - t > many {
            var top = t;
            while top < b_ {
                cv_draw(es, img, path, paint, stop_list, clips, shadow, dst_buf, src_buf, space, top, min(b_, top + many));
                top += many;
            }
            return;
        }
    }
    if !flat { cv_flatten(es, pf, pn, true); }
    if no_clip && !wide && hn == 0 && hdr < 0 && letters_n == 0 && (qn >= 14 && es.cv_num[q] == 0.0 || qn >= 19 && es.cv_num[q] == 4.0) {
        bitmap_written(es, img, y0 + t, y0 + b_);
        cv_fill_runs(es, m, q, op, alpha, x0, y0, w0, l, t, r_, b_, evenodd);
        return;
    }
    x0 += l; y0 += t;
    let w = r_ - l; let h = b_ - t;
    bitmap_written(es, img, y0, y0 + h);
    // the shadow's strength at each pixel, then the shape's, then the clip's
    let sh = es.cv_cov.len;
    // Chromium blurs a rectangle that is large next to the blur by a formula,
    // which the averages of cv_blur differ from.
    let upright, rl, rt, rr, rb = cv_upright_rect(es);
    let soft = if hn > 0 { es.cv_num[hf + 2] } else { 0.0 };
    if soft >= 2.0 && letters_n == 0 && upright && es.cv_num[q] == 0.0 && min(rr - rl, rb - rt) > soft * 6.0 + 3.0 {
        cv_soft_rect(es, rl, rt, rr, rb, (x0 as f64) - es.cv_num[hf], (y0 as f64) - es.cv_num[hf + 1], w, h, soft, es.cv_num[q + 13]);
    } else if hn > 0 {
        let sigma = es.cv_num[hf + 2];
        let edge = if sigma > 0.0 { ceil_f(sigma * 3.0) as! i64 } else { 0 };
        let W_ = w + edge * 2; let H_ = h + edge * 2;
        let ox = fx - es.cv_num[hf] - (edge as f64); let oy = fy - es.cv_num[hf + 1] - (edge as f64);
        cv_cover_part(es, ox, oy, w0 + edge * 2, l, t, l + W_, t + H_, evenodd, false);
        if cast_n > 0 { cv_cover_letters(es, cast, cast_n, x0 - edge, y0 - edge, W_, H_); }
        for y in H_ { for x in W_ {
            let c = es.cv_cov[sh + y * W_ + x];
            if c > 0.0 {
                let r, g, b, a = cv_paint(es, q, sf, sn, ox + ((l + x) as f64) + 0.5, oy + ((t + y) as f64) + 0.5, -1);
                es.cv_cov[sh + y * W_ + x] = c * a;
            }
        } }
        if sigma > 0.0 { cv_blur(es, W_, H_, sigma); }
        for y in h { for x in w { let v = es.cv_cov[sh + (y + edge) * W_ + x + edge]; es.cv_cov[sh + y * w + x] = v; } }
        es.cv_cov.resize(sh + w * h, 0.0);
    }
    let body = es.cv_cov.len;
    cv_cover_part(es, fx, fy, w0, l, t, r_, b_, evenodd, false);
    if letters_n > 0 { cv_cover_letters(es, letters, letters_n, x0, y0, w, h); }
    let clip = es.cv_cov.len;
    var clipped = false;
    if !no_clip {
        var cf = clip_from;
        for i in es.objs[clips.r].el_len {
            let one = el_get(es, clips.r, i);
            let cn = if one.k == VK_OBJ { es.objs[one.r].el_len } else { 0 };
            if cn < 1 { continue; }
            cv_flatten(es, cf + 1, cn - 1, true);
            cv_cover_part(es, fx, fy, w0, l, t, r_, b_, es.cv_num[cf] != 0.0, clipped);
            clipped = true;
            cf += cn;
        }
    }
    if hn > 0 {
        let sr = es.cv_num[hf + 3]; let sg = es.cv_num[hf + 4]; let sb = es.cv_num[hf + 5]; let sa = es.cv_num[hf + 6] * alpha;
        // the shadow's colour in the canvas's own colour space
        let wr = if hn > 9 { es.cv_num[hf + 7] } else { sr }; let wg = if hn > 9 { es.cv_num[hf + 8] } else { sg }; let wb = if hn > 9 { es.cv_num[hf + 9] } else { sb };
        for y in h { for x in w {
            let a = es.cv_cov[sh + y * w + x] * sa;
            if a <= 0.0 && !wide { continue; }
            var c = 1.0;
            if clipped { c = es.cv_cov[clip + y * w + x]; }
            let pixel = (y0 + y) * m.w + x0 + x;
            cv_mix(es, m.at + pixel * 4, -1, op, sr * a, sg * a, sb * a, a, c);
            if hdr >= 0 { cv_mix(es, 0, hdr + pixel * 16, op, wr * a, wg * a, wb * a, a, c); }
        } }
    }
    let gradient = hdr < 0 && op == 0 && es.cv_num[q] >= 1.0 && es.cv_num[q] <= 3.0;
    if gradient { cv_gradient(es, m, q, sf, sn, alpha, x0, y0, w, h, body, if clipped { clip } else { -1 }); }
    for y in if gradient { 0 } else { h } { for x in w {
        let k = es.cv_cov[body + y * w + x] * alpha;
        if k <= 0.0 && !wide { continue; }
        var c = 1.0;
        if clipped { c = es.cv_cov[clip + y * w + x]; if c <= 0.0 { continue; } }
        var r = 0.0; var g = 0.0; var b = 0.0; var a = 0.0;
        if k > 0.0 { let pr, pg, pb, pa = cv_paint(es, q, sf, sn, ((x0 + x) as f64) + 0.5, ((y0 + y) as f64) + 0.5, -1); r = pr; g = pg; b = pb; a = pa; }
        let pixel = (y0 + y) * m.w + x0 + x;
        cv_mix(es, m.at + pixel * 4, -1, op, r * k, g * k, b * k, a * k, c);
        if hdr >= 0 {
            if solid {
                r = es.cv_num[q + 14] * a; g = es.cv_num[q + 15] * a; b = es.cv_num[q + 16] * a;
            } else if source >= 0 && k > 0.0 {
                let pr, pg, pb, pa = cv_paint(es, q, sf, sn, ((x0 + x) as f64) + 0.5, ((y0 + y) as f64) + 0.5, source);
                r = pr; g = pg; b = pb; a = pa;
            } else if space > 0 && a > 0.0 {
                let pr, pg, pb = cv_to_space(r / a, g / a, b / a, space);
                r = pr * a; g = pg * a; b = pb * a;
            }
            cv_mix(es, 0, hdr + pixel * 16, op, r * k, g * k, b * k, a * k, c);
        }
    } }
    let cv_bytes = es.cv_cov.len * 8 + es.acc.len * 8 + es.cv_rows.len * 8;
    if cv_bytes > es.capture_peak { es.capture_peak = cv_bytes; }
    es.cv_cov.clear();
    es.acc.clear();
}

// --------------------------------------------------------------- strokes
// One piece of a stroke, from the points in Es.cv_pts (in the pen's own
// space), through the matrix at Es.cv_num[q+4..] and onto the list out_.
fn cv_piece(es: Es&, q: i64, out_: i64) {
    let n = es.cv_pts.len / 2;
    if n < 3 { es.cv_pts.clear(); return; }
    // all wind the same way, so that where they overlap nothing cancels
    var area = 0.0;
    for i in n { let j = (i + 1) % n; area += es.cv_pts[i * 2] * es.cv_pts[j * 2 + 1] - es.cv_pts[j * 2] * es.cv_pts[i * 2 + 1]; }
    if area == 0.0 { es.cv_pts.clear(); return; }
    for i in n {
        var k = i;
        if area < 0.0 { k = n - 1 - i; }
        let x = es.cv_pts[k * 2]; let y = es.cv_pts[k * 2 + 1];
        cv_emit(es, out_, if i == 0 { 0.0 } else { 1.0 });
        cv_emit(es, out_, es.cv_num[q + 4] * x + es.cv_num[q + 6] * y + es.cv_num[q + 8]);
        cv_emit(es, out_, es.cv_num[q + 5] * x + es.cv_num[q + 7] * y + es.cv_num[q + 9]);
    }
    cv_emit(es, out_, 4.0);
    es.cv_pts.clear();
}
// Adds to a list, or with none to es.cv_out.
fn cv_emit(es: Es&, out_: i64, v: f64) { if out_ < 0 { es.cv_out.push(v); } else { el_push(es, out_, v_num(v)); } }
fn cv_pt(es: Es&, x: f64, y: f64) { es.cv_pts.push(x); es.cv_pts.push(y); }
fn cv_disc(es: Es&, q: i64, out_: i64, x: f64, y: f64, r: f64) {
    let scale = max(sqrt(es.cv_num[q + 4] * es.cv_num[q + 4] + es.cv_num[q + 5] * es.cv_num[q + 5]), sqrt(es.cv_num[q + 6] * es.cv_num[q + 6] + es.cv_num[q + 7] * es.cv_num[q + 7]));
    let n = max(12, min(96, ceil_f(sqrt(r * scale) * 8.0) as! i64));
    for i in n { let t = 6.283185307179586 * (i as f64) / (n as f64); cv_pt(es, x + r * m_cos(t), y + r * m_sin(t)); }
    cv_piece(es, q, out_);
}
// A run of points Es.cv_run[lo..hi] (pairs) is stroked. q: [width, cap, join,
// miter limit, matrix (6)].
fn cv_stroke_run(es: Es&, q: i64, out_: i64, lo: i64, hi: i64, closed: bool) {
    let r = es.cv_num[q] / 2.0;
    let cap = es.cv_num[q + 1]; let join = es.cv_num[q + 2]; let limit = es.cv_num[q + 3];
    var n = (hi - lo) / 2;
    if closed && n > 1 && es.cv_run[lo] == es.cv_run[hi - 2] && es.cv_run[lo + 1] == es.cv_run[hi - 1] { n -= 1; }
    if n < 2 { return; }
    let last = if closed { n } else { n - 1 };
    for i in last {
        let a = lo + i * 2; let b = lo + ((i + 1) % n) * 2;
        let x0 = es.cv_run[a]; let y0 = es.cv_run[a + 1]; let x1 = es.cv_run[b]; let y1 = es.cv_run[b + 1];
        let l = sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
        if l == 0.0 { continue; }
        let ux = (x1 - x0) / l; let uy = (y1 - y0) / l;
        // sideways from the line at its start, and at its end
        var sx = -uy * r; var sy = ux * r;
        var ex = sx; var ey = sy;
        var ax = x0; var ay = y0; var bx = x1; var by = y1;
        if !closed && cap == 2.0 {
            if i == 0 { ax -= ux * r; ay -= uy * r; }
            if i == last - 1 { bx += ux * r; by += uy * r; }
        }
        // where a curve bends, the pieces share an edge
        if closed || i > 0 {
            let p = lo + ((i + n - 1) % n) * 2;
            let m = sqrt((x0 - es.cv_run[p]) * (x0 - es.cv_run[p]) + (y0 - es.cv_run[p + 1]) * (y0 - es.cv_run[p + 1]));
            if m > 0.0 {
                let vx = (x0 - es.cv_run[p]) / m; let vy = (y0 - es.cv_run[p + 1]) / m;
                let dot = ux * vx + uy * vy;
                if dot > CV_SMOOTH { let tx = ux * m + vx * l; let ty = uy * m + vy * l; let k = r / sqrt(tx * tx + ty * ty); sx = -ty * k; sy = tx * k; }
            }
        }
        let corner = closed || i < last - 1;
        var m = 0.0;
        var vx = 0.0; var vy = 0.0;
        if corner {
            let c = lo + ((i + 2) % n) * 2;
            m = sqrt((es.cv_run[c] - x1) * (es.cv_run[c] - x1) + (es.cv_run[c + 1] - y1) * (es.cv_run[c + 1] - y1));
            if m > 0.0 { vx = (es.cv_run[c] - x1) / m; vy = (es.cv_run[c + 1] - y1) / m; }
        }
        let cross = ux * vy - uy * vx; let dot = ux * vx + uy * vy;
        if m > 0.0 && dot > CV_SMOOTH { let tx = ux * m + vx * l; let ty = uy * m + vy * l; let k = r / sqrt(tx * tx + ty * ty); ex = -ty * k; ey = tx * k; }
        // when the pen is wider than the bend, its inner sides cross
        let side = (bx + ex - ax - sx) * ux + (by + ey - ay - sy) * uy;
        let other = (bx - ex - ax + sx) * ux + (by - ey - ay + sy) * uy;
        if side >= 0.0 && other >= 0.0 {
            cv_pt(es, ax + sx, ay + sy); cv_pt(es, bx + ex, by + ey); cv_pt(es, bx - ex, by - ey); cv_pt(es, ax - sx, ay - sy);
            cv_piece(es, q, out_);
        } else {
            // the sideways lines meet at t along both
            let k = (sx * ey - sy * ex);
            if k != 0.0 {
                let t = ((bx - ax) * ey - (by - ay) * ex) / k;
                let mx = ax + sx * t; let my = ay + sy * t;
                cv_pt(es, ax + sx, ay + sy); cv_pt(es, bx + ex, by + ey); cv_pt(es, mx, my);
                cv_piece(es, q, out_);
                cv_pt(es, ax - sx, ay - sy); cv_pt(es, bx - ex, by - ey); cv_pt(es, mx, my);
                cv_piece(es, q, out_);
            }
        }
        // the corner with the next segment
        if !corner || m == 0.0 || dot > CV_SMOOTH { continue; }
        if abs_f(cross) < 0.0000001 && dot > 0.0 { continue; }
        if join == 1.0 { cv_disc(es, q, out_, x1, y1, r); continue; }
        let s = if cross > 0.0 { -r } else { r };
        cv_pt(es, x1, y1);
        cv_pt(es, x1 - uy * s, y1 + ux * s);
        let miter = if 1.0 + dot > 0.0000001 { sqrt(2.0 / (1.0 + dot)) } else { 1.0e9 };
        if join == 0.0 && miter <= limit {
            let k = s / (1.0 + dot);
            cv_pt(es, x1 + (-uy - vy) * k, y1 + (ux + vx) * k);
        }
        cv_pt(es, x1 - vy * s, y1 + vx * s);
        cv_piece(es, q, out_);
    }
    if !closed && cap == 1.0 {
        cv_disc(es, q, out_, es.cv_run[lo], es.cv_run[lo + 1], r);
        cv_disc(es, q, out_, es.cv_run[lo + (n - 1) * 2], es.cv_run[lo + (n - 1) * 2 + 1], r);
    }
}
// The subpath Es.cv_run (pairs), in dashes if there are any.
fn cv_stroke_sub(es: Es&, q: i64, out_: i64, dash: i64, nd: i64, closed: bool) {
    // points on top of each other say nothing
    var w: i64 = 0;
    let n = es.cv_run.len / 2;
    for i in n {
        let x = es.cv_run[i * 2]; let y = es.cv_run[i * 2 + 1];
        if w > 0 && x == es.cv_run[w * 2 - 2] && y == es.cv_run[w * 2 - 1] { continue; }
        es.cv_run[w * 2] = x; es.cv_run[w * 2 + 1] = y;
        w += 1;
    }
    es.cv_run.resize(w * 2, 0.0);
    if w < 2 { es.cv_run.clear(); return; }
    if nd < 2 { cv_stroke_run(es, q, out_, 0, es.cv_run.len, closed); es.cv_run.clear(); return; }
    if closed {
        let x = es.cv_run[0]; let y = es.cv_run[1];
        if es.cv_run[w * 2 - 2] != x || es.cv_run[w * 2 - 1] != y { es.cv_run.push(x); es.cv_run.push(y); }
    }
    let len = es.cv_run.len;
    var total = 0.0;
    for i in nd - 1 { total += es.cv_num[dash + 1 + i]; }
    if total <= 0.0 { cv_stroke_run(es, q, out_, 0, len, false); es.cv_run.clear(); return; }
    var at = es.cv_num[dash] - total * floor(es.cv_num[dash] / total);
    var k: i64 = 0;
    while at >= es.cv_num[dash + 1 + k] { at -= es.cv_num[dash + 1 + k]; k = (k + 1) % (nd - 1); }
    var left = es.cv_num[dash + 1 + k] - at;
    var x = es.cv_run[0]; var y = es.cv_run[1];
    var pieces: i64 = 0;
    if k % 2 == 0 { es.cv_run.push(x); es.cv_run.push(y); }
    // A dash that goes on where a closed line began is one with the first.
    // That is kept until then, before the points of the others.
    let around = closed && k % 2 == 0;
    var base = len;
    var i: i64 = 2;
    // Round ends take hundreds of numbers for each dash.
    while i < len && pieces < 100000 && (if out_ < 0 { es.cv_out.len } else { es.objs[out_].el_len as i64 }) < CV_AREA / 2 {
        let tx = es.cv_run[i]; let ty = es.cv_run[i + 1];
        let l = sqrt((tx - x) * (tx - x) + (ty - y) * (ty - y));
        if l <= left {
            left -= l;
            x = tx; y = ty;
            if k % 2 == 0 { es.cv_run.push(x); es.cv_run.push(y); }
            i += 2;
            continue;
        }
        x += (tx - x) * left / l; y += (ty - y) * left / l;
        if k % 2 == 0 {
            es.cv_run.push(x); es.cv_run.push(y);
            if around && base == len { base = es.cv_run.len; }
            else {
                cv_stroke_run(es, q, out_, base, es.cv_run.len, false);
                es.cv_run.resize(base, 0.0);
            }
        } else { es.cv_run.push(x); es.cv_run.push(y); }
        k = (k + 1) % (nd - 1);
        left = es.cv_num[dash + 1 + k];
        pieces += 1;
    }
    if k % 2 == 0 {
        for j in len + 2..base { let v = es.cv_run[j]; es.cv_run.push(v); }
        let whole = around && base == len && es.cv_run.len > len + 4;
        if whole { es.cv_run.resize(es.cv_run.len - 2, 0.0); }
        cv_stroke_run(es, q, out_, base, es.cv_run.len, whole);
    } else if base > len { cv_stroke_run(es, q, out_, len, base, false); }
    es.cv_run.clear();
}
// stroke(path, pen, dashes): the outline of a path's stroke, as a path.
// dashes: none or [offset, lengths...].
fn cv_stroke(es: Es&, path: Val, pen: Val, dashes: Val) -> i64 {
    es.cv_num.clear();
    let out_ = array_new(es);
    let pf, pn = cv_read(es, path);
    let q, qn = cv_read(es, pen);
    let df, dn = cv_read(es, dashes);
    if qn < 10 { return out_; }
    let a = es.cv_num[q + 4]; let b = es.cv_num[q + 5]; let c = es.cv_num[q + 6]; let d = es.cv_num[q + 7];
    let det = a * d - b * c;
    if det == 0.0 || det - det != 0.0 { return out_; }
    cv_flatten(es, pf, pn, false);
    cv_stroke_path(es, q, out_, df, dn);
    return out_;
}
// Strokes the path es.segs are of (flattened unclosed).
fn cv_stroke_path(es: Es&, q: i64, out_: i64, df: i64, dn: i64) {
    let a = es.cv_num[q + 4]; let b = es.cv_num[q + 5]; let c = es.cv_num[q + 6]; let d = es.cv_num[q + 7]; let e = es.cv_num[q + 8]; let f = es.cv_num[q + 9];
    let det = a * d - b * c;
    es.cv_run.clear();
    es.cv_pts.clear();
    var i: i64 = 0;
    while i < es.segs.len {
        let x0 = es.segs[i];
        if x0 != x0 {
            let closed = es.segs[i + 1] == 1.0;
            cv_stroke_sub(es, q, out_, df, dn, closed);
            i += 4;
            continue;
        }
        if es.cv_run.len == 0 {
            let x = x0 - e; let y = es.segs[i + 1] - f;
            es.cv_run.push((d * x - c * y) / det); es.cv_run.push((a * y - b * x) / det);
        }
        let x = es.segs[i + 2] - e; let y = es.segs[i + 3] - f;
        es.cv_run.push((d * x - c * y) / det); es.cv_run.push((a * y - b * x) / det);
        i += 4;
    }
}
// hit(path, rule, x, y): is the point inside the path?
fn cv_hit(es: Es&, path: Val, evenodd: bool, x: f64, y: f64) -> bool {
    es.cv_num.clear();
    let pf, pn = cv_read(es, path);
    cv_flatten(es, pf, pn, true);
    return cv_contains(es, evenodd, x, y);
}
fn cv_contains(es: const Es&, evenodd: bool, x: f64, y: f64) -> bool {
    var wind: i64 = 0;
    var i: i64 = 0;
    while i < es.segs.len {
        let x0 = es.segs[i]; let y0 = es.segs[i + 1]; let x1 = es.segs[i + 2]; let y1 = es.segs[i + 3];
        i += 4;
        if x0 == x1 && y0 == y1 { continue; }
        // on the edge counts
        let cross = (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0);
        if abs_f(cross) < 0.000001 && x >= min(x0, x1) && x <= max(x0, x1) && y >= min(y0, y1) && y <= max(y0, y1) { return true; }
        if y0 <= y { if y1 > y && cross > 0.0 { wind += 1; } }
        else if y1 <= y && cross < 0.0 { wind -= 1; }
    }
    if evenodd { return wind % 2 != 0; }
    return wind != 0;
}
// ------------------------------------------------------------------ text
// The box around a glyph's outline in font units: left, bottom, right and top.
// Without an outline the right is before the left.
fn glyph_ink(es: Es&, face: i64, g: i64) -> f64[4] {
    let key = face * 65536 + g;
    let hit = es.ink_at.get(key);
    if hit { return es.inks[hit]; }
    es.segs.clear();
    glyph_outline(es, face, g, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0);
    var box: f64[4] = [1.0e9, 1.0e9, -1.0e9, -1.0e9];
    var i: i64 = 0;
    while i < es.segs.len {
        box[0] = min(box[0], es.segs[i]); box[2] = max(box[2], es.segs[i]);
        box[1] = min(box[1], es.segs[i + 1]); box[3] = max(box[3], es.segs[i + 1]);
        i += 2;
    }
    es.ink_at.insert(key, es.inks.len);
    es.inks.push(box);
    return box;
}
// Can letters of a face at a size, through the matrix at Es.cv_num[m..], come
// from the glyph cache? It tells sizes apart by a sixteenth of a pixel, too
// coarse for tiny ones, and Chromium draws huge ones as paths. It also leans and
// thickens letters whose face does not have that, which outlines here don't.
fn cv_has_picture(es: const Es&, face: i64, size: f64, m: i64) -> bool {
    let k = es.cv_num[m];
    return es.cv_num[m + 1] == 0.0 && es.cv_num[m + 2] == 0.0 && es.cv_num[m + 3] == k && size * k >= 4.0 && size * k <= 256.0 &&
        !es.faces[face].bold && !es.faces[face].slant;
}
// text(string, families, font, matrix or none): font is [size, weight,
// slant, letter spacing, word spacing]. Returns [advance, ascent, descent,
// left, top, right, bottom, x height], or with a matrix the outline as a path.
// `pictures`: letters that the glyph cache has as they are go into the path as
// such, which is for filling only.
fn cv_text(es: Es&, text: i64, families: i64, font: Val, matrix: Val, images: Val, pictures: bool) -> i64 {
    es.cv_num.clear();
    let ff, fn_ = cv_read(es, font);
    let mf, mn = cv_read(es, matrix);
    let size = es.cv_num[ff]; let weight = es.cv_num[ff + 1]; let slant = es.cv_num[ff + 2] as! i64;
    let sp = es.cv_num[ff + 3]; let wsp = es.cv_num[ff + 4];
    let nokern = fn_ > 5 && es.cv_num[ff + 5] != 0.0;
    let caps = if fn_ > 6 { es.cv_num[ff + 6] as! i64 } else { 0 };
    let no_lig = fn_ > 7 && es.cv_num[ff + 7] != 0.0;
    var kind: i64 = 0;
    if weight >= 600.0 { kind = 1; }
    if slant != 0 { kind += 2; }
    let face = face_of_list(es, families, FontAsk { weight: weight, slant: slant, lean: if slant == 0 { 0.0 } else { LEAN },
        width: if fn_ > 9 { es.cv_num[ff + 9] } else { 100.0 } }, kind);
    let l = array_new(es);
    let s = es.strs[text];
    var pen = 0.0;
    var prev: i64 = -1;
    var prev_cp: i64 = -1;
    var pf: i64 = -1;
    let lo = es.ltext.len;
    var join = false;
    let rtl = fn_ > 8 && es.cv_num[ff + 8] != 0.0;
    var reorder = rtl;
    for j in s.len {
        let u = es.units[s.start + j];
        es.ltext.push(u);
        let c = u as i64;
        if c >= 0x5B0 && c < 0x6E0 { join = true; }
        if unit_is_bidi(c) { reorder = true; }
    }
    // Position queries need the original UTF-16 offsets and levels.
    // Apply joining in logical order for all three paths. Only ink
    // bounds and glyph outlines need the characters in visual order.
    let measure = matrix.k == VK_BOOL;
    if measure && s.len > 0 { let _pl = text_levels(es, lo, s.len, matrix.r != 0, false); }
    if join { arab_join(es, face, lo, s.len); }
    if !measure && reorder && s.len > 0 {
        let _dir = bidi_text(es, lo, s.len, rtl, false);
    }
    var x0 = 1.0e9; var y0 = 1.0e9; var x1 = -1.0e9; var y1 = -1.0e9;
    var spot = MarkSpot {};
    var i: i64 = 0;
    while i < s.len {
        // A visual neighbour in a different directional run was
        // shaped separately. Kerning across the boundary can change
        // the advance (for example a space followed by a Latin A).
        if reorder && i > 0 {
            if measure {
                if es.bd_l[i] != es.bd_l[i - 1] { prev = -1; }
            } else if es.bd_k[i] != es.bd_k[i - 1] { prev = -1; }
        }
        let before = pen;
        var gsize = size;
        var small_c: i64 = -1;
        let u0 = es.ltext[lo + i] as i64;
        if caps == 1 && u0 >= 'a' && u0 <= 'z' { small_c = u0 - 32; gsize = size * 0.7; }
        else if caps == 2 && ((u0 >= 'a' && u0 <= 'z') || (u0 >= 'A' && u0 <= 'Z')) { small_c = if u0 >= 'a' { u0 - 32 } else { u0 }; gsize = size * 0.7; }
        var shown: i64 = face;
        var g: i64 = 0;
        var used: i64 = 1;
        var c: i64 = u0;
        if small_c >= 0 {
            es.ltext[lo + i] = small_c as u16;
            let sh2, g2, u2, c2 = next_glyph(es, face, lo + i, lo + i + 1, false);
            es.ltext[lo + i] = u0 as u16;
            shown = sh2; g = g2; used = u2; c = c2;
        } else {
            let sh2, g2, u2, c2 = next_glyph(es, face, lo + i, lo + s.len, sp == 0.0 && !no_lig);
            shown = sh2; g = g2; used = u2; c = c2;
        }
        i += used;
        let k = gsize / es.faces[shown].upem;
        if prev >= 0 && pf == shown && gsize == size {
            // Sharing wide punctuation bearings leaves the earlier
            // caret intact, just as in DOM ranges. A font kerning pair
            // instead changes the preceding glyph's advance.
            if shared_bearing(es, shown, prev_cp, c) { pen -= 0.5 * size; }
            else if !nokern {
                pen += pair_px(es, shown, prev, g, size);
                if measure && pen != before {
                    el_set(es, l, 3 * (i - used - 1), v_num(pen));
                }
            }
        }
        prev_cp = c;
        if !is_unseen(c) || gsize != size { prev = if gsize == size { g } else { -1 }; }
        pf = shown;
        es.segs.clear();
        let mark_x, mark_y = mark_shift(es, spot, shown, g, c, pen, k);
        if !measure && g != 0 && c != 32 && !is_unseen(c) {
            if es.faces[shown].cblc > 0 {
                // Bitmap strikes have no outline. Use the same decoded
                // strike and pen origin as the DOM for metrics and paint.
                let picture = emoji_pic(es, shown, g);
                let p = es.emojis[picture];
                if p.img >= 0 && p.ppem > 0.0 {
                    let image = es.imgs[p.img];
                    let scale = gsize / p.ppem;
                    let x = pen + p.left * scale;
                    let y = -p.top * scale;
                    x0 = min(x0, x); x1 = max(x1, x + (image.w as f64) * scale);
                    y0 = min(y0, y); y1 = max(y1, y + (image.h as f64) * scale);
                    if mn == 6 && images.k == VK_OBJ {
                        el_push(es, images.r, v_int(p.img));
                        el_push(es, images.r, v_int(image.w)); el_push(es, images.r, v_int(image.h));
                        el_push(es, images.r, v_num(x)); el_push(es, images.r, v_num(y));
                        el_push(es, images.r, v_num(scale));
                    }
                }
            } else if pictures && cv_has_picture(es, shown, gsize, mf) {
                let a = es.cv_num[mf];
                let letter: f64[6] = [5.0, shown as f64, g as f64, gsize * a, a * (pen + mark_x) + es.cv_num[mf + 4], es.cv_num[mf + 5] - a * mark_y];
                for v in letter { el_push(es, l, v_num(v)); }
            } else if mn == 6 {
                let a = es.cv_num[mf]; let b = es.cv_num[mf + 1]; let cc = es.cv_num[mf + 2]; let d = es.cv_num[mf + 3];
                glyph_outline(es, shown, g, a * k, b * k, -cc * k, -d * k, a * (pen + mark_x) - cc * mark_y + es.cv_num[mf + 4], b * (pen + mark_x) - d * mark_y + es.cv_num[mf + 5], 0);
                var lx = 0.0; var ly = 0.0;
                var j: i64 = 0;
                while j < es.segs.len {
                    let sx = es.segs[j]; let sy = es.segs[j + 1];
                    if j == 0 || sx != lx || sy != ly { el_push(es, l, v_int(0)); el_push(es, l, v_num(sx)); el_push(es, l, v_num(sy)); }
                    lx = es.segs[j + 2]; ly = es.segs[j + 3];
                    el_push(es, l, v_int(1)); el_push(es, l, v_num(lx)); el_push(es, l, v_num(ly));
                    j += 4;
                }
            } else {
                let ink = glyph_ink(es, shown, g);
                if ink[2] >= ink[0] {
                    x0 = min(x0, pen + mark_x + ink[0] * k); x1 = max(x1, pen + mark_x + ink[2] * k);
                    y0 = min(y0, -mark_y - ink[3] * k); y1 = max(y1, -mark_y - ink[1] * k);
                }
            }
        }
        pen += adv_px(es, shown, g, c, gsize) + letter_gap(es, lo, lo + i - used, lo + i, lo + s.len, sp);
        if c == 32 { pen += wsp; }
        if measure {
            // Carets can land inside a ligature. Also return the shaped
            // glyph end so cluster drawing can retain the whole glyph.
            for u in used {
                let edge = if u + 1 == used { pen } else { before + (pen - before) * ((u + 1) as f64) / (used as f64) };
                el_push(es, l, v_num(edge));
                el_push(es, l, v_int(es.bd_l[i - used + u]));
                el_push(es, l, v_int(i));
            }
        }
    }
    es.ltext.resize(lo);
    if measure || mn == 6 { return l; }
    if x1 < x0 { x0 = 0.0; y0 = 0.0; x1 = 0.0; y1 = 0.0; }
    let f = es.faces[face];
    let hang = if f.horizontal.hang != NO_BASE { (f.horizontal.hang as f64) * size / f.upem } else { f.asc * 0.8 * size / f.upem };
    let ideo = if f.horizontal.ideo != NO_BASE { (f.horizontal.ideo as f64) * size / f.upem } else { -f.desc * size / f.upem };
    let nums: f64[10] = [pen, f.asc * size / f.upem, f.desc * size / f.upem, x0, y0, x1, y1, f.xh * size / f.upem, hang, ideo];
    for v in nums { el_push(es, l, v_num(v)); }
    return l;
}
// ---------------------------------------------------------------- natives
// WebGL window coordinates start at the lower left. Each clipped vertex
// supplies x, y, reciprocal w and RGBA. Interpolate colors in perspective.
fn cv_triangles(es: Es&, img: i64, data: Val) {
    if img < 0 || img >= es.imgs.len { return; }
    let m = es.imgs[img];
    es.cv_num.clear();
    let f, n = cv_read(es, data);
    if n == 4 {
        let r = clamp8(es.cv_num[f] * 255.0); let g = clamp8(es.cv_num[f + 1] * 255.0);
        let b = clamp8(es.cv_num[f + 2] * 255.0); let a = clamp8(es.cv_num[f + 3] * 255.0);
        for i in m.w * m.h { put_px(es, m.at + 4 * i, r, g, b, a); }
        return;
    }
    for i in n / 21 {
        let p = f + i * 21;
        let ax = es.cv_num[p]; let ay = es.cv_num[p + 1];
        let bx = es.cv_num[p + 7]; let by = es.cv_num[p + 8];
        let cx = es.cv_num[p + 14]; let cy = es.cv_num[p + 15];
        let area = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if area == 0.0 { continue; }
        let x0 = max(0, floor(min(ax, min(bx, cx))) as! i64);
        let x1 = min(m.w, ceil(max(ax, max(bx, cx))) as! i64);
        let y0 = max(0, floor(min(ay, min(by, cy))) as! i64);
        let y1 = min(m.h, ceil(max(ay, max(by, cy))) as! i64);
        let ia = es.cv_num[p + 2]; let ib = es.cv_num[p + 9]; let ic = es.cv_num[p + 16];
        if x1 <= x0 || y1 <= y0 { continue; }
        for y in y0..y1 {
            let py = (y as f64) + 0.5 - cy;
            for x in x0..x1 {
                let px = (x as f64) + 0.5 - cx;
                let u = ((by - cy) * px + (cx - bx) * py) / area;
                let v = ((cy - ay) * px + (ax - cx) * py) / area;
                let w = 1.0 - u - v;
                if u < -0.000000001 || v < -0.000000001 || w < -0.000000001 { continue; }
                let a = u * ia; let b = v * ib; let c = w * ic;
                let k = 255.0 / (a + b + c);
                let at = m.at + ((m.h - 1 - y) * m.w + x) * 4;
                for ch in 4 {
                    let j = p + 3 + ch;
                    es.ipix[at + ch] = clamp8((es.cv_num[j] * a + es.cv_num[j + 7] * b + es.cv_num[j + 14] * c) * k) as! u8;
                }
            }
        }
    }
}

// A page issues WebGL 2 commands on its dedicated renderer stream. The
// native interface is private to the prelude. Handles never leave their
// context and bulk transfers use the caller's existing backing stores.
fn graphics_release(es: Es&) {
    for i in es.gl_release.len {
        let _released = ks_graphics(es.gl_release[i], "release", es.cv_num[..0], es.bytes[..0], es.ipix[..0], 1);
    }
    es.gl_release.clear();
}
fn graphics_command(es: Es&, ab: i64, argc: i64) -> Val {
    let ctx = arg(es, ab, argc, 0).n as! i64;
    let op = arg(es, ab, argc, 1);
    let params = arg(es, ab, argc, 2);
    let input = arg(es, ab, argc, 3);
    let target = arg(es, ab, argc, 4);
    if op.k != VK_STR { return v_int(-1); }
    es.cv_num.clear();
    let _, count = cv_read(es, params);
    if count > 16 { return v_int(-1); }
    es.buf.clear();
    str_utf8(es, op.r, es.buf);
    let end = es.buf.len;
    if input.k == VK_STR { str_utf8(es, input.r, es.buf); }
    var off: i64 = 0;
    var n: i64 = 0;
    if input.k == VK_OBJ {
        let o = es.objs[input.r];
        if o.cls != OC_BUFFER { return v_int(-1); }
        let start = arg(es, ab, argc, 5).n as! i64;
        n = arg(es, ab, argc, 6).n as! i64;
        if start < 0 || start > o.b || n < 0 || n > o.b - start { return v_int(-1); }
        off = o.a + start;
    }
    if ctx == 0 {
        let owner = arg(es, ab, argc, 9);
        if owner.k != VK_OBJ || !str_eq_ascii(es, op.r, "create") { return v_int(0); }
        if es.gl_release.len > 0 { graphics_release(es); }
        let id = ks_graphics(0, es.buf[..end], es.cv_num[..], es.bytes[..0], es.ipix[..0], 1);
        if id > 0 && id <= 16 {
            if es.gl_owners.len <= id { es.gl_owners.resize(id + 1, -1); }
            es.gl_owners[id] = owner.r;
            return v_int(id);
        }
        return v_int(0);
    }
    let sync = if target.k == VK_UNDEF { 0 } else { 1 };
    if target.k == VK_NUM {
        let id = target.n as! i64;
        if id < 0 || id >= es.imgs.len { return v_int(-1); }
        let img = es.imgs[id];
        let size = img.w * img.h * 4;
        if img.at < 0 || size <= 0 || img.at + size > es.ipix.len { return v_int(-1); }
        let done = ks_graphics(ctx, es.buf[..end], es.cv_num[..], es.bytes[off..off+n], es.ipix[img.at..img.at+size], 1);
        if done >= 0 { bitmap_written(es, id, 0, img.h); }
        return v_int(done);
    }
    if target.k == VK_STR {
        var text: u8[>..] = [];
        text.resize(65536, 0);
        let got = ks_graphics(ctx, es.buf[..end], es.cv_num[..], es.buf[end..], text[..], 1);
        if got < 0 || got > text.len { return v_null(); }
        let s = str_new(es, text[..got]);
        return v_str(s);
    }
    if target.k == VK_OBJ {
        let outbuf = es.objs[target.r];
        if outbuf.cls != OC_BUFFER { return v_int(-1); }
        let start = arg(es, ab, argc, 7).n as! i64;
        let size = arg(es, ab, argc, 8).n as! i64;
        if start < 0 || start > outbuf.b || size < 0 || size > outbuf.b - start { return v_int(-1); }
        let dst = outbuf.a + start;
        return v_int(ks_graphics(ctx, es.buf[..end], es.cv_num[..], es.buf[end..], es.bytes[dst..dst+size], 1));
    }
    if input.k == VK_STR {
        var discard: u8[>..] = [];
        return v_int(ks_graphics(ctx, es.buf[..end], es.cv_num[..], es.buf[end..], discard[..], sync));
    }
    return v_int(ks_graphics(ctx, es.buf[..end], es.cv_num[..], es.bytes[off..off+n], es.ipix[..0], sync));
}

fn cv_native(es: Es&, id: i64, ab: i64, argc: i64) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    let a2 = arg(es, ab, argc, 2);
    let a3 = arg(es, ab, argc, 3);
    if id == 1610 { return graphics_command(es, ab, argc), true; }
    if id == 1589 {
        let img = a0.n as! i64;
        bitmap_written(es, img, 0, es.imgs[img].h);
        cv_triangles(es, img, a1);
        return v_undef(), true;
    }
    if id == 1530 { // bitmap(width, height, bitmap to write over): its number
        var reuse: i64 = -1;
        if a2.k == VK_NUM { reuse = a2.n as! i64; }
        let n = img_new(es, a0.n as! i64, a1.n as! i64, reuse);
        if a3.k == VK_OBJ { es.imgs[n].owner = a3.r; }
        return v_int(n), true;
    }
    if id == 1531 { // draw(bitmap, path, paint, stops, clips, shadow)
        cv_draw(es, a0.n as! i64, a1, a2, a3, arg(es, ab, argc, 4), arg(es, ab, argc, 5), arg(es, ab, argc, 6), arg(es, ab, argc, 7), if arg(es, ab, argc, 8).k == VK_NUM { arg(es, ab, argc, 8).n as! i64 } else { 0 });
        return v_undef(), true;
    }
    if id == 1532 { // strokePath(path, pen, dashes)
        return v_obj(cv_stroke(es, a0, a1, a2)), true;
    }
    if id == 1533 { // inPath(path, even-odd, x, y)
        return v_bool(cv_hit(es, a0, truthy(es, a1), a2.n, a3.n)), true;
    }
    if id == 1534 { // textPath(string, families, font, matrix, images, letters as pictures)
        // A geometry read in another frame may have selected its document.
        // Shape with the canvas context's font set, as fontWants does.
        if es.realms.len > 1 { show_realm(es, realm_now(es)); }
        return v_obj(cv_text(es, a0.r, a1.r, a2, a3, arg(es, ab, argc, 4), truthy(es, arg(es, ab, argc, 5)))), true;
    }
    if id == 1535 || id == 1536 { // getPixels or putPixels(bitmap, buffer, width of it, [x, y, from x, from y, width, height])
        if !buffer_has(es, a1, 0.0, 0.0) { return v_undef(), throw_type(es, "Not a buffer of pixels"); }
        let m = es.imgs[a0.n as! i64];
        let buf = es.objs[a1.r];
        let w = a2.n as! i64;
        es.cv_num.clear();
        let f, n = cv_read(es, a3);
        if n < 6 { return v_undef(), true; }
        let dx = es.cv_num[f] as! i64; let dy = es.cv_num[f + 1] as! i64;
        let sx = es.cv_num[f + 2] as! i64; let sy = es.cv_num[f + 3] as! i64; let sw = es.cv_num[f + 4] as! i64; let sh = es.cv_num[f + 5] as! i64;
        if id == 1536 { bitmap_written(es, a0.n as! i64, dy + sy, dy + sy + sh); }
        for y in sy..sy + sh { for x in sx..sx + sw {
            let px = dx + x; let py = dy + y;
            if px < 0 || py < 0 || px >= m.w || py >= m.h { continue; }
            let at = m.at + (py * m.w + px) * 4;
            let k = buf.a + (y * w + x) * 4;
            if k < buf.a || k + 4 > buf.a + buf.b { continue; }
            for c in 4 { if id == 1535 { let v = es.ipix[at + c]; es.bytes[k + c] = v; } else { let v = es.bytes[k + c]; es.ipix[at + c] = v; } }
            if id == 1536 && es.ipix[at + 3] == 0 { put_px(es, at, 0, 0, 0, 0); }
        } }
        return v_undef(), true;
    }
    if id == 1537 { // encodeImage(bitmap, 0 PNG | 1 JPEG | 2 WebP, quality): the file's bytes
        let m = es.imgs[a0.n as! i64];
        es.frame_ready = false;
        es.span_ready = false;
        es.frame_partial = false;
        es.fb.clear(); es.fa.clear();
        es.pw = m.w; es.ph = m.h;
        for i in m.w * m.h {
            let at = m.at + i * 4;
            let al = es.ipix[at + 3];
            for c in 3 {
                let v = es.ipix[at + c];
                if a1.n == 1.0 { es.fb.push(((v as i64) * (al as i64) / 255) as! u8); } else { es.fb.push(v); }
            }
            es.fa.push(al);
        }
        let u0 = es.units.len;
        // toDataURL consumes Base64 directly. Blob callers need raw bytes.
        let encode = a3.k == VK_BOOL && a3.r != 0;
        var png: u8[>..] = [];
        if a1.n == 0.0 { png_bytes(es, png); }
        else {
            es.zout.clear();
            if a1.n == 1.0 { jpeg_encode(es, a2.n as! i64); } else { webp_encode(es, true); }
        }
        let bytes = if a1.n == 0.0 { png[..] } else { es.zout[..] };
        if encode {
            let at = es.out.len;
            out_base64(es, bytes);
            for x in es.out[at..] { es.units.push(x as u16); }
            es.out.resize(at);
        } else {
            for x in bytes { es.units.push(x as u16); }
        }
        es.fa.clear();
        return fresh_text_result(es, str_from_tail(es, u0)), true;
    }
    if id == 1714 { // filterBitmap(bitmap, element or null, filters, [x, y, width, height] of the canvas in it, then 1 if pictures of other sites are involved): whether it now tells of the page's colours
        let img = a0.n as! i64;
        let m = es.imgs[img];
        let n = if a1.k == VK_OBJ && es.objs[a1.r].cls == OC_NODE { es.objs[a1.r].a } else { -1 };
        es.cv_num.clear();
        let f, cn = cv_read(es, a3);
        if cn < 4 || m.w < 1 || m.h < 1 { return v_bool(false), true; }
        let cw = es.cv_num[f + 2]; let ch = es.cv_num[f + 3];
        let flt = es.flt; let partial = es.frame_partial; let scale = es.p_s;
        es.frame_partial = false;
        es.p_s = 1.0;
        let v = layer_open(es, 0, 0, m.w, m.h);
        for i in m.w * m.h {
            let at = m.at + i * 4;
            for c in 3 { let x = es.ipix[at + c]; es.fb[es.fb_at + i * 3 + c] = x; }
            let x = es.ipix[at + 3]; es.la[es.la_at + i] = x;
        }
        es.flt = Flt { n: n, kx: 1.0, ky: 1.0, tx: es.cv_num[f], ty: es.cv_num[f + 1], bx: 0.0, by: 0.0, bw: cw, bh: ch, vw: cw, vh: ch, hot: cn > 4 && es.cv_num[f + 4] != 0.0 };
        filter_run(es, if n >= 0 { es.nodes[n].style } else { -1 }, a2.r, -1, m.w, m.h);
        let hot = es.flt.hot;
        bitmap_written(es, img, 0, m.h);
        for i in m.w * m.h {
            let at = m.at + i * 4;
            for c in 3 { let x = es.fb[es.fb_at + i * 3 + c]; es.ipix[at + c] = x; }
            let x = es.la[es.la_at + i]; es.ipix[at + 3] = x;
        }
        layer_restore(es, v);
        es.p_s = scale;
        es.frame_partial = partial;
        es.flt = flt;
        return v_bool(hot), true;
    }
    if id == 1715 { // drawingBitmap(bitmap, svg element, its width, its height, fragment or null): draws it over all of the bitmap
        let img = a0.n as! i64;
        let m = es.imgs[img];
        if a1.k != VK_OBJ || es.objs[a1.r].cls != OC_NODE || m.w < 1 || m.h < 1 { return v_undef(), true; }
        let n = es.objs[a1.r].a;
        let frag = arg(es, ab, argc, 4);
        let part = if frag.k == VK_STR { svg_view_el(es, n, frag.r) } else { -1 };
        let scale = es.p_s; let px = es.p_x; let py = es.p_y; let pm = es.pm; let partial = es.frame_partial;
        let st0 = es.cx_st; let lh0 = es.cx_lh; let zoom0 = es.cx_zoom; let node0 = es.cx_node;
        es.p_s = 1.0; es.p_x = 0.0; es.p_y = 0.0; es.frame_partial = false;
        svg_tile(es, n, m.w, m.h, m.w as f64, m.h as f64, 1.0, part, a2.n, a3.n);
        es.p_s = scale; es.p_x = px; es.p_y = py; es.pm = pm; es.frame_partial = partial;
        es.cx_st = st0; es.cx_lh = lh0; es.cx_zoom = zoom0; es.cx_node = node0;
        bitmap_written(es, img, 0, m.h);
        for i in min(m.w * m.h * 4, es.lay.len) { let x = es.lay[i]; es.ipix[m.at + i] = x; }
        return v_undef(), true;
    }
    if id == 1538 { // copyBitmap(bitmap): another just like it
        let m = es.imgs[a0.n as! i64];
        let n = img_new(es, m.w, m.h, -1);
        if a1.k == VK_OBJ { es.imgs[n].owner = a1.r; }
        let to = es.imgs[n].at;
        let size = m.w * m.h * 4;
        es.ipix[to..to + size].copy_from(es.ipix[m.at..m.at + size]);
        return v_int(n), true;
    }
    return v_undef(), true;
}
