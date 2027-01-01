"""Plan, audit and run pinned WPT shards separately from the required browser checks."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from urllib.parse import parse_qs, urljoin, urlsplit

ROOT = Path(__file__).resolve().parents[1]
HOSTS = {
    'node': {'KS_HOST': '', 'WPT_LOOPBACK_SITES': '0', 'WPT_NATIVE_HTTPS': '0', 'WPT_NATIVE_NAMES': '0', 'origin': 'web-platform.test'},
    'native': {'KS_HOST': 'out/ks-serve', 'WPT_LOOPBACK_SITES': '1', 'WPT_NATIVE_HTTPS': '1', 'WPT_NATIVE_NAMES': '0', 'origin': 'localhost'},
}
# What the native host has instead where a test needs a subdomain, a proxy, HTTP/2,
# a service worker or anything else that only names of its own can give it.
NAMED = {'WPT_LOOPBACK_SITES': '0', 'WPT_NATIVE_HTTPS': '0', 'WPT_NATIVE_NAMES': '1', 'origin': 'web-platform.test'}
# WPT's names, its proxy scripts (PAC) as the rules they were read as, and the
# tests that nothing but their content marks as needing those names, with the reason.
SITES = json.loads((ROOT / 'test/wpt-sites.json').read_bytes())


# The ports of test/wpt-suite.mjs for the protocols that have a server there.
PORTS = {'http': 8000, 'https': 8443, 'h2': 8446}


def origins(names):
    return [f'{scheme}://{name}:{port}' for name in names
            for scheme, ports in (('http', (8000, 8001, 8002)), ('https', (8443, 8444, 8445)))
            for port in ports]


# The exact origins the native host may load while it runs HTTPS fixtures.
# test/wpt-suite.mjs passes them on and records them in its summary.
FIXTURE_ORIGINS = origins(('localhost', '127.0.0.1'))


def named(item):
    """Whether a shard or a case runs under WPT's own names on both hosts."""
    return bool(item.get('subdomain') or item.get('pac') or item.get('names') or item['protocol'] == 'h2'
                or item['global'].startswith('serviceworker'))


def shard_setup(host, item):
    """The settings and the page host for a shard or a case."""
    if host == 'native' and named(item):
        return {**HOSTS[host], **NAMED}
    return HOSTS[host]


def http2_origins(shard):
    """Where a summary must say that its host could use HTTP/2, or None without."""
    return [f'https://{name}:{PORTS["h2"]}' for name in SITES['names']] if shard['protocol'] == 'h2' else None


def reviewed_proxy(pac):
    entry = SITES['pac'][pac]
    return dict(pac=pac, sha256=entry['sha256'], proxy=entry['proxy'],
                rules=[f"{host}={entry['proxy']}" for host in entry['hosts']])


def native_origins(shard):
    """What a native summary must record as the list its host had, or None without one."""
    if named(shard):
        listed = origins(SITES['names'])
        proxy = SITES['pac'][shard['pac']]['proxy'] if shard.get('pac') else listed[0]
        return listed + ([] if proxy in listed else [proxy]) + (http2_origins(shard) or [])
    return FIXTURE_ORIGINS if shard['protocol'] == 'https' else None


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
        'sitesSha256': digest((ROOT / 'test/wpt-sites.json').read_bytes()), 'namedSites': NAMED,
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


def name_flags(url):
    return set(urlsplit(url).path.split('/')[-1].split('.')[1:-1])


def protocol_of(url):
    # The rule of WPT's manifest and runner (URLManifestItem in tools/manifest/item.py
    # and server_protocol in wpttest.py), as test/wpt-sites.mjs has it too.
    flags = name_flags(url) | set(parse_qs(urlsplit(url).query).get('wpt_flags', []))
    if 'websocket-h3' in flags:
        return 'websocket-h3-https'
    if 'h2' in flags:
        return 'h2'
    return 'https' if flags & {'https', 'serviceworker', 'serviceworker-module'} else 'http'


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
    reftests = {}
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
                    reftests[url] = variant[1:]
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
                flags = name_flags(url)
                flags.update(parse_qs(parts.query).get('wpt_flags', []))
                cases[url] = {'type': kind, 'url': url, 'source': source, 'feature': feature,
                              'global': global_for(source, url), 'protocol': protocol_of(url),
                              'subdomain': 'www' in flags, 'metadata': variant[1:]}
        counts[kind] = (sources, entries, entries)  # Duplicate URLs already rejected.
    if wanted is None:
        wanted = seen
        if selection == 'runner':
            wanted = runner
    if wanted != cases.keys():
        raise ValueError(f'absent from inventory: {sorted(wanted ^ cases.keys())}')
    # Keep outgoing links for descendants outside a selected subset without
    # adding them to the coverage denominator or scheduling them as tests.
    dependencies = {}
    pending = []
    for case in cases.values():
        if case['type'] == 'reftest':
            nested = [ref for ref, _ in case['metadata'][0] if ref in reftests]
            case['nested'] = bool(nested)
            pending.extend(nested)
    while pending:
        url = pending.pop()
        if url not in cases and url not in dependencies:
            dependencies[url] = reftests[url]
            pending.extend(ref for ref, _ in reftests[url][0] if ref in reftests)
    check_totals(baseline, counts, areas, runner)
    return [cases[url] for url in sorted(cases)], baseline, dependencies


def is_print_crashtest(url):
    path = urlsplit(url).path
    if re.search(r'\.(?:any(?:\.[\w-]+)?|window|worker|shadowrealm(?:-in-[\w-]+)?|serviceworker(?:-module)?)\.html$',
                 path, re.ASCII | re.IGNORECASE):
        return False
    name = path.rsplit('/', 1)[-1]
    if not re.search(r'\.(?:html?|xht|xhtml|xml|svg)$', name, re.ASCII | re.IGNORECASE):
        return False
    stem = name.rsplit('.', 1)[0]
    return '-' in stem and stem.rsplit('-', 1)[1].split('.', 1)[0].lower() == 'print'


def defer(case, host, *, defer_nested=False, defer_routing=False, defer_https=False, defer_sites=False,
          defer_protocols=False):
    kind, url = case['type'], case['url']
    if kind == 'print-reftest':
        return 'print comparison unavailable'
    if kind not in RUNNER:
        return 'other test type'
    if defer_nested and case.get('nested'):
        return 'nested reference chain'
    if case['global'] == 'jsshell':
        return 'requires JS shell'
    pac = case['metadata'][-1].get('pac')
    if defer_sites and (case['subdomain'] or pac):
        # Plans before version 5 had one site for each host and no proxies.
        return 'subdomain or proxy setup unavailable'
    if pac and urljoin(url, pac) not in SITES['pac']:
        return 'proxy script without reviewed rules'
    if defer_routing:
        # Frozen #203 filename-only routing deferrals used only for historical replay.
        crash = '/crashtests/' in url or bool(re.search(r'-crash(?:\.[\w-]+)*\.x?html?$', url, re.ASCII))
        if crash != (kind == 'crashtest'):
            return 'crashtest routing mismatch'
        if url.startswith('/css/printing/') or re.search(r'-print(?:-ref)?(?:\.tentative)?\.html$', url):
            return 'print media routing'
    if defer_protocols and case['protocol'] != ('https' if '.https.' in url else 'http'):
        # Before version 6 the name alone chose between the servers for HTTP/1.1.
        return 'other protocol or routing'
    if case['protocol'] not in PORTS:
        return 'HTTP/3 unavailable'
    if defer_https and case['protocol'] == 'https' and host == 'native':
        # Plans before version 4 had no certificate the native host could verify.
        return 'native HTTPS unavailable'
    return None


