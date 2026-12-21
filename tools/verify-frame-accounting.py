import csv
import json
import subprocess
from pathlib import Path

# Synthetic report shapes, independent of the status-only historical rows.
def result(status, passes, failed):
    return {'actual':status,'pass':passes,'failed':failed}
pending = [['parent console','TIMEOUT',None]]
rows = {
    '/load.html': result('TIMEOUT',0,pending),
    '/ready.html': result('ERROR',0,[]),
    '/console.html': result('PASS',1,[]),
    '/other.html': result('FAIL',2,[['repeat','FAIL',None]]*2),
}
ref = {
    **rows,
    '/load.html': result('TIMEOUT',1,pending),
    '/console.html': result('TIMEOUT',1,[]),
    '/other.html': result('FAIL',2,[['repeat','FAIL',None]]),
}
Path('rows.json').write_text(json.dumps(rows))
Path('ref.json').write_text(json.dumps(ref))
for source in ['original','candidate']:
    subprocess.run(['python3',source+'/tools/compare-wpt.py','rows.json','rows.json',
                   '--reference','ref.json','--out',source+'-result','--subtests'],check=True)
old,new = Path('original-result'),Path('candidate-result')
assert {f.name for f in new.iterdir()} - {f.name for f in old.iterdir()} == {'progress.tsv'}
for f in old.iterdir():
    assert f.read_bytes()==(new/f.name).read_bytes(),f
print(len(list(old.iterdir())),'historical outputs identical')
print((new/'progress.tsv').read_text())
root = Path('candidate/docs')
def table(name):
    with (root/name).open() as f:
        return list(csv.DictReader(f,delimiter='\t'))
timeouts={r['path'] for r in table('releases/v0.1.0-alpha.1/wpt-remaining.tsv') if r['first']=='TIMEOUT'}
current={r['path']:r for r in table('issue-wpt-6b154a0.tsv') if r['issue']=='#12' and r['path'] in timeouts}
assert len(current)==6
alpha2={r['path'] for r in table('releases/v0.1.0-alpha.2/wpt-remaining.tsv') if r['first']=='TIMEOUT'}
assert len(set(current)&alpha2)==2
assert set(current)&alpha2=={p for p,r in current.items() if r['Node']==r['native']==r['Chromium']=='TIMEOUT'}
doc=(root/'browser-contracts.md').read_text()
for p,r in current.items():
    line=f"| `{p.split('/')[-1]}` | {r['Node']} | {r['native']} | {r['Chromium']} |"
    assert doc.count(line)==1
print('Six legacy rows matched historical file-level data')
