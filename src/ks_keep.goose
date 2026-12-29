// Keeps the boxes of what is as it was from one layout to the next.
//
// A layout leaves a note of each node: its style, its text and how often its
// children changed. The next one compares. Boxes are made again for a node that
// differs and for all that it is in. Any other element's box goes back in its
// place with everything in it, and laying it out ends at once if it is asked for
// what it was asked before (es.lay_memos). All boxes are still placed.
//
// Whatever the notes can't tell makes the next layout start afresh: a version of
// the document that nothing accounts for (keep_note), and everything keep_fits
// names, which reads or writes beyond the box that is laid out.
import ks_layout;
import ks_container;
import ks_css;
import ks_counter;

const KEEP_NEVER: u8 = 1;  // LBox.keep: something in it goes by what is around it
const KEEP_MAY: u8 = 2;
const KEEP_MOST: i64 = 200000; // boxes, or twice as many results
const LAY_NEW: BoxLay = BoxLay {};
const DIRT_OWN: u8 = 1;    // its own box is made again
const DIRT_DEEP: u8 = 2;   // and those of all that is in it

// Node n accounts for the newest version of the document. With `deep`, in a way
// that shows neither in its style, nor its text, nor its children.
fn keep_note(es: Es&, n: i64, deep: bool = false) {
    if es.kept_ver != es.dom_ver - 1 { return; }
    es.kept_ver = es.dom_ver;
    if es.keep_notes.len > 4096 { es.kept_ver = -2; return; }
    es.keep_notes.push(KeepNote { node: n, deep: deep });
}
// Nothing on the page goes by more than its own box, for now.
fn keep_fits(es: const Es&) -> bool {
    return !es.quirks && !es.doc_quirks && !es.print && !es.paginating && !es.has_math && !lay_has_ruby && !es.has_emphasis &&
        !es.any_letter && pe_line < 0 && es.tops.len == 0 && es.vts.len == 0 && es.vt_caps.count == 0 && !es.cvd_on &&
        !es.svg_has_foreign && !es.has_intrinsic_sizes && es.remembered_sizes.len == 0 && !es.any_parts && !es.cq_used &&
        !es.has_anchor_names && es.shape_pics.len == 0 && es.subs.len == 0 && es.anchors.len == 0 && es.anchor_uses.len == 0 && es.try_pending.len == 0 &&
        !es.has_fit && !es.has_text_trim && !es.has_initial && es.col_runs.len == 0 && !es.framed_sizes &&
        !es.realms[es.shown].frame_hidden && !es.realms[es.shown].layout_off;
}
fn keep_side(es: const Es&) -> i64 {
    return es.tcells.len + es.trows.len + es.tcols.len + es.tedge.len + es.tlines.len + es.tc.len + es.gsz.len + es.ginfo.len * 4 +
        es.gabs.len + es.gap_edges.len + es.gap_cells.len + es.overflow_cuts.len + es.b_edges.len + es.b_ext.len;
}
// What was kept has been replaced often enough to be thrown away with the rest.
fn keep_worn(es: const Es&) -> bool {
    return es.lay_gen >= 250 || es.boxes.len > es.kept_boxes * 2 + 256 || es.lay_memos.len + es.wide_memos.len > es.kept_memos * 2 + 1024 || es.lay_memos.len + es.wide_memos.len > KEEP_MOST * 2 ||
        es.frags.len > es.flow_frags * 2 + 256 || es.ltext.len > es.flow_text * 2 + 4096 || keep_side(es) > es.kept_side * 2 + 4096;
}
// Can this layout keep anything? Then it knows what has changed.
fn keep_begin(es: Es&) -> bool {
    let can = es.kept_ok && es.kept_ver == es.dom_ver && es.layout_ver >= 0 && es.kept_doc == es.doc && es.kept_shown == es.shown &&
        es.kept_vw == es.vw && es.kept_vh == es.vh && es.root_box >= 0 && keep_fits(es) && !keep_worn(es);
    es.keeping = false;
    es.kept_ok = false;
    if !can { es.keep_notes.clear(); return false; }
    for i in es.keep_dirty { es.kept[i].dirt = 0; }
    es.keep_dirty.clear();
    let had = es.kept.len;
    es.kept.resize(es.nodes.len, KeptNode {});
    for n in es.nodes.len {
        let d = es.nodes[n];
        let k = es.kept[n];
        if d.style == k.style && d.data == k.data && d.child_ver == k.kids && n < had { continue; }
        es.kept[n].style = d.style; es.kept[n].data = d.data; es.kept[n].kids = d.child_ver;
        if n >= had || d.kind == 0 { continue; }
        keep_mark(es, n, if d.style == k.style { DIRT_OWN } else { style_reach(es, k.style, d.style) });
    }
    for k in es.keep_notes { if k.node < es.nodes.len { keep_mark(es, k.node, if k.deep { DIRT_DEEP } else { DIRT_OWN }); } }
    es.keep_notes.clear();
    es.keeping = true;
    es.lay_gen += 1;
    es.keep_deep = 0;
    es.keep_from = es.boxes.len;
    es.keep_tops.clear();
    es.lay_pass0 = es.lay_memos.len;
    es.wide_pass0 = es.wide_memos.len;
    return true;
}
// What of n is made of more than its children, so that they can't stay either.
fn keep_whole(es: const Es&, n: i64) -> bool {
    let d = es.nodes[n];
    return nd_shadow(es, n) >= 0 || d.ns < 0 || d.ns == 0 && (d.name == A_DETAILS || d.name == A_SELECT || d.name == A_OPTGROUP || d.name == A_SLOT);
}
fn keep_mark(es: Es&, n0: i64, how: u8) {
    var n = n0;
    var dirt = how;
    while n >= 0 {
        if n >= es.kept.len { return; }
        if keep_whole(es, n) { dirt = DIRT_DEEP; }
        let was = es.kept[n].dirt;
        if was >= dirt { return; }
        es.kept[n].dirt = dirt;
        // What it is in has been told.
        if was != 0 { return; }
        es.keep_dirty.push(n as i32);
        let up: i64 = es.nodes[n].parent;
        n = if up >= 0 { up } else { nd_host(es, n) };
        dirt = DIRT_OWN;
    }
}
// How far a new style reaches: sizes, margins and padding, and what is only
// painted, make no difference to the boxes of children that kept their own.
fn style_reach(es: const Es&, old: i64, now: i64) -> u8 {
    if old < 0 || now < 0 || old >= es.styles.len { return DIRT_DEEP; }
    let a = es.styles[old];
    let b = es.styles[now];
    if a.extra >= 0 || b.extra >= 0 || a.parts || b.parts || a.cols || b.cols || a.broken || b.broken || a.deep != b.deep ||
        a.fabs != b.fabs || a.was_inline != b.was_inline { return DIRT_DEEP; }
    var left: i64 = a.vars;
    var right: i64 = b.vars;
    while left != right {
        if left < 0 || right < 0 { return DIRT_DEEP; }
        let x = es.cvars[left];
        let y = es.cvars[right];
        if x.name != y.name || x.how != y.how || x.lev != y.lev { return DIRT_DEEP; }
        if x.val != y.val && (x.val < 0 || y.val < 0 || !str_eq(es, x.val, y.val)) { return DIRT_DEEP; }
        left = x.next;
        right = y.next;
    }
    if a.values == b.values { return DIRT_OWN; }
    for p in NX {
        if p >= X_MARGIN_TOP && p <= X_MAX_HEIGHT || is_paint_only_prop(p) { continue; }
        let x = es.cvals[a.values + p];
        let y = es.cvals[b.values + p];
        if x.k != y.k || x.a != y.a || x.b != y.b || x.s != y.s { return DIRT_DEEP; }
    }
    return DIRT_OWN;
}
// The box for node n in pb: the one it had, if there is one, made anew.
fn box_own(es: Es&, pb: i64, n: i64, st: i64, kind: i64) -> i64 {
    let b: i64 = es.nodes[n].box;
    if !es.keeping || b <= pb || b >= es.keep_from || es.boxes[b].node != n || es.boxes[b].anon || es.boxes[b].made == es.lay_gen {
        return box_new(es, pb, n, st, kind);
    }
    es.boxes[b] = blank_box;
    keep_forget(es, b);
    box_fill(es, b, pb, n, st, kind);
    return b;
}
// Nothing is known of box b.
fn keep_forget(es: Es&, b: i64) {
    if b < es.lay_last.len { es.lay_last[b] = -1; es.lay_debt[b] = -1; }
    if b < es.lay_in.len { es.lay_in[b] = -1; }
    if b < es.wide_last.len { es.wide_last[b] = -1; }
}
// What it is laid out for doesn't hold in this layout, and the boxes in it can ask.
fn keep_reset(es: Es&, b: i64) {
    es.boxes[b].known = 0;
    es.boxes[b].cut = false;
    bx_set_imin(es, b, -1.0); bx_set_imax(es, b, -1.0); bx_set_imh(es, b, -1.0);
    if es.boxes[b].lay >= 0 { bx_set_lw(es, b, LAY_NEW.lw); bx_set_lh(es, b, LAY_NEW.lh); bx_set_lc(es, b, LAY_NEW.lc); }
}
fn keep_open(es: Es&, b: i64) {
    if es.boxes[b].open == es.lay_gen { return; }
    es.boxes[b].open = es.lay_gen;
    var c: i64 = es.boxes[b].first;
    while c >= 0 { keep_reset(es, c); c = es.boxes[c].next; }
}
// Put the box that element n still has back in pb, if nothing changed in it.
fn keep_box(es: Es&, n: i64, pb: i64) -> bool {
    if !es.keeping || es.keep_deep > 0 || n >= es.kept.len || es.kept[n].dirt != 0 { return false; }
    let b: i64 = es.nodes[n].box;
    if pb < 0 || b <= pb || b >= es.keep_from { return false; }
    let x = es.boxes[b];
    if x.node != n || x.keep != KEEP_MAY || x.anon || x.made == es.lay_gen || x.st != es.nodes[n].style { return false; }
    es.boxes[b].parent = pb as i32;
    if list_display(s_kw(es, x.st, X_DISPLAY)) && !control_container(es, b) {
        if s_kw(es, x.st, X_LIST_STYLE_POSITION) == W_INSIDE { return false; }
        list_marker(es, n, b, x.st, 0);
    }
    box_append(es, pb, b);
    keep_reset(es, b);
    es.keep_tops.push(b as i32);
    return true;
}
// Element n has been given its boxes. Tells whether they can stay another time,
// if the counts of what goes by its surroundings are still what they were.
fn keep_tell(es: Es&, n: i64, taint: i64, items: i64) {
    let st: i64 = es.nodes[n].style;
    if es.styles[st].cols { es.keep_cols = true; }
    if (layout_flags(es, st) & LF_ZERO_EDGES) == 0 {
        for p in X_MARGIN_TOP..X_PADDING_LEFT + 1 { if s_pct(es, st, p) { es.keep_taint += 1; break; } }
    }
    // A legend makes the border thicker only once it is laid out.
    if writing_axis(s_kw(es, st, X_WRITING_MODE)) != 0 || is_el(es, n, A_FIELDSET) { es.keep_taint += 1; }
    let counts = (layout_flags(es, st) & LF_NO_COUNTERS) == 0;
    // The items in a list count from its start.
    if counts && resets_items(es, st) { es.keep_items = items; }
    let b: i64 = es.nodes[n].box;
    if b >= 0 && es.boxes[b].node == n && es.boxes[b].made == es.lay_gen {
        let kind = es.boxes[b].kind;
        let plain = (kind == BX_BLOCK || kind == BX_FLEX || kind == BX_GRID || kind == BX_TABLE || kind == BX_REPL) && !es.boxes[b].anon;
        es.boxes[b].keep = if plain && es.keep_taint == taint && es.keep_items == items && bx_part(es, b) < 0 && table_part(es, b) == 0 &&
            !is_el(es, n, A_LEGEND) && !is_el(es, n, A_OPTION) && !is_part(es, n) { KEEP_MAY } else { KEEP_NEVER };
    }
}
// Does this style start the numbers of a list, and nothing else?
fn resets_items(es: Es&, st: i64) -> bool { let v = sv(es, st, X_COUNTER_RESET); return v.k == CV_KW && v.s == cnt_list_item(es); }
// What n itself counts makes a difference to what it is in, and to what follows.
fn keep_told(es: Es&, n: i64) {
    let st: i64 = es.nodes[n].style;
    if (layout_flags(es, st) & LF_NO_COUNTERS) != 0 { return; }
    if cnt_is_item(es, st) { es.keep_items += 1; }
    let r = sv(es, st, X_COUNTER_RESET);
    let i = sv(es, st, X_COUNTER_INCREMENT);
    let s = sv(es, st, X_COUNTER_SET);
    if !resets_items(es, st) && !(r.k == CV_KW && r.s == W_NONE) || !(i.k == CV_KW && i.s == W_NONE) || !(s.k == CV_KW && s.s == W_NONE) { es.keep_taint += 1; }
}
// Items that come after a list, but not in it, go on from its last number.
fn keep_count(es: Es&, n: i64, scope: i64, same: bool) {
    let at = if resets_items(es, es.nodes[n].style) { cnt_find(es, cnt_list_item(es), scope) } else { -1 };
    if at < 0 { return; }
    if same { es.cnts[at].n = es.keep_counts[n]; return; }
    if n >= es.keep_counts.len { es.keep_counts.resize(es.nodes.len, 0); }
    es.keep_counts[n] = es.cnts[at].n as! i32;
}
// The tree is made. Boxes that are no longer in it are dead. False if there is
// something on the page now that takes a fresh start.
fn keep_sweep(es: Es&) -> bool {
    es.keep_live.clear();
    es.keep_live.resize(es.boxes.len, false);
    keep_reach(es, es.root_box);
    for b in es.keep_from {
        if es.keep_live[b] { continue; }
        // Text that makes no line has a box beside the tree.
        let p: i64 = es.boxes[b].parent;
        if p >= 0 && es.keep_live[p] && es.boxes[p].made == es.boxes[b].made && es.boxes[b].first < 0 && es.boxes[b].kind == BX_TEXT { continue; }
        let n: i64 = es.boxes[b].node;
        if n >= 0 && es.nodes[n].box == b { es.nodes[n].box = -1; }
        es.boxes[b] = blank_box;
        es.boxes[b].kind = BX_TEXT as u8;
        es.boxes[b].anon = true;
        es.boxes[b].inl = true;
        es.boxes[b].st = es.boxes[es.root_box].st;
        keep_forget(es, b);
    }
    return keep_fits(es) && !es.keep_cols;
}
// Was a box that stayed not laid out, being below the last line of a line clamp?
// What is known of it goes by how it was measured, and not this time. What is
// positioned is laid out as it is placed.
fn keep_left_out(es: const Es&, placed: bool) -> bool {
    for b in es.keep_tops { if es.boxes[b].laid != es.lay_gen && (es.boxes[b].out >= 3) == placed { return true; } }
    return false;
}
// The boxes that stayed can't after all, and may well not the next few times.
fn keep_not(es: Es&) {
    es.keeping = false;
    es.keep_rest = 16;
    es.layout_ver = -1;
}
recursive fn keep_reach(es: Es&, b: i64) {
    es.keep_live[b] = true;
    var c: i64 = es.boxes[b].first;
    while c >= 0 { keep_reach(es, c); c = es.boxes[c].next; }
}
// The boxes in the order of the page, which is not that of their numbers once
// some of them have been kept.
fn boxes_in_order(es: const Es&) -> i64[>..] {
    var order: i64[>..] = [];
    if es.lay_gen <= 1 || es.root_box < 0 { for b in es.boxes.len { order.push(b); } return order; }
    var b: i64 = es.root_box;
    while b >= 0 {
        order.push(b);
        if es.boxes[b].first >= 0 { b = es.boxes[b].first; continue; }
        while b >= 0 && es.boxes[b].next < 0 { b = es.boxes[b].parent; }
        if b >= 0 { b = es.boxes[b].next; }
    }
    return order;
}
// Which of two boxes comes first?
fn box_before(es: const Es&, a: i64, b: i64) -> bool {
    if es.lay_gen <= 1 { return a < b; }
    for x in boxes_in_order(es) { if x == a { return a != b; } if x == b { return false; } }
    return false;
}
// The boxes are laid out and placed. Can the next layout keep them?
fn keep_end(es: Es&) {
    es.keep_notes.clear();
    es.kept_doc = es.doc;
    es.kept_shown = es.shown;
    es.kept_vw = es.vw;
    es.kept_vh = es.vh;
    es.kept_ok = es.storing && keep_fits(es) && !es.keep_cols;
    if !es.kept_ok { es.keeping = false; return; }
    if !es.keeping {
        es.kept.clear();
        for n in es.nodes.len { let d = es.nodes[n]; es.kept.push(KeptNode { style: d.style, data: d.data, kids: d.child_ver }); }
        es.keep_dirty.clear();
        es.kept_boxes = es.boxes.len;
        es.kept_memos = es.lay_memos.len + es.wide_memos.len;
        es.kept_side = keep_side(es);
    }
    es.keeping = false;
    es.kept_ver = es.dom_ver;
}
// Is what this layout finds out worth storing? While a window is resized it
// would only be thrown away.
fn keep_worth(es: const Es&) -> bool {
    let resized = es.kept_doc == es.doc && es.kept_shown == es.shown && (es.kept_vw != es.vw || es.kept_vh != es.vh);
    return !resized && es.keep_rest == 0 && es.boxes.len < KEEP_MOST && keep_fits(es) && !es.keep_cols;
}
// Does the layout of b come to what it did before, for the same size asked?
// A block that isn't alone also goes by the floats beside it.
fn lay_stored(es: Es&, b: i64, bfc: bool) -> bool {
    if !es.storing || es.flow_reuse || es.col_deep > 0 || es.axis_box >= 0 || es.fill_box == b || es.pad_shim_box >= 0 { return false; }
    let x = es.boxes[b];
    if x.anon || x.kind != BX_BLOCK && x.kind != BX_FLEX && x.kind != BX_GRID && x.kind != BX_TABLE { return false; }
    if !bfc && (es.floats.len != es.fl_mark || es.clamp.root >= 0) || is_cell(es, b) || is_caption(es, b) { return false; }
    while es.lay_last.len <= b { es.lay_last.push(-1); es.lay_debt.push(-1); }
    return true;
}
// Is nothing else than its container's height said of b that its widths go by?
fn width_plain(es: const Es&, b: i64) -> bool { return es.clamp.root < 0 && es.axis_box < 0 && es.own_table != b && es.grid_of != b; }
// The widths intrinsic() found for b in earlier layouts.
fn width_known(es: Es&, b: i64) -> bool {
    var at: i64 = if b < es.wide_last.len && width_plain(es, b) { es.wide_last[b] } else { -1 };
    while at >= 0 {
        let m = es.wide_memos[at];
        if at < es.wide_pass0 && m.ih == es.ih {
            bx_set_imh(es, b, m.ih); bx_set_imin(es, b, m.lo); bx_set_imax(es, b, m.hi);
            return true;
        }
        at = m.prev;
    }
    return false;
}
fn width_keep(es: Es&, b: i64, ih: f64, lo: f64, hi: f64) {
    if !width_plain(es, b) { return; }
    while es.wide_last.len <= b { es.wide_last.push(-1); }
    var at: i64 = es.wide_last[b];
    while at >= 0 {
        if es.wide_memos[at].ih == ih { return; }
        at = es.wide_memos[at].prev;
    }
    es.wide_memos.push(WidthMemo { prev: es.wide_last[b], ih: ih, lo: lo, hi: hi });
    es.wide_last[b] = (es.wide_memos.len - 1) as i32;
}