def generate(inventory, selection, size, *, historical_setup=None, defer_nested=False, defer_routing=False,
             defer_https=False, defer_sites=False, defer_protocols=False):
    config = setup()
    if historical_setup is not None:
        config = {**config, **historical_setup}
        del config['sitesSha256'], config['namedSites']
    cases, baseline, dependencies = load_cases(inventory, selection, config['wpt'])
    files = {}
    version = 2 if (historical_setup is not None or defer_nested or defer_routing or defer_https or defer_sites
                    or defer_protocols) else 7
    if version == 7:
        cases = [{**case, 'names': True} if case['url'] in SITES['tests'] else case for case in cases]
    plan = {'version': version, 'setup': config, 'size': size, 'baseline': baseline,
            'coverageSha256': digest(encode(cases)), 'cases': cases, 'hosts': {}}
    if dependencies and version == 7:
        plan['referenceDependencies'] = dependencies
    for host in HOSTS:
        groups = defaultdict(list)
        deferred = {}
        for case in cases:
            reason = defer(case, host, defer_nested=defer_nested, defer_routing=defer_routing, defer_https=defer_https,
                           defer_sites=defer_sites, defer_protocols=defer_protocols)
            if reason:
                deferred[case['url']] = reason
            else:
                # A shard has one site and one proxy, so that its hosts can start with them.
                pac = case['metadata'][-1].get('pac')
                key = (*(case[k] for k in ('feature', 'type', 'global', 'protocol')),
                       case['subdomain'], urljoin(case['url'], pac) if pac else '')
                groups[key].append(case['url'])
        batches = [(key, urls[start:start + size], False) for key, urls in sorted(groups.items())
                   for start in range(0, len(urls), size)]
        if host == 'native' and version == 7:
            # The listed tests leave their batch and come last, so that every other one
            # keeps its shard and its number. Node has WPT's names for all of them.
            apart = defaultdict(list)
            for key, batch, _ in batches:
                apart[key].extend(url for url in batch if url in SITES['tests'])
            batches = ([(key, [url for url in batch if url not in SITES['tests']], False) for key, batch, _ in batches]
                       + [(key, urls[start:start + size], True) for key, urls in sorted(apart.items())
                          for start in range(0, len(urls), size)])
        shards = []
        for number, (key, batch, own) in enumerate(batches):
            if not batch:
                continue
            path = f'{host}-{number:04}.json'
            files[path] = encode(batch)
            shards.append({'tests': path, 'sha256': digest(files[path]), 'count': len(batch),
                           'feature': key[0], 'type': key[1], 'global': key[2], 'protocol': key[3],
                           **({'subdomain': True} if key[4] else {}), **({'pac': key[5]} if key[5] else {}),
                           **({'names': True} if own else {})})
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


def invalid_number(value):
    raise ValueError(f'invalid JSON number: {value}')


def checked_path(path):
    check('..' not in path.parts and not path.is_symlink()
          and not any(p.is_symlink() for p in path.parents), f'invalid evidence path: {path}')
    return path


def read(path):
    checked_path(path)
    return json.loads(path.read_bytes(), object_pairs_hook=unique, parse_constant=invalid_number)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def hex_digest(value, length=64):
    return isinstance(value, str) and bool(re.fullmatch(f'[a-f0-9]{{{length}}}', value))


def valid_build(build, host):
    check(isinstance(build, dict)
          and build.keys() <= {'gitCommit', 'hostMode', 'ksEngineSha256', 'hostSha256', 'ksEngineLibrarySha256'}
          and build.get('hostMode') == host and hex_digest(build.get('gitCommit'), 40)
          and hex_digest(build.get('hostSha256')) and hex_digest(build.get('ksEngineSha256'))
          and ('ksEngineLibrarySha256' not in build or hex_digest(build.get('ksEngineLibrarySha256'))),
          'wrong build identity')


def check_no_retry_row(row, url, run_attempt=1):
    check(isinstance(row, dict)
          and type(row.get('attempts', 1)) is int and row.get('attempts', 1) == 1
          and type(row.get('attempt', 1)) is int and row.get('attempt', 1) == 1
          and type(row.get('runAttempt', 1)) is int and row.get('runAttempt', 1) == run_attempt
          and not any(row.get(k) for k in ('rerun', 'retried', 'originalActual', 'synthetic')),
          f'{url}: invalid first attempt')


def check_consistent_builds(builds_list):
    merged = {}
    commit = None
    engine = None
    has_lib = None
    lib_sha = None
    for builds in builds_list:
        check(isinstance(builds, dict) and set(builds) <= set(HOSTS), 'invalid builds map')
        for host, build in builds.items():
            valid_build(build, host)
            if commit is None:
                commit = build['gitCommit']
                engine = build['ksEngineSha256']
                has_lib = 'ksEngineLibrarySha256' in build
                lib_sha = build.get('ksEngineLibrarySha256')
            else:
                check(build['gitCommit'] == commit, 'mixed git commits across builds')
                check(build['ksEngineSha256'] == engine, 'mixed engine builds')
                check(('ksEngineLibrarySha256' in build) == has_lib
                      and build.get('ksEngineLibrarySha256') == lib_sha, 'mixed engine library builds')
            if host in merged:
                check(merged[host] == build, f'mixed {host} host builds')
            else:
                merged[host] = dict(build)
    return merged


def git_rev(spec):
    return subprocess.check_output(['git', 'rev-parse', spec], cwd=ROOT, text=True).strip()


def current_builds(hosts):
    commit = git_rev('HEAD')
    tree = git_rev('HEAD^{tree}')
    builds = {}
    engine_path = ROOT / 'out/ks-engine'
    lib_path = ROOT / 'out/engine.so'
    engine_sha = digest(engine_path.read_bytes()) if engine_path.is_file() else None
    lib_sha = digest(lib_path.read_bytes()) if lib_path.is_file() else None
    for host, path in [('node', 'host/ks-serve.mjs'), ('native', 'out/ks-serve')]:
        if host in hosts and engine_sha is not None and (ROOT / path).is_file():
            entry = dict(gitCommit=commit, hostMode=host,
                         ksEngineSha256=engine_sha,
                         hostSha256=digest((ROOT / path).read_bytes()))
            if lib_sha is not None:
                entry['ksEngineLibrarySha256'] = lib_sha
            builds[host] = entry
    return commit, tree, builds


def area_for(url):
    return '/'.join(url.split('/')[1:3 if url.startswith('/css/') else 2])


def feature_matches(feature, filters):
    if not filters:
        return True
    for prefix in filters:
        clean = prefix.strip().strip('/')
        if feature == clean or feature.startswith(clean + '/'):
            return True
    return False


def parse_hosts(host_arg):
    if host_arg in (None, 'both'):
        return tuple(HOSTS)
    check(host_arg in HOSTS, f'unknown host: {host_arg}')
    return (host_arg,)


def plan_index(plan):
    return {s['tests']: (host, s) for host, entry in plan['hosts'].items() for s in entry['shards']}


def filter_shards(plan, host_arg='both', features=()):
    clean_features = []
    for prefix in features:
        clean = prefix.strip().strip('/')
        check(bool(clean), 'empty --feature filter')
        clean_features.append(clean)
    selected_hosts = parse_hosts(host_arg)
    eligible = {
        host: [s for s in plan['hosts'][host]['shards'] if feature_matches(s['feature'], clean_features)]
        for host in selected_hosts
    }
    if clean_features and not any(eligible.values()):
        raise ValueError(f'no shards match feature filter: {clean_features}')
    return eligible, clean_features


def execute(directory, dest, host, shard, config, *, flags=(), limit=None):
    # The suite puts the original executor report in its own temporary tree.
    # Retain it even if the suite rejects a partial run. Do not copy its symlinks.
    dest.mkdir()
    # Both hosts create Unix sockets below TMPDIR. Keep their paths independent
    # of the length of the receipts directory and shard name.
    with tempfile.TemporaryDirectory() as tmp, (dest / 'runner.log').open('wb') as log:
        chosen = shard_setup(host, shard)
        env = dict(os.environ, **config['env'], TMPDIR=tmp, SAMPLE='1',
                   KS_HOST=chosen['KS_HOST'], WPT_HOST=chosen['origin'],
                   WPT_LOOPBACK_SITES=chosen['WPT_LOOPBACK_SITES'],
                   WPT_NATIVE_HTTPS=chosen['WPT_NATIVE_HTTPS'],
                   WPT_NATIVE_NAMES=chosen['WPT_NATIVE_NAMES'],
                   WPT_PAC=shard.get('pac', ''),
                   WPT_TEST_TYPE=shard['type'],
                   TESTS=str(directory / shard['tests']), RESULTS=str(dest / 'results.json'),
                   SUMMARY=str(dest / 'summary.json'))
        for key in ('SAVE_DIFF', 'TSV', 'WPT_TEST_TYPES', 'WPT_MANIFEST'):
            env.pop(key, None)
        try:
            process = subprocess.run(['node', 'test/wpt-suite.mjs', '--list', *flags], cwd=ROOT, env=env,
                                     stdout=log, stderr=subprocess.STDOUT, timeout=limit)
            (dest / 'exit-code').write_text(str(process.returncode) + '\n')
        finally:
            for path in Path(tmp).glob('ks-wpt-*/*-report.json'):
                shutil.copyfile(checked_path(path), dest / path.name)


def reference_index(plan):
    refs = {c['url']: c['metadata'] for c in plan['cases'] if c['type'] == 'reftest'}
    refs.update(plan.get('referenceDependencies', {}))
    return refs


