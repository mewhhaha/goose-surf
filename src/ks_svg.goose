// SVG: an <svg> element's shapes, or those of an SVG image. Points go through
// es.pm, from the units an element's attributes are in to device pixels.
import ks_draw;
import ks_motion;
import ks_svgtext;
import ks_use;
import ks_colour_glyph;

// What fills a shape: k 0 nothing, 1 a colour, 2 a gradient, 3 a tiled pattern.
// k: 0 nothing, 1 a colour, 2 a gradient, 3 a tile; -1 a server that can't paint,
// for which what is said after it stands in. A gradient between two circles has
// `cone`, the numbers of the inner one.
struct Paint { k: i64, c: i64 = 0, g: Grad = Grad { k: 0, rep: false, x: 0.0, y: 0.0, dx: 1.0, dy: 1.0 }, flip: bool = false, pattern: i64 = -1, tile_w: i64 = 0, tile_h: i64 = 0, cone: bool = false, fx: f64 = 0.0, fy: f64 = 0.0, fr: f64 = 0.0 }

fn svg_is(es: Es&, n: i64, name: const u8[:]) -> bool { return str_eq_ascii(es, es.nodes[n].name, name); }
// An attribute that is a length, or `other`.
fn svg_len(es: Es&, n: i64, name: const u8[:], base: f64, other: f64) -> f64 {
    let st = es.nodes[n].style;
    if st >= 0 {
        let t = svg_geometry(es, n);
        var i: i64 = 0;
        while i < t.len {
            let e = css_word_end(t, i);
            if t[i..e] == name {
                let id = dict_or(es.css_ids, atom(es, name), -1);
                if s_auto(es, st, id) { return other; }
                // Geometry is in SVG user units. A fraction of a unit
                // can span many device pixels in an objectBoundingBox.
                return s_len_raw(es, st, id, base);
            }
            i = e + 1;
        }
    }
    return svg_len_attr(es, n, name, base, other);
}
// The attribute alone, whatever the style says.
fn svg_len_attr(es: Es&, n: i64, name: const u8[:], base: f64, other: f64) -> f64 {
    let a = svg_attr(es, n, atom(es, name));
    if a < 0 { return other; }
    let s = es.strs[a];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var r = other;
    if es.vt.len > mark {
        let t = es.vt[mark];
        var fs = 16.0;
        if es.nodes[n].style >= 0 { fs = fs_for(es, es.nodes[n].style); es.cx_lh = es.nodes[n].style; }
        if t.t == VT_NUM || t.t == VT_DIM || t.t == VT_FUNC { r = css_calc_tok(es, t, fs, base); }
    }
    es.vt.resize(mark);
    return r;
}
// The DOM sampler resolves units against the same viewport as animVal.
fn svg_sampled_list(es: const Es&, n: i64, slot: i64) -> i64 {
    let lists = es.svg_motion.get(original(es, n));
    if lists {
        let value = el_get(es, lists, slot);
        if value.k == VK_OBJ && es.objs[value.r].cls == OC_ARRAY { return value.r; }
    }
    return -1;
}
// An attribute as an animation shows it now. The sampler puts names and
// values in turn: a text, or the numbers that fx_nums() reads itself.
fn svg_attr(es: const Es&, n: i64, name: i64) -> i64 {
    if es.svg_motion.count > 0 {
        let now = svg_sampled_list(es, n, 10);
        if now >= 0 {
            for i in (es.objs[now].el_len / 2) {
                let key = el_get(es, now, 2*i);
                let value = el_get(es, now, 2*i+1);
                if key.k == VK_STR && value.k == VK_STR && str_eq(es, key.r, name) { return value.r; }
            }
        }
    }
    return attr_get(es, n, name);
}
// The numbers of a list, at most four. How many?
fn svg_four(es: Es&, n: i64, name: const u8[:], v: f64[:]) -> i64 {
    if es.svg_motion.count > 0 && name == "viewBox" {
        let list = svg_sampled_list(es, n, 9);
        if list >= 0 && es.objs[list].el_len == 4 {
            for i in 4 { v[i] = el_get(es, list, i).n; }
            return 4;
        }
    }
    let a = attr_get(es, n, atom(es, name));
    return if a < 0 { 0 } else { four_said(es, a, v) };
}
fn four_said(es: Es&, a: i64, v: f64[:]) -> i64 {
    let s = es.strs[a];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var k: i64 = 0;
    for i in mark..es.vt.len { let t = es.vt[i]; if t.t == VT_NUM && k < 4 { v[k] = t.a; k += 1; } }
    es.vt.resize(mark);
    return k;
}
// The width and height an SVG has of its own, and their ratio; 0 for none.
fn svg_size(es: Es&, n: i64) -> f64, f64, f64 {
    let w, h, r = svg_dimensions(es, n);
    return max(0.0, w), max(0.0, h), r;
}
// A standalone SVG has its own initial font and no outer viewport.
// A missing dimension and a percentage are not intrinsic lengths, but
// an explicit zero is. Presentation attributes also allow unitless px.
fn svg_image_value(es: Es&, a: i64, fs: f64, font: bool) -> f64 {
    if a < 0 { return -1.0; }
    let s = es.strs[a];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var result = -1.0;
    if es.vt.len == mark + 1 {
        let t = es.vt[mark];
        let u = t.s;
        let v = t.a;
        if t.t == VT_NUM { if v >= 0.0 { result = v; } }
        else if t.t == VT_DIM {
            if v < 0.0 { es.vt.resize(mark); return -1.0; }
            let scale = v;
            if u == U_PCT && font { result = scale * fs / 100.0; }
            else if u == U_PCT && v == 0.0 { result = 0.0; }
            else if u == U_EM || u == U_REM || u == U_IC || u == U_RIC { result = scale * fs; }
            else if u == U_CH || u == U_RCH || u == U_EX || u == U_REX || u == U_CAP || u == U_RCAP || u == U_LH || u == U_RLH {
                // Initial serif face, independent of the embedding page.
                let f: i64 = 4;
                face_load(es, f);
                let face = es.faces[f];
                if u == U_CH || u == U_RCH { result = scale * fs * char_adv(es, f, '0'); }
                else if u == U_EX || u == U_REX { result = scale * fs * face.xh / face.upem; }
                else if u == U_CAP || u == U_RCAP { result = scale * fs * face.cap / face.upem; }
                else { result = scale * (face_asc(es, f, fs) + face_desc(es, f, fs) + face_gap(es, f, fs)); }
            }
            else if u >= U_VW && u <= U_VMAX || u == U_VI || u == U_VB || u >= U_CQI && u <= U_CQMAX { result = 0.0; }
            else if u == U_PX || u >= U_PT && u <= U_Q { result = css_abs_px(es, scale, u, fs); }
        }
        else if t.t == VT_FUNC && css_is_math(es, t.s) {
            result = max(0.0, css_calc_tok(es, t, fs, if font { fs } else { 1.0 }));
        }
    }
    es.vt.resize(mark);
    if result != result { return -1.0; }
    return min(result, 33554431.0);
}
fn svg_image_dimensions(es: Es&, n: i64, width: i64, height: i64, font: i64) -> f64, f64, f64 {
    let zoom = es.cx_zoom;
    es.cx_zoom = 1.0;
    let fs = svg_image_value(es, if font >= 0 && es.strs[font].len > 0 { font } else { attr_get(es, n, atom(es, "font-size")) }, 16.0, true);
    let size = if fs >= 0.0 { fs } else { 16.0 };
    let w = svg_image_value(es, if width >= 0 && es.strs[width].len > 0 { width } else { attr_get(es, n, A_WIDTH) }, size, false);
    let h = svg_image_value(es, if height >= 0 && es.strs[height].len > 0 { height } else { attr_get(es, n, A_HEIGHT) }, size, false);
    es.cx_zoom = zoom;
    let r = if w > 0.0 && h > 0.0 { w / h } else { svg_ratio(es, n) };
    return w, h, r;
}
fn svg_dimensions(es: Es&, n: i64) -> f64, f64, f64 {
    return svg_image_dimensions(es, n, -1, -1, -1);
}
// A ratio representable in integer layout units needs no conversion.
// Otherwise approximate it with a short continued fraction, so repeated
// transfers between the two axes do not drift at subpixel boundaries.
fn svg_layout_ratio(w: f64, h: f64, r: f64) -> f64 {
    if r <= 0.0 || r >= 1.0e6 || w <= 0.0 || h <= 0.0 { return r; }
    if floor(w * 64.0) == w * 64.0 && floor(h * 64.0) == h * 64.0 { return r; }
    var a = 0.0; var b = 1.0;
    var c = 1.0; var d = 0.0;
    var x = r;
    for _i in 24 {
        let n = floor(x);
        let top = a + n * c;
        let bottom = b + n * d;
        let value = top / bottom;
        if top > 0.0 && abs_f(value - r) < 0.000001 { return value; }
        if n == x { break; }
        x = 1.0 / (x - n);
        a = c; b = d; c = top; d = bottom;
    }
    return r;
}
fn svg_intrinsic_image(es: Es&, n: i64, width: i64, height: i64, font: i64, density: f64) -> ImageSize {
    let iw0, ih0, ratio = svg_image_dimensions(es, n, width, height, font);
    let r = if ratio > 0.0 && ratio < 1e100 { ratio } else { 0.0 };
    let d = if density > 0.0 { density } else { 1.0 };
    let iw = if iw0 >= 0.0 && d != 1.0 { iw0 / d } else { iw0 };
    let ih = if ih0 >= 0.0 && d != 1.0 { ih0 / d } else { ih0 };
    var w = iw;
    var h = ih;
    if r > 0.0 && w < 0.0 && h >= 0.0 { w = h * r; }
    if r > 0.0 && h < 0.0 && w >= 0.0 { h = w / r; }
    let flags = (if w >= 0.0 { 1 } else { 0 }) + (if h >= 0.0 { 2 } else { 0 });
    if w < 0.0 { w = if r > 0.0 { min(300.0, 150.0 * r) } else { 300.0 }; }
    if h < 0.0 { h = if r > 0.0 { min(150.0, 300.0 / r) } else { 150.0 }; }
    return ImageSize { w: min(w, 33554431.0), h: min(h, 33554431.0), ratio: svg_layout_ratio(iw, ih, r), flags: flags };
}
// es.pm then this, as an element's transform does.
fn pm_mul(es: Es&, a: f64, b: f64, c: f64, d: f64, e: f64, f: f64) {
    let m = es.pm;
    es.pm[0] = m[0] * a + m[2] * b;
    es.pm[1] = m[1] * a + m[3] * b;
    es.pm[2] = m[0] * c + m[2] * d;
    es.pm[3] = m[1] * c + m[3] * d;
    es.pm[4] = m[0] * e + m[2] * f + m[4];
    es.pm[5] = m[1] * e + m[3] * f + m[5];
}
// A transform list, of an attribute or a property.
fn pm_list(es: Es&, lo: i64, hi: i64, fs: f64, w: f64, h: f64) {
    let mark = es.vt.len;
    css_tokens(es, lo, hi);
    let end = es.vt.len;
    for i in mark..end {
        let t = es.vt[i];
        if t.t != VT_FUNC { continue; }
        var g: f64[6] = [0.0; 6];
        var k: i64 = 0;
        let turns = str_eq_ascii(es, t.s, "rotate") || str_eq_ascii(es, t.s, "rotatez") || has_word(es, t.s, "skew");
        let m = es.vt.len;
        css_tokens(es, t.lo, t.hi);
        for j in m..es.vt.len {
            let q = es.vt[j];
            if q.t == VT_CHAR || k >= 6 { continue; }
            if turns && (q.t == VT_DIM || (q.t == VT_NUM && k == 0)) { g[k] = tm_angle(es, q); }
            else if k == 0 { g[k] = css_calc_tok(es, q, fs, if str_eq_ascii(es, t.s, "translatey") { h } else { w }); }
            else { g[k] = css_calc_tok(es, q, fs, h); }
            k += 1;
        }
        es.vt.resize(m);
        if k == 0 { continue; }
        if str_eq_ascii(es, t.s, "translate") { pm_mul(es, 1.0, 0.0, 0.0, 1.0, g[0], g[1]); }
        else if str_eq_ascii(es, t.s, "translatex") { pm_mul(es, 1.0, 0.0, 0.0, 1.0, g[0], 0.0); }
        else if str_eq_ascii(es, t.s, "translatey") { pm_mul(es, 1.0, 0.0, 0.0, 1.0, 0.0, g[0]); }
        else if str_eq_ascii(es, t.s, "scale") { var y = g[1]; if k == 1 { y = g[0]; } pm_mul(es, g[0], 0.0, 0.0, y, 0.0, 0.0); }
        else if str_eq_ascii(es, t.s, "scalex") { pm_mul(es, g[0], 0.0, 0.0, 1.0, 0.0, 0.0); }
        else if str_eq_ascii(es, t.s, "scaley") { pm_mul(es, 1.0, 0.0, 0.0, g[0], 0.0, 0.0); }
        else if turns && has_word(es, t.s, "rotate") {
            let c = m_cos(g[0]); let s = m_sin(g[0]);
            if k >= 3 { pm_mul(es, 1.0, 0.0, 0.0, 1.0, g[1], g[2]); }
            pm_mul(es, c, s, 0.0 - s, c, 0.0, 0.0);
            if k >= 3 { pm_mul(es, 1.0, 0.0, 0.0, 1.0, 0.0 - g[1], 0.0 - g[2]); }
        }
        else if str_eq_ascii(es, t.s, "skewx") { pm_mul(es, 1.0, 0.0, m_tan(g[0]), 1.0, 0.0, 0.0); }
        else if str_eq_ascii(es, t.s, "skewy") { pm_mul(es, 1.0, m_tan(g[0]), 0.0, 1.0, 0.0, 0.0); }
        else if str_eq_ascii(es, t.s, "matrix") { pm_mul(es, g[0], g[1], g[2], g[3], g[4], g[5]); }
    }
    es.vt.resize(mark);
}
// Is there something in a transform list that attributes can't say?
fn css_only_transform(es: Es&, lo: i64, hi: i64) -> bool {
    let mark = es.vt.len;
    css_tokens(es, lo, hi);
    let end = es.vt.len;
    var is = false;
    for i in mark..end {
        let t = es.vt[i];
        if t.t != VT_FUNC { continue; }
        if has_word(es, t.s, "3d") || str_eq_ascii(es, t.s, "rotatex") || str_eq_ascii(es, t.s, "rotatey") || str_eq_ascii(es, t.s, "translatez") ||
           str_eq_ascii(es, t.s, "scalez") || str_eq_ascii(es, t.s, "skew") || str_eq_ascii(es, t.s, "perspective") { is = true; break; }
        if !has_word(es, t.s, "scale") { continue; }
        css_tokens(es, t.lo, t.hi);
        for j in end..es.vt.len { if es.vt[j].t == VT_FUNC || es.vt[j].t == VT_DIM { is = true; } }
        es.vt.resize(end);
    }
    es.vt.resize(mark);
    return is;
}
// What an element's transform is relative to: the viewport, unless
// transform-box asks for the element's own box.
recursive fn svg_transform_box(es: Es&, n: i64, st: i64) -> Rect {
    let v = style_kept_value(es, st, atom(es, "transform-box"));
    if v.k == CV_STR {
        if str_eq_ascii(es, v.s, "fill-box") || str_eq_ascii(es, v.s, "content-box") { return svg_own_box(es, n, false); }
        if str_eq_ascii(es, v.s, "stroke-box") || str_eq_ascii(es, v.s, "border-box") { return svg_own_box(es, n, true); }
    }
    return Rect { x: 0.0, y: 0.0, w: es.svg_w, h: es.svg_h };
}
// The box of an element that its transform goes by. The boxes inside of it
// can depend on ones of their own, at every level, so each is worked out
// once for the outermost. An element inside its own box has none there.
recursive fn svg_own_box(es: Es&, n: i64, stroke: bool) -> Rect {
    let key = n * 2 + (if stroke { 1 } else { 0 });
    let hit = es.svg_boxes.get(key);
    if hit { let b: SvgBox = hit; if !b.done || b.w == es.svg_w && b.h == es.svg_h { return b.box; } }
    es.svg_boxes.insert(key, SvgBox {});
    es.svg_boxing += 1;
    let r = svg_bbox_with_stroke(es, n, 0, stroke);
    es.svg_boxing -= 1;
    if es.svg_boxing == 0 { es.svg_boxes.clear(); }
    else { es.svg_boxes.insert(key, SvgBox { box: r, w: es.svg_w, h: es.svg_h, done: true }); }
    return r;
}
recursive fn svg_transform(es: Es&, n: i64, st: i64) {
    // Motion is in parent space, outside the element's own transform.
    if es.svg_motion.count > 0 {
        let motion = svg_sampled_list(es, n, 6);
        if motion >= 0 {
            pm_mul(es, el_get(es, motion, 0).n, el_get(es, motion, 1).n, el_get(es, motion, 2).n,
                el_get(es, motion, 3).n, el_get(es, motion, 4).n, el_get(es, motion, 5).n);
        }
    }
    let parts = es.styles[st].parts;
    let v = sv(es, st, X_TRANSFORM);
    if !parts && v.k != CV_STR { return; }
    // about its origin, when that is somewhere else than usual
    let r = svg_transform_box(es, n, st);
    let o = sv(es, st, X_TRANSFORM_ORIGIN);
    var ox = r.x; var oy = r.y;
    let fs = s_fs(es, st);
    if o.k == CV_STR || o.k == CV_KW {
        let q = es.strs[o.s];
        let mark = es.vt.len;
        css_tokens(es, q.start, q.start + q.len);
        let x, y = place_at(es, mark, min(es.vt.len, mark + 2), fs, r.w, r.h);
        ox += x; oy += y;
        es.vt.resize(mark);
    }
    pm_mul(es, 1.0, 0.0, 0.0, 1.0, ox, oy);
    if parts {
        es.tm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
        transform_parts(es, st, r.w, r.h);
        pm_mul(es, es.tm[0], es.tm[1], es.tm[2], es.tm[3], es.tm[4], es.tm[5]);
        svg_css_motion(es, st, ox, oy, r);
    }
    if v.k == CV_STR {
        let s = es.strs[v.s];
        if css_only_transform(es, s.start, s.start + s.len) {
            // flattened, as there's no depth in a picture
            tm_reset(es);
            transform_list(es, st, r.w, r.h);
            pm_mul(es, es.tm[0], es.tm[1], es.tm[2], es.tm[3], es.tm[4], es.tm[5]);
        } else { pm_list(es, s.start, s.start + s.len, fs, r.w, r.h); }
    }
    pm_mul(es, 1.0, 0.0, 0.0, 1.0, 0.0 - ox, 0.0 - oy);
}
// The element of n's tree with the id that es.units[lo..hi] has after a '#'.
fn svg_ref(es: Es&, n: i64, lo: i64, hi: i64) -> i64 {
    let c = svg_named(es, n, lo, hi);
    return if svg_locked(es, c, n) { -1 } else { c };
}
// What a url() refers to, in this tree or in another file: -1 if it is
// nothing, -2 while the file loads.
fn svg_ref_any(es: Es&, n: i64, t: VTok, source: i64) -> i64 {
    let file = filter_image(es, t, source, IMG_SERVER);
    if file < 0 {
        let c = svg_ref(es, n, t.lo, t.hi);
        // What a <use> shows of another file refers to things in that file.
        if c >= 0 && es.nodes[c].style < 0 && es.use_files.count > 0 && es.use_files.contains(node_root(es, c)) { svg_style(es, c); }
        return c;
    }
    if es.cssi[file].how < 2 { return -2; }
    let c = es.cssi[file].node;
    if c >= 0 { svg_style(es, c); }
    return c;
}
// Is c in something that hides its contents, where `from` isn't? What is there
// has no layout, so only a <use>, which copies it, can still show it.
fn svg_locked(es: Es&, c: i64, from: i64) -> bool {
    let by = if c >= 0 { locked_by(es, c, false) } else { -1 };
    return by >= 0 && locked_by(es, from, false) != by;
}
// A picture of an element in a canvas uses nothing from outside of the canvas,
// but for the contents of a <use>, which are its own.
fn shown_inside(es: Es&, n: i64, top: i64) -> bool {
    var c = n;
    while c >= 0 { if c == top { return true; } c = flat_up(es, c); }
    return false;
}
fn svg_named(es: Es&, n: i64, lo0: i64, hi0: i64, anywhere: bool = false) -> i64 {
    var lo = lo0;
    var hi = hi0;
    while lo < hi && (is_css_space(es.units[lo] as i64) || es.units[lo] as i64 == '"' || es.units[lo] as i64 == '\'') { lo += 1; }
    while hi > lo && (is_css_space(es.units[hi - 1] as i64) || es.units[hi - 1] as i64 == '"' || es.units[hi - 1] as i64 == '\'') { hi -= 1; }
    if lo >= hi || es.units[lo] as i64 != '#' { return -1; }
    let id = atom_units(es, es.units[lo + 1..hi]);
    let top = rule_root(es, n);
    let c = with_id(es, top, id);
    return if c >= 0 && es.apart && !anywhere && !shown_inside(es, c, es.apart_in) { -1 } else { c };
}
// The first element below root that the end of an address names: as it is
// written, or with what is escaped in it put right.
recursive fn with_id(es: Es&, root: i64, id: i64) -> i64 {
    let one = id_holder(es, id, root);
    if one >= 0 { return one; }
    let aid = atom(es, "id");
    var c = if one == -1 { -1 } else { node_next(es, root, root) };
    while c >= 0 {
        if es.nodes[c].kind == NK_ELEMENT {
            let v = attr_get(es, c, aid);
            if v >= 0 && str_eq(es, v, id) { return c; }
        }
        c = node_next(es, c, root);
    }
    if !units_have(es, es.strs[id].start, es.strs[id].start + es.strs[id].len, "%") { return -1; }
    let plain = unescaped(es, id);
    return if plain != id { with_id(es, root, plain) } else { -1 };
}
fn hex_digit(c: i64) -> i64 {
    if c >= '0' && c <= '9' { return c - '0'; }
    let l = c | 32;
    return if l >= 'a' && l <= 'f' { l - 'a' + 10 } else { -1 };
}
// The text of an address with its %xx read. It has no more of them after.
fn unescaped(es: Es&, id: i64) -> i64 {
    var s: u8[>..] = [];
    str_utf8(es, id, s);
    var o: u8[>..] = [];
    var i: i64 = 0; var any = false;
    while i < s.len {
        if s[i] == '%' && i + 2 < s.len {
            let a = hex_digit(s[i + 1] as i64); let b = hex_digit(s[i + 2] as i64);
            if a >= 0 && b >= 0 { o.push((a * 16 + b) as! u8); i += 3; any = true; continue; }
        }
        o.push(s[i]);
        i += 1;
    }
    if !any { return id; }
    var u: u16[>..] = [];
    utf8_to_units(u, o[..]);
    return atom_units(es, u[..]);
}
// Is the part of an SVG image that is asked for a <view>?
// Only the outermost svg shows one. A page's own is named by its address.
// What an address spells out is no element: it is at -2 - k in es.svg_specs.
fn svg_view_of(es: Es&, n: i64) -> i64 {
    if es.svg_view_node == -1 && es.node_svg_frag.count == 0 || es.nodes[n].name != A_SVG { return -1; }
    let up = es.nodes[n].parent;
    if up >= 0 && es.nodes[up].kind == NK_ELEMENT || nd_from(es, n) >= 0 { return -1; }
    var v = es.svg_view_node;
    if v == -1 {
        let frag = es.node_svg_frag.get(n);
        if !frag { return -1; }
        v = svg_view_el(es, n, frag);
    }
    return if v >= 0 && !svg_is(es, v, "view") { -1 } else { v };
}
fn view_box(es: Es&, view: i64, v: f64[:]) -> i64 {
    if view >= 0 { return svg_four(es, view, "viewBox", v); }
    let a = es.svg_specs[-2 - view].box;
    return if a >= 0 { four_said(es, a, v) } else { 0 };
}
// Reads "svgView(viewBox(0,0,10,10);transform(scale(2)))". One mistake and
// none of it counts.
fn svg_view_spec(es: Es&, frag: i64) -> i64 {
    let known = es.svg_spec_of.get(frag);
    if known { return known; }
    let s = es.strs[frag];
    let head = "svgView(";
    if s.len < head.len { return -1; }
    for i in head.len { if es.units[s.start + i] as i64 != head[i] as i64 { return -1; } }
    var spec = SvgSpec { box: -1, fit: -1, form: -1 };
    var i = s.start + head.len; let end = s.start + s.len;
    var ok = false;
    while i < end {
        let c = es.units[i] as i64;
        if is_css_space(c) || c == ';' { i += 1; continue; }
        if c == ')' { ok = i + 1 == end || i + 2 < end && es.units[i + 1] as i64 == '&' && es.units[i + 2] as i64 == 't'; break; }
        let from = i;
        while i < end && es.units[i] as i64 != '(' { i += 1; }
        let name = atom_units(es, es.units[from..i]);
        i += 1;
        let lo = i;
        var deep: i64 = 1;
        while i < end {
            if es.units[i] as i64 == '(' { deep += 1; } else if es.units[i] as i64 == ')' { deep -= 1; if deep == 0 { break; } }
            i += 1;
        }
        if i >= end { break; }
        let said = atom_units(es, es.units[lo..i]);
        i += 1;
        if str_eq_ascii(es, name, "viewBox") {
            var v: f64[4] = [0.0; 4];
            if four_said(es, said, v[..]) != 4 { break; }
            spec.box = said;
        } else if str_eq_ascii(es, name, "preserveAspectRatio") { spec.fit = said; }
        else if str_eq_ascii(es, name, "transform") { spec.form = said; }
        else if !str_eq_ascii(es, name, "zoomAndPan") && !str_eq_ascii(es, name, "viewTarget") { break; }
    }
    var k: i64 = -1;
    if ok { es.svg_specs.push(spec); k = -1 - es.svg_specs.len; }
    es.svg_spec_of.insert(frag, k);
    return k;
}
// The element that the end of an SVG image's address names, or -1.
fn svg_view_el(es: Es&, root: i64, frag: i64) -> i64 {
    if root < 0 || frag < 0 || es.strs[frag].len == 0 { return -1; }
    let c = with_id(es, root, frag);
    return if c >= 0 { c } else { svg_view_spec(es, unescaped(es, frag)) };
}
fn svg_href(es: Es&, n: i64) -> i64 {
    let c = svg_href_named(es, n);
    return if svg_locked(es, c, n) { -1 } else { c };
}
fn svg_href_named(es: Es&, n: i64) -> i64 {
    var a = svg_attr(es, n, atom(es, "href"));
    if a < 0 { a = attr_get(es, n, atom(es, "xlink:href")); }
    if a < 0 { return -1; }
    let s = es.strs[a];
    return svg_named(es, n, s.start, s.start + s.len, svg_is(es, n, "use"));
}
// The size of an inner svg, or of a symbol that a <use> shows. The attributes
// of the <use> count for more.
fn svg_port(es: Es&, n: i64) -> f64, f64 {
    let up = es.nodes[n].parent;
    let user = if nd_from(es, n) >= 0 && up >= 0 && es.nodes[up].kind == NK_FRAGMENT { nd_host(es, up) } else { -1 };
    let symbol = !svg_is(es, n, "svg");
    var w = if symbol { svg_len_attr(es, n, "width", es.svg_w, es.svg_w) } else { svg_len(es, n, "width", es.svg_w, es.svg_w) };
    var h = if symbol { svg_len_attr(es, n, "height", es.svg_h, es.svg_h) } else { svg_len(es, n, "height", es.svg_h, es.svg_h) };
    if user >= 0 { w = svg_len_attr(es, user, "width", es.svg_w, w); h = svg_len_attr(es, user, "height", es.svg_h, h); }
    return w, h;
}

