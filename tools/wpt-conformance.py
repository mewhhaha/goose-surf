"""Audit the published WPT cohorts against the pinned v9 manifest, offline."""
import argparse
from collections import Counter, defaultdict
from pathlib import Path
import re
import runpy
import sys

from manual_wpt import HOSTS, ROOT, digest, require, summarize

other = runpy.run_path(str(ROOT / 'tools/wpt-non-automatic.py'))
ledger = other['ledger']
planner = ledger['shards']
printing = runpy.run_path(str(ROOT / 'tools/print-ledger.py'))
parse = ledger['parse']
encode = planner['encode']
DOCS = ROOT / 'docs'
PIN = 'ed5a113c628a2fe255aad1861b2b6e6c230b1817'
MANIFEST = 'eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4'
KINDS = other['PRIMARY'] | other['OTHER']
BROWSERS = (*HOSTS, 'chromium')
# These are separate snapshots. Changing a producer requires reviewing its
# evidence, even if a substituted report happens to have the same counts.
SHA = {
    'wpt-ledger-50996058917.json': '596d0d2f5aad52a49ba7b28be38c5cadc55d12729ceb245419968df4b6b181b3',
    'wpt-conformance/references.tsv': 'f3147d9d20f15a6464cc9a90228b6af9287b7b2eafbd35cee81aaf4070434791',
    'wpt-shards-results.json': '7fff4ff57aa072aff85861e972ca5ac8e6348e9d9e824c3aaaec6b24e34e18e3',
    'print-ledger.md': '119926515533b708bc87db66a70c6d8e045ac00b181ec89c96f877e3f5b4c66c',
    'print-reftest-differences.tsv': '1a03213bc224486fa6ceab3e985d5987569e9cb7fb5b66932562c27411daa217',
    'wpt-non-automatic/summary.json': '2bf545ae5884cb0884d84c6b4cd6f0f7c7ccd7bce30d2e056b8473082d98c87d',
    'wpt-206.md': '6c717970e567f65030cefebb373a2b0fab1aa2ab95ada2eb7afbd5526d5f653f',
    'wpt-206.tsv': '91714b414b73617148ad32bbfb48d2898ee386611ec07d7178ad0622b0e41040',
    'wpt-206-assertions.tsv': '76df165db4cc64e704bbdf39d189f49c0f090ce0630d886594ae5ed0a87c3acf',
    'wpt-non-automatic/manual-audit.json': other['MANUAL'],
    'wpt-non-automatic/pilots.json': other['PILOTS'],
    **{f'wpt-test262/{host}.json': sha for host, sha in other['TEST262'].items()},
}


def artifact(name):
    raw = (DOCS / name).read_bytes()
    if name.endswith('.json'):
        result = parse(raw)
    else:
        result = raw.decode()
    other['checked'](raw, SHA[name], name)
    return result


def table(name):
    # JSON escapes inside the last assertion column are literal TSV bytes.
    return [line.split('\t') for line in artifact(name).split('\n')[1:] if line]


def cohort(states, size):
    """Only complete named selections can supply a rate. Keep all non-passes."""
    counts = Counter(states)
    require(size > 0 and counts.total() == size and set(counts) <= {'PASS', 'FAIL', 'TIMEOUT', 'ERROR'},
            'incomplete or ineligible cohort')
    return dict(urls=size, outcomes=counts, passRate=f"{counts['PASS']}/{size}")


def historical(cases):
    data = artifact('wpt-ledger-50996058917.json')
    evidence = ledger['Evidence'](PIN)
    evidence.normalized(data)
    require(len(evidence.reports) == len(data['rows']), 'duplicate first receipt')
    rows = {h: {} for h in HOSTS}
    unmatched = Counter()
    for (url, host), attempts in evidence.reports.items():
        require(attempts.keys() == {(1, 1)}, 'unattributed receipt or retry')
        status = ledger['outcome'](attempts[1, 1])
        if url not in cases:
            unmatched[host] += 1
            continue
        require(cases[url]['type'] in ('testharness', 'reftest'), 'unexpected historical type')
        rows[host][url] = status
    hosts = {}
    for h, results in rows.items():
        nested = [u for u in results if cases[u].get('nested')]
        hosts[h] = dict(matched=len(results), unmatched=unmatched[h], reported=Counter(results.values()),
                        nestedReferenceUnverified=nested)
    return dict(**evidence.snapshot, hosts=hosts), rows


