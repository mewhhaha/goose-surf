// The JavaScript profiler's side of the VM. build.sh here puts this file in
// the place of src/es_prof.goose. recorder.goose keeps the data.
import es_core;
import ks_linux;

const JS_PROF = true;
extern fn ks_prof_open(dir: const u8[:], noinline: i64, lines: i64);
extern fn ks_prof_enter(tmpl: i64, fp: i64, why: i64);
extern fn ks_prof_resume(tmpl: i64, fp: i64);
extern fn ks_prof_fp(fp: i64, keep: i64);
extern fn ks_prof_mark() -> i64;
extern fn ks_prof_back(mark: i64);
extern fn ks_prof_jit(tmpl: i64, osr: i64) -> i64;
extern fn ks_prof_jit_in(tmpl: i64, jfp: i64);
extern fn ks_prof_jit_out(jfp: i64);
extern fn ks_prof_mid(tmpl: i64);
extern fn ks_prof_ns() -> i64;
extern fn ks_prof_compiled(tmpl: i64, since: i64);
extern fn ks_prof_leaf_in(tmpl: i64) -> i64;
extern fn ks_prof_leaf_out(mark: i64, ran: i64);
extern fn ks_prof_native(nid: i64) -> i64;
extern fn ks_prof_work(kind: i64);
extern fn ks_prof_forget(cut: i64);
extern fn ks_prof_pending() -> i64;
extern fn ks_prof_next() -> i64;
extern fn ks_prof_tmpl(id: i64) -> i64;
extern fn ks_prof_meta(id: i64, line: i64, col: i64, pos: i64, code_len: i64, flags: i64, prelude: i64, src_len: i64);
extern fn ks_prof_name(name: const u8[:], id: i64);
extern fn ks_prof_url(url: const u8[:], id: i64);
extern fn ks_prof_document(url: const u8[:], name: const u8[:], kind: i64, realm: i64);
extern fn ks_prof_wasm_read() -> i64;
extern fn ks_prof_wasm_module(bytes: const u8[:], mark: i64, codes: i64, ncodes: i64, ifuncs: i64);
extern fn ks_prof_wasm_in(code: i64, fp: i64);
extern fn ks_prof_wasm_out(fp: i64);
extern fn ks_prof_wasm_again(code: i64);
extern fn ks_prof_wasm_called(code: i64);
extern fn ks_prof_wasm_host(fid: i64) -> i64;
extern fn ks_prof_at(pc: i64);
extern fn ks_prof_line(id: i64, pc: i64, line: i64);

const WHY_NEW: i64 = 1;       // `new` in the interpreter
const WHY_SPECIAL: i64 = 2;   // async function or generator
const WHY_COLD: i64 = 4;
const WHY_NEVER: i64 = 6;     // the compiler gave up on it
const WHY_SHORTCUT: i64 = 9;

var prof_inside: bool = false;
var prof_lines: bool = false;
var prof_calls: bool = false;   // count each call, also of a function that calls itself
var prof_places: bool = false;