def check_pixels(url, link, metadata, target, relation):
    pixels, total, delta = (link.get(k) for k in ('diffPixels', 'totalPixels', 'worstDelta'))
    check(all(type(n) is int for n in (pixels, total, delta))
          and 0 <= pixels <= total and 0 <= delta <= 255, f'{url}: invalid comparison pixels')
    default = specific = None
    for key, bounds in metadata.get('fuzzy', []):
        if key is None:
            default = bounds
        elif key[1:] == [target, relation]:
            specific = bounds
    bounds = specific or default
    fuzzy = None
    if bounds:
        (lo, hi), (few, many) = bounds
        fuzzy = dict(minDiff=lo, maxDiff=hi, minPixels=few, maxPixels=many, target=None)
        if specific:
            fuzzy['target'] = link['to']
        check(bool(pixels) == bool(delta), f'{url}: inconsistent fuzzy pixels')
        equal = (not pixels and (not lo or not few)) or (lo <= delta <= hi and few <= pixels <= many)
    else:
        # Without a declaration the executor ignores one-level raster noise.
        check(bool(pixels) == (delta > 1), f'{url}: inconsistent comparison pixels')
        equal = not pixels
    check('fuzzy' in link and encode(link['fuzzy']) == encode(fuzzy), f'{url}: conflicting fuzzy evidence')
    check(link.get('match') is (equal == (relation == '==')), f'{url}: conflicting pixel verdict')
    check(type(link.get('refCached')) is bool and isinstance(link.get('reason'), str)
          and link['reason'], f'{url}: incomplete comparison evidence')


def check_reftest(url, result, refs, host):
    """Replay the executor's depth-first, short-circuit evaluation against the pinned graph."""
    actual, evidence = result['actual'], result.get('reftest')
    scored = actual in ('PASS', 'FAIL')
    if not scored and evidence is None:
        return
    check(isinstance(evidence, dict) and isinstance(evidence.get('comparisons'), list)
          and evidence['comparisons'], f'{url}: missing reftest link evidence')
    links = evidence['comparisons']
    for link in links:
        check(isinstance(link, dict) and link.get('rel') in ('match', 'mismatch')
              and isinstance(link.get('from'), str) and link['from']
              and isinstance(link.get('to'), str)
              and type(link.get('depth')) is int and link['depth'] >= 1,
              f'{url}: invalid reftest link record')
    if not scored:
        return
    check(all(not c.get('cycle') and not c.get('error') and 'actual' not in c for c in links),
          f'{url}: incomplete or cyclic link')
    check(all(c['depth'] <= 32 for c in links), f'{url}: reference depth overflow')
    origin = page_origin(url, protocol_of(url), host)
    remaining = iter(links)

    def visit(source, ancestors):
        if source not in refs:
            return True
        edges, metadata = refs[source]
        path = ancestors + (source,)

        def compare(edge):
            target, relation = edge
            link = next(remaining, None)
            check(link is not None, f'{url}: missing reftest link evidence at {source}')
            check(target not in path, f'{url}: cyclic link to {target}')
            # The manifest has the spaces that the page's own address has escaped.
            check(link['depth'] == len(path) and link['from'].replace('%20', ' ') == origin + source
                  and link['to'] == urljoin(origin + source, target)
                  and link['rel'] == {'==': 'match', '!=': 'mismatch'}[relation],
                  f'{url}: wrong reference link at {source}')
            check_pixels(url, link, metadata, target, relation)
            return link['match'] and visit(target, path)

        positives = [edge for edge in edges if edge[1] == '==']
        if positives and not any(map(compare, positives)):
            return False
        return all(compare(edge) for edge in edges if edge[1] == '!=')

    passed = visit(url, ())
    check(next(remaining, None) is None and evidence.get('nested') is any(c['depth'] > 1 for c in links),
          f'{url}: unexpected reftest link evidence')
    check(passed == (actual == 'PASS'), f'{url}: conflicting reftest verdict')


def page_origin(url, protocol, host):
    www = 'www.' if 'www' in name_flags(url) else ''
    return f"{'http' if protocol == 'http' else 'https'}://{www}{host}:{PORTS[protocol]}"


# What starts the workers of WPT's wrappers, as tools/serve/serve.py writes them.
WORKERS = {'dedicatedworker': ('worker', '.worker.js'), 'dedicatedworker-module': ('worker', '.worker-module.js'),
           'sharedworker': ('shared_worker', '.worker.js'), 'sharedworker-module': ('shared_worker', '.worker-module.js'),
           'serviceworker': ('service_worker', '.worker.js'), 'serviceworker-module': ('service_worker', '.worker-module.js')}


def check_transport(url, result, item, host):
    """Compare what test/wpt-transport.mjs saw with the protocol and global of the manifest."""
    seen = result.get('transport')
    scored = result['actual'] in ('PASS', 'FAIL')
    if seen is None and not scored:
        return
    check(isinstance(seen, dict) and seen.keys() == {'document', 'workers', 'sockets'}
          and all(isinstance(seen[k], list) and all(isinstance(row, list) and len(row) == 2 for row in seen[k])
                  for k in ('workers', 'sockets')), f'{url}: missing transport evidence')
    origin = page_origin(url, item['protocol'], shard_setup(host, item)['origin'])
    expected = dict(origin=origin, protocol='h2' if item['protocol'] == 'h2' else 'http/1.1')
    # Without a result there may be no page either, but never another one.
    check(seen['document'] == expected or (seen['document'] is None and not scored),
          f"{url}: wrong transport {seen['document']}")
    for place, status in seen['sockets']:
        check(status == (200 if urlsplit(place).port == PORTS['h2'] else 101), f'{url}: wrong socket transport {place}')
    if scored and item['global'] in WORKERS:
        kind, ending = WORKERS[item['global']]
        parts = urlsplit(url)
        # NAME.any.GLOBAL.html runs NAME.any.worker.js, and NAME.worker.html its own script.
        stem = re.sub(r'\.[\w-]+\.html$', '', parts.path, flags=re.ASCII)
        script = origin + stem + ending + ('?' + parts.query if parts.query else '')
        check([kind, script] in seen['workers'], f"{url}: no {item['global']} ran {script}")


def check_crashtest(url, result):
    actual = result.get('actual')
    reason = str(result.get('reason') or '')
    check(actual != 'FAIL', f'{url}: crashtest cannot report FAIL')
    if actual == 'PASS':
        if is_print_crashtest(url):
            check(reason == 'crashtest: loaded and printed without crashing',
                  f'{url}: missing print-media crashtest completion')
        else:
            check(reason in ('crashtest: loaded without crashing',
                             'crashtest: test document finished before navigation, replacement responsive'),
                  f'{url}: missing crashtest completion')
    elif actual in ('TIMEOUT', 'CRASH'):
        check(bool(reason.strip()), f'{url}: missing crashtest {actual.lower()} reason')


def plan_items(plan):
    """Each case as a shard of its own, for check_shard_result."""
    return {c['url']: {**c, 'pac': c['metadata'][-1].get('pac')} for c in plan['cases']}


def check_shard_result(url, result, item, refs, host):
    """Keep compact reports subject to the same routing checks as raw shard receipts."""
    kind = item['type']
    check(result.get('manifestType', kind) == kind, f'{url}: mismatched manifestType')
    check_transport(url, result, item, host)
    if kind == 'reftest':
        check_reftest(url, result, refs, shard_setup(host, item)['origin'])
        evidence = result.get('reftest')
        if evidence is not None:
            check(evidence.get('media') == '', f'{url}: missing or non-screen media')
    elif kind == 'crashtest':
        check(not result.get('pass') and not result.get('failed') and not result.get('counts'),
              f'{url}: unexpected harness assertions on crashtest')
        check_crashtest(url, result)
    else:
        check(not str(result.get('reason') or '').startswith('crashtest:')
              and result.get('source') != 'crashtest' and not result.get('reftest'),
              f'{url}: testharness misrouted as crashtest or reftest')
        if result['actual'] == 'PASS':
            counts = result.get('counts') or {}
            check(not result.get('failed') and (
                (not counts and type(result.get('pass')) is int and result['pass'] > 0)
                or (not result.get('pass') and isinstance(counts, dict) and set(counts) == {'PASS'}
                    and type(counts['PASS']) is int and counts['PASS'] > 0)),
                f'{url}: missing or conflicting harness assertions')