def references(cases, history):
    # #207 published six first attempts with exactly two ordered relations.
    # A decisive failure may stop early. A pass always needs both images.
    seen = set()
    states = defaultdict(list)
    checked = Counter()
    for url, links, *pixels in table('wpt-conformance/references.tsv'):
        case = cases[url]
        relations = [op for _, op in case['metadata'][0]]
        require(url not in seen and case['type'] == 'reftest' and not case['nested']
                and relations == links.split(',') and relations in (['==', '!='], ['!=', '!='])
                and all(url in history[h] for h in HOSTS), 'wrong reference group')
        seen.add(url)
        for host, values in zip(BROWSERS, pixels, strict=True):
            state = 'PASS'
            for op, value in zip(relations, values.split(','), strict=True):
                if state == 'FAIL':
                    require(value == 'stopped', 'expected early stop')
                    continue
                require(value.isdecimal(), 'missing comparison')
                checked[host] += 1
                if (int(value) == 0) != (op == '=='):
                    state = 'FAIL'
            states[host].append(state)
    return dict(run='50854145814', source='PR #207', comparisons=checked,
                hosts={h: cohort(states[h], 6) for h in BROWSERS})


def shards(plan, files):
    data = artifact('wpt-shards-results.json')
    run = data['run']
    names = set(run['shards'])
    require(not data['errors'] and run['planSha256'] == digest(files['plan.json'])
            and len(names) == len(run['shards']), 'invalid shard plan or run')
    modes = defaultdict(list)
    for case in plan['cases']:
        modes[case['type'], case['global'], case['protocol']].append(case)
    primary = [c for c in plan['cases'] if c['type'] in other['PRIMARY']]
    hosts, rows = {}, {}
    for h in HOSTS:
        entry = plan['hosts'][h]
        record = data['hosts'][h]
        results = record['results']
        batches = {}
        selected = set()
        for shard in entry['shards']:
            name = shard['tests']
            if name not in names:
                continue
            names.remove(name)
            urls = parse(files[name])
            require(selected.isdisjoint(urls) and set(urls) <= results.keys(), 'missing or repeated shard URL')
            selected.update(urls)
            batches[name] = dict(feature=shard['feature'], type=shard['type'],
                                 **cohort((results[u]['actual'] for u in urls), shard['count']))
        require(selected == results.keys() and selected.isdisjoint(entry['deferred']), 'unexpected shard URL')

        require(all(r['actual'] in ('PASS', 'FAIL', 'TIMEOUT') for r in results.values()),
                'unexercised shard entry')

        def count(cases):
            return planner['totals'](cases, results, entry['deferred'])

        expected = [{'type': t, 'global': g, 'protocol': p, **count(batch)}
                    for (t, g, p), batch in sorted(modes.items())]
        require(record == dict(**count(plan['cases']), modes=expected, runner=count(primary), results=results),
                'shard report totals disagree')
        hosts[h] = dict(plannedShards=len(entry['shards']), executedShards=len(batches),
                        unrunShards=len(entry['shards']) - len(batches),
                        runner=record['runner'], executed=batches,
                        **cohort((r['actual'] for r in results.values()), len(selected)))
        rows[h] = selected
    require(not names, 'unknown shard')
    return dict(planSha256=run['planSha256'], builds=run['builds'], hosts=hosts), rows


