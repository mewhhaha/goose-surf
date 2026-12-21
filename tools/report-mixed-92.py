"""Summarize a single matched native and Node mixed-capture experiment."""
from pathlib import Path
from statistics import median
from math import ceil
import json

out=Path('out/mixed')
def quant(xs,q):
    return sorted(xs)[ceil(q*len(xs))-1]
def trial(host,pair,mode):
    r=json.loads((out/f'{host}-{pair}-{mode}.json').read_text())
    assert r['host']==host and r['pair']==pair and r['opt']==(mode=='strips')
    assert r['commit']=='25e98c464894a6f84b0990b2558534789c1b318c'
    rows=r['metrics']
    assert len(rows)==51 and [m['seq'] for m in rows]==list(range(1,52))
    assert r['verifiedScreenshots']==10 and r['referenceFrames']==r['scrollFull']+1
    assert r['browserCpuMs']>=r['hostCpuMs']>0
    assert r['peakPssKiB']>0
    r['totalBytes']=sum(r['wire'].values())
    r['resourceBytes']=sum(m['resourceBytes'] for m in rows)
    r['replayCpuMs']=sum(m['replayCpuUs'] for m in rows)/1000
    r['ack95']=quant([m['ackMs'] for m in rows[1:]],0.95)
    return r

report={}
for host in ['node','native']:
    data={m:[trial(host,p,m) for p in range(6)] for m in ['image','strips']}
    report[host]={}
    for a,b in zip(data['image'],data['strips']):
        trace=lambda r:[(f['i'],f['dy'],f['y'],f['shotMs'] is not None) for f in r['metrics']]
        assert trace(a)==trace(b)
        assert a['scrollFull']==50 and a['manifest']==b['manifest']
    for mode,runs in data.items():
        ms=[m for r in runs for m in r['metrics'][1:]]
        shot=[m for m in ms if m['shotMs'] is not None]
        clean=[m for m in ms if m['shotMs'] is None]
        assert len(ms)==300 and len(shot)==60
        assert {m['dy'] for m in shot}=={m['dy'] for m in clean}
        values={k:median(r[k] for r in runs) for k in ('browserCpuMs','hostCpuMs','clientCpuMs','replayCpuMs','elapsedMs','peakPssKiB','totalBytes','resourceBytes')}
        values.update({k:median(r['wire'][k] for r in runs) for k in runs[0]['wire']})
        values['maxPssKiB']=max(r['peakPssKiB'] for r in runs)
        values['delivered']=len(ms)
        values['referenceFrames']=sum(r['referenceFrames'] for r in runs)
        values['fullByTrial']=[r['scrollFull'] for r in runs]
        values['fullOnShot']=sum(m['type']==3 for m in shot)
        values['fullOther']=sum(m['type']==3 for m in clean)
        values['shotPrecedesFrame']=sum(m['shotEndMs']<m['arrivalMs'] for m in shot)
        values['lateInputs']=sum(m['slipMs']>10 for m in ms)
        values['maxSlipMs']=max(m['slipMs'] for m in ms)
        for label,rows in [('all',ms),('shot',shot),('other',clean)]:
            ack=[m['ackMs'] for m in rows]
            values[label]={'p50':median(ack),'p95':quant(ack,.95),'p99':quant(ack,.99),'max':max(ack)}
        values['shotMs']=median(m['shotMs'] for m in shot)
        values['elapsedRateHz']=median(50000/(r['metrics'][-1]['inputMs']+r['metrics'][-1]['ackMs']-r['metrics'][0]['ackMs']) for r in runs)
        report[host][mode]=values
    report[host]['deltaStripsMinusImage']={k:[round(b[k]-a[k],3) for a,b in zip(data['image'],data['strips'])] for k in ('browserCpuMs','clientCpuMs','replayCpuMs','peakPssKiB','totalBytes','ack95')}
(out/'summary.json').write_text(json.dumps(report,indent=2))
print(json.dumps(report,indent=2))
