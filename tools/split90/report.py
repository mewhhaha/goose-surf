"""Read the split90 workflow zip contents. Durations and deadlines use us.
All per-image differences stay signed. In particular, a constant stage latency
adds nothing to a gap. Always rank gaps on decoded client arrival, never on a
sum of independently selected percentiles."""
import sys, json, math, csv
from pathlib import Path
from statistics import median,mean
from collections import Counter,defaultdict
from bisect import bisect_right
from typing import NamedTuple

class Event(NamedTuple):
    tag:int
    t:int
    a:int
    b:int

def events(raw):
    assert len(raw)%4==0 and len(raw)<=4*8192
    out=defaultdict(list)
    for e in map(Event._make,zip(*[iter(raw)]*4)): out[e.tag].append(e)
    return out

root=Path(sys.argv[1]) if len(sys.argv)>1 else Path('out/split90')
rows=[json.loads(l) for l in (root/'trials.jsonl').read_text().splitlines()]
hosts={}
for l in (root/'host.log').read_text().splitlines():
    if l.startswith('BEGIN90 '):
        _,i,key,pid=l.split()
        host=hosts[int(pid)]=dict(i=int(i),arm=key)
    if l.startswith('HOST90 '): host['marks90']=json.loads(l[7:])
    if l.startswith('COST90 '): host['cost90']=int(l[7:])
assert len(rows)==len(hosts)==32
def q(x,p=.95): return sorted(x)[math.ceil(p*len(x))-1]
def prior(seq,t):
    ix=bisect_right(seq,t,key=lambda e:e.t)
    if ix==0: return None
    return seq[ix-1]
def same(seq,a):
    match=[e for e in seq if e.a==a]
    assert len(match)==1,(a,match)
    return match[0]
def align(row):
    # Client samples and all process traces share Linux CLOCK_MONOTONIC.
    off=mean([row[key]['offset'] for key in ('sync','check')])
    pid=row['pid']
    hrow=hosts[pid]
    assert (row['i'],row['arm'])==(hrow['i'],hrow['arm'])
    h=events(hrow['marks90']);p=events(row['marks90'])
    ids={t:i for t,i in row['arrivals']}
    recs=[]
    for t in row['samples']:
        if t not in ids: continue
        fid=ids[t]; client=(t+off)*1000
        sent=prior(h[24],client)
        index=h[24].index(sent)
        assert len(h[23])>index
        ack=h[23][index]
        assert sent.t<=client<=ack.t+1
        enc=prior(p[8],sent.t)
        shot=same(p[6],enc.a)
        paint=same(p[7],enc.a)
        origin=shot.b*100
        ready=[e for e in p[5] if e.a==enc.a]
        armed=[e for e in p[10] if e.a==enc.a]
        assert len(ready)==len(armed)==1
        eligibility=ready[0].t
        timer=prior(p[2],eligibility)
        end=same([e for e in p[3] if e.b==timer.b],timer.a)
        rx=prior(p[9],timer.t)
        due=origin+timer.a*1000
        assigned=[e for e in p[1] if e.t<timer.t and e.a==timer.a][-1]
        tick=prior(h[22],rx.t)
        idle=prior(p[4],tick.t)
        wake=prior(h[21],tick.t)
        poll=prior(h[20],wake.t)
        ht=prior(h[2],tick.t)
        host_set=[e for e in h[1] if e.a==ht.a and e.t<ht.t][-1]
        stages=dict(due=due,received=rx.t,entered=timer.t,returned=end.t,ready=eligibility,painted=paint.t,encoded=enc.t,egress=sent.t,client=client,ack=ack.t)
        assert list(stages.values())==sorted(stages.values()),(fid,stages)
        chain=(len(armed)==len(ready)==1 and idle.a==timer.a and wake.a==ht.a==poll.a==host_set.a and
               armed[0].t<=idle.t<=host_set.t<=poll.t<=wake.t<=ht.t<=tick.t<=rx.t and
               idle.a-idle.b==host_set.b and (enc.b==armed[0].b+1 or (fid==180 and enc.b==0 and armed[0].b==182)))
        assert chain,(row['i'],row['arm'],fid)
        # captureFrame() returns 0 when the last callback queues no successor.
        # The two preparatory callbacks increment 'presented' from 1 to 3.
        assert 0<=due-1000*assigned.b-assigned.t<=1000
        extra=dict(request=idle.t+1000*(idle.a-idle.b),hostDue=ht.a*1000,
                       alarm=poll.t+poll.b*1000,woke=wake.t,tick=tick.t,
                       armed=armed[0].t,remaining=idle.a-idle.b,idle=idle.t)
        recs.append(dict(i=row['i'],arm=row['arm'],id=fid,frame=enc.b,timerId=timer.b,scheduled=assigned.t,
                         delay=assigned.b,chain=chain,**stages,**extra))
    assert len(recs)==len(ids)==row['result']['distinct']==len({r['timerId'] for r in recs})
    assert all(a['entered']<=b['scheduled']<=a['returned'] and a['ack']<=b['armed']<b['due']
               for a,b in zip(recs,recs[1:]))
    assert all(r['frame']==(r['id']+3 if r['id']!=180 else 0) for r in recs)
    return recs

