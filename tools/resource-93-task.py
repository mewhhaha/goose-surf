"""Run each series in a fresh browser. Preserve incomplete prefixes as failures."""
from pathlib import Path
import os, json, subprocess, runpy, time
from contextlib import nullcontext
kind=os.environ['KIND']
assert kind in ('goose','chromium','kitesurf')
out=Path('raw')
refs=runpy.run_path('tools/update-benchmarks.py')['references']
image=json.loads(Path('docs/layer-measurements.json').read_text())['references']['kitesurf']
assert image=='ghcr.io/cloudflare/kitesurf@sha256:a2933d7a4f7491203095d300c3dc4b7dff59fda7976df443aed0afc54381e503'
def save(row):
    print(row,flush=True)
    with (out/'results.jsonl').open('a') as f:print(json.dumps(row),file=f)
if kind=='kitesurf':
    try:
        subprocess.run(['podman','--version'],check=True)
        subprocess.run(['podman','pull',image],timeout=120,check=True)
    except (FileNotFoundError,subprocess.SubprocessError) as e:
        save(dict(status='unavailable',image=image,detail=str(e)))
        raise
limits={'http':160,'lifetime':800,'image':720,'fixed':5200,'background':5200,'pixels':5200,'live':12000}
failed=[]
for series,count in limits.items():
    if kind=='kitesurf' and series in ('http','live'):
        save(dict(series=series,status='unavailable',detail='Podman loopback is not the host fixture loopback. No network remapping.'))
        continue
    env=dict(os.environ,SERIES=series,NAVIGATIONS='800',BATCHES=str(120 if series=='image' else 3000 if series=='live' else 1300))
    workload=series if series in ('live','http','lifetime') else 'resources'
    if workload=='resources':env['STAGE']='background' if series=='fixed' else series
    if kind=='goose':env['KS_HOST']='out/ks-serve'
    if series in ('live','http'):env['KS_FIXTURE_ORIGINS']='http://127.0.0.1:37693'
    print('Start',kind,series,count,flush=True)
    started=time.monotonic()
    row=dict(series=series,planned=count)
    try:
        with refs(env,image) if kind=='kitesurf' else nullcontext() as ref:
            if ref:row['imageID']=ref[1]
            with (out/(series+'.json')).open('w') as f:
                p=subprocess.run(['timeout','-k','5s','360s','node','tools/resource-93-run.mjs',kind,workload],stdout=f,env=env)
            row['exit']=p.returncode
            p.check_returncode()
            result=json.loads((out/(series+'.json')).read_text())
            assert result['kind']==kind and result['workload']==workload
            if workload=='resources':assert result['stage']==env['STAGE']
            samples=[json.loads(s) for s in (out/(series+'.jsonl')).read_text().splitlines()]
            assert samples[0]['point']=='before' and samples[-1]['point']=='closed2000'
            assert samples[-3]['count']==count
            assert len(result['data'])==len(samples)-3
            row.update(status='passed',samples=len(samples)-3,pssMissing=max(s['denied'] for s in samples))
    except Exception as e:
        row.update(status='failed',reason=str(e)[:200])
        failed.append(series)
        if kind=='kitesurf' and 'exit' not in row:
            save(row)
            raise
    row['seconds']=round(time.monotonic()-started,2)
    save(row)
if failed:raise SystemExit('Failed: '+', '.join(failed))
