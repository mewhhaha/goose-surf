"""Compare complete native reports and every recorded subtest in ABBA order."""
import hashlib
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
shots = ['main1', 'candidate1', 'candidate2', 'main2']
read = lambda key: json.loads((root / (key + '.json')).read_text())
selection = read('tests')
spread = [p for _, p in sorted(((i * 7919) % 10007, p) for i, p in enumerate(selection))]
assert len(set(spread)) == len(spread) == 43
targets = {'quirks.html': 692, 'no-quirks.html': 684, 'limited-quirks.html': 684}
baseline = read('main1')
assertions = read('main1-assertions')
outcomes = {}
issues = []
for shot in shots:
    s = read(shot + '-summary')
    results = read(shot)
    names = read(shot + '-assertions')
    d = read(shot + '-driver')
    suite = read(shot + '-suite')
    orig = read('original-main')
    assert s['coverage']['ok'] and s['manifest']['ok'] and s['total'] == len(results) == 43
    assert s['once'] and not s['retries'] and not s['freshContext']
    assert s['workers'] == 5 and s['timeoutMs'] == 31000
    assert s['build']['hostMode'] == 'native' and s['wptHost'] == 'localhost'
    assert s['build']['gitCommit'] == read('provenance')['candidate' if 'candidate' in shot else 'main']['revision']
    assert len(suite['hosts']) == 5 and set(names) == set(spread)
    assert [c['path'] for c in sorted(d['cases'], key=lambda c: c['idx'])] == spread
    assert all(sum(status == 'PASS' for name, status in names[p]) == results[p]['pass'] for p in spread)
    record = outcomes[shot] = {
        'build': s['build'], 'files': s['actual'], 'passes': sum(r['pass'] for r in results.values()),
        'lostContext': s['lostContext'], 'launchMs': [h['ready'] - h['at'] for h in suite['hosts']],
        'connectMs': [h['ms'] for h in d['connections']], 'durationMs': suite['end'] - suite['start'],
        'differentFiles': [p for p in spread if results[p] != baseline[p]],
        'differentFromOriginalMain': [p for p in spread if results[p] != orig[p]],
        'differentNamedOutcomes': [p for p in spread if names[p] != assertions[p]],
        'assertionsSha256': hashlib.sha256(json.dumps(names, sort_keys=True).encode()).hexdigest(),
        'hashless': {},
    }
    print(shot, record)
    for c in sorted(d['cases'], key=lambda c: c['idx']):
        if '/hashless-hex-color/' not in c['path']:
            continue
        p = c['path']
        key = Path(p).name
        profile = c.get('profile') or {}
        timing = record['hashless'][key] = dict(
            status=results[p]['actual'], passed=results[p]['pass'], reason=results[p]['reason'],
            lane=c['laneId'], idx=c['idx'], previous=c['previous'], domReadyMs=profile.get('domReadyMs'),
            gotoMs=profile.get('phases', {}).get('gotoMs'), loadMs=profile.get('loadMs'),
            scrapeMs=profile.get('phases', {}).get('scrapeEvalMs'), polls=profile.get('scrapeIters'),
            totalMs=c['ms'])
        print(shot, key, timing)
        if (timing['status'], timing['passed']) != ('PASS', targets[key]):
            issues.append((shot, key))
    assert record['hashless'].keys() == targets.keys()
    if (record['passes'] < 3587 or record['lostContext'] or record['differentFiles'] or
            record['differentNamedOutcomes'] or record['differentFromOriginalMain']):
        issues.append((shot, 'display comparison'))
(root / 'comparison.json').write_text(json.dumps({'outcomes':outcomes,'issues':issues}, indent=2))
assert not issues, issues
