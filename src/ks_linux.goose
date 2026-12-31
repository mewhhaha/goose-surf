// Ergonomic Goose wrappers for the pure-Goose Linux x86-64 syscall host
// (src/ks_linux_host.goose, linked via wtime-aot --host).
namespace ks_linux;

import std;
import binary;

extern fn ksl_read(out: u8[:], fd: i64) -> i64;
extern fn ksl_discard(data: u8[:]) -> i64;
extern fn ksl_release_u8(last: u8[:], room: i64) -> i64;
extern fn ksl_release_bool(last: bool[:], room: i64) -> i64;
extern fn ksl_release_u16(last: u16[:], room: i64) -> i64;
extern fn ksl_release_i64(last: i64[:], room: i64) -> i64;
extern fn ksl_release_u64(last: u64[:], room: i64) -> i64;
extern fn ksl_release_f64(last: f64[:], room: i64) -> i64;
extern fn ksl_release_past_i32(last: i32&, room: i64) -> i64;
extern fn ksl_release_past_i64(last: i64&, room: i64) -> i64;
extern fn ksl_release_past_u64(last: u64&, room: i64) -> i64;
extern fn ksl_write(data: const u8[:], fd: i64) -> i64;
extern fn ksl_close(fd: i64) -> i64;
extern fn ksl_lseek(fd: i64, offset: i64, whence: i64) -> i64;
extern fn ksl_openat(path: const u8[:], dirfd: i64, flags: i64, mode: i64) -> i64;
extern fn ksl_unlinkat(path: const u8[:], dirfd: i64, flags: i64) -> i64;
extern fn ksl_mkdirat(path: const u8[:], dirfd: i64, mode: i64) -> i64;
extern fn ksl_readlinkat(path: const u8[:], out: u8[:], dirfd: i64) -> i64;
extern fn ksl_faccessat(path: const u8[:], dirfd: i64, mode: i64) -> i64;
extern fn ksl_lstat_info(path: const u8[:], out: i64[:]) -> i64;
extern fn ksl_fstat_info(fd: i64, out: i64[:]) -> i64;
extern fn ksl_getdents64(fd: i64, out: u8[:]) -> i64;
extern fn ksl_fcntl(fd: i64, op: i64, arg: i64) -> i64;
extern fn ksl_pipe2(fds: i32[:], flags: i64) -> i64;
extern fn ksl_dup2(oldfd: i64, newfd: i64) -> i64;
extern fn ksl_close_range(first: i64, last: i64, flags: i64) -> i64;
extern fn ksl_socket(domain: i64, kind: i64, protocol: i64) -> i64;
extern fn ksl_socketpair(domain: i64, kind: i64, protocol: i64, fds: i32[:]) -> i64;
extern fn ksl_setsockopt_i32(fd: i64, level: i64, name: i64, value: i64) -> i64;
extern fn ksl_getsockopt_i32(fd: i64, level: i64, name: i64) -> i64;
extern fn ksl_bind(addr: const u8[:], fd: i64) -> i64;
extern fn ksl_connect(addr: const u8[:], fd: i64) -> i64;
extern fn ksl_listen(fd: i64, backlog: i64) -> i64;
extern fn ksl_accept4(fd: i64, flags: i64) -> i64;
extern fn ksl_getsockname(out: u8[:], fd: i64) -> i64;
extern fn ksl_shutdown(fd: i64, how: i64) -> i64;
extern fn ksl_sendto(data: const u8[:], fd: i64, flags: i64) -> i64;
extern fn ksl_recvfrom(out: u8[:], fd: i64, flags: i64) -> i64;
extern fn ksl_epoll_create1(flags: i64) -> i64;
extern fn ksl_epoll_ctl(epfd: i64, op: i64, fd: i64, events: i64, data: i64) -> i64;
extern fn ksl_epoll_wait(epfd: i64, out: i64[:], timeout: i64) -> i64;
extern fn ksl_ppoll_ms(records: i32[:], timeout_ms: i64) -> i64;
extern fn ksl_fork() -> i64;
extern fn ksl_getpid() -> i64;
extern fn ksl_getppid() -> i64;
extern fn ksl_exit(code: i64) -> i64;
extern fn ksl_kill(pid: i64, sig: i64) -> i64;
extern fn ksl_wait4(pid: i64, options: i64) -> i64;
extern fn ksl_alarm(seconds: i64) -> i64;
extern fn ksl_prctl(option: i64, a2: i64, a3: i64, a4: i64, a5: i64) -> i64;
extern fn ksl_sigaction_simple(sig: i64, handler: i64) -> i64;
extern fn ksl_execve(path: const u8[:], abuf: const u8[:], ebuf: const u8[:]) -> i64;
extern fn ksl_set_cpu_limit(max_sec: i64) -> i64;
extern fn ksl_landlock_create(handled_fs: i64) -> i64;
extern fn ksl_landlock_add_path(ruleset_fd: i64, allowed: i64, parent_fd: i64) -> i64;
extern fn ksl_landlock_restrict(ruleset_fd: i64) -> i64;
extern fn ksl_seccomp_filter(rules: const u64[:]) -> i64;
extern fn ksl_clock_monotonic_ns() -> i64;
extern fn ksl_getrandom(out: u8[:]) -> i64;