def print_report(cases):
    # The PDF bundles are temporary. Audit the published aggregate and
    # non-pass list without manufacturing positive receipts by subtraction.
    text = artifact('print-ledger.md').split('### Local pinned run')[1].split('### Independent controls')[0]
    commit = re.search(r'Both hosts on `([a-f0-9]{40})`', text)[1]
    hashes = dict(re.findall(r'\| (Node|Native) \| `([a-f0-9]{64})`', text))
    require(hashes.keys() == {'Node', 'Native'}, 'missing PDF producer hashes')
    groups = {}
    domains = {'Ordinary': set(), 'Infrastructure': set()}
    unsupported = set()
    for url, case in cases.items():
        if case['type'] != 'print-reftest':
            continue
        group = 'Ordinary'
        if url.startswith('/infrastructure/'):
            group = 'Infrastructure'
        domains[group].add(url)
        refs, meta = case['metadata']
        support, reason = printing['capability'](dict(url=url, refs=refs, meta=meta), version=3)
        if support != 'supported':
            require(reason == 'testdriver', 'unknown print exclusion')
            unsupported.add(url)
    failures = set()
    excluded = set()
    for feature, url, node, native, relation, *details in table('print-reftest-differences.tsv'):
        case = cases[url]
        require(case['type'] == 'print-reftest' and url not in failures | excluded
                and url.startswith(feature + '/') and node == native and node in ('FAIL', 'UNSUPPORTED')
                and relation in {r[1] for r in case['metadata'][0]}, 'invalid print difference')
        if node == 'UNSUPPORTED':
            excluded.add(url)
        else:
            failures.add(url)
    require(excluded == unsupported, 'print capability discrepancy')
    domains['Total'] = set.union(*domains.values())
    for name, urls in domains.items():
        row = re.search(rf'^\| {name} \| (\d+) \| (\d+) \| (\d+) \|$', text, re.M)
        passed, failed, skipped = map(int, row.groups())
        require(failed == len(failures & urls) and skipped == len(excluded & urls)
                and passed + failed + skipped == len(urls), 'print totals disagree')
        groups[name] = dict(urls=len(urls), reportedPass=passed, failed=failed, unsupported=skipped,
                            selectionPassShare=f'{passed}/{len(urls)}',
                            compared=passed+failed, comparedPassRate=f'{passed}/{passed+failed}')
    return dict(commit=commit, reportedReceiptSha256=hashes, perHost=groups,
                unsupported=sorted(excluded)), domains['Total'] - excluded


def manual(groups):
    reports = artifact('wpt-non-automatic/manual-audit.json')
    folder = DOCS / 'manual-wpt-evidence'
    require({p.name for p in folder.iterdir()} == reports.keys(), 'manual attempt set changed')
    for key, report in reports.items():
        raw = (folder / key / 'attempt.json').read_bytes()
        other['checked'](raw, report['attemptSha256'], key)
        attempt = parse(raw)
        card = report['card']
        require(attempt['card'] == card and card['wpt'] == PIN and card['manifestSha256'] == MANIFEST
                and attempt['status'] == report['state'] == 'manual-required'
                and attempt['verdict'] is None, 'invalid manual evidence')
        other['manual_state'](report)
        expected = {'attempt.json'} | {name + '.png' for name in attempt['captures']}
        require({f.name for f in (folder / key).iterdir()} == expected, 'manual file set changed')
        for name, capture in attempt['captures'].items():
            other['checked']((folder / key / (name + '.png')).read_bytes(), capture['sha256'], name)
    rows = {u: dict(kind=k) for k in ('manual', 'visual') for u in groups[k]}
    audit = summarize(rows, reports)
    return dict(producer=audit['surf'], kinds=audit['kinds'], hosts=audit['totals'], automatedPasses=0)


def adapter(host, urls, summary):
    data = artifact(f'wpt-test262/{host}.json')
    require(data['host'] == data['build']['hostMode'] == host and data['attempt'] == 1
            and data['build']['gitCommit'] == summary['producer'] and data['vendor'] == summary['vendor']
            and data['planSha256'] == summary['planSha256'] == other['PLAN']
            and data['manifestSha256'] == MANIFEST and summary['receipts'] == other['TEST262']
            and summary['ledgerSha256'] == other['JOINED'], 'wrong adapter producer or map')
    rows = {}
    for row in data['rows']:
        url, state = row['url'], row['status']
        require(url in urls and url not in rows and row['wpt'] == PIN and row['type'] == 'test262'
                and row['host'] == host and state in ('pass', 'fail', 'unsupported')
                and (state == 'unsupported') == (row['trace'] is None), 'unverified adapter verdict')
        rows[url] = state
    counts = Counter(rows.values())
    tested = counts['pass'] + counts['fail']
    require(data['totals'] == summary['hosts'][host] == dict(
        cohort=len(urls), selected=len(rows), attempted=tested, unrun=len(urls)-tested,
        semanticDenominator=tested, timeout=0, harness_setup=0, **counts), 'adapter totals disagree')
    return {u for u, s in rows.items() if s != 'unsupported'}