def reconcile(dest, host, shard, urls, config, build, refs):
    checked_path(dest)
    check(all(p.is_file() and not p.is_symlink() for p in dest.iterdir()),
          f'invalid receipt file in {dest}')
    rows = read(dest / 'results.json')
    summary = read(dest / 'summary.json')
    raw = read(dest / (shard['protocol'] + '-report.json'))
    code = (dest / 'exit-code').read_text().strip()
    env = config['env']
    valid_build(build, host)
    for record in (summary, raw):
        check_no_retry_row(record, shard['tests'])
    check(summary['suite'] == 'wpt' and summary['manifest']['ok'] is True and not summary['manifest']['issues']
          and summary['once'] is True and type(summary['retries']) is int and summary['retries'] == 0
          and type(summary['workers']) is int and summary['workers'] == int(env['WORKERS'])
          and type(summary['timeoutMs']) is int and summary['timeoutMs'] == int(env['TIMEOUT'])
          and summary['freshContext'] is False and not summary.get('serialWorkers')
          and summary.get('testType') == shard['type']
          and summary['wptHost'] == shard_setup(host, shard)['origin'] and summary['build'] == build
          and encode(summary.get('proxy')) == encode(reviewed_proxy(shard['pac']) if shard.get('pac') else None)
          and summary.get('http2Origins') == http2_origins(shard),
          'wrong setup, build or first attempt')
    if host == 'native':
        limits = summary['nativeLimitations']
        check(limits['loadingPolicyPreserved'] is True and type(limits['skippedHttpsCount']) is int
              and limits['skippedHttpsCount'] == 0
              and summary.get('alternateHost') == (None if shard_setup(host, shard) is not HOSTS[host] else '127.0.0.1')
              and summary.get('fixtureOrigins') == native_origins(shard),
              'wrong native routing')
    check(encode(summary['coverage']) == encode(dict(ok=True, missing=[], duplicates=[], unexpected=[]))
          and rows.keys() == set(urls) and type(summary['total']) is int and summary['total'] == len(urls)
          and raw['truncated'] is False and type(raw['requested']) is int and raw['requested'] == len(urls)
          and Counter(row['test'] for row in raw['results']) == Counter(urls), 'incomplete or duplicate coverage')
    counts = Counter()
    for row in raw['results']:
        url, actual = row['test'], row['actual']
        check(actual in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH', 'ERROR', 'NOTRUN', 'SKIP')
              and row['expected'] == 'PASS' and row['unexpected'] is (actual != 'PASS'),
              f'{url}: invalid first attempt')
        check_no_retry_row(row, url)
        check_no_retry_row(rows[url], url)
        counts[actual] += 1
        result = rows[url]
        subtests = row.get('subtests') or []
        failed = [[s['name'], s['status'], s.get('message')] for s in subtests if s['status'] != 'PASS']
        harness = row.get('harness') or {}
        reason = row.get('reason')
        if reason is None:
            reason = harness.get('message')
        check(result['actual'] == actual and result['reason'] == reason and result['failed'] == failed
              and type(result['pass']) is int and result['pass'] == len(subtests) - len(failed), f'{url}: conflicting per-test output')
        check(row.get('manifestType') == shard['type'], f'{url}: mismatched manifestType')
        if shard['type'] == 'reftest':
            if actual in ('PASS', 'FAIL'):
                check(str(reason).startswith('reftest ['), f'{url}: missing screenshot comparison')
            check(encode(result.get('reftest')) == encode(row.get('reftest')),
                  f'{url}: conflicting reftest comparison evidence')
        elif shard['type'] == 'crashtest':
            check(not subtests and not row.get('counts'), f'{url}: unexpected harness assertions on crashtest')
            check(row.get('source') == 'crashtest', f'{url}: wrong crashtest source')
        elif actual in ('PASS', 'FAIL'):
            check(not str(reason or '').startswith('crashtest:') and row.get('source') != 'crashtest',
                  f'{url}: testharness misrouted as crashtest')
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
        check((row.get('counts') or {}) == (result.get('counts') or {}), f'{url}: conflicting aggregate counts')
        check(encode(result.get('transport')) == encode(row.get('transport')), f'{url}: conflicting transport evidence')
        check_shard_result(url, result, shard, refs, host)
    expected = dict(byOutcome=dict(counts), total=len(urls), expected=counts['PASS'],
                    unexpectedFail=len(urls) - counts['PASS'], unexpectedPass=0)
    check(encode(dict(counts)) == encode(summary['actual'])
          and encode(expected) == encode({k: raw['summary'][k] for k in expected}), 'conflicting totals')
    missed = suite_missed(rows.values())
    check(code == str(int(missed)), 'unexpected suite exit')
    return rows


def suite_missed(rows):
    return any(r['actual'] != 'PASS' and r['theirs'] in ('PASS', 'UNLISTED') for r in rows)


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


def shard_receipt_meta(dest, host, shard):
    raw_name = shard['protocol'] + '-report.json'
    log_path = dest / 'runner.log'
    return {
        'shard': shard['tests'],
        'host': host,
        'feature': shard['feature'],
        'type': shard['type'],
        'global': shard['global'],
        'protocol': shard['protocol'],
        'count': shard['count'],
        'exitCode': int((dest / 'exit-code').read_text().strip()),
        'rawReport': raw_name,
        'rawReportSha256': digest((dest / raw_name).read_bytes()),
        'resultsSha256': digest((dest / 'results.json').read_bytes()),
        'summarySha256': digest((dest / 'summary.json').read_bytes()),
        'runnerLogSha256': digest(log_path.read_bytes()) if log_path.is_file() else None,
    }


def validate_shard_receipts(receipts, shards_list, index):
    check(isinstance(receipts, dict) and set(receipts) == set(shards_list), 'incomplete shard receipt provenance')
    for name, entry in receipts.items():
        host, shard = index[name]
        check(isinstance(entry, dict)
              and entry.get('shard') == name and entry.get('host') == host
              and entry.get('feature') == shard['feature'] and entry.get('type') == shard['type']
              and entry.get('global') == shard['global'] and entry.get('protocol') == shard['protocol']
              and type(entry.get('count')) is int and entry['count'] == shard['count']
              and type(entry.get('exitCode')) is int and entry['exitCode'] in (0, 1)
              and entry.get('rawReport') == shard['protocol'] + '-report.json'
              and hex_digest(entry.get('rawReportSha256'))
              and hex_digest(entry.get('resultsSha256'))
              and hex_digest(entry.get('summarySha256'))
              and hex_digest(entry.get('runnerLogSha256')),
              f'{name}: invalid shard receipt metadata')


def build_report(plan, run, results_by_host, errors=None):
    report = dict(run=run, hosts={}, errors=dict(errors or {}))
    modes = defaultdict(list)
    for case in plan['cases']:
        modes[case['type'], case['global'], case['protocol']].append(case)
    primary = [c for c in plan['cases'] if c['type'] in RUNNER]
    for host, entry in plan['hosts'].items():
        results = results_by_host.get(host, {})

        def count(cases):
            return totals(cases, results, entry['deferred'])

        report['hosts'][host] = dict(
            **count(plan['cases']), runner=count(primary),
            modes=[{'type': t, 'global': g, 'protocol': p, **count(batch)}
                   for (t, g, p), batch in sorted(modes.items())],
            results=results)
    return report


def validate_report_data(data, plan, files, index, run_attempt=1):
    plan_hash = digest(files['plan.json'])
    check(isinstance(data, dict) and set(data) == {'errors', 'hosts', 'run'}, 'invalid shard report structure')
    check(data['errors'] == {}, 'incomplete shard report: errors present')
    run = data['run']
    check(isinstance(run, dict) and set(run) == {'builds', 'planSha256', 'shards'}, 'invalid shard run metadata')
    check(run['planSha256'] == plan_hash, 'shard plan digest mismatch')
    names = run['shards']
    check(isinstance(names, list) and bool(names) and all(isinstance(n, str) for n in names)
          and len(set(names)) == len(names) and set(names) <= index.keys(),
          'empty, duplicate or unknown shard list')
    builds = check_consistent_builds([run['builds']])
    hosts_data = data['hosts']
    check(isinstance(hosts_data, dict) and set(hosts_data) == set(HOSTS), 'invalid shard hosts')
    remaining = set(names)
    refs = reference_index(plan)
    items = plan_items(plan)
    results_by_host = {}
    for host in HOSTS:
        entry = plan['hosts'][host]
        selected = set()
        for shard in entry['shards']:
            name = shard['tests']
            if name in remaining:
                remaining.remove(name)
                selected.update(json.loads(files[name]))
        record = hosts_data[host]
        check(isinstance(record, dict), f'invalid host report: {host}')
        results = record.get('results')
        check(isinstance(results, dict) and selected == results.keys()
              and selected.isdisjoint(entry['deferred']), f'shard coverage mismatch: {host}')
        check((host in builds) == bool(selected), f'unattributed shard build: {host}')
        for url, row in results.items():
            check_no_retry_row(row, url, run_attempt)
            check_shard_result(url, row, items[url], refs, host)
            check(row.get('url', url) == url and row.get('host', host) == host
                  and row.get('hostMode', host) == host, f'{url}: mismatched host or url')
            check(row.get('actual') in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH', 'ERROR', 'NOTRUN', 'SKIP')
                  and type(row.get('pass')) is int and row['pass'] >= 0
                  and isinstance(row.get('theirs'), str) and isinstance(row.get('failed'), list), f'{url}: invalid shard result row')
        results_by_host[host] = results
    check(not remaining, f'unknown shard names: {sorted(remaining)}')
    expected = build_report(plan, run, results_by_host)
    check(encode(data) == encode(expected), 'shard report totals disagree')
    return run, builds, results_by_host


