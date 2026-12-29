// CSS counters, the numbers they make and the marks before list items.
import ks_css;
import ks_counter_style;

// ----------------------------------------------------------------- scopes
fn cnt_find(es: const Es&, name: i64, from: i64) -> i64 {
    var i = es.cnts.len - 1;
    while i >= from { if es.cnts[i].name == name { return i; } i -= 1; }
    return -1;
}
// A counter starting among the children of the element being entered into.
fn cnt_new(es: Es&, name: i64, n: i64, rev: bool) {
    let i = cnt_find(es, name, es.cnt_mark);
    if i >= 0 { es.cnts[i] = Counter { name: name, n: n, rev: rev }; return; }
    es.cnts.push(Counter { name: name, n: n, rev: rev });
}
fn cnt_list_item(es: Es&) -> i64 { if es.cnt_item < 0 { es.cnt_item = atom(es, "list-item"); } return es.cnt_item; }
// What a counter property says of a counter: is it there, and the number.
fn cnt_said(es: Es&, st: i64, p: i64, name: i64, other: i64) -> bool, i64 {
    return cnt_said_value(es, sv(es, st, p), p, name, other);
}
// Page styles have cascaded values but no element style index.
fn cnt_said_value(es: Es&, v: CVal, p: i64, name: i64, other: i64) -> bool, i64 {
    if v.k != CV_STR { if v.k == CV_KW && v.s == name { return true, other; } return false, 0; }
    let s = es.strs[v.s];
    let m = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    var hit = false;
    var k: i64 = 0;
    for i in m..es.vt.len {
        let t = es.vt[i];
        if t.t != VT_IDENT && t.t != VT_FUNC { continue; }
        if t.t == VT_FUNC && css_is_math(es, t.s) { continue; }
        if cnt_name(es, t) != name { continue; }
        let x = cnt_int(es, i + 1, other);
        // of several increments all count; of several sets the last
        if hit && p == X_COUNTER_INCREMENT { k += x; } else { k = x; }
        hit = true;
    }
    es.vt.resize(m);
    return hit, k;
}
fn cnt_name(es: Es&, t: VTok) -> i64 {
    if t.t == VT_IDENT {
        let raw = css_tok_raw_ident(es, t);
        if raw < 0 { return t.s; }
        let s = es.strs[raw];
        return atom_units(es, es.units[s.start..s.start + s.len]);
    }
    var lo = t.lo; var hi = t.hi;
    while lo < hi && is_css_space(es.units[lo] as i64) { lo += 1; }
    while hi > lo && is_css_space(es.units[hi - 1] as i64) { hi -= 1; }
    return atom_units(es, es.units[lo..hi]);
}
fn cnt_has_int(es: Es&, i: i64) -> bool {
    if i >= es.vt.len { return false; }
    let t = es.vt[i];
    return t.t == VT_NUM || (t.t == VT_FUNC && css_is_math(es, t.s));
}
fn cnt_int(es: Es&, i: i64, other: i64) -> i64 {
    if !cnt_has_int(es, i) { return other; }
    return cnt_seed(es, es.vt[i]);
}
fn cnt_seed(es: Es&, t: VTok) -> i64 {
    return floor(css_calc_tok(es, t, 16.0, 0.0) + 0.5) as! i64;
}
fn cnt_is_item(es: const Es&, st: i64) -> bool { return list_display(s_kw(es, st, X_DISPLAY)); }
// An element, or what comes before or after one, is come to.
fn cnt_enter(es: Es&, n: i64, st: i64, pseudo: bool, can_item: bool = true) {
    let item = can_item && cnt_is_item(es, st);
    let li = cnt_list_item(es);
    let mark = es.cnt_mark;
    var v = sv(es, st, X_COUNTER_RESET);
    if v.k == CV_KW && v.s != W_NONE {
        if v.s == li && !pseudo && cnt_nested_list(es, n) { es.cnt_mark = es.cnts.len; }
        cnt_new(es, v.s, 0, false);
        es.cnt_mark = mark;
    }
    if v.k == CV_STR {
        let s = es.strs[v.s];
        let m = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        for i in m..es.vt.len {
            let t = es.vt[i];
            if t.t != VT_IDENT && t.t != VT_FUNC { continue; }
            if t.t == VT_FUNC && css_is_math(es, t.s) { continue; }
            let name = cnt_name(es, t);
            let rev = t.t == VT_FUNC;
            // An explicit calculation seeds the counter just like a literal.
            // Only an omitted seed triggers the reverse tally.
            var k: i64 = 0;
            if cnt_has_int(es, i + 1) {
                k = cnt_seed(es, es.vt[i + 1]);
            } else if rev && !pseudo {
                k = cnt_total(es, n, name);
            }
            if name == li && !pseudo && cnt_nested_list(es, n) { es.cnt_mark = es.cnts.len; }
            cnt_new(es, name, k, rev);
            es.cnt_mark = mark;
        }
        es.vt.resize(m);
    }
    v = sv(es, st, X_COUNTER_INCREMENT);
    var counted = false;
    if v.k == CV_KW && v.s != W_NONE { cnt_add(es, v.s, 1); counted = v.s == li; }
    if v.k == CV_STR {
        let s = es.strs[v.s];
        let m = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        for i in m..es.vt.len {
            let t = es.vt[i];
            if t.t != VT_IDENT { continue; }
            let name = cnt_name(es, t);
            if name == li { counted = true; }
            cnt_add(es, name, cnt_int(es, i + 1, 1));
        }
        es.vt.resize(m);
    }
    if item && !counted {
        let at = cnt_find(es, li, es.cnt_wall);
        if at >= 0 && es.cnts[at].rev { cnt_add(es, li, -1); } else { cnt_add(es, li, 1); }
    }
    v = sv(es, st, X_COUNTER_SET);
    if v.k == CV_KW && v.s != W_NONE { cnt_put(es, v.s, 0); }
    if v.k == CV_STR {
        let s = es.strs[v.s];
        let m = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        for i in m..es.vt.len {
            let t = es.vt[i];
            if t.t != VT_IDENT { continue; }
            let name = cnt_name(es, t);
            cnt_put(es, name, cnt_int(es, i + 1, 0));
        }
        es.vt.resize(m);
    }
}
// Ignore an increment outside the supported signed counter range.
fn cnt_increment_value(current: i64, step: i64) -> i64 {
    let sum = current + step;
    return if sum >= -2147483648 && sum <= 2147483647 { sum } else { current };
}
fn cnt_add(es: Es&, name: i64, k: i64) {
    let i = cnt_find(es, name, es.cnt_wall);
    if i >= 0 {
        es.cnts[i].n = cnt_increment_value(es.cnts[i].n, k);
        return;
    }
    es.cnts.push(Counter { name: name, n: k, rev: false });
}
fn cnt_put(es: Es&, name: i64, k: i64) {
    let i = cnt_find(es, name, es.cnt_wall);
    if i >= 0 { es.cnts[i].n = k; return; }
    es.cnts.push(Counter { name: name, n: k, rev: false });
}
// A list nested directly in another list owns its items, even without
// a wrapping li. Its reset does not take over the following outer items.
fn cnt_nested_list(es: const Es&, n: i64) -> bool {
    let p = es.nodes[n].parent;
    return p >= 0 && es.nodes[n].ns == 0 && es.nodes[p].ns == 0 &&
        (es.nodes[n].name == A_OL || es.nodes[n].name == A_UL) &&
        (es.nodes[p].name == A_OL || es.nodes[p].name == A_UL);
}
// Where a counter counting down to 0 starts, when element n makes it.
fn cnt_total(es: Es&, n: i64, name: i64) -> i64 {
    es.cnt_sum = 0;
    es.cnt_last = 0;
    es.cnt_done = false;
    cnt_tally(es, es.nodes[n].style, name, true, cnt_is_item(es, es.nodes[n].style));
    cnt_scan_in(es, n, name);
    if name == cnt_list_item(es) && cnt_nested_list(es, n) { return es.cnt_sum + es.cnt_last; }
    var c = es.nodes[n].next;
    while c >= 0 && !es.cnt_done {
        if cnt_scan(es, c, name) { break; }
        c = es.nodes[c].next;
    }
    return es.cnt_sum + es.cnt_last;
}
// Counts one element. Does it start the counter over?
fn cnt_tally(es: Es&, st: i64, name: i64, own: bool, item: bool) -> bool {
    if st < 0 || es.cnt_done { return false; }
    if !own { let r, _k = cnt_said(es, st, X_COUNTER_RESET, name, 0); if r { return true; } }
    var inc, k = cnt_said(es, st, X_COUNTER_INCREMENT, name, 1);
    if !inc && item && name == cnt_list_item(es) { inc = true; k = -1; }
    let put, at = cnt_said(es, st, X_COUNTER_SET, name, 0);
    if !inc && !put { return false; }
    if !inc { k = 0; }
    if k != 0 { es.cnt_last = -k; }
    if put { es.cnt_sum += at; es.cnt_done = true; return false; }
    es.cnt_sum -= k;
    return false;
}
// Counts an element and what's in it. Does it start the counter over?
recursive fn cnt_scan(es: Es&, n: i64, name: i64) -> bool {
    if es.nodes[n].kind != NK_ELEMENT || es.cnt_done { return false; }
    let st = es.nodes[n].style;
    if st < 0 { return false; }
    let d = s_kw(es, st, X_DISPLAY);
    if d == W_NONE { return false; }
    if d == W_CONTENTS { cnt_scan_in(es, n, name); return false; }
    if cnt_tally(es, st, name, false, cnt_is_item(es, st)) { return true; }
    if contained(es, st) & HOLD_STYLE != 0 { return false; }
    cnt_scan_in(es, n, name);
    return false;
}
fn cnt_pseudo_has_box(es: const Es&, st: i64) -> bool {
    if st < 0 { return false; }
    let d = s_kw(es, st, X_DISPLAY);
    // These are also the cases where build_pseudo skips cnt_enter.
    return d != W_NONE && d != W_CONTENTS;
}
recursive fn cnt_scan_in(es: Es&, n: i64, name: i64) {
    let st = es.nodes[n].style;
    if st < 0 { return; }
    let bef = st_before(es, st);
    if cnt_pseudo_has_box(es, bef) { if cnt_tally(es, bef, name, false, false) { return; } }
    var root = n;
    let sh = nd_shadow(es, n);
    if sh >= 0 { root = sh; }
    var c: i64 = es.nodes[root].first;
    while c >= 0 && !es.cnt_done {
        if cnt_scan(es, c, name) && !(name == cnt_list_item(es) && cnt_nested_list(es, c)) { return; }
        c = es.nodes[c].next;
    }
    let aft = st_after(es, st);
    if cnt_pseudo_has_box(es, aft) { cnt_tally(es, aft, name, false, false); }
}

