"""Audit the WPT families outside the four primary runners. No browser is started."""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import runpy
import subprocess

import aam_wpt
import manual_wpt
from manual_wpt import HOSTS, ROOT, digest, require

ledger = runpy.run_path(str(ROOT / 'tools/wpt-ledger.py'))
parse = ledger['parse']
encode = ledger['encode']
DOCS = ROOT / 'docs'
ARCHIVE = DOCS / 'wpt-non-automatic'
PRIMARY = {'testharness': 40732, 'reftest': 29669, 'crashtest': 2159, 'print-reftest': 456}
OTHER = {'wdspec': 698, **manual_wpt.TOTALS, 'aamtest': 301, 'test262': 53858}
DRIVERS = {'classic': 253, 'bidi': 438, 'interoperability': 6, 'infrastructure': 1}
PLAN = '37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6'
JOINED = 'c7dfeba6b6cd4fa244aa5f1970e1eb90673ad1fe0a939a6877cf41b8fa8cedc6'
TEST262 = {
    'node': '6d58c971c8b725a86aa227375d5487648403f1c6013463c04486299a582e9595',
    'native': 'b52877d65c0b1bd4822ca3fc681f548ea8191e9b1c2df78f13753ee66645a1a4',
}
PILOTS = 'b448abb122fdab472e835cf97358a6828b05a4c23362d93df05522eeac0ac263'
MANUAL = 'f03355d69d981755d9ff983cfae705b7453002565458ec961681252ce6bfd926'
REQUIREMENTS = {
    'wdspec': 'Stock wptrunner pytest results on the relevant standard endpoint and fixtures. '
              'Local Classic wire checks and CDP do not establish wdspec results.',
    'visual': 'Bound image and response evidence plus a named human review of every visual criterion.',
    'manual': 'Bound observations before and after the requested interaction plus a named human review.',
    'aamtest': 'Stock Python mapping assertions with the applicable operating system provider. '
               'CDP and Classic browser strings are insufficient.',
    'test262': 'Pinned wrapper and harness, verified first attempt and replay of reporter, '
               'phase and exception evidence. Adapter outcomes only.',
}


def checked(raw, expected, label):
    require(digest(raw) == expected, label + ' digest mismatch')


def partition(cases):
    groups = {kind: set() for kind in PRIMARY | OTHER}
    for url, case in cases.items():
        kind = case['type']
        require(url == case['url'] and kind in groups, 'unexpected manifest entry')
        groups[kind].add(url)
    require({k: len(v) for k, v in groups.items()} == PRIMARY | OTHER, 'manifest counts differ')
    primary = set().union(*(groups[k] for k in PRIMARY))
    other = set().union(*(groups[k] for k in OTHER))
    require(len(primary) == 73016 and len(other) == 60618 and len(cases) == 133634
            and primary.isdisjoint(other) and primary | other == cases.keys(), 'partition gaps or overlap')
    return groups, other


def webdriver(url):
    if url == '/infrastructure/webdriver/tests/test_load_file.py':
        return 'infrastructure'
    for folder, group in [('classic', 'classic'), ('bidi', 'bidi'), ('interop', 'interoperability')]:
        if url.startswith('/webdriver/tests/' + folder + '/'):
            return group
    raise ValueError('unknown WebDriver family: ' + url)


def browser_fields(data, host, pin):
    require(data['wpt'] == pin and data['host'] == host, 'wrong accessibility pilot')
    require(data['unavailable-platform-api'] == dict(type='aamtest', urls=301, executed=0, passed=0),
            'browser fields cannot supply platform outcomes')
    seen = set()
    for group in ('verified', 'mismatch'):
        for row in data[group]:
            key = row['id'], row['field']
            require(key not in seen and row['field'] in ('role', 'name', 'description'), 'bad field')
            seen.add(key)
            same = row['cdp'] == row['chromium']
            if row['field'] != 'description':
                same = same and row['classic'] == row['chromium']
            require(same == (group == 'verified'), 'incorrect field comparison')
    require(len(seen) == 3 * data['fixtures'] and len({name for name, _ in seen}) == data['fixtures'],
            'incomplete browser pilot')
    return dict(control=data['chromium'], documents=data['fixtures'], verified=len(data['verified']),
                mismatches=data['mismatch'])


def local_pilots(pin):
    raw = (ARCHIVE / 'pilots.json').read_bytes()
    checked(raw, PILOTS, 'local pilots')
    data = parse(raw)
    classic, fields = {}, {}
    for host, label in [('node', 'Node'), ('native', 'out/ks-serve')]:
        record = data['hosts'][host]
        require(record['classic'] == f'ok WebDriver Classic {label} 149 HTTP responses, process group exited',
                'missing Classic smoke')
        classic[host] = dict(httpResponses=149, scope='local-classic-smoke')
        fields[host] = browser_fields(record['accessibility'], host, pin)
    return dict(commit=data['commit'], tree=data['tree'], sha256=PILOTS, classic=classic, browserFields=fields)