// ------------------------------------------------------------------ shapes
// Adds the outline of a shape element, in its own units.
fn svg_outline(es: Es&, n: i64, track_arcs: bool = false) {
    let w = es.svg_w; let h = es.svg_h;
    if svg_is(es, n, "path") {
        let st = es.nodes[n].style;
        if st >= 0 {
            let v = sv(es, st, X_D);
            if v.k == CV_STR {
                let s = es.strs[v.s];
                if v.a == 1.0 { path_data(es, s.start, s.start + s.len, track_arcs); return; }
                // path("...")
                var lo = s.start;
                var hi = s.start + s.len;
                while lo < hi && es.units[lo] as i64 != '"' && es.units[lo] as i64 != '\'' { lo += 1; }
                while hi > lo && es.units[hi - 1] as i64 != '"' && es.units[hi - 1] as i64 != '\'' { hi -= 1; }
                if lo + 1 < hi { path_data(es, lo + 1, hi - 1, track_arcs); return; }
            }
        }
        // An explicit CSS d:none suppresses the attribute.
        if st >= 0 { return; }
        let a = attr_get(es, n, atom(es, "d"));
        if a >= 0 { let s = es.strs[a]; path_data(es, s.start, s.start + s.len, track_arcs); }
    }
    else if svg_is(es, n, "rect") {
        let x = svg_len(es, n, "x", w, 0.0); let y = svg_len(es, n, "y", h, 0.0);
        let rw = svg_len(es, n, "width", w, 0.0); let rh = svg_len(es, n, "height", h, 0.0);
        if rw <= 0.0 || rh <= 0.0 { return; }
        var rx = svg_len(es, n, "rx", w, -1.0); var ry = svg_len(es, n, "ry", h, -1.0);
        if rx < 0.0 { rx = ry; }
        if ry < 0.0 { ry = rx; }
        rx = max(0.0, min(rx, rw / 2.0)); ry = max(0.0, min(ry, rh / 2.0));
        let s = Shape { x0: x, y0: y, x1: x + rw, y1: y + rh, tl: rx, tr: rx, br: rx, bl: rx, tlv: ry, trv: ry, brv: ry, blv: ry };
        path_shape(es, s);
    }
    else if svg_is(es, n, "circle") {
        let r = svg_len(es, n, "r", sqrt((w * w + h * h) / 2.0), 0.0);
        let cx = svg_len(es, n, "cx", w, 0.0); let cy = svg_len(es, n, "cy", h, 0.0);
        if r > 0.0 { path_ellipse(es, cx, cy, r, r); }
    }
    else if svg_is(es, n, "ellipse") {
        var rx = svg_len(es, n, "rx", w, -1.0); var ry = svg_len(es, n, "ry", h, -1.0);
        if rx < 0.0 { rx = ry; }
        if ry < 0.0 { ry = rx; }
        let cx = svg_len(es, n, "cx", w, 0.0); let cy = svg_len(es, n, "cy", h, 0.0);
        if rx > 0.0 && ry > 0.0 { path_ellipse(es, cx, cy, rx, ry); }
    }
    else if svg_is(es, n, "line") {
        let x1 = svg_len(es, n, "x1", w, 0.0); let y1 = svg_len(es, n, "y1", h, 0.0); let x2 = svg_len(es, n, "x2", w, 0.0); let y2 = svg_len(es, n, "y2", h, 0.0);
        path_move(es, x1, y1);
        path_line(es, x2, y2);
    }
    else if svg_is(es, n, "polyline") || svg_is(es, n, "polygon") {
        let list = if es.svg_motion.count > 0 { svg_sampled_list(es, n, 7) } else { -1 };
        if list >= 0 {
            let count = es.objs[list].el_len / 2;
            for i in count {
                let x = el_get(es, list, i*2).n;
                let y = el_get(es, list, i*2 + 1).n;
                if i == 0 { path_move(es, x, y); } else { path_line(es, x, y); }
            }
            if count > 0 && svg_is(es, n, "polygon") { path_close(es); }
            return;
        }
        let a = attr_get(es, n, atom(es, "points"));
        if a < 0 { return; }
        let s = es.strs[a];
        let mark = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        var x = 0.0;
        var k: i64 = 0;
        // One thing that is wrong leaves nothing to draw.
        var apart = true;
        for i in mark..es.vt.len {
            let t = es.vt[i];
            if t.t == VT_NUM { apart = false; continue; }
            if t.t != VT_CHAR || t.s != ',' || apart { es.vt.resize(mark); return; }
            apart = true;
        }
        for i in mark..es.vt.len {
            let t = es.vt[i];
            if t.t != VT_NUM { continue; }
            if k % 2 == 0 { x = t.a; } else if k == 1 { path_move(es, x, t.a); } else { path_line(es, x, t.a); }
            k += 1;
        }
        es.vt.resize(mark);
        if k > 1 && svg_is(es, n, "polygon") { path_close(es); }
    }
}
fn svg_is_shape(es: Es&, n: i64) -> bool {
    return svg_is(es, n, "path") || svg_is(es, n, "rect") || svg_is(es, n, "circle") || svg_is(es, n, "ellipse") || svg_is(es, n, "line") || svg_is(es, n, "polyline") || svg_is(es, n, "polygon");
}
// Where the path since `from` is.
fn path_bounds(es: Es&, from: i64) -> Rect {
    cv_flatten(es, from, es.cv_num.len - from, true);
    return segs_bounds(es);
}
fn segs_bounds(es: const Es&) -> Rect {
    if es.segs.len == 0 { return Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }; }
    var x0 = 1.0e9; var y0 = 1.0e9; var x1 = -1.0e9; var y1 = -1.0e9;
    var i: i64 = 0;
    while i < es.segs.len { x0 = min(x0, es.segs[i]); x1 = max(x1, es.segs[i]); y0 = min(y0, es.segs[i + 1]); y1 = max(y1, es.segs[i + 1]); i += 2; }
    return Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// A copy of commands from..to through es.pm, at the end of es.cv_num.
