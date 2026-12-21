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
assert len(rows)==len(hosts)==3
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

names=['due','received','entered','returned','ready','painted','encoded','packed','buffered','dispatch','fetch','decoded','json','egress','client','ack']
for row in rows:
    s=row['result']
    h=events(hosts[row['pid']]['marks90'])
    p=events(row['marks90'])
    recs=align(row)
    print('TRIAL90',s,'markUs',(row['cost90']+hosts[row['pid']]['cost90'])/len(recs),flush=True)
    print('BANDS90',Counter(e.b for e in p[13]),'paths 0=reused 1=span 2=tile 3=direct 4=fallback', 'median PNG body',median(e.b for e in p[11]), 'delivered',len(h[24]), 'hostBuffer',len(h[25]), 'toJS',len(h[26]), flush=True)
    assert s['callbacks']==180 and s['repeatedTime']==0
    assert [n for _,n in row['arrivals']]==list(range(1,s['distinct']+1))
    all_names=names
    for r in recs:
        r['packed']=same(p[11],prior(p[8],r['egress']).a).t
        for key,tag in [('buffered',25),('dispatch',28),('fetch',26),('decoded',29),('json',27)]:
            e=prior(h[tag],r['egress'])
            if e and e.t>=r['packed']:r[key]=e.t
            elif key in all_names:all_names=[n for n in all_names if n!=key]
    gaps=[b['client']-a['client'] for a,b in zip(recs,recs[1:])]
    assert abs(q(gaps)-s['p95GapMs']*1000)<0.1
    print('STAGES90 us p50 p95 mean meanDeltaInTail')
    stages={}
    for left,right in zip(all_names,all_names[1:]):
        d=[r[right]-r[left] for r in recs]
        delta=[b-a for a,b in zip(d,d[1:])]
        stages[right]=delta
        print(left+'->'+right,*[round(v,1) for v in [median(d),q(d),mean(d),mean(z for z,g in zip(delta,gaps) if g>=q(gaps))]])
    excess=[b['due']-a['due']-1000000/60 for a,b in zip(recs,recs[1:])]
    print('DeadlineExcess90',round(mean(z for z,g in zip(excess,gaps) if g>=q(gaps)),2))
    assert max(abs(g-(1000000/60+excess[i]+sum(ds[i] for n,ds in stages.items() if n!='ack'))) for i,g in enumerate(gaps))<.01
