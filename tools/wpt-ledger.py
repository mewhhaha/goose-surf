"""Publish a complete pinned WPT inventory, optionally joined to one Surf run."""
import argparse
from collections import Counter, defaultdict
from hashlib import file_digest, sha256
from io import BytesIO
import json
import math
from pathlib import Path
import posixpath
import re
import runpy
from urllib.parse import parse_qs, unquote, urlparse
from zipfile import BadZipFile, ZipFile

import manual_wpt

ROOT = Path(__file__).resolve().parents[1]
# Use the planner's v9 traversal, global names and independent fingerprints.
shards = runpy.run_path(str(ROOT / 'tools/wpt-shards.py'))
printing = runpy.run_path(str(ROOT / 'tools/print-ledger.py'))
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
AAM_APIS = ('atspi', 'axapi', 'uia', 'ia2')
SUBTEST_STATUSES = {'pass', 'fail', 'error', 'timeout', 'notrun', 'skip'}
JSSHELL_SUBTEST_STATUSES = {'pass', 'fail', 'timeout', 'notrun', 'precondition_failed', 'error'}
JSSHELL_HARNESS_CODES = {'OK': 0, 'ERROR': 1, 'TIMEOUT': 2, 'PRECONDITION_FAILED': 3}
JSSHELL_HARNESS_STATUSES = set(JSSHELL_HARNESS_CODES)
JSSHELL_STATUSES = {'pass', 'fail', 'timeout', 'harness_error', 'setup_error'}
JSSHELL_IDENTITY = {
    'environment': 'jsshell',
    'hasWindow': False,
    'hasDocument': False,
    'hasWindowCtor': False,
    'hasDocumentCtor': False,
    'hasWorkerGlobalScope': False,
    'hasDedicatedWorkerGlobalScope': False,
    'hasSharedWorkerGlobalScope': False,
    'hasServiceWorkerGlobalScope': False,
    'hasNavigator': False,
    'hasLocation': False,
    'hasFetch': False,
    'hasEventTarget': False,
    'hasAddEventListener': False,
    'selfIsGlobalThis': True,
    'globalProtoIsObjectProto': True,
    'globalIsWindow': False,
    'globalIsWorker': False,
    'globalIsShadowRealm': False,
    'globalIsJsshell': True,
}
TEST262_BOOTSTRAP = (
    '/resources/testharness.js',
    '/resources/testharnessreport.js',
    '/resources/test262/test262-reporter.js',
    '/resources/test262/test262-provider.js',
    '/third_party/test262/harness/assert.js',
    '/third_party/test262/harness/sta.js',
)
TEST262_RAW_BOOTSTRAP = (
    '/resources/testharness.js',
    '/resources/testharnessreport.js',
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


def finite(value):
    number = float(value)
    require(math.isfinite(number), 'invalid JSON number')
    return number


def parse(raw):
    return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid_number, parse_float=finite)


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


def resolve_jsshell_script(test_url, raw_script):
    require(isinstance(raw_script, str), f'invalid jsshell META script: {test_url}')
    trimmed = raw_script.strip()
    require(bool(trimmed), f'empty jsshell META script: {test_url}')
    require(not any(ord(c) < 0x20 or ord(c) == 0x7f for c in trimmed),
            f'control character in jsshell META script: {trimmed}')
    require('\\' not in trimmed and '#' not in trimmed, f'invalid jsshell META script path: {trimmed}')
    require(not re.match(r'^[A-Za-z][A-Za-z0-9+.-]*:', trimmed) and not trimmed.startswith('//'),
            f'non-relative jsshell META script unsupported: {trimmed}')
    path_part, sep, query_part = trimmed.partition('?')
    require(bool(path_part), f'empty jsshell META script pathname: {trimmed}')
    require(not re.search(r'%2f|%5c|%00', path_part, re.IGNORECASE),
            f'encoded separator in jsshell META script: {trimmed}')
    test_path = urlparse(test_url).path
    if path_part.startswith('/'):
        stack = []
        raw_segments = path_part[1:].split('/')
    else:
        stack = [p for p in posixpath.dirname(test_path).split('/') if p]
        raw_segments = path_part.split('/')
    for seg in raw_segments:
        decoded = unquote(seg)
        if decoded in ('', '.'):
            continue
        if decoded == '..':
            require(bool(stack), f'jsshell META script escapes WPT root: {trimmed}')
            stack.pop()
            continue
        require('/' not in decoded and '\\' not in decoded and '\x00' not in decoded,
                f'invalid jsshell META script segment: {trimmed}')
        stack.append(seg)
    require(bool(stack), f'jsshell META script resolves to root: {trimmed}')
    return '/' + '/'.join(stack) + (sep + query_part if sep else '')


def expected_jsshell_scripts(url, script_metadata):
    scripts = ['/resources/testharness.js']
    if script_metadata is not None:
        require(isinstance(script_metadata, list), f'invalid jsshell script_metadata: {url}')
        for pair in script_metadata:
            if isinstance(pair, list) and len(pair) == 2 and pair[0] == 'script':
                scripts.append(resolve_jsshell_script(url, pair[1]))
    scripts.append(url)
    return scripts


def inventory_full(path):
    baseline = parse((ROOT / 'tools/wpt-shards-baseline.json').read_bytes())
    pin = parse((ROOT / 'test/scorecard-manifest.json').read_bytes())['revisions']['wpt']
    raw = path.read_bytes()
    require(pin == baseline['wpt'], 'WPT pin mismatch')
    require(sha256(raw).hexdigest() == baseline['manifestSha256'], 'manifest digest mismatch')
    data = parse(raw)
    del raw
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
                global_name = shards['global_for'](source, url)
                cases[url] = {'url': url, 'type': kind, 'feature': feature, 'source': source,
                              'protocol': protocol(url), 'global': global_name}
                if kind in ('test262', 'visual', 'manual'):
                    details[url] = blob
                elif kind == 'testharness' and global_name == 'jsshell':
                    extras = variant[-1] if variant and isinstance(variant[-1], dict) else {}
                    require(extras.get('jsshell') is True, f'expected jsshell=true metadata: {url}')
                    details[url] = (blob, expected_jsshell_scripts(url, extras.get('script_metadata')))
                elif kind in ('reftest', 'print-reftest'):
                    details[url] = variant[1:]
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


def checked_path(path):
    require('..' not in path.parts and not path.is_symlink()
            and not any(p.is_symlink() for p in path.parents), f'invalid evidence path: {path}')
    return path


def child_path(directory, name):
    require(nonempty_text(name) and name not in ('.', '..') and '/' not in name
            and '\\' not in name, 'invalid evidence name')
    return checked_path(directory / name)


def check_attempt(obj, snapshot):
    for key in ('attempt', 'attempts'):
        require(positive(obj.get(key, 1)) and obj.get(key, 1) == 1, 'retry substitution')
    require(positive(obj.get('runAttempt', 1))
            and obj.get('runAttempt', snapshot['runAttempt']) == snapshot['runAttempt']
            and not any(obj.get(k) for k in ('retried', 'rerun', 'originalActual', 'synthetic')),
            'retry substitution or workflow attempt mismatch')


