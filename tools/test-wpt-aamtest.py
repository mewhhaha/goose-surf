"""Offline checks of the stock aamtest runner. No browser, bus or WPT checkout needed."""
from importlib import import_module
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
aamtest, ledger = import_module('wpt-aamtest'), import_module('wpt-ledger')

BUTTON, LINK = '/core-aam/aamtests/role/button.py', '/mathml-aam/aamtests/role/link.py'
# The one test with no assertion for AT-SPI.
MAC = '/mathml-aam/aamtests/attribute/mmultiscripts.py'


def result(test, *subtests, status='OK'):
    return dict(test=test, status=status, message=None, subtests=[dict(name=f't{i}', status=s, message=None) for i, s in enumerate(subtests)])


class Runner(unittest.TestCase):
    def test_exact_urls_and_deadlines(self):
        manifest = dict(items=dict(wdspec={'x.py': ['h', [None, {}]]}, aamtest={'core-aam': dict(aamtests=dict(role={
            'button.py': ['h', [None, {}]], 'two.py': ['h', ['core-aam/aamtests/role/two.py?a', {}], ['core-aam/aamtests/role/two.py?b', dict(timeout='long')]]}))}))
        self.assertEqual(aamtest.inventory(manifest), {BUTTON: None, '/core-aam/aamtests/role/two.py?a': None, '/core-aam/aamtests/role/two.py?b': 'long'})

    def test_which_platforms_a_test_is_for(self):
        self.assertEqual(aamtest.fixtures('/core-aam/aamtests/role/other.py'), ['atspi'])
        self.assertEqual(aamtest.fixtures(BUTTON), ['atspi', 'axapi', 'uia'])
        self.assertEqual(aamtest.fixtures(MAC), ['axapi'])
        self.assertEqual([url for url, listed in aamtest.PINS['fixtures'].items() if aamtest.PROVIDER not in listed], [MAC])

    def test_a_row_says_what_happened_here_only(self):
        cases = dict.fromkeys((BUTTON, LINK, MAC, '/core-aam/aamtests/role/gone.py', '/core-aam/aamtests/role/empty.py'))
        rows = {row['url']: row for row in aamtest.rows(cases, dict(results=[
            result(BUTTON, 'PASS'), result(LINK, 'PASS', 'FAIL'), result(MAC), result('/core-aam/aamtests/role/empty.py')]))}
        self.assertEqual({url: row['status'] for url, row in rows.items()}, {
            BUTTON: 'pass', LINK: 'fail', MAC: 'unavailable-platform-api', '/core-aam/aamtests/role/gone.py': 'incomplete', '/core-aam/aamtests/role/empty.py': 'harness_error'})
        self.assertEqual(rows[LINK]['subtests'], dict(fail=1, **{'pass': 1}))
        self.assertIn('axapi', rows[MAC]['reason'])
        # A test that isn't for this platform and still did something is not explained away.
        for odd, status in [(result(MAC, 'ERROR'), 'setup_error'), (result(MAC, status='ERROR'), 'harness_error'), (result(MAC, 'FAIL'), 'fail')]:
            self.assertEqual(aamtest.rows({MAC: None}, dict(results=[odd]))[0]['status'], status)

    def test_the_ledger_takes_a_receipt(self):
        pin, tree, commit = 'a' * 40, 'c' * 40, 'd' * 40
        build = dict(gitCommit=commit, gitTree=tree, hostMode='native', hostSha256='e' * 64, ksEngineSha256='f' * 64)
        rows = aamtest.rows(dict.fromkeys((BUTTON, LINK, MAC)), dict(results=[result(BUTTON, 'PASS'), result(LINK, 'PASS', 'FAIL'), result(MAC)]))
        receipt = aamtest.receipt(build, 'native', pin, rows)
        evidence = ledger.Evidence(pin, receipt['manifestSha256'], {url: dict(type='aamtest', url=url) for url in (BUTTON, LINK, MAC)})
        evidence.aamtest_receipt(json.loads(json.dumps(receipt)), dict(pin=pin, tree=tree, commit=commit, run='local', runAttempt=1))
        self.assertEqual({url: dict(found) for (url, host), found in evidence.reports.items() if host == 'native'},
                         {BUTTON: {(1, 1): {'pass'}}, LINK: {(1, 1): {'fail'}}, MAC: {(1, 1): {'unavailable-platform-api'}}})
        # A pass can only come from the platform that the test asserts.
        receipt['rows'][2] |= dict(status='pass', subtests={'pass': 1})
        del receipt['rows'][2]['reason']
        with self.assertRaises(ValueError):
            evidence.aamtest_receipt(receipt, dict(pin=pin, tree=tree, commit=commit, run='local', runAttempt=1))

    def test_the_program_of_the_registry(self):
        self.assertEqual(aamtest.registry('[D-BUS Service]\nName=org.a11y.atspi.Registry\nExec=/usr/libexec/at-spi2-registryd --use-gnome-session\n'), '/usr/libexec/at-spi2-registryd')
        with self.assertRaises(ValueError):
            aamtest.registry('[D-BUS Service]\n')


if __name__ == '__main__':
    unittest.main()