// Linux x86-64 ABI constants.
const AT_FDCWD: i64 = -100;
const AT_REMOVEDIR: i64 = 0x200;

const O_RDONLY: i64 = 0;
const O_WRONLY: i64 = 1;
const O_RDWR: i64 = 2;
const O_CREAT: i64 = 0x40;
const O_EXCL: i64 = 128;
const O_TRUNC: i64 = 0x200;
const O_NONBLOCK: i64 = 0x800;
const O_DIRECTORY: i64 = 0x10000;
const O_CLOEXEC: i64 = 0x80000;
const O_PATH: i64 = 0x200000;

const AF_UNIX: i64 = 1;
const AF_INET: i64 = 2;
const AF_INET6: i64 = 10;
const SOCK_STREAM: i64 = 1;
const SOCK_NONBLOCK: i64 = 0x800;
const SOCK_CLOEXEC: i64 = 0x80000;

const SOL_SOCKET: i64 = 1;
const SO_REUSEADDR: i64 = 2;
const SO_ERROR: i64 = 4;
const SO_SNDBUF: i64 = 7;
const SO_RCVBUF: i64 = 8;
const IPPROTO_TCP: i64 = 6;
const TCP_NODELAY: i64 = 1;

const MSG_NOSIGNAL: i64 = 0x4000;
const MSG_DONTWAIT: i64 = 0x40;
const SHUT_WR: i64 = 1;
const SHUT_RDWR: i64 = 2;

const EPOLL_CLOEXEC: i64 = 0x80000;
const EPOLL_CTL_ADD: i64 = 1;
const EPOLL_CTL_DEL: i64 = 2;
const EPOLL_CTL_MOD: i64 = 3;
const EPOLLIN: i64 = 1;
const EPOLLOUT: i64 = 4;
const EPOLLERR: i64 = 8;
const EPOLLHUP: i64 = 16;
const EPOLLRDHUP: i64 = 0x2000;

const POLLIN: i64 = 1;
const POLLOUT: i64 = 4;
const POLLERR: i64 = 8;
const POLLHUP: i64 = 16;
const POLLNVAL: i64 = 32;

const EAGAIN: i64 = -11;
const EEXIST: i64 = -17;
const ENOENT: i64 = -2;
const ECHILD: i64 = -10;
const ESRCH: i64 = -3;
const EINPROGRESS: i64 = -115;
const EPIPE: i64 = -32;
const ECONNRESET: i64 = -104;
const ENOBUFS: i64 = -105;

const SIGKILL: i64 = 9;
const SIGPIPE: i64 = 13;
const SIGALRM: i64 = 14;
const SIGTERM: i64 = 15;
const SIGCHLD: i64 = 17;
const SIG_DFL: i64 = 0;
const SIG_IGN: i64 = 1;
const WNOHANG: i64 = 1;

const PR_SET_PDEATHSIG: i64 = 1;
const PR_SET_NO_NEW_PRIVS: i64 = 38;
const PR_SET_THP_DISABLE: i64 = 41;

const F_GETFD: i64 = 1;
const F_SETFD: i64 = 2;
const F_GETFL: i64 = 3;
const F_SETFL: i64 = 4;
const FD_CLOEXEC: i64 = 1;

const S_IFMT: i64 = 0xF000;
const S_IFDIR: i64 = 0x4000;
const S_IFREG: i64 = 0x8000;

const R_OK: i64 = 4;

