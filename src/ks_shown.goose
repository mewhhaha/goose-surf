// What a document shows: for paint timing, element timing and the largest
// contentful paint (contentful_list), and where its boxes are, for layout
// shifts (standing_list). Only asked for once a page watches one of them.
import ks_place;
import ks_draw;
import ks_stroke;
import ks_keep;

const SHOWN_TEXT: i64 = 1; const SHOWN_IMAGE: i64 = 2; const SHOWN_BACK: i64 = 3; const SHOWN_SVG: i64 = 4;
const SHOWN_CANVAS: i64 = 5; const SHOWN_VIDEO: i64 = 6; const SHOWN_PLAIN: i64 = 7; const SHOWN_MASK: i64 = 8;

// 0 for an element, 1 for its ::before, 2 its ::after, 3 anything else it has.
fn shown_part(es: const Es&, b: i64) -> i64 {
    let n = es.boxes[b].node as i64;
    if n < 0 || es.nodes[n].box == b { return 0; }
    let st = es.boxes[b].st as i64;
    if st >= 0 && es.boxes[b].anon == false && es.nodes[n].style == st { return 0; }
    return 3;
}
// The part of r, in the coordinates of box b, that shows, in those of the viewport.
// With `anywhere`, also what scrolling the page would show.
fn shown_rect(es: const Es&, b: i64, r0_: Rect, clip: i64, anywhere: bool = false) -> Rect {
    var x0 = r0_.x; var y0 = r0_.y; var x1 = r0_.x + r0_.w; var y1 = r0_.y + r0_.h;
    if clip > 0 { let c = es.clips[clip]; x0 = max(x0, c.x0); y0 = max(y0, c.y0); x1 = min(x1, c.x1); y1 = min(y1, c.y1); }
    var none = Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 };
    if x1 <= x0 || y1 <= y0 { return none; }
    var r = Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    var k = bx_tf(es, b);
    while k >= 0 {
        r = form_bounds(es, k, r);
        // what the box around the transformed one lets show
        let c = es.tforms[k].clip;
        k = es.tforms[k].parent;
        if c > 0 {
            let q = es.clips[c];
            let l = max(r.x, q.x0); let t = max(r.y, q.y0);
            r = Rect { x: l, y: t, w: min(r.x + r.w, q.x1) - l, h: min(r.y + r.h, q.y1) - t };
            if r.w <= 0.0 || r.h <= 0.0 { return none; }
        }
    }
    if anywhere {
        let left = if es.boxes[es.root_box].back == 1 { min(0.0, es.vw - es.doc_w) } else { 0.0 };
        let l = max(r.x, left); let t = max(r.y, 0.0);
        let w = min(r.x + r.w, left + max(es.doc_w, es.vw)) - l; let h = min(r.y + r.h, max(es.doc_h, es.vh)) - t;
        return if w <= 0.0 || h <= 0.0 { none } else { Rect { x: l, y: t, w: w, h: h } };
    }
    let l = max(r.x - es.doc_sx, 0.0); let t = max(r.y - es.doc_sy, 0.0);
    let w = min(r.x - es.doc_sx + r.w, es.vw) - l; let h = min(r.y - es.doc_sy + r.h, es.vh) - t;
    if w <= 0.0 || h <= 0.0 { return none; }
    return Rect { x: l, y: t, w: w, h: h };
}
fn shown_box(es: const Es&, b: i64) -> bool {
    let q = es.boxes[b];
    return q.st >= 0 && !q.cut && !q.hid && s_kw(es, q.st, X_VISIBILITY) == W_VISIBLE;
}
fn shown_row(es: Es&, l: i64, node: i64, part: i64, kind: i64, r: Rect, whole: Rect, w: f64, h: f64, url: i64) {
    el_push(es, l, v_node(es, node)); el_push(es, l, v_int(part)); el_push(es, l, v_int(kind));
    el_push(es, l, v_num(r.x)); el_push(es, l, v_num(r.y)); el_push(es, l, v_num(r.w)); el_push(es, l, v_num(r.h));
    el_push(es, l, v_num(whole.w)); el_push(es, l, v_num(whole.h));
    el_push(es, l, v_num(w)); el_push(es, l, v_num(h));
    el_push(es, l, if url >= 0 { v_int(url) } else { v_null() });
}
const SHOWN_ROW: i64 = 12;
// The element that what is in box b is counted for.
fn shown_owner(es: const Es&, b: i64) -> i64 {
    var p = b;
    while p >= 0 && (es.boxes[p].anon || es.boxes[p].node < 0) { p = es.boxes[p].parent; }
    return p;
}
// Every picture of property p (a background or border image) that has arrived.
fn shown_pictures(es: Es&, l: i64, b: i64, p: i64, r: Rect) {
    let st = es.boxes[b].st as i64;
    let v = sv(es, st, p);
    if v.k != CV_STR { return; }
    let s = es.strs[v.s];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    let end = es.vt.len;
    var i = mark;
    var layer: i64 = 0;
    while i < end {
        let t0 = es.vt[i];
        i += 1;
        if t0.t == VT_CHAR && t0.s == ',' { layer += 1; continue; }
        if !css_is_image(es, t0) { continue; }
        let pic = pic_of(es, t0, false, st, v.source);
        if pic.k != 1 && pic.k != 2 { continue; }
        var t = t0;
        if css_is_set(es, t) { let pick, _scale = set_choice(es, t); t = pick; }
        let c = css_img(es, t.lo, t.hi, v.source);
        // a size of nothing shows nothing
        var tw = pic.w; var th = pic.h;
        if p == X_BORDER_IMAGE_SOURCE {
            let w = sv(es, st, X_BORDER_IMAGE_WIDTH);
            if w.k == CV_LEN && w.a == 0.0 && w.b == 0.0 || w.k == CV_NUM && w.a == 0.0 || w.k == CV_STR && str_eq_ascii(es, w.s, "0px") || w.k == CV_STR && str_eq_ascii(es, w.s, "0") { continue; }
        }
        if p == X_BACKGROUND_IMAGE {
            let lo, hi = list_at(es, st, X_BACKGROUND_SIZE, layer);
            let at = es.vt.len;
            css_tokens(es, lo, hi);
            var nothing = false;
            for j in at..es.vt.len { let q = es.vt[j]; if q.t == VT_IDENT { if q.s == W_COVER || q.s == W_CONTAIN { tw = es.boxes[b].w; th = es.boxes[b].h; } continue; }
                let side = max(0.0, css_calc_tok(es, q, fs_for(es, st), if j == at { es.boxes[b].w } else { es.boxes[b].h }));
                if side == 0.0 { nothing = true; }
                if j == at { tw = side; if pic.r > 0.0 { th = side / pic.r; } } else { th = side; }
            }
            es.vt.resize(at);
            if nothing { continue; }
        }
        let q = es.boxes[b];
        shown_row(es, l, es.boxes[shown_owner(es, b)].node, shown_part(es, b), if p == X_MASK_IMAGE { SHOWN_MASK } else { SHOWN_BACK }, r, Rect { x: q.ax, y: q.ay, w: tw, h: th }, pic.w, pic.h, c);
    }
    es.vt.resize(mark);
}
// The number, as in imageWants(), of the picture that generated_picture() gives.
fn generated_place(es: Es&, b: i64) -> i64 {
    let q = es.boxes[b];
    let v = sv(es, q.st, X_CONTENT);
    if v.k != CV_STR { return -1; }
    let s = es.strs[v.s];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var left = if q.ext >= 0 { es.b_ext[q.ext].picture as i64 } else { 0 };
    var url: i64 = -1;
    for i in mark..es.vt.len {
        if !css_is_image(es, es.vt[i]) { continue; }
        if left == 0 {
            var t = es.vt[i];
            if css_is_set(es, t) { let pick, _scale = set_choice(es, t); t = pick; }
            if t.t == VT_STR || t.t == VT_FUNC && str_eq_ascii(es, t.s, "url") { let c = css_img(es, t.lo, t.hi, v.source); url = c; }
            break;
        }
        left -= 1;
    }
    es.vt.resize(mark);
    return url;
}
fn text_shows(es: const Es&, f: Frag) -> bool {
    for i in f.s..f.s + f.n { let c = es.ltext[i] as i64; if !is_text_space(c) && c != 160 && c != 0x200B { return true; } }
    return false;
}
fn contentful_list(es: Es&) -> Val {
    let l = array_new(es);
    var text: Rect[>..] = [];
    var texts: i64[>..] = [];
    var bright: i64[>..] = [];
    let canvas = if es.root_box >= 0 { canvas_source(es) } else { -1 };
    for b in boxes_in_order(es) {
        let q = es.boxes[b];
        if !shown_box(es, b) || lb_alpha(es, es.boxes[b]) <= 0.0 { continue; }
        // Lines are kept with the block that they are in.
        if q.ifc {
            let owner = shown_owner(es, b);
            if owner >= 0 {
                var union = Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 };
                var ink = false;
                var beyond = false;
                for i in q.f0..q.f0 + q.fn_ {
                    let f = es.frags[i];
                    if f.k != 1 || f.n <= 0 || !shown_box(es, f.box) || lb_alpha(es, es.boxes[f.box]) <= 0.0 || !text_shows(es, f) { continue; }
                    let x = es.boxes[f.box];
                    let r = shown_rect(es, f.box, Rect { x: x.ax + f.x, y: x.ay + f.y, w: f.w, h: f.h }, x.clip);
                    if r.w <= 0.0 || r.h <= 0.0 {
                        if !beyond { let far = shown_rect(es, f.box, Rect { x: x.ax + f.x, y: x.ay + f.y, w: f.w, h: f.h }, x.clip, true); beyond = far.w > 0.0; }
                        continue;
                    }
                    if union.w <= 0.0 { union = r; }
                    else {
                        let x1 = max(union.x + union.w, r.x + r.w); let y1 = max(union.y + union.h, r.y + r.h);
                        union.x = min(union.x, r.x); union.y = min(union.y, r.y);
                        union.w = x1 - union.x; union.h = y1 - union.y;
                    }
                    if (s_color_own(es, x.st) & 255) != 0 || sv(es, x.st, X_TEXT_SHADOW).k == CV_STR || text_stroke(es, x.st).w > 0.0 { ink = true; }
                }
                if union.w <= 0.0 && beyond { shown_row(es, l, es.boxes[owner].node, shown_part(es, b), SHOWN_TEXT, union, union, 0.0, 0.0, -1); }
                if union.w > 0.0 {
                    var at: i64 = -1;
                    // the lines around a block in it are one text
                    if texts.len > 0 && texts[texts.len - 1] == owner { at = texts.len - 1; }
                    else { for i in 0..texts.len { if texts[i] == owner { at = i; break; } } }
                    if at < 0 { texts.push(owner); text.push(union); bright.push(if ink { 1 } else { 0 }); }
                    else {
                        let o = text[at];
                        let x1 = max(o.x + o.w, union.x + union.w); let y1 = max(o.y + o.h, union.y + union.h);
                        let x0 = min(o.x, union.x); let y0 = min(o.y, union.y);
                        text[at] = Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
                        if ink { bright[at] = 1; }
                    }
                }
            }
        }
        if q.kind == BX_TEXT || q.kind == BX_BR || q.kind == BX_COL { continue; }
        var whole = Rect { x: q.ax, y: q.ay, w: q.w, h: q.h };
        if q.kind == BX_INLINE { whole = inline_bounds(es, b); }
        var r = shown_rect(es, b, whole, q.clip);
        // The background of the page is that of its whole view.
        if b == es.root_box || b == canvas { r = Rect { x: 0.0, y: 0.0, w: es.vw, h: es.vh }; }
        if r.w <= 0.0 || r.h <= 0.0 {
            // Rows with no size of their own: to be seen after scrolling.
            let far = shown_rect(es, b, whole, q.clip, true);
            if far.w <= 0.0 || far.h <= 0.0 { continue; }
            r = Rect { x: far.x, y: far.y, w: 0.0, h: 0.0 };
        }
        shown_pictures(es, l, b, X_BACKGROUND_IMAGE, r);
        shown_pictures(es, l, b, X_BORDER_IMAGE_SOURCE, r);
        shown_pictures(es, l, b, X_MASK_IMAGE, r);
        let n = q.node as i64;
        if q.kind == BX_REPL && n >= 0 {
            let inner = Rect { x: q.ax + lb_bl(es, q) + lb_pl(es, q), y: q.ay + lb_bt(es, q) + lb_pt(es, q), w: q.w - hedge(es, b), h: q.h - vedge(es, b) };
            if q.ctl == CT_GENERATED || content_is_image(es, q.st) {
                let pic = generated_picture(es, b);
                if pic.k == 1 || pic.k == 2 {
                    let owner = shown_owner(es, b);
                    let own = q.ctl != CT_GENERATED;
                    shown_row(es, l, es.boxes[owner].node, if own { 0 } else { 3 }, SHOWN_IMAGE, shown_rect(es, b, inner, q.clip), inner, pic.w, pic.h, generated_place(es, b));
                }
                continue;
            }
            let name = es.nodes[n].name as i64;
            var kind: i64 = 0;
            let raster = es.node_img.get(n);
            let drawing = es.node_svg.get(n);
            var w = 0.0; var h = 0.0;
            var area = inner;
            if raster {
                let m = es.imgs[raster];
                w = m.w as f64; h = m.h as f64;
                kind = if name == A_CANVAS { SHOWN_CANVAS } else if name == A_VIDEO { SHOWN_VIDEO } else { SHOWN_IMAGE };
            } else if drawing {
                let sw, sh, _r = svg_size(es, drawing);
                w = sw; h = sh;
                kind = SHOWN_IMAGE;
            } else if es.nodes[n].ns == 1 { kind = SHOWN_SVG; }
            if kind == SHOWN_IMAGE && w > 0.0 && h > 0.0 {
                let o = object_area(es, q.st, inner.w, inner.h, w, h, true);
                area = Rect { x: inner.x + o.x, y: inner.y + o.y, w: o.w, h: o.h };
            }
            if kind > 0 { shown_row(es, l, n, 0, kind, shown_rect(es, b, area, q.iclip), area, w, h, -1); }
            else if q.ctl == CT_TEXT || q.ctl == CT_AREA || q.ctl == CT_SELECT || q.ctl == CT_BUTTON { shown_row(es, l, n, 0, SHOWN_PLAIN, r, whole, 1.0, 0.0, -1); }
        }
        if (s_color(es, q.st, X_BACKGROUND_COLOR) & 255) != 0 || sv(es, q.st, X_BACKGROUND_IMAGE).k == CV_STR || lb_bl(es, q) + lb_bt(es, q) + lb_br(es, q) + lb_bb(es, q) > 0.0 {
            shown_row(es, l, es.boxes[shown_owner(es, b)].node, 0, SHOWN_PLAIN, r, whole, 0.0, 0.0, -1);
        }
    }
    for i in 0..texts.len {
        let b = texts[i];
        shown_row(es, l, es.boxes[b].node, shown_part(es, b), SHOWN_TEXT, text[i], text[i], bright[i] as f64, 0.0, -1);
    }
    return v_obj(l);
}