fn prof_text(es: const Es&, s: i64, out: u8[>..]&) {
    if s < 0 || s >= es.strs.len { return; }
    let st = es.strs[s];
    let n = min(st.len, 190);
    // The end of a long URL says more than its start.
    for i in n {
        let u = es.units[st.start + st.len - n + i];
        out.push(if u >= 32 && u < 127 { u as! u8 } else { 63 });
    }
}
fn prof_flush(es: Es&) {
    if ks_prof_pending() == 0 { return; }
    loop {
        let id = ks_prof_next();
        if id == 0 { return; }
        let t = ks_prof_tmpl(id);
        if t < 0 || t >= es.tmpls.len { continue; }
        let tm = es.tmpls[t];
        let k, line, col = source_place(es, tm.src_start);
        var name: u8[>..] = [];
        var url: u8[>..] = [];
        prof_text(es, tm.name, name);
        if k >= 0 { prof_text(es, es.srcs[k].url, url); }
        let own = t < es.quiet_tmpls;
        ks_prof_meta(id, line, col, if k >= 0 { tm.src_start - es.srcs[k].start } else { -1 }, tm.code_len as i64, tm.flags as i64,
                     if own { 1 } else { 0 }, tm.src_end - tm.src_start);
        ks_prof_name(name[..], id);
        ks_prof_url(url[..], id);
        if prof_lines && !own { prof_table(es, id, t); }
    }
}
fn prof_enter(es: Es&, f: i64, t: i64, construct: bool, argc: i64) {
    prof_sync(es);
    let why = if construct { WHY_NEW }
        else if (es.tmpls[t].flags & (TF_GEN | TF_ASYNC)) != 0 { WHY_SPECIAL }
        else if t < es.jit_tmpl_state.len && es.jit_tmpl_state[t] < 0 { WHY_NEVER }
        else { WHY_COLD };
    ks_prof_enter(t, es.fp - 1, why);
    prof_flush(es);
}
fn prof_resume(es: Es&, t: i64) { prof_sync(es); ks_prof_resume(t, es.fp - 1); prof_flush(es); }
fn prof_jit(es: Es&, t: i64, osr: bool) -> i64 { prof_sync(es); let mark = ks_prof_jit(t, if osr { 1 } else { 0 }); prof_flush(es); return mark; }
fn prof_jit_in(es: Es&, t: i64) { prof_sync(es); ks_prof_jit_in(t, es.jit_fp - 1); prof_flush(es); }
fn prof_jit_out(es: const Es&) { ks_prof_jit_out(es.jit_fp); }
fn prof_call_in(t: i64, jfp: i64) { ks_prof_jit_in(t, jfp); }
fn prof_call_out(jfp: i64) { ks_prof_jit_out(jfp); }
fn prof_mid(t: i64) { ks_prof_mid(t); }
fn prof_ns() -> i64 { return ks_prof_ns(); }
fn prof_compiled(es: Es&, t: i64, since: i64) { if es.jit_tmpl_state[t] >= 0 { ks_prof_compiled(t, since); } prof_flush(es); }
fn prof_fp(fp: i64) { ks_prof_fp(fp, 0); }
fn prof_fp_keep(fp: i64) { ks_prof_fp(fp, 1); }
// Around run_leaf and host_leaf, see build.sh here. Those know the code to run,
// not the function, which is normally two places below its arguments.
fn prof_leaf_in(es: Es&, base: i64, tier: i64) -> i64 {
    if base < 2 { return -1; }
    let f = es.stack[base - 2];
    if f.k != VK_OBJ || es.objs[f.r].cls != OC_FUNC { return -1; }
    let t = es.objs[f.r].a;
    if (es.tmpl_tier[t] as i64) != tier { return -1; }
    prof_sync(es);
    let mark = ks_prof_leaf_in(t);
    prof_flush(es);
    return mark;
}
fn prof_leaf_out(mark: i64, ran: bool) { if mark >= 0 { ks_prof_leaf_out(mark, if ran { 1 } else { 0 }); } }
// Templates from `cut` on went away (-1: all but the browser's own). Their numbers get new meanings.
var prof_drop: i64 = 0;
var prof_dropped: bool = false;
fn prof_forget(cut: i64) { prof_drop = if prof_dropped { min(prof_drop, cut) } else { cut }; prof_dropped = true; }
fn prof_sync(es: const Es&) {
    if prof_dropped { ks_prof_forget(if prof_drop < 0 { es.quiet_tmpls } else { prof_drop }); prof_dropped = false; }
}
// native_call, gc_task and the like call themselves once more, inside a mark.
fn prof_first() -> bool { prof_inside = !prof_inside; return prof_inside; }
fn prof_native(es: Es&, id: i64, f: i64) -> i64 {
    let mark = ks_prof_mark();
    let fresh = ks_prof_native(id);
    if fresh != 0 {
        var name: u8[>..] = [];
        if f >= 0 && es.objs[f].seed_idx < 0 {
            let p = own_prop(es, f, A_NAME);
            if p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0 {
                let v = val_unpack(es.props[p].v);
                if v.k == VK_STR { prof_text(es, v.r, name); }
            }
        }
        ks_prof_meta(fresh, -1, -1, -1, -1, 0, -1, -1);
        ks_prof_name(name[..], fresh);
    }
    return mark;
}
fn prof_work(kind: i64) -> i64 {
    let mark = ks_prof_mark();
    ks_prof_work(kind);
    return mark;
}
// The snapshot in the program has no positions of the browser's own functions.
// While the build records it they are still there, so build.sh saves them.
fn prof_mapping() -> bool { return prof_places; }
fn prof_map(es: Es&, start: i64) {
    if !prof_places { return; }
    var line: u8[>..] = [];
    for t, i in es.tmpls {
        line.clear();
        format(line, "T ", i, " ", t.code_start, " ", t.src_start - start, " ", t.src_end - start, "\n");
        write_stderr(line[..]);
    }
    for pc, i in es.mark_pc {
        line.clear();
        format(line, "M ", pc, " ", es.mark_pos[i] - start, "\n");
        write_stderr(line[..]);
    }
}
fn prof_back(mark: i64) { ks_prof_back(mark); }

