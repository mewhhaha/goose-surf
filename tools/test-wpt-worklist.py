"""Offline tests of the worklist: the cause of each failure, the classes, and the files."""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('wpt_worklist', ROOT / 'tools/wpt-worklist.py')
worklist = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worklist)

DRIVER = 'set_permission() is not implemented by testdriver-vendor.js'
# URL: [what Node, native and Chromium gave, the message, the source]
TESTS = {
    '/api/new.html': ['FFP', 'NewThing is not defined', '<script>new NewThing()</script>'],
    '/api/word.html': ['FFF', 'assert_equals: expected 1 but got 2', '<script>f(NewThing)</script>'],
    '/css/function.html': ['FFP', 'assert_true: expected true got false', '<style>div { width: new-size(1px) }</style>'],
    '/css/linked.html': ['FFP', 'assert_equals: a', '<link rel=stylesheet href="style/a.css">'],
    '/css/old.html': ['FFF', 'assert_equals: a', '<style>div { -moz-thing: 1 }</style>'],
    '/driver/permission.html': ['TTP', DRIVER, ''],
    '/gone/crash.html': ['CPP', '', ''],
    '/gone/flaky.html': ['FFP', 'assert_equals: a', ''],
    '/names/a.html?x': ['PFP', 'assert_equals: a', ''],
    '/names/b.html': ['PFP', 'assert_equals: a', ''],
    '/ok/a.html': ['PPP', '', ''],
    '/ok/ahead.html': ['PPF', '', ''],
    '/ok/lost.html': ['PP-', '', ''],
    '/infrastructure/expected-fail/timeout.html': ['TTT', '', ''],
}
AGAIN = {'/gone/flaky.html': 'PPP', '/gone/crash.html': 'CPP', '/names/a.html?x': 'PFP', '/ok/a.html': 'PTP', '/ok/lost.html': 'PPT'}
NAMED = {'/names/a.html?x': 'PASS', '/names/b.html': 'FAIL'}
ACTUAL = {'P': 'PASS', 'F': 'FAIL', 'T': 'TIMEOUT', 'C': 'CRASH'}
NODE = {'gitCommit': 'c' * 40, 'hostMode': 'node'}


def tree(urls):
    """The items of a manifest."""
    out = {}
    for url in urls:
        path, query = (url + '?').split('?')[:2]
        *parts, name = path.strip('/').split('/')
        place = out
        for part in parts:
            place = place.setdefault(part, {})
        place.setdefault(name, ['hash']).append([url[1:] if query else None, {}])
    return out