fn path_through(es: Es&, from: i64, to: i64) {
    var i = from;
    while i < to {
        let op = es.cv_num[i];
        let k = cv_args(op);
        es.cv_num.push(op);
        var j: i64 = 0;
        while j < k { let x = es.cv_num[i + 1 + j]; let y = es.cv_num[i + 2 + j]; path_pt(es, x, y); j += 2; }
        i += k + 1;
    }
}
fn ink_add(es: Es&, r: Rect) {
    if !(r.w >= 0.0 && r.h >= 0.0) { es.ink.all = true; return; }
    es.ink.x0 = min(es.ink.x0, max(r.x, es.cx0 as f64)); es.ink.y0 = min(es.ink.y0, max(r.y, es.cy0 as f64));
    es.ink.x1 = max(es.ink.x1, min(r.x + r.w, es.cx1 as f64)); es.ink.y1 = max(es.ink.y1, min(r.y + r.h, es.cy1 as f64));
}
// A layer in the drawing starts at the corner of what clips it, see svg_layer_start.
fn ink_corner(es: Es&) {
    if es.cx0 != es.ink.x { es.ink.x0 = min(es.ink.x0, (es.cx0 - 1) as f64); }
    if es.cy0 != es.ink.y { es.ink.y0 = min(es.ink.y0, (es.cy0 - 1) as f64); }
}
// Fills what es.segs go around.
fn segs_fill(es: Es&, evenodd: bool, p: Paint, alpha: f64) {
    let r = segs_bounds(es);
    if es.ink.on { es.ink.left -= es.segs.len; ink_add(es, r); return; }
    let x0 = max(es.cx0, floor(r.x) as! i64); let y0 = max(es.cy0, floor(r.y) as! i64);
    let w = min(es.cx1, ceil_f(r.x + r.w) as! i64) - x0; let h = min(es.cy1, ceil_f(r.y + r.h) as! i64) - y0;
    if w <= 0 || h <= 0 { return; }
    let at = es.cv_cov.len;
    cv_cover(es, x0 as f64, y0 as f64, w, h, evenodd, false);
    let q = es.pmi;
    for y in h { for x in w {
        let cov = es.cv_cov[at + y * w + x];
        if cov <= 0.0 { continue; }
        var c = p.c;
        if p.k == 2 || p.k == 3 {
            let px = ((x + x0) as f64) + 0.5; let py = ((y + y0) as f64) + 0.5;
            let u = q[0] * px + q[2] * py + q[4]; let v = q[1] * px + q[3] * py + q[5];
            if p.k == 2 { c = grad_spread(es, p, u, v); }
            else {
                let col = ((floor(u) as! i64) % p.tile_w + p.tile_w) % p.tile_w;
                let row = ((floor(v) as! i64) % p.tile_h + p.tile_h) % p.tile_h;
                let i = (row * p.tile_w + col) * 4;
                c = ((es.lay[i] as i64) << 24) | ((es.lay[i+1] as i64) << 16) | ((es.lay[i+2] as i64) << 8) | (es.lay[i+3] as i64);
            }
        }
        // Translating into a smaller layer can put an exact half-pixel
        // just below the alpha rounding boundary.
        let coverage = if abs_f(cov - 0.5) < 1.0e-12 { 0.5 } else { cov };
        blend(es, x + x0, y + y0, c, coverage * alpha * ((c & 255) as f64) / 255.0);
    } }
    es.cv_cov.resize(at);
}
fn grad_spread(es: const Es&, p: Paint, u: f64, v: f64) -> i64 {
    if !p.flip && !p.cone { return grad_at(es, p.g, u, v); }
    var t = 0.0;
    if p.cone {
        // the last circle on the way from one to the other that this is on
        let cx = p.g.x - p.fx; let cy = p.g.y - p.fy; let cr = p.g.dx - p.fr;
        let x = u - p.fx; let y = v - p.fy;
        let a = cx * cx + cy * cy - cr * cr;
        let b = x * cx + y * cy + p.fr * cr;
        let c = x * x + y * y - p.fr * p.fr;
        var ok = false;
        if abs_f(a) < 1.0e-9 {
            if b != 0.0 { t = c / (2.0 * b); ok = p.fr + t * cr >= 0.0; }
            else if cx == 0.0 && cy == 0.0 { t = if c <= 0.0 { 0.0 } else { 1.0 }; ok = true; }
        } else {
            let d = b * b - a * c;
            if d >= 0.0 {
                let far = (b + (if a > 0.0 { sqrt(d) } else { -sqrt(d) })) / a;
                let near = (b - (if a > 0.0 { sqrt(d) } else { -sqrt(d) })) / a;
                t = far; ok = p.fr + far * cr >= 0.0;
                if !ok { t = near; ok = p.fr + near * cr >= 0.0; }
            }
        }
        if !ok { return 0; }
        if !p.flip { return grad_at(es, Grad { k: 0, rep: p.g.rep, x: 0.0, y: 0.0, dx: 1.0, dy: 0.0, space: p.g.space }, t, 0.0); }
    } else if p.g.k == 0 { t = (u - p.g.x) * p.g.dx + (v - p.g.y) * p.g.dy; } else { let x = (u - p.g.x) / p.g.dx; let y = (v - p.g.y) / p.g.dy; t = sqrt(x * x + y * y); }
    // there and back again
    t = abs_f(t - 2.0 * floor(t / 2.0 + 0.5));
    let g = Grad { k: 0, rep: false, x: 0.0, y: 0.0, dx: 1.0, dy: 0.0, space: p.g.space };
    return grad_at(es, g, t, 0.0);
}
// An attribute of a paint server, following template references.
fn paint_server_transform(es: Es&, n: i64, name: i64, w: f64, h: f64) {
    var g = n;
    for i in 8 {
        if es.svg_motion.count > 0 {
            let samples = es.svg_motion.get(g);
            if samples {
                let t = el_get(es, samples, 8);
                if t.k == VK_STR {
                    let s = es.strs[t.r];
                    pm_list(es, s.start, s.start + s.len, 16.0, w, h);
                    return;
                }
            }
        }
        let st = es.nodes[g].style;
        // Presentation attributes participate in the cascade. CSS can
        // override the local transform, including resetting it to none.
        if st >= 0 && sv(es, st, X_TRANSFORM).k == CV_STR { svg_transform(es, g, st); return; }
        let a = attr_get(es, g, name);
        if a >= 0 {
            let value = svg_transform_value(es, a);
            if value >= 0 {
                if st < 0 { let s = es.strs[value]; pm_list(es, s.start, s.start + s.len, 16.0, w, h); }
                return;
            }
        }
        g = svg_href(es, g);
        if g < 0 { break; }
    }
}
fn grad_attr(es: Es&, n: i64, name: i64) -> i64 {
    var g = n;
    for i in 8 {
        let a = svg_attr(es, g, name);
        if a >= 0 { return a; }
        g = svg_href(es, g);
        if g < 0 { return -1; }
        let _i = i;
    }
    return -1;
}
fn grad_len(es: Es&, n: i64, name: const u8[:], base: f64, other: f64) -> f64 {
    let a = grad_attr(es, n, atom(es, name));
    if a < 0 { return other * base; }
    let s = es.strs[a];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var r = other * base;
    if es.vt.len > mark { let t = es.vt[mark]; r = css_calc_tok(es, t, 16.0, base); }
    es.vt.resize(mark);
    return r;
}
// A gradient element as a paint, for a shape at `box` in its own units.
fn svg_gradient(es: Es&, n: i64, box: Rect) -> Paint {
    let radial = svg_is(es, n, "radialGradient");
    if !radial && !svg_is(es, n, "linearGradient") { return Paint { k: 0 }; }
    let ua = grad_attr(es, n, atom(es, "gradientUnits"));
    let user = ua >= 0 && str_eq_ascii(es, ua, "userSpaceOnUse");
    if !user && (box.w <= 0.0 || box.h <= 0.0) { return Paint { k: -1 }; }
    var w = 1.0; var h = 1.0; var d = 1.0;
    if user { w = es.svg_w; h = es.svg_h; d = sqrt((w * w + h * h) / 2.0); }
    var p = Paint { k: 2 };
    if radial {
        let r = grad_len(es, n, "r", d, 0.5);
        let cx = grad_len(es, n, "cx", w, 0.5); let cy = grad_len(es, n, "cy", h, 0.5);
        p.g = Grad { k: 1, rep: false, x: cx, y: cy, dx: max(r, 0.000001), dy: max(r, 0.000001) };
        p.fr = max(0.0, grad_len(es, n, "fr", d, 0.0));
        p.fx = if grad_attr(es, n, atom(es, "fx")) >= 0 { grad_len(es, n, "fx", w, 0.5) } else { cx };
        p.fy = if grad_attr(es, n, atom(es, "fy")) >= 0 { grad_len(es, n, "fy", h, 0.5) } else { cy };
        p.cone = r > 0.0 && (p.fr > 0.0 || p.fx != cx || p.fy != cy);
    } else {
        let x1 = grad_len(es, n, "x1", w, 0.0); let y1 = grad_len(es, n, "y1", h, 0.0); let x2 = grad_len(es, n, "x2", w, 1.0); let y2 = grad_len(es, n, "y2", h, 0.0);
        let l = (x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1);
        if l > 0.0 { p.g = Grad { k: 0, rep: false, x: x1, y: y1, dx: (x2 - x1) / l, dy: (y2 - y1) / l }; }
        else { p.g = Grad { k: 0, rep: false, x: x1, y: y1, dx: 0.0, dy: 0.0 }; }
    }
    let sp = grad_attr(es, n, atom(es, "spreadMethod"));
    if sp >= 0 && str_eq_ascii(es, sp, "repeat") { p.g.rep = true; }
    if sp >= 0 && str_eq_ascii(es, sp, "reflect") { p.flip = true; }
    // from device pixels to the gradient's units
    let was = es.pm;
    if !user { pm_mul(es, box.w, 0.0, 0.0, box.h, box.x, box.y); }
    paint_server_transform(es, n, atom(es, "gradientTransform"), 0.0, 0.0);
    let m = es.pm;
    es.pm = was;
    let det = m[0] * m[3] - m[1] * m[2];
    if det == 0.0 { return Paint { k: -1 }; }
    es.pmi = [m[3] / det, 0.0 - m[1] / det, 0.0 - m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
    // stops
    es.gstops.clear();
    var g = n;
    for i in 8 {
        var c = es.nodes[g].first;
        while c >= 0 {
            if es.nodes[c].kind == NK_ELEMENT && svg_is(es, c, "stop") {
                let st = es.nodes[c].style;
                let o = max(0.0, min(1.0, svg_len(es, c, "offset", 1.0, 0.0)));
                var col: i64 = 255;
                if st >= 0 { col = with_alpha(s_color(es, st, X_STOP_COLOR), s_num(es, st, X_STOP_OPACITY, 1.0)); }
                es.gstops.push(GStop { p: o, c: col });
            }
            c = es.nodes[c].next;
        }
        if es.gstops.len > 0 { break; }
        g = svg_href(es, g);
        if g < 0 { break; }
        let _i = i;
    }
    if es.gstops.len == 0 { return Paint { k: 0 }; }
    if es.gstops.len == 1 || (!radial && p.g.dx == 0.0 && p.g.dy == 0.0) { let l = es.gstops[es.gstops.len - 1]; return Paint { k: 1, c: l.c }; }
    grad_fix(es, false);
    let own = es.nodes[n].style;
    if own >= 0 {
        let how, _which = kept_of(es, own, "color-interpolation", "color-interpolation", "color-interpolation", true);
        if how >= 0 && has_word(es, how, "linearRGB") {
            p.g.space = CS_LINEAR;
            es.gcolors.clear();
            for i in es.gstops.len {
                let c = es.gstops[i].c;
                es.gstops[i].color = es.gcolors.len;
                es.gcolors.push(col_in(col_of_bytes(c), CS_LINEAR));
            }
        }
    }
    return p;
}
fn with_alpha(c: i64, a: f64) -> i64 { return (c & 0xFFFFFF00) | clamp8(((c & 255) as f64) * max(0.0, min(1.0, a))); }
// What a fill or stroke property says.
fn svg_server(es: Es&, n: i64, st: i64, prop: i64, box: Rect) -> Paint {
    let v = sv(es, st, prop);
    if v.k == CV_KW {
        if v.s == W_NONE { return Paint { k: 0 }; }
        if v.s == W_CURRENTCOLOR { return Paint { k: 1, c: s_color_own(es, st) }; }
    }
    if v.k != CV_KW && v.k != CV_STR { return Paint { k: 0 }; }
    let s = es.strs[v.s];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var r = Paint { k: 0 };
    for i in mark..es.vt.len {
        let t = es.vt[i];
        if t.t == VT_FUNC && str_eq_ascii(es, t.s, "url") {
            let g = svg_ref_any(es, n, t, v.source);
            if g >= 0 && svg_is(es, g, "pattern") && svg_is_shape(es, n) {
                r.pattern = g;
                continue;
            }
            if g >= 0 { r = svg_gradient(es, g, box); if r.k >= 0 { break; } r.k = 0; }
            continue;
        }
        if t.t == VT_IDENT && t.s == W_NONE { break; }
        let c = stop_color(es, st, t);
        if c >= 0 { r.k = 1; r.c = c; break; }
    }
    es.vt.resize(mark);
    return r;
}
// A pattern paints its children once into a transparent tile. Sample the
// tile in the inverse pattern transform while filling the shape's coverage.
// Keep the pattern stack separate from href inheritance: a tile can itself
// contain a shape painted with another pattern.
fn pattern_contents(es: Es&, n: i64) -> i64 {
    var p = n;
    for i in 8 {
        if p < 0 || !svg_is(es, p, "pattern") { return -1; }
        let parent = es.nodes[p].parent;
        if parent >= 0 && svg_is_text(es, parent) { return -1; }
        var c = es.nodes[p].first;
        while c >= 0 {
            if es.nodes[c].kind == NK_ELEMENT && es.nodes[c].ns == 1 && svg_drawn(es, c) { return p; }
            c = es.nodes[c].next;
        }
        p = svg_href(es, p);
        let _i = i;
    }
    return -1;
}
recursive fn svg_pattern(es: Es&, p: Paint, box: Rect) -> Paint {
    let n = p.pattern;
    var fallback = p;
    fallback.pattern = -1;
    if es.svg_patterns.len >= 8 { return fallback; }
    for ancestor in es.svg_patterns { if ancestor == n { return fallback; } }
    let source = pattern_contents(es, n);
    if source < 0 { return fallback; }
    let units = grad_attr(es, n, atom(es, "patternUnits"));
    let user = units >= 0 && str_eq_ascii(es, units, "userSpaceOnUse");
    let sw = es.svg_w; let sh = es.svg_h;
    let bw = if user { sw } else { 1.0 };
    let bh = if user { sh } else { 1.0 };
    var x = grad_len(es, n, "x", bw, 0.0);
    var y = grad_len(es, n, "y", bh, 0.0);
    var tw = grad_len(es, n, "width", bw, 0.0);
    var th = grad_len(es, n, "height", bh, 0.0);
    if !user {
        x = box.x + x * box.w; y = box.y + y * box.h;
        tw *= box.w; th *= box.h;
    }
    if !(tw > 0.0 && th > 0.0) { return fallback; }
    let was = es.pm;
    paint_server_transform(es, n, atom(es, "patternTransform"), sw, sh);
    pm_mul(es, 1.0, 0.0, 0.0, 1.0, x, y);
    let m = es.pm;
    es.pm = was;
    let det = m[0] * m[3] - m[1] * m[2];
    if !(abs_f(det) > 0.0) { return fallback; }
    // Rasterize near device scale but bound temporary pixels even for
    // gigantic object-relative widths or deeply nested paint servers.
    let limit = if es.svg_patterns.len == 0 { 2048.0 } else { 1024.0 };
    let w = min(limit, max(1.0, ceil_f(tw * sqrt(m[0]*m[0] + m[1]*m[1])))) as! i64;
    let h = min(limit, max(1.0, ceil_f(th * sqrt(m[2]*m[2] + m[3]*m[3])))) as! i64;
    if w <= 0 || h <= 0 { return fallback; }
    let sx = (w as f64) / tw; let sy = (h as f64) / th;
    let v = layer_open(es, 0, 0, w, h);
    es.pm = [sx, 0.0, 0.0, sy, 0.0, 0.0];
    let view = es.svg_view_node;
    es.svg_view_node = -1;
    var visible = true;
    var vb = n;
    for i in 8 {
        if vb < 0 || attr_get(es, vb, atom(es, "viewBox")) >= 0 || svg_sampled_list(es, vb, 9) >= 0 { break; }
        vb = svg_href(es, vb);
        let _i = i;
    }
    if vb >= 0 { visible = svg_view_in(es, vb, tw, th); }
    else {
        let content = grad_attr(es, n, atom(es, "patternContentUnits"));
        if content >= 0 && str_eq_ascii(es, content, "objectBoundingBox") {
            pm_mul(es, box.w, 0.0, 0.0, box.h, 0.0, 0.0);
            es.svg_w = 1.0; es.svg_h = 1.0;
        }
    }
    if visible {
        let context = es.svg_context;
        es.svg_context = -1;
        es.svg_patterns.push(n);
        svg_kids(es, source, 0);
        es.svg_patterns.resize(es.svg_patterns.len - 1);
        es.svg_context = context;
    }
    layer_back(es, v);
    es.pm = was; es.svg_w = sw; es.svg_h = sh; es.svg_view_node = view;
    es.pmi = [sx*m[3]/det, -sy*m[1]/det, -sx*m[2]/det, sy*m[0]/det,
        sx*(m[2]*m[5]-m[3]*m[4])/det, sy*(m[1]*m[4]-m[0]*m[5])/det];
    return Paint { k: 3, tile_w: w, tile_h: h };
}
fn svg_context_paint(es: Es&, n: i64, st: i64, prop: i64, box: Rect) -> Paint, Rect {
    var bounds = box;
    var owner = st;
    var key = prop;
    // A marker can itself contain a marked path. Follow context paint
    // through each reference until we find the actual paint server.
    var context = es.svg_context;
    while context >= 0 {
        let value = sv(es, owner, key);
        if value.k != CV_KW && value.k != CV_STR { break; }
        let fill = str_eq_ascii(es, value.s, "context-fill");
        if !fill && !str_eq_ascii(es, value.s, "context-stroke") { break; }
        let frame = es.svg_contexts[context];
        owner = es.nodes[frame.owner].style;
        key = if fill { X_FILL } else { X_STROKE };
        let server = sv(es, owner, key);
        if (server.k == CV_KW || server.k == CV_STR) && server.s == W_CURRENTCOLOR {
            return Paint { k: 1, c: s_color_own(es, st) }, bounds;
        }
        bounds = if svg_is(es, frame.owner, "use") { svg_bbox(es, frame.resource, 0) } else { frame.bounds };
        es.pm = frame.matrix;
        context = frame.parent;
    }
    return svg_server(es, n, owner, key, bounds), bounds;
}
fn svg_paint_of(es: Es&, n: i64, st: i64, prop: i64, box: Rect) -> Paint {
    let matrix = es.pm;
    let p, _bounds = svg_context_paint(es, n, st, prop, box);
    es.pm = matrix;
    return p;
}
recursive fn svg_shape_paint(es: Es&, n: i64, st: i64, prop: i64, box: Rect) -> Paint {
    let matrix = es.pm;
    let p, bounds = svg_context_paint(es, n, st, prop, box);
    let paint = if p.pattern < 0 { p } else if es.ink.on { Paint { k: 1 } } else { svg_pattern(es, p, bounds) };
    es.pm = matrix;
    return paint;
}
// Resolve each paint immediately before drawing. The two paint servers
// may need different tiles, gradient stops or inverse matrices.
recursive fn svg_shape(es: Es&, n: i64, st: i64, depth: i64) {
    let v = s_kw(es, st, X_VISIBILITY);
    if v == W_HIDDEN || v == W_COLLAPSE { return; }
    let m = es.pm;
    let from = es.cv_num.len;
    es.pm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let joins = es.svg_arc_joins.len;
    svg_outline(es, n, true);
    es.pm = m;
    let end = es.cv_num.len;
    if end == from { return; }
    let box = path_bounds(es, from);
    let order = svg_paint_order(es, st);
    for pass in order {
        if pass == 0 {
            let fill = svg_shape_paint(es, n, st, X_FILL, box);
            if fill.k > 0 && !svg_is(es, n, "line") {
                path_through(es, from, end);
                cv_flatten(es, end, es.cv_num.len - end, true);
                es.cv_num.resize(end);
                segs_fill(es, s_says(es, st, X_FILL_RULE, "evenodd") || s_kw(es, st, X_FILL_RULE) == atom(es, "evenodd"), fill, max(0.0, min(1.0, s_num(es, st, X_FILL_OPACITY, 1.0))));
            }
        } else if pass == 1 {
            let pen = svg_shape_paint(es, n, st, X_STROKE, box);
            if pen.k > 0 { svg_stroke(es, n, st, from, end, pen); }
        } else if svg_is(es, n, "line") || svg_is(es, n, "path") || svg_is(es, n, "polyline") || svg_is(es, n, "polygon") {
            svg_markers(es, n, st, from, end, box, depth, joins);
        }
    }
    es.svg_arc_joins.resize(joins);
    es.cv_num.resize(from);
    svg_outlined(es, n, st, depth);
}
// One rectangle of an outline, as it is on the canvas.
fn svg_turned_box(es: Es&, x0: f64, y0: f64, x1: f64, y1: f64) {
    let m = es.pm;
    let x: f64[5] = [x0, x1, x1, x0, x0];
    let y: f64[5] = [y0, y0, y1, y1, y0];
    for i in 4 {
        cv_seg(es, m[0] * x[i] + m[2] * y[i] + m[4], m[1] * x[i] + m[3] * y[i] + m[5],
            m[0] * x[i + 1] + m[2] * y[i + 1] + m[4], m[1] * x[i + 1] + m[3] * y[i + 1] + m[5]);
    }
}
fn svg_turned_ring(es: Es&, r: Rect, w: f64) {
    let x1 = r.x + r.w; let y1 = r.y + r.h;
    svg_turned_box(es, r.x, r.y, x1, r.y + w);
    svg_turned_box(es, r.x, y1 - w, x1, y1);
    svg_turned_box(es, r.x, r.y, r.x + w, y1);
    svg_turned_box(es, x1 - w, r.y, x1, y1);
}
// The outline around r where the drawing is turned, mirrored or stretched.
fn svg_turned_outline(es: Es&, st: i64, r: Rect) {
    var w = s_px(es, st, X_OUTLINE_WIDTH);
    if w <= 0.0 { return; }
    w = max(1.0, floor(w));
    let kind = s_kw(es, st, X_OUTLINE_STYLE);
    let off = if s_kw(es, st, X_OUTLINE_OFFSET) == W_INSET { -w } else { s_px(es, st, X_OUTLINE_OFFSET) };
    // Pulled in, it is at least as wide and as tall as its two sides.
    let dx = max(off, -r.w / 2.0) + w; let dy = max(off, -r.h / 2.0) + w;
    let o = Rect { x: r.x - dx, y: r.y - dy, w: r.w + dx * 2.0, h: r.h + dy * 2.0 };
    es.segs.clear();
    if kind == W_DOUBLE && w >= 3.0 {
        let thin = r0(w / 3.0);
        svg_turned_ring(es, o, thin);
        let by = w - thin;
        svg_turned_ring(es, Rect { x: o.x + by, y: o.y + by, w: o.w - by * 2.0, h: o.h - by * 2.0 }, thin);
    } else if kind == W_DASHED || kind == W_DOTTED {
        for across in 2 {
            let len = if across == 0 { o.w } else { o.h };
            let on, gap = dash_of(kind, w, len, false);
            var p = 0.0;
            while p < len - 0.01 && es.segs.len < 200000 {
                let e = min(p + on, len);
                if across == 0 {
                    svg_turned_box(es, o.x + p, o.y, o.x + e, o.y + w);
                    svg_turned_box(es, o.x + p, o.y + o.h - w, o.x + e, o.y + o.h);
                } else {
                    svg_turned_box(es, o.x, o.y + p, o.x + w, o.y + e);
                    svg_turned_box(es, o.x + o.w - w, o.y + p, o.x + o.w, o.y + e);
                }
                p += max(on + gap, 0.5);
            }
        }
    } else { svg_turned_ring(es, o, w); }
    segs_fill(es, false, Paint { k: 1, c: s_color(es, st, X_OUTLINE_COLOR) }, 1.0);
}
// The CSS outline of something drawn goes around all that it draws.
fn svg_outlined(es: Es&, n: i64, st: i64, depth: i64) {
    if s_kw(es, st, X_OUTLINE_STYLE) == W_NONE { return; }
    if es.ink.on { es.ink.all = true; return; }
    let m = es.pm;
    let r = svg_bbox_with_stroke(es, n, depth, true);
    es.pm = m;
    if r.w <= 0.0 && r.h <= 0.0 { return; }
    let even = m[1] == 0.0 && m[2] == 0.0 && m[0] == m[3] && m[0] > 0.0;
    if !even { svg_turned_outline(es, st, r); return; }
    let k = es.p_s; es.p_s = m[0];
    let around = Shape { x0: m[0] * r.x + m[4], y0: m[3] * r.y + m[5], x1: m[0] * (r.x + r.w) + m[4], y1: m[3] * (r.y + r.h) + m[5] };
    draw_outline(es, st, around);
    es.p_s = k;
}
fn svg_marker_ref(es: Es&, n: i64, st: i64, name: const u8[:]) -> i64 {
    let v, _which = kept_of(es, st, name, "marker", name, true);
    if v < 0 { return -1; }
    let marker = svg_url_text(es, n, v);
    if marker < 0 || !svg_is(es, marker, "marker") || es.nodes[marker].style < 0 { return -1; }
    for frame in es.svg_contexts { if frame.resource == marker { return -1; } }
    return marker;
}
fn svg_marker_angle(es: Es&, marker: i64, direction: f64, start: bool) -> f64 {
    let orient = svg_attr(es, marker, atom(es, "orient"));
    if orient < 0 { return 0.0; }
    if str_eq_ascii(es, orient, "auto") { return direction; }
    if str_eq_ascii(es, orient, "auto-start-reverse") {
        return if start { direction + 3.141592653589793 } else { direction };
    }
    let s = es.strs[orient];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    let angle = if es.vt.len == mark + 1 { tm_angle(es, es.vt[mark]) } else { 0.0 };
    es.vt.resize(mark);
    return angle;
}
// The reference point is in marker content coordinates, after viewBox
// fitting. Place that point on the vertex in the host's coordinate space.
recursive fn svg_marker(es: Es&, n: i64, marker: i64, box: Rect, depth: i64, x: f64, y: f64, direction: f64, start: bool) {
    let w = svg_len(es, marker, "markerWidth", es.svg_w, 3.0);
    let h = svg_len(es, marker, "markerHeight", es.svg_h, 3.0);
    if w <= 0.0 || h <= 0.0 { return; }
    let units = svg_attr(es, marker, atom(es, "markerUnits"));
    var scale = 1.0;
    if units < 0 || !str_eq_ascii(es, units, "userSpaceOnUse") {
        let st = es.nodes[n].style;
        scale = svg_value(es, st, X_STROKE_WIDTH, 1.0);
        let effect, _which = kept_of(es, st, "vector-effect", "vector-effect", "vector-effect", false);
        if effect >= 0 && str_eq_ascii(es, effect, "non-scaling-stroke") {
            let k = sqrt(abs_f(es.pm[0]*es.pm[3] - es.pm[1]*es.pm[2]));
            if k > 0.0 { scale *= es.p_s * es.svg_image_zoom / k; }
        }
        if scale <= 0.0 { return; }
    }
    let theta = svg_marker_angle(es, marker, direction, start);
    let cosine, sine = turn_pair(theta * 180.0 / D_PI);
    let c = cosine * scale; let s = sine * scale;
    let m = es.pm; let view = es.svg_view_node;
    let sw = es.svg_w; let sh = es.svg_h;
    es.svg_view_node = -1;
    es.pm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    if svg_view_in(es, marker, w, h) {
        let fit = es.pm;
        let rx = svg_len(es, marker, "refX", es.svg_w, 0.0);
        let ry = svg_len(es, marker, "refY", es.svg_h, 0.0);
        es.pm = m;
        pm_mul(es, c, s, -s, c, x, y);
        pm_mul(es, 1.0, 0.0, 0.0, 1.0, -fit[0]*rx - fit[4], -fit[3]*ry - fit[5]);
        let parent = es.svg_context;
        es.svg_context = es.svg_contexts.len;
        es.svg_contexts.push(SvgContext { parent: parent, owner: n, resource: marker, matrix: m, bounds: box });
        svg_marker_content(es, marker, depth, w, h, fit);
        es.svg_contexts.resize(es.svg_context); es.svg_context = parent;
    }
    es.pm = m; es.svg_w = sw; es.svg_h = sh; es.svg_view_node = view;
}
// Avoid applying fractional coverage twice when the marker's only
// shape already lies inside the viewport. The control hull bounds
// the whole curve, including its extrema between vertices.
fn svg_marker_inside(es: Es&, marker: i64, w: f64, h: f64, fit: f64[6]) -> bool {
    let n = next_el(es, es.nodes[marker].first);
    if n < 0 || !svg_is_shape(es, n) || next_el(es, es.nodes[n].next) >= 0 { return false; }
    let st = es.nodes[n].style;
    if st < 0 || s_kw(es, st, X_STROKE) != W_NONE || s_kw(es, st, X_FILTER) != W_NONE ||
        sv(es, st, X_TRANSFORM).k == CV_STR || es.styles[st].parts || es.svg_motion.contains(original(es, n)) { return false; }
    if svg_marker_ref(es, n, st, "marker-start") >= 0 || svg_marker_ref(es, n, st, "marker-mid") >= 0 ||
        svg_marker_ref(es, n, st, "marker-end") >= 0 { return false; }
    let m = es.pm;
    let from = es.cv_num.len;
    es.pm = fit;
    svg_outline(es, n);
    es.pm = m;
    var inside = true;
    var i = from;
    while i < es.cv_num.len && inside {
        let end = i + 1 + cv_args(es.cv_num[i]);
        i += 1;
        while i < end {
            let x = es.cv_num[i]; let y = es.cv_num[i + 1];
            if x < 0.0 || x > w || y < 0.0 || y > h { inside = false; break; }
            i += 2;
        }
    }
    es.cv_num.resize(from);
    return inside;
}
// A rotated or fractional marker viewport needs the same antialiased
// coverage as a clipPath. Only allocate the intersecting device pixels.
recursive fn svg_marker_content(es: Es&, marker: i64, depth: i64, w: f64, h: f64, fit: f64[6]) {
    let m = es.pm;
    let overflow = s_kw(es, es.nodes[marker].style, X_OVERFLOW_X);
    let clip = overflow != W_VISIBLE && overflow != W_AUTO;
    let exact = m[1] == 0.0 && m[2] == 0.0 && m[4] == floor(m[4]) && m[5] == floor(m[5]) &&
        m[0]*w == floor(m[0]*w) && m[3]*h == floor(m[3]*h);
    if !clip || exact || svg_marker_inside(es, marker, w, h, fit) {
        let x0 = es.cx0; let y0 = es.cy0; let x1 = es.cx1; let y1 = es.cy1;
        if clip { svg_clip_to(es, 0.0, 0.0, w, h); }
        pm_mul(es, fit[0], fit[1], fit[2], fit[3], fit[4], fit[5]);
        svg_kids(es, marker, depth + 1);
        es.cx0 = x0; es.cy0 = y0; es.cx1 = x1; es.cy1 = y1;
        return;
    }
    let from = es.cv_num.len;
    path_rect(es, 0.0, 0.0, w, h);
    let b = path_bounds(es, from);
    es.cv_num.resize(from);
    // Keep an extra pixel for the antialiasing kernel at the edges.
    let x = max(es.cx0, (floor(b.x) as! i64) - 1); let y = max(es.cy0, (floor(b.y) as! i64) - 1);
    let width = min(es.cx1, (ceil_f(b.x + b.w) as! i64) + 1) - x;
    let height = min(es.cy1, (ceil_f(b.y + b.h) as! i64) + 1) - y;
    if width <= 0 || height <= 0 { return; }
    if es.ink.on { ink_add(es, Rect { x: x as f64, y: y as f64, w: width as f64, h: height as f64 }); return; }
    let view = layer_open(es, x, y, width, height);
    es.pm[4] -= x as f64; es.pm[5] -= y as f64;
    let base = es.cv_cov.len;
    path_rect(es, 0.0, 0.0, w, h);
    clip_samples(es, from, false, ClipTarget { w: width, h: height });
    pm_mul(es, fit[0], fit[1], fit[2], fit[3], fit[4], fit[5]);
    for i in es.svg_contexts.len {
        es.svg_contexts[i].matrix[4] -= x as f64; es.svg_contexts[i].matrix[5] -= y as f64;
    }
    svg_kids(es, marker, depth + 1);
    for i in es.svg_contexts.len {
        es.svg_contexts[i].matrix[4] += x as f64; es.svg_contexts[i].matrix[5] += y as f64;
    }
    cover_layer(es, base, width * height);
    layer_back(es, view);
    layer_onto(es, x, y, width, height, 1.0, 0);
}
// Iterate command vertices, not the extra points from curve flattening.
// Use the first distinct control point at each end for the tangent.
recursive fn svg_markers(es: Es&, n: i64, st: i64, from: i64, end: i64, box: Rect, depth: i64, joins: i64) {
    if depth >= 40 || from + 3 > end || es.cv_num[from] != 0.0 { return; }
    let first = svg_marker_ref(es, n, st, "marker-start");
    let mid = svg_marker_ref(es, n, st, "marker-mid");
    let last = svg_marker_ref(es, n, st, "marker-end");
    if first < 0 && mid < 0 && last < 0 { return; }
    var x = es.cv_num[from + 1]; var y = es.cv_num[from + 2];
    var sx = x; var sy = y;
    var incoming = 0.0;
    var arc = joins;
    var opening = true;
    var first_angle = 0.0;
    var i = from + 3;
    while i < end {
        let op = es.cv_num[i];
        let next = i + cv_args(op) + 1;
        let ex = if op == 4.0 { sx } else { es.cv_num[next - 2] };
        let ey = if op == 4.0 { sy } else { es.cv_num[next - 1] };
        var ax = ex - x; var ay = ey - y;
        var bx = ax; var by = ay;
        var j = i + 1;
        while j < next - 2 {
            let px = es.cv_num[j]; let py = es.cv_num[j + 1];
            if px != ex || py != ey { bx = ex - px; by = ey - py; }
            j += 2;
        }
        while j > i + 1 {
            j -= 2;
            let px = es.cv_num[j]; let py = es.cv_num[j + 1];
            if px != x || py != y { ax = px - x; ay = py - y; }
        }
        let start = i == from + 3;
        let marker = if start { first } else { mid };
        let outgoing = if op == 4.0 && ax == 0.0 && ay == 0.0 { incoming } else { m_atan2(ay, ax) };
        if opening {
            first_angle = outgoing;
            // Closing a subpath joins its last edge to its first.
            var k = i;
            var px = x; var py = y;
            while k < end && es.cv_num[k] != 0.0 {
                if es.cv_num[k] == 4.0 {
                    if px != x || py != y { first_angle = svg_bisect(m_atan2(y - py, x - px), outgoing); }
                    break;
                }
                k += cv_args(es.cv_num[k]) + 1;
                px = es.cv_num[k - 2]; py = es.cv_num[k - 1];
            }
        }
        if arc < es.svg_arc_joins.len && es.svg_arc_joins[arc] == i { arc += 1; }
        else if marker >= 0 {
            let angle = if opening { first_angle } else if op == 0.0 { incoming } else { svg_bisect(incoming, outgoing) };
            svg_marker(es, n, marker, box, depth, x, y, angle, start);
        }
        incoming = if op == 4.0 { first_angle } else { m_atan2(by, bx) };
        opening = op == 0.0;
        x = ex; y = ey;
        if op == 0.0 { sx = x; sy = y; }
        i = next;
    }
    if last >= 0 { svg_marker(es, n, last, box, depth, x, y, incoming, false); }
}
fn svg_bisect(a: f64, b: f64) -> f64 {
    let mid = (a + b) * 0.5;
    if abs_f(a - b) == D_PI { return b + D_PI * 0.5; }
    return if abs_f(a - b) > D_PI { mid + D_PI } else { mid };
}
// Keep the normal order of any operations omitted from paint-order.
fn svg_paint_order(es: Es&, st: i64) -> i64[3] {
    var order: i64[3] = [0, 1, 2];
    let v, _w = kept_of(es, st, "paint-order", "paint-order", "paint-order", true);
    if v < 0 { return order; }
    let s = es.strs[v];
    var i = s.start; var count = 0;
    while i < s.start + s.len && count < 2 {
        let c = es.units[i] as i64;
        if is_css_space(c) { i += 1; continue; }
        let first = c | 32;
        let pass = if first == 'f' { 0 } else if first == 's' { 1 } else if first == 'm' { 2 } else { -1 };
        if pass < 0 { break; }
        var k = count;
        while k < 3 && order[k] != pass { k += 1; }
        if k >= 3 { break; }
        while k > count { order[k] = order[k - 1]; k -= 1; }
        order[count] = pass;
        count += 1;
        while i < s.start + s.len && !is_css_space(es.units[i] as i64) { i += 1; }
    }
    return order;
}
fn svg_strokes_first(es: Es&, st: i64) -> bool {
    let order = svg_paint_order(es, st);
    return order[0] == 1 || order[2] == 0;
}
// Draws the line of element n, along the path from..end of es.cv_num.
fn svg_stroke(es: Es&, n: i64, st: i64, from: i64, end: i64, pen: Paint) {
    let q = es.cv_num.len;
    if svg_pen(es, st) {
        // The outline and paint server follow the full transform. Only
        // the pen remains in the outer viewport's CSS pixel coordinates.
        let effect, _which = kept_of(es, st, "vector-effect", "vector-effect", "vector-effect", false);
        if effect >= 0 && str_eq_ascii(es, effect, "non-scaling-stroke") {
            let scale = es.p_s * es.svg_image_zoom;
            es.cv_num[q+4] = scale; es.cv_num[q+5] = 0.0;
            es.cv_num[q+6] = 0.0; es.cv_num[q+7] = scale;
        }
        if svg_len(es, n, "pathLength", 0.0, -1.0) == 0.0 && es.cv_num.len > q + 10 { es.cv_num.resize(q + 10); }
        let dn = es.cv_num.len - q - 10;
        let o = es.cv_num.len;
        if dn > 0 {
            // dashes are in the units its length is said in
            let said = svg_len(es, n, "pathLength", 0.0, -1.0);
            if said > 0.0 {
                cv_flatten(es, from, end - from, false);
                let k = segs_length(es) / said;
                for i in dn { es.cv_num[q + 10 + i] *= k; }
            }
        }
        path_through(es, from, end);
        cv_flatten(es, o, es.cv_num.len - o, false);
        es.cv_num.resize(o);
        es.cv_out.clear();
        cv_stroke_path(es, q, -1, q + 10, dn);
        es.cv_num.append(es.cv_out[..]);
        cv_flatten(es, o, es.cv_num.len - o, true);
        segs_fill(es, false, pen, max(0.0, min(1.0, s_num(es, st, X_STROKE_OPACITY, 1.0))));
    }
    es.cv_num.resize(q);
}
// A style's pen, with es.pm, and its dashes, at the end of es.cv_num. Does it
// draw anything?
fn svg_pen(es: Es&, st: i64) -> bool {
    let w = svg_value(es, st, X_STROKE_WIDTH, 1.0);
    if w <= 0.0 { return false; }
    es.cv_num.push(w);
    let cap = s_kw(es, st, X_STROKE_LINECAP);
    var k = 0.0;
    if cap == atom(es, "round") { k = 1.0; } else if cap == atom(es, "square") { k = 2.0; }
    es.cv_num.push(k);
    let join = s_kw(es, st, X_STROKE_LINEJOIN);
    k = 0.0;
    if join == atom(es, "round") { k = 1.0; } else if join == atom(es, "bevel") { k = 2.0; }
    es.cv_num.push(k);
    es.cv_num.push(s_num(es, st, X_STROKE_MITERLIMIT, 4.0));
    for i in 6 { let x = es.pm[i]; es.cv_num.push(x); }
    if es.pm[0] * es.pm[3] - es.pm[1] * es.pm[2] == 0.0 { return false; }
    let v = sv(es, st, X_STROKE_DASHARRAY);
    if v.k != CV_STR { return true; }
    let from = es.cv_num.len;
    es.cv_num.push(svg_value(es, st, X_STROKE_DASHOFFSET, 0.0));
    let s = es.strs[v.s];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var sum = 0.0;
    var bad = false;
    for i in mark..es.vt.len {
        let t = es.vt[i];
        if t.t == VT_CHAR { continue; }
        let d = css_calc_tok(es, t, fs_for(es, st), sqrt((es.svg_w * es.svg_w + es.svg_h * es.svg_h) / 2.0));
        if d < 0.0 { bad = true; }
        sum += d;
        es.cv_num.push(d);
    }
    es.vt.resize(mark);
    if sum <= 0.0 || bad { es.cv_num.resize(from); return true; }
    let n = es.cv_num.len - from - 1;
    if n % 2 == 1 { for i in n { let d = es.cv_num[from + 1 + i]; es.cv_num.push(d); } }
    return true;
}
// A property that is a length, with or without a unit.
fn svg_value(es: Es&, st: i64, p: i64, other: f64) -> f64 {
    let v = sv(es, st, p);
    let base = sqrt((es.svg_w * es.svg_w + es.svg_h * es.svg_h) / 2.0);
    if v.k == CV_LEN || v.k == CV_CALC { return s_len(es, st, p, base); }
    if v.k == CV_NUM { return v.a; }
    if v.k != CV_STR { return other; }
    let s = es.strs[v.s];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var r = other;
    if es.vt.len > mark { let t = es.vt[mark]; r = css_calc_tok(es, t, fs_for(es, st), base); }
    es.vt.resize(mark);
    return r;
}

// ---------------------------------------------------------------- elements
recursive fn svg_kids(es: Es&, n: i64, depth: i64) {
    var c = es.nodes[n].first;
    while c >= 0 { svg_el(es, c, depth); c = es.nodes[c].next; }
}
// The device pixels that the filters of element n read.
fn svg_filter_room(es: Es&, st: i64, box: Rect) -> i64[4] {
    let none: i64[4] = [es.cx0, es.cy0, es.cx1, es.cy1];
    if !filter_scan(es, st, X_FILTER, true) { return none; }
    let m = es.pm;
    if !(box.w > 0.0 && box.h > 0.0) { return none; }
    var x0 = 1.0e9; var y0 = 1.0e9; var x1 = -1.0e9; var y1 = -1.0e9;
    for c in 4 {
        let x = if (c & 1) == 1 { box.x + box.w } else { box.x };
        let y = if c >= 2 { box.y + box.h } else { box.y };
        let dx = m[0] * x + m[2] * y + m[4]; let dy = m[1] * x + m[3] * y + m[5];
        x0 = min(x0, dx); y0 = min(y0, dy); x1 = max(x1, dx); y1 = max(y1, dy);
    }
    let most = 1000.0;
    return [max(x0, (none[0] as f64) - most) as! i64, max(y0, (none[1] as f64) - most) as! i64,
        min(x1, (none[2] as f64) + most) as! i64, min(y1, (none[3] as f64) + most) as! i64];
}
// The part of `area` that the layer of element n needs: all that it paints and
// what its filter works with (es.flt is set for that) if it is `filtered`.
recursive fn svg_layer_area(es: Es&, n: i64, st: i64, depth: i64, area: i64[4], filtered: bool) -> i64[4] {
    let m = es.pm;
    let seen: i64[4] = [es.cx0, es.cy0, es.cx1, es.cy1];
    es.cx0 = area[0]; es.cy0 = area[1]; es.cx1 = area[2]; es.cy1 = area[3];
    es.ink = Ink { on: true, x: area[0], y: area[1] };
    svg_body(es, n, st, depth);
    var ink = es.ink;
    // A mask is painted in a layer just as large, so that what can't be
    // measured in there needs all of it too.
    if !ink.all && sv(es, st, X_MASK_IMAGE).k == CV_STR {
        for k in list_len(es, st, X_MASK_IMAGE) {
            let mask = mask_ref(es, n, st, k);
            if mask >= 0 { es.pm = m; svg_kids(es, mask, depth + 1); }
        }
        ink.all = es.ink.all;
    }
    es.ink = Ink {};
    es.pm = m;
    es.cx0 = seen[0]; es.cy0 = seen[1]; es.cx1 = seen[2]; es.cy1 = seen[3];
    if ink.all { return area; }
    var reach = 0.0;
    let v = sv(es, st, X_FILTER);
    if filtered && v.k == CV_STR {
        let s = es.strs[v.s];
        let mark = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        var url: i64 = -1;
        var urls: i64 = 0;
        for i in mark..es.vt.len {
            let t = es.vt[i];
            if t.t != VT_FUNC { continue; }
            if str_eq_ascii(es, t.s, "url") {
                let f = filter_ref(es, t, v.source);
                if f >= 0 && svg_is(es, f, "filter") && !filter_private(es, f) { url = f; urls += 1; }
            }
            else if str_eq_ascii(es, t.s, "blur") { reach += blur_reach(blur_px(es, filter_px(es, st, t)) * es.p_s); }
            else if str_eq_ascii(es, t.s, "drop-shadow") { let x, y, d, _c = shadow_of(es, st, t); reach += max(abs_f(x), abs_f(y)) * es.p_s + 1.0 + blur_reach(d * es.p_s); }
        }
        es.vt.resize(mark);
        // An feImage can show a page in there, which has no window.
        if urls > 1 || urls == 1 && (reach > 0.0 || es.svg_has_foreign) { return area; }
        if urls == 1 {
            // Nothing shows outside of the region of a filter.
            let r = fx_region(es, url);
            let b = es.flt;
            let more = fx_reach(es, url);
            let xa = r.x * b.kx + b.tx; let xb = (r.x + r.w) * b.kx + b.tx;
            let ya = r.y * b.ky + b.ty; let yb = (r.y + r.h) * b.ky + b.ty;
            ink.x0 = min(ink.x0, min(xa, xb) - more); ink.x1 = max(ink.x1, max(xa, xb) + more);
            ink.y0 = min(ink.y0, min(ya, yb) - more); ink.y1 = max(ink.y1, max(ya, yb) + more);
        }
    }
    return area_within(area, ink.x0, ink.y0, ink.x1, ink.y1, reach);
}
fn area_within(area: i64[4], x0: f64, y0: f64, x1: f64, y1: f64, reach: f64) -> i64[4] {
    if !(x1 >= x0 && y1 >= y0) { return [0, 0, 0, 0]; }
    return [max(area[0] as f64, floor(x0 - reach)) as! i64, max(area[1] as f64, floor(y0 - reach)) as! i64,
        min(area[2] as f64, ceil_f(x1 + reach)) as! i64, min(area[3] as f64, ceil_f(y1 + reach)) as! i64];
}
// Where the coordinates of a layer start: at the corner of what is seen, or at
// the corner of the layer that this is in, however much of that has pixels.
// (ink_corner sees to it that the first is never where those pixels start.)
fn svg_layer_start(es: const Es&) -> i64, i64 {
    return if es.cx0 == es.win_x { 0 } else { es.cx0 }, if es.cy0 == es.win_y { 0 } else { es.cy0 };
}
// How long a unit along an axis is on the screen, negative when it is mirrored.
fn fx_scale(along: f64, across: f64) -> f64 { return if across == 0.0 { along } else { sqrt(along * along + across * across) }; }
recursive fn svg_el(es: Es&, n: i64, depth: i64) {
    if es.nodes[n].kind != NK_ELEMENT || es.nodes[n].ns != 1 || depth > 40 { return; }
    let st = es.nodes[n].style;
    if st < 0 || s_kw(es, st, X_DISPLAY) == W_NONE { return; }
    if !svg_drawn(es, n) { return; }
    let m = es.pm;
    svg_transform(es, n, st);
    let op = s_num(es, st, X_OPACITY, 1.0);
    let whole = op < 1.0 || s_kw(es, st, X_CLIP_PATH) != W_NONE || s_kw(es, st, X_MASK_IMAGE) != W_NONE ||
        s_kw(es, st, X_FILTER) != W_NONE || s_kw(es, st, X_MIX_BLEND_MODE) != W_NORMAL ||
        s_kw(es, st, X_ISOLATION) != W_AUTO || s_says(es, st, X_WILL_CHANGE, "opacity");
    if es.ink.on {
        es.ink.left -= 100;
        if es.ink.left < 0 || filter_scan(es, st, X_FILTER, true) { es.ink.all = true; }
        if whole { ink_corner(es); }
        if !es.ink.all && op > 0.0 { svg_body(es, n, st, depth); }
        es.pm = m;
        return;
    }
    if !whole { svg_body(es, n, st, depth); es.pm = m; return; }
    let seen: i64[4] = [es.cx0, es.cy0, es.cx1, es.cy1];
    if op <= 0.0 || seen[2] <= seen[0] || seen[3] <= seen[1] { es.pm = m; return; }
    // A filter can move into sight what is out of it.
    let box = svg_bbox(es, n, depth);
    let room = svg_filter_room(es, st, box);
    let at = es.pm;
    var flt = Flt { n: n, kx: fx_scale(at[0], at[1]), ky: fx_scale(at[3], at[2]), tx: at[4], ty: at[5], bx: box.x, by: box.y, bw: box.w, bh: box.h, vw: es.svg_w, vh: es.svg_h };
    var flt_user = false;
    if box.w <= 0.0 && box.h <= 0.0 && (svg_is(es, n, "g") || svg_is(es, n, "svg") || svg_is(es, n, "a") || svg_is(es, n, "foreignObject")) && s_kw(es, st, X_FILTER) != W_NONE {
        let fn_ = svg_url(es, n, st, X_FILTER);
        if fn_ >= 0 && svg_is(es, fn_, "filter") && fx_says(es, fn_, "filterUnits", "userSpaceOnUse") { flt_user = true; }
    }
    let filtered = flt_user || box.w > 0.0 && box.h > 0.0 || (box.w > 0.0 || box.h > 0.0) && (svg_is(es, n, "path") || svg_is(es, n, "line") || svg_is(es, n, "polyline") || svg_is(es, n, "polygon"));
    es.flt = flt;
    let area = svg_layer_area(es, n, st, depth, [min(seen[0], room[0]), min(seen[1], room[1]), max(seen[2], room[2]), max(seen[3], room[3])], filtered);
    let w = area[2] - area[0]; let h = area[3] - area[1];
    if w <= 0 || h <= 0 { es.pm = m; return; }
    let left, top = svg_layer_start(es);
    let x0 = min(left, room[0]); let y0 = min(top, room[1]);
    let v = layer_open(es, x0, y0, w, h);
    layer_window(es, area[0] - x0, area[1] - y0);
    es.pm[4] -= x0 as f64;
    es.pm[5] -= y0 as f64;
    let mine = es.pm;
    svg_body(es, n, st, depth);
    es.pm = mine;
    layer_painted(es);
    flt.tx = mine[4]; flt.ty = mine[5];
    es.flt = flt;
    if filtered { filter_layer(es, st, X_FILTER, w, h); }
    es.pm = mine;
    svg_clip_layer(es, n, st, box, w, h);
    es.pm = mine;
    svg_mask_layer(es, n, st, box, w, h, depth);
    layer_close(es, v);
    es.cx0 = seen[0]; es.cy0 = seen[1]; es.cx1 = seen[2]; es.cy1 = seen[3];
    layer_onto(es, area[0], area[1], w, h, op, blend_mode(es, s_kw(es, st, X_MIX_BLEND_MODE)));
    es.pm = m;
}
// Conditions govern graphics, including children of paint resources.
// The resource elements themselves are never directly rendered.
fn svg_conditions(es: Es&, n: i64) -> bool {
    let ext = attr_get(es, n, atom(es, "requiredExtensions"));
    if ext >= 0 && !str_eq_ascii(es, ext, "http://www.w3.org/1999/xhtml") && !str_eq_ascii(es, ext, "http://www.w3.org/1998/Math/MathML") { return false; }
    let lang = attr_get(es, n, atom(es, "systemLanguage"));
    if lang < 0 { return true; }
    let s = es.strs[lang];
    let end = s.start + s.len;
    // Keep this in sync with navigator.languages.
    let preferred = atom(es, "en-US");
    var i = s.start;
    while i < end {
        while i < end && is_css_space(es.units[i] as i64) { i += 1; }
        let start = i;
        while i < end && es.units[i] as i64 != ',' { i += 1; }
        var stop = i;
        while stop > start && is_css_space(es.units[stop - 1] as i64) { stop -= 1; }
        if stop > start && lang_matches(es, preferred, atom_units(es, es.units[start..stop])) { return true; }
        i += 1;
    }
    return false;
}
fn svg_switch_child(es: Es&, n: i64) -> i64 {
    var c = es.nodes[n].first;
    while c >= 0 {
        if es.nodes[c].kind == NK_ELEMENT && es.nodes[c].ns == 1 && svg_conditions(es, c) { return c; }
        c = es.nodes[c].next;
    }
    return -1;
}
fn svg_drawn(es: Es&, n: i64) -> bool {
    if !svg_conditions(es, n) { return false; }
    return svg_is(es, n, "g") || svg_is_shape(es, n) || svg_is(es, n, "use") || svg_is(es, n, "text") || svg_is(es, n, "svg") || svg_is(es, n, "a") || svg_is(es, n, "image") || svg_is(es, n, "foreignObject") || svg_is(es, n, "switch") || svg_is_symbol(es, n);
}
// A symbol shows only where a <use> has a copy of it.
fn svg_is_symbol(es: Es&, n: i64) -> bool {
    let up = es.nodes[n].parent;
    return nd_from(es, n) >= 0 && svg_is(es, n, "symbol") && up >= 0 && es.nodes[up].kind == NK_FRAGMENT;
}
recursive fn svg_body(es: Es&, n: i64, st: i64, depth: i64) {
    let m = es.pm;
    svg_content(es, n, st, depth);
    // A shape has drawn its own.
    if s_kw(es, st, X_OUTLINE_STYLE) == W_NONE || svg_is_shape(es, n) { return; }
    let after = es.pm; let ow = es.svg_w; let oh = es.svg_h;
    es.pm = m;
    if !(svg_is(es, n, "svg") || svg_is_symbol(es, n)) || svg_inner(es, n) { svg_outlined(es, n, st, depth); }
    es.pm = after; es.svg_w = ow; es.svg_h = oh;
}
recursive fn svg_content(es: Es&, n: i64, st: i64, depth: i64) {
    if svg_is(es, n, "foreignObject") { if es.ink.on { es.ink.all = true; } else { svg_paint_foreign(es, n); } return; }
    if svg_is_shape(es, n) { svg_shape(es, n, st, depth); return; }
    if svg_is(es, n, "use") {
        let t = use_shown(es, n);
        if t < 0 { return; }
        pm_mul(es, 1.0, 0.0, 0.0, 1.0, svg_len(es, n, "x", es.svg_w, 0.0), svg_len(es, n, "y", es.svg_h, 0.0));
        let context = es.svg_context;
        es.svg_context = es.svg_contexts.len;
        es.svg_contexts.push(SvgContext { parent: context, owner: n, resource: t, matrix: es.pm, bounds: Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 } });
        svg_el(es, t, depth + 1);
        es.svg_contexts.resize(es.svg_context); es.svg_context = context;
        return;
    }
    if svg_is(es, n, "svg") || svg_is_symbol(es, n) {
        let x = svg_len(es, n, "x", es.svg_w, 0.0); let y = svg_len(es, n, "y", es.svg_h, 0.0);
        let w, h = svg_port(es, n);
        pm_mul(es, 1.0, 0.0, 0.0, 1.0, x, y);
        svg_view(es, n, w, h, depth + 1);
        return;
    }
    if svg_is(es, n, "text") { svg_text(es, n); return; }
    if svg_is(es, n, "image") { svg_image(es, n, depth); return; }
    if svg_is(es, n, "switch") {
        let c = svg_switch_child(es, n);
        if c >= 0 { svg_el(es, c, depth + 1); }
        return;
    }
    svg_kids(es, n, depth + 1);
}
// A missing dimension can come from the image. An explicit zero
// suppresses painting even when the image has a natural size.
fn svg_image_used(es: Es&, n: i64, iw: f64, ih: f64, ratio: f64) -> f64, f64 {
    var w = svg_len(es, n, "width", es.svg_w, -1.0);
    var h = svg_len(es, n, "height", es.svg_h, -1.0);
    if w < 0.0 && h < 0.0 { w = iw; h = ih; }
    if w < 0.0 { w = if ratio > 0.0 && h > 0.0 { h * ratio } else if iw > 0.0 { iw } else { 300.0 }; }
    if h < 0.0 { h = if ratio > 0.0 { w / ratio } else if ih > 0.0 { ih } else { 150.0 }; }
    return w, h;
}
fn svg_oriented_image(es: Es&, n: i64, img: i64) -> i64 {
    let st = es.nodes[n].style;
    if st >= 0 && s_kw(es, st, X_IMAGE_ORIENTATION) == W_NONE { return raw_image(es, img); }
    return shown_image(es, img);
}
fn svg_graphic_size(es: Es&, n: i64) -> f64, f64 {
    if svg_is(es, n, "image") {
        let shown = es.node_img.get(original(es, n));
        if shown {
            let img = svg_oriented_image(es, n, shown);
            let w = es.imgs[img].w as f64; let h = es.imgs[img].h as f64;
            if w > 0.0 && h > 0.0 { return svg_image_used(es, n, w, h, w / h); }
        }
        let root = es.node_svg.get(original(es, n));
        if root {
            let w, h, ratio = svg_dimensions(es, root);
            if w != 0.0 && h != 0.0 { return svg_image_used(es, n, w, h, ratio); }
        }
    }
    return svg_len(es, n, "width", es.svg_w, 0.0), svg_len(es, n, "height", es.svg_h, 0.0);
}
// Render embedded drawings in the parent's device space. Rasterizing first
// would scale non-scaling strokes along with the rest of the picture.
recursive fn svg_embedded(es: Es&, n: i64, root: i64, into: Rect, depth: i64) {
    let iw, ih, ratio = svg_dimensions(es, root);
    if iw == 0.0 || ih == 0.0 { return; }
    var w, h = svg_image_used(es, n, iw, ih, ratio);
    var x = svg_len(es, n, "x", es.svg_w, 0.0);
    var y = svg_len(es, n, "y", es.svg_h, 0.0);
    if into.w > 0.0 {
        x = into.x; y = into.y; w = into.w; h = into.h;
        if iw > 0.0 && ih > 0.0 && svg_ratio(es, root) <= 0.0 {
            // A picture with only a size keeps its shape.
            let sx, sy, ox, oy = svg_fit(es, n, iw, ih, w, h);
            x += ox; y += oy; w = iw * sx; h = ih * sy;
        }
    }
    if w <= 0.0 || h <= 0.0 { return; }
    // Ordinarily the external root fits its own viewBox into this viewport.
    // With "none" stretch the intrinsic picture independently on each axis.
    var vw = w; var vh = h;
    let fit = attr_get(es, n, atom(es, "preserveAspectRatio"));
    if svg_ratio(es, root) <= 0.0 {
        if iw > 0.0 { vw = iw; }
        if ih > 0.0 { vh = ih; }
    } else if ratio > 0.0 && fit >= 0 && has_word(es, fit, "none") {
        vw = h * ratio;
    }
    let ax = x; let ay = y; let aw = w; let ah = h;
    if ratio > 0.0 && fit >= 0 && svg_ratio(es, root) > 0.0 && !has_word(es, fit, "none") {
        // Where the element says that the whole picture goes.
        let sx, sy, ox, oy = svg_fit(es, n, ratio, 1.0, w, h);
        x += ox; y += oy; w = ratio * sx; h = sy; vw = w; vh = h;
    }
    let page_w = es.vw; let page_h = es.vh;
    es.vw = vw; es.vh = vh;
    svg_style(es, root);
    es.vw = page_w; es.vh = page_h;
    let m = es.pm; let context = es.svg_context;
    let x0 = es.cx0; let y0 = es.cy0; let x1 = es.cx1; let y1 = es.cy1;
    es.svg_context = -1;
    svg_clip_to(es, ax, ay, aw, ah);
    pm_mul(es, w / vw, 0.0, 0.0, h / vh, x, y);
    svg_view(es, root, vw, vh, depth + 1);
    es.cx0 = x0; es.cy0 = y0; es.cx1 = x1; es.cy1 = y1;
    es.pm = m; es.svg_context = context;
}
recursive fn svg_image(es: Es&, n: i64, depth: i64) { svg_image_in(es, n, Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }, depth); }
// The picture of image element n, or of an feImage in the place it has.
recursive fn svg_image_in(es: Es&, n: i64, into: Rect, depth: i64) {
    var drawing = -1;
    var img = -1;
    if (es.nodes[n].state & NS_DOM_IMAGE) != 0 {
        let shown = es.node_img.get(original(es, n));
        if shown { img = shown; }
        let root = es.node_svg.get(original(es, n));
        if root { drawing = root; }
    } else {
        // Drawings outside the DOM still resolve resources via the CSS cache.
        var a = attr_get(es, n, atom(es, "href"));
        if a < 0 { a = attr_get(es, n, atom(es, "xlink:href")); }
        if a < 0 { return; }
        let s = es.strs[a];
        let i = css_img(es, s.start, s.start + s.len, dict_or(es.use_base, rule_root(es, n), -1));
        if es.cssi[i].how == 2 { img = es.cssi[i].img; drawing = es.cssi[i].node; }
    }
    if drawing >= 0 {
        if es.ink.on { es.ink.all = true; return; }
        for root in es.svg_images { if root == drawing { return; } }
        es.svg_images.push(drawing);
        let view = es.svg_view_node;
        let frag = es.node_svg_frag.get(original(es, n));
        es.svg_view_node = if frag { svg_view_el(es, drawing, frag) } else { -1 };
        svg_embedded(es, n, drawing, into, depth);
        es.svg_images.resize(es.svg_images.len - 1);
        es.svg_view_node = view;
        return;
    }
    if img < 0 { return; }
    if es.imgs[img].now >= 0 { es.drawn_loose = true; }
    img = svg_oriented_image(es, n, img);
    let m = es.imgs[img];
    var x = svg_len(es, n, "x", es.svg_w, 0.0); var y = svg_len(es, n, "y", es.svg_h, 0.0);
    var w, h = svg_image_used(es, n, m.w as f64, m.h as f64, (m.w as f64) / (m.h as f64));
    if into.w > 0.0 { x = into.x; y = into.y; w = into.w; h = into.h; }
    if w <= 0.0 || h <= 0.0 { return; }
    let sx, sy, ox, oy = svg_fit(es, n, m.w as f64, m.h as f64, w, h);
    let p = es.pm;
    pm_mul(es, sx, 0.0, 0.0, sy, x + ox, y + oy);
    let q = es.pm;
    let det = q[0] * q[3] - q[1] * q[2];
    es.pm = p;
    if det == 0.0 { return; }
    let from = es.cv_num.len;
    path_rect(es, x, y, w, h);
    cv_flatten(es, from, es.cv_num.len - from, true);
    es.cv_num.resize(from);
    let r = segs_bounds(es);
    if es.ink.on { ink_add(es, r); return; }
    let k = 1.0 / sqrt(abs_f(det));
    for py in max(es.cy0, floor(r.y) as! i64)..min(es.cy1, ceil_f(r.y + r.h) as! i64) {
        for px in max(es.cx0, floor(r.x) as! i64)..min(es.cx1, ceil_f(r.x + r.w) as! i64) {
            let dx = (px as f64) + 0.5 - q[4]; let dy = (py as f64) + 0.5 - q[5];
            let u = (q[3] * dx - q[2] * dy) / det; let v = (q[0] * dy - q[1] * dx) / det;
            if u < 0.0 || v < 0.0 || u >= m.w as f64 || v >= m.h as f64 { continue; }
            let col, al = img_at(es, m, u, v, k, k, false);
            blend(es, px, py, col, al);
        }
    }
}
// How preserveAspectRatio puts a w x h picture in bw x bh: scales and offsets.
fn svg_fit(es: Es&, n: i64, w: f64, h: f64, bw: f64, bh: f64) -> f64, f64, f64, f64 {
    var sx = bw / w; var sy = bh / h;
    var fx = 0.5; var fy = 0.5;
    let view = svg_view_of(es, n);
    var a = if view >= 0 { attr_get(es, view, atom(es, "preserveAspectRatio")) } else if view < -1 { es.svg_specs[-2 - view].fit } else { -1 };
    if a < 0 { a = attr_get(es, n, atom(es, "preserveAspectRatio")); }
    var slice = false;
    if a >= 0 {
        if has_word(es, a, "none") { return sx, sy, 0.0, 0.0; }
        if has_word(es, a, "xMin") { fx = 0.0; } else if has_word(es, a, "xMax") { fx = 1.0; }
        if has_word(es, a, "YMin") { fy = 0.0; } else if has_word(es, a, "YMax") { fy = 1.0; }
        slice = has_word(es, a, "slice");
    }
    var s = min(sx, sy);
    if slice { s = max(sx, sy); }
    return s, s, (bw - w * s) * fx, (bh - h * s) * fy;
}
// es.pm made that of the contents of an svg or symbol element in a w x h view.
// Is there any of it?
fn svg_view_in(es: Es&, n: i64, w: f64, h: f64) -> bool {
    // The outermost svg pans in viewport coordinates, before the viewBox.
    if es.nodes[n].name == A_SVG {
        let pan = es.svg_pan.get(n);
        if pan && !svg_nested_viewport(es, n) {
            let v: SvgPan = pan;
            pm_mul(es, v.scale, 0.0, 0.0, v.scale, v.x, v.y);
        }
    }
    var v: f64[4] = [0.0; 4];
    var k: i64 = 0;
    let view = svg_view_of(es, n);
    if view != -1 {
        k = view_box(es, view, v[..]);
        if k != 4 || v[2] < 0.0 || v[3] < 0.0 { k = 0; }
    }
    if k != 4 { k = svg_four(es, n, "viewBox", v[..]); }
    es.svg_w = w; es.svg_h = h;
    if k != 4 {
        // it is zoomed as a whole
        if es.nodes[n].style >= 0 {
            let z = st_zoom(es, es.nodes[n].style);
            if z != 1.0 { es.svg_w = w / z; es.svg_h = h / z; pm_mul(es, z, 0.0, 0.0, z, 0.0, 0.0); }
        }
        view_form(es, view);
        return true;
    }
    if v[2] < 0.0 || v[3] < 0.0 { return true; }
    if v[2] == 0.0 || v[3] == 0.0 { return false; }
    let sx, sy, ox, oy = svg_fit(es, n, v[2], v[3], w, h);
    pm_mul(es, sx, 0.0, 0.0, sy, ox - v[0] * sx, oy - v[1] * sy);
    es.svg_w = v[2]; es.svg_h = v[3];
    view_form(es, view);
    return true;
}
fn view_form(es: Es&, view: i64) {
    if view >= -1 || es.svg_specs[-2 - view].form < 0 { return; }
    let s = es.strs[es.svg_specs[-2 - view].form];
    pm_list(es, s.start, s.start + s.len, 16.0, es.svg_w, es.svg_h);
}
// The same of an svg element in another.
fn svg_inner(es: Es&, n: i64) -> bool {
    let x = svg_len(es, n, "x", es.svg_w, 0.0); let y = svg_len(es, n, "y", es.svg_h, 0.0);
    let w, h = svg_port(es, n);
    pm_mul(es, 1.0, 0.0, 0.0, 1.0, x, y);
    return w > 0.0 && h > 0.0 && svg_view_in(es, n, w, h);
}
// Paints the contents of an svg or symbol element in a w x h view.
recursive fn svg_view(es: Es&, n: i64, w: f64, h: f64, depth: i64) {
    if w <= 0.0 || h <= 0.0 { return; }
    let m = es.pm;
    let ow = es.svg_w; let oh = es.svg_h;
    let x0 = es.cx0; let y0 = es.cy0; let x1 = es.cx1; let y1 = es.cy1;
    let st = es.nodes[n].style;
    if st >= 0 {
        let b = es.nodes[n].box;
        // The outermost svg has a CSS box with two independent edges.
        // Nested SVG establishes a single clipping viewport.
        if depth == 0 && b >= 0 && es.boxes[b].kind == BX_REPL {
            let m = picture_edges(es, b);
            let clip_x = m[1] < PICTURE_OPEN;
            let clip_y = m[0] < PICTURE_OPEN;
            if clip_x && clip_y { svg_clip_to(es, -m[3], -m[0], w + m[1] + m[3], h + m[0] + m[2]); }
            else if clip_x || clip_y {
                svg_clip_to(es, 0.0, 0.0, w, h);
                if !clip_x { es.cx0 = x0; es.cx1 = x1; }
                if !clip_y { es.cy0 = y0; es.cy1 = y1; }
            }
        } else if s_kw(es, st, X_OVERFLOW_X) != W_VISIBLE { svg_clip_to(es, 0.0, 0.0, w, h); }
    }
    if svg_view_in(es, n, w, h) { svg_kids(es, n, depth); }
    es.pm = m;
    es.svg_w = ow; es.svg_h = oh;
    es.cx0 = x0; es.cy0 = y0; es.cx1 = x1; es.cy1 = y1;
}
// Paint goes to a rectangle only, from here on (upright ones).
fn svg_clip_to(es: Es&, x: f64, y: f64, w: f64, h: f64) {
    let m = es.pm;
    if m[1] != 0.0 || m[2] != 0.0 { return; }
    let ax = m[0] * x + m[4]; let bx = m[0] * (x + w) + m[4];
    let ay = m[3] * y + m[5]; let by = m[3] * (y + h) + m[5];
    es.cx0 = max(es.cx0, r0(min(ax, bx)) as! i64); es.cx1 = min(es.cx1, r0(max(ax, bx)) as! i64);
    es.cy0 = max(es.cy0, r0(min(ay, by)) as! i64); es.cy1 = min(es.cy1, r0(max(ay, by)) as! i64);
}
// An element's bounding box in its own units.
recursive fn svg_bbox(es: Es&, n: i64, depth: i64) -> Rect {
    return svg_bbox_with_stroke(es, n, depth, false);
}
// A group's stroke box includes the strokes of its descendants in
// their own transforms. Dashes do not reduce the reference rectangle.
recursive fn svg_bbox_with_stroke(es: Es&, n: i64, depth: i64, stroke: bool) -> Rect {
    let m = es.pm;
    es.pm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let from = es.cv_num.len;
    svg_bbox_add(es, n, depth, true, stroke);
    es.pm = m;
    let r = path_bounds(es, from);
    es.cv_num.resize(from);
    return r;
}
recursive fn svg_bbox_add(es: Es&, n: i64, depth: i64, top: bool, stroke: bool) {
    if es.nodes[n].kind != NK_ELEMENT || depth > 40 || es.nodes[n].style < 0 { return; }
    let st = es.nodes[n].style;
    if s_kw(es, st, X_DISPLAY) == W_NONE || !(svg_drawn(es, n) || svg_is_text(es, n) || svg_is(es, n, "foreignObject")) { return; }
    let m = es.pm;
    if !top { svg_transform(es, n, st); }
    if svg_is_text(es, n) { svg_cells(es, n); }
    else if svg_is(es, n, "svg") && !top {
        let ow = es.svg_w; let oh = es.svg_h;
        if svg_inner(es, n) { var c = es.nodes[n].first; while c >= 0 { svg_bbox_add(es, c, depth + 1, false, stroke); c = es.nodes[c].next; } }
        es.svg_w = ow; es.svg_h = oh;
    }
    else if svg_is_shape(es, n) {
        let start = es.cv_num.len;
        svg_outline(es, n);
        // A line that keeps its width whatever the transform has no size here.
        let steady = style_kept_value(es, st, atom(es, "vector-effect"));
        if stroke && s_kw(es, st, X_STROKE) != W_NONE && !(steady.k == CV_STR && str_eq_ascii(es, steady.s, "non-scaling-stroke")) {
            let at = es.cv_num.len;
            if svg_pen(es, st) {
                cv_flatten(es, start, at - start, false);
                es.cv_out.clear();
                cv_stroke_path(es, at, -1, at + 10, 0);
                es.cv_num.resize(at);
                es.cv_num.append(es.cv_out[..]);
            } else { es.cv_num.resize(at); }
        }
    }
    else if svg_is(es, n, "image") || svg_is(es, n, "foreignObject") {
        let w, h = svg_graphic_size(es, n);
        if w > 0.0 && h > 0.0 { path_rect(es, svg_len(es, n, "x", es.svg_w, 0.0), svg_len(es, n, "y", es.svg_h, 0.0), w, h); }
    }
    else if svg_is(es, n, "use") {
        let t = use_shown(es, n);
        pm_mul(es, 1.0, 0.0, 0.0, 1.0, svg_len(es, n, "x", es.svg_w, 0.0), svg_len(es, n, "y", es.svg_h, 0.0));
        if t >= 0 { svg_bbox_add(es, t, depth + 1, false, stroke); }
    }
    else if svg_is(es, n, "switch") {
        let child = svg_switch_child(es, n);
        if child >= 0 { svg_bbox_add(es, child, depth + 1, false, stroke); }
    }
    else {
        let ow = es.svg_w; let oh = es.svg_h;
        var shown = true;
        // The page can't ask for the box of a copied symbol itself, only for what is around it.
        if svg_is_symbol(es, n) { let w, h = svg_port(es, n); shown = w > 0.0 && h > 0.0 && svg_view_in(es, n, w, h); }
        if shown { var c = es.nodes[n].first; while c >= 0 { svg_bbox_add(es, c, depth + 1, false, stroke); c = es.nodes[c].next; } }
        es.svg_w = ow; es.svg_h = oh;
    }
    es.pm = m;
}
// Is clipPath n one of those that are being worked out? It clips nothing then.
fn clip_loops(es: const Es&, n: i64, depth: i64) -> bool {
    for i in depth + 1 { if es.clip_in[i] == n { return true; } }
    return false;
}
// What a clipPath's shapes cover of w x h pixels, at the end of es.cv_cov.
// es.pm is of the units of what is clipped, which is at box.
recursive fn svg_clip_cover(es: Es&, cp: i64, box: Rect, dest: ClipTarget, depth: i64) {
    let w = dest.w; let h = dest.h;
    es.clip_in[depth] = cp;
    let at = es.cv_cov.len;
    es.cv_cov.resize(at + w * h, 0.0);
    let m = es.pm;
    let cs = es.nodes[cp].style;
    if cs >= 0 { svg_transform(es, cp, cs); }
    let u = svg_attr(es, cp, atom(es, "clipPathUnits"));
    if u >= 0 && str_eq_ascii(es, u, "objectBoundingBox") { pm_mul(es, box.w, 0.0, 0.0, box.h, box.x, box.y); }
    let unit = es.pm;
    var c = es.nodes[cp].first;
    while c >= 0 {
        var t: i64 = c;
        c = es.nodes[c].next;
        if es.nodes[t].kind != NK_ELEMENT || es.nodes[t].style < 0 || !svg_conditions(es, t) { continue; }
        let st = es.nodes[t].style;
        if s_kw(es, st, X_DISPLAY) == W_NONE || s_kw(es, st, X_VISIBILITY) == W_HIDDEN { continue; }
        svg_transform(es, t, st);
        if svg_is(es, t, "use") {
            pm_mul(es, 1.0, 0.0, 0.0, 1.0, svg_len(es, t, "x", es.svg_w, 0.0), svg_len(es, t, "y", es.svg_h, 0.0));
            t = use_shown(es, t);
            if t < 0 || es.nodes[t].style < 0 { es.pm = unit; continue; }
            svg_transform(es, t, es.nodes[t].style);
        }
        let child_matrix = es.pm;
        let from = es.cv_num.len;
        let cst = es.nodes[t].style;
        if svg_is_shape(es, t) { svg_outline(es, t); }
        if svg_is(es, t, "text") {
            svg_lay(es, t);
            es.segs.clear();
            let q = es.pm;
            for i in es.schars.len { let k = es.schars[i]; if svg_seen(es, k) { svg_letter(es, k, q); } }
        }
        let odd = s_kw(es, cst, X_CLIP_RULE) == atom(es, "evenodd");
        if es.cv_num.len > from { clip_samples(es, from, odd, dest); }
        else if svg_is(es, t, "text") { clip_samples(es, -1, false, dest); }
        else { es.pm = unit; continue; }
        let top = at + w * h;
        // Clip each child in its own coordinate system before taking the
        // union of siblings. Hit testing uses the same one-sample path.
        if depth < 8 && s_kw(es, cst, X_CLIP_PATH) != W_NONE {
            let nested = svg_url(es, t, cst, X_CLIP_PATH);
            if nested >= 0 && svg_is(es, nested, "clipPath") && !clip_loops(es, nested, depth) {
                es.pm = child_matrix;
                let bounds = svg_bbox(es, t, 0);
                svg_clip_cover(es, nested, bounds, dest, depth + 1);
                let sub = top + w * h;
                for i in w * h { es.cv_cov[top + i] *= es.cv_cov[sub + i]; }
                es.cv_cov.resize(sub);
            }
        }
        for i in w * h { let d = es.cv_cov[top + i]; if d > 0.0 { let e = es.cv_cov[at + i]; es.cv_cov[at + i] = e + d * (1.0 - e); } }
        es.cv_cov.resize(top);
        es.pm = unit;
    }
    es.pm = m;
    // a clipPath may be clipped itself
    if cs >= 0 && depth < 8 {
        let k = svg_url(es, cp, cs, X_CLIP_PATH);
        if k >= 0 && svg_is(es, k, "clipPath") && !clip_loops(es, k, depth) {
            svg_clip_cover(es, k, box, dest, depth + 1);
            let top = at + w * h;
            for i in w * h { let d = es.cv_cov[top + i]; let e = es.cv_cov[at + i]; es.cv_cov[at + i] = e * d; }
            es.cv_cov.resize(top);
        }
    }
}
// The element a property's url() refers to.
fn svg_url(es: Es&, n: i64, st: i64, p: i64) -> i64 {
    let v = sv(es, st, p);
    if v.k != CV_STR { return -1; }
    return svg_url_text(es, n, v.s);
}
fn svg_url_text(es: Es&, n: i64, value: i64) -> i64 {
    let s = es.strs[value];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var r: i64 = -1;
    if es.vt.len > mark { let t = es.vt[mark]; if t.t == VT_FUNC && str_eq_ascii(es, t.s, "url") { r = svg_ref_any(es, n, t, -1); } }
    es.vt.resize(mark);
    return r;
}
// The element that the clip-path of n's style refers to: -1 if there is none,
// -2 while the file it is in loads, when nothing is let through.
fn svg_clip_ref(es: Es&, n: i64, st: i64) -> i64 {
    let v = sv(es, st, X_CLIP_PATH);
    if v.k != CV_STR { return -1; }
    let s = es.strs[v.s];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var r: i64 = -1;
    if es.vt.len > mark {
        let t = es.vt[mark];
        if t.t == VT_FUNC && str_eq_ascii(es, t.s, "url") {
            r = svg_ref_any(es, n, t, v.source);
        }
    }
    es.vt.resize(mark);
    return if r == -2 || r >= 0 && svg_is(es, r, "clipPath") { r } else { -1 };
}
recursive fn svg_clip_layer(es: Es&, n: i64, st: i64, box: Rect, w: i64, h: i64) {
    let base = es.cv_cov.len;
    if svg_clip_value(es, n, st, box, ClipTarget { w: w, h: h }) { cover_layer(es, base, w * h); }
}
recursive fn svg_clip_value(es: Es&, n: i64, st: i64, box: Rect, dest: ClipTarget) -> bool {
    let v = sv(es, st, X_CLIP_PATH);
    if v.k != CV_STR { return false; }
    let c = svg_clip_ref(es, n, st);
    if c == -2 { es.cv_cov.resize(es.cv_cov.len + dest.w * dest.h, 0.0); return true; }
    if c >= 0 {
        svg_clip_cover(es, c, box, dest, 0);
        return true;
    }
    let mark = es.vt.len;
    let s = es.strs[v.s];
    css_tokens(es, s.start, s.start + s.len);
    var f: i64 = -1;
    var word: i64 = -1;
    for i in mark..es.vt.len {
        if es.vt[i].t == VT_FUNC { f = i; }
        else if es.vt[i].t == VT_IDENT { word = es.vt[i].s; }
    }
    var done = false;
    if (f >= 0 && !str_eq_ascii(es, es.vt[f].s, "url")) || (f < 0 && word >= 0) {
        var r = box;
        if word >= 0 && str_eq_ascii(es, word, "view-box") { r = Rect { x: 0.0, y: 0.0, w: es.svg_w, h: es.svg_h }; }
        else if word < 0 || (str_eq_ascii(es, word, "stroke-box") || str_eq_ascii(es, word, "border-box") || str_eq_ascii(es, word, "margin-box")) {
            r = svg_bbox_with_stroke(es, n, 0, true);
        }
        let from = es.cv_num.len;
        var odd = false;
        if f >= 0 { let t = es.vt[f]; odd = path_basic(es, t, r, st); }
        else { path_rect(es, r.x, r.y, r.w, r.h); }
        clip_samples(es, from, odd, dest);
        done = true;
    }
    es.vt.resize(mark);
    return done;
}
// A mask in a display:none subtree supplies no rendered resource.
// As with a missing reference, SVG skips the effect while CSS paints
// an empty image for that layer.
fn svg_mask_available(es: Es&, n: i64) -> bool {
    return n >= 0 && svg_is(es, n, "mask") && es.nodes[n].style >= 0 && style_displayed(es, es.nodes[n].style);
}
recursive fn svg_mask_layer(es: Es&, n: i64, st: i64, box: Rect, w: i64, h: i64, depth: i64) {
    if depth > 10 || sv(es, st, X_MASK_IMAGE).k != CV_STR { return; }
    let count = list_len(es, st, X_MASK_IMAGE);
    let base = es.cv_cov.len;
    if count == 1 {
        let m = mask_ref(es, n, st, 0);
        if m >= 0 {
            svg_mask_cover(es, m, box, w, h, depth);
            cover_layer(es, base, w * h);
            return;
        }
    }
    let matrix = es.pm;
    let vw = es.svg_w; let vh = es.svg_h;
    es.cv_cov.resize(base + w * h, 0.0);
    var any = false;
    var k = count - 1;
    while k >= 0 {
        let ref = mask_ref(es, n, st, k);
        let op = mask_operation(es, st, k, count);
        if ref >= 0 {
            svg_mask_cover(es, ref, box, w, h, depth);
            let top = base + w * h;
            for i in w * h { es.cv_cov[base + i] = mask_combine(es.cv_cov[top + i], es.cv_cov[base + i], op); }
            es.cv_cov.resize(top);
            any = true;
        } else {
            // Fragment URLs with no rendered mask have no effect on SVG.
            let lo, hi = list_at(es, st, X_MASK_IMAGE, k);
            let mark = es.vt.len;
            css_tokens(es, lo, hi);
            var picture = false;
            var missing = false;
            var outside = false; // of the canvas that n is in, whose page isn't told
            if es.vt.len > mark { let t = es.vt[mark]; missing = t.t == VT_FUNC && str_eq_ascii(es, t.s, "url") && !url_is_local(es, t); outside = es.apart && t.t == VT_FUNC && !missing && svg_named(es, n, t.lo, t.hi, true) >= 0; picture = pic_of(es, t, false, -1, sv(es, st, X_MASK_IMAGE).source, IMG_MASK).k != 0; }
            es.vt.resize(mark);
            if picture {
                var area = box;
                if !list_is(es, st, X_MASK_ORIGIN, k, "fill-box") && !list_is(es, st, X_MASK_ORIGIN, k, "content-box") && !list_is(es, st, X_MASK_ORIGIN, k, "padding-box") {
                    area = svg_bbox_with_stroke(es, n, depth, true);
                }
                if list_is(es, st, X_MASK_ORIGIN, k, "view-box") { area = Rect { x: 0.0, y: 0.0, w: vw, h: vh }; }
                es.pm = matrix;
                svg_picture_mask(es, st, k, area, w, h, base, op);
                any = true;
            } else if missing && count > 1 || outside {
                // A picture that isn't there is one with nothing in it.
                for i in w * h { es.cv_cov[base + i] = mask_combine(0.0, es.cv_cov[base + i], op); }
                any = true;
            }
        }
        es.pm = matrix; es.svg_w = vw; es.svg_h = vh;
        k -= 1;
    }
    if any { cover_layer(es, base, w * h); } else { es.cv_cov.resize(base); }
}
// Rasterize CSS image tiles in local user space, then sample through
// the inverse SVG transform. Bound the scratch image for large viewBoxes.
recursive fn svg_picture_mask(es: Es&, st: i64, k: i64, area: Rect, w: i64, h: i64, base: i64, op: i64) {
    let m = es.pm;
    let det = m[0] * m[3] - m[1] * m[2];
    if !(abs_f(det) > 0.0 && area.w > 0.0 && area.h > 0.0) { return; }
    let z = min(3072.0 / max(area.w, area.h), sqrt(abs_f(det)));
    if !(z > 0.0) { return; }
    let rw = max(1, ceil_f(area.w * z) as! i64); let rh = max(1, ceil_f(area.h * z) as! i64);
    let v = layer_open(es, 0, 0, rw, rh);
    es.p_x = area.x; es.p_y = area.y; es.p_s = z;
    let all = Shape { x0: 0.0, y0: 0.0, x1: rw as f64, y1: rh as f64 };
    draw_layer(es, st, -1, true, k, all, area, 0);
    layer_close(es, v);
    let lum = list_is(es, st, X_MASK_MODE, k, "luminance");
    for y in h {
        let dy = ((y + es.win_y) as f64) + 0.5 - m[5];
        for x in w {
            let dx = ((x + es.win_x) as f64) + 0.5 - m[4];
            let u = ((m[3] * dx - m[2] * dy) / det - area.x) * z;
            let t = ((m[0] * dy - m[1] * dx) / det - area.y) * z;
            var a = 0.0;
            if u >= 0.0 && u < rw as f64 && t >= 0.0 && t < rh as f64 { a = mask_alpha(es, (t as! i64) * rw + (u as! i64), lum); }
            let at = base + y * w + x;
            es.cv_cov[at] = mask_combine(a, es.cv_cov[at], op);
        }
    }
}
// What a mask element lets through, at the end of es.cv_cov.
recursive fn svg_mask_cover(es: Es&, m: i64, box: Rect, w: i64, h: i64, depth: i64) {
    let wx = es.win_x; let wy = es.win_y;
    let v = layer_open(es, 0, 0, w, h);
    layer_window(es, wx, wy);
    let was = es.pm;
    let u = svg_attr(es, m, atom(es, "maskUnits"));
    if u >= 0 && str_eq_ascii(es, u, "userSpaceOnUse") {
        svg_clip_to(es, svg_len(es, m, "x", es.svg_w, 0.0 - es.svg_w / 10.0), svg_len(es, m, "y", es.svg_h, 0.0 - es.svg_h / 10.0), svg_len(es, m, "width", es.svg_w, es.svg_w * 1.2), svg_len(es, m, "height", es.svg_h, es.svg_h * 1.2));
    } else {
        svg_clip_to(es, box.x + box.w * svg_len(es, m, "x", 1.0, -0.1), box.y + box.h * svg_len(es, m, "y", 1.0, -0.1), box.w * svg_len(es, m, "width", 1.0, 1.2), box.h * svg_len(es, m, "height", 1.0, 1.2));
    }
    let cu = svg_attr(es, m, atom(es, "maskContentUnits"));
    if cu >= 0 && str_eq_ascii(es, cu, "objectBoundingBox") { pm_mul(es, box.w, 0.0, 0.0, box.h, box.x, box.y); }
    if locked_by(es, m, false) < 0 { svg_kids(es, m, depth + 1); }
    es.pm = was;
    layer_painted(es);
    layer_close(es, v);
    es.cx0 = 0; es.cy0 = 0; es.cx1 = w; es.cy1 = h;
    let st = es.nodes[m].style;
    let alpha = st >= 0 && s_says(es, st, X_MASK_TYPE, "alpha");
    for i in w * h {
        var a = (es.lay[i * 4 + 3] as f64) / 255.0;
        if !alpha && a > 0.0 { a = a * ((es.lay[i * 4] as f64) * 0.2125 + (es.lay[i * 4 + 1] as f64) * 0.7154 + (es.lay[i * 4 + 2] as f64) * 0.0721) / 255.0; }
        es.cv_cov.push(a);
    }
}

