// Tables: their columns and rows, and the borders their cells share.
import ks_layout;
import ks_grid;

fn table_collapsed(es: const Es&, b: i64) -> bool { return s_kw(es, es.boxes[b].st, X_BORDER_COLLAPSE) == W_COLLAPSE; }
fn table_spacing(es: const Es&, b: i64) -> f64 { if table_collapsed(es, b) { return 0.0; } return s_px(es, es.boxes[b].st, X_BORDER_SPACING); }
fn table_rowspacing(es: const Es&, b: i64) -> f64 { if table_collapsed(es, b) { return 0.0; } return s_px(es, es.boxes[b].st, X_BORDER_SPACING_Y); }
// What a table has in it: es.tinfo's entry for b.
// How the table's axes lie on the page: as they are, or with rows that
// go left (1), go right (2), or go right with their cells upwards (3).
fn table_turn(es: const Es&) -> i64 {
    if es.axis_box < 0 { return 0; }
    if !es.axis_lr { return 1; }
    return if es.axis_sideways { 3 } else { 2 };
}
// Columns that no cell starts in and that are given no width are not there,
// unless something other than a <col> stands for them.
fn table_merge(es: Es&, t: TInfo&) {
    let m = es.gi.len;
    for i in t.nc {
        var there: i64 = 0;
        for k in 2 {
            let x = es.tcols[t.cols + i * 2 + k];
            if x >= 0 && (es.boxes[x].node >= 0 && node_code(es, es.boxes[x].node) != HT_COL && node_code(es, es.boxes[x].node) != HT_COLGROUP || s_pct(es, es.boxes[x].st, X_WIDTH) || !s_auto(es, es.boxes[x].st, X_WIDTH) && s_len(es, es.boxes[x].st, X_WIDTH, 0.0) > 0.0 || s_len(es, es.boxes[x].st, X_MIN_WIDTH, 0.0) > 0.0) { there = 1; }
        }
        es.gi.push(GItem { box: -1, c: 0, r: there, cs: 0, rs: 0 });
    }
    for i in t.cells..t.cells + t.cells_n { es.gi[m + es.tcells[i].c].r = 1; }
    var n: i64 = 0;
    for i in t.nc {
        es.gi[m + i].c = n;
        if es.gi[m + i].r != 0 {
            es.tcols[t.cols + n * 2] = es.tcols[t.cols + i * 2];
            es.tcols[t.cols + n * 2 + 1] = es.tcols[t.cols + i * 2 + 1];
            n += 1;
        }
    }
    if n < t.nc {
        for i in t.cells..t.cells + t.cells_n {
            let g = es.tcells[i];
            let end = if g.c + g.cs < t.nc { es.gi[m + g.c + g.cs].c } else { n };
            es.tcells[i].c = es.gi[m + g.c].c;
            es.tcells[i].locked = g.cs > 1;
            es.tcells[i].cs = max(1, end - es.tcells[i].c);
        }
        t.nc = n;
        es.tcols.resize(t.cols + n * 2);
    }
    es.gi.resize(m);
}
fn table_info(es: Es&, b: i64) -> i64 {
    let had = bx_tbl(es, b);
    if had >= 0 {
        // The borders cells share follow the sides of the present axes.
        if es.tinfo[had].turn != table_turn(es) {
            es.tinfo[had].turn = table_turn(es);
            if table_collapsed(es, b) { table_edges(es, b, had); }
        }
        return had;
    }
    let id = es.tinfo.len;
    bx_set_tbl(es, b, id);
    var t = TInfo { cells: es.tcells.len, rows: es.trows.len };
    for pass in 3 {
        var c = es.boxes[b].first;
        while c >= 0 {
            let x = es.boxes[c];
            let grp = row_pass(es, b, c);
            if grp == pass && x.out < 3 {
                if x.kind == BX_ROW { es.trows.push(c); }
                else if x.kind == BX_GROUP {
                    var r = x.first;
                    while r >= 0 { if es.boxes[r].kind == BX_ROW { es.trows.push(r); } r = es.boxes[r].next; }
                }
            }
            c = x.next;
        }
    }
    t.nr = es.trows.len - t.rows;
    // Later rows only collide with cells spanning into them. Keep those
    // in gi and drop each one as soon as the walk passes its last row.
    let gm = es.gi.len;
    var last: i64 = 0;
    for r in t.nr {
        let row = es.trows[t.rows + r];
        // a cell goes no further down than its group
        if r >= last {
            last = r + 1;
            while last < t.nr && es.boxes[es.trows[t.rows + last]].parent == es.boxes[row].parent { last += 1; }
        }
        var kept = gm;
        for i in gm..es.gi.len {
            let g = es.gi[i];
            if g.r + g.rs > r { es.gi[kept] = g; kept += 1; }
        }
        es.gi.resize(kept);
        var at: i64 = 0;
        var c = es.boxes[row].first;
        while c >= 0 {
            let x = es.boxes[c];
            if x.out < 3 {
                // Only where it starts has to be free: it can cover what
                // comes down from the rows above.
                let cs = lb_cspan(es, x);
                var rs = last - r;
                if lb_rspan(es, x) > 0 { rs = min(lb_rspan(es, x), rs); }
                while !grid_free(es, gm, at, r, 1, 1) { at += 1; }
                let g = GItem { box: c, c: at, r: r, cs: cs, rs: rs };
                es.tcells.push(g);
                if rs > 1 { es.gi.push(g); }
                at += cs;
                t.nc = max(t.nc, at);
            }
            c = x.next;
        }
    }
    es.gi.resize(gm);
    t.cells_n = es.tcells.len - t.cells;
    if es.keeping { keep_cells(es, t); }
    // the columns there are elements for
    t.cols = es.tcols.len;
    var n: i64 = 0;
    var c = es.boxes[b].first;
    while c >= 0 {
        let x = es.boxes[c];
        if x.kind == BX_COL {
            var any = false;
            var k = x.first;
            while k >= 0 { any = true; for i in bx_cspan(es, k) { es.tcols.push(k); es.tcols.push(c); n += 1; } k = es.boxes[k].next; }
            if !any {
                let d = s_kw(es, x.st, X_DISPLAY);
                for i in lb_cspan(es, x) { if d == W_TABLE_COLUMN { es.tcols.push(c); es.tcols.push(-1); } else { es.tcols.push(-1); es.tcols.push(c); } n += 1; }
            }
        }
        c = x.next;
    }
    t.nc = max(t.nc, n);
    for i in n..t.nc { es.tcols.push(-1); es.tcols.push(-1); }
    if s_kw(es, es.boxes[b].st, X_TABLE_LAYOUT) != W_FIXED { table_merge(es, t); }
    t.turn = table_turn(es);
    es.tinfo.push(t);
    if table_collapsed(es, b) { table_edges(es, b, id); }
    return table_again(es, b, id);
}
// Table b was made again, but is as large as it was. It takes the place it had
// in the last layout, so that a page that changes often doesn't run full.
fn table_again(es: Es&, b: i64, id: i64) -> i64 {
    if !es.storing { return id; }
    let at = table_kept(es, b);
    let had: i64 = es.tables_kept[at].info;
    if es.keeping && had >= 0 && had < id && id == es.tinfo.len - 1 {
        let o = es.tinfo[had];
        var t = es.tinfo[id];
        if o.cells_n == t.cells_n && o.nr == t.nr && o.nc == t.nc && (o.eh > 0) == (t.eh > 0) {
            for i in t.cells_n { es.tcells[o.cells + i] = es.tcells[t.cells + i]; }
            for i in t.nr { es.trows[o.rows + i] = es.trows[t.rows + i]; }
            for i in t.nc * 2 { es.tcols[o.cols + i] = es.tcols[t.cols + i]; }
            es.tcells.resize(t.cells); es.trows.resize(t.rows); es.tcols.resize(t.cols);
            t.cells = o.cells; t.rows = o.rows; t.cols = o.cols;
            if t.eh > 0 {
                for i in es.tedge.len - t.ev { es.tedge[o.ev + i] = es.tedge[t.ev + i]; }
                es.tedge.resize(t.ev);
                t.ev = o.ev; t.eh = o.eh;
            }
            es.tinfo[had] = t;
            es.tinfo.resize(id);
            bx_set_tbl(es, b, had);
            return had;
        }
    }
    es.tables_kept[at].info = id as! i32;
    return id;
}
fn table_kept(es: Es&, b: i64) -> i64 {
    while es.table_at.len <= b { es.table_at.push(-1); }
    if es.table_at[b] < 0 { es.table_at[b] = es.tables_kept.len as i32; es.tables_kept.push(TableKept {}); }
    return es.table_at[b];
}
// What is known of a row, on es.rows_kept, or -1.
fn row_kept(es: const Es&, row: i64) -> i64 { return if row < es.row_at.len { es.row_at[row] as i64 } else { -1 }; }
fn row_known(es: Es&, row: i64) -> i64 {
    while es.row_at.len <= row { es.row_at.push(-1); }
    if es.row_at[row] < 0 { es.row_at[row] = es.rows_kept.len as i32; es.rows_kept.push(RowKept {}); }
    return es.row_at[row];
}
// Is only the table itself at work here, with nothing around it that its cells go by?
fn table_alone(es: const Es&) -> bool {
    return es.axis_box < 0 && es.clamp.root < 0 && !es.flow_reuse && !es.paginating && es.col_deep == 0;
}
// Is row `row`, whose cells are es.tcells[i..], one that stayed, with the same cells in it?
fn row_same(es: const Es&, row: i64, i0: i64, end: i64) -> bool {
    let at = row_kept(es, row);
    if at < 0 || !es.keeping || es.boxes[row].made == es.lay_gen { return false; }
    let k = es.rows_kept[at];
    if k.cells < 0 || k.n == 0 || i0 + k.n > end || i0 + k.n < end && es.tcells[i0 + k.n].r == es.tcells[i0].r { return false; }
    for j in k.n {
        let g = es.tcells[i0 + j];
        let c = es.cells_kept[k.cells + j];
        if g.r != es.tcells[i0].r || g.cs != c.cs || g.locked != c.locked { return false; }
    }
    return true;
}
// Room on es.cells_kept for how wide the cells of a row are, es.tcells[i0..]. How they are laid out has to be found again.
fn row_room(es: Es&, row: i64, i0: i64, end: i64) -> i64 {
    let at = row_known(es, row);
    var n: i64 = 1;
    while i0 + n < end && es.tcells[i0 + n].r == es.tcells[i0].r { n += 1; }
    if es.rows_kept[at].cells < 0 || es.rows_kept[at].n != n {
        es.rows_kept[at].cells = es.cells_kept.len as i32;
        es.rows_kept[at].n = n as! i32;
        es.cells_kept.resize(es.cells_kept.len + n, CellKept {});
    }
    es.rows_kept[at].run = -1;
    return es.rows_kept[at].cells;
}

