import os, json, subprocess, time, runpy
from pathlib import Path
from contextlib import nullcontext
kind=os.environ['KIND']
assert kind in ('goose','chromium','kitesurf')
out=Path('raw')
refs=runpy.run_path('tools/update-benchmarks.py')['references']
image=json.loads(Path('docs/layer-measurements.json').read_text())['references']['kitesurf']
assert image=='ghcr.io/cloudflare/kitesurf@sha256:a2933d7a4f7491203095d300c3dc4b7dff59fda7976df443aed0afc54381e503'
if kind=='kitesurf':
    subprocess.run(['podman','pull',image],timeout=120,check=True)
failed=[]
for case in ['unique','six','three','proof']:
    env=dict(os.environ,SERIES=case,STAGE='image',BATCHES='120')
    if kind=='goose':env['KS_HOST']='out/ks-serve'
    print('Start',kind,case,flush=True)
    start=time.monotonic()
    row=dict(kind=kind,series=case)
    try:
        with refs(env,image) if kind=='kitesurf' else nullcontext() as ref:
            if ref:row['imageID']=ref[1]
            with (out/(case+'.json')).open('w') as f:
                p=subprocess.run(['timeout','-k','5s','360s','node','tools/image-93-run.mjs',kind,'resources'],stdout=f,env=env)
            row['exit']=p.returncode
            p.check_returncode()
            result=json.loads((out/(case+'.json')).read_text())
            pts=[json.loads(s) for s in (out/(case+'.jsonl')).read_text().splitlines()]
            assert pts[0]['point']=='before' and pts[-1]['point']=='closed2000'
            assert result['kind']==kind and all(p['denied']==0 for p in pts)
            if case!='proof':
                assert result['stage']=='image' and len(pts)==123 and pts[-3]['count']==720
                assert [p['batch'] for p in result['data']]==[1]+list(range(10,121,10))
                if kind=='goose':assert len([p for p in pts if 'heap'in p])==13
            else:row['rgb']=result['sha256']
            if kind=='goose':
                assert all({q['pid']for q in pts[i]['processes']}=={q['pid']for q in pts[0]['processes']}for i in (-1,-2))
            row.update(status='passed',samples=len(pts)-3,peak=max(p['pss']for p in pts[1:-2]))
    except Exception as e:
        row.update(status='failed',reason=str(e)[:220])
        failed.append(case)
    row['seconds']=round(time.monotonic()-start,2)
    print(row)
    with (out/'results.jsonl').open('a')as f:print(json.dumps(row),file=f)
if failed:raise SystemExit('Failed: '+', '.join(failed))
