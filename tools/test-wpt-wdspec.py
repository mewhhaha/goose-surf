"""Offline checks of the stock wdspec runner. No browser or WPT checkout needed."""
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import ModuleType, SimpleNamespace
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent


def load(name, path):
    spec = spec_from_file_location(name, path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sys.path.insert(0, str(HERE))
wdspec = load('wpt_wdspec', HERE / 'wpt-wdspec.py')
ledger = load('wpt_ledger', HERE / 'wpt-ledger.py')

CLASSIC = '/webdriver/tests/classic/get_title/get.py'
LONG = '/webdriver/tests/classic/print/printcmd.py'


def result(test=CLASSIC, status='OK', *subtests, message=None):
    return dict(test=test, status=status, message=message, subtests=[dict(name=f't{i}', status=s, message=None) for i, s in enumerate(subtests)])


def product():
    """The product module, without wptrunner itself."""
    def stub(name, **members):
        module = ModuleType(name)
        vars(module).update(members)
        return module

    class Browser:
        def __init__(self, logger, webdriver_binary=None, webdriver_args=None, port=None, **kwargs):
            self.webdriver_binary, self.webdriver_args, self.port = webdriver_binary, webdriver_args, port

    stubs = [stub('wptrunner'), stub('wptrunner.browsers'),
             stub('wptrunner.browsers.base', WebDriverBrowser=Browser, get_timeout_multiplier=None),
             stub('wptrunner.executors', executor_kwargs=lambda *args, **kwargs: dict(timeout_multiplier=1)),
             stub('wptrunner.executors.base', PytestExecutor=object), stub('wptrunner.products', Product=SimpleNamespace)]
    with mock.patch.dict(sys.modules, {m.__name__: m for m in stubs}):
        return load('goose_surf_product', HERE / 'wpt-product/goose_surf_product.py')


CONFIG = SimpleNamespace(
    ssl_config=dict(ca_cert_path='/run/ca.pem'), browser_host='web-platform.test', alternate_hosts={'alt': 'not-web-platform.test'},
    ports={'http': [9000, 9001], 'http-local': [9002], 'https': [9004], 'ws': [9008], 'wss': [9009], 'h2': [9010], 'dns': [9013]})


class Inventory(unittest.TestCase):
    def test_exact_urls_and_deadlines(self):
        manifest = dict(items=dict(testharness=dict(webdriver=dict(tests=dict(classic={'x.html': ['h', [None, {}]]}))), wdspec=dict(
            webdriver=dict(tests=dict(
                classic=dict(get_title={'get.py': ['h', [None, {}]]}, print={'printcmd.py': ['h', [None, dict(timeout='long')]]},
                             variants={'v.py': ['h', ['webdriver/tests/classic/variants/v.py?a', {}], ['webdriver/tests/classic/variants/v.py?b', {}]]}),
                bidi={'b.py': ['h', [None, {}]]}, interop={'i.py': ['h', [None, {}]]})),
            infrastructure=dict(webdriver=dict(tests={'test_load_file.py': ['h', [None, {}]]})))))
        self.assertEqual(wdspec.inventory(manifest, 'bidi'), {'/webdriver/tests/bidi/b.py': None})
        self.assertEqual(wdspec.inventory(manifest, 'interop'), {'/webdriver/tests/interop/i.py': None})
        self.assertEqual(wdspec.inventory(manifest, 'classic'), {
            CLASSIC: None, LONG: 'long', '/webdriver/tests/classic/variants/v.py?a': None, '/webdriver/tests/classic/variants/v.py?b': None,
            wdspec.INFRASTRUCTURE: None})

    def test_each_host_has_certificates_for_its_own_names(self):
        pinned = wdspec.certificates('node', Path('/wpt'), None)
        self.assertEqual([str(p) for p in pinned], [f'/wpt/tools/certs/{n}' for n in ('cacert.pem', 'web-platform.test.key', 'web-platform.test.pem')])
        seen = set()
        for _ in range(2):
            with TemporaryDirectory() as folder:
                authority, key, certificate = wdspec.certificates('native', Path('/wpt'), folder)
                seen.add(authority.read_text())
                self.assertIn('PRIVATE KEY', key.read_text())
                self.assertEqual(key.stat().st_mode & 0o777, 0o600)
                self.assertIn('CERTIFICATE', certificate.read_text())
        self.assertEqual(len(seen), 2)

    def test_ports_stay_in_the_range_that_was_given(self):
        ports = wdspec.ports(9100)
        self.assertEqual({p for listed in ports.values() for p in listed}, set(range(9100, 9114)))
        self.assertEqual([len(ports['http']), len(ports['https'])], [2, 2])


class Outcomes(unittest.TestCase):
    def test_every_outcome_keeps_what_happened(self):
        for given, status in [
            (result(CLASSIC, 'OK', 'PASS', 'PASS'), 'pass'), (result(CLASSIC, 'OK', 'PASS', 'FAIL', 'ERROR'), 'fail'),
            (result(CLASSIC, 'OK', 'PASS', 'ERROR'), 'setup_error'), (result(CLASSIC, 'TIMEOUT', 'PASS'), 'timeout'),
            (result(CLASSIC, 'EXTERNAL-TIMEOUT'), 'timeout'), (result(CLASSIC, 'ERROR', message='gone'), 'harness_error'),
            (result(CLASSIC, 'CRASH'), 'harness_error'), (result(CLASSIC, 'OK'), 'harness_error'),
            (result(CLASSIC, 'OK', 'SKIP', 'PASS'), 'skipped'), (result(CLASSIC, 'SKIP'), 'skipped')]:
            with self.subTest(status=status, given=given):
                row = wdspec.verdict(given)
                self.assertEqual(row['status'], status)
                self.assertEqual('reason' in row, status in ('setup_error', 'harness_error', 'skipped'))
        self.assertEqual(wdspec.verdict(result(CLASSIC, 'OK', 'PASS', 'FAIL', 'ERROR'))['subtests'], dict(error=1, fail=1, **{'pass': 1}))

    def test_rows_cover_every_case_once(self):
        cases = {CLASSIC: None, LONG: 'long', wdspec.INFRASTRUCTURE: None}
        report = dict(results=[result(CLASSIC, 'OK', 'PASS')])
        rows = wdspec.rows(cases, report)
        self.assertEqual([(r['url'], r['family'], r['status']) for r in rows],
                         [(CLASSIC, 'classic', 'pass'), (LONG, 'classic', 'incomplete'), (wdspec.INFRASTRUCTURE, 'infrastructure', 'incomplete')])
        self.assertEqual([wdspec.family(f'/webdriver/tests/{x}.py') for x in ('bidi/log/x', 'interop/x', 'x')], ['bidi', 'interoperability', None])
        for bad in (dict(results=report['results'] * 2), dict(results=[result('/webdriver/tests/bidi/x.py')])):
            with self.assertRaises(ValueError):
                wdspec.rows(cases, bad)

    def test_the_ledger_takes_a_receipt(self):
        rows = wdspec.rows({CLASSIC: None, LONG: 'long'}, dict(results=[result(CLASSIC, 'OK', 'PASS', 'FAIL')]))
        pin, sha, tree, commit = 'a' * 40, 'b' * 64, 'c' * 40, 'd' * 40
        build = dict(gitCommit=commit, gitTree=tree, hostMode='native', hostSha256='e' * 64, ksEngineSha256='f' * 64)
        receipt = wdspec.receipt(build, 'native', pin, rows)
        self.assertEqual(receipt['manifestSha256'], wdspec.MANIFEST_SHA256)
        receipt['manifestSha256'] = sha
        evidence = ledger.Evidence(pin, sha, {url: dict(type='wdspec', url=url) for url in (CLASSIC, LONG)})
        evidence.wdspec_receipt(receipt, dict(pin=pin, tree=tree, commit=commit, run='local', runAttempt=1))
        self.assertEqual({url: dict(found) for (url, host), found in evidence.reports.items() if host == 'native'},
                         {CLASSIC: {(1, 1): {'fail'}}, LONG: {(1, 1): {'incomplete'}}})


class Checkout(unittest.TestCase):
    def test_a_changed_or_other_checkout_is_refused(self):
        with TemporaryDirectory() as folder:
            def git(*args):
                return subprocess.check_output(['git', '-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.test', *args], text=True).strip()
            git('init', '-q')
            Path(folder, 'a').write_text('a')
            git('add', 'a')
            git('commit', '-qm', 'a')
            head = git('rev-parse', 'HEAD')
            wdspec.verify_checkout(Path(folder), head)
            with self.assertRaises(ValueError):
                wdspec.verify_checkout(Path(folder), 'f' * 40)
            Path(folder, 'a').write_text('b')
            with self.assertRaises(ValueError):
                wdspec.verify_checkout(Path(folder), head)


class Product(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = product()

    def test_it_is_a_stock_entry_point(self):
        lines = (HERE / 'wpt-product/goose_surf-1.0.dist-info/entry_points.txt').read_text().split()
        self.assertEqual(lines, ['[wptrunner.products]', 'goose_surf', '=', 'goose_surf_product:product'])
        made = self.module.product()
        self.assertEqual((made.name, list(made.executor_classes)), ('goose_surf', ['wdspec', 'aamtest']))

    def test_origins_are_the_servers_and_nothing_else(self):
        node = self.module.origins(CONFIG, False)
        self.assertEqual(len(node), 6 * 5)
        self.assertIn('https://*.not-web-platform.test:9004', node)
        self.assertIn('http://127.0.0.1:9002', node)
        self.assertFalse([o for o in node if ':9010' in o or ':9013' in o])
        # The native host only has loopback's own names.
        self.assertEqual({o.split('/')[2].split(':')[0] for o in self.module.origins(CONFIG, True)}, {'127.0.0.1'})
        local = SimpleNamespace(**{**vars(CONFIG), **wdspec.LOOPBACK})
        for native in (False, True):
            self.assertEqual({o.split('/')[2].split(':')[0] for o in self.module.origins(local, native)}, {'127.0.0.1', 'localhost'})
        self.assertIn('https://localhost:9004', self.module.origins(local, True))

    def test_the_command_checks_certificates(self):
        for host in ('node', 'native'):
            browser = self.module.GooseSurfBrowser(None, webdriver_binary='driver', webdriver_args=['--host', host], port=9020, config=CONFIG)
            command = browser.make_command()
            self.assertEqual(command[:5], ['driver', '--port', '9020', '--host', host])
            self.assertEqual(command[-2:], ['--certificates', '/run/ca.pem'])
            self.assertFalse([a for a in command if 'insecure' in a or 'ignore' in a])
        with self.assertRaises(ValueError):
            self.module.check_args(webdriver_args=['--fixture-origin', 'http://127.0.0.1:1'])

    def test_a_taken_port_is_passed_over(self):
        with socket.socket() as taken:
            taken.bind(('127.0.0.1', 0))
            taken.listen()
            port = taken.getsockname()[1]
            with mock.patch.dict('os.environ', GOOSE_SURF_WEBDRIVER_PORTS=f'{port}-{port}'):
                with self.assertRaises(OSError):
                    self.module.free_port()


if __name__ == '__main__':
    unittest.main()
