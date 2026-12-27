// Glyphs painted by a graph of fills, gradients, transforms and mixes: version 1
// of a font's COLR table. Colours are multiplied by their alpha in es.cg, four
// numbers for each of es.cg_w x es.cg_h pixels from (es.cg_x, es.cg_y).
import ks_svg;

fn fu24(es: const Es&, at: i64) -> i64 { return fu8(es, at) * 65536 + fu16(es, at + 1); }
fn f2dot14(es: const Es&, at: i64) -> f64 { return (fi16(es, at) as f64) / 16384.0; }
fn fixed_at(es: const Es&, at: i64) -> f64 {
    let v = fu32(es, at);
    return ((if v >= 0x80000000 { v - 0x100000000 } else { v }) as f64) / 65536.0;
}
// Where the paint of a glyph is, or 0.
fn glyph_graph(es: const Es&, f: const Face&, g: i64) -> i64 {
    if fu16(es, f.colr) < 1 { return 0; }
    let off = fu32(es, f.colr + 14);
    if off <= 0 { return 0; }
    let list = f.colr + off;
    var lo: i64 = 0;
    var hi = min(fu32(es, list), 65536);
    while lo < hi {
        let m = (lo + hi) / 2;
        let id = fu16(es, list + 4 + m * 6);
        if id == g { return list + fu32(es, list + 6 + m * 6); }
        if id < g { lo = m + 1; } else { hi = m; }
    }
    return 0;
}
// The box a glyph's paint stays in, in font units.
fn glyph_clip(es: const Es&, f: const Face&, g: i64) -> f64[4], bool {
    let none: f64[4] = [0.0; 4];
    let off = fu32(es, f.colr + 22);
    if off <= 0 { return none, false; }
    let list = f.colr + off;
    var lo: i64 = 0;
    var hi = min(fu32(es, list + 1), 65536);
    while lo < hi {
        let m = (lo + hi) / 2;
        let at = list + 5 + m * 7;
        if g < fu16(es, at) { hi = m; }
        else if g > fu16(es, at + 2) { lo = m + 1; }
        else {
            let b = list + fu24(es, at + 4);
            return [fi16(es, b + 1) as f64, fi16(es, b + 3) as f64, fi16(es, b + 5) as f64, fi16(es, b + 7) as f64], true;
        }
    }
    return none, false;
}
// Draws a glyph that has such a graph. Does it?
fn draw_graph(es: Es&, face: i64, g: i64, size: f64, x: f64, y: f64, color: i64, a: f64) -> bool {
    let f = es.faces[face];
    let paint = glyph_graph(es, f, g);
    if paint == 0 { return false; }
    let k = size / f.upem;
    let clip, held = glyph_clip(es, f, g);
    var l = x - size; var t = y - size * 1.5; var r = x + size * 2.5; var b = y + size;
    if held { l = x + clip[0] * k; r = x + clip[2] * k; t = y - clip[3] * k; b = y - clip[1] * k; }
    let x0 = max(es.cx0 as f64, floor(l)); let x1 = min(es.cx1 as f64, ceil_f(r));
    let y0 = max(es.cy0 as f64, floor(t)); let y1 = min(es.cy1 as f64, ceil_f(b));
    if x1 <= x0 || y1 <= y0 { return true; }
    es.cg_x = x0; es.cg_y = y0;
    es.cg_w = x1 as! i64 - x0 as! i64; es.cg_h = y1 as! i64 - y0 as! i64;
    es.cg_ink = color;
    es.cg_left = min(4096, 64 + 100000000 / (es.cg_w * es.cg_h));
    let pm = es.pm;
    es.pm = [k, 0.0, 0.0, -k, x, y];
    let n = es.cg_w * es.cg_h;
    es.cg.clear();
    es.cg.resize(n * 4, 0.0);
    let mask = es.cv_cov.len;
    graph_walk(es, face, paint, -1, 0, 0);
    es.cv_cov.resize(mask);
    es.pm = pm;
    es.lay.clear();
    es.lay.resize(n * 4, 0);
    for i in n {
        let alpha = es.cg[i * 4 + 3];
        if alpha <= 0.0 { continue; }
        for j in 3 { es.lay[i * 4 + j] = clamp8(es.cg[i * 4 + j] / alpha * 255.0) as! u8; }
        es.lay[i * 4 + 3] = clamp8(alpha * 255.0) as! u8;
    }
    layer_onto(es, x0 as! i64, y0 as! i64, es.cg_w, es.cg_h, a, 0);
    return true;
}
// Paints one part of the graph through the mask at `mask` of es.cv_cov, onto
// the colours at `to` of es.cg.
recursive fn graph_walk(es: Es&, face: i64, p: i64, mask: i64, to: i64, depth: i64) {
    es.cg_left -= 1;
    if es.cg_left < 0 || depth > 32 { return; }
    let f = es.faces[face];
    let kind = fu8(es, p);
    if kind == 1 {
        let off = fu32(es, f.colr + 18);
        if off <= 0 { return; }
        let list = f.colr + off;
        let first = fu32(es, p + 2);
        let count = fu32(es, list);
        for i in fu8(es, p + 1) {
            if first + i < count { graph_walk(es, face, list + fu32(es, list + 4 + (first + i) * 4), mask, to, depth + 1); }
        }
        return;
    }
    if kind >= 2 && kind <= 9 { graph_fill(es, face, p, kind & 14, mask, to); return; }
    if kind == 11 {
        let next = glyph_graph(es, f, fu16(es, p + 1));
        if next > 0 { graph_walk(es, face, next, mask, to, depth + 1); }
        return;
    }
    let child = p + fu24(es, p + 1);
    if child == p { return; }
    if kind == 10 {
        let m = es.pm;
        if es.cv_cov.len > 8000000 { return; }
        es.segs.clear();
        glyph_outline(es, face, fu16(es, p + 4), m[0], m[1], m[2], m[3], m[4], m[5], 0);
        let at = es.cv_cov.len;
        cv_cover(es, es.cg_x, es.cg_y, es.cg_w, es.cg_h, false, false);
        if mask >= 0 { for i in es.cg_w * es.cg_h { es.cv_cov[at + i] *= es.cv_cov[mask + i]; } }
        graph_walk(es, face, child, at, to, depth + 1);
        es.cv_cov.resize(at);
        return;
    }
    if kind == 32 {
        // What is behind and what goes onto it, each on their own.
        let n = es.cg_w * es.cg_h * 4;
        let under = es.cg.len;
        // A picture that large in so many layers is painted without the mix.
        if under + n * 2 > 24000000 {
            graph_walk(es, face, p + fu24(es, p + 5), mask, to, depth + 1);
            graph_walk(es, face, child, mask, to, depth + 1);
            return;
        }
        es.cg.resize(under + n * 2, 0.0);
        for i in n * 2 { es.cg[under + i] = 0.0; }
        graph_walk(es, face, p + fu24(es, p + 5), -1, under, depth + 1);
        graph_walk(es, face, child, -1, under + n, depth + 1);
        graph_mix(es, fu8(es, p + 4), under, n);
        for i in n / 4 {
            let cover = if mask >= 0 { es.cv_cov[mask + i] } else { 1.0 };
            let left = 1.0 - es.cg[under + i * 4 + 3] * cover;
            for j in 4 { es.cg[to + i * 4 + j] = es.cg[under + i * 4 + j] * cover + es.cg[to + i * 4 + j] * left; }
        }
        es.cg.resize(under);
        return;
    }
    if kind < 12 || kind > 31 { return; }
    let m = es.pm;
    let v = p + 4;
    if kind <= 13 {
        let t = p + fu24(es, v);
        pm_mul(es, fixed_at(es, t), fixed_at(es, t + 4), fixed_at(es, t + 8), fixed_at(es, t + 12), fixed_at(es, t + 16), fixed_at(es, t + 20));
    } else if kind <= 15 { pm_mul(es, 1.0, 0.0, 0.0, 1.0, fi16(es, v) as f64, fi16(es, v + 2) as f64); }
    else {
        // Scaled, turned or skewed, around a point if it says one.
        let one = kind >= 20 && kind <= 27;
        let c = if one { v + 2 } else { v + 4 };
        let around = kind & 2 != 0;
        let cx = if around { fi16(es, c) as f64 } else { 0.0 };
        let cy = if around { fi16(es, c + 2) as f64 } else { 0.0 };
        if around { pm_mul(es, 1.0, 0.0, 0.0, 1.0, cx, cy); }
        let a = f2dot14(es, v);
        if kind <= 23 { pm_mul(es, a, 0.0, 0.0, if one { a } else { f2dot14(es, v + 2) }, 0.0, 0.0); }
        else if kind <= 27 { let s = m_sin(a * D_PI); let k = m_cos(a * D_PI); pm_mul(es, k, s, -s, k, 0.0, 0.0); }
        else {
            let b = f2dot14(es, v + 2);
            pm_mul(es, 1.0, m_sin(b * D_PI) / m_cos(b * D_PI), -m_sin(a * D_PI) / m_cos(a * D_PI), 1.0, 0.0, 0.0);
        }
        if around { pm_mul(es, 1.0, 0.0, 0.0, 1.0, -cx, -cy); }
    }
    graph_walk(es, face, child, mask, to, depth + 1);
    es.pm = m;
}
// A colour of the palette, with an alpha of its own.
fn graph_colour(es: Es&, face: i64, index: i64, alpha: f64) -> f64[4] {
    let c = if index == 0xFFFF { es.cg_ink | 255 } else { layer_color(es, face, index) };
    return [((c >> 24) & 255) as f64 / 255.0, ((c >> 16) & 255) as f64 / 255.0, ((c >> 8) & 255) as f64 / 255.0,
        (c & 255) as f64 / 255.0 * max(0.0, min(1.0, alpha))];
}
fn graph_put(es: Es&, at: i64, c: f64[4], cover: f64) {
    let a = c[3] * cover;
    for j in 3 { es.cg[at + j] = c[j] * a + es.cg[at + j] * (1.0 - a); }
    es.cg[at + 3] = a + es.cg[at + 3] * (1.0 - a);
}
// Fills the mask with a colour (2) or a gradient: 4 linear, 6 radial, 8 around.
fn graph_fill(es: Es&, face: i64, p: i64, kind: i64, mask: i64, to: i64) {
    let n = es.cg_w * es.cg_h;
    if kind == 2 {
        let c = graph_colour(es, face, fu16(es, p + 1), f2dot14(es, p + 3));
        for i in n {
            let cover = if mask >= 0 { es.cv_cov[mask + i] } else { 1.0 };
            if cover > 0.0 { graph_put(es, to + i * 4, c, cover); }
        }
        return;
    }
    let m = es.pm;
    let det = m[0] * m[3] - m[1] * m[2];
    if abs_f(det) < 1.0e-12 { return; }
    let varies = fu8(es, p) & 1;
    let line = p + fu24(es, p + 1);
    let extend = fu8(es, line);
    let count = min(fu16(es, line + 1), 1024);
    if count == 0 { return; }
    let stops = es.cg.len;
    for i in count {
        let at = line + 3 + i * (6 + varies * 4);
        let c = graph_colour(es, face, fu16(es, at + 2), f2dot14(es, at + 4));
        es.cg.push(f2dot14(es, at));
        for j in 4 { es.cg.push(c[j]); }
    }
    var q: f64[6] = [0.0; 6];
    for i in 6 { q[i] = fi16(es, p + 4 + i * 2) as f64; }
    if kind == 6 { q[2] = fu16(es, p + 8) as f64; q[5] = fu16(es, p + 14) as f64; }
    var dx = 0.0; var dy = 0.0; var a = 0.0;
    if kind == 4 {
        // The part of the line that is square to the one its bands lie along.
        let ux = q[4] - q[0]; let uy = q[5] - q[1];
        let long = ux * ux + uy * uy;
        dx = q[2] - q[0]; dy = q[3] - q[1];
        if long > 0.0 { let s = (dx * uy - dy * ux) / long; dx = uy * s; dy = -ux * s; }
        a = dx * dx + dy * dy;
    } else if kind == 6 {
        dx = q[3] - q[0]; dy = q[4] - q[1];
        a = dx * dx + dy * dy - (q[5] - q[2]) * (q[5] - q[2]);
    }
    let from = (f2dot14(es, p + 8) + 1.0) * 0.5;
    let turn = (f2dot14(es, p + 10) + 1.0) * 0.5 - from;
    if kind == 4 && a <= 0.0 || kind == 8 && turn == 0.0 { es.cg.resize(stops); return; }
    for y in es.cg_h { for x in es.cg_w {
        let i = y * es.cg_w + x;
        let cover = if mask >= 0 { es.cv_cov[mask + i] } else { 1.0 };
        if cover <= 0.0 { continue; }
        let px = x as f64 + es.cg_x + 0.5 - m[4]; let py = y as f64 + es.cg_y + 0.5 - m[5];
        let u = (m[3] * px - m[2] * py) / det - q[0]; let v = (m[0] * py - m[1] * px) / det - q[1];
        var t = 0.0;
        if kind == 4 { t = (u * dx + v * dy) / a; }
        else if kind == 8 { t = m_atan2(v, u) / (2.0 * D_PI); t = (t - floor(t) - from) / turn; }
        else {
            // The outermost of the circles between the two that go through here.
            let dr = q[5] - q[2];
            let b = u * dx + v * dy + q[2] * dr;
            let c = u * u + v * v - q[2] * q[2];
            if abs_f(a) < 1.0e-9 {
                if b == 0.0 { continue; }
                t = c / (2.0 * b);
                if q[2] + t * dr < 0.0 { continue; }
            } else {
                let d = b * b - a * c;
                if d < 0.0 { continue; }
                let s = sqrt(d);
                t = max((b + s) / a, (b - s) / a);
                if q[2] + t * dr < 0.0 { t = min((b + s) / a, (b - s) / a); if q[2] + t * dr < 0.0 { continue; } }
            }
        }
        let c = graph_stop(es, stops, count, extend, t);
        graph_put(es, to + i * 4, c, cover);
    } }
    es.cg.resize(stops);
}
// The colour at t of the stops at `at`: 1 repeats them, 2 goes back and forth.
fn graph_stop(es: const Es&, at: i64, n: i64, extend: i64, t0: f64) -> f64[4] {
    let lo = es.cg[at];
    let hi = es.cg[at + (n - 1) * 5];
    var t = t0;
    if extend != 0 && hi > lo {
        var k = (t - lo) / (hi - lo);
        if extend == 1 { k -= floor(k); } else { k = abs_f(k - 2.0 * floor(k / 2.0 + 0.5)); }
        t = lo + k * (hi - lo);
    }
    var i: i64 = 0;
    while i < n && es.cg[at + i * 5] <= t { i += 1; }
    let b = at + min(i, n - 1) * 5;
    let a = at + max(i - 1, 0) * 5;
    let wide = es.cg[b] - es.cg[a];
    let k = if wide > 0.0 { (t - es.cg[a]) / wide } else { 0.0 };
    var c: f64[4] = [0.0; 4];
    for j in 4 { c[j] = es.cg[a + 1 + j] + (es.cg[b + 1 + j] - es.cg[a + 1 + j]) * k; }
    return c;
}
// Mixes the n numbers after `under` onto those at `under`.
fn graph_mix(es: Es&, mode: i64, under: i64, n: i64) {
    var i: i64 = 0;
    while i < n {
        let d = under + i; let s = d + n;
        let sa = es.cg[s + 3]; let da = es.cg[d + 3];
        i += 4;
        if mode >= 13 && mode <= 27 {
            var x: f64[4] = [0.0; 4]; var y: f64[4] = [0.0; 4]; var o: f64[4] = [0.0; 4];
            for j in 3 {
                x[j] = if sa > 0.0 { es.cg[s + j] / sa } else { 0.0 };
                y[j] = if da > 0.0 { es.cg[d + j] / da } else { 0.0 };
            }
            if mode <= 23 { for j in 3 { o[j] = cv_blend(if mode == 23 { 11 } else { mode - 1 }, y[j], x[j]); } }
            else {
                let light = if mode == 27 { cv_lum(x[0], x[1], x[2]) } else { cv_lum(y[0], y[1], y[2]) };
                var r = x[0]; var g = x[1]; var b = x[2];
                if mode == 27 { r = y[0]; g = y[1]; b = y[2]; }
                if mode == 24 || mode == 25 {
                    let rich = if mode == 24 { y } else { x };
                    if mode == 25 { r = y[0]; g = y[1]; b = y[2]; }
                    let hr, hg, hb = cv_set_sat(r, g, b, max(rich[0], max(rich[1], rich[2])) - min(rich[0], min(rich[1], rich[2])));
                    r = hr; g = hg; b = hb;
                }
                let lr, lg, lb = cv_set_lum(r, g, b, light);
                o[0] = lr; o[1] = lg; o[2] = lb;
            }
            for j in 3 { es.cg[d + j] = es.cg[s + j] * (1.0 - da) + es.cg[d + j] * (1.0 - sa) + sa * da * o[j]; }
            es.cg[d + 3] = sa + da - sa * da;
            continue;
        }
        var ks = 1.0; var kd = 1.0 - sa;
        if mode == 0 { ks = 0.0; kd = 0.0; }
        else if mode == 1 { kd = 0.0; }
        else if mode == 2 { ks = 0.0; kd = 1.0; }
        else if mode == 4 { ks = 1.0 - da; kd = 1.0; }
        else if mode == 5 { ks = da; kd = 0.0; }
        else if mode == 6 { ks = 0.0; kd = sa; }
        else if mode == 7 { ks = 1.0 - da; kd = 0.0; }
        else if mode == 8 { ks = 0.0; }
        else if mode == 9 { ks = da; }
        else if mode == 10 { ks = 1.0 - da; kd = sa; }
        else if mode == 11 { ks = 1.0 - da; }
        else if mode == 12 { kd = 1.0; }
        for j in 4 { es.cg[d + j] = min(1.0, es.cg[s + j] * ks + es.cg[d + j] * kd); }
    }
}
