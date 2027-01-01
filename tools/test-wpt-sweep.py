"""Offline tests of the sweep: what is dealt out, kept of a run, merged and repeated."""

from collections import Counter
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


base = load(ROOT / 'tools/test-wpt-shards.py', 'test_wpt_shards')
BUILD = {'node': {'engine': 'e', 'host': 'n'}, 'native': {'engine': 'e', 'host': 's'}}


class Sweep(unittest.TestCase):
    def setUp(self):
        # The tiny inventory that the tests of the shards have.
        tiny = base.Shards('test_exact_coverage_and_host_contract')
        tiny.setUp()
        self.addCleanup(tiny.doCleanups)
        self.root, self.cases = tiny.root, tiny.cases
        shutil.copyfile(ROOT / 'tools/wpt-sweep.py', self.root / 'tools/wpt-sweep.py')
        self.sweep = load(self.root / 'tools/wpt-sweep.py', 'wpt_sweep')
        # A shard per URL tells them apart.
        self.sweep.SIZE = 1
        self.plan, self.files, self.sha = self.sweep.planned(self.root / 'inventory', 'all')

    def call(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            with mock.patch('sys.argv', ['wpt-sweep', *map(str, args)]):
                try:
                    self.sweep.main()
                except SystemExit as stop:
                    self.assertEqual(stop.code, 2, out.getvalue())
                    raise ValueError(out.getvalue()) from stop
        return out.getvalue()

    def deal(self, *args):
        out = self.root / 'batches.json'
        matrix = json.loads(self.call('batches', self.root / 'inventory', 'all', '--out', out, *args))
        return matrix['include'], json.loads(out.read_text())['batches']

    def batch(self, run, engine='node', number=0, actual='PASS', names=None, **more):
        names = self.sweep.units(self.plan, self.files, engine) if names is None else names
        path = self.root / 'runs' / str(run) / f'{engine}-{number:03}'
        path.mkdir(parents=True)
        index = {'version': 1, 'engine': engine, 'batch': number, 'plan': self.sha, 'commit': 'c', 'tree': 't', 'run': str(run),
                 'runAttempt': 1, 'image': ['u', '1'], 'fonts': 'f', 'env': {}, 'shards': names, 'errors': {}, 'left': [],
                 'build': BUILD.get(engine, {'chromium': '1'}), 'seconds': 3600, **more}
        (path / 'index.json').write_text(json.dumps(index))
        (path / 'rows.jsonl').write_text(''.join(json.dumps({'url': url, 'actual': actual, 'shard': name}) + '\n'
                                                 for name in names for url in json.loads(self.files[name])))
        return path

    def merge(self, *runs):
        out = self.root / 'merged'
        shutil.rmtree(out, ignore_errors=True)
        table = self.call('merge', self.root / 'inventory', 'all', *(self.root / 'runs' / str(run) for run in runs), '--out', out)
        return table, json.loads((out / 'totals.json').read_text())['engines']

    def test_every_shard_is_dealt_once_and_the_engines_advance_together(self):
        matrix, batches = self.deal('--jobs', 3)
        self.assertEqual([job['engine'] for job in matrix], ['chromium', 'native', 'node'] * 3)
        for engine, dealt in batches.items():
            names = [name for batch in dealt for name in batch]
            self.assertEqual(Counter(names), Counter(self.sweep.units(self.plan, self.files, engine)))
            self.assertLessEqual(max(map(len, dealt)) - min(map(len, dealt)), 1)
        # Chromium takes what the Node host has, with WPT's names.
        self.assertEqual(batches['chromium'], batches['node'])
        # The print tests have no shard, and are not lost.
        self.assertEqual(json.loads(self.files['print']), ['/svg/shapes/page.html'])

    def test_a_later_run_takes_only_what_is_left(self):
        names = self.sweep.units(self.plan, self.files, 'node')
        self.batch(1, names=names[:2])
        _, batches = self.deal('--engines', 'node', '--after', self.root / 'runs/1')
        self.assertEqual(sorted(name for batch in batches['node'] for name in batch), sorted(names[2:]))
        self.batch(2, plan='other')
        with self.assertRaisesRegex(ValueError, 'ran another plan'):
            self.deal('--after', self.root / 'runs/2')

    def test_the_first_attempt_stands_whatever_came_of_it(self):
        names = self.sweep.units(self.plan, self.files, 'node')
        first = self.batch(9, actual='CRASH', names=names[:1], errors={names[0]: 'no result'})
        self.batch(10, names=names[:-1])
        table, engines = self.merge(10, 9)
        rows = {row['url']: row['actual'] for row in map(json.loads, (self.root / 'merged/node.jsonl').read_text().splitlines())}
        for name in names[:-1]:
            for url in json.loads(self.files[name]):
                self.assertEqual(rows[url], 'CRASH' if name == names[0] else 'PASS')
        node = engines['node']
        self.assertEqual((node['runs'], node['errors'], node['shardsLeft']), (['10', '9'], {names[0]: 'no result'}, [names[-1]]))
        self.assertEqual(node['planned'], node['ran'] + len(json.loads(self.files[names[-1]])))
        self.assertIn('| node |', table)
        # A shard that gave nothing is no reason to take a later result of it.
        (first / 'rows.jsonl').write_text('')
        _, engines = self.merge(9, 10)
        self.assertEqual(engines['node']['noResult'], sorted(json.loads(self.files[names[0]])))

    def test_builds_and_plans_do_not_mix(self):
        names = self.sweep.units(self.plan, self.files, 'node')
        self.batch(1, names=names[:1])
        self.batch(2, names=names[1:], build={'engine': 'other', 'host': 'n'})
        with self.assertRaisesRegex(ValueError, 'mixed builds'):
            self.merge(1, 2)
        self.batch(3, names=names[1:], plan='other')
        with self.assertRaisesRegex(ValueError, 'another plan'):
            self.merge(1, 3)
        with self.assertRaisesRegex(ValueError, 'no batches'):
            self.merge(4)

    def test_repeats_take_each_failure_and_a_sample_of_the_rest(self):
        names = self.sweep.units(self.plan, self.files, 'native')
        self.batch(1)
        self.batch(1, 'native', actual='FAIL', names=names[:1])
        self.batch(1, 'native', 1, names=names[1:])
        self.merge(1)
        out = self.root / 'selection.json'
        failed = json.loads(self.files[names[0]])
        self.call('again', self.root / 'inventory', 'all', self.root / 'merged', '--sample', 100, '--out', out)
        chosen = json.loads(out.read_text())
        self.assertEqual(len(chosen), len(failed) + 1)
        self.assertLessEqual(set(failed), set(chosen))
        # It is a selection that the plan takes.
        self.sweep.planned(self.root / 'inventory', out)

    def run_batch(self, execute, engine='node', reconcile=None, prints=()):
        matrix, batches = self.deal('--engines', engine, '--jobs', 1)
        shards, out = self.sweep.shards, self.root / 'swept'
        env = {'WPT_SRC': str(self.root), 'KITESURF_SRC': str(self.root), 'GITHUB_RUN_ID': '7'}
        with mock.patch.dict('os.environ', env), \
                mock.patch.object(self.sweep.subprocess, 'check_output', return_value=b''), \
                mock.patch.object(self.sweep, 'warm'), mock.patch.object(self.sweep, 'adopt_orphans'), \
                mock.patch.object(self.sweep, 'reap'), mock.patch.object(self.sweep.signal, 'signal'), \
                mock.patch.object(self.sweep, 'print_tests', return_value=iter(prints)), \
                mock.patch.object(shards, 'current_builds', return_value=('c', 't', BUILD)), \
                mock.patch.object(shards, 'build_report', return_value={}), \
                mock.patch.object(shards, 'execute', side_effect=execute), \
                mock.patch.object(shards, 'reconcile', side_effect=reconcile or (lambda *args: {})):
            log = self.call('run', self.root / 'inventory', 'all', self.root / 'batches.json', engine, 0, '--out', out)
        path = out / f'{engine}-000'
        rows = [json.loads(line) for line in (path / 'rows.jsonl').read_text().splitlines()]
        return json.loads((path / 'index.json').read_text()), rows, log, path

    def write(self, dest, urls, **row):
        dest.mkdir()
        (dest / 'http-report.json').write_text(json.dumps({'results': [{'test': url, 'actual': 'PASS', **row} for url in urls]}))
        (dest / 'results.json').write_text(json.dumps({url: {} for url in urls}))

    def test_a_batch_goes_on_after_a_shard_that_hangs_or_proves_nothing(self):
        hung, odd = [s['tests'] for s in self.plan['hosts']['node']['shards']][:2]

        def execute(directory, dest, host, shard, config, flags=(), limit=None):
            self.assertEqual((flags, limit), ((), self.sweep.LIMIT))
            if shard['tests'] == hung:
                raise subprocess.TimeoutExpired('node', limit)
            self.write(dest, json.loads((directory / shard['tests']).read_bytes()), actual='FAIL', durationMs=5, subtests=[
                {'name': 'a', 'status': 'PASS'}, *({'name': name, 'status': 'FAIL', 'message': 'same'} for name in 'bcdef')])

        def reconcile(dest, host, shard, *_):
            if shard['tests'] == odd:
                raise ValueError('wrong origin')
            return {}

        prints = [{'url': '/svg/shapes/page.html', 'actual': 'PASS'}]
        index, rows, log, path = self.run_batch(execute, reconcile=reconcile, prints=prints)
        self.assertEqual(index['shards'], self.sweep.units(self.plan, self.files, 'node'))
        self.assertEqual(index['errors'], {hung: f'no result after {self.sweep.LIMIT} seconds', odd: 'ValueError: wrong origin'})
        self.assertEqual((index['left'], index['run'], index['build']), ([], '7', BUILD['node']))
        self.assertEqual({row['shard'] for row in rows if row.get('unverified')}, {odd})
        self.assertNotIn(hung, {row['shard'] for row in rows})
        row = next(row for row in rows if row['shard'] not in (odd, 'print'))
        self.assertEqual((row['pass'], row['fail'], row['ms']), (1, 5, 5))
        self.assertEqual(row['messages'], [['FAIL', 'same', 5, ['b', 'c', 'd']]])
        self.assertIn('ERROR ValueError: wrong origin', log)
        with tarfile.open(path / 'raw.tar.xz') as archive:
            self.assertIn('raw/report.json', archive.getnames())

    def test_a_batch_that_is_stopped_says_what_is_left(self):
        def execute(*_, **__):
            raise KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.run_batch(execute)
        index = json.loads((self.root / 'swept/node-000/index.json').read_text())
        self.assertEqual((index['shards'], index['left'][0]), (['print'], self.plan['hosts']['node']['shards'][0]['tests']))

    def test_chromium_discloses_its_setup(self):
        config = self.plan['setup']
        shard = self.plan['hosts']['node']['shards'][0]
        urls = json.loads(self.files[shard['tests']])
        dest = self.root / 'receipt'
        self.write(dest, urls)
        good = {'once': True, 'retries': 0, 'coverage': {'ok': True}, 'timeoutMs': int(config['env']['TIMEOUT']),
                'workers': int(config['env']['WORKERS']), 'build': {'chromium': 'v'}, 'chromiumArgs': ['--x'],
                'wptHost': self.sweep.shards.HOSTS['node']['origin'], 'freshContext': False}
        (dest / (shard['protocol'] + '-report.json')).write_bytes((dest / 'http-report.json').read_bytes())
        with mock.patch.object(self.sweep.shards, 'check_shard_result'):
            (dest / 'summary.json').write_text(json.dumps(good))
            self.sweep.check_reference(dest, shard, urls, config, 'v', {})
            for change in ({'chromiumArgs': None}, {'retries': 1}, {'timeoutMs': 60000}, {'build': {'chromium': 'w'}}, {'freshContext': True}):
                (dest / 'summary.json').write_text(json.dumps(good | change))
                with self.assertRaisesRegex(ValueError, 'wrong setup'):
                    self.sweep.check_reference(dest, shard, urls, config, 'v', {})
            (dest / 'summary.json').write_text(json.dumps(good))
            with self.assertRaisesRegex(ValueError, 'incomplete'):
                self.sweep.check_reference(dest, shard, [*urls, '/other.html'], config, 'v', {})

    def test_the_workflow_only_runs_when_asked_to(self):
        text = (ROOT / '.github/workflows/wpt-sweep.yml').read_text()
        head = text[text.index('\non:'):text.index('\npermissions:')]
        self.assertEqual(re.findall(r'(?m)^  (\w+):', head), ['workflow_dispatch'])
        self.assertIn('permissions:\n  contents: read\n  actions: read\n', text)
        self.assertIn('fail-fast: false', text)
        for ref in re.findall(r'uses:\s*(\S+)', text):
            self.assertRegex(ref, r'^[\w.-]+/[\w./-]+@[a-f0-9]{40}$')
        revisions = json.loads((ROOT / 'test/scorecard-manifest.json').read_text())['revisions']
        self.assertIn('WPT_PIN: ' + revisions['wpt'], text)
        self.assertIn('ref: ' + revisions['wpt'], text)


if __name__ == '__main__':
    unittest.main()
