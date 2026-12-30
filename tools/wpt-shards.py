"""Plan, audit and run pinned WPT shards separately from the required browser checks."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[1]
HOSTS = {
    'node': {'KS_HOST': '', 'WPT_LOOPBACK_SITES': '0', 'origin': 'web-platform.test'},
    'native': {'KS_HOST': 'out/ks-serve', 'WPT_LOOPBACK_SITES': '1', 'origin': 'localhost'},
}


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()


def digest(data):
    return sha256(data).hexdigest()


def setup():
    scorecard = ROOT / 'test/scorecard-manifest.json'
    manifest = json.loads(scorecard.read_bytes())
    suite = manifest['suites']['wpt']
    return {
        'wpt': manifest['revisions']['wpt'], 'upstream': manifest['revisions']['upstream'],
        'scorecardSha256': digest(scorecard.read_bytes()),
        'runnerSha256': digest((ROOT / 'test/wpt-suite.mjs').read_bytes()),
        'platform': 'linux-x64', 'backend': 'pure-goose', 'hosts': HOSTS,
        'env': {'ONCE': '1', 'VERIFY_MANIFEST': '1',
                'WORKERS': str(suite['defaultWorkers']), 'TIMEOUT': str(suite['defaultTimeoutMs'])},
    }


RUNNER = {'testharness', 'reftest', 'print-reftest', 'crashtest'}


def leaves(tree, path=''):
    if isinstance(tree, list):
        yield path, tree[1:]
    else:
        for name, child in tree.items():
            yield from leaves(child, path + '/' + name)


def global_for(source, url):
    # WPT v9 emits one wrapper URL per global. The source may declare several.
    path = urlsplit(url).path
    if source.endswith('.any.js'):
        if path.endswith('.any.html'):
            return 'window'
        if path.endswith('.any.js'):
            return 'jsshell'
        wrapper = path.rsplit('.any.', 1)[-1].removesuffix('.html')
        return {'worker': 'dedicatedworker', 'worker-module': 'dedicatedworker-module'}.get(wrapper, wrapper)
    if source.endswith('.worker.js'):
        return 'dedicatedworker'
    return 'window'


def check_totals(baseline, counts, areas, runner):
    fingerprint = digest(''.join(url + '\n' for url in sorted(runner)).encode())
    if fingerprint != baseline['runnerSha256']:
        raise ValueError('inventory URL fingerprint mismatch')
    if (digest(encode({'types': counts, 'areas': areas})) != baseline['countsSha256']
            or sum(row[0] for row in counts.values()) != baseline['sourceFiles']
            or sum(areas.values()) != baseline['allUrls'] or len(runner) != baseline['runnerUrls']):
        raise ValueError('inventory type or area counts differ')
    # These are missing historical receipts within the four-type runner set.
    missing = baseline['missingReceipts']
    node, native, neither = (missing[k] for k in ('node', 'native', 'either'))
    if not (0 <= neither <= min(node, native) and node + native - neither <= len(runner)):
        raise ValueError('inconsistent inventory host counts')


def load_cases(inventory, selection, pin):
    baseline = json.loads((ROOT / 'tools/wpt-shards-baseline.json').read_bytes())
    if baseline['wpt'] != pin:
        raise ValueError('inventory WPT revision mismatch')
    # Check the exact bytes we parse, including source ownership,
    # reference lists, flags and other execution metadata omitted from URLs.
    raw = inventory.read_bytes()
    if digest(raw) != baseline['manifestSha256']:
        raise ValueError('full WPT manifest digest mismatch')
    data = json.loads(raw)
    if data['version'] != 9 or data['url_base'] != '/':
        raise ValueError('expected root-relative WPT manifest v9')
    wanted = None
    if selection not in ('all', 'runner'):
        urls = selection
        if not isinstance(selection, list):
            urls = json.loads(Path(selection).read_bytes())
        if not isinstance(urls, list) or not urls or len(set(urls)) != len(urls):
            raise ValueError('expected a nonempty coverage list with unique URLs')
        wanted = set(urls)
    seen, runner, cases, counts, areas = set(), set(), {}, {}, Counter()
    reftests = set()
    for kind, tree in data['items'].items():
        sources = entries = 0
        for source, variants in leaves(tree):
            sources += 1
            if kind == 'support':
                continue
            for variant in variants:
                url = '/' + variant[0] if variant and variant[0] else source
                if url in seen:
                    raise ValueError(f'ambiguous inventory URL: {url}')
                seen.add(url)
                entries += 1
                if kind in RUNNER:
                    runner.add(url)
                if kind == 'reftest':
                    reftests.add(url)
                area = '/'.join(url.split('/')[1:3 if url.startswith('/css/') else 2])
                areas[area] += 1
                if selection == 'runner' and kind not in RUNNER:
                    continue
                if wanted is not None and url not in wanted:
                    continue
                parts = urlsplit(url)
                directories = source.strip('/').split('/')[:-1]
                feature = '/'.join(directories[:2]) or area
                if feature == 'html/browsers':
                    feature = '/'.join(directories[:4])
                flags = set(parts.path.split('/')[-1].split('.')[1:-1])
                flags.update(parse_qs(parts.query).get('wpt_flags', []))
                protocol = 'http'
                if 'websocket-h3' in flags:
                    protocol = 'websocket-h3-https'
                elif 'h2' in flags:
                    protocol = 'h2'
                elif 'h3' in flags:
                    protocol = 'h3'
                elif flags & {'https', 'serviceworker', 'serviceworker-module'}:
                    protocol = 'https'
                cases[url] = {'type': kind, 'url': url, 'source': source, 'feature': feature,
                              'global': global_for(source, url), 'protocol': protocol,
                              'subdomain': 'www' in flags, 'metadata': variant[1:]}
        counts[kind] = (sources, entries, entries)  # Duplicate URLs already rejected.
    if wanted is None:
        wanted = seen
        if selection == 'runner':
            wanted = runner
    if wanted != cases.keys():
        raise ValueError(f'absent from inventory: {sorted(wanted ^ cases.keys())}')
    # The patched executor compares alternatives on one page only. Check
    # targets in the full inventory even for an explicit single-URL selection.
    for case in cases.values():
        if case['type'] == 'reftest':
            case['nested'] = any(ref in reftests for ref, _ in case['metadata'][0])
    check_totals(baseline, counts, areas, runner)
    return [cases[url] for url in sorted(cases)], baseline


def defer(case, host):
    kind, url = case['type'], case['url']
    if kind == 'print-reftest':
        return 'print comparison unavailable'
    if kind not in RUNNER:
        return 'other test type'
    if case.get('nested'):
        return 'nested reference chain'
    if case['global'] == 'jsshell':
        return 'requires JS shell'
    if case['subdomain'] or case['metadata'][-1].get('pac'):
        return 'subdomain or proxy setup unavailable'
    # Match the pinned executor's classification, including the suffix check
    # on the complete variant. A harness timeout is not a crash comparison.
    crash = '/crashtests/' in url or bool(re.search(r'-crash(?:\.[\w-]+)*\.x?html?$', url, re.ASCII))
    if crash != (kind == 'crashtest'):
        return 'crashtest routing mismatch'
    if url.startswith('/css/printing/') or re.search(r'-print(?:-ref)?(?:\.tentative)?\.html$', url):
        return 'print media routing'
    # Match the actual routing decision in test/wpt-suite.mjs. Never rewrite a URL.
    route = 'http'
    if '.https.' in url:
        route = 'https'
    if case['protocol'] != route:
        return 'other protocol or routing'
    if route == 'https' and host == 'native':
        return 'native HTTPS unavailable'
    return None


def generate(inventory, selection, size):
    config = setup()
    cases, baseline = load_cases(inventory, selection, config['wpt'])
    files = {}
    plan = {'version': 2, 'setup': config, 'size': size, 'baseline': baseline,
            'coverageSha256': digest(encode(cases)), 'cases': cases, 'hosts': {}}
    for host in HOSTS:
        groups = defaultdict(list)
        deferred = {}
        for case in cases:
            reason = defer(case, host)
            if reason:
                deferred[case['url']] = reason
            else:
                key = tuple(case[k] for k in ('feature', 'type', 'global', 'protocol'))
                groups[key].append(case['url'])
        shards = []
        for key, urls in sorted(groups.items()):
            for start in range(0, len(urls), size):
                batch = urls[start:start + size]
                path = f'{host}-{len(shards):04}.json'
                files[path] = encode(batch)
                shards.append({'tests': path, 'sha256': digest(files[path]), 'count': len(batch),
                               'feature': key[0], 'type': key[1], 'global': key[2], 'protocol': key[3]})
        # Eligibility and prior coverage supply no results for this plan.
        plan['hosts'][host] = {
            'denominator': len(cases), 'outcomes': {'unrun': len(cases)},
            'deferred': deferred, 'shards': shards,
        }
    files['plan.json'] = encode(plan)
    return plan, files


def audit(directory, plan, files):
    actual = {path.name for path in directory.iterdir()}
    if actual != files.keys():
        raise ValueError(f'missing or extra files: {sorted(actual ^ files.keys())}')
    if (directory / 'plan.json').read_bytes() != files['plan.json']:
        raise ValueError('plan differs from pinned setup or coverage')
    expected = Counter(case['url'] for case in plan['cases'])
    for host, entry in plan['hosts'].items():
        seen = Counter(entry['deferred'].keys())
        for shard in entry['shards']:
            name = shard['tests']
            data = (directory / name).read_bytes()
            if data != files[name]:
                raise ValueError(f'{name}: changed URLs, order or shard allocation')
            seen.update(json.loads(data))
        if seen != expected:
            raise ValueError(f'{host}: gaps, duplicate URLs or out-of-scope URLs')


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('duplicate JSON key')
    return result


def read(path):
    return json.loads(path.read_bytes(), object_pairs_hook=unique)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def execute(directory, dest, host, shard, config):
    # The suite puts the original executor report in its own temporary tree.
    # Retain it even if the suite rejects a partial run. Do not copy its symlinks.
    dest.mkdir()
    # Both hosts create Unix sockets below TMPDIR. Keep their paths independent
    # of the length of the receipts directory and shard name.
    with tempfile.TemporaryDirectory() as tmp, (dest / 'runner.log').open('wb') as log:
        env = dict(os.environ, **config['env'], TMPDIR=tmp, SAMPLE='1',
                   KS_HOST=HOSTS[host]['KS_HOST'], WPT_HOST=HOSTS[host]['origin'],
                   WPT_LOOPBACK_SITES=HOSTS[host]['WPT_LOOPBACK_SITES'],
                   TESTS=str(directory / shard['tests']), RESULTS=str(dest / 'results.json'),
                   SUMMARY=str(dest / 'summary.json'))
        for key in ('SAVE_DIFF', 'TSV'):
            env.pop(key, None)
        try:
            process = subprocess.run(['node', 'test/wpt-suite.mjs', '--list'], cwd=ROOT, env=env,
                                     stdout=log, stderr=subprocess.STDOUT)
            (dest / 'exit-code').write_text(str(process.returncode) + '\n')
        finally:
            for path in Path(tmp).glob('ks-wpt-*/*-report.json'):
                shutil.copyfile(path, dest / path.name)


def reconcile(dest, host, shard, urls, config, build):
    rows = read(dest / 'results.json')
    summary = read(dest / 'summary.json')
    raw = read(dest / (shard['protocol'] + '-report.json'))
    code = (dest / 'exit-code').read_text().strip()
    env = config['env']
    check(build['hostMode'] == host and re.fullmatch('[a-f0-9]{40}', build['gitCommit'])
          and all(re.fullmatch('[a-f0-9]{64}', build[k]) for k in ('hostSha256', 'ksEngineSha256')),
          'wrong build identity')
    check(summary['suite'] == 'wpt' and summary['manifest']['ok'] is True and not summary['manifest']['issues']
          and summary['once'] is True and summary['retries'] == 0
          and summary['workers'] == int(env['WORKERS']) and summary['timeoutMs'] == int(env['TIMEOUT'])
          and summary['freshContext'] is False and not summary.get('serialWorkers')
          and summary['wptHost'] == HOSTS[host]['origin'] and summary['build'] == build,
          'wrong setup, build or first attempt')
    if host == 'native':
        limits = summary['nativeLimitations']
        check(limits['loadingPolicyPreserved'] is True and limits['skippedHttpsCount'] == 0
              and summary['alternateHost'] == '127.0.0.1', 'wrong native routing')
    check(summary['coverage'] == dict(ok=True, missing=[], duplicates=[], unexpected=[])
          and rows.keys() == set(urls) and summary['total'] == len(urls)
          and raw['truncated'] is False and raw['requested'] == len(urls)
          and Counter(row['test'] for row in raw['results']) == Counter(urls), 'incomplete or duplicate coverage')
    counts = Counter()
    for row in raw['results']:
        url, actual = row['test'], row['actual']
        check(actual in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH', 'ERROR', 'NOTRUN', 'SKIP')
              and row['expected'] == 'PASS' and row['unexpected'] is (actual != 'PASS')
              and not any(row.get(k) for k in ('rerun', 'retried', 'originalActual', 'synthetic'))
              and row.get('attempts', 1) == 1, f'{url}: invalid first attempt')
        counts[actual] += 1
        result = rows[url]
        subtests = row.get('subtests') or []
        failed = [[s['name'], s['status'], s.get('message')] for s in subtests if s['status'] != 'PASS']
        harness = row.get('harness') or {}
        reason = row.get('reason')
        if reason is None:
            reason = harness.get('message')
        check(result['actual'] == actual and result['reason'] == reason and result['failed'] == failed
              and result['pass'] == len(subtests) - len(failed), f'{url}: conflicting per-test output')
        if actual in ('PASS', 'FAIL'):
            if shard['type'] == 'reftest':
                check(str(reason).startswith('reftest ['), f'{url}: missing screenshot comparison')
            elif shard['type'] == 'crashtest':
                check(str(reason).startswith('crashtest:'), f'{url}: missing crash check')
            else:
                # The executor falls back to aggregate counts only when the
                # harness did not render individual assertion rows.
                outcomes = row.get('counts') or {}
                check(harness.get('status') == 'OK' and (subtests or outcomes),
                      f'{url}: missing harness assertions')
                check(isinstance(outcomes, dict) and not (subtests and outcomes)
                      and all(type(n) is int and n > 0 for n in outcomes.values()),
                      f'{url}: invalid harness counts')
                if subtests:
                    outcomes = Counter(s['status'] for s in subtests)
                check((actual == 'PASS') == (set(outcomes) == {'PASS'}),
                      f'{url}: conflicting harness verdict')
    check(dict(counts) == summary['actual'] == raw['summary']['byOutcome']
          and raw['summary']['total'] == len(urls) and raw['summary']['expected'] == counts['PASS']
          and raw['summary']['unexpectedFail'] == len(urls) - counts['PASS']
          and raw['summary']['unexpectedPass'] == 0, 'conflicting totals')
    missed = any(r['actual'] != 'PASS' and r['theirs'] in ('PASS', 'UNLISTED') for r in rows.values())
    check(code == str(int(missed)), 'unexpected suite exit')
    return rows


def totals(cases, results, deferred):
    counts = Counter()
    unsupported = 0
    for case in cases:
        url = case['url']
        if url in results:
            counts[results[url]['actual']] += 1
        if url in deferred:
            unsupported += 1
    tested = sum(counts[k] for k in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH'))
    return dict(denominator=len(cases), tested=tested, unrun=len(cases) - tested,
                unsupported=unsupported, firstAttempt=counts)


def start_run(args, root, index, plan_hash, config):
    names = args.shards or list(index)
    check(len(names) == len(set(names)) and set(names) <= index.keys(), 'duplicate or unknown shard')
    root.mkdir()
    run = dict(planSha256=plan_hash, shards=names, builds={})
    commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    for host, path in [('node', 'host/ks-serve.mjs'), ('native', 'out/ks-serve')]:
        if (ROOT / 'out/ks-engine').is_file() and (ROOT / path).is_file():
            run['builds'][host] = dict(gitCommit=commit, hostMode=host,
                                       ksEngineSha256=digest((ROOT / 'out/ks-engine').read_bytes()),
                                       hostSha256=digest((ROOT / path).read_bytes()))
    (root / 'run.json').write_bytes(encode(run))
    # The suite verifies the two checkout commits and the patches. Refuse
    # local edits and sparse checkouts that can silently drop fixture files.
    for key in ('WPT_SRC', 'KITESURF_SRC'):
        path = os.environ.get(key)
        try:
            check(path and Path(path).is_dir(), f'set {key} to the pinned checkout')
            dirty = subprocess.check_output(['git', 'status', '--porcelain'], cwd=path)
            sparse = subprocess.check_output(['git', 'ls-files', '-t'], cwd=path)
            check(not dirty and not any(line.startswith(b'S ') for line in sparse.splitlines()),
                  f'{key} needs a clean, complete checkout')
        except (OSError, ValueError, subprocess.CalledProcessError) as error:
            (root / 'setup-error').write_text(str(error))
            return
    for name in names:
        host, shard = index[name]
        print('running', name, shard['feature'], shard['type'], flush=True)
        dest = root / Path(name).stem
        try:
            check(host in run['builds'], 'missing engine or host')
            execute(args.directory.resolve(), dest, host, shard, config)
        except (OSError, ValueError) as error:
            dest.mkdir(exist_ok=True)
            (dest / 'setup-error').write_text(str(error))


def measure(args, plan, files):
    root = args.receipts.resolve()
    index = {s['tests']: (host, s) for host, entry in plan['hosts'].items() for s in entry['shards']}
    plan_hash = digest(files['plan.json'])
    if args.action == 'run':
        start_run(args, root, index, plan_hash, plan['setup'])
    run = read(root / 'run.json')
    builds = run['builds'].values()
    check(len({(b['gitCommit'], b['ksEngineSha256']) for b in builds}) <= 1, 'mixed host builds')
    names = run['shards']
    check(run['planSha256'] == plan_hash and len(names) == len(set(names)) and set(names) <= index.keys(),
          'wrong plan, duplicate or unknown shard')
    check({d.name for d in root.iterdir() if d.is_dir()} <= {Path(n).stem for n in names}, 'unexpected receipt')
    report = dict(run=run, hosts={}, errors={})
    modes = defaultdict(list)
    for case in plan['cases']:
        modes[case['type'], case['global'], case['protocol']].append(case)
    if (root / 'setup-error').exists():
        report['errors']['setup'] = (root / 'setup-error').read_text()
    for host, entry in plan['hosts'].items():
        results = {}
        for name in names:
            if 'setup' in report['errors']:
                break
            owner, shard = index[name]
            if owner != host:
                continue
            try:
                dest = root / Path(name).stem
                if (dest / 'setup-error').exists():
                    raise ValueError((dest / 'setup-error').read_text())
                results.update(reconcile(dest, host, shard, json.loads(files[name]),
                                         plan['setup'], run['builds'][host]))
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
                report['errors'][name] = str(error)

        def count(cases):
            return totals(cases, results, entry['deferred'])

        report['hosts'][host] = dict(
            **count(plan['cases']), runner=count([c for c in plan['cases'] if c['type'] in RUNNER]),
            modes=[{'type': t, 'global': g, 'protocol': p, **count(batch)}
                   for (t, g, p), batch in sorted(modes.items())],
            results=results)
        print(host, json.dumps(count(plan['cases'])))
    (root / 'report.json').write_bytes(encode(report))
    if report['errors']:
        name, reason = next(iter(report['errors'].items()))
        raise ValueError(f'incomplete execution: {name}: {reason} (see report.json and runner.log)')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['plan', 'verify', 'run', 'report'])
    parser.add_argument('inventory', type=Path, help='pinned WPT v9 MANIFEST.json')
    parser.add_argument('selection', help='all, runner or a JSON array file of exact URLs')
    parser.add_argument('directory', type=Path)
    parser.add_argument('--size', type=int, default=25)
    parser.add_argument('--receipts', type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--shards', nargs='+', help='exact TESTS filenames from plan.json')
    group.add_argument('--all-shards', action='store_true')
    args = parser.parse_args()
    if (args.action in ('run', 'report')) != bool(args.receipts):
        parser.error('run and report require --receipts')
    if (args.action == 'run') != bool(args.shards or args.all_shards):
        parser.error('run requires --shards or --all-shards')
    if args.size < 1:
        parser.error('size must be positive')
    try:
        plan, files = generate(args.inventory, args.selection, args.size)
        if args.action == 'plan':
            args.directory.mkdir()
            for name, data in files.items():
                (args.directory / name).write_bytes(data)
        audit(args.directory, plan, files)
        if args.receipts:
            measure(args, plan, files)
            return
    except (ValueError, TypeError, KeyError, OSError) as error:
        parser.error(str(error))
    print('plan sha256', digest(files['plan.json']))
    print('historical inventory', plan['baseline'])
    for host, entry in plan['hosts'].items():
        print(host, 'selected', entry['denominator'], 'planned', sum(s['count'] for s in entry['shards']),
              'deferred', len(entry['deferred']), 'shards', len(entry['shards']),
              'unrun', entry['outcomes']['unrun'])


if __name__ == '__main__':
    main()
