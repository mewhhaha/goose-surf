"""Matched CPU accounting and association of collections with delivered gaps."""
import json, math
from bisect import bisect_right
from collections import defaultdict
from pathlib import Path
from statistics import median
root=Path('out/residual90')
stages=json.loads(Path(__file__).with_name('stages.json').read_text())
rows=[json.loads(line[6:]) for line in (root/'trials.log').read_text().splitlines() if line.startswith('RES90 ')]
assert len(rows)==len({r['pid'] for r in rows})==21
groups=defaultdict(dict)
gaps=defaultdict(list)
def p95(xs): return sorted(xs)[math.ceil(len(xs)*.95)-1]
def add_gaps(row,events):
    # CLOCK_MONOTONIC microseconds and process.hrtime use the same origin on Linux.
    arrivals=[at+row['sync']['offset'] for at,_ in row['arrivals']]
    encoded=[t for tag,t in events if tag==3]
    start=[t for tag,t in events if tag==1]
    finish=[t for tag,t in events if tag==-1]
    assert len(start)==len(finish)==row['after']['collections']-row['before']['collections']
    assert all(b>a for a,b in zip(start,finish))
    ds=[b-a for a,b in zip(arrivals,arrivals[1:])]
    assert abs(p95(ds)-row['p95GapMs'])<.001
    for i,(a,b) in enumerate(zip(arrivals,arrivals[1:])):
        # Match only consecutive encode completions with an unambiguous
        # arrival before the next encode. Unmatched gaps still enter the
        # direct arrival interval test. Keep the neighbour windows separate.
        left=bisect_right(encoded,a)-1
        right=bisect_right(encoded,b)-1
        match=left>=0 and right==left+1 and a-encoded[left]<14 and b-encoded[right]<14
        engine=None
        if match:
            engine=bisect_right(start,encoded[right])>bisect_right(start,encoded[left])
        def hit(lo,hi): return any(e>lo and s<hi for s,e in zip(start,finish))
        gaps[row['arm']].append(dict(trial=row['i'], gap=b-a,tail=b-a>=p95(ds),engine=engine,
              overlap=hit(a,b),ended=bisect_right(finish,b)>bisect_right(finish,a),
              prior=hit(arrivals[i-1],a) if i else None,
              next=hit(b,arrivals[i+2]) if i+2<len(arrivals) else None,
              post=any(0<s-b<=4 for s in start),
              pre=any(0<b-s<=4 for s in start)))
for r in rows:
    if not r['i']: continue
    arm=r['arm']
    s=dict(collections=r['after']['collections']-r['before']['collections'],
           images=r['distinct'],fps=r['deliveredFps'],p50=r['p50GapMs'],p95=r['p95GapMs'],
           cpu=r['cpuMs']/180,host=r['hostCpuMs']/180,perImage=r['cpuMs']/r['distinct'],pss=r['pss'])
    groups[r['i']][arm]=s
    if arm=='control': continue
    x=r['after']['trace90']
    s.update(engine=x[0]/180e6,clockNs=x[3]/10000,calibrationNs=x[4]/10000)
    add_gaps(r,[(tag,t/1000) for tag,t in zip(x[156::2],x[157::2])])
    # Report inclusive times. Child and parent rows must never be added.
    # Cost-net estimate subtracts the calibrated single clock read per
    # timed interval. The unadjusted result bounds the effect of that subtraction.
    for key,(name,_) in stages.items():
        j=int(key)*6
        calls,timed,ns,exclusive,slots,longest=x[j:j+6]
        scale=calls/max(1,timed)/180e6
        s[name+'.calls']=calls
        s[name+'.samples']=timed
        s[name+'.slots']=slots/180
        s[name+'.raw']=ns*scale
        s[name+'.cpu']=max(0,ns-timed*s['clockNs'])*scale
        s[name+'.maxUs']=longest/1000
    s['clockBudget']=sum(x[7:156:6])*s['calibrationNs']/180e6
assert len(groups)==len(set(tuple(g) for g in groups.values()))==6
for arm in ['control','events','detail']:
    trials=[g[arm] for g in groups.values()]
    for k in trials[0]:
        if '.' in k: continue
        vs=[t[k] for t in trials]
        print('GROUP',arm,k,*[round(f(vs),6) for f in [median,min,max]])
    if arm=='control': continue
    print('Paired CPU overhead per callback',arm,[round(g[arm]['cpu']-g['control']['cpu'],4) for g in groups.values()])
    for name,_ in stages.values():
        if arm=='events' and name!='gc': continue
        print('STAGE',arm,name,*[round(median(t[name+'.'+k] for t in trials),6) for k in ['calls','samples','slots','raw','cpu','maxUs']])
    for flag in ['engine','overlap','ended','prior','next','post','pre']:
        for state in [True,False]:
            window=[w for w in gaps[arm] if w[flag]==state]
            if not window: continue
            times=[w['gap'] for w in window]
            print('GAP',arm,flag,state,len(times),sum(w['tail'] for w in window),round(median(times),5),round(p95(times),5))
(root/'analysis.json').write_text(json.dumps(dict(groups=groups,gaps=gaps),indent=1)+'\n')
