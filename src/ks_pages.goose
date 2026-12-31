// Allocate page breaks once normal flow has resolved margins, line sizes
// and alignment, but before absolute positions and paint clips are built.
import ks_layout;
import ks_pdf;

// Look up a position in the continuous layout. Only a forced break
// changes a sheet's name. Overflow continues the current name.
fn page_at(es: Es&, y: f64) -> i64 {
    var i = es.page_sheets.len - 1;
    while i > 0 && es.page_sheets[i].top > y { i -= 1; }
    while i < 499 {
        let page = es.page_sheets[i];
        let bottom = page.top + page.h;
        if bottom > y { break; }
        i += 1;
        if i == es.page_sheets.len {
            let next = pdf_sheet(es, page.name, i, bottom);
            es.page_sheets.push(next);
        }
    }
    return i;
}
fn page_break_at(es: Es&, previous: f64, name: i64) -> f64 {
    let i = page_at(es, previous - 0.0001);
    let page = es.page_sheets[i];
    let edge = page.top + page.h;
    if i < 499 && (i + 1 == es.page_sheets.len || es.page_sheets[i + 1].name != name) {
        es.page_sheets.resize(i + 1);
        let next = pdf_sheet(es, name, i + 1, edge);
        es.page_sheets.push(next);
    }
    return edge;
}

// A block propagates its first and last in-flow children's page names.
// An auto page follows its containing block, including through anonymous
// wrappers. Atomic contents and out-of-flow descendants do not set breaks
// between siblings in the outer flow.
recursive fn page_names(es: Es&, b: i64, inherited: i64, key: i64, vertical: bool) {
    let box = es.boxes[b];
    var name = inherited;
    if !box.anon && box.st >= 0 {
        let v = style_kept_value(es, box.st, key);
        if v.k == CV_STR {
            let text = es.strs[v.s];
            var sp = SelP { pos: text.start, end: text.start + text.len };
            let id = sp_ident(es, sp, false);
            if id >= 0 && sp.pos == sp.end && !str_eq_ascii(es, id, "auto") { name = id; }
        }
    }
    while es.page_boxes.len <= b { es.page_boxes.push(PageBox {}); }
    es.page_boxes[b].first_name = name;
    es.page_boxes[b].last_name = name;
    es.page_boxes[b].force_before = force_page(es, box, true);
    es.page_boxes[b].force_after = force_page(es, box, false);
    // Record forced boundaries in visual order once. Each ancestor
    // needs only the prefix before the first internal break to decide
    // whether it should move, even through nested avoid declarations.
    if box.kind == BX_TABLE && !box.cut && box.vertical_stack == vertical {
        let id = bx_tbl(es, b);
        if id < 0 { return; }
        let table = es.tinfo[id];
        var end = lb_cap_t(es, box);
        var after = false;
        for i in table.nr {
            let r = es.trows[table.rows + i];
            let row = es.boxes[r];
            let parent = row.parent;
            let grouped = parent != b;
            let first = grouped && (i == 0 || es.boxes[es.trows[table.rows + i - 1]].parent != parent);
            let last = grouped && (i + 1 == table.nr || es.boxes[es.trows[table.rows + i + 1]].parent != parent);
            while es.page_boxes.len <= r { es.page_boxes.push(PageBox {}); }
            let before = after || force_page(es, row, true) || first && force_page(es, es.boxes[parent], true);
            es.page_boxes[r].force_before = before;
            if before && i == 0 && end == 0.0 { es.page_boxes[b].force_before = true; }
            else if before && es.page_boxes[b].first_break < 0.0 { es.page_boxes[b].first_break = end; }
            let y = row.y + (if grouped { es.boxes[parent].y } else { 0.0 });
            var cell = row.first;
            while cell >= 0 {
                let q = es.boxes[cell];
                if q.out == 0 && !q.ifc && !q.cut && !vertical {
                    page_names(es, cell, name, key, false);
                    let cut = es.page_boxes[cell].first_break;
                    if cut >= 0.0 && (es.page_boxes[r].first_break < 0.0 || q.y + cut < es.page_boxes[r].first_break) {
                        es.page_boxes[r].first_break = max(0.0, q.y + cut);
                    }
                }
                cell = q.next;
            }
            if es.page_boxes[r].first_break >= 0.0 && es.page_boxes[b].first_break < 0.0 {
                es.page_boxes[b].first_break = y + es.page_boxes[r].first_break;
            }
            end = y + row.h;
            after = force_page(es, row, false) || last && force_page(es, es.boxes[parent], false);
        }
        if after && lb_cap_b(es, box) == 0.0 { es.page_boxes[b].force_after = true; }
        else if after {
            es.page_boxes[es.trows[table.rows + table.nr - 1]].force_after = true;
            if es.page_boxes[b].first_break < 0.0 { es.page_boxes[b].first_break = end; }
        }
        return;
    }
    if box.ifc || box.cut || box.vertical_stack != vertical ||
        (box.kind != BX_BLOCK && box.kind != BX_FLEX && box.kind != BX_GRID) { return; }
    var first = true;
    var last_forced = false;
    var end = 0.0;
    var c: i64 = box.first;
    while c >= 0 {
        let x = es.boxes[c];
        if x.out == 0 && !x.inl {
            page_names(es, c, name, key, vertical);
            if box.kind == BX_BLOCK && es.page_boxes[b].first_break < 0.0 {
                let child = es.page_boxes[c];
                if !first && (last_forced || child.force_before || es.page_boxes[b].last_name != child.first_name) {
                    es.page_boxes[b].first_break = end;
                } else if child.first_break >= 0.0 {
                    es.page_boxes[b].first_break = max(0.0, x.y + child.first_break);
                }
                end = max(end, x.y + x.h);
            }
            if box.kind == BX_BLOCK && first {
                es.page_boxes[b].first_name = es.page_boxes[c].first_name;
                if es.page_boxes[c].force_before && (box.anon || propagates_breaks(es, b)) { es.page_boxes[b].force_before = true; }
                first = false;
            }
            if box.kind == BX_BLOCK {
                es.page_boxes[b].last_name = es.page_boxes[c].last_name;
                last_forced = es.page_boxes[c].force_after;
            }
        }
        c = x.next;
    }
    // Only the final in-flow child can pass on its break-after.
    // Preserve any break already requested by the parent itself.
    if last_forced && (box.anon || propagates_breaks(es, b)) { es.page_boxes[b].force_after = true; }
    // Breaks apply to the entire row, even when requested by its last
    // item. Each item in a column forms a separate boundary. Pass the
    // outer edges up so a nested flexbox can break before its own border.
    if box.kind == BX_FLEX || box.kind == BX_GRID {
        c = es.page_boxes[b].first_item;
        while c >= 0 {
            let lead = c;
            let line = es.page_boxes[c].line;
            var before = false;
            var after = false;
            while c >= 0 && es.page_boxes[c].line == line {
                before = before || es.page_boxes[c].force_before;
                after = after || es.page_boxes[c].force_after;
                c = es.page_boxes[c].next_item;
            }
            es.page_boxes[lead].force_before = before;
            es.page_boxes[lead].force_after = after;
            if before && lead == es.page_boxes[b].first_item { es.page_boxes[b].force_before = true; }
            if after && c < 0 { es.page_boxes[b].force_after = true; }
        }
    }
}

