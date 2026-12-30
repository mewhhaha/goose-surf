#!/usr/bin/env python3
"""Add memory and collector probes to a COPY of the source tree.

Called by build.sh. Never run it on the checkout itself. Each edit has an exact
anchor and stops the build when the anchor is gone, so that a changed engine
gives an error and not wrong numbers.
"""
import re
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve()
if not (root / '.memprof-copy').exists():
    raise SystemExit('refusing to change a tree that build.sh did not copy')
src = root / 'src'
HERE = Path(__file__).resolve().parent


def replace(text, old, new, count=1):
    if text.count(old) != count:
        raise SystemExit(f'anchor found {text.count(old)} times, expected {count}: {old!r}')
    return text.replace(old, new)


def function(name, text=None):
    m = re.search(rf'^(?:recursive |inline )*fn {name}\(.*?^}}\n', text if text is not None else gc, re.M | re.S)
    if not m:
        raise SystemExit(f'no function {name}')
    return m[0]


def edit(name, *changes):
    text = (src / name).read_text()
    for change in changes:
        text = replace(text, *change)
    (src / name).write_text(text)


# Goose packs its records, so a size is the sum of the fields.
SCALAR = dict(i8=1, u8=1, bool=1, i16=2, u16=2, i32=4, u32=4, f32=4, i64=8, u64=8, f64=8)


def without_comments(s):
    return re.sub(r'//[^\n]*', '', s)


core_file = src / 'es_core.goose'
core = core_file.read_text()
structs = {}
for f in src.glob('*.goose'):
    for m in re.finditer(r'^struct (\w+) \{(.*?)\}\s*$', without_comments(f.read_text()), re.M | re.S):
        structs.setdefault(m[1], m[2])


def split_fields(body):
    depth, start = 0, 0
    for i, c in enumerate(body):
        if c in '{[(<':
            depth += 1
        elif c in '}])>':
            depth -= 1
        elif c == ',' and depth == 0:
            yield body[start:i]
            start = i + 1
    yield body[start:]


unknown = set()
constants = dict(re.findall(r'^const (\w+): i64 = (\w+);', core, re.M))


def size(t):
    t = t.strip()
    if t in SCALAR:
        return SCALAR[t]
    m = re.fullmatch(r'(\w+)\[(\w+)\]', t)
    if m:
        n = m[2] if m[2].isdigit() else constants.get(m[2], '')
        if n.isdigit():
            return size(m[1]) * int(n)
    if t in structs:
        total = 0
        for field in split_fields(structs[t]):
            if ':' in field:
                total += size(field.split(':', 1)[1].split('=')[0])
        return total
    unknown.add(t)
    return 8


# The engine writes some of these sizes down itself. (It counts an object as
# 85 bytes, but the record has 90, see leads.md.)
for name, want in dict(Prop=17, Env=12, MapEnt=29, MapTab=12, Str=30).items():
    if size(name) != want:
        raise SystemExit(f'{name}: computed {size(name)} bytes, the engine says {want}')

at = core.index('root struct Es {')
end = core.index('\n}\n', at)
body = without_comments(core[at:end])
arrays = [(n, size(t)) for n, t in re.findall(r'\b(\w+): ([\w]+(?:\[\d+\])?)\[>\.\.\]', body)]
tables = []
for n, k, v in re.findall(r'\b(\w+): dictionary<(\w+), ?(\w+)> =', body):
    tables.append((n, size(k) + size(v) + 4))
if len(arrays) < 400 or len(tables) < 100:
    raise SystemExit(f'found only {len(arrays)} arrays and {len(tables)} tables in Es')

# For objects, strings, nodes, scopes and suspended functions: what the tracer
# came from, through which field of that, and whether it is on a printed path.
TABLES = ''.join(f'mp_{t}_by: i64[>..] = [], mp_{t}_edge: i64[>..] = [], mp_{t}_need: bool[>..] = [],\n    '
                 for t in ('objs', 'strs', 'nodes', 'envs', 'susps'))
