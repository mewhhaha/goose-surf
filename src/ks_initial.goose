// Large first letters that stand beside several lines (initial-letter).
// The letter is an atomic inline as big as its ink. Once its line is done, the
// lines after it keep clear of it as they do of a float.
import es_core;
import ks_css;
import ks_font;
import ks_layout;

// How many lines high a style's first letter is, 0 if as it always is, and how
// many lines it goes down.
fn initial_said(es: Es&, st: i64) -> f64, f64 {
    let v, _which = kept_of(es, st, "initial-letter", "", "", false);
    if v < 0 { return 0.0, 0.0; }
    let s = es.strs[v];
    let mark = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var size = 0.0;
    var sink = 0.0;
    for i in mark..es.vt.len {
        let t = es.vt[i];
        if t.t != VT_NUM && t.t != VT_FUNC { continue; }
        let n = css_calc_tok(es, t, 0.0, 0.0);
        if size == 0.0 { size = max(1.0, n); } else { sink = max(1.0, floor(n + 0.5)); }
    }
    es.vt.resize(mark);
    if size == 0.0 { return 0.0, 0.0; }
    if sink == 0.0 { sink = if has_word(es, v, "raise") { 1.0 } else { floor(size) }; }
    return size, sink;
}
// The style of the first letter's text: like its own, but so big that its
// capitals reach from the top of those on the first line to a later baseline.
fn initial_style(es: Es&, st: i64, line: i64, size: f64) -> i64 {
    let cap = unit_tall(es, st, 1.0, true);
    if cap <= 0.0 { return st; }
    let own = s_fs(es, line);
    let face = style_face(es, line);
    let step = if s_kw(es, line, X_LINE_HEIGHT) == W_NORMAL { face_asc(es, face, own) + face_desc(es, face, own) + es.faces[face].gap * own / es.faces[face].upem } else { line_height(es, line) };
    let tall = (size - 1.0) * step + unit_tall(es, line, own, true);
    let fs = min(10000.0, max(0.0, tall / cap));
    let key = st + 1 + ((floor(fs * 1024.0) as! i64) + 1 << 32);
    let hit = es.caps_st.get(key);
    if hit { return hit; }
    let to = style_like(es, st);
    es.cvals[es.styles[to].values + X_FONT_SIZE].a = fs;
    es.caps_st.insert(key, to);
    return to;
}
fn is_initial(es: const Es&, b: i64) -> bool {
    let ext = es.boxes[b].ext;
    return ext >= 0 && es.b_ext[ext].initial > 0.0;
}
// Is the letter's middle put on the middle of the lines it's beside?
fn initial_central(es: const Es&, st: i64) -> bool { return es.axis_box >= 0 && !es.axis_sideways && text_orientation(es, st) >= 0; }