fn page_inline_space(es: Es&, c: i64, delta: f64) {
    if c >= es.page_constraints.len && delta == 0.0 { return; }
    while es.page_constraints.len <= c { es.page_constraints.push(PageConstraint {}); }
    if es.page_constraints[c].width_delta == delta { return; }
    es.page_constraints[c].width_delta = delta;
    es.page_settings.changed = true;
}

// Do not slice through a forced break or a change of named paper.
recursive fn continuous_vertical(es: const Es&, b: i64, name: i64) -> bool {
    let box = es.boxes[b];
    if box.ifc || box.cut || !box.vertical_stack || box.kind != BX_BLOCK { return true; }
    var c = box.first;
    while c >= 0 {
        let x = es.boxes[c];
        if x.out == 0 && !x.inl {
            let item = es.page_boxes[c];
            if item.force_before || item.force_after || item.first_name != name || item.last_name != name ||
                !continuous_vertical(es, c, name) { return false; }
        }
        c = x.next;
    }
    return true;
}

// Vertical layout has already transposed the boxes. Keep columns in
// physical coordinates and stack each new sheet below the previous one
// in the display list, just as for horizontal documents.
recursive fn page_vertical(es: Es&, b: i64, left: f64, start: i64, back: bool) -> i64 {
    let box = es.boxes[b];
    if !box.vertical_stack || box.ifc || box.cut || box.kind != BX_BLOCK || in_columns(es, b) { return start; }
    var index = start;
    var sheet = es.page_sheets[start];
    let origin = sheet.top;
    let initial_h = sheet.h;
    var offset = 0.0;
    var previous = false;
    var last_name = -1;
    var forced = false;
    var c = box.first;
    while c >= 0 {
        let x = es.boxes[c];
        if x.out != 0 || x.inl { c = x.next; continue; }
        let edge = left + x.x + offset;
        let overflow = if back { edge < -0.5 } else { edge + x.w > sheet.w + 0.5 };
        let name = es.page_boxes[c].first_name;
        if previous && index < 499 && (forced || force_page(es, x, true) ||
            name != last_name || (overflow && x.w <= sheet.w)) {
            index += 1;
            let next = pdf_sheet(es, name, index, sheet.top + sheet.h);
            es.page_sheets.push(next);
            sheet = next;
            es.page_min_h = max(es.page_min_h, sheet.top + 1.0);
            let margin = if back { lb_mr(es, x) } else { lb_ml(es, x) };
            let pos = if back { sheet.w - x.w - margin } else { margin };
            offset = pos - left - x.x;
        }
        page_inline_space(es, c, sheet.h - initial_h);
        es.boxes[c].x = x.x + offset;
        es.boxes[c].y = x.y + sheet.top - origin;
        // An oversized block cannot fit even on a fresh page. Keep
        // its decoration and descendants in one continuous coordinate
        // space, then paint successive strips from the block-start edge.
        // Auto-sized containers can span many sheets because their
        // children need separate pages or have large collapsed margins.
        // Leave those boundaries to the recursive flow below.
        if x.w > sheet.w && !x.anon && !s_auto(es, x.st, X_WIDTH) && continuous_vertical(es, c, name) {
            var strip = 0.0;
            for k in index { strip += es.page_sheets[k].w; }
            let initial = sheet;
            let pos = left + x.x + offset;
            var remaining = if back { -pos } else { pos + x.w - sheet.w };
            while remaining > 0.5 && index < 499 {
                index += 1;
                let next = pdf_sheet(es, name, index, sheet.top + sheet.h);
                es.page_sheets.push(next);
                offset += if back { next.w } else { -sheet.w };
                sheet = next;
                remaining -= sheet.w;
            }
            es.page_min_h = max(es.page_min_h, sheet.top + 1.0);
            let band = es.page_bands.len;
            es.page_bands.push(PageBand { box: c, clone: false, strip: strip + (if back { initial.w } else { 0.0 }),
                first_top: initial.top, last_top: sheet.top });
            mark_page_band(es, c, band, c);
        } else {
            let end = page_vertical(es, c, left + x.x + offset, index, back);
            if end != index { index = end; sheet = es.page_sheets[index]; }
        }
        previous = true;
        last_name = es.page_boxes[c].last_name;
        forced = force_page(es, x, false);
        c = x.next;
    }
    return index;
}

