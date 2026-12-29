// tools/perf/memory: what holds memory, printed with Kitesurf.getMemoryStats.
extern fn ks_mp_memory(i: i64, what: i64) -> i64;
fn mp_out(es: Es&, s: const u8[:]) { es.out.append(s); }
fn mp_int(es: Es&, n: i64) { format(es.out, n); }
fn mp_size(es: Es&, name: const u8[:], n: i64, each: i64) {
    if n == 0 { return; }
    mp_out(es, "\""); mp_out(es, name); mp_out(es, "\":["); mp_int(es, n); mp_out(es, ","); mp_int(es, n * each); mp_out(es, "],");
}
fn mp_own(es: const Es&, own: u8[>..]&, id: i64, who: u8) {
    if id >= 0 && id < own.len && own[id] == 0 { own[id] = who; }
}
fn mp_own_pv(es: const Es&, own: u8[>..]&, u: u64) {
    if pv_k(u) == VK_STR { mp_own(es, own, pv_r(u), 4); }
}
fn mp_ints(es: Es&, a: const i64[:]) {
    mp_out(es, "[");
    for i in a.len { if i > 0 { mp_out(es, ","); } mp_int(es, a[i]); }
    mp_out(es, "]");
}
// Who refers to each string. The first of these wins: 1 built in, 2 DOM text,
// 3 attributes, 4 JavaScript values, 5 CSS, 6 names, 7 collectable and not
// referred to by any of these, 8 the same but never looked at by the
// collector, 9 a free place.
fn mp_strings(es: Es&) {
    var own: u8[>..] = [];
    own.resize(es.strs.len, 0);
    for i in own.len {
        if i < es.mp_base_strs { own[i] = 1; }
        else if es.strs[i].chain == -3 { own[i] = 9; }
    }
    for d in es.nodes { if d.kind != 0 { mp_own(es, own, d.data, 2); } }
    for a in es.attrs { if a.name >= 0 { mp_own(es, own, a.val, 3); mp_own(es, own, a.resolved, 3); } }
    for i in es.objs.len {
        let o = es.objs[i];
        if o.cls < 0 { continue; }
        mp_own_pv(es, own, o.pv);
        if o.cls == OC_REGEXP { mp_own(es, own, o.a, 4); }
        for k in min(o.el_len as i64, o.el_cap as i64) { mp_own_pv(es, own, es.els[(o.el_start as i64) + k]); }
    }
    for p in es.props { mp_own_pv(es, own, p.v); }
    for v in es.env_vals { mp_own_pv(es, own, v); }
    for e in es.mapents { if e.live { mp_own_pv(es, own, e.key); mp_own_pv(es, own, e.v); } }
    for v in es.consts { mp_own_pv(es, own, v); }
    for v in es.handles { if v.k == VK_STR { mp_own(es, own, v.r, 4); } }
    for v in es.saved_stack { if v.k == VK_STR { mp_own(es, own, v.r, 4); } }
    for id in es.script_literals { mp_own(es, own, id, 4); }
    for d in es.decls { mp_own(es, own, d.v.s, 5); mp_own(es, own, d.v.source, 5); mp_own(es, own, d.base, 5); }
    for b in es.lazy_decls { mp_own(es, own, b.text, 5); mp_own(es, own, b.base, 5); }
    for v in es.cvals { mp_own(es, own, v.s, 5); mp_own(es, own, v.source, 5); }
    for id in es.sel_names { mp_own(es, own, id, 5); }
    for c in es.cssi { mp_own(es, own, c.url, 5); mp_own(es, own, c.source, 5); }
    for i in own.len {
        if own[i] == 0 {
            let s = es.strs[i];
            own[i] = if s.atom == i { 6 } else if s.managed { 7 } else { 8 };
        }
    }
    var count: i64[10] = [0; 10];
    var units: i64[10] = [0; 10];
    for w in own { count[w] += 1; }
    // Strings share text. Give each unit to its first owner, and what no
    // string covers to place 9: that is waiting to be moved over.
    var edge: i32[>..] = [];
    var taken: bool[>..] = [];
    taken.resize(es.units.len, false);
    for w in 1..9 {
        if count[w] == 0 { continue; }
        edge.clear();
        edge.resize(es.units.len + 1, 0);
        for i in own.len {
            if own[i] != w { continue; }
            let s = es.strs[i];
            if s.len == 0 { continue; }
            edge[s.start] += 1;
            edge[s.start + s.len] -= 1;
        }
        var depth: i64 = 0;
        for i in taken.len {
            depth += edge[i] as i64;
            if depth > 0 && !taken[i] { taken[i] = true; units[w] += 1; }
        }
    }
    for t in taken { if !t { units[9] += 1; } }
    mp_out(es, ",\"stringCount\":"); mp_ints(es, count[..]);
    mp_out(es, ",\"stringUnits\":"); mp_ints(es, units[..]);
    // The newest long ones that nothing is known to use, to recognize them by.
    mp_out(es, ",\"strays\":[");
    var shown: i64 = 0;
    var i = own.len - 1;
    while i >= 0 && shown < 6 {
        let s = es.strs[i];
        if own[i] == 8 && s.len >= 16 {
            if shown > 0 { mp_out(es, ","); }
            shown += 1;
            mp_out(es, "["); mp_int(es, s.len); mp_out(es, ",\"");
            for k in min(60, s.len) {
                let c = es.units[s.start + k];
                if c >= 32 && c < 127 && c != 34 && c != 92 { es.out.push(c as! u8); } else { mp_out(es, "."); }
            }
            mp_out(es, "\"]");
        }
        i -= 1;
    }
    mp_out(es, "]");
}
fn mp_objects(es: Es&) {
    var live: i64[48] = [0; 48];
    for o in es.objs { if o.cls >= 0 && o.cls < 47 { live[o.cls] += 1; } else { live[47] += 1; } }
    mp_out(es, ",\"objectClasses\":"); mp_ints(es, live[..]);
    // Nodes: in a document, under a detached root, a free place.
    var where: i64[3] = [0; 3];
    for n in es.nodes.len {
        if es.nodes[n].kind == 0 { where[2] += 1; continue; }
        var top = n;
        loop {
            if es.nodes[top].parent >= 0 { top = es.nodes[top].parent; continue; }
            break;
        }
        if es.nodes[top].kind == NK_DOCUMENT { where[0] += 1; } else { where[1] += 1; }
    }
    mp_out(es, ",\"nodePlaces\":"); mp_ints(es, where[..]);
}
fn mp_report(es: Es&) {
    mp_strings(es);
    mp_objects(es);
    mp_out(es, ",\"arrays\":{");
    mp_sizes(es);
    mp_out(es, "\"_\":[0,0]},\"gcLost\":"); mp_int(es, es.mp_lost);
    mp_out(es, ",\"gcLog\":[");
    for i in es.mp_log.len {
        let g = es.mp_log[i];
        if i > 0 { mp_out(es, ","); }
        mp_out(es, "["); mp_int(es, g.kind); mp_out(es, ","); mp_int(es, g.why); mp_out(es, ","); mp_int(es, g.at / 1000000);
        mp_out(es, ","); mp_int(es, g.ns); mp_out(es, ","); mp_ints(es, g.ph[..]);
        mp_out(es, ","); mp_ints(es, g.was[..]); mp_out(es, ","); mp_ints(es, g.now[..]); mp_out(es, "]");
    }
    mp_out(es, "]");
    es.mp_log.clear();
    // Each growing array has a stretch of addresses of its own. mem.mjs compares
    // how much of it is used with the pages that the process has there.
    mp_out(es, ",\"pid\":"); mp_int(es, ks_mp_memory(-1, 4));
    mp_out(es, ",\"heap\":[");
    for k in 3 { if k > 0 { mp_out(es, ","); } mp_int(es, ks_mp_memory(-1, k)); }
    mp_out(es, "],\"regions\":[");
    for i in ks_mp_memory(-1, 3) {
        if i > 0 { mp_out(es, ","); }
        mp_int(es, ks_mp_memory(i, 0)); mp_out(es, ","); mp_int(es, ks_mp_memory(i, 1));
    }
    mp_out(es, "]");
}
// What the tool asks for: 1 begins to track, 2 a new batch, 3 why and where, others only the sizes.
fn mp_ask(es: Es&, what: i64) {
    if what == 1 { mp_start(es); }
    else if what == 2 { mp_next(es); }
    else if what == 3 { mp_explain(es); }
}
