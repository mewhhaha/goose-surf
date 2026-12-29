// tools/perf/memory: where things are made, and what keeps them.

// ---- where: called for each new object, string and node
extern fn ks_mp_set(kind: i64, id: i64, v: i64);
extern fn ks_mp_get(kind: i64, id: i64) -> i64;
extern fn ks_mp_site(key: i64) -> i64;
extern fn ks_mp_new_site(key: i64, text: const u8[:]) -> i64;
extern fn ks_mp_site_char(site: i64, at: i64) -> i64;
extern fn ks_mp_moved();
const MP_OBJS: i64 = 0; const MP_STRS: i64 = 1; const MP_NODES: i64 = 2; const MP_GREW: i64 = 3;
fn mp_made(es: Es&, kind: i64, id: i64) { if es.mp_track { ks_mp_set(kind, id, mp_site(es) * 8 + es.mp_batch); } }
// A string that takes a free place, see manage_result.
fn mp_moved_str(es: const Es&, from: i64, to: i64) { if es.mp_track { ks_mp_set(MP_STRS, to, ks_mp_get(MP_STRS, from)); } }
// An older object that gets more storage.
fn mp_grows(es: Es&, obj: i64) { if es.mp_track && ks_mp_get(MP_OBJS, obj) == 0 { ks_mp_set(MP_GREW, obj, mp_site(es)); } }
fn mp_hash(h: i64, v: i64) -> i64 { return (((h as! u64) ^ (v as! u64)) * 0x9E3779B97F4A7C15 >> 7) as! i64; }
// The innermost function of the page, and what it called of the browser.
fn mp_site(es: Es&) -> i64 {
    var fi = es.fp - 1;
    var op: i64 = -1;
    while fi >= 0 && is_prelude(es, es.frames[fi].tmpl) && !es.gc_host { op = es.frames[fi].tmpl; fi -= 1; }
    let native = if op < 0 && es.mp_native >= 0 && es.mp_native_fp == es.fp { es.mp_native_id } else { -1 };
    let t = if fi >= 0 { es.frames[fi].tmpl } else { -1 };
    let pc = if fi >= 0 { es.frames[fi].pc } else { es.mp_command };
    let key = mp_hash(mp_hash(mp_hash(mp_hash(1, t), pc), op), native);
    let known = ks_mp_site(key);
    if known > 0 { return known; }
    // Code can move in a collection, so keep the text and not the numbers.
    es.mp_track = false;
    let at = es.mp_text.len;
    if t >= 0 {
        mp_quote_str(es, es.tmpls[t].name); es.mp_text.push(',');
        mp_place(es, t, if es.gc_host { -1 } else { code_pos(es, t, pc) });
    } else {
        es.mp_text.append("null,0,"); mp_quote_str(es, es.mp_command);
    }
    es.mp_text.push(',');
    if op >= 0 { mp_quote_str(es, es.tmpls[op].name); }
    else if native >= 0 { mp_fn_name(es, es.mp_native); }
    else { es.mp_text.append("\"\""); }
    es.mp_track = true;
    return ks_mp_new_site(key, es.mp_text[at..]);
}
// line, "address". The browser's own code has no positions.
fn mp_place(es: Es&, t: i64, pos: i64) {
    if is_prelude(es, t) { es.mp_text.append("-1,\"\""); return; }
    let k, line, col = source_place(es, if pos >= 0 { pos } else { es.tmpls[t].src_start as i64 });
    format(es.mp_text, line);
    es.mp_text.push(',');
    mp_quote_str(es, if k >= 0 { es.srcs[k].url } else { -1 });
}
fn mp_quote_str(es: Es&, id: i64) { mp_quote(es, id, 0, 120); }
fn mp_quote(es: Es&, id: i64, from: i64, most: i64) {
    es.mp_text.push('"');
    if id >= 0 && id < es.strs.len {
        let s = es.strs[id];
        for i in from..min(s.len, from + most) {
            let c = es.units[s.start + i];
            es.mp_text.push(if c >= 32 && c < 127 && c != 34 && c != 92 { c as! u8 } else { '.' });
        }
    }
    es.mp_text.push('"');
}
// Reads the properties as they are: own_prop could make objects.
fn mp_prop(es: const Es&, obj: i64, key: i64) -> i64 {
    var p: i64 = es.objs[obj].first;
    while p >= 0 && es.props[p].key != key { p = es.props[p].next; }
    return p;
}
fn mp_name_prop(es: const Es&, f: i64) -> i64 {
    let p = mp_prop(es, f, A_NAME);
    if p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0 && pv_k(es.props[p].v) == VK_STR { return pv_r(es.props[p].v); }
    return -1;
}
fn mp_fn_name(es: Es&, f: i64) {
    let name = mp_name_prop(es, f);
    if name >= 0 { mp_quote_str(es, name); return; }
    es.mp_text.append("\"native "); format(es.mp_text, es.objs[f].a); es.mp_text.push('"');
}

