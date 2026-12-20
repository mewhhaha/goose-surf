"""Validate the two exact native artifacts and the canonical 43-file input."""
from pathlib import Path
import json, hashlib, subprocess, tarfile, os

root = Path(os.environ['OUTPUT'])
temporary = Path(os.environ['RUNNER_TEMP'])
display = {row.split('\t')[1] for row in Path('docs/issue-wpt-6b154a0.tsv').read_text().splitlines() if row.startswith('#55\t')}
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
provenance = {}
for label, revision, tree, build, archiveSha, testsSha in [
    ('main', '836aaf52a7c2db7efdc0f2ad91cda0317c1446a5', '24556f0521bcad2d34c380e4f909a4a9556e986d',
     'cc9a13352cd6f17becc1b6aa5c880e73af14dcf9', '7c1288ad6b21e435bb8122bcdca42576e0f72f0ee003bd555d5618a5bcb48ce5',
     '1a75a088531f948a2d565026a2f83fa0b96fef73ebb0c960a63ea5f00f8f1e36'),
    ('candidate', 'cb50d40570a13e8df805c9d224cb9a4056234ffb', '98ae462d550f7b6169c0a87aa60ea7030448f9f8',
     '7e2ee860bf2b9acafca654a51e66ed0b156ab0f4', '248b4222f3c1c43a898e9a7b35a26c78e68381c78d3ecb76b58379d5f6cc8a85',
     '764c58b827a0c2c67c5f1fb8da080be79907994e4788f5c1a0bc66e85a40bcde')]:
    arm = Path('arm-' + label)
    rev = lambda key: subprocess.check_output(['git','rev-parse',key], cwd=arm, text=True).strip()
    assert (rev('HEAD'),rev('HEAD^{tree}')) == (revision, tree)
    for f in ['test/wpt-suite.mjs','test/scorecard-manifest.json','tools/compare-wpt.py',
              'tools/reference-png.mjs','docs/issue-wpt-6b154a0.tsv','examples/package-lock.json']:
        assert sha(arm / f) == sha(Path(f))
    orig = temporary / (label + '-original')
    assert sha(orig/'tests.json') == testsSha
    tests = [p for p in json.loads((orig/'tests.json').read_text()) if p in display]
    assert len(tests) == len(set(tests)) == 43
    assert hashlib.sha256(json.dumps(tests).encode()).hexdigest() == 'b59ac38adb9008897c97f53cbf966648024b1f4a96365fa445fe69a64bc06ba6'
    (root / 'tests.json').write_text(json.dumps(tests))
    measured = json.loads((orig/'native.json').read_text())
    (root / ('original-' + label + '.json')).write_text(json.dumps({p:measured[p] for p in tests}))
    summary = json.loads((orig/'native-summary.json').read_text())
    assert summary['build']['gitCommit'] == build and summary['manifest']['ok']
    assert summary['once'] and summary['timeoutMs'] == 31000 and summary['workers'] == 5
    archive = temporary / (label + '-browser') / 'browser.tar.gz'
    assert sha(archive) == archiveSha
    with tarfile.open(archive, 'r:gz') as f:
        for item in f:
            p = Path(item.name)
            if not p.is_relative_to('out') or '..' in p.parts or not (item.isfile() or item.isdir()):
                raise ValueError('Unexpected browser archive entry')
        f.extractall(arm, filter='data')
    assert sha(arm / 'out/ks-engine') == summary['build']['ksEngineSha256']
    assert sha(arm / 'out/ks-serve') == summary['build']['hostSha256']
    provenance[label] = dict(revision=revision, tree=tree, archiveSha=archiveSha, testsSha=testsSha,
                             build=summary['build'], selectedSha=sha(root/'tests.json'))
    print(label, provenance[label])
(root / 'provenance.json').write_text(json.dumps(provenance, indent=2))
