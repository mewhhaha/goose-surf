// The styles and boxes of the document that was shown before this one.
//
// The engine has one set of styles, boxes and all that goes with them, for the
// document shown. Showing another one only notes whose they are (es.left_view). When
// that needs styles of its own they change places with the set in away, so
// a page and a frame that are asked by turns both keep theirs.
import ks_dom;

var away: AwayView = AwayView {};

fn trade<T>(a: T[>..]&, b: T[>..]&, both: bool) {
    if !both { b.clear(); b.append(a[..]); return; }
    let n = a.len;
    let m = b.len;
    for i in min(n, m) { let x = a[i]; a[i] = b[i]; b[i] = x; }
    if n > m { b.append(a[m..]); a.resize(m); }
    else if m > n { a.append(b[n..]); b.resize(n); }
}
fn trade<K, V>(a: dictionary<K, V>&, b: dictionary<K, V>&, both: bool) {
    if !both { b.slots.clear(); if a.count > 0 { b.slots.append(a.slots[..]); } b.count = a.count; return; }
    if a.count == 0 && b.count == 0 { return; }
    let n = a.slots.len;
    let m = b.slots.len;
    for i in min(n, m) { let x = a.slots[i]; a.slots[i] = b.slots[i]; b.slots[i] = x; }
    if n > m { b.slots.append(a.slots[m..]); a.slots.resize(m); }
    else if m > n { a.slots.append(b.slots[n..]); b.slots.resize(n); }
    let x = a.count; a.count = b.count; b.count = x;
}
fn trade(a: i64&, b: i64&, both: bool) { let x = a; if both { a = b; } b = x; }
fn trade(a: u64&, b: u64&, both: bool) { let x = a; if both { a = b; } b = x; }
fn trade(a: f64&, b: f64&, both: bool) { let x = a; if both { a = b; } b = x; }
fn trade(a: bool&, b: bool&, both: bool) { let x = a; if both { a = b; } b = x; }
fn trade(a: Rect&, b: Rect&, both: bool) { let x = a; if both { a = b; } b = x; }

// The layers of all sheets are in es.layers, each with its place in the document shown.
fn trade_layers(es: Es&, both: bool) {
    let known = if both { away.layers.len } else { 0 };
    for i in es.layers.len {
        let x = es.layers[i];
        if both { es.layers[i].seq = if i < known { away.layers[i].seq } else { -1 }; es.layers[i].at = if i < known { away.layers[i].at } else { 0 }; }
        if i < away.layers.len { away.layers[i] = x; } else { away.layers.push(x); }
    }
}

