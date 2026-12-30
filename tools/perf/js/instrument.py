#!/usr/bin/env python3
"""Add the profiler's hooks that src/ does not have to a COPY of the source tree.

Called by build.sh. Every edit has an anchor and stops the build when the anchor
is gone or found more often than expected, so a changed engine gives an error
and not wrong numbers. What the hooks do is in es_prof.goose and recorder.goose.
"""
import re
import sys
from pathlib import Path

src = Path(sys.argv[1]).resolve()
if src == Path(__file__).resolve().parents[3] / 'src':
    raise SystemExit('refusing to change the checkout itself')


class File:
    def __init__(self, name):
        self.path = src / name
        self.text = self.path.read_text()

    def sub(self, pattern, new, count=1, within=None):
        """Replace a pattern that must be there `count` times, or only between two lines."""
        a, z = 0, len(self.text)
        if within:
            a = self.text.index(within[0])
            z = self.text.index(within[1], a)
        part, n = re.subn(pattern, new, self.text[a:z], flags=re.M)
        if n != count:
            raise SystemExit(f'{self.path.name}: found {n} times, expected {count}: {pattern}')
        self.text = self.text[:a] + part + self.text[z:]

    def wrap(self, name, params, result, before, after, recursive=False):
        """Put code before and after the body of a function. `it` is what it answers."""
        head = f'{"recursive " if recursive else ""}fn {name}({params})'
        args = ', '.join(p.split(':')[0].strip() for p in params.split(','))
        self.sub('^' + re.escape(f'{head} -> {result} {{'), f'{head.replace(name, name + "_plain")} -> {result} {{')
        self.text += f'{head} -> {result} {{\n    {before}\n    let it = {name}_plain({args});\n    {after}\n    return it;\n}}\n'

    def save(self):
        self.path.write_text(self.text)


# Built-ins and the interpreter run small functions through these two shortcuts.
LEAF = 'let mark = prof_leaf_in(es, base, %s);', 'prof_leaf_out(mark, it);'
f = File('es_tier.goose')
f.wrap('run_leaf', 'es: Es&, start_idx: i64, base: i64, argc: i64', 'bool', LEAF[0] % 'start_idx + HOT_CALLS', LEAF[1])
f.save()
f = File('ks_web.goose')
f.wrap('host_leaf', 'es: Es&, op: i64, base: i64, argc: i64', 'bool', LEAF[0] % '-op - 2', LEAF[1])
f.save()

# What each process is: its documents, or its worker. And reading what the host sent.
f = File('ks_engine.goose')
f.sub(r'^recursive fn commit\(es: Es&, msg: Val, keep: bool\) \{',
      r'''recursive fn commit(es: Es&, msg: Val, keep: bool) {
    let opts = param(es, msg, "opts");
    let worker = if opts.k == VK_OBJ { param(es, opts, "worker") } else { v_undef() };
    let frame = if opts.k == VK_OBJ { param(es, opts, "frame") } else { v_undef() };
    if worker.k == VK_OBJ {
        let kind: i64 = if param(es, worker, "service").k != VK_UNDEF { 5 } else if param_true(es, worker, "shared") { 4 } else { 3 };
        prof_document(es, kind, es.realm, param_str(es, msg, "url"), param_str(es, worker, "name"));
    } else if frame.k == VK_OBJ { prof_document(es, 2, es.realm, param_str(es, msg, "url"), param_str(es, frame, "parent")); }
    else { prof_document(es, 1, es.realm, param_str(es, msg, "url"), -1); }''')
f.sub(r'^    es_init\(es\);', r'\g<0>\n    prof_begin();')
f.sub(r'^    let msg = parse_line\(es, line\[j0\.\.\]\);', r'    let mark = prof_work(4);\n\g<0>\n    prof_back(mark);')
f.save()

# WebAssembly. A frame is on the profiler's stack as long as it is in es.w_fr:
# every place that adds one or takes one away says so, with its index.
f = File('es_wasm.goose')
f.sub(r'^import es_typed;', r'\g<0>\nimport es_prof;')
f.wrap('w_read_module', 'es: Es&, from: i64, check: bool', 'i64', 'let mark = prof_wasm_read();', 'prof_wasm_module(es, mark, if check { -1 } else { it });')
f.save()
f = File('es_wasm_run.goose')
f.sub(r'^    es\.w_fr\[es\.w_fp\] = f;', r'\g<0>\n    prof_wasm_in(f.code, es.w_fp);')
f.sub(r'^        w_frame\(es, fr\);', r'\g<0>\n        prof_wasm_again(fr.code);')
f.sub(r'\bes\.w_fp -= 1;', r'\g<0> prof_wasm_out(es.w_fp);', 11)
f.sub(r'\bes\.w_fp = floor;', r'\g<0> prof_wasm_out(floor);', 5, ('fn w_save_susp(', 'fn w_catcher('))
f.sub(r'^ +fp -= 1;', r'\g<0> prof_wasm_out(fp);', 3)
f.sub(r'^ +frs\[fp\] = WFrame \{.*code: (.*?) \};', r'\g<0> prof_wasm_in(\1, fp);', 2)
f.sub(r'^ +frs\[fp - 1\]\.code = (.*?);', r'\g<0> prof_wasm_out(fp - 1); prof_wasm_in(\1, fp - 1);')
f.wrap('w_host', 'es: Es&, fid: i64', 'bool', 'let mark = prof_wasm_host(es, fid);', 'prof_back(mark);', recursive=True)
for name in 'w_call_js', 'w_call_promising':
    f.sub(rf'^recursive fn {name}\(es: Es&, fid: i64, args: i64\) -> Val, bool \{{', r'\g<0>\n    prof_wasm_called(es, fid);')
