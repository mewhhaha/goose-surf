import json, statistics, os
from pathlib import Path

def report(mode):
    src=Path('raw',mode+'.jsonl')
    if not src.exists():
        print('absent',mode)
        return False
    lines=src.read_text().splitlines()
    rows=[]
    for i,line in enumerate(lines):
        try: rows.append(json.loads(line))
        except json.JSONDecodeError:
            if i<len(lines)-1: raise
    points=[p for p in rows if p['point']=='batch']
    if not points:
        print('no batches',mode)
        return False
    assert all(p['removed']==6*(i+1) and p['pss']==sum(q['Pss'] for q in p['processes']) for i,p in enumerate(points))
    checkpoints={p['point']:p for p in rows if p['point']!='batch'}
    before={p['pid'] for p in checkpoints['before']['processes']}
    factory={p['pid'] for p in checkpoints['before']['processes'] if p['depth']==1 and p['comm']=='ks-engine'}
    opened={p['pid'] for p in checkpoints['opened']['processes']}-before
    def metrics(row):
        result={'tree':row['pss'],'host':row['host'],'children':row['pss']-row['host'],
                'factory':0,'new':0,'remaining':0,'newAnon':0,'newFile':0,'newDirty':0}
        for q in row['processes'][1:]:
            if q['pid'] in factory: result['factory']+=q['Pss']
            elif q['pid'] in opened:
                result['new']+=q['Pss']
                for k,f in [('newAnon','Pss_Anon'),('newFile','Pss_File'),('newDirty','Private_Dirty')]:
                    result[k]+=q.get(f,0)
            else: result['remaining']+=q['Pss']
        return result
    values=[metrics(p) for p in points]
    n=len(points)
    windows=[1500,4000,7000,10000]
    if 500<=n<10000 and n not in windows: windows.append(n)
    windows=sorted(i for i in windows if i<=n)
    table={}
    for key in values[0]:
        v=[p[key] for p in values]
        med={i*6:statistics.median(v[i-500:i]) for i in windows}
        slopes={end:round(1000*(med[end]-med[start])/(end-start),3)
                for start,end in zip(med,list(med)[1:])}
        table[key]=dict(medians=med,slopes=slopes,peak=max(v),last=v[-1])
    result=dict(mode=mode,removed=n*6,seconds=points[-1]['elapsedMs']/1000,operationMs=sum(p['ms'] for p in points),
                before=sorted(before),factory=sorted(factory),new=sorted(opened),windows=table,
                endpoints={k:metrics(v) for k,v in checkpoints.items()})
    print('result',mode,json.dumps(result,separators=(',',':')))
    fields=json.loads(Path('raw/fields.json').read_text())
    assert len(opened)==1 and len(factory)==1
    assert all(set(q['pid'] for q in p['processes'])==before|opened for p in points)
    probes=[p for p in rows if 'heap' in p]
    exact=0
    last=0
    for p in probes:
        h=p['heap']
        o=h['owner']
        assert o['now']['seq']==h['collections'] and o['now']['used']==h['usedSize']
        assert ('forced' in h)==mode.endswith('-forced')
        v=o['now']['v']
        assert len(v)==len(fields)
        a={f[0]:r for f,r in zip(fields,v)}
        assert a['realms'][0]==h['realmSlots'] and a['realms'][0]-a['free_realms'][0]==h['liveRealms']
        assert 2*a['units'][0]==h['textBytes'] and a['ipix'][0]==h['imageBytes']
        assert a['css_slot'][4]==h['cssSlotCount'] and 2*a['code'][0]+a['src'][0]==h['scriptBytes']
        if p['removed']:
            assert o['post']['seq']==o['pre']['seq']+1==last+1
            if p['removed'] in (600,6000,9000,12000):
                print('ordinary',mode,p['removed'],o['pre']['used'],o['post']['used'])
        last=o['now']['seq']
        page,=[q for q in p['afterProbe']['processes'] if q['pid'] in opened]
        guards=page['maps']['guarded']
        if [m[0] for m in guards]==[r[3] for r in o['regions']]: exact+=1
        if p['removed'] in (0,9000,24000,42000,60000):
            print('owners',mode,p['removed'],page['Pss_Anon'],len(guards),len(o['regions']),o['now']['used'],sum(r[2] for r in o['regions']),sum(r[1] for r in o['regions']))
    print('joins',mode,exact,'of',len(probes))
    for phase in ('closed250','closed2000'):
        assert {q['pid'] for q in checkpoints[phase]['processes']}==before
    print('served',mode,checkpoints['closed2000']['served'])
    totals=[(r[0],a,b) for r,a,b in zip(fields,probes[15]['heap']['owner']['now']['v'],probes[-1]['heap']['owner']['now']['v'])] if len(probes)>15 else []
    print('cap growth',mode,sorted([(b[1]*b[2]-a[1]*a[2],k,a,b) for k,a,b in totals],reverse=True)[:10])
    print('pids',mode,sorted({q['pid'] for p in rows for q in p['processes']}))
    Path('raw',mode+'-summary.json').write_text(json.dumps(result,indent=2))
    return n==2000 and {'before','opened','closed250','closed2000'}==checkpoints.keys() and sum('heap' in p for p in rows)==21

if __name__=='__main__':
    outcomes=[report(k+'-'+os.environ['FRAME_HEAP_MODE']) for k in ['fixed','unique']]
    if not all(outcomes): raise SystemExit('incomplete result')
