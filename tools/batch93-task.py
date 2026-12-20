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
tasks=['single_1','split_1','single_4','split_4','single_8','split_8','instance','import','callback','shared','retained','dom','values','handles','nodes','workers','blank']
tasks.extend(['instance_reuse','import_reuse','callback_reuse','shared_reuse','dom_reuse'])
failed=[]
for case in tasks:
    name=case.split('_')[0]
    worker=name in ('workers','blank')
    if worker and kind=='kitesurf':
        save(dict(series=case,status='unavailable',detail='Podman cannot share the host loopback fixture under the normal reference configuration.'))
        continue
    env=dict(os.environ,SERIES=case)
    if kind=='goose':env['KS_HOST']='out/ks-serve'
    if worker:
        env['ROUNDS']='80'
        if kind=='goose':env['KS_MAX_ENGINES']='6'
        args=['node','tools/batch93-worker.mjs',kind]+(['--chromium'] if kind=='chromium' else [])
    else:
        args=['node','tools/batch93-run.mjs',kind,'resources' if name in ('instance','import','shared','callback') else 'churn']
    print('Start',kind,case,flush=True)
    started=time.monotonic()
    row=dict(series=case)
    try:
        with refs(env,image) if kind=='kitesurf' else nullcontext() as ref:
            if ref:row['imageID']=ref[1]
            with (out/(case+'.log')).open('w') as f,(out/(case+'.err')).open('w') as err:
                p=subprocess.run(['timeout','-k','5s','180s' if worker else '65s',*args],stdout=f,stderr=err,env=env)
            row['exit']=p.returncode
            p.check_returncode()
            raw=(out/(case+'.log')).read_text()
            samples=[json.loads(s) for s in (out/(case+'.jsonl')).read_text().splitlines()]
            assert samples[0]['point']=='before'
            if worker:
                assert samples[-1]['stage']=='contextClose2000'
                assert ('Revisited and removed 80 registrations' if name=='workers' else 'Empty visit pairs 80 complete') in raw
            else:
                d=json.loads(raw)
                assert d['kind']==kind and d['name']==case
                assert [p.get('stage')for p in samples[-5:]]==['drop','idle','navigated',None,None]
                assert samples[-1]['point']=='closed2000'
                assert d['checks']==len([p for p in samples if p.get('stage')=='work'])
            row.update(status='passed',samples=len(samples),pssMissing=max(s['denied'] for s in samples))
    except Exception as e:
        err=out/(case+'.err')
        msg=err.read_text()if err.exists()else ''
        print(msg[-1200:])
        unavailable=kind!='goose' and 'Error: UNAVAILABLE WebAssembly' in msg
        row.update(status='unavailable' if unavailable else 'failed',reason=str(e)[:220])
        if not unavailable:failed.append(case)
        if kind=='kitesurf' and 'exit' not in row:
            save(row)
            raise
    row['seconds']=round(time.monotonic()-started,2)
    save(row)
if failed:raise SystemExit('Failed: '+', '.join(failed))
