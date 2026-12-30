#!/usr/bin/env python3
"""Add stage timers and work counters to a COPY of the Goose sources.

usage: instrument.py STAGES_JSON SRC_DIR [FILE:FUNCTION=MICROSECONDS ...]

A span function f becomes f__st, and a new f calls it between two calls of
the clock (stages.goose). Goose has no defer, so this covers every return path. A count
function gets one such call as its first statement. Each span also says which
document it works for. Never run it on the checkout.

The optional arguments make functions slow, to check that the time shows up in
the right stage.
"""
import json
import re
import sys
from pathlib import Path

spec = json.loads(Path(sys.argv[1]).read_text())
src = Path(sys.argv[2])
texts = {}


def load(path):
    if path not in texts:
        texts[path] = path.read_text()
    return texts[path]


def find(file, name):
    """Return path, match, parameters, return type and the index of the {."""
    path = src / (file + '.goose')
    text = load(path)
    hits = list(re.finditer(r'^(recursive )?fn ' + re.escape(name) + r'\(', text, re.M))
    if len(hits) != 1:
        sys.exit(f'{file}.goose: expected one fn {name}, found {len(hits)}. Update stages.json.')
    m = hits[0]
    i, depth = m.end(), 1
    while depth:
        depth += {'(': 1, ')': -1}.get(text[i], 0)
        i += 1
    body = text.index('{', i)
    return path, m, text[m.end():i - 1], text[i:body].strip(), body


def params(sig):
    # Every parameter is `name: type`. No type or default holds `, name:`.
    return re.findall(r'(?:^|,)\s*([A-Za-z_][A-Za-z_0-9]*)\s*:', sig)


def first(file, name, statement):
    """Put a statement at the start of a function, or after a line of code."""
    if ' ' in name:
        text = load(src / (file + '.goose'))
        if text.count(name) != 1:
            sys.exit(f'{file}.goose: expected one "{name}". Update stages.json.')
        at = text.index(name) + len(name)
    else:
        at = find(file, name)[4] + 1
    path = src / (file + '.goose')
    texts[path] = f'{texts[path][:at]} {statement}{texts[path][at:]}'


# Before the spans, so that the cost lands inside them.
for plant in sys.argv[3:]:
    file, name, us = re.fullmatch(r'(\w+):(\w+)=(\d+)', plant).groups()
    first(file, name, f'ks_st_burn({us});')

groups = dict(spec['stages'])
SHARED = ('idle', 'garbage collection', 'memory trim')
if len(spec['span']) + 1 > 128 or len(spec['count']) > 32:
    sys.exit('Too many spans or counters for stages.goose.')

for index, (file, name, stage, units, *mode) in enumerate(spec['span']):
    path, m, sig, ret, body = find(file, name)
    text = texts[path]
    head = text[m.start():body + 1]
    names = params(sig)
    # -1: no document. -2: the one of the span around this. Script belongs to
    # the realm that runs, everything else to the document being worked on.
    realm = '-1' if stage in SHARED else '-2' if 'es' not in names else \
        'realm_now(es)' if groups[stage] == 'engine' else 'es.shown'
    enter, leave = f'ks_st_in({index}, {realm});', f'ks_st_out({index});'
    if units:
        enter += f' ks_st_units({index}, {units});'
    if mode == ['glyph']:
        enter = f'let st_on = ks_st_glyphs() != 0; if st_on {{ {enter} }}'
        leave = f'if st_on {{ {leave} }}'
    call = f'{name}__st({", ".join(names)})'
    if ret:
        vals = ', '.join(f'st_r{k}' for k in range(ret.count(',') + 1))
        work = f'let {vals} = {call}; {leave} return {vals};'
    else:
        work = f'{call}; {leave}'
    inner = head.replace(f'fn {name}(', f'fn {name}__st(', 1)
    rest = text[body + 1:]
    if mode == ['outer']:
        end = rest.index('\n}\n')
        rest = re.sub(rf'\b{name}\(', f'{name}__st(', rest[:end]) + rest[end:]
    texts[path] = f'{text[:m.start()]}{head} {enter} {work} }}\n{inner}{rest}'

for index, (file, name, _, amount) in enumerate(spec['count']):
    first(file, name, f'ks_st_count({index}, {amount});')
for file, name, statement in spec['note']:
    first(file, name, statement)

# trim_memory belongs to the runtime, so rename its calls instead.
trims = 0
for file in ('es_gc', 'ks_engine', 'ks_layout', 'ks_paint'):
    path = src / (file + '.goose')
    texts[path], n = re.subn(r'(let _trimmed = )trim_memory\(\)', r'\1st_trim_memory()', load(path))
    trims += n
if not trims:
    sys.exit('No trim_memory call found.')

core = src / 'es_core.goose'
trim = len(spec['span'])
text = load(core) + f'''
// Added by tools/perf/render/instrument.py.
extern fn ks_st_in(id: i64, realm: i64);
extern fn ks_st_out(id: i64);
extern fn ks_st_units(id: i64, n: i64);
extern fn ks_st_count(id: i64, n: i64);
extern fn ks_st_glyphs() -> i64;
extern fn ks_st_document(realm: i64, context: i64);
extern fn ks_st_burn(us: i64);
extern fn ks_st_begin(path: const u8[:]);
// The factory's third argument is $TMPDIR/ks-engine-XXXXXX/engine.
fn st_begin(socket: const u8[:]) {{
    var n = socket.len;
    for _ in 2 {{ while n > 0 && socket[n - 1] != '/' {{ n -= 1; }} if n > 0 {{ n -= 1; }} }}
    var path: u8[>..] = [];
    path.append(socket[..n]);
    path.append("/ks-stages.bin");
    ks_st_begin(path[..]);
}}
fn st_damage(es: const Es&) -> i64 {{
    var n: i64 = 0;
    for r in es.frame_damage {{ n += (r.end - r.x) * (r.bottom - r.y); }}
    return n;
}}
fn st_trim_memory() -> bool {{ ks_st_in({trim}, -1); let r = trim_memory(); ks_st_out({trim}); return r; }}
'''
if not re.search(r'^import os;', text, re.M):
    text = re.sub(r'^import ', 'import os;\nimport ', text, count=1, flags=re.M)
texts[core] = text
first('ks_engine', 'arg(2, sock_path);', 'st_begin(sock_path[..]);')
# The module with the system calls gets the clock, and its fork gives the child a slot.
host = src / 'ks_linux_host.goose'
text, n = re.subn(r'^export fn ksl_fork\(\).*\n', '', load(host), flags=re.M)
if n != 1:
    sys.exit('ks_linux_host.goose: ksl_fork not found.')
texts[host] = text + (Path(__file__).parent / 'stages.goose').read_text()
for path, text in texts.items():
    path.write_text(text)
print(f'{trim + 1} spans, {len(spec["count"])} counters')
