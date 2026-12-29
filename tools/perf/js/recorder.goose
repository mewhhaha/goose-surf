
// The JavaScript profiler's recorder. build.sh in tools/perf/js appends this and the
// output of offsets.c to a copy of ks_linux_host.goose, which both programs link.
//
// Every process that runs JavaScript has a stack of the functions running, in
// a file that it shares with sampler.c. The interpreters push and pop through
// es_prof.goose. The sampler reads it from outside: no signals, no system calls
// in the page, nothing that its sandbox would have to allow.
// Without KS_JS_PROFILE there is no file and every call returns at once.
const PR_TMPLS: i64 = 4194304;   // tables of 4-byte entries in private memory
const PR_FRAMES: i64 = 65536;
var pr: i64 = 0;                 // the shared file
var pr_mem: i64 = 0;
var pr_map: i64 = 0;             // template -> id, 0 when not known yet
var pr_natives: i64 = 0;
var pr_fp: i64 = 0;              // stack depth below each frame: interpreter, register code, wasm
var pr_jfp: i64 = 0;
var pr_wfp: i64 = 0;
var pr_queue: i64 = 0;           // ids without a name
var pr_codes: i64 = 0;           // wasm function -> id
var pr_imports: i64 = 0;
var pr_mods: i64 = 0;            // modules: codes, ncodes, ifuncs, table of names
var pr_text: i64 = 0;            // names of wasm functions
var pr_nqueue: i64 = 0;
var pr_top: i64 = 0;
var pr_nmods: i64 = 0;
var pr_used: i64 = 0;
var pr_dir: u8[512] = [0; 512];
var pr_dirlen: i64 = 0;
const PR_TEXT: i64 = 67108864;