fn page_avoid_inside(es: Es&, b: i64) -> bool {
    let x = es.boxes[b];
    if x.anon || x.st < 0 || !es.styles[x.st].broken { return false; }
    let v, _alias = kept_of(es, x.st, "break-inside", "page-break-inside", "", false);
    return v >= 0 && (str_eq_ascii(es, v, "avoid") || str_eq_ascii(es, v, "avoid-page"));
}
fn page_extent(es: const Es&, b: i64) -> f64 {
    let cut = es.page_boxes[b].first_break;
    return if cut >= 0.0 { cut } else { es.boxes[b].h };
}
fn page_keep(es: Es&, b: i64) -> bool {
    let x = es.boxes[b];
    if x.kind == BX_REPL || sizeless(es, b) & 2 != 0 { return true; }
    return page_avoid_inside(es, b);
}
fn force_page(es: Es&, x: const LBox&, before: bool) -> bool {
    if x.anon || x.st < 0 || !es.styles[x.st].broken { return false; }
    let v, _alias = if before { kept_of(es, x.st, "break-before", "page-break-before", "", false) }
        else { kept_of(es, x.st, "break-after", "page-break-after", "", false) };
    return v >= 0 && (str_eq_ascii(es, v, "page") || str_eq_ascii(es, v, "always") || str_eq_ascii(es, v, "all"));
}
fn page_rest(top: f64, height: f64) -> f64 {
    return (floor(top / height) + 1.0) * height - top;
}
// Viewport-fixed content repeats as one unit, including text and
// positioned descendants. A local fixed containing block scrolls with
// its parent, so placement only calls this for a viewport attachment.
recursive fn page_fixed(es: Es&, b: i64) {
    while es.page_boxes.len <= b { es.page_boxes.push(PageBox {}); }
    if es.page_boxes[b].fixed { return; }
    es.page_boxes[b].fixed = true;
    var c = es.boxes[b].first;
    while c >= 0 {
        page_fixed(es, c);
        c = es.boxes[c].next;
    }
}

// A float's border, contents and nested floats share a fragment origin.
// Positioned descendants have their own placement.
recursive fn page_float_owner(es: Es&, b: i64, owner: i64) {
    while es.page_boxes.len <= b { es.page_boxes.push(PageBox {}); }
    es.page_boxes[b].float_owner = owner;
    var c = es.boxes[b].first;
    while c >= 0 {
        if es.boxes[c].out < 3 { page_float_owner(es, c, owner); }
        c = es.boxes[c].next;
    }
}

// The source layout of a fragmented box stays continuous. Each subsequent
// page consumes less of the source because its repeated edges take space.
recursive fn mark_page_band(es: Es&, b: i64, band: i64, group: i64) {
    while es.page_boxes.len <= b { es.page_boxes.push(PageBox {}); }
    es.page_boxes[b].band = band;
    es.page_boxes[b].group = group;
    var c = es.boxes[b].first;
    while c >= 0 {
        if es.boxes[c].out < 3 { mark_page_band(es, c, band, group); }
        c = es.boxes[c].next;
    }
}
// An unbreakable child can paint across a repeated header or footer.
// Reserve space again at the first opportunity to resume normal flow.
recursive fn page_sliced_child(es: Es&, b: i64, band: const PageBand&, offset: f64, room: f64, capacity: f64) -> i64, f64 {
    var c = es.boxes[b].first;
    while c >= 0 {
        let q = es.boxes[c];
        if q.out == 0 && !q.inl && c != band.head && c != band.foot && q.h > capacity {
            let start = offset + q.y;
            if start < room {
                if !q.anon && (sizeless(es, c) & 2) != 0 { return c, start + q.h; }
                if q.kind == BX_ROW || q.kind == BX_GROUP || q.kind == BX_BLOCK && !q.ifc {
                    let child, end = page_sliced_child(es, c, band, start, room, capacity);
                    if child >= 0 { return child, end; }
                }
            }
        }
        c = q.next;
    }
    return -1, 0.0;
}

// The remaining rows and footer fit on one sheet. Start them below the
// repeated header or move them to the next sheet if they overlap the footer.
fn page_resume(es: Es&, band: const PageBand&, child: i64, end: f64, height: f64, tail: f64) -> f64 {
    let room = page_rest(end, height);
    var delta = max(0.0, band.before - (height - room));
    if tail > room - delta { delta = room + band.before; }
    if delta == 0.0 { return 0.0; }
    // Shift following siblings up the ancestor chain, skipping adjacent
    // cells in the same row. The footer may precede the body in DOM order.
    var c = child;
    while c != band.box {
        let parent = es.boxes[c].parent;
        if es.boxes[parent].kind != BX_ROW {
            var next = es.boxes[c].next;
            while next >= 0 {
                if es.boxes[next].out == 0 && next != band.head && next != band.foot { es.boxes[next].y += delta; }
                next = es.boxes[next].next;
            }
        }
        es.boxes[parent].h += delta;
        c = parent;
    }
    if band.foot >= 0 { es.boxes[band.foot].y += delta; }
    return delta;
}