// os::trim_memory does nothing in programs built by wtime-aot. A large buffer
// that is about to be cut or freed gives its memory back here instead.
fn discard(data: u8[:]) { if data.len >= 4194304 { let _ = ksl_discard(data); } }
fn read(fd: i64, out: u8[:]) -> i64 { return ksl_read(out, fd); }
fn write(fd: i64, data: const u8[:]) -> i64 { return ksl_write(data, fd); }
fn close(fd: i64) -> i64 { return ksl_close(fd); }
fn lseek(fd: i64, offset: i64, whence: i64) -> i64 { return ksl_lseek(fd, offset, whence); }
fn open_ro(path: const u8[:]) -> i64 { return ksl_openat(path, AT_FDCWD, O_RDONLY | O_CLOEXEC, 0); }
fn open_path(path: const u8[:]) -> i64 { return ksl_openat(path, AT_FDCWD, O_PATH | O_CLOEXEC, 0); }
fn open_dir(path: const u8[:]) -> i64 { return ksl_openat(path, AT_FDCWD, O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0); }
fn open_create(path: const u8[:], mode: i64 = 420) -> i64 {
    return ksl_openat(path, AT_FDCWD, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, mode);
}
fn open_new(path: const u8[:], mode: i64) -> i64 {
    return ksl_openat(path, AT_FDCWD, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, mode);
}
fn open_rw(path: const u8[:]) -> i64 { return ksl_openat(path, AT_FDCWD, O_RDWR | O_CLOEXEC, 0); }
fn unlink(path: const u8[:]) -> i64 { return ksl_unlinkat(path, AT_FDCWD, 0); }
fn rmdir(path: const u8[:]) -> i64 { return ksl_unlinkat(path, AT_FDCWD, AT_REMOVEDIR); }
fn mkdir(path: const u8[:], mode: i64 = 448) -> i64 { return ksl_mkdirat(path, AT_FDCWD, mode); }
fn access_ok(path: const u8[:]) -> bool { return ksl_faccessat(path, AT_FDCWD, R_OK) == 0; }
fn readlink(path: const u8[:], out: u8[>..]&) -> bool {
    var buf: u8[4096] = [0; 4096];
    let n = ksl_readlinkat(path, buf[..], AT_FDCWD);
    if n <= 0 { return false; }
    out.append(buf[..n]);
    return true;
}
fn getdents64(fd: i64, out: u8[:]) -> i64 { return ksl_getdents64(fd, out); }
fn fcntl(fd: i64, op: i64, arg: i64) -> i64 { return ksl_fcntl(fd, op, arg); }
fn set_nonblocking(fd: i64) -> i64 {
    let fl = ksl_fcntl(fd, F_GETFL, 0);
    if fl < 0 { return fl; }
    return ksl_fcntl(fd, F_SETFL, fl | O_NONBLOCK);
}
fn pipe2(fds: i32[2]&, flags: i64 = O_CLOEXEC) -> i64 { return ksl_pipe2(fds[..], flags); }
fn dup2(oldfd: i64, newfd: i64) -> i64 { return ksl_dup2(oldfd, newfd); }
fn close_range(first: i64, last: i64) -> i64 { return ksl_close_range(first, last, 0); }

// Returns (mode, size, ok).
fn lstat_info(path: const u8[:]) -> i64, i64, bool {
    var info: i64[2] = [0, 0];
    if ksl_lstat_info(path, info[..]) < 0 { return 0, 0, false; }
    return info[0], info[1], true;
}

fn write_all(fd: i64, data: const u8[:]) -> bool {
    var off: i64 = 0;
    while off < data.len {
        let w = ksl_write(data[off..], fd);
        if w <= 0 { return false; }
        off += w;
    }
    return true;
}

// Appends the full contents of `path` to `out` using raw openat/read/close.
fn read_file_raw(path: const u8[:], out: u8[>..]&) -> bool {
    let fd = open_ro(path);
    if fd < 0 { return false; }
    let mark = out.len;
    var buf: u8[16384] = [0; 16384];
    loop {
        let n = ksl_read(buf[..], fd);
        if n == 0 {
            let _ = ksl_close(fd);
            return true;
        }
        if n < 0 {
            let _ = ksl_close(fd);
            out.resize(mark);
            return false;
        }
        out.append(buf[..n]);
    }
}

fn write_file_raw(path: const u8[:], data: const u8[:]) -> bool {
    let fd = open_create(path, 420);
    if fd < 0 { return false; }
    let ok = write_all(fd, data);
    let _ = ksl_close(fd);
    return ok;
}