fn pr_min(a: i64, b: i64) -> i64 { return if a < b { a } else { b }; }
fn pr_max(a: i64, b: i64) -> i64 { return if a > b { a } else { b }; }
fn pr_add(at: i64, n: i64) { host_store64(at, host_load64(at) + n); }
fn pr_add32(at: i64, n: i64) { host_store32(at, host_load32(at) + n); }
fn pr_f(id: i64) -> i64 { return pr + PA_FNS + id * PF_SIZE; }
fn pr_depth() -> i64 { return host_load32(pr + PA_DEPTH); }
fn pr_set(d: i64) { host_store32(pr + PA_DEPTH, d); }
fn pr_push(kind: i64, id: i64) {
    let d = pr_depth();
    if d < PA_MAXDEPTH { host_store32(pr + PA_STACK + d * 4, kind * 16777216 + id); host_store32(pr + PA_AT + d * 4, 0); }
    pr_set(d + 1);
}
fn pr_byte(at: i64) -> i64 { return host_load32(at) & 255; }
fn pr_path(out: u8[:], temporary: bool) {
    for i in pr_dirlen { out[i] = pr_dir[i]; }
    var n = pr_dirlen;
    out[n] = '/'; n += 1;
    if temporary { out[n] = '.'; n += 1; }
    let pid = host_syscall(NR_GETPID, 0, 0, 0, 0, 0, 0);
    var size: i64 = 1;
    while size * 10 <= pid { size *= 10; }
    while size > 0 { out[n] = (48 + pid / size % 10) as! u8; n += 1; size /= 10; }
    out[n] = '.';
    if temporary { out[n + 1] = 't'; out[n + 2] = 'm'; out[n + 3] = 'p'; }
    else { out[n + 1] = 'p'; out[n + 2] = 'r'; out[n + 3] = 'o'; out[n + 4] = 'f'; }
}
fn pr_open(fresh: bool, noinline: i64, lines: i64) {
    var tmp: u8[600] = [0; 600];
    var path: u8[600] = [0; 600];
    pr_path(tmp[..], true);
    pr_path(path[..], false);
    let fd = again(NR_OPENAT, -100, host_address(tmp[..]), 0x80242, 0x180); // O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC
    if fd < 0 { pr = 0; return; }
    let _ = host_syscall(77, fd, PA_SIZE, 0, 0, 0, 0); // ftruncate
    let n = host_syscall(NR_MMAP, 0, PA_SIZE, 3, 1, fd, 0);
    let _ = host_syscall(NR_CLOSE, fd, 0, 0, 0, 0, 0);
    if n < 0 { pr = 0; return; }
    if !fresh {
        // A page starts with the functions its factory knew, not with its counts.
        let count = host_load32(pr + PA_NFNS);
        for i in count {
            let from = pr_f(i) + PF_COMPILED;
            let to = n + PA_FNS + i * PF_SIZE + PF_COMPILED;
            host_copy(to, from, PF_SIZE - PF_COMPILED);
        }
        host_store32(n + PA_NFNS, count);
        host_store32(n + PA_NOINLINE, host_load32(pr + PA_NOINLINE));
        host_store32(n + PA_LINES, host_load32(pr + PA_LINES));
        host_store32(n + PA_FORKED, 1);
        let _ = host_syscall(NR_MUNMAP, pr, PA_SIZE, 0, 0, 0, 0);
    } else {
        host_store32(n + PA_NFNS, PA_FIRST);
        host_store32(n + PA_NOINLINE, noinline);
        host_store32(n + PA_LINES, lines);
    }
    host_store32(n + PA_PID, host_syscall(NR_GETPID, 0, 0, 0, 0, 0, 0));
    host_store32(n + PA_PPID, host_syscall(NR_GETPPID, 0, 0, 0, 0, 0, 0));
    host_store32(n, PA_MAGIC);
    pr = n;
    let _ = host_syscall(82, host_address(tmp[..]), host_address(path[..]), 0, 0, 0, 0); // rename
}
export fn ks_prof_open(ptr: i64, len: i64, noinline: i64, lines: i64) {
    if len <= 0 || !copy_cpath(ptr, len, pr_dir[..]) { return; }
    pr_dirlen = len;
    let words = PR_TMPLS * 3 + 8192 + PR_FRAMES * 3 + 4096;
    let mem = host_syscall(NR_MMAP, 0, words * 4 + 65536 + PR_TEXT, 3, 0x4022, -1, 0); // private, anonymous, no reserve
    if mem < 0 { return; }
    pr_map = mem;
    pr_codes = pr_map + PR_TMPLS * 4;
    pr_imports = pr_codes + PR_TMPLS * 4;
    pr_natives = pr_imports + PR_TMPLS * 4;
    pr_fp = pr_natives + 8192 * 4;
    pr_jfp = pr_fp + PR_FRAMES * 4;
    pr_wfp = pr_jfp + PR_FRAMES * 4;
    pr_queue = pr_wfp + PR_FRAMES * 4;
    pr_mods = pr_queue + 4096 * 4;
    pr_text = pr_mods + 65536;
    pr_open(true, noinline, lines);
}
export fn ksl_fork() -> i64 {
    let pid = host_syscall(NR_FORK, 0, 0, 0, 0, 0, 0);
    if pid == 0 && pr != 0 { pr_open(false, 0, 0); }
    return pid;
}
fn pr_new(tmpl: i64, kind: i64) -> i64 {
    let id = host_load32(pr + PA_NFNS);
    if id >= PA_MAXFNS { return 0; }
    host_store32(pr_f(id) + PF_TMPL, tmpl);
    host_store32(pr_f(id) + PF_KIND, kind);
    host_store32(pr + PA_NFNS, id + 1);
    return id;
}
fn pr_fn(t: i64) -> i64 {
    if t < 0 || t >= PR_TMPLS { return 0; }
    let at = pr_map + t * 4;
    var id = host_load32(at);
    if id == 0 {
        id = pr_new(t, PK_FN);
        host_store32(at, id);
        if t > pr_top { pr_top = t; }
        if id != 0 && pr_nqueue < 4096 { host_store32(pr_queue + pr_nqueue * 4, id); pr_nqueue += 1; }
    }
    return id;
}
export fn ks_prof_on() -> i64 { return if pr != 0 { 1 } else { 0 }; }
export fn ks_prof_enter(tmpl: i64, fp: i64, why: i64) {
    if pr == 0 { return; }
    let id = pr_fn(tmpl);
    pr_add(pr_f(id) + PF_INT, 1);
    pr_add(pr_f(id) + PF_WHY + why * 8, 1);
    host_store32(pr_fp + (fp & 0xffff) * 4, pr_depth());
    pr_push(PW_INT, id);
}
export fn ks_prof_resume(tmpl: i64, fp: i64) {
    if pr == 0 { return; }
    let id = pr_fn(tmpl);
    pr_add(pr_f(id) + PF_RESUMES, 1);
    host_store32(pr_fp + (fp & 0xffff) * 4, pr_depth());
    pr_push(PW_INT, id);
}
export fn ks_prof_fp(fp: i64, keep: i64) { if pr != 0 { pr_set(host_load32(pr_fp + (fp & 0xffff) * 4) + keep); } }
export fn ks_prof_mark() -> i64 { return if pr != 0 { pr_depth() } else { 0 }; }
export fn ks_prof_back(mark: i64) { if pr != 0 { pr_set(mark); } }
// Register code: called from outside, entered in the middle of a loop, or one calls another.
export fn ks_prof_jit(tmpl: i64, osr: i64) -> i64 {
    if pr == 0 { return 0; }
    let mark = pr_depth();
    let id = pr_fn(tmpl);
    pr_add(pr_f(id) + (if osr != 0 { PF_OSR } else { PF_JIT }), 1);
    pr_push(if osr != 0 { PW_OSR } else { PW_JIT }, id);
    return mark;
}
export fn ks_prof_jit_in(tmpl: i64, jfp: i64) {
    if pr == 0 { return; }
    host_store32(pr_jfp + (jfp & 0xffff) * 4, pr_depth());
    let _ = ks_prof_jit(tmpl, 0);
}
export fn ks_prof_jit_out(jfp: i64) { if pr != 0 { pr_set(host_load32(pr_jfp + (jfp & 0xffff) * 4)); } }
export fn ks_prof_mid(tmpl: i64) { if pr != 0 { pr_add(pr_f(pr_fn(tmpl)) + PF_MID, 1); } }
export fn ks_prof_ns() -> i64 { return if pr != 0 { ksl_clock_monotonic_ns() } else { 0 }; }
export fn ks_prof_compiled(tmpl: i64, since: i64) {
    if pr == 0 { return; }
    let f = pr_f(pr_fn(tmpl));
    pr_add32(f + PF_COMPILED, 1);
    pr_add(f + PF_COMPILE_NS, ksl_clock_monotonic_ns() - since);
}
export fn ks_prof_leaf_in(tmpl: i64) -> i64 {
    if pr == 0 { return -1; }
    let mark = pr_depth();
    pr_push(PW_INT, pr_fn(tmpl));
    return mark;
}
export fn ks_prof_leaf_out(mark: i64, ran: i64) {
    if pr == 0 { return; }
    if ran != 0 && mark < PA_MAXDEPTH { pr_add(pr_f(host_load32(pr + PA_STACK + mark * 4) & 0xffffff) + PF_LEAF, 1); }
    pr_set(mark);
}
export fn ks_prof_work(kind: i64) { if pr != 0 { pr_add(pr_f(kind) + PF_INT, 1); pr_push(PW_WORK, kind); } }
// Answers the id if this is the first call, so that it gets a name.
export fn ks_prof_native(nid: i64) -> i64 {
    if pr == 0 { return 0; }
    let at = pr_natives + (nid & 8191) * 4;
    var fresh: i64 = 0;
    if host_load32(at) == 0 { fresh = pr_new(nid, PK_NATIVE); host_store32(at, fresh); }
    let id = host_load32(at);
    pr_add(pr_f(id) + PF_INT, 1);
    pr_push(PW_NAT, id);
    return fresh;
}
export fn ks_prof_forget(cut: i64) {
    if pr == 0 { return; }
    for t in cut..pr_top + 1 { host_store32(pr_map + t * 4, 0); }
    pr_top = pr_max(cut, 0);
    pr_nqueue = 0;
}
export fn ks_prof_pending() -> i64 { return pr_nqueue; }
// The next function that needs a name: its id and template.
export fn ks_prof_next() -> i64 {
    if pr_nqueue == 0 { return 0; }
    pr_nqueue -= 1;
    return host_load32(pr_queue + pr_nqueue * 4);
}
export fn ks_prof_tmpl(id: i64) -> i64 { return host_load32(pr_f(id) + PF_TMPL); }
fn pr_put(to: i64, cap: i64, ptr: i64, len: i64) {
    let n = pr_min(len, cap - 1);
    if n > 0 { host_copy(to, span(ptr, len) + len - n, n); }
    host_store32(to + pr_max(n, 0) - (if n >= cap - 4 { 3 } else { 0 }), if n >= cap - 4 { host_load32(to + n - 3) & 0xffffff } else { 0 });
}
export fn ks_prof_meta(id: i64, line: i64, col: i64, pos: i64, code_len: i64, flags: i64, prelude: i64, src_len: i64) {
    let f = pr_f(id);
    host_store32(f + PF_LINE, line); host_store32(f + PF_COL, col); host_store64(f + PF_POS, pos); host_store32(f + PF_CODE_LEN, code_len);
    host_store32(f + PF_FLAGS, flags); host_store32(f + PF_PRELUDE, prelude); host_store64(f + PF_SRC_LEN, src_len);
}
export fn ks_prof_name(ptr: i64, len: i64, id: i64) { pr_put(pr_f(id) + PF_NAME, 96, ptr, len); }
export fn ks_prof_url(ptr: i64, len: i64, id: i64) { pr_put(pr_f(id) + PF_URL, 200, ptr, len); }
export fn ks_prof_document(uptr: i64, ulen: i64, nptr: i64, nlen: i64, kind: i64, realm: i64) {
    if pr == 0 { return; }
    let n = host_load32(pr + PA_NDOCS);
    if n >= PA_MAXDOCS { return; }
    let d = pr + PA_DOCS + n * PD_SIZE;
    host_store32(d, kind); host_store32(d + 4, realm);
    pr_put(d + PD_URL, 200, uptr, ulen);
    pr_put(d + PD_NAME, 96, nptr, nlen);
    host_store32(pr + PA_NDOCS, n + 1);
}