// Move an enclosing block with its first child if the whole block fits
// on the next page and has no independent content before the child.
recursive fn page_first_kept(es: Es&, b: i64, room: f64) -> bool {
    let q = es.boxes[b];
    if q.kind != BX_BLOCK || q.ifc || q.cut || q.vertical_stack || in_columns(es, b) { return false; }
    let c = q.first;
    if c < 0 { return false; }
    let first = es.boxes[c];
    if first.out != 0 || first.inl || first.y < 0.0 || first.y + first.h <= room || first.y + first.h > q.h { return false; }
    let cut = es.page_boxes[c].first_break;
    if cut >= 0.0 && first.y + cut <= room { return false; }
    return page_keep(es, c) || page_first_kept(es, c, room - first.y);
}

fn page_band(es: Es&, b: i64, height: f64, columns: bool = false) -> PageBand {
    let box = es.boxes[b];
    let split = if box.anon { cv_kw(W_NONE) } else { style_kept_value(es, box.st, atom(es, "box-decoration-break")) };
    let clone = !columns && split.k == CV_STR && str_eq_ascii(es, split.s, "clone");
    var band = PageBand { box: b, clone: clone };
    if clone {
        band.before = lb_bt(es, box) + lb_pt(es, box);
        band.after = lb_bb(es, box) + lb_pb(es, box);
    }
    if box.kind == BX_TABLE {
        if !columns && (lb_cap_t(es, box) > 0.0 || lb_cap_b(es, box) > 0.0) { return PageBand { box: b, clone: false }; }
        let gap = table_rowspacing(es, b);
        var c = box.first;
        while c >= 0 {
            let x = es.boxes[c];
            if x.kind == BX_GROUP && !x.anon && !x.hid && x.h > 0.0 && x.h <= height / 4.0 && (!columns || !may_cut(es, c)) {
                let d = s_kw(es, x.st, X_DISPLAY);
                if d == W_TABLE_HEADER_GROUP && band.head < 0 {
                    band.head = c;
                    band.before += x.h + gap;
                }
                if d == W_TABLE_FOOTER_GROUP && band.foot < 0 {
                    band.foot = c;
                    band.after += x.h + gap;
                }
            }
            c = x.next;
        }
    }
    return band;
}

fn page_register_band(es: Es&, band: const PageBand&, delta: f64) -> f64 {
    let b = band.box;
    let box = es.boxes[b];
    let id = es.page_bands.len;
    es.page_bands.push(band);
    while es.page_boxes.len <= b { es.page_boxes.push(PageBox {}); }
    es.page_boxes[b].band = id;
    var c = box.first;
    while c >= 0 {
        if es.boxes[c].out < 3 { mark_page_band(es, c, id, c); }
        c = es.boxes[c].next;
    }
    es.boxes[b].h += delta;
    return delta;
}

// A tall atomic child occupies one continuous fragment. Close it once,
// then reserve both edges for each continuation on its actual sheet.
// :first and :left/:right can all have different content heights.
fn page_continue_clone(es: Es&, band: PageBand&, top: f64, end: f64) -> f64 {
    let reserved = band.before + band.after;
    var remaining = es.boxes[band.box].h - band.after - end;
    let close = end + band.after;
    var start = top + close;
    var delta = 0.0;
    var i = page_at(es, start);
    while i < 500 {
        let sheet = es.page_sheets[i];
        let bottom = sheet.top + sheet.h;
        let capacity = bottom - start - reserved;
        if capacity <= 0.0 {
            // Skip a short remainder, but never retry a full unusable sheet.
            if start <= sheet.top || band.resume_page >= 0 { return 0.0; }
            delta = bottom - start;
        } else {
            if band.resume_page < 0 {
                band.resume_page = i;
                band.resume_src = end;
                band.resume_y = close + delta;
            }
            delta += reserved;
            if remaining <= capacity { return page_register_band(es, band, delta); }
            remaining -= capacity;
        }
        if i >= 499 { break; }
        start = bottom;
        i = page_at(es, start);
    }
    return 0.0;
}

