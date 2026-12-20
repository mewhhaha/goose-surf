from pathlib import Path
import json,statistics as s
out=Path('out/inline90')
for run in ['timing','counts']:
    records={x['kind']:x for x in map(json.loads,(out/(run+'.jsonl')).read_text().splitlines())}
    assert set(records)=={'baseline','goose'}
    metrics={}
    for name,record in records.items():
        samples=record['data']
        assert len(samples)==(7 if run=='timing' else 3)
        assert all(t['callbacks']==180 and t['distinct']>=170 and t['pss']>0 and t['cpuMs']>0 for t in samples)
        m=metrics[name]={k:[r[k] for r in samples] for k in ('distinct','deliveredFps','callbackFps','p95GapMs','pss')}
        m['cpuPerImage']=[r['cpuMs']/r['distinct'] for r in samples]
        if run=='counts':
            m['collections']=[r['collections'] for r in samples]
            assert min(m['collections'])>0
        print('PEAK90',run,name,record['peakSampleKiB'])
    for k,b in metrics['baseline'].items():
        c=metrics['goose'][k]
        print('COMPARE90',run,k,*[round(x,5) for x in [s.median(b),s.median(c),s.median(y-x for x,y in zip(b,c))]],
              [round(x,4) for x in b],[round(x,4) for x in c])