core = core[:end] + '''
    ''' + TABLES + '''mp_track: bool = false, mp_batch: i64 = 0, mp_command: i64 = -1, mp_base_objs: i64 = 0,
    mp_native: i64 = -1, mp_native_id: i64 = -1, mp_native_fp: i64 = -1,
    mp_text: u8[>..] = [], mp_size0: i32[>..] = [], mp_size1: i32[>..] = [],
    mp_from: i64 = 0, mp_obj_head: i64 = 0, mp_node_head: i64 = 0, mp_frame: i64 = 0, mp_want: i64 = 0,
    mp_on: bool = false, mp_why: i64 = 0, mp_lap_at: i64 = 0, mp_base_strs: i64 = 0,
    mp_now: MpGc = MpGc {}, mp_log: MpGc[>..] = [], mp_lost: i64 = 0,''' + core[end:]
core = replace(core, 'root struct Es {', (HERE / 'probes-core.goose').read_text() + 'root struct Es {')

# Note where each object, string and node is made.
old = function('obj_new', core)
if old.count('return id;') != 3:
    raise SystemExit('obj_new changed')
core = replace(core, old, old.replace('return id;', 'mp_made(es, MP_OBJS, id); return id;'))
old = function('str_push', core)
new = replace(old, 'return id;', 'mp_made(es, MP_STRS, id); return id;')
new = replace(new, 'return es.strs.len - 1;', 'let id = es.strs.len - 1;\n    mp_made(es, MP_STRS, id);\n    return id;')
core = replace(core, old, new)
core = replace(core, '        es.strs[slot] = es.strs[id];\n        str_pop(es);', '        es.strs[slot] = es.strs[id];\n        mp_moved_str(es, id, slot);\n        str_pop(es);')
for name in ('el_expand(es: Es&, obj: i64, n: i64) {', 'el_reserve(es: Es&, obj: i64, n: i64) {'):
    core = replace(core, f'fn {name}\n', f'fn {name}\n    mp_grows(es, obj);\n')
core_file.write_text(core)
edit('ks_dom.goose', ('        if name == A_USE { use_noted(es, n); }\n        keep_listed(es, n);\n', '        if name == A_USE { use_noted(es, n); }\n        mp_made(es, MP_NODES, n);\n        keep_listed(es, n);\n'),
     ('    if name == A_USE { use_noted(es, id); }\n', '    if name == A_USE { use_noted(es, id); }\n    mp_made(es, MP_NODES, id);\n'))
# While tracking, the debugger's step mode keeps compiled code away, and its check notes the position.
edit('es_vm.goose', ('fn debug_step_check(es: Es&, fi: i64, pc: i64) -> bool {\n', 'fn debug_step_check(es: Es&, fi: i64, pc: i64) -> bool {\n    if es.mp_track { es.frames[fi].pc = pc + 1; return false; }\n'),
     ('if es.debug_step != 0 && !es.debug_silent &&', 'if es.debug_step != 0 && (es.mp_track || !es.debug_silent) &&'))
edit('es_compile.goose', ('    es.tmpl_tier.push(0);', '    es.tmpl_tier.push(if es.mp_track { -1 } else { 0 });', 6))
edit('es_lib.goose', ('    // Host/DOM natives are the most frequent native_call target:', '''    if es.mp_track {
        let was = es.mp_native; let was_id = es.mp_native_id; let was_fp = es.mp_native_fp;
        es.mp_native = f; es.mp_native_id = id; es.mp_native_fp = es.fp;
        let r, ok = mp_native_call(es, id, f, this, ab, argc, construct, nt);
        es.mp_native = was; es.mp_native_id = was_id; es.mp_native_fp = was_fp;
        return r, ok;
    }
    return mp_native_call(es, id, f, this, ab, argc, construct, nt);
}
recursive fn mp_native_call(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    // Host/DOM natives are the most frequent native_call target:'''))
edit('es_jit.goose', ('fn jit_on_gc() {', 'fn jit_on_gc() { ks_mp_moved();'))

gc_file = src / 'es_gc.goose'
gc = gc_file.read_text()
PHASES = ['trace', 'suspensions', 'scripts', 'compact_maps', 'declarations', 'text', 'bytes', 'images',
          'scopes', 'sweep', 'dom']


def laps(text):
    for i, p in enumerate(PHASES):
        text = re.sub(rf'^( +(?:if do_text \{{ )?)(gc_{p}\(es[^\n]*?\);)', rf'\1\2 mp_lap(es, {i});', text, flags=re.M)
    return text