// The text of a counter function's tokens.
fn cnt_text(es: Es&, t: VTok, n: i64, st: i64) -> i64 {
    es.keep_taint += 1;
    cnt_where(es, n, st);
    let many = str_eq_ascii(es, t.s, "counters");
    let m = es.vt.len;
    css_tokens(es, t.lo, t.hi);
    var name: i64 = -1;
    var sep: i64 = -1;
    var style: i64 = -1;
    var part: i64 = 0;
    for i in m..es.vt.len {
        let q = es.vt[i];
        if q.t == VT_CHAR && q.s == ',' { part += 1; continue; }
        if part == 0 && q.t == VT_IDENT { name = cnt_name(es, q); }
        else if part == 1 && many { if q.t == VT_STR { sep = q.s; } }
        else if q.t == VT_IDENT { style = cnt_style_name(es, q); }
        else if q.t == VT_FUNC { style = func_text(es, q); }
    }
    es.vt.resize(m);
    es.cnt_buf.clear();
    if name < 0 { return cnt_done_text(es); }
    let at = cnt_find(es, name, 0);
    if at < 0 { cnt_write(es, 0, style); return cnt_done_text(es); }
    if !many { let k = es.cnts[at].n; cnt_write(es, k, style); return cnt_done_text(es); }
    var any = false;
    for i in at + 1 {
        if es.cnts[i].name != name { continue; }
        if any && sep >= 0 { let q = es.strs[sep]; for j in q.len { es.cnt_buf.push(es.units[q.start + j]); } }
        any = true;
        let k = es.cnts[i].n;
        cnt_write(es, k, style);
    }
    return cnt_done_text(es);
}
fn cnt_done_text(es: Es&) -> i64 {
    let u0 = es.units.len;
    for c in es.cnt_buf { es.units.push(c); }
    return str_from_tail(es, u0);
}
// Counter styles are looked for from the tree node n is in.
fn cnt_where(es: Es&, n: i64, st: i64) {
    es.cnt_st = st;
    es.cnt_root = if n >= 0 && es.cstyles.count > 0 { node_root(es, n) } else { es.doc };
}
// A function's text, name and all.
fn func_text(es: Es&, t: VTok) -> i64 {
    let u0 = es.units.len;
    let nm = es.strs[t.s];
    for i in nm.len { es.units.push(es.units[nm.start + i]); }
    es.units.push('(');
    for i in t.lo..t.hi { es.units.push(es.units[i]); }
    es.units.push(')');
    return str_from_tail(es, u0);
}
// A list item's mark as text, -1 for none. es.mark_kind: 1 a disc, 2 a circle,
// 3 a square, 0 the text.
fn cnt_marker(es: Es&, st: i64, n: i64) -> i64 {
    es.mark_kind = 0;
    let v = sv(es, st, X_LIST_STYLE_TYPE);
    if v.k == CV_KW && v.s == W_NONE { return -1; }
    if v.k == CV_STR {
        let s = es.strs[v.s];
        let m = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        if es.vt.len == m { return -1; }
        let t = es.vt[m];
        es.vt.resize(m);
        if t.t == VT_STR { return t.s; }
    }
    if v.k != CV_KW && v.k != CV_STR { return -1; }
    cnt_where(es, n, st);
    let at_style = cs_of(es, v.s);
    if v.k == CV_KW && es.cst[at_style].builtin {
        if v.s == W_DISC { es.mark_kind = 1; }
        if v.s == W_CIRCLE { es.mark_kind = 2; }
        if v.s == W_SQUARE { es.mark_kind = 3; }
        if str_eq_ascii(es, v.s, "disclosure-closed") { es.mark_kind = 4; }
        if str_eq_ascii(es, v.s, "disclosure-open") { es.mark_kind = 5; }
    }
    let li = cnt_list_item(es);
    let at = cnt_find(es, li, 0);
    var k: i64 = 0;
    if at >= 0 { k = es.cnts[at].n; }
    es.cnt_buf.clear();
    cs_put(es, es.cst[at_style].prefix);
    cs_number(es, k, at_style);
    cs_put(es, es.cst[at_style].suffix);
    return cnt_done_text(es);
}
