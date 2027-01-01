// Linux x86-64 page sandbox and preloaded engine factory.
import ks_av1;
import ks_linux;
import ks_codecs_bridge;
import ks_h264;
import ks_vp8;
import ks_vp9;
import os;
import std;

fn ks_clock_ticks() -> i64 { return ks_linux::clock_ticks_100us(); }

fn ks_has_brotli() -> i64 { return 1; }
fn ks_brotli(input: const u8[:], output: u8[:]) -> i64 {
    return ks_codecs::font_br(input, output);
}
fn ks_has_br_stream() -> i64 { return 1; }
fn ks_br_close(handle: i64, decode: i64) { ks_codecs::close(handle, decode != 0); }
fn ks_br_step(state: i64[:], input: const u8[:], output: u8[:]) -> i64 {
    return ks_codecs::step(state, input, output);
}

fn ks_graphics(ctx: i64, op: const u8[:], args: const f64[:], data: const u8[:], dst: u8[:], sync: i64) -> i64 {
    return -1;
}
fn ks_audio(args: i64[:], data: const u8[:], description: const u8[:], out: u8[:]) -> i64 {
    if args.len > 0 { return -1; }
    return 0;
}
fn ks_codec(args: i64[:], data: const u8[:], out: u8[:]) -> i64 {
    // Without arguments, one bit for each codec there is: 1 is VP8, 2 is VP9,
    // 3 is H.264, 4 is AV1.
    if args.len == 0 { return 30; }
    if args[0] == -4 { return ks_av1::codec(args, data, out); }
    if args[0] == -3 { return ks_h264::codec(args, data, out); }
    return if args[0] == -2 { ks_vp9::codec(args, data, out) } else { ks_vp8::codec(args, data, out) };
}
fn ks_video(id: i64, data: const u8[:], out: u8[:], w: i64, h: i64) -> i64 {
    if id < 0 { return ks_vp8::available(); }
    return 0;
}

fn ks_sandbox_fail(message: const u8[:]) {
    let _ = ks_linux::write_all(2, "ks-engine: ");
    let _ = ks_linux::write_all(2, message);
    let _ = ks_linux::write_all(2, "\n");
    ks_linux::exit(70);
}

var ks_landlock_fd: i64 = -1;
var ks_seccomp_rules: u64[>..] = [];
var ks_own_pid_rule: i64 = 0; // the rule that names the process, which only the child knows
const LL_ALL: i64 = (1 << 13) - 1;
const LL_READ_FILE: i64 = 1 << 2;
const LL_READ_DIR: i64 = 1 << 3;

fn ks_landlock_path(path: const u8[:], access: i64, optional: bool = false) {
    let fd = ks_linux::open_path(path);
    if optional && fd == ks_linux::ENOENT { return; }
    if fd < 0 || ks_linux::landlock_add_path(ks_landlock_fd, access, fd) != 0 {
        ks_sandbox_fail(path);
    }
    let _ = ks_linux::close(fd);
}

// Only the child restricts itself. The factory retains the ruleset for later forks.
fn ks_sandbox_prepare(assets_dir: const u8[:]) {
    if ks_landlock_fd >= 0 { return; }
    let _ = ks_linux::prctl(ks_linux::PR_SET_THP_DISABLE, 1);
    ks_landlock_fd = ks_linux::landlock_create(LL_ALL);
    if ks_landlock_fd < 0 { ks_sandbox_fail("Landlock required"); }
    let _ = ks_linux::fcntl(ks_landlock_fd, ks_linux::F_SETFD, ks_linux::FD_CLOEXEC);
    ks_landlock_path(assets_dir, LL_READ_FILE | LL_READ_DIR);
    ks_landlock_path("/proc/self/maps", LL_READ_FILE);
    ks_landlock_path("/dev/urandom", LL_READ_FILE);
    ks_landlock_path("/usr/share/fonts", LL_READ_FILE, true);
    ks_landlock_path("/usr/local/share/fonts", LL_READ_FILE, true);
    ks_build_page_filter();
}

