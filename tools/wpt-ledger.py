"""Publish a complete pinned WPT inventory, optionally joined to one Surf run."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import runpy
from urllib.parse import parse_qs, urlparse
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
# Use the planner's v9 traversal, global names and independent fingerprints.
shards = runpy.run_path(str(ROOT / 'tools/wpt-shards.py'))
HOSTS = tuple(shards['HOSTS'])
STATUSES = {'pass', 'fail', 'timeout', 'harness_error', 'setup_error',
            'skipped', 'unsupported', 'incomplete'}
SURF = {s.upper(): s for s in STATUSES}
SURF.update(ERROR='harness_error', SKIP='skipped', NOTRUN='incomplete')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique(pairs):
    obj = {}
    for key, value in pairs:
        require(key not in obj, f'duplicate JSON key: {key}')
        obj[key] = value
    return obj


def invalid_number(value):
    raise ValueError(f'invalid JSON number: {value}')


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid_number)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()


def protocol(url):
    # WPT v9 URLManifestItem flags and wptrunner.server_protocol. Parse
    # only for this label. The original URL remains the join key.
    parsed = urlparse(url)
    flags = set(parsed.path.rsplit('/', 1)[-1].split('.')[1:-1])
    flags.update(parse_qs(parsed.query).get('wpt_flags', []))
    if 'websocket-h3' in flags:
        return 'websocket-h3-https'
    if 'h2' in flags:
        return 'h2'
    if flags & {'https', 'serviceworker', 'serviceworker-module'}:
        return 'https'
    return 'http'


def inventory(path):
    baseline = parse((ROOT / 'tools/wpt-shards-baseline.json').read_bytes())
    pin = parse((ROOT / 'test/scorecard-manifest.json').read_bytes())['revisions']['wpt']
    raw = path.read_bytes()
    require(pin == baseline['wpt'], 'WPT pin mismatch')
    require(sha256(raw).hexdigest() == baseline['manifestSha256'], 'manifest digest mismatch')
    data = parse(raw)
    require(data['version'] == 9 and data['url_base'] == '/', 'expected root-relative WPT v9')
    cases, counts, features, runner = {}, {}, Counter(), set()
    for kind, tree in data['items'].items():
        sources = entries = 0
        for source, variants in shards['leaves'](tree):
            sources += 1
            if kind == 'support':
                continue
            for variant in variants:
                url = source
                if variant and variant[0]:
                    url = '/' + variant[0]
                require(url not in cases, f'ambiguous inventory URL: {url}')
                # Match the reviewed area histogram, including CSS subdirectories.
                feature = url.split('/')[1]
                if feature == 'css':
                    feature = '/'.join(url.split('/')[1:3])
                features[feature] += 1
                entries += 1
                if kind in shards['RUNNER']:
                    runner.add(url)
                cases[url] = {'url': url, 'type': kind, 'feature': feature, 'source': source,
                              'protocol': protocol(url), 'global': shards['global_for'](source, url)}
        counts[kind] = (sources, entries, entries)
    shards['check_totals'](baseline, counts, features, runner)
    return baseline, cases


def positive(value):
    return type(value) is int and value > 0


def revision(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{40}', value)


class Evidence:
    """One tree and workflow run per export. Keep workflow and URL attempts distinct."""

    def __init__(self, pin):
        self.pin = pin
        self.snapshot = None
        self.reports = defaultdict(lambda: defaultdict(set))

    def identify(self, data):
        require(data['pin'] == self.pin, 'receipt WPT pin mismatch')
        require(revision(data['tree']) and isinstance(data['run'], str) and data['run'].strip(),
                'expected Git tree and nonempty run ID')
        identity = {k: data[k] for k in ('tree', 'run')}
        if self.snapshot is None:
            self.snapshot = identity
        require(identity == self.snapshot, 'mixed trees or runs: write separate ledgers')

    def add(self, url, host, runAttempt, attempt, status):
        require(isinstance(url, str) and url.startswith('/') and not url.startswith('//'),
                'expected a root-relative WPT URL')
        require(host in HOSTS and status in STATUSES, 'invalid receipt host or status')
        require(positive(runAttempt) and (attempt is None or positive(attempt)), 'invalid attempt')
        self.reports[url, host][runAttempt, attempt].add(status)

    def normalized(self, data):
        require(set(data) == {'version', 'tree', 'run', 'pin', 'rows'} and
                type(data['version']) is int and data['version'] == 1 and isinstance(data['rows'], list), 'bad receipt envelope')
        self.identify(data)
        for row in data['rows']:
            require(isinstance(row, dict) and set(row) == {'url', 'host', 'runAttempt', 'attempt', 'status'},
                    'invalid normalized receipt')
            self.add(**row)

    def pair(self, results, summary, snapshot):
        self.identify(snapshot)
        require(isinstance(results, dict), 'expected a URL map')
        build = summary['build']
        host = build['hostMode']
        require(summary['suite'] == 'wpt' and host in HOSTS, 'expected Surf WPT summary')
        require(revision(snapshot['commit']) and build['gitCommit'] == snapshot['commit'],
                'tested commit mismatch')
        require(positive(snapshot['runAttempt']), 'invalid workflow attempt')
        for obj in (build, summary, *results.values()):
            require(isinstance(obj, dict), 'invalid report metadata')
            for key in snapshot:
                if key in obj:
                    require(obj[key] == snapshot[key], f'report {key} mismatch')
            require(obj.get('host', host) == host, 'report host mismatch')
        require(summary['manifest'].get('wpt', self.pin) == self.pin, 'summary pin mismatch')
        require(summary['manifest']['ok'] is True and not summary['manifest']['issues'],
                'unverified suite manifest')
        coverage = summary['coverage']
        missing = coverage['missing']
        require(isinstance(missing, list) and len(set(missing)) == len(missing)
                and coverage['duplicates'] == [] and coverage['unexpected'] == []
                and coverage['ok'] is (not missing) and not set(missing).intersection(results),
                'ambiguous summary coverage')
        require(type(summary['total']) is int
                and len(results) == summary['total'] and
                Counter(r['actual'] for r in results.values()) == summary['actual'],
                'summary totals disagree with results')
        retries = summary['retries']
        require(type(retries) is int and 0 <= retries <= len(results)
                and type(summary['once']) is bool, 'invalid retry metadata')
        # Surf's compact results only carry final outcomes. The aggregate
        # retry count cannot identify individual retried URLs.
        attempt = None
        if summary['once'] and not retries:
            attempt = 1
        for url, result in results.items():
            require(result.get('url', url) == url, 'report URL mismatch')
            status = result['actual']
            require(status in SURF, f'unknown Surf status: {status}')
            require(not result.get('retried') and result.get('attempts', 1) == 1
                    and result.get('attempt', 1) == 1, 'use normalized rows for explicit retries')
            self.add(url, host, snapshot['runAttempt'], attempt, SURF[status])
        for url in missing:
            self.add(url, host, snapshot['runAttempt'], 1, 'incomplete')

    def archive(self, path, digest, snapshot):
        raw = path.read_bytes()
        require(sha256(raw).hexdigest() == digest, 'archive digest mismatch')
        matched = 0
        with ZipFile(BytesIO(raw)) as archive:
            names = archive.namelist()
            require(len(names) == len(set(names)), 'duplicate archive entry')
            for name in sorted(names):
                if Path(name).name == 'summary.json':
                    result = name.removesuffix('summary.json') + 'results.json'
                elif name.endswith('-summary.json'):
                    result = name.removesuffix('-summary.json') + '.json'
                else:
                    continue
                summary = parse(archive.read(name))
                if summary.get('suite') != 'wpt' or 'chromium' in summary['build']:
                    continue
                require(result in names, f'missing archive report: {result}')
                label = Path(result).stem.split('-')[-1]
                if label in HOSTS:
                    require(label == summary['build']['hostMode'], 'archive host mismatch')
                self.pair(parse(archive.read(result)), summary, snapshot)
                matched += 1
        require(matched, 'no Surf WPT reports in archive')


def ordered(reports):
    return sorted(reports.items(), key=lambda p: (p[0][0], p[0][1] or 0))


def outcome(statuses):
    if len(statuses) > 1:
        return 'conflicting'
    return next(iter(statuses))


def export(directory, baseline, cases, evidence):
    def group():
        hosts = {h: dict(first=Counter(), retries=Counter(), unattributed=Counter()) for h in HOSTS}
        return dict(denominator=0, hosts=hosts)

    totals, types, features = group(), defaultdict(group), defaultdict(group)
    summary = dict(version=1, pin=evidence.pin, manifestSha256=baseline['manifestSha256'],
                   snapshot=evidence.snapshot, totals=totals, types=types, features=features, unmatched=[])
    directory.mkdir()
    with (directory / 'coverage.jsonl').open('wb') as stream:
        for url, case in sorted(cases.items()):
            groups = (totals, types[case['type']], features[case['feature']])
            for counts in groups:
                counts['denominator'] += 1
            hosts = {}
            for host in HOSTS:
                reports = evidence.reports.get((url, host), {})
                first = 'unrun'
                if reports:
                    first = 'incomplete'
                attempts = []
                for (run, attempt), states in ordered(reports):
                    status = outcome(states)
                    attempts.append(dict(runAttempt=run, attempt=attempt, status=status, observed=sorted(states)))
                    if (run, attempt) == (1, 1):
                        first = status
                        continue
                    bucket = 'retries'
                    if attempt is None:
                        bucket = 'unattributed'
                    for counts in groups:
                        counts['hosts'][host][bucket][status] += 1
                for counts in groups:
                    counts['hosts'][host]['first'][first] += 1
                hosts[host] = dict(first=first, attempts=attempts)
            stream.write(encode(dict(case, hosts=hosts)) + b'\n')
    if evidence.snapshot:
        rows = []
        for (url, host), reports in sorted(evidence.reports.items()):
            for (run, attempt), states in ordered(reports):
                for status in sorted(states):
                    row = dict(url=url, host=host, runAttempt=run, attempt=attempt, status=status)
                    rows.append(row)
                    if url not in cases:
                        summary['unmatched'].append(row)
        # Keep each normalized receipt on one line for review and diffs.
        header = encode(dict(evidence.snapshot, version=1, pin=evidence.pin))
        with (directory / 'receipts.json').open('wb') as stream:
            stream.write(header[:-1] + b',"rows":[\n')
            stream.write(b',\n'.join(map(encode, rows)))
            stream.write(b'\n]}\n')
    (directory / 'summary.json').write_bytes(shards['encode'](summary))
    return totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('directory', type=Path, help='new output directory')
    parser.add_argument('--receipts', type=Path, action='append', default=[])
    parser.add_argument('--snapshot', type=Path, help='verified provenance for Surf pairs and ZIPs')
    parser.add_argument('--pair', type=Path, nargs=2, metavar=('RESULTS', 'SUMMARY'), action='append', default=[])
    parser.add_argument('--archive', nargs=2, metavar=('ZIP', 'SHA256'), action='append', default=[])
    args = parser.parse_args()
    if bool(args.pair or args.archive) != bool(args.snapshot):
        parser.error('provide --snapshot exactly when importing Surf pairs or archives')
    try:
        baseline, cases = inventory(args.manifest)
        evidence = Evidence(baseline['wpt'])
        for path in args.receipts:
            evidence.normalized(parse(path.read_bytes()))
        if args.snapshot:
            snapshot = parse(args.snapshot.read_bytes())
            require(set(snapshot) == {'pin', 'tree', 'commit', 'run', 'runAttempt'}, 'bad snapshot')
            for results, summary in args.pair:
                evidence.pair(parse(results.read_bytes()), parse(summary.read_bytes()), snapshot)
            for path, digest in args.archive:
                evidence.archive(Path(path), digest, snapshot)
        print(encode(export(args.directory, baseline, cases, evidence)).decode())
        for path in sorted(args.directory.iterdir()):
            print(sha256(path.read_bytes()).hexdigest(), path.name)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, BadZipFile) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
