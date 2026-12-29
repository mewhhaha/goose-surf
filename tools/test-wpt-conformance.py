"""Offline conformance accounting tests. No engine, external checkout or network."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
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


if __name__ == '__main__':
    unittest.main()
