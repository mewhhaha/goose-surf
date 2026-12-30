"""Publish a complete pinned WPT inventory, optionally joined to one Surf run."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import runpy
import struct
from urllib.parse import parse_qs, urlparse
from zipfile import BadZipFile, ZipFile
from zlib import crc32

ROOT = Path(__file__).resolve().parents[1]
# Use the planner's v9 traversal, global names and independent fingerprints.
shards = runpy.run_path(str(ROOT / 'tools/wpt-shards.py'))
HOSTS = tuple(shards['HOSTS'])
STATUSES = {'pass', 'fail', 'timeout', 'harness_error', 'setup_error',
            'skipped', 'unsupported', 'incomplete',
            'manual-required', 'unavailable-platform-api'}
DERIVED_STATUSES = {'unrun', 'conflicting'}
ALL_STATUSES = STATUSES | DERIVED_STATUSES
EXERCISED = {'pass', 'fail', 'timeout'}
PRIMARY_TYPES = ('testharness', 'reftest', 'crashtest', 'print-reftest')
OTHER_TYPES = ('wdspec', 'visual', 'manual', 'aamtest', 'test262')
ALL_TYPES = PRIMARY_TYPES + OTHER_TYPES
SURF = {
    'PASS': 'pass', 'FAIL': 'fail', 'TIMEOUT': 'timeout', 'CRASH': 'fail',
    'ERROR': 'harness_error', 'HARNESS_ERROR': 'harness_error',
    'SETUP_ERROR': 'setup_error', 'SKIP': 'skipped', 'SKIPPED': 'skipped',
    'UNSUPPORTED': 'unsupported', 'NOTRUN': 'incomplete', 'INCOMPLETE': 'incomplete',
}
PRINT_STATUS = {
    'PASS': 'pass', 'FAIL': 'fail', 'TIMEOUT': 'timeout',
    'ERROR': 'harness_error', 'MALFORMED': 'setup_error', 'UNSUPPORTED': 'unsupported',
}
TEST262_STATUS = {
    'pass': 'pass', 'fail': 'fail', 'timeout': 'timeout',
    'harness_setup': 'setup_error', 'unsupported': 'unsupported',
}
PRINT_PAPER = dict(width='5in', height='3in', printBackground=True, preferCSSPageSize=True,
                   margin=dict.fromkeys(('top', 'right', 'bottom', 'left'), '0.5in'))
AAM_APIS = ('atspi', 'axapi', 'uia', 'ia2')
SUBTEST_STATUSES = {'pass', 'fail', 'error', 'timeout', 'notrun', 'skip'}
TEST262_BOOTSTRAP = (
    '/resources/testharness.js',
    '/resources/testharnessreport.js',
    '/resources/test262/test262-reporter.js',
    '/resources/test262/test262-provider.js',
    '/third_party/test262/harness/assert.js',
    '/third_party/test262/harness/sta.js',
)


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


def leaves_with_blob(tree, path=''):
    if isinstance(tree, list):
        require(bool(tree), f'empty manifest leaf: {path}')
        yield path, tree[0], tree[1:]
    else:
        for name, child in tree.items():
            yield from leaves_with_blob(child, path + '/' + name)


def inventory_full(path):
    baseline = parse((ROOT / 'tools/wpt-shards-baseline.json').read_bytes())
    pin = parse((ROOT / 'test/scorecard-manifest.json').read_bytes())['revisions']['wpt']
    raw = path.read_bytes()
    require(pin == baseline['wpt'], 'WPT pin mismatch')
    require(sha256(raw).hexdigest() == baseline['manifestSha256'], 'manifest digest mismatch')
    data = parse(raw)
    require(data['version'] == 9 and data['url_base'] == '/', 'expected root-relative WPT v9')
    cases, details, counts, features, runner = {}, {}, {}, Counter(), set()
    for kind, tree in data['items'].items():
        require(kind == 'support' or kind in ALL_TYPES, f'unexpected manifest type: {kind}')
        sources = entries = 0
        for source, blob, variants in leaves_with_blob(tree):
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
                details[url] = {'blob': blob, 'metadata': variant[1:]}
        counts[kind] = (sources, entries, entries)
    shards['check_totals'](baseline, counts, features, runner)
    return baseline, cases, details


def inventory(path):
    baseline, cases, _ = inventory_full(path)
    return baseline, cases


def positive(value):
    return type(value) is int and value > 0


def hex_digest(value, length=64):
    return isinstance(value, str) and bool(re.fullmatch(f'[a-f0-9]{{{length}}}', value))


def revision(value):
    return hex_digest(value, 40)


def nonempty_text(value):
    return isinstance(value, str) and bool(value.strip())


def check_snapshot(snapshot):
    require(isinstance(snapshot, dict) and set(snapshot) == {'pin', 'tree', 'commit', 'run', 'runAttempt'},
            'bad snapshot')
    require(revision(snapshot['commit']) and positive(snapshot['runAttempt']),
            'invalid snapshot commit or workflow attempt')
    return snapshot


def webdriver_family(url):
    if url == '/infrastructure/webdriver/tests/test_load_file.py':
        return 'infrastructure'
    for folder, group in [('classic', 'classic'), ('bidi', 'bidi'), ('interop', 'interoperability')]:
        if url.startswith('/webdriver/tests/' + folder + '/'):
            return group
    raise ValueError('unknown WebDriver family: ' + url)


def png_size(image):
    require(image.startswith(b'\x89PNG\r\n\x1a\n\0\0\0\rIHDR'), 'missing PNG header')
    offset = 8
    has_data = False
    while offset + 12 <= len(image):
        length, kind = struct.unpack_from('>I4s', image, offset)
        end = offset + 8 + length
        require(end + 4 <= len(image) and
                crc32(image[offset+4:end]) == struct.unpack_from('>I', image, end)[0], 'damaged PNG')
        offset = end + 4
        if kind == b'IDAT' and length:
            has_data = True
        if kind == b'IEND':
            require(length == 0 and offset == len(image) and has_data, 'incomplete PNG')
            return list(struct.unpack_from('>II', image, 16))
    raise ValueError('incomplete PNG')


def print_capability(url, refs, meta, version=3):
    if not isinstance(refs, list) or not refs or any(
            not isinstance(ref, list) or len(ref) != 2 or not isinstance(ref[0], str)
            or not ref[0] or ref[1] not in ('==', '!=') for ref in refs):
        return 'malformed', 'invalid reference'
    if not isinstance(meta, dict) or not isinstance(meta.get('page_ranges', {}), dict):
        return 'malformed', 'invalid metadata'
    for target, spans in meta.get('page_ranges', {}).items():
        if target not in [url, *(ref[0] for ref in refs)] or not isinstance(spans, list) or not spans or any(
                not isinstance(s, list) or len(s) not in (1, 2) or any(type(n) is not int or n < 1 for n in s)
                or s[0] > s[-1] for s in spans):
            return 'malformed', 'invalid page range'
    if version == 2:
        if 'fuzzy' in meta:
            return 'unsupported', 'fuzzy'
        if len(refs) != 1:
            return 'unsupported', 'mixed references'
    if 'fuzzy' in meta:
        fuzzy = meta['fuzzy']
        if not isinstance(fuzzy, list) or not fuzzy or any(
                not isinstance(entry, list) or len(entry) != 2 for entry in fuzzy):
            return 'malformed', 'invalid fuzzy declaration'
        if len(fuzzy) != 1 or fuzzy[0][0] is not None:
            return 'unsupported', 'reference-specific fuzzy'
        limits = fuzzy[0][1]
        if not isinstance(limits, list) or len(limits) != 2 or any(
                not isinstance(pair, list) or len(pair) != 2 or any(type(n) is not int for n in pair)
                or not 0 <= pair[0] <= pair[1] for pair in limits) or limits[0][1] > 255:
            return 'malformed', 'invalid fuzzy limits'
    if 'testdriver' in meta:
        return 'unsupported', 'testdriver'
    if meta.keys() - {'page_ranges', 'timeout', 'fuzzy'}:
        return 'unsupported', 'unknown metadata'
    return 'supported', None


def print_verdict(links, comparisons):
    require(bool(links), 'missing print reference')
    matches = []
    for (_, relation), result in zip(links, comparisons, strict=True):
        if not result['pairs']:
            return 'FAIL'
        if relation == '==':
            matches.append(result['status'] == 'PASS')
        elif result['status'] != 'PASS':
            return 'FAIL'
    if matches and not any(matches):
        return 'FAIL'
    return 'PASS'


def verify_print_doc(doc):
    require(isinstance(doc, dict) and hex_digest(doc.get('pdf')), 'invalid print PDF digest')
    pages = doc.get('pages')
    require(isinstance(pages, list) and bool(pages), 'missing print page metadata')
    if 'count' in doc:
        require(type(doc['count']) is int and doc['count'] == len(pages), 'print page count mismatch')
    for number, page in enumerate(pages, 1):
        require(isinstance(page, dict) and type(page.get('number')) is int and page['number'] == number
                and positive(page.get('width')) and positive(page.get('height'))
                and hex_digest(page.get('rgb')), 'invalid print page entry')


def verify_print_pairs(pairs, relation, status, reason=None, fuzzy=None):
    require(isinstance(pairs, list), 'missing print page pairs')
    limits = fuzzy[0][1] if fuzzy else None
    for pair in pairs:
        require(isinstance(pair, dict) and {'testPage', 'refPage', 'difference'} <= pair.keys()
                and pair['difference'] in (None, 'count', 'geometry', 'pixels')
                and (pair['testPage'] is None or positive(pair['testPage']))
                and (pair['refPage'] is None or positive(pair['refPage'])),
                'invalid print page pair')
        if limits is not None and pair['difference'] in (None, 'pixels') and pair['testPage'] and pair['refPage']:
            if 'maxDifference' in pair or 'totalPixels' in pair:
                md, tp = pair.get('maxDifference'), pair.get('totalPixels')
                require(type(md) is int and type(tp) is int and md >= 0 and tp >= 0,
                        'invalid print fuzzy metrics')
                within = (limits[0][0] <= md <= limits[0][1] and limits[1][0] <= tp <= limits[1][1])
                require((pair['difference'] is None) == within, 'print fuzzy threshold mismatch')
    if not pairs:
        require(status == 'FAIL' and nonempty_text(reason), 'empty print comparison must fail with reason')
        return
    equal = all(p['difference'] is None for p in pairs)
    require((status == 'PASS') == (equal == (relation == '==')), 'print comparison verdict mismatch')


def verify_print_result(url, refs, meta, result, version):
    require(isinstance(result, dict), 'invalid print result')
    require(not any(result.get(k) for k in ('retried', 'rerun', 'originalActual', 'synthetic'))
            and type(result.get('attempt', 1)) is int and result.get('attempt', 1) == 1
            and type(result.get('attempts', 1)) is int and result.get('attempts', 1) == 1,
            'retry substitution in print receipt')
    status = result.get('status')
    require(status in PRINT_STATUS, f'unknown print status: {status}')
    support, expected_reason = print_capability(url, refs, meta, version)
    if support != 'supported':
        require(status == support.upper() and result.get('reason') == expected_reason,
                f'unsupported or malformed print URL credited: {url}')
        return PRINT_STATUS[status]
    require(status in ('PASS', 'FAIL', 'ERROR', 'TIMEOUT'), f'unexpected print status: {status}')
    if status in ('ERROR', 'TIMEOUT'):
        require(nonempty_text(result.get('reason')), f'missing print error reason: {url}')
        return PRINT_STATUS[status]
    verify_print_doc(result.get('test'))
    fuzzy = meta.get('fuzzy')
    if version == 2:
        verify_print_doc(result.get('ref'))
        verify_print_pairs(result.get('pairs'), refs[0][1], status, result.get('reason'))
    else:
        comparisons = result.get('comparisons')
        require(isinstance(comparisons, list) and len(comparisons) == len(refs),
                f'incomplete print comparisons: {url}')
        for (_, relation), comp in zip(refs, comparisons, strict=True):
            require(isinstance(comp, dict) and comp.get('status') in ('PASS', 'FAIL'),
                    f'invalid print comparison: {url}')
            verify_print_doc(comp.get('ref'))
            verify_print_pairs(comp.get('pairs'), relation, comp['status'], comp.get('reason'), fuzzy=fuzzy)
        require(print_verdict(refs, comparisons) == status, f'print verdict mismatch: {url}')
    return PRINT_STATUS[status]


def verify_test262_row(row):
    status = row.get('status')
    require(status in TEST262_STATUS, f'unknown test262 status: {status}')
    mode, path, negative = row.get('mode'), row.get('path'), row.get('negative')
    require(mode in ('script', 'strict', 'module') and isinstance(path, str) and path.endswith('.js'),
            'invalid test262 mode or path')
    suffix = '.test262-module.html' if mode == 'module' else ('.test262.strict.html' if mode == 'strict' else '.test262.html')
    require(row['url'] == '/' + path[:-3] + suffix, f"test262 wrapper mismatch: {row['url']}")
    trace = row.get('trace')
    if status == 'unsupported':
        require(trace is None and nonempty_text(row.get('reason')), f"invalid unsupported test262: {row['url']}")
        return TEST262_STATUS[status]
    require(isinstance(trace, dict), f"missing test262 trace: {row['url']}")
    problem = trace.get('problem')
    if problem is not None:
        require(problem in ('timeout', 'navigation', 'transport'), 'invalid test262 trace problem')
        if problem == 'timeout':
            require(status == 'timeout' and row.get('reason') is None, 'test262 timeout mismatch')
        else:
            require(status == 'harness_setup' and row.get('reason') == problem, 'test262 setup problem mismatch')
        return TEST262_STATUS[status]
    child = trace.get('child')
    completion = trace.get('completion')
    reports = trace.get('reports')
    scripts = trace.get('scripts')
    failed = trace.get('failed')
    resources = trace.get('resources')
    phases = trace.get('phases')
    require(isinstance(reports, list) and isinstance(scripts, list) and isinstance(failed, list)
            and isinstance(resources, list) and isinstance(phases, list), 'incomplete test262 trace')
    child_errors = child.get('errors') if isinstance(child, dict) else None
    if (not isinstance(child, dict) or not child.get('started') or resources
            or not isinstance(child_errors, list)
            or any(not isinstance(e, dict) or e.get('setup') for e in child_errors)):
        require(status == 'harness_setup' and row.get('reason') == 'load-or-setup', 'test262 setup mismatch')
        return TEST262_STATUS[status]
    if not all(s in scripts for s in TEST262_BOOTSTRAP):
        require(status == 'harness_setup' and row.get('reason') == 'missing-harness', 'test262 harness mismatch')
        return TEST262_STATUS[status]
    if status == 'harness_setup' and row.get('reason') == 'missing-harness':
        return TEST262_STATUS[status]
    tests = completion.get('tests') if isinstance(completion, dict) else None
    if (not isinstance(completion, dict) or type(completion.get('status')) is not int or completion['status'] != 0
            or not isinstance(tests, list) or len(tests) != 1 or not isinstance(tests[0], list)
            or len(tests[0]) != 2 or tests[0][0] != 'Test'
            or len(reports) != 1 or type(reports[0]) is not int or reports[0] not in (0, 1, 2)):
        require(status == 'harness_setup' and row.get('reason') == 'incomplete-reporter', 'test262 reporter mismatch')
        return TEST262_STATUS[status]
    outer = tests[0][1]
    if type(outer) is not int or outer not in (0, 1) or (outer == 0) != (reports[0] == 0):
        require(status == 'harness_setup' and row.get('reason') == 'reporter-disagreement', 'test262 disagreement mismatch')
        return TEST262_STATUS[status]
    src_url = '/' + path[:-3] + '.test262.strict.js' if mode == 'strict' else '/' + path
    parse_failed = src_url in failed
    if parse_failed == (src_url in scripts):
        require(status == 'harness_setup' and row.get('reason') == 'ambiguous-target', 'test262 target mismatch')
        return TEST262_STATUS[status]
    if mode == 'module' and (not phases or phases[0] not in ('resolution', 'evaluation')):
        require(status == 'harness_setup' and row.get('reason') == 'module-load', 'test262 module load mismatch')
        return TEST262_STATUS[status]
    error = child_errors[0] if child_errors else None
    obs_phase = None
    if parse_failed:
        obs_phase = 'parse'
    elif phases and phases[0] == 'resolution':
        obs_phase = 'resolution'
    elif error is not None:
        obs_phase = 'runtime'
    obs_type = error.get('type') if error is not None else None
    require(row.get('observedPhase') == obs_phase and row.get('observedType') == obs_type,
            f"test262 phase or type mismatch: {row['url']}")
    if len(child_errors) > 1:
        expected = ('fail', 'multiple-exceptions')
    elif negative is not None:
        require(isinstance(negative, dict) and negative.get('phase') in ('parse', 'early', 'resolution', 'runtime')
                and nonempty_text(negative.get('type')), 'invalid test262 negative metadata')
        want_phase = 'parse' if negative['phase'] == 'early' else negative['phase']
        if not obs_phase:
            expected = ('fail', 'missing-throw')
        elif want_phase != obs_phase:
            expected = ('fail', 'wrong-phase')
        elif negative['type'] != obs_type:
            expected = ('fail', 'wrong-type')
        elif outer != 0:
            expected = ('fail', 'wrapper-failure')
        else:
            expected = ('pass', None)
    else:
        if obs_type == 'Test262Error':
            expected = ('fail', 'assertion')
        elif obs_phase:
            expected = ('fail', 'unexpected-throw')
        elif outer != 0:
            expected = ('fail', 'wrapper-failure')
        else:
            expected = ('pass', None)
    require((status, row.get('reason')) == expected, f"test262 verdict mismatch: {row['url']}")
    return TEST262_STATUS[status]


def verify_subtests(subtests, status):
    require(isinstance(subtests, dict) and bool(subtests) and set(subtests) <= SUBTEST_STATUSES,
            'invalid subtest outcomes')
    require(all(type(v) is int and v >= 0 for v in subtests.values()), 'invalid subtest count')
    nonzero = {k for k, v in subtests.items() if v > 0}
    require(bool(nonzero), 'empty subtest outcomes')
    require((status == 'pass') == (nonzero == {'pass'}), 'subtest outcomes disagree with verdict')


class Evidence:
    """One tree and workflow run per export. Keep workflow and URL attempts distinct."""

    def __init__(self, pin, manifest_sha=None, cases=None, details=None):
        self.pin = pin
        self.manifest_sha = manifest_sha
        self.cases = cases
        self.details = details or {}
        self.snapshot = None
        self.commit = None
        self.run_attempt = None
        self.engine = None
        self.builds = {}
        self.reports = defaultdict(lambda: defaultdict(set))

    def identify(self, data):
        require(data['pin'] == self.pin, 'receipt WPT pin mismatch')
        require(revision(data['tree']) and isinstance(data['run'], str) and data['run'].strip(),
                'expected Git tree and nonempty run ID')
        identity = {k: data[k] for k in ('tree', 'run')}
        if self.snapshot is None:
            self.snapshot = identity
        require(identity == self.snapshot, 'mixed trees or runs: write separate ledgers')
        if 'commit' in data:
            require(revision(data['commit']), 'invalid tested commit')
            if self.commit is None:
                self.commit = data['commit']
            require(data['commit'] == self.commit, 'mixed commits: write separate ledgers')
        if 'runAttempt' in data:
            require(positive(data['runAttempt']), 'invalid workflow attempt')
            if self.run_attempt is None:
                self.run_attempt = data['runAttempt']
            require(data['runAttempt'] == self.run_attempt, 'mixed workflow attempts')

    def check_build(self, build, host, commit=None, tree=None, require_hashes=True):
        require(isinstance(build, dict), 'invalid build metadata')
        require(host in HOSTS and build.get('hostMode') == host, 'build host mismatch')
        require(revision(build.get('gitCommit')), 'invalid build commit')
        if commit is not None:
            require(build['gitCommit'] == commit, 'tested commit mismatch')
        if self.commit is None:
            self.commit = build['gitCommit']
        require(build['gitCommit'] == self.commit, 'mixed build commits')
        if 'tree' in build or 'gitTree' in build:
            build_tree = build.get('tree', build.get('gitTree'))
            require(revision(build_tree), 'invalid build tree')
            if tree is not None:
                require(build_tree == tree, 'build tree mismatch')
            if self.snapshot is not None:
                require(build_tree == self.snapshot['tree'], 'mixed build trees')
        engine = build.get('ksEngineSha256')
        host_sha = build.get('hostSha256')
        lib_sha = build.get('ksEngineLibrarySha256')
        if require_hashes or engine is not None or host_sha is not None or lib_sha is not None:
            require(hex_digest(engine) and hex_digest(host_sha), 'invalid build artifact hashes')
            if lib_sha is not None:
                require(hex_digest(lib_sha), 'invalid engine library hash')
            if self.engine is None:
                self.engine = engine
            require(engine == self.engine, 'mixed engine builds')
            record = dict(gitCommit=build['gitCommit'], hostMode=host,
                          ksEngineSha256=engine, hostSha256=host_sha)
            if lib_sha is not None:
                record['ksEngineLibrarySha256'] = lib_sha
            existing = self.builds.get(host)
            if existing is not None:
                for key in ('gitCommit', 'hostMode', 'ksEngineSha256', 'hostSha256'):
                    require(existing[key] == record[key], f'mixed {host} host builds')
                if 'ksEngineLibrarySha256' in existing and 'ksEngineLibrarySha256' in record:
                    require(existing['ksEngineLibrarySha256'] == record['ksEngineLibrarySha256'],
                            f'mixed {host} engine libraries')
                if 'ksEngineLibrarySha256' in record:
                    existing['ksEngineLibrarySha256'] = record['ksEngineLibrarySha256']
            else:
                self.builds[host] = record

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
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(isinstance(results, dict), 'expected a URL map')
        build = summary['build']
        host = build['hostMode']
        require(summary['suite'] == 'wpt' and host in HOSTS, 'expected Surf WPT summary')
        self.check_build(build, host, snapshot['commit'], snapshot['tree'], require_hashes=False)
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
        check_snapshot(snapshot)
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

    def shards_report(self, data, snapshot, plan_dir=None):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'shard receipts require pinned inventory')
        require(isinstance(data, dict) and set(data) == {'errors', 'hosts', 'run'}, 'invalid shard report')
        require(data['errors'] == {}, 'incomplete shard report: errors present')
        run = data['run']
        require(isinstance(run, dict) and set(run) == {'builds', 'planSha256', 'shards'}, 'invalid shard run metadata')
        require(hex_digest(run['planSha256']), 'invalid shard plan digest')
        shard_names = run['shards']
        require(isinstance(shard_names, list) and bool(shard_names)
                and all(isinstance(n, str) for n in shard_names)
                and len(set(shard_names)) == len(shard_names), 'duplicate or empty shard list')
        builds = run['builds']
        require(isinstance(builds, dict) and set(builds) <= set(HOSTS), 'invalid shard builds')
        for host, build in builds.items():
            self.check_build(build, host, snapshot['commit'], snapshot['tree'], require_hashes=True)
        hosts = data['hosts']
        require(isinstance(hosts, dict) and set(hosts) == set(HOSTS), 'invalid shard hosts')

        plan = None
        plan_modes = None
        plan_primary = None
        if plan_dir is not None:
            plan_bytes = (plan_dir / 'plan.json').read_bytes()
            require(sha256(plan_bytes).hexdigest() == run['planSha256'], 'shard plan digest mismatch')
            plan = parse(plan_bytes)
            require(plan['setup']['wpt'] == self.pin
                    and plan['baseline']['manifestSha256'] == self.manifest_sha, 'shard plan pin mismatch')
            plan_modes = defaultdict(list)
            for case in plan['cases']:
                plan_modes[case['type'], case['global'], case['protocol']].append(case)
            plan_primary = [c for c in plan['cases'] if c['type'] in shards['RUNNER']]

        remaining = set(shard_names)
        for host in HOSTS:
            record = hosts[host]
            require(isinstance(record, dict) and set(record) == {
                'denominator', 'tested', 'unrun', 'unsupported', 'firstAttempt', 'runner', 'modes', 'results'},
                f'invalid shard host record: {host}')
            results = record['results']
            require(isinstance(results, dict), 'invalid shard results')
            host_shards = {n for n in remaining if n.startswith(host + '-') and n.endswith('.json')}
            remaining -= host_shards
            if results:
                require(host in builds and bool(host_shards), f'unattributed shard results: {host}')
            else:
                require(not host_shards, f'missing shard results for executed shards: {host}')

            if plan is not None:
                entry = plan['hosts'][host]
                selected = set()
                matched_shards = set()
                for shard in entry['shards']:
                    name = shard['tests']
                    if name not in host_shards:
                        continue
                    matched_shards.add(name)
                    raw_urls = (plan_dir / name).read_bytes()
                    require(sha256(raw_urls).hexdigest() == shard['sha256'], f'changed shard file: {name}')
                    urls = parse(raw_urls)
                    require(isinstance(urls, list) and len(urls) == shard['count']
                            and selected.isdisjoint(urls), f'duplicate or altered shard URLs: {name}')
                    selected.update(urls)
                require(matched_shards == host_shards and selected == results.keys()
                        and selected.isdisjoint(entry['deferred']), f'shard coverage mismatch: {host}')

            counts = Counter()
            for url, res in results.items():
                require(url in self.cases and self.cases[url]['type'] in shards['RUNNER'],
                        f'unexpected shard URL or type: {url}')
                require(isinstance(res, dict), f'invalid shard result entry: {url}')
                require(res.get('url', url) == url and res.get('host', host) == host
                        and type(res.get('runAttempt', snapshot['runAttempt'])) is int
                        and res.get('runAttempt', snapshot['runAttempt']) == snapshot['runAttempt']
                        and not any(res.get(k) for k in ('rerun', 'retried', 'originalActual', 'synthetic'))
                        and type(res.get('attempts', 1)) is int and res.get('attempts', 1) == 1
                        and type(res.get('attempt', 1)) is int and res.get('attempt', 1) == 1,
                        f'retry substitution or mismatched shard result: {url}')
                actual = res.get('actual')
                require(actual in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH', 'ERROR', 'NOTRUN', 'SKIP'),
                        f'unknown shard status: {actual}')
                counts[actual] += 1

            tested = sum(counts[k] for k in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH'))
            require(positive(record['denominator'])
                    and isinstance(record['firstAttempt'], dict)
                    and all(type(v) is int and v >= 0 for v in record['firstAttempt'].values())
                    and record['firstAttempt'] == dict(counts)
                    and type(record['tested']) is int and record['tested'] == tested
                    and type(record['unrun']) is int and record['unrun'] == record['denominator'] - tested
                    and type(record['unsupported']) is int
                    and 0 <= record['unsupported'] <= record['unrun'],
                    f'shard host totals disagree: {host}')
            runner = record['runner']
            require(isinstance(runner, dict)
                    and isinstance(runner.get('firstAttempt'), dict)
                    and all(type(v) is int and v >= 0 for v in runner['firstAttempt'].values())
                    and runner['firstAttempt'] == dict(counts)
                    and type(runner.get('tested')) is int and runner['tested'] == tested
                    and type(runner.get('denominator')) is int
                    and 0 <= runner['denominator'] <= record['denominator']
                    and type(runner.get('unrun')) is int and runner['unrun'] == runner['denominator'] - tested
                    and type(runner.get('unsupported')) is int
                    and 0 <= runner['unsupported'] <= runner['unrun'],
                    f'shard runner totals disagree: {host}')
            modes = record['modes']
            require(isinstance(modes, list) and bool(modes), f'missing shard mode totals: {host}')
            mode_counts = Counter()
            mode_keys = set()
            mode_denom = mode_tested = mode_unsup = 0
            for mode in modes:
                require(isinstance(mode, dict) and positive(mode.get('denominator'))
                        and type(mode.get('tested')) is int and type(mode.get('unrun')) is int
                        and type(mode.get('unsupported')) is int
                        and mode['tested'] + mode['unrun'] == mode['denominator']
                        and 0 <= mode['unsupported'] <= mode['unrun']
                        and isinstance(mode.get('firstAttempt'), dict)
                        and all(type(v) is int and v >= 0 for v in mode['firstAttempt'].values())
                        and sum(mode['firstAttempt'].get(k, 0) for k in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH')) == mode['tested'],
                        f'invalid shard mode entry: {host}')
                mode_key = (mode.get('type'), mode.get('global'), mode.get('protocol'))
                require(all(isinstance(x, str) for x in mode_key) and mode_key not in mode_keys,
                        f'duplicate or invalid shard mode key: {host}')
                mode_keys.add(mode_key)
                mode_denom += mode['denominator']
                mode_tested += mode['tested']
                mode_unsup += mode['unsupported']
                mode_counts.update(mode['firstAttempt'])
            require(mode_denom == record['denominator'] and mode_tested == tested
                    and mode_unsup == record['unsupported'] and mode_counts == counts,
                    f'shard mode totals disagree: {host}')

            if plan is not None:
                entry = plan['hosts'][host]
                def count(batch):
                    return shards['totals'](batch, results, entry['deferred'])
                expected_modes = [{'type': t, 'global': g, 'protocol': p, **count(batch)}
                                  for (t, g, p), batch in sorted(plan_modes.items())]
                require(record == dict(**count(plan['cases']), modes=expected_modes,
                                       runner=count(plan_primary), results=results),
                        f'shard report disagrees with plan: {host}')

            for url, res in results.items():
                self.add(url, host, snapshot['runAttempt'], 1, SURF[res['actual']])
        require(not remaining, f'unknown shard names: {sorted(remaining)}')

    def print_receipt(self, data, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'print receipts require pinned inventory')
        require(isinstance(data, dict), 'invalid print receipt')
        version = data.get('version')
        require(type(version) is int and version in (2, 3), 'unsupported print receipt version')
        require(data.get('pin') == self.pin and data.get('manifestSha256') == self.manifest_sha
                and data.get('dpi') == 96 and data.get('paper') == PRINT_PAPER,
                'print receipt identity or paper mismatch')
        print_urls = {u for u, c in self.cases.items() if c['type'] == 'print-reftest'}

        if 'mode' in data and 'results' in data:
            host = data['mode']
            require(host in HOSTS, 'invalid print host')
            require(data.get('tree') == snapshot['tree'] and data.get('commit') == snapshot['commit'],
                    'print receipt tree or commit mismatch')
            require(type(data.get('attempt', 1)) is int and data.get('attempt', 1) == 1
                    and not data.get('retried'),
                    'retry substitution in print receipt')
            self.check_build(data.get('build'), host, snapshot['commit'], snapshot['tree'], require_hashes=True)
            selection = data.get('selection')
            results = data.get('results')
            require(isinstance(selection, list) and bool(selection)
                    and len(set(selection)) == len(selection)
                    and isinstance(results, list) and len(results) == len(selection)
                    and [r.get('url') for r in results] == selection,
                    'incomplete or duplicate print selection')
            for res in results:
                url = res['url']
                require(url in print_urls, f'unexpected print URL: {url}')
                meta_pair = self.details[url]['metadata']
                require(len(meta_pair) == 2, f'invalid print manifest metadata: {url}')
                refs, meta = meta_pair
                require(res.get('refs') == refs and res.get('meta') == meta,
                        f'print receipt metadata mismatch: {url}')
                status = verify_print_result(url, refs, meta, res, version)
                self.add(url, host, snapshot['runAttempt'], 1, status)
            return

        require('snapshot' in data and 'rows' in data, 'unrecognized print receipt structure')
        snap = data['snapshot']
        require(isinstance(snap, dict) and snap.get('tree') == snapshot['tree']
                and snap.get('commit') == snapshot['commit'], 'print ledger tree or commit mismatch')
        hosts_meta = snap.get('hosts')
        require(isinstance(hosts_meta, dict) and bool(hosts_meta) and set(hosts_meta) <= set(HOSTS),
                'missing print ledger host metadata')
        for host, meta in hosts_meta.items():
            require(isinstance(meta, dict) and hex_digest(meta.get('sha256')), 'invalid print host snapshot')
            self.check_build(meta.get('build'), host, snapshot['commit'], snapshot['tree'], require_hashes=True)
            if 'engine' in snap:
                require(snap['engine'] == meta['build']['ksEngineSha256'], 'print ledger engine mismatch')
        selection = snap.get('selection')
        require(isinstance(selection, list) and bool(selection) and len(set(selection)) == len(selection)
                and set(selection) <= print_urls, 'incomplete or duplicate print ledger selection')
        selected = set(selection)
        rows = data['rows']
        require(isinstance(rows, list), 'invalid print ledger rows')
        seen = set()
        totals = {h: Counter() for h in hosts_meta}
        for row in rows:
            require(isinstance(row, dict), 'invalid print row')
            url = row.get('url')
            require(url in print_urls and url not in seen, f'duplicate or unknown print row: {url}')
            seen.add(url)
            meta_pair = self.details[url]['metadata']
            require(len(meta_pair) == 2, f'invalid print manifest metadata: {url}')
            refs, meta = meta_pair
            require(row.get('refs') == refs and row.get('meta') == meta, f'print row metadata mismatch: {url}')
            receipts = row.get('receipts')
            require(isinstance(receipts, dict), 'invalid print row receipts')
            if url not in selected:
                require(not receipts, f'unselected print URL has receipt: {url}')
                continue
            require(set(receipts) == set(hosts_meta), f'incomplete print host receipts: {url}')
            for host, res in receipts.items():
                status = verify_print_result(url, refs, meta, res, version)
                totals[host][res['status']] += 1
                self.add(url, host, snapshot['runAttempt'], 1, status)
        require(seen == print_urls, 'incomplete print ledger inventory')
        for host, meta in hosts_meta.items():
            require(isinstance(meta.get('totals'), dict)
                    and all(type(v) is int for v in meta['totals'].values())
                    and meta['totals'] == dict(totals[host]), f'print ledger totals disagree: {host}')

    def test262_receipt(self, data, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'test262 receipts require pinned inventory')
        require(isinstance(data, dict) and data.get('version') == 1, 'invalid test262 receipt')
        require(hex_digest(data.get('planSha256')) and data.get('manifestSha256') == self.manifest_sha
                and revision(data.get('vendor')), 'test262 identity mismatch')
        host = data.get('host')
        require(host in HOSTS, 'invalid test262 host')
        build = data.get('build')
        require(isinstance(build, dict) and build.get('tree') == snapshot['tree'], 'test262 tree mismatch')
        self.check_build(build, host, snapshot['commit'], snapshot['tree'], require_hashes=True)
        require(type(data.get('attempt')) is int and data['attempt'] == 1 and not data.get('retried'),
                'retry substitution in test262 receipt')
        indexes = data.get('indexes')
        require(isinstance(indexes, list) and bool(indexes)
                and all(type(i) is int and i >= 0 for i in indexes)
                and len(set(indexes)) == len(indexes), 'invalid test262 shard indexes')
        rows = data.get('rows')
        require(isinstance(rows, list), 'invalid test262 rows')
        cohort_urls = {u for u, c in self.cases.items() if c['type'] == 'test262'}
        seen = set()
        counts = Counter()
        for row in rows:
            require(isinstance(row, dict), 'invalid test262 row')
            url = row.get('url')
            require(url in cohort_urls and url not in seen, f'duplicate or unknown test262 URL: {url}')
            seen.add(url)
            require(row.get('wpt') == self.pin and row.get('type') == 'test262' and row.get('host') == host
                    and revision(row.get('blob')), f'test262 row identity mismatch: {url}')
            if url in self.details and revision(self.details[url]['blob']):
                require(row['blob'] == self.details[url]['blob'], f'test262 source blob mismatch: {url}')
            require(not any(row.get(k) for k in ('retried', 'rerun', 'originalActual', 'synthetic'))
                    and row.get('attempt', 1) == 1 and row.get('attempts', 1) == 1,
                    f'retry substitution in test262 row: {url}')
            mapped = verify_test262_row(row)
            counts[row['status']] += 1
            self.add(url, host, snapshot['runAttempt'], 1, mapped)
        attempted = len(rows) - counts['unsupported']
        expected_totals = dict(
            cohort=len(cohort_urls), selected=len(rows), attempted=attempted,
            unrun=len(cohort_urls) - attempted, semanticDenominator=counts['pass'] + counts['fail'],
            pass_=counts['pass'],
        )
        expected_totals['pass'] = expected_totals.pop('pass_')
        for key in ('fail', 'harness_setup', 'timeout', 'unsupported'):
            expected_totals[key] = counts[key]
        require(isinstance(data.get('totals'), dict)
                and all(type(v) is int for v in data['totals'].values())
                and data['totals'] == expected_totals, 'test262 totals disagree')

    def _manual_record(self, url, kind, host, record, snapshot):
        require(url in self.cases and self.cases[url]['type'] == kind and kind in ('manual', 'visual'),
                f'unexpected manual or visual URL: {url}')
        require(host in HOSTS and isinstance(record, dict), 'invalid manual record')
        require(not any(record.get(k) for k in ('retried', 'rerun', 'synthetic'))
                and record.get('attempt', 1) == 1 and record.get('attempts', 1) == 1,
                f'retry substitution in manual receipt: {url}')
        execution = record.get('execution')
        state = record.get('state')
        verdict = record.get('verdict')
        if state == 'no-result':
            require(execution == 'no-result' and verdict is None, f'invalid no-result manual record: {url}')
            return None
        if state == 'blocked':
            require(execution == 'blocked' and verdict is None and nonempty_text(record.get('reason')),
                    f'invalid blocked manual record: {url}')
            return 'setup_error'
        require(execution == 'executed' and hex_digest(record.get('attemptSha256')),
                f'missing executed manual evidence: {url}')
        producer = record.get('producer')
        require(isinstance(producer, dict) and producer.get('gitTree') == snapshot['tree'],
                f'manual producer tree mismatch: {url}')
        self.check_build(producer, host, snapshot['commit'], snapshot['tree'], require_hashes=True)
        if state == 'manual-required':
            require(verdict is None, f'pending manual review cannot supply verdict: {url}')
            return 'manual-required'
        if state == 'reviewed':
            require(verdict in ('PASS', 'FAIL') and nonempty_text(record.get('reviewer'))
                    and hex_digest(record.get('reviewSha256')),
                    f'reviewed manual receipt requires human reviewer and digest: {url}')
            return verdict.lower()
        raise ValueError(f'invalid manual state: {state}')

    def _verify_manual_dir(self, key, record, folder):
        execution = record['execution']
        if execution == 'no-result':
            require(not folder.exists(), f'unexpected manual directory for no-result: {key}')
            return
        require(folder.is_dir(), f'missing manual evidence directory: {key}')
        attempt_bytes = (folder / 'attempt.json').read_bytes()
        attempt = parse(attempt_bytes)
        card = record['card']
        require(attempt.get('card') == card, f'manual attempt card mismatch: {key}')
        if execution == 'blocked':
            require(attempt.get('execution') == 'blocked' and attempt.get('reason') == record['reason']
                    and {p.name for p in folder.iterdir()} == {'attempt.json'},
                    f'invalid blocked manual directory: {key}')
            return
        require(sha256(attempt_bytes).hexdigest() == record['attemptSha256'],
                f'manual attempt digest mismatch: {key}')
        require(attempt.get('execution') == 'executed' and attempt.get('producer') == record['producer'],
                f'manual attempt producer mismatch: {key}')
        require(attempt.get('responses') == card.get('expectedResponses'),
                f'manual attempt responses mismatch: {key}')
        if 'status' in attempt or 'verdict' in attempt:
            require(attempt.get('status') == 'manual-required' and attempt.get('verdict') is None,
                    f'manual attempt cannot supply verdict: {key}')
        captures = attempt.get('captures')
        require(isinstance(captures, dict) and set(captures) == set(card['frames']),
                f'manual capture set mismatch: {key}')
        expected_files = {'attempt.json'} | {name + '.png' for name in captures}
        if record['state'] == 'reviewed':
            expected_files.add('review.json')
        require({p.name for p in folder.iterdir()} == expected_files, f'manual file set changed: {key}')
        for name, capture in captures.items():
            png = (folder / (name + '.png')).read_bytes()
            require(sha256(png).hexdigest() == capture.get('sha256'), f'changed manual PNG: {key}/{name}')
            dims = png_size(png)
            require(dims == capture.get('viewport'), f'manual PNG viewport mismatch: {key}/{name}')
        if record['state'] == 'reviewed':
            review_bytes = (folder / 'review.json').read_bytes()
            require(sha256(review_bytes).hexdigest() == record['reviewSha256'],
                    f'manual review digest mismatch: {key}')
            review = parse(review_bytes)
            require(review.get('kind') == 'human'
                    and review.get('attemptSha256') == record['attemptSha256']
                    and review.get('reviewer') == record['reviewer']
                    and review.get('verdict') == record['verdict'],
                    f'manual review metadata mismatch: {key}')
            obs = review.get('observations')
            require(isinstance(obs, dict) and set(obs) == set(card['checks']),
                    f'manual review observations mismatch: {key}')
            for check in obs.values():
                require(isinstance(check, dict) and type(check.get('met')) is bool
                        and nonempty_text(check.get('note')), f'incomplete manual observation: {key}')
            if card.get('kind') == 'manual' and {'before', 'after'} <= captures.keys():
                require(review['verdict'] != 'PASS'
                        or captures['before']['sha256'] != captures['after']['sha256'],
                        f'same frame cannot show manual change: {key}')
                if 'catVisibleBefore' in obs:
                    require(obs['catVisibleBefore']['met'], f'block if initial target invisible: {key}')
            require((review['verdict'] == 'PASS') == all(c['met'] for c in obs.values()),
                    f'manual verdict inconsistent with observations: {key}')

    def manual_audit(self, data, snapshot, evidence_dir=None):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'manual receipts require pinned inventory')
        require(isinstance(data, dict) and bool(data), 'invalid manual audit')
        seen = set()

        if 'rows' in data and 'surf' in data and 'denominators' in data:
            require(evidence_dir is None, '--manual-evidence requires a card audit JSON, not --summary')
            require(data.get('wpt') == self.pin and data.get('manifestSha256') == self.manifest_sha,
                    'manual summary pin or manifest mismatch')
            surf = data['surf']
            require(isinstance(surf, dict) and surf.get('gitTree') == snapshot['tree']
                    and surf.get('gitCommit') == snapshot['commit'], 'manual summary tree or commit mismatch')
            rows = data['rows']
            require(isinstance(rows, list), 'invalid manual summary rows')
            for row in rows:
                require(isinstance(row, dict), 'invalid manual summary row')
                url, kind, hosts = row.get('url'), row.get('kind'), row.get('hosts')
                require(isinstance(hosts, dict) and set(hosts) == set(HOSTS), 'invalid manual row hosts')
                for host in HOSTS:
                    key = (url, host)
                    require(key not in seen, f'duplicate manual URL: {url}')
                    seen.add(key)
                    status = self._manual_record(url, kind, host, hosts[host], snapshot)
                    if status is not None:
                        self.add(url, host, snapshot['runAttempt'], 1, status)
            return

        if evidence_dir is not None:
            require(evidence_dir.is_dir(), 'manual evidence path is not a directory')
            require({p.name for p in evidence_dir.iterdir()} <= data.keys(), 'unknown manual evidence entry')
        for name, record in data.items():
            require(isinstance(record, dict) and isinstance(record.get('card'), dict),
                    f'invalid manual audit card: {name}')
            card = record['card']
            require(card.get('wpt') == self.pin and card.get('manifestSha256') == self.manifest_sha,
                    f'manual card pin or manifest mismatch: {name}')
            surf = card.get('surf')
            require(isinstance(surf, dict) and surf.get('gitTree') == snapshot['tree']
                    and surf.get('gitCommit') == snapshot['commit'],
                    f'manual card tree or commit mismatch: {name}')
            url, kind, host = card.get('url'), card.get('kind'), card.get('host')
            key = (url, host)
            require(key not in seen, f'duplicate manual URL: {url}')
            seen.add(key)
            status = self._manual_record(url, kind, host, record, snapshot)
            if evidence_dir is not None:
                self._verify_manual_dir(name, record, evidence_dir / name)
            if status is not None:
                self.add(url, host, snapshot['runAttempt'], 1, status)

    def wdspec_receipt(self, data, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'wdspec receipts require pinned inventory')
        require(isinstance(data, dict) and data.get('version') == 1 and data.get('type') == 'wdspec',
                'invalid wdspec receipt')
        require(data.get('wpt') == self.pin and data.get('manifestSha256') == self.manifest_sha
                and data.get('tree') == snapshot['tree'] and data.get('commit') == snapshot['commit'],
                'wdspec receipt identity mismatch')
        host = data.get('host')
        require(host in HOSTS, 'invalid wdspec host')
        self.check_build(data.get('build'), host, snapshot['commit'], snapshot['tree'], require_hashes=True)
        require(type(data.get('attempt')) is int and data['attempt'] == 1 and not data.get('retried'),
                'retry substitution in wdspec receipt')
        runner = data.get('runner')
        require(runner in ('wptrunner-pytest', 'unsupported'),
                'only stock wptrunner-pytest can establish wdspec outcomes')
        rows = data.get('rows')
        require(isinstance(rows, list), 'invalid wdspec rows')
        allowed = {'pass', 'fail', 'timeout', 'harness_error', 'setup_error',
                   'skipped', 'unsupported', 'incomplete'}
        seen = set()
        for row in rows:
            require(isinstance(row, dict), 'invalid wdspec row')
            url = row.get('url')
            require(url in self.cases and self.cases[url]['type'] == 'wdspec' and url not in seen,
                    f'duplicate or unknown wdspec URL: {url}')
            seen.add(url)
            require(row.get('family') == webdriver_family(url), f'wdspec family mismatch: {url}')
            require(not any(row.get(k) for k in ('retried', 'rerun', 'originalActual', 'synthetic'))
                    and row.get('attempt', 1) == 1 and row.get('attempts', 1) == 1,
                    f'retry substitution in wdspec row: {url}')
            status = row.get('status')
            require(status in allowed, f'invalid wdspec status: {status}')
            if runner == 'unsupported':
                require(status == 'unsupported', 'unsupported wdspec runner cannot supply outcomes')
            if status in ('pass', 'fail'):
                require(runner == 'wptrunner-pytest', 'stock wptrunner-pytest required for wdspec verdicts')
                verify_subtests(row.get('subtests'), status)
            elif status in ('unsupported', 'setup_error', 'harness_error', 'skipped'):
                require(nonempty_text(row.get('reason')), f'missing wdspec reason: {url}')
            self.add(url, host, snapshot['runAttempt'], 1, status)

    def aamtest_receipt(self, data, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'aamtest receipts require pinned inventory')
        require(isinstance(data, dict) and data.get('version') == 1 and data.get('type') == 'aamtest',
                'invalid aamtest receipt')
        require(data.get('wpt') == self.pin and data.get('manifestSha256') == self.manifest_sha
                and data.get('tree') == snapshot['tree'] and data.get('commit') == snapshot['commit'],
                'aamtest receipt identity mismatch')
        host = data.get('host')
        require(host in HOSTS, 'invalid aamtest host')
        self.check_build(data.get('build'), host, snapshot['commit'], snapshot['tree'], require_hashes=True)
        require(type(data.get('attempt')) is int and data['attempt'] == 1 and not data.get('retried'),
                'retry substitution in aamtest receipt')
        provider = data.get('provider')
        require(provider in ('none', *AAM_APIS),
                'only OS accessibility providers can establish aamtest outcomes')
        if 'sourcesSha256' in data:
            require(hex_digest(data['sourcesSha256']), 'invalid aamtest sourcesSha256')
        rows = data.get('rows')
        require(isinstance(rows, list), 'invalid aamtest rows')
        allowed = {'pass', 'fail', 'timeout', 'harness_error', 'setup_error',
                   'skipped', 'unsupported', 'incomplete', 'unavailable-platform-api'}
        seen = set()
        for row in rows:
            require(isinstance(row, dict), 'invalid aamtest row')
            url = row.get('url')
            require(url in self.cases and self.cases[url]['type'] == 'aamtest' and url not in seen,
                    f'duplicate or unknown aamtest URL: {url}')
            seen.add(url)
            fixtures = row.get('fixtures')
            require(isinstance(fixtures, list) and bool(fixtures)
                    and len(set(fixtures)) == len(fixtures)
                    and set(fixtures) <= set(AAM_APIS), f'invalid aamtest fixtures: {url}')
            require(not any(row.get(k) for k in ('retried', 'rerun', 'originalActual', 'synthetic'))
                    and row.get('attempt', 1) == 1 and row.get('attempts', 1) == 1,
                    f'retry substitution in aamtest row: {url}')
            status = row.get('status')
            require(status in allowed, f'invalid aamtest status: {status}')
            if provider == 'none':
                require(status == 'unavailable-platform-api',
                        'unavailable platform API cannot supply aamtest outcomes')
            if status in ('pass', 'fail'):
                require(provider != 'none' and provider in fixtures,
                        f'platform provider does not apply to fixture: {url}')
                verify_subtests(row.get('subtests'), status)
            elif status in ('unsupported', 'setup_error', 'harness_error', 'skipped'):
                require(nonempty_text(row.get('reason')), f'missing aamtest reason: {url}')
            elif status == 'unavailable-platform-api' and provider != 'none':
                require(provider not in fixtures and nonempty_text(row.get('reason')),
                        f'inconsistent unavailable-platform-api status: {url}')
            self.add(url, host, snapshot['runAttempt'], 1, status)


def ordered(reports):
    return sorted(reports.items(), key=lambda p: (p[0][0], p[0][1] or 0))


def outcome(statuses):
    if len(statuses) > 1:
        return 'conflicting'
    return next(iter(statuses))


def render(baseline, cases, evidence, directory=None):
    def group():
        hosts = {h: dict(first=Counter(), retries=Counter(), unattributed=Counter()) for h in HOSTS}
        return dict(denominator=0, hosts=hosts)

    totals, types, features = group(), defaultdict(group), defaultdict(group)
    summary = dict(version=1, pin=evidence.pin, manifestSha256=baseline['manifestSha256'],
                   snapshot=evidence.snapshot, totals=totals, types=types, features=features, unmatched=[])
    coverage_hash = sha256()
    stream = None
    if directory is not None:
        directory.mkdir()
        stream = (directory / 'coverage.jsonl').open('wb')
    try:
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
            line = encode(dict(case, hosts=hosts)) + b'\n'
            coverage_hash.update(line)
            if stream is not None:
                stream.write(line)
    finally:
        if stream is not None:
            stream.close()

    receipts_bytes = None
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
        receipts_bytes = header[:-1] + b',"rows":[\n' + b',\n'.join(map(encode, rows)) + b'\n]}\n'
        if directory is not None:
            (directory / 'receipts.json').write_bytes(receipts_bytes)
    summary_bytes = shards['encode'](summary)
    if directory is not None:
        (directory / 'summary.json').write_bytes(summary_bytes)
    digests = {'coverage.jsonl': coverage_hash.hexdigest(),
               'summary.json': sha256(summary_bytes).hexdigest()}
    if receipts_bytes is not None:
        digests['receipts.json'] = sha256(receipts_bytes).hexdigest()
    return summary, digests, summary_bytes, receipts_bytes


def verify_directory(directory, baseline, cases):
    require(directory.is_dir(), 'ledger path is not a directory')
    names = {p.name for p in directory.iterdir()}
    require(names in ({'coverage.jsonl', 'summary.json'}, {'coverage.jsonl', 'summary.json', 'receipts.json'}),
            f'unexpected ledger files: {sorted(names)}')
    evidence = Evidence(baseline['wpt'], baseline['manifestSha256'], cases)
    receipts_path = directory / 'receipts.json'
    if receipts_path.exists():
        raw_receipts = receipts_path.read_bytes()
        evidence.normalized(parse(raw_receipts))
    else:
        raw_receipts = None
    summary, digests, summary_bytes, receipts_bytes = render(baseline, cases, evidence)
    raw_summary = (directory / 'summary.json').read_bytes()
    parse(raw_summary)
    require(raw_summary == summary_bytes, 'ledger summary differs from replayed receipts')
    if receipts_bytes is None:
        require(raw_receipts is None, 'unexpected receipts.json without snapshot')
    else:
        require(raw_receipts == receipts_bytes, 'ledger receipts differ from canonical replay')
    # Verify coverage.jsonl byte-for-byte against fresh reconstruction.
    cov_hash = sha256()
    with (directory / 'coverage.jsonl').open('rb') as stream:
        for url, case in sorted(cases.items()):
            actual_line = stream.readline()
            hosts = {}
            for host in HOSTS:
                reports = evidence.reports.get((url, host), {})
                first = 'incomplete' if reports else 'unrun'
                attempts = []
                for (run, attempt), states in ordered(reports):
                    status = outcome(states)
                    attempts.append(dict(runAttempt=run, attempt=attempt, status=status, observed=sorted(states)))
                    if (run, attempt) == (1, 1):
                        first = status
                hosts[host] = dict(first=first, attempts=attempts)
            expected_line = encode(dict(case, hosts=hosts)) + b'\n'
            require(actual_line == expected_line, f'coverage.jsonl differs at {url}')
            cov_hash.update(actual_line)
        require(stream.readline() == b'', 'extra trailing bytes in coverage.jsonl')
    require(cov_hash.hexdigest() == digests['coverage.jsonl'], 'coverage.jsonl digest mismatch')
    return evidence, summary, digests


def export(directory, baseline, cases, evidence):
    summary, _, _, _ = render(baseline, cases, evidence, directory=directory)
    return summary['totals']


def add_receipt_arguments(parser):
    parser.add_argument('--receipts', type=Path, action='append', default=[])
    parser.add_argument('--snapshot', type=Path, help='verified provenance for raw and suite receipts')
    parser.add_argument('--pair', type=Path, nargs=2, metavar=('RESULTS', 'SUMMARY'), action='append', default=[])
    parser.add_argument('--archive', nargs=2, metavar=('ZIP', 'SHA256'), action='append', default=[])
    parser.add_argument('--shards', type=Path, action='append', default=[],
                        help='validated wpt-shards.py report.json')
    parser.add_argument('--shards-plan', type=Path,
                        help='optional wpt-shards.py plan directory to cross-check --shards reports')
    parser.add_argument('--print', dest='print_receipts', type=Path, action='append', default=[],
                        help='validated print-ledger.py v2/v3 host receipt or audited report JSON')
    parser.add_argument('--test262', type=Path, action='append', default=[],
                        help='validated wpt-test262.mjs host adapter receipt JSON')
    parser.add_argument('--manual', type=Path, action='append', default=[],
                        help='validated manual_wpt.py audit or summary JSON')
    parser.add_argument('--manual-evidence', type=Path, nargs=2, metavar=('AUDIT', 'DIR'),
                        action='append', default=[],
                        help='validated manual_wpt.py audit JSON with on-disk evidence directory')
    parser.add_argument('--wdspec', type=Path, action='append', default=[],
                        help='validated stock WebDriver (wdspec) receipt JSON')
    parser.add_argument('--aamtest', type=Path, action='append', default=[],
                        help='validated platform accessibility (aamtest) receipt JSON')


def has_raw_inputs(args):
    return bool(args.pair or args.archive or args.shards or args.print_receipts or args.test262
                or args.manual or args.manual_evidence or args.wdspec or args.aamtest)


def ingest(evidence, args):
    digests = {}

    def record_digest(kind, raw):
        digests.setdefault(kind, []).append(sha256(raw).hexdigest())

    for path in args.receipts:
        raw = path.read_bytes()
        record_digest('receipts', raw)
        evidence.normalized(parse(raw))
    if args.snapshot:
        raw_snap = args.snapshot.read_bytes()
        digests['snapshot'] = sha256(raw_snap).hexdigest()
        snapshot = check_snapshot(parse(raw_snap))
        for results_path, summary_path in args.pair:
            raw_res, raw_sum = results_path.read_bytes(), summary_path.read_bytes()
            digests.setdefault('pair', []).append(
                {'results': sha256(raw_res).hexdigest(), 'summary': sha256(raw_sum).hexdigest()})
            evidence.pair(parse(raw_res), parse(raw_sum), snapshot)
        for path, digest_hex in args.archive:
            evidence.archive(Path(path), digest_hex, snapshot)
            digests.setdefault('archive', []).append(digest_hex)
        if args.shards_plan:
            plan_bytes = (args.shards_plan / 'plan.json').read_bytes()
            digests['shardsPlan'] = sha256(plan_bytes).hexdigest()
        for path in args.shards:
            raw = path.read_bytes()
            record_digest('shards', raw)
            evidence.shards_report(parse(raw), snapshot, plan_dir=args.shards_plan)
        for path in args.print_receipts:
            raw = path.read_bytes()
            record_digest('print', raw)
            evidence.print_receipt(parse(raw), snapshot)
        for path in args.test262:
            raw = path.read_bytes()
            record_digest('test262', raw)
            evidence.test262_receipt(parse(raw), snapshot)
        for path in args.manual:
            raw = path.read_bytes()
            record_digest('manual', raw)
            evidence.manual_audit(parse(raw), snapshot)
        for audit_path, evidence_dir in args.manual_evidence:
            raw = audit_path.read_bytes()
            record_digest('manual', raw)
            evidence.manual_audit(parse(raw), snapshot, evidence_dir=evidence_dir)
        for path in args.wdspec:
            raw = path.read_bytes()
            record_digest('wdspec', raw)
            evidence.wdspec_receipt(parse(raw), snapshot)
        for path in args.aamtest:
            raw = path.read_bytes()
            record_digest('aamtest', raw)
            evidence.aamtest_receipt(parse(raw), snapshot)
    # Canonicalize ordering so repeated or reordered inputs never change digests.
    canonical = {}
    for key, value in sorted(digests.items()):
        if isinstance(value, list):
            if key == 'pair':
                canonical[key] = sorted(
                    {json.dumps(item, sort_keys=True): item for item in value}.values(),
                    key=lambda item: (item['results'], item['summary']))
            else:
                canonical[key] = sorted(set(value))
        else:
            canonical[key] = value
    return canonical


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('directory', type=Path, help='new output directory')
    add_receipt_arguments(parser)
    args = parser.parse_args()
    if has_raw_inputs(args) != bool(args.snapshot):
        parser.error('provide --snapshot exactly when importing Surf pairs, archives or suite receipts')
    if args.shards_plan and not args.shards:
        parser.error('--shards-plan requires --shards')
    try:
        baseline, cases, details = inventory_full(args.manifest)
        evidence = Evidence(baseline['wpt'], baseline['manifestSha256'], cases, details)
        ingest(evidence, args)
        print(encode(export(args.directory, baseline, cases, evidence)).decode())
        for path in sorted(args.directory.iterdir()):
            print(sha256(path.read_bytes()).hexdigest(), path.name)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, BadZipFile) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
