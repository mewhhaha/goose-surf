// The JavaScript profiler's side of the VM. build.sh here puts this file in
// the place of src/es_prof.goose. es_jit_prof.h keeps the data.
import es_core;

const JS_PROF = true;
extern fn ks_prof_enter(tmpl: i64, fp: i64, why: i64);
extern fn ks_prof_resume(tmpl: i64, fp: i64);
extern fn ks_prof_fp(fp: i64, keep: i64);
extern fn ks_prof_mark() -> i64;
extern fn ks_prof_back(mark: i64);
extern fn ks_prof_leaf_in(tmpl: i64) -> i64;
extern fn ks_prof_leaf_out(mark: i64, ran: i64);
extern fn ks_prof_native(nid: i64) -> i64;
extern fn ks_prof_work(kind: i64);
extern fn ks_prof_forget(cut: i64);
extern fn ks_prof_pending() -> i64;
extern fn ks_prof_next(out: i64[:]) -> i64;
extern fn ks_prof_meta(id: i64, nums: i64[:], name: u8[:], url: u8[:]);
extern fn ks_prof_wants_map() -> i64;
extern fn ks_prof_map(kind: i64, row: i64[:]);
extern fn ks_prof_site(at: i64, line: i64, col: i64);

extern fn ks_prof_document(kind: i64, realm: i64, url: u8[:], name: u8[:]);
extern fn ks_prof_wasm_read() -> i64;
extern fn ks_prof_wasm_module(mark: i64, codes: i64, ncodes: i64, ifuncs: i64, bytes: const u8[:]);
extern fn ks_prof_wasm_in(code: i64, fp: i64);
extern fn ks_prof_wasm_out(fp: i64);
extern fn ks_prof_wasm_again(code: i64);
extern fn ks_prof_wasm_called(code: i64);
extern fn ks_prof_wasm_host(fid: i64) -> i64;
extern fn ks_prof_lines() -> i64;
extern fn ks_prof_at(pc: i64);
extern fn ks_prof_marks(pcs: const i64[:]);
extern fn ks_prof_line(id: i64, pc: i64, line: i64);

const WHY_NEW: i64 = 1;       // `new` in the interpreter
const WHY_SPECIAL: i64 = 2;   // async function or generator
const WHY_NOT_NOW: i64 = 3;   // jit_allowed says no
const WHY_ASK_JIT: i64 = 0;   // es_jit_prof.h looks at the compiler's state

var prof_inside: bool = false;
var prof_lines: bool = false;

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
    var next: i64[4] = [0; 4];
    var nums: i64[8] = [0; 8];
    loop {
        let kind = ks_prof_next(next[..]);
        if kind == 0 { return; }
        let t = next[1];
        if t < 0 || t >= es.tmpls.len { continue; }
        if kind == 2 {
            // A place that left compiled code
            let _k, line, col = source_place(es, code_pos(es, t, es.tmpls[t].code_start + next[2]));
            ks_prof_site(next[0], line, col);
            continue;
        }
        let tm = es.tmpls[t];
        let k, line, col = source_place(es, tm.src_start);
        var name: u8[>..] = [];
        var url: u8[>..] = [];
        prof_text(es, tm.name, name);
        if k >= 0 { prof_text(es, es.srcs[k].url, url); }
        nums[0] = line; nums[1] = col;
        nums[2] = if k >= 0 { tm.src_start - es.srcs[k].start } else { -1 };
        nums[3] = tm.code_len; nums[4] = tm.flags; nums[5] = t;
        nums[6] = if t < es.quiet_tmpls { 1 } else { 0 };
        nums[7] = tm.src_end - tm.src_start;
        ks_prof_meta(next[0], nums[..], name[..], url[..]);
        if prof_lines && nums[6] == 0 { prof_table(es, next[0], t); }
    }
}
fn prof_enter(es: Es&, f: i64, t: i64, construct: bool, argc: i64) {
    let why = if construct { WHY_NEW }
        else if (es.tmpls[t].flags & (TF_GEN | TF_ASYNC)) != 0 { WHY_SPECIAL }
        else if !jit_allowed(es, f, argc) { WHY_NOT_NOW }
        else { WHY_ASK_JIT };
    ks_prof_enter(t, es.fp - 1, why);
    prof_flush(es);
}
fn prof_resume(es: Es&, t: i64) { ks_prof_resume(t, es.fp - 1); prof_flush(es); }
fn prof_mid(t: i64, fp: i64) { ks_prof_resume(t, fp); }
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
    let mark = ks_prof_leaf_in(t);
    prof_flush(es);
    return mark;
}
fn prof_leaf_out(mark: i64, ran: bool) { if mark >= 0 { ks_prof_leaf_out(mark, if ran { 1 } else { 0 }); } }
fn prof_forget(cut: i64) { ks_prof_forget(cut); }
// native_call, gc_task and the like call themselves once more, inside a mark.
fn prof_first() -> bool { prof_inside = !prof_inside; return prof_inside; }
fn prof_native(es: Es&, id: i64, f: i64) -> i64 {
    let mark = ks_prof_mark();
    let fresh = ks_prof_native(id);
    if fresh != 0 {
        var name: u8[>..] = [];
        var none: u8[0] = [];
        var nums: i64[8] = [-1; 8];
        nums[4] = 0; nums[5] = id;
        if f >= 0 && es.objs[f].seed_idx < 0 {
            let p = own_prop(es, f, A_NAME);
            if p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0 {
                let v = val_unpack(es.props[p].v);
                if v.k == VK_STR { prof_text(es, v.r, name); }
            }
        }
        ks_prof_meta(fresh, nums[..], name[..], none[..]);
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
fn prof_mapping() -> bool { return ks_prof_wants_map() != 0; }
fn prof_map(es: Es&, start: i64) {
    if ks_prof_wants_map() == 0 { return; }
    var row: i64[4] = [0; 4];
    for t, i in es.tmpls {
        row[0] = i; row[1] = t.code_start; row[2] = t.src_start - start; row[3] = t.src_end - start;
        ks_prof_map(0, row[..]);
    }
    for pc, i in es.mark_pc {
        row[0] = pc; row[1] = es.mark_pos[i] - start;
        ks_prof_map(1, row[..]);
    }
}
fn prof_back(mark: i64) { ks_prof_back(mark); }

// The hooks below are called from places that instrument.py adds.
fn prof_document(es: const Es&, kind: i64, realm: i64, url: i64, name: i64) {
    var u: u8[>..] = [];
    var n: u8[>..] = [];
    prof_text(es, url, u);
    prof_text(es, name, n);
    ks_prof_document(kind, realm, u[..], n[..]);
}
fn prof_wasm_read() -> i64 { return ks_prof_wasm_read(); }
fn prof_wasm_module(es: Es&, mark: i64, id: i64) {
    if id < 0 { ks_prof_wasm_module(mark, -1, 0, 0, es.w_src[..0]); return; }
    let m = es.w_mods[id];
    ks_prof_wasm_module(mark, m.codes, m.ncodes, m.ifuncs, es.w_src[m.src..m.src + m.len]);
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
    var none: u8[0] = [];
    var nums: i64[8] = [-1; 8];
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
    ks_prof_meta(fresh, nums[..], name[..], none[..]);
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
fn prof_begin() { prof_lines = ks_prof_lines() != 0; }
fn prof_at(pc: i64) { ks_prof_at(pc); }
fn prof_marks(es: Es&) { ks_prof_marks(es.mark_pc[..]); }
