"""Reconcile interval growth with occupied slots, sweeps and pending allocations."""
from collections import defaultdict
from pathlib import Path
from statistics import median
import json

root=Path('out/slots90')
src=b'(() => {\n' + Path('out/assets/web.js').read_bytes()
sites={0:'native/seed',1:'page script'}
for line in (root/'templates.txt').read_text().splitlines():
    _,key,offset,n,flags=line.split()
    a=int(offset)
    prefix=src[max(0,a-58):a].decode('utf8','replace').split('\n')[-1]
    text=src[a:a+75].decode('utf8','replace').split('\n')[0]
    sites[int(key)]=f'{prefix[-36:]}{text[:45]} ({n} slots, closed={bool(int(flags)&512)})'
rows=[json.loads(l[7:]) for l in (root/'trials.log').read_text().splitlines() if l.startswith('SLOT90 ')]
assert len(rows)==len({r['pid'] for r in rows})==21
fields=['objects','properties','elements','environmentValues','mapEntries','mapTables','strings','utf16','occupiedObjects','environments']
groups=defaultdict(dict)
tally=defaultdict(lambda:[0]*12)
for r in rows:
    if not r['i']: continue
    a=r['arm']
    s=dict(collections=r['after']['collections']-r['before']['collections'],
           images=r['distinct'], fps=r['deliveredFps'],p95=r['p95GapMs'],cpu=r['cpuMs']/180,
           cpuPerImage=r['cpuMs']/r['distinct'],pss=r['pss'])
    groups[r['i']][a]=s
    if a=='control': continue
    v=r['after']['arenas90']
    growth=[v[10+j]-v[j]+v[20+j] for j in range(10)]
    s['totalSlots']=sum(growth[:6])
    s['collectedSlots']=sum(v[20:26])
    s['netSlots']=s['totalSlots']-s['collectedSlots']
    for j,k in enumerate(fields):
        s[k]=growth[j]
        s[k+'Collected']=v[20+j]
        s[k+'Net']=v[10+j]-v[j]
    if a!='detail': continue
    assert v[63]==0 and sum(v[36:40])==growth[0]
    assert sum(v[32:36])==sum(v[40:48])+v[48]
    for j,k in enumerate(['plain','array','closure','other']):
        s[k+'Allocated']=v[32+j]
        s[k+'Appended']=v[36+j]
        s[k+'Survived']=v[40+j]
        s[k+'Dead']=v[44+j]
    s['objectsPending']=v[48]
    s['envPending']=v[49]
    s['envDead']=s['envSurvived']=0
    for key,*counts in r['after']['sites90']:
        s['envDead']+=sum(counts[:3])
        s['envSurvived']+=sum(counts[3:6])
        for j,c in enumerate(counts): tally[key][j]+=c
    assert growth[3]==s['envPending']+s['envDead']+s['envSurvived'], (growth[3],s)
assert len(groups)==len(set(tuple(g) for g in groups.values()))==6
for arm in ['control','aggregate','detail']:
    for k in groups[1][arm]:
        vs=[g[arm][k] for g in groups.values()]
        print('ARENA90',arm,k,*[round(f(vs),5) for f in [median,min,max]])
    if arm!='control':
        print('PAIRED90',arm,[round(g[arm]['cpu']-g['control']['cpu'],5) for g in groups.values()])
# Each source row lists dead entry/block/copy slots, first survivors,
# created plain/array/function/other objects, properties, entry counts.
for name,column in [('dead',slice(0,3)),('objects',slice(6,10)),('properties',slice(10,11))]:
    for key,row in sorted(tally.items(),key=lambda kv:-sum(kv[1][column]))[:10]:
        print('SOURCE90',name,key,sum(row[column]),row,sites.get(key,'unknown'))
(root/'analysis.json').write_text(json.dumps(dict(groups=groups,sources={str(k):[sites.get(k),v] for k,v in tally.items()}),indent=2)+'\n')
