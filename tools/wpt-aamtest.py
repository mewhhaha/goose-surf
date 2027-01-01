"""Run WPT's pinned accessibility mapping tests with stock wptrunner.

The tests read what an operating system's accessibility API says. Here that
is AT-SPI on Linux, over an accessibility bus that only this run has. Writes
one first-attempt receipt for tools/wpt-ledger.py. The WPT checkout must be
clean and at the pin. Nothing is retried, and no expectation is read.
"""
import argparse
from collections import Counter
from contextlib import contextmanager
from importlib import import_module
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

import manual_wpt

stock = import_module('wpt-wdspec')
ROOT = stock.ROOT
PINS = json.loads((ROOT / 'tools/wpt-receipt-pins.json').read_text())
PROVIDER, TOTAL = 'atspi', 301
CONFIG = Path('/usr/share/defaults/at-spi2/accessibility.conf')
SERVICE = Path('/usr/share/dbus-1/accessibility-services/org.a11y.atspi.Registry.service')
# What leads to the session that somebody is using, with an accessibility bus of its own.
SESSION = ('DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'AT_SPI_BUS_ADDRESS')
require = manual_wpt.require


def fixtures(url):
    """The platform APIs that a test has assertions for."""
    return PINS['fixtures'].get(url, [PROVIDER])


def inventory(manifest):
    """The exact aamtest URLs of a manifest."""
    cases = {}

    def walk(tree, path):
        for name, child in tree.items():
            if isinstance(child, dict):
                walk(child, f'{path}/{name}')
            else:
                for variant in child[1:]:
                    url = f'{path}/{name}' if variant[0] is None else '/' + variant[0].lstrip('/')
                    cases[url] = variant[1].get('timeout')

    walk(manifest['items'].get('aamtest', {}), '')
    return cases


def registry(text):
    """The program of the accessibility registry, from its D-Bus service file."""
    line = next((line for line in text.splitlines() if line.startswith('Exec=')), '')
    require(line, 'the registry of AT-SPI names no program')
    return line.removeprefix('Exec=').split()[0]


@contextmanager
def private_bus():
    """An accessibility bus for one run. Gives the environment to use it in."""
    require(CONFIG.exists() and SERVICE.exists() and shutil.which('dbus-daemon'),
            'AT-SPI needs dbus-daemon and at-spi2-core')
    started = []
    with tempfile.TemporaryDirectory() as folder:
        environment = {name: value for name, value in os.environ.items() if name not in SESSION}
        environment |= {'XDG_RUNTIME_DIR': folder, 'GSETTINGS_BACKEND': 'memory'}
        address = f'unix:path={folder}/bus'
        try:
            bus = subprocess.Popen(['dbus-daemon', f'--config-file={CONFIG}', '--nofork', '--nopidfile', f'--address={address}'], env=environment)
            started.append(bus)
            environment['AT_SPI_BUS_ADDRESS'] = address
            wait(lambda: os.path.exists(f'{folder}/bus'), bus, 'the accessibility bus')
            started.append(subprocess.Popen([registry(SERVICE.read_text())], env=environment))
            owned = ['dbus-send', f'--bus={address}', '--dest=org.freedesktop.DBus', '--print-reply=literal', '/org/freedesktop/DBus',
                     'org.freedesktop.DBus.NameHasOwner', 'string:org.a11y.atspi.Registry']
            wait(lambda: 'true' in subprocess.run(owned, env=environment, capture_output=True, text=True).stdout, started[-1], 'the registry')
            yield environment
        finally:
            for process in reversed(started):
                process.terminate()
                process.wait(10)


def wait(ready, process, what):
    stop = time.monotonic() + 10
    while not ready():
        require(process.poll() is None and time.monotonic() < stop, f'{what} did not start')
        time.sleep(0.05)


def rows(cases, report):
    """Rows for all of the cases, in order. A missing result stays missing."""
    listed = []
    for row in stock.rows(cases, report):
        del row['family']
        row['fixtures'] = fixtures(row['url'])
        # All of its tests skip themselves here, so that it has no result at all.
        if PROVIDER not in row['fixtures'] and row.get('reason') == stock.NOTHING:
            row |= dict(status='unavailable-platform-api', reason=f'the test only asserts {", ".join(row["fixtures"])}, which Linux does not have')
        listed.append(row)
    return listed


def receipt(build, host, pin, listed):
    return dict(version=1, type='aamtest', wpt=pin, manifestSha256=stock.MANIFEST_SHA256, sourcesSha256=PINS['sourcesSha256'],
                tree=build['gitTree'], commit=build['gitCommit'], host=host, build=build, provider=PROVIDER, attempt=1, runAttempt=1, rows=listed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path, help='the full MANIFEST.json of the pinned WPT revision')
    parser.add_argument('output', type=Path, help='a directory for the receipt, the report and the logs')
    parser.add_argument('--wpt', type=Path, required=True, help='a clean WPT checkout at the pin')
    parser.add_argument('--python', default=sys.executable, help="a Python with wptrunner's requirements, and PyGObject with Atspi 2.0")
    parser.add_argument('--host', choices=('node', 'native'), required=True)
    parser.add_argument('--port', type=int, default=9000, help='the first of the 50 loopback ports to use')
    parser.add_argument('--include', action='append', default=[], help='only the URLs that begin so. Writes no receipt')
    args = parser.parse_args()
    args.manifest = args.manifest.resolve()
    args.python = os.path.abspath(args.python) if os.sep in args.python else args.python
    wpt, output = args.wpt.resolve(), args.output.resolve()
    pin = json.loads((ROOT / 'test/scorecard-manifest.json').read_text())['revisions']['wpt']
    stock.verify_checkout(wpt, pin)
    raw = args.manifest.read_bytes()
    require(manual_wpt.digest(raw) == stock.MANIFEST_SHA256, 'not the full manifest of the pin')
    cases = inventory(json.loads(raw))
    require(len(cases) == TOTAL, 'unexpected inventory')
    # A receipt names the commit that it tested, so its tree must be clean.
    build = None if args.include else manual_wpt.producer(ROOT, args.host)
    if args.include:
        cases = {url: v for url, v in cases.items() if url.startswith(tuple(args.include))}
        require(cases, 'no such URL')
    output.mkdir(parents=True, exist_ok=True)
    with private_bus() as environment:
        report = stock.run(args, wpt, list(cases), output, 'aamtest', ('--accessibility-bus', environment['AT_SPI_BUS_ADDRESS']), environment)
    listed = rows(cases, report)
    stock.verify_checkout(wpt, pin)
    if build:
        require(manual_wpt.producer(ROOT, args.host) == build, 'the build changed during the run')
        (output / 'receipt.json').write_text(json.dumps(receipt(build, args.host, pin, listed), indent=1) + '\n')
    subtests = sum((Counter(row.get('subtests')) for row in listed), Counter())
    print(json.dumps(dict(host=args.host, provider=PROVIDER, urls=dict(Counter(row['status'] for row in listed)), subtests=dict(subtests))))


if __name__ == '__main__':
    main()