def non_automatic(groups):
    report = artifact('wpt-non-automatic/summary.json')
    drivers, aam = report['wdspec'], report['aamtest']
    require(report['wpt'] == PIN and report['manifestSha256'] == MANIFEST
            and report['partition'] == partition(), 'non-automatic partition differs')
    require(drivers['families'] == Counter(map(other['webdriver'], groups['wdspec']))
            and drivers['runner'] == drivers['bidi'] == 'unsupported'
            and drivers['unrunPerHost'] == len(groups['wdspec']) and drivers['passesPerHost'] == 0,
            'Classic smoke cannot score stock WebDriver')
    require(aam['status'] == 'unavailable-platform-api' and aam['passesPerHost'] == 0
            and aam['executed'] == dict(node=0, native=0) and sum(aam['bySuite'].values()) == len(groups['aamtest']),
            'CDP cannot score platform mappings')
    require(report['manualVisual'] == manual(groups) and report['localPilots'] == other['local_pilots'](PIN),
            'non-automatic evidence differs')
    info = report['test262']
    rows = {h: adapter(h, groups['test262'], info) for h in HOSTS}
    require(rows['node'] == rows['native'], 'different adapter selections')
    for counts in info['hosts'].values():
        counts['adapterPassRate'] = f"{counts['pass']}/{counts['semanticDenominator']}"
    return {k: report[k] for k in ('rowsSha256', 'wdspec', 'localPilots', 'manualVisual', 'aamtest', 'test262')}, rows


def triage(cases, history):
    # Reconstruct the selection independently of the two published tables.
    expected = {u for u, s in history['node'].items()
                if s != 'pass' and history['native'].get(u) == s}
    expected.add('/dom/idlharness.window.html?include=Node')
    report = artifact('wpt-206.md')
    revisions = re.search(r'uses `([a-f0-9]{40})` before and `([a-f0-9]{40})` after', report)
    columns = [(stage, h) for stage in ('before', 'after') for h in ('native', 'node', 'chromium')]
    rows = {key: {} for key in columns}
    named = [defaultdict(Counter) for _ in columns]
    unique = set()
    origin = 0
    for key, *statuses, name in table('wpt-206-assertions.tsv'):
        label = parse(name)
        require(1 <= int(key) <= 175 and (key, label) not in unique, 'unknown or repeated assertion')
        unique.add((key, label))
        if key == '104' and re.search(r'\bOrigin\b', label):
            require(all(s == 'PASS' for (_, h), s in zip(columns, statuses, strict=True) if h in HOSTS),
                    'missing Origin pass')
            origin += 1
        for counts, state in zip(named, statuses, strict=True):
            require(state in ('PASS', 'FAIL', 'TIMEOUT', 'NOTRUN', '-'), 'invalid assertion status')
            counts[key][state] += 1
    require(len(unique) == 1368, 'incomplete assertion history')
    totals = defaultdict(Counter)
    worker = {}
    for index, (key, url, cluster, *cells, ref) in enumerate(table('wpt-206.tsv'), 1):
        require(key == str(index) and url in expected and cluster, 'wrong triage ID or URL')
        expected.remove(url)
        case = cases[url]
        for col, cell, counts in zip(columns, cells, named, strict=True):
            status, stat = cell.split()
            rows[col][url] = status
            if case['type'] == 'reftest':
                require(case['metadata'][0] == [[ref[2:], ref[:2]]] and not counts[key]
                        and stat.endswith('px') and (status == 'PASS') == (int(stat[:-2]) == 0),
                        'invalid pixel or reference evidence')
                continue
            require(case['type'] == 'testharness' and ref == '-', 'wrong triage type')
            passed, total = map(int, stat.split('/'))
            n = counts[key]
            require(0 <= n['PASS'] <= passed <= total and (status != 'PASS' or passed == total > 0),
                    'invalid assertion counts')
            totals[col]['PASS'] += passed
            if col[1] != 'chromium':
                # The table lists every Surf non-pass, but only a subset of
                # Chromium failures. Never fill absent names from URL totals.
                require(total-passed == n['FAIL'] + n['TIMEOUT'] + n['NOTRUN'] and not n['-'],
                        'missing Surf assertion evidence')
                totals[col].update({s: n[s] for s in ('FAIL', 'TIMEOUT', 'NOTRUN')})
            else:
                totals[col]['nonPass'] += total-passed
            if key == '104':
                require(url == '/html/dom/idlharness.any.worker.html' and total == 808, 'wrong worker IDL')
                worker[col] = passed
    require(not expected, 'incomplete triage cohort')
    require(origin == 19 and all(worker[col] == 808 for col in columns if col[1] in HOSTS),
            'missing worker Origin results')
    stages = {}
    for stage, commit in zip(('before', 'after'), revisions.groups()):
        hosts = {}
        for h in BROWSERS:
            col = stage, h
            hosts[h] = dict(**cohort(rows[col].values(), 175), assertions=totals[col], workerIdlPass=worker[col])
        stages[stage] = dict(surfCommit=commit, hosts=hosts)
    return dict(**stages, namedHistory=len(unique), originChecks=origin), rows


