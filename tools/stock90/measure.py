from pathlib import Path
from statistics import median
import json
root=Path('out/stock90')
trials={r['kind']:r for r in map(json.loads,(root/'live.jsonl').read_text().splitlines())}
assert set(trials)=={'baseline','goose','chromium'}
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