fn page_repeat(es: Es&, b: i64, top: f64, height: f64) -> f64 {
    let box = es.boxes[b];
    let room = page_rest(top, height);
    if box.h <= room || (box.kind != BX_TABLE && (box.kind != BX_BLOCK || box.anon)) { return 0.0; }
    var band = page_band(es, b, height);
    let clone = band.clone;
    let reserved = band.before + band.after;
    if reserved <= 0.0 || reserved >= height || reserved >= room { return 0.0; }
    let child, end = page_sliced_child(es, b, band, 0.0, room, height - reserved);
    if child >= 0 {
        // An overflowing atomic child leaves no internal break at which
        // to clone the outer border. Keep its continuous paint coordinates.
        if clone && end >= box.h - band.after { return 0.0; }
        if clone && box.kind == BX_BLOCK { return page_continue_clone(es, band, top, end); }
        if !clone && box.kind == BX_TABLE && box.h - end <= height - band.before {
            let growth = page_resume(es, band, child, top + end, height, box.h - end);
            let id = es.page_bands.len;
            band.sliced = true;
            es.page_bands.push(band);
            es.page_boxes[b].band = id;
            if band.head >= 0 { mark_page_band(es, band.head, id, band.head); }
            if band.foot >= 0 { mark_page_band(es, band.foot, id, band.foot); }
            return growth;
        }
    }
    let count = ceil((box.h - room) / (height - reserved));
    let delta = count * reserved;
    if count > 500.0 { return 0.0; }
    // Leave room for the original outer spacing and decorations as well.
    if band.head >= 0 && es.boxes[band.head].y + es.boxes[band.head].h > room - band.after { return 0.0; }
    if band.foot >= 0 && es.boxes[band.foot].y + delta < room + (count - 1.0) * height + band.before { return 0.0; }
    return page_register_band(es, band, delta);
}
// Forced breaks inside cells advance in the table's source coordinates.
// A repeated header and footer reduce the usable height of each fragment.
// Cells advance independently, and the tallest sets the row's new height.
recursive fn page_cell_flow(es: Es&, b: i64, y: f64, edge: f64, capacity: f64) -> f64 {
    var shift = 0.0;
    var previous = y;
    var forced = false;
    var any = false;
    var c = es.boxes[b].first;
    while c >= 0 {
        let x = es.boxes[c];
        if x.out == 0 && !x.inl {
            let info = es.page_boxes[c];
            if any && (forced || info.force_before) {
                let bottom = edge + max(0.0, ceil((previous - edge) / capacity)) * capacity;
                shift = bottom - y - x.y + laid_top(es, c, max(0.0, es.boxes[b].w - hedge(es, b)));
            }
            es.boxes[c].y += shift;
            if info.first_break >= 0.0 && x.kind == BX_BLOCK {
                let growth = page_cell_flow(es, c, y + x.y + shift, edge, capacity);
                es.boxes[c].h += growth;
                shift += growth;
            }
            previous = y + x.y + x.h + shift;
            forced = info.force_after;
            any = true;
        }
        c = x.next;
    }
    return max(0.0, shift);
}
fn page_cell_breaks(es: Es&, row: i64, y: f64, edge: f64, capacity: f64) -> f64 {
    var growth = 0.0;
    var cell = es.boxes[row].first;
    while cell >= 0 {
        let q = es.boxes[cell];
        if !q.ifc && !q.cut && q.out == 0 && es.page_boxes[cell].first_break >= 0.0 {
            growth = max(growth, page_cell_flow(es, cell, y + q.y, edge, capacity));
        }
        cell = q.next;
    }
    if growth > 0.0 {
        es.boxes[row].h += growth;
        cell = es.boxes[row].first;
        while cell >= 0 {
            es.boxes[cell].h += growth;
            cell = es.boxes[cell].next;
        }
    }
    return growth;
}

// Height of a kept table row group from its first row up to the first
// forced break inside the group. A later forced break only relaxes
// avoidance at that break, not across rows that precede it.
fn table_group_keep_height(es: Es&, table: const TInfo&, start: i64, parent: i64) -> f64 {
    let first_y = es.boxes[es.trows[table.rows + start]].y;
    var end = first_y;
    var i = start;
    while i < table.nr {
        let r = es.trows[table.rows + i];
        let row = es.boxes[r];
        if row.parent != parent { break; }
        if i > start && es.page_boxes[r].force_before { break; }
        if es.page_boxes[r].first_break >= 0.0 {
            end = max(end, row.y + es.page_boxes[r].first_break);
            break;
        }
        end = max(end, row.y + row.h);
        i += 1;
    }
    return end - first_y;
}

// Move the whole table when its first visual row or row group avoids
// breaking and has no top caption, instead of stranding its outer border
// and top border-spacing on the preceding sheet.
fn table_first_kept(es: Es&, b: i64, room: f64, page_h: f64, height: f64, can_break_oversized: bool) -> bool {
    let box = es.boxes[b];
    if box.kind != BX_TABLE || lb_cap_t(es, box) > 0.0 { return false; }
    let id = bx_tbl(es, b);
    if id < 0 { return false; }
    let table = es.tinfo[id];
    if table.nr == 0 { return false; }
    let band = page_band(es, b, height);
    // Keep a repeating header with the first body group. Neither the
    // repeated header nor the footer is available space for body rows.
    var i: i64 = 0;
    while i < table.nr && es.boxes[es.trows[table.rows + i]].parent == band.head { i += 1; }
    if i == table.nr { i = 0; }
    let c = es.trows[table.rows + i];
    if i > 0 && es.page_boxes[c].force_before { return false; }
    let row = es.boxes[c];
    let parent = row.parent;
    let grouped = parent != b;
    let keep_group = grouped && page_keep(es, parent);
    if !keep_group && !page_keep(es, c) { return false; }
    let group_y = if grouped { es.boxes[parent].y } else { 0.0 };
    let size = if keep_group { table_group_keep_height(es, table, i, parent) } else { page_extent(es, c) };
    let footer = if parent == band.foot { 0.0 } else { band.after };
    let needed = group_y + row.y + size + footer;
    return needed > room && (needed <= page_h || can_break_oversized);
}

