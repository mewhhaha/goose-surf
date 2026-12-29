"""Offline CLI tests for WPT shard planning and independent replay."""

from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
PIN = json.loads((ROOT / 'test/scorecard-manifest.json').read_text())['revisions']['wpt']


def case(url, kind='testharness'):
    source = '/html/semantics/shape.any.js' if 'shape.any.' in url else url.split('?')[0]
    return {'type': kind, 'url': url, 'source': source}


class Shards(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        # Exercise the unmodified CLI against a tiny, independently pinned
        # inventory without adding a production override for the digest.
        for name in ('tools/wpt-shards.py', 'test/scorecard-manifest.json', 'test/wpt-suite.mjs'):
            (self.root / name).parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        self.cases = [
            case('/css/css-display/display.html?a=1&b=2#part'),
            case('/css/css-display/display.html?b=2&a=1#part'),
            case('/css/css-display/display.html?a=1&b=2#other'),
            case('/svg/shapes/rect.svg', 'reftest'),
            case('/html/semantics/shape.any.html'),
            case('/html/semantics/shape.any.worker.html'),
            case('/html/semantics/shape.any.sharedworker.html'),
            case('/html/semantics/shape.https.html'),
            case('/svg/shapes/page.html', 'print-reftest'),
            case('/html/semantics/other.h2.html'),
        ]
        self.urls = [row['url'] for row in self.cases]
        self.inputs()

    def inputs(self, pin=PIN):
        items = {}
        for case in self.cases:
            kind, url, source = case['type'], case['url'], case['source']
            leaf = items.setdefault(kind, {}).setdefault(source[1:], ['filehash'])
            variant = [None]
            if url != source:
                variant[0] = url[1:]
            if kind in ('reftest', 'print-reftest'):
                variant.append([[case.get('ref', '/ref.html'), '==']])
            leaf.append([*variant, case.get('metadata', {})])
        manifest = {'version': 9, 'url_base': '/', 'items': items}
        (self.root / 'inventory').write_text(json.dumps(manifest))
        (self.root / 'selection').write_text(json.dumps(self.urls))
        runner = sorted(row['url'] for row in self.cases if row['type'] != 'manual')
        fingerprint = sha256(''.join(url + '\n' for url in runner).encode()).hexdigest()
        types = Counter(row['type'] for row in self.cases)
        counts = {'types': {kind: [len(items[kind]), count, count] for kind, count in types.items()},
                  'areas': Counter(row['url'].split('/')[1] for row in self.cases)}
        counts['areas']['css/css-display'] = counts['areas'].pop('css')
        self.baseline = self.root / 'tools/wpt-shards-baseline.json'
        self.baseline.write_text(json.dumps({
            'wpt': pin, 'manifestSha256': sha256((self.root / 'inventory').read_bytes()).hexdigest(),
            'runnerSha256': fingerprint, 'sourceFiles': sum(map(len, items.values())),
            'allUrls': len(self.cases), 'runnerUrls': len(runner),
            'countsSha256': sha256((json.dumps(counts, sort_keys=True, indent=2) + '\n').encode()).hexdigest(),
            'historicalRun': 1, 'missingReceipts': {'node': 6, 'native': 8, 'either': 5},
        }))

    def cli(self, action='plan', output='out', error=None, selection='selection', extra=()):
        result = subprocess.run([sys.executable, self.root / 'tools/wpt-shards.py', action, 'inventory',
                                 selection, output, '--size', '2', *extra], cwd=self.root,
                                capture_output=True, text=True)
        if error:
            self.assertEqual(result.returncode, 2)
            self.assertIn(error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_exact_coverage_and_host_contract(self):
        self.cli()
        self.cli('verify')
        plan = json.loads((self.root / 'out/plan.json').read_bytes())
        self.assertEqual(plan['setup']['env'], {'ONCE': '1',
                                                'TIMEOUT': '31000', 'VERIFY_MANIFEST': '1', 'WORKERS': '5'})
        self.assertEqual(plan['baseline']['missingReceipts'], {'node': 6, 'native': 8, 'either': 5})
        self.assertEqual({c['global'] for c in plan['cases'] if c['source'].endswith('.any.js')},
                         {'window', 'dedicatedworker', 'sharedworker'})
        for host, result in plan['hosts'].items():
            planned = []
            for shard in result['shards']:
                batch = json.loads((self.root / 'out' / shard['tests']).read_bytes())
                self.assertTrue(1 <= len(batch) <= 2)
                planned.extend(batch)
            self.assertCountEqual(planned + list(result['deferred']), self.urls)
            self.assertEqual(result['denominator'], len(self.urls))
            self.assertEqual(result['outcomes'], {'unrun': len(self.urls)})
            self.assertCountEqual(planned, self.urls[:7] + (self.urls[7:8] if host == 'node' else []))

    def test_nested_target_outside_selection(self):
        target = '/svg/shapes/second.svg'
        self.cases[3].update(ref=target, metadata={'timeout': 'long'})
        self.cases.append(case(target, 'reftest'))
        self.inputs()
        self.cli()
        plan = json.loads((self.root / 'out/plan.json').read_bytes())
        row = next(c for c in plan['cases'] if c['url'] == self.urls[3])
        self.assertEqual(row['metadata'], [[[target, '==']], {'timeout': 'long'}])
        for entry in plan['hosts'].values():
            self.assertEqual(entry['deferred'][self.urls[3]], 'nested reference chain')

    def test_complete_inventory_and_modes(self):
        # The four-type set includes print tests even where no PDF comparison exists.
        self.cases.extend([
            case('/dom/events/run-crash.html', 'crashtest'),
            case('/svg/shapes/run-crash.svg', 'crashtest'),
            case('/svg/shapes/inspect.html', 'manual'),
            case('/html/semantics/shape.any.worker-module.html?q=2#x'),
            case('/html/semantics/shape.any.js'),
            case('/html/semantics/shape.any.html?wpt_flags=h2'),
            case('/html/semantics/shape.any.html?wpt_flags=https'),
            case('/html/semantics/shape.any.html?x=.https.'),
            case('/html/semantics/shape.any.html?wpt_flags=websocket-h3'),
        ])
        self.inputs()
        (self.root / 'selection').unlink()
        for scope in ('all', 'runner'):
            self.cli(output=scope, selection=scope)
            self.cli('verify', output=scope, selection=scope)
            plan = json.loads((self.root / scope / 'plan.json').read_bytes())
            cases = {c['url']: c for c in plan['cases']}
            self.assertEqual(len(cases), 18 + (scope == 'all'))
            self.assertEqual(cases[self.cases[13]['url']]['global'], 'dedicatedworker-module')
            self.assertEqual(cases[self.cases[15]['url']]['protocol'], 'h2')
            self.assertEqual(cases[self.cases[16]['url']]['protocol'], 'https')
            self.assertEqual(cases[self.cases[18]['url']]['protocol'], 'websocket-h3-https')
            for entry in plan['hosts'].values():
                urls = list(entry['deferred'])
                for shard in entry['shards']:
                    batch = json.loads((self.root / scope / shard['tests']).read_bytes())
                    for url in batch:
                        for field in ('feature', 'type', 'global', 'protocol'):
                            self.assertEqual(shard[field], cases[url][field])
                    urls.extend(batch)
                self.assertCountEqual(urls, list(cases))
                for i in [8, 9, 11, 14, 15, 16, 17, 18]:
                    self.assertIn(self.cases[i]['url'], entry['deferred'])
                for i in [10, 13]:
                    self.assertNotIn(self.cases[i]['url'], entry['deferred'])
                if scope == 'all':
                    self.assertIn(self.cases[12]['url'], entry['deferred'])

    def receipts(self):
        self.cli()
        dest = self.root / 'receipts/node-0000'
        dest.mkdir(parents=True)
        urls = json.loads((self.root / 'out/node-0000.json').read_bytes())
        build = dict(hostMode='node', gitCommit='c' * 40, ksEngineSha256='e' * 64, hostSha256='a' * 64)
        run = dict(planSha256=sha256((self.root / 'out/plan.json').read_bytes()).hexdigest(),
                   shards=['node-0000.json'], builds={'node': build})
        (dest.parent / 'run.json').write_text(json.dumps(run))
        actual = dict(FAIL=1, ERROR=1)
        summary = dict(suite='wpt', manifest=dict(ok=True, issues=[]), once=True, retries=0,
                       workers=5, timeoutMs=31000, freshContext=False, wptHost='web-platform.test',
                       build=build, coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]),
                       total=2, actual=actual)
        (dest / 'summary.json').write_text(json.dumps(summary))
        subtest = dict(name='assertion', status='FAIL', message='expected blue')
        raw = dict(summary=dict(total=2, byOutcome=actual, expected=0, unexpectedFail=2, unexpectedPass=0),
                   truncated=False, requested=2, results=[
                       dict(test=urls[0], expected='PASS', unexpected=True, actual='FAIL',
                            harness=dict(status='OK'), subtests=[subtest, subtest]),
                       dict(test=urls[1], expected='PASS', unexpected=True, actual='ERROR',
                            harness=dict(status='ERROR', message='fixture setup failed'), subtests=[]),
                   ])
        (dest / 'http-report.json').write_text(json.dumps(raw))
        rows = {
            urls[0]: {'theirs': 'PASS', 'actual': 'FAIL', 'reason': None, 'pass': 0,
                      'failed': [['assertion', 'FAIL', 'expected blue']] * 2},
            urls[1]: {'theirs': 'UNLISTED', 'actual': 'ERROR', 'reason': 'fixture setup failed',
                      'pass': 0, 'failed': []},
        }
        (dest / 'results.json').write_text(json.dumps(rows))
        (dest / 'exit-code').write_text('1\n')
        return dest

    def report(self, error=None):
        self.cli('report', extra=['--receipts', 'receipts'], error=error)
        return json.loads((self.root / 'receipts/report.json').read_bytes())

    def test_first_attempt_retains_failures_and_setup_errors(self):
        dest = self.receipts()
        report = self.report()
        self.assertEqual(report, self.report())
        node, native = report['hosts']['node'], report['hosts']['native']
        self.assertEqual(node['results'], json.loads((dest / 'results.json').read_bytes()))
        self.assertEqual(node['firstAttempt'], {'FAIL': 1, 'ERROR': 1})
        self.assertEqual((node['tested'], node['unrun'], node['unsupported']), (1, 9, 2))
        self.assertEqual((native['tested'], native['unrun'], native['unsupported']), (0, 10, 3))
        self.assertEqual(sum(m['denominator'] for m in node['modes']), 10)
        self.assertEqual(sum(m['tested'] for m in node['modes']), 1)
        self.cli('run', extra=['--receipts', 'receipts', '--all-shards'], error='File exists')

    def test_reject_incomplete_retried_or_conflicting_receipts(self):
        dest = self.receipts()
        for filename, field, value in [
            ('summary', 'retries', 1), ('summary', 'once', False), ('summary', 'workers', 2),
            ('summary', 'timeoutMs', 100), ('summary', 'wptHost', 'localhost'),
            ('summary', 'actual', {'PASS': 2}), ('summary', 'build', {}),
            ('http-report', 'truncated', True), ('http-report', 'attempts', 2),
            ('http-report', 'test', '/foreign'), ('http-report', 'actual', 'PASS'),
        ]:
            with self.subTest(field=field):
                path = dest / (filename + '.json')
                original = path.read_bytes()
                data = json.loads(original)
                target = data
                if filename == 'http-report' and field != 'truncated':
                    target = data['results'][0]
                target[field] = value
                path.write_text(json.dumps(data))
                report = self.report('incomplete execution')
                self.assertEqual(report['hosts']['node']['unrun'], 10)
                path.write_bytes(original)
        path = dest / 'results.json'
        path.write_text('{"url":1,' + path.read_text()[1:-1] + ',"url":2}')
        self.report('duplicate JSON key')
        path.unlink()
        (dest / 'runner.log').write_text('failed to start')
        report = self.report('incomplete execution')
        self.assertIn('node-0000.json', report['errors'])
        self.assertEqual((dest / 'runner.log').read_text(), 'failed to start')

    def test_pass_requires_passing_assertions(self):
        dest = self.receipts()
        rows = json.loads((dest / 'results.json').read_bytes())
        raw = json.loads((dest / 'http-report.json').read_bytes())
        summary = json.loads((dest / 'summary.json').read_bytes())
        result = raw['results'][0]
        result.update(actual='PASS', unexpected=False)
        row = rows[result['test']]
        row['actual'] = 'PASS'
        summary['actual'] = dict(PASS=1, ERROR=1)
        raw['summary'].update(expected=1, unexpectedFail=1, byOutcome=summary['actual'])
        (dest / 'summary.json').write_text(json.dumps(summary))

        def replay(error=None):
            (dest / 'results.json').write_text(json.dumps(rows))
            (dest / 'http-report.json').write_text(json.dumps(raw))
            return self.report(error)['hosts']['node']['tested']

        self.assertEqual(replay('conflicting harness verdict'), 0)
        row['failed'] = []
        result.update(subtests=[], counts={'FAIL': 1})
        self.assertEqual(replay('conflicting harness verdict'), 0)
        result['counts'] = {'PASS': 2}
        self.assertEqual(replay(), 1)

    def test_partial_run_and_setup_errors(self):
        dest = self.receipts()
        path = dest.parent / 'run.json'
        run = json.loads(path.read_bytes())
        run['shards'].append('native-0000.json')
        path.write_text(json.dumps(run))
        other = dest.parent / 'native-0000'
        other.mkdir()
        (other / 'setup-error').write_text('host failed to start')
        report = self.report('host failed to start')
        self.assertEqual(report['hosts']['node']['tested'], 1)
        self.assertEqual(report['hosts']['native']['unrun'], 10)
        self.assertEqual(report['errors'], {'native-0000.json': 'host failed to start'})
        (dest.parent / 'setup-error').write_text('missing checkout')
        report = self.report('missing checkout')
        self.assertEqual(report['hosts']['node']['unrun'], 10)

    def test_duplicate_shards_never_launch(self):
        self.cli()
        self.cli('run', extra=['--receipts', 'receipts', '--shards', 'node-0000.json', 'node-0000.json'],
                 error='duplicate or unknown shard')
        self.assertFalse((self.root / 'receipts').exists())

    def test_selection_order_does_not_affect_bytes(self):
        self.cli()
        (self.root / 'selection').write_text(json.dumps(self.urls[::-1]))
        self.cli('verify')
        self.cli(output='copy')
        def contents(name):
            return {p.name: p.read_bytes() for p in (self.root / name).iterdir()}
        self.assertEqual(contents('out'), contents('copy'))

    def test_corrupted_shard_or_partial_plan(self):
        self.cli()
        path = self.root / 'out/node-0000.json'
        original = json.loads(path.read_bytes())
        for damaged in [original[:1], original * 2, original[::-1], [self.urls[3]]]:
            path.write_text(json.dumps(damaged))
            self.cli('verify', error='changed URLs')
        path.unlink()
        self.cli('verify', error='missing or extra')

    def test_unchanged_urls_with_changed_metadata(self):
        self.cli()
        path = self.root / 'inventory'
        data = json.loads(path.read_bytes())
        row = data['items']['testharness']['css/css-display/display.html'][1]
        row[1]['timeout'] = 'long'
        path.write_text(json.dumps(data))
        self.cli('verify', error='full WPT manifest digest mismatch')
        self.cli(output='changed', error='full WPT manifest digest mismatch')
        self.assertFalse((self.root / 'changed').exists())

    def test_export_disagreement(self):
        original = json.loads(self.baseline.read_bytes())
        for key, value, error in [
            ('missingReceipts', {'node': 6, 'native': 8, 'either': 7}, 'inconsistent inventory host counts'),
            ('countsSha256', 'stale', 'area counts differ'),
            ('runnerSha256', 'stale', 'fingerprint mismatch'),
        ]:
            with self.subTest(key=key):
                self.baseline.write_text(json.dumps({**original, key: value}))
                self.cli(error=error)

    def test_stale_setup(self):
        self.cli()
        path = self.root / 'out/plan.json'
        path.write_text(path.read_text().replace('31000', '31001'))
        self.cli('verify', error='differs from pinned setup')
        self.inputs('stale-' + PIN)
        self.cli('verify', error='revision mismatch')

    def test_inventory_conflicts_or_coverage_gap(self):
        self.cases.append(dict(self.cases[0], type='reftest'))
        self.inputs()
        self.cli(error='ambiguous inventory')
        self.cases.pop()
        self.cases.pop()
        self.inputs()
        self.cli(error='absent from inventory')
        self.urls.append(self.urls[0])
        self.inputs()
        self.cli(error='unique URLs')


if __name__ == '__main__':
    unittest.main()
