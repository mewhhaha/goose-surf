// What <use> elements show: a copy of the element they refer to, in a tree of
// its own below each of them. The rules of the original's tree style a copy,
// but it has no parents that a selector could see. It has its own transitions
// and is hovered by itself. The page's scripts never get to see one.
import ks_draw;
import ks_svg;

const MOST_COPIED: i64 = 200000;

// The element in the page that node n is a copy of, or n itself.
fn original(es: const Es&, n: i64) -> i64 { let f = nd_from(es, n); return if f >= 0 { f } else { n }; }
// The tree whose rules and ids count in tree `root`.
fn rule_tree(es: const Es&, root: i64) -> i64 {
    if es.use_nodes.len == 0 || es.nodes[root].kind != NK_FRAGMENT { return root; }
    let c = es.nodes[root].first;
    return if c >= 0 && nd_from(es, c) >= 0 { node_root(es, nd_from(es, c)) } else { root };
}
fn rule_root(es: const Es&, n: i64) -> i64 { return rule_tree(es, node_root(es, n)); }
// The <use> that a script would see in the place of n.
fn use_around(es: const Es&, n: i64) -> i64 {
    var c = n;
    while c >= 0 && nd_from(es, c) >= 0 { c = nd_host(es, node_root(es, c)); }
    return c;
}
// The root of what <use> element n shows, or -1.
fn use_shown(es: const Es&, n: i64) -> i64 {
    let tree = nd_copy(es, n);
    return if tree >= 0 { es.nodes[tree].first as i64 } else { -1 };
}

