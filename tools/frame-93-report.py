import json, statistics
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
    for p in rows:
        if p['point']!='batch' or p['removed'] in (7200,9000,24000,42000,51000,60000) or p is points[-1]:
            print('sample',mode,json.dumps(p,separators=(',',':')))
    print('pids',mode,sorted({q['pid'] for p in rows for q in p['processes']}))
    Path('raw',mode+'-summary.json').write_text(json.dumps(result,indent=2))
    return n==10000 and {'before','opened','closed250','closed2000'}==checkpoints.keys() and sum('heap' in p for p in rows)==101

if __name__=='__main__':
    outcomes=[report(m) for m in ['normal','forced']]
    if not all(outcomes): raise SystemExit('incomplete result')
