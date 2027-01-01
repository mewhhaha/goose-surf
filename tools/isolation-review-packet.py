#!/usr/bin/env python3
"""Build a local review archive and run the native boundary checks on its contents."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tarfile
import tempfile
import zlib

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'out'
PYTHON = sys.executable


def output(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def revision():
    if output('git', 'status', '--porcelain', '--untracked-files=all'):
        raise SystemExit('Use a clean checkout for review evidence')
    return output('git', 'rev-parse', 'HEAD')


def versions():
    pins = output('bash', '-c', 'source tools/toolchain.sh && echo "$goose_version $wtime_version $wtime_rev"')
    goose, wtime, commit = pins.split()
    playwright = output('node', '-p',
        "require('node:module').createRequire(process.env.KITESURF_TEST_DEPS + '/')"
        "('playwright-core/package.json').version")
    lz4 = ctypes.CDLL('liblz4.so.1').LZ4_versionString
    lz4.restype = ctypes.c_char_p
    return dict(goosew=goose, wtime_aot=wtime, wtime_revision=commit,
                liblz4=lz4().decode(), zlib=zlib.ZLIB_RUNTIME_VERSION,
                python=platform.python_version(), node=output('node', '-v'),
                playwright_core=playwright)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_archive(archive, directory):
    digest = sha(archive)
    if Path(str(archive) + '.sha256').read_text() != f'{digest}  {archive.name}\n':
        raise ValueError('Archive checksum mismatch')
    with tarfile.open(archive) as tar:
        tar.extractall(directory, filter='data')
    root = directory / archive.name.removesuffix('.tar.gz')
    subprocess.run(['bash', 'tools/check-runtime'], cwd=root, check=True)
    hashes = {archive.name: digest, 'SHA256SUMS': sha(root / 'SHA256SUMS')}
    for name in ('ks-engine', 'ks-serve'):
        binary = root / 'out' / name
        binary_hash = sha(binary)
        if binary_hash != sha(OUT / name):
            raise ValueError(f'Packaged {name} differs from build')
        headers = output('readelf', '-lW', binary)
        if 'INTERP' in headers or 'DYNAMIC' in headers:
            raise ValueError(f'Expected a static {name}')
        hashes['out/' + name] = binary_hash
    return root, hashes


def boundary_checks(root):
    # Only export fixed labels and numeric observations. Keep diagnostics local.
    checks = {}
    for name, marker in (
        ('native-origins.mjs', 'No disallowed requests reached the second fixture.'),
        ('native-limits.mjs', 'Native whole-browser budget enforced with no tabs'),
        ('native-https.mjs', 'ok settings'),
        ('native-sites.mjs', 'ok settings'),
        ('http2.mjs', 'ok frames'),
    ):
        log = output('node', ROOT / 'test' / name, cwd=root, timeout=120)
        print(log)
        if marker not in log:
            raise ValueError(f'Incomplete {name}')
        checks[name] = 'PASS'
    metrics = root.parent / 'process.json'
    subprocess.run([PYTHON, ROOT / 'test/process-budgets.py', '--report', metrics],
                   cwd=root, timeout=120, check=True)
    checks['process-budgets.py'] = dict(status='PASS', **json.loads(metrics.read_text()))
    return checks


def main():
    os.chdir(ROOT)
    report = OUT / 'isolation-review.json'
    report.unlink(missing_ok=True)
    if any(key.startswith('KS_') for key in os.environ):
        raise SystemExit('Run without KS_ overrides to test the packaged defaults')
    deps = Path(os.environ.get('KITESURF_TEST_DEPS', ROOT / 'examples'))
    os.environ['KITESURF_TEST_DEPS'] = str(deps.resolve())
    commit = revision()
    version = 'v0.0.0-review.' + commit[:12]
    packet = dict(revision=commit, target='linux-x64', kernel=platform.release(),
                  build='pure-goose (wtime-aot, x86-64-v3)',
                  distribution=platform.freedesktop_os_release()['PRETTY_NAME'],
                  versions=versions(), current_policy='trusted local fixtures only',
                  proposed_scope='unchanged', independent_review_owner='PENDING',
                  review_decision='PENDING_INDEPENDENT_REVIEW')
    subprocess.run(['bash', 'build.sh', '--browser'], check=True)
    with tempfile.TemporaryDirectory(dir=OUT) as temp:
        directory = Path(temp)
        runtime = directory / 'runtime'
        subprocess.run([PYTHON, 'tools/pack-assets.py', '--runtime', OUT, runtime], check=True)
        subprocess.run([PYTHON, 'tools/package-release.py', version, 'linux-x64',
                        '--runtime', runtime, '--dest', directory], check=True)
        archive = directory / f'goose-surf-{version[1:]}-linux-x64.tar.gz'
        root, packet['sha256'] = verify_archive(archive, directory)
        packet['native_checks'] = boundary_checks(root)
        if revision() != commit:
            raise SystemExit('Revision changed during verification')
        for path in (archive, Path(str(archive) + '.sha256')):
            path.replace(OUT / path.name)
        result = directory / report.name
        result.write_text(json.dumps(packet, indent=2) + '\n')
        result.replace(report)
    print(report)


if __name__ == '__main__':
    main()