// The number of the layout of table b that is about to begin: that of the last one if it was the same, for the same columns.
fn table_run(es: Es&, b: i64, keep: bool, want: TableKept, m: i64) -> i64 {
    if !keep { if b < es.table_at.len && es.table_at[b] >= 0 { es.tables_kept[es.table_at[b]].run = -1; } return -1; }
    let at = table_kept(es, b);
    let k = es.tables_kept[at];
    let nc: i64 = want.nc;
    var same = k.run >= 0 && k.nc == want.nc && k.cw == want.cw && k.sp == want.sp && k.vs == want.vs && k.known == want.known && k.share == want.share && k.rtl == want.rtl;
    if k.nc != want.nc { es.tables_kept[at].cols = es.cols_kept.len as! i32; es.cols_kept.resize(es.cols_kept.len + nc * 2, 0.0); }
    let from: i64 = es.tables_kept[at].cols;
    for i in nc {
        let c = es.tc[m + i];
        if es.cols_kept[from + i * 2] != c.w || es.cols_kept[from + i * 2 + 1] != c.pos { same = false; }
        es.cols_kept[from + i * 2] = c.w; es.cols_kept[from + i * 2 + 1] = c.pos;
    }
    if same { return k.run; }
    es.table_runs += 1;
    let cols = es.tables_kept[at].cols;
    es.tables_kept[at] = TableKept { info: k.info, run: es.table_runs, cols: cols, nc: want.nc, cw: want.cw, sp: want.sp, vs: want.vs, known: want.known, share: want.share, rtl: want.rtl };
    return es.table_runs;
}
// Are the cells of the row still as that layout left them, in the same columns?
fn row_stays(es: const Es&, row: i64, run: i64, i0: i64) -> bool {
    let k = es.rows_kept[es.row_at[row]];
    if k.run != run { return false; }
    // A cell of several rows that was cut off by the end of them can have more now.
    for j in k.n { if es.cells_kept[k.cells + j].c != es.tcells[i0 + j].c || es.tcells[i0 + j].rs != 1 { return false; } }
    return true;
}

// ------------------------------------------------------------ shared borders
fn edge_rank(es: const Es&, k: i64) -> i64 {
    if k == W_DOUBLE { return 8; }
    if k == W_SOLID { return 7; }
    if k == W_DASHED { return 6; }
    if k == W_DOTTED { return 5; }
    // Sunken sides are drawn as a ridge, raised ones as a groove.
    if k == W_INSET || str_eq_ascii(es, k, "ridge") { return 4; }
    return 2;
}
// What style st has on a side vies for the border at `at`.
fn edge_put(es: Es&, at: i64, st: i64, side: i64) {
    let e = es.tedge[at];
    if e.shut || e.kind == W_HIDDEN { return; }
    let k = s_kw(es, st, X_BORDER_TOP_STYLE + side);
    if k == W_NONE { return; }
    if k == W_HIDDEN { es.tedge[at].kind = k; es.tedge[at].w = 0.0; return; }
    let w = s_px(es, st, X_BORDER_TOP_WIDTH + side);
    let rank = edge_rank(es, k);
    if w < e.w || w == e.w && rank <= e.rank { return; }
    let color = edge_color(es, st, side);
    es.tedge[at] = TEdge { w: w, kind: k, color: color, rank: rank };
}
// A rectangle of a table vies for the borders around it.
fn edge_box(es: Es&, t: const TInfo&, st: i64, c0: i64, c1: i64, r0_: i64, r1: i64, rtl: bool) {
    let start = if rtl { 1 } else { 3 };
    for r in r0_..r1 {
        edge_put(es, t.ev + r * (t.nc + 1) + c0, st, start);
        edge_put(es, t.ev + r * (t.nc + 1) + c1, st, 4 - start);
    }
    for c in c0..c1 {
        edge_put(es, t.eh + r0_ * t.nc + c, st, 0);
        edge_put(es, t.eh + r1 * t.nc + c, st, 2);
    }
}
fn table_edges(es: Es&, b: i64, id: i64) {
    var t = es.tinfo[id];
    t.ev = es.tedge.len;
    for i in t.nr * (t.nc + 1) { es.tedge.push(TEdge {}); }
    t.eh = es.tedge.len;
    for i in (t.nr + 1) * t.nc { es.tedge.push(TEdge {}); }
    es.tinfo[id] = t;
    if t.nr == 0 || t.nc == 0 { return; }
    let rtl = is_rtl(es, b);
    for i in t.cells..t.cells + t.cells_n {
        let g = es.tcells[i];
        for r in g.r..g.r + g.rs { for c in g.c + 1..g.c + g.cs { es.tedge[t.ev + r * (t.nc + 1) + c].shut = true; } }
        for r in g.r + 1..g.r + g.rs { for c in g.c..g.c + g.cs { es.tedge[t.eh + r * t.nc + c].shut = true; } }
    }
    for i in t.cells..t.cells + t.cells_n { let g = es.tcells[i]; if !es.boxes[g.box].anon { edge_box(es, t, es.boxes[g.box].st, g.c, g.c + g.cs, g.r, g.r + g.rs, rtl); } }
    for r in t.nr { let row = es.trows[t.rows + r]; if !es.boxes[row].anon { edge_box(es, t, es.boxes[row].st, 0, t.nc, r, r + 1, rtl); } }
    var r: i64 = 0;
    while r < t.nr {
        let up = es.boxes[es.trows[t.rows + r]].parent;
        var e = r + 1;
        while e < t.nr && es.boxes[es.trows[t.rows + e]].parent == up { e += 1; }
        if up != b && !es.boxes[up].anon { edge_box(es, t, es.boxes[up].st, 0, t.nc, r, e, rtl); }
        r = e;
    }
    for k in 2 {
        var c: i64 = 0;
        while c < t.nc {
            let x = es.tcols[t.cols + c * 2 + k];
            var e = c + 1;
            if k == 1 { while e < t.nc && x >= 0 && es.tcols[t.cols + e * 2 + 1] == x { e += 1; } }
            if x >= 0 { edge_box(es, t, es.boxes[x].st, c, e, 0, t.nr, rtl); }
            c = e;
        }
    }
    if !es.boxes[b].anon { edge_box(es, t, es.boxes[b].st, 0, t.nc, 0, t.nr, rtl); }
    var w: f64[4] = [0.0; 4];
    for c in t.nc { w[0] = max(w[0], es.tedge[t.eh + c].w); w[2] = max(w[2], es.tedge[t.eh + t.nr * t.nc + c].w); }
    for i in t.nr { w[3] = max(w[3], es.tedge[t.ev + i * (t.nc + 1)].w); w[1] = max(w[1], es.tedge[t.ev + i * (t.nc + 1) + t.nc].w); }
    t.bt = w[0] / 2.0; t.bb = w[2] / 2.0;
    t.bl = w[3] / 2.0; t.br = w[1] / 2.0;
    if rtl { let x = t.bl; t.bl = t.br; t.br = x; }
    es.tinfo[id] = t;
}
// The borders a table with shared ones has of its own.
fn table_box_edges(es: Es&, b: i64) {
    let had = bx_tbl(es, b);
    let laid = if had >= 0 { es.tinfo[had] } else { TInfo {} };
    let id = table_info(es, b);
    let t = es.tinfo[id];
    // A container with other axes only asks how wide they are. They stay as
    // the table was laid out with them.
    if had >= 0 { es.tinfo[had] = laid; }
    bx_set_bt(es, b, t.bt); bx_set_br(es, b, t.br); bx_set_bb(es, b, t.bb); bx_set_bl(es, b, t.bl);
    bx_set_pt(es, b, 0.0); bx_set_pr(es, b, 0.0); bx_set_pb(es, b, 0.0); bx_set_pl(es, b, 0.0);
    es.boxes[b].bare = true;
}
fn cell_edges(es: Es&, b: i64, t: const TInfo&, g: const GItem&, cw: f64) {
    box_edges(es, g.box, cw);
    es.boxes[g.box].bare = table_collapsed(es, b);
    if !es.boxes[g.box].bare { return; }
    var w: f64[4] = [0.0; 4];
    for c in g.c..g.c + g.cs { w[0] = max(w[0], es.tedge[t.eh + g.r * t.nc + c].w); w[2] = max(w[2], es.tedge[t.eh + (g.r + g.rs) * t.nc + c].w); }
    for r in g.r..g.r + g.rs { w[3] = max(w[3], es.tedge[t.ev + r * (t.nc + 1) + g.c].w); w[1] = max(w[1], es.tedge[t.ev + r * (t.nc + 1) + g.c + g.cs].w); }
    if is_rtl(es, b) { let x = w[3]; w[3] = w[1]; w[1] = x; }
    bx_set_bt(es, g.box, w[0] / 2.0); bx_set_br(es, g.box, w[1] / 2.0); bx_set_bb(es, g.box, w[2] / 2.0); bx_set_bl(es, g.box, w[3] / 2.0);
}