fn ks_build_page_filter() {
    if ks_seccomp_rules.len > 0 { return; }
    let load = 0x20; // BPF_LD | BPF_W | BPF_ABS
    let jeq = 0x15;
    let jset = 0x45;
    let allow = ks_linux::bpf_stmt(6, 0x7fff0000);
    let refuse = ks_linux::bpf_stmt(6, 0x00050001); // SECCOMP_RET_ERRNO | EPERM
    let arg2 = ks_linux::bpf_stmt(load, 32); // low word of seccomp_data.args[2]
    ks_seccomp_rules.push(ks_linux::bpf_stmt(load, 4)); // arch
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 0xc000003e, 1, 0)); // AUDIT_ARCH_X86_64
    ks_seccomp_rules.push(ks_linux::bpf_stmt(6, 0x80000000)); // KILL_PROCESS
    ks_seccomp_rules.push(ks_linux::bpf_stmt(load, 0)); // syscall number
    let calls: i64[24] = [
        0, 1, 20, 19, 3, 8, 5,      // read, write, writev, readv, close, lseek, fstat
        11, 25, 28, 12, 202,        // munmap, mremap, madvise, brk, futex
        228, 96, 318, 39, 186,      // clock_gettime, gettimeofday, getrandom, getpid, gettid
        204,                        // sched_getaffinity
        13, 14, 15, 131,            // rt_sigaction, rt_sigprocmask, rt_sigreturn, sigaltstack
        60, 231                     // exit, exit_group
    ];
    for nr in calls {
        ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, nr, 0, 1));
        ks_seccomp_rules.push(allow);
    }
    // tgkill and prlimit64 reach every process of the user, so only its own.
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 234, 1, 0));
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 302, 0, 5));
    ks_seccomp_rules.push(ks_linux::bpf_stmt(load, 16)); // low word of args[0]
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 0, 1, 0));
    ks_own_pid_rule = ks_seccomp_rules.len;
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 0, 0, 1));
    ks_seccomp_rules.push(allow);
    ks_seccomp_rules.push(refuse);
    let writes = ks_linux::O_WRONLY | ks_linux::O_RDWR | ks_linux::O_CREAT | ks_linux::O_TRUNC;
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 257, 0, 4)); // openat
    ks_seccomp_rules.push(arg2);
    ks_seccomp_rules.push(ks_linux::bpf_jump(jset, writes, 1, 0));
    ks_seccomp_rules.push(allow);
    ks_seccomp_rules.push(refuse);

    // mmap and mprotect may never grant write and execute together.
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 9, 1, 0));
    ks_seccomp_rules.push(ks_linux::bpf_jump(jeq, 10, 0, 4));
    ks_seccomp_rules.push(arg2);
    ks_seccomp_rules.push(ks_linux::bpf_jump(jset, 4, 0, 1)); // PROT_EXEC
    ks_seccomp_rules.push(ks_linux::bpf_jump(jset, 2, 1, 0)); // PROT_WRITE
    ks_seccomp_rules.push(allow);
    ks_seccomp_rules.push(refuse);
}

fn ks_page_filter() {
    ks_build_page_filter();
    ks_seccomp_rules[ks_own_pid_rule] = ks_linux::bpf_jump(0x15, ks_linux::getpid(), 0, 1);
    if ks_linux::seccomp_filter(ks_seccomp_rules[..]) != 0 { ks_sandbox_fail("seccomp"); }
}

fn ks_confine(assets_dir: const u8[:]) {
    if ks_linux::prctl(ks_linux::PR_SET_NO_NEW_PRIVS, 1) != 0 { ks_sandbox_fail("no_new_privs"); }
    ks_sandbox_prepare(assets_dir);
    if ks_linux::landlock_restrict(ks_landlock_fd) != 0 { ks_sandbox_fail("Landlock required"); }
    let _ = ks_linux::close(ks_landlock_fd);
    ks_landlock_fd = -1;
    ks_page_filter();
}

struct KsPageUsage { pid: i64, resident: i64 = 0 }

// x86-64 statm reports resident memory in 4 KiB pages.
const KS_PAGES_PER_MIB: i64 = 256;
var ks_page_rss_limit: i64 = 0;
var ks_browser_rss_limit: i64 = 0;
var ks_group_rss_limit: i64 = 0;
var ks_cpu_seconds: i64 = 0;
var ks_wall_seconds: i64 = 0;
var ks_listener: i64 = -1;
var ks_socket_path: u8[>..] = [];
var ks_factory_assets: u8[>..] = [];