// Move an inline formatting context with its first line if an atomic inline
// child on that line avoids breaks inside and overflows the current sheet.
recursive fn ifc_first_kept(es: Es&, b: i64, node: i64, room: f64, page_h: f64, can_break_oversized: bool) -> bool {
    let box = es.boxes[b];
    let first_limit = max(lb_bt(es, box) + lb_pt(es, box), bx_b0(es, b)) + 0.5;
    var c = es.boxes[node].first;
    while c >= 0 {
        let q = es.boxes[c];
        if q.out == 0 && q.inl {
            if q.kind == BX_INLINE {
                if ifc_first_kept(es, b, c, room, page_h, can_break_oversized) { return true; }
            } else if q.kind != BX_TEXT && page_avoid_inside(es, c) &&
                q.y <= first_limit && q.y < room && q.y + q.h > room &&
                (q.y + q.h <= page_h || can_break_oversized) {
                return true;
            }
        }
        c = q.next;
    }
    return false;
}

// Push a float onto the next sheet during layout so later floats and lines
// see the updated exclusion area.
recursive fn page_float_break(es: Es&, b: i64, c: i64, top: f64, shift: f64, has_previous: bool, previous: f64, prior: bool) {
    let box = es.boxes[b];
    let x = es.boxes[c];
    let fy = top + shift + x.y - lb_mt(es, x);
    let content_top = top + lb_bt(es, box) + lb_pt(es, box);
    var target = -1.0;
    let keep = page_keep(es, c);
    var cut = -1.0;
    if keep && !x.ifc && !x.cut && !x.vertical_stack && (x.kind == BX_BLOCK || x.kind == BX_TABLE) {
        page_names(es, c, -1, atom(es, "page"), false);
        cut = es.page_boxes[c].first_break;
    }
    if force_page(es, x, true) &&
        (has_previous && previous > max(top, 0.0) || fy > max(content_top, 0.0)) && fy > 0.0 {
        let idx = page_at(es, fy - 0.0001);
        let edge = es.page_sheets[idx].top + es.page_sheets[idx].h;
        if edge > fy + 0.0001 { target = edge; }
    } else if keep {
        let index = page_at(es, fy);
        let sheet = es.page_sheets[index];
        let h = if cut >= 0.0 { cut + lb_mt(es, x) } else { x.h + lb_mt(es, x) + lb_mb(es, x) };
        if fy + h > sheet.top + sheet.h &&
            (h <= sheet.h || page_avoid_inside(es, c) && fy > sheet.top && (prior || fy > content_top)) {
            target = sheet.top + sheet.h;
        }
    }
    // A forced break in a kept float also changes the bottom of its
    // exclusion. Feed that height back to line layout and clear:both.
    if cut >= 0.0 {
        let start = (if target >= 0.0 { target } else { fy }) + lb_mt(es, x);
        let at = page_at(es, start);
        let growth = page_flow(es, c, start, es.page_sheets[at].h, 0.0, true);
        while es.page_constraints.len <= c { es.page_constraints.push(PageConstraint {}); }
        if es.page_constraints[c].float_growth != growth {
            es.page_constraints[c].float_growth = growth;
            es.page_settings.changed = true;
        }
    }
    if target >= 0.0 {
        let floor_y = target - top - shift - lb_bt(es, box) - lb_pt(es, box);
        while es.page_constraints.len <= c { es.page_constraints.push(PageConstraint {}); }
        if floor_y > es.page_constraints[c].float_floor {
            es.page_constraints[c].float_floor = floor_y;
            es.page_settings.changed = true;
        }
    }
}

recursive fn page_ifc_floats(es: Es&, container: i64, node: i64, top: f64, prior: bool) {
    var c = es.boxes[node].first;
    while c >= 0 {
        let x = es.boxes[c];
        if x.out == 1 || x.out == 2 {
            page_float_break(es, container, c, top, 0.0, false, top, prior);
        } else if x.out == 0 && x.kind == BX_INLINE {
            page_ifc_floats(es, container, c, top, prior);
        }
        c = x.next;
    }
}

// Repeated bands consume space on the printed page but do not exist
// in the continuous source layout used to position rows and cells.
fn table_page_edge(es: Es&, y: f64, edge: f64, capacity: f64, height: f64) -> f64 {
    if capacity < height {
        if y < edge { return edge; }
        return edge + (floor((y - edge) / capacity) + 1.0) * capacity;
    }
    let i = page_at(es, y);
    return es.page_sheets[i].top + es.page_sheets[i].h;
}

