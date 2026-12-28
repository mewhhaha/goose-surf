"""Offline CLI controls. Pin a temporary inventory without a production bypass."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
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


def summary(**changes):
    data = dict(suite='wpt', build=dict(hostMode='node', gitCommit=SNAPSHOT['commit']),
                manifest=dict(ok=True, issues=[]), once=True, retries=0, total=1, actual={'PASS': 1},
                coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]))
    return dict(data, **changes)


class Ledger(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ('tools/wpt-ledger.py', 'tools/wpt-shards.py', 'test/scorecard-manifest.json'):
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

    def test_surf_pair_and_explicit_missing(self):
        data = {URLS[i]: {'actual': status} for i, status in enumerate(('ERROR', 'SETUP_ERROR', 'SKIP'))}
        self.save('results', data)
        self.save('summary', summary(total=3, actual={'ERROR': 1, 'SETUP_ERROR': 1, 'SKIP': 1},
                                     coverage=dict(ok=False, missing=[CSS], duplicates=[], unexpected=[])))
        self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary')
        self.assertEqual(self.totals['node']['first'],
                         dict(harness_error=1, setup_error=1, skipped=1, incomplete=1, unrun=9))

    def test_aggregate_retry_without_url_provenance(self):
        self.save('results', {CSS: {'actual': 'PASS'}})
        self.save('summary', summary(once=False, retries=1))
        self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary')
        self.assertEqual(self.totals['node']['first'], dict(incomplete=1, unrun=12))
        self.assertEqual(self.totals['node']['unattributed'], {'pass': 1})

    def test_pair_verification(self):
        self.save('results', {CSS: {'actual': 'PASS'}})
        for change in (dict(total=2), dict(manifest=dict(ok=False)), dict(actual={'FAIL': 1}),
                       dict(tree='b'*40), dict(build=dict(hostMode='node', gitCommit='c'*40))):
            self.save('summary', summary(**change))
            self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary', error='wpt-ledger.py: error')

    def test_cannot_relabel_a_retry_as_first(self):
        for extra in (dict(attempt=2), dict(runAttempt=2), dict(retried=True), dict(attempts=2),
                      dict(host='native'), dict(url=URLS[0])):
            self.save('results', {CSS: dict(actual='PASS', **extra)})
            self.save('summary', summary())
            self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary', error='wpt-ledger.py: error')

    def test_second_workflow_attempt(self):
        self.save('snapshot', dict(SNAPSHOT, runAttempt=2))
        self.save('results', {CSS: dict(actual='PASS')})
        self.save('summary', summary())
        self.cli('--snapshot', 'snapshot', '--pair', 'results', 'summary')
        self.assertEqual(self.totals['node']['first'], dict(incomplete=1, unrun=12))
        self.assertEqual(self.totals['node']['retries'], {'pass': 1})

    def test_zip_and_normalized_replay(self):
        with ZipFile(self.root/'reports.zip', 'w') as archive:
            for path in ('node.json', 'copy/results.json'):
                archive.writestr(path, json.dumps({CSS: {'actual': 'PASS'}}))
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


if __name__ == '__main__':
    unittest.main()