// ---- tracking on, and its batches
fn mp_size_of(es: const Es&, id: i64) -> i64 {
    let o = es.objs[id];
    var n = (o.count as i64) + (o.el_len as i64);
    if gc_is_collection(o.cls) && o.a >= 0 { n += es.maptabs[o.a].size as i64; }
    return n;
}
fn mp_start(es: Es&) {
    es.mp_text.clear();
    es.mp_batch = 0;
    // Interpret everything. This is the debugger's stepping, which compiled code
    // already stays away from. debug_step_check then only notes the position.
    for i in es.tmpl_tier.len { es.tmpl_tier[i] = -1; }
    es.debug_step = 99;
    es.mp_track = true;
}
// Batch 0 only shows how fast it goes. 1 to 4 count, so note the sizes before 1 and 3.
fn mp_next(es: Es&) {
    es.mp_batch += 1;
    if es.mp_batch == 1 {
        es.mp_size0.clear();
        es.mp_size1.clear();
        for i in es.objs.len { es.mp_size0.push(if es.objs[i].cls >= 0 { mp_size_of(es, i) as i32 } else { -1 }); }
    } else if es.mp_batch == 3 {
        for i in min(es.mp_size0.len, es.objs.len) { es.mp_size1.push(if es.objs[i].cls >= 0 { mp_size_of(es, i) as i32 } else { -1 }); }
    }
}