class Worklist(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / 'wpt/interfaces').mkdir(parents=True)
        (self.root / 'wpt/interfaces/new.idl').write_text('// Source: The New API (https://example.com/)\n')
        for url, (_, _, source) in TESTS.items():
            self.file('wpt' + url.split('?')[0], source)
        self.file('wpt/css/style/a.css', '@new-rule x { a { b: c } } div { color: red }')
        self.file('wpt/infrastructure/metadata/infrastructure/expected-fail/timeout.html.ini',
                  '[timeout.html]\n  expected: TIMEOUT\n  [Never]\n    expected: NOTRUN\n')
        self.file('wpt/infrastructure/metadata/infrastructure/expected-fail/other.html.ini',
                  '[other.html]\n  expected:\n    if product == "x": FAIL\n')
        self.file('wpt/third_party/early.js', '/*---\nfeatures: [BigInt]\n---*/')
        self.file('wpt/third_party/test262/test/built-ins/Map/a.js', '/*---\nfeatures:\n  - one\n  - two\n---*/')
        self.json('inventory', {'version': 9, 'items': {
            'testharness': tree(TESTS), 'manual': tree(['/manual/a.html']), 'aamtest': tree(['/aam/a.py', '/aam/b.py']),
            'test262': tree(['/third_party/test262/test/built-ins/Map/a.js', '/third_party/early.js']), 'support': {'x': ['hash', [None, {}]]}}})
        self.merged('first', {engine: {url: seen[i] for url, (seen, *_) in TESTS.items()} for i, engine in enumerate(worklist.ENGINES)})
        again = {engine: {url: seen[i] for url, seen in AGAIN.items()} for i, engine in enumerate(worklist.ENGINES)}
        self.merged('again', {**again, 'named': {url: actual[0] for url, actual in NAMED.items()}})
        interfaces = [['new', 'NewThing', None, 'global'], ['new', 'NewThing', 'startThing', 'prototype'], ['old', 'Node', None, 'global']]
        declarations = [['width', 'new-size(1px)'], ['width', 'auto'], ['-moz-thing', '1']]
        asked = {'interfaces': interfaces, 'declarations': declarations, 'selectors': [], 'rules': ['@new-rule x {}']}
        missing = {'interfaces': interfaces[:2], 'declarations': [declarations[0], declarations[2]], 'selectors': [], 'rules': asked['rules']}
        self.json('surf', {'build': NODE, 'asked': asked, 'missing': missing})
        self.json('reference', {'build': {'chromium': 'HeadlessChrome/159'}, 'asked': asked,
                                'missing': {'interfaces': [], 'declarations': [declarations[2]], 'selectors': [], 'rules': []}})
        self.json('features', {'data': {'wide': ['/css/old.html', '/css/linked.html'], 'narrow': ['/css/old.html']}})
        for host in worklist.HOSTS:
            self.json('262-' + host, {'host': host, 'build': NODE, 'rows': [
                {'url': '/third_party/test262/test/built-ins/Map/a.js', 'path': 'third_party/test262/test/built-ins/Map/a.js', 'status': 'fail',
                 'reason': 'assertion', 'observedType': 'Test262Error'},
                {'url': '/third_party/early.js', 'path': 'third_party/early.js', 'status': 'fail', 'reason': 'wrong-phase', 'observedType': 'String'}]})
        self.json('aam', {'commit': 'd' * 40, 'rows': [{'url': url, 'host': host, 'status': status, 'attempt': 1}
                                                      for url, status in (('/aam/a.py', 'fail'), ('/aam/b.py', 'unavailable-platform-api'))
                                                      for host in worklist.HOSTS]})
        self.file('reasons', 'url\tkind\treason\n/aam/a.py\ttest\tIt expects | a <b>\n')

    def file(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def json(self, name, value):
        self.file(name, json.dumps(value))

    def merged(self, name, engines):
        totals = {}
        for engine, outcomes in engines.items():
            self.file(f'{name}/{engine}.jsonl', ''.join(json.dumps(
                {'url': url, 'actual': ACTUAL[seen], 'shard': 's', **({'messages': [[ACTUAL[seen], TESTS[url][1], 1, ['a']]]} if seen != 'P' else {})})
                + '\n' for url, seen in outcomes.items() if seen != '-'))
            totals[engine] = {'build': {'chromium': 'Chrome 159'} if engine == 'chromium' else NODE, 'commit': 'c' * 40, 'tree': 't',
                              'env': {'TIMEOUT': '31000'}, 'planned': len(outcomes), 'errors': {}, 'shardsLeft': [],
                              'noResult': [url for url, seen in outcomes.items() if seen == '-']}
        self.json(f'{name}/totals.json', {'plan': 'p', 'engines': totals})

    def call(self, action, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), mock.patch('sys.argv', ['wpt-worklist', action, *map(str, args)]):
            worklist.main()
        return out.getvalue()

    def write(self, *args):
        at = self.root
        self.call('write', at / 'inventory', at / 'first', at / 'wpt', '--probe', at / 'surf', '--reference', at / 'reference',
                  '--features', at / 'features', '--repeats', at / 'again', '--test262', at / '262-node', at / '262-native',
                  '--receipts', at / 'aam', '--reasons', at / 'reasons', '--out', at / 'out', '--document', at / 'out.md', *args)
        causes = json.loads((at / 'out/causes.json').read_text())
        return causes, json.loads((at / 'out/summary.json').read_text()), (at / 'out.md').read_text()

    def test_every_failure_has_one_cause_with_crashes_first(self):
        causes, summary, _ = self.write()
        found = {directory + name: cause['id'] for cause in causes for directory, names in cause['urls'].items() for name in names}
        self.assertEqual(found, {
            '/gone/crash.html': 'crash', '/gone/flaky.html': 'flaky', '/names/a.html?x': 'native-names',
            '/names/b.html': 'names: behaves otherwise', '/api/new.html': 'api:new', '/api/word.html': 'api: behaves otherwise',
            '/css/function.html': 'css:new-size()', '/css/linked.html': 'css:@new-rule', '/css/old.html': 'narrow: behaves otherwise',
            '/driver/permission.html': 'driver', '/third_party/early.js': 'test262:early-errors',
            '/third_party/test262/test/built-ins/Map/a.js': 'test262:built-ins/Map', '/aam/a.py': 'aamtest:it-expects-a-b'})
        self.assertEqual(sum(cause['count'] for cause in causes), len(found))
        self.assertEqual(causes[0]['id'], 'crash')
        by = {cause['id']: cause for cause in causes}
        self.assertEqual((by['api:new']['title'], by['api:new']['lacks'], by['api:new']['classes']), ('No The New API', ['NewThing'], {'a': 1}))
        self.assertEqual((by['native-names']['oneHost'], by['crash']['oneHost'], by['aamtest:it-expects-a-b']['where']), ([0, 1], [1, 0], 'test'))
        self.assertEqual(summary['named'], {'tried': 2, 'passed': 1})

    def test_each_url_of_the_manifest_has_one_class(self):
        _, summary, _ = self.write()
        classes = summary['classes']
        self.assertEqual(classes['sweep'], {'a': 6, 'b': 2, 'c': 2, 'd': 1, 'e': 2, 'pass': 1})
        self.assertEqual((classes['manual'], classes['aamtest'], classes['test262']), ({'d': 1}, {'f': 1, 'd': 1}, {'f': 2}))
        self.assertEqual(sum(sum(groups.values()) for groups in classes.values()), len(worklist.cases_of(self.root / 'inventory')))

    def test_repeats_change_no_first_attempt_but_fill_in_for_a_runner_that_died(self):
        _, summary, _ = self.write()
        chromium, native = summary['engines']['chromium'], summary['engines']['native']
        self.assertEqual((chromium['late'], chromium['noResult'], chromium['ran']), (['/ok/lost.html'], [], len(TESTS)))
        self.assertEqual(native['total']['PASS'], sum(seen[1] == 'P' for seen, *_ in TESTS.values()))
        self.assertEqual(native['repeats'], {'repeated': 5, 'passedFirst': 3, 'thenNot': 1, 'failedFirst': 2, 'thenPassed': 1})
        changed = json.loads((self.root / 'out/repeats.json').read_text())
        self.assertEqual(changed, {'/gone/': {'flaky.html': {'node': 'FP', 'native': 'FP'}}, '/ok/': {'a.html': {'native': 'PT'}}})

    def test_a_fault_in_the_setup_of_chromium_can_be_corrected(self):
        self.merged('second', {'chromium': {'/gone/flaky.html': 'F', '/css/old.html': 'P'}})
        before, after = (self.write(*more)[1] for more in ((), ('--corrected', self.root / 'second')))
        self.assertEqual(before['corrected'], {})
        self.assertEqual(after['corrected'], {'/css/': {'old.html': TESTS['/css/old.html'][0][2] + 'P'}, '/gone/': {'flaky.html': 'PF'}})
        self.assertEqual(after['engines']['node']['total'], before['engines']['node']['total'])
        self.assertEqual(after['engines']['chromium']['ran'], before['engines']['chromium']['ran'])

    def test_the_files_say_what_came_of_each_url(self):
        causes, summary, text = self.write()
        with mock.patch.object(worklist, 'SWEEP', self.root / 'out'):
            lines = self.call('outcomes', self.root / 'inventory').splitlines()
            self.assertEqual(dict(line.split(' ', 1)[::-1] for line in lines),
                             {url: seen.replace('-', 'T') for url, (seen, *_) in TESTS.items()})
            self.assertEqual(self.call('outcomes', self.root / 'inventory', '/names/a'), 'PFP /names/a.html?x\n')
            self.assertEqual(self.call('urls', 'flaky'), 'FFP /gone/flaky.html\n')
            self.assertEqual(self.call('urls', 'flaky', '--json'), '["/gone/flaky.html"]\n')
        for name, digest in summary['sha256'].items():
            self.assertEqual(worklist.digest(self.root / 'out' / name), digest)
        self.assertIn(r'It expects \| a &lt;b>', text)
        for line in text.splitlines():
            self.assertNotRegex(line, r'\bNone\b')
        before = {path.name: path.read_bytes() for path in (self.root / 'out').iterdir()}
        self.write()
        self.assertEqual(before, {path.name: path.read_bytes() for path in (self.root / 'out').iterdir()})

    def test_a_second_receipt_of_a_url_is_refused(self):
        rows = json.loads((self.root / 'aam').read_text())
        self.json('aam', {**rows, 'rows': rows['rows'] + rows['rows'][:1]})
        with self.assertRaisesRegex(ValueError, 'twice'):
            self.write()

    def test_features_lists_what_the_failing_tests_use(self):
        found = json.loads(self.call('features', self.root / 'inventory', self.root / 'first', self.root / 'wpt'))
        self.assertIn(['width', 'new-size(1px)'], found['declarations'])
        self.assertEqual((found['selectors'], found['rules']), (['a', 'div'], []))

    def test_css_is_read_with_its_strings_comments_and_nesting(self):
        declarations, selectors, rules = worklist.css_of('/a.html', '''<style><!-- a:is(b) { color: red; c > d { --x: 1; margin : 1px 2px!important } }
            /* e { f: g } */ @media (x) { h::after { content: "}"; width: var(--y) } } @font-face { src: url(a) } @keyframes k { from { top: 0 } } -->
            </style><p style="left: 1px">''')
        self.assertEqual(declarations, {('color', 'red'), ('margin', '1px 2px'), ('content', '"}"'), ('top', '0'), ('left', '1px')})
        self.assertEqual((selectors, rules), ({'a:is(b)', 'c > d', 'h::after'}, {'@media', '@font-face', '@keyframes'}))

    def test_the_written_causes_are_whole(self):
        written = json.loads((ROOT / 'tools/wpt-causes.json').read_text())
        for rule in written['rules']:
            # Something has to tell it from the others.
            self.assertTrue(rule.keys() & {'url', 'says', 'source', 'hosts', 'outcomes'}, rule['id'])
            self.assertTrue(rule['title'] and rule['fix'], rule['id'])
            self.assertIn(rule['where'], ('browser', 'plan', 'build', 'runner', 'policy', 'test'))
            for key in ('url', 'says', 'source', 'outcomes'):
                re.compile(rule.get(key, ''))
        for rule in written['test262'] + written['crashes']:
            re.compile(rule['path' if 'path' in rule else 'url'])
            self.assertTrue(rule['title'] and rule['fix'])


if __name__ == '__main__':
    unittest.main()
