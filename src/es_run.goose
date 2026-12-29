// Script evaluation, timers and the event loop.
import es_vm;

// Parse + compile source as a script. Returns template id or -1 (es.exc set to SyntaxError).
// Source text must already be in es.src[start..end].
fn compile_source(es: Es&, start: i64, end: i64, async_top: bool) -> i64 {
    let unit = script_mark(es, start);
    var p = Ps { collect_literals: es.gc_floor > 0 && !es.gc_host };
    p.base = start;
    p.s.append(es.src[start..end]);
    var flags: i64 = 0;
    if async_top { flags = FN_ASYNC; }
    let fi = parse_script(p, es, flags);
    es.scripts.push(unit);
    es.srcs.push(Src { start: start, end: end, host: script_host(es, es.compile_world), url: source_url(es, start, end), line: es.src_line });
    es.src_url = -1;
    es.src_line = 1;
    if p.err {
        es.script_literals.resize(unit.literals);
        es.thrown_pos = start + p.err_pos;
        var b: u8[>..] = [];
        b.append(p.err_msg[..]);
        es.exc = make_error(es, P_SYNTAX_ERROR, b[..]);
        es.syntax_error = es.exc.r;
        return -1;
    }
    var c = Cs { relocatable: p.collect_literals };
    // The lexical names of indirect eval, and all names of strict code in it, are its own.
    let own_names = es.eval_code && ((p.funcs[fi].flags & FN_STRICT) != 0 || has_let(p, p.funcs[fi].body, p.funcs[fi].nbody));
    es.eval_code = false;
    let t = if own_names { compile_eval_script(c, p, es, fi, -1) } else { compile_script(c, p, es, fi, false) };
    if c.err {
        var b: u8[>..] = [];
        b.append(c.err_msg[..]);
        es.exc = make_error(es, P_SYNTAX_ERROR, b[..]);
        es.syntax_error = es.exc.r;
        return -1;
    }
    if c.has_template_site { note_sites(es, t); }
    if !async_top && !c.once && !own_names { es.scripts[es.scripts.len - 1].entry = t; }
    return t;
}

// Tagged templates get their objects per realm and place in the code, and
// new ones each time a text runs. So code that has some can run once in each
// realm. A site at its first instruction, which is never a real one, says that
// it did, and moves and goes with the others.
fn sites_ran(es: const Es&, t: i64) -> bool {
    if (es.tmpls[t].flags & TF_SITES) == 0 { return false; }
    return es.host_obj_cache.contains((world_realm(es.compile_world) << 36) + es.tmpls[t].code_start + 7000000000000);
}
fn note_sites(es: Es&, t: i64) {
    let realm = world_realm(es.compile_world);
    let pc: i64 = es.tmpls[t].code_start;
    es.tmpls[t].flags = es.tmpls[t].flags | (TF_SITES as! u16);
    es.gc_templates.push(TemplateSite { pc: pc, obj: -1, realm: realm });
    es.host_obj_cache.insert((realm << 36) + pc + 7000000000000, -1);
}

// Code that was kept with no function of it alive is a new script to a debugger.
fn use_script(es: Es&, i: i64) {
    if es.scripts[i].idle == 0 { return; }
    es.scripts[i].idle = 0;
    es.srcs[es.scripts[i].files].script_id = 0;
}

// Automation installs the same setup scripts in every child document.
// Reuse only code already retained by the VM. ScriptMark disappears with
// its bytecode, so a lookup cannot resurrect a collected program. Each
// execution creates a fresh closure bound to the calling world.
fn compile_repeated(es: Es&, start: i64, end: i64) -> i64 {
    if es.hosted && end == es.src.len {
        let said = es.src_host;
        let host = script_host(es, es.compile_world);
        es.src_host = if said < -1 { said } else { host };
        var i = es.scripts.len;
        let lo = max(0, i - 32);
        while i > lo {
            i -= 1;
            let unit = es.scripts[i];
            if unit.entry < 0 { continue; }
            let file = es.srcs[unit.files];
            if file.end - file.start != end - start || file.line != es.src_line || file.host != host { continue; }
            if es.src[file.start..file.end] != es.src[start..end] { continue; }
            let url = source_url(es, start, end);
            if file.url != url && (file.url < 0 || url < 0 || !str_eq(es, file.url, url)) { continue; }
            if es.redeclare || (es.eval_code && script_owns_names(es, unit.entry)) || !script_fits(es, unit.entry, es.compile_world) || sites_ran(es, unit.entry) { continue; }
            if (es.tmpls[unit.entry].flags & TF_SITES) != 0 { note_sites(es, unit.entry); }
            use_script(es, i);
            es.src.resize(start);
            es.src_url = -1;
            es.src_line = 1;
            es.src_host = -1;
            return unit.entry;
        }
    }
    return compile_source(es, start, end, false);
}