// ---------------------------------------------------------------- pictures
// Styles for the elements of an SVG image, which the page's sheets don't reach.
fn svg_style(es: Es&, root: i64) {
    if es.nodes[root].style >= 0 { return; }
    let top = node_root(es, root);
    uses_sync(es, top);
    // A picture has its own style root. Keep it out of the embedding
    // document's cascade, even when it is first painted during printing.
    let doc_st = es.root_st;
    let vars = es.root_vars;
    let named = es.named_use.len;
    let regs = es.reg_use.len;
    let funcs = es.func_use.len;
    let n = es.act.len;
    es.act_held.clear();
    for i in n { let a = es.act[i]; es.act_held.push(a); }
    es.act.clear();
    es.rule_stale = true;
    css_activate(es, es.ua_sheet, 0, -1);
    css_collect(es, top);
    let fs = es.root_fs;
    let font_doc = es.font_doc;
    es.font_doc = if top == es.doc { -1 } else { top };
    style_tree(es, top);
    es.font_doc = font_doc;
    es.root_fs = fs;
    es.root_st = doc_st;
    // The index was rebuilt for the image. Fall back to the variable
    // chain until the next document cascade builds a fresh index.
    if es.root_vars != vars { es.root_vars = -1; es.root_var_at.clear(); }
    es.named_use.resize(named); es.named_roots.resize(named);
    es.reg_use.resize(regs);
    es.func_use.resize(funcs); es.func_roots.resize(funcs);
    es.act.clear();
    es.rule_stale = true;
    for i in n { let a = es.act_held[i]; es.act.push(a); }
}
// An animation in the file of a picture took a step: style that file again and
// paint what shows it.
fn drawing_moved(es: Es&, n: i64) {
    let top = node_root(es, n);
    if top == es.doc || nd_host(es, top) >= 0 || es.doc_realm.contains(top) { return; }
    var c = es.nodes[top].first;
    while c >= 0 { es.nodes[c].style = -1; c = es.nodes[c].next; }
    es.raster_ver = -1;
}
// Paints an svg element over device pixels, from (x, y); k device pixels make
// one of its own.
fn svg_draw(es: Es&, n: i64, x: f64, y: f64, w: f64, h: f64, k: f64) {
    if w <= 0.0 || h <= 0.0 { return; }
    svg_style(es, n);
    es.pm = [k, 0.0, 0.0, k, x, y];
    svg_view(es, n, w / k, h / k, 0);
}
// An svg element in the page.
fn svg_box_draw(es: Es&, b: i64) {
    let q = es.boxes[b];
    let x = dev_x(es, q.ax + lb_bl(es, q) + lb_pl(es, q)); let y = dev_y(es, q.ay + lb_bt(es, q) + lb_pt(es, q));
    let zoom = es.svg_image_zoom;
    es.svg_image_zoom = st_zoom(es, q.st);
    svg_draw(es, q.node, x, y, (q.w - hedge(es, b)) * es.p_s, (q.h - vedge(es, b)) * es.p_s, es.p_s);
    es.svg_image_zoom = zoom;
}
// An SVG image over w x h pixels of their own, into es.lay. (tw, th) is how
// big it is to be, (ow, oh) its own size, if it has one.
// The part of its picture that a width or height in percent says, or 1.
fn svg_share(es: Es&, n: i64, name: i64) -> f64 {
    let a = attr_get(es, n, name);
    if a < 0 { return 1.0; }
    let s = es.strs[a];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var r = 1.0;
    if es.vt.len == mark + 1 { let t = es.vt[mark]; if t.t == VT_DIM && t.s == U_PCT && t.a > 0.0 { r = t.a / 100.0; } }
    es.vt.resize(mark);
    return r;
}
const DRAWN_BYTES = 33554432;
// Does nothing in a drawing move by itself?
fn drawing_still(es: Es&, root: i64) -> bool {
    let a = atom(es, "animate"); let b = atom(es, "animateTransform"); let c = atom(es, "animateMotion"); let d = atom(es, "set");
    var n = root;
    loop {
        let q = es.nodes[n];
        if q.kind == NK_ELEMENT {
            if q.name == a || q.name == b || q.name == c || q.name == d { return false; }
            if q.style >= 0 && sv(es, q.style, X_ANIMATION_NAME).k == CV_STR { return false; }
        }
        if q.first >= 0 { n = q.first; continue; }
        while n != root && es.nodes[n].next < 0 { n = es.nodes[n].parent; }
        if n == root { return true; }
        n = es.nodes[n].next;
    }
}
// Forgets the drawings that weren't used since the last time, or all if that
// is not enough.
fn drawings_make_room(es: Es&) {
    var at: i64 = 0;
    var live: i64 = 0;
    es.drawn_of.clear();
    for i in es.drawn.len {
        var d = es.drawn[i];
        if !d.used { continue; }
        for k in d.bytes { es.drawn_rgba[at + k] = es.drawn_rgba[d.at + k]; }
        d.at = at; d.used = false; d.next = dict_or(es.drawn_of, d.node, -1);
        es.drawn[live] = d;
        es.drawn_of.insert(d.node, live);
        at += d.bytes; live += 1;
    }
    es.drawn.resize(live);
    es.drawn_rgba.resize(at);
    if at > DRAWN_BYTES / 2 || live > 2048 { drawings_drop(es); }
}
recursive fn svg_tile(es: Es&, node: i64, w: i64, h: i64, tw: f64, th: f64, zoom: f64, part: i64 = -1, nw: f64 = 0.0, nh: f64 = 0.0, st: i64 = -1) {
    // Keep what is painted for the next strip and the next screenshot. Only
    // the file of a picture stays as it is, not what is in the page.
    let bytes = w * h * 4;
    if st < 0 || bytes > DRAWN_BYTES / 2 || es.print || es.record_spans || es.ink.on || es.apart || es.svg_foreign_depth > 0 ||
        es.svg_images.len > 0 || es.svg_patterns.len > 0 || es.sel_lo.len > 0 || es.hi_spans.len > 0 || node_root(es, node) == es.doc {
        svg_tile_paint(es, node, w, h, tw, th, zoom, part, nw, nh, st);
        return;
    }
    let night = if picture_night(es, st) { 1.0 } else { 0.0 };
    let view = if part != -1 { part } else { es.svg_view_node };
    let key: f64[13] = [w as f64, h as f64, tw, th, zoom, view as f64, nw, nh, es.p_s, night, es.vw, es.vh, es.cx_zoom];
    var i = dict_or(es.drawn_of, node, -1);
    while i >= 0 {
        let d = es.drawn[i];
        var same = true;
        for k in 13 { if d.key[k] != key[k] { same = false; break; } }
        if same {
            es.drawn[i].used = true;
            es.lay.clear();
            es.lay.append(es.drawn_rgba[d.at..d.at + d.bytes]);
            return;
        }
        i = d.next;
    }
    let loose = es.drawn_loose;
    es.drawn_loose = false;
    svg_tile_paint(es, node, w, h, tw, th, zoom, part, nw, nh, st);
    if !es.drawn_loose && es.lay.len == bytes && drawing_still(es, node) {
        if es.drawn_rgba.len + bytes > DRAWN_BYTES || es.drawn.len >= 4096 { drawings_make_room(es); }
        es.drawn.push(KeptDrawing { node: node, key: key, at: es.drawn_rgba.len, bytes: bytes, next: dict_or(es.drawn_of, node, -1) });
        es.drawn_of.insert(node, es.drawn.len - 1);
        es.drawn_rgba.append(es.lay[..]);
    }
    es.drawn_loose = es.drawn_loose || loose;
}
recursive fn svg_tile_paint(es: Es&, node: i64, w: i64, h: i64, tw: f64, th: f64, zoom: f64, part: i64, nw: f64, nh: f64, st: i64) {
    // It sees the colour scheme of the element that shows it.
    let dark = es.dark; let page_night = es.page_night; let target = es.svg_target;
    if st >= 0 && node_root(es, node) != es.doc {
        let night = picture_night(es, st);
        es.svg_target = max(-1, if part != -1 { part } else { es.svg_view_node });
        let other: i64 = if night != dark { 1 } else { 0 };
        let look = (es.svg_target + 1) * 2 + other;
        if look != dict_or(es.svg_looks, node, 0) {
            es.nodes[node].style = -1;
            if look != 0 { es.svg_looks.insert(node, look); } else { es.svg_looks.remove(node); }
        }
        es.dark = night;
        es.page_night = 0;
    }
    let old_zoom = es.svg_image_zoom;
    let old_view = es.svg_view_node;
    if part != -1 { es.svg_view_node = part; }
    es.svg_image_zoom = zoom;
    let v = layer_open(es, 0, 0, w, h);
    let iw, ih, r = svg_dimensions(es, node);
    svg_style(es, node);
    let back = s_color(es, es.nodes[node].style, X_BACKGROUND_COLOR);
    if (back & 255) != 0 { let whole = Shape { x0: 0.0, y0: 0.0, x1: tw, y1: th }; fill_shape(es, whole, back, 1.0); }
    var sx = es.p_s; var sy = es.p_s;
    // A definite zero leaves no intrinsic viewport to scale. A missing
    // dimension still permits the other axis to use its specified scale.
    if svg_ratio(es, node) <= 0.0 && iw != 0.0 && ih != 0.0 {
        // A share of the picture's size is filled up to the whole of it.
        if iw > 0.0 { sx = tw / iw; } else { sx /= svg_share(es, node, A_WIDTH); }
        if ih > 0.0 { sy = th / ih; } else { sy /= svg_share(es, node, A_HEIGHT); }
    }
    // what rounding to whole pixels took from its shape stretches it
    if r > 0.0 { let whole = th / sy * r; if abs_f(tw / sx - whole) < 1.0 && whole > 0.0 { sx = tw / whole; } }
    // A picture of a set size is stretched as a whole.
    if nw > 0.0 && nh > 0.0 { sx = tw / nw; sy = th / nh; }
    es.pm = [sx, 0.0, 0.0, sy, 0.0, 0.0];
    svg_view(es, node, tw / sx, th / sy, 0);
    es.svg_image_zoom = old_zoom;
    es.svg_view_node = old_view;
    es.dark = dark;
    es.page_night = page_night;
    es.svg_target = target;
    layer_back(es, v);
}

