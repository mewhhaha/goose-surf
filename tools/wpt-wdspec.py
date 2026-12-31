"""Run a pinned WebDriver family of WPT with stock wptrunner.

Writes one first-attempt receipt for tools/wpt-ledger.py. The WPT checkout
must be clean and at the pin. Nothing is retried, and no expectation is read.
"""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import manual_wpt

ROOT = Path(__file__).resolve().parents[1]
PRODUCT = ROOT / 'tools/wpt-product'
MANIFEST_SHA256 = 'eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4'
# What one receipt covers, and how many URLs of each ledger family it has.
TOTALS = {'classic': {'classic': 253, 'infrastructure': 1}, 'bidi': {'bidi': 438}}
INFRASTRUCTURE = '/infrastructure/webdriver/tests/test_load_file.py'
# These give a test the address of a WPT server. Their documents are at
# https://web-platform.test, and the native host only loads loopback names.
SERVED = {'url', 'inline', 'iframe', 'server_config'}
TRACKER = '#487'
WDSPEC = {'PASS': 'pass', 'FAIL': 'fail', 'ERROR': 'error', 'SKIP': 'skip', 'TIMEOUT': 'timeout', 'NOTRUN': 'notrun'}
require = manual_wpt.require


def family(url):
    if url == INFRASTRUCTURE:
        return 'infrastructure'
    return next((name for name in ('classic', 'bidi') if url.startswith(f'/webdriver/tests/{name}/')), None)


def inventory(manifest, group):
    """The exact wdspec URLs of a manifest that one group covers."""
    cases = {}

    def walk(tree, path):
        for name, child in tree.items():
            if isinstance(child, dict):
                walk(child, f'{path}/{name}')
            else:
                for variant in child[1:]:
                    url = f'{path}/{name}' if variant[0] is None else '/' + variant[0].lstrip('/')
                    if family(url) in TOTALS[group]:
                        cases[url] = 'long' if variant[1].get('timeout') == 'long' else None

    walk(manifest['items'].get('wdspec', {}), '')
    return cases


def deferred(fixtures):
    """Why the native host cannot run a file yet, or None."""
    needy = sum(bool(SERVED & set(names)) for _, names in fixtures)
    if not needy:
        return None
    return f'{needy} of {len(fixtures)} tests load WPT documents from https://web-platform.test, which is not a loopback name that the native host accepts ({TRACKER})'


def ports(first):
    names = ['http', 'http', 'http-local', 'http-public', 'https', 'https', 'https-local', 'https-public',
             'ws', 'wss', 'h2', 'webtransport-h3', 'websocket-h3', 'dns']
    result = {}
    for number, name in enumerate(names):
        result.setdefault(name, []).append(first + number)
    result['websocket-h3-https'] = result['websocket-h3']
    return result


def verdict(result):
    """One ledger row's outcome, from one test of a wptrunner report."""
    status, counts = result['status'], Counter(WDSPEC[s['status']] for s in result['subtests'])
    said = result.get('message') or f'wptrunner reported {status}'
    if status in ('TIMEOUT', 'EXTERNAL-TIMEOUT'):
        return dict(status='timeout')
    if status in ('SKIP', 'PRECONDITION_FAILED'):
        return dict(status='skipped', reason=said)
    if status != 'OK':
        return dict(status='harness_error', reason=said)
    if not counts:
        return dict(status='harness_error', reason='no tests ran')
    if counts['fail']:
        return dict(status='fail', subtests=dict(sorted(counts.items())))
    if counts['error']:
        return dict(status='setup_error', reason=f'{counts["error"]} of {counts.total()} tests had an error outside the test itself')
    if set(counts) == {'pass'}:
        return dict(status='pass', subtests=dict(counts))
    return dict(status='skipped', reason=f'{counts["skip"]} of {counts.total()} tests were skipped')


def rows(cases, report, reasons):
    """Rows for all of the cases, in order. A missing result stays missing."""
    results = {}
    for result in report['results']:
        require(result['test'] in cases and result['test'] not in results and result['test'] not in reasons,
                'unexpected or repeated result: ' + result['test'])
        results[result['test']] = result
    listed = []
    for url in cases:
        if url in reasons:
            outcome = dict(status='unsupported', reason=reasons[url])
        elif url in results:
            outcome = verdict(results[url])
        else:
            outcome = dict(status='incomplete', reason='wptrunner reported no result')
        listed.append(dict(url=url, family=family(url), **outcome))
    return listed


def receipt(build, host, pin, listed):
    return dict(version=1, type='wdspec', wpt=pin, manifestSha256=MANIFEST_SHA256, tree=build['gitTree'], commit=build['gitCommit'],
                host=host, build=build, runner='wptrunner-pytest', attempt=1, runAttempt=1, rows=listed)


def git(root, *args):
    return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()


def verify_checkout(wpt, pin):
    require(git(wpt, 'rev-parse', 'HEAD') == pin, 'the WPT checkout is not at the pin')
    require(not git(wpt, 'status', '--porcelain'), 'the WPT checkout has changes')