// ------------------------------------------------------------------ columns
// Shares what is asked for among columns es.tc[m..e], into their w.
fn share_widths(es: Es&, m: i64, e: i64, target: f64) {
    var all_lo = 0.0; var all_pct = 0.0; var all_fixed = 0.0; var all_hi = 0.0;
    var shares = 0.0; var open = 0.0; var open_n: i64 = 0; var empty_n: i64 = 0; var fixed = 0.0;
    for i in m..e {
        let c = es.tc[i];
        let p = if c.pct > 0.0 { max(c.lo, c.pct * target / 100.0 + c.over) } else { c.lo };
        all_lo += c.lo;
        all_pct += p;
        all_fixed += if c.pct > 0.0 { p } else if c.fixed { c.hi } else { c.lo };
        all_hi += if c.pct > 0.0 { p } else { c.hi };
        if c.pct > 0.0 { shares += c.pct * target / 100.0 + c.over; } else if c.fixed { fixed += c.hi; } else if c.hi > 0.0 { open += c.hi; open_n += 1; } else { empty_n += 1; }
    }
    for i in m..e {
        let c = es.tc[i];
        let p = if c.pct > 0.0 { max(c.lo, c.pct * target / 100.0 + c.over) } else { c.lo };
        var w = c.lo;
        if target <= all_lo {}
        else if target < all_pct { if c.pct > 0.0 && all_pct > all_lo { w += (p - c.lo) * (target - all_lo) / (all_pct - all_lo); } }
        else if target < all_fixed { w = p; if c.pct <= 0.0 && c.fixed && all_fixed > all_pct { w += (c.hi - c.lo) * (target - all_pct) / (all_fixed - all_pct); } }
        else if target < all_hi { w = p; if c.pct <= 0.0 { if c.fixed { w = c.hi; } else if all_hi > all_fixed { w += (c.hi - c.lo) * (target - all_fixed) / (all_hi - all_fixed); } } }
        else {
            let more = target - all_hi;
            w = if c.pct > 0.0 { p } else { c.hi };
            if open_n > 0 { if c.pct <= 0.0 && !c.fixed && c.hi > 0.0 { w += more * c.hi / open; } }
            else if empty_n > 0 { if c.pct <= 0.0 && !c.fixed { w += more / (empty_n as f64); } }
            else if fixed > 0.0 { if c.pct <= 0.0 && c.fixed { w += more * c.hi / fixed; } }
            else if shares > 0.0 { if c.pct > 0.0 { w += more * (c.pct * target / 100.0 + c.over) / shares; } }
            else { w += more / ((e - m) as f64); }
        }
        es.tc[i].w = w;
    }
}
recursive fn caption_least(es: Es&, c: i64) -> f64 {
    let mark = es.edges_put.len;
    edges_hold(es, c);
    box_edges(es, c, 0.0);
    let a, _z = intrinsic(es, c);
    let w = a + bx_ml(es, c) + bx_mr(es, c);
    edges_back(es, mark);
    return w;
}
// The least and the most column widths of b's columns, onto es.tc.
recursive fn table_columns(es: Es&, b: i64, id: i64, sp: f64) {
    let t = es.tinfo[id];
    // They don't depend on the room, and a table is measured before its layout.
    let still = table_alone(es);
    let keep = still && es.storing && !table_collapsed(es, b);
    if still && t.asked >= 0 { for i in t.asked..t.asked + t.nc { let c = es.tasked[i]; es.tc.push(c); } return; }
    let m = es.tc.len;
    for i in t.nc {
        var c = TCol {};
        for k in 2 {
            let x = es.tcols[t.cols + i * 2 + 1 - k];
            if x < 0 { continue; }
            let st = es.boxes[x].st;
            let least = width_prop(es, x, X_MIN_WIDTH, -1.0);
            if least > 0.0 { c.lo = max(c.lo, least); c.hi = max(c.hi, least); }
            if s_pct(es, st, X_WIDTH) { c.pct = s_table_pct(es, st, X_WIDTH); }
            else { let w = width_prop(es, x, X_WIDTH, -1.0); if w >= 0.0 { c.hi = max(c.lo, w); c.fixed = true; } }
        }
        es.tc.push(c);
    }
    // a cell at a time, those of fewer columns first
    var span: i64 = 1;
    loop {
        var next: i64 = 100000;
        var r: i64 = -1;
        var known = false;  // is it a row that stayed?
        var slot: i64 = -1; // of its first cell, on es.cells_kept
        var r0: i64 = 0;
        for i in t.cells..t.cells + t.cells_n {
            let g = es.tcells[i];
            if keep && g.r != r {
                r = g.r; r0 = i;
                let row = es.trows[t.rows + r];
                known = row_same(es, row, i, t.cells + t.cells_n);
                slot = if known { es.rows_kept[es.row_at[row]].cells as i64 } else { row_room(es, row, i, t.cells + t.cells_n) };
            }
            if g.cs != span { if g.cs > span { next = min(next, g.cs); } continue; }
            var lo = 0.0;
            var hi = 0.0;
            var fixed = false;
            var pct = 0.0;
            if known {
                let c = es.cells_kept[slot + i - r0];
                lo = c.lo; hi = c.hi; fixed = c.fixed; pct = c.pct;
            } else {
                let mark = es.edges_put.len;
                edges_hold(es, g.box);
                cell_edges(es, b, t, g, 0.0);
                let anon = es.boxes[g.box].anon;
                let st = es.boxes[g.box].st;
                let e = hedge(es, g.box);
                var a = 0.0;
                var z = 0.0;
                if vertical_context(es, g.box) { z = max(0.0, vertical_size(es, g.box, -1.0, -1.0, -1.0) - e); a = z; }
                else {
                    // Pictures take their widths from shares of a cell's height.
                    let ih = es.ih;
                    es.ih = -1.0;
                    if !anon {
                        let h = height_prop(es, g.box, X_HEIGHT, -1.0);
                        if h >= 0.0 { es.ih = max(0.0, h - vedge(es, g.box)); }
                    }
                    a, z = cell_widths(es, g.box);
                    es.ih = ih;
                }
                // Keep the measured advances until the columns are positioned.
                // Rounding up each cell independently shifts later glyphs relative
                // to the same text laid out as one continuous run.
                lo = a + e;
                hi = z + e;
                if !anon {
                    if s_pct(es, st, X_WIDTH) { pct = s_table_pct(es, st, X_WIDTH); }
                    else {
                        let w = width_prop(es, g.box, X_WIDTH, -1.0);
                        if w >= 0.0 { hi = w; fixed = !g.locked; if es.quirks && attr_has(es, es.boxes[g.box].node, atom(es, "nowrap")) { lo = max(lo, hi); } }
                    }
                    let least = width_prop(es, g.box, X_MIN_WIDTH, -1.0);
                    let most = width_prop(es, g.box, X_MAX_WIDTH, -1.0);
                    if most >= 0.0 { lo = min(lo, most); hi = min(hi, most); }
                    if least >= 0.0 { lo = max(lo, least); }
                }
                edges_back(es, mark);
                hi = max(lo, hi);
                if keep { es.cells_kept[slot + i - r0] = CellKept { lo: lo, hi: hi, pct: pct, fixed: fixed, locked: g.locked, c: g.c as! i32, cs: g.cs as! i32 }; }
            }
            if span == 1 {
                let k = m + g.c;
                es.tc[k].lo = max(es.tc[k].lo, lo);
                // a width given in one cell counts, not how wide the others could be
                es.tc[k].hi = if es.tc[k].fixed == fixed { max(es.tc[k].hi, hi) } else if fixed { hi } else { es.tc[k].hi };
                es.tc[k].hi = max(es.tc[k].hi, es.tc[k].lo);
                if fixed { es.tc[k].fixed = true; }
                es.tc[k].pct = max(es.tc[k].pct, pct);
                continue;
            }
            let c0 = m + g.c;
            let c1 = c0 + g.cs;
            let gaps = sp * ((g.cs - 1) as f64);
            if pct > 0.0 {
                var had = 0.0; var rest = 0.0; var n: i64 = 0;
                for k in c0..c1 { if es.tc[k].pct > 0.0 { had += es.tc[k].pct; } else { rest += es.tc[k].hi; n += 1; } }
                if pct > had && n > 0 { for k in c0..c1 { if es.tc[k].pct <= 0.0 { es.tc[k].pct = if rest > 0.0 { (pct - had) * es.tc[k].hi / rest } else { (pct - had) / (n as f64) }; } } }
            }
            share_widths(es, c0, c1, max(0.0, lo - gaps));
            for k in c0..c1 { let w = es.tc[k].w; es.tc[k].lo = max(es.tc[k].lo, w); es.tc[k].hi = max(es.tc[k].hi, w); }
            // columns all of given widths aren't widened for a cell of none
            var loose = fixed;
            for k in c0..c1 { if !es.tc[k].fixed { loose = true; } }
            if !loose { continue; }
            share_widths(es, c0, c1, max(0.0, hi - gaps));
            for k in c0..c1 { let w = es.tc[k].w; es.tc[k].hi = max(es.tc[k].hi, w); }
        }
        if next > 99999 { break; }
        span = next;
    }
    var total = 0.0;
    for k in m..es.tc.len {
        es.tc[k].hi = max(es.tc[k].hi, es.tc[k].lo);
        // no more than there is in all
        es.tc[k].pct = min(es.tc[k].pct, 100.0 - total);
        total += es.tc[k].pct;
    }
    if still {
        es.tinfo[id].asked = es.tasked.len;
        for k in m..es.tc.len { let c = es.tc[k]; es.tasked.push(c); }
    }
}
fn col_collapsed(es: const Es&, t: const TInfo&, c: i64) -> bool {
    for k in 2 {
        let x = es.tcols[t.cols + c * 2 + k];
        if x >= 0 && s_kw(es, es.boxes[x].st, X_VISIBILITY) == W_COLLAPSE { return true; }
    }
    return false;
}
recursive fn table_fixed_least(es: Es&, b: i64) -> f64 {
    if es.axis_box >= 0 && reverse_block_flow(es, b) {
        let o = own_axes(es, b);
        let lo = table_fixed_least(es, b);
        outer_axes(es, b, o);
        return lo;
    }
    let id = table_info(es, b);
    let t = es.tinfo[id];
    let sp = table_spacing(es, b);
    let m = es.tc.len;
    for i in t.nc {
        var c = TCol {};
        for k in 2 {
            let x = es.tcols[t.cols + i * 2 + 1 - k];
            if x < 0 { continue; }
            if !s_pct(es, es.boxes[x].st, X_WIDTH) {
                let w = width_prop(es, x, X_WIDTH, -1.0);
                if w >= 0.0 { c.lo = w; c.fixed = true; }
            }
        }
        es.tc.push(c);
    }
    for i in t.cells..t.cells + t.cells_n {
        let g = es.tcells[i];
        if g.r != 0 || es.boxes[g.box].anon { continue; }
        let gst = es.boxes[g.box].st;
        if s_pct(es, gst, X_WIDTH) { continue; }
        let mark = es.edges_put.len;
        edges_hold(es, g.box);
        cell_edges(es, b, t, g, 0.0);
        let w = width_prop(es, g.box, X_WIDTH, -1.0);
        edges_back(es, mark);
        if w < 0.0 { continue; }
        let one = max(0.0, w - sp * ((g.cs - 1) as f64)) / (g.cs as f64);
        for k in m + g.c..m + g.c + g.cs {
            if !es.tc[k].fixed { es.tc[k].lo = one; es.tc[k].fixed = true; }
        }
    }
    var sum = 0.0;
    var vis: i64 = 0;
    for i in t.nc {
        if col_collapsed(es, t, i) { continue; }
        sum += es.tc[m + i].lo;
        vis += 1;
    }
    es.tc.resize(m);
    let e = hedge(es, b);
    var lo = if vis > 0 { sum + sp * ((vis + 1) as f64) } else { 0.0 };
    var c = es.boxes[b].first;
    while c >= 0 { if is_caption(es, c) { let w = caption_least(es, c); lo = max(lo, w - e); } c = es.boxes[c].next; }
    return lo + e;
}
// Whether columns that ask for a share make a table wider than what's in it.
// What is around a cell, a flex item or a grid item doesn't count that.
fn table_scales(es: const Es&, b: i64) -> bool {
    if es.own_table == b { return true; }
    let how = if es.boxes[b].anon { -1 } else { s_kw(es, es.boxes[b].st, X_WIDTH) };
    if how == W_MIN_CONTENT || how == W_MAX_CONTENT { return false; }
    var c = es.boxes[b].parent;
    while c >= 0 {
        let k = es.boxes[c].kind;
        if k == BX_FLEX || k == BX_GRID || k == BX_ROW { return false; }
        c = es.boxes[c].parent;
    }
    return true;
}
// The least and the most a table is wide inside of its own borders.
recursive fn table_intrinsic(es: Es&, b: i64) -> f64, f64 {
    if es.axis_box >= 0 && reverse_block_flow(es, b) {
        let o = own_axes(es, b);
        let lo, hi = table_intrinsic(es, b);
        outer_axes(es, b, o);
        return lo, hi;
    }
    let id = table_info(es, b);
    let t = es.tinfo[id];
    let sp = table_spacing(es, b);
    let m = es.tc.len;
    var lo = 0.0;
    var hi = 0.0;
    let e = hedge(es, b);
    if t.nc > 0 {
        table_columns(es, b, id, sp);
        var part = 0.0;  // what those with a percentage ask of the whole
        var rest = 0.0;
        var pct = 0.0;
        var endless = false;
        var vis: i64 = 0;
        for i in t.nc {
            if col_collapsed(es, t, i) { continue; }
            let c = es.tc[m + i];
            vis += 1;
            lo += c.lo;
            hi += c.hi;
            if c.pct > 0.0 { part = max(part, c.hi * 100.0 / c.pct); pct += c.pct; } else { rest += c.hi; }
        }
        if pct > 0.0 && table_scales(es, b) { hi = max(hi, part); if rest > 0.0 { if pct < 99.99 { hi = max(hi, rest * 100.0 / (100.0 - pct)); } else { endless = true; } } }
        let gaps = if vis > 0 { sp * ((vis + 1) as f64) } else { 0.0 };
        lo += gaps;
        hi += gaps;
        es.tinfo[id].endless = endless;
        es.tc.resize(m);
    }
    if !es.boxes[b].anon && s_kw(es, es.boxes[b].st, X_TABLE_LAYOUT) == W_FIXED && (s_pct(es, es.boxes[b].st, X_WIDTH) || s_kw(es, es.boxes[b].st, X_WIDTH) == W_MIN_CONTENT) { lo = table_fixed_least(es, b) - e; }
    var c = es.boxes[b].first;
    while c >= 0 { if is_caption(es, c) { let w0 = caption_least(es, c); let w = w0 - e; lo = max(lo, w); hi = max(hi, w); } c = es.boxes[c].next; }
    // A fixed table that is a share of its container's width fills whatever it gets.
    if !es.boxes[b].anon && s_kw(es, es.boxes[b].st, X_TABLE_LAYOUT) == W_FIXED && s_pct(es, es.boxes[b].st, X_WIDTH) { hi = 1.0e6; }
    return lo, max(lo, hi);
}
// Whether a table's columns take their widths without looking at its cells.
fn table_fixed(es: const Es&, b: i64) -> bool {
    if es.boxes[b].anon { return false; }
    let st = es.boxes[b].st;
    return s_kw(es, st, X_TABLE_LAYOUT) == W_FIXED && (!s_auto(es, st, X_WIDTH) || fills_up(s_kw(es, st, X_WIDTH)) || s_kw(es, st, X_WIDTH) == W_MIN_CONTENT);
}
// How little a table's border box may be.
recursive fn table_least(es: Es&, b: i64) -> f64 {
    let st = es.boxes[b].st;
    if table_fixed(es, b) {
        return table_fixed_least(es, b);
    }
    let lo, _hi = table_intrinsic(es, b);
    return lo + hedge(es, b);
}

