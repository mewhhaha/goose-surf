"""Offline CLI controls. Pin a temporary inventory without a production bypass."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
seal_print = runpy.run_path(str(ROOT / 'tools/print-ledger.py'))['seal']
PIN = json.loads((ROOT / 'test/scorecard-manifest.json').read_bytes())['revisions']['wpt']
IDENTITY = dict(pin=PIN, run='123', tree='a' * 40)
SNAPSHOT = dict(IDENTITY, commit='b' * 40, runAttempt=1)
URLS = ['/html/a.any' + suffix for suffix in (
    '.html', '.worker.html', '.sharedworker.html', '.serviceworker.html', '.https.html',
    '.html?x=1&y=2', '.html?y=2&x=1', '.html?x=1&y=2#z', '.html?wpt_flags=h2',
    '.html?wpt_flags=https', '.html?wpt_flags=websocket-h3', '.html?x=%31&y=2')]
CSS = '/css/painting/visual.html'


def row(url=URLS[0], status='pass', host='node', attempt=1, runAttempt=1):
    return dict(url=url, host=host, status=status, attempt=attempt, runAttempt=runAttempt)


def seen(origin):
    # What test/wpt-transport.mjs records for a page.
    return dict(document=dict(origin=origin, protocol='http/1.1'), workers=[], sockets=[])


def summary(**changes):
    data = dict(suite='wpt', build=make_build('node'),
                manifest=dict(ok=True, issues=[]), once=True, retries=0, total=1, actual={'PASS': 1},
                coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]))
    return dict(data, **changes)


class Ledger(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ('tools/wpt-ledger.py', 'tools/wpt-shards.py', 'tools/print-ledger.py',
                     'tools/manual_wpt.py', 'tools/manual-wpt-batches.json',
                     'test/scorecard-manifest.json', 'test/wpt-sites.json'):
            (self.root / name).parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        self.pin(URLS)
        self.save('snapshot', SNAPSHOT)

    def save(self, name, data):
        (self.root / name).write_text(json.dumps(data))

    def pin(self, urls):
        items = {'testharness': {'html': {'a.any.js': ['hash', *([u[1:], {}] for u in urls)]}},
                 'support': {'img.png': ['hash', []]},
                 'visual': {'css': {'painting': {'visual.html': ['hash', [None, {}]]}}}}
        self.save('manifest', dict(version=9, url_base='/', items=items))
        n = len(urls)
        counts = dict(types={'testharness': [1, n, n], 'visual': [1, 1, 1], 'support': [1, 0, 0]},
                      areas={'html': n, 'css/painting': 1})
        self.save('tools/wpt-shards-baseline.json', dict(
            wpt=PIN, sourceFiles=3, allUrls=n+1, runnerUrls=n,
            manifestSha256=sha256((self.root / 'manifest').read_bytes()).hexdigest(),
            countsSha256=sha256((json.dumps(counts, sort_keys=True, indent=2)+'\n').encode()).hexdigest(),
            runnerSha256=sha256(''.join(u+'\n' for u in sorted(urls)).encode()).hexdigest(),
            missingReceipts=dict(node=n, native=n, either=n)))

    def receipts(self, *rows, name='input', **changes):
        self.save(name, dict(IDENTITY, version=1, rows=rows) | changes)

    def cli(self, *options, out='out', error=None):
        proc = subprocess.run([sys.executable, '-B', 'tools/wpt-ledger.py', 'manifest', out, *options],
                              cwd=self.root, capture_output=True, text=True)
        directory = self.root / out
        if error:
            self.assertEqual(proc.returncode, 2, proc.stderr)
            self.assertIn(error, proc.stderr)
            self.assertFalse(directory.exists())
            return
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.report = json.loads((directory / 'summary.json').read_bytes())
        self.totals = self.report['totals']['hosts']
        return directory

    def read_rows(self, *options, **kwargs):
        directory = self.cli(*options, **kwargs)
        rows = [json.loads(line) for line in (directory / 'coverage.jsonl').read_bytes().splitlines()]
        self.assertEqual([r['url'] for r in rows], sorted([CSS, *URLS]))
        return {r['url']: r for r in rows}

    def test_missing_reports(self):
        rows = self.read_rows()
        for host in ('node', 'native'):
            self.assertEqual(self.totals[host]['first'], {'unrun': 13})
            self.assertEqual(rows[CSS]['hosts'][host], dict(first='unrun', attempts=[]))
        self.assertEqual(self.report['features']['css/painting']['denominator'], 1)
        self.assertEqual(self.report['types']['testharness']['denominator'], 12)

    def test_exact_variants_and_all_statuses(self):
        statuses = ['pass', 'fail', 'harness_error', 'setup_error', 'skipped', 'unsupported',
                    'incomplete', 'timeout', 'pass', 'fail', 'unsupported', 'timeout']
        self.receipts(*(row(u, s) for u, s in zip(URLS, statuses)), row(CSS, 'fail', 'native'))
        rows = self.read_rows('--receipts', 'input')
        self.assertEqual([rows[u]['hosts']['node']['first'] for u in URLS], statuses)
        self.assertEqual([rows[u]['protocol'] for u in URLS],
                         ['http']*3 + ['https']*2 + ['http']*3 + ['h2', 'https', 'websocket-h3-https', 'http'])
        self.assertEqual([rows[u]['global'] for u in URLS[:4]],
                         ['window', 'dedicatedworker', 'sharedworker', 'serviceworker'])
        self.assertEqual(self.totals['node']['first'], Counter(statuses + ['unrun']))
        self.assertEqual(self.report['types']['visual']['hosts']['native']['first'], {'fail': 1})

    def test_conflict_and_retries(self):
        self.receipts(row(), row(status='fail'), row(attempt=2), row(URLS[1], attempt=2),
                      row(URLS[2], runAttempt=2), row(URLS[3], 'timeout'), row(URLS[3], attempt=2),
                      row(URLS[4], attempt=None), row(URLS[4], attempt=3, status='fail'))
        rows = self.read_rows('--receipts', 'input')
        self.assertEqual([rows[u]['hosts']['node']['first'] for u in URLS[:5]],
                         ['conflicting', 'incomplete', 'incomplete', 'timeout', 'incomplete'])
        self.assertEqual(rows[URLS[0]]['hosts']['node']['attempts'][0]['observed'], ['fail', 'pass'])
        self.assertEqual(self.totals['node']['retries'], {'pass': 4, 'fail': 1})
        self.assertEqual(self.totals['node']['unattributed'], {'pass': 1})
        self.assertNotIn('pass', self.totals['node']['first'])

    def test_order_and_aggregate_copies_do_not_change_bytes(self):
        records = [row(), row(URLS[3], 'fail'), row(status='timeout'), row(attempt=2)]
        self.receipts(*records)
        self.receipts(*reversed(records), name='other')
        a = self.cli('--receipts', 'input')
        b = self.cli('--receipts', 'other', '--receipts', 'input', out='copy')
        for path in a.iterdir():
            self.assertEqual(path.read_bytes(), (b/path.name).read_bytes())

    def test_identity_validation(self):
        self.receipts(row())
        for key, value in [('pin', 'f'*40), ('tree', 'c'*40), ('run', '124')]:
            self.receipts(row(), name='other', **{key: value})
            self.cli('--receipts', 'input', '--receipts', 'other', error='wpt-ledger.py: error')
        for field in [dict(attempt=True), dict(runAttempt=0), dict(host='chromium'),
                      dict(status='unrun'), dict(url='http://example.test/a')]:
            self.receipts(row(**field))
            self.cli('--receipts', 'input', error='wpt-ledger.py: error')

    def test_pin_digest_and_ambiguous_manifest(self):
        self.pin([URLS[0], URLS[0]])
        self.cli(error='ambiguous inventory URL')
        self.pin(URLS)
        path = self.root / 'manifest'
        path.write_bytes(path.read_bytes()+b' ')
        self.cli(error='digest mismatch')
        self.save('tools/wpt-shards-baseline.json', dict(wpt='f'*40))
        self.cli(error='pin mismatch')

    def test_duplicate_keys_at_any_depth(self):
        self.receipts(row())
        path = self.root / 'input'
        path.write_text(path.read_text().replace('"pass"', '"fail", "status":"pass"'))
        self.cli('--receipts', 'input', error='duplicate JSON key: status')
        self.save('summary', summary())
        path.write_text('{"/a":{"actual":"PASS"},"/a":{"actual":"FAIL"}}')
        self.cli('--snapshot', 'snapshot', '--pair', 'input', 'summary', error='duplicate JSON key: /a')

    def test_primary_receipt_requires_build_counts_and_primary_type(self):
        for url, change in [(CSS, {}), (URLS[0], dict(actual={'PASS': True})),
                            (URLS[0], dict(build=dict(hostMode='node', gitCommit=SNAPSHOT['commit']))),
                            (URLS[0], dict(manifest=dict(ok=True, issues=[], manifestSha256='0'*64))),
                            (URLS[0], dict(build=make_build('node', extra=dict(tree=SNAPSHOT['tree'],
                                                                              gitTree='0'*40))))]:
            with self.subTest(url=url, change=change):
                self.save('results', {url: dict(actual='PASS')})
                self.save('summary', summary(**change))
                self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary', error='wpt-ledger.py: error')

    def test_archive_entry_names(self):
        path = self.root / 'bad.zip'
        with ZipFile(path, 'w') as archive:
            archive.writestr('../summary.json', json.dumps(summary()))
        self.cli('--snapshot', 'snapshot', '--archive', path, sha256(path.read_bytes()).hexdigest(),
                 error='invalid archive entry')

    def test_nonfinite_json(self):
        parse = runpy.run_path(str(ROOT / 'tools/wpt-ledger.py'))['parse']
        for token in ('NaN', 'Infinity', '-Infinity', '1e9999'):
            with self.assertRaisesRegex(ValueError, 'invalid JSON number'):
                parse('{"nested":[' + token + ']}')

    def test_surf_pair_and_explicit_missing(self):
        data = {URLS[i]: {'actual': status} for i, status in enumerate(('ERROR', 'SETUP_ERROR', 'SKIP'))}
        self.save('results', data)
        self.save('summary', summary(total=3, actual={'ERROR': 1, 'SETUP_ERROR': 1, 'SKIP': 1},
                                     coverage=dict(ok=False, missing=[CSS], duplicates=[], unexpected=[])))
        self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary')
        self.assertEqual(self.totals['node']['first'],
                         dict(harness_error=1, setup_error=1, skipped=1, incomplete=1, unrun=9))

    def test_aggregate_retry_without_url_provenance(self):
        self.save('results', {URLS[1]: {'actual': 'PASS'}})
        self.save('summary', summary(once=False, retries=1))
        self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary')
        self.assertEqual(self.totals['node']['first'], dict(incomplete=1, unrun=12))
        self.assertEqual(self.totals['node']['unattributed'], {'pass': 1})

    def test_pair_verification(self):
        self.save('results', {URLS[1]: {'actual': 'PASS'}})
        for change in (dict(total=2), dict(manifest=dict(ok=False)), dict(actual={'FAIL': 1}),
                       dict(tree='b'*40), dict(build=dict(hostMode='node', gitCommit='c'*40))):
            self.save('summary', summary(**change))
            self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary', error='wpt-ledger.py: error')

    def test_cannot_relabel_a_retry_as_first(self):
        for extra in (dict(attempt=2), dict(runAttempt=2), dict(retried=True), dict(attempts=2),
                      dict(attempt=True), dict(runAttempt=True), dict(rerun=True),
                      dict(host='native'), dict(url=URLS[0])):
            self.save('results', {URLS[1]: dict(actual='PASS', **extra)})
            self.save('summary', summary())
            self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary', error='wpt-ledger.py: error')

    def test_second_workflow_attempt(self):
        self.save('snapshot', dict(SNAPSHOT, runAttempt=2))
        self.save('results', {URLS[1]: dict(actual='PASS')})
        self.save('summary', summary())
        self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary')
        self.assertEqual(self.totals['node']['first'], dict(incomplete=1, unrun=12))
        self.assertEqual(self.totals['node']['retries'], {'pass': 1})

    def test_zip_and_normalized_replay(self):
        with ZipFile(self.root/'reports.zip', 'w') as archive:
            for path in ('node.json', 'copy/results.json'):
                archive.writestr(path, json.dumps({URLS[1]: {'actual': 'PASS'}}))
            for path in ('node-summary.json', 'copy/summary.json'):
                archive.writestr(path, json.dumps(summary()))
            archive.writestr('other-summary.json', '{"suite":"playwright"}')
            archive.writestr('chromium-summary.json', '{"suite":"wpt","build":{"chromium":"example"}}')
        cmd = ('--snapshot', 'snapshot', '--archive', 'reports.zip')
        self.cli(*cmd, '0'*64, error='archive digest mismatch')
        first = self.cli(*cmd, sha256((self.root/'reports.zip').read_bytes()).hexdigest())
        self.assertEqual(self.totals['node']['first'], {'pass': 1, 'unrun': 12})
        second = self.cli('--receipts', 'out/receipts.json', out='again')
        for path in first.iterdir():
            self.assertEqual(path.read_bytes(), (second/path.name).read_bytes())

    def test_missing_zip_member_and_duplicate_summary_key(self):
        for content, error in [(json.dumps(summary()), 'missing archive report'),
                               ('{"suite":"wpt","suite":"other"}', 'duplicate JSON key')]:
            path = self.root/'bad.zip'
            with ZipFile(path, 'w') as archive:
                archive.writestr('node-summary.json', content)
            self.cli('--snapshot', 'snapshot', '--archive', 'bad.zip', sha256(path.read_bytes()).hexdigest(),
                     error=error)

    def test_unmatched_variant_cannot_supply_a_result(self):
        missing = row(URLS[0]+'?x=1')
        self.receipts(missing, missing)
        self.cli('--receipts', 'input')
        self.assertEqual(self.report['unmatched'], [missing])
        self.assertEqual(self.totals['node']['first'], dict(unrun=13))

    def test_fixed_denominators_at_scale(self):
        self.pin([f'/html/a.any.html?id={i}' for i in range(133633)])
        self.receipts(row(CSS), row(CSS, 'fail', 'native'))
        output = self.cli('--receipts', 'input')
        with (output/'coverage.jsonl').open('rb') as stream:
            self.assertEqual(sum(1 for _ in stream), 133634)
        for host in ('node', 'native'):
            self.assertEqual(self.totals[host]['first']['unrun'], 133633)
            for dimension in ('types', 'features'):
                groups = self.report[dimension].values()
                self.assertEqual(sum(g['denominator'] for g in groups), 133634)
                for group in groups:
                    self.assertEqual(sum(group['hosts'][host]['first'].values()), group['denominator'])


def make_build(host, commit=SNAPSHOT['commit'], engine='e'*64, host_sha=None, extra=None):
    data = dict(
        gitCommit=commit,
        hostMode=host,
        ksEngineSha256=engine,
        hostSha256=host_sha or ('1'*64 if host == 'node' else '2'*64),
    )
    if extra:
        data.update(extra)
    return data


def make_print_doc(seed='a'):
    return dict(
        pdf=sha256((seed + '-pdf').encode()).hexdigest(),
        count=1,
        pages=[dict(number=1, width=480, height=288, blank=False,
                    rgb=sha256((seed + '-rgb').encode()).hexdigest())],
    )


def make_t262_trace(src_url, *, parse_fail=False, mode='script', phase=None,
                    errors=(), report=0, outer=0, resources=(), problem=None):
    if problem is not None:
        return dict(problem=problem)
    scripts = [
        '/resources/testharness.js',
        '/resources/testharnessreport.js',
        '/resources/test262/test262-reporter.js',
        '/resources/test262/test262-provider.js',
        '/third_party/test262/harness/assert.js',
        '/third_party/test262/harness/sta.js',
    ]
    failed = []
    if parse_fail:
        failed.append(src_url)
    else:
        scripts.append(src_url)
    phases = [phase] if phase else ([] if mode != 'module' else ['evaluation'])
    return dict(
        reports=[report],
        completion=dict(status=0, tests=[['Test', outer]]),
        child=dict(started=True, errors=list(errors)),
        scripts=sorted(scripts),
        failed=sorted(failed),
        resources=list(resources),
        phases=phases,
    )


class UnifiedAllNineTypes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ('tools/wpt-ledger.py', 'tools/wpt-shards.py', 'tools/print-ledger.py',
                     'tools/manual_wpt.py', 'tools/manual-wpt-batches.json',
                     'test/scorecard-manifest.json', 'test/wpt-suite.mjs', 'test/wpt-sites.json'):
            (self.root / name).parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        self.urls = {
            'testharness': [
                '/dom/basic.html',
                '/dom/conflict.html',
                '/dom/variant.html?a=1&b=2',
                '/dom/variant.html?b=2&a=1',
            ],
            'reftest': ['/css/css-display/ref-ok.html', '/css/css-display/ref-fail.html'],
            'crashtest': ['/css/css-display/no-crash.html', '/css/css-display/do-crash.html'],
            'print-reftest': [
                '/css/css-page/ok-print.html',
                '/css/css-page/fuzzy-print.html',
                '/css/css-page/fail-print.html',
                '/infrastructure/reftest/testdriver-print.html',
            ],
            'wdspec': [
                '/webdriver/tests/classic/get_title/get.py',
                '/webdriver/tests/bidi/session/status/status.py',
                '/webdriver/tests/interop/shared_id_node.py',
                '/infrastructure/webdriver/tests/test_load_file.py',
            ],
            'visual': [
                '/css/CSS2/colors/color-applies-to-010.xht',
                '/css/CSS2/colors/color-pending.xht',
            ],
            'manual': [
                '/css/css-backgrounds/background-attachment-local.html',
                '/css/css-backgrounds/manual-pending.html',
                '/css/css-backgrounds/manual-blocked.html',
            ],
            'aamtest': [
                '/core-aam/aamtests/role/button.py',
                '/mathml-aam/aamtests/attribute/mmultiscripts.py',
            ],
            'test262': [
                '/infrastructure/test262/basic.test262.html',
                '/infrastructure/test262/negative-parse.test262.html',
                '/infrastructure/test262/basic-failure.test262.html',
                '/infrastructure/test262/setup-err.test262.html',
                '/infrastructure/test262/timeout.test262.html',
                '/third_party/test262/harness/assert.test262.html',
            ],
        }
        self.blobs = {
            url: sha256(url.encode()).hexdigest()[:40]
            for group in self.urls.values() for url in group
        }
        self.build_manifest()
        rows = self.make_test262_receipt()['rows']
        selected = [[r['url'], r['negative'], None, []] for r in rows]
        selected[-1][2] = 'harness-source'
        selected_v2 = [
            [rows[0]['url'], rows[0]['negative'], None, [], 'window'],
            [rows[1]['url'], rows[1]['negative'], None, [], 'raw'],
            [rows[2]['url'], rows[2]['negative'], None, [], 'worker'],
            [rows[3]['url'], rows[3]['negative'], None, [], 'window'],
            [rows[4]['url'], rows[4]['negative'], None, [], 'window'],
            [rows[5]['url'], rows[5]['negative'], 'harness-source', [], 'window'],
        ]
        self.save('tools/wpt-receipt-pins.json', dict(
            manifestSha256=self.manifest_sha, sourcesSha256='9'*64, vendor='d'*40,
            planSha256='f'*64, planV2Sha256='e'*64, shards=[selected], shardsV2=[selected_v2], fixtures={
                '/core-aam/aamtests/role/button.py': ['atspi', 'axapi', 'uia'],
                '/mathml-aam/aamtests/attribute/mmultiscripts.py': ['axapi'],
            }))
        self.save('snapshot.json', SNAPSHOT)

    def save(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = json.dumps(data).encode()
        path.write_bytes(raw)
        return path, sha256(raw).hexdigest()

    def build_manifest(self, refs=None):
        items = {'support': {'img.png': ['0'*40, []]}}
        for url in self.urls['testharness']:
            source = url.split('?')[0][1:]
            leaf = items.setdefault('testharness', {}).setdefault(source, [self.blobs[url]])
            leaf.append([None if url == '/' + source else url[1:], {}])
        for url in self.urls['reftest']:
            links = (refs or {}).get(url, [['/ref.html', '==']])
            items.setdefault('reftest', {})[url[1:]] = [self.blobs[url], [None, links, {}]]
        for url in self.urls['crashtest']:
            items.setdefault('crashtest', {})[url[1:]] = [self.blobs[url], [None, {}]]
        print_meta = {
            '/css/css-page/ok-print.html': ([['/ref.html', '==']], {}),
            '/css/css-page/fuzzy-print.html': ([['/ref.html', '==']], {'fuzzy': [[None, [[0, 2], [0, 5]]]]}),
            '/css/css-page/fail-print.html': ([['/ref.html', '==']], {}),
            '/infrastructure/reftest/testdriver-print.html': ([['/ref.html', '==']], {'testdriver': True}),
        }
        for url in self.urls['print-reftest']:
            refs, meta = print_meta[url]
            items.setdefault('print-reftest', {})[url[1:]] = [self.blobs[url], [None, refs, meta]]
        for kind in ('wdspec', 'visual', 'manual', 'aamtest'):
            for url in self.urls[kind]:
                items.setdefault(kind, {})[url[1:]] = [self.blobs[url], [None, {}]]
        for url in self.urls['test262']:
            src = url[1:].removesuffix('.test262.html') + '.js'
            items.setdefault('test262', {})[src] = [self.blobs[url], [url[1:], {}]]

        manifest_path, manifest_sha = self.save('manifest.json', dict(version=9, url_base='/', items=items))
        self.manifest_sha = manifest_sha
        all_urls = [u for group in self.urls.values() for u in group]
        runner = sorted(u for k in ('testharness', 'reftest', 'crashtest', 'print-reftest') for u in self.urls[k])
        types_counts = {'support': [1, 0, 0]}
        for k, group in self.urls.items():
            sources = len(items[k])
            types_counts[k] = [sources, len(group), len(group)]
        areas = Counter('/'.join(u.split('/')[1:3 if u.startswith('/css/') else 2]) for u in all_urls)
        counts = dict(types=types_counts, areas=dict(areas))
        self.save('tools/wpt-shards-baseline.json', dict(
            wpt=PIN,
            sourceFiles=sum(v[0] for v in types_counts.values()),
            allUrls=len(all_urls),
            runnerUrls=len(runner),
            manifestSha256=manifest_sha,
            countsSha256=sha256((json.dumps(counts, sort_keys=True, indent=2) + '\n').encode()).hexdigest(),
            runnerSha256=sha256(''.join(u + '\n' for u in runner).encode()).hexdigest(),
            missingReceipts=dict(node=len(runner), native=len(runner), either=len(runner)),
        ))

    def cli(self, *options, out='out', error=None):
        proc = subprocess.run([sys.executable, '-B', 'tools/wpt-ledger.py', 'manifest.json', out, *options],
                              cwd=self.root, capture_output=True, text=True)
        directory = self.root / out
        if error:
            self.assertEqual(proc.returncode, 2, proc.stderr)
            self.assertIn(error, proc.stderr)
            self.assertFalse(directory.exists())
            return None
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return directory

    def make_shards_plan_and_report(self, results_by_host=None):
        # Generate a real wpt-shards.py plan over our synthetic manifest.
        proc = subprocess.run([sys.executable, '-B', 'tools/wpt-shards.py', 'plan', 'manifest.json', 'all', 'plan', '--size', '2'],
                              cwd=self.root, capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        plan = json.loads((self.root / 'plan/plan.json').read_bytes())
        plan_sha = sha256((self.root / 'plan/plan.json').read_bytes()).hexdigest()
        results_by_host = results_by_host or {
            'node': {
                '/dom/conflict.html': {'actual': 'FAIL', 'theirs': 'PASS', 'reason': 'diff', 'pass': 0, 'failed': []},
                '/css/css-display/ref-ok.html': {'actual': 'PASS', 'theirs': 'PASS', 'reason': 'reftest [== 0px]', 'pass': 0, 'failed': []},
                '/css/css-display/ref-fail.html': {'actual': 'FAIL', 'theirs': 'PASS', 'reason': 'reftest [== 10px]', 'pass': 0, 'failed': []},
                '/css/css-display/no-crash.html': {'actual': 'PASS', 'theirs': 'PASS', 'reason': 'crashtest: loaded without crashing', 'pass': 0, 'failed': []},
                '/css/css-display/do-crash.html': {'actual': 'CRASH', 'theirs': 'PASS', 'reason': 'crashtest: crash', 'pass': 0, 'failed': []},
            },
            'native': {
                '/css/css-display/ref-ok.html': {'actual': 'PASS', 'theirs': 'PASS', 'reason': 'reftest [== 0px]', 'pass': 0, 'failed': []},
                '/css/css-display/ref-fail.html': {'actual': 'PASS', 'theirs': 'PASS', 'reason': 'reftest [== 0px]', 'pass': 0, 'failed': []},
            },
        }
        for host, rows in results_by_host.items():
            origin = 'http://' + plan['setup']['hosts'][host]['origin'] + ':8000'
            for url, row in rows.items():
                if url in self.urls['reftest']:
                    diff = 10 * int(row['actual'] == 'FAIL')
                    row['reftest'] = dict(media='', nested=False, comparisons=[{
                        'from': origin + url, 'to': origin + '/ref.html', 'rel': 'match', 'depth': 1,
                        'match': not diff, 'diffPixels': diff, 'totalPixels': 100, 'worstDelta': diff,
                        'fuzzy': None, 'refCached': False, 'reason': row['reason'],
                    }])
        chosen_shards = []
        hosts_out = {}
        builds = {}
        for host in ('node', 'native'):
            entry = plan['hosts'][host]
            transport = seen('http://' + plan['setup']['hosts'][host]['origin'] + ':8000')
            host_res = {}
            for shard in entry['shards']:
                urls = json.loads((self.root / 'plan' / shard['tests']).read_bytes())
                if any(u in results_by_host.get(host, {}) for u in urls):
                    chosen_shards.append(shard['tests'])
                    for u in urls:
                        host_res[u] = {**results_by_host[host].get(
                            u, {'actual': 'PASS', 'theirs': 'PASS', 'reason': None, 'pass': 1, 'failed': []}), 'transport': transport}
            if host_res:
                builds[host] = make_build(host)
            modes_map = {}
            for c in plan['cases']:
                modes_map.setdefault((c['type'], c['global'], c['protocol']), []).append(c)

            def calc(cases):
                counts = Counter(host_res[c['url']]['actual'] for c in cases if c['url'] in host_res)
                unsup = sum(1 for c in cases if c['url'] in entry['deferred'])
                tested = sum(counts[k] for k in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH'))
                return dict(denominator=len(cases), tested=tested, unrun=len(cases) - tested,
                            unsupported=unsup, firstAttempt=dict(counts))

            primary = [c for c in plan['cases'] if c['type'] in ('testharness', 'reftest', 'crashtest', 'print-reftest')]
            hosts_out[host] = dict(
                **calc(plan['cases']),
                runner=calc(primary),
                modes=[dict(type=t, global_=g, protocol=p, **calc(b)) for (t, g, p), b in sorted(modes_map.items())],
                results=host_res,
            )
            for m in hosts_out[host]['modes']:
                m['global'] = m.pop('global_')
        report = dict(errors={}, run=dict(planSha256=plan_sha, shards=chosen_shards, builds=builds), hosts=hosts_out)
        return self.save('shards-report.json', report)[0], report

    def make_print_receipt(self, host='node', version=3):
        results = [
            dict(url='/css/css-page/ok-print.html', feature='/css/css-page',
                 refs=[['/ref.html', '==']], meta={}, status='PASS', test=make_print_doc('t1'),
                 **(dict(ref=make_print_doc('t1'), pairs=[dict(testPage=1, refPage=1, difference=None)])
                    if version == 2 else
                    dict(comparisons=[dict(ref=make_print_doc('t1'), status='PASS',
                                           pairs=[dict(testPage=1, refPage=1, difference=None)])]))),
            dict(url='/css/css-page/fail-print.html', feature='/css/css-page',
                 refs=[['/ref.html', '==']], meta={}, status='FAIL', test=make_print_doc('t2'),
                 **(dict(ref=make_print_doc('r2'), pairs=[dict(testPage=1, refPage=1, difference='pixels')])
                    if version == 2 else
                    dict(comparisons=[dict(ref=make_print_doc('r2'), status='FAIL',
                                           pairs=[dict(testPage=1, refPage=1, difference='pixels')])]))),
            dict(url='/infrastructure/reftest/testdriver-print.html', feature='/infrastructure/reftest',
                 refs=[['/ref.html', '==']], meta={'testdriver': True},
                 **(dict(status='PASS', test=make_print_doc('td'),
                         comparisons=[dict(ref=make_print_doc('td'), status='PASS',
                                           pairs=[dict(testPage=1, refPage=1, difference=None)])])
                    if version == 4 else
                    dict(status='UNSUPPORTED', reason='testdriver'))),
        ]
        if version >= 3:
            results.insert(1, dict(
                url='/css/css-page/fuzzy-print.html', feature='/css/css-page',
                refs=[['/ref.html', '==']], meta={'fuzzy': [[None, [[0, 2], [0, 5]]]]}, status='PASS',
                test=make_print_doc('tf'),
                comparisons=[dict(ref=make_print_doc('rf'), status='PASS',
                                  pairs=[dict(testPage=1, refPage=1, difference=None,
                                              maxDifference=2, totalPixels=4)])]))
        paper = dict(width='5in', height='3in', printBackground=True, preferCSSPageSize=True,
                     margin=dict.fromkeys(('top', 'right', 'bottom', 'left'), '0.5in'))
        receipt = dict(
            version=version, pin=PIN, manifestSha256=self.manifest_sha,
            tree=SNAPSHOT['tree'], commit=SNAPSHOT['commit'], mode=host, run='print-local',
            dpi=96, paper=paper, build=make_build(host),
            selection=[r['url'] for r in results], results=results,
        )
        return seal_print(receipt)

    def make_test262_receipt(self, host='node'):
        rows = [
            dict(wpt=PIN, type='test262', url='/infrastructure/test262/basic.test262.html',
                 host=host, path='infrastructure/test262/basic.js',
                 blob=self.blobs['/infrastructure/test262/basic.test262.html'],
                 mode='script', negative=None,
                 trace=make_t262_trace('/infrastructure/test262/basic.js'),
                 observedPhase=None, observedType=None, status='pass'),
            dict(wpt=PIN, type='test262', url='/infrastructure/test262/negative-parse.test262.html',
                 host=host, path='infrastructure/test262/negative-parse.js',
                 blob=self.blobs['/infrastructure/test262/negative-parse.test262.html'],
                 mode='script', negative=dict(phase='parse', type='SyntaxError'),
                 trace=make_t262_trace('/infrastructure/test262/negative-parse.js', parse_fail=True,
                                       errors=[dict(setup=False, type='SyntaxError')]),
                 observedPhase='parse', observedType='SyntaxError', status='pass'),
            dict(wpt=PIN, type='test262', url='/infrastructure/test262/basic-failure.test262.html',
                 host=host, path='infrastructure/test262/basic-failure.js',
                 blob=self.blobs['/infrastructure/test262/basic-failure.test262.html'],
                 mode='script', negative=None,
                 trace=make_t262_trace('/infrastructure/test262/basic-failure.js',
                                       errors=[dict(setup=False, type='Test262Error')], report=1, outer=1),
                 observedPhase='runtime', observedType='Test262Error', status='fail', reason='assertion'),
            dict(wpt=PIN, type='test262', url='/infrastructure/test262/setup-err.test262.html',
                 host=host, path='infrastructure/test262/setup-err.js',
                 blob=self.blobs['/infrastructure/test262/setup-err.test262.html'],
                 mode='script', negative=None,
                 trace=make_t262_trace('/infrastructure/test262/setup-err.js', problem='navigation'),
                 status='harness_setup', reason='navigation'),
            dict(wpt=PIN, type='test262', url='/infrastructure/test262/timeout.test262.html',
                 host=host, path='infrastructure/test262/timeout.js',
                 blob=self.blobs['/infrastructure/test262/timeout.test262.html'],
                 mode='script', negative=None,
                 trace=make_t262_trace('/infrastructure/test262/timeout.js', problem='timeout'),
                 status='timeout'),
            dict(wpt=PIN, type='test262', url='/third_party/test262/harness/assert.test262.html',
                 host=host, path='third_party/test262/harness/assert.js',
                 blob=self.blobs['/third_party/test262/harness/assert.test262.html'],
                 mode='script', negative=None, trace=None, status='unsupported', reason='harness-source'),
        ]
        return dict(
            version=1, planSha256='f'*64, manifestSha256=self.manifest_sha, vendor='d'*40,
            host=host, build=make_build(host, extra=dict(tree=SNAPSHOT['tree'])),
            indexes=[0], attempt=1,
            totals=dict(cohort=6, selected=6, attempted=5, unrun=1, semanticDenominator=3,
                        **{'pass': 2, 'fail': 1, 'harness_setup': 1, 'timeout': 1, 'unsupported': 1}),
            rows=rows,
        )

    def make_manual_evidence(self):
        img1 = (ROOT / 'docs/rendering-examples/line-break-anywhere-001/goose.png').read_bytes()
        img2 = (ROOT / 'docs/rendering-examples/line-break-anywhere-001/goose-ref.png').read_bytes()
        # Extract PNG dimensions from IHDR (bytes 16..24) so viewport matches png_size().
        import struct
        w1, h1 = struct.unpack_from('>II', img1, 16)
        w2, h2 = struct.unpack_from('>II', img2, 16)
        surf = dict(gitCommit=SNAPSHOT['commit'], gitTree=SNAPSHOT['tree'])
        ev_root = self.root / 'manual-ev'
        ev_root.mkdir(exist_ok=True)
        audit_obj = {}

        def add_card(key, host, url, kind, frames, checks, state, verdict=None, reason=None):
            card = dict(host=host, surf=surf, wpt=PIN, manifestSha256=self.manifest_sha,
                        url=url, kind=kind, criterion='check', checks=list(checks),
                        frames=list(frames), expectedResponses={url: dict(status=200)})
            folder = ev_root / key
            folder.mkdir(exist_ok=True)
            if state == 'blocked':
                attempt = dict(card=card, execution='blocked', reason=reason)
                (folder / 'attempt.json').write_bytes(json.dumps(attempt).encode())
                audit_obj[key] = dict(card=card, execution='blocked', state='blocked', verdict=None, reason=reason)
                return
            prod = make_build(host, extra=dict(gitTree=SNAPSHOT['tree']))
            captures = {}
            for idx, name in enumerate(frames):
                raw_png = img1 if idx == 0 else img2
                w, h = (w1, h1) if idx == 0 else (w2, h2)
                (folder / (name + '.png')).write_bytes(raw_png)
                captures[name] = dict(sha256=sha256(raw_png).hexdigest(), viewport=[w, h], windowScroll=[0, 0])
                if kind == 'manual':
                    captures[name].update(target='#test-container', scrollTop=idx * 100)
            attempt = dict(card=card, execution='executed', status='manual-required', verdict=None,
                           producer=prod, responses={url: dict(status=200)}, captures=captures)
            att_bytes = json.dumps(attempt).encode()
            (folder / 'attempt.json').write_bytes(att_bytes)
            att_sha = sha256(att_bytes).hexdigest()
            rec = dict(card=card, execution='executed', state=state, verdict=verdict,
                       attemptSha256=att_sha, producer=prod)
            if state == 'reviewed':
                obs = {c: dict(met=(verdict == 'PASS'), note='checked ' + c) for c in checks}
                if kind == 'manual' and 'catVisibleBefore' in obs:
                    obs['catVisibleBefore']['met'] = True
                review = dict(kind='human', reviewer='reviewer-1', attemptSha256=att_sha,
                              observations=obs, verdict=verdict)
                rev_bytes = json.dumps(review).encode()
                (folder / 'review.json').write_bytes(rev_bytes)
                rec.update(reviewer='reviewer-1', reviewSha256=sha256(rev_bytes).hexdigest())
            audit_obj[key] = rec

        add_card('node-vis-pass', 'node', '/css/CSS2/colors/color-applies-to-010.xht', 'visual',
                 ['view'], ['greenText', 'greenBulletOnLeft'], 'reviewed', verdict='PASS')
        add_card('node-vis-pend', 'node', '/css/CSS2/colors/color-pending.xht', 'visual',
                 ['view'], ['greenText'], 'manual-required')
        add_card('node-man-fail', 'node', '/css/css-backgrounds/background-attachment-local.html', 'manual',
                 ['before', 'after'], ['catVisibleBefore', 'catScrolledOut'], 'reviewed', verdict='FAIL')
        add_card('node-man-pend', 'node', '/css/css-backgrounds/manual-pending.html', 'manual',
                 ['before', 'after'], ['catVisibleBefore', 'catScrolledOut'], 'manual-required')
        add_card('node-man-block', 'node', '/css/css-backgrounds/manual-blocked.html', 'manual',
                 ['before', 'after'], ['catVisibleBefore', 'catScrolledOut'], 'blocked', reason='missing display')
        return self.save('manual-audit.json', audit_obj)[0], ev_root, audit_obj

    def make_wdspec_receipt(self, host='node', runner='wptrunner-pytest'):
        rows = [
            dict(url='/webdriver/tests/classic/get_title/get.py', family='classic',
                 status='pass', subtests={'pass': 3}),
            dict(url='/webdriver/tests/bidi/session/status/status.py', family='bidi',
                 status='unsupported', reason='bidi unsupported'),
            dict(url='/infrastructure/webdriver/tests/test_load_file.py', family='infrastructure',
                 status='timeout'),
        ]
        if runner == 'unsupported':
            rows = [dict(url=r['url'], family=r['family'], status='unsupported', reason='runner unsupported')
                    for r in rows]
        return dict(
            version=1, type='wdspec', wpt=PIN, manifestSha256=self.manifest_sha,
            tree=SNAPSHOT['tree'], commit=SNAPSHOT['commit'], host=host,
            build=make_build(host), runner=runner, attempt=1, rows=rows,
        )

    def make_aamtest_receipt(self, host='node', provider='none'):
        if provider == 'none':
            rows = [
                dict(url='/core-aam/aamtests/role/button.py', fixtures=['atspi', 'axapi', 'uia'],
                     status='unavailable-platform-api', reason='headless host lacks OS accessibility provider'),
                dict(url='/mathml-aam/aamtests/attribute/mmultiscripts.py', fixtures=['axapi'],
                     status='unavailable-platform-api', reason='headless host lacks OS accessibility provider'),
            ]
        else:
            rows = [
                dict(url='/core-aam/aamtests/role/button.py', fixtures=['atspi', 'axapi', 'uia'],
                     status='pass', subtests={'pass': 4}),
                dict(url='/mathml-aam/aamtests/attribute/mmultiscripts.py', fixtures=['axapi'],
                     status='unavailable-platform-api', reason='axapi only on macOS'),
            ]
        return dict(
            version=1, type='aamtest', wpt=PIN, manifestSha256=self.manifest_sha,
            tree=SNAPSHOT['tree'], commit=SNAPSHOT['commit'], host=host,
            build=make_build(host), provider=provider, sourcesSha256='9'*64, attempt=1, rows=rows,
        )

    def fresh_evidence(self):
        module = runpy.run_path(str(self.root / 'tools/wpt-ledger.py'))
        baseline, cases, details = module['inventory_full'](self.root / 'manifest.json')
        return module['Evidence'](PIN, baseline['manifestSha256'], cases, details)

    def test_suite_attempt_types_and_retries(self):
        for flag, make, rows in [('wdspec', self.make_wdspec_receipt, 'rows'),
                                 ('aamtest', self.make_aamtest_receipt, 'rows'),
                                 ('test262', self.make_test262_receipt, 'rows'),
                                 ('print', self.make_print_receipt, 'results')]:
            for field, value in [('attempt', True), ('attempts', 1.0), ('runAttempt', 2), ('rerun', True)]:
                with self.subTest(flag=flag, field=field):
                    data = make()
                    data[rows][0][field] = value
                    with self.assertRaises(ValueError):
                        getattr(self.fresh_evidence(), flag + '_receipt')(data, SNAPSHOT)

    def test_normalized_replay_binds_snapshot_and_rows(self):
        outputs = []
        for attempt in (1, 2):
            snap = dict(SNAPSHOT, runAttempt=attempt)
            self.save('snap', snap)
            self.save('wd', self.make_wdspec_receipt())
            directory = self.cli('--snapshot', 'snap', '--wdspec', 'wd', out=f'out{attempt}')
            outputs.append(json.loads((directory / 'receipts.json').read_bytes()))
        current, retry = outputs
        self.assertEqual(current['version'], 2)
        self.assertEqual(current['builds'], dict(node=make_build('node')))
        evidence = self.fresh_evidence()
        evidence.normalized(current)
        with self.assertRaisesRegex(ValueError, 'workflow attempts'):
            evidence.normalized(retry)
        retry['rows'][0]['runAttempt'] = 1
        with self.assertRaisesRegex(ValueError, 'content mismatch'):
            self.fresh_evidence().normalized(retry)
        current['builds']['node'].pop('hostSha256')
        with self.assertRaisesRegex(ValueError, 'artifact hashes'):
            self.fresh_evidence().normalized(current)

    def test_print_pairs_match_rasters_and_all_selected_pages(self):
        for version in (2, 3, 4):
            for change in ('hash', 'geometry', 'page', 'missing', 'boolean'):
                data = self.make_print_receipt(version=version)
                row = data['results'][0]
                comp = row
                if version >= 3:
                    comp = row['comparisons'][0]
                comp['ref']['pdf'] = '8'*64
                if change == 'hash':
                    comp['ref']['pages'][0]['rgb'] = '7'*64
                elif change == 'geometry':
                    comp['ref']['pages'][0]['width'] += 1
                elif change == 'page':
                    comp['pairs'][0]['refPage'] = 2
                elif change == 'missing':
                    row['test']['count'] = 2
                    row['test']['pages'].append(dict(row['test']['pages'][0], number=2))
                else:
                    comp['pairs'][0]['testPage'] = True
                with self.subTest(version=version, change=change), self.assertRaises(ValueError):
                    self.fresh_evidence().print_receipt(seal_print(data), SNAPSHOT)
        for metrics in [dict(maxDifference=0, totalPixels=0), dict(totalPixels=1),
                        dict(maxDifference=1, totalPixels=9999999)]:
            data = self.make_print_receipt()
            pair = dict(testPage=1, refPage=1, difference=None, **metrics)
            data['results'][1]['comparisons'][0]['pairs'] = [pair]
            with self.assertRaisesRegex(ValueError, 'fuzzy metrics'):
                self.fresh_evidence().print_receipt(data, SNAPSHOT)

    def test_manual_review_requires_files_and_valid_viewport(self):
        _, directory, records = self.make_manual_evidence()
        with self.assertRaisesRegex(ValueError, 'requires --manual-evidence'):
            self.fresh_evidence().manual_audit(records, SNAPSHOT)
        record = records['node-vis-pass']
        folder = directory / 'node-vis-pass'
        frame = folder / 'view.png'
        backup = frame.rename(self.root / 'frame.png')
        frame.symlink_to(backup)
        with self.assertRaisesRegex(ValueError, 'invalid evidence path'):
            self.fresh_evidence().manual_audit(records, SNAPSHOT, directory)
        frame.unlink()
        backup.rename(frame)
        attempt = json.loads((folder / 'attempt.json').read_bytes())
        attempt['captures']['view']['windowScroll'] = [False, 0]
        _, record['attemptSha256'] = self.save(folder / 'attempt.json', attempt)
        with self.assertRaisesRegex(ValueError, 'viewport'):
            self.fresh_evidence().manual_audit(records, SNAPSHOT, directory)

    def test_pinned_test262_controls_and_platform_fixtures(self):
        for changes in (dict(negative=None), dict(observedPhase='runtime'), dict(observedType='Other')):
            data = self.make_test262_receipt()
            data['rows'][1].update(changes)
            with self.assertRaisesRegex(ValueError, 'mismatch'):
                self.fresh_evidence().test262_receipt(data, SNAPSHOT)
        data = self.make_test262_receipt()
        data['indexes'] = [1]
        with self.assertRaisesRegex(ValueError, 'unknown test262 shard'):
            self.fresh_evidence().test262_receipt(data, SNAPSHOT)
        data = self.make_aamtest_receipt(provider='atspi')
        data['rows'][0]['fixtures'] = ['atspi']
        with self.assertRaisesRegex(ValueError, 'fixtures'):
            self.fresh_evidence().aamtest_receipt(data, SNAPSHOT)
        for subtests in ({'notrun': 1}, {'skip': 1}, {'fail': True}):
            data = self.make_wdspec_receipt()
            data['rows'][0].update(status='fail', subtests=subtests)
            with self.assertRaisesRegex(ValueError, 'subtest'):
                self.fresh_evidence().wdspec_receipt(data, SNAPSHOT)

    def test_shard_plan_rebuilt_from_inventory(self):
        path, report = self.make_shards_plan_and_report()
        plan_file = self.root / 'plan/plan.json'
        plan = json.loads(plan_file.read_bytes())
        entry = plan['hosts']['node']
        entry['deferred'][next(iter(report['hosts']['node']['results']))] = 'other test type'
        _, report['run']['planSha256'] = self.save(plan_file, plan)
        self.save(path, report)
        self.cli('--snapshot', 'snapshot.json', '--shards', path, '--shards-plan', 'plan',
                 error='plan differs')

    def test_all_nine_manifest_types_and_all_twelve_statuses_with_replay(self):
        # Primary pair covers testharness (pass, conflict with shards, harness_error, skipped, incomplete missing)
        self.save('pair-res.json', {
            '/dom/basic.html': {'actual': 'PASS'},
            '/dom/conflict.html': {'actual': 'PASS'},
            '/dom/variant.html?a=1&b=2': {'actual': 'ERROR'},
            '/dom/variant.html?b=2&a=1': {'actual': 'SKIP'},
        })
        self.save('pair-sum.json', summary(
            build=make_build('node'), total=4,
            actual={'PASS': 2, 'ERROR': 1, 'SKIP': 1},
            coverage=dict(ok=False, missing=['/webdriver/tests/interop/shared_id_node.py'],
                          duplicates=[], unexpected=[]),
        ))
        shards_path, _ = self.make_shards_plan_and_report()
        print_node, _ = self.save('print-node.json', self.make_print_receipt('node', version=3))
        t262_node, _ = self.save('t262-node.json', self.make_test262_receipt('node'))
        manual_path, ev_dir, _ = self.make_manual_evidence()
        wd_node, _ = self.save('wd-node.json', self.make_wdspec_receipt('node'))
        aam_node, _ = self.save('aam-node.json', self.make_aamtest_receipt('node', provider='none'))

        args_a = [
            '--snapshot', 'snapshot.json',
            '--pair', 'pair-res.json', 'pair-sum.json',
            '--shards', str(shards_path), '--shards-plan', 'plan',
            '--print', str(print_node),
            '--test262', str(t262_node),
            '--manual-evidence', str(manual_path), str(ev_dir),
            '--wdspec', str(wd_node),
            '--aamtest', str(aam_node),
        ]
        out_a = self.cli(*args_a, out='unified-a')
        report = json.loads((out_a / 'summary.json').read_bytes())
        total_urls = sum(len(v) for v in self.urls.values())
        self.assertEqual(report['totals']['denominator'], total_urls)
        self.assertEqual(set(report['types']), set(self.urls))
        node_first = report['totals']['hosts']['node']['first']
        # Every single one of the 12 truthful statuses is present!
        expected_twelve = {
            'pass', 'fail', 'timeout', 'harness_error', 'setup_error', 'skipped',
            'unsupported', 'incomplete', 'manual-required', 'unavailable-platform-api',
            'conflicting', 'unrun',
        }
        rows_by_url = {json.loads(line)['url']: json.loads(line)
                       for line in (out_a / 'coverage.jsonl').read_bytes().splitlines()}
        self.assertEqual(rows_by_url['/dom/conflict.html']['hosts']['node']['first'], 'conflicting')
        self.assertEqual(rows_by_url['/dom/conflict.html']['hosts']['node']['attempts'][0]['observed'], ['fail', 'pass'])
        self.assertEqual(rows_by_url['/css/css-display/do-crash.html']['hosts']['node']['first'], 'fail')
        self.assertEqual(rows_by_url['/infrastructure/reftest/testdriver-print.html']['hosts']['node']['first'], 'unsupported')
        self.assertEqual(rows_by_url['/css/CSS2/colors/color-applies-to-010.xht']['hosts']['node']['first'], 'pass')
        self.assertEqual(rows_by_url['/css/CSS2/colors/color-pending.xht']['hosts']['node']['first'], 'manual-required')
        self.assertEqual(rows_by_url['/css/css-backgrounds/background-attachment-local.html']['hosts']['node']['first'], 'fail')
        self.assertEqual(rows_by_url['/css/css-backgrounds/manual-pending.html']['hosts']['node']['first'], 'manual-required')
        self.assertEqual(rows_by_url['/css/css-backgrounds/manual-blocked.html']['hosts']['node']['first'], 'setup_error')
        self.assertEqual(rows_by_url['/core-aam/aamtests/role/button.py']['hosts']['node']['first'], 'unavailable-platform-api')
        self.assertEqual(rows_by_url['/webdriver/tests/interop/shared_id_node.py']['hosts']['node']['first'], 'incomplete')
        self.assertEqual(rows_by_url['/dom/variant.html?a=1&b=2']['hosts']['node']['first'], 'harness_error')
        self.assertEqual(rows_by_url['/dom/variant.html?b=2&a=1']['hosts']['node']['first'], 'skipped')
        self.assertEqual(rows_by_url['/infrastructure/test262/timeout.test262.html']['hosts']['node']['first'], 'timeout')
        self.assertEqual(rows_by_url['/infrastructure/test262/setup-err.test262.html']['hosts']['node']['first'], 'setup_error')
        self.assertEqual(rows_by_url['/third_party/test262/harness/assert.test262.html']['hosts']['node']['first'], 'unsupported')
        # Union of node + native statuses covers all 12 statuses (native has unrun; node has all 11 receipt states).
        observed_all = set(node_first) | set(report['totals']['hosts']['native']['first'])
        self.assertEqual(observed_all, expected_twelve)
        for host in ('node', 'native'):
            self.assertEqual(sum(report['totals']['hosts'][host]['first'].values()), total_urls)
            for dim in ('types', 'features'):
                self.assertEqual(sum(g['denominator'] for g in report[dim].values()), total_urls)
                for group in report[dim].values():
                    self.assertEqual(sum(group['hosts'][host]['first'].values()), group['denominator'])

        # Byte-identical replay from normalized receipts.json AND reordered CLI arguments.
        out_replay = self.cli('--receipts', str(out_a / 'receipts.json'), out='unified-replay')
        args_b = [
            '--snapshot', 'snapshot.json',
            '--aamtest', str(aam_node),
            '--wdspec', str(wd_node),
            '--manual-evidence', str(manual_path), str(ev_dir),
            '--test262', str(t262_node),
            '--print', str(print_node),
            '--shards', str(shards_path), '--shards-plan', 'plan',
            '--pair', 'pair-res.json', 'pair-sum.json',
        ]
        out_b = self.cli(*args_b, out='unified-b')
        for path in out_a.iterdir():
            self.assertEqual(path.read_bytes(), (out_replay / path.name).read_bytes())
            self.assertEqual(path.read_bytes(), (out_b / path.name).read_bytes())

    def test_shards_validation_and_retry_rejection(self):
        shards_path, base = self.make_shards_plan_and_report()
        self.cli('--snapshot', 'snapshot.json', '--shards', str(shards_path), '--shards-plan', 'plan', out='ok')
        # Second workflow attempt must not establish first-attempt outcomes.
        self.save('snap2.json', dict(SNAPSHOT, runAttempt=2))
        out2 = self.cli('--snapshot', 'snap2.json', '--shards', str(shards_path), '--shards-plan', 'plan', out='retry-run')
        rep2 = json.loads((out2 / 'summary.json').read_bytes())
        self.assertNotIn('pass', rep2['totals']['hosts']['node']['first'])
        self.assertGreater(rep2['totals']['hosts']['node']['retries']['pass'], 0)
        self.assertGreater(rep2['totals']['hosts']['node']['first']['incomplete'], 0)

        # Tampered shard reports must fail.
        cases = [
            (dict(base, errors={'node-0000.json': 'failed'}), 'errors present'),
            (dict(base, run=dict(base['run'], planSha256='0'*64)), 'shard plan digest mismatch'),
            (dict(base, run=dict(base['run'], shards=base['run']['shards'] + [base['run']['shards'][0]])), 'duplicate'),
        ]
        for bad, msg in cases:
            p, _ = self.save('bad-shards.json', bad)
            self.cli('--snapshot', 'snapshot.json', '--shards', str(p), '--shards-plan', 'plan', out='bad', error=msg)

        # Retry substitution flag on an individual result entry must fail.
        retried = json.loads(json.dumps(base))
        first_url = next(iter(retried['hosts']['node']['results']))
        retried['hosts']['node']['results'][first_url]['retried'] = True
        p, _ = self.save('retried-shards.json', retried)
        self.cli('--snapshot', 'snapshot.json', '--shards', str(p), '--shards-plan', 'plan', out='bad2', error='retry substitution')

        # Negative mode counts / boolean counts must fail.
        neg = json.loads(json.dumps(base))
        neg['hosts']['node']['modes'][0]['firstAttempt']['PASS'] = -1
        p, _ = self.save('neg-shards.json', neg)
        self.cli('--snapshot', 'snapshot.json', '--shards', str(p), '--shards-plan', 'plan', out='bad3', error='invalid shard mode')

    def test_print_v2_v3_and_audited_report_validation(self):
        # v2 local receipt works and v3 audited report works.
        p2, _ = self.save('p2.json', self.make_print_receipt('node', version=2))
        self.cli('--snapshot', 'snapshot.json', '--print', str(p2), out='out-p2')
        p3 = self.make_print_receipt('node', version=3)
        p3_nat = self.make_print_receipt('native', version=3)
        rows = []
        for url in sorted(self.urls['print-reftest']):
            n_res = next(r for r in p3['results'] if r['url'] == url)
            nat_res = next(r for r in p3_nat['results'] if r['url'] == url)
            rows.append(dict(
                url=url, refs=n_res['refs'], meta=n_res['meta'],
                receipts=dict(
                    node={k: v for k, v in n_res.items() if k not in ('url', 'feature', 'refs', 'meta')},
                    native={k: v for k, v in nat_res.items() if k not in ('url', 'feature', 'refs', 'meta')},
                ),
            ))
        audited = dict(
            version=3, pin=PIN, manifestSha256=self.manifest_sha, dpi=96, paper=p3['paper'],
            snapshot=dict(
                tree=SNAPSHOT['tree'], commit=SNAPSHOT['commit'], engine='e'*64,
                selection=p3['selection'],
                hosts=dict(
                    node=dict(sha256='3'*64, build=make_build('node'), run='r1',
                              totals=dict(Counter(r['status'] for r in p3['results']))),
                    native=dict(sha256='4'*64, build=make_build('native'), run='r2',
                                totals=dict(Counter(r['status'] for r in p3_nat['results']))),
                ),
            ),
            rows=rows,
        )
        aud_path, _ = self.save('print-audited.json', audited)
        out_aud = self.cli('--snapshot', 'snapshot.json', '--print', str(aud_path), out='out-paud')
        rep = json.loads((out_aud / 'summary.json').read_bytes())
        self.assertEqual(rep['types']['print-reftest']['hosts']['node']['first'],
                         {'pass': 2, 'fail': 1, 'unsupported': 1})

        # Unsupported testdriver credited as PASS must fail.
        forged = json.loads(json.dumps(p3))
        forged['results'][-1].update(status='PASS', test=make_print_doc('x'),
                                     comparisons=[dict(ref=make_print_doc('y'), status='PASS',
                                                       pairs=[dict(testPage=1, refPage=1, difference=None)])])
        bad_p, _ = self.save('bad-print.json', forged)
        self.cli('--snapshot', 'snapshot.json', '--print', str(bad_p), out='bad-p', error='unsupported')

        # Fuzzy limit exceeded while claiming difference=None must fail.
        bad_fuzzy = json.loads(json.dumps(p3))
        bad_fuzzy['results'][1]['comparisons'][0]['pairs'][0]['maxDifference'] = 9
        bad_fp, _ = self.save('bad-fuzzy.json', bad_fuzzy)
        self.cli('--snapshot', 'snapshot.json', '--print', str(bad_fp), out='bad-fp', error='fuzzy threshold')

        # Verdict disagreeing with pairs must fail.
        bad_v = json.loads(json.dumps(p3))
        bad_v['results'][2]['status'] = 'PASS'
        bad_vp, _ = self.save('bad-v.json', bad_v)
        self.cli('--snapshot', 'snapshot.json', '--print', str(bad_vp), out='bad-vp', error='print verdict mismatch')

    def test_v4_digest_capability_and_verdict(self):
        for change in ('pdf', 'capability', 'count', 'status', 'inconsistent', 'feature'):
            data = self.make_print_receipt(version=4)
            row = data['results'][-1]
            if change == 'pdf':
                row['test']['pdf'] = '8'*64
            elif change == 'capability':
                row['print_capability'] = 'unsupported'
            elif change == 'count':
                row['test']['count'] = True
            elif change == 'status':
                data['results'][2]['status'] = 'PASS'
            elif change == 'inconsistent':
                for doc in (row['test'], row['comparisons'][0]['ref']):
                    doc['pdf'] = data['results'][0]['test']['pdf']
            else:
                row['feature'] = '/wrong'
            if change != 'pdf':
                seal_print(data)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.fresh_evidence().print_receipt(data, SNAPSHOT)

    def test_print_v4_testdriver_receipt_and_audited_report(self):
        p4_node = self.make_print_receipt('node', version=4)
        p4_native = self.make_print_receipt('native', version=4)
        p4n_path, _ = self.save('p4-node.json', p4_node)
        p4nat_path, _ = self.save('p4-native.json', p4_native)
        out_v4 = self.cli('--snapshot', 'snapshot.json', '--print', str(p4n_path), '--print', str(p4nat_path),
                          out='out-p4')
        rep = json.loads((out_v4 / 'summary.json').read_bytes())
        for host in ('node', 'native'):
            self.assertEqual(rep['types']['print-reftest']['hosts'][host]['first'], {'pass': 3, 'fail': 1})
        rows_by_url = {json.loads(line)['url']: json.loads(line)
                       for line in (out_v4 / 'coverage.jsonl').read_bytes().splitlines()}
        self.assertEqual(rows_by_url['/infrastructure/reftest/testdriver-print.html']['hosts']['node']['first'], 'pass')
        self.assertEqual(rows_by_url['/infrastructure/reftest/testdriver-print.html']['hosts']['native']['first'], 'pass')
        # Byte-identical replay from normalized v2 receipts.json.
        out_replay = self.cli('--receipts', str(out_v4 / 'receipts.json'), out='out-p4-replay')
        for p in out_v4.iterdir():
            self.assertEqual(p.read_bytes(), (out_replay / p.name).read_bytes())
        # v4 audited report also ingests cleanly.
        aud_rows = []
        for url in sorted(self.urls['print-reftest']):
            n_res = next(r for r in p4_node['results'] if r['url'] == url)
            nat_res = next(r for r in p4_native['results'] if r['url'] == url)
            aud_rows.append(dict(
                url=url, support='supported', reason=None, refs=n_res['refs'], meta=n_res['meta'],
                receipts=dict(
                    node={k: v for k, v in n_res.items() if k not in ('url', 'feature', 'refs', 'meta')},
                    native={k: v for k, v in nat_res.items() if k not in ('url', 'feature', 'refs', 'meta')},
                ),
            ))
        audited = dict(
            version=4, pin=PIN, manifestSha256=self.manifest_sha, dpi=96, paper=p4_node['paper'],
            snapshot=dict(
                tree=SNAPSHOT['tree'], commit=SNAPSHOT['commit'], engine='e'*64,
                selection=p4_node['selection'],
                hosts=dict(
                    node=dict(sha256='3'*64, build=make_build('node'), run='r1',
                              totals=dict(Counter(r['status'] for r in p4_node['results']))),
                    native=dict(sha256='4'*64, build=make_build('native'), run='r2',
                                totals=dict(Counter(r['status'] for r in p4_native['results']))),
                ),
            ),
            rows=aud_rows, totals={'supported': len(aud_rows)},
        )
        aud_path, _ = self.save('p4-audited.json', seal_print(audited))
        out_aud = self.cli('--snapshot', 'snapshot.json', '--print', str(aud_path), out='out-p4-aud')
        self.assertEqual(json.loads((out_aud / 'summary.json').read_bytes())['types']['print-reftest'],
                         rep['types']['print-reftest'])
        audited['rows'][-1]['support'] = 'unsupported'
        with self.assertRaisesRegex(ValueError, 'capability mismatch'):
            self.fresh_evidence().print_receipt(seal_print(audited), SNAPSHOT)
        # In v4, reporting UNSUPPORTED for testdriver-print.html must be rejected!
        bad_unsup = json.loads(json.dumps(p4_node))
        bad_unsup['results'][-1] = dict(
            url='/infrastructure/reftest/testdriver-print.html', feature='/infrastructure/reftest',
            refs=[['/ref.html', '==']], meta={'testdriver': True}, status='UNSUPPORTED', reason='testdriver',
        )
        bad_path, _ = self.save('p4-bad-unsup.json', seal_print(bad_unsup))
        self.cli('--snapshot', 'snapshot.json', '--print', str(bad_path), out='bad-p4-u',
                 error='unexpected print status')

    def test_test262_trace_and_integrity_rejection(self):
        base = self.make_test262_receipt('node')
        # Forged pass on a failing assertion trace must be rejected.
        forged = json.loads(json.dumps(base))
        forged['rows'][2]['status'] = 'pass'
        forged['rows'][2].pop('reason')
        forged['totals']['pass'] += 1
        forged['totals']['fail'] -= 1
        p, _ = self.save('t262-forged.json', forged)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p), out='bad-t1', error='verdict mismatch')

        # Retry attempt=2 must be rejected.
        retried = json.loads(json.dumps(base))
        retried['attempt'] = 2
        p, _ = self.save('t262-retry.json', retried)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p), out='bad-t2', error='retry substitution')

        # Source blob mismatch vs manifest must be rejected.
        bad_blob = json.loads(json.dumps(base))
        bad_blob['rows'][0]['blob'] = '0'*40
        p, _ = self.save('t262-blob.json', bad_blob)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p), out='bad-t3', error='source blob mismatch')

        # Duplicate URL variant in rows must be rejected.
        dup = json.loads(json.dumps(base))
        dup['rows'].append(dict(dup['rows'][0]))
        p, _ = self.save('t262-dup.json', dup)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p), out='bad-t4', error='duplicate or unknown')

    def test_test262_v2_raw_and_worker_validation(self):
        v2 = json.loads(json.dumps(self.make_test262_receipt('node')))
        v2['version'] = 2
        v2['planSha256'] = 'e' * 64
        execs = ['window', 'raw', 'worker', 'window', 'window', 'window']
        for row, ex in zip(v2['rows'], execs, strict=True):
            row['execution'] = ex
        # Raw row has zero harness scripts in trace.
        v2['rows'][1]['trace']['scripts'] = ['/resources/testharness.js', '/resources/testharnessreport.js']
        # Worker row includes its .test262-worker.js bootstrap script.
        v2['rows'][2]['trace']['scripts'].append('/infrastructure/test262/basic-failure.test262-worker.js')
        p_ok, _ = self.save('t262-v2-ok.json', v2)
        out = self.cli('--snapshot', 'snapshot.json', '--test262', str(p_ok), out='ok-v2')
        summary = json.loads((out / 'summary.json').read_bytes())
        self.assertEqual(summary['types']['test262']['hosts']['node']['first'],
                         {'fail': 1, 'pass': 2, 'setup_error': 1, 'timeout': 1, 'unsupported': 1})

        # Raw row with forbidden harness script injected must fail verification unless classified harness_setup.
        bad_raw = json.loads(json.dumps(v2))
        bad_raw['rows'][1]['trace']['scripts'].append('/third_party/test262/harness/assert.js')
        p_br, _ = self.save('t262-v2-bad-raw.json', bad_raw)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p_br), out='bad-v2-r', error='raw harness mismatch')

        bad_helper = json.loads(json.dumps(v2))
        bad_helper['rows'][1]['trace']['failed'].append('/third_party/test262/harness/propertyHelper.js')
        helper, _ = self.save('t262-v2-helper.json', bad_helper)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(helper), out='bad-v2-h', error='raw harness mismatch')

        # Worker row missing .test262-worker.js must fail verification unless classified harness_setup.
        bad_worker = json.loads(json.dumps(v2))
        bad_worker['rows'][2]['trace']['scripts'].remove('/infrastructure/test262/basic-failure.test262-worker.js')
        p_bw, _ = self.save('t262-v2-bad-worker.json', bad_worker)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p_bw), out='bad-v2-w', error='worker bootstrap mismatch')

        # Wrong execution mode must be rejected.
        bad_exec = json.loads(json.dumps(v2))
        bad_exec['rows'][1]['execution'] = 'window'
        p_be, _ = self.save('t262-v2-bad-exec.json', bad_exec)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p_be), out='bad-v2-e', error='execution mode mismatch')

        # v2 receipt referencing v1 planSha256 must be rejected.
        bad_pin = json.loads(json.dumps(v2))
        bad_pin['planSha256'] = 'f' * 64
        p_bp, _ = self.save('t262-v2-bad-pin.json', bad_pin)
        self.cli('--snapshot', 'snapshot.json', '--test262', str(p_bp), out='bad-v2-p', error='identity mismatch')

    def test_manual_and_visual_evidence_rejection(self):
        manual_path, ev_dir, audit_obj = self.make_manual_evidence()
        # Pending manual-required claiming verdict PASS must fail.
        bad = json.loads(json.dumps(audit_obj))
        bad = {'node-vis-pend': bad['node-vis-pend']}
        bad['node-vis-pend']['verdict'] = 'PASS'
        p, _ = self.save('bad-man.json', bad)
        self.cli('--snapshot', 'snapshot.json', '--manual', str(p), out='bm1', error='cannot supply verdict')

        # Reviewed claiming PASS without reviewer must fail.
        bad2 = json.loads(json.dumps(audit_obj))
        bad2['node-vis-pass']['reviewer'] = '   '
        p, _ = self.save('bad-man2.json', bad2)
        self.cli('--snapshot', 'snapshot.json', '--manual', str(p), out='bm2', error='human reviewer')

        # Tampered PNG on disk must fail --manual-evidence.
        png_path = ev_dir / 'node-vis-pass/view.png'
        orig_png = png_path.read_bytes()
        png_path.write_bytes(orig_png[:-1] + bytes([orig_png[-1] ^ 1]))
        self.cli('--snapshot', 'snapshot.json', '--manual-evidence', str(manual_path), str(ev_dir),
                 out='bm3', error='changed PNG')
        png_path.write_bytes(orig_png)

    def test_wdspec_and_aamtest_strict_validation(self):
        # Accept stock wptrunner-pytest and OS provider atspi (with axapi-only remaining unavailable-platform-api).
        wd_p, _ = self.save('wd-ok.json', self.make_wdspec_receipt('node', runner='wptrunner-pytest'))
        aam_p, _ = self.save('aam-atspi.json', self.make_aamtest_receipt('node', provider='atspi'))
        out_ok = self.cli('--snapshot', 'snapshot.json', '--wdspec', str(wd_p), '--aamtest', str(aam_p), out='ok-wa')
        rep = json.loads((out_ok / 'summary.json').read_bytes())
        self.assertEqual(rep['types']['aamtest']['hosts']['node']['first'],
                         {'pass': 1, 'unavailable-platform-api': 1})
        self.assertEqual(rep['types']['wdspec']['hosts']['node']['first'],
                         {'pass': 1, 'unsupported': 1, 'timeout': 1, 'unrun': 1})

        # Reject local Classic smoke / CDP for wdspec, and reject unsupported runner claiming pass.
        for runner, msg in [('local-classic-smoke', 'stock wptrunner-pytest'),
                            ('cdp', 'stock wptrunner-pytest')]:
            p, _ = self.save('wd-bad.json', self.make_wdspec_receipt('node', runner=runner))
            self.cli('--snapshot', 'snapshot.json', '--wdspec', str(p), out='bw', error=msg)
        bad_unsup = self.make_wdspec_receipt('node', runner='wptrunner-pytest')
        bad_unsup['runner'] = 'unsupported'
        p, _ = self.save('wd-bad2.json', bad_unsup)
        self.cli('--snapshot', 'snapshot.json', '--wdspec', str(p), out='bw2', error='unsupported wdspec runner')
        # Reject wdspec pass with failing subtest.
        bad_sub = self.make_wdspec_receipt('node', runner='wptrunner-pytest')
        bad_sub['rows'][0]['subtests'] = {'pass': 2, 'fail': 1}
        p, _ = self.save('wd-bad3.json', bad_sub)
        self.cli('--snapshot', 'snapshot.json', '--wdspec', str(p), out='bw3', error='subtest outcomes disagree')

        # Reject CDP/classic provider or provider='none' claiming pass, or atspi claiming pass on axapi-only URL!
        for provider in ('cdp', 'classic'):
            bad_aam = self.make_aamtest_receipt('node', provider='atspi')
            bad_aam['provider'] = provider
            p, _ = self.save('aam-bad.json', bad_aam)
            self.cli('--snapshot', 'snapshot.json', '--aamtest', str(p), out='ba1', error='OS accessibility')
        bad_none = self.make_aamtest_receipt('node', provider='atspi')
        bad_none['provider'] = 'none'
        p, _ = self.save('aam-bad2.json', bad_none)
        self.cli('--snapshot', 'snapshot.json', '--aamtest', str(p), out='ba2', error='unavailable platform API')
        bad_mismatch = self.make_aamtest_receipt('node', provider='atspi')
        bad_mismatch['rows'][1] = dict(url='/mathml-aam/aamtests/attribute/mmultiscripts.py',
                                       fixtures=['axapi'], status='pass', subtests={'pass': 1})
        p, _ = self.save('aam-bad3.json', bad_mismatch)
        self.cli('--snapshot', 'snapshot.json', '--aamtest', str(p), out='ba3', error='does not apply')

    def test_reject_incompatible_trees_commits_and_mixed_engine_builds(self):
        p_ok, _ = self.save('p-ok.json', self.make_print_receipt('node'))
        t_ok, _ = self.save('t-ok.json', self.make_test262_receipt('node'))
        # Incompatible tree in test262 receipt
        bad_tree = self.make_test262_receipt('node')
        bad_tree['build']['tree'] = '9'*40
        p_bt, _ = self.save('t-bt.json', bad_tree)
        self.cli('--snapshot', 'snapshot.json', '--print', str(p_ok), '--test262', str(p_bt),
                 out='mx1', error='tree mismatch')
        # Incompatible engine binary hash between print (node) and test262 (native)
        bad_eng = self.make_test262_receipt('native')
        bad_eng['build']['ksEngineSha256'] = '9'*64
        p_be, _ = self.save('t-be.json', bad_eng)
        self.cli('--snapshot', 'snapshot.json', '--print', str(p_ok), '--test262', str(p_be),
                 out='mx2', error='mixed engine builds')
        # Incompatible host binary hash between two node receipts
        bad_host = self.make_test262_receipt('node')
        bad_host['build']['hostSha256'] = '8'*64
        p_bh, _ = self.save('t-bh.json', bad_host)
        self.cli('--snapshot', 'snapshot.json', '--print', str(p_ok), '--test262', str(p_bh),
                 out='mx3', error='mixed node host builds')
        # Incompatible normalized receipts tree combined with snapshot
        self.save('foreign-receipts.json', dict(version=1, pin=PIN, tree='c'*40, run=SNAPSHOT['run'], rows=[]))
        self.cli('--receipts', 'foreign-receipts.json', '--snapshot', 'snapshot.json',
                 '--test262', str(t_ok), out='mx4', error='mixed trees or runs')

    def test_nested_reftest_evidence_pair_and_v2_replay(self):
        # Verify Surf --pair receipts carrying nested reftest link comparisons and
        # cycle-rejected ERROR outcomes ingest into v2 receipts and replay identically.
        self.urls['reftest'].append('/mid.html')
        self.blobs['/mid.html'] = 'a' * 40
        self.build_manifest({'/css/css-display/ref-ok.html': [['/mid.html', '==']],
                             '/mid.html': [['/notref.html', '!=']],
                             '/css/css-display/ref-fail.html': [['/css/css-display/ref-fail.html', '==']]})
        pair_res = {
            '/css/css-display/ref-ok.html': {
                'actual': 'PASS', 'theirs': 'UNLISTED', 'pass': 0, 'failed': [],
                'reason': 'reftest [mismatch] [d1 match] byte-equal; [d2 mismatch] diff=67',
                'reftest': {
                    'rel': 'mismatch', 'href': 'http://web-platform.test:8000/notref.html',
                    'nested': True, 'fuzzy': None, 'diffPixels': 67, 'totalPixels': 480000,
                    'worstDelta': 255, 'refCached': False,
                    'comparisons': [
                        {'from': 'http://web-platform.test:8000/css/css-display/ref-ok.html',
                         'to': 'http://web-platform.test:8000/mid.html', 'rel': 'match',
                         'depth': 1, 'match': True, 'diffPixels': 0, 'worstDelta': 0},
                        {'from': 'http://web-platform.test:8000/mid.html',
                         'to': 'http://web-platform.test:8000/notref.html', 'rel': 'mismatch',
                         'depth': 2, 'match': True, 'diffPixels': 67, 'worstDelta': 255},
                    ],
                },
            },
            '/css/css-display/ref-fail.html': {
                'actual': 'ERROR', 'theirs': 'UNLISTED', 'pass': 0, 'failed': [],
                'reason': 'reftest [cycle] reftest cycle detected',
                'reftest': {
                    'rel': 'match', 'href': 'http://web-platform.test:8000/css/css-display/ref-fail.html',
                    'nested': True, 'fuzzy': None, 'diffPixels': 0, 'totalPixels': 0,
                    'worstDelta': 0, 'refCached': False,
                    'comparisons': [
                        {'from': 'http://web-platform.test:8000/css/css-display/ref-fail.html',
                         'to': 'http://web-platform.test:8000/css/css-display/ref-fail.html',
                         'rel': 'match', 'depth': 1, 'cycle': True, 'error': 'reftest cycle detected'},
                    ],
                },
            },
        }
        row = pair_res['/css/css-display/ref-ok.html']
        for link in row['reftest']['comparisons']:
            link.update(totalPixels=480000, fuzzy=None, refCached=False, reason='compared')
        p_res, _ = self.save('nested-node.json', pair_res)
        p_sum, _ = self.save('nested-node-summary.json', summary(
            total=2, actual={'PASS': 1, 'ERROR': 1},
            coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]),
        ))
        out1 = self.cli('--snapshot', 'snapshot.json', '--pair', str(p_res), str(p_sum), out='nested-v2')
        rec = json.loads((out1 / 'receipts.json').read_bytes())
        self.assertEqual(rec['version'], 2)
        self.assertEqual(rec['commit'], SNAPSHOT['commit'])
        self.assertEqual(
            {r['url']: r['status'] for r in rec['rows']},
            {'/css/css-display/ref-ok.html': 'pass', '/css/css-display/ref-fail.html': 'harness_error'},
        )
        row['reftest']['comparisons'].pop()
        self.save('nested-node.json', pair_res)
        self.cli('--snapshot', 'snapshot.json', '--pair', str(p_res), str(p_sum),
                 out='truncated', error='missing reftest link evidence')
        del row['reftest']
        self.save('nested-node.json', pair_res)
        self.cli('--snapshot', 'snapshot.json', '--pair', str(p_res), str(p_sum),
                 out='absent', error='missing reftest link evidence')
        out2 = self.cli('--receipts', str(out1 / 'receipts.json'), out='nested-v2-replay')
        for name in ('coverage.jsonl', 'summary.json', 'receipts.json'):
            self.assertEqual((out1 / name).read_bytes(), (out2 / name).read_bytes())

    def test_compact_shard_cannot_substitute_crash_or_print_results(self):
        _, report = self.make_shards_plan_and_report()
        for url, change, error in [
            ('/dom/conflict.html', {'actual': 'PASS', 'reason': 'crashtest: loaded without crashing'}, 'misrouted'),
            ('/dom/conflict.html', {'actual': 'PASS'}, 'harness assertions'),
            ('/css/css-display/ref-ok.html', {'media': 'print'}, 'non-screen media'),
            ('/css/css-display/no-crash.html', {'reason': 'crashtest: navigation failed HTTP 503'}, 'missing crashtest'),
            ('/css/css-display/no-crash.html', {'transport': seen('https://web-platform.test:8443')}, 'wrong transport'),
        ]:
            rows = json.loads(json.dumps(report['hosts']['node']['results']))
            if 'media' in change:
                rows[url]['reftest'].update(change)
            else:
                rows[url].update(change)
            mod = runpy.run_path(str(self.root / 'tools/wpt-shards.py'))
            plan, _ = mod['generate'](self.root / 'manifest.json', 'all', 2)
            bad = mod['build_report'](plan, report['run'], {'node': rows, 'native': report['hosts']['native']['results']})
            path, _ = self.save('bad-routing.json', bad)
            self.cli('--snapshot', 'snapshot.json', '--shards', str(path), '--shards-plan', 'plan',
                     out='bad-routing', error=error)

    def test_crashtest_shard_print_media_and_timeout_guards(self):
        self.urls['crashtest'].append('/css/css-page/crashtests/negative-margin-print.html')
        self.blobs['/css/css-page/crashtests/negative-margin-print.html'] = 'f' * 40
        self.build_manifest()
        plan_dir = self.root / 'crash-plan'
        shards_mod = runpy.run_path(str(self.root / 'tools/wpt-shards.py'))
        plan, files = shards_mod['generate'](self.root / 'manifest.json', 'all', 5)
        plan_dir.mkdir()
        for name, data in files.items():
            (plan_dir / name).write_bytes(data)
        p_url = '/css/css-page/crashtests/negative-margin-print.html'
        p_shard = next(s['tests'] for s in plan['hosts']['node']['shards']
                       if p_url in json.loads(files[s['tests']]))

        def make_report(actual, reason):
            row = {'actual': actual, 'theirs': 'UNLISTED', 'reason': reason, 'pass': 0, 'failed': [],
                   'transport': seen('http://web-platform.test:8000')}
            res = {'node': {p_url: row}, 'native': {}}
            run = dict(planSha256=sha256(files['plan.json']).hexdigest(),
                       shards=[p_shard], builds={'node': make_build('node')})
            return shards_mod['build_report'](plan, run, res)

        # Valid print-media crashtest PASS ingests and replays identically.
        ok_rep, _ = self.save('crash-ok.json', make_report('PASS', 'crashtest: loaded and printed without crashing'))
        out_ok = self.cli('--snapshot', 'snapshot.json', '--shards', str(ok_rep), '--shards-plan', str(plan_dir),
                          out='crash-v2')
        out_rep = self.cli('--receipts', str(out_ok / 'receipts.json'), out='crash-v2-replay')
        for name in ('coverage.jsonl', 'summary.json', 'receipts.json'):
            self.assertEqual((out_ok / name).read_bytes(), (out_rep / name).read_bytes())

        # Print crashtest PASS without print execution or timeout masquerading as PASS must be rejected.
        bad1, _ = self.save('crash-bad1.json', make_report('PASS', 'crashtest: loaded without crashing'))
        self.cli('--snapshot', 'snapshot.json', '--shards', str(bad1), '--shards-plan', str(plan_dir),
                 out='crash-b1', error='missing print-media crashtest')
        bad2, _ = self.save('crash-bad2.json', make_report('PASS', 'crashtest: test-wait never cleared'))
        self.cli('--snapshot', 'snapshot.json', '--shards', str(bad2), '--shards-plan', str(plan_dir),
                 out='crash-b2', error='missing print-media crashtest')


class JsShellLedger(unittest.TestCase):
    """Offline controls for --jsshell receipt validation and unified replay."""

    VALID_IDENTITY = {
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

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ('tools/wpt-ledger.py', 'tools/wpt-shards.py', 'tools/print-ledger.py',
                     'tools/manual_wpt.py', 'tools/manual-wpt-batches.json',
                     'tools/aam_wpt.py', 'tools/wpt-non-automatic.py',
                     'tools/wpt-conformance.py', 'test/scorecard-manifest.json', 'test/wpt-sites.json'):
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        self.js_urls = [
            '/wasm/jsapi/constructor/compile.any.js',
            '/wasm/jsapi/constructor/toStringTag.any.js',
            '/wasm/jsapi/esm-integration/exports.tentative.any.js',
            '/wasm/jsapi/memory/grow.any.js',
            '/wasm/jsapi/table/get-set.any.js',
        ]
        self.window_url = '/wasm/jsapi/constructor/compile.any.html'
        self.blobs = {u: sha256(u.encode()).hexdigest()[:40] for u in self.js_urls}
        self.js_scripts = {
            self.js_urls[0]: [
                '/resources/testharness.js',
                '/wasm/jsapi/wasm-module-builder.js',
                '/wasm/jsapi/constructor/helper.js',
                self.js_urls[0],
            ],
            self.js_urls[1]: ['/resources/testharness.js', self.js_urls[1]],
            self.js_urls[2]: ['/resources/testharness.js', self.js_urls[2]],
            self.js_urls[3]: ['/resources/testharness.js', self.js_urls[3]],
            self.js_urls[4]: ['/resources/testharness.js', '/wasm/jsapi/assertions.js', self.js_urls[4]],
        }
        items = {'support': {'img.png': ['0'*40, []]}, 'testharness': {}}
        for u in self.js_urls:
            extras = {'jsshell': True}
            if u == self.js_urls[0]:
                extras['script_metadata'] = [
                    ['global', 'window,dedicatedworker,jsshell'],
                    ['script', '/wasm/jsapi/wasm-module-builder.js'],
                    ['script', 'helper.js'],
                ]
            elif u == self.js_urls[4]:
                extras['script_metadata'] = [
                    ['global', 'window,dedicatedworker,jsshell'],
                    ['script', '../assertions.js'],
                ]
            variants = [[None, extras]]
            if u == self.js_urls[0]:
                variants.append([self.window_url[1:], {}])
            items['testharness'][u[1:]] = [self.blobs[u], *variants]
        all_urls = sorted([*self.js_urls, self.window_url])
        _, self.manifest_sha = self.save('manifest.json', dict(version=9, url_base='/', items=items))
        counts = dict(types={'support': [1, 0, 0], 'testharness': [len(self.js_urls), len(all_urls), len(all_urls)]},
                      areas={'wasm': len(all_urls)})
        self.save('tools/wpt-shards-baseline.json', dict(
            wpt=PIN,
            sourceFiles=1 + len(self.js_urls),
            allUrls=len(all_urls),
            runnerUrls=len(all_urls),
            manifestSha256=self.manifest_sha,
            countsSha256=sha256((json.dumps(counts, sort_keys=True, indent=2) + '\n').encode()).hexdigest(),
            runnerSha256=sha256(''.join(u + '\n' for u in all_urls).encode()).hexdigest(),
            missingReceipts=dict(node=len(all_urls), native=len(all_urls), either=len(all_urls)),
        ))
        self.save('snapshot.json', SNAPSHOT)

    def save(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = json.dumps(data).encode()
        path.write_bytes(raw)
        return path, sha256(raw).hexdigest()

    def cli(self, *options, out='out', error=None):
        proc = subprocess.run([sys.executable, '-B', 'tools/wpt-ledger.py', 'manifest.json', out, *options],
                              cwd=self.root, capture_output=True, text=True)
        directory = self.root / out
        if error:
            self.assertEqual(proc.returncode, 2, proc.stderr)
            self.assertIn(error, proc.stderr)
            self.assertFalse(directory.exists())
            return None
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return directory

    def make_receipt(self, host='node'):
        rows = [
            dict(url=self.js_urls[0], source=self.js_urls[0], blob=self.blobs[self.js_urls[0]],
                 scripts=list(self.js_scripts[self.js_urls[0]]),
                 expectedScripts=list(self.js_scripts[self.js_urls[0]]),
                 identity=dict(self.VALID_IDENTITY),
                 harness=dict(status=0, statusName='OK', message=None),
                 subtests={'pass': 3},
                 assertions=[dict(name=f't{i}', status='pass', message=None) for i in range(3)],
                 uncaughtErrors=[], status='pass', reason=None, attempt=1, runAttempt=1),
            dict(url=self.js_urls[1], source=self.js_urls[1], blob=self.blobs[self.js_urls[1]],
                 scripts=list(self.js_scripts[self.js_urls[1]]),
                 expectedScripts=list(self.js_scripts[self.js_urls[1]]),
                 identity=dict(self.VALID_IDENTITY),
                 harness=dict(status=0, statusName='OK', message=None),
                 subtests={'pass': 1, 'fail': 1},
                 assertions=[dict(name='ok', status='pass', message=None),
                             dict(name='bad', status='fail', message='mismatch')],
                 uncaughtErrors=[], status='fail', reason=None, attempt=1, runAttempt=1),
            dict(url=self.js_urls[2], source=self.js_urls[2], blob=self.blobs[self.js_urls[2]],
                 scripts=list(self.js_scripts[self.js_urls[2]]),
                 expectedScripts=list(self.js_scripts[self.js_urls[2]]),
                 identity=dict(self.VALID_IDENTITY),
                 harness=dict(status=1, statusName='ERROR', message='Uncaught ReferenceError: boom'),
                 subtests={}, assertions=[],
                 uncaughtErrors=[dict(kind='error', message='ReferenceError: boom')],
                 status='harness_error', reason='Uncaught ReferenceError: boom', attempt=1, runAttempt=1),
            dict(url=self.js_urls[3], source=self.js_urls[3], blob=self.blobs[self.js_urls[3]],
                 scripts=[], expectedScripts=list(self.js_scripts[self.js_urls[3]]),
                 identity=None, harness=None, subtests={}, assertions=[], uncaughtErrors=[],
                 status='timeout', reason='timeout', attempt=1, runAttempt=1),
            dict(url=self.js_urls[4], source=self.js_urls[4], blob=self.blobs[self.js_urls[4]],
                 scripts=[], expectedScripts=list(self.js_scripts[self.js_urls[4]]),
                 identity=None, harness=None, subtests={}, assertions=[], uncaughtErrors=[],
                 status='setup_error', reason='script-load:404', attempt=1, runAttempt=1),
        ]
        return dict(
            version=1, type='jsshell', wpt=PIN, manifestSha256=self.manifest_sha,
            tree=SNAPSHOT['tree'], commit=SNAPSHOT['commit'], host=host,
            build=make_build(host), timeoutMs=31000, attempt=1, runAttempt=1,
            totals=dict(cohort=5, selected=5, **{'pass': 1, 'fail': 1, 'timeout': 1, 'harness_error': 1, 'setup_error': 1}),
            rows=rows,
        )

    def test_jsshell_ingest_replay_and_conformance(self):
        p_node, sha_node = self.save('js-node.json', self.make_receipt('node'))
        p_nat, sha_nat = self.save('js-native.json', self.make_receipt('native'))
        out = self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p_node), '--jsshell', str(p_nat), out='cur')
        summary = json.loads((out / 'summary.json').read_bytes())
        receipts = json.loads((out / 'receipts.json').read_bytes())
        self.assertEqual(receipts['version'], 2)
        self.assertEqual(sorted(receipts['evidenceSha256']['jsshell']), sorted([sha_node, sha_nat]))
        for host in ('node', 'native'):
            self.assertEqual(summary['totals']['hosts'][host]['first'],
                             {'pass': 1, 'fail': 1, 'timeout': 1, 'harness_error': 1, 'setup_error': 1, 'unrun': 1})
        # Byte-identical replay from v2 receipts.
        replay = self.cli('--receipts', str(out / 'receipts.json'), out='replay')
        for name in ('coverage.jsonl', 'summary.json', 'receipts.json'):
            self.assertEqual((out / name).read_bytes(), (replay / name).read_bytes())
        # Verify current-tree conformance audit accepts the ledger directory.
        conf = subprocess.run(
            [sys.executable, '-B', 'tools/wpt-conformance.py', '--current-tree',
             '--manifest', 'manifest.json', '--ledger', str(replay)],
            cwd=self.root, capture_output=True, text=True)
        self.assertEqual(conf.returncode, 0, conf.stderr)
        conf_path = self.root / 'conformance.json'
        conf_path.write_text(conf.stdout)
        verify = subprocess.run(
            [sys.executable, '-B', 'tools/wpt-conformance.py', '--current-tree',
             '--manifest', 'manifest.json', '--ledger', str(replay), '--verify', str(conf_path)],
            cwd=self.root, capture_output=True, text=True)
        self.assertEqual(verify.returncode, 0, verify.stderr)

    def test_jsshell_rejects_window_wrapper_and_forgeries(self):
        # Window wrapper substitution claiming pass must be rejected.
        bad_win = self.make_receipt('node')
        bad_win['rows'][0]['identity']['hasWindow'] = True
        p, _ = self.save('bad-win.json', bad_win)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b1', error='invalid JS-shell execution identity')

        # Document presence or globalIsJsshell=False must be rejected even on fail.
        bad_doc = self.make_receipt('node')
        bad_doc['rows'][1]['identity']['hasDocument'] = True
        p, _ = self.save('bad-doc.json', bad_doc)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b2', error='invalid JS-shell execution identity')

        bad_flag = self.make_receipt('node')
        bad_flag['rows'][0]['identity']['globalIsJsshell'] = False
        p, _ = self.save('bad-flag.json', bad_flag)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b3', error='invalid JS-shell execution identity')

        # Worker wrapper substitution must be rejected.
        bad_wk = self.make_receipt('node')
        bad_wk['rows'][0]['identity']['hasWorkerGlobalScope'] = True
        bad_wk['rows'][0]['identity']['globalIsWorker'] = True
        p, _ = self.save('bad-wk.json', bad_wk)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b4', error='invalid JS-shell execution identity')

        # Non-jsshell URL (.any.html) must be rejected.
        bad_url = self.make_receipt('node')
        bad_url['rows'][0]['url'] = self.window_url
        p, _ = self.save('bad-url.json', bad_url)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b5', error='non-jsshell URL')

        # Empty assertions claiming pass must be rejected.
        bad_empty = self.make_receipt('node')
        bad_empty['rows'][0]['assertions'] = []
        bad_empty['rows'][0]['subtests'] = {}
        p, _ = self.save('bad-empty.json', bad_empty)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b6', error='empty jsshell assertions')

        # Failing assertion claiming pass must be rejected.
        bad_verdict = self.make_receipt('node')
        bad_verdict['rows'][1]['status'] = 'pass'
        bad_verdict['totals']['pass'] += 1
        bad_verdict['totals']['fail'] -= 1
        p, _ = self.save('bad-verdict.json', bad_verdict)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b7', error='fail verdict mismatch')

        # Retry attempt=2 must be rejected.
        bad_retry = self.make_receipt('node')
        bad_retry['attempt'] = 2
        p, _ = self.save('bad-retry.json', bad_retry)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b8', error='retry substitution')

        # Omitting a required META: script helper from both scripts and expectedScripts must be rejected.
        bad_omit = self.make_receipt('node')
        bad_omit['rows'][0]['scripts'] = ['/resources/testharness.js', self.js_urls[0]]
        bad_omit['rows'][0]['expectedScripts'] = ['/resources/testharness.js', self.js_urls[0]]
        p, _ = self.save('bad-omit.json', bad_omit)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b9', error='jsshell expectedScripts mismatch')

        # Substituting a different helper in both scripts and expectedScripts must be rejected.
        bad_sub = self.make_receipt('node')
        forged_scripts = ['/resources/testharness.js', '/wasm/jsapi/fake.js',
                          '/wasm/jsapi/constructor/helper.js', self.js_urls[0]]
        bad_sub['rows'][0]['scripts'] = list(forged_scripts)
        bad_sub['rows'][0]['expectedScripts'] = list(forged_scripts)
        p, _ = self.save('bad-sub.json', bad_sub)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b10', error='jsshell expectedScripts mismatch')

        # Mismatched harness integer code vs statusName must be rejected.
        bad_hcode = self.make_receipt('node')
        bad_hcode['rows'][0]['harness'] = dict(status=1, statusName='OK', message=None)
        p, _ = self.save('bad-hcode.json', bad_hcode)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b11', error='invalid jsshell harness status')

        # Blank deadline timeout with non-empty scripts must be rejected.
        bad_timeout = self.make_receipt('node')
        bad_timeout['rows'][3]['scripts'] = ['/resources/testharness.js']
        p, _ = self.save('bad-timeout.json', bad_timeout)
        self.cli('--snapshot', 'snapshot.json', '--jsshell', str(p), out='b12', error='invalid JS-shell execution identity')

        # META: script path traversal escaping WPT root in manifest must be rejected.
        ledger_mod = runpy.run_path(str(ROOT / 'tools/wpt-ledger.py'))
        with self.assertRaisesRegex(ValueError, 'escapes WPT root'):
            ledger_mod['resolve_jsshell_script']('/wasm/a.any.js', '../../../etc/passwd')
        with self.assertRaisesRegex(ValueError, 'invalid jsshell META script path'):
            ledger_mod['resolve_jsshell_script']('/wasm/a.any.js', '/\\evil.test/x.js')

    def test_jsshell_server_confines_symlinks_and_prefix_escapes(self):
        srv = runpy.run_path(str(ROOT / 'tools/wpt-jsshell-server.py'))
        confine = srv['confine_path']
        wpt_root = self.root / 'wpt'
        sibling = self.root / 'wpt-secret'
        wpt_root.mkdir()
        sibling.mkdir()
        (wpt_root / 'ok.js').write_text('ok();')
        (sibling / 'leak.txt').write_text('SECRET')
        (wpt_root / 'sym-leak.js').symlink_to(sibling / 'leak.txt')
        (wpt_root / 'with-bad-headers.js').write_text('ok();')
        (wpt_root / 'with-bad-headers.js.headers').symlink_to(sibling / 'leak.txt')
        self.assertIsNotNone(confine(str(wpt_root), '/ok.js'))
        self.assertIsNone(confine(str(wpt_root), '/../wpt-secret/leak.txt'))
        self.assertIsNone(confine(str(wpt_root), '/%2e%2e/wpt-secret/leak.txt'))
        self.assertIsNone(confine(str(wpt_root), '/%2f' + str(sibling).lstrip('/') + '/leak.txt'))
        self.assertIsNone(confine(str(wpt_root), '//' + str(sibling).lstrip('/') + '/leak.txt'))
        self.assertIsNone(confine(str(wpt_root), '/sym-leak.js'))
        self.assertIsNone(confine(str(wpt_root), '/with-bad-headers.js'))
        self.assertIsNone(confine(str(wpt_root), '/'))


if __name__ == '__main__':
    unittest.main()