// The version of all that realm r's document looks like by itself.
fn own_ver(es: const Es&, r: i64) -> i64 { return max(es.render_all, es.realms[r].render_ver); }
fn view_asks(es: const Es&, r: i64) -> ViewAsks {
    let x = es.realms[r];
    return ViewAsks {
        doc: x.doc, focus: x.focus, hover: x.hover, focus_part: x.focus_part, adopted: x.adopted, quirks: x.quirks, limited: x.limited, doc_lang: x.doc_lang,
        vw: x.vw, vh: x.vh, dpr: x.dpr, zoom: x.frame_zoom, sx: x.sx, sy: x.sy, hidden: x.frame_hidden, layout_off: x.layout_off,
        mobile: x.mobile, print: x.print, dark: x.dark, reduced: x.reduced, media_type: x.media_type, contrast: x.contrast,
        forced_colors: x.forced_colors, reduced_transparency: x.reduced_transparency, inverted_colors: x.inverted_colors, dark_owner: x.dark_owner,
    };
}
// Is realm r's document what it was when it was left?
fn view_holds(es: const Es&, v: KeptView, r: i64) -> bool { return v.realm == r && v.own_ver == own_ver(es, r) && v.asks == view_asks(es, r); }
// Another document than realm r's, whose fields are in es.realms[r] by now, is
// about to be shown.
fn view_leave(es: Es&, r: i64) {
    if es.left_view.realm >= 0 || es.style_ver < 0 || es.hover_also >= 0 || es.hover_part >= 0 || es.press_part >= 0 { return; }
    es.left_view = KeptView {
        realm: r, dom_ver: es.dom_ver, own_ver: own_ver(es, r), style_ver: es.style_ver, layout_ver: es.layout_ver, flow_ver: es.flow_ver,
        sd_full: es.sd_full, sheets_dirty: es.sheets_dirty, struct_dirty: es.layout_struct_dirty, asks: view_asks(es, r),
    };
}
// The versions of what is there again. No other document's changes count.
fn view_versions(es: Es&, v: KeptView) {
    es.style_ver = if v.style_ver == v.dom_ver { es.dom_ver } else { v.style_ver };
    es.layout_ver = if v.layout_ver == v.dom_ver { es.dom_ver } else { v.layout_ver };
    es.flow_ver = if v.flow_ver == v.dom_ver { es.dom_ver } else { v.flow_ver };
    es.sd_full = v.sd_full;
    es.sheets_dirty = v.sheets_dirty;
    es.layout_struct_dirty = v.struct_dirty;
}
// Realm r's document is shown, and es.style_ver and the like are reset.
fn view_return(es: Es&, r: i64) {
    if es.left_view.realm != r { return; }
    if view_holds(es, es.left_view, r) { view_versions(es, es.left_view); }
    es.left_view.realm = -1;
}
// What styles or boxes are made of changed without a new version of a document.
fn view_forget(es: Es&) { es.left_view.realm = -1; es.away_view.realm = -1; }
// Rare things keep more than what changes places here.
fn view_plain(es: const Es&) -> bool {
    return !es.cq_used && !es.cvd_on && es.vts.len == 0 && es.vt_caps.count == 0 && !es.any_parts && !es.has_math && !es.print && !es.paginating &&
        es.anchor_uses.len == 0 && es.remembered_sizes.len == 0 && !es.has_intrinsic_sizes &&
        es.try_last.count == 0 && !es.svg_has_foreign && es.use_nodes.len == 0;
}
// The document shown needs styles, and those there are of another one. Is it
// up to date with what was put away for it?
fn view_change(es: Es&) -> bool {
    let left = es.left_view;
    es.left_view.realm = -1;
    let back = view_holds(es, es.away_view, es.shown);
    let keep = view_plain(es) && view_holds(es, left, left.realm) && !left.asks.layout_off;
    if !back && !keep { return false; }
    es.kept_ok = false; es.row_at.clear(); es.table_at.clear(); es.lay_in.clear(); es.wide_memos.clear(); es.wide_last.clear();
    es.own_vars = -1;
    view_trade(es, back);
    let of = es.away_view;
    es.away_view = left;
    if !keep {
        es.away_view.realm = -1;
        es.anchor_uses.clear();
        es.try_pending.clear();
        es.svg_has_foreign = false;
    }
    if !back { return false; }
    view_versions(es, of);
    es.layout_seq += 1;
    es.hi_measured = -1;
    es.hi_cached.clear();
    es.hi_styles.clear();
    es.cx_st = -1;
    es.cx_lh = -1;
    es.cx_zoom = 1.0;
    es.top_memos.clear();
    es.turn_memos.clear();
    es.turn_last.clear();
    es.lay_memos.clear();
    es.lay_last.clear();
    es.lay_debt.clear();
    style_row_gen += 1;
    font_cache_gen += 1;
    cls_cache_gen += 1;
    es.sh_cache_gen += 1;
    css_index(es);
    return es.style_ver == es.dom_ver;
}
fn view_trade(es: Es&, both: bool) {
    let old = if both { away.looks.len } else { 0 };
    if !both { away.looks.clear(); }
    for i in es.nodes.len {
        let d = es.nodes[i];
        if d.style < 0 && d.box < 0 && d.style_told < 0 && d.sdirty == 0 { continue; }
        away.looks.push(NodeLook { node: i, style: d.style, box: d.box, told: d.style_told, dirty: d.sdirty });
        es.nodes[i].style = -1; es.nodes[i].box = -1; es.nodes[i].style_told = -1; es.nodes[i].sdirty = 0;
    }
    for i in old {
        let x = away.looks[i];
        es.nodes[x.node].style = x.style; es.nodes[x.node].box = x.box; es.nodes[x.node].style_told = x.told; es.nodes[x.node].sdirty = x.dirty;
    }
    let now = away.looks.len - old;
    for i in now { away.looks[i] = away.looks[old + i]; }
    away.looks.resize(now);
    trade(es.styles, away.styles, both); trade(es.style_ext, away.style_ext, both); trade(es.fit_styles, away.fit_styles, both);
    trade(es.motion_values, away.motion_values, both); trade(es.cvals, away.cvals, both); trade(es.cvars, away.cvars, both);
    trade(es.root_vars, away.root_vars, both); trade(es.root_var_at, away.root_var_at, both); trade(es.style_pes, away.style_pes, both);
    trade(es.shared_at, away.shared_at, both); trade(es.shared_styles, away.shared_styles, both); trade(es.shared_rules, away.shared_rules, both);
    trade(es.shared_hints, away.shared_hints, both); trade(es.caps_st, away.caps_st, both);
    trade(es.group_caption_styles, away.group_caption_styles, both); trade(es.feat_of, away.feat_of, both);
    trade(es.feats_used, away.feats_used, both); trade(es.feats_seen, away.feats_seen, both); trade(es.feats_at, away.feats_at, both);
    trade(es.font_axes, away.font_axes, both); trade(es.css_moving, away.css_moving, both);
    trade(es.css_easing, away.css_easing, both); trade(es.css_discrete, away.css_discrete, both); trade(es.root_fs, away.root_fs, both);
    trade(es.root_st, away.root_st, both); trade(es.font_unit_used, away.font_unit_used, both); trade(es.inh_used0, away.inh_used0, both);
    trade(es.inh_used1, away.inh_used1, both); trade(es.inh_used2, away.inh_used2, both); trade(es.inh_used3, away.inh_used3, both);
    trade(es.has_zoom, away.has_zoom, both); trade(es.kept_fast_mask, away.kept_fast_mask, both); trade(es.has_vt_rule, away.has_vt_rule, both); trade(es.letter_boxes, away.letter_boxes, both);
    trade(es.has_told, away.has_told, both); trade(es.has_keys, away.has_keys, both); trade(es.has_lists, away.has_lists, both);
    trade(es.has_list_seen, away.has_list_seen, both); trade(es.has_due, away.has_due, both); trade(es.has_due_at, away.has_due_at, both);
    trade(es.has_due_all, away.has_due_all, both); trade(es.has_bare, away.has_bare, both);
    trade(es.page_night, away.page_night, both); trade(es.sd_nodes, away.sd_nodes, both); trade(es.sd_styles, away.sd_styles, both);
    trade(es.sd_cvals, away.sd_cvals, both); trade(es.told_vars, away.told_vars, both); trade(es.told_styles, away.told_styles, both);
    trade(es.told_pseudo, away.told_pseudo, both); trade(es.css_told, away.css_told, both); trade(es.told_same_arena, away.told_same_arena, both);
    trade(es.told_changed, away.told_changed, both); trade(es.act, away.act, both); trade(es.named_use, away.named_use, both);
    trade(es.named_roots, away.named_roots, both); trade(es.reg_use, away.reg_use, both); trade(es.func_use, away.func_use, both);
    trade(es.func_roots, away.func_roots, both); trade(es.keyframes, away.keyframes, both); trade(es.cstyles, away.cstyles, both);
    trade(es.cst, away.cst, both); trade(es.cst_at, away.cst_at, both); trade(es.cst_syms, away.cst_syms, both);
    trade(es.cst_ranges, away.cst_ranges, both); trade(es.cst_text, away.cst_text, both); trade(es.try_rules, away.try_rules, both);
    trade(es.funcs, away.funcs, both); trade(es.named_at, away.named_at, both); trade(es.font_values, away.font_values, both);
    trade(es.layer_colors, away.layer_colors, both); trade(es.regs, away.regs, both); trade(es.reg_at, away.reg_at, both);
    trade(es.root_box, away.root_box, both); trade(es.boxes, away.boxes, both); trade(es.b_edges, away.b_edges, both);
    trade(es.b_lay, away.b_lay, both); trade(es.b_ext, away.b_ext, both); trade(es.frags, away.frags, both);
    trade(es.ruby_lines, away.ruby_lines, both); trade(es.ruby_atoms, away.ruby_atoms, both); trade(es.overflow_cuts, away.overflow_cuts, both);
    trade(es.ltext, away.ltext, both); trade(es.tinfo, away.tinfo, both); trade(es.subs, away.subs, both); trade(es.sub_at, away.sub_at, both);
    trade(es.tcells, away.tcells, both); trade(es.trows, away.trows, both); trade(es.tcols, away.tcols, both); trade(es.tedge, away.tedge, both);
    trade(es.tlines, away.tlines, both); trade(es.tc, away.tc, both); trade(es.tasked, away.tasked, both); trade(es.col_lines, away.col_lines, both);
    trade(es.col_atoms, away.col_atoms, both); trade(es.col_runs, away.col_runs, both); trade(es.slices, away.slices, both);
    trade(es.ginfo, away.ginfo, both); trade(es.gsz, away.gsz, both); trade(es.gabs, away.gabs, both); trade(es.gap_boxes, away.gap_boxes, both);
    trade(es.gap_edges, away.gap_edges, both); trade(es.gap_cells, away.gap_cells, both); trade(es.pseudo_boxes, away.pseudo_boxes, both);
    trade(es.tops_shown, away.tops_shown, both); trade(es.quirks, away.quirks, both); trade(es.flow_node, away.flow_node, both);
    trade(es.flow_base, away.flow_base, both); trade(es.flow_edit, away.flow_edit, both); trade(es.flow_inline, away.flow_inline, both);
    trade(es.flow_checked, away.flow_checked, both); trade(es.flow_frags, away.flow_frags, both); trade(es.flow_text, away.flow_text, both);
    trade(es.placement_pending, away.placement_pending, both); trade(es.clips, away.clips, both); trade(es.tforms, away.tforms, both);
    trade(es.form3, away.form3, both); trade(es.cut_forms, away.cut_forms, both); trade(es.doc_w, away.doc_w, both);
    trade(es.doc_h, away.doc_h, both); trade(es.doc_back, away.doc_back, both); trade(es.doc_up, away.doc_up, both); trade(es.icb, away.icb, both);
    trade(es.ext_l, away.ext_l, both); trade(es.ext_t, away.ext_t, both); trade(es.ext_tf, away.ext_tf, both);
    trade(es.placed_absolute, away.placed_absolute, both); trade(es.placed_fixed, away.placed_fixed, both);
    trade(es.placed_moved, away.placed_moved, both);
    trade(es.anchor_frags, away.anchor_frags, both); trade(es.escaped_extents, away.escaped_extents, both);
    trade(es.loose_reach, away.loose_reach, both); trade(es.reach_odd, away.reach_odd, both); trade(es.reach_back, away.reach_back, both);
    trade(es.reach_x, away.reach_x, both); trade(es.reach_y, away.reach_y, both); trade(es.saw_sticky, away.saw_sticky, both);
    trade_layers(es, both);
    if !both { es.sd_nodes.resize(0); es.root_box = -1; }
}