// --------------------------------------------------------------------- rows
// What GTrack.mink says of a row.
const ROW_GIVEN: i64 = 1;
const ROW_AWAY: i64 = 2;
const ROW_SPAN: i64 = 4;   // a cell of several rows starts in it
// Which of rows es.gt[m..e] a step is about.
const PICK_SPAN: i64 = 0; const PICK_OPEN: i64 = 1; const PICK_EMPTY: i64 = 2; const PICK_EMPTY_OPEN: i64 = 3; const PICK_FULL: i64 = 4;
fn row_short(r: GTrack, whole: f64) -> f64 {
    return if whole < 0.0 || r.limit <= 0.0 { 0.0 } else { max(0.0, r.limit * whole / 100.0 - r.base) };
}
fn row_picked(r: GTrack, what: i64, first: bool, whole: f64) -> bool {
    let empty = r.base <= 0.0;
    let given = (r.mink & ROW_GIVEN) != 0 && (r.limit <= 0.0 || whole >= 0.0);
    if what == PICK_SPAN { return !first && (r.mink & ROW_SPAN) != 0; }
    if what == PICK_OPEN { return !empty && !given; }
    if what == PICK_EMPTY { return empty; }
    if what == PICK_EMPTY_OPEN { return empty && !given; }
    return !empty;
}
// Gives `more` to the picked rows: alike, or by how high they are.
fn rows_share(es: Es&, m: i64, e: i64, more: f64, what: i64, alike: bool, whole: f64) {
    var all = 0.0;
    var last: i64 = -1;
    for i in m..e { if row_picked(es.gt[i], what, i == m, whole) { all += if alike { 1.0 } else { es.gt[i].base }; last = i; } }
    if last < 0 { return; }
    var left = more;
    var part = 0.0;
    // Which rows are picked must not change while they grow.
    for i in m..e { es.gt[i].maxk = if row_picked(es.gt[i], what, i == m, whole) { 1 } else { 0 }; }
    for i in m..e {
        if es.gt[i].maxk == 0 { continue; }
        part = if i == last { left } else { floor(more * (if alike { 1.0 } else { es.gt[i].base }) / all * 64.0) / 64.0 };
        es.gt[i].base += part;
        left -= part;
    }
}
fn rows_any(es: const Es&, m: i64, e: i64, what: i64, whole: f64) -> i64 {
    var n: i64 = 0;
    for i in m..e { if row_picked(es.gt[i], what, i == m, whole) { n += 1; } }
    return n;
}
// Makes rows es.gt[m..e] `tall` in all, for a cell that spans them or for
// their group. Percentages are of `whole`, if that isn't negative.
fn rows_grow(es: Es&, m: i64, e: i64, tall: f64, span: bool, vs: f64, whole: f64) {
    if e <= m { return; }
    var more = tall - vs * ((e - m - 1) as f64);
    for i in m..e { more -= es.gt[i].base; }
    if more <= 0.001 { return; }
    // Percentages first, up to what they ask.
    var short = 0.0;
    for i in m..e { short += row_short(es.gt[i], whole); }
    if short > 0.0 {
        let give = min(short, more);
        for i in m..e {
            let part = give * row_short(es.gt[i], whole) / short;
            es.gt[i].base += part;
        }
        more -= give;
        if more <= 0.001 { return; }
    }
    if span && rows_any(es, m, e, PICK_SPAN, whole) > 0 { rows_share(es, m, e, more, PICK_SPAN, true, whole); return; }
    if rows_any(es, m, e, PICK_OPEN, whole) > 0 { rows_share(es, m, e, more, PICK_OPEN, false, whole); return; }
    let empty = rows_any(es, m, e, PICK_EMPTY, whole);
    if empty == e - m && span { es.gt[e - 1].base += more; return; }
    // What isn't empty has a height given, or it would have taken it.
    if empty > 0 && !span {
        rows_share(es, m, e, more, if rows_any(es, m, e, PICK_EMPTY_OPEN, whole) > 0 { PICK_EMPTY_OPEN } else { PICK_EMPTY }, true, whole);
        return;
    }
    rows_share(es, m, e, more, PICK_FULL, false, whole);
}
fn span_later(a: const GItem&, b: const GItem&) -> bool {
    return a.r + a.rs > b.r + b.rs || a.r + a.rs == b.r + b.rs && a.r < b.r;
}
// The row groups of a table, onto es.tsect. Rows of no group make one together.
fn table_sections(es: Es&, b: i64, t: const TInfo&) {
    for pass in 3 {
        var c = es.boxes[b].first;
        var loose: i64 = -1;
        while c >= 0 {
            let x = es.boxes[c];
            let grp = row_pass(es, b, c);
            if grp == pass && x.out < 3 {
                if x.kind == BX_ROW {
                    if loose < 0 { loose = es.tsect.len; es.tsect.push(TSection { box: -1, r: 0, n: 0, body: true }); }
                    es.tsect[loose].n += 1;
                } else if x.kind == BX_GROUP {
                    loose = -1;
                    var n: i64 = 0;
                    var r = x.first;
                    while r >= 0 { if es.boxes[r].kind == BX_ROW { n += 1; } r = es.boxes[r].next; }
                    var s = TSection { box: c, r: 0, n: n, body: pass == 1 };
                    if !x.anon {
                        if s_pct(es, x.st, X_HEIGHT) { s.kind = 1; s.pct = s_table_pct(es, x.st, X_HEIGHT); }
                        else if !s_auto(es, x.st, X_HEIGHT) { s.kind = 0; s.h = s_len(es, x.st, X_HEIGHT, 0.0); }
                    }
                    es.tsect.push(s);
                }
            }
            c = x.next;
        }
    }
}
// Which rows of a table come first (0) and last (2): the first group of each kind.
fn row_pass(es: Es&, b: i64, c: i64) -> i64 {
    let x = es.boxes[c];
    if x.kind != BX_GROUP || x.anon { return 1; }
    let d = s_kw(es, x.st, X_DISPLAY);
    if d != W_TABLE_HEADER_GROUP && d != W_TABLE_FOOTER_GROUP { return 1; }
    var k = es.boxes[b].first;
    while k != c {
        let y = es.boxes[k];
        if y.kind == BX_GROUP && !y.anon && y.out < 3 && s_kw(es, y.st, X_DISPLAY) == d { return 1; }
        k = y.next;
    }
    return if d == W_TABLE_HEADER_GROUP { 0 } else { 2 };
}
// What grows first has the highest number.
fn section_turn(s: TSection, body: bool) -> i64 {
    if s.body != body { return -1; }
    return if s.kind == 1 { 0 } else { s.kind + 1 };
}
// Makes the groups es.tsect[g0..] `tall` in all, without the spaces around them.
fn sections_grow(es: Es&, g0: i64, tall: f64) {
    var had = 0.0;
    var asked = 0.0;
    var body = false;
    for i in g0..es.tsect.len {
        let s = es.tsect[i];
        had += s.h;
        asked += if s.kind == 1 { max(s.h, s.pct * tall / 100.0) } else { s.h };
        if s.body { body = true; }
    }
    if had >= tall - 0.001 { return; }
    if asked > had + 0.001 {
        let give = min(asked, tall) - had;
        for i in g0..es.tsect.len {
            let s = es.tsect[i];
            if s.kind == 1 { es.tsect[i].h += give * (max(s.h, s.pct * tall / 100.0) - s.h) / (asked - had); }
        }
        had += give;
    }
    let more = tall - had;
    if more <= 0.001 { return; }
    // Groups of no height given first, then bodies before heads and feet.
    var best: i64 = -1;
    for i in g0..es.tsect.len { best = max(best, section_turn(es.tsect[i], body)); }
    var all = 0.0;
    var n: i64 = 0;
    for i in g0..es.tsect.len {
        let s = es.tsect[i];
        if best == section_turn(s, body) { all += s.h; n += 1; }
    }
    for i in g0..es.tsect.len {
        let s = es.tsect[i];
        if best != section_turn(s, body) { continue; }
        es.tsect[i].h += if all > 0.0 { more * s.h / all } else { more / (n as f64) };
    }
}
fn lay_captions(es: Es&, b: i64, y0: f64, bottom: bool) -> f64 {
    let bw = es.boxes[b].w;
    var y = y0;
    var c = es.boxes[b].first;
    while c >= 0 {
        if is_caption(es, c) && (s_kw(es, es.boxes[c].st, X_CAPTION_SIDE) == W_BOTTOM) == bottom {
            box_edges(es, c, bw);
            let w = block_width(es, c, bw);
            lay(es, c, w, -1.0, -1.0);
            es.boxes[c].x = bx_ml(es, c);
            es.boxes[c].y = y + bx_mt(es, c);
            y += es.boxes[c].h + bx_mt(es, c) + bx_mb(es, c);
        }
        c = es.boxes[c].next;
    }
    return y - y0;
}
// How high the captions of table b are, once it has been laid out.
fn table_captions(es: const Es&, b: i64) -> f64 {
    var sum = 0.0;
    var c = es.boxes[b].first;
    while c >= 0 {
        if is_caption(es, c) { sum += es.boxes[c].h + bx_mt(es, c) + bx_mb(es, c); }
        c = es.boxes[c].next;
    }
    return sum;
}
// The baseline of a cell's content: with no line of text in it, the bottom of
// what there is, and -1 for nothing at all.
fn cell_baseline(es: Es&, c: i64) -> f64 {
    let q = es.boxes[c];
    if lb_b0(es, q) >= 0.0 { return lb_b0(es, q); }
    return if lb_cont(es, q) > 0.0 { lb_cont(es, q) + lb_bt(es, q) + lb_pt(es, q) } else { -1.0 };
}
// How high the rows of a cell are together.
fn rows_height(es: const Es&, rt: i64, g: const GItem&, vs: f64) -> f64 {
    var h = 0.0 - vs;
    for k in rt + g.r..rt + g.r + g.rs { if (es.gt[k].mink & ROW_AWAY) == 0 { h += es.gt[k].base + vs; } }
    return max(h, 0.0);
}
// Whether a cell is aligned by its baseline, as with every value a cell doesn't know.
fn cell_on_line(es: const Es&, q: const LBox&) -> bool {
    if q.anon { return true; }
    let va, _free = cell_align(es, q.st);
    return va != W_TOP && va != W_MIDDLE && va != W_BOTTOM;
}
// The vertical-align that a cell's align-content is as good as, if it has one,
// and whether what is too high goes over the top too.
fn cell_align(es: const Es&, st: i64) -> i64, bool {
    let ac = s_kw(es, st, X_ALIGN_CONTENT);
    if ac == W_NORMAL { return s_kw(es, st, X_VERTICAL_ALIGN), false; }
    let free = sv(es, st, X_ALIGN_CONTENT).a == 2.0;
    if ac == W_BASELINE { return W_BASELINE, false; }
    if ac == W_CENTER || ac == W_SPACE_AROUND || ac == W_SPACE_EVENLY { return W_MIDDLE, free; }
    if ac == W_END || ac == W_FLEX_END || ac == W_LAST_BASELINE { return W_BOTTOM, free; }
    return W_TOP, false;
}
// Lays out a cell and says how high it is to be at least. Shares of its height
// aren't known yet: they count as auto, or as nothing for what scrolls.
recursive fn cell_measure(es: Es&, c: i64, w: f64, known: bool, pct_table: bool) -> f64 {
    let x = es.boxes[c];
    let was = es.zero_cell;
    if x.anon || vertical_context(es, c) || es.axis_box >= 0 {
        es.zero_cell = if x.anon && (known || pct_table) { c } else { -1 };
        lay(es, c, w, -1.0, -1.0);
        bx_set_lw(es, c, -1.0);
        es.zero_cell = was;
        return es.boxes[c].h;
    }
    var own = height_prop(es, c, X_HEIGHT, -1.0);
    let share = s_pct(es, x.st, X_HEIGHT);
    es.zero_cell = if known || pct_table || own >= 0.0 { c } else { -1 };
    lay(es, c, w, MEASURE_CONTENT, -1.0);
    bx_set_lw(es, c, -1.0);
    es.zero_cell = was;
    var h = es.boxes[c].h;
    if own >= 0.0 {
        // Quirks mode takes the height of td and th to be that of the border box.
        if es.quirks && !border_sized(es, c) && (is_el(es, x.node, A_TD) || is_el(es, x.node, A_TH)) { own = max(0.0, own - sizing_vedge(es, c)); }
        return max(h, clamp_h(es, c, own, -1.0));
    }
    if share && known && shows_scroll(es, x.st) { h = vedge(es, c); }
    return clamp_h(es, c, h, -1.0);
}
// Lays out a table cw wide and ch high inside (less than 0 if that's not
// known). Returns the height of what is in it, captions and all.
recursive fn lay_table(es: Es&, b: i64, cw: f64, ch0: f64) -> f64 {
    let id = table_info(es, b);
    var t = es.tinfo[id];
    let m = es.tc.len;
    let sp = if t.nc > 0 { table_spacing(es, b) } else { 0.0 };
    let vs = table_rowspacing(es, b);
    let px = inline_origin(es, b);
    let st = es.boxes[b].st;
    let rtl = is_rtl(es, b);
    // Cells that columns can break don't line up by their baselines, though
    // their row has the room for it.
    let lines_up = !column_broken(es, b);
    let cap_t = lay_captions(es, b, 0.0, false);
    bx_set_cap_t(es, b, cap_t);
    let py = cap_t + bx_bt(es, b) + bx_pt(es, b);
    var ch = ch0;
    // a height it is made to have has room for them too
    if ch >= 0.0 && bx_lh(es, b) >= 0.0 { ch = max(0.0, ch - cap_t - lay_captions(es, b, 0.0, true)); }
    if !es.boxes[b].anon && bx_lh(es, b) != MEASURE_CONTENT { let least = height_prop(es, b, X_MIN_HEIGHT, -1.0); if least > 0.0 { ch = max(ch, least - vedge(es, b)); } }
    var vis_cols: i64 = 0;
    for i in t.nc { if !col_collapsed(es, t, i) { vis_cols += 1; } }
    let inner = max(0.0, cw - sp * (if vis_cols > 0 { (vis_cols + 1) as f64 } else { 0.0 }));
    if table_fixed(es, b) {
        for i in t.nc {
            var c = TCol {};
            for k in 2 {
                let x = es.tcols[t.cols + i * 2 + 1 - k];
                if x < 0 { continue; }
                if s_pct(es, es.boxes[x].st, X_WIDTH) { c.pct = s_table_pct(es, es.boxes[x].st, X_WIDTH); c.fixed = false; }
                else { let w = width_prop(es, x, X_WIDTH, -1.0); if w >= 0.0 { c.lo = w; c.hi = w; c.fixed = true; } }
            }
            es.tc.push(c);
        }
        for i in t.cells..t.cells + t.cells_n {
            let g = es.tcells[i];
            if g.r != 0 || es.boxes[g.box].anon { continue; }
            cell_edges(es, b, t, g, max(0.0, cw - 2.0 * sp));
            let gst = es.boxes[g.box].st;
            for k in m + g.c..m + g.c + g.cs {
                if es.tc[k].fixed || es.tc[k].pct > 0.0 { continue; }
                if s_pct(es, gst, X_WIDTH) { es.tc[k].pct = s_table_pct(es, gst, X_WIDTH) / (g.cs as f64); if g.cs == 1 && s_kw(es, gst, X_BOX_SIZING) != W_BORDER_BOX { es.tc[k].over = hedge(es, g.box); } }
                else { let w = width_prop(es, g.box, X_WIDTH, -1.0); if w >= 0.0 { let one = max(0.0, w - sp * ((g.cs - 1) as f64)) / (g.cs as f64); es.tc[k].lo = one; es.tc[k].hi = one; es.tc[k].fixed = true; } }
            }
        }
        share_widths(es, m, es.tc.len, inner);
    } else {
        table_columns(es, b, id, sp);
        if vis_cols < t.nc {
            var full_w = inner;
            for i in t.nc { if col_collapsed(es, t, i) { full_w += es.tc[m + i].hi; } }
            share_widths(es, m, es.tc.len, full_w);
        } else {
            share_widths(es, m, es.tc.len, inner);
        }
    }
    var x = sp;
    for i in t.nc {
        es.tc[m + i].pos = x;
        if !col_collapsed(es, t, i) { x += es.tc[m + i].w + sp; }
    }
    let known = ch0 > 0.0;
    let move = es.cells_move;
    es.cells_move = move || vis_cols < t.nc;
    // row heights, on es.gt; mink: 1 one that is given, 2 a row that is not there
    let rt = es.gt.len;
    for r in t.nr {
        var h = 0.0;
        var given: i64 = 0;
        let row = es.trows[t.rows + r];
        var pct = 0.0;
        let rst = es.boxes[row].st;
        if !es.boxes[row].anon {
            if s_pct(es, rst, X_HEIGHT) { pct = s_table_pct(es, rst, X_HEIGHT); given = ROW_GIVEN; }
            else if !s_auto(es, rst, X_HEIGHT) { h = s_len(es, rst, X_HEIGHT, 0.0); given = 1; }
        }
        es.gt.push(GTrack { mink: given, minv: 0.0, maxk: 0, maxv: 0.0, base: h, limit: pct });
    }
    // Rows that stayed, in columns that are where they were, are as they were laid out.
    let share = !es.boxes[b].anon && s_pct(es, st, X_HEIGHT);
    let keep = es.storing && table_alone(es) && lines_up && !es.cells_move && !table_collapsed(es, b);
    let before = es.table_runs;
    let run = table_run(es, b, keep, TableKept { nc: t.nc as! i32, cw: cw, sp: sp, vs: vs, known: known, share: share, rtl: rtl }, m);
    var r: i64 = -1;
    var stays = false;
    for i in t.cells..t.cells + t.cells_n {
        let g = es.tcells[i];
        if keep && g.r != r {
            r = g.r;
            // The first and the last give the table its baselines.
            let row = es.trows[t.rows + r];
            stays = run <= before && r > 0 && r < t.nr - 1 && row_same(es, row, i, t.cells + t.cells_n) && row_stays(es, row, run, i);
            if !stays && row_kept(es, row) >= 0 { es.rows_kept[es.row_at[row]].run = -1; es.rows_kept[es.row_at[row]].shares = false; }
            if stays {
                let e = es.rows_kept[es.row_at[row]];
                let k = rt + r;
                es.gt[k].mink = es.gt[k].mink | e.given; es.gt[k].limit = max(es.gt[k].limit, e.limit);
                es.gt[k].base = max(es.gt[k].base, e.h); es.gt[k].minv = max(es.gt[k].minv, e.line); es.gt[k].maxv = max(es.gt[k].maxv, e.under);
            }
        }
        if stays { continue; }
        cell_edges(es, b, t, g, max(0.0, cw - 2.0 * sp));
        var w = sp * ((g.cs - 1) as f64);
        for k in m + g.c..m + g.c + g.cs { w += es.tc[k].w; }
        bx_set_lw(es, g.box, -1.0);
        let base = cell_measure(es, g.box, w, known, share);
        let q = es.boxes[g.box];
        let k = rt + g.r;
        if g.rs > 1 { es.gt[k].mink = es.gt[k].mink | ROW_SPAN; }
        es.tcells[i].lo = base;
        if g.rs == 1 {
            let h = base;
            if !q.anon {
                if s_pct(es, q.st, X_HEIGHT) { es.gt[k].limit = max(es.gt[k].limit, s_table_pct(es, q.st, X_HEIGHT)); es.gt[k].mink = es.gt[k].mink | ROW_GIVEN; }
                else if !s_auto(es, q.st, X_HEIGHT) { es.gt[k].mink = es.gt[k].mink | ROW_GIVEN; }
            }
            es.gt[k].base = max(es.gt[k].base, h);
        }
        // Anonymous cells use the initial vertical-align (baseline). A cell
        // of several rows gives the first its baseline, not its depth.
        if cell_on_line(es, q) {
            let line = cell_baseline(es, g.box);
            if line >= 0.0 {
                es.gt[k].minv = max(es.gt[k].minv, min(line, base));
                if g.rs == 1 { es.gt[k].maxv = max(es.gt[k].maxv, min(base, lb_cont(es, q) + vedge(es, g.box)) - line); }
            }
        }
    }
    if keep {
        for r in t.nr {
            let at = row_kept(es, es.trows[t.rows + r]);
            if at < 0 || es.rows_kept[at].run == run { continue; }
            let q = es.gt[rt + r];
            es.rows_kept[at].given = q.mink; es.rows_kept[at].limit = q.limit;
            es.rows_kept[at].h = q.base; es.rows_kept[at].line = q.minv; es.rows_kept[at].under = q.maxv;
        }
    }
    for k in rt..rt + t.nr { es.gt[k].base = max(es.gt[k].base, es.gt[k].minv + es.gt[k].maxv); }
    // Cells of several rows: what ends first, then what is inside of others.
    let spans = es.gi.len;
    for i in t.cells..t.cells + t.cells_n {
        var g = es.tcells[i];
        if g.rs == 1 { continue; }
        es.gi.push(g);
        var k = es.gi.len - 1;
        while k > spans && span_later(es.gi[k - 1], g) { es.gi[k] = es.gi[k - 1]; k -= 1; }
        es.gi[k] = g;
    }
    for i in spans..es.gi.len {
        let g = es.gi[i];
        rows_grow(es, rt + g.r, rt + g.r + g.rs, g.lo, true, vs, -1.0);
    }
    es.gi.resize(spans);
    // The groups, and what the table's own height adds to them. Its spaces
    // are left out of that, also those that a table with no columns or a
    // group with no rows then doesn't have.
    let g0 = es.tsect.len;
    table_sections(es, b, t);
    var at_row: i64 = 0;
    for i in g0..es.tsect.len {
        let s = es.tsect[i];
        es.tsect[i].r = at_row;
        let r0 = rt + at_row;
        at_row += s.n;
        if s.kind == 0 { rows_grow(es, r0, r0 + s.n, s.h, false, vs, s.h); }
        var h = vs * (max(0, s.n - 1) as f64);
        for k in r0..r0 + s.n { h += es.gt[k].base; }
        es.tsect[i].h = max(h, s.h);
    }
    let sections = es.tsect.len - g0;
    if ch > 0.0 && sections > 0 {
        let tall = ch - vs * ((sections + 1) as f64);
        // Rows ask for a part of the table, not only of their group, and
        // heads and feet grow like bodies where no height is given. Chromium
        // does neither, unlike what the tests ask.
        var room = tall;
        for i in g0..es.tsect.len { room -= es.tsect[i].h; }
        for i in g0..es.tsect.len {
            let s = es.tsect[i];
            if s.kind != 2 || s.n == 0 { continue; }
            var short = 0.0;
            var open = s.h > 0.0;
            for k in rt + s.r..rt + s.r + s.n { short += row_short(es.gt[k], tall); if (es.gt[k].mink & ROW_GIVEN) != 0 { open = false; } }
            if open { es.tsect[i].body = true; }
            let give = min(short, room);
            if give <= 0.0 { continue; }
            for k in rt + s.r..rt + s.r + s.n { es.gt[k].base += give * row_short(es.gt[k], tall) / short; }
            es.tsect[i].h += give;
            room -= give;
        }
        sections_grow(es, g0, tall);
        for i in g0..es.tsect.len { let s = es.tsect[i]; rows_grow(es, rt + s.r, rt + s.r + s.n, s.h, false, vs, s.h); }
    }
    // Then the collapsed rows go, and take their height along.
    var gone = false;
    for r in t.nr {
        let row = es.trows[t.rows + r];
        let rpar = es.boxes[row].parent;
        if s_kw(es, es.boxes[row].st, X_VISIBILITY) == W_COLLAPSE || (rpar != b && rpar >= 0 && s_kw(es, es.boxes[rpar].st, X_VISIBILITY) == W_COLLAPSE) {
            es.gt[rt + r].mink = es.gt[rt + r].mink | ROW_AWAY;
            es.gt[rt + r].base = 0.0;
            gone = true;
        }
    }
    let gap = if t.nc > 0 { vs } else { 0.0 };
    var y = if t.nr > 0 { gap } else { 0.0 };
    var after = false;
    for i in g0..es.tsect.len {
        let s = es.tsect[i];
        if s.n > 0 { if after { y += gap; } after = true; }
        es.tsect[i].y = y;
        var end = y;
        var at = y;
        for k in rt + s.r..rt + s.r + s.n {
            es.gt[k].pos = at;
            if (es.gt[k].mink & ROW_AWAY) != 0 { continue; }
            end = at + es.gt[k].base;
            at = end + gap;
        }
        if s.n > 0 { es.tsect[i].h = end - y; }
        y += es.tsect[i].h;
    }
    if after { y += gap; }
    let total = if gone { y } else { max(y, ch) };
    // place groups, rows and cells
    let rw = max(0.0, cw - 2.0 * sp);
    for i in g0..es.tsect.len {
        let s = es.tsect[i];
        if s.box >= 0 {
            es.boxes[s.box].x = px + sp;
            es.boxes[s.box].y = py + s.y;
            es.boxes[s.box].w = if s.n > 0 { rw } else { 0.0 };
            es.boxes[s.box].h = s.h;
            es.boxes[s.box].hid = s_kw(es, es.boxes[s.box].st, X_VISIBILITY) == W_COLLAPSE;
        }
        for r in s.r..s.r + s.n {
            let row = es.trows[t.rows + r];
            es.boxes[row].x = if s.box < 0 { px + sp } else { 0.0 };
            es.boxes[row].y = es.gt[rt + r].pos + (if s.box < 0 { py } else { -s.y });
            es.boxes[row].w = rw;
            es.boxes[row].h = es.gt[rt + r].base;
            es.boxes[row].hid = (es.gt[rt + r].mink & ROW_AWAY) != 0;
        }
    }
    es.tsect.resize(g0);
    for i in t.cells..t.cells + t.cells_n {
        let g = es.tcells[i];
        let q = es.boxes[g.box];
        if !q.pct || !known && (q.anon || s_auto(es, q.st, X_HEIGHT) || s_pct(es, q.st, X_HEIGHT)) { continue; }
        // what is in it may say how much of it to be, now
        if keep && row_kept(es, es.trows[t.rows + g.r]) >= 0 { es.rows_kept[row_kept(es, es.trows[t.rows + g.r])].shares = true; }
        lay(es, g.box, q.w, rows_height(es, rt, g, vs), -1.0);
        bx_set_lw(es, g.box, -1.0);
        let now = es.boxes[g.box];
        if cell_on_line(es, now) { es.gt[rt + g.r].minv = max(es.gt[rt + g.r].minv, cell_baseline(es, g.box)); }
    }
    r = -1;
    stays = false;
    var at: i64 = -1;
    for i in t.cells..t.cells + t.cells_n {
        let g = es.tcells[i];
        if keep && g.r != r {
            r = g.r;
            at = row_kept(es, es.trows[t.rows + r]);
            let q = es.gt[rt + r];
            stays = at >= 0 && es.rows_kept[at].run == run;
            if stays && (es.rows_kept[at].end_h != q.base || es.rows_kept[at].end_line != q.minv || (q.mink & ROW_AWAY) != 0) {
                // The row has another height now, and its cells go by that.
                stays = false;
                for j in i..t.cells + t.cells_n {
                    let c = es.tcells[j];
                    if c.r != r { break; }
                    cell_edges(es, b, t, c, max(0.0, cw - 2.0 * sp));
                    var w = sp * ((c.cs - 1) as f64);
                    for k in m + c.c..m + c.c + c.cs { w += es.tc[k].w; }
                    bx_set_lw(es, c.box, -1.0);
                    let _h = cell_measure(es, c.box, w, known, share);
                }
            }
            if !stays && at >= 0 {
                es.rows_kept[at].run = if (q.mink & ROW_AWAY) != 0 || es.rows_kept[at].shares || es.rows_kept[at].cells < 0 { -1 as i32 } else { run as! i32 };
                es.rows_kept[at].end_h = q.base; es.rows_kept[at].end_line = q.minv;
                let slot: i64 = es.rows_kept[at].cells;
                if slot >= 0 && i + es.rows_kept[at].n <= t.cells + t.cells_n { for j in es.rows_kept[at].n { es.cells_kept[slot + j].c = es.tcells[i + j].c as! i32; } }
            }
        }
        if stays { es.boxes[g.box].laid = es.lay_gen; continue; }
        if at >= 0 && (g.rs > 1 || es.boxes[g.box].pct || vertical_context(es, g.box)) { es.rows_kept[at].run = -1; }
        let h = rows_height(es, rt, g, vs);
        var vis_rows: i64 = 0;
        for k in rt + g.r..rt + g.r + g.rs { if (es.gt[k].mink & ROW_AWAY) == 0 { vis_rows += 1; } }
        let k = rt + g.r;
        let turned = vertical_context(es, g.box);
        if turned && es.boxes[g.box].h != h {
            let w = es.boxes[g.box].w;
            lay(es, g.box, w, h, -1.0);
            bx_set_lw(es, g.box, -1.0);
        }
        let q = es.boxes[g.box];
        let tall = lb_cont(es, q) + vedge(es, g.box);
        var shift = 0.0;
        var least = 0.0;
        if turned { }
        else if q.anon {
            let line = cell_baseline(es, g.box);
            if lines_up && line >= 0.0 { shift = es.gt[k].minv - line; }
        } else {
            let va, free = cell_align(es, q.st);
            if free { least = -1.0e9; }
            if va == W_MIDDLE { shift = (h - tall) / 2.0; }
            else if va == W_BOTTOM { shift = h - tall; }
            else if va != W_TOP {
                let line = cell_baseline(es, g.box);
                if lines_up && line >= 0.0 { shift = es.gt[k].minv - line; }
            }
        }
        shift = max(least, shift);
        bx_set_cdy(es, g.box, shift);
        if lb_b0(es, q) >= 0.0 {
            bx_set_b0(es, g.box, lb_b0(es, q) + shift);
        }
        // Both outer baselines come from row baselines, not from the
        // last text line in a cell. In the absence of baseline-aligned
        // cells use the lowest content edge in the row.
        if g.r == 0 || g.r == t.nr - 1 {
            let base = if es.gt[k].minv > 0.0 || es.gt[k].maxv > 0.0 { es.gt[k].minv }
                else if (es.gt[k].mink & ROW_AWAY) != 0 { 0.0 }
                else { max(0.0, es.gt[k].base - lb_bb(es, q) - lb_pb(es, q)) };
            let line = py + es.gt[k].pos + base;
            if g.r == 0 { bx_set_b0(es, b, max(line, bx_b0(es, b))); }
            if g.r == t.nr - 1 { bx_set_b1(es, b, max(line, bx_b1(es, b))); }
        }
        // Collapse columns intersecting this cell.
        var vis_w = 0.0;
        var vis_c: i64 = 0;
        var lead_hid = 0.0;
        var seen_vis = false;
        var any_hid = false;
        for col in g.c..g.c + g.cs {
            if col_collapsed(es, t, col) {
                any_hid = true;
                if !seen_vis { lead_hid += es.tc[m + col].w; }
            } else {
                seen_vis = true;
                if vis_c > 0 { vis_w += sp; }
                vis_w += es.tc[m + col].w;
                vis_c += 1;
            }
        }
        if any_hid {
            es.boxes[g.box].w = vis_w;
            if lead_hid > 0.0 && vis_c > 0 {
                // Shift laid-out fragments and child boxes past the collapsed leading columns.
                for fi in es.boxes[g.box].f0..es.boxes[g.box].f0 + es.boxes[g.box].fn_ { es.frags[fi].x -= lead_hid; }
                var chb = es.boxes[g.box].first;
                while chb >= 0 { es.boxes[chb].x -= lead_hid; chb = es.boxes[chb].next; }
            }
        }
        es.boxes[g.box].h = h;
        es.boxes[g.box].x = es.tc[m + g.c].pos - sp;
        if rtl { es.boxes[g.box].x = rw - (es.tc[m + g.c].pos - sp) - es.boxes[g.box].w; }
        es.boxes[g.box].y = 0.0;
        es.boxes[g.box].hid = vis_rows == 0 || (any_hid && vis_c == 0);
        if !es.boxes[g.box].hid && (vs + sp > 0.0 || !table_collapsed(es, b)) {
            let s, _w = kept_of(es, q.st, "empty-cells", "empty-cells", "empty-cells", true);
            if s >= 0 && str_eq_ascii(es, s, "hide") && lb_cont(es, q) <= 0.0 && q.fn_ == 0 { es.boxes[g.box].hid = true; }
        }
    }
    // a row of no cells still has a baseline, its top
    if t.nr > 0 && es.boxes[es.trows[t.rows]].first < 0 { bx_set_b0(es, b, py + es.gt[rt].pos); }
    if t.nr > 0 && es.boxes[es.trows[t.rows + t.nr - 1]].first < 0 { bx_set_b1(es, b, py + es.gt[rt + t.nr - 1].pos); }
    // and its columns
    let deep = max(0.0, total - 2.0 * vs);
    for k in 2 {
        var c: i64 = 0;
        while c < t.nc {
            let x = es.tcols[t.cols + c * 2 + 1 - k];
            var e = c + 1;
            while e < t.nc && x >= 0 && es.tcols[t.cols + e * 2 + 1 - k] == x { e += 1; }
            if x >= 0 {
                let a = es.tc[m + c].pos;
                var w = 0.0;
                var vc: i64 = 0;
                for col in c..e {
                    if !col_collapsed(es, t, col) {
                        if vc > 0 { w += sp; }
                        w += es.tc[m + col].w;
                        vc += 1;
                    }
                }
                var left = px + a;
                if rtl { left = px + cw - a - w; }
                let up = es.boxes[x].parent;
                es.boxes[x].x = left; es.boxes[x].y = py + vs; es.boxes[x].w = w; es.boxes[x].h = deep;
                if up != b { es.boxes[x].x -= es.boxes[up].x; es.boxes[x].y -= es.boxes[up].y; }
            }
            c = e;
        }
    }
    if table_collapsed(es, b) {
        t.lines = es.tlines.len;
        for c in t.nc + 1 {
            var at = 0.0;
            if c < t.nc { at = es.tc[m + c].pos; }
            else if t.nc > 0 {
                var lc = t.nc - 1;
                while lc >= 0 && col_collapsed(es, t, lc) { lc -= 1; }
                if lc >= 0 { at = es.tc[m + lc].pos + es.tc[m + lc].w; }
            }
            es.tlines.push(if rtl { px + cw - at } else { px + at });
        }
        for r in t.nr + 1 { es.tlines.push(py + (if r < t.nr { es.gt[rt + r].pos } else { y })); }
        es.tinfo[id] = t;
    }
    es.cells_move = move;
    es.gt.resize(rt);
    es.tc.resize(m);
    let end = py + total + bx_pb(es, b) + bx_bb(es, b);
    let cap_b = lay_captions(es, b, end, true);
    bx_set_cap_b(es, b, cap_b);
    return cap_t + total + cap_b;
}