def webdriver_family(url):
    if url == '/infrastructure/webdriver/tests/test_load_file.py':
        return 'infrastructure'
    for folder, group in [('classic', 'classic'), ('bidi', 'bidi'), ('interop', 'interoperability')]:
        if url.startswith('/webdriver/tests/' + folder + '/'):
            return group
    raise ValueError('unknown WebDriver family: ' + url)


def verify_print_doc(doc, documents):
    require(isinstance(doc, dict) and hex_digest(doc.get('pdf')), 'invalid print PDF digest')
    pages = doc.get('pages')
    require(isinstance(pages, list) and bool(pages), 'missing print page metadata')
    require(set(doc) == {'pdf', 'count', 'pages'} and positive(doc['count'])
            and doc['count'] == len(pages) <= 64, 'print page count mismatch')
    for number, page in enumerate(pages, 1):
        require(isinstance(page, dict) and type(page.get('number')) is int and page['number'] == number
                and positive(page.get('width')) and positive(page.get('height'))
                and type(page.get('blank')) is bool and hex_digest(page.get('rgb')), 'invalid print page entry')
    require(documents.setdefault(doc['pdf'], doc) == doc, 'inconsistent pages for identical PDF')


def verify_print_pairs(row, test, link, comp, documents):
    ref = comp['ref']
    verify_print_doc(ref, documents)
    pairs = comp['pairs']
    require(isinstance(pairs, list), 'missing print page pairs')
    reported = iter(pairs)

    def compare(a, b, limits):
        pair = next(reported, None)
        require(isinstance(pair, dict), 'missing print page pair')
        expected = printing['compare_pages'](a, b, None)
        if expected['difference'] in ('geometry', 'count'):
            return expected
        same = a['rgb'] == b['rgb']
        require(not same or a['blank'] == b['blank'], 'print blank flag mismatch')
        if limits:
            maximum = pair.get('maxDifference')
            pixels = pair.get('totalPixels')
            require(type(maximum) is int and type(pixels) is int
                    and 0 <= maximum <= 255 and 0 <= pixels <= a['width'] * a['height']
                    and (maximum == 0) == (pixels == 0) == same, 'invalid print fuzzy metrics')
            expected.update(maxDifference=maximum, totalPixels=pixels)
            expected['difference'] = None
            if not all(lo <= n <= hi for (lo, hi), n in zip(limits, (maximum, pixels))):
                expected['difference'] = 'pixels'
            require(pair.get('difference') == expected['difference'], 'print fuzzy threshold mismatch')
        return expected

    expected = printing['comparison'](row, test['pages'], ref['pages'], link, compare)
    require(encode(pairs) == encode(expected['pairs']) and comp.get('status') == expected['status']
            and comp.get('reason') == expected.get('reason'), 'print comparison verdict mismatch')


def verify_print_result(url, refs, meta, result, version, documents):
    require(isinstance(result, dict), 'invalid print result')
    row = dict(url=url, refs=refs, meta=meta)
    status = result.get('status')
    require(status in PRINT_STATUS, f'unknown print status: {status}')
    support, expected_reason = printing['capability'](row, version)
    if version == 4:
        fields = {'status', 'reason'}
        if status in ('PASS', 'FAIL'):
            fields = {'status', 'test', 'comparisons'}
        if 'url' in result:
            fields.update(('url', 'feature', 'refs', 'meta'))
            require(result.get('feature') == url.rsplit('/', 1)[0], 'print feature mismatch')
        require(result.keys() == fields, 'unexpected print result fields')
    if support != 'supported':
        require(status == support.upper() and result.get('reason') == expected_reason,
                f'unsupported or malformed print URL credited: {url}')
        return PRINT_STATUS[status]
    require(status in ('PASS', 'FAIL', 'ERROR', 'TIMEOUT'), f'unexpected print status: {status}')
    if status in ('ERROR', 'TIMEOUT'):
        require(nonempty_text(result.get('reason')), f'missing print error reason: {url}')
        return PRINT_STATUS[status]
    verify_print_doc(result.get('test'), documents)
    if version == 2:
        verify_print_pairs(row, result['test'], refs[0], result, documents)
    else:
        comparisons = result.get('comparisons')
        require(isinstance(comparisons, list) and len(comparisons) == len(refs),
                f'incomplete print comparisons: {url}')
        for link, comp in zip(refs, comparisons, strict=True):
            require(isinstance(comp, dict) and comp.get('status') in ('PASS', 'FAIL'),
                    f'invalid print comparison: {url}')
            verify_print_pairs(row, result['test'], link, comp, documents)
        require(printing['verdict'](refs, comparisons) == status, f'print verdict mismatch: {url}')
    return PRINT_STATUS[status]