// ------------------------------------------------------------ what it is like
fn segs_length(es: const Es&) -> f64 {
    var l = 0.0;
    var i: i64 = 0;
    while i + 3 < es.segs.len {
        let dx = es.segs[i + 2] - es.segs[i]; let dy = es.segs[i + 3] - es.segs[i + 1];
        if es.segs[i] == es.segs[i] { l += sqrt(dx * dx + dy * dy); }
        i += 4;
    }
    return l;
}
// How far along the segments: a point, and whether they go on.
fn segs_along(es: const Es&, d0: f64) -> f64, f64 {
    var d = max(0.0, d0);
    var x = 0.0; var y = 0.0;
    var i: i64 = 0;
    while i + 3 < es.segs.len {
        if es.segs[i] == es.segs[i] {
            let dx = es.segs[i + 2] - es.segs[i]; let dy = es.segs[i + 3] - es.segs[i + 1];
            let l = sqrt(dx * dx + dy * dy);
            if l > 0.0 {
                if d <= l { let t = d / l; return es.segs[i] + dx * t, es.segs[i + 1] + dy * t; }
                d -= l;
            }
            x = es.segs[i + 2]; y = es.segs[i + 3];
        }
        i += 4;
    }
    return x, y;
}
fn svg_info_space(es: Es&, n: i64) {
    es.svg_w = 300.0; es.svg_h = 150.0;
    var p = es.nodes[n].parent;
    while p >= 0 {
        if es.nodes[p].ns == 1 && svg_is(es, p, "svg") {
            var v: f64[4] = [0.0; 4];
            if svg_four(es, p, "viewBox", v[..]) == 4 { es.svg_w = v[2]; es.svg_h = v[3]; }
            else { let w, h, _r = svg_size(es, p); if w > 0.0 { es.svg_w = w; } if h > 0.0 { es.svg_h = h; } }
            break;
        }
        p = es.nodes[p].parent;
    }
    es.pm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
}