old = function('gc_reclaim')
gc = replace(gc, old, laps(old))
old = function('gc_paused')
new = laps(old)
new = replace(new, 'jit_flush_spares(es);', 'mp_begin(es, 2);\n    jit_flush_spares(es);')
new = replace(new, '    es.collections += 1;\n', '    es.collections += 1;\n    mp_end(es);\n')
gc = replace(gc, old, new)
old = function('gc_task')
new = laps(old)
new = replace(new, 'jit_flush_spares(es);', 'mp_begin(es, 1);\n    jit_flush_spares(es);')
new = replace(new, '        gc_unpin(es, base);\n', '        gc_unpin(es, base);\n        es.mp_now.kind = 3;\n        mp_end(es);\n')
new = replace(new, '    es.collections += 1;\n', '    es.collections += 1;\n    mp_end(es);\n')
if new.count('mp_lap(') < 8:
    raise SystemExit('gc_task: phases not found')
gc = replace(gc, old, new)
old = function('gc_collect')
new = replace(old, 'let before = gc_weight(es);', 'mp_begin(es, 0);\n    let before = gc_weight(es);')
new = replace(new, 'if !gc_reclaim(es, force) { return false; }', 'if !gc_reclaim(es, force) { es.mp_on = false; return false; }')
new = replace(new, '    es.collections += 1;\n', '    es.collections += 1;\n    mp_lap(es, 11);\n    mp_end(es);\n')
gc = replace(gc, old, new)
gc = replace(gc, 'if force { es.gc_finish = true; }', 'if force { es.gc_finish = true; es.mp_why = 1024; }')
gc = replace(gc, '    let _collected = gc_collect(es);', '''    es.mp_why = mp_reason(es, used, text_limit);
    let _collected = gc_collect(es);''')
gc = replace(gc, 'fn gc_idle(es: Es&) {', (HERE / 'probes-gc.goose').read_text() + 'fn gc_idle(es: Es&) {')
old = function('gc_init')
gc = replace(gc, old, replace(old, '    gc_budget(es);\n}', '    gc_budget(es);\n    es.mp_base_strs = es.strs.len;\n}'))

# Copies of the functions that trace, which also note who led to what and go
# breadth first, so that paths are short. The collector's own stay as they are.
TRACERS = ['mark', 'node', 'keep_text', 'val', 'pv', 'css_value', 'scope', 'realm', 'realm_roots', 'suspended', 'roots',
           'weak_table', 'follow_weak', 'collection', 'pin_roots', 'trace', 'drain']
copies = {name: function('gc_' + name) for name in TRACERS}
text = function('gc_text')
start, stop = text.index('        for i in es.syms.len {'), text.index('        // The protocol string cache is weak.')
copies['text'] = 'fn gc_text(es: Es&) {\n    if es.gc_candidates.len > 0 {\n' + replace(text[start:stop], '            es.css_img_seen.clear();\n', '') + '    }\n}\n'


def change(name, *pairs):
    for old, new in pairs:
        copies[name] = replace(copies[name], old, new)


def around(name, args, params, before=''):
    """While it runs, what it finds comes from something else than before it."""
    copies[name] = copies[name].replace(f'fn gc_{name}(', f'fn gc_{name}_in(') + f"""fn gc_{name}(es: Es&, {params}) {{
    let was = es.mp_from;{before}
    gc_{name}_in(es, {args});
    es.mp_from = was;
}}
"""


change('drain', ('while es.gc_work.len > 0 || es.gc_tree.len > 0 {', 'while es.gc_work.len > es.mp_obj_head || es.gc_tree.len > es.mp_node_head {'),
       ('if es.gc_tree.len > 0 {', 'if es.gc_tree.len > es.mp_node_head {'),
       ('es.gc_tree[es.gc_tree.len - 1]', 'es.gc_tree[es.mp_node_head]'), ('es.gc_tree.pop();', 'es.mp_node_head += 1; es.mp_from = MP_NODE | node;'),
       ('es.gc_work[es.gc_work.len - 1]', 'es.gc_work[es.mp_obj_head]'), ('es.gc_work.pop();', 'es.mp_obj_head += 1; es.mp_from = MP_OBJ | id;'))
