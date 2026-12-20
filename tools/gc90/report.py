"""Analyze complete fresh-process blocks. Raw observations remain in trials.log."""
import json
from pathlib import Path
from collections import Counter
from statistics import median, mean

out = Path('out/gc90')
arms = ['control','aggregate','detail']
causes = ['finish','inline','frames','managedText','unitArena','buffer','pixels','scripts','nodes','slots']
rows = [json.loads(l[5:]) for l in (out/'trials.log').read_text().splitlines() if l.startswith('GC90 ')]
assert len(rows) == len(set(r['pid'] for r in rows)) == 39
orders = Counter()
groups = {}
triggers = Counter()
trigger_ns = Counter()
for r in rows:
    i, arm = r['i'], r['arm']
    if not i: continue
    n = r['callbacks']
    before, after = r['before'], r['after']
    assert n == 180 and r['distinct'] >= 170 and r['cpuMs'] > 0
    num = after['collections'] - before['collections']
    assert num > 0
    s = dict(collections=num, images=r['distinct'], fps=r['deliveredFps'],
             callbackFps=r['callbackFps'], gapP95=r['p95GapMs'],
             cpuPerImage=r['cpuMs']/r['distinct'], cpu=r['cpuMs']/n,
             engine=(r['cpuMs']-r['hostCpuMs'])/n, host=r['hostCpuMs']/n)
    groups.setdefault(i,{})[arm] = s
    if arm == 'control':
        assert 'gc90' not in after
        continue
    clock = after['clock90']/10000
    assert 0 < clock and before['clock90'] == 0
    d = [v-u for u,v in zip(before['gc90'],after['gc90'])]
    count,total,trace,preText,text,preSweep,sweep,compact,moves,textSize,candidates,units = d
    assert num == count and 0 < total < r['cpuMs']*1e6
    reads = 2*count if arm=='aggregate' else 7*count + 2*moves
    ms = n*1e6
    s.update(gc=total/ms,perCollection=total/count/1e6,nsPerRead=clock,
             clockMs=reads*clock/ms, reads=reads)
    if arm=='aggregate':
        assert not any(d[2:]) and not after['reasons90']
        continue
    assert 0 < trace <= preText <= text <= preSweep <= sweep <= total
    assert 0 <= compact <= text-preText
    s.update(trace=trace/ms, scriptsMapsDeclarations=(preText-trace)/ms, text=(text-preText)/ms,
             textCompaction=compact/ms, buffersImagesScopes=(preSweep-text)/ms,
             sweep=(sweep-preSweep)/ms, dom=(total-sweep)/ms, compactions=moves,
             avgManagedText=textSize/count, avgCandidates=candidates/count, avgUnits=units/count)
    prior = {k:(a,b) for k,a,b in before['reasons90']}
    masks = []
    for mask,a,b in after['reasons90']:
        x,y = prior.get(mask,(0,0))
        if a==x: continue
        why = '+'.join(k for j,k in enumerate(causes) if mask & (1<<j)) or 'other'
        triggers[why] += a-x
        trigger_ns[why] += b-y
        masks.append([a-x,b-y])
    assert [sum(x) for x in zip(*masks)] == [num,total]

assert set(groups) == set(range(1,13))
for i,g in groups.items():
    orders[tuple(g)] += 1
    print('BLOCK90', i, ''.join(a[0] for a in g),
          'counts',*[g[a]['collections'] for a in arms],
          'CPU',*[round(g[a]['cpu'],5) for a in arms],
          'GC',*[round(g[a]['gc'],5) for a in arms[1:]])
assert len(orders) == 6 and set(orders.values()) == {2}
def stats(seq):
    nums = list(seq)
    return {key:fn(nums) for key,fn in [('median',median),('mean',mean),('min',min),('max',max)]}
summary = {}
for a in arms:
    summary[a] = {}
    for k in groups[1][a]:
        v = stats(g[a][k] for g in groups.values())
        summary[a][k] = v
        print('METRIC90',a,k,*[round(x,6) for x in v.values()])
for a,b in [('aggregate','control'),('detail','control'),('detail','aggregate')]:
    summary[a+'-'+b] = {}
    for k in ('cpu','engine','collections','gc','gapP95'):
        if k not in groups[1][b]: continue
        v = stats(g[a][k]-g[b][k] for g in groups.values())
        summary[a+'-'+b][k] = v
        print('DELTA90',a,b,k,*[round(x,6) for x in v.values()])
for why,n in triggers.items():
    print('CAUSE90',why,n,round(trigger_ns[why]/1e6,4),'ms')
(out/'report.json').write_text(json.dumps(dict(units='CPU milliseconds per callback unless named',groups=groups,
    summary=summary,triggerCounts=triggers,triggerNs=trigger_ns),indent=2)+'\n')