// SVG descendants usually expose their bounding box. An SVG viewport
// inside foreignObject participates in its parent’s CSS coordinate space.
fn svg_resize_rect(es: Es&, n: i64) -> Rect {
    let p = es.nodes[n].parent;
    if p >= 0 && svg_is(es, n, "svg") && svg_is(es, p, "foreignObject") {
        svg_info_space(es, p);
        let parent = svg_bbox(es, p, 0);
        let w = svg_len(es, n, "width", parent.w, parent.w);
        let h = svg_len(es, n, "height", parent.h, parent.h);
        return Rect { x: 0.0, y: 0.0, w: max(0.0, w), h: max(0.0, h) };
    }
    svg_info_space(es, n);
    return svg_bbox(es, n, 0);
}
// A motion path can be an inline path or the outline of an mpath
// reference. Both use the same user-space geometry as getPointAtLength.
// Return the position and tangent, plus the endpoint for accumulation.
fn svg_motion_path(es: Es&, n: i64, progress: f64, discrete: bool) -> Val {
    let from = es.cv_num.len;
    let fine = 16.0;
    es.pm = [fine, 0.0, 0.0, fine, 0.0, 0.0];
    if svg_is(es, n, "animateMotion") {
        let path = attr_get(es, n, atom(es, "path"));
        if path < 0 { return v_null(); }
        let s = es.strs[path];
        path_data(es, s.start, s.start + s.len);
    } else { svg_outline(es, n); }
    if es.cv_num.len < from + 3 { es.cv_num.resize(from); return v_null(); }
    let out = array_new(es);
    var x = es.cv_num[from + 1]; var y = es.cv_num[from + 2];
    if discrete {
        // Use the endpoints of commands, never the line segments the
        // rasterizer generates while approximating a curve.
        var i = from;
        var sx = x; var sy = y;
        while i < es.cv_num.len {
            let op = es.cv_num[i];
            i += cv_args(op) + 1;
            if op == 4.0 { x = sx; y = sy; }
            else { x = es.cv_num[i - 2]; y = es.cv_num[i - 1]; }
            if op == 0.0 { sx = x; sy = y; }
            el_push(es, out, v_num(x / fine)); el_push(es, out, v_num(y / fine));
        }
    } else {
        cv_flatten(es, from, es.cv_num.len - from, false);
        var distance = segs_length(es) * progress;
        var dx = 0.0; var dy = 0.0;
        var end_x = x; var end_y = y;
        var i: i64 = 0;
        while i + 3 < es.segs.len {
            let a = es.segs[i]; let b = es.segs[i + 1];
            i += 4;
            if a != a { continue; }
            end_x = es.segs[i - 2]; end_y = es.segs[i - 1];
            if distance < 0.0 { continue; }
            let vx = end_x - a; let vy = end_y - b;
            let len = sqrt(vx * vx + vy * vy);
            if len > 0.0 {
                dx = vx; dy = vy;
                let t = min(1.0, distance / len);
                x = a + t * vx; y = b + t * vy;
                distance = if distance <= len { -1.0 } else { distance - len };
            }
        }
        el_push(es, out, v_num(x / fine)); el_push(es, out, v_num(y / fine));
        el_push(es, out, v_num(dx)); el_push(es, out, v_num(dy));
        el_push(es, out, v_num(end_x / fine)); el_push(es, out, v_num(end_y / fine));
    }
    es.cv_num.resize(from);
    return v_obj(out);
}
fn svg_info(es: Es&, n: i64, what: i64, a: f64, b: f64) -> Val {
    if n < 0 { return v_null(); }
    // Animation eligibility must be checked before layout samples effects.
    if what == 8 {
        var c = n;
        while c >= 0 && es.nodes[c].ns == 1 {
            if !svg_conditions(es, c) { return v_bool(false); }
            let parent = es.nodes[c].parent;
            if parent >= 0 && svg_is(es, parent, "switch") && svg_switch_child(es, parent) != c { return v_bool(false); }
            c = parent;
        }
        return v_bool(true);
    }
    if (what == 6 || what == 7) && svg_is(es, n, "animateMotion") {
        return svg_motion_path(es, n, a, what == 7);
    }
    layout_update(es);
    if what == 10 {
        // Screen CTM starts in the same viewport and CSS transform chain
        // as painting. Bounding rectangles lose orientation and scale.
        let saved = es.pm; let w = es.svg_w; let h = es.svg_h;
        let owner = svg_place(es, n);
        var m = es.pm;
        es.pm = saved; es.svg_w = w; es.svg_h = h;
        if owner < 0 { return v_null(); }
        var tf = bx_tf(es, owner);
        while tf >= 0 {
            let t = es.tforms[tf];
            if t.g != 0.0 || t.h != 0.0 { return v_null(); }
            let old = m;
            for k in [0, 2, 4] {
                m[k] = t.a * old[k] + t.c * old[k+1];
                m[k+1] = t.b * old[k] + t.d * old[k+1];
            }
            m[4] += t.e; m[5] += t.f;
            tf = t.parent;
        }
        m[4] -= es.doc_sx; m[5] -= es.doc_sy;
        let o = array_new(es);
        for i in 6 { el_push(es, o, v_num(m[i])); }
        return v_obj(o);
    }
    svg_info_space(es, n);
    if what == 0 {
        let r = svg_bbox(es, n, 0);
        let o = array_new(es);
        el_push(es, o, v_num(r.x)); el_push(es, o, v_num(r.y)); el_push(es, o, v_num(r.w)); el_push(es, o, v_num(r.h));
        return v_obj(o);
    }
    if what == 11 {
        let r = if es.nodes[n].style >= 0 { svg_transform_box(es, n, es.nodes[n].style) } else { Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 } };
        let o = array_new(es);
        el_push(es, o, v_num(r.w)); el_push(es, o, v_num(r.h));
        return v_obj(o);
    }
    if what == 5 { return svg_chars_said(es, n); }
    if what == 6 || what == 7 { return svg_motion_path(es, n, a, what == 7); }
    let from = es.cv_num.len;
    // in finer units, for curves
    let fine = 16.0;
    if what < 3 { es.pm = [fine, 0.0, 0.0, fine, 0.0, 0.0]; }
    svg_outline(es, n);
    if what < 3 {
        let bare = es.cv_num.len < from + 3;
        let x0 = if bare { 0.0 } else { es.cv_num[from + 1] };
        let y0 = if bare { 0.0 } else { es.cv_num[from + 2] };
        cv_flatten(es, from, es.cv_num.len - from, false);
        es.cv_num.resize(from);
        if what == 1 { return v_num(segs_length(es) / fine); }
        // A move alone is a place too. No path at all has none.
        if bare { return v_null(); }
        var x = x0; var y = y0;
        if segs_length(es) > 0.0 { let u, v = segs_along(es, a * fine); x = u; y = v; }
        let o = array_new(es);
        el_push(es, o, v_num(x / fine)); el_push(es, o, v_num(y / fine));
        return v_obj(o);
    }
    es.cv_num.resize(from);
    if what == 4 && svg_steady(es, es.nodes[n].style) {
        let w = es.svg_w; let h = es.svg_h;
        if svg_place(es, n) < 0 { es.pm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]; }
        es.svg_w = w; es.svg_h = h;
    }
    return v_bool(svg_within(es, n, what == 4, a, b));
}
// Does n keep the width of its line when it is scaled?
fn svg_steady(es: Es&, st: i64) -> bool {
    if st < 0 { return false; }
    let effect, _which = kept_of(es, st, "vector-effect", "vector-effect", "vector-effect", false);
    return effect >= 0 && str_eq_ascii(es, effect, "non-scaling-stroke");
}
// Whether a place in n's own units is in what its shape fills, or in its line.
// es.pm says how large it is shown. What is on the edge is inside.
fn svg_within(es: Es&, n: i64, stroke: bool, a0: f64, b0: f64) -> bool {
    let q, even = svg_area(es, n, stroke);
    return segs_hold(es, even, q[0] * a0 + q[2] * b0 + q[4], q[1] * a0 + q[3] * b0 + q[5]);
}
// Puts what goes around that in es.segs. Gives what turns n's own units into
// those, and whether it is filled by the even-odd rule.
fn svg_area(es: Es&, n: i64, stroke: bool) -> f64[6], bool {
    let from = es.cv_num.len;
    let m = es.pm;
    let st = es.nodes[n].style;
    let steady = stroke && svg_steady(es, st);
    let size = sqrt(abs_f(m[0] * m[3] - m[1] * m[2]));
    let fine = 16.0 * max(1.0, min(size, 64.0));
    es.pm = [fine, 0.0, 0.0, fine, 0.0, 0.0];
    if steady { es.pm = [16.0 * m[0], 16.0 * m[1], 16.0 * m[2], 16.0 * m[3], 16.0 * m[4], 16.0 * m[5]]; }
    let units = es.pm;
    svg_outline(es, n);
    var even = st >= 0 && s_kw(es, st, X_FILL_RULE) == atom(es, "evenodd");
    if stroke && st >= 0 {
        let q = es.cv_num.len;
        es.segs.clear();
        if svg_pen(es, st) {
            if steady { es.cv_num[q+4] = 16.0; es.cv_num[q+5] = 0.0; es.cv_num[q+6] = 0.0; es.cv_num[q+7] = 16.0; }
            if svg_len(es, n, "pathLength", 0.0, -1.0) == 0.0 && es.cv_num.len > q + 10 { es.cv_num.resize(q + 10); }
        let dn = es.cv_num.len - q - 10;
            cv_flatten(es, from, q - from, false);
            if dn > 0 {
                let said = svg_len(es, n, "pathLength", 0.0, 0.0);
                if said > 0.0 {
                    let k = segs_length(es) / (if steady { 16.0 * max(size, 0.000001) } else { fine }) / said;
                    for i in dn { es.cv_num[q + 10 + i] *= k; }
                }
            }
            es.cv_out.clear();
            cv_stroke_path(es, q, -1, q + 10, dn);
            es.cv_num.resize(q);
            es.cv_num.append(es.cv_out[..]);
            cv_flatten(es, q, es.cv_num.len - q, true);
        }
        even = false;
    } else { cv_flatten(es, from, es.cv_num.len - from, true); }
    es.cv_num.resize(from);
    es.pm = m;
    return units, even;
}
// Do the lines in es.segs go around a place, or through it?
fn segs_hold(es: const Es&, even: bool, a: f64, b: f64) -> bool {
    var wind: i64 = 0;
    var i: i64 = 0;
    while i + 3 < es.segs.len {
        let x0 = es.segs[i]; let y0 = es.segs[i + 1]; let x1 = es.segs[i + 2]; let y1 = es.segs[i + 3];
        i += 4;
        if (y0 <= b) != (y1 <= b) {
            let x = x0 + (b - y0) * (x1 - x0) / (y1 - y0);
            if x > a { if y1 > y0 { wind += 1; } else { wind -= 1; } }
        }
        let edge = 0.5;
        if a < min(x0, x1) - edge || a > max(x0, x1) + edge || b < min(y0, y1) - edge || b > max(y0, y1) + edge { continue; }
        let dx = x1 - x0; let dy = y1 - y0;
        let long = dx * dx + dy * dy;
        let t = if long > 0.0 { max(0.0, min(1.0, ((a - x0) * dx + (b - y0) * dy) / long)) } else { 0.0 };
        let u = a - x0 - t * dx; let v = b - y0 - t * dy;
        if u * u + v * v <= edge * edge { return true; }
    }
    if even { return wind % 2 != 0; }
    return wind != 0;
}