// How far transforms that only move and scrolling have moved what is in box b,
// and how far scroll anchoring did since the last look.
struct Drift { x: f64 = 0.0, y: f64 = 0.0, sx: f64 = 0.0, sy: f64 = 0.0, ax: f64 = 0.0, ay: f64 = 0.0, fixed: bool = false }
fn drift_held(es: const Es&, d: Drift&, n: i64) {
    for a in es.anchored { if a.owner == n { if a.axis == 0 { d.ay += a.by; } else { d.ax += a.by; } } }
}
fn drift_of(es: Es&, b: i64) -> Drift {
    var d = Drift {};
    var p = b;
    while p >= 0 {
        if transformed(es, p) { transform_matrix(es, p); if only_moves(es, p) { d.x += es.tm[4]; d.y += es.tm[5]; } }
        let up = if es.boxes[p].out >= 3 { anchor_box_cb(es, p) } else { es.boxes[p].parent as i64 };
        if es.boxes[p].out == 4 && up < 0 { d.fixed = true; }
        if up >= 0 && es.boxes[up].node >= 0 && !es.boxes[up].anon && clips_content(es, up) {
            let n = es.boxes[up].node as i64;
            let ext = es.nodes[n].ext;
            if ext >= 0 && es.nodes[n].box == up {
                if !es.node_ext[ext].suspend_x { d.sx += es.node_ext[ext].sx; }
                if !es.node_ext[ext].suspend_y { d.sy += es.node_ext[ext].sy; }
                drift_held(es, d, n);
            }
        }
        p = up;
    }
    if !d.fixed { d.sx += es.doc_sx; d.sy += es.doc_sy; drift_held(es, d, es.doc); }
    return d;
}
fn stands_apart(es: const Es&, b: i64) -> bool {
    let q = es.boxes[b];
    return !q.anon && q.kind != BX_TEXT && s_kw(es, q.st, X_POSITION) == W_STICKY;
}
// Where a rectangle of box b is in the viewport, whatever cuts it off.
fn stood_whole(es: const Es&, b: i64, r0_: Rect) -> Rect {
    var r = r0_;
    var k = bx_tf(es, b);
    while k >= 0 { r = form_bounds(es, k, r); k = es.tforms[k].parent; }
    return Rect { x: r.x - es.doc_sx, y: r.y - es.doc_sy, w: r.w, h: r.h };
}
// What of the viewport box b can show in.
fn stood_clip(es: const Es&, b: i64, clip: i64) -> Rect {
    if bx_tf(es, b) < 0 { return shown_rect(es, b, Rect { x: -1.0e7, y: -1.0e7, w: 2.0e7, h: 2.0e7 }, clip); }
    if clip > 0 { let c = es.clips[clip]; return shown_rect(es, b, Rect { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0 }, clip); }
    return Rect { x: 0.0, y: 0.0, w: es.vw, h: es.vh };
}
// (sx, sy) is where it starts.
fn stand(es: Es&, b: i64, n: i64, part: i64, text: bool, r: Rect, sx: f64, sy: f64, clip: i64) {
    let d = drift_of(es, b);
    let axis = writing_axis(s_kw(es, es.boxes[b].st, X_WRITING_MODE));
    var px = sx; var py = sy;
    let tf = bx_tf(es, b);
    if tf >= 0 { let u, v = tf_out(es, tf, sx, sy); px = u; py = v; }
    let flags = (if text { 1 } else { 0 }) + (if axis != 0 { 2 } else { 0 }) + (if d.fixed { 4 } else { 0 }) + (if lb_alpha(es, es.boxes[b]) > 0.0 { 8 } else { 0 });
    es.standing.push(Stood {
        realm: es.shown as i32, node: n as i32, part: part as u8, flags: flags as u8,
        x: sx - d.x + d.sx, y: sy - d.y + d.sy, tx: d.x, ty: d.y, sx: d.sx, sy: d.sy, ax: d.ax, ay: d.ay,
        px: px - es.doc_sx, py: py - es.doc_sy, whole: stood_whole(es, b, r), seen: shown_rect(es, b, r, clip), clip: stood_clip(es, b, clip)
    });
}
fn stand_boxes(es: Es&) {
    // How far right and down what is in each box goes.
    es.stand_ends.clear();
    for b in 0..es.boxes.len {
        let q = es.boxes[b];
        var right = q.ax + q.w; var bottom = q.ay + q.h;
        if q.kind == BX_TEXT || q.kind == BX_BR { right = -1.0e9; bottom = -1.0e9; }
        for i in q.f0..q.f0 + q.fn_ {
            let f = es.frags[i];
            if f.k == 1 { right = max(right, es.boxes[f.box].ax + scroll_right(f)); bottom = max(bottom, es.boxes[f.box].ay + f.y + f.h); }
        }
        es.stand_ends.push(right); es.stand_ends.push(bottom);
    }
    var b = es.boxes.len - 1;
    while b > 0 {
        let q = es.boxes[b];
        let p = q.parent as i64;
        if p >= 0 && p < b && q.out < 3 && es.boxes[p].kind != BX_REPL {
            let clips = clips_content(es, p);
            if !clips || visible_axis(es, p, X_OVERFLOW_X) { es.stand_ends[p * 2] = max(es.stand_ends[p * 2], es.stand_ends[b * 2]); }
            if !clips || visible_axis(es, p, X_OVERFLOW_Y) { es.stand_ends[p * 2 + 1] = max(es.stand_ends[p * 2 + 1], es.stand_ends[b * 2 + 1]); }
        }
        b -= 1;
    }
    for b in boxes_in_order(es) {
        let q = es.boxes[b];
        if b == es.root_box || q.anon && !q.ifc || !shown_box(es, b) || stands_apart(es, b) { continue; }
        let n = q.node as i64;
        if n >= 0 && es.nodes[n].kind == NK_DOCUMENT { continue; }
        if q.ifc {
            let axis = writing_axis(s_kw(es, q.st, X_WRITING_MODE));
            var i = q.f0 as i64;
            let end = i + q.fn_;
            while i < end {
                let f = es.frags[i];
                let from = i;
                i += 1;
                if f.k != 1 || f.n <= 0 { continue; }
                // all lines of one text
                var x0 = f.x; var y0 = f.y; var x1 = f.x + f.w; var y1 = f.y + f.h;
                while i < end && (es.frags[i].k != 1 || es.frags[i].box == f.box) {
                    let g = es.frags[i];
                    i += 1;
                    if g.k != 1 { continue; }
                    x0 = min(x0, g.x); y0 = min(y0, g.y); x1 = max(x1, g.x + g.w); y1 = max(y1, g.y + g.h);
                }
                let x = es.boxes[f.box];
                if x.node < 0 || !shown_box(es, f.box) { continue; }
                var any = false;
                for j in from..i { if es.frags[j].k == 1 && text_shows(es, es.frags[j]) { any = true; break; } }
                if !any { continue; }
                // It has the whole width of its block.
                let r = if axis == 0 { Rect { x: q.ax, y: x.ay + y0, w: max(q.w, x.ax + x1 - q.ax), h: y1 - y0 } }
                    else { Rect { x: x.ax + x0, y: q.ay, w: x1 - x0, h: max(q.h, x.ay + y1 - q.ay) } };
                let rtl = is_rtl(es, b);
                let left = if axis == 0 && rtl || axis < 0 { x.ax + f.x + f.w } else { x.ax + f.x };
                let top = if axis != 0 && rtl != (axis == 2) { x.ay + f.y + f.h } else { x.ay + f.y };
                stand(es, f.box, x.node, shown_part(es, f.box), true, r, left, top, x.clip);
            }
        }
        if q.anon || n < 0 || q.kind == BX_TEXT || q.kind == BX_INLINE || q.kind == BX_BR || q.kind == BX_COL || es.nodes[n].ns == 1 && es.boxes[q.parent].node >= 0 && es.nodes[es.boxes[q.parent].node].ns == 1 { continue; }
        if q.w < 1.0 && q.h < 1.0 { continue; }
        if q.kind != BX_REPL && q.first < 0 && (s_color(es, q.st, X_BACKGROUND_COLOR) & 255) == 0 && sv(es, q.st, X_BACKGROUND_IMAGE).k != CV_STR &&
            lb_bl(es, q) + lb_bt(es, q) + lb_br(es, q) + lb_bb(es, q) <= 0.0 && !clips_content(es, b) && sv(es, q.st, X_BOX_SHADOW).k != CV_STR { continue; }
        let axis = writing_axis(s_kw(es, q.st, X_WRITING_MODE));
        let rtl = is_rtl(es, b);
        let r = Rect { x: q.ax, y: q.ay, w: max(q.w, es.stand_ends[b * 2] - q.ax), h: max(q.h, es.stand_ends[b * 2 + 1] - q.ay) };
        let left = if axis == 0 && rtl || axis < 0 { q.ax + q.w } else { q.ax };
        let top = if axis != 0 && rtl != (axis == 2) { q.ay + q.h } else { q.ay };
        stand(es, b, n, shown_part(es, b), false, r, left, top, q.clip);
    }
}
fn stood_same(a: Stood, b: Stood) -> bool { return a.realm == b.realm && a.node == b.node && a.part == b.part && (a.flags & 1) == (b.flags & 1); }
fn push_rect(es: Es&, l: i64, r: Rect) { el_push(es, l, v_num(r.x)); el_push(es, l, v_num(r.y)); el_push(es, l, v_num(r.w)); el_push(es, l, v_num(r.h)); }
// The boxes that layout has moved since the last call: element, part, flags
// (1 text, 2 vertical lines), how far layout moved it, then its transforms,
// scrolling and scroll anchoring, where it started and starts, what of it
// showed and shows, all of it before, and what it can show in now.
fn moved_list(es: Es&, first: bool) -> Val {
    let l = array_new(es);
    let old = es.standing.len;
    stand_boxes(es);
    let end = es.standing.len;
    var known: dictionary<i64, i64> = dictionary<i64, i64> {};
    var indexed = false;
    var at: i64 = 0;
    for i in old..end {
        if first { break; }
        let now = es.standing[i];
        while at < old && es.standing[at].realm != now.realm { at += 1; }
        var was: i64 = -1;
        if at < old && stood_same(es.standing[at], now) { was = at; at += 1; }
        else {
            if !indexed {
                indexed = true;
                var j = old - 1;
                while j >= 0 { let s = es.standing[j]; if s.realm == now.realm && s.node >= 0 { known.insert(((s.node as i64) << 4) | ((s.part as i64) << 1) | ((s.flags & 1) as i64), j); } j -= 1; }
            }
            let hit = known.get(((now.node as i64) << 4) | ((now.part as i64) << 1) | ((now.flags & 1) as i64));
            if !hit { continue; }
            was = hit;
            at = was + 1;
        }
        let o = es.standing[was];
        // One that becomes fixed, or no longer is, is somewhere else.
        if (o.flags & now.flags & 8) == 0 || (now.flags & 4) != (o.flags & 4) { continue; }
        let rx = now.sx - o.sx; let ry = now.sy - o.sy;
        let dx = now.x - o.x; let dy = now.y - o.y;
        if abs(dx) < 3.0 && abs(dy) < 3.0 { continue; }
        el_push(es, l, v_node(es, now.node)); el_push(es, l, v_int(now.part)); el_push(es, l, v_int(now.flags as i64));
        el_push(es, l, v_num(dx)); el_push(es, l, v_num(dy)); el_push(es, l, v_num(now.tx - o.tx)); el_push(es, l, v_num(now.ty - o.ty));
        el_push(es, l, v_num(rx)); el_push(es, l, v_num(ry)); el_push(es, l, v_num(now.ax)); el_push(es, l, v_num(now.ay));
        el_push(es, l, v_num(o.px)); el_push(es, l, v_num(o.py)); el_push(es, l, v_num(now.px)); el_push(es, l, v_num(now.py));
        push_rect(es, l, o.seen); push_rect(es, l, now.seen); push_rect(es, l, o.whole); push_rect(es, l, now.clip);
    }
    // Keep those of other documents.
    var to: i64 = 0;
    for i in 0..end {
        if i < old && es.standing[i].realm as i64 == es.shown { continue; }
        if to != i { es.standing[to] = es.standing[i]; }
        to += 1;
    }
    es.standing.resize(to);
    es.anchored.clear();
    return v_obj(l);
}