def verify_test262_row(row, extra_harness, execution='window'):
    status = row.get('status')
    require(status in TEST262_STATUS, f'unknown test262 status: {status}')
    require(execution in ('window', 'raw', 'worker', 'agent'), f'invalid test262 execution mode: {execution}')
    mode, path, negative = row.get('mode'), row.get('path'), row.get('negative')
    require(mode in ('script', 'strict', 'module') and isinstance(path, str) and path.endswith('.js'),
            'invalid test262 mode or path')
    suffix = '.test262-module.html' if mode == 'module' else ('.test262.strict.html' if mode == 'strict' else '.test262.html')
    require(row['url'] == '/' + path[:-3] + suffix, f"test262 wrapper mismatch: {row['url']}")
    trace = row['trace']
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
    if (not isinstance(child, dict) or child.get('started') is not True or resources
            or not isinstance(child_errors, list)
            or any(not isinstance(e, dict) or e.get('setup') is not False for e in child_errors)):
        require(status == 'harness_setup' and row.get('reason') == 'load-or-setup', 'test262 setup mismatch')
        return TEST262_STATUS[status]
    if execution == 'raw':
        require(not extra_harness, 'raw test262 row cannot require harness scripts')
        if not all(s in scripts for s in TEST262_RAW_BOOTSTRAP):
            require(status == 'harness_setup' and row.get('reason') == 'missing-harness', 'test262 harness mismatch')
            return TEST262_STATUS[status]
        if any(s.startswith(('/resources/test262/', '/third_party/test262/harness/'))
               for s in scripts + failed):
            require(status == 'harness_setup' and row.get('reason') == 'unexpected-raw-harness', 'test262 raw harness mismatch')
            return TEST262_STATUS[status]
    else:
        required = [*TEST262_BOOTSTRAP, *('/' + p for p in extra_harness)]
        if execution == 'agent':
            required.append('/resources/surf-agent.js')
        if not all(s in scripts for s in required):
            require(status == 'harness_setup' and row.get('reason') == 'missing-harness', 'test262 harness mismatch')
            return TEST262_STATUS[status]
        if execution in ('worker', 'agent'):
            worker_url = '/' + path[:-3] + '.test262-worker.js'
            if worker_url not in scripts:
                require(status == 'harness_setup' and row.get('reason') == 'missing-worker-bootstrap', 'test262 worker bootstrap mismatch')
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
    require({'observedPhase', 'observedType'} <= row.keys()
            and row['observedPhase'] == obs_phase and row['observedType'] == obs_type,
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
    if status == 'pass':
        require(nonzero == {'pass'}, 'subtest outcomes disagree with verdict')
    else:
        require('fail' in nonzero, 'subtest outcomes disagree with verdict')


def valid_jsshell_identity(identity):
    if not isinstance(identity, dict) or set(identity) != set(JSSHELL_IDENTITY):
        return False
    return all(identity[k] is v if isinstance(v, bool) else identity[k] == v
               for k, v in JSSHELL_IDENTITY.items())


def verify_jsshell_row(row, case, expected_detail):
    url = row['url']
    expected_blob, manifest_scripts = expected_detail
    require(row.get('source') == case['source'] and revision(row.get('blob'))
            and row['blob'] == expected_blob, f'jsshell source or blob mismatch: {url}')
    scripts = row.get('scripts')
    expected_scripts = row.get('expectedScripts')
    require(isinstance(scripts, list) and all(isinstance(s, str) and s.startswith('/') for s in scripts)
            and isinstance(expected_scripts, list)
            and all(isinstance(s, str) and s.startswith('/') for s in expected_scripts),
            f'invalid jsshell script list: {url}')
    require(expected_scripts == manifest_scripts, f'jsshell expectedScripts mismatch: {url}')
    assertions = row.get('assertions')
    require(isinstance(assertions, list), f'invalid jsshell assertions: {url}')
    computed = Counter()
    for item in assertions:
        require(isinstance(item, dict) and set(item) == {'name', 'status', 'message'}
                and nonempty_text(item.get('name'))
                and item.get('status') in JSSHELL_SUBTEST_STATUSES
                and (item.get('message') is None or isinstance(item.get('message'), str)),
                f'invalid jsshell assertion entry: {url}')
        computed[item['status']] += 1
    subtests = row.get('subtests')
    require(isinstance(subtests, dict) and all(type(v) is int and v > 0 for v in subtests.values())
            and subtests == dict(computed), f'jsshell subtest counts mismatch: {url}')
    uncaught = row.get('uncaughtErrors')
    require(isinstance(uncaught, list) and all(
        isinstance(e, dict) and set(e) == {'kind', 'message'}
        and e.get('kind') in ('error', 'unhandledrejection')
        and isinstance(e.get('message'), str) for e in uncaught),
        f'invalid jsshell uncaughtErrors: {url}')
    harness = row.get('harness')
    if harness is not None:
        require(isinstance(harness, dict) and set(harness) == {'status', 'statusName', 'message'}
                and type(harness.get('status')) is int
                and harness.get('statusName') in JSSHELL_HARNESS_STATUSES
                and harness['status'] == JSSHELL_HARNESS_CODES[harness['statusName']]
                and (harness.get('message') is None or isinstance(harness.get('message'), str)),
                f'invalid jsshell harness status: {url}')
    identity = row.get('identity')
    status = row.get('status')
    reason = row.get('reason')
    require(status in JSSHELL_STATUSES, f'invalid jsshell status: {status}')
    require(reason is None or isinstance(reason, str), f'invalid jsshell reason: {url}')

    if status == 'setup_error':
        require(nonempty_text(reason), f'missing jsshell setup_error reason: {url}')
        valid_id = valid_jsshell_identity(identity)
        require(not valid_id or harness is None or scripts != expected_scripts,
                f'complete jsshell run cannot report setup_error: {url}')
        return status

    if (status == 'timeout' and harness is None and identity is None
            and not assertions and not scripts and not uncaught and reason == 'timeout'):
        return status
    if (status == 'fail' and harness is None and identity is None
            and not assertions and not scripts and not uncaught and reason == 'engine-crashed'):
        return status

    require(valid_jsshell_identity(identity), f'invalid JS-shell execution identity: {url}')
    require(harness is not None, f'missing jsshell harness status: {url}')
    if uncaught:
        require(status == 'harness_error' and nonempty_text(reason),
                f'uncaught error must report harness_error: {url}')
        return status
    if harness['statusName'] == 'TIMEOUT':
        require(status == 'timeout' and nonempty_text(reason), f'jsshell timeout mismatch: {url}')
        return status
    if harness['statusName'] != 'OK':
        require(status == 'harness_error' and nonempty_text(reason),
                f'jsshell harness_error mismatch: {url}')
        return status
    require(scripts == expected_scripts, f'incomplete jsshell script execution: {url}')
    if not assertions:
        require(status == 'harness_error' and reason == 'no-assertions',
                f'empty jsshell assertions must report harness_error: {url}')
        return status
    nonzero = set(subtests)
    if nonzero == {'pass'}:
        require(status == 'pass' and reason is None, f'jsshell pass verdict mismatch: {url}')
    elif nonzero <= {'pass', 'timeout'}:
        require(status == 'timeout' and nonempty_text(reason), f'jsshell subtest timeout mismatch: {url}')
    else:
        require(status == 'fail' and reason is None, f'jsshell fail verdict mismatch: {url}')
    return status


class Evidence:
    """One tree and workflow run per export. Keep workflow and URL attempts distinct."""

    def __init__(self, pin, manifest_sha=None, cases=None, details=None):
        self.pin = pin
        self.manifest_sha = manifest_sha
        self.cases = cases
        self.details = details or {}
        self.references = {u: meta for u, meta in self.details.items()
                           if cases and cases[u]['type'] == 'reftest'}
        self.snapshot = None
        self.commit = None
        self.run_attempt = None
        self.engine = None
        self.legacy = False
        self.sources = {}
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
            require(not self.legacy, 'cannot mix legacy and current receipts')
            require(revision(data['commit']), 'invalid tested commit')
            if self.commit is None:
                self.commit = data['commit']
            require(data['commit'] == self.commit, 'mixed commits: write separate ledgers')
        if 'runAttempt' in data:
            require(positive(data['runAttempt']), 'invalid workflow attempt')
            if self.run_attempt is None:
                self.run_attempt = data['runAttempt']
            require(data['runAttempt'] == self.run_attempt, 'mixed workflow attempts')

    def check_metadata(self, obj, host):
        check_attempt(obj, dict(runAttempt=self.run_attempt))
        expected = dict(pin=self.pin, wpt=self.pin, manifestSha256=self.manifest_sha,
                        commit=self.commit, gitCommit=self.commit, tree=self.snapshot['tree'],
                        gitTree=self.snapshot['tree'], host=host, hostMode=host)
        for key, value in expected.items():
            require(obj.get(key, value) == value, f'report {key} mismatch')

    def check_build(self, build, host):
        require(isinstance(build, dict), 'invalid build metadata')
        require(host in HOSTS and build.get('hostMode') == host, 'build host mismatch')
        require(build.get('gitCommit') == self.commit, 'tested commit mismatch')
        self.check_metadata(build, host)
        engine = build.get('ksEngineSha256')
        host_sha = build.get('hostSha256')
        lib_sha = build.get('ksEngineLibrarySha256')
        require(hex_digest(engine) and hex_digest(host_sha), 'invalid build artifact hashes')
        if self.engine is None:
            self.engine = engine
        require(engine == self.engine, 'mixed engine builds')
        record = dict(gitCommit=self.commit, hostMode=host, ksEngineSha256=engine, hostSha256=host_sha)
        if 'ksEngineLibrarySha256' in build:
            require(hex_digest(lib_sha), 'invalid engine library hash')
            record['ksEngineLibrarySha256'] = lib_sha
        existing = self.builds.setdefault(host, {})
        for key, value in record.items():
            require(existing.setdefault(key, value) == value, f'mixed {host} host builds')

    def add(self, url, host, runAttempt, attempt, status):
        require(isinstance(url, str) and url.startswith('/') and not url.startswith('//'),
                'expected a root-relative WPT URL')
        require(host in HOSTS and status in STATUSES, 'invalid receipt host or status')
        require(positive(runAttempt) and (attempt is None or positive(attempt)), 'invalid attempt')
        self.reports[url, host][runAttempt, attempt].add(status)

    def normalized(self, data):
        fields = {'version', 'tree', 'run', 'pin', 'rows'}
        require(type(data['version']) is int and data['version'] in (1, 2)
                and isinstance(data['rows'], list), 'bad receipt envelope')
        if data['version'] == 1:
            require(self.commit is None, 'cannot mix legacy and current receipts')
            self.legacy = True
        else:
            fields.update(('commit', 'runAttempt', 'manifestSha256', 'builds', 'evidenceSha256', 'contentSha256'))
            require(data['manifestSha256'] == self.manifest_sha, 'receipt manifest mismatch')
            check_snapshot({k: data[k] for k in ('pin', 'tree', 'run', 'commit', 'runAttempt')})
        require(set(data) == fields, 'bad receipt envelope')
        self.identify(data)
        if not self.legacy:
            builds = data['builds']
            require(isinstance(builds, dict) and set(builds) <= set(HOSTS), 'invalid receipt builds')
            for host, build in builds.items():
                self.check_build(build, host)
            sources = data['evidenceSha256']
            self.merge_sources(sources)
            require(len(sources) > 1 and ('shards' in sources) == ('shardsPlan' in sources),
                    'incomplete receipt sources')
            payload = {k: v for k, v in data.items() if k != 'contentSha256'}
            require(sha256(encode(payload)).hexdigest() == data['contentSha256'],
                    'normalized receipt content mismatch')
        for row in data['rows']:
            require(isinstance(row, dict) and set(row) == {'url', 'host', 'runAttempt', 'attempt', 'status'},
                    'invalid normalized receipt')
            if not self.legacy:
                require(row['runAttempt'] == self.run_attempt, 'receipt workflow attempt mismatch')
                case = self.cases.get(row['url'])
                manual = case and case['type'] in ('manual', 'visual')
                if manual and row['status'] in ('pass', 'fail'):
                    require('manualEvidence' in sources, 'missing manual review evidence')
                require(row['host'] in builds or (manual and row['status'] == 'setup_error'),
                        'missing receipt host build')
            self.add(**row)

    def merge_sources(self, sources):
        require(isinstance(sources, dict) and 'snapshot' in sources, 'missing source digests')
        for key, value in sources.items():
            if key in ('snapshot', 'shardsPlan'):
                require(hex_digest(value) and self.sources.setdefault(key, value) == value,
                        f'incompatible {key} digest')
                continue
            require(key in ('pair', 'archive', 'shards', 'print', 'manual', 'manualEvidence',
                            'test262', 'wdspec', 'aamtest', 'jsshell') and isinstance(value, list) and value,
                    'bad receipt source')
            merged = {}
            for item in self.sources.get(key, []) + value:
                if key == 'pair':
                    require(set(item) == {'results', 'summary'} and all(map(hex_digest, item.values())),
                            'invalid pair digest')
                else:
                    require(hex_digest(item), 'invalid source digest')
                merged[encode(item)] = item
            self.sources[key] = [merged[k] for k in sorted(merged)]

    def pair(self, results, summary, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(isinstance(results, dict), 'expected a URL map')
        build = summary['build']
        host = build['hostMode']
        require(summary['suite'] == 'wpt' and host in HOSTS, 'expected Surf WPT summary')
        self.check_build(build, host)
        for obj in (summary, summary['manifest'], *results.values()):
            require(isinstance(obj, dict), 'invalid report metadata')
            self.check_metadata(obj, host)
            require(obj.get('run', snapshot['run']) == snapshot['run'], 'report run mismatch')
        require(summary['manifest']['ok'] is True and summary['manifest']['issues'] == [],
                'unverified suite manifest')
        coverage = summary['coverage']
        missing = coverage['missing']
        require(isinstance(missing, list) and len(set(missing)) == len(missing)
                and coverage['duplicates'] == [] and coverage['unexpected'] == []
                and coverage['ok'] is (not missing) and not set(missing).intersection(results),
                'ambiguous summary coverage')
        require(type(summary['total']) is int
                and isinstance(summary['actual'], dict)
                and all(positive(n) for n in summary['actual'].values())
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
            require(url not in self.cases or self.cases[url]['type'] in PRIMARY_TYPES[:3],
                    f'non-primary Surf URL: {url}')
            if url in self.references:
                links, metadata = self.references[url]
                # Legacy one-level pairs predate structured comparisons. Nested and
                # reference-specific passes have always required link evidence.
                if ('reftest' in result or any(target in self.references for target, _ in links)
                        or any(key for key, _ in metadata.get('fuzzy', []))):
                    # The first summaries did not say it.
                    origin = summary.get('wptHost', 'localhost' if host == 'native' else 'web-platform.test')
                    shards['check_reftest'](url, result, self.references, origin)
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
            for name in names:
                require('\\' not in name and ':' not in name and all(
                    part not in ('', '.', '..') for part in name.removesuffix('/').split('/')),
                    'invalid archive entry')
            require(all(info.external_attr >> 28 != 0xa for info in archive.infolist()),
                    'archive links unsupported')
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

    def shards_report(self, data, snapshot, plan, files):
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
            self.check_build(build, host)
        hosts = data['hosts']
        require(isinstance(hosts, dict) and set(hosts) == set(HOSTS), 'invalid shard hosts')

        require(sha256(files['plan.json']).hexdigest() == run['planSha256'], 'shard plan digest mismatch')
        modes = defaultdict(list)
        for case in plan['cases']:
            modes[case['type'], case['global'], case['protocol']].append(case)
        primary = [c for c in plan['cases'] if c['type'] in shards['RUNNER']]
        items = shards['plan_items'](plan)
        remaining = set(shard_names)
        for host in HOSTS:
            entry = plan['hosts'][host]
            selected = set()
            for shard in entry['shards']:
                name = shard['tests']
                if name in remaining:
                    remaining.remove(name)
                    selected.update(parse(files[name]))
            record = hosts[host]
            results = record['results']
            require(isinstance(results, dict) and selected == results.keys()
                    and selected.isdisjoint(entry['deferred']), f'shard coverage mismatch: {host}')
            require((host in builds) == bool(selected), f'unattributed shard build: {host}')

            def count(batch):
                return shards['totals'](batch, results, entry['deferred'])

            expected_modes = [{'type': t, 'global': g, 'protocol': p, **count(batch)}
                              for (t, g, p), batch in sorted(modes.items())]
            expected = dict(**count(plan['cases']), modes=expected_modes, runner=count(primary), results=results)
            # Compare JSON types too. Python equality treats True and 1 as identical.
            require(encode(record) == encode(expected), f'invalid shard mode or host totals: {host}')
            for url, res in results.items():
                self.check_metadata(res, host)
                require(res.get('url', url) == url, 'mismatched shard URL')
                actual = res['actual']
                require(actual in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH', 'ERROR', 'NOTRUN', 'SKIP'),
                        f'unknown shard status: {actual}')
                shards['check_shard_result'](url, res, items[url], self.references, host)
                self.add(url, host, snapshot['runAttempt'], 1, SURF[actual])
        require(not remaining, f'unknown shard names: {sorted(remaining)}')

    def print_receipt(self, data, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'print receipts require pinned inventory')
        require(isinstance(data, dict), 'invalid print receipt')
        version = data.get('version')
        require(type(version) is int and version in (2, 3, 4), 'unsupported print receipt version')
        require(data.get('pin') == self.pin and data.get('manifestSha256') == self.manifest_sha
                and type(data.get('dpi')) is int and data['dpi'] == 96
                and encode(data.get('paper')) == encode(printing['PAPER']),
                'print receipt identity or paper mismatch')
        check_attempt(data, snapshot)
        printing['verify_content'](data)
        documents = {}
        print_urls = {u for u, c in self.cases.items() if c['type'] == 'print-reftest'}

        if 'mode' in data or 'results' in data:
            require('snapshot' not in data and 'rows' not in data, 'ambiguous print receipt')
            host = data['mode']
            require(host in HOSTS, 'invalid print host')
            require(data.get('tree') == snapshot['tree'] and data.get('commit') == snapshot['commit'],
                    'print receipt tree or commit mismatch')
            self.check_metadata(data, host)
            self.check_build(data.get('build'), host)
            selection = data.get('selection')
            results = data.get('results')
            require(isinstance(selection, list) and bool(selection)
                    and len(set(selection)) == len(selection)
                    and isinstance(results, list) and len(results) == len(selection)
                    and [r.get('url') for r in results] == selection,
                    'incomplete or duplicate print selection')
            for res in results:
                self.check_metadata(res, host)
                url = res['url']
                require(url in print_urls, f'unexpected print URL: {url}')
                meta_pair = self.details[url]
                require(len(meta_pair) == 2, f'invalid print manifest metadata: {url}')
                refs, meta = meta_pair
                require(res.get('refs') == refs and encode(res.get('meta')) == encode(meta),
                        f'print receipt metadata mismatch: {url}')
                status = verify_print_result(url, refs, meta, res, version, documents)
                self.add(url, host, snapshot['runAttempt'], 1, status)
            return

        require('snapshot' in data and 'rows' in data, 'unrecognized print receipt structure')
        snap = data['snapshot']
        require(isinstance(snap, dict) and snap.get('tree') == snapshot['tree']
                and snap.get('commit') == snapshot['commit'], 'print ledger tree or commit mismatch')
        check_attempt(snap, snapshot)
        require(hex_digest(snap.get('engine')), 'missing print engine')
        hosts_meta = snap.get('hosts')
        require(isinstance(hosts_meta, dict) and bool(hosts_meta) and set(hosts_meta) <= set(HOSTS),
                'missing print ledger host metadata')
        for host, meta in hosts_meta.items():
            require(isinstance(meta, dict) and hex_digest(meta.get('sha256')), 'invalid print host snapshot')
            self.check_metadata(meta, host)
            self.check_build(meta.get('build'), host)
            require(snap['engine'] == meta['build']['ksEngineSha256'], 'print ledger engine mismatch')
        selection = snap.get('selection')
        require(isinstance(selection, list) and bool(selection) and len(set(selection)) == len(selection)
                and set(selection) <= print_urls, 'incomplete or duplicate print ledger selection')
        selected = set(selection)
        rows = data['rows']
        require(isinstance(rows, list), 'invalid print ledger rows')
        seen = set()
        totals = {h: Counter() for h in hosts_meta}
        capabilities = Counter()
        for row in rows:
            require(isinstance(row, dict), 'invalid print row')
            check_attempt(row, snapshot)
            url = row.get('url')
            require(url in print_urls and url not in seen, f'duplicate or unknown print row: {url}')
            seen.add(url)
            meta_pair = self.details[url]
            require(len(meta_pair) == 2, f'invalid print manifest metadata: {url}')
            refs, meta = meta_pair
            require(row.get('refs') == refs and encode(row.get('meta')) == encode(meta), f'print row metadata mismatch: {url}')
            support, reason = printing['capability'](row, version)
            capabilities[support] += 1
            if version == 4:
                require('support' in row and 'reason' in row and 'print_capability' not in row,
                        'missing or ambiguous print capability')
            require(row.get('support', support) == support and row.get('reason', reason) == reason,
                    'print capability mismatch')
            receipts = row.get('receipts')
            require(isinstance(receipts, dict), 'invalid print row receipts')
            if url not in selected:
                require(not receipts, f'unselected print URL has receipt: {url}')
                continue
            require(set(receipts) == set(hosts_meta), f'incomplete print host receipts: {url}')
            for host, res in receipts.items():
                self.check_metadata(res, host)
                status = verify_print_result(url, refs, meta, res, version, documents)
                totals[host][res['status']] += 1
                self.add(url, host, snapshot['runAttempt'], 1, status)
        require(seen == print_urls, 'incomplete print ledger inventory')
        if version == 4:
            require('totals' in data, 'missing print capability totals')
        require(encode(data.get('totals', capabilities)) == encode(capabilities), 'print capability totals mismatch')
        for host, meta in hosts_meta.items():
            require(isinstance(meta.get('totals'), dict)
                    and all(type(v) is int for v in meta['totals'].values())
                    and meta['totals'] == dict(totals[host]), f'print ledger totals disagree: {host}')

    def receipt_pins(self):
        pins = parse((ROOT / 'tools/wpt-receipt-pins.json').read_bytes())
        require(pins['manifestSha256'] == self.manifest_sha, 'receipt pins differ from manifest')
        return pins

    def test262_receipt(self, data, snapshot, plan=None, plan_version=None):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'test262 receipts require pinned inventory')
        version = data.get('version') if isinstance(data, dict) else None
        require(isinstance(data, dict) and type(version) is int and version in (1, 2, 3), 'invalid test262 receipt')
        pins = self.receipt_pins()
        plan_key = f'planV{version}Sha256' if version > 1 else 'planSha256'
        require(plan_key in pins and data.get('planSha256') == pins[plan_key]
                and data.get('manifestSha256') == pins['manifestSha256']
                and data.get('vendor') == pins['vendor'],
                'test262 identity mismatch')
        host = data.get('host')
        require(host in HOSTS, 'invalid test262 host')
        build = data.get('build')
        require(isinstance(build, dict) and build.get('tree') == snapshot['tree'], 'test262 tree mismatch')
        self.check_build(build, host)
        self.check_metadata(data, host)
        require('attempt' in data, 'missing attempt in test262 receipt')
        require(data.keys() <= {'version', 'planSha256', 'manifestSha256', 'vendor', 'host', 'build',
                               'indexes', 'attempt', 'runAttempt', 'totals', 'rows'}, 'unexpected test262 fields')
        indexes = data.get('indexes')
        require(isinstance(indexes, list) and bool(indexes)
                and all(type(i) is int and i >= 0 for i in indexes)
                and len(set(indexes)) == len(indexes), 'invalid test262 shard indexes')
        rows = data.get('rows')
        require(isinstance(rows, list) and rows, 'invalid test262 rows')
        if plan is not None:
            require(plan_version == version, 'test262 plan version mismatch')
            groups = plan
        else:
            groups_key = f'shardsV{version}' if version > 1 else 'shards'
            require(groups_key in pins, 'missing pinned test262 shards')
            groups = pins[groups_key]
        require(max(indexes) < len(groups), 'unknown test262 shard, supply --test262-plan')
        selected = [item for index in indexes for item in groups[index]]
        cohort_urls = {u for u, c in self.cases.items() if c['type'] == 'test262'}
        seen = set()
        counts = Counter()
        row_keys = {
            'wpt', 'type', 'url', 'host', 'path', 'blob', 'mode', 'negative', 'trace', 'observedPhase',
            'observedType', 'status', 'reason', 'runAttempt', 'attempt',
        }
        if version >= 2:
            row_keys.add('execution')
        for row in rows:
            require(isinstance(row, dict) and row.keys() <= row_keys, 'invalid test262 row')
            url = row.get('url')
            require(url in cohort_urls and url not in seen, f'duplicate or unknown test262 URL: {url}')
            seen.add(url)
            require(row.get('wpt') == self.pin and row.get('type') == 'test262' and row.get('host') == host
                    and revision(row.get('blob')), f'test262 row identity mismatch: {url}')
            require(row['blob'] == self.details[url], f'test262 source blob mismatch: {url}')
            self.check_metadata(row, host)
        require(len(selected) == len(rows), 'incomplete test262 shards')
        for row, spec in zip(rows, selected, strict=True):
            if len(spec) == 4:
                url, negative, unsupported, harness = spec
                execution = 'window'
            else:
                url, negative, unsupported, harness, execution = spec
            require(row['url'] == url and row['negative'] == negative, 'test262 selection or negative mismatch')
            if version >= 2:
                require(row.get('execution') == execution, 'test262 execution mode mismatch')
            require((row['status'] == 'unsupported') == bool(unsupported)
                    and (not unsupported or row['reason'] == unsupported), 'test262 exclusion mismatch')
            mapped = verify_test262_row(row, harness, execution)
            counts[row['status']] += 1
            self.add(url, host, snapshot['runAttempt'], 1, mapped)
        attempted = len(rows) - counts['unsupported']
        expected_totals = dict(
            cohort=len(cohort_urls), selected=len(rows), attempted=attempted,
            unrun=len(cohort_urls) - attempted, semanticDenominator=counts['pass'] + counts['fail'],
        )
        for key in TEST262_STATUS:
            expected_totals[key] = counts[key]
        require(isinstance(data.get('totals'), dict)
                and all(type(v) is int for v in data['totals'].values())
                and data['totals'] == expected_totals, 'test262 totals disagree')

    def _manual_record(self, url, kind, host, record, snapshot):
        require(url in self.cases and self.cases[url]['type'] == kind and kind in ('manual', 'visual'),
                f'unexpected manual or visual URL: {url}')
        require(host in HOSTS and isinstance(record, dict), 'invalid manual record')
        self.check_metadata(record, host)
        require('verdict' in record, 'missing manual verdict field')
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
        self.check_build(producer, host)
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
        card = record['card']
        for field in ('frames', 'checks'):
            values = card[field]
            require(isinstance(values, list) and values and all(map(nonempty_text, values))
                    and len(values) == len(set(values)), f'invalid manual {field}')
        require(nonempty_text(card['criterion']) and card['url'] in card['expectedResponses'],
                'missing manual criterion or responses')
        response = card['expectedResponses'][card['url']]
        require(response['status'] == 200 and type(response['status']) is int
                and response.get('blob', self.details[card['url']]) == self.details[card['url']],
                'manual response mismatch')
        planned = [*manual_wpt.CASES.values(), *((case['url'], case['checks'], case.get('frames', ['view']))
                                                 for batch in manual_wpt.BATCHES.values() for case in batch.values())]
        for url, checks, frames in planned:
            if card['url'] == url:
                require(card['checks'] == list(checks) and card['frames'] == list(frames),
                        'manual review card changed')
        files = set()
        if record['execution'] != 'no-result':
            files.add('attempt.json')
        if record['execution'] == 'executed':
            if card['kind'] == 'manual':
                require({'before', 'after'} <= set(card['frames']) and ('steps' in card or 'catVisibleBefore' in card['checks']),
                        'invalid manual capture card')
            files.update(name + '.png' for name in card['frames'])
        if record['state'] == 'reviewed':
            files.add('review.json')
        for name in files:
            child_path(folder, name)
        if folder.exists():
            require(files and {p.name for p in folder.iterdir()} == files
                    and all(p.is_file() for p in folder.iterdir()), f'manual file set changed: {key}')
        if files:
            attempt = parse((folder / 'attempt.json').read_bytes())
            require(attempt['execution'] == record['execution'] and encode(attempt['card']) == encode(card),
                    'manual attempt card mismatch')
            if record['execution'] == 'executed':
                require(encode(attempt['responses']) == encode(card['expectedResponses']),
                        'manual responses mismatch')
        audited = manual_wpt.audit(card, folder, expected_build=record.get('producer'))
        require(encode(audited) == encode(record), f'manual audit differs from evidence: {key}')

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
            check_attempt(data, snapshot)
            rows = data['rows']
            inventory = {url: dict(source=c['source'], kind=c['type']) for url, c in self.cases.items()
                         if c['type'] in ('manual', 'visual')}
            require(isinstance(rows, list) and len(rows) == len(inventory), 'invalid manual summary rows')
            reports = {}
            for row in rows:
                require(isinstance(row, dict), 'invalid manual summary row')
                url, kind, hosts = row.get('url'), row.get('kind'), row.get('hosts')
                require(isinstance(hosts, dict) and set(hosts) == set(HOSTS), 'invalid manual row hosts')
                for host in HOSTS:
                    key = (url, host)
                    require(key not in seen, f'duplicate manual URL: {url}')
                    seen.add(key)
                    status = self._manual_record(url, kind, host, hosts[host], snapshot)
                    require(status not in ('pass', 'fail'), 'human verdict requires --manual-evidence')
                    reports[key] = dict(hosts[host], card=dict(wpt=self.pin, manifestSha256=self.manifest_sha,
                                                              surf=surf, host=host, url=url, kind=kind))
                    if status is not None:
                        self.add(url, host, snapshot['runAttempt'], 1, status)
            require(encode(manual_wpt.summarize(inventory, reports)) == encode(data),
                    'manual summary totals or inventory mismatch')
            return

        if evidence_dir is not None:
            require(checked_path(evidence_dir).is_dir(), 'manual evidence path is not a directory')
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
            self.check_metadata(card, host)
            key = (url, host)
            require(key not in seen, f'duplicate manual URL: {url}')
            seen.add(key)
            status = self._manual_record(url, kind, host, record, snapshot)
            if evidence_dir is not None:
                self._verify_manual_dir(name, record, child_path(evidence_dir, name))
            else:
                require(status not in ('pass', 'fail'), 'human verdict requires --manual-evidence')
            if status is not None:
                self.add(url, host, snapshot['runAttempt'], 1, status)

    def wdspec_receipt(self, data, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'wdspec receipts require pinned inventory')
        require(isinstance(data, dict) and positive(data.get('version'))
                and data['version'] == 1 and data.get('type') == 'wdspec',
                'invalid wdspec receipt')
        require(data.get('wpt') == self.pin and data.get('manifestSha256') == self.manifest_sha
                and data.get('tree') == snapshot['tree'] and data.get('commit') == snapshot['commit'],
                'wdspec receipt identity mismatch')
        host = data.get('host')
        require(host in HOSTS, 'invalid wdspec host')
        self.check_build(data.get('build'), host)
        self.check_metadata(data, host)
        require('attempt' in data, 'missing attempt in wdspec receipt')
        runner = data.get('runner')
        require(runner in ('wptrunner-pytest', 'unsupported'),
                'only stock wptrunner-pytest can establish wdspec outcomes')
        rows = data.get('rows')
        require(isinstance(rows, list) and rows, 'invalid wdspec rows')
        require(data.keys() <= {'version', 'type', 'wpt', 'manifestSha256', 'tree', 'commit',
                               'host', 'build', 'attempt', 'runAttempt', 'rows', 'runner'},
                'unexpected wdspec fields')
        allowed = {'pass', 'fail', 'timeout', 'harness_error', 'setup_error',
                   'skipped', 'unsupported', 'incomplete'}
        seen = set()
        for row in rows:
            require(isinstance(row, dict) and row.keys() <= {
                'url', 'family', 'status', 'reason', 'subtests', 'attempt', 'runAttempt'},
                'invalid wdspec row')
            url = row.get('url')
            require(url in self.cases and self.cases[url]['type'] == 'wdspec' and url not in seen,
                    f'duplicate or unknown wdspec URL: {url}')
            seen.add(url)
            require(row.get('family') == webdriver_family(url), f'wdspec family mismatch: {url}')
            self.check_metadata(row, host)
            status = row.get('status')
            require(status in allowed, f'invalid wdspec status: {status}')
            require(status in ('pass', 'fail') or 'subtests' not in row, 'unexpected wdspec subtests')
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
        require(isinstance(data, dict) and positive(data.get('version'))
                and data['version'] == 1 and data.get('type') == 'aamtest',
                'invalid aamtest receipt')
        require(data.get('wpt') == self.pin and data.get('manifestSha256') == self.manifest_sha
                and data.get('tree') == snapshot['tree'] and data.get('commit') == snapshot['commit'],
                'aamtest receipt identity mismatch')
        host = data.get('host')
        require(host in HOSTS, 'invalid aamtest host')
        self.check_build(data.get('build'), host)
        self.check_metadata(data, host)
        require('attempt' in data, 'missing attempt in aamtest receipt')
        provider = data.get('provider')
        require(provider in ('none', *AAM_APIS),
                'only OS accessibility providers can establish aamtest outcomes')
        pins = self.receipt_pins()
        require(data.get('sourcesSha256', pins['sourcesSha256']) == pins['sourcesSha256'],
                'invalid aamtest sourcesSha256')
        rows = data.get('rows')
        require(isinstance(rows, list) and rows, 'invalid aamtest rows')
        require(data.keys() <= {'version', 'type', 'wpt', 'manifestSha256', 'tree', 'commit',
                               'host', 'build', 'attempt', 'runAttempt', 'rows', 'provider', 'sourcesSha256'},
                'unexpected aamtest fields')
        allowed = {'pass', 'fail', 'timeout', 'harness_error', 'setup_error',
                   'skipped', 'unsupported', 'incomplete', 'unavailable-platform-api'}
        seen = set()
        for row in rows:
            require(isinstance(row, dict) and row.keys() <= {
                'url', 'fixtures', 'status', 'reason', 'subtests', 'attempt', 'runAttempt'},
                'invalid aamtest row')
            url = row.get('url')
            require(url in self.cases and self.cases[url]['type'] == 'aamtest' and url not in seen,
                    f'duplicate or unknown aamtest URL: {url}')
            seen.add(url)
            fixtures = row.get('fixtures')
            require(isinstance(fixtures, list) and bool(fixtures)
                    and len(set(fixtures)) == len(fixtures)
                    and set(fixtures) == set(pins['fixtures'].get(url, ['atspi'])), f'invalid aamtest fixtures: {url}')
            self.check_metadata(row, host)
            status = row.get('status')
            require(status in allowed, f'invalid aamtest status: {status}')
            require(status in ('pass', 'fail') or 'subtests' not in row, 'unexpected aamtest subtests')
            if provider == 'none':
                require(status == 'unavailable-platform-api',
                        'unavailable platform API cannot supply aamtest outcomes')
            if status in ('pass', 'fail'):
                require(provider != 'none' and provider in fixtures,
                        f'platform provider does not apply to fixture: {url}')
                verify_subtests(row.get('subtests'), status)
            elif status in ('unsupported', 'setup_error', 'harness_error', 'skipped'):
                require(nonempty_text(row.get('reason')), f'missing aamtest reason: {url}')
            elif status == 'timeout':
                require(provider in fixtures, 'platform provider does not apply to fixture')
            elif status == 'unavailable-platform-api':
                require(provider not in fixtures and nonempty_text(row.get('reason')),
                        f'inconsistent unavailable-platform-api status: {url}')
            self.add(url, host, snapshot['runAttempt'], 1, status)

    def jsshell_receipt(self, data, snapshot):
        check_snapshot(snapshot)
        self.identify(snapshot)
        require(self.cases is not None, 'jsshell receipts require pinned inventory')
        require(isinstance(data, dict) and positive(data.get('version'))
                and data['version'] == 1 and data.get('type') == 'jsshell',
                'invalid jsshell receipt')
        require(data.get('wpt') == self.pin and data.get('manifestSha256') == self.manifest_sha
                and data.get('tree') == snapshot['tree'] and data.get('commit') == snapshot['commit'],
                'jsshell receipt identity mismatch')
        host = data.get('host')
        require(host in HOSTS, 'invalid jsshell host')
        self.check_build(data.get('build'), host)
        self.check_metadata(data, host)
        require('attempt' in data and positive(data.get('timeoutMs')),
                'missing attempt or timeoutMs in jsshell receipt')
        require(data.keys() <= {'version', 'type', 'wpt', 'manifestSha256', 'tree', 'commit',
                               'host', 'build', 'timeoutMs', 'attempt', 'runAttempt', 'totals', 'rows'},
                'unexpected jsshell fields')
        rows = data.get('rows')
        require(isinstance(rows, list) and rows, 'invalid jsshell rows')
        cohort_urls = {u for u, c in self.cases.items()
                       if c['type'] == 'testharness' and c['global'] == 'jsshell'}
        seen = set()
        counts = Counter()
        for row in rows:
            require(isinstance(row, dict) and row.keys() <= {
                'url', 'source', 'blob', 'scripts', 'expectedScripts', 'identity', 'harness',
                'subtests', 'assertions', 'uncaughtErrors', 'status', 'reason', 'attempt', 'runAttempt'},
                'invalid jsshell row')
            url = row.get('url')
            require(url in cohort_urls and url not in seen, f'duplicate or non-jsshell URL: {url}')
            seen.add(url)
            self.check_metadata(row, host)
            status = verify_jsshell_row(row, self.cases[url], self.details[url])
            counts[status] += 1
            self.add(url, host, snapshot['runAttempt'], 1, status)
        expected_totals = dict(cohort=len(cohort_urls), selected=len(rows))
        for key in ('pass', 'fail', 'timeout', 'harness_error', 'setup_error'):
            expected_totals[key] = counts[key]
        require(isinstance(data.get('totals'), dict)
                and all(type(v) is int for v in data['totals'].values())
                and data['totals'] == expected_totals, 'jsshell totals disagree')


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
        envelope = dict(evidence.snapshot, version=1, pin=evidence.pin)
        if evidence.commit is not None:
            envelope.update(version=2, manifestSha256=evidence.manifest_sha, commit=evidence.commit,
                            runAttempt=evidence.run_attempt, builds=evidence.builds,
                            evidenceSha256=evidence.sources)
            envelope['contentSha256'] = sha256(encode(dict(envelope, rows=rows))).hexdigest()
            summary.update(version=2, snapshot=dict(evidence.snapshot, commit=evidence.commit,
                           runAttempt=evidence.run_attempt, builds=evidence.builds))
        header = encode(envelope)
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
    receipts_path = checked_path(directory / 'receipts.json')
    if receipts_path.exists():
        raw_receipts = receipts_path.read_bytes()
        evidence.normalized(parse(raw_receipts))
        require(not evidence.legacy, 'legacy receipts cannot establish current-tree provenance')
    else:
        raw_receipts = None
    summary, digests, summary_bytes, receipts_bytes = render(baseline, cases, evidence)
    raw_summary = checked_path(directory / 'summary.json').read_bytes()
    parse(raw_summary)
    require(raw_summary == summary_bytes, 'ledger summary differs from replayed receipts')
    if receipts_bytes is None:
        require(raw_receipts is None, 'unexpected receipts.json without snapshot')
    else:
        require(raw_receipts == receipts_bytes, 'ledger receipts differ from canonical replay')
    # render() already streamed every canonical line into this digest.
    with checked_path(directory / 'coverage.jsonl').open('rb') as stream:
        require(file_digest(stream, 'sha256').hexdigest() == digests['coverage.jsonl'],
                'coverage.jsonl differs from replayed receipts')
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
                        help='validated print-ledger.py v2/v3/v4 host receipt or audited report JSON')
    parser.add_argument('--test262-plan', type=Path, help='pinned full plan for additional Test262 shards')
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
    parser.add_argument('--jsshell', type=Path, action='append', default=[],
                        help='validated wpt-jsshell.mjs host receipt JSON')


def has_raw_inputs(args):
    return bool(args.pair or args.archive or args.shards or args.print_receipts or args.test262
                or args.manual or args.manual_evidence or args.wdspec or args.aamtest or args.jsshell)


def ingest(evidence, args):
    digests = {}

    def record_digest(kind, raw):
        digests.setdefault(kind, []).append(sha256(raw).hexdigest())

    for path in args.receipts:
        raw = path.read_bytes()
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
        if args.shards:
            size, selection = 5, 'all'
            if args.shards_plan:
                raw = child_path(args.shards_plan, 'plan.json').read_bytes()
                supplied = parse(raw)
                size = supplied['size']
                require(positive(size), 'invalid shard size')
                selection = [case['url'] for case in supplied['cases']]
                del supplied, raw
            plan, files = shards['generate'](args.manifest, selection, size)
            if args.shards_plan:
                for path in args.shards_plan.iterdir():
                    require(not path.is_symlink() and path.is_file(), 'invalid shard file')
                shards['audit'](args.shards_plan, plan, files)
            digests['shardsPlan'] = sha256(files['plan.json']).hexdigest()
            for path in args.shards:
                raw = path.read_bytes()
                record_digest('shards', raw)
                evidence.shards_report(parse(raw), snapshot, plan, files)
            del plan, files
        for path in args.print_receipts:
            raw = path.read_bytes()
            record_digest('print', raw)
            evidence.print_receipt(parse(raw), snapshot)
        groups = None
        plan_version = None
        if args.test262_plan:
            raw = args.test262_plan.read_bytes()
            pins = evidence.receipt_pins()
            plan = parse(raw)
            plan_version = plan.get('version', 1)
            require(type(plan_version) is int and plan_version in (1, 2, 3), 'unsupported test262 plan version')
            plan_key = f'planV{plan_version}Sha256' if plan_version > 1 else 'planSha256'
            require(plan_key in pins and sha256(raw).hexdigest() == pins[plan_key],
                    'test262 plan digest mismatch')
            entries = {
                r['url']: (
                    r['url'], r['negative'], r['unsupported'],
                    [] if r.get('execution') == 'raw' else r['harness'][2:],
                    r.get('execution', 'window'),
                )
                for r in plan['rows']
            }
            groups = [[entries[u] for u in g['urls']] for g in plan['shards']]
            del plan, entries
        for path in args.test262:
            raw = path.read_bytes()
            record_digest('test262', raw)
            evidence.test262_receipt(parse(raw), snapshot, groups, plan_version)
        for path in args.manual:
            raw = checked_path(path).read_bytes()
            record_digest('manual', raw)
            evidence.manual_audit(parse(raw), snapshot)
        for audit_path, evidence_dir in args.manual_evidence:
            raw = checked_path(audit_path).read_bytes()
            record_digest('manualEvidence', raw)
            evidence.manual_audit(parse(raw), snapshot, evidence_dir=evidence_dir)
        for path in args.wdspec:
            raw = path.read_bytes()
            record_digest('wdspec', raw)
            evidence.wdspec_receipt(parse(raw), snapshot)
        for path in args.aamtest:
            raw = path.read_bytes()
            record_digest('aamtest', raw)
            evidence.aamtest_receipt(parse(raw), snapshot)
        for path in args.jsshell:
            raw = path.read_bytes()
            record_digest('jsshell', raw)
            evidence.jsshell_receipt(parse(raw), snapshot)
        evidence.merge_sources(digests)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('directory', type=Path, help='new output directory')
    add_receipt_arguments(parser)
    args = parser.parse_args()
    if has_raw_inputs(args) != bool(args.snapshot):
        parser.error('provide --snapshot exactly when importing Surf pairs, archives or suite receipts')
    if args.test262_plan and not args.test262:
        parser.error('--test262-plan requires --test262')
    if args.shards_plan and not args.shards:
        parser.error('--shards-plan requires --shards')
    try:
        baseline, cases, details = inventory_full(args.manifest)
        evidence = Evidence(baseline['wpt'], baseline['manifestSha256'], cases, details)
        ingest(evidence, args)
        print(encode(export(args.directory, baseline, cases, evidence)).decode())
        for path in sorted(args.directory.iterdir()):
            with path.open('rb') as stream:
                print(file_digest(stream, 'sha256').hexdigest(), path.name)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, BadZipFile) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