// Is any of what n shows in the four-sided area q of its own units, that its
// clip-path leaves?
fn svg_meets(es: Es&, n: i64, q: f64[8]) -> bool {
    let st = es.nodes[n].style;
    if st < 0 { return false; }
    let fill, line = svg_takes(es, st, W_AUTO);
    if !(fill && area_meets(es, n, false, q) || line && area_meets(es, n, true, q)) { return false; }
    let clip = svg_clip_ref(es, n, st);
    if clip < 0 { return true; }
    var c = es.nodes[clip].first;
    while c >= 0 {
        if es.nodes[c].kind == NK_ELEMENT && es.nodes[c].style >= 0 && svg_is_shape(es, c) && area_meets(es, c, false, q) { return true; }
        c = es.nodes[c].next;
    }
    return false;
}
fn area_meets(es: Es&, n: i64, stroke: bool, q0: f64[8]) -> bool {
    let u, even = svg_area(es, n, stroke);
    var q: f64[8] = [0.0; 8];
    for i in 4 {
        q[i * 2] = u[0] * q0[i * 2] + u[2] * q0[i * 2 + 1] + u[4];
        q[i * 2 + 1] = u[1] * q0[i * 2] + u[3] * q0[i * 2 + 1] + u[5];
    }
    if es.segs.len < 4 { return false; }
    // One is in the other, or their edges cross.
    if segs_hold(es, even, q[0], q[1]) { return true; }
    var i: i64 = 0;
    while i + 3 < es.segs.len {
        let x0 = es.segs[i]; let y0 = es.segs[i + 1]; let x1 = es.segs[i + 2]; let y1 = es.segs[i + 3];
        i += 4;
        var left = 0; var right = 0;
        for k in 4 {
            let ax = q[k * 2]; let ay = q[k * 2 + 1]; let bx = q[(k * 2 + 2) % 8]; let by = q[(k * 2 + 3) % 8];
            let s0 = (bx - ax) * (y0 - ay) - (by - ay) * (x0 - ax);
            let s1 = (bx - ax) * (y1 - ay) - (by - ay) * (x1 - ax);
            if s0 > 0.0 { left += 1; } else if s0 < 0.0 { right += 1; }
            let t0 = (x1 - x0) * (ay - y0) - (y1 - y0) * (ax - x0);
            let t1 = (x1 - x0) * (by - y0) - (y1 - y0) * (bx - x0);
            if s0 * s1 < 0.0 && t0 * t1 < 0.0 { return true; }
        }
        if left == 4 || right == 4 { return true; }
    }
    return false;
}