// ----------------------------------------------------------------- painting
// The table with shared borders that box b is, or is a part of, or -1.
fn shared_table(es: const Es&, b: i64) -> i64 {
    var tb = b;
    while tb >= 0 && es.boxes[tb].kind != BX_TABLE {
        let k = es.boxes[tb].kind;
        if k != BX_ROW && k != BX_GROUP && !is_cell(es, tb) || tb != b && k != BX_ROW && k != BX_GROUP { return -1; }
        tb = es.boxes[tb].parent;
    }
    return if tb >= 0 && table_collapsed(es, tb) && bx_tbl(es, tb) >= 0 { tb } else { -1 };
}
// The borders the cells of table b share.
// For a part of a table, only those around it.
fn draw_shared(es: Es&, part: i64) {
    let b = shared_table(es, part);
    if b < 0 { return; }
    let q = es.boxes[b];
    if lb_tbl(es, q) < 0 { return; }
    let t = es.tinfo[lb_tbl(es, q)];
    if t.nr == 0 || t.nc == 0 || t.lines < 0 { return; }
    set_clip(es, q.clip);
    if lb_sl_n(es, q) <= 1 { shared_lines(es, b, part, 0.0, 0.0); return; }
    // In columns each of them has the lines that are in it.
    for i in lb_sl(es, q)..lb_sl(es, q) + lb_sl_n(es, q) {
        let s = es.slices[i];
        set_clip(es, q.clip);
        es.cx0 = max(es.cx0, r0(dev_x(es, q.ax + s.x)) as! i64);
        es.cy0 = max(es.cy0, r0(dev_y(es, q.ay + s.y)) as! i64);
        es.cx1 = min(es.cx1, r0(dev_x(es, q.ax + s.x + s.w)) as! i64);
        es.cy1 = min(es.cy1, r0(dev_y(es, q.ay + s.y + s.h)) as! i64);
        if es.cx1 <= es.cx0 || es.cy1 <= es.cy0 { continue; }
        let dx, dy = slice_shift(s, q.vertical_stack);
        shared_lines(es, b, part, dx, dy);
    }
    set_clip(es, q.clip);
}
fn shared_lines(es: Es&, b: i64, part: i64, dx: f64, dy: f64) {
    let q = es.boxes[b];
    let t = es.tinfo[lb_tbl(es, q)];
    let ky = t.lines + t.nc + 1;
    // In columns the box is around all of its pieces.
    let cut = lb_sl_n(es, q) > 1;
    let deep = if cut { es.slices[lb_sl(es, q)].all } else { q.w };
    let wide_h = if cut { es.slices[lb_sl(es, q)].h } else { q.h };
    let wide = t.nc + 1;
    var r_lo: i64 = 0; var r_hi = t.nr;
    var c_lo: i64 = 0; var c_hi = t.nc;
    if part != b {
        r_lo = t.nr; r_hi = 0; c_lo = t.nc; c_hi = 0;
        // Parts come in order: look on from where the last one was found.
        var found = false;
        for step in t.cells_n {
            let i = t.cells + (es.shared_hint + step) % t.cells_n;
            let g = es.tcells[i];
            let up = es.boxes[g.box].parent;
            if g.box != part && up != part && es.boxes[up].parent != part {
                if found && i > t.cells { es.shared_hint = i - t.cells; break; }
                continue;
            }
            found = true;
            r_lo = min(r_lo, g.r); r_hi = max(r_hi, g.r + g.rs);
            c_lo = min(c_lo, g.c); c_hi = max(c_hi, g.c + g.cs);
        }
    }
    for turn in 2 {
        for r in r_lo..r_hi + 1 - turn {
            for c in c_lo..c_hi + turn {
                let at = if turn == 0 { t.eh + r * t.nc + c } else { t.ev + r * wide + c };
                let e = es.tedge[at];
                if e.w <= 0.0 || e.kind == W_HIDDEN || e.shut { continue; }
                // how wide what it meets at either end is
                var meets: f64[2] = [0.0; 2];
                for k in 2 {
                    var w = 0.0;
                    if turn == 0 {
                        let line = c + k;
                        if r > 0 { w = max(w, es.tedge[t.ev + (r - 1) * wide + line].w); }
                        if r < t.nr { w = max(w, es.tedge[t.ev + r * wide + line].w); }
                    } else {
                        let line = r + k;
                        if c > 0 { w = max(w, es.tedge[t.eh + line * t.nc + c - 1].w); }
                        if c < t.nc { w = max(w, es.tedge[t.eh + line * t.nc + c].w); }
                    }
                    meets[k] = if e.w > w || turn == 0 && e.w == w { w / 2.0 } else { 0.0 - w / 2.0 };
                    if turn == 0 && k == 0 && c > 0 && es.tedge[t.eh + r * t.nc + c - 1].w >= e.w { meets[k] = 0.0 - w / 2.0; }
                }
                var x0 = es.tlines[t.lines + c];
                var y0 = es.tlines[ky + r];
                var x1 = x0;
                var y1 = y0;
                if turn == 0 {
                    x1 = es.tlines[t.lines + c + 1];
                    if x1 < x0 { let z = x0; x0 = x1; x1 = z; let y = meets[0]; meets[0] = meets[1]; meets[1] = y; }
                    x0 -= meets[0]; x1 += meets[1];
                    y0 -= e.w / 2.0; y1 += e.w / 2.0;
                } else {
                    y1 = es.tlines[ky + r + 1];
                    if y1 - y0 < 0.001 { continue; }
                    y0 -= meets[0]; y1 += meets[1];
                    x0 -= e.w / 2.0; x1 += e.w / 2.0;
                }
                let across = (turn == 0) != (t.turn != 0);
                if t.turn != 0 {
                    let left = if t.turn == 1 { deep - y1 } else { y0 };
                    let top = if t.turn == 3 { wide_h - x1 } else { x0 };
                    let w = y1 - y0;
                    y1 = top + x1 - x0; y0 = top;
                    x0 = left; x1 = left + w;
                }
                x0 += q.ax + dx; x1 += q.ax + dx;
                y0 += q.ay + dy; y1 += q.ay + dy;
                let ax = r0(dev_x(es, x0)); let ay = r0(dev_y(es, y0));
                var bx = r0(dev_x(es, x1)); var by = r0(dev_y(es, y1));
                let fat = max(1.0, floor(e.w * es.p_s));
                if across { by = ay + fat; } else { bx = ax + fat; }
                // sunken sides make a ridge, raised ones a groove
                var kind = e.kind;
                if kind == W_INSET { kind = atom(es, "ridge"); } else if kind == W_OUTSET { kind = atom(es, "groove"); }
                if es.record_spans {
                    if es.cm_on || kind != W_SOLID || (e.color & 255) != 255 { es.span_failed = true; return; }
                    if by > (es.cy0 as f64) && ay < (es.cy1 as f64) && bx > (es.cx0 as f64) && ax < (es.cx1 as f64) {
                        span_add(es, InkRect { x: max(es.cx0, floor(ax) as! i64), y: max(es.cy0, floor(ay) as! i64),
                            end: min(es.cx1, ceil_f(bx) as! i64), bottom: min(es.cy1, ceil_f(by) as! i64) }, e.color, -1, 0);
                    }
                    continue;
                }
                draw_side(es, ax, ay, bx, by, kind, e.color, 1.0, across);
            }
        }
    }
}
