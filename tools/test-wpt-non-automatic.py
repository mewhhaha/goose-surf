"""Offline checks for #205. No browsers or external checkouts required."""
from copy import deepcopy
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest

spec = spec_from_file_location('audit', Path(__file__).with_name('wpt-non-automatic.py'))
audit = module_from_spec(spec)
spec.loader.exec_module(audit)
PIN = audit.parse((audit.ROOT / 'test/scorecard-manifest.json').read_bytes())['revisions']['wpt']


def fixture():
    # Keep the real denominators, with synthetic URLs and zero results.
    baseline = dict(wpt=PIN, manifestSha256='a'*64)
    cases, manual, mappings, mapped = {}, {}, {}, {}
    for kind, count in (audit.PRIMARY | audit.OTHER).items():
        if kind == 'wdspec':
            continue
        for index in range(count):
            url = f'/{kind}/{index}?variant=1'
            cases[url] = dict(type=kind, url=url)
            if kind in ('manual', 'visual'):
                manual[url] = dict(kind=kind, source=url)
            if kind == 'aamtest':
                mappings[url] = dict(fixtures=['atspi'])
            if kind == 'test262':
                mapped[url] = dict(adapter=dict(node='unrun', native='unrun'))
    for folder, count in [('classic', 253), ('bidi', 438), ('interop', 6)]:
        for i in range(count):
            url = f'/webdriver/tests/{folder}/{i}.py'
            cases[url] = dict(type='wdspec', url=url)
    infra = '/infrastructure/webdriver/tests/test_load_file.py'
    cases[infra] = dict(type='wdspec', url=infra)
    card = dict(baseline, host='node', kind='manual', url='/manual/0?variant=1', surf={})
    report = dict(card=card, execution='executed', state='manual-required', verdict=None)
    visual = audit.manual_wpt.summarize(manual, {'node-local': report})
    aam = dict(baseline, status='unavailable-platform-api', executed=dict(node=0, native=0),
               rows=mappings, byFixture={}, bySuite={}, sourcesSha256='synthetic')
    counts = {'unrun': 53858, 'pass': 0, 'fail': 0, 'timeout': 0, 'unsupported': 0, 'harness_setup': 0}
    adapter = dict(hosts={host: counts.copy() for host in audit.HOSTS})
    return baseline, cases, visual, aam, mapped, adapter, {}


class Partition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs = fixture()
        cls.summary, cls.lines = audit.assemble(*cls.inputs)

    def test_exact_partition(self):
        result = self.summary['partition']
        self.assertEqual((result['total'], result['primary'], result['nonAutomatic']), (133634, 73016, 60618))
        self.assertEqual((result['overlap'], result['gaps']), (0, 0))
        self.assertEqual(self.summary['wdspec']['families'],
                         dict(classic=253, bidi=438, interoperability=6, infrastructure=1))
        urls = [audit.parse(line)['url'] for line in self.lines.splitlines()]
        self.assertEqual(len(urls), 60618)
        self.assertEqual(urls, sorted(set(urls)))
        self.assertEqual(self.summary['rowsSha256'], audit.digest(self.lines))

    def test_order_and_repeatability(self):
        args = list(self.inputs)
        args[1] = dict(reversed(args[1].items()))
        summary, lines = audit.assemble(*args)
        self.assertEqual(audit.encode(summary), audit.encode(self.summary))
        self.assertEqual(lines, self.lines)

    def test_missing_case_or_wrong_type(self):
        cases = self.inputs[1].copy()
        url, entry = cases.popitem()
        with self.assertRaises(ValueError):
            audit.partition(cases)
        cases[url] = dict(entry, type='testharness')
        with self.assertRaises(ValueError):
            audit.partition(cases)
        cases[url] = dict(entry, url='/another')
        with self.assertRaises(ValueError):
            audit.partition(cases)

    def test_unrecognized_webdriver_paths(self):
        for url in ('/webdriver/tests/other/x.py', '/infrastructure/webdriver/tests/new.py',
                    '/webdriver/tests/classic-other/a.py'):
            with self.assertRaisesRegex(ValueError, 'WebDriver'):
                audit.webdriver(url)

    def test_no_result_inference(self):
        for section in ('aamtest', 'wdspec'):
            self.assertEqual(self.summary[section]['passesPerHost'], 0)
        self.assertEqual(self.summary['manualVisual']['automatedPasses'], 0)
        self.assertEqual(self.summary['manualVisual']['hosts']['node']['manual-required'], 1)
        self.assertEqual(self.summary['manualVisual']['hosts']['native']['no-result'], 5761)
        self.assertEqual(self.summary['test262']['hosts']['node']['unrun'], 53858)

    def test_verify_rejects_relabelled_credit(self):
        audit.verify(audit.encode(self.summary), self.summary)
        for key, field in [('aamtest', 'passesPerHost'), ('wdspec', 'passesPerHost'),
                           ('manualVisual', 'automatedPasses'), ('localPilots', 'cdpPasses')]:
            changed = deepcopy(self.summary)
            changed[key][field] = 1
            with self.assertRaisesRegex(ValueError, 'differs'):
                audit.verify(audit.encode(changed), self.summary)

    def test_reject_platform_and_unrun_adapter_credit(self):
        args = list(self.inputs)
        args[3] = dict(args[3], executed=dict(node=1, native=0))
        with self.assertRaisesRegex(ValueError, 'platform'):
            audit.assemble(*args)
        args = list(self.inputs)
        args[5] = deepcopy(args[5])
        args[5]['hosts']['node']['pass'] = 1
        with self.assertRaisesRegex(ValueError, 'adapter counts'):
            audit.assemble(*args)


