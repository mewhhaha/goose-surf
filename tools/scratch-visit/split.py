#!/usr/bin/env python3
"""split.py [RUNS] [SLUG]: where the time of a docs page visit goes in Goose Surf and Chromium."""
import importlib.util, json, os, re, shutil, subprocess, sys
from bisect import bisect_right
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median
HERE = Path(__file__).resolve().parent; ROOT = HERE.parents[1]; OUT = ROOT / 'out/profile'; OUT.mkdir(parents=True, exist_ok=True)
spec = importlib.util.spec_from_file_location('pt', ROOT / 'tools/profile-tasks.py'); pt = importlib.util.module_from_spec(spec); spec.loader.exec_module(pt)
RUNS = int(sys.argv[1]) if len(sys.argv) > 1 else 12; SLUG = sys.argv[2] if len(sys.argv) > 2 else 'select'; HZ = 10000
client = OUT / 'bench-client'
if not client.exists(): shutil.copy2(Path(shutil.which('node')).resolve(), client)
env = dict(os.environ)
def med(rows): return f'{median(rows):.1f}'
def steps(d):
    v = d['visits']
    print(f"  {d['kind']}: new context {med([x['context']-x['start'] for x in v])}, new page {med([x['page']-x['context'] for x in v])}, goto to load {med([x['load']-x['goto'] for x in v])}, load to hydrated {med([x['hydrated']-x['load'] for x in v])}, close {med([x['closed']-x['hydrated'] for x in v])} ms")
    i = v[-1]['info']; print('   page clock:', {k: med([x['info']['nav'][k] for x in v]) for k in i['nav']}, 'elements', i['elements'], 'resources', len(i['resources']), 'bytes', sum(r[5] for r in i['resources']))
    print('   document from the server alone: first byte, rest, bytes', med([x[0] for x in d['serverOnly']]), med([x[1] for x in d['serverOnly']]), d['serverOnly'][0][2])
plain = {}
for kind in ('goose', 'chromium'):
    f = OUT / f'visit-{kind}.json'; subprocess.run([client, HERE / 'visit.mjs', kind, SLUG, str(RUNS), f], env=env, cwd=ROOT, check=True); plain[kind] = json.loads(f.read_text())
print('== steps, without a profiler'); [steps(d) for d in plain.values()]
for kind, d in plain.items():
    print(f'== resources of the last visit, {kind}: start, first byte, end, size')
    for r in d['visits'][-1]['info']['resources']: print('  ', f'{r[2]:7.1f} {r[3]:7.1f} {r[4]:7.1f} {r[5]:8d}  {r[1]:8} {r[0]}')
# Surf under perf
table, kinds = pt.build_names(ROOT / 'out/ks-engine'), pt.function_kinds(); addresses, names = table
f, data = OUT / 'visit-perf.json', OUT / 'visit.perf'
subprocess.run(['perf', 'record', '-q', '-e', 'cpu-clock', '-F', str(HZ), '-k', 'CLOCK_MONOTONIC', '-o', data, '--', client, HERE / 'visit.mjs', 'goose', SLUG, str(RUNS), f], env=env, cwd=ROOT, check=True)
d = json.loads(f.read_text()); print('== steps under perf'); steps(d)
text = subprocess.run(['perf', 'script', '-i', data, '-F', 'comm,pid,tid,time,ip,dso', '--ns'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout
samples = []; exe = {}
for line in text.splitlines():
    m = re.match(r'\s*(.+?)\s+(\d+)/(\d+)\s+(\d+)\.(\d{9}):\s+([0-9a-f]+)\s.*\((.*)\)$', line)
    if not m: continue
    pid = int(m[2]); t = int(m[4]) * 1e3 + int(m[5]) / 1e6; dso = m[7]
    if dso.endswith('/ks-engine') or dso.endswith('/ks-serve') or dso.endswith('workerd') or 'bench-client' in dso: exe.setdefault(pid, dso.rsplit('/', 1)[-1])
    samples.append((t, pid, int(m[6], 16), dso, m[1]))
samples.sort()
def who(pid, comm):
    e = exe.get(pid, '')
    return 'engine' if e == 'ks-engine' else 'browser process' if e == 'ks-serve' else 'client' if pid == d['client'] else 'web server'
def kind_of(pid, ip, dso):
    if not dso.endswith('/ks-engine'): return 'kernel'
    k = bisect_right(addresses, ip) - 1; n = names[k] if k >= 0 else '?'
    return ('Runtime (copies, memory)' if n.startswith('runtime ') else kinds.get(n, 'Other')), n
step = 1000 / HZ; order = ['engine', 'browser process', 'web server', 'client']
for title, a, b in (('context and page', 'start', 'page'), ('goto to load', 'goto', 'load'), ('load to hydrated', 'load', 'hydrated')):
    own, excl, work, fn = Counter(), Counter(), Counter(), Counter(); total = 0
    for v in d['visits']:
        total += v[b] - v[a]; bins = defaultdict(set)
        i = bisect_right(samples, (v[a],)); 
        while i < len(samples) and samples[i][0] <= v[b]:
            t, pid, ip, dso, comm = samples[i]; i += 1; w = who(pid, comm); own[w] += step; bins[int((t - v[a]) / .5)].add(w)
            if w == 'engine':
                k = kind_of(pid, ip, dso)
                if k == 'kernel': work['Kernel'] += step
                else: work[k[0]] += step; fn[k[1], k[0]] += step
        for n in range(int((v[b] - v[a]) / .5) + 1):
            s = bins.get(n, ()); excl['+'.join(w for w in order if w in s) or 'nobody'] += .5
    n = len(d['visits']); print(f'\n== {title}: mean {total/n:.1f} ms under perf')
    print('  CPU time by process:', ', '.join(f'{k} {v/n:.1f}' for k, v in own.most_common()))
    print('  who was at work, in steps of 0.5 ms:'); [print(f'    {v/n:7.1f} ms {v/total*100:4.0f}%  {k}') for k, v in excl.most_common(12)]
    print('  engine by kind:'); [print(f'    {v/n:7.1f} ms  {k}') for k, v in work.most_common()]
    print('  functions:'); [print(f'      {v/n:6.2f} ms  {k[0]} ({k[1]})') for k, v in fn.most_common(28)]
# Chromium's own trace
trace = json.loads((OUT / 'visit-chromium-trace.json').read_text())['traceEvents']
span = defaultdict(float); count = Counter(); threads = {(e['pid'], e['tid']): e['args']['name'] for e in trace if e.get('name') == 'thread_name'}
by = defaultdict(list)
for e in trace:
    if e.get('ph') == 'X' and 'dur' in e: by[e['pid'], e['tid']].append(e)
for key, events in by.items():
    th = threads.get(key, '?'); events.sort(key=lambda e: (e['ts'], -e['dur'])); stack = []
    for e in events:
        while stack and stack[-1]['ts'] + stack[-1]['dur'] <= e['ts']: stack.pop()
        if stack: span[th, stack[-1]['name']] -= e['dur'] / 1e3
        span[th, e['name']] += e['dur'] / 1e3; count[th, e['name']] += 1; stack.append(e)
print('\n== Chromium, one visit: own time by thread and event')
for (th, n), ms in sorted(span.items(), key=lambda x: -x[1])[:45]: print(f'  {ms:7.1f} ms {count[th, n]:5d}x  {th[:28]:28} {n}')