def report(summary):
    return {k: round(v,4) for k,v in summary.items()}
def export(name,rows):
    with (root/(name+'.csv')).open('w') as f:
        writer=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for r in rows for k in r)))
        writer.writeheader();writer.writerows(rows)

def main():
    all_frames=[]; all_gaps=[]
    trials=defaultdict(dict)
    # The top-level boundaries are present in every delivered frame.
    names=['due','received','entered','returned','ready','painted','encoded','egress','client']
    breakdown=['due','request','hostDue','alarm','woke','tick','received']
    step=1000000/60
    print('Callbacks, distinct images', Counter((r['result']['callbacks'],r['result']['distinct']) for r in rows))
    print('Largest clock offset change in us',1000*max(abs(r['sync']['offset']-r['check']['offset']) for r in rows))
    for row in rows:
        host=hosts[row['pid']]
        i=row['i']; arm=row['arm']; s=row['result']
        assert s['callbacks']==len(row['animation'])==180 and 179<=s['distinct']<=180 and s['repeatedTime']==0
        assert s['cpuMs']>0 and s['pss']>0
        assert [fid for _,fid in row['arrivals']]==list(range(1,s['distinct']+1))
        stats=trials[i][arm]=dict(p50=s['p50GapMs'],p95=s['p95GapMs'],fps=s['deliveredFps'],cpu=s['cpuMs']/s['distinct'],pss=s['pss'])
        if arm.islower():continue
        stats['clockUs']=(host['cost90']+row['cost90'])/s['distinct']
        frames=align(row)
        all_frames.extend(frames)
        gaps=[]
        for a,b in zip(frames,frames[1:]):
            assert a['id']+1==b['id']
            assert a['ack']<b['client']
            g=dict(i=i,arm=arm,id=b['id'],gap=b['client']-a['client'],due=(b['due']-a['due'])-step)
            for dims in (names,breakdown):
                for left,right in zip(dims,dims[1:]):
                    g['tickToEngine' if left=='tick' else right]=b[right]-b[left]-(a[right]-a[left])
            assert abs(sum(g[k] for k in names)-g['gap']+step)<.002
            assert abs(sum(g[k] for k in breakdown[1:-1])+g['tickToEngine']-g['received'])<.002
            g['scheduler']=b['received']-a['received']-step
            g['render']=b['encoded']-b['received']-(a['encoded']-a['received'])
            g['outbound']=b['client']-b['encoded']-(a['client']-a['encoded'])
            assert abs(g['scheduler']+g['render']+g['outbound']-g['gap']+step)<.002
            gaps.append(g)
        p95=q([g['gap'] for g in gaps])
        assert abs(p95-1000*s['p95GapMs'])<.01
        for g in gaps:g['tail']=g['gap']>=p95
        all_gaps.extend(gaps)
        for name in names:
            stats['p95_'+name]=q([b[name]-a[name] for a,b in zip(frames,frames[1:])])/1000
        for name in ('scheduler','render','outbound'):
            stats['tail_'+name]=mean([g[name] for g in gaps if g['tail']])/1000
    export('frames',all_frames);export('gaps',all_gaps)
    for arm in 'abAB':
        series=[t[arm] for t in trials.values()]
        print(arm,report({k:median([s[k] for s in series]) for k in series[0]}))
        print('p95 by block',arm,[round(s['p95'],4) for s in series])
        if arm.islower():continue
        fs=[f for f in all_frames if f['arm']==arm]
        gs=[g for g in all_gaps if g['arm']==arm]
        tails=[g for g in gs if g['tail']]
        print('frames, chained, gaps, tails',len(fs),sum(f['chain'] for f in fs),len(gs),len(tails))
        print('timer spacing (ms), tail',Counter((round((g['due']+step)/1000),g['tail']) for g in gs))
        print('18ms counts by block',[sum(g['due']>1000 and g['i']==i for g in gs) for i in range(1,9)])
        print('smallest requested delay (ms)',min(f['delay'] for f in fs))
        for dims in (names+['ack'],breakdown,['received','encoded','client']):
            for left,right in zip(dims,dims[1:]):
                vs=[f[right]-f[left] for f in fs if right in f and left in f]
                print('dist',left,right,'median/p95/p99/max',*[round(x,2) for x in [median(vs),q(vs),q(vs,.99),max(vs)]])
        print('prearm margin (min,median)',*[round(f([r['due']-r['armed'] for r in fs if 'armed' in r]),2) for f in (min,median)])
        print('tail means',report({k:mean([g[k] for g in tails if k in g]) for k in names+['scheduler','render','outbound','gap','request','hostDue','alarm','woke','tick','tickToEngine']}))
        print('largest tail contributor',Counter(max(('scheduler','render','outbound'),key=lambda k:g[k]) for g in tails))
    for a,b in ('ab','AB','aA','bB'):
        for k in ('p95','cpu','p95_received','p95_encoded','tail_scheduler','tail_render','tail_outbound'):
            if k not in trials[1][a]: continue
            deltas=[t[b][k]-t[a][k] for t in trials.values()]
            print(a+'->'+b,k,round(median(deltas),4),sum(d>0 for d in deltas),'positive', [round(d,4) for d in deltas])
if __name__=='__main__': main()