class Evidence(unittest.TestCase):
    def test_duplicate_keys_and_invalid_numbers(self):
        for raw in ('{"status":"unrun","status":"pass"}',
                    '{"outer":[{"x":0,"\\u0078":1}]}', '{"count":NaN}'):
            with self.assertRaises(ValueError):
                audit.parse(raw)

    def test_published_receipt_digests(self):
        for host, sha in audit.TEST262.items():
            raw = (audit.DOCS / 'wpt-test262' / (host + '.json')).read_bytes()
            audit.checked(raw, sha, host)
            self.assertEqual(audit.parse(raw)['host'], host)
            with self.assertRaisesRegex(ValueError, 'digest'):
                audit.checked(raw + b' ', sha, host)
        raw = (audit.ARCHIVE / 'manual-audit.json').read_bytes()
        audit.checked(raw, audit.MANUAL, 'published manual')
        for key, record in audit.parse(raw).items():
            folder = audit.DOCS / 'manual-wpt-evidence' / key
            attempt = (folder / 'attempt.json').read_bytes()
            audit.checked(attempt, record['attemptSha256'], key)
            for name, image in audit.parse(attempt)['captures'].items():
                png = (folder / (name + '.png')).read_bytes()
                audit.checked(png, image['sha256'], name)
                with self.assertRaisesRegex(ValueError, 'digest'):
                    audit.checked(png[:-1], image['sha256'], name)

    def test_screenshot_and_blocked_cannot_supply_verdict(self):
        for state, execution in [('manual-required', 'executed'), ('no-result', 'no-result'),
                                 ('blocked', 'blocked'), ('PASS', 'executed'), ('reviewed', 'executed')]:
            with self.assertRaises(ValueError):
                audit.manual_state(dict(state=state, execution=execution, verdict='PASS'))
        for verdict in ('PASS', 'FAIL'):
            result = audit.manual_state(dict(state='reviewed', execution='executed', verdict=verdict,
                                             reviewSha256='b'*64, reviewer='synthetic'))
            self.assertEqual(result, dict(state='reviewed', humanVerdict=verdict, reviewSha256='b'*64))

    def test_browser_fields_are_separate(self):
        pilots = audit.local_pilots(PIN)
        for host in audit.HOSTS:
            self.assertEqual(pilots['classic'][host]['httpResponses'], 149)
            self.assertEqual(pilots['browserFields'][host]['verified'], 62)
            self.assertEqual(len(pilots['browserFields'][host]['mismatches']), 1)
        fields = audit.parse((audit.ARCHIVE / 'pilots.json').read_bytes())['hosts']['node']['accessibility']
        fields['unavailable-platform-api']['passed'] = 1
        with self.assertRaisesRegex(ValueError, 'platform outcomes'):
            audit.browser_fields(fields, 'node', PIN)
        fields['unavailable-platform-api']['passed'] = 0
        fields['verified'].extend(fields.pop('mismatch'))
        fields['mismatch'] = []
        with self.assertRaisesRegex(ValueError, 'field comparison'):
            audit.browser_fields(fields, 'node', PIN)


if __name__ == '__main__':
    unittest.main()