fn ks_limit_value(key: const u8[:], fallback: i64) -> i64 {
    var text: u8[>..] = [];
    if !ks_linux::getenv(key, text) { return fallback; }
    let n, ok = parse_int(text[..]);
    if !ok || n <= 0 || n > 2147483647 || text[0] == '+' {
        var message: u8[>..] = [];
        message.append("invalid ");
        message.append(key);
        ks_sandbox_fail(message[..]);
    }
    return n;
}

fn ks_factory_stop(status: i64) {
    let _ = ks_linux::unlink(ks_socket_path[..]);
    let slash = rfind(ks_socket_path[..], "/");
    if slash > 0 { let _ = ks_linux::rmdir(ks_socket_path[..slash]); }
    ks_linux::exit(status);
}

// Signal readiness before preloading web.js so connections can queue during startup.
fn ks_factory_listen(socket_path: const u8[:], assets_dir: const u8[:]) {
    ks_page_rss_limit = ks_limit_value("KS_PAGE_RSS_MIB", 1024) * KS_PAGES_PER_MIB;
    ks_browser_rss_limit = ks_limit_value("KS_BROWSER_RSS_MIB", 0) * KS_PAGES_PER_MIB;
    ks_group_rss_limit = ks_limit_value("KS_FACTORY_RSS_MIB", 4096) * KS_PAGES_PER_MIB;
    ks_cpu_seconds = ks_limit_value("KS_PAGE_CPU_SECONDS", 600);
    ks_wall_seconds = ks_limit_value("KS_PAGE_WALL_SECONDS", 3600);
    ks_sandbox_prepare(assets_dir);
    ks_factory_assets.append(assets_dir);
    var addr: u8[110] = [0; 110];
    if ks_linux::sockaddr_un(socket_path, addr) < 0 { ks_sandbox_fail("invalid socket path"); }
    let flags = ks_linux::SOCK_STREAM | ks_linux::SOCK_NONBLOCK | ks_linux::SOCK_CLOEXEC;
    ks_listener = ks_linux::socket(ks_linux::AF_UNIX, flags);
    if ks_listener < 0 || ks_linux::bind(ks_listener, addr[..]) != 0 { ks_sandbox_fail("socket"); }
    ks_socket_path.append(socket_path);
    if ks_linux::listen(ks_listener, 256) != 0 || ks_linux::write(1, "\n") != 1 {
        ks_factory_stop(70);
    }
}

// Read the second field of /proc/<pid>/statm. A failed sample is never
// treated as zero usage, since that could let a page escape its budget.
fn ks_sample_rss(pid: i64) -> i64 {
    var name: u8[>..] = [];
    name.append("/proc/");
    format_int(name, pid);
    name.append("/statm");
    let fd = ks_linux::open_ro(name[..]);
    if fd < 0 { return -1; }
    var buf: u8[128] = [0; 128];
    let n = ks_linux::read(fd, buf[..]);
    let _ = ks_linux::close(fd);
    if n <= 0 { return -1; }
    let space = position(buf[..n], ' ');
    if space < 1 { return -1; }
    let rest = buf[space + 1..n];
    let end = position(rest, ' ');
    if end < 1 { return -1; }
    let rss, ok = parse_int(rest[..end]);
    if !ok { return -1; }
    return rss;
}

fn ks_page_budget(factory_pid: i64) -> i64 {
    if ks_browser_rss_limit == 0 { return ks_group_rss_limit; }
    let host = ks_sample_rss(ks_linux::getppid());
    let factory = ks_sample_rss(factory_pid);
    if host < 0 || factory < 0 {
        let _ = ks_linux::write_all(2, "ks-engine: cannot sample browser RSS\n");
        ks_factory_stop(70);
    }
    let remaining = ks_browser_rss_limit - host - factory;
    if remaining <= 0 {
        let _ = ks_linux::write_all(2, "ks-engine: KS_BROWSER_RSS_MIB exceeded by host and factory\n");
        ks_factory_stop(70);
    }
    return min(remaining, ks_group_rss_limit);
}