def partition():
    return dict(total=sum(KINDS.values()), primary=sum(other['PRIMARY'].values()),
                nonAutomatic=sum(other['OTHER'].values()), primaryTypes=other['PRIMARY'],
                otherTypes=other['OTHER'], overlap=0, gaps=0)


def coverage(groups, tested, errors):
    # A cross-build union measures reach only. There is no cross-build
    # verdict, best attempt or full-manifest pass denominator.
    errors = errors - tested
    primary = set.union(*(groups[k] for k in other['PRIMARY']))
    require((tested | errors) <= primary | groups['test262'], 'ineligible URL credited')
    types = {}
    for kind, urls in groups.items():
        count = len(tested & urls)
        error_only = len(errors & urls)
        types[kind] = dict(urls=len(urls), exercised=count, unrun=len(urls) - count,
                           errorOnly=error_only, withResult=count + error_only)
    require(sum(c['exercised'] for c in types.values()) == len(tested), 'duplicate coverage')
    total = sum(KINDS.values())
    return dict(types=types, withResult=len(tested | errors), exercised=len(tested), errorOnly=len(errors),
                primaryExercised=len(tested & primary), unrun=total - len(tested),
                coverage=f'{len(tested)}/{total}')


# Frozen #203 shard-plan setup hashes used when replaying the historical
# cross-build snapshot (docs/wpt-shards-results.json / docs/wpt-conformance/summary.json).
HISTORICAL_SHARD_SETUP = {
    'scorecardSha256': '97c0831fc0bcae3ff2a05c57c7d2dd8dd61593fc6b25bcba083af61d7c164f92',
    'runnerSha256': '4d758a4ccfdc9989c99e6797887f19a1436e197686fa90d656fa74f1bce4902c',
    'hosts': {
        'node': {'KS_HOST': '', 'WPT_LOOPBACK_SITES': '0', 'origin': 'web-platform.test'},
        'native': {'KS_HOST': 'out/ks-serve', 'WPT_LOOPBACK_SITES': '1', 'origin': 'localhost'},
    },
}


def build(manifest):
    baseline, inventory = ledger['inventory'](manifest)
    require(baseline['wpt'] == PIN and baseline['manifestSha256'] == MANIFEST, 'wrong inventory')
    groups, _ = other['partition'](inventory)
    del inventory
    plan, files = planner['generate'](manifest, 'all', 5,
                                      historical_setup=HISTORICAL_SHARD_SETUP, defer_nested=True, defer_routing=True,
                                      defer_https=True, defer_sites=True, defer_protocols=True)
    cases = {c['url']: c for c in plan['cases']}
    require(len(cases) == len(plan['cases']) == 133634 and all(
        u in groups[c['type']] for u, c in cases.items()), 'planner and ledger differ')
    archive, history = historical(cases)
    screenshot = references(cases, history)
    sample, batches = shards(plan, files)
    pdf, printed = print_report(cases)
    pilots, mapped = non_automatic(groups)
    fixes, triaged = triage(cases, history)
    hosts = {}
    for h in HOSTS:
        results = history[h]
        require(set(results.values()) <= {'pass', 'fail', 'timeout', 'harness_error'}, 'invalid first state')
        errors = {u for u, s in results.items() if s == 'harness_error'}
        tested = (results.keys() - errors) | batches[h] | printed | mapped[h]
        for stage in ('before', 'after'):
            for url, status in triaged[stage, h].items():
                if status == 'ERROR':
                    errors.add(url)
                else:
                    tested.add(url)
        hosts[h] = coverage(groups, tested, errors)
    return dict(version=1, wpt=PIN, manifestSha256=MANIFEST, partition=partition(),
                sourceFiles=baseline['sourceFiles'], runnerUrlsSha256=baseline['runnerSha256'],
                scope='historical URL union across builds, including Test262 adapter attempts',
                hosts=hosts, evidenceSha256=SHA,
                cohorts={'201': archive, '202': screenshot, '203': sample,
                         '204': pdf, '205': pilots, '206': fixes})


