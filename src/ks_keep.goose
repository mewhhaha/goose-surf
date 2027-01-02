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
const KEEP_VALUES: i64 = 2000000; // of styles, 32 bytes each
const BOX_DEAD: u8 = 255;  // LBox.open: this box is in no tree any more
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
// Node n is new. It may have the place of one that is gone.
fn keep_listed(es: Es&, n: i64) {
    if es.kept_full { return; }
    // Places that are new to the notes aren't compared.
    if n < es.kept.len {
        // No node is like this note.
        es.kept[n].style = -1;
        es.kept[n].kids = -1;
        // Twice, it would be compared with what it is itself.
        if es.kept[n].listed { return; }
        es.kept[n].listed = true;
    }
    if es.kept_list.len > es.nodes.len * 2 + 1024 { es.kept_full = true; es.kept_list.clear(); return; }
    es.kept_list.push(n as i32);
}
// The node after n in what is below top, or -1. The collector can free what is in a node before the node itself,
// so only what names its parent counts: the place of a child may be another node's by now.
fn keep_after(es: const Es&, n: i64, top: i64, below: bool) -> i64 {
    let first: i64 = es.nodes[n].first;
    if below && first >= 0 && es.nodes[first].parent == n { return first; }
    var at = n;
    while at != top {
        let next: i64 = es.nodes[at].next;
        let up: i64 = es.nodes[at].parent;
        if next >= 0 && es.nodes[next].parent == up { return next; }
        at = up;
    }
    return -1;
}
// Node n is put into another. What was beside the page isn't listed, nor what is in it, but for what was put there since.
fn keep_joined(es: Es&, n: i64) {
    if es.kept_full || n >= es.kept.len || es.kept[n].listed { return; }
    var at = n;
    while at >= 0 {
        let new = at < es.kept.len && !es.kept[at].listed;
        if new { keep_listed(es, at); }
        at = keep_after(es, at, n, new);
    }
}
// The newest version of the document is no different, but for styles.
fn keep_known(es: Es&) { if es.kept_ver == es.dom_ver - 1 { es.kept_ver = es.dom_ver; } }
// Nothing on the page goes by more than its own box, for now.
fn keep_fits(es: const Es&) -> bool {
    return !es.print && !es.paginating && !es.has_emphasis &&
        !(es.any_letter && es.restyled) && pe_line < 0 && es.vts.len == 0 && es.vt_caps.count == 0 && !es.cvd_on &&
        !es.svg_has_foreign && !es.any_parts &&
        !es.anchor_asked && es.shape_pics.len == 0 && es.subs.len == 0 && es.anchor_uses.len == 0 && es.try_pending.len == 0 &&
        !es.has_fit && !es.has_text_trim && !es.has_initial && !es.framed_sizes &&
        !es.realms[es.shown].frame_hidden && !es.realms[es.shown].layout_off;
}
fn keep_side(es: const Es&) -> i64 {
    return es.ruby_lines.len + es.ruby_atoms.len + es.cells_kept.len + es.cols_kept.len + es.tcells.len + es.trows.len + es.tcols.len + es.tedge.len + es.tlines.len + es.tc.len + es.gsz.len + es.ginfo.len * 4 +
        es.gabs.len + es.gap_edges.len + es.gap_cells.len + es.overflow_cuts.len + es.b_edges.len + es.b_ext.len;
}
// What was kept has been replaced often enough to be thrown away with the rest.
fn keep_worn(es: const Es&) -> bool {
    return es.lay_gen >= 250 || es.boxes.len > es.kept_boxes * 2 + 256 || es.lay_memos.len + es.wide_memos.len > es.kept_memos * 2 + 1024 || es.lay_memos.len + es.wide_memos.len > KEEP_MOST * 2 ||
        es.frags.len > es.flow_frags * 2 + 256 || es.ltext.len > es.flow_text * 2 + 4096 || keep_side(es) > es.kept_side * 2 + 4096;
}
// Can this layout keep anything? Then it knows what has changed.
fn keep_begin(es: Es&) -> bool {
    let can = es.kept_ok && !es.kept_full && es.kept_ver == es.dom_ver && es.layout_ver >= 0 && es.kept_doc == es.doc && es.kept_shown == es.shown &&
        es.kept_vw == es.vw && es.kept_vh == es.vh && es.root_box >= 0 && keep_fits(es) && !keep_worn(es);
    es.keeping = false;
    es.kept_ok = false;
    if !can || es.restyled && !same_root(es) { es.keep_notes.clear(); old_styles_free(es); return false; }
    for i in es.keep_dirty { es.kept[i].dirt = 0; }
    es.keep_dirty.clear();
    let had = es.kept.len;
    es.kept.resize(es.nodes.len, KeptNode {});
    es.svg_has_foreign = false; es.svg_has_blend = false;
    let restyled = es.restyled;
    var changed: i64 = 0;
    // With so much new, little stays, and the new boxes would only take more memory beside the old ones.
    // But starting over looks at all nodes, also those of earlier pages: not for a small part of them.
    // The answer to a query often changes a part of each of many things alike.
    let most = max(es.kept_boxes / (if es.cq_again { 8 } else { 1 }), es.nodes.len / 16);
    for i in es.kept_list.len {
        let n: i64 = es.kept_list[i];
        if !restyled && n < had && node_plain(es.nodes[n], es.kept[n]) { continue; }
        svg_look(es, n);
        let k = es.kept[n];
        let st = es.nodes[n].style;
        let same = n < had && (if es.restyled { style_same(es, k.style, st) } else { st == k.style });
        if same && es.nodes[n].data == k.data && es.nodes[n].child_ver == k.kids { if st != k.style { es.kept[n].style = st; } continue; }
        es.kept[n].style = st; es.kept[n].data = es.nodes[n].data; es.kept[n].kids = es.nodes[n].child_ver; es.kept[n].listed = true;
        if es.nodes[n].kind != 0 { changed += 1; }
        if changed > most { break; }
        if n >= had || es.nodes[n].kind == 0 { continue; }
        keep_mark(es, n, if same { DIRT_OWN } else { style_reach(es, k.style, st) });
    }
    if changed > most { es.keep_notes.clear(); old_styles_free(es); return false; }
    if es.restyled { boxes_restyle(es); old_styles_free(es); }
    for k in es.keep_notes { if k.node < es.nodes.len { keep_mark(es, k.node, if k.deep { DIRT_DEEP } else { DIRT_OWN }); } }
    es.keep_notes.clear();
    keep_skipped(es, true);
    // What is in the top layer is found on the way through what it is in.
    for t in es.tops { keep_mark(es, t, DIRT_OWN); }
    for n in es.keep_loose { keep_mark(es, n, DIRT_DEEP); }
    es.keeping = true;
    es.lay_gen += 1;
    es.keep_deep = 0;
    es.keep_from = es.boxes.len;
    es.keep_tops.clear();
    es.keep_cut.clear();
    es.lay_pass0 = es.lay_memos.len;
    es.wide_pass0 = es.wide_memos.len;
    return true;
}
// Is this node as it was, and nothing that has to be looked at anyway?
fn node_plain(d: const DNode&, k: const KeptNode&) -> bool { return d.style == k.style && d.data == k.data && d.child_ver == k.kids && d.ns != 1; }
// Nothing stays. Take the notes for the next layout on the way, if it can have use for them.
// This goes over all nodes for every page however small, so it goes over them once.
fn keep_fresh(es: Es&) {
    es.svg_has_foreign = false; es.svg_has_blend = false;
    es.keep_dirty.clear();
    es.kept_list.clear();
    es.kept_full = !keep_worth(es);
    let notes = !es.kept_full;
    if notes { es.kept.resize(es.nodes.len, KeptNode {}); }
    var beside: i64[>..] = [];
    for n in es.nodes.len {
        let kind = es.nodes[n].kind;
        if kind == 0 { if notes { es.kept[n] = KeptNode {}; } continue; }
        es.nodes[n].box = -1;
        svg_look(es, n);
        if !notes { continue; }
        es.kept_list.push(n as i32);
        es.kept[n] = KeptNode { style: es.nodes[n].style, data: es.nodes[n].data, kids: es.nodes[n].child_ver, listed: true };
        if es.nodes[n].parent < 0 && kind != NK_DOCUMENT && es.nodes[n].ns >= 0 && nd_host(es, n) < 0 { beside.push(n); }
    }
    if beside.len == 0 { return; }
    // Scripts can hold much that is not on the page. It takes no looking after until it is put there (keep_joined).
    // Shadow trees and the engine's own nodes are no one's children, and stay.
    for top in beside {
        var at = top;
        while at >= 0 { es.kept[at].listed = false; at = keep_after(es, at, top, true); }
    }
    var to: i64 = 0;
    for i in es.kept_list.len {
        let n = es.kept_list[i];
        if es.kept[n].listed { es.kept_list[to] = n; to += 1; }
    }
    es.kept_list.resize(to, 0);
}
fn svg_look(es: Es&, n: i64) {
    if es.nodes[n].ns != 1 || es.nodes[n].kind != NK_ELEMENT { return; }
    if svg_is(es, n, "foreignObject") { es.svg_has_foreign = true; }
    let st = es.nodes[n].style;
    if st >= 0 && st < es.styles.len && s_kw(es, st, X_MIX_BLEND_MODE) != W_NORMAL { es.svg_has_blend = true; }
}
// What is far off has another size once it is skipped, and again when it is
// near, though neither its style nor what is in it is different. A ::before
// goes by what is known of its element, so that need not be skipped itself.
fn keep_skipped(es: Es&, mark: bool) {
    for i in es.remembered_sizes.len {
        let entry = es.remembered_sizes[i];
        let n = entry.node;
        if entry.doc != es.doc || n >= es.nodes.len || remembered_index(es, n) != i { continue; }
        let laid: i8 = if entry.offscreen && !auto_relevant(es, i) { 1 } else { 0 };
        if mark {
            if laid != entry.laid || laid == 1 && (entry.inline_size != entry.laid_inline || entry.block_size != entry.laid_block) { keep_mark(es, n, DIRT_OWN); }
        } else {
            es.remembered_sizes[i].laid = laid;
            es.remembered_sizes[i].laid_inline = entry.inline_size;
            es.remembered_sizes[i].laid_block = entry.block_size;
        }
    }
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
fn style_reach(es: Es&, old: i64, now: i64) -> u8 {
    if old < 0 || now < 0 || old >= (if es.restyled { es.old_styles.len } else { es.styles.len }) { return DIRT_DEEP; }
    let a = if es.restyled { es.old_styles[old] } else { es.styles[old] };
    let b = es.styles[now];
    if a.extra >= 0 || b.extra >= 0 || a.parts || b.parts || a.cols || b.cols || a.broken || b.broken || a.deep != b.deep ||
        a.fabs != b.fabs || a.was_inline != b.was_inline { return DIRT_DEEP; }
    if !vars_same(es, a.vars, b.vars) { return DIRT_DEEP; }
    if a.values == b.values && !es.restyled { return DIRT_OWN; }
    for p in NX {
        if p >= X_MARGIN_TOP && p <= X_MAX_HEIGHT || is_paint_only_prop(p) { continue; }
        let x = if es.restyled { es.old_cvals[a.values + p] } else { es.cvals[a.values + p] };
        if !cv_same(es, x, es.cvals[b.values + p]) { return DIRT_DEEP; }
    }
    return DIRT_OWN;
}
fn vars_same(es: Es&, old: i64, now: i64) -> bool {
    if es.restyled && old >= 0 && now >= 0 && es.vars_to[old] == now { return true; }
    var left = old;
    var right = now;
    while es.restyled && (left >= 0 || right >= 0) || left != right {
        if left < 0 || right < 0 { return false; }
        let x = if es.restyled { es.old_cvars[left] } else { es.cvars[left] };
        let y = es.cvars[right];
        if x.name != y.name || x.how != y.how || x.lev != y.lev || x.taint != y.taint || x.unit_deps != y.unit_deps ||
            x.image_taint != y.image_taint || x.scope != y.scope || !text_same(es, x.val, y.val) || !text_same(es, x.base, y.base) { return false; }
        left = x.next;
        right = y.next;
        if es.restyled && left >= 0 && right >= 0 && es.vars_to[left] == right { break; }
    }
    if es.restyled && old >= 0 { es.vars_to[old] = now as i32; }
    return true;
}
fn text_same(es: const Es&, a: i64, b: i64) -> bool { return a == b || a >= 0 && b >= 0 && str_eq(es, a, b); }

// A full pass over the styles is about to replace them all. Put them aside for
// the next layout, unless those of the last one already are.
fn keep_styles(es: Es&) {
    if !es.kept_ok { old_styles_free(es); return; }
    if es.restyled { return; }
    if es.cvals.len > KEEP_VALUES { es.kept_ok = false; return; }
    es.restyled = true;
    es.old_styles.append(es.styles[..]);
    es.old_ext.append(es.style_ext[..]);
    es.old_cvals.append(es.cvals[..]);
    es.old_cvars.append(es.cvars[..]);
}
fn old_styles_free(es: Es&) {
    if !es.restyled { return; }
    es.restyled = false;
    es.old_styles.clear(); es.old_ext.clear(); es.old_cvals.clear(); es.old_cvars.clear();
}
// Sizes anywhere can be in units of the root's text.
fn same_root(es: Es&) -> bool {
    es.style_to.clear(); es.style_to.resize(es.old_styles.len, -1);
    es.row_to.clear(); es.row_to.resize(es.old_cvals.len / NX, -1);
    es.vars_to.clear(); es.vars_to.resize(es.old_cvars.len, -1);
    if es.kept_root < 0 || es.root_st < 0 { return false; }
    let a: i64 = es.old_styles[es.kept_root].values;
    let b: i64 = es.styles[es.root_st].values;
    for p in NX { if es.css_inh[p] && !is_paint_only_prop(p) && !cv_same(es, es.old_cvals[a + p], es.cvals[b + p]) { return false; } }
    return true;
}
// Does the new style say what the old one did, in every respect?
recursive fn style_same(es: Es&, old: i64, now: i64) -> bool {
    if old < 0 || now < 0 { return old < 0 && now < 0; }
    if es.style_to[old] >= 0 { return es.style_to[old] == now; }
    let a = es.old_styles[old];
    let b = es.styles[now];
    if a.combined != b.combined || a.parts != b.parts || a.cols != b.cols || a.broken != b.broken || a.deep != b.deep || a.fabs != b.fabs ||
        a.was_inline != b.was_inline || a.own_color != b.own_color || a.ruby_flow != b.ruby_flow || a.has_intrinsic != b.has_intrinsic ||
        a.has_own_kept != b.has_own_kept || a.dressed != b.dressed || a.math_depth != b.math_depth || a.math_flags != b.math_flags ||
        !vars_same(es, a.vars, b.vars) { return false; }
    if es.row_to[a.values / NX] != b.values {
        for p in NX {
            let x = es.old_cvals[a.values + p];
            let y = es.cvals[b.values + p];
            if !cv_same(es, x, y) || !text_same(es, x.source, y.source) { return false; }
        }
        es.row_to[a.values / NX] = b.values;
    }
    // The letters' features are those of the style that asked for them.
    if a.feat_owner == old || b.feat_owner == now { if a.feat_owner != old || b.feat_owner != now { return false; } }
    else if !style_same(es, a.feat_owner, b.feat_owner) { return false; }
    if a.extra >= 0 || b.extra >= 0 {
        let x = if a.extra >= 0 { es.old_ext[a.extra] } else { StyleExtra {} };
        let y = if b.extra >= 0 { es.style_ext[b.extra] } else { StyleExtra {} };
        if x.full >= 0 || y.full >= 0 || x.underlying >= 0 || y.underlying >= 0 || x.destination >= 0 || y.destination >= 0 || x.leaving || y.leaving ||
            x.alignment != y.alignment || x.line_source != y.line_source || x.try_priority != y.try_priority || x.zoom != y.zoom { return false; }
        // A pseudo-element with the features of these letters asks for this
        // style again, which is the same as far as it has been looked at. If
        // it turns out not to be, all that is in the element is made again.
        es.style_to[old] = now as i32;
        if !style_same(es, x.before, y.before) || !style_same(es, x.after, y.after) || !style_same(es, x.marker, y.marker) ||
            !style_same(es, x.first_line, y.first_line) || !style_same(es, x.backdrop, y.backdrop) || !style_same(es, x.glyph, y.glyph) ||
            !style_same(es, x.bare_before, y.bare_before) || !style_same(es, x.bare_after, y.bare_after) { es.style_to[old] = -1; return false; }
    }
    es.style_to[old] = now as i32;
    if a.copied { es.styles[now].copied = true; }
    return true;
}
// Give the boxes and fragments that may stay the new places of their styles.
// What has a style that is gone is made again, with all that is in it.
fn boxes_restyle(es: Es&) {
    let none = es.root_st;
    for b in es.boxes.len {
        let st: i64 = es.boxes[b].st;
        var lost = st >= 0 && es.style_to[st] < 0;
        es.boxes[b].st = if st < 0 { -1 } else if lost { none as i32 } else { es.style_to[st] };
        let ext: i64 = es.boxes[b].ext;
        if ext >= 0 && es.b_ext[ext].mst >= 0 {
            let to = es.style_to[es.b_ext[ext].mst];
            if to < 0 { lost = true; }
            es.b_ext[ext].mst = if to < 0 { none as i32 } else { to };
        }
        if lost { keep_lost(es, b); }
    }
    for f in es.frags.len {
        let st: i64 = es.frags[f].st;
        if st < 0 { continue; }
        let to = es.style_to[st];
        es.frags[f].st = if to < 0 { none as i32 } else { to };
        if to < 0 { keep_lost(es, es.frags[f].box); }
    }
}
fn keep_lost(es: Es&, from: i64) {
    var b = from;
    while b >= 0 && (es.boxes[b].node < 0 || es.nodes[es.boxes[b].node].kind != NK_ELEMENT) { b = es.boxes[b].parent; }
    if b < 0 { return; }
    let n: i64 = es.boxes[b].node;
    if n < es.kept.len && es.kept[n].dirt == 0 { keep_mark(es, n, DIRT_DEEP); }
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
// What is in b is cut up while it is laid out, and what is known of the pieces
// is only of one layout. So its element is made again in the next, with all that
// is in it. What is beside it can stay.
fn keep_apart(es: Es&, b: i64) {
    if !es.storing && !es.keeping { return; }
    var at = b;
    while at >= 0 && (es.boxes[at].node < 0 || es.nodes[es.boxes[at].node].kind != NK_ELEMENT) { at = es.boxes[at].parent; }
    if at < 0 { return; }
    let n = es.boxes[at].node;
    if es.keep_loose.len == 0 || es.keep_loose[es.keep_loose.len - 1] != n { es.keep_loose.push(n); }
}
// The same for ruby and formulas. A part of ruby that is in none gets one around it, with what is beside it.
fn keep_apart_inline(es: Es&, b: i64, part: bool) {
    let n = es.boxes[b].node;
    var up: i64 = es.boxes[b].parent;
    if !part && !(n >= 0 && es.nodes[n].ns == 2 && up >= 0 && es.boxes[up].kind == BX_MATH) { keep_apart(es, b); }
    if !part || ruby_in(es, up) || ruby_rtc(es, up) { return; }
    while up >= 0 && (es.boxes[up].inl || es.boxes[up].anon) { up = es.boxes[up].parent; }
    if up >= 0 { keep_apart(es, up); }
}
// Nothing is known of box b.
fn keep_forget(es: Es&, b: i64) {
    if b < es.lay_last.len { es.lay_last[b] = -1; es.lay_debt[b] = -1; }
    if b < es.lay_in.len { es.lay_in[b] = -1; }
    if b < es.wide_last.len { es.wide_last[b] = -1; }
    if b < es.row_at.len { es.row_at[b] = -1; }
}
// What it is laid out for doesn't hold in this layout, and the boxes in it can ask.
fn keep_reset(es: Es&, b: i64) {
    es.boxes[b].known = 0;
    es.boxes[b].cut = false;
    es.boxes[b].pct = false;
    bx_set_imin(es, b, -1.0); bx_set_imax(es, b, -1.0); bx_set_imh(es, b, -1.0);
    if es.boxes[b].lay >= 0 { bx_set_lw(es, b, LAY_NEW.lw); bx_set_lh(es, b, LAY_NEW.lh); bx_set_lc(es, b, LAY_NEW.lc); }
}
fn keep_open(es: Es&, b: i64) {
    if es.boxes[b].open == es.lay_gen { return; }
    es.boxes[b].open = es.lay_gen;
    var c: i64 = es.boxes[b].first;
    while c >= 0 { keep_reset(es, c); c = es.boxes[c].next; }
    if es.boxes[b].kind == BX_TABLE && bx_tbl(es, b) >= 0 { keep_cells(es, es.tinfo[bx_tbl(es, b)]); }
}
// Rows aren't laid out themselves, so their cells go with the table.
fn keep_cells(es: Es&, t: const TInfo&) { for i in t.cells..t.cells + t.cells_n { keep_reset(es, es.tcells[i].box); } }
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
    // The table says where rows are, without laying them out.
    if x.kind != BX_ROW && x.kind != BX_GROUP { es.keep_tops.push(b as i32); }
    return true;
}
// Element n has been given its boxes. Tells whether they can stay another time,
// if the counts of what goes by its surroundings are still what they were.
fn keep_tell(es: Es&, n: i64, taint: i64, items: i64) {
    let st: i64 = es.nodes[n].style;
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
        let plain = (kind == BX_BLOCK || kind == BX_FLEX || kind == BX_GRID || kind == BX_TABLE || kind == BX_REPL || kind == BX_ROW || kind == BX_GROUP) && !es.boxes[b].anon;
        es.boxes[b].keep = if plain && es.keep_taint == taint && es.keep_items == items && bx_part(es, b) < 0 && table_part(es, b) <= 3 &&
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
fn keep_count(es: Es&, n: i64, from: i64, same: bool) {
    let at = if resets_items(es, es.nodes[n].style) { cnt_find(es, cnt_list_item(es), from) } else { -1 };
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
    let pseudo = es.pseudo_boxes.count > 0;
    es.pseudo_boxes.clear();
    // Room for what is gone is only worth its place while much is left.
    es.kept_boxes = min(es.kept_boxes, keep_reach(es, es.root_box, pseudo));
    for b in es.keep_from {
        if es.keep_live[b] { continue; }
        if es.boxes[b].open == BOX_DEAD { es.boxes[b].st = es.boxes[es.root_box].st; continue; }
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
        es.boxes[b].open = BOX_DEAD;
        keep_forget(es, b);
    }
    return keep_fits(es);
}
fn in_placed(es: const Es&, b: i64) -> bool {
    var up = b;
    while up >= 0 { if es.boxes[up].out >= 3 { return true; } up = es.boxes[up].parent; }
    return false;
}
// Was a box that stayed not laid out, being below the last line of a line clamp?
// What is known of it goes by how it was measured, and not this time. What is
// positioned, and what is in it, is laid out as it is placed.
fn keep_left_out(es: const Es&, placed: bool) -> bool {
    // In a box that stayed it still is where an earlier layout had it.
    for b in es.keep_cut { if es.boxes[b].laid != es.lay_gen { return true; } }
    for b in es.keep_tops { if es.boxes[b].laid != es.lay_gen && in_placed(es, b) == placed { return true; } }
    return false;
}
// The boxes that stayed can't after all, and may well not the next few times.
fn keep_not(es: Es&) {
    es.keeping = false;
    es.keep_rest = 16;
    es.layout_ver = -1;
}
recursive fn keep_reach(es: Es&, b: i64, pseudo: bool) -> i64 {
    es.keep_live[b] = true;
    if pseudo { keep_pseudo(es, b); }
    var count = 1;
    var c: i64 = es.boxes[b].first;
    while c >= 0 { count += keep_reach(es, c, pseudo); c = es.boxes[c].next; }
    return count;
}
// The boxes of pseudo-elements are found by their style, which can have another
// number now, or be that of a box that is gone.
fn keep_pseudo(es: Es&, b: i64) {
    let n: i64 = es.boxes[b].node;
    let st: i64 = es.boxes[b].st;
    if n < 0 || st < 0 || es.boxes[b].anon || es.nodes[n].kind != NK_ELEMENT || es.nodes[n].style == st { return; }
    let p: i64 = es.boxes[b].parent;
    if p >= 0 && es.boxes[p].node == n && es.boxes[p].st == st { return; }
    es.pseudo_boxes.insert(st, b);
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
    es.kept_root = es.root_st;
    es.kept_doc = es.doc;
    es.kept_shown = es.shown;
    es.kept_vw = es.vw;
    es.kept_vh = es.vh;
    // With a first letter or some ruby in everything, too little stays to be worth the notes.
    let loose = es.keep_loose.len > 4 && es.keep_loose.len * 16 > es.kept_list.len;
    es.kept_ok = es.storing && keep_fits(es) && !loose;
    // The notes were for nothing: some things show only on the way. They will next time too.
    if !es.kept_ok && !es.kept_full && !es.flow_reuse { es.keep_rest = if loose { 32 } else { 4 }; }
    if !es.kept_ok { es.keeping = false; es.kept_full = true; es.kept_list.clear(); return; }
    if !es.keeping {
        es.kept_boxes = es.boxes.len;
        es.kept_memos = es.lay_memos.len + es.wide_memos.len;
        es.kept_side = keep_side(es);
    }
    es.keeping = false;
    es.kept_ver = es.dom_ver;
    keep_skipped(es, false);
}
// Is what this layout finds out worth storing? While a window is resized it
// would only be thrown away.
fn keep_worth(es: const Es&) -> bool {
    let resized = es.kept_doc == es.doc && es.kept_shown == es.shown && (es.kept_vw != es.vw || es.kept_vh != es.vh);
    return !resized && es.keep_rest == 0 && es.boxes.len < KEEP_MOST && keep_fits(es);
}
// Does the layout of b come to what it did before, for the same size asked?
// A block that isn't alone also goes by the floats beside it.
fn lay_stored(es: Es&, b: i64, bfc: bool) -> bool {
    if !es.storing || es.flow_reuse || es.col_deep > 0 || es.axis_box >= 0 || es.fill_box == b || es.pad_shim_box >= 0 { return false; }
    let x = es.boxes[b];
    if x.anon || x.kind != BX_BLOCK && x.kind != BX_FLEX && x.kind != BX_GRID && x.kind != BX_TABLE { return false; }
    if !bfc && (es.floats.len != es.fl_mark || es.clamp.root >= 0) || es.cells_move && is_cell(es, b) || is_caption(es, b) { return false; }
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
// The same for what is in a cell, also from this layout: a table asks more than
// once. These have heights below -1, so that intrinsic() doesn't take them.
recursive fn cell_widths(es: Es&, b: i64) -> f64, f64 {
    let ih = -3.0 - es.ih;
    let keep = es.storing && width_plain(es, b);
    var at: i64 = if keep && b < es.wide_last.len { es.wide_last[b] } else { -1 };
    while at >= 0 {
        let m = es.wide_memos[at];
        if m.ih == ih { return m.lo, m.hi; }
        at = m.prev;
    }
    let lo, hi = intrinsic_content(es, b);
    if keep { width_keep(es, b, ih, lo, hi); }
    return lo, hi;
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