change('scope', ('es.gc_env[id] = 0;', 'es.gc_env[id] = 0; es.mp_envs_by[id] = es.mp_from; es.mp_from = MP_ENV | id;'))
around('scope', 'env', 'env: i64')
change('suspended', ('es.gc_susp[id] = 0;', 'es.gc_susp[id] = 0; es.mp_susps_by[id] = es.mp_from; es.mp_from = MP_SUSP | id;'))
around('suspended', 'id', 'id: i64')
# Two roots that say more about the collector than about the page.
labels = ['nothing', 'code', 'handle', 'css', 'css image', 'names', 'builtin', 'class']
change('roots', ('for i in floor_end { gc_mark(es, i); }', 'es.mp_from = MP_ROOT | 6; for i in floor_end { mpw_mark(es, i); }'),
       ('        gc_mark(es, i);\n    }\n    for id in es.seed_pins', '        es.mp_from = MP_ROOT | 7; mpw_mark(es, i);\n    }\n    for id in es.seed_pins'))
change('text', ('gc_keep_text(es, node.data); gc_keep_text(es, node.csrc);', 'es.mp_from = MP_NODE | i; mpw_keep_text(es, node.data); mpw_keep_text(es, node.csrc);'),
       ('gc_keep_text(es, ex.value);', 'es.mp_from = MP_NODE | i; mpw_keep_text(es, ex.value);'))


# A removed frame lives as long as something holds its window, document or isolated
# world. That is what then holds the rest of it. For other frames it's their window.
change('trace', ('                es.realms[i].marked = true;\n                gc_realm(es, r);', '''                es.realms[i].marked = true;
                es.mp_frame = if es.gc_live[r.global] { MP_OBJ | r.global } else if r.doc >= 0 && es.gc_nodes[r.doc] { MP_NODE | r.doc }
                    else if r.alone >= 0 && es.gc_live[r.alone] { MP_OBJ | r.alone } else { MP_OBJ | r.hooks };
                gc_realm(es, r);
                es.mp_frame = 0;'''))
FRAME_ROOTS = {'realm_roots: i': 'world_realm(key >> 40)', 'realm_roots: obj': 'r', 'realm_roots: pin.obj': 'pin.realm'}


def label(m):
    text = f'{name}: {m[2]}'
    if text not in labels:
        labels.append(text)
    root = f'MP_ROOT | {labels.index(text)}'
    if name == 'realm':
        root = f'if es.mp_frame != 0 {{ es.mp_frame }} else {{ {root} }}'
    elif text in FRAME_ROOTS:
        root = f'mp_root(es, {FRAME_ROOTS[text]}, {labels.index(text)})'
    return f'es.mp_from = {root}; {m[0]}'


for name in ('roots', 'trace', 'realm', 'realm_roots', 'pin_roots', 'text'):
    copies[name] = re.sub(r'\bgc_(mark|node|val|pv|scope|suspended|keep_text|css_value)\(es, (.*?)\);', label, copies[name])
why = ''.join(copies.values())
for old, new, least in [(r'es\.gc_live\[([\w.]+)\] = true;', r'\g<0> es.mp_objs_by[\1] = es.mp_from;', 8),
                        (r'es\.gc_nodes\[(\w+)\] = true;', r'\g<0> es.mp_nodes_by[\1] = es.mp_from;', 1),
                        (r'es\.gc_strings\[([\w.]+)\] = false;', r'\g<0> es.mp_strs_by[\1] = es.mp_from;', 5)]:
    why, n = re.subn(old, new, why)
    if n < least:
        raise SystemExit(f'only {n} places like {old}')
why = re.sub(rf"\bgc_({'|'.join(TRACERS + ['text', 'scope_in', 'suspended_in'])})\(", r'mpw_\1(', why)
quoted = ','.join('\\"' + x.replace('"', "'") + '\\"' for x in labels)
why += f'fn mpw_labels(es: Es&) {{ es.mp_text.append("\\"labels\\":[{quoted}]"); }}\n'
why += f"const MP_NODE_BYTES: i64 = {size('DNode')};\nconst MP_ATTR_BYTES: i64 = {size('DAttr')};\nconst MP_OBJ_BYTES: i64 = {size('Obj')};\nconst MP_PROP_BYTES: i64 = {size('Prop')};\nconst MP_ENTRY_BYTES: i64 = {size('MapEnt')};\n"