// SVG owns the geometry and stacking order. Give each foreignObject a
// separate formatting context after the enclosing viewport has a size.
// Nested CSS boxes may themselves introduce further SVG viewports.
fn svg_layout_foreign(es: Es&) {
    let m = es.pm; let w = es.svg_w; let h = es.svg_h;
    var b: i64 = 0;
    while b < es.boxes.len {
        let q = es.boxes[b];
        if q.kind == BX_REPL && q.node >= 0 {
            var root: i64 = -1;
            if es.nodes[q.node].ns == 1 && es.nodes[q.node].name == A_SVG { root = q.node; }
            else {
                let image = es.node_svg.get(q.node);
                if image { root = image; svg_style(es, root); }
            }
            if root >= 0 && svg_start(es, root, b) { svg_foreign_children(es, root, b, 0); }
        }
        b += 1;
    }
    es.pm = m; es.svg_w = w; es.svg_h = h;
}
recursive fn svg_foreign_children(es: Es&, n: i64, owner: i64, depth: i64) {
    if depth > 40 { return; }
    let only = svg_is(es, n, "switch");
    var c = if only { svg_switch_child(es, n) } else { es.nodes[n].first };
    while c >= 0 {
        let st = es.nodes[c].style;
        if es.nodes[c].ns == 1 && st >= 0 && s_kw(es, st, X_DISPLAY) != W_NONE && svg_conditions(es, c) &&
            !svg_is(es, c, "linearGradient") && !svg_is(es, c, "radialGradient") {
            let m = es.pm; let w = es.svg_w; let h = es.svg_h;
            svg_transform(es, c, st);
            if svg_is(es, c, "foreignObject") { svg_foreign_box(es, c, st, owner); }
            else if !svg_is(es, c, "svg") || svg_inner(es, c) { svg_foreign_children(es, c, owner, depth + 1); }
            es.pm = m; es.svg_w = w; es.svg_h = h;
        }
        if only { break; }
        c = es.nodes[c].next;
    }
}
fn svg_foreign_box(es: Es&, n: i64, st: i64, owner: i64) {
    let w = svg_len(es, n, "width", es.svg_w, 0.0);
    let h = svg_len(es, n, "height", es.svg_h, 0.0);
    if w < 0.0 || h < 0.0 { return; }
    let x = svg_len(es, n, "x", es.svg_w, 0.0);
    let y = svg_len(es, n, "y", es.svg_h, 0.0);
    pm_mul(es, 1.0, 0.0, 0.0, 1.0, x, y);
    let m = es.pm;
    var b: i64 = es.nodes[n].box;
    if b < 0 {
        // Link up for invalidation, but leave the subtree out of the
        // CSS sibling list. SVG will insert it at its own paint position.
        b = box_new(es, -1, n, st, BX_BLOCK);
        es.nodes[n].box = b as i32;
        es.boxes[b].parent = owner as i32;
        es.boxes[b].anon = true;
        es.boxes[b].inl = true;
        build_children(es, n, b, st);
        box_fixup(es, b);
    } else if es.boxes[b].parent != owner { return; }
    lay(es, b, w, h, h);
    let parent = es.cur_tf;
    let fixed = es.fcb; let fclip = es.fclip;
    es.cur_tf = es.tforms.len;
    es.tforms.push(TForm { parent: bx_tf(es, owner), clip: es.boxes[owner].clip, a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] });
    let clip = es.clips.len;
    let x_edge = if s_kw(es, st, X_OVERFLOW_X) == W_VISIBLE { 1.0e9 } else { 0.0 };
    let y_edge = if s_kw(es, st, X_OVERFLOW_Y) == W_VISIBLE { 1.0e9 } else { 0.0 };
    let mrg = if x_edge == 0.0 && y_edge == 0.0 { clip_margins(es, b) } else { [y_edge, x_edge, y_edge, x_edge] };
    es.clips.push(Clip { x0: -mrg[3], y0: -mrg[0], x1: w + mrg[1], y1: h + mrg[2],
        own: Rect { x: -mrg[3], y: -mrg[0], w: w + mrg[3] + mrg[1], h: h + mrg[0] + mrg[2] } });
    es.fcb = b; es.fclip = clip;
    let _r, _d = place(es, b, 0.0, 0.0, clip, clip, b, 1.0);
    es.cur_tf = parent;
    es.fcb = fixed; es.fclip = fclip;
}
// Project the CSS display list through the current SVG transform. This
// may differ from the document transform inside an image, mask or use.
recursive fn svg_paint_foreign(es: Es&, n: i64) {
    // A copy shows the contents of the original.
    let b = es.nodes[original(es, n)].box;
    if b < 0 || !es.boxes[b].anon || es.boxes[b].first < 0 { return; }
    let ti = bx_tf(es, b);
    if ti < 0 || es.svg_foreign_depth >= 16 || es.boxes[b].w <= 0.0 || es.boxes[b].h <= 0.0 { return; }
    es.svg_foreign_depth += 1;
    es.drawn_loose = true;
    let vw = es.svg_w; let vh = es.svg_h;
    let cx = es.cx_node; let style = es.cx_st; let lh = es.cx_lh;
    let round_clip = es.cm_on;
    let saved = es.tforms[ti];
    let pm = es.pm;
    let x = svg_len(es, n, "x", es.svg_w, 0.0);
    let y = svg_len(es, n, "y", es.svg_h, 0.0);
    pm_mul(es, 1.0, 0.0, 0.0, 1.0, x, y);
    let m = es.pm;
    let dx = es.p_x; let dy = es.p_y; let k = es.p_s;
    let x0 = es.cx0; let x1 = es.cx1; let y0 = es.cy0; let y1 = es.cy1;
    let base = es.clip_base; let now = es.clip_now;
    let clip = es.clips.len;
    es.clips.push(Clip { x0: dx + (x0 as f64) / k, y0: dy + (y0 as f64) / k, x1: dx + (x1 as f64) / k, y1: dy + (y1 as f64) / k });
    es.clip_base = -1;
    es.tforms[ti] = TForm { parent: -1, clip: clip, a: m[0]/k, b: m[1]/k, c: m[2]/k, d: m[3]/k, e: dx + m[4]/k, f: dy + m[5]/k };
    let from = es.dl.len;
    paint_context(es, b, true);
    paint_group(es, b, from, es.dl.len);
    es.dl.resize(from);
    es.tforms[ti] = saved;
    es.clips.resize(clip);
    es.clip_base = base; es.clip_now = now;
    es.cx_node = cx; es.cx_st = style; es.cx_lh = lh;
    es.svg_w = vw; es.svg_h = vh;
    if round_clip { set_clip(es, now); } else { es.cm_on = false; }
    es.cx0 = x0; es.cx1 = x1; es.cy0 = y0; es.cy1 = y1;
    es.pm = pm;
    es.svg_foreign_depth -= 1;
}

// ------------------------------------------------------------ where it is
// es.pm made what takes the units of an element in an svg one to the page's;
// returns the box it is drawn in, or -1.
fn svg_place(es: Es&, n: i64) -> i64 {
    var up: i64[64] = [0; 64];
    var k: i64 = 0;
    var p = n;
    while p >= 0 && k < 64 && es.nodes[p].kind == NK_ELEMENT && es.nodes[p].ns == 1 && es.nodes[p].box < 0 {
        let st = es.nodes[p].style;
        if st < 0 || s_kw(es, st, X_DISPLAY) == W_NONE || !(svg_drawn(es, p) || svg_is_text(es, p)) { return -1; }
        up[k] = p;
        k += 1;
        p = es.nodes[p].parent;
    }
    if p < 0 || k == 64 || es.nodes[p].ns != 1 || es.nodes[p].box < 0 || !svg_is(es, p, "svg") { return -1; }
    let b = es.nodes[p].box;
    if !svg_start(es, p, b) { return -1; }
    while k > 0 {
        k -= 1;
        let e = up[k];
        let st = es.nodes[e].style;
        svg_transform(es, e, st);
        if svg_is(es, e, "svg") && !svg_inner(es, e) { return -1; }
    }
    return b;
}
fn svg_start(es: Es&, n: i64, b: i64) -> bool {
    let q = es.boxes[b];
    es.pm = [1.0, 0.0, 0.0, 1.0, q.ax + lb_bl(es, q) + lb_pl(es, q), q.ay + lb_bt(es, q) + lb_pt(es, q)];
    return svg_view_in(es, n, q.w - hedge(es, b), q.h - vedge(es, b));
}
// The bounds on the page of an element in an svg one, and the box it is drawn
// in, or -1.
fn svg_bounds(es: Es&, n: i64, stroke: bool) -> Rect, i64 {
    let m = es.pm; let w = es.svg_w; let h = es.svg_h;
    var r = Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 };
    let b = svg_place(es, n);
    if b >= 0 {
        let q = es.pm;
        let o = if stroke { svg_bbox_with_stroke(es, n, 0, true) } else { svg_bbox(es, n, 0) };
        var x0 = 1.0e9; var y0 = 1.0e9; var x1 = -1.0e9; var y1 = -1.0e9;
        for i in 4 {
            let x = o.x + o.w * ((i % 2) as f64); let y = o.y + o.h * ((i / 2) as f64);
            let u = q[0] * x + q[2] * y + q[4]; let v = q[1] * x + q[3] * y + q[5];
            x0 = min(x0, u); x1 = max(x1, u); y0 = min(y0, v); y1 = max(y1, v);
        }
        r = Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    es.pm = m; es.svg_w = w; es.svg_h = h;
    return r, b;
}
// The topmost thing in an svg element, with box b, that is at a place on the
// page, or -1.
fn svg_hit(es: Es&, n: i64, b: i64, x: f64, y: f64) -> i64 {
    let m = es.pm; let w = es.svg_w; let h = es.svg_h;
    var hit: i64 = -1;
    if svg_start(es, n, b) { hit = svg_hit_kids(es, n, x, y, 0); }
    es.pm = m; es.svg_w = w; es.svg_h = h;
    return hit;
}
// n is hit. On a list, what is under it can be hit too.
fn svg_took(es: Es&, n: i64) -> i64 {
    if es.hit_list < 0 { return n; }
    el_push(es, es.hit_list, v_node(es, n));
    el_push(es, es.hit_list, v_num(n as f64));
    return -1;
}
fn svg_clipped_away(es: Es&, n: i64, st: i64, x: f64, y: f64, depth: i64) -> bool {
    if s_kw(es, st, X_CLIP_PATH) == W_NONE { return false; }
    let r = svg_bbox(es, n, depth);
    let at = es.cv_cov.len;
    let away = svg_clip_value(es, n, st, r, ClipTarget { point: true, x: x, y: y }) && es.cv_cov[at] == 0.0;
    es.cv_cov.resize(at);
    return away;
}
recursive fn svg_hit_kids(es: Es&, n: i64, x: f64, y: f64, depth: i64) -> i64 {
    if svg_is(es, n, "switch") {
        let child = svg_switch_child(es, n);
        return if child >= 0 { svg_hit_el(es, child, x, y, depth) } else { -1 };
    }
    var c = es.nodes[n].last;
    while c >= 0 {
        let h = svg_hit_el(es, c, x, y, depth);
        if h >= 0 { return h; }
        c = es.nodes[c].prev;
    }
    return -1;
}
// A place on the page in es.pm's units.
fn pm_in(es: const Es&, x: f64, y: f64) -> f64, f64, bool {
    let q = es.pm;
    let det = q[0] * q[3] - q[1] * q[2];
    if det == 0.0 { return 0.0, 0.0, false; }
    let dx = x - q[4]; let dy = y - q[5];
    return (q[3] * dx - q[2] * dy) / det, (q[0] * dy - q[1] * dx) / det, true;
}
recursive fn svg_hit_el(es: Es&, n: i64, x: f64, y: f64, depth: i64) -> i64 {
    if es.nodes[n].kind != NK_ELEMENT || es.nodes[n].ns != 1 || depth > 40 { return -1; }
    let st = es.nodes[n].style;
    if st < 0 || s_kw(es, st, X_DISPLAY) == W_NONE || !(svg_drawn(es, n) || svg_is_text(es, n)) { return -1; }
    let m = es.pm;
    svg_transform(es, n, st);
    let mine = es.pm;
    var hit: i64 = -1;
    let a, b, ok = pm_in(es, x, y);
    let pe = s_kw(es, st, X_POINTER_EVENTS);
    if !ok || es.hit_list >= 0 && svg_clipped_away(es, n, st, x, y, depth) { es.pm = m; return -1; }
    if svg_is(es, n, "foreignObject") {
        let root = es.nodes[original(es, n)].box;
        if root >= 0 && bx_tf(es, root) >= 0 {
            let t = es.tforms[bx_tf(es, root)];
            let px, py = tf_out(es, t.parent, x, y);
            let from = es.dl.len;
            paint_context(es, root, true);
            let target, _pseudo = hit_range(es, px - es.doc_sx, py - es.doc_sy, from);
            es.dl.resize(from);
            hit = target;
            if hit < 0 && pe != W_NONE && !is_hidden(es, st) {
                let lx, ly, inside = tf_back(t, x, y);
                if inside && lx >= 0.0 && ly >= 0.0 && lx < es.boxes[root].w && ly < es.boxes[root].h { hit = svg_took(es, n); }
            }
        }
    }
    else if svg_is_shape(es, n) { if svg_touch(es, n, st, pe, a, b) { hit = svg_took(es, n); } }
    else if svg_is(es, n, "use") {
        let t = use_shown(es, n);
        if t >= 0 {
            let list = es.hit_list;
            es.hit_list = -1;
            pm_mul(es, 1.0, 0.0, 0.0, 1.0, svg_len(es, n, "x", es.svg_w, 0.0), svg_len(es, n, "y", es.svg_h, 0.0));
            hit = svg_hit_el(es, t, x, y, depth + 1);
            es.hit_list = list;
            if hit >= 0 {
                if nd_from(es, hit) >= 0 { es.hit_copy = hit; }
                hit = svg_took(es, n);
            }
        }
    }
    else if svg_is(es, n, "svg") || svg_is_symbol(es, n) {
        let ow = es.svg_w; let oh = es.svg_h;
        let across, down = svg_port(es, n);
        var inside = true;
        if s_kw(es, st, X_OVERFLOW_X) != W_VISIBLE {
            let dx = a - svg_len(es, n, "x", ow, 0.0); let dy = b - svg_len(es, n, "y", oh, 0.0);
            inside = dx >= 0.0 && dy >= 0.0 && dx < across && dy < down;
        }
        if inside && svg_inner(es, n) { hit = svg_hit_kids(es, n, x, y, depth + 1); }
        es.svg_w = ow; es.svg_h = oh;
    }
    else if svg_is_text(es, n) || svg_is(es, n, "image") {
        if svg_is_text(es, n) { hit = svg_hit_kids(es, n, x, y, depth + 1); }
        let boxed = str_eq_ascii(es, pe, "bounding-box");
        let fill, line = svg_takes(es, st, pe);
        if hit < 0 && (boxed || fill || line || !svg_is_text(es, n) && pe != W_NONE && s_kw(es, st, X_VISIBILITY) == W_VISIBLE) {
            if svg_is_text(es, n) && !boxed { if svg_text_at(es, n, a, b) { hit = svg_took(es, n); } }
            else {
                let r = svg_bbox(es, n, depth);
                if a >= r.x && b >= r.y && a <= r.x + r.w && b <= r.y + r.h { hit = svg_took(es, n); }
            }
        }
    }
    else { hit = svg_hit_kids(es, n, x, y, depth + 1); }
    es.pm = mine;
    // Groups and inner drawings take the pointer when their style says so.
    if hit < 0 && (svg_is(es, n, "g") || svg_is(es, n, "svg")) && str_eq_ascii(es, pe, "bounding-box") {
        var r = svg_bbox(es, n, depth);
        if svg_is(es, n, "svg") {
            r = Rect { x: svg_len(es, n, "x", es.svg_w, 0.0), y: svg_len(es, n, "y", es.svg_h, 0.0),
                w: svg_len(es, n, "width", es.svg_w, es.svg_w), h: svg_len(es, n, "height", es.svg_h, es.svg_h) };
        }
        if a >= r.x && b >= r.y && a <= r.x + r.w && b <= r.y + r.h { hit = svg_took(es, n); }
    }
    if hit >= 0 && svg_clipped_away(es, n, st, x, y, depth) { hit = -1; }
    es.pm = m;
    return hit;
}
// Which of what it fills and of its line take the pointer, by pointer-events.
fn svg_takes(es: Es&, st: i64, pe: i64) -> bool, bool {
    if pe == W_NONE { return false, false; }
    if s_kw(es, st, X_VISIBILITY) != W_VISIBLE && !(str_eq_ascii(es, pe, "all") || str_eq_ascii(es, pe, "fill") ||
        str_eq_ascii(es, pe, "stroke") || str_eq_ascii(es, pe, "painted")) { return false, false; }
    let fills = str_eq_ascii(es, pe, "fill") || str_eq_ascii(es, pe, "visiblefill") || str_eq_ascii(es, pe, "visibleFill");
    let lines = str_eq_ascii(es, pe, "stroke") || str_eq_ascii(es, pe, "visiblestroke") || str_eq_ascii(es, pe, "visibleStroke");
    let whole = str_eq_ascii(es, pe, "all") || str_eq_ascii(es, pe, "visible");
    let inked = !fills && !lines && !whole;
    return !lines && (!inked || svg_inks(es, st, X_FILL)), !fills && (!inked || svg_inks(es, st, X_STROKE));
}
fn svg_inks(es: Es&, st: i64, prop: i64) -> bool {
    return s_kw(es, st, prop) != W_NONE;
}
// Is a place in a shape's units where it takes the pointer?
fn svg_touch(es: Es&, n: i64, st: i64, pe: i64, a: f64, b: f64) -> bool {
    if str_eq_ascii(es, pe, "bounding-box") {
        let r = svg_bbox(es, n, 0);
        return a >= r.x && b >= r.y && a <= r.x + r.w && b <= r.y + r.h;
    }
    let fill, line = svg_takes(es, st, pe);
    return fill && svg_within(es, n, false, a, b) || line && svg_within(es, n, true, a, b);
}