def label_attempt(rows, attempt):
    # The ledger also checks these labels when report.json travels on its own.
    if attempt != 1:
        for row in rows.values():
            row['runAttempt'] = attempt


def load_verified_input(path, plan, files, index, *, allow_retry_run=False):
    path = checked_path(Path(path))
    if path.is_file():
        check(path.name in ('report.json', 'batch.json', 'checkpoint.json'), 'expected batch or checkpoint')
        path = path.parent
    check(path.is_dir() and not (path / 'setup-error').exists(), f'invalid input or setup-error: {path}')
    kinds = [k for k in ('batch', 'checkpoint') if checked_path(path / (k + '.json')).exists()]
    check(len(kinds) == 1, 'expected exactly one batch or checkpoint with gitTree and runAttempt')
    kind = kinds[0]
    meta = read(path / (kind + '.json'))
    check(isinstance(meta, dict) and type(meta.get('version')) is int and meta['version'] == 1,
          f'invalid {kind} metadata')
    attempt = meta.get('runAttempt')
    check(type(attempt) is int and attempt >= 1, f'invalid {kind} runAttempt')
    if not allow_retry_run or kind == 'checkpoint':
        check(attempt == 1, f'{kind} runAttempt must be 1 for first-attempt provenance')
    check(meta.get('once') is True and type(meta.get('retries')) is int and meta['retries'] == 0
          and not any(meta.get(k) for k in ('retried', 'rerun', 'synthetic')),
          f'{kind} retry substitution rejected')
    tree = meta.get('gitTree')
    check(hex_digest(tree, 40), f'invalid {kind} gitTree')
    report_path = checked_path(path / 'report.json')
    check(report_path.is_file() and meta.get('reportSha256') == digest(report_path.read_bytes()),
          f'{kind} reportSha256 mismatch')
    run, builds, results = validate_report_data(read(report_path), plan, files, index, attempt)
    names = run['shards']
    commit = next(iter(builds.values()))['gitCommit']
    check(meta.get('gitCommit') == commit and meta.get('builds') == builds
          and meta.get('planSha256') == run['planSha256'], f'{kind} build or plan mismatch')
    receipts = meta.get('shardReceipts')
    validate_shard_receipts(receipts, names, index)
    for name in names:
        host, shard = index[name]
        rows = (results[host][url] for url in json.loads(files[name]))
        check(receipts[name]['exitCode'] == int(suite_missed(rows)), f'{name}: unexpected suite exit')

    raw = checked_path(path / 'run.json').is_file()
    if kind == 'batch':
        check(meta.get('status') == 'ok', 'incomplete batch')
        deferred = meta.get('deferredShards')
        check(meta.get('executedShards') == names and isinstance(deferred, list)
              and meta.get('requestedShards') == names + deferred
              and set(deferred) <= index.keys() and len(set(names + deferred)) == len(names + deferred)
              and meta.get('stoppedByTimeBudget') is bool(deferred), 'inconsistent batch shard selection')
        check(raw or (allow_retry_run and attempt > 1), 'missing raw batch receipts')
    else:
        check(meta.get('shards') == names, 'checkpoint shards mismatch')
        checksum = meta.pop('checkpointSha256', None)
        check(checksum == digest(encode(meta)), 'checkpointSha256 mismatch')

    directories = {d.name for d in path.iterdir() if d.is_dir()}
    if raw:
        raw_run = read(path / 'run.json')
        raw_attempt = raw_run.pop('runAttempt', 1)
        check(type(raw_attempt) is int and raw_attempt == attempt and raw_run == run,
              'run.json disagrees with report')
        check(directories <= {Path(n).stem for n in names}, 'unexpected receipt directory')
        refs = reference_index(plan)
        for name in names:
            host, shard = index[name]
            dest = path / Path(name).stem
            check(dest.is_dir() and not dest.is_symlink(), f'missing receipt directory: {name}')
            check(not (dest / 'setup-error').exists(), f'shard has setup-error: {name}')
            rows = reconcile(dest, host, shard, json.loads(files[name]), plan['setup'], builds[host], refs)
            label_attempt(rows, attempt)
            check(encode(rows) == encode({url: results[host][url] for url in rows}),
                  'report.json disagrees with raw receipts')
            check(encode(receipts[name]) == encode(shard_receipt_meta(dest, host, shard)),
                  f'{name}: shardReceipts disagree with raw files')
        kind = 'raw'
    else:
        check(not directories, 'unexpected receipt directory without run.json')
    return dict(kind=kind, path=path, shards=names, builds=builds, results=results,
                gitCommit=commit, gitTree=tree, runAttempt=attempt, shardReceipts=receipts)


def check_tree_consistency(trees, expected_tree=None):
    check(len(set(trees)) == 1, 'mismatched gitTree across batches')
    if expected_tree is not None:
        check(trees[0] == expected_tree, 'gitTree mismatch with --git-tree')
    return trees[0]


def select_batch(plan, files, *, host_arg='both', features=(), start=None, count=None,
                 batch=None, resume_paths=()):
    index = plan_index(plan)
    eligible, clean_features = filter_shards(plan, host_arg, features)
    completed = set()
    resumed_meta = None
    if resume_paths:
        loaded = [load_verified_input(p, plan, files, index) for p in resume_paths]
        resumed_builds = check_consistent_builds([item['builds'] for item in loaded])
        resumed_tree = check_tree_consistency([item['gitTree'] for item in loaded])
        for item in loaded:
            for name in item['shards']:
                check(name not in completed, f'overlapping or duplicate shard in --resume: {name}')
                completed.add(name)
        resumed_meta = dict(
            gitCommit=next(iter(resumed_builds.values()))['gitCommit'],
            gitTree=resumed_tree,
            builds=resumed_builds,
            completedShards=len(completed),
        )
    picked_by_host = {}
    host_cursors = {}
    for host, shards_list in eligible.items():
        names = [s['tests'] for s in shards_list]
        if resume_paths:
            unrun = [n for n in names if n not in completed]
            picked = unrun[:count] if count is not None else unrun
            completed_in_eligible = len(names) - len(unrun)
            after_done = completed | set(picked)
        else:
            offset = batch * count if batch is not None else (start or 0)
            picked = names[offset:offset + count] if count is not None else names[offset:]
            completed_in_eligible = 0
            after_done = set(picked)
        picked_by_host[host] = picked
        next_idx = next((i for i, n in enumerate(names) if n not in after_done), len(names))
        host_cursors[host] = dict(
            plannedShards=len(plan['hosts'][host]['shards']),
            eligibleShards=len(names),
            completedShards=completed_in_eligible,
            selectedShards=len(picked),
            remainingAfterSlice=sum(1 for n in names if n not in after_done),
            nextStart=next_idx,
            done=all(n in after_done for n in names),
        )
    # Interleave hosts round-robin so bounded --host both runs advance both hosts fairly.
    ordered = []
    max_len = max((len(v) for v in picked_by_host.values()), default=0)
    host_order = sorted(eligible, key=lambda h: host_cursors[h]['completedShards'])
    for i in range(max_len):
        for host in host_order:
            if i < len(picked_by_host[host]):
                ordered.append(picked_by_host[host][i])
    if not resume_paths and not ordered:
        raise ValueError('shard slice is empty or --start out of range')
    done = bool(resume_paths) and not ordered
    return dict(
        version=1,
        planSha256=digest(files['plan.json']),
        filter=dict(host=host_arg or 'both', features=clean_features),
        resumed=resumed_meta,
        selected=ordered,
        done=done,
        hosts=host_cursors,
    )