fn copy_attrs(es: Es&, from: i64, to: i64) {
    var last: i64 = -1;
    var a: i64 = es.nodes[from].attr;
    while a >= 0 {
        var it = es.attrs[a];
        a = it.next;
        it.next = -1;
        let at = attr_new(es, it);
        if last < 0 { es.nodes[to].attr = at as i32; } else { es.attrs[last].next = at as i32; }
        last = at;
    }
}
fn copy_fits(es: const Es&, a: i64, b: i64) -> bool {
    var x: i64 = es.nodes[a].attr;
    var y: i64 = es.nodes[b].attr;
    while x >= 0 && y >= 0 {
        let p = es.attrs[x]; let q = es.attrs[y];
        if p.name != q.name || p.ns != q.ns || p.resolved != q.resolved || p.val != q.val && !str_eq(es, p.val, q.val) { return false; }
        x = p.next; y = q.next;
    }
    return x < 0 && y < 0;
}
// Copies skip the usual notes of a change: ids in them name nothing, and no
// one watches them.
fn copy_link(es: Es&, parent: i64, n: i64) {
    let last: i64 = es.nodes[parent].last;
    es.nodes[n].parent = parent as i32;
    es.nodes[n].prev = last as i32;
    if last >= 0 { es.nodes[last].next = n as i32; } else { es.nodes[parent].first = n as i32; }
    es.nodes[parent].last = n as i32;
}
fn copied_kind(es: const Es&, n: i64) -> bool { return es.nodes[n].kind == NK_ELEMENT || is_text(es.nodes[n].kind); }
fn next_copied(es: const Es&, n: i64) -> i64 {
    var c = n;
    while c >= 0 && !copied_kind(es, c) { c = es.nodes[c].next; }
    return c;
}
recursive fn copy_tree(es: Es&, from: i64, depth: i64) -> i64 {
    let src = es.nodes[from];
    let n = node_new(es, src.kind, src.name);
    es.nodes[n].ns = src.ns;
    es.nodes[n].data = src.data;
    es.nodes[n].state = src.state;
    nd_set_from(es, n, from);
    es.use_count += 1;
    if src.kind != NK_ELEMENT { return n; }
    copy_attrs(es, from, n);
    if depth > 200 { return n; }
    var c = next_copied(es, src.first);
    while c >= 0 && es.use_count < MOST_COPIED {
        let k = copy_tree(es, c, depth + 1);
        copy_link(es, n, k);
        c = next_copied(es, es.nodes[c].next);
    }
    return n;
}
// Brings copy n up to date with its original. Did it change?
recursive fn copy_again(es: Es&, from: i64, n: i64, depth: i64) -> bool {
    var changed = es.use_moved.count > 0 && es.use_moved.contains(from);
    es.nodes[n].state = es.nodes[from].state;
    if es.nodes[from].kind != NK_ELEMENT {
        if es.nodes[n].data != es.nodes[from].data { es.nodes[n].data = es.nodes[from].data; return true; }
        return changed;
    }
    if !copy_fits(es, from, n) {
        var a: i64 = es.nodes[n].attr;
        while a >= 0 {
            let next: i64 = es.attrs[a].next;
            es.attrs[a] = DAttr { name: -1, val: -1, next: es.free_attr as i32 };
            es.free_attr = a;
            a = next;
        }
        es.nodes[n].attr = -1;
        es.nodes[n].csrc = -1;
        copy_attrs(es, from, n);
        changed = true;
    }
    if depth > 200 { return changed; }
    var c = next_copied(es, es.nodes[from].first);
    var k: i64 = es.nodes[n].first;
    while c >= 0 && k >= 0 && nd_from(es, k) == c && es.nodes[k].name == es.nodes[c].name && es.nodes[k].ns == es.nodes[c].ns && es.nodes[k].kind == es.nodes[c].kind {
        if copy_again(es, c, k, depth + 1) { changed = true; }
        c = next_copied(es, es.nodes[c].next);
        k = es.nodes[k].next;
    }
    if c < 0 && k < 0 { return changed; }
    // From here on the children are others.
    if k >= 0 {
        let before: i64 = es.nodes[k].prev;
        if before >= 0 { es.nodes[before].next = -1; } else { es.nodes[n].first = -1; }
        es.nodes[n].last = before as i32;
        while k >= 0 { let next: i64 = es.nodes[k].next; es.nodes[k].parent = -1; es.nodes[k].prev = -1; es.nodes[k].next = -1; k = next; }
    }
    while c >= 0 && es.use_count < MOST_COPIED {
        let x = copy_tree(es, c, depth + 1);
        copy_link(es, n, x);
        c = next_copied(es, es.nodes[c].next);
    }
    return true;
}
// Is element t, or a copy of it, around <use> element n? Others around it of
// the same document with the id of t count as well, like in Chromium.
fn use_loops(es: const Es&, n: i64, t: i64) -> bool {
    let id = attr_get_ns0(es, t, A_ID);
    let doc = node_outer_root(es, t);
    var c = n;
    var levels: i64 = 0;
    while c >= 0 {
        if c == t || nd_from(es, c) == t { return true; }
        if id >= 0 && c != n && es.nodes[c].kind == NK_ELEMENT {
            let other = attr_get_ns0(es, c, A_ID);
            if other >= 0 && (other == id || str_eq(es, other, id)) && node_outer_root(es, original(es, c)) == doc { return true; }
        }
        let p: i64 = es.nodes[c].parent;
        if p >= 0 { c = p; } else { c = nd_host(es, c); levels += 1; if levels > 40 { return true; } }
    }
    return false;
}
// What <use> element n refers to: an element, or -1. Asks for the file it is in.
fn use_target(es: Es&, n: i64) -> i64 {
    var a = svg_attr(es, n, atom(es, "href"));
    if a < 0 { a = attr_get(es, n, atom(es, "xlink:href")); }
    if a < 0 { return -1; }
    let s = es.strs[a];
    var lo = s.start; var hi = s.start + s.len;
    while lo < hi && is_css_space(es.units[lo] as i64) { lo += 1; }
    while hi > lo && is_css_space(es.units[hi - 1] as i64) { hi -= 1; }
    if lo == hi { return -1; }
    if es.units[lo] as i64 == '#' { nd_set_said(es, n, -1); return svg_named(es, n, lo, hi, true); }
    if node_outer_root(es, n) != es.doc { return -1; }
    let i = css_resource(es, lo, hi, IMG_USE, dict_or(es.use_base, rule_root(es, n), -1));
    if es.cssi[i].how < 2 { return -1; }
    let t = if es.cssi[i].how == 2 { es.cssi[i].node } else { -1 };
    if nd_said(es, n) != i {
        nd_set_said(es, n, i);
        if nd_from(es, n) < 0 { es.use_told.push(n); es.use_told.push(if t >= 0 { 1 } else { 0 }); }
    }
    return t;
}
fn use_sync(es: Es&, n: i64) {
    var t = use_target(es, n);
    if t >= 0 && (es.nodes[t].ns != 1 || es.use_count >= MOST_COPIED || use_loops(es, n, t)) { t = -1; }
    if t >= 0 && node_outer_root(es, n) == es.doc && node_outer_root(es, t) != es.doc {
        let root = node_root(es, t);
        if !es.use_files.contains(root) { es.use_files.insert(root, 1); es.use_roots.push(root); es.sd_full = true; }
    }
    let tree = nd_copy(es, n);
    let c = if tree >= 0 { es.nodes[tree].first as i64 } else { -1 };
    if t < 0 {
        if tree < 0 { return; }
        nd_set_host(es, tree, -1);
        nd_set_copy(es, n, -1);
    } else if c >= 0 && nd_from(es, c) == t && es.nodes[c].name == es.nodes[t].name {
        if !copy_again(es, t, c, 0) { return; }
    } else {
        if tree >= 0 { nd_set_host(es, tree, -1); }
        let fresh = node_new(es, NK_FRAGMENT, atom(es, "#document-fragment"));
        nd_set_host(es, fresh, n);
        nd_set_copy(es, n, fresh);
        let k = copy_tree(es, t, 0);
        copy_link(es, fresh, k);
    }
    style_mark(es, n);
    es.flow_ver = -1;
    es.raster_ver = -1;
}
// Forgets the files that no <use> shows any more, and their styles.
fn use_roots_prune(es: Es&) {
    var shown = dictionary<i64, i64> {};
    for n in es.use_nodes {
        let tree = nd_copy(es, n);
        if tree >= 0 && es.nodes[tree].first >= 0 { shown.insert(node_root(es, nd_from(es, es.nodes[tree].first)), 1); }
    }
    var keep: i64 = 0;
    for i in es.use_roots.len {
        let root = es.use_roots[i];
        if !shown.contains(root) { es.use_files.remove(root); es.sd_full = true; continue; }
        es.use_roots[keep] = root;
        keep += 1;
    }
    es.use_roots.resize(keep);
}
// Makes and updates the copies below the <use> elements of a document. Those
// inside of a copy come later in the list than what they are in.
fn uses_sync(es: Es&, doc: i64) {
    if es.use_synced == es.use_ver && es.use_doc == doc && !es.sd_full && es.use_moved.count == 0 { return; }
    es.use_count = 0;
    var i: i64 = 0;
    var keep: i64 = 0;
    while i < es.use_nodes.len {
        let n = es.use_nodes[i] as i64;
        let there = es.nodes[n].kind == NK_ELEMENT && es.nodes[n].name == A_USE && nd_use_at(es, n) == i;
        i += 1;
        if !there { continue; }
        if keep != i - 1 { es.use_nodes[keep] = n as i32; nd_set_use_at(es, n, keep); }
        keep += 1;
        if es.nodes[n].ns == 1 && node_outer_root(es, n) == doc { use_sync(es, n); }
    }
    es.use_nodes.resize(keep);
    if es.use_roots.len > 0 { use_roots_prune(es); }
    es.use_moved.clear();
    es.use_synced = es.use_ver; es.use_doc = doc;
}