// Parse + compile source as a module. Returns the template of its function
// (or -1) and describes its imports and exports in es.mod_out:
//   count, (specifier, type)...  its requests
//   count, (request, name)...    the bindings it imports (name -1: namespace)
//   count, (name, request, imported)...  its exports (request -1: a getter,
//                                in order; name -1: export *)
//   1 when it awaits at its top level
fn mod_cache_hash(es: Es&, bytes: const u8[:], url: i64, line: i64) -> i64 {
    var h: u64 = 14695981039346656037;
    h = (h ^ (bytes.len as u64)) * 1099511628211;
    h = (h ^ (line as! u64)) * 1099511628211;
    if url >= 0 { h = (h ^ str_hash(es, url)) * 1099511628211; }
    h = jit_hash_u8_fast(bytes, h);
    return h as! i64;
}
fn compile_module_source(es: Es&, start: i64, end: i64) -> i64 {
    // Module records hold template IDs outside the ordinary closure graph.
    pin_scripts(es);
    let url = source_url(es, start, end);
    let line = es.src_line;
    let orig_realm = world_realm(es.compile_world);
    let can_cache = es.hosted && end == es.src.len && (es.realms[orig_realm].debug_mask & 8) == 0;
    var chash: i64 = 0;
    if can_cache {
        chash = mod_cache_hash(es, es.src[start..end], url, line);
        let head = es.mod_cache_at.get(chash);
        if head {
            var idx: i64 = head;
            while idx >= 0 {
                let e = es.mod_cache[idx];
                if e.src_end - e.src_start == end - start && e.line == line &&
                   (e.url == url || (e.url >= 0 && url >= 0 && str_eq(es, e.url, url))) &&
                   es.src[e.src_start..e.src_end] == es.src[start..end] {
                    let host = script_host(es, es.compile_world);
                    if orig_realm != e.orig_realm || host != es.srcs[e.file].host {
                        es.mod_realm_hosts.insert((orig_realm << 32) | e.file, host);
                    }
                    es.mod_out.clear();
                    es.mod_out.append(es.mod_cache_out[e.out_start..e.out_start + e.out_len]);
                    es.src.resize(start);
                    es.src_url = -1;
                    es.src_line = 1;
                    return e.tmpl;
                }
                idx = e.next;
            }
        }
    }
    var p = Ps {};
    p.base = start;
    p.s.append(es.src[start..end]);
    let fi = parse_script(p, es, FN_ASYNC | FN_MODULE | FN_STRICT);
    let file_idx = es.srcs.len;
    es.srcs.push(Src { start: start, end: end, host: script_host(es, es.compile_world), url: url, line: line });
    es.src_url = -1;
    es.src_line = 1;
    if p.err {
        es.thrown_pos = start + p.err_pos;
        var b: u8[>..] = [];
        b.append(p.err_msg[..]);
        es.exc = make_error(es, P_SYNTAX_ERROR, b[..]);
        es.syntax_error = es.exc.r;
        return -1;
    }
    var fl = FN_ARROW | FN_STRICT | FN_MODULE_BODY;
    if p.tla { fl = fl | FN_ASYNC; }
    let outer = p.funcs[fi];
    p.funcs.push(FnRec { body: outer.body, nbody: outer.nbody, flags: fl, src_start: start, src_end: end, scan: outer.scan });
    var c = Cs {};
    let t = compile_module(c, p, es, fi);
    if c.err {
        var b: u8[>..] = [];
        b.append(c.err_msg[..]);
        es.exc = make_error(es, P_SYNTAX_ERROR, b[..]);
        es.syntax_error = es.exc.r;
        return -1;
    }
    es.mod_out.clear();
    es.mod_out.push(p.reqs.len / 2);
    for r in p.reqs { es.mod_out.push(if r >= 0 { intern(es, r) } else { r }); }
    es.mod_out.push(p.imps.len);
    for m in p.imps { es.mod_out.push(m.dep); es.mod_out.push(if m.name >= 0 { intern(es, m.name) } else { m.name }); }
    es.mod_out.push(p.exps.len);
    for x in p.exps {
        es.mod_out.push(if x.name >= 0 { intern(es, x.name) } else { x.name });
        es.mod_out.push(x.dep);
        es.mod_out.push(if x.imported >= 0 { intern(es, x.imported) } else { x.imported });
    }
    if p.tla { es.mod_out.push(1); } else { es.mod_out.push(0); }
    if can_cache && (!c.has_template_site || url >= 0) && es.mod_cache.len < 4096 {
        let out_start = es.mod_cache_out.len;
        es.mod_cache_out.append(es.mod_out[..]);
        let prev = dict_or(es.mod_cache_at, chash, -1);
        let eid = es.mod_cache.len;
        let eurl = if url >= 0 { intern(es, url) } else { -1 };
        es.mod_cache.push(ModCacheEntry {
            hash: chash, src_start: start, src_end: end, url: eurl, line: line,
            tmpl: t, file: file_idx, orig_realm: orig_realm,
            out_start: out_start, out_len: es.mod_out.len, next: prev,
        });
        es.mod_cache_at.insert(chash, eid);
    }
    return t;
}

