"""Read raw exclusive CPU nanoseconds. The calibrated figures are estimates."""
from pathlib import Path
import json, statistics as st
root = Path('out/diag90')
rows = [json.loads(line[8:]) for line in (root/'trials.log').read_text().splitlines() if line.startswith('TRIAL90 ')]
names = json.loads(Path('out/stages.json').read_text())
raw = {k: {} for k in ('baseline','goose')}
for row in rows:
    raw[row['kind']][row['i']] = row
assert len(rows) == 10 and all(set(r) == set(range(1,6)) for r in raw.values())
trials = []
groups = dict(effect=['timing','sample'], strings=['number','concat','concatNum','assemble'],
              bridge=['bridge','native','invalidate'], bookkeeping=['dispatch','motion'],
              style=['activate','style','partial','overlay','parse'], collections=['pausedGC','gc'], layout=['layout'])
for i in range(1,6):
    b, d = (raw[k][i] for k in ('baseline','goose'))
    status, empty, cpu, *values = d['profile']
    assert status == 0 and len(values) == 5*len(names) and 0 < cpu < d['cpuMs']*1.02e6
    stages = dict(zip(names,[values[j:j+5] for j in range(0,len(values),5)]))
    assert stages['sample'][0] >= 48*170 and stages['native'][0] >= 48*170
    assert stages['parse'][0] and stages['sample'][0] and stages['number'][0]
    assert stages['native'][0] == stages['invalidate'][0]
    c, js = empty/10000, stages['emptyJS'][1]/stages['emptyJS'][0]
    assert 0 < c and 0 < js and sum(s[1] for s in stages.values()) < cpu
    trace = {}
    for k,(calls,ns,native,web,units) in stages.items():
        trace[k] = dict(calls=calls,units=units,raw=ns/180000,
                        estimate=(ns-native*c-web*js)/180000)
    # Exclusive sums in microseconds per callback. Never clamp small,
    # potentially negative calibration residuals to zero.
    detail = {g: {col: sum(trace[k][col] for k in keys) for col in ('raw','estimate')}
              for g,keys in groups.items()}
    trial = dict(i=i, nativeNs=c, jsNs=js, threadUs=cpu/180000,
                 exclusiveUs=trace, groupsUs=detail)
    for key,r in [('base',b),('probed',d)]:
        trial[key] = dict(images=r['distinct'],callbackFps=r['callbackFps'],deliveredFps=r['deliveredFps'],
                          p95GapMs=r['p95GapMs'],cpuPerImage=r['cpuMs']/r['distinct'],
                          cpuUs=r['cpuMs']/0.18,hostUs=r['hostCpuMs']/0.18)
    trial['overheadUs'] = trial['probed']['cpuUs'] - trial['base']['cpuUs']
    trial['modeledUs'] = sum(s['raw']-s['estimate'] for s in trace.values())
    trials.append(trial)
    print('PAIR90',i,*(f"{r['distinct']}img {r['cpuMs']/r['distinct']:.4f}ms/img {r['p95GapMs']:.2f}p95" for r in (b,d)),
          f"delta {trial['overheadUs']:.2f}us modeled {trial['modeledUs']:.2f}us")
def report(kind, keys):
    for k in keys:
        xs = [r[kind][k] for r in trials]
        counts = [x.get('calls') for x in xs]
        print('STAGE90',k,'raw',round(st.median(x['raw'] for x in xs),2),
              'est',round(st.median(x['estimate'] for x in xs),2),[round(x['estimate'],2) for x in xs],
              'n', counts if counts[0] is not None else '-')
report('exclusiveUs',names)
report('groupsUs',groups)
(root/'profile.json').write_text(json.dumps(trials,indent=2)+'\n')
