// Elements inside a canvas that asks for them with content=drawable. They have
// boxes, laid out in the canvas's content box, but only show where the page
// draws their pictures (src/web/9-drawable.js). Each element with a `drawable`
// attribute is painted, moved and hit on its own.
import es_core;
import ks_image;
import ks_place;
import ks_draw;
import ks_paint;
import ks_transition;

// Lay out what is in the canvases, each of which has a size by now. A canvas
// may be inside of another.
fn drawables_layout(es: Es&) {
    es.cvd.clear();
    es.cvd_of.clear(); es.cvd_own.clear(); es.cvd_geo.clear();
    var b: i64 = 0;
    while b < es.boxes.len {
        let q = es.boxes[b];
        if q.kind == BX_REPL && q.node >= 0 && !q.anon && es.nodes[q.node].box == b && draws_content(es, q.node) { drawables_in(es, q.node, b); }
        b += 1;
    }
}
fn drawables_in(es: Es&, n: i64, owner: i64) {
    let q = es.boxes[owner];
    let cw = q.w - hedge(es, owner); let ch = q.h - vedge(es, owner);
    let from = es.boxes.len;
    // Linked up for what looks for a parent, but not a child of the canvas.
    let b = box_new(es, -1, n, q.st, BX_BLOCK);
    es.boxes[b].parent = owner as i32;
    es.boxes[b].anon = true;
    es.boxes[b].inl = true;
    build_children(es, n, b, q.st);
    let name = atom(es, "drawable");
    // Text that is directly in the canvas shows nowhere. What else is there
    // has a layout of its own.
    var c = es.boxes[b].first;
    es.boxes[b].first = -1; es.boxes[b].last = -1;
    while c >= 0 {
        let next = es.boxes[c].next;
        if es.boxes[c].node >= 0 && !es.boxes[c].anon && es.cvd_kid.contains(es.boxes[c].node as i64) { es.boxes[c].out = 0; es.boxes[c].inl = false; box_append(es, b, c); }
        c = next;
    }
    for i in from..es.boxes.len {
        let x = es.boxes[i];
        if x.anon || x.node < 0 || x.kind == BX_TEXT || es.nodes[x.node].box != i || es.nodes[x.node].kind != NK_ELEMENT || !attr_has(es, x.node, name) { continue; }
        // What is in the top layer isn't in the canvas.
        var up = i;
        var top = false;
        while up >= from && !top { top = bx_top(es, up) > 0; up = es.boxes[up].parent; }
        if !top { es.cvd_of.insert(x.node as i64, es.cvd.len); }
    }
    let iw = html_dimension(es, n, A_WIDTH, 300); let ih = html_dimension(es, n, A_HEIGHT, 150);
    // What the canvas shows its pixels in: an element keeps its size, so a pixel
    // of it takes as many of the canvas as one next to the canvas would.
    var area = Rect { x: 0.0, y: 0.0, w: cw, h: ch };
    if iw > 0.0 && ih > 0.0 && cw > 0.0 && ch > 0.0 { area = object_area(es, q.st, cw, ch, iw, ih, true); }
    es.cvd.push(Drawn { canvas: n as i32, box: b as i32, owner: owner as i32, w: area.w, h: area.h });
    let at = es.cvd.len - 1;
    es.boxes[b].w = cw; es.boxes[b].h = ch;
    c = es.boxes[b].first;
    while c >= 0 {
        box_edges(es, c, cw);
        let w = fit_width(es, c, cw, max(0.0, cw - bx_ml(es, c) - bx_mr(es, c)));
        lay(es, c, w, -1.0, ch);
        es.boxes[c].x = 0.0; es.boxes[c].y = 0.0;
        c = es.boxes[c].next;
    }
    let was = es.cur_tf; let fixed = es.fcb; let fclip = es.fclip; let stx = es.stx; let sty = es.sty;
    let x = q.ax + lb_bl(es, q) + lb_pl(es, q); let y = q.ay + lb_bt(es, q) + lb_pt(es, q);
    let cut = clip_with(es, q.iclip, x, y, x + cw, y + ch);
    es.cur_tf = es.tforms.len;
    es.tforms.push(TForm { parent: bx_tf(es, owner), clip: cut, a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: x + area.x, f: y + area.y });
    es.cvd[at].tf = es.cur_tf as i32;
    es.clips.push(Clip { x0: -1.0e9, y0: -1.0e9, x1: 1.0e9, y1: 1.0e9 });
    let clip = es.clips.len - 1;
    es.cvd[at].clip = clip as i32;
    es.fcb = b; es.fclip = clip; es.stx = -1; es.sty = -1;
    let _r, _d = place(es, b, 0.0, 0.0, clip, clip, b, 1.0);
    es.cur_tf = was; es.fcb = fixed; es.fclip = fclip; es.stx = stx; es.sty = sty;
}
// What is drawable in a canvas has its place from where it was drawn, whatever
// its place in the layout: transform i, made for its CSS transform, moves the
// corner of its box to where the page wants it.
fn drawable_settle(es: Es&, b: i64, i: i64) {
    let n = es.boxes[b].node as i64;
    let r, _ok = vt_rect(es, n);
    let t = es.tforms[i];
    // back to its own corner
    let a = [t.a - r.x * t.g, t.b - r.y * t.g, t.g, t.c - r.x * t.h, t.d - r.y * t.h, t.h, t.e - r.x * t.w, t.f - r.y * t.w, t.w];
    es.cvd_own.insert(n, es.cvd_geo.len);
    for v in a { es.cvd_geo.push(v); }
    es.cvd_geo.push(i as f64);
    let z = st_zoom(es, es.boxes[b].st);
    es.cvd_geo.push(z);
    drawable_move(es, n);
}
// Give the transform of drawable n its place on the canvas.
fn drawable_move(es: Es&, n: i64) {
    let k = dict_or(es.cvd_own, n, -1);
    if k < 0 { return; }
    let i = es.cvd_geo[k + 9] as! i64;
    var a: f64[9] = [0.0; 9];
    for j in 9 { let v = es.cvd_geo[k + j]; a[j] = v; }
    let set = es.cvd_set.get(n);
    if set {
        let s: DrawnSet = set;
        var m = s.m;
        let z = es.cvd_geo[k + 10];
        m[6] *= z; m[7] *= z; m[2] /= z; m[5] /= z;
        let p = a;
        for c in 3 { for j in 3 { a[c * 3 + j] = m[j] * p[c * 3] + m[3 + j] * p[c * 3 + 1] + m[6 + j] * p[c * 3 + 2]; } }
    }
    es.tforms[i].a = a[0]; es.tforms[i].b = a[1]; es.tforms[i].g = a[2];
    es.tforms[i].c = a[3]; es.tforms[i].d = a[4]; es.tforms[i].h = a[5];
    es.tforms[i].e = a[6]; es.tforms[i].f = a[7]; es.tforms[i].w = a[8];
}
// The display lists of the canvases, behind that of the page, which skips them.
fn drawables_list(es: Es&) {
    for i in es.cvd.len {
        let b = es.cvd[i].box as i64;
        es.cvd[i].item = es.dl.len as i32;
        es.dl.push(DItem { k: DL_APART, box: b as i32 });
        paint_context(es, b, true);
        es.dl[es.cvd[i].item].f = es.dl.len as i32;
    }
}
// Is the place in the part of drawable n that a canvas shows? The part is told
// before the element's own transform.
fn drawn_there(es: Es&, n: i64, vx: f64, vy: f64) -> bool {
    let cut = es.cvd_cut.get(n);
    if !cut { return true; }
    let part: Clip = cut;
    let b = es.nodes[n].box as i64;
    let x, y, ok = tf_in(es, es.tforms[bx_tf(es, b)].parent as i64, vx + es.doc_sx, vy + es.doc_sy);
    if !ok { return false; }
    let z = st_zoom(es, es.boxes[b].st);
    var u = x; var v = y;
    let set = es.cvd_set.get(n);
    if set {
        let s: DrawnSet = set;
        let m = s.m;
        let t = TForm { parent: -1, clip: 0, a: m[0], b: m[1], c: m[3], d: m[4], e: m[6] * z, f: m[7] * z, g: m[2] / z, h: m[5] / z, w: m[8] };
        let p, q, back = tf_back(t, x, y);
        if !back { return false; }
        u = p; v = q;
    }
    return u >= part.x0 * z && v >= part.y0 * z && u < part.x1 * z && v < part.y1 * z;
}
// What of canvas box b is at a place: what was drawn last is on top.
recursive fn hit_drawn(es: Es&, b: i64, vx: f64, vy: f64) -> i64, i64 {
    if es.svg_foreign_depth >= 16 { return -1, 0; }
    let n = es.boxes[b].node as i64;
    var below = 9.0e15;
    loop {
        var best = 0.0;
        var node: i64 = -1;
        for i in es.cvd_drawn.len {
            let d = es.cvd_drawn[i];
            if d.turn <= best || d.turn >= below { continue; }
            let at = dict_or(es.cvd_of, d.node as i64, -1);
            if at >= 0 && es.cvd[at].canvas == n { best = d.turn; node = d.node; }
        }
        if node < 0 { return -1, 0; }
        below = best;
        if !drawn_there(es, node, vx, vy) { continue; }
        let lo, hi = vt_items(es, es.nodes[node].box as i64);
        if hi <= lo { continue; }
        es.svg_foreign_depth += 1;
        let hit, part = hit_range(es, vx, vy, lo, hi);
        es.svg_foreign_depth -= 1;
        if hit >= 0 { return hit, part; }
    }
    return -1, 0;
}
// The items of drawable b, and where the corner of its picture is in what they
// are painted in: with a transform that is the picture itself.
struct DrawnFrom { x: f64, y: f64, whole: bool }
fn drawn_items(es: Es&, b: i64, r: Rect) -> i64, i64, DrawnFrom {
    let lo, hi = vt_items(es, b);
    let k = dict_or(es.cvd_own, es.boxes[b].node as i64, -1);
    if hi <= lo || k < 0 || lo < 1 { return lo, hi, DrawnFrom { x: r.x, y: r.y, whole: false }; }
    var plain = es.dl[lo - 1].k != 3;
    if !plain {
        plain = true;
        for j in 9 { let v = es.cvd_geo[k + j]; if v != (if j % 4 == 0 { 1.0 } else { 0.0 }) + (if j == 6 { 0.0 - r.x } else if j == 7 { 0.0 - r.y } else { 0.0 }) { plain = false; } }
    }
    if plain { return lo, hi, DrawnFrom { x: r.x, y: r.y, whole: false }; }
    return lo - 1, hi, DrawnFrom { x: 0.0, y: 0.0, whole: true };
}
fn moving_picture(es: Es&, n: i64) -> bool { let i = dict_or(es.node_img, n, -1); return i >= 0 && es.imgs[i].now >= 0; }
// The canvases, videos, frames and animated pictures in a range of the display list, or null:
// what these show changes without the page.
fn drawn_live(es: Es&, lo: i64, hi: i64) -> Val {
    var live = v_null();
    for i in lo..hi {
        let x = es.boxes[es.dl[i].box];
        if x.kind != BX_REPL || x.node < 0 || es.nodes[x.node].ns != 0 { continue; }
        let name = es.nodes[x.node].name;
        if name != A_CANVAS && name != A_VIDEO && name != A_IFRAME && (name != A_IMG || !moving_picture(es, x.node as i64)) { continue; }
        if live.k != VK_OBJ { live = v_obj(array_new(es)); }
        el_push(es, live.r, v_node(es, x.node as i64));
    }
    return live;
}
// Painted alone, a drawable has only its own transform.
fn drawn_alone(es: Es&, b: i64) -> TForm {
    let i = bx_tf(es, b);
    let was = es.tforms[i];
    let k = dict_or(es.cvd_own, es.boxes[b].node as i64, -1);
    if k < 0 { return was; }
    let g = es.cvd_geo[k..k + 9];
    es.tforms[i] = TForm { parent: -1, clip: was.clip, a: g[0], b: g[1], c: g[3], d: g[4], e: g[6], f: g[7], g: g[2], h: g[5], w: g[8] };
    return was;
}
fn drawn_back(es: Es&, b: i64, was: TForm) { es.tforms[bx_tf(es, b)] = was; }
fn drawn_mix(h: u64, v: u64) -> u64 { let x = (h ^ v) * 0x9E3779B97F4A7C15; return x ^ (x >> 29); }
// Takes the pictures of other sites out of the page while a canvas is given a
// picture of an element, and puts them back.
fn foreign_hide(es: Es&) -> i64 {
    let mark = es.cvd_shown.len;
    for i in es.cssi.len {
        let c = es.cssi[i];
        if !c.foreign { continue; }
        for v in [i, c.img, c.node] { es.cvd_shown.push(v); }
        es.cssi[i].img = -1; es.cssi[i].node = -1;
    }
    es.cvd_shown.push(-1);
    for i in es.foreign.len {
        let n = es.foreign[i];
        if n < 0 { continue; }
        let img = dict_or(es.node_img, n, -1); let svg = dict_or(es.node_svg, n, -1);
        if img < 0 && svg < 0 { continue; }
        for v in [n, img, svg] { es.cvd_shown.push(v); }
        es.node_img.remove(n); es.node_svg.remove(n);
    }
    return mark;
}
fn foreign_show(es: Es&, mark: i64) {
    var at = mark;
    while es.cvd_shown[at] >= 0 {
        let i = es.cvd_shown[at];
        es.cssi[i].img = es.cvd_shown[at + 1]; es.cssi[i].node = es.cvd_shown[at + 2];
        at += 3;
    }
    at += 1;
    while at < es.cvd_shown.len {
        let n = es.cvd_shown[at]; let img = es.cvd_shown[at + 1]; let svg = es.cvd_shown[at + 2];
        if img >= 0 { es.node_img.insert(n, img); }
        if svg >= 0 { es.node_svg.insert(n, svg); }
        at += 3;
    }
    es.cvd_shown.resize(mark);
}
fn drawable_native(es: Es&, id: i64, a0: Val, a1: Val, ab: i64, argc: i64) -> Val {
    if id == 1716 { // drawnList(): each canvas that shows its content, with what is drawable in it, in tree order
        layout_update(es);
        let o = array_new(es);
        for i in es.cvd.len {
            el_push(es, o, v_node(es, es.cvd[i].canvas as i64));
            let l = array_new(es);
            el_push(es, o, v_obj(l));
            for b in es.cvd[i].box as i64..es.boxes.len {
                let x = es.boxes[b];
                if x.node < 0 || x.anon || es.nodes[x.node].box != b { continue; }
                if dict_or(es.cvd_of, x.node as i64, -1) == i { el_push(es, l, v_node(es, x.node as i64)); }
            }
        }
        return v_obj(o);
    }
    let n = node_of(es, a0);
    if id == 1717 {
        // drawnBox(element): its size, what its picture covers relative to that,
        // the size of the canvas's content, its zoom, and its own transform
        // and whether what it shows changes without the page: canvases, videos and frames
        display_list(es);
        let at = dict_or(es.cvd_of, n, -1);
        if n < 0 || at < 0 { return v_null(); }
        let r, ok = vt_rect(es, n);
        if !ok { return v_null(); }
        let b = es.nodes[n].box as i64;
        let lo, hi, from = drawn_items(es, b, r);
        var x0 = 0.0; var y0 = 0.0; var x1 = 0.0; var y1 = 0.0;
        if hi > lo {
            let was = drawn_alone(es, b);
            es.vt_tight = true;
            let l, t, rr, d = items_bounds(es, lo, hi, if from.whole { -1 } else { bx_tf(es, b) });
            es.vt_tight = false;
            drawn_back(es, b, was);
            if rr > l && d > t { x0 = l - from.x; y0 = t - from.y; x1 = rr - from.x; y1 = d - from.y; }
        }
        let o = array_new(es);
        let c = es.cvd[at];
        for v in [r.w, r.h, x0, y0, x1 - x0, y1 - y0, c.w, c.h, st_zoom(es, es.boxes[b].st)] { el_push(es, o, v_num(v)); }
        let live = drawn_live(es, lo, hi);
        // what tells that something in it changed even if it looks the same
        var writes = 0;
        for i in lo..hi {
            let x = es.boxes[es.dl[i].box];
            if x.kind != BX_REPL || x.node < 0 || es.nodes[x.node].name != A_CANVAS { continue; }
            let img = dict_or(es.node_img, x.node as i64, -1);
            if img >= 0 { writes = max(writes, es.imgs[img].written); }
        }
        el_push(es, o, v_num((hi - lo) as f64));
        el_push(es, o, v_num(writes as f64));
        el_push(es, o, live);
        let k = dict_or(es.cvd_own, n, -1);
        if k >= 0 {
            // its own transform, from its corner to its corner
            for j in 9 {
                var v = es.cvd_geo[k + j];
                if j >= 6 { v += es.cvd_geo[k + j - 6] * r.x + es.cvd_geo[k + j - 3] * r.y; }
                el_push(es, o, v_num(v));
            }
        }
        return v_obj(o);
    }
    if id == 1723 { // freshHighlights(): forgets where highlights were, for K.paintHighlights; false if there are none
        if !es.hi_used { return v_bool(false); }
        es.hi_at.clear();
        es.hi_spans.clear();
        es.hi_pe = -1;
        es.raster_ver = -1; es.frame_ready = false; es.scene_capture = -1;
        style_now(es);
        return v_bool(true);
    }
    if id == 1722 { display_list(es); return drawn_live(es, 0, es.dl.len); } // pageLive()
    if id == 1718 || id == 1721 {
        // drawnPaint(element, bitmap, x, y, scale, frames, over): paints it there, over what the bitmap has or not, and answers with a sum over the pixels
        // pagePaint(null, bitmap, 0, 0, scale, frames): the same of the whole view
        // `frames` are frame elements, each with the bitmap that it shows
        display_list(es);
        let img = a1.n as! i64;
        let m = es.imgs[img];
        if m.w < 1 || m.h < 1 { return v_num(0.0); }
        let r, ok = vt_rect(es, n);
        if id == 1718 && (n < 0 || !ok || !es.cvd_of.contains(n)) { return v_num(0.0); }
        let x = arg(es, ab, argc, 2).n; let y = arg(es, ab, argc, 3).n; let k = arg(es, ab, argc, 4).n;
        let frames = arg(es, ab, argc, 5);
        let count = if frames.k == VK_OBJ { es.objs[frames.r].el_len / 2 } else { 0 };
        let mark = es.cvd_shown.len;
        for i in count {
            let f = node_of(es, el_get(es, frames.r, i * 2));
            let was: i64 = dict_or(es.node_img, f, -1);
            es.cvd_shown.push(f); es.cvd_shown.push(was);
            let now = el_get(es, frames.r, i * 2 + 1).n as! i64;
            if now >= 0 { es.node_img.insert(f, now); } else { es.node_img.remove(f); }
        }
        let shown = foreign_hide(es);
        let scale = es.p_s; let px = es.p_x; let py = es.p_y; let pm = es.pm; let partial = es.frame_partial;
        let st0 = es.cx_st; let lh0 = es.cx_lh; let zoom0 = es.cx_zoom; let node0 = es.cx_node; let apart = es.apart; let within = es.apart_in;
        es.frame_partial = false;
        es.apart = true;
        es.apart_in = if id == 1718 { es.cvd[dict_or(es.cvd_of, n, 0)].canvas as i64 } else { es.doc };
        if id == 1718 {
            let b = es.nodes[n].box as i64;
            let lo, hi, from = drawn_items(es, b, r);
            let was = drawn_alone(es, b);
            vt_paint(es, lo, hi, false, from.x + x, from.y + y, k, m.w, m.h, if truthy(es, arg(es, ab, argc, 6)) { img } else { -1 });
            drawn_back(es, b, was);
        } else { vt_paint(es, 0, es.dl.len, true, es.doc_sx, es.doc_sy, k, m.w, m.h); }
        es.apart = apart; es.apart_in = within;
        es.p_s = scale; es.p_x = px; es.p_y = py; es.pm = pm; es.frame_partial = partial;
        es.cx_st = st0; es.cx_lh = lh0; es.cx_zoom = zoom0; es.cx_node = node0;
        foreign_show(es, shown);
        for i in count {
            let f = es.cvd_shown[mark + i * 2]; let was = es.cvd_shown[mark + i * 2 + 1];
            if was >= 0 { es.node_img.insert(f, was); } else { es.node_img.remove(f); }
        }
        es.cvd_shown.resize(mark);
        let serial = es.paint_serial;
        bitmap_written(es, img, 0, m.h);
        es.cvd_writes += es.paint_serial - serial;
        let at = es.imgs[img].at;
        let bytes = m.w * m.h * 4;
        es.ipix[at..at + bytes].copy_from(es.lay[0..bytes]);
        var h: u64 = (m.w * 65536 + m.h) as! u64;
        for i in m.w * m.h {
            let p = at + i * 4;
            let v = (es.ipix[p] as u64) | (es.ipix[p + 1] as u64) << 8 | (es.ipix[p + 2] as u64) << 16 | (es.ipix[p + 3] as u64) << 24;
            h = drawn_mix(h, v);
        }
        return v_num((h >> 12) as f64);
    }
    // drawnPlace(element, 9 numbers by columns or null, when it was drawn or 0, the part of it that is there or null)
    if n < 0 { return v_undef(); }
    let turn = arg(es, ab, argc, 2);
    if turn.k == VK_NUM {
        var w: i64 = 0;
        for i in es.cvd_drawn.len { let d = es.cvd_drawn[i]; if d.node != n { es.cvd_drawn[w] = d; w += 1; } }
        es.cvd_drawn.resize(w);
        if turn.n > 0.0 { es.cvd_drawn.push(DrawnTurn { node: n as i32, turn: turn.n }); }
    }
    let cut = arg(es, ab, argc, 3);
    if cut.k == VK_NULL { es.cvd_cut.remove(n); }
    else if cut.k == VK_OBJ {
        var c = Clip { x0: 0.0, y0: 0.0, x1: 0.0, y1: 0.0 };
        c.x0 = el_get(es, cut.r, 0).n; c.y0 = el_get(es, cut.r, 1).n; c.x1 = el_get(es, cut.r, 2).n; c.y1 = el_get(es, cut.r, 3).n;
        es.cvd_cut.insert(n, c);
    }
    if a1.k == VK_OBJ {
        var s = DrawnSet {};
        for j in 9 { let x = el_get(es, a1.r, j); s.m[j] = if x.k == VK_NUM { x.n } else { 0.0 }; }
        es.cvd_set.insert(n, s);
    } else if a1.k == VK_NULL { es.cvd_set.remove(n); }
    if a1.k != VK_UNDEF {
        drawable_move(es, n);
        es.scroll_seq += 1;
        es.cvd_writes += 1;
    }
    return v_undef();
}