def current_partition(cases, baseline):
    groups = {kind: set() for kind in ledger['ALL_TYPES']}
    for url, case in cases.items():
        kind = case['type']
        require(url == case['url'] and kind in groups, 'unexpected manifest entry')
        groups[kind].add(url)
    primary_types = {k: len(groups[k]) for k in ledger['PRIMARY_TYPES']}
    other_types = {k: len(groups[k]) for k in ledger['OTHER_TYPES']}
    primary_urls = set().union(*(groups[k] for k in ledger['PRIMARY_TYPES']))
    other_urls = set().union(*(groups[k] for k in ledger['OTHER_TYPES']))
    require(primary_urls.isdisjoint(other_urls)
            and primary_urls | other_urls == cases.keys()
            and sum(primary_types.values()) + sum(other_types.values()) == len(cases) == baseline['allUrls'],
            'partition gaps or overlap')
    if baseline['manifestSha256'] == MANIFEST:
        require(primary_types == other['PRIMARY'] and other_types == other['OTHER']
                and len(cases) == 133634, 'pinned manifest partition differs')
    return dict(total=len(cases), primary=len(primary_urls), nonAutomatic=len(other_urls),
                primaryTypes=primary_types, otherTypes=other_types, overlap=0, gaps=0)


def current_hosts(ledger_summary, part):
    total_urls = part['total']
    require(ledger_summary['totals']['denominator'] == total_urls, 'ledger denominator mismatch')
    require(sum(f['denominator'] for f in ledger_summary['features'].values()) == total_urls,
            'feature denominator mismatch')
    hosts = {}
    for host in HOSTS:
        types = {}
        primary_exercised = 0
        for kind in ledger['ALL_TYPES']:
            kind_urls = part['primaryTypes'].get(kind, part['otherTypes'].get(kind, 0))
            group = ledger_summary['types'].get(kind)
            if group is None:
                require(kind_urls == 0, f'missing manifest type in ledger: {kind}')
                first, retries, unattributed = {}, {}, {}
            else:
                require(group['denominator'] == kind_urls, f'type denominator mismatch: {kind}')
                record = group['hosts'][host]
                first = dict(record['first'])
                retries = dict(record['retries'])
                unattributed = dict(record['unattributed'])
            require(set(first) <= ledger['ALL_STATUSES'], f'unknown first status in {kind}')
            require(sum(first.values()) == kind_urls, f'first status totals mismatch in {kind}')
            exercised = sum(first.get(s, 0) for s in ledger['EXERCISED'])
            unrun = first.get('unrun', 0)
            with_receipt = kind_urls - unrun
            if kind in ledger['PRIMARY_TYPES']:
                primary_exercised += exercised
            types[kind] = dict(urls=kind_urls, exercised=exercised, notExercised=kind_urls - exercised,
                               withReceipt=with_receipt, unrun=unrun,
                               first=first, retries=retries, unattributed=unattributed)
        ht = ledger_summary['totals']['hosts'][host]
        host_first = dict(ht['first'])
        host_retries = dict(ht['retries'])
        host_unattributed = dict(ht['unattributed'])
        require(set(host_first) <= ledger['ALL_STATUSES'], f'unknown host status: {host}')
        require(sum(host_first.values()) == total_urls, f'host first totals mismatch: {host}')
        exercised = sum(host_first.get(s, 0) for s in ledger['EXERCISED'])
        unrun = host_first.get('unrun', 0)
        with_receipt = total_urls - unrun
        require(sum(t['urls'] for t in types.values()) == total_urls
                and sum(t['exercised'] for t in types.values()) == exercised
                and sum(t['unrun'] for t in types.values()) == unrun
                and sum(t['withReceipt'] for t in types.values()) == with_receipt,
                f'type and host totals disagree: {host}')
        for feature in ledger_summary['features'].values():
            require(sum(feature['hosts'][host]['first'].values()) == feature['denominator'],
                    f'feature totals disagree: {host}')
        hosts[host] = dict(
            urls=total_urls,
            exercised=exercised,
            notExercised=total_urls - exercised,
            withReceipt=with_receipt,
            unrun=unrun,
            primaryExercised=primary_exercised,
            coverage=f'{exercised}/{total_urls}',
            first=host_first,
            retries=host_retries,
            unattributed=host_unattributed,
            types=types,
        )
    return hosts