def fixtures(python, wpt, urls):
    with tempfile.TemporaryDirectory() as folder:
        output = Path(folder) / 'fixtures.json'
        subprocess.run([python, '-B', PRODUCT / 'goose_surf_fixtures.py', wpt, output, *(u[1:] for u in urls)],
                       check=True, stdout=subprocess.DEVNULL)
        found = json.loads(output.read_text())
    require(set(found) == set(urls), 'pytest did not collect every file')
    return found


def run(args, wpt, urls, output):
    config = wpt / 'config.json'
    require(not config.exists(), f'{config} exists: another run may be using this checkout')
    driver_ports = f'{args.port + 20}-{args.port + 49}'
    environment = {**os.environ, 'PYTHONPATH': str(PRODUCT), 'GOOSE_SURF_WEBDRIVER_PORTS': driver_ports, 'PYTHONDONTWRITEBYTECODE': '1'}
    report = output / 'wptreport.json'
    report.unlink(missing_ok=True)
    metadata = output / 'metadata'
    shutil.rmtree(metadata, ignore_errors=True)
    metadata.mkdir()
    certificates = wpt / 'tools/certs'
    start = ('import sys; sys.path.insert(0, sys.argv.pop(1)); import tools.localpaths; from wptrunner import wptrunner; '
             'sys.exit(wptrunner.main())')
    command = [args.python, '-c', start, str(wpt), '--product=goose_surf', f'--webdriver-binary={ROOT / "tools/webdriver.mjs"}',
               *(f'--webdriver-arg={a}' for a in ('--host', args.host)), f'--tests={wpt}', f'--metadata={metadata}',
               f'--manifest={args.manifest}', '--no-manifest-update', '--test-types=wdspec', '--processes=1', '--no-pause-after-test',
               '--no-fail-on-unexpected', '--ssl-type=pregenerated', f'--ca-cert-path={certificates / "cacert.pem"}',
               f'--host-key-path={certificates / "web-platform.test.key"}', f'--host-cert-path={certificates / "web-platform.test.pem"}', f'--log-wptreport={report}', f'--log-mach={output / "run.log"}', '--log-mach-level=info',
               *(f'--include={url}' for url in urls)]
    try:
        config.write_text(json.dumps(dict(ports=ports(args.port))))
        with (output / 'console.log').open('w') as console:
            subprocess.run(command, cwd=output, env=environment, stdout=console, stderr=subprocess.STDOUT)
    finally:
        config.unlink(missing_ok=True)
    require(report.exists(), f'wptrunner wrote no report: see {output / "console.log"}')
    return json.loads(report.read_text())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path, help='the full MANIFEST.json of the pinned WPT revision')
    parser.add_argument('output', type=Path, help='a directory for the receipt, the report and the logs')
    parser.add_argument('--wpt', type=Path, required=True, help='a clean WPT checkout at the pin')
    parser.add_argument('--python', default=sys.executable, help="a Python with wptrunner's requirements")
    parser.add_argument('--host', choices=('node', 'native'), required=True)
    parser.add_argument('--family', choices=TOTALS, default='classic', help='classic includes the infrastructure test')
    parser.add_argument('--port', type=int, default=9000, help='the first of the 50 loopback ports to use')
    parser.add_argument('--include', action='append', default=[], help='only the URLs that begin so. Writes no receipt')
    args = parser.parse_args()
    args.manifest = args.manifest.resolve()
    # Following the links of a virtual environment's Python would leave it.
    args.python = os.path.abspath(args.python) if os.sep in args.python else args.python
    wpt, output = args.wpt.resolve(), args.output.resolve()
    pin = json.loads((ROOT / 'test/scorecard-manifest.json').read_text())['revisions']['wpt']
    verify_checkout(wpt, pin)
    raw = args.manifest.read_bytes()
    require(manual_wpt.digest(raw) == MANIFEST_SHA256, 'not the full manifest of the pin')
    cases = inventory(json.loads(raw), args.family)
    require(Counter(map(family, cases)) == TOTALS[args.family], 'unexpected inventory')
    # A receipt names the commit that it tested, so its tree must be clean.
    build = None if args.include else manual_wpt.producer(ROOT, args.host)
    if args.include:
        cases = {url: v for url, v in cases.items() if url.startswith(tuple(args.include))}
        require(cases, 'no such URL')
    output.mkdir(parents=True, exist_ok=True)
    reasons = {}
    if args.host == 'native':
        for url, listed in fixtures(args.python, wpt, cases).items():
            # The infrastructure test builds an address and never loads it.
            why = None if url == INFRASTRUCTURE else deferred(listed)
            if why:
                reasons[url] = why
    selected = [url for url in cases if url not in reasons]
    report = run(args, wpt, selected, output) if selected else dict(results=[])
    listed = rows(cases, report, reasons)
    verify_checkout(wpt, pin)
    if build:
        require(manual_wpt.producer(ROOT, args.host) == build, 'the build changed during the run')
        (output / 'receipt.json').write_text(json.dumps(receipt(build, args.host, pin, listed), indent=1) + '\n')
    subtests = sum((Counter(row.get('subtests')) for row in listed), Counter())
    print(json.dumps(dict(host=args.host, urls=dict(Counter(row['status'] for row in listed)), subtests=dict(subtests))))


if __name__ == '__main__':
    main()
