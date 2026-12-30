// Pure-Goose Linux x86-64 syscall host for wtime-aot (--host).
// Compiled as a standalone Wasm library and linked into ks-engine and ks-serve
// with zero C files and zero C compiler. Only this module invokes host_syscall.

extern fn guest_check(offset: i64, size: i64);
extern fn guest_address(offset: i64) -> i64;
extern fn host_address(data: u8[:]) -> i64;
extern fn host_syscall(number: i64, a: i64, b: i64, c: i64, d: i64, e: i64, f: i64) -> i64;
extern fn host_copy(dst: i64, src: i64, size: i64);
extern fn host_load32(at: i64) -> i64;
extern fn host_load64(at: i64) -> i64;
extern fn host_store32(at: i64, value: i64);
extern fn host_store64(at: i64, value: i64);

// x86-64 Linux syscall numbers.
const NR_READ: i64 = 0;
const NR_WRITE: i64 = 1;
const NR_CLOSE: i64 = 3;
const NR_FSTAT: i64 = 5;
const NR_LSEEK: i64 = 8;
const NR_MMAP: i64 = 9;
const NR_MPROTECT: i64 = 10;
const NR_MUNMAP: i64 = 11;
const NR_RT_SIGACTION: i64 = 13;
const NR_MADVISE: i64 = 28;
const NR_DUP2: i64 = 33;
const NR_ALARM: i64 = 37;
const NR_GETPID: i64 = 39;
const NR_SOCKET: i64 = 41;
const NR_CONNECT: i64 = 42;
const NR_SENDTO: i64 = 44;
const NR_RECVFROM: i64 = 45;
const NR_SHUTDOWN: i64 = 48;
const NR_BIND: i64 = 49;
const NR_LISTEN: i64 = 50;
const NR_GETSOCKNAME: i64 = 51;
const NR_SOCKETPAIR: i64 = 53;
const NR_SETSOCKOPT: i64 = 54;
const NR_GETSOCKOPT: i64 = 55;
const NR_FORK: i64 = 57;
const NR_EXECVE: i64 = 59;
const NR_WAIT4: i64 = 61;
const NR_KILL: i64 = 62;
const NR_FCNTL: i64 = 72;
const NR_GETPPID: i64 = 110;
const NR_PRCTL: i64 = 157;
const NR_GETDENTS64: i64 = 217;
const NR_CLOCK_GETTIME: i64 = 228;
const NR_EXIT_GROUP: i64 = 231;
const NR_EPOLL_WAIT: i64 = 232;
const NR_EPOLL_CTL: i64 = 233;
const NR_OPENAT: i64 = 257;
const NR_MKDIRAT: i64 = 258;
const NR_NEWFSTATAT: i64 = 262;
const NR_UNLINKAT: i64 = 263;
const NR_READLINKAT: i64 = 267;
const NR_FACCESSAT: i64 = 269;
const NR_PPOLL: i64 = 271;
const NR_EPOLL_PWAIT2: i64 = 441;
const NR_ACCEPT4: i64 = 288;
const NR_EPOLL_CREATE1: i64 = 291;
const NR_PIPE2: i64 = 293;
const NR_PRLIMIT64: i64 = 302;
const NR_SECCOMP: i64 = 317;
const NR_GETRANDOM: i64 = 318;
const NR_CLOSE_RANGE: i64 = 436;
const NR_LANDLOCK_CREATE: i64 = 444;
const NR_LANDLOCK_ADD_RULE: i64 = 445;
const NR_LANDLOCK_RESTRICT: i64 = 446;

const MADV_DONTNEED: i64 = 4;

fn span(ptr: i64, size: i64) -> i64 {
    if size <= 0 { return 0; }
    guest_check(ptr, size);
    return guest_address(ptr);
}

fn put64(out: u8[:], at: i64, value: i64) { host_store64(host_address(out) + at, value); }
fn get64(data: u8[:], at: i64) -> i64 { return host_load64(host_address(data) + at); }
fn put32(out: u8[:], at: i64, value: i64) { host_store32(host_address(out) + at, value); }
fn get32(data: u8[:], at: i64) -> i64 { return host_load32(host_address(data) + at); }