// Socket helpers.
fn socket(domain: i64, kind: i64, protocol: i64 = 0) -> i64 { return ksl_socket(domain, kind, protocol); }
fn socketpair(domain: i64, kind: i64, fds: i32[2]&) -> i64 { return ksl_socketpair(domain, kind, 0, fds[..]); }
fn setsockopt_i32(fd: i64, level: i64, name: i64, value: i64) -> i64 { return ksl_setsockopt_i32(fd, level, name, value); }
fn getsockopt_i32(fd: i64, level: i64, name: i64) -> i64 { return ksl_getsockopt_i32(fd, level, name); }
fn bind(fd: i64, addr: const u8[:]) -> i64 { return ksl_bind(addr, fd); }
fn connect(fd: i64, addr: const u8[:]) -> i64 { return ksl_connect(addr, fd); }
fn listen(fd: i64, backlog: i64) -> i64 { return ksl_listen(fd, backlog); }
fn accept4(fd: i64, flags: i64 = SOCK_NONBLOCK | SOCK_CLOEXEC) -> i64 { return ksl_accept4(fd, flags); }
fn getsockname(fd: i64, out: u8[:]) -> i64 { return ksl_getsockname(out, fd); }
fn shutdown(fd: i64, how: i64) -> i64 { return ksl_shutdown(fd, how); }
fn send_nosig(fd: i64, data: const u8[:]) -> i64 { return ksl_sendto(data, fd, MSG_NOSIGNAL); }
fn recv(fd: i64, out: u8[:]) -> i64 { return ksl_recvfrom(out, fd, 0); }

// Build sockaddr_in (16 bytes) for IPv4 a.b.c.d and port.
fn sockaddr_in4(a: u8, b: u8, c: u8, d: u8, port: i64, out: u8[16]&) {
    for i in 16 { out[i] = 0; }
    out[0] = 2; out[1] = 0; // AF_INET
    out[2] = ((port >> 8) & 255) as! u8;
    out[3] = (port & 255) as! u8;
    out[4] = a; out[5] = b; out[6] = c; out[7] = d;
}

// Build sockaddr_in6 (28 bytes) for ::1 loopback and port.
fn sockaddr_in6_loopback(port: i64, out: u8[28]&) {
    for i in 28 { out[i] = 0; }
    out[0] = 10; out[1] = 0; // AF_INET6
    out[2] = ((port >> 8) & 255) as! u8;
    out[3] = (port & 255) as! u8;
    out[23] = 1; // ::1 (offset 8..24 = sin6_addr)
}

// Build sockaddr_un (returns total length, or -1 if too long).
fn sockaddr_un(path: const u8[:], out: u8[110]&) -> i64 {
    if path.len <= 0 || path.len >= 108 { return -1; }
    for i in 110 { out[i] = 0; }
    out[0] = 1; out[1] = 0; // AF_UNIX
    for i in path.len { out[2 + i] = path[i]; }
    return 2 + path.len + 1;
}

// Epoll and ppoll.
fn epoll_create() -> i64 { return ksl_epoll_create1(EPOLL_CLOEXEC); }
fn epoll_ctl(epfd: i64, op: i64, fd: i64, events: i64, data: i64) -> i64 {
    return ksl_epoll_ctl(epfd, op, fd, events, data);
}
fn epoll_wait(epfd: i64, out: i64[:], timeout: i64) -> i64 { return ksl_epoll_wait(epfd, out, timeout); }
fn ppoll_ms(records: i32[:], timeout_ms: i64) -> i64 { return ksl_ppoll_ms(records, timeout_ms); }

// Process, signals, limits, sandboxing.
fn fork() -> i64 { return ksl_fork(); }
fn getpid() -> i64 { return ksl_getpid(); }
fn getppid() -> i64 { return ksl_getppid(); }
fn exit(code: i64) { let _ = ksl_exit(code); }
fn kill(pid: i64, sig: i64) -> i64 { return ksl_kill(pid, sig); }
fn wait4_nohang(pid: i64) -> i64 { return ksl_wait4(pid, WNOHANG); }
fn wait4_block(pid: i64) -> i64 { return ksl_wait4(pid, 0); }
fn alarm(seconds: i64) -> i64 { return ksl_alarm(seconds); }
fn prctl(option: i64, a2: i64, a3: i64 = 0, a4: i64 = 0, a5: i64 = 0) -> i64 {
    return ksl_prctl(option, a2, a3, a4, a5);
}
fn ignore_sig(sig: i64) { let _ = ksl_sigaction_simple(sig, SIG_IGN); }
fn default_sig(sig: i64) { let _ = ksl_sigaction_simple(sig, SIG_DFL); }
fn set_cpu_limit(max_sec: i64) -> i64 { return ksl_set_cpu_limit(max_sec); }
fn landlock_create(handled_fs: i64) -> i64 { return ksl_landlock_create(handled_fs); }
fn landlock_add_path(ruleset_fd: i64, allowed: i64, parent_fd: i64) -> i64 {
    return ksl_landlock_add_path(ruleset_fd, allowed, parent_fd);
}
fn landlock_restrict(ruleset_fd: i64) -> i64 { return ksl_landlock_restrict(ruleset_fd); }
fn seccomp_filter(rules: const u64[:]) -> i64 { return ksl_seccomp_filter(rules); }