struct LetterInk { lead: f64 = 0.0, x0: f64 = 1.0e9, x1: f64 = -1.0e9, up: f64 = -1.0e9, down: f64 = -1.0e9, pen: f64 = 0.0 }
// Adds the ink of es.ltext[s..s+n] in style st, which starts at ink.pen.
fn letter_ink(es: Es&, st: i64, s: i64, n: i64, ink: LetterInk&) {
    let face = style_face(es, st);
    let fs = s_fs(es, st);
    let sp = s_len(es, st, X_LETTER_SPACING, 0.0);
    let orient = if es.axis_box >= 0 && !es.axis_sideways { text_orientation(es, st) } else { -1 };
    let mid = (face_asc(es, face, fs) - face_desc(es, face, fs)) / 2.0;
    var prev: i64 = -1;
    var pf: i64 = -1;
    var i: i64 = 0;
    while i < n {
        let shown, g, used, c = next_glyph(es, face, s + i, s + n, sp == 0.0);
        let from = i;
        i += used;
        if is_unseen(c) { continue; }
        let id, upright = vertical_glyph(es, shown, g, c, orient, s + from);
        let k = fs / es.faces[shown].upem;
        let x0, x1, y0, y1 = math_ink(es, shown, if upright { id } else { g });
        let empty = x0 == x1 && y0 == y1;
        if upright {
            let cell = upright_advance(es, shown, id, fs);
            if !empty {
                let top = upright_origin(es, shown, id, fs);
                let half = adv_px(es, shown, id, c, fs) / 2.0;
                ink.x0 = min(ink.x0, ink.pen + floor(top - y1 * k));
                ink.x1 = max(ink.x1, ink.pen + ceil(top - y0 * k));
                ink.up = max(ink.up, mid + x1 * k - half);
                ink.down = max(ink.down, half - x0 * k - mid);
            }
            ink.pen += cell;
            prev = -1;
        } else {
            if prev >= 0 && pf == shown { ink.pen += pair_px(es, shown, prev, g, fs); }
            prev = g;
            pf = shown;
            if !empty {
                ink.x0 = min(ink.x0, ink.pen + floor(x0 * k + 0.001));
                ink.x1 = max(ink.x1, ink.pen + ceil(x1 * k - 0.001));
                ink.up = max(ink.up, y1 * k);
                ink.down = max(ink.down, 0.0 - y0 * k);
            }
            ink.pen += adv_px(es, shown, g, c, fs);
        }
        ink.pen += letter_gap(es, s, s + from, s + i, s + n, sp);
    }
}
fn blank_run(es: const Es&, s: i64, n: i64) -> bool {
    for i in s..s + n { if !is_css_space(es.ltext[i] as i64) { return false; } }
    return true;
}
// Measures first letter c and returns how much of the line its margin box takes.
recursive fn initial_measure(es: Es&, c: i64) -> f64 {
    var ink = LetterInk {};
    let mark = es.items.len;
    let ws = es.il_ws;
    let bidi = il_has_bidi;
    es.il_ws = true;
    var tabs = RubyCursor { line: c };
    let _hyphens = inl_collect(es, c, -1.0, -1.0, true, mark, tabs);
    let para = initial_para(es, c);
    var face = style_face(es, para);
    var size = s_fs(es, para);
    for i in mark..es.items.len {
        let it = es.items[i];
        if it.k != IT_WORD && it.k != IT_SPACE { continue; }
        let blank = blank_run(es, it.s, it.n);
        // A tab goes by the font of the lines, not by the letter's.
        let w = if it.tab > 0.0 { tab_width(es, para, glyph_adv(es, face, face_gid(es, face, 32), 32) * size) } else { it.w };
        if blank && ink.x1 < ink.x0 { ink.lead += w; }
        else if blank { ink.pen += w; }
        else { letter_ink(es, es.boxes[it.box].st, it.s, it.n, ink); }
    }
    es.items.resize(mark);
    es.il_ws = ws;
    il_has_bidi = bidi;
    if ink.x1 < ink.x0 {
        // Nothing to see: as big as its font.
        let st = es.boxes[c].first;
        face = if st >= 0 { style_face(es, es.boxes[st].st) } else { face };
        size = if st >= 0 { s_fs(es, es.boxes[st].st) } else { size };
        ink.x0 = 0.0;
        ink.x1 = ink.pen;
        ink.up = face_asc(es, face, size);
        ink.down = face_desc(es, face, size);
    }
    if initial_central(es, para) && es.boxes[c].first >= 0 {
        let st = es.boxes[es.boxes[c].first].st;
        face = style_face(es, st);
        size = s_fs(es, st);
        let mid = (face_asc(es, face, size) - face_desc(es, face, size)) / 2.0;
        ink.up -= mid;
        ink.down += mid;
    }
    if under_first(es) { let up = ink.up; ink.up = ink.down; ink.down = up; }
    let left = ink.x0;
    let right = ink.x1;
    let ext = bx_ext_at(es, c);
    es.b_ext[ext].ini_lead = (ink.lead - left) as f32;
    es.b_ext[ext].ini_blank = ink.lead as f32;
    es.b_ext[ext].ini_w = (ink.lead + right - left) as f32;
    es.b_ext[ext].ini_x = min(0.0, left) as f32;
    es.b_ext[ext].ini_up = ceil(ink.up - 0.001) as f32;
    es.b_ext[ext].ini_down = ceil(ink.down - 0.001) as f32;
    return ink.lead + right - left + min(0.0, left) + hedge(es, c) + bx_ml(es, c) + bx_mr(es, c);
}
// The style of the lines that first letter c is beside.
fn initial_para(es: const Es&, c: i64) -> i64 {
    var p: i64 = es.boxes[c].parent;
    while p >= 0 && es.boxes[p].kind == BX_INLINE { p = es.boxes[p].parent; }
    if p < 0 { return es.boxes[c].st; }
    let first = first_line_style(es, p);
    return if first >= 0 { first } else { es.boxes[p].st };
}
// Lays out first letter c and makes its box as big as its ink.
recursive fn initial_lay(es: Es&, c: i64, ch: f64) -> f64 {
    let wide = initial_measure(es, c);
    let x = es.b_ext[es.boxes[c].ext];
    lay(es, c, 1.0e6, -1.0, ch);
    es.boxes[c].w = x.ini_w as f64 + hedge(es, c);
    es.boxes[c].h = (x.ini_up + x.ini_down) as f64 + vedge(es, c);
    let left = bx_bl(es, c) + bx_pl(es, c);
    let ref_y = bx_bt(es, c) + bx_pt(es, c) + x.ini_up as f64;
    let central = initial_central(es, initial_para(es, c));
    let rtl = is_rtl(es, c);
    let lead = x.ini_lead as f64;
    var from = 1.0e30;
    let f0 = es.boxes[c].f0 as i64;
    let end = f0 + es.boxes[c].fn_ as i64;
    for i in f0..end {
        let f = es.frags[i];
        if f.k == 1 && !blank_run(es, f.s, f.n) { from = min(from, f.x); }
    }
    for i in f0..end {
        let f = es.frags[i];
        if f.k != 1 { continue; }
        if f.x < from && blank_run(es, f.s, f.n) { es.frags[i].x = left; es.frags[i].w = min(f.w, x.ini_blank as f64); }
        else if blank_run(es, f.s, f.n) && rtl { es.frags[i].x = es.boxes[c].w - left - x.ini_blank as f64; es.frags[i].w = min(f.w, x.ini_blank as f64); }
        // What is blank before the letter is on its right in a right-to-left line.
        else { es.frags[i].x = f.x - from + left + lead - (if rtl { x.ini_blank as f64 } else { 0.0 }); }
        let at = if central { f.h / 2.0 } else if under_first(es) { f.h - (f.base - f.y) } else { f.base - f.y };
        es.frags[i].y = ref_y - at;
        es.frags[i].base = ref_y - at + (f.base - f.y);
    }
    return wide;
}
// How far the margin box of first letter c is below the top of its line, and
// how far down the lines beside it go. The first is before the line moves down.
fn initial_place(es: Es&, c: i64) -> f64, f64 {
    let x = es.b_ext[es.boxes[c].ext];
    let st = initial_para(es, c);
    let _face, _fs, lh, asc, desc, _xh, strut_a, _strut_d = line_metrics(es, st);
    let step = (x.initial as f64 - 1.0) * lh;
    var at = strut_a - asc;
    if initial_central(es, st) { at += (asc + desc) / 2.0 + step / 2.0; }
    else if under_first(es) { at += desc; }
    else { at += asc + step; }
    let top = at - x.ini_up as f64 - bx_bt(es, c) - bx_pt(es, c);
    var end = top + bx_mt(es, c) + es.boxes[c].h + bx_mb(es, c);
    if x.sink > x.initial { end = max(end, x.sink as f64 * lh); }
    return top, end;
}
// How far the line of first letter c moves down to be beside it.
fn initial_drop(es: Es&, c: i64) -> f64 {
    let x = es.b_ext[es.boxes[c].ext];
    if x.initial <= x.sink { return 0.0; }
    let _face, _fs, lh, _asc, _desc, _xh, _a, _d = line_metrics(es, initial_para(es, c));
    return (x.initial - x.sink) as f64 * lh;
}
// Where the first letters above end, for what may not be beside them.
fn initials_bottom(es: const Es&, left: bool, right: bool) -> f64 {
    var y = 0.0;
    for i in es.fl_mark..es.floats.len {
        let f = es.floats[i];
        if f.letter && (if f.left { left } else { right }) { y = max(y, f.y1 - es.bfc_y); }
    }
    return y;
}
// Puts first letter c, whose margin box starts at cx of its line, and has the
// lines after it keep clear of it.
fn initial_put(es: Es&, c: i64, cx: f64, ln: const LineAt&) {
    let top, end = initial_place(es, c);
    es.boxes[c].cut = false;
    es.boxes[c].x = ln.x0 + cx + (if ln.rtl { 0.0 } else { ln.indent }) + bx_ml(es, c) + es.b_ext[es.boxes[c].ext].ini_x as f64;
    es.boxes[c].y = ln.y0 + ln.letter + top + bx_mt(es, c);
    let wide = cx + ln.indent + bx_ml(es, c) + es.b_ext[es.boxes[c].ext].ini_x as f64 + es.boxes[c].w + bx_mr(es, c);
    let y = es.bfc_y + ln.letter;
    es.floats.push(FloatB { left: !ln.rtl, letter: true, x0: es.bfc_x + (if ln.rtl { cx } else { 0.0 }), x1: es.bfc_x + (if ln.rtl { ln.cw } else { wide }), y0: y, y1: y + end });
}