def manual_reports(wpt, manifest, producer, receipts):
    # Recheck the published audit and original files even when the historical
    # build is unavailable. A different receipt set always needs its own build.
    if receipts is not None:
        require(producer and receipts.is_dir(), 'local receipts need --manual-surf and a directory')
        return manual_wpt.report(wpt, manifest, receipts, producer, summary=True)
    folder = DOCS / 'manual-wpt-evidence'
    raw = (ARCHIVE / 'manual-audit.json').read_bytes()
    checked(raw, MANUAL, 'published manual audit')
    reports = parse(raw)
    rows = {}
    manual_wpt.inventory(wpt, manifest, rows)
    require({f.name for f in folder.iterdir()} == reports.keys(), 'changed manual receipt set')
    for key, report in reports.items():
        path = folder / key
        original = (path / 'attempt.json').read_bytes()
        checked(original, report['attemptSha256'], key)
        captures = parse(original)['captures']
        expected = {'attempt.json'} | {name + '.png' for name in captures}
        require({f.name for f in path.iterdir()} == expected, 'changed published files: ' + key)
        for name, capture in captures.items():
            checked((path / (name + '.png')).read_bytes(), capture['sha256'], name)
    if producer:
        live = manual_wpt.report(wpt, manifest, folder, producer)
        require(encode(live) == encode(reports), 'producer audit differs')
    return manual_wpt.summarize(rows, reports)


# Replay the existing adapter's event classifier on historical bytes. The
# published plan, both host receipts and the joined ledger have separate pins.
REPLAY = """
import {ledger, verifyShards} from './tools/wpt-test262.mjs';
import {readFileSync} from 'node:fs';
const [sha, ...digests] = process.argv.slice(1);
const plan = JSON.parse(readFileSync(0));
verifyShards(plan.rows, plan.shards);
const inputs = ['node', 'native'].map((host, i) => {
  const bytes = readFileSync('docs/wpt-test262/' + host + '.json');
  return {bytes, sha256:digests[i], build:JSON.parse(bytes).build};
});
process.stdout.write(JSON.stringify(ledger(plan, sha, inputs)) + '\\n');
"""


def test262(plan_path, manifest, wpt):
    if plan_path:
        raw = plan_path.read_bytes()
    else:
        env = dict(os.environ, WPT_SRC=str(wpt.resolve()))
        raw = subprocess.check_output(['node', 'tools/wpt-test262.mjs', '--full', manifest.resolve()],
                                      cwd=ROOT, env=env)
    checked(raw, PLAN, 'Test262 map')
    plan = parse(raw)
    for host, sha in TEST262.items():
        data = (DOCS / 'wpt-test262' / (host + '.json')).read_bytes()
        checked(data, sha, host + ' Test262 receipt')
        require(parse(data)['host'] == host, 'wrong Test262 host')
    result = subprocess.check_output(['node', '--input-type=module', '-e', REPLAY, PLAN, *TEST262.values()],
                                     cwd=ROOT, input=raw)
    checked(result, JOINED, 'Test262 replay')
    replay = parse(result)
    rows = {}
    for item, observed in zip(plan['rows'], replay['rows'], strict=True):
        url = item['url']
        require(url == observed['url'] and url not in rows and item['unsupported'] == observed['unsupported'],
                'Test262 map or receipt mismatch')
        hosts = {}
        for host in HOSTS:
            state = observed['receipts'].get(host, {}).get('status', 'unrun')
            if item['unsupported']:
                require(state in ('unsupported', 'unrun'), 'excluded Test262 URL credited')
            hosts[host] = state
        rows[url] = dict(mode=item['mode'], exclusion=item['unsupported'], adapter=hosts)
    return rows, dict(planSha256=PLAN, ledgerSha256=JOINED, receipts=TEST262, vendor=plan['vendor'],
                      modes=plan['modes'], supported=plan['supported'], unsupported=plan['unsupported'],
                      exclusions=plan['exclusions'], shards=len(plan['shards']), hosts=replay['hosts'],
                      producer=replay['snapshots'][0]['build']['gitCommit'])


def manual_state(record):
    state, verdict = record['state'], record['verdict']
    if state == 'reviewed':
        require(record['execution'] == 'executed' and verdict in ('PASS', 'FAIL')
                and record.get('reviewSha256') and record.get('reviewer'), 'missing human review')
    else:
        require(verdict is None and (state, record['execution']) in {
            ('no-result', 'no-result'), ('blocked', 'blocked'), ('manual-required', 'executed')},
            'unreviewed verdict')
    result = dict(state=state, humanVerdict=verdict)
    for field in ('attemptSha256', 'reviewSha256', 'reason'):
        if field in record:
            result[field] = record[field]
    return result


