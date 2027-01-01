"""Offline conformance accounting tests. No engine, external checkout or network."""
from collections import Counter
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from manual_wpt import png_size
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

spec = spec_from_file_location('rollup', Path(__file__).with_name('wpt-conformance.py'))
audit = module_from_spec(spec)
spec.loader.exec_module(audit)
SUMMARY = audit.DOCS / 'wpt-conformance/summary.json'


class Partition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases = {}
        for kind, count in audit.KINDS.items():
            for i in range(count):
                url = f'/{kind}.html?variant={i}'
                cls.cases[url] = dict(type=kind, url=url)
        cls.groups, cls.other = audit.other['partition'](cls.cases)

    def test_exact_variants(self):
        self.assertEqual(len(self.cases), 133634)
        self.assertEqual(len(self.other), 60618)
        self.assertEqual(len(self.cases.keys() - self.other), 73016)
        self.assertEqual(audit.partition(), audit.parse(SUMMARY.read_bytes())['partition'])

    def test_gap_and_type_drift(self):
        cases = self.cases.copy()
        url = '/testharness.html?variant=4'
        del cases[url]
        with self.assertRaises(ValueError):
            audit.other['partition'](cases)
        cases[url] = dict(type='visual', url=url)
        with self.assertRaises(ValueError):
            audit.other['partition'](cases)

    def test_alias_cannot_fill_missing_variant(self):
        cases = self.cases.copy()
        cases['/manual.html?variant=9'] = cases['/manual.html?variant=0']
        with self.assertRaises(ValueError):
            audit.other['partition'](cases)

    def test_error_only_and_overlapping_attempts(self):
        a, b = '/testharness.html?variant=1', '/testharness.html?variant=2'
        summary = audit.coverage(self.groups, {a}, {a, b})
        self.assertEqual(summary['exercised'], 1)
        self.assertEqual(summary['errorOnly'], 1)
        self.assertEqual(summary['withResult'], 2)
        self.assertEqual(summary['unrun'], 133633)
        self.assertNotIn('passRate', summary)

    def test_manual_and_platform_cannot_supply_coverage(self):
        for kind in ('manual', 'visual', 'aamtest', 'wdspec'):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                audit.coverage(self.groups, {next(iter(self.groups[kind]))}, set())