// Keep compilation separate so script observers see a parsed script
// before it runs, even if execution itself throws a SyntaxError.
fn compile_global(es: Es&, start: i64, end: i64) -> i64, i64 {
    var world = world_make(es.realm, 0);
    if es.fp > 0 { world = es.frames[es.fp - 1].world; }
    return compile_global_in(es, start, end, world);
}
fn compile_global_in(es: Es&, start: i64, end: i64, world: i64) -> i64, i64 {
    es.compile_world = world;
    let t = if (es.realms[world_realm(world)].debug_mask & 8) != 0 { compile_source(es, start, end, false) } else { compile_repeated(es, start, end) };
    es.compile_world = 0;
    if t < 0 { return -1, world; }
    let f = closure_in_world(es, t, -1, world);
    es.objs[f].ctor = false;
    return f, world;
}
recursive fn eval_source(es: Es&, start: i64, end: i64, mode: i64) -> Val, bool {
    let f, world = compile_global(es, start, end);
    if f < 0 { return v_undef(), false; }
    let _m = mode;
    return call0(es, v_obj(f), v_obj(realm_this(es, world)));
}

// Format an exception value for reporting into es.ibuf.
recursive fn exception_text(es: Es&, v: Val) {
    if v.k == VK_OBJ && es.objs[v.r].cls == OC_ERROR {
        let sv, ok = get(es, v, A_STACK);
        if ok && sv.k == VK_STR { ib_str(es, sv.r); return; }
    }
    inspect(es, v, 0, false);
}

recursive fn report_uncaught(es: Es&, v: Val) {
    let mark = es.ibuf.len;
    es.ibuf.append("Uncaught ");
    exception_text(es, v);
    es.ibuf.push('\n');
    emit_console(es, mark);
}

// Run timers due within budget_ms of now, advancing the virtual clock.
recursive fn run_event_loop(es: Es&, budget_ms: i64) {
    let limit = es.now_ms + budget_ms;
    var loop_guard: i64 = 0;
    let full = task_limit(es);
    loop {
        run_microtasks(es);
        // A timer or one of its microtasks can queue a selection event,
        // message or navigation. Give the page a turn before taking the
        // next timer. Always allow one due timer through a busy task queue.
        // Timers that left a lot behind also end the turn: all of that can be
        // collected after it, but not by what the next timer calls.
        if loop_guard > 0 && (es.task_head < es.page_tasks.len || !es.gc_host && gc_weight(es) >= full) { break; }
        var best: i64 = -1;
        for t, i in es.timers {
            if !t.live { continue; }
            if best < 0 || t.due < es.timers[best].due || (t.due == es.timers[best].due && t.id < es.timers[best].id) { best = i; }
        }
        if best < 0 { break; }
        let tm = es.timers[best];
        if tm.due > limit { break; }
        if tm.due > es.now_ms { es.now_ms = tm.due; }
        if tm.interval >= 0 { es.timers[best].due = es.now_ms + tm.interval; }
        else { es.timers[best].live = false; }
        loop_guard += 1;
        if loop_guard > 100000 { break; }
        if tm.fn_v.k != VK_OBJ { continue; }
        es.realm = tm.realm;
        es.realms[tm.realm].calm = -1;
        let base = es.sp;
        push(es, tm.fn_v);
        push(es, v_undef());
        var n: i64 = 0;
        let extra = es.host_obj_cache.get(tm.id + 6000000000000);
        if extra {
            let ex: i64 = extra;
            for i in es.objs[ex].el_len { push(es, el_get(es, ex, i)); n += 1; }
        }
        let parent = es.async_current;
        es.async_current = tm.trace;
        let started = host_timer_start(es);
        let r, ok = call_at(es, base + 2, n);
        host_timer_ran(es);
        if started >= 0 { host_timer_done(es, started, tm.interval >= 0, tm.fn_v); }
        if !ok { let e = es.exc; host_report_of(es, tm.fn_v, e); }
        es.async_current = parent;
        es.sp = base;
    }
    // compact dead timers
    var w: i64 = 0;
    for i in es.timers.len {
        if es.timers[i].live { es.timers[w] = es.timers[i]; w += 1; }
    }
    es.timers.resize(w);
}

// Run a script then drain microtasks. Reports uncaught errors to console.
recursive fn run_script_text(es: Es&, src: const u8[:]) -> Val, bool {
    let start = es.src.len;
    es.src.append(src);
    es.ktmp.clear();
    let v, ok = eval_source(es, start, es.src.len, 1);
    if !ok { let e = es.exc; report_uncaught(es, e); }
    run_microtasks(es);
    return v, ok;
}