f.save()

# Lines, only with --lines: the interpreter says at every operation where it is, and register
# code is off.
f = File('es_vm.goose')
f.sub(r'^        let op_pc = pc;', r'\g<0>\n        if prof_lines { prof_at(op_pc - code_base); }')
f.save()

# Register code: a frame for each call from outside, each loop entered, and each call from one to another.
f = File('es_jit.goose')
f.sub(r'^import es_lib3;', r'\g<0>\nimport es_prof;')
f.sub(r'^fn jit_on_script_gc\(\) \{', r'\g<0> prof_forget(-1);')
f.sub(r'^fn jit_on_script_cut\(cut: i64\) \{', r'\g<0>\n    prof_forget(cut);')
f.sub(r'if es\.loading_prelude \|\|', r'if prof_lines || es.loading_prelude ||', 2)
f.sub(r'(let self_ok = )', r'\1!prof_calls && ')
f.sub(r'^    let status, ret_u, _ = jit_exec\((?:.|\n)*?\n    \);', r'    let mark = prof_jit(es, jf.tmpl as i64, false);\n\g<0>\n    prof_back(mark);', within=('fn jit_try_call', 'fn jit_enter_loop'))
f.sub(r'^    let status, ret_u, deopt_bc = jit_exec\((?:.|\n)*?\n    \);', r'    let mark = prof_jit(es, t, true);\n\g<0>\n    prof_back(mark);\n    if status == JIT_DONE_MID { prof_mid(t); }')
f.sub(r'^( +else \{ es\.jit_frames\.push\(fr\); \}\n +es\.jit_fp \+= 1;)', r'\1 prof_jit_in(es, es.jit_fns[cfn_id].tmpl as i64);', 9)
f.sub(r'^ +es\.jit_fp -= 1;', r'\g<0> prof_jit_out(es);', 3, ('fn jit_catch_exc(', 'fn jit_try_call('))
f.sub(r'^            es\.jit_fp = h_jfp;', r'\g<0> prof_jit_out(es);')
f.sub(r'^fn jit_try_inline_fn\(.*\{', r'\g<0>\n    if prof_calls { return 0; }')
# Callbacks of forEach and the like
f.sub(r'^    let nst, nret, _ = jit_exec\((?:.|\n)*?\n    \);', r'    let mark = prof_jit(es, cfn.tmpl as i64, false);\n\g<0>\n    prof_back(mark);', within=('fn jit_run_cb_u64(', 'fn jit_init_cb_ctx('))
# The same through the loop below. If that gives up, jit_exec goes on with the frames that are open.
FAST = 'fn jit_run_cb_fast(', 'fn jit_try_coll_foreach('
f.sub(r'^    let new_cfp, peak_top, fast_ret_u, done_ok = jit_run_call\((?:.|\n)*?\n    \);', r'    let mark = prof_jit(es, cfn.tmpl as i64, false);\n\g<0>\n    prof_flush(es);\n    if done_ok { prof_back(mark); }', within=FAST)
f.sub(r'^    let nst, nret, _ = jit_exec\((?:.|\n)*?\n    \);', r'\g<0>\n    prof_back(mark);', within=FAST)
# The loop that runs whole trees of calls doesn't know `es`. Names are written down after it.
CALLS = 'fn jit_run_call(', 'fn jit_sync_frames('
f.sub(r'^( +)let gnslots: i64 = gfn\.nslots;', r'\1prof_call_in(gfn.tmpl as i64, ctx.base_jfp + cfp - 1);\n\g<0>', within=CALLS)
f.sub(r'^                    cfp \+= 1;', r'\g<0> prof_call_in(cfn.tmpl as i64, ctx.base_jfp + cfp - 1);', within=CALLS)
f.sub(r'^                    cfp -= 1;', r'\g<0> prof_call_out(ctx.base_jfp + cfp);', within=CALLS)
f.sub(r'^            let new_cfp, peak_top, fast_ret_u, done_ok = jit_run_call\((?:.|\n)*?\n            \);', r'            prof_sync(es);\n\g<0>\n            prof_flush(es);')
f.wrap('jit_compile', 'es: Es&, t: i64', 'i64', 'let began = prof_ns();', 'prof_compiled(es, t, began);')
f.save()

# The host passes few of its variables on.
f = File('ks_host_io.goose')
f.sub(r'let limit_names: const u8\[:\]\[5\] = \[', 'let limit_names: const u8[:][8] = [\n        "KS_JS_PROFILE", "KS_JS_PROFILE_NOINLINE", "KS_JS_PROFILE_LINES",')
f.save()
f = File('ks_host.goose')
f.sub(r'^    es_init\(es\);', r'\g<0>\n    prof_begin();')
f.save()
f = File('es_gc.goose')
f.wrap('gc_task', 'es: Es&, since: HeapMark', 'i64', 'let mark = prof_work(1);', 'prof_back(mark);')
f.wrap('gc_reclaim', 'es: Es&, force: bool = false', 'bool', 'let mark = prof_work(1);', 'prof_back(mark);')
f.save()
f = File('ks_linux_host.goose')
f.sub(r'^export fn ksl_fork\(\).*\n', '')
f.text += (Path(sys.argv[2]).read_text() + (Path(__file__).parent / 'recorder.goose').read_text())
f.save()
