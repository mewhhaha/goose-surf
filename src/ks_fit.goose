// Text that grows or shrinks until it fits its line (text-fit).
import es_core;
import ks_css;
import ks_font;
import ks_layout;

const FIT_CONSISTENT = 0; const FIT_PER_LINE = 1; const FIT_PER_LINE_ALL = 2;
// How the text of a style fits: 1 to grow, -1 to shrink or 0, which lines go
// together, and how far it goes.
fn fit_asked(es: Es&, st: i64) -> i64, i64, f64 {
    let v, _which = kept_of(es, st, "text-fit", "", "", true);
    if v < 0 { return 0, 0, 1.0; }
    let grow = has_word(es, v, "grow");
    if !grow && !has_word(es, v, "shrink") { return 0, 0, 1.0; }
    let how = if has_word(es, v, "per-line-all") { FIT_PER_LINE_ALL } else if has_word(es, v, "per-line") { FIT_PER_LINE } else { FIT_CONSISTENT };
    var limit = if str_holds(es, v, "%") { percent_said(es, v) / 100.0 } else { -1.0 };
    if limit < 0.0 { limit = if grow { 1.0e30 } else { 0.0 }; }
    return if grow { 1 } else { -1 }, how, limit;
}
fn percent_said(es: const Es&, v: i64) -> f64 {
    let s = es.strs[v];
    var i: i64 = 0;
    var n = 0.0;
    var part = 0.0;
    while i < s.len {
        let c = es.units[s.start + i] as i64;
        if c >= '0' && c <= '9' {
            if part > 0.0 { n += part * ((c - '0') as f64); part *= 0.1; } else { n = n * 10.0 + ((c - '0') as f64); }
        } else if c == '.' { part = 0.1; }
        i += 1;
    }
    return n;
}
fn fit_within(way: i64, limit: f64, k: f64) -> f64 {
    if way > 0 { return max(1.0, min(k, limit)); }
    return min(1.0, max(k, limit));
}
// A style as it is with letters k times as big. It's one for each style, to
// use only until the next is asked for.
fn fit_style(es: Es&, st: i64, k: f64) -> i64 {
    var to = dict_or(es.fit_styles, st, -1);
    if to < 0 {
        to = style_clone_for_motion(es, st, es.styles[st].node as i64);
        es.fit_styles.insert(st, to);
    }
    var size = s_fs(es, st) * k;
    let near = floor(size * 64.0 + 0.5) / 64.0;
    if abs(size - near) < 0.0005 { size = near; }
    let from: i64 = es.styles[st].values;
    let at: i64 = es.styles[to].values;
    if es.cvals[at + X_FONT_SIZE].a != size {
        let row = at / NX;
        if row < style_row_cache.len { style_row_cache[row] = StyleRowCache {}; }
    }
    for p in NX { let v = es.cvals[from + p]; es.cvals[at + p] = v; }
    es.cvals[at + X_FONT_SIZE].a = size;
    // The font isn't rounded to whole pixels again.
    let own = row_metrics_idx(es, st);
    let row = row_metrics_idx(es, to);
    if own >= 0 && row >= 0 {
        let m = style_row_cache[own];
        let lh = if es.cvals[from + X_LINE_HEIGHT].k == CV_LEN { m.lh } else { floor(m.lh * k * 64.0) / 64.0 };
        style_row_cache[row].asc = m.asc * k;
        style_row_cache[row].desc = m.desc * k;
        style_row_cache[row].lh = lh;
        style_row_cache[row].sa = m.asc * k + floor((lh - (m.asc + m.desc) * k) / 2.0 + 0.02);
        style_row_cache[row].sd = lh - style_row_cache[row].sa;
    }
    return to;
}
// The boxes from b up to the one whose lines it's in have letters k times as
// big from here until fit_leave.
fn fit_enter(es: Es&, b: i64, k: f64) {
    var p = b;
    while p >= 0 {
        for i in es.fit_boxes.len / 2 { if es.fit_boxes[i * 2] == p { return; } }
        let st: i64 = es.boxes[p].st;
        if st >= 0 {
            es.fit_boxes.push(p);
            es.fit_boxes.push(st);
            let to = fit_style(es, st, k);
            es.boxes[p].st = to as i32;
        }
        if es.boxes[p].kind == BX_BLOCK { return; }
        p = es.boxes[p].parent;
    }
}
fn fit_leave(es: Es&) {
    var i = es.fit_boxes.len;
    while i > 0 {
        i -= 2;
        es.boxes[es.fit_boxes[i]].st = es.fit_boxes[i + 1] as i32;
    }
    es.fit_boxes.clear();
}
// The same, for what one fragment shows.
fn fit_fragment(es: Es&, i: i64) {
    if es.fit_boxes.len > 0 { fit_leave(es); }
    let k: f64 = es.frags[i].fit;
    if k > 0.0 { fit_enter(es, es.frags[i].box, k); }
}
// How much of an item doesn't get wider with its letters.
fn fit_fixed(es: Es&, it: LItem) -> f64 {
    if it.k != IT_WORD && it.k != IT_SPACE || it.tab > 0.0 { return it.w; }
    if it.k == IT_SPACE && it.dn == 0 || it.w == 0.0 { return 0.0; }
    let st: i64 = es.boxes[it.box].st;
    var fixed = 0.0;
    if !s_pct(es, st, X_LETTER_SPACING) {
        let gap = s_len(es, st, X_LETTER_SPACING, 0.0);
        if gap != 0.0 {
            let face = style_face(es, st);
            let fs = s_fs(es, st);
            fixed = text_width(es, face, fs, gap, it.s, it.n) - text_width(es, face, fs, 0.0, it.s, it.n);
        }
    }
    if (it.k == IT_SPACE || it.n == 1 && es.ltext[it.s] == 32) && !s_pct(es, st, X_WORD_SPACING) { fixed += s_len(es, st, X_WORD_SPACING, 0.0); }
    return fixed;
}
// How much bigger the letters of the items p to e can be for these to take
// `room`, or -1 without letters.
fn fit_scale(es: Es&, p: i64, e: i64, room: f64) -> f64 {
    var fixed = 0.0;
    var letters = 0.0;
    for j in p..e {
        let it = es.items[j];
        if it.k == IT_ABS || it.k == 0 || it.k == IT_FLOAT || it.k == IT_BR { continue; }
        let f = fit_fixed(es, it);
        fixed += f;
        letters += it.w - f;
    }
    if letters <= 0.0 { return -1.0; }
    // Rounding never makes it reach further.
    return floor(max(0.0, room - fixed) / letters * 1048576.0) / 1048576.0;
}
fn fit_width(es: Es&, it: LItem, k: f64) -> f64 {
    if it.k != IT_WORD && it.k != IT_SPACE || it.w == 0.0 { return it.w; }
    let still = fit_fixed(es, it);
    return still + (it.w - still) * k;
}
// How far the items p to e reach then, with those from `last` on hanging.
fn fit_reach(es: Es&, p: i64, e: i64, last: i64, k: f64) -> f64 {
    var x = 0.0;
    for j in p..last {
        let it = es.items[j];
        if it.k == IT_ABS || it.k == 0 || it.k == IT_FLOAT || it.k == IT_BR { continue; }
        if it.k == IT_OPEN || it.k == IT_CLOSE { x = up64(inline_box_x(es, j, p, e, x)); }
        x += fit_width(es, it, k);
    }
    return x;
}
