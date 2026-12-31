"""What a page process can still ask Linux for, tried from inside a live page."""
import ctypes
import json
import os
from pathlib import Path
import resource
import signal
import socket
import struct
import subprocess
import tempfile
import time

if not __debug__:
    raise SystemExit('Process checks require Python assertions')

engine = os.environ.get('KS_ENGINE', 'out/ks-engine')
libc = ctypes.CDLL(None, use_errno=True)
libc.ptrace.argtypes, libc.ptrace.restype = [ctypes.c_long] * 4, ctypes.c_long
SEIZE, INTERRUPT, STEP, GETREGS, SETREGS, DETACH = 0x4206, 0x4207, 9, 12, 13, 17
AT_FDCWD = -100


class Regs(ctypes.Structure):
    _fields_ = [(n, ctypes.c_ulonglong) for n in (
        'r15 r14 r13 r12 rbp rbx r11 r10 r9 r8 rax rcx rdx rsi rdi orig_rax '
        'rip cs eflags rsp ss fs_base gs_base ds es fs gs').split()]


def ptrace(request, pid, data=0):
    assert libc.ptrace(request, pid, 0, data) == 0, os.strerror(ctypes.get_errno())


def syscall(pid, number, *args):
    """Make a page that waits for its host do one system call. Bytes go by address."""
    regs = Regs()
    while True:
        ptrace(SEIZE, pid)
        ptrace(INTERRUPT, pid)
        os.waitpid(pid, 0x40000000)
        ptrace(GETREGS, pid, ctypes.addressof(regs))
        if regs.orig_rax < 1 << 63 and -516 <= ctypes.c_longlong(regs.rax).value <= -512:
            break  # it waits in a call, so the syscall instruction is just behind
        ptrace(DETACH, pid)
        time.sleep(.02)
    before = Regs.from_buffer_copy(regs)
    at, values = (regs.rsp - 8192) & ~15, []
    with open(f'/proc/{pid}/mem', 'r+b', 0) as memory:
        for a in args:
            if isinstance(a, bytes):
                memory.seek(at)
                memory.write(a)
                a, at = at, at + (len(a) + 15 & ~15)
            values.append(a & (1 << 64) - 1)
    regs.rip -= 2
    regs.rax, regs.orig_rax = number, (1 << 64) - 1
    for name, value in zip(('rdi', 'rsi', 'rdx', 'r10', 'r8', 'r9'), values):
        setattr(regs, name, value)
    ptrace(SETREGS, pid, ctypes.addressof(regs))
    ptrace(STEP, pid)
    os.waitpid(pid, 0x40000000)
    ptrace(GETREGS, pid, ctypes.addressof(regs))
    result = ctypes.c_longlong(regs.rax).value
    before.rip -= 2  # go back into the call that was interrupted
    before.rax, before.orig_rax = before.orig_rax, (1 << 64) - 1
    ptrace(SETREGS, pid, ctypes.addressof(before))
    ptrace(DETACH, pid)
    return result


with tempfile.TemporaryDirectory() as root:
    path = str(Path(root) / 'page')
    factory = subprocess.Popen([engine, '--from', path, 'out/assets'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    other = subprocess.Popen(['sleep', '60'])
    try:
        assert factory.stdout.read(1) == b'\n'
        with socket.socket(socket.AF_UNIX) as page:
            page.settimeout(10)
            page.connect(path)
            lines = page.makefile('rb')
            pid = json.loads(lines.readline())['pid']
            time.sleep(.5)
            limits = resource.prlimit(other.pid, resource.RLIMIT_NOFILE)
            refused = {
                'tgkill of another process': (234, other.pid, other.pid, int(signal.SIGKILL)),
                'prlimit64 of another process': (302, other.pid, resource.RLIMIT_NOFILE, struct.pack('QQ', 3, 3), 0),
                'prlimit64 of the factory': (302, factory.pid, resource.RLIMIT_CPU, 0, bytes(16)),
                'newfstatat': (262, AT_FDCWD, b'/etc/passwd\0', bytes(256), 0),
                'openat of a file': (257, AT_FDCWD, b'/etc/passwd\0', 0, 0),
                'socket': (41, socket.AF_INET, socket.SOCK_STREAM, 0),
            }
            for name, call in refused.items():
                result = syscall(pid, *call)
                assert result in (-1, -13), (name, result)
                print('Refused:', name)
            assert other.poll() is None
            assert resource.prlimit(other.pid, resource.RLIMIT_NOFILE) == limits
            # Its own are still there for the runtime.
            assert syscall(pid, 302, 0, resource.RLIMIT_STACK, 0, bytes(16)) == 0
            assert syscall(pid, 302, pid, resource.RLIMIT_STACK, 0, bytes(16)) == 0
            assert syscall(pid, 234, pid, pid, 0) == 0
            page.sendall((json.dumps(dict(t='commit', url='http://127.0.0.1/', html='<p>ready</p>',
                                          metrics=dict(width=160, height=100))) + '\n').encode())
            while 'idle' not in json.loads(lines.readline()):
                pass
            print('Allowed: the same calls on itself, and the page still works')
    finally:
        other.kill()
        other.wait()
        factory.stdin.close()
        factory.wait(timeout=5)