// ---- why: ask the tracer, on the state that a collection left
fn mp_ready(by: i64[>..]&, edge: i64[>..]&, need: bool[>..]&, n: i64) {
    by.clear(); by.resize(n, 0);
    edge.clear(); edge.resize(n, 0);
    need.clear(); need.resize(n, false);
}
fn mp_held(es: Es&, id: i64, by: i64) { if id >= 0 && id < es.mp_strs_by.len && es.mp_strs_by[id] == 0 { es.mp_strs_by[id] = by; } }
fn mp_held_pv(es: Es&, u: u64, by: i64) { if pv_k(u) == VK_STR { mp_held(es, pv_r(u), by); } }
// The collector only looks for owners of the strings it may free. Find those of
// the others in the same places as mp_strings.
fn mp_text_owners(es: Es&) {
    for i in es.nodes.len {
        if es.nodes[i].kind == 0 { continue; }
        mp_held(es, es.nodes[i].data, MP_NODE | i);
        var a: i64 = es.nodes[i].attr;
        while a >= 0 {
            mp_held(es, es.attrs[a].val, MP_NODE | i); mp_held(es, es.attrs[a].resolved, MP_NODE | i);
            a = es.attrs[a].next;
        }
        if es.nodes[i].ext >= 0 { mp_held(es, es.node_ext[es.nodes[i].ext].value, MP_NODE | i); }
    }
    for i in es.objs.len {
        let o = es.objs[i];
        if o.cls < 0 || es.mp_objs_by[i] == 0 { continue; }
        let me = MP_OBJ | i;
        if o.cls != OC_FUNC { mp_held_pv(es, o.pv, me); }
        if o.cls == OC_REGEXP { mp_held(es, o.a, me); }
        for k in min(o.el_len as i64, o.el_cap as i64) { mp_held_pv(es, es.els[(o.el_start as i64) + k], me); }
        var p: i64 = o.first;
        while p >= 0 { mp_held_pv(es, es.props[p].v, me); p = es.props[p].next; }
        if gc_is_collection(o.cls) && o.a >= 0 {
            var e: i64 = es.maptabs[o.a].first;
            while e >= 0 { let m = es.mapents[e]; if m.live { mp_held_pv(es, m.key, me); mp_held_pv(es, m.v, me); } e = m.next; }
        }
    }
    for i in es.envs.len { for k in es.envs[i].len { mp_held_pv(es, es.env_vals[es.envs[i].start + k], MP_ENV | i); } }
    // Labels that mem.mjs knows by their number.
    for v in es.consts { mp_held_pv(es, v, MP_ROOT | 1); }
    for id in es.script_literals { mp_held(es, id, MP_ROOT | 1); }
    for v in es.handles { if v.k == VK_STR { mp_held(es, v.r, MP_ROOT | 2); } }
    for d in es.decls { mp_held(es, d.v.s, MP_ROOT | 3); mp_held(es, d.v.source, MP_ROOT | 3); mp_held(es, d.base, MP_ROOT | 3); }
    for b in es.lazy_decls { mp_held(es, b.text, MP_ROOT | 3); mp_held(es, b.base, MP_ROOT | 3); }
    for v in es.cvals { mp_held(es, v.s, MP_ROOT | 3); mp_held(es, v.source, MP_ROOT | 3); }
    for id in es.sel_names { mp_held(es, id, MP_ROOT | 3); }
    for c in es.cssi { mp_held(es, c.url, MP_ROOT | 4); mp_held(es, c.source, MP_ROOT | 4); }
    for i in es.strs.len { if es.strs[i].atom == i { mp_held(es, i, MP_ROOT | 5); } }
}
fn mp_root(es: const Es&, realm: i64, label: i64) -> i64 {
    return if realm > 0 { MP_OBJ | es.realms[realm].global } else { MP_ROOT | label };
}
fn mp_need(es: Es&, from: i64) {
    var ref = from;
    loop {
        let id = ref & MP_LOW;
        let kind = ref - id;
        if kind == MP_OBJ { if es.mp_objs_need[id] { return; } es.mp_objs_need[id] = true; ref = es.mp_objs_by[id]; }
        else if kind == MP_NODE { if es.mp_nodes_need[id] { return; } es.mp_nodes_need[id] = true; ref = es.mp_nodes_by[id]; }
        else if kind == MP_ENV { if es.mp_envs_need[id] { return; } es.mp_envs_need[id] = true; ref = es.mp_envs_by[id]; }
        else if kind == MP_SUSP { if es.mp_susps_need[id] { return; } es.mp_susps_need[id] = true; ref = es.mp_susps_by[id]; }
        else if kind == MP_STR { if es.mp_strs_need[id] { return; } es.mp_strs_need[id] = true; ref = es.mp_strs_by[id]; }
        else { return; }
    }
}
// `me` refers to this value through the field `how`.
fn mp_edge(es: Es&, me: i64, u: u64, how: i64) {
    let id: i64 = pv_r(u);
    if pv_k(u) == VK_OBJ { mp_edge_obj(es, me, id, how); }
    else if pv_k(u) == VK_STR && id < es.mp_strs_by.len && es.mp_strs_by[id] == me && es.mp_strs_edge[id] == 0 { es.mp_strs_edge[id] = how; }
}
fn mp_edge_obj(es: Es&, me: i64, id: i64, how: i64) {
    if id >= 0 && id < es.mp_objs_by.len && es.mp_objs_by[id] == me && es.mp_objs_edge[id] == 0 { es.mp_objs_edge[id] = how; }
}
fn mp_how(letter: i64, n: i64) -> i64 { return (letter << 32) | (n & 0x7FFFFFFF); }
fn mp_edges(es: Es&) {
    for i in es.objs.len {
        if !es.mp_objs_need[i] { continue; }
        let o = es.objs[i];
        let me = MP_OBJ | i;
        var p: i64 = o.first;
        while p >= 0 {
            let item = es.props[p];
            if (item.flags & PF_ACCESSOR) != 0 {
                let a = pv_r(item.v);
                if a > 0 { mp_edge_obj(es, me, es.accessors[a].getter, mp_how('g', item.key)); mp_edge_obj(es, me, es.accessors[a].setter, mp_how('s', item.key)); }
            } else { mp_edge(es, me, item.v, mp_how('.', item.key)); }
            p = item.next;
        }
        for k in min(o.el_len as i64, o.el_cap as i64) { mp_edge(es, me, es.els[(o.el_start as i64) + k], mp_how('[', k)); }
        if gc_is_collection(o.cls) && o.a >= 0 {
            var e: i64 = es.maptabs[o.a].first;
            while e >= 0 { let m = es.mapents[e]; if m.live { mp_edge(es, me, m.v, mp_how('v', 0)); mp_edge(es, me, m.key, mp_how('k', 0)); } e = m.next; }
        }
        mp_edge_obj(es, me, o.proto, mp_how('_', 0));
        if o.cls != OC_FUNC || is_prelude(es, o.a) { continue; }
        // The names of the variables around a function.
        let scopes = es.debug_tmpl_scopes.get(o.a);
        if !scopes { continue; }
        let at = scopes >> 20;
        for k in at..at + (scopes & 0xFFFFF) {
            let ds = es.debug_scopes[k];
            if ds.parent >= 0 || !ds.materialized || ds.kind == 0 || ds.kind == 4 || ds.hops < 0 || ds.pc_end != 0x7fffffff { continue; }
            var env = o.b;
            for _ in ds.hops { if env >= 0 { env = es.envs[env].parent; } }
            if env < 0 || !es.mp_envs_need[env] { continue; }
            for b in ds.bn {
                let bind = es.debug_binds[ds.b0 + b];
                if bind.slot >= 0 && bind.slot < es.envs[env].len && bind.name >= 0 {
                    mp_edge(es, MP_ENV | env, es.env_vals[es.envs[env].start + bind.slot], mp_how('=', bind.name));
                }
            }
        }
    }
    for i in es.envs.len {
        if !es.mp_envs_need[i] { continue; }
        let gk = env_gkey(es, es.envs[i]);
        for k in es.envs[i].len {
            mp_edge(es, MP_ENV | i, es.env_vals[es.envs[i].start + k], if gk >= 0 { mp_how('=', gk & 0xFFFFFFFF) } else { mp_how('#', k) });
        }
    }
}
fn mp_num(es: Es&, n: i64) { format(es.mp_text, n); es.mp_text.push(','); }
fn mp_class(es: Es&, id: i64) {
    let o = es.objs[id];
    if o.cls == OC_FUNC {
        es.mp_text.append("[\"function\","); mp_quote_str(es, es.tmpls[o.a].name); es.mp_text.push(','); mp_place(es, o.a, -1); es.mp_text.push(']');
        return;
    }
    if o.cls == OC_NATIVE { es.mp_text.append("[\"native\","); mp_fn_name(es, id); es.mp_text.push(']'); return; }
    // The name of its constructor, without running or making anything.
    var p: i64 = o.proto;
    var name: i64 = -1;
    if p >= 0 {
        let c = mp_prop(es, p, A_CONSTRUCTOR);
        if c >= 0 && (es.props[c].flags & PF_ACCESSOR) == 0 && pv_k(es.props[c].v) == VK_OBJ {
            let f: i64 = pv_r(es.props[c].v);
            name = mp_name_prop(es, f);
            if name < 0 && es.objs[f].cls == OC_FUNC { name = es.tmpls[es.objs[f].a].name; }
        }
    }
    es.mp_text.push('['); mp_num(es, o.cls); mp_quote_str(es, name);
    // An object without a class is known by its first names.
    if o.cls == OC_PLAIN {
        es.mp_text.append(",[");
        p = o.first;
        for n in 5 {
            if p < 0 { break; }
            if n > 0 { es.mp_text.push(','); }
            mp_quote_str(es, if key_is_sym(es.props[p].key) { -1 } else { es.props[p].key as i64 });
            p = es.props[p].next;
        }
        es.mp_text.push(']');
    }
    es.mp_text.push(']');
}
fn mp_step(es: Es&, ref: i64, by: i64, edge: i64, born: i64) {
    let letter = edge >> 32;
    let n = edge & 0xFFFFFFFF;
    es.mp_text.push('['); mp_num(es, ref); mp_num(es, by); mp_num(es, born); mp_num(es, letter);
    if letter == '.' || letter == 'g' || letter == 's' || letter == '=' {
        if key_is_sym(n) { es.mp_text.append("\"(symbol)\""); } else { mp_quote_str(es, n); }
    } else { format(es.mp_text, n); }
    es.mp_text.push(',');
}
// Everything that the tool needs to know, as the fields of a JSON object:
// steps: [thing, held by, born, field, its name, what it is, bytes].
fn mp_explain(es: Es&) {
    es.mp_track = false;
    es.debug_step = 0;
    jit_flush_spares(es);
    mp_ready(es.mp_objs_by, es.mp_objs_edge, es.mp_objs_need, es.objs.len);
    mp_ready(es.mp_strs_by, es.mp_strs_edge, es.mp_strs_need, es.strs.len);
    mp_ready(es.mp_nodes_by, es.mp_nodes_edge, es.mp_nodes_need, es.nodes.len);
    mp_ready(es.mp_envs_by, es.mp_envs_edge, es.mp_envs_need, es.envs.len);
    mp_ready(es.mp_susps_by, es.mp_susps_edge, es.mp_susps_need, es.susp.len);
    es.mp_from = 0; es.mp_obj_head = 0; es.mp_node_head = 0;
    mpw_trace(es, v_undef());
    mpw_text(es);
    es.gc_work.clear(); es.gc_tree.clear();
    gc_scratch(es);
    mp_text_owners(es);
    es.mp_text.clear();

    // What is left of the tracked batches. If it's a lot, one in so many
    // at random: a fixed step could always hit the same of two that alternate.
    var left: i64[>..] = [];
    for i in es.objs.len { if es.objs[i].cls >= 0 && ks_mp_get(MP_OBJS, i) != 0 { left.push(MP_OBJ | i); } }
    for i in es.nodes.len { if es.nodes[i].kind != 0 && ks_mp_get(MP_NODES, i) != 0 { left.push(MP_NODE | i); } }
    for i in es.strs.len { if es.strs[i].chain != TEXT_FREE && ks_mp_get(MP_STRS, i) != 0 { left.push(MP_STR | i); } }
    let every = 1 + left.len / 30000;
    for i in left.len { if mp_hash(left[i], 0) % every == 0 { mp_need(es, left[i]); } }
    // Older ones that got more in both halves.
    var grown: i64[>..] = [];
    for i in min(es.mp_size1.len, es.objs.len) {
        if es.objs[i].cls < 0 || ks_mp_get(MP_OBJS, i) != 0 || es.mp_size0[i] < 0 { continue; }
        let now = mp_size_of(es, i);
        if now > es.mp_size1[i] as i64 && es.mp_size1[i] > es.mp_size0[i] { grown.push(i); mp_need(es, MP_OBJ | i); }
    }
    // Removed frames whose window something still holds.
    for i in es.realms.len { if es.realms[i].global >= 0 { let g = es.realms[i].global; mp_need(es, MP_OBJ | g); } }
    mp_edges(es);

    es.mp_text.append("],\"every\":"); mp_num(es, every);
    es.mp_text.append("\"left\":["); for i in left.len { if mp_hash(left[i], 0) % every == 0 { mp_num(es, left[i]); } }
    es.mp_text.append("0],\"grown\":[");
    for i in grown {
        es.mp_text.push('['); mp_num(es, MP_OBJ | i); mp_num(es, es.mp_size0[i] as i64); mp_num(es, es.mp_size1[i] as i64); mp_num(es, mp_size_of(es, i));
        format(es.mp_text, ks_mp_get(MP_GREW, i)); es.mp_text.append("],");
    }
    es.mp_text.append("0],");
    mp_frames(es);
    es.mp_text.append(",\"steps\":[");
    for i in es.objs.len {
        if !es.mp_objs_need[i] { continue; }
        mp_step(es, MP_OBJ | i, es.mp_objs_by[i], es.mp_objs_edge[i], ks_mp_get(MP_OBJS, i));
        mp_class(es, i);
        es.mp_text.push(','); format(es.mp_text, mp_bytes(es, i)); es.mp_text.append("],");
    }
    for i in es.nodes.len {
        if !es.mp_nodes_need[i] { continue; }
        mp_step(es, MP_NODE | i, es.mp_nodes_by[i], 0, ks_mp_get(MP_NODES, i));
        let d = es.nodes[i];
        let top = mp_top(es, i);
        es.mp_text.push('['); mp_num(es, d.kind as i64); mp_quote_str(es, d.name); es.mp_text.push(',');
        mp_num(es, es.nodes[top].kind as i64); mp_quote_str(es, es.nodes[top].name); es.mp_text.append("],");
        var bytes: i64 = MP_NODE_BYTES;
        var a: i64 = d.attr;
        while a >= 0 { bytes += MP_ATTR_BYTES; a = es.attrs[a].next; }
        format(es.mp_text, bytes); es.mp_text.append("],");
    }
    for i in es.envs.len {
        if es.mp_envs_need[i] { mp_step(es, MP_ENV | i, es.mp_envs_by[i], 0, 0); es.mp_text.append("0,0],"); }
    }
    for i in es.susp.len {
        if !es.mp_susps_need[i] { continue; }
        mp_step(es, MP_SUSP | i, es.mp_susps_by[i], 0, 0);
        mp_quote_str(es, es.tmpls[es.susp[i].frame.tmpl].name); es.mp_text.append(",0],");
    }
    for i in es.strs.len {
        if !es.mp_strs_need[i] { continue; }
        let s = es.strs[i];
        mp_step(es, MP_STR | i, es.mp_strs_by[i], es.mp_strs_edge[i], ks_mp_get(MP_STRS, i));
        es.mp_text.push('['); mp_num(es, s.len); mp_num(es, if s.managed { 1 } else { 0 }); mp_quote(es, i, 0, 50);
        es.mp_text.append("],"); format(es.mp_text, 30 + 2 * s.len); es.mp_text.append("],");
    }
    es.mp_text.append("0],");
    mpw_labels(es);
    mp_out(es, ",\"sites\":[");
    var site: i64 = 1;
    while ks_mp_site_char(site, 0) >= 0 {
        mp_out(es, if site > 1 { ",[" } else { "[" });
        var k: i64 = 0;
        while ks_mp_site_char(site, k) > 0 { es.out.push(ks_mp_site_char(site, k) as! u8); k += 1; }
        mp_out(es, "]");
        site += 1;
    }
    for c in es.mp_text { es.out.push(c); }
    es.mp_text.clear();
}
fn mp_bytes(es: const Es&, id: i64) -> i64 {
    let o = es.objs[id];
    var n: i64 = MP_OBJ_BYTES + (o.count as i64) * MP_PROP_BYTES + (o.el_cap as i64) * 8;
    if gc_is_collection(o.cls) && o.a >= 0 { n += (es.maptabs[o.a].size as i64) * MP_ENTRY_BYTES; }
    if o.cls == OC_BUFFER { n += buffer_capacity(o); }
    return n;
}
fn mp_top(es: const Es&, n: i64) -> i64 {
    var top = n;
    while es.nodes[top].parent >= 0 { top = es.nodes[top].parent; }
    return top;
}
// ---- frames that share this process
// Whose is it? A function knows its window and a node its document. The rest
// belongs to who holds it.
fn mp_frame_of(es: const Es&, memo: i32[>..]&, id: i64) -> i64 {
    var i = id;
    var r: i64 = 0;
    for _ in 200 {
        if memo[i] >= 0 { r = memo[i]; break; }
        let o = es.objs[i];
        if o.cls == OC_FUNC { r = world_realm(fn_world(o.pv)); break; }
        if o.cls == OC_NODE && o.a >= 0 { r = dict_or(es.doc_realm, mp_top(es, o.a), 0); break; }
        if o.owner_realm > 0 { r = o.owner_realm as i64; break; }
        var by = es.mp_objs_by[i];
        for _ in 50 { if by - (by & MP_LOW) == MP_ENV { by = es.mp_envs_by[by & MP_LOW]; } }
        if by - (by & MP_LOW) != MP_OBJ { break; }
        i = by & MP_LOW;
    }
    if r < 0 || r >= es.realms.len { r = 0; }
    memo[id] = r as i32;
    return r;
}
// documents: [state, window, objects, their bytes, nodes, characters of text, address]
fn mp_frames(es: Es&) {
    es.mp_text.append("\"documents\":[");
    let n = es.realms.len;
    if n > 1 {
        var objects: i64[>..] = []; objects.resize(n, 0);
        var bytes: i64[>..] = []; bytes.resize(n, 0);
        var nodes: i64[>..] = []; nodes.resize(n, 0);
        var text: i64[>..] = []; text.resize(n, 0);
        var memo: i32[>..] = []; memo.resize(es.objs.len, -1);
        for r in n {
            let f = es.realms[r];
            for id in [f.global, f.window_proxy, f.alone, f.hooks] { if id >= 0 && f.global >= 0 { memo[id] = r as i32; } }
        }
        for i in es.mp_base_objs..es.objs.len {
            if es.objs[i].cls < 0 { continue; }
            let r = mp_frame_of(es, memo, i);
            objects[r] += 1; bytes[r] += mp_bytes(es, i);
        }
        for i in es.nodes.len { if es.nodes[i].kind != 0 { let r = dict_or(es.doc_realm, mp_top(es, i), 0); if r < n { nodes[r] += 1; } } }
        for i in es.strs.len {
            let by = es.mp_strs_by[i];
            let id = by & MP_LOW;
            if by - id == MP_NODE { let r = dict_or(es.doc_realm, mp_top(es, id), 0); if r < n { text[r] += es.strs[i].len; } }
            else if by - id == MP_OBJ && id >= es.mp_base_objs { text[mp_frame_of(es, memo, id)] += es.strs[i].len; }
        }
        for r in n {
            if es.realms[r].global < 0 { continue; }
            es.mp_text.push('[');
            mp_num(es, if es.realms[r].gone { 2 } else if es.realms[r].retired { 1 } else { 0 });
            mp_num(es, MP_OBJ | es.realms[r].global); mp_num(es, objects[r]); mp_num(es, bytes[r]); mp_num(es, nodes[r]); mp_num(es, text[r]);
            format(es.mp_text, r); es.mp_text.append("],");
        }
    }
    es.mp_text.append("0]");
}