def assemble(baseline, cases, manual, aam, mapped, adapter, pilots):
    groups, other = partition(cases)
    pin = baseline['wpt']
    for data in (manual, aam):
        require((data['wpt'], data['manifestSha256']) == (pin, baseline['manifestSha256']), 'different pin')
    require(aam['status'] == 'unavailable-platform-api' and aam['executed'] == dict(node=0, native=0),
            'platform evidence unavailable')
    require(aam['rows'].keys() == groups['aamtest'] and mapped.keys() == groups['test262'],
            'adapter URL mismatch')
    details = {}
    drivers = Counter()
    for url in groups['wdspec']:
        group = webdriver(url)
        drivers[group] += 1
        details[url] = dict(family=group, state='unrun')
    require(drivers == DRIVERS, 'WebDriver subcategories differ')
    for item in manual['rows']:
        url = item['url']
        require(item['kind'] in manual_wpt.TOTALS and url in groups[item['kind']]
                and url not in details and item['hosts'].keys() == set(HOSTS),
                'wrong manual URL or type')
        details[url] = dict(hosts={h: manual_state(item['hosts'][h]) for h in HOSTS})
    for url, row in aam['rows'].items():
        details[url] = dict(fixtures=row['fixtures'], state=aam['status'])
    # Unsupported selections occupy a shard position but are still unrun.
    for host in HOSTS:
        statuses = Counter(r['adapter'][host] for r in mapped.values())
        counts = adapter['hosts'][host]
        require(set(statuses) <= {'pass', 'fail', 'harness_setup', 'timeout', 'unsupported', 'unrun'}
                and counts['unrun'] == statuses['unrun'] + statuses['unsupported']
                and all(counts[k] == statuses[k] for k in ('pass', 'fail', 'harness_setup', 'timeout', 'unsupported')),
                'unverified adapter counts')
    details.update(mapped)
    require(details.keys() == other, 'missing or unexpected URLs')

    rows = (dict(url=url, type=cases[url]['type'], **details[url]) for url in sorted(other))
    lines = b''.join(encode(row) + b'\n' for row in rows)
    summary = dict(
        version=1, wpt=pin, manifestSha256=baseline['manifestSha256'], rowsSha256=digest(lines),
        partition=dict(total=len(cases), primary=len(cases)-len(other), nonAutomatic=len(other),
                       primaryTypes=PRIMARY, otherTypes=OTHER, overlap=0, gaps=0),
        requirements=REQUIREMENTS, localPilots=pilots,
        wdspec=dict(families=drivers, runner='unsupported', bidi='unsupported',
                    unrunPerHost=len(groups['wdspec']), passesPerHost=0, smoke='test/webdriver-classic.mjs'),
        manualVisual=dict(producer=manual['surf'], kinds=manual['kinds'], hosts=manual['totals'],
                          automatedPasses=0),
        aamtest=dict(byFixture=aam['byFixture'], bySuite=aam['bySuite'], sourcesSha256=aam['sourcesSha256'],
                     status=aam['status'], executed=aam['executed'], passesPerHost=0,
                     pilot='test/a11y-mapping-pilot.mjs'),
        test262=adapter)
    return summary, lines


def verify(raw, expected):
    require(encode(parse(raw)) == encode(expected), 'report differs from verified inventory and evidence')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--wpt', type=Path, required=True)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--plan', type=Path, help='reuse pinned Test262 --full JSON')
    parser.add_argument('--manual-surf', type=Path, help='also audit the matching clean producer and build')
    parser.add_argument('--manual-receipts', type=Path, help='use local receipts with --manual-surf')
    parser.add_argument('--rows', type=Path, help='write exact per-URL JSONL, or check it with --verify')
    parser.add_argument('--verify', type=Path, help='compare an existing summary to the complete replay')
    args = parser.parse_args()
    os.environ['GIT_NO_LAZY_FETCH'] = '1'
    try:
        baseline, cases = ledger['inventory'](args.manifest)
        pilots = local_pilots(baseline['wpt'])
        manual = manual_reports(args.wpt, args.manifest, args.manual_surf, args.manual_receipts)
        aam = aam_wpt.inventory(args.wpt, args.manifest)
        mapped, adapter = test262(args.plan, args.manifest, args.wpt)
        summary, lines = assemble(baseline, cases, manual, aam, mapped, adapter, pilots)
        if args.verify:
            verify(args.verify.read_bytes(), summary)
            if args.rows:
                checked(args.rows.read_bytes(), summary['rowsSha256'], 'URL rows')
        else:
            if args.rows:
                with args.rows.open('xb') as output:
                    output.write(lines)
            print(json.dumps(summary, indent=2, sort_keys=True))
    except (OSError, KeyError, TypeError, ValueError, subprocess.CalledProcessError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