// Use the visual row order and heights computed after distributing
// rowspan deficits. Keep shifts of a group separate from gaps inside it.
fn page_table_breaks(es: Es&, b: i64, top: f64, height: f64) -> f64 {
    let id = bx_tbl(es, b);
    if id < 0 { return 0.0; }
    let table = es.tinfo[id];
    let band = page_band(es, b, height);
    let room = page_rest(top, height);
    let repeat = band.before + band.after < min(room, height);
    let edge = top + room - (if repeat { band.after } else { 0.0 });
    let capacity = if repeat { height - band.before - band.after } else { height };
    var shift = 0.0;
    var previous = top;
    var group_shift = 0.0;
    for i in table.nr {
        let c = es.trows[table.rows + i];
        let row = es.boxes[c];
        let parent = row.parent;
        let grouped = parent != b;
        let first = grouped && (i == 0 || es.boxes[es.trows[table.rows + i - 1]].parent != parent);
        if first || !grouped { group_shift = 0.0; }
        let group_y = if grouped { es.boxes[parent].y - group_shift } else { 0.0 };
        let y = top + group_y + row.y + shift;
        // Repeated headers and footers reserve their own space in
        // page_repeat. Moving a footer here would reserve it twice.
        let repeated = repeat && (parent == band.head || parent == band.foot);
        let keep_group = first && page_keep(es, parent);
        let before = es.page_boxes[c].force_before;
        var space = 0.0;
        if before && (i > 0 || lb_cap_t(es, es.boxes[b]) > 0.0) {
            let at = if i > 0 { previous } else { y };
            space = table_page_edge(es, at - 0.0001, edge, capacity, height) - y;
        } else if !repeated && (keep_group || page_keep(es, c)) {
            let bottom = table_page_edge(es, y, edge, capacity, height);
            let size = if keep_group { table_group_keep_height(es, table, i, parent) } else { page_extent(es, c) };
            let first_body = i == 0 || band.head >= 0 && es.boxes[es.trows[table.rows + i - 1]].parent == band.head;
            let row_top = if first_body && lb_cap_t(es, es.boxes[b]) == 0.0 { top } else { y };
            // At a fresh fragment relax avoidance once, even if a border
            // or repeated header has already used some of the sheet.
            let start = if bottom == edge { edge - height + (if repeat { band.after } else { 0.0 }) } else { bottom - capacity };
            if y + size > bottom && row_top > start { space = bottom - y; }
        }
        shift += space;
        if first {
            group_shift = shift;
            es.boxes[parent].y += shift;
        } else {
            es.boxes[c].y += shift - group_shift;
            if grouped { es.boxes[parent].h += space; }
        }
        let growth = if parent == band.head || parent == band.foot { 0.0 }
            else { page_cell_breaks(es, c, y + space, edge, capacity) };
        if grouped { es.boxes[parent].h += growth; }
        shift += growth;
        previous = y + space + row.h + growth;
    }
    if lb_cap_b(es, es.boxes[b]) > 0.0 {
        if table.nr > 0 && es.page_boxes[es.trows[table.rows + table.nr - 1]].force_after {
            shift += table_page_edge(es, previous - 0.0001, edge, capacity, height) - previous;
        }
        var c = es.boxes[b].first;
        while c >= 0 {
            if is_caption(es, c) && s_kw(es, es.boxes[c].st, X_CAPTION_SIDE) == W_BOTTOM {
                es.boxes[c].y += shift;
            }
            c = es.boxes[c].next;
        }
    }
    es.boxes[b].h += shift;
    return shift;
}