def build_current(manifest, args=None, ledger_dir=None, out_dir=None):
    baseline, cases, details = ledger['inventory_full'](manifest)
    part = current_partition(cases, baseline)
    if ledger_dir is not None:
        evidence, ledger_summary, ledger_digests = ledger['verify_directory'](ledger_dir, baseline, cases)
    else:
        evidence = ledger['Evidence'](baseline['wpt'], baseline['manifestSha256'], cases, details)
        if args is not None:
            ledger['ingest'](evidence, args)
        require(not evidence.legacy, 'legacy receipts cannot establish current-tree provenance')
        ledger_summary, ledger_digests, _, _ = ledger['render'](baseline, cases, evidence, directory=out_dir)
    historical_path = DOCS / 'wpt-conformance/summary.json'
    historical_ref = dict(separate=True, summary='docs/wpt-conformance/summary.json')
    if historical_path.is_file():
        historical_ref['summarySha256'] = digest(historical_path.read_bytes())
    return dict(
        version=2,
        scope='single-tree unified WPT ledger across all nine manifest types',
        wpt=baseline['wpt'],
        manifestSha256=baseline['manifestSha256'],
        sourceFiles=baseline['sourceFiles'],
        runnerUrlsSha256=baseline['runnerSha256'],
        partition=part,
        snapshot=ledger_summary['snapshot'],
        evidenceSha256=evidence.sources,
        ledgerSha256=ledger_digests,
        hosts=current_hosts(ledger_summary, part),
        unmatched=ledger_summary['unmatched'],
        historical=historical_ref,
    )


def verify(raw, expected):
    parse(raw)
    require(raw == encode(expected), 'summary differs from audited evidence')


DEFAULT_HISTORICAL_SUMMARY = object()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--verify', nargs='?', const=DEFAULT_HISTORICAL_SUMMARY,
                        help='check exact bytes of a published summary')
    parser.add_argument('--current-tree', action='store_true',
                        help='build or verify a single-tree unified WPT ledger across all nine manifest types')
    parser.add_argument('--ledger', type=Path,
                        help='audit an existing wpt-ledger.py export directory in --current-tree mode')
    parser.add_argument('--out', type=Path,
                        help='write unified coverage.jsonl, summary.json and receipts.json to a new directory')
    ledger['add_receipt_arguments'](parser)
    args = parser.parse_args()
    has_current_opts = bool(args.ledger or args.out or args.receipts or args.snapshot
                            or ledger['has_raw_inputs'](args))
    if args.test262_plan and not args.test262:
        parser.error('--test262-plan requires --test262')
    if args.shards_plan and not args.shards:
        parser.error('--shards-plan requires --shards')
    if not args.current_tree and has_current_opts:
        parser.error('use --current-tree with current-tree ledger options')
    if args.current_tree:
        if args.ledger and (args.out or args.receipts or args.snapshot or ledger['has_raw_inputs'](args)):
            parser.error('--ledger cannot be combined with raw receipt flags or --out')
        if not args.ledger:
            if ledger['has_raw_inputs'](args) != bool(args.snapshot):
                parser.error('provide --snapshot exactly when importing Surf pairs, archives or suite receipts')
        if args.verify is DEFAULT_HISTORICAL_SUMMARY:
            parser.error('--current-tree --verify requires an explicit summary path')
        if args.out and args.verify is not None:
            parser.error('--out cannot be combined with --verify')
    try:
        if args.current_tree:
            summary = build_current(args.manifest, args=args, ledger_dir=args.ledger, out_dir=args.out)
        else:
            summary = build(args.manifest)
        if args.verify is not None:
            target = DOCS / 'wpt-conformance/summary.json' if args.verify is DEFAULT_HISTORICAL_SUMMARY else Path(args.verify)
            verify(target.read_bytes(), summary)
        else:
            sys.stdout.buffer.write(encode(summary))
    except (ValueError, KeyError, TypeError, OSError, AttributeError, ledger['BadZipFile']) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
