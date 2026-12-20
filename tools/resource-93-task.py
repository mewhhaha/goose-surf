"""Run each series in a fresh browser. Preserve incomplete prefixes as failures."""
from pathlib import Path
import os, json, subprocess, time
kind=os.environ['KIND']
assert kind in ('goose','chromium')
out=Path('raw')
def save(row):
    print(row,flush=True)
    with (out/'results.jsonl').open('a') as f:print(json.dumps(row),file=f)
limits={'http':160,'lifetime':800,'image':720,'fixed':5200,'background':5200,'pixels':5200,'live':12000}
if kind=='goose':
    limits={'image':720,'image_reuse':720,'http':640,'http_no-store':640,'fixed':5200,'live':12000,'live_body':12000}
failed=[]
for case,count in limits.items():
    series,_,control=case.partition('_')
    env=dict(os.environ,SERIES=series,CASE=case,CONTROL=control,NAVIGATIONS='800',BATCHES=str(120 if series=='image' else 3000 if series=='live' else 1300))
    workload=series if series in ('live','http','lifetime') else 'resources'
    if workload=='resources':env['STAGE']='background' if series=='fixed' else series
    if kind=='goose':env['KS_HOST']='out/ks-serve'
    if series in ('live','http'):env['KS_FIXTURE_ORIGINS']='http://127.0.0.1:37693'
    print('Start',kind,series,count,flush=True)
    started=time.monotonic()
    row=dict(series=case,planned=count)
    try:
        with (out/(case+'.json')).open('w') as f:
            p=subprocess.run(['timeout','-k','5s','360s','node','tools/resource-93-run.mjs',kind,workload],stdout=f,env=env)
        row['exit']=p.returncode
        p.check_returncode()
        result=json.loads((out/(case+'.json')).read_text())
        assert result['kind']==kind and result['workload']==workload
        if workload=='resources':assert result['stage']==env['STAGE']
        samples=[json.loads(s) for s in (out/(case+'.jsonl')).read_text().splitlines()]
        assert samples[0]['point']=='before' and samples[-1]['point']=='closed2000'
        assert samples[-3]['count']==count
        assert len(result['data'])==len(samples)-3
        row.update(status='passed',samples=len(samples)-3,pssMissing=max(s['denied'] for s in samples))
    except Exception as e:
        row.update(status='failed',reason=str(e)[:200])
        failed.append(case)
    row['seconds']=round(time.monotonic()-started,2)
    save(row)
if failed:raise SystemExit('Failed: '+', '.join(failed))