fn ks_check_pages(children: KsPageUsage[>..]&, budget: i64) {
    var total: i64 = 0;
    var i: i64 = 0;
    while i < children.len {
        let pid = children[i].pid;
        let done = ks_linux::wait4_nohang(pid);
        if done == pid || done == ks_linux::ECHILD {
            let _ = swap_remove(children, i);
            continue;
        }
        var rss = ks_sample_rss(pid);
        if rss < 0 || rss > ks_page_rss_limit {
            let _ = ks_linux::kill(pid, ks_linux::SIGKILL);
            rss = 0;
        }
        children[i].resident = rss;
        total += rss;
        i += 1;
    }
    // Count shared pages once per child. Stop the fewest children needed
    // by evicting the largest resident sets first.
    if total <= budget { return; }
    sort(children[..]) { a, b => a.resident > b.resident }
    for page in children {
        if total <= budget { break; }
        let rc = ks_linux::kill(page.pid, ks_linux::SIGKILL);
        if rc == 0 || rc == ks_linux::ESRCH { total -= page.resident; }
    }
}

fn ks_start_page(to: i64, factory_pid: i64) {
    if ks_linux::prctl(ks_linux::PR_SET_PDEATHSIG, ks_linux::SIGKILL) != 0 { ks_sandbox_fail("pdeathsig"); }
    if ks_linux::getppid() != factory_pid { ks_linux::exit(0); }
    if ks_linux::set_cpu_limit(ks_cpu_seconds) != 0 { ks_sandbox_fail("CPU limit"); }
    ks_linux::default_sig(ks_linux::SIGALRM);
    let _ = ks_linux::alarm(ks_wall_seconds);
    let _ = ks_linux::close(ks_listener);
    if ks_linux::dup2(to, 0) < 0 || ks_linux::dup2(to, 1) < 0 { ks_linux::exit(70); }
    let _ = ks_linux::close(to);
    ks_linux::stdin_reset();
    var greeting: u8[32] = [0; 32];
    greeting[0] = '{'; greeting[1] = '"'; greeting[2] = 'p'; greeting[3] = 'i'; greeting[4] = 'd'; greeting[5] = '"'; greeting[6] = ':';
    var digits: u8[20] = [0; 20];
    var nd: i64 = 0;
    var pid_v = ks_linux::getpid();
    if pid_v <= 0 {
        digits[0] = '0';
        nd = 1;
    } else {
        while pid_v > 0 && nd < 20 {
            digits[nd] = ('0' as i64 + (pid_v % 10)) as! u8;
            pid_v /= 10;
            nd += 1;
        }
    }
    var gpos: i64 = 7;
    var k = nd - 1;
    while k >= 0 {
        greeting[gpos] = digits[k];
        gpos += 1;
        k -= 1;
    }
    greeting[gpos] = '}';
    greeting[gpos + 1] = '\n';
    if !ks_linux::write_all(1, greeting[..gpos + 2]) { ks_linux::exit(70); }
    ks_confine(ks_factory_assets[..]);
}

// Enter after preloading. Only a confined page returns to the engine's input loop.
fn ks_factory_accept_loop() {
    let factory_pid = ks_linux::getpid();
    ks_linux::default_sig(ks_linux::SIGCHLD);
    var children: KsPageUsage[>..] = [];
    var next_check: i64 = 0;
    loop {
        let now = ks_linux::monotonic_ms();
        if now >= next_check {
            ks_check_pages(children, ks_page_budget(factory_pid));
            next_check = now + 100;
        }
        var timeout: i64 = -1;
        if children.len > 0 || ks_browser_rss_limit > 0 { timeout = next_check - now; }
        // Each pollfd has an fd followed by events (low 16 bits) and revents (high 16).
        let input = ks_linux::POLLIN as i32;
        var ends: i32[4] = [0, input, ks_listener as i32, input];
        if ks_linux::ppoll_ms(ends[..], timeout) <= 0 { continue; }
        if ends[1] >> 16 != 0 { ks_factory_stop(0); }
        if ((ends[3] >> 16) & input) == 0 { continue; }
        for _ in 64 {
            // The listener is nonblocking, but a page must block on its input stream.
            let to = ks_linux::accept4(ks_listener, 0);
            if to < 0 { break; }
            let _ = ks_linux::setsockopt_i32(to, ks_linux::SOL_SOCKET, ks_linux::SO_SNDBUF, 1048576);
            let _ = ks_linux::setsockopt_i32(to, ks_linux::SOL_SOCKET, ks_linux::SO_RCVBUF, 1048576);
            let child = ks_linux::fork();
            if child == 0 {
                ks_start_page(to, factory_pid);
                return;
            }
            let _ = ks_linux::close(to);
            if child < 0 {
                let _ = ks_linux::write_all(2, "ks-engine: fork failed\n");
            } else {
                children.push(KsPageUsage { pid: child });
            }
        }
    }
}