// The hooks below are called from places that instrument.py adds.
fn prof_document(es: const Es&, kind: i64, realm: i64, url: i64, name: i64) {
    var u: u8[>..] = [];
    var n: u8[>..] = [];
    prof_text(es, url, u);
    prof_text(es, name, n);
    ks_prof_document(u[..], n[..], kind, realm);
}
fn prof_wasm_read() -> i64 { return ks_prof_wasm_read(); }
fn prof_wasm_module(es: Es&, mark: i64, id: i64) {
    if id < 0 { ks_prof_wasm_module(es.w_src[..0], mark, -1, 0, 0); return; }
    let m = es.w_mods[id];
    ks_prof_wasm_module(es.w_src[m.src..m.src + m.len], mark, m.codes, m.ncodes, m.ifuncs);
}
fn prof_wasm_in(code: i64, fp: i64) { ks_prof_wasm_in(code, fp); }
fn prof_wasm_out(fp: i64) { ks_prof_wasm_out(fp); }
fn prof_wasm_again(code: i64) { ks_prof_wasm_again(code); }
fn prof_wasm_called(es: const Es&, fid: i64) { if es.w_fns[fid].code >= 0 { ks_prof_wasm_called(es.w_fns[fid].code); } }
// WebAssembly calls a function of scripts. It is named after the import that it was given for.
fn prof_wasm_host(es: Es&, fid: i64) -> i64 {
    let mark = ks_prof_mark();
    let fresh = ks_prof_wasm_host(fid);
    if fresh == 0 { return mark; }
    var name: u8[>..] = [];
    for x in es.w_insts {
        let m = es.w_mods[x.mod];
        for k in m.nimps {
            let p = es.w_imps[m.imps + k];
            if p.kind != 0 || es.w_links[x.funcs + p.idx - m.funcs] != fid || name.len > 0 { continue; }
            prof_text(es, p.m, name);
            name.push(46);
            prof_text(es, p.n, name);
        }
    }
    ks_prof_meta(fresh, -1, -1, -1, -1, 0, -1, -1);
        ks_prof_name(name[..], fresh);
    return mark;
}
// Which line the code of a function is from, one entry for each change
fn prof_table(es: Es&, id: i64, t: i64) {
    let from = es.tmpls[t].code_start;
    var lo: i64 = 0;
    var hi = es.mark_pc.len;
    while lo < hi { let m = (lo + hi) / 2; if es.mark_pc[m] < from { lo = m + 1; } else { hi = m; } }
    var was: i64 = -1;
    while lo < es.mark_pc.len && es.mark_pc[lo] < from + es.tmpls[t].code_len {
        let _k, line, _col = source_place(es, es.mark_pos[lo]);
        if line != was { ks_prof_line(id, es.mark_pc[lo] - from, line); was = line; }
        lo += 1;
    }
}
fn prof_begin() {
    var dir: u8[>..] = [];
    var one: u8[>..] = [];
    prof_places = ks_linux::getenv("KS_JS_PROFILE_MAP", one);
    if !ks_linux::getenv("KS_JS_PROFILE", dir) { return; }
    one.clear();
    prof_calls = ks_linux::getenv("KS_JS_PROFILE_NOINLINE", one) && one[..] == "1";
    one.clear();
    prof_lines = ks_linux::getenv("KS_JS_PROFILE_LINES", one) && one[..] == "1";
    ks_prof_open(dir[..], if prof_calls { 1 } else { 0 }, if prof_lines { 1 } else { 0 });
}
fn prof_at(pc: i64) { ks_prof_at(pc); }