class Audit(unittest.TestCase):
    def test_nested_duplicate_keys(self):
        with self.assertRaisesRegex(ValueError, 'duplicate JSON key'):
            audit.verify(b'{"hosts":{"node":{"pass":0,"pass":1}}}', {})

    def test_repeated_result_url(self):
        with self.assertRaisesRegex(ValueError, 'duplicate JSON key'):
            audit.parse(b'{"results":{"/a?x":{},"/a?x":{}}}')

    def test_changed_evidence_even_if_equivalent_json(self):
        name = 'wpt-shards-results.json'
        with TemporaryDirectory() as tmp, patch.object(audit, 'DOCS', Path(tmp)):
            (Path(tmp) / name).write_bytes((audit.ROOT / 'docs' / name).read_bytes() + b' ')
            with self.assertRaisesRegex(ValueError, 'digest mismatch'):
                audit.artifact(name)

    def test_wrong_shard_plan_digest(self):
        with self.assertRaisesRegex(ValueError, 'shard plan'):
            audit.shards({}, {'plan.json': b'{}'})

    def test_shard_scorecard_matches_first_attempts(self):
        report = audit.artifact('wpt-shards-results.json')
        summary = audit.parse(SUMMARY.read_bytes())['cohorts']['203']['hosts']
        lines = (audit.DOCS / 'wpt-conformance.md').read_text().splitlines()
        row, = [line for line in lines if line.startswith('| [#203 executed shards]')]
        cells = row.split('|')
        for host, cell in zip(('node', 'native'), cells[2:4], strict=True):
            results = report['hosts'][host]['results']
            passed = sum(r['actual'] == 'PASS' for r in results.values())
            rate = f'{passed}/{len(results)}'
            self.assertEqual(summary[host]['passRate'], rate)
            self.assertEqual(cell.strip(), f'{rate} ({passed / len(results):.2%})')

    def test_complete_denominator(self):
        scored = audit.cohort(['PASS', 'ERROR', 'FAIL', 'TIMEOUT'], 4)
        self.assertEqual(scored['passRate'], '1/4')
        with self.assertRaises(ValueError):
            audit.cohort(['PASS'], 2)
        with self.assertRaises(ValueError):
            audit.cohort([], 0)

    def test_non_results_are_not_verdicts(self):
        for state in ('UNSUPPORTED', 'unrun', 'manual-required', 'unavailable-platform-api',
                      'CDP', 'upstream-excluded', 'NOTRUN', 'SKIP'):
            with self.subTest(state=state), self.assertRaises(ValueError):
                audit.cohort(['PASS', state], 2)

    def test_excluded_test262_requires_no_trace_and_no_credit(self):
        info = audit.artifact('wpt-non-automatic/summary.json')['test262']
        receipt = audit.artifact('wpt-test262/node.json')
        urls = {r['url'] for r in receipt['rows']}
        attempted = audit.adapter('node', urls | {f'/{i}' for i in range(53832)}, info)
        self.assertEqual(len(attempted), 24)
        excluded = next(r for r in receipt['rows'] if r['status'] == 'unsupported')
        self.assertNotIn(excluded['url'], attempted)
        excluded['status'] = 'pass'
        with patch.object(audit, 'artifact', return_value=receipt), self.assertRaisesRegex(ValueError, 'verdict'):
            audit.adapter('node', urls, info)

    def test_adapter_receipt_bound_to_summary(self):
        info = audit.artifact('wpt-non-automatic/summary.json')['test262']
        info['receipts']['node'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'producer'):
            audit.adapter('node', set(), info)

    def test_pending_manual_review_cannot_claim_pass(self):
        reports = audit.artifact('wpt-non-automatic/manual-audit.json')
        reports['node-color']['verdict'] = 'PASS'
        with patch.object(audit, 'artifact', return_value=reports), self.assertRaisesRegex(ValueError, 'verdict'):
            audit.manual({})

    def test_smoke_and_cdp_cannot_be_promoted(self):
        groups = dict(wdspec={'/webdriver/tests/classic/example.py'}, aamtest=set(range(301)))
        for key, message in [('wdspec', 'stock WebDriver'), ('aamtest', 'platform mappings')]:
            report = audit.artifact('wpt-non-automatic/summary.json')
            report['wdspec'].update(families={'classic': 1}, unrunPerHost=1)
            report[key]['passesPerHost'] = 1
            with self.subTest(key=key), patch.object(audit, 'artifact', return_value=report):
                with self.assertRaisesRegex(ValueError, message):
                    audit.non_automatic(groups)

    def test_no_inferred_print_pass_for_missing_difference(self):
        differences = audit.table('print-reftest-differences.tsv')
        cases = {}
        for _, url, _, _, relation, *_ in differences:
            meta = {}
            if url.endswith('testdriver-print.html'):
                meta['testdriver'] = True
            cases[url] = dict(type='print-reftest', metadata=[[['/ref', relation]], meta])
        for prefix, total in [('/css/', 389), ('/infrastructure/', 5)]:
            for i in range(total):
                cases[prefix + str(i)] = dict(type='print-reftest', metadata=[[['/ref', '==']], {}])
        report, exercised = audit.print_report(cases)
        self.assertEqual(len(exercised), 455)
        self.assertEqual(report['perHost']['Total']['comparedPassRate'], '394/455')
        with patch.object(audit, 'table', return_value=differences[1:]):
            with self.assertRaisesRegex(ValueError, 'print totals disagree'):
                audit.print_report(cases)

    def test_missing_required_mismatch(self):
        row = audit.table('wpt-conformance/references.tsv')[0]
        url = row[0]
        row[2] = '0,stopped'
        case = dict(type='reftest', nested=False, metadata=[[['/a', '=='], ['/b', '!=']], {}])
        with patch.object(audit, 'table', return_value=[row]), self.assertRaisesRegex(ValueError, 'comparison'):
            audit.references({url: case}, {h: {url} for h in audit.HOSTS})

    def test_repeatable_bytes_and_strict_verification(self):
        raw = SUMMARY.read_bytes()
        expected = audit.parse(raw)
        audit.verify(raw, expected)
        self.assertEqual(audit.encode(dict(reversed(list(expected.items())))), raw)
        with self.assertRaises(ValueError):
            audit.verify(raw + b'\n', expected)
        with self.assertRaises(ValueError):
            audit.verify(audit.encode(dict(expected, claim='100% WPT')), expected)

    def test_published_scope_and_evidence(self):
        summary = audit.parse(SUMMARY.read_bytes())
        self.assertEqual(summary['evidenceSha256'], audit.SHA)
        for name in audit.SHA:
            audit.artifact(name)
        self.assertEqual(set(summary['cohorts']), {str(i) for i in range(201, 207)})
        for host, result in summary['hosts'].items():
            self.assertNotIn('passRate', result)
            self.assertLess(result['exercised'], 133634)
            self.assertEqual(result['exercised'] + result['unrun'], 133634)
            self.assertEqual(sum(r['exercised'] for r in result['types'].values()), result['exercised'])
            self.assertEqual(result['types']['print-reftest']['exercised'], 455)
            self.assertEqual(result['types']['test262']['exercised'], 24)
            for k in ('wdspec', 'aamtest', 'manual', 'visual'):
                self.assertEqual(result['types'][k]['exercised'], 0)
            triage = summary['cohorts']['206']['after']['hosts'][host]
            self.assertEqual(triage['passRate'], '46/175')
            self.assertEqual(triage['workerIdlPass'], 808)