// WebAssembly runs in an interpreter (src/es_wasm_run.goose). A function is known by
// its number in es.w_codes, which only grows, and an import by its number in
// es.w_fns. Names come from the module: its name section, or else its exports.
var pr_at: i64 = 0;
var pr_end: i64 = 0;
fn pr_leb() -> i64 {
    var v: i64 = 0;
    var s: i64 = 0;
    while pr_at < pr_end {
        let x = pr_byte(pr_at);
        pr_at += 1;
        if s < 32 { v |= (x & 127) << s; }
        s += 7;
        if x < 128 { break; }
    }
    return v;
}
fn pr_part() -> i64 { let n = pr_leb(); return pr_min(pr_at + n, pr_end); } // the end of a length and that many bytes
fn pr_wname(names: i64, count: i64, i: i64, from: i64, to: i64, better: bool) {
    if i < 0 || i >= count || (!better && host_load64(names + i * 8) != 0) || pr_used + 256 > PR_TEXT { return; }
    let n = pr_min(to - from, 95);
    let at = pr_text + pr_used;
    host_copy(at, from, n);
    host_store32(at + n, 0);
    host_store64(names + i * 8, at);
    pr_used += n + 4;
}
fn pr_wnames(names: i64, count: i64, bytes: i64, len: i64) {
    let end = bytes + len;
    pr_at = bytes + 8;
    while pr_at < end {
        pr_end = end;
        let id = pr_byte(pr_at);
        pr_at += 1;
        let stop = pr_part();
        pr_end = stop;
        if id == 7 {
            for _ in pr_leb() {
                if pr_at >= stop { break; }
                let to = pr_part();
                let from = pr_at;
                pr_at = to;
                let kind = pr_byte(pr_at);
                pr_at += 1;
                let i = pr_leb();
                if kind == 0 { pr_wname(names, count, i, from, to, false); }
            }
        } else if id == 0 {
            let to = pr_part();
            if to - pr_at == 4 && host_load32(pr_at) == 0x656d616e { // "name"
                pr_at = to;
                while pr_at < stop {
                    pr_end = stop;
                    let sub = pr_byte(pr_at);
                    pr_at += 1;
                    let last = pr_part();
                    pr_end = last;
                    if sub == 1 {
                        for _ in pr_leb() {
                            if pr_at >= last { break; }
                            let i = pr_leb();
                            let e = pr_part();
                            pr_wname(names, count, i, pr_at, e, true);
                            pr_at = e;
                        }
                    }
                    pr_at = last;
                }
            }
        }
        pr_at = stop;
    }
}
// A module is read: a row of its own, so that each has its time and size.
export fn ks_prof_wasm_read() -> i64 {
    if pr == 0 { return 0; }
    let mark = pr_depth();
    let id = pr_new(0, PK_WMODULE);
    pr_add(pr_f(id) + PF_INT, 1);
    host_store64(pr_f(id) + PF_POS, ksl_clock_monotonic_ns());
    pr_push(PW_WORK, id);
    return mark;
}
export fn ks_prof_wasm_module(ptr: i64, len: i64, mark: i64, codes: i64, ncodes: i64, ifuncs: i64) {
    if pr == 0 { return; }
    let f = pr_f(host_load32(pr + PA_STACK + mark * 4) & 0xffffff);
    host_store64(f + PF_COMPILE_NS, ksl_clock_monotonic_ns() - host_load64(f + PF_POS));
    host_store64(f + PF_POS, 0);
    host_store32(f + PF_TMPL, -1); // only validated, or not valid
    let count = ifuncs + ncodes;
    if codes >= 0 && pr_nmods < 2000 && pr_used + count * 8 + 16 < PR_TEXT {
        let m = pr_mods + pr_nmods * 32;
        pr_used = (pr_used + 7) / 8 * 8;
        let names = pr_text + pr_used;
        pr_used += count * 8;
        host_store64(m, codes); host_store64(m + 8, ncodes); host_store64(m + 16, ifuncs); host_store64(m + 24, names);
        if len > 8 { pr_wnames(names, count, span(ptr, len), len); }
        host_store32(f + PF_TMPL, pr_nmods);
        host_store32(f + PF_LINE, ncodes);
        host_store64(f + PF_SRC_LEN, len);
        pr_nmods += 1;
    }
    pr_set(mark);
}
fn pr_wfunc(code: i64) -> i64 { // code -1 is the start value of a global and the like
    if code + 1 >= PR_TMPLS { return 0; }
    let at = pr_codes + (code + 1) * 4;
    if host_load32(at) != 0 { return host_load32(at); }
    let id = pr_new(-1, PK_WFUNC);
    host_store32(at, id);
    let f = pr_f(id);
    host_store32(f + PF_LINE, -1);
    var k = pr_nmods - 1;
    while code >= 0 && k >= 0 {
        let m = pr_mods + k * 32;
        let i = code - host_load64(m);
        if i >= 0 && i < host_load64(m + 8) {
            let n = host_load64(m + 16) + i;
            host_store32(f + PF_TMPL, k);
            host_store32(f + PF_LINE, n);
            let name = host_load64(host_load64(m + 24) + n * 8);
            if name != 0 { host_copy(f + PF_NAME, name, 96); }
            break;
        }
        k -= 1;
    }
    return id;
}
export fn ks_prof_wasm_in(code: i64, fp: i64) {
    if pr == 0 { return; }
    let id = pr_wfunc(code);
    pr_add(pr_f(id) + PF_INT, 1);
    host_store32(pr_wfp + (fp & 0xffff) * 4, pr_depth());
    pr_push(PW_WASM, id);
}
export fn ks_prof_wasm_out(fp: i64) { if pr != 0 { pr_set(host_load32(pr_wfp + (fp & 0xffff) * 4)); } }
// The frame just added was there before a promise suspended it.
export fn ks_prof_wasm_again(code: i64) { if pr != 0 { let f = pr_f(pr_wfunc(code)); pr_add(f + PF_INT, -1); pr_add(f + PF_RESUMES, 1); } }
export fn ks_prof_wasm_called(code: i64) { if pr != 0 { pr_add(pr_f(pr_wfunc(code)) + PF_FROM_JS, 1); } }
export fn ks_prof_wasm_host(fid: i64) -> i64 {
    if pr == 0 { return 0; }
    let at = pr_imports + pr_min(fid, PR_TMPLS - 1) * 4;
    var fresh: i64 = 0;
    if host_load32(at) == 0 { fresh = pr_new(fid, PK_WIMPORT); host_store32(at, fresh); }
    let id = host_load32(at);
    pr_add(pr_f(id) + PF_INT, 1);
    pr_push(PW_WASM, id);
    return fresh;
}
export fn ks_prof_at(pc: i64) { if pr != 0 { let d = pr_depth(); if d > 0 && d <= PA_MAXDEPTH { host_store32(pr + PA_AT + d * 4 - 4, pc); } } }
export fn ks_prof_line(id: i64, pc: i64, line: i64) {
    if pr == 0 { return; }
    let n = host_load32(pr + PA_NMARKS);
    if n >= PA_MAXMARKS { pr_add32(pr + PA_LOST, 1); return; }
    let m = pr + PA_MARKS + n * 12;
    host_store32(m, id); host_store32(m + 4, pc); host_store32(m + 8, line);
    host_store32(pr + PA_NMARKS, n + 1);
}