lines = [f'    mp_size(es, "{n}", es.{n}.len, {s});' for n, s in arrays]
lines += [f'    mp_size(es, "{n}", es.{n}.slots.len, {s});' for n, s in tables]
parts = [lines[i:i + 100] for i in range(0, len(lines), 100)]
report = (HERE / 'probes-made.goose').read_text() + (HERE / 'probes-report.goose').read_text() + (HERE / 'probes-why.goose').read_text() + why
report += ''.join(f'fn mp_sizes{i}(es: Es&) {{\n' + '\n'.join(p) + '\n}\n' for i, p in enumerate(parts))
report += 'fn mp_sizes(es: Es&) {\n' + ''.join(f'    mp_sizes{i}(es);\n' for i in range(len(parts))) + '}\n'
gc_file.write_text(gc + report)

edit('ks_engine.goose',
     ('out(es, ",\\"cssSlotCount\\":"); out_int(es, es.css_slot.count);',
      'out(es, ",\\"cssSlotCount\\":"); out_int(es, es.css_slot.count);\n        mp_report(es);\n        mp_ask(es, es.mp_want); es.mp_want = 0;'),
     ('            heap_report(es, id, true, param_true(', '            es.mp_want = param_num(es, param(es, msg, "params"), "mp", 0.0) as! i64;\n            heap_report(es, id, true, param_true('),
     ('    let m = if cdp { param_str(es, msg, "method") } else { -1 };\n',
      '    let m = if cdp { param_str(es, msg, "method") } else { -1 };\n    if es.mp_track { es.mp_command = intern(es, if cdp && m >= 0 { m } else { t }); }\n'),
     ('    es.heap_initial = heap_slots(es);\n    if !record_pages', '    es.heap_initial = heap_slots(es);\n    es.mp_base_objs = es.objs.len;\n    if !record_pages'))
# The host has the same VM. It answers between two events: the first call asks,
# the next one gets the text.
edit('ks_host.goose',
     ('    host_out_buf.clear();\n    if data.k == VK_STR {', '''    if op == 90 {
        if channel > 0 { es.mp_want = channel; return v_undef(), true; }
        let start = es.units.len;
        utf8_to_units(es.units, es.out[..]);
        es.out.clear();
        return v_str(js_tail(es, start)), true;
    }
    host_out_buf.clear();
    if data.k == VK_STR {'''),
     ('        } else if kind == 0 || gc_spins >= 128 {\n            let cols = es.collections;\n            gc_idle(es);', '''        } else if kind == 0 || gc_spins >= 128 || es.mp_want > 0 {
            if es.mp_want > 0 && es.mp_want != 5 { es.gc_finish = true; }
            let cols = es.collections;
            gc_idle(es);
            if es.mp_want > 0 {
                es.out.clear();
                mp_out(es, "{\\"collections\\":"); mp_int(es, es.collections);
                mp_report(es);
                mp_ask(es, es.mp_want); es.mp_want = 0;
                mp_out(es, "}");
            }'''))
host = root / 'host/browser.mjs'
host.write_text(replace(replace(host.read_text(),
    "    const named = typeof p.targetId === 'string';\n    const pages = named ? [this.#pages",
    """    if (p.mpHost !== undefined) return p.mpHost > 0 ? (bridge(90, p.mpHost), {}) : JSON.parse(bridge(90, 0));
    const collected = async (engine, params) => { if (p.gc) await engine.call('HeapProfiler.collectGarbage', {}); return engine.call(method, params); };
    if (p.mpWorkers) return {workers: await Promise.all([...this.#workers.values()].map(async w =>
      ({url: w.url, name: w.name, ...await collected(w.engine, {mp: p.mp}).catch(e => ({error: e.message}))})))};
    const named = typeof p.targetId === 'string';\n    const pages = named ? [this.#pages"""),
    'f.call(method, {resetPeak:p.resetPeak === true})',
    '(f === q.main ? f.call(method, {resetPeak:p.resetPeak === true, mp:p.mp}) : collected(f, {mp:p.mp}))'))
print(f'instrumented {len(arrays)} arrays and {len(tables)} tables'
      + (f', sizes guessed for {sorted(unknown)}' if unknown else ''))
