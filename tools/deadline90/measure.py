from pathlib import Path
from statistics import median
import json
root=Path('out/deadline90')
trials={r['kind']:r for r in map(json.loads,(root/'live.jsonl').read_text().splitlines())}
assert set(trials)=={'baseline','serializer','goose','chromium'}
summary={}
for name,report in trials.items():
    samples=report['data']
    assert report['workload']=='stream' and len(samples)==report['runs']==5
    assert all(r['callbacks']==180 and 170<=r['distinct']<=180 and r['cpuMs']>0 and r['pss']>0 for r in samples)
    assert report['peakSampleKiB']>0 and all(r['deliveredFps']>0 and 0<r['p50GapMs']<=r['p95GapMs'] for r in samples)
    raw={k:[s[k] for s in samples] for k in ('callbacks','distinct','deliveredFps','callbackFps','p50GapMs','p95GapMs','pss')}
    raw['cpuPerImage']=[s['cpuMs']/s['distinct'] for s in samples]
    summary[name]={k:median(v) for k,v in raw.items()}
    summary[name]['peakSampleKiB']=report['peakSampleKiB']
    print('SUMMARY90',name,summary[name])
    print('COUNTS90',name,raw['distinct'],[round(v,4) for v in raw['cpuPerImage']])
(root/'summary.json').write_text(json.dumps(summary,indent=2)+'\n')
for name in ('baseline','serializer','goose'):
    assert all(179<=s['distinct']<=180 and s['repeatedTime']==0 for s in trials[name]['data'])
for name in ('baseline','serializer'):
    pairs=list(zip(trials[name]['data'],trials['goose']['data']))
    for key in ('p95GapMs','cpuPerImage','deliveredFps','pss'):
        def value(s):
            return s['cpuMs']/s['distinct'] if key=='cpuPerImage' else s[key]
        diffs=[value(new)-value(old) for old,new in pairs]
        print('Combo minus',name,key,[round(d,5) for d in diffs],'median',round(median(diffs),5))
