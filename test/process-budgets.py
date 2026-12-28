"""Linux engine factory budgets, measured by an independent parent."""
import argparse
from contextlib import ExitStack
import ctypes
import errno
import json
import os
from pathlib import Path
import resource
import select
import socket
import struct
import subprocess
import tempfile
import time

if not __debug__:
    raise SystemExit('Process checks require Python assertions')

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--report', type=Path, help='write process measurements as JSON after all checks pass')
args = parser.parse_args()
engine = os.environ.get('KS_ENGINE', 'out/ks-engine')


def process_status(pid):
    return dict(line.split(':', 1) for line in Path(f'/proc/{pid}/status').read_text().splitlines())


def check(kind, busy=False):
    observed = {}
    with tempfile.TemporaryDirectory() as root:
        path = str(Path(root) / 'page')
        env = {kind: '1'}
        with subprocess.Popen([engine, '--from', path, 'out/assets'], env=env,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as factory:
            try:
                assert factory.stdout.read(1) == b'\n'
                with socket.socket(socket.AF_UNIX) as page:
                    page.settimeout(15)
                    page.connect(path)
                    start = time.monotonic()
                    with page.makefile('rb') as lines:
                        pid = json.loads(lines.readline())['pid']
                        if busy:
                            page.sendall((json.dumps(dict(t='commit', url='http://127.0.0.1/',
                                html='<p>ready</p>', metrics=dict(width=160, height=100))) + '\n').encode())
                            while 'idle' not in json.loads(lines.readline()):
                                pass
                            status = process_status(pid)
                            assert int(status['NoNewPrivs']) == 1 and int(status['Seccomp']) == 2
                            inherited = int(process_status(factory.pid)['Seccomp_filters'])
                            assert int(status['Seccomp_filters']) == inherited + 1
                            cpu = resource.prlimit(pid, resource.RLIMIT_CPU)
                            assert cpu == (1, 1)
                            observed.update(no_new_privs=int(status['NoNewPrivs']),
                                            seccomp_mode=int(status['Seccomp']),
                                            additional_filters=int(status['Seccomp_filters']) - inherited,
                                            cpu_limit=cpu)
                            print('Page has NoNewPrivs and one additional seccomp filter')
                            page.sendall((json.dumps(dict(t='cdp', id=1, method='Runtime.evaluate',
                                params=dict(expression='let n=0; for(let i=0;i<1000000000;i++) n += Math.sqrt(i)'))) + '\n').encode())
                        while lines.readline():
                            pass
                    elapsed = time.monotonic() - start
                    if kind.endswith('WALL_SECONDS'):
                        assert .85 < elapsed < 5
                    assert factory.poll() is None
                    print(kind, 'page exited after %.2f seconds, factory alive' % elapsed)
                    observed['elapsed_ms'] = int(elapsed * 1000)
                    return observed
            finally:
                factory.stdin.close()
                factory.wait(timeout=5)


def check_group():
    # Keep adding idle engines until only their combined RSS is over budget.
    budget = 64
    with tempfile.TemporaryDirectory() as root, ExitStack() as stack:
        path = str(Path(root) / 'page')
        env = {'KS_FACTORY_RSS_MIB': str(budget), 'KS_PAGE_RSS_MIB': str(budget)}
        factory = stack.enter_context(subprocess.Popen(
            [engine, '--from', path, 'out/assets'], env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE))
        stack.callback(factory.stdin.close)
        assert factory.stdout.read(1) == b'\n'

        def connect():
            page = stack.enter_context(socket.socket(socket.AF_UNIX))
            page.settimeout(5)
            page.connect(path)
            pid = json.loads(page.makefile('rb').readline())['pid']
            return page, pid

        first, pid = connect()
        time.sleep(.25)
        resident = int(Path(f'/proc/{pid}/statm').read_text().split()[1]) * os.sysconf('SC_PAGE_SIZE')
        count = (budget * 1048576) // resident
        assert 1 <= count <= 32, resident
        pages = [first] + [connect()[0] for _ in range(count)]
        stopped = select.select(pages, [], [], 5)[0]
        assert len(stopped) == 1 and stopped[0].recv(1) == b''
        pages.remove(stopped[0])
        assert not select.select(pages, [], [], .35)[0], 'another page was lost'
        for page in pages:
            page.close()
        replacement, _ = connect()
        assert not select.select([replacement], [], [], .35)[0]
        assert factory.poll() is None
        print(f'Factory RSS stopped one of {count + 1} pages and accepted a replacement')
        return dict(pages=count + 1, stopped=len(stopped), replacement_accepted=True)


# Simulate unavailable kernel features on the unmodified Linux x86-64 engine.
# Install an additional deny-only filter in the child immediately before exec.
def check_refusal(syscall, diagnostic, option=None):
    rules = [(0x20, 0, 0, 0)]  # load seccomp_data.nr
    if option is None:
        rules.append((0x15, 0, 1, syscall))
    else:
        rules.extend([(0x15, 0, 3, syscall), (0x20, 0, 0, 16),  # args[0]
                      (0x15, 0, 1, option)])
    rules.extend([(6, 0, 0, 0x50000 | errno.ENOSYS), (6, 0, 0, 0x7fff0000)])
    code = ctypes.create_string_buffer(b''.join(struct.pack('HBBI', *r) for r in rules))
    program = struct.pack('@HP', len(rules), ctypes.addressof(code))
    prctl = ctypes.CDLL(None).prctl
    no_new_privs, set_seccomp, filter_mode = 38, 22, 2

    def restrict():
        if prctl(no_new_privs, 1, 0, 0, 0) or prctl(set_seccomp, filter_mode, program, 0, 0):
            raise RuntimeError('Cannot install test filter')

    result = subprocess.run([engine, 'out/assets'], preexec_fn=restrict, env={},
                            input='', capture_output=True, text=True, timeout=10)
    assert result.returncode == 70 and result.stderr.strip() == 'ks-engine: ' + diagnostic, result
    assert not result.stdout, result
    print(f'Engine refused startup (exit 70): {diagnostic} (syscall {syscall})')
    return result.returncode


pages = {
    'KS_PAGE_RSS_MIB': check('KS_PAGE_RSS_MIB'),
    'KS_PAGE_WALL_SECONDS': check('KS_PAGE_WALL_SECONDS'),
    'KS_PAGE_CPU_SECONDS': check('KS_PAGE_CPU_SECONDS', True),
}
group = check_group()
refusals = {
    'landlock_create_ruleset': check_refusal(444, 'Landlock required'),
    'landlock_restrict_self': check_refusal(446, 'Landlock required'),
    'PR_SET_SECCOMP': check_refusal(157, 'seccomp', 22),
}
if args.report:
    args.report.write_text(json.dumps(dict(pages=pages, factory_rss=group, startup_exit_codes=refusals)) + '\n')