class CurrentTreeUnifiedLedger(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in (
            'tools/wpt-conformance.py',
            'tools/wpt-non-automatic.py',
            'tools/wpt-ledger.py',
            'tools/wpt-shards.py',
            'tools/print-ledger.py',
            'tools/manual_wpt.py',
            'tools/manual-wpt-batches.json',
            'tools/aam_wpt.py',
            'test/scorecard-manifest.json',
            'test/wpt-suite.mjs',
            'test/wpt-sites.json',
            'docs/wpt-conformance/summary.json',
        ):
            dest = self.root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(audit.ROOT / name, dest)
        self.pin = audit.PIN
        self.snapshot = dict(pin=self.pin, tree='a'*40, commit='b'*40, run='current-1', runAttempt=1)
        self.urls = {
            'testharness': ['/dom/a.html', '/dom/b.html?x=1', '/dom/b.html?x=2'],
            'reftest': ['/css/css-grid/ref.html'],
            'crashtest': ['/css/css-grid/crash.html'],
            'print-reftest': ['/css/css-page/ok-print.html', '/infrastructure/reftest/testdriver-print.html'],
            'wdspec': ['/webdriver/tests/classic/title/get.py', '/webdriver/tests/bidi/status.py'],
            'visual': ['/css/CSS2/colors/vis-reviewed.xht', '/css/CSS2/colors/vis-pending.xht'],
            'manual': ['/css/css-backgrounds/man-reviewed.html'],
            'aamtest': ['/core-aam/aamtests/role/button.py'],
            'test262': ['/infrastructure/test262/basic.test262.html', '/third_party/test262/harness/assert.test262.html'],
        }
        self.blobs = {u: sha256(u.encode()).hexdigest()[:40] for g in self.urls.values() for u in g}
        self._write_manifest()
        self.save('snapshot.json', self.snapshot)

    def save(self, name, obj):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = json.dumps(obj).encode()
        path.write_bytes(raw)
        return path

    def _write_manifest(self):
        items = {'support': {'support.png': ['0'*40, []]}}
        for url in self.urls['testharness']:
            source = url.split('?')[0][1:]
            leaf = items.setdefault('testharness', {}).setdefault(source, [self.blobs[url]])
            leaf.append([None if url == '/' + source else url[1:], {}])
        for url in self.urls['reftest']:
            items.setdefault('reftest', {})[url[1:]] = [self.blobs[url], [None, [['/ref.html', '==']], {}]]
        for url in self.urls['crashtest']:
            items.setdefault('crashtest', {})[url[1:]] = [self.blobs[url], [None, {}]]
        items['print-reftest'] = {
            'css/css-page/ok-print.html': [self.blobs['/css/css-page/ok-print.html'], [None, [['/ref.html', '==']], {}]],
            'infrastructure/reftest/testdriver-print.html': [
                self.blobs['/infrastructure/reftest/testdriver-print.html'],
                [None, [['/ref.html', '==']], {'testdriver': True}],
            ],
        }
        for kind in ('wdspec', 'visual', 'manual', 'aamtest'):
            for url in self.urls[kind]:
                items.setdefault(kind, {})[url[1:]] = [self.blobs[url], [None, {}]]
        for url in self.urls['test262']:
            src = url[1:].removesuffix('.test262.html') + '.js'
            items.setdefault('test262', {})[src] = [self.blobs[url], [url[1:], {}]]
        mpath = self.save('manifest.json', dict(version=9, url_base='/', items=items))
        self.manifest_sha = sha256(mpath.read_bytes()).hexdigest()
        all_urls = [u for g in self.urls.values() for u in g]
        runner = sorted(u for k in ('testharness', 'reftest', 'crashtest', 'print-reftest') for u in self.urls[k])
        types_counts = {'support': [1, 0, 0]}
        for k, g in self.urls.items():
            types_counts[k] = [len(items[k]), len(g), len(g)]
        areas = Counter('/'.join(u.split('/')[1:3 if u.startswith('/css/') else 2]) for u in all_urls)
        counts = dict(types=types_counts, areas=dict(areas))
        self.save('tools/wpt-shards-baseline.json', dict(
            wpt=self.pin, sourceFiles=sum(v[0] for v in types_counts.values()),
            allUrls=len(all_urls), runnerUrls=len(runner), manifestSha256=self.manifest_sha,
            countsSha256=sha256((json.dumps(counts, sort_keys=True, indent=2) + '\n').encode()).hexdigest(),
            runnerSha256=sha256(''.join(u + '\n' for u in runner).encode()).hexdigest(),
            missingReceipts=dict(node=len(runner), native=len(runner), either=len(runner)),
        ))

    def _build(self, host, engine='e'*64):
        return dict(gitCommit=self.snapshot['commit'], hostMode=host,
                    ksEngineSha256=engine, hostSha256=('1' if host == 'node' else '2')*64)

    def _suite_receipts(self):
        # Primary pair (testharness + reftest + crashtest)
        pair_res = self.save('pair-res.json', {
            '/dom/a.html': {'actual': 'PASS'},
            '/dom/b.html?x=1': {'actual': 'FAIL'},
            '/dom/b.html?x=2': {'actual': 'ERROR'},
            '/css/css-grid/ref.html': {'actual': 'PASS'},
            '/css/css-grid/crash.html': {'actual': 'TIMEOUT'},
        })
        pair_sum = self.save('pair-sum.json', dict(
            suite='wpt', build=self._build('node'), manifest=dict(ok=True, issues=[]),
            once=True, retries=0, total=5, actual={'PASS': 2, 'FAIL': 1, 'ERROR': 1, 'TIMEOUT': 1},
            coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]),
        ))
        # Print receipt (1 pass, 1 unsupported testdriver)
        doc = dict(pdf='5'*64, count=1, pages=[dict(number=1, width=480, height=288, blank=False, rgb='6'*64)])
        paper = dict(width='5in', height='3in', printBackground=True, preferCSSPageSize=True,
                     margin=dict.fromkeys(('top', 'right', 'bottom', 'left'), '0.5in'))
        print_path = self.save('print-node.json', dict(
            version=3, pin=self.pin, manifestSha256=self.manifest_sha,
            tree=self.snapshot['tree'], commit=self.snapshot['commit'], mode='node', run='p1',
            dpi=96, paper=paper, build=self._build('node'),
            selection=self.urls['print-reftest'],
            results=[
                dict(url='/css/css-page/ok-print.html', feature='/css/css-page',
                     refs=[['/ref.html', '==']], meta={}, status='PASS', test=doc,
                     comparisons=[dict(ref=doc, status='PASS', pairs=[dict(testPage=1, refPage=1, difference=None)])]),
                dict(url='/infrastructure/reftest/testdriver-print.html', feature='/infrastructure/reftest',
                     refs=[['/ref.html', '==']], meta={'testdriver': True}, status='UNSUPPORTED', reason='testdriver'),
            ],
        ))
        # Test262 receipt (1 pass, 1 unsupported)
        trace = dict(
            reports=[0], completion=dict(status=0, tests=[['Test', 0]]),
            child=dict(started=True, errors=[]),
            scripts=sorted([
                '/resources/testharness.js', '/resources/testharnessreport.js',
                '/resources/test262/test262-reporter.js', '/resources/test262/test262-provider.js',
                '/third_party/test262/harness/assert.js', '/third_party/test262/harness/sta.js',
                '/infrastructure/test262/basic.js',
            ]),
            failed=[], resources=[], phases=[],
        )
        t262_path = self.save('t262-node.json', dict(
            version=1, planSha256='f'*64, manifestSha256=self.manifest_sha, vendor='d'*40,
            host='node', build=dict(self._build('node'), tree=self.snapshot['tree']),
            indexes=[0], attempt=1,
            totals={'cohort': 2, 'selected': 2, 'attempted': 1, 'unrun': 1, 'semanticDenominator': 1,
                    'pass': 1, 'fail': 0, 'harness_setup': 0, 'timeout': 0, 'unsupported': 1},
            rows=[
                dict(wpt=self.pin, type='test262', url='/infrastructure/test262/basic.test262.html',
                     host='node', path='infrastructure/test262/basic.js',
                     blob=self.blobs['/infrastructure/test262/basic.test262.html'],
                     mode='script', negative=None, trace=trace, observedPhase=None, observedType=None, status='pass'),
                dict(wpt=self.pin, type='test262', url='/third_party/test262/harness/assert.test262.html',
                     host='node', path='third_party/test262/harness/assert.js',
                     blob=self.blobs['/third_party/test262/harness/assert.test262.html'],
                     mode='script', negative=None, trace=None, status='unsupported', reason='harness-source'),
            ],
        ))
        # Manual & visual audit (1 reviewed visual PASS, 1 pending visual manual-required, 1 reviewed manual FAIL)
        surf = dict(gitCommit=self.snapshot['commit'], gitTree=self.snapshot['tree'])
        prod = dict(self._build('node'), gitTree=self.snapshot['tree'])
        self.save('tools/wpt-receipt-pins.json', dict(
            manifestSha256=self.manifest_sha, sourcesSha256='9'*64, vendor='d'*40, planSha256='f'*64,
            fixtures={}, shards=[[[self.urls['test262'][0], None, None, []],
                                  [self.urls['test262'][1], None, 'harness-source', []]]]))
        manual = {}
        png = (audit.DOCS / 'rendering-examples/line-break-anywhere-001/goose.png').read_bytes()
        for key, kind, url, verdict in [('visual', 'visual', self.urls['visual'][0], 'PASS'),
                                       ('pending', 'visual', self.urls['visual'][1], None),
                                       ('manual', 'manual', self.urls['manual'][0], 'FAIL')]:
            frames, checks = ['view'], ['greenText']
            if kind == 'manual':
                frames, checks = ['before', 'after'], ['catVisibleBefore', 'catScrolledOut']
            card = dict(host='node', surf=surf, wpt=self.pin, manifestSha256=self.manifest_sha,
                        url=url, kind=kind, criterion='check', checks=checks, frames=frames,
                        expectedResponses={url: dict(status=200)})
            captures = {}
            directory = self.root / 'evidence' / key
            directory.mkdir(parents=True)
            for i, frame in enumerate(frames):
                (directory / (frame + '.png')).write_bytes(png)
                captures[frame] = dict(sha256=audit.digest(png), viewport=png_size(png),
                                       windowScroll=[0, 0])
                if kind == 'manual':
                    captures[frame].update(target='#test-container', scrollTop=i * 100)
            attempt = self.save(directory / 'attempt.json', dict(card=card, execution='executed',
                                producer=prod, responses=card['expectedResponses'], captures=captures))
            record = dict(card=card, execution='executed', state='manual-required', verdict=verdict,
                          attemptSha256=audit.digest(attempt.read_bytes()), producer=prod)
            if verdict:
                observations = {c: dict(met=c != 'catScrolledOut', note='checked') for c in checks}
                review = self.save(directory / 'review.json', dict(kind='human', reviewer='human-1',
                                   attemptSha256=record['attemptSha256'], observations=observations,
                                   verdict=verdict))
                record.update(state='reviewed', reviewer='human-1', reviewSha256=audit.digest(review.read_bytes()))
            manual[key] = record
        manual_path = self.save('manual.json', manual)
        # WebDriver & AAM receipts
        wd_path = self.save('wd-node.json', dict(
            version=1, type='wdspec', wpt=self.pin, manifestSha256=self.manifest_sha,
            tree=self.snapshot['tree'], commit=self.snapshot['commit'], host='node',
            build=self._build('node'), runner='wptrunner-pytest', attempt=1,
            rows=[
                dict(url='/webdriver/tests/classic/title/get.py', family='classic', status='pass', subtests={'pass': 1}),
                dict(url='/webdriver/tests/bidi/status.py', family='bidi', status='unsupported', reason='bidi unsupported'),
            ],
        ))
        aam_path = self.save('aam-node.json', dict(
            version=1, type='aamtest', wpt=self.pin, manifestSha256=self.manifest_sha,
            tree=self.snapshot['tree'], commit=self.snapshot['commit'], host='node',
            build=self._build('node'), provider='none', sourcesSha256='9'*64, attempt=1,
            rows=[
                dict(url='/core-aam/aamtests/role/button.py', fixtures=['atspi'],
                     status='unavailable-platform-api', reason='headless host'),
            ],
        ))
        return [
            '--snapshot', 'snapshot.json',
            '--pair', str(pair_res), str(pair_sum),
            '--print', str(print_path),
            '--test262', str(t262_path),
            '--manual-evidence', str(manual_path), 'evidence',
            '--wdspec', str(wd_path),
            '--aamtest', str(aam_path),
        ]

    def run_cli(self, *args, expect_error=None):
        proc = subprocess.run([sys.executable, '-B', 'tools/wpt-conformance.py', '--manifest', 'manifest.json', *args],
                              cwd=self.root, capture_output=True)
        if expect_error:
            self.assertEqual(proc.returncode, 2, proc.stderr.decode())
            self.assertIn(expect_error, proc.stderr.decode())
            return None
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        return proc.stdout

    def test_current_tree_all_nine_types_publish_verify_and_ledger_audit(self):
        flags = self._suite_receipts()
        raw = self.run_cli('--current-tree', *flags, '--out', 'ledger-out')
        summary = audit.parse(raw)
        self.assertEqual(summary['version'], 2)
        self.assertEqual(summary['scope'], 'single-tree unified WPT ledger across all nine manifest types')
        self.assertEqual(summary['partition']['overlap'], 0)
        self.assertEqual(summary['partition']['gaps'], 0)
        self.assertEqual(summary['partition']['total'], 15)
        self.assertEqual(summary['snapshot']['tree'], self.snapshot['tree'])
        self.assertEqual(summary['snapshot']['commit'], self.snapshot['commit'])
        self.assertEqual(summary['historical']['separate'], True)
        self.assertEqual(summary['historical']['summarySha256'], audit.digest(SUMMARY.read_bytes()))

        node = summary['hosts']['node']
        self.assertNotIn('passRate', node)
        # Exercised on node: 2 testharness (pass+fail), 1 reftest (pass), 1 crashtest (timeout),
        # 1 print-reftest (pass), 1 wdspec (pass), 1 visual (reviewed PASS), 1 manual (reviewed FAIL),
        # 1 test262 (pass) = 9 exercised.
        # Non-exercised: 1 testharness (harness_error), 1 print-reftest (unsupported), 1 wdspec (unsupported),
        # 1 visual (manual-required), 1 aamtest (unavailable-platform-api), 1 test262 (unsupported) = 6.
        self.assertEqual(node['urls'], 15)
        self.assertEqual(node['exercised'], 9)
        self.assertEqual(node['notExercised'], 6)
        self.assertEqual(node['withReceipt'], 15)
        self.assertEqual(node['unrun'], 0)
        self.assertEqual(node['primaryExercised'], 5)
        self.assertEqual(node['coverage'], '9/15')
        self.assertEqual(node['types']['visual']['exercised'], 1)
        self.assertEqual(node['types']['visual']['first'], {'pass': 1, 'manual-required': 1})
        self.assertEqual(node['types']['aamtest']['exercised'], 0)
        self.assertEqual(node['types']['aamtest']['first'], {'unavailable-platform-api': 1})
        self.assertEqual(node['types']['wdspec']['exercised'], 1)
        self.assertEqual(node['types']['wdspec']['first'], {'pass': 1, 'unsupported': 1})

        native = summary['hosts']['native']
        self.assertEqual((native['exercised'], native['unrun'], native['withReceipt']), (0, 15, 0))

        # Exact byte verification succeeds and rejects modified bytes / changed input bytes.
        published = self.root / 'current-summary.json'
        published.write_bytes(raw)
        self.run_cli('--current-tree', *flags, '--verify', str(published))
        published.write_bytes(raw + b' ')
        self.run_cli('--current-tree', *flags, '--verify', str(published), expect_error='summary differs')
        published.write_bytes(raw)
        # Changing a single whitespace byte in an input receipt changes evidenceSha256 and fails --verify.
        (self.root / 'wd-node.json').write_bytes((self.root / 'wd-node.json').read_bytes() + b'\n')
        self.run_cli('--current-tree', *flags, '--verify', str(published), expect_error='summary differs')

        # Auditing the exported ledger directory via --ledger reproduces exact host totals & ledgerSha256.
        ledger_raw = self.run_cli('--current-tree', '--ledger', 'ledger-out')
        self.assertEqual(raw, ledger_raw)
        self.assertEqual(raw, self.run_cli('--current-tree', '--receipts', 'ledger-out/receipts.json'))
        self.run_cli('--current-tree', '--ledger', 'ledger-out', '--verify', str(published))
        ledger_sum = audit.parse(ledger_raw)
        self.assertEqual(ledger_sum['hosts'], summary['hosts'])
        self.assertEqual(ledger_sum['ledgerSha256'], summary['ledgerSha256'])
        ledger_published = self.root / 'ledger-conformance.json'
        ledger_published.write_bytes(ledger_raw)
        self.run_cli('--current-tree', '--ledger', 'ledger-out', '--verify', str(ledger_published))

        # Tampering with coverage.jsonl inside ledger-out must fail --ledger audit!
        cov = self.root / 'ledger-out/coverage.jsonl'
        orig_cov = cov.read_bytes()
        cov.write_bytes(orig_cov.replace(b'"manual-required"', b'"pass"', 1))
        self.run_cli('--current-tree', '--ledger', 'ledger-out', expect_error='coverage.jsonl differs')
        cov.write_bytes(orig_cov)

    def test_current_tree_guards_and_retry_substitution(self):
        flags = self._suite_receipts()
        # Current-tree flags without --current-tree must be rejected.
        self.run_cli(*flags, expect_error='use --current-tree')
        # --current-tree --verify without explicit path must be rejected (never touches historical summary).
        self.run_cli('--current-tree', '--verify', expect_error='requires an explicit summary path')
        # --out cannot be combined with --verify.
        self.run_cli('--current-tree', *flags, '--out', 'd', '--verify', 's.json', expect_error='cannot be combined')
        # Workflow retry runAttempt=2 leaves exercised=0 and records retries separately.
        self.save('snap2.json', dict(self.snapshot, runAttempt=2))
        retry_flags = ['--snapshot', 'snap2.json', *flags[2:]]
        retry_sum = audit.parse(self.run_cli('--current-tree', *retry_flags))
        self.assertEqual(retry_sum['hosts']['node']['exercised'], 0)
        self.assertEqual(retry_sum['hosts']['node']['first']['incomplete'], 15)
        self.assertEqual(retry_sum['hosts']['node']['retries']['pass'], 6)

    def test_current_tree_print_v4_testdriver_exercised(self):
        doc = dict(pdf='5'*64, count=1, pages=[dict(number=1, width=480, height=288, blank=False, rgb='6'*64)])
        paper = dict(width='5in', height='3in', printBackground=True, preferCSSPageSize=True,
                     margin=dict.fromkeys(('top', 'right', 'bottom', 'left'), '0.5in'))
        print_v4 = self.save('print-v4-node.json', audit.printing['seal'](dict(
            version=4, pin=self.pin, manifestSha256=self.manifest_sha,
            tree=self.snapshot['tree'], commit=self.snapshot['commit'], mode='node', run='p4',
            dpi=96, paper=paper, build=self._build('node'),
            selection=self.urls['print-reftest'],
            results=[
                dict(url='/css/css-page/ok-print.html', feature='/css/css-page',
                     refs=[['/ref.html', '==']], meta={}, status='PASS', test=doc,
                     comparisons=[dict(ref=doc, status='PASS', pairs=[dict(testPage=1, refPage=1, difference=None)])]),
                dict(url='/infrastructure/reftest/testdriver-print.html', feature='/infrastructure/reftest',
                     refs=[['/ref.html', '==']], meta={'testdriver': True}, status='PASS', test=doc,
                     comparisons=[dict(ref=doc, status='PASS', pairs=[dict(testPage=1, refPage=1, difference=None)])]),
            ],
        )))
        raw = self.run_cli('--current-tree', '--snapshot', 'snapshot.json', '--print', str(print_v4), '--out', 'v4-ledger')
        summary = audit.parse(raw)
        pr = summary['hosts']['node']['types']['print-reftest']
        self.assertEqual((pr['urls'], pr['exercised'], pr['unrun']), (2, 2, 0))
        self.assertEqual(pr['first'], {'pass': 2})
        self.assertEqual(raw, self.run_cli('--current-tree', '--ledger', 'v4-ledger'))


if __name__ == '__main__':
    unittest.main()