def compute_progress(plan, files, report, *, git_tree=None, run_attempt=1):
    # A workflow rerun is evidence for the ledger's retries only.
    if run_attempt != 1:
        run = dict(report['run'], shards=[])
        report = build_report(plan, run, {})
    completed = set(report['run']['shards'])
    cases_by_area = defaultdict(list)
    cases_by_feature = defaultdict(list)
    for case in plan['cases']:
        cases_by_area[area_for(case['url'])].append(case)
        cases_by_feature[case['feature']].append(case)

    host_summary = {}
    area_shards = {h: defaultdict(list) for h in HOSTS}
    feature_shards = {h: defaultdict(list) for h in HOSTS}
    for host, entry in plan['hosts'].items():
        results = report['hosts'][host]['results']
        shards_list = entry['shards']
        done_count = 0
        next_start = len(shards_list)
        found_gap = False
        for idx, shard in enumerate(shards_list):
            name = shard['tests']
            is_done = name in completed
            if is_done:
                done_count += 1
            elif not found_gap:
                next_start = idx
                found_gap = True
            urls = json.loads(files[name])
            area = area_for(urls[0])
            area_shards[host][area].append((name, is_done))
            feature_shards[host][shard['feature']].append((name, is_done))
        host_summary[host] = dict(
            plannedShards=len(shards_list),
            completedShards=done_count,
            unrunShards=len(shards_list) - done_count,
            nextStart=next_start,
            done=done_count == len(shards_list),
            **totals(plan['cases'], results, entry['deferred']),
            runner=report['hosts'][host]['runner'],
        )

    def summarize_groups(groups_cases, groups_shards):
        out = {}
        for key in sorted(groups_cases):
            batch_cases = groups_cases[key]
            hosts_entry = {}
            for host, entry in plan['hosts'].items():
                shards_info = groups_shards[host].get(key, [])
                done_n = sum(1 for _, ok in shards_info if ok)
                hosts_entry[host] = dict(
                    plannedUrls=sum(c['url'] not in entry['deferred'] for c in batch_cases),
                    plannedShards=len(shards_info),
                    completedShards=done_n,
                    unrunShards=len(shards_info) - done_n,
                    **totals(batch_cases, report['hosts'][host]['results'], entry['deferred']),
                )
            out[key] = dict(denominator=len(batch_cases), hosts=hosts_entry)
        return out

    commit = next(iter(report['run']['builds'].values()))['gitCommit'] if report['run']['builds'] else None
    return dict(
        version=1,
        wpt=plan['setup']['wpt'],
        manifestSha256=plan['baseline']['manifestSha256'],
        planSha256=report['run']['planSha256'],
        gitCommit=commit,
        gitTree=git_tree,
        runAttempt=run_attempt,
        builds=report['run']['builds'],
        hosts=host_summary,
        areas=summarize_groups(cases_by_area, area_shards),
        features=summarize_groups(cases_by_feature, feature_shards),
    )


