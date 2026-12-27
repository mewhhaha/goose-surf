// The colour letters are filled with, and the lines around them
// (-webkit-text-fill-color, -webkit-text-stroke, paint-order).
import es_core;
import ks_canvas;
import ks_css;
import ks_fallback;
import ks_paint;
import ks_svg;
import ks_svgtext;

struct TextStroke { w: f64 = 0.0, c: i64 = 0, first: bool = false }
// The place of a kept property that inherits, and the style that says it.
fn stroke_said(es: Es&, st: i64, name: const u8[:], short: const u8[:]) -> i64, i64 {
    let a = atom(es, name);
    let b = atom(es, short);
    var v, owner = style_kept(es, es.cvars[..], es.styles[..], st, [a, b], true, false);
    while v >= 0 && es.cvars[v].val >= 0 && str_is_nocase(es, es.cvars[v].val, "inherit") {
        let parent = es.styles[owner].parent;
        if parent < 0 { return -1, -1; }
        v, owner = style_kept(es, es.cvars[..], es.styles[..], parent, [a, b], true, false);
    }
    if v < 0 { return -1, -1; }
    return es.cvars[v].val as i64, owner;
}
// A colour that isn't said, or is currentcolor, is that of the text itself.
fn stroke_color(es: Es&, st: i64, name: const u8[:], short: const u8[:]) -> i64 {
    let said, owner = stroke_said(es, st, name, short);
    var color: i64 = -1;
    if said >= 0 {
        let s = es.strs[said];
        let mark = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        for i in mark..es.vt.len {
            let t = es.vt[i];
            if t.t == VT_IDENT && t.s == W_CURRENTCOLOR { break; }
            color = s_color_tok(es, owner, t);
            if color >= 0 { break; }
        }
        es.vt.resize(mark);
    }
    return if color >= 0 { color } else { s_color_own(es, st) };
}
fn text_ink(es: Es&, st: i64) -> i64 {
    if !es.has_text_stroke { return s_color_own(es, st); }
    return stroke_color(es, st, "-webkit-text-fill-color", "-webkit-text-fill-color");
}
fn text_stroke(es: Es&, st: i64) -> TextStroke {
    var r = TextStroke {};
    if !es.has_text_stroke { return r; }
    let said, owner = stroke_said(es, st, "-webkit-text-stroke-width", "-webkit-text-stroke");
    if said < 0 { return r; }
    let s = es.strs[said];
    let mark = es.vt.len;
    es.cx_st = owner; es.cx_lh = owner; es.cx_node = es.styles[owner].node;
    let fs = fs_for(es, owner);
    css_tokens(es, s.start, s.start + s.len);
    for i in mark..es.vt.len {
        let t = es.vt[i];
        if t.t == VT_IDENT {
            let w = if t.s == W_THIN { 1.0 } else if t.s == W_MEDIUM { 3.0 } else if t.s == W_THICK { 5.0 } else { 0.0 };
            if w > 0.0 { r.w = w * st_zoom(es, st); break; }
        } else if t.t == VT_DIM || t.t == VT_NUM || t.t == VT_FUNC && css_is_math(es, t.s) {
            r.w = max(0.0, css_calc_tok(es, t, fs, 0.0)) * st_zoom(es, st) / st_zoom(es, owner);
            break;
        }
    }
    es.vt.resize(mark);
    if r.w <= 0.0 { return r; }
    r.c = stroke_color(es, st, "-webkit-text-stroke-color", "-webkit-text-stroke");
    let order, _which = kept_of(es, st, "paint-order", "", "", true);
    if order >= 0 {
        let o = es.strs[order];
        css_tokens(es, o.start, o.start + o.len);
        for i in mark..es.vt.len {
            let t = es.vt[i];
            if t.t != VT_IDENT { continue; }
            if str_eq_ascii(es, t.s, "fill") || str_eq_ascii(es, t.s, "normal") { break; }
            if str_eq_ascii(es, t.s, "stroke") { r.first = true; break; }
        }
        es.vt.resize(mark);
    }
    return r;
}
// The colour of the lines under, over and through text.
fn line_ink(es: Es&, st: i64) -> i64 {
    if es.has_text_stroke {
        let v = sv(es, st, X_TEXT_DECORATION_COLOR);
        if v.k == CV_KW && v.s == W_CURRENTCOLOR {
            let pen = text_stroke(es, st);
            return if pen.w > 0.0 && (pen.c & 255) != 0 { pen.c } else { text_ink(es, st) };
        }
    }
    return s_color(es, st, X_TEXT_DECORATION_COLOR);
}
// The line around glyph g of a face, `w` pixels wide, its origin at (x, y).
// turn: 0 along the line, 1 clockwise down, -1 counterclockwise up.
fn stroke_glyph(es: Es&, face: i64, g: i64, size: f64, x: f64, y: f64, w: f64, turn: i64, color: i64, alpha: f64) {
    let k = size / es.faces[face].upem;
    let lean = if es.faces[face].slant { k * 0.25 } else { 0.0 };
    es.segs.clear();
    if turn == 0 { glyph_outline(es, face, g, k, 0.0, lean, -k, x, y, 0); }
    else if turn > 0 { glyph_outline(es, face, g, 0.0, k, k, lean, x, y, 0); }
    else { glyph_outline(es, face, g, 0.0, -k, -k, -lean, x, y, 0); }
    if es.segs.len == 0 { return; }
    let from = es.cv_num.len;
    segs_path(es, 1.0);
    let q = es.cv_num.len;
    es.cv_num.push(w);
    es.cv_num.push(0.0); es.cv_num.push(0.0); es.cv_num.push(4.0);
    es.cv_num.push(1.0); es.cv_num.push(0.0); es.cv_num.push(0.0); es.cv_num.push(1.0); es.cv_num.push(0.0); es.cv_num.push(0.0);
    cv_flatten(es, from, q - from, false);
    es.cv_out.clear();
    cv_stroke_path(es, q, -1, q + 10, 0);
    es.cv_num.resize(from);
    es.cv_num.append(es.cv_out[..]);
    cv_flatten(es, from, es.cv_num.len - from, true);
    es.cv_num.resize(from);
    if !es.sh_on { segs_fill(es, false, Paint { k: 1, c: color }, alpha); return; }
    // The shape a blurred shadow is made of.
    let at = es.cv_cov.len;
    cv_cover(es, es.sh_x as f64, es.sh_y as f64, es.sh_w, es.sh_h, false, false);
    for i in es.sh_w * es.sh_h { es.sh_buf[i] = max(es.sh_buf[i], es.cv_cov[at + i]); }
    es.cv_cov.resize(at);
}