// Items on a flex line or grid row can break independently. The next line follows
// the furthest margin edge, without realigning the rest of this line.
recursive fn page_flow(es: Es&, b: i64, top: f64, height: f64, parent_width: f64, positioned: bool, prior: bool = false) -> f64 {
    let box = es.boxes[b];
    let parallel = box.kind == BX_FLEX || box.kind == BX_GRID;
    if box.vertical_stack || in_columns(es, b) || box.cut { return 0.0; }
    if box.kind == BX_TABLE {
        let growth = page_table_breaks(es, b, top, height);
        return growth + page_repeat(es, b, top, height);
    }
    let repeated = page_repeat(es, b, top, height);
    // A float-only inline context has no lines to rewrap. Keep its
    // continuous layout, but release a previous float's inset when a
    // continuation begins on a sheet clear of the earlier exclusions.
    if box.ifc && box.fn_ == 0 && box.kind == BX_BLOCK && !positioned && repeated == 0.0 {
        var child = box.first;
        while child >= 0 {
            let f = es.boxes[child];
            if f.out == 1 && f.kind == BX_BLOCK && !f.vertical_stack && !f.cut &&
                child < es.page_boxes.len && es.page_boxes[child].left_exclusion_end > 0.0 &&
                es.page_boxes[child].left_exclusion_end < f.h && s_kw(es, f.st, X_POSITION) == W_STATIC {
                page_float_owner(es, child, child);
            }
            child = f.next;
        }
    }
    if box.ifc && box.kind == BX_BLOCK && !positioned && repeated == 0.0 {
        page_ifc_floats(es, b, b, top, prior);
    }
    if repeated > 0.0 || box.ifc { return repeated; }
    if !parallel && box.kind != BX_BLOCK { return 0.0; }
    var shift = 0.0;
    var line: i64 = -1;
    var row_end = -1.0;
    var previous = top;
    var forced = false;
    var has_previous = false;
    var last_name = -1;
    var extra = 0.0;
    var c = if parallel { es.page_boxes[b].first_item } else { box.first };
    while c >= 0 {
        let x = es.boxes[c];
        let next = if parallel { es.page_boxes[c].next_item } else { x.next };
        if x.out == 1 || x.out == 2 {
            page_float_break(es, b, c, top, shift, has_previous, previous, prior);
            // The floor is relative to the original formatting context.
            // Apply the same pagination shift as to a clearing sibling.
            es.boxes[c].y += shift;
        }
        if x.out != 0 || x.inl { c = next; continue; }
        if parallel {
            let row = es.page_boxes[c];
            if row.line != line {
                shift += extra;
                extra = 0.0;
                if line >= 0 {
                    let edge = top + row_end + shift;
                    let index = page_at(es, edge - 0.0001);
                    let sheet = es.page_sheets[index];
                    let bottom = sheet.top + sheet.h;
                    if forced || row.force_before {
                        shift = bottom - top - row.start;
                        es.page_min_h = max(es.page_min_h, bottom + 1.0);
                    } else {
                        // Discard the part of a gap beyond the page boundary.
                        shift -= max(0.0, row.start - row_end - (bottom - edge));
                    }
                }
                line = row.line;
                row_end = row.end;
                forced = row.force_after;
            }
        }
        let forced_edge = !parallel && has_previous && (forced || es.page_boxes[c].force_before ||
            last_name != es.page_boxes[c].first_name);
        if forced_edge {
            // Break-before and a change of page name cut off preceding
            // floats here. A break-after cuts them off earlier, before
            // any floats between the siblings enter the new fragment.
            if !forced && c < es.page_constraints.len &&
                es.page_constraints[c].has_floats && !es.page_constraints[c].clear_floats {
                es.page_constraints[c].clear_floats = true;
                es.page_settings.changed = true;
            }
            // An absolutely positioned subtree may break internally but
            // cannot change the name selected by normal flow.
            let edge = if positioned {
                let i = page_at(es, previous - 0.0001);
                es.page_sheets[i].top + es.page_sheets[i].h
            } else { page_break_at(es, previous, es.page_boxes[c].first_name) };
            // Keep the new block's collapsed top margin, including negative
            // values that paint back into the previous page.
            let cw = max(0.0, box.w - hedge(es, b));
            let available = if c < es.page_constraints.len { max(0.0, cw + es.page_constraints[c].width_delta) } else { cw };
            shift = edge + laid_top(es, c, available) - top - x.y;
            es.page_min_h = max(es.page_min_h, edge + 1.0);
        }
        let y = top + x.y + shift;
        let keep = page_keep(es, c);
        let extent = page_extent(es, c);
        var moved = 0.0;
        let wrapper = !parallel && x.kind == BX_BLOCK && !x.ifc && x.h <= height;
        let flow = !parallel && !positioned && !x.cut && !x.vertical_stack && !in_columns(es, c);
        let table_child = flow && x.kind == BX_TABLE;
        let ifc_child = flow && x.kind == BX_BLOCK && x.ifc;
        var split = es.page_boxes[c].first_break >= 0.0;
        if keep || wrapper || table_child || x.ifc && bx_b0(es, c) > 0.0 || ifc_child {
            let i = page_at(es, y);
            let page = es.page_sheets[i];
            // A negative margin after a forced break may paint backwards.
            // Avoidance must not discard that margin by moving it again.
            let room = if forced_edge && lb_mt(es, x) < 0.0 { page.h } else { page.top + page.h - y };
            let used = prior && top > page.top || has_previous && previous > max(top, page.top);
            let can_break_oversized = used && y > page.top && room > 0.0;
            // Do not split off just the padding before the first line.
            if extent > room && extent <= page.h && (keep || x.ifc && bx_b0(es, c) > room ||
                wrapper && page_first_kept(es, c, room)) { moved = room; }
            else if !keep && table_child && room > 0.0 &&
                table_first_kept(es, c, room, page.h, height, can_break_oversized) { moved = room; }
            else if !keep && ifc_child && room > 0.0 &&
                ifc_first_kept(es, c, c, room, page.h, can_break_oversized) { moved = room; }
            // An oversized kept block or table cannot honor its own avoid,
            // but breaking before it gives it a full sheet and lets its
            // descendants still keep together.
            if keep && extent > page.h && flow && (x.kind == BX_BLOCK || x.kind == BX_TABLE) &&
                (sizeless(es, c) & 2) == 0 {
                split = true;
                if can_break_oversized && !forced_edge { moved = room; }
            }
        }
        // The viewport for vw/vh stays on the first page. A normal-flow
        // block that starts on a different sheet has the new inline space
        // for its percentage widths, line wrapping and float placement.
        var width = 0.0;
        if !parallel && parent_width > 0.0 && (box.anon || s_auto(es, box.st, X_WIDTH)) {
            let at = page_at(es, y + moved);
            width = es.page_sheets[at].w;
            page_inline_space(es, c, width - parent_width);
        }
        var growth = 0.0;
        // Even a fitting block can contain a float that extends below it.
        if !keep || (split || x.kind == BX_BLOCK) && (sizeless(es, c) & 2) == 0 {
            growth = page_flow(es, c, y + moved, height, width, positioned, prior || has_previous && previous > top);
        }
        es.boxes[c].y = x.y + shift + moved;
        if parallel {
            if moved + growth > 0.0 {
                extra = max(extra, x.y + moved + x.h + growth + lb_mb(es, x) - row_end);
            }
        } else {
            shift += moved + growth;
            previous = y + moved + x.h + growth;
            last_name = es.page_boxes[c].last_name;
            forced = es.page_boxes[c].force_after;
            has_previous = true;
        }
        c = next;
    }
    // A trailing collapsed margin alone must not create another sheet.
    // The root formatting context includes that margin in its auto height.
    if b == es.root_box && has_previous && !parallel && previous > top {
        let index = page_at(es, previous - 0.0001);
        let sheet = es.page_sheets[index];
        let tail = box.h + top + shift - previous - lb_pb(es, box) - lb_bb(es, box);
        if tail > 0.0 && previous + tail > sheet.top + sheet.h {
            shift -= min(tail, previous + tail - sheet.top - sheet.h);
        }
    }
    let delta = shift + extra;
    if delta == 0.0 || (!box.anon && !s_auto(es, box.st, X_HEIGHT)) { return 0.0; }
    es.boxes[b].h = max(0.0, box.h + delta);
    return es.boxes[b].h - box.h;
}