def render_progress_markdown(progress, ledger_summary=None):
    lines = ['## Scheduled WPT Shards Coverage Progress', '']
    if progress.get('runAttempt', 1) != 1:
        lines.extend([
            f'> **Note:** `runAttempt={progress["runAttempt"]}` (workflow rerun). Results are recorded under retries and do not establish first-attempt `(1, 1)` credit.',
            '',
        ])
    lines.extend([
        '| Field | Value |',
        '|---|---|',
        f'| WPT pin | `{progress["wpt"]}` |',
        f'| Manifest SHA-256 | `{progress["manifestSha256"]}` |',
        f'| Plan SHA-256 | `{progress["planSha256"]}` |',
        f'| Surf commit | `{progress.get("gitCommit") or "—"}` |',
        f'| Git tree | `{progress.get("gitTree") or "—"}` |',
        f'| Run attempt | `{progress.get("runAttempt", 1)}` |',
    ])
    for host in HOSTS:
        build = progress['builds'].get(host)
        if build:
            lines.append(f'| {host} engine SHA-256 | `{build["ksEngineSha256"]}` |')
            lines.append(f'| {host} host SHA-256 | `{build["hostSha256"]}` |')
    lines.extend([
        '',
        '### Host shard progress',
        '',
        '| Host | Completed / Planned shards | Next cursor | Tested / Primary URLs | PASS | FAIL | TIMEOUT | CRASH | ERROR | Unrun (all) |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ])
    for host in HOSTS:
        h = progress['hosts'][host]
        fa = h['firstAttempt']
        r = h['runner']
        lines.append(
            f'| {host} | {h["completedShards"]}/{h["plannedShards"]} | {h["nextStart"]} '
            f'| {r["tested"]}/{r["denominator"]} | {fa.get("PASS", 0)} | {fa.get("FAIL", 0)} '
            f'| {fa.get("TIMEOUT", 0)} | {fa.get("CRASH", 0)} | {fa.get("ERROR", 0)} | {h["unrun"]} |'
        )
    svg = progress['areas'].get('svg')
    if svg:
        lines.extend([
            '',
            '### `/svg/` screen shard progress',
            '',
            '| Host | Completed / Planned shards | Tested / Planned URLs | PASS | FAIL | TIMEOUT | CRASH | Outside plan |',
            '|---|---:|---:|---:|---:|---:|---:|---:|',
        ])
        for host in HOSTS:
            s = svg['hosts'][host]
            fa = s['firstAttempt']
            lines.append(
                f'| {host} | {s["completedShards"]}/{s["plannedShards"]} '
                f'| {s["tested"]}/{s["plannedUrls"]} | {fa.get("PASS", 0)} | {fa.get("FAIL", 0)} '
                f'| {fa.get("TIMEOUT", 0)} | {fa.get("CRASH", 0)} | {s["unsupported"]} |'
            )
    active_features = [
        (name, info) for name, info in progress['features'].items()
        if any(info['hosts'][h]['completedShards'] > 0 for h in HOSTS)
    ]
    if active_features:
        lines.extend([
            '',
            '### Exercised features',
            '',
            '| Feature | Denominator | Node shards | Node tested (PASS/FAIL/TO) | Native shards | Native tested (PASS/FAIL/TO) |',
            '|---|---:|---:|---|---:|---|',
        ])
        for name, info in active_features:
            nh, vh = info['hosts']['node'], info['hosts']['native']
            nfa, vfa = nh['firstAttempt'], vh['firstAttempt']
            lines.append(
                f'| `{name}` | {info["denominator"]} '
                f'| {nh["completedShards"]}/{nh["plannedShards"]} '
                f'| {nh["tested"]} ({nfa.get("PASS", 0)}/{nfa.get("FAIL", 0)}/{nfa.get("TIMEOUT", 0)}) '
                f'| {vh["completedShards"]}/{vh["plannedShards"]} '
                f'| {vh["tested"]} ({vfa.get("PASS", 0)}/{vfa.get("FAIL", 0)}/{vfa.get("TIMEOUT", 0)}) |'
            )
    if ledger_summary is not None:
        lines.extend([
            '',
            '### Unified current-tree ledger (all nine manifest types)',
            '',
            '| Type | Pinned | Node pass | Node fail | Node timeout | Node unrun | Native pass | Native fail | Native timeout | Native unrun |',
            '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
        ])
        for kind, entry in sorted(ledger_summary.get('types', {}).items()):
            nf = entry['hosts']['node']['first']
            vf = entry['hosts']['native']['first']
            lines.append(
                f'| `{kind}` | {entry["denominator"]} '
                f'| {nf.get("pass", 0)} | {nf.get("fail", 0)} | {nf.get("timeout", 0)} | {nf.get("unrun", 0)} '
                f'| {vf.get("pass", 0)} | {vf.get("fail", 0)} | {vf.get("timeout", 0)} | {vf.get("unrun", 0)} |'
            )
        tot = ledger_summary['totals']
        nf, vf = tot['hosts']['node']['first'], tot['hosts']['native']['first']
        lines.append(
            f'| **Total** | **{tot["denominator"]}** '
            f'| **{nf.get("pass", 0)}** | **{nf.get("fail", 0)}** | **{nf.get("timeout", 0)}** | **{nf.get("unrun", 0)}** '
            f'| **{vf.get("pass", 0)}** | **{vf.get("fail", 0)}** | **{vf.get("timeout", 0)}** | **{vf.get("unrun", 0)}** |'
        )
    lines.append('')
    return '\n'.join(lines)


def merge_inputs(input_paths, plan, files, out_dir, *, expected_tree=None, copy_raw=True):
    index = plan_index(plan)
    check(bool(input_paths), 'merge requires at least one input')
    loaded = [load_verified_input(p, plan, files, index) for p in input_paths]
    merged_builds = check_consistent_builds([item['builds'] for item in loaded])
    git_tree = check_tree_consistency([item['gitTree'] for item in loaded], expected_tree=expected_tree)
    seen_shards = set()
    merged_results = {h: {} for h in HOSTS}
    merged_receipts = {}
    raw_sources = {}
    for item in loaded:
        for name in item['shards']:
            check(name not in seen_shards, f'overlapping or duplicate shard: {name}')
            seen_shards.add(name)
            if item['kind'] == 'raw':
                raw_sources[name] = item['path'] / Path(name).stem
        for host in HOSTS:
            for url, row in item['results'][host].items():
                check(url not in merged_results[host], f'overlapping URL for {host}: {url}')
                merged_results[host][url] = row
        merged_receipts.update(item['shardReceipts'])
    canonical_shards = [name for name in index if name in seen_shards]
    check(bool(canonical_shards), 'merged shard list is empty')
    active_builds = {h: b for h, b in merged_builds.items() if merged_results[h]}
    plan_hash = digest(files['plan.json'])
    merged_run = dict(planSha256=plan_hash, shards=canonical_shards, builds=active_builds)
    report = build_report(plan, merged_run, merged_results)
    validate_report_data(report, plan, files, index)
    report_bytes = encode(report)
    progress = compute_progress(plan, files, report, git_tree=git_tree, run_attempt=1)
    commit = next(iter(active_builds.values()))['gitCommit']
    checkpoint = dict(
        version=1,
        planSha256=plan_hash,
        gitCommit=commit,
        gitTree=git_tree,
        runAttempt=1,
        once=True,
        retries=0,
        builds=active_builds,
        reportSha256=digest(report_bytes),
        shards=canonical_shards,
        shardReceipts=merged_receipts,
        hosts={
            h: {k: progress['hosts'][h][k]
                for k in ('plannedShards', 'completedShards', 'unrunShards', 'nextStart', 'done')}
            for h in HOSTS
        },
    )
    checkpoint['checkpointSha256'] = digest(encode(checkpoint))
    out_dir.mkdir(parents=True, exist_ok=False)
    (out_dir / 'report.json').write_bytes(report_bytes)
    (out_dir / 'progress.json').write_bytes(encode(progress))
    (out_dir / 'checkpoint.json').write_bytes(encode(checkpoint))
    if copy_raw and all(item['kind'] == 'raw' for item in loaded):
        (out_dir / 'run.json').write_bytes(encode(merged_run))
        for name in canonical_shards:
            shutil.copytree(raw_sources[name], out_dir / Path(name).stem, symlinks=False)
    return report, checkpoint, progress


def start_run(args, root, index, plan_hash, config, plan=None, files=None):
    selection_info = None
    if args.shards:
        names = list(args.shards)
    elif args.all_shards:
        names = list(index)
    else:
        selection_info = select_batch(
            plan, files, host_arg=args.host or 'both', features=args.feature,
            start=args.start, count=args.count, batch=args.batch, resume_paths=args.resume)
        names = selection_info['selected']
    check(len(names) == len(set(names)) and set(names) <= index.keys(), 'duplicate or unknown shard')
    if root.exists():
        raise FileExistsError(f'File exists: {root}')
    requested_hosts = {index[n][0] for n in names} if names else set(parse_hosts(args.host or 'both'))
    if selection_info and selection_info['resumed']:
        resumed = selection_info['resumed']
        commit, tree, cur_builds = current_builds(set(HOSTS))
        check(commit == resumed['gitCommit'], 'cannot resume across mixed git commits')
        check(tree == resumed['gitTree'], 'cannot resume across mixed git trees')
        check(resumed['builds'].keys() <= cur_builds.keys(), 'missing engine or host for resumed build')
        check_consistent_builds([resumed['builds'], cur_builds])
        if selection_info['done']:
            root.mkdir()
            batch_meta = dict(
                version=1,
                status='complete',
                planSha256=plan_hash,
                gitCommit=commit,
                gitTree=tree,
                runAttempt=args.run_attempt,
                once=True,
                retries=0,
                builds=resumed['builds'],
                filter=selection_info['filter'],
                requestedShards=[],
                executedShards=[],
                deferredShards=[],
                stoppedByTimeBudget=False,
                timeBudgetSeconds=args.time_budget,
                elapsedSeconds=0.0,
                done=True,
                hosts=selection_info['hosts'],
                shardReceipts={},
            )
            (root / 'batch.json').write_bytes(encode(batch_meta))
            print('all eligible shards already completed', flush=True)
            return batch_meta
        all_builds = {h: b for h, b in cur_builds.items() if h in requested_hosts}
    else:
        commit, tree, all_builds = current_builds(requested_hosts)
    root.mkdir()
    run = dict(planSha256=plan_hash, shards=list(names), builds=dict(all_builds))
    if args.run_attempt != 1:
        run['runAttempt'] = args.run_attempt
    (root / 'run.json').write_bytes(encode(run))
    batch_context = dict(
        gitCommit=commit,
        gitTree=tree,
        runAttempt=args.run_attempt,
        filter=selection_info['filter'] if selection_info else dict(host='explicit', features=[]),
        requestedShards=list(names),
        executedShards=list(names),
        deferredShards=[],
        stoppedByTimeBudget=False,
        timeBudgetSeconds=args.time_budget,
        startedAt=time.monotonic(),
    )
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
            return batch_context
    executed = []
    for name in names:
        if args.time_budget is not None and executed and (time.monotonic() - batch_context['startedAt']) >= args.time_budget:
            batch_context['stoppedByTimeBudget'] = True
            break
        executed.append(name)
        if args.time_budget is not None:
            active_hosts = {index[n][0] for n in executed}
            run['shards'] = list(executed)
            run['builds'] = {h: b for h, b in all_builds.items() if h in active_hosts}
            (root / 'run.json').write_bytes(encode(run))
        host, shard = index[name]
        print('running', name, shard['feature'], shard['type'], flush=True)
        dest = root / Path(name).stem
        try:
            check(host in all_builds, 'missing engine or host')
            execute(args.directory.resolve(), dest, host, shard, config)
        except (OSError, ValueError) as error:
            dest.mkdir(exist_ok=True)
            (dest / 'setup-error').write_text(str(error))
    batch_context['executedShards'] = executed
    batch_context['deferredShards'] = names[len(executed):]
    return batch_context


def measure(args, plan, files):
    root = checked_path(args.receipts).resolve()
    checked_path(root / 'report.json')
    index = plan_index(plan)
    plan_hash = digest(files['plan.json'])
    batch_context = None
    if args.action == 'run':
        batch_context = start_run(args, root, index, plan_hash, plan['setup'], plan=plan, files=files)
        if batch_context.get('status') == 'complete':
            return
    run = read(root / 'run.json')
    attempt = run.pop('runAttempt', 1)
    check(type(attempt) is int and attempt > 0, 'invalid runAttempt')
    builds = run['builds'].values()
    check(len({(b['gitCommit'], b['ksEngineSha256']) for b in builds}) <= 1, 'mixed host builds')
    names = run['shards']
    check(run['planSha256'] == plan_hash and len(names) == len(set(names)) and set(names) <= index.keys(),
          'wrong plan, duplicate or unknown shard')
    check({d.name for d in root.iterdir() if d.is_dir()} <= {Path(n).stem for n in names}, 'unexpected receipt')
    errors = {}
    results_by_host = {h: {} for h in HOSTS}
    shard_receipts = {}
    if (root / 'setup-error').exists():
        errors['setup'] = (root / 'setup-error').read_text()
    refs = reference_index(plan)
    for host in HOSTS:
        for name in names:
            if 'setup' in errors:
                break
            owner, shard = index[name]
            if owner != host:
                continue
            try:
                dest = root / Path(name).stem
                if (dest / 'setup-error').exists():
                    raise ValueError((dest / 'setup-error').read_text())
                rows = reconcile(dest, host, shard, json.loads(files[name]), plan['setup'], run['builds'][host], refs)
                label_attempt(rows, attempt)
                shard_receipts[name] = shard_receipt_meta(dest, host, shard)
                results_by_host[host].update(rows)
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
                errors[name] = str(error)
    report = build_report(plan, run, results_by_host, errors=errors)
    for host in HOSTS:
        entry = plan['hosts'][host]
        print(host, json.dumps(totals(plan['cases'], results_by_host[host], entry['deferred'])))
    report_bytes = encode(report)
    (root / 'report.json').write_bytes(report_bytes)
    if batch_context is not None:
        elapsed = round(time.monotonic() - batch_context['startedAt'], 3)
        batch_meta = dict(
            version=1,
            status='error' if report['errors'] else 'ok',
            planSha256=plan_hash,
            gitCommit=batch_context['gitCommit'],
            gitTree=batch_context['gitTree'],
            runAttempt=batch_context['runAttempt'],
            once=True,
            retries=0,
            builds=run['builds'],
            reportSha256=digest(report_bytes),
            filter=batch_context['filter'],
            requestedShards=batch_context['requestedShards'],
            executedShards=batch_context['executedShards'],
            deferredShards=batch_context['deferredShards'],
            stoppedByTimeBudget=batch_context['stoppedByTimeBudget'],
            timeBudgetSeconds=batch_context['timeBudgetSeconds'],
            elapsedSeconds=elapsed,
            shardReceipts=shard_receipts,
        )
        (root / 'batch.json').write_bytes(encode(batch_meta))
    if report['errors']:
        name, reason = next(iter(report['errors'].items()))
        raise ValueError(f'incomplete execution: {name}: {reason} (see report.json and runner.log)')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['plan', 'verify', 'run', 'report', 'slice', 'merge', 'progress'])
    parser.add_argument('inventory', type=Path, help='pinned WPT v9 MANIFEST.json')
    parser.add_argument('selection', help='all, runner or a JSON array file of exact URLs')
    parser.add_argument('directory', type=Path)
    parser.add_argument('--size', type=int, default=25)
    parser.add_argument('--receipts', type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--shards', nargs='+', help='exact TESTS filenames from plan.json')
    group.add_argument('--all-shards', action='store_true')
    parser.add_argument('--host', choices=['node', 'native', 'both'], default=None,
                        help='host selection for bounded slicing or run')
    parser.add_argument('--feature', action='append', default=[],
                        help='feature prefix filter (e.g. svg, svg/shapes, css/css-grid)')
    parser.add_argument('--start', type=int, default=None, help='0-indexed starting shard offset per host')
    parser.add_argument('--count', type=int, default=None, help='maximum number of shards per host in this batch')
    parser.add_argument('--batch', type=int, default=None, help='0-indexed batch number (requires --count)')
    parser.add_argument('--resume', type=Path, action='append', default=[],
                        help='verified batch or checkpoint directory to resume after')
    parser.add_argument('--time-budget', type=float, default=None,
                        help='soft wall-clock budget in seconds for bounded run')
    parser.add_argument('--run-attempt', type=int, default=1,
                        help='workflow attempt number (only 1 establishes first-attempt merge provenance)')
    parser.add_argument('--inputs', type=Path, nargs='+', action='extend', default=[],
                        help='verified batch or checkpoint directories to merge')
    parser.add_argument('--out', type=Path, default=None,
                        help='output directory for merge, or JSON output path for slice/progress')
    parser.add_argument('--git-tree', default=None, help='expected 40-hex Git tree SHA for merge')
    parser.add_argument('--no-copy-raw', action='store_true',
                        help='skip copying raw shard directories when merging raw batches')
    parser.add_argument('--markdown', type=Path, default=None,
                        help='write Markdown progress summary (for progress action)')
    parser.add_argument('--ledger-summary', type=Path, default=None,
                        help='optional wpt-ledger.py summary.json to include in progress Markdown')
    args = parser.parse_args()

    if args.size < 1:
        parser.error('size must be positive')
    if args.action == 'run' and 'GITHUB_RUN_ATTEMPT' in os.environ:
        if str(args.run_attempt) != os.environ['GITHUB_RUN_ATTEMPT']:
            parser.error('--run-attempt must match GITHUB_RUN_ATTEMPT')
    if args.run_attempt < 1:
        parser.error('--run-attempt must be positive')
    if args.start is not None and args.start < 0:
        parser.error('--start must be non-negative')
    if args.count is not None and args.count < 1:
        parser.error('--count must be positive')
    if args.batch is not None and args.batch < 0:
        parser.error('--batch must be non-negative')
    if args.batch is not None and args.count is None:
        parser.error('--batch requires --count')
    if args.batch is not None and args.start is not None:
        parser.error('--batch cannot be combined with --start')
    if args.resume and (args.start is not None or args.batch is not None):
        parser.error('--resume cannot be combined with --start or --batch')
    if args.time_budget is not None and (not math.isfinite(args.time_budget) or args.time_budget <= 0):
        parser.error('--time-budget must be positive')

    has_slice = bool(args.host is not None or args.feature or args.start is not None
                     or args.count is not None or args.batch is not None or args.resume)
    if (args.action in ('run', 'report', 'progress')) != bool(args.receipts):
        parser.error('run, report and progress require --receipts')
    if args.action == 'run':
        if bool(args.shards or args.all_shards) == has_slice:
            parser.error('run requires --shards, --all-shards, or bounded slice flags')
        if args.resume and args.run_attempt != 1:
            parser.error('cannot resume a first-attempt checkpoint with --run-attempt > 1')
        if args.inputs or args.out or args.git_tree or args.no_copy_raw or args.markdown or args.ledger_summary:
            parser.error('unexpected merge or progress option for run')
    elif args.action == 'slice':
        if args.shards or args.all_shards or args.inputs or args.time_budget is not None or args.git_tree or args.no_copy_raw or args.markdown or args.ledger_summary or args.run_attempt != 1:
            parser.error('invalid option for slice')
    elif args.action == 'merge':
        if not args.out or not args.inputs:
            parser.error('merge requires --out and --inputs')
        if args.shards or args.all_shards or has_slice or args.time_budget is not None or args.markdown or args.ledger_summary or args.run_attempt != 1:
            parser.error('invalid option for merge')
    elif args.action == 'progress':
        if args.shards or args.all_shards or has_slice or args.inputs or args.time_budget is not None or args.git_tree or args.no_copy_raw or args.run_attempt != 1:
            parser.error('invalid option for progress')
    else:
        if args.shards or args.all_shards or has_slice or args.inputs or args.out or args.time_budget is not None or args.git_tree or args.no_copy_raw or args.markdown or args.ledger_summary or args.run_attempt != 1:
            parser.error(f'invalid option for {args.action}')

    try:
        plan, files = generate(args.inventory, args.selection, args.size)
        if args.action == 'plan':
            args.directory.mkdir()
            for name, data in files.items():
                (args.directory / name).write_bytes(data)
        audit(args.directory, plan, files)
        if args.action in ('run', 'report'):
            measure(args, plan, files)
            return
        if args.action == 'slice':
            info = select_batch(plan, files, host_arg=args.host or 'both', features=args.feature,
                                start=args.start, count=args.count, batch=args.batch, resume_paths=args.resume)
            payload = encode(info)
            if args.out:
                args.out.write_bytes(payload)
            print(payload.decode(), end='')
            return
        if args.action == 'merge':
            report, checkpoint, progress = merge_inputs(
                args.inputs, plan, files, args.out, expected_tree=args.git_tree,
                copy_raw=not args.no_copy_raw)
            print('merged shards', len(report['run']['shards']), 'report sha256', checkpoint['reportSha256'])
            for host in HOSTS:
                h = progress['hosts'][host]
                print(host, f'{h["completedShards"]}/{h["plannedShards"]} shards',
                      f'tested={h["tested"]}', f'nextStart={h["nextStart"]}')
            return
        if args.action == 'progress':
            index = plan_index(plan)
            loaded = load_verified_input(args.receipts, plan, files, index, allow_retry_run=True)
            run = dict(planSha256=digest(files['plan.json']), shards=loaded['shards'], builds=loaded['builds'])
            report = build_report(plan, run, loaded['results'])
            progress = compute_progress(plan, files, report, git_tree=loaded['gitTree'],
                                        run_attempt=loaded['runAttempt'])
            payload = encode(progress)
            if args.out:
                args.out.write_bytes(payload)
            ledger_summary = read(args.ledger_summary) if args.ledger_summary else None
            md = render_progress_markdown(progress, ledger_summary=ledger_summary)
            if args.markdown:
                args.markdown.write_text(md)
            print(payload.decode(), end='')
            return
    except (ValueError, TypeError, KeyError, AttributeError, OSError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    print('plan sha256', digest(files['plan.json']))
    print('historical inventory', plan['baseline'])
    for host, entry in plan['hosts'].items():
        print(host, 'selected', entry['denominator'], 'planned', sum(s['count'] for s in entry['shards']),
              'deferred', len(entry['deferred']), 'shards', len(entry['shards']),
              'unrun', entry['outcomes']['unrun'])


if __name__ == '__main__':
    main()