// Pack one struct sock_filter { u16 code; u8 jt; u8 jf; u32 k; } into u64.
inline fn bpf_stmt(code: i64, k: i64) -> u64 {
    return ((code as! u64) & 0xffff) | (((k as! u64) & 0xffffffff) << 32);
}
inline fn bpf_jump(code: i64, k: i64, jt: i64, jf: i64) -> u64 {
    return ((code as! u64) & 0xffff) |
           (((jt as! u64) & 0xff) << 16) |
           (((jf as! u64) & 0xff) << 24) |
           (((k as! u64) & 0xffffffff) << 32);
}

// Read environment from /proc/self/environ without needing --allow-env.
fn getenv(name: const u8[:], out: u8[>..]&) -> bool {
    var raw: u8[>..] = [];
    if !read_file_raw("/proc/self/environ", raw) { return false; }
    var start: i64 = 0;
    for b, i in raw {
        if b != 0 { continue; }
        let entry = raw[start..i];
        if entry.len > name.len && entry[name.len] == '=' && entry[..name.len] == name {
            out.append(entry[name.len + 1..]);
            return true;
        }
        start = i + 1;
    }
    return false;
}

// Execve with NUL-delimited argv bytes (`arg0\0arg1\0...`), inheriting /proc/self/environ.
fn execve_inherit(path: const u8[:], abuf: const u8[:]) -> i64 {
    var ebuf: u8[>..] = [];
    let _ = read_file_raw("/proc/self/environ", ebuf);
    if ebuf.len > 0 && ebuf[ebuf.len - 1] != 0 { ebuf.push(0); }
    return ksl_execve(path, abuf, ebuf[..]);
}

// Monotonic clock & entropy.
fn clock_monotonic_ns() -> i64 { return ksl_clock_monotonic_ns(); }
fn monotonic_ms() -> i64 { return ksl_clock_monotonic_ns() / 1000000; }
fn clock_ticks_100us() -> i64 { return ksl_clock_monotonic_ns() / 100000; }
fn getrandom(out: u8[:]) -> i64 { return ksl_getrandom(out); }

// Fast buffered fd-0 reader (safe across fork() + dup2(sock, 0)).
var stdin_buf: u8[65536] = [0; 65536];
var stdin_pos: i64 = 0;
var stdin_len: i64 = 0;

fn stdin_reset() {
    stdin_pos = 0;
    stdin_len = 0;
}

fn stdin_read_line(out: u8[>..]&) -> bool {
    let start = out.len;
    var any = false;
    loop {
        if stdin_pos >= stdin_len {
            let n = ksl_read(stdin_buf[..], 0);
            if n <= 0 { break; }
            stdin_pos = 0;
            stdin_len = n;
        }
        any = true;
        var p = stdin_pos;
        while p < stdin_len && stdin_buf[p] != 10 { p += 1; }
        if p > stdin_pos { out.append(stdin_buf[stdin_pos..p]); }
        if p < stdin_len {
            stdin_pos = p + 1;
            break;
        }
        stdin_pos = stdin_len;
    }
    if out.len > start && out[out.len - 1] == 13 { out.resize(out.len - 1); }
    return any;
}

// Is there another whole line that no system call is needed for?
fn stdin_has_line() -> bool {
    for p in stdin_pos..stdin_len { if stdin_buf[p] == 10 { return true; } }
    return false;
}

fn stdin_read_exact(out: u8[>..]&, count: i64) -> bool {
    var rem = count;
    while rem > 0 {
        if stdin_pos >= stdin_len {
            let n = ksl_read(stdin_buf[..], 0);
            if n <= 0 { return false; }
            stdin_pos = 0;
            stdin_len = n;
        }
        let avail = stdin_len - stdin_pos;
        let take = if rem < avail { rem } else { avail };
        out.append(stdin_buf[stdin_pos..stdin_pos + take]);
        stdin_pos += take;
        rem -= take;
    }
    return true;
}