fn again(number: i64, a: i64, b: i64, c: i64, d: i64 = 0, e: i64 = 0, f: i64 = 0) -> i64 {
    loop {
        let rc = host_syscall(number, a, b, c, d, e, f);
        if rc != -4 { return rc; }
    }
}

fn copy_cpath(ptr: i64, len: i64, dst: u8[:]) -> bool {
    if len < 0 || len >= dst.len { return false; }
    if len > 0 { host_copy(host_address(dst), span(ptr, len), len); }
    dst[len] = 0;
    return true;
}

// Gives the whole pages inside a span back to the kernel. They read as zeros
// afterwards, so only for contents that are no longer needed.
export fn ksl_discard(ptr: i64, len: i64) -> i64 {
    if len <= 0 { return 0; }
    let at = span(ptr, len);
    let start = (at + 4095) / 4096 * 4096;
    let end = (at + len) / 4096 * 4096;
    if start >= end { return 0; }
    return host_syscall(NR_MADVISE, start, end - start, 4, 0, 0, 0); // MADV_DONTNEED
}

// The same for what a growable array used past its end, which has a data
// stack of its own: `room` bytes from its last element, of 1 KB at most.
fn release_past(ptr: i64, room: i64) -> i64 {
    if room <= 1024 { return 0; }
    return ksl_discard(ptr + 1024, room - 1024);
}
export fn ksl_release_u8(ptr: i64, _len: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_bool(ptr: i64, _len: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_u16(ptr: i64, _len: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_i64(ptr: i64, _len: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_u64(ptr: i64, _len: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_f64(ptr: i64, _len: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_obj(ptr: i64, _len: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_past_i32(ptr: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_past_i64(ptr: i64, room: i64) -> i64 { return release_past(ptr, room); }
export fn ksl_release_past_u64(ptr: i64, room: i64) -> i64 { return release_past(ptr, room); }

// Basic file descriptors and filesystem operations.
export fn ksl_read(ptr: i64, len: i64, fd: i64) -> i64 {
    if len <= 0 { return 0; }
    return again(NR_READ, fd, span(ptr, len), len);
}

export fn ksl_write(ptr: i64, len: i64, fd: i64) -> i64 {
    if len <= 0 { return 0; }
    return again(NR_WRITE, fd, span(ptr, len), len);
}

export fn ksl_close(fd: i64) -> i64 {
    return host_syscall(NR_CLOSE, fd, 0, 0, 0, 0, 0);
}

export fn ksl_lseek(fd: i64, offset: i64, whence: i64) -> i64 {
    return host_syscall(NR_LSEEK, fd, offset, whence, 0, 0, 0);
}

export fn ksl_openat(ptr: i64, len: i64, dirfd: i64, flags: i64, mode: i64) -> i64 {
    var cpath: u8[4096] = [0; 4096];
    if !copy_cpath(ptr, len, cpath[..]) { return -36; }
    return again(NR_OPENAT, dirfd, host_address(cpath[..]), flags, mode);
}

export fn ksl_unlinkat(ptr: i64, len: i64, dirfd: i64, flags: i64) -> i64 {
    var cpath: u8[4096] = [0; 4096];
    if !copy_cpath(ptr, len, cpath[..]) { return -36; }
    return host_syscall(NR_UNLINKAT, dirfd, host_address(cpath[..]), flags, 0, 0, 0);
}

export fn ksl_mkdirat(ptr: i64, len: i64, dirfd: i64, mode: i64) -> i64 {
    var cpath: u8[4096] = [0; 4096];
    if !copy_cpath(ptr, len, cpath[..]) { return -36; }
    return host_syscall(NR_MKDIRAT, dirfd, host_address(cpath[..]), mode, 0, 0, 0);
}

export fn ksl_readlinkat(p_ptr: i64, p_len: i64, out_ptr: i64, out_len: i64, dirfd: i64) -> i64 {
    var cpath: u8[4096] = [0; 4096];
    if !copy_cpath(p_ptr, p_len, cpath[..]) { return -36; }
    if out_len <= 0 { return -22; }
    return host_syscall(NR_READLINKAT, dirfd, host_address(cpath[..]), span(out_ptr, out_len), out_len, 0, 0);
}

export fn ksl_faccessat(ptr: i64, len: i64, dirfd: i64, mode: i64) -> i64 {
    var cpath: u8[4096] = [0; 4096];
    if !copy_cpath(ptr, len, cpath[..]) { return -36; }
    return host_syscall(NR_FACCESSAT, dirfd, host_address(cpath[..]), mode, 0, 0, 0);
}

// Writes [st_mode, st_size] into out[0..2]. Returns 0 or -errno.
export fn ksl_lstat_info(p_ptr: i64, p_len: i64, out_ptr: i64, out_len: i64) -> i64 {
    if out_len < 2 { return -22; }
    var cpath: u8[4096] = [0; 4096];
    if !copy_cpath(p_ptr, p_len, cpath[..]) { return -36; }
    var st: u8[144] = [0; 144];
    let rc = host_syscall(NR_NEWFSTATAT, -100, host_address(cpath[..]), host_address(st[..]), 0x100, 0, 0);
    if rc < 0 { return rc; }
    let dst = span(out_ptr, 16);
    host_store64(dst, get32(st[..], 24) & 0xffffffff);
    host_store64(dst + 8, get64(st[..], 48));
    return 0;
}

export fn ksl_fstat_info(fd: i64, out_ptr: i64, out_len: i64) -> i64 {
    if out_len < 2 { return -22; }
    var st: u8[144] = [0; 144];
    let rc = host_syscall(NR_FSTAT, fd, host_address(st[..]), 0, 0, 0, 0);
    if rc < 0 { return rc; }
    let dst = span(out_ptr, 16);
    host_store64(dst, get32(st[..], 24) & 0xffffffff);
    host_store64(dst + 8, get64(st[..], 48));
    return 0;
}

export fn ksl_getdents64(fd: i64, out_ptr: i64, out_len: i64) -> i64 {
    if out_len <= 0 { return -22; }
    return host_syscall(NR_GETDENTS64, fd, span(out_ptr, out_len), out_len, 0, 0, 0);
}

export fn ksl_fcntl(fd: i64, op: i64, arg: i64) -> i64 {
    return host_syscall(NR_FCNTL, fd, op, arg, 0, 0, 0);
}

export fn ksl_pipe2(fds_ptr: i64, fds_len: i64, flags: i64) -> i64 {
    if fds_len < 2 { return -22; }
    return host_syscall(NR_PIPE2, span(fds_ptr, 8), flags, 0, 0, 0, 0);
}

export fn ksl_dup2(oldfd: i64, newfd: i64) -> i64 {
    return again(NR_DUP2, oldfd, newfd, 0);
}

export fn ksl_close_range(first: i64, last: i64, flags: i64) -> i64 {
    return host_syscall(NR_CLOSE_RANGE, first, last, flags, 0, 0, 0);
}

// Sockets and networking.
export fn ksl_socket(domain: i64, kind: i64, protocol: i64) -> i64 {
    return host_syscall(NR_SOCKET, domain, kind, protocol, 0, 0, 0);
}

export fn ksl_socketpair(domain: i64, kind: i64, protocol: i64, fds_ptr: i64, fds_len: i64) -> i64 {
    if fds_len < 2 { return -22; }
    return host_syscall(NR_SOCKETPAIR, domain, kind, protocol, span(fds_ptr, 8), 0, 0);
}

export fn ksl_setsockopt_i32(fd: i64, level: i64, name: i64, value: i64) -> i64 {
    var word: u8[8] = [0; 8];
    put32(word[..], 0, value);
    return host_syscall(NR_SETSOCKOPT, fd, level, name, host_address(word[..]), 4, 0);
}

export fn ksl_getsockopt_i32(fd: i64, level: i64, name: i64) -> i64 {
    var word: u8[8] = [0; 8];
    var sz: u8[8] = [0; 8];
    put32(sz[..], 0, 4);
    let rc = host_syscall(NR_GETSOCKOPT, fd, level, name, host_address(word[..]), host_address(sz[..]), 0);
    if rc < 0 { return rc; }
    return get32(word[..], 0) & 0xffffffff;
}

export fn ksl_bind(addr_ptr: i64, addr_len: i64, fd: i64) -> i64 {
    if addr_len <= 0 { return -22; }
    return host_syscall(NR_BIND, fd, span(addr_ptr, addr_len), addr_len, 0, 0, 0);
}

export fn ksl_connect(addr_ptr: i64, addr_len: i64, fd: i64) -> i64 {
    if addr_len <= 0 { return -22; }
    return again(NR_CONNECT, fd, span(addr_ptr, addr_len), addr_len);
}

export fn ksl_listen(fd: i64, backlog: i64) -> i64 {
    return host_syscall(NR_LISTEN, fd, backlog, 0, 0, 0, 0);
}

export fn ksl_accept4(fd: i64, flags: i64) -> i64 {
    return again(NR_ACCEPT4, fd, 0, 0, flags);
}

export fn ksl_getsockname(out_ptr: i64, out_len: i64, fd: i64) -> i64 {
    if out_len <= 0 { return -22; }
    var sz: u8[8] = [0; 8];
    put32(sz[..], 0, out_len);
    let rc = host_syscall(NR_GETSOCKNAME, fd, span(out_ptr, out_len), host_address(sz[..]), 0, 0, 0);
    if rc < 0 { return rc; }
    let got = get32(sz[..], 0) & 0xffffffff;
    return if got < out_len { got } else { out_len };
}

export fn ksl_shutdown(fd: i64, how: i64) -> i64 {
    return host_syscall(NR_SHUTDOWN, fd, how, 0, 0, 0, 0);
}

export fn ksl_sendto(ptr: i64, len: i64, fd: i64, flags: i64) -> i64 {
    if len <= 0 { return 0; }
    return again(NR_SENDTO, fd, span(ptr, len), len, flags, 0, 0);
}

export fn ksl_recvfrom(ptr: i64, len: i64, fd: i64, flags: i64) -> i64 {
    if len <= 0 { return 0; }
    return again(NR_RECVFROM, fd, span(ptr, len), len, flags, 0, 0);
}

// Event multiplexing: epoll and ppoll.
export fn ksl_epoll_create1(flags: i64) -> i64 {
    return host_syscall(NR_EPOLL_CREATE1, flags, 0, 0, 0, 0, 0);
}

export fn ksl_epoll_ctl(epfd: i64, op: i64, fd: i64, events: i64, data: i64) -> i64 {
    // x86-64 struct epoll_event is packed 12 bytes: u32 events at 0, u64 data at 4.
    var ev: u8[16] = [0; 16];
    put32(ev[..], 0, events);
    put64(ev[..], 4, data);
    return host_syscall(NR_EPOLL_CTL, epfd, op, fd, host_address(ev[..]), 0, 0);
}

// Writes up to max_events packed pairs [events, data] into out_ev[0..2*n] (as i64).
// The timeout is in tenths of a millisecond, or -1.
export fn ksl_epoll_wait(epfd: i64, out_ptr: i64, out_len: i64, timeout: i64) -> i64 {
    var max_ev = out_len / 2;
    if max_ev <= 0 { return 0; }
    if max_ev > 128 { max_ev = 128; }
    var raw: u8[1536] = [0; 1536]; // 128 * 12 bytes
    var n: i64 = -38;
    if timeout > 0 && timeout % 10 != 0 {
        var ts: u8[16] = [0; 16];
        put64(ts[..], 0, timeout / 10000);
        put64(ts[..], 8, timeout % 10000 * 100000);
        n = again(NR_EPOLL_PWAIT2, epfd, host_address(raw[..]), max_ev, host_address(ts[..]));
    }
    // Before Linux 5.11, and where a sandbox does not know the call.
    if n == -38 || n == -1 {
        n = again(NR_EPOLL_WAIT, epfd, host_address(raw[..]), max_ev, if timeout < 0 { -1 } else { (timeout + 9) / 10 });
    }
    if n <= 0 { return n; }
    let dst = span(out_ptr, n * 16);
    for i in n {
        let off = i * 12;
        host_store64(dst + i * 16, get32(raw[..], off) & 0xffffffff);
        host_store64(dst + i * 16 + 8, get64(raw[..], off + 4));
    }
    return n;
}

// Each pair of i32 is struct pollfd { int fd; short events; short revents; }.
export fn ksl_ppoll_ms(ptr: i64, len: i64, timeout_ms: i64) -> i64 {
    if len < 0 || len % 2 != 0 { return -22; }
    var ts: u8[16] = [0; 16];
    var wait_ptr: i64 = 0;
    if timeout_ms >= 0 {
        put64(ts[..], 0, timeout_ms / 1000);
        put64(ts[..], 8, (timeout_ms % 1000) * 1000000);
        wait_ptr = host_address(ts[..]);
    }
    let nfds = len / 2;
    let p = if nfds > 0 { span(ptr, 4 * len) } else { 0 };
    return host_syscall(NR_PPOLL, p, nfds, wait_ptr, 0, 8, 0);
}

// Process control, signals, clock, entropy, and memory advice.
export fn ksl_fork() -> i64 { return host_syscall(NR_FORK, 0, 0, 0, 0, 0, 0); }
export fn ksl_getpid() -> i64 { return host_syscall(NR_GETPID, 0, 0, 0, 0, 0, 0); }
export fn ksl_getppid() -> i64 { return host_syscall(NR_GETPPID, 0, 0, 0, 0, 0, 0); }
export fn ksl_exit(code: i64) -> i64 { return host_syscall(NR_EXIT_GROUP, code, 0, 0, 0, 0, 0); }
export fn ksl_kill(pid: i64, sig: i64) -> i64 { return host_syscall(NR_KILL, pid, sig, 0, 0, 0, 0); }
export fn ksl_wait4(pid: i64, options: i64) -> i64 { return again(NR_WAIT4, pid, 0, options, 0); }
export fn ksl_alarm(seconds: i64) -> i64 { return host_syscall(NR_ALARM, seconds, 0, 0, 0, 0, 0); }
export fn ksl_prctl(option: i64, a2: i64, a3: i64, a4: i64, a5: i64) -> i64 {
    return host_syscall(NR_PRCTL, option, a2, a3, a4, a5, 0);
}

// Set signal disposition to SIG_DFL (0) or SIG_IGN (1).
export fn ksl_sigaction_simple(sig: i64, handler: i64) -> i64 {
    var sa: u8[32] = [0; 32];
    put64(sa[..], 0, handler);
    return host_syscall(NR_RT_SIGACTION, sig, host_address(sa[..]), 0, 8, 0, 0);
}

// Execve with NUL-delimited argv bytes (`arg0\0arg1\0...`) and NUL-delimited
// envp bytes (exact `/proc/self/environ` format). Only 6 Wasm params.
export fn ksl_execve(
    p_ptr: i64, p_len: i64,
    abuf_ptr: i64, abuf_len: i64,
    ebuf_ptr: i64, ebuf_len: i64
) -> i64 {
    var cpath: u8[4096] = [0; 4096];
    if !copy_cpath(p_ptr, p_len, cpath[..]) { return -36; }
    var argv: u8[2048] = [0; 2048]; // up to 255 args + NULL
    var envp: u8[8192] = [0; 8192]; // up to 1023 env vars + NULL
    var chunk: u8[4096] = [0; 4096];
    var argc: i64 = 0;
    if abuf_len > 0 {
        let abase = span(abuf_ptr, abuf_len);
        var start: i64 = 0;
        var pos: i64 = 0;
        while pos < abuf_len {
            let n = if abuf_len - pos < 4096 { abuf_len - pos } else { 4096 };
            host_copy(host_address(chunk[..]), abase + pos, n);
            for j in n {
                if chunk[j] == 0 {
                    if argc >= 255 { return -7; }
                    put64(argv[..], argc * 8, abase + start);
                    argc += 1;
                    start = pos + j + 1;
                }
            }
            pos += n;
        }
    }
    put64(argv[..], argc * 8, 0);
    var envc: i64 = 0;
    if ebuf_len > 0 {
        let ebase = span(ebuf_ptr, ebuf_len);
        var start: i64 = 0;
        var pos: i64 = 0;
        while pos < ebuf_len {
            let n = if ebuf_len - pos < 4096 { ebuf_len - pos } else { 4096 };
            host_copy(host_address(chunk[..]), ebase + pos, n);
            for j in n {
                if chunk[j] == 0 {
                    let cur = pos + j;
                    if cur > start {
                        if envc >= 1023 { return -7; }
                        put64(envp[..], envc * 8, ebase + start);
                        envc += 1;
                    }
                    start = cur + 1;
                }
            }
            pos += n;
        }
    }
    put64(envp[..], envc * 8, 0);
    return host_syscall(NR_EXECVE, host_address(cpath[..]), host_address(argv[..]), host_address(envp[..]), 0, 0, 0);
}

// Clamp RLIMIT_CPU (resource=0) to at most max_sec seconds.
export fn ksl_set_cpu_limit(max_sec: i64) -> i64 {
    var cur: u8[16] = [0; 16];
    let rc = host_syscall(NR_PRLIMIT64, 0, 0, 0, host_address(cur[..]), 0, 0);
    if rc < 0 { return rc; }
    var soft = get64(cur[..], 0);
    var hard = get64(cur[..], 8);
    // Treat negative (RLIM_INFINITY = ~0ULL) as larger than positive max_sec.
    if hard < 0 || hard > max_sec { hard = max_sec; }
    if soft < 0 || soft > hard { soft = hard; }
    put64(cur[..], 0, soft);
    put64(cur[..], 8, hard);
    return host_syscall(NR_PRLIMIT64, 0, 0, host_address(cur[..]), 0, 0, 0);
}

// Landlock sandboxing syscalls.
export fn ksl_landlock_create(handled_fs: i64) -> i64 {
    var attr: u8[8] = [0; 8];
    put64(attr[..], 0, handled_fs);
    return host_syscall(NR_LANDLOCK_CREATE, host_address(attr[..]), 8, 0, 0, 0, 0);
}

export fn ksl_landlock_add_path(ruleset_fd: i64, allowed: i64, parent_fd: i64) -> i64 {
    // struct landlock_path_beneath_attr { u64 allowed_access; i32 parent_fd; } packed 12 bytes.
    var rule: u8[16] = [0; 16];
    put64(rule[..], 0, allowed);
    put32(rule[..], 8, parent_fd);
    return host_syscall(NR_LANDLOCK_ADD_RULE, ruleset_fd, 1, host_address(rule[..]), 0, 0, 0);
}

export fn ksl_landlock_restrict(ruleset_fd: i64) -> i64 {
    return host_syscall(NR_LANDLOCK_RESTRICT, ruleset_fd, 0, 0, 0, 0, 0);
}

// Seccomp BPF filter: rules_ptr points to packed 8-byte sock_filter entries (as u64[:]).
export fn ksl_seccomp_filter(rules_ptr: i64, rules_len: i64) -> i64 {
    if rules_len <= 0 || rules_len > 512 { return -22; }
    let filter_addr = span(rules_ptr, rules_len * 8);
    var prog: u8[16] = [0; 16];
    put64(prog[..], 0, rules_len & 0xffff);
    put64(prog[..], 8, filter_addr);
    return host_syscall(NR_PRCTL, 22, 2, host_address(prog[..]), 0, 0, 0);
}

// Gives back the whole pages within size bytes from ptr. They read as zero from then on.
export fn ksl_forget(ptr: i64, size: i64) -> i64 {
    let at = span(ptr, size);
    let start = (at + 4095) / 4096 * 4096;
    let end = (at + size) / 4096 * 4096;
    if end <= start { return 0; }
    return host_syscall(NR_MADVISE, start, end - start, MADV_DONTNEED, 0, 0, 0);
}
export fn ksl_forget_i64(ptr: i64, size: i64) -> i64 { return ksl_forget(ptr, size); }
export fn ksl_forget_u64(ptr: i64, size: i64) -> i64 { return ksl_forget(ptr, size); }
export fn ksl_forget_f64(ptr: i64, size: i64) -> i64 { return ksl_forget(ptr, size); }
export fn ksl_forget_u32(ptr: i64, size: i64) -> i64 { return ksl_forget(ptr, size); }
export fn ksl_forget_u16(ptr: i64, size: i64) -> i64 { return ksl_forget(ptr, size); }
export fn ksl_forget_u8(ptr: i64, size: i64) -> i64 { return ksl_forget(ptr, size); }

// Monotonic clock in nanoseconds.
export fn ksl_clock_monotonic_ns() -> i64 {
    var ts: u8[16] = [0; 16];
    let rc = host_syscall(NR_CLOCK_GETTIME, 1, host_address(ts[..]), 0, 0, 0, 0);
    if rc < 0 { return rc; }
    return get64(ts[..], 0) * 1000000000 + get64(ts[..], 8);
}

export fn ksl_getrandom(out_ptr: i64, out_len: i64) -> i64 {
    if out_len <= 0 { return 0; }
    return again(NR_GETRANDOM, span(out_ptr, out_len), out_len, 0);
}


