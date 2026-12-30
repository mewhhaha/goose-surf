
// Recorder for ks-serve, its engine factory and the page engines. build.sh in
// tools/perf/host appends this to a copy of ks_linux_host.goose and sends that file's
// system calls through tr_syscall. It writes one fixed size record for each call
// where these processes talk or wait, to a file they all map. hostprof.mjs makes the
// file and reads it. Without KSTRACE_FILE nothing is recorded.
//
// The file: next free part, 7 unused, used records of each part[511] | parts of PART records each.
// ks-serve has part 0 and the factory part 1. The factory gives each child the next.
// A record: t0, t1 (CLOCK_MONOTONIC ns), cpu (the thread's when the call began), ret, unused,
// pid32, fd32, arg32, op16, len16, data[72]. A call that waits writes its record first, with t1 = 0:
// a process killed while it waits then reads as waiting, not as busy.
const TR_HEAD: i64 = 4160;
const TR_PARTS: i64 = 512;
const TR_PART: i64 = 131072;
const TR_REC: i64 = 128;
var tr_state: i64 = 0;   // 0 not looked yet, 1 off, 2 on
var tr_map: i64 = 0;
var tr_part: i64 = 0;
var tr_n: i64 = 0;
var tr_pid: i64 = 0;
var tr_nap: i64 = 0;     // KSTRACE_PLANT_HOST=us: sleep after each read in ks-serve, to test the tool

fn tr_clock(which: i64) -> i64 {
    var ts: u8[16] = [0; 16];
    let _ = host_syscall(NR_CLOCK_GETTIME, which, host_address(ts[..]), 0, 0, 0, 0);
    return get64(ts[..], 0) * 1000000000 + get64(ts[..], 8);
}
fn tr_load(path: u8[:], out: u8[:]) -> i64 {
    let fd = host_syscall(NR_OPENAT, -100, host_address(path), 0x80000, 0, 0, 0);
    if fd < 0 { return 0; }
    var n: i64 = 0;
    while n < out.len {
        let got = host_syscall(NR_READ, fd, host_address(out) + n, out.len - n, 0, 0, 0);
        if got <= 0 { break; }
        n += got;
    }
    let _ = host_syscall(NR_CLOSE, fd, 0, 0, 0, 0, 0);
    return n;
}
fn tr_is(text: u8[:], at: i64, key: const u8[:]) -> bool {
    if at + key.len > text.len { return false; }
    for b, i in key { if text[at + i] != b { return false; } }
    return true;
}
fn tr_begin_process() {
    tr_state = 1;
    var name: u8[20] = "/proc/self/environ\0\0";
    var env: u8[65536] = [0; 65536];
    let n = tr_load(name[..], env[..]);
    var file: u8[512] = [0; 512];
    var len: i64 = 0;
    var at: i64 = 0;
    while at < n {
        if tr_is(env[..], at, "KSTRACE_FILE=") {
            len = 0;
            while len < 511 && env[at + 13 + len] != 0 { file[len] = env[at + 13 + len]; len += 1; }
        }
        if tr_is(env[..], at, "KSTRACE_PLANT_HOST=") {
            var k = at + 19;
            while k < n && env[k] >= '0' && env[k] <= '9' { tr_nap = tr_nap * 10 + (env[k] as i64) - 48; k += 1; }
        }
        while at < n && env[at] != 0 { at += 1; }
        at += 1;
    }
    if len == 0 { return; }
    let fd = host_syscall(NR_OPENAT, -100, host_address(file[..]), 0x80002, 0, 0, 0);
    if fd < 0 { return; }
    let map = host_syscall(NR_MMAP, 0, TR_HEAD + TR_PARTS * TR_PART * TR_REC, 3, 1, fd, 0);
    let _ = host_syscall(NR_CLOSE, fd, 0, 0, 0, 0, 0);
    if map < 0 { return; }
    tr_map = map;
    tr_state = 2;
    tr_pid = host_syscall(NR_GETPID, 0, 0, 0, 0, 0, 0);
    var comm: u8[16] = "/proc/self/comm\0";
    var who: u8[64] = [0; 64];
    let w = tr_load(comm[..], who[..]);
    if !tr_is(who[..], 0, "ks-serve") { tr_part = 1; host_store64(tr_map, 2); }
    let t = tr_clock(1);
    tr_put(10, -1, 0, host_syscall(NR_GETPPID, 0, 0, 0, 0, 0, 0), t, t, tr_clock(3), host_address(who[..]), w - 1);
}
fn tr_put(op: i64, fd: i64, arg: i64, ret: i64, t0: i64, t1: i64, cpu: i64, data: i64, size: i64) -> i64 {
    if tr_n >= TR_PART { return 0; }
    let r = tr_map + TR_HEAD + (tr_part * TR_PART + tr_n) * TR_REC;
    tr_n += 1;
    let len = if size > 72 { 72 } else if size < 0 { 0 } else { size };
    host_store64(r, t0); host_store64(r + 8, t1); host_store64(r + 16, cpu); host_store64(r + 24, ret);
    host_store32(r + 40, tr_pid); host_store32(r + 44, fd); host_store32(r + 48, arg); host_store32(r + 52, op + len * 65536);
    if len > 0 { host_copy(r + 56, data, len); }
    host_store64(tr_map + 64 + tr_part * 8, tr_n);
    return r;
}
fn tr_syscall(number: i64, a: i64, b: i64, c: i64, d: i64, e: i64, f: i64) -> i64 {
    if tr_state == 0 { tr_begin_process(); }
    if tr_state == 1 { return host_syscall(number, a, b, c, d, e, f); }
    if number == NR_FORK {
        let t = tr_clock(1);
        // Pages are the factory's children. Those of ks-serve start their own program.
        let next = host_load64(tr_map);
        if tr_part == 1 { host_store64(tr_map, next + 1); }
        let parent = tr_pid;
        let rc = host_syscall(number, a, b, c, d, e, f);
        if rc != 0 { let _ = tr_put(7, -1, 0, rc, t, tr_clock(1), 0, 0, 0); return rc; }
        if tr_part != 1 || next >= TR_PARTS { tr_state = 1; return rc; }
        tr_part = next;
        tr_n = 0;
        tr_pid = host_syscall(NR_GETPID, 0, 0, 0, 0, 0, 0);
        let now = tr_clock(1);
        var name: u8[4] = "page";
        let _ = tr_put(10, -1, 1, parent, now, now, tr_clock(3), host_address(name[..]), 4);
        return rc;
    }
    let wait = number == NR_EPOLL_WAIT || number == NR_PPOLL;
    if wait || number == NR_READ {
        let arg = if number == NR_EPOLL_WAIT { d } else if number == NR_PPOLL && c != 0 { host_load64(c) * 1000 + host_load64(c + 8) / 1000000 } else if wait { -1 } else { 0 };
        let cpu = tr_clock(3);
        let r = tr_put(if wait { 1 } else { 2 }, a, arg, 0, tr_clock(1), 0, cpu, 0, 0);
        let rc = host_syscall(number, a, b, c, d, e, f);
        if !wait && rc > 0 { tr_sleep(); }
        if r != 0 {
            host_store64(r + 24, if rc < 0 { -1 } else { rc });
            if !wait && rc > 0 {
                let len = if rc > 72 { 72 } else { rc };
                host_copy(r + 56, b, len);
                host_store32(r + 52, 2 + len * 65536);
            }
            host_store64(r + 8, tr_clock(1));
        }
        return rc;
    }
    let op: i64 = if number == NR_RECVFROM { 2 } else if number == NR_WRITE || number == NR_SENDTO { 3 } else if number == NR_CONNECT { 4 }
        else if number == NR_ACCEPT4 { 5 } else if number == NR_CLOSE { 6 } else if number == NR_EXECVE { 8 } else { 0 };
    if op == 0 { return host_syscall(number, a, b, c, d, e, f); }
    let t = tr_clock(1);
    var arg: i64 = 0;
    if op == 4 {
        let head = host_load32(b);
        if (head & 0xffff) != 1 { arg = ((head >> 16) & 255) * 256 + ((head >> 24) & 255); } // a port, not a path
    }
    let rc = host_syscall(number, a, b, c, d, e, f);
    if op == 2 && rc > 0 { tr_sleep(); }
    let _ = tr_put(op, a, arg, if rc < 0 { -1 } else { rc }, t, tr_clock(1), 0, b, if op == 2 { rc } else if op == 3 { c } else { 0 });
    return rc;
}
fn tr_sleep() {
    if tr_nap == 0 { return; }
    var ts: u8[16] = [0; 16];
    put64(ts[..], 0, tr_nap / 1000000);
    put64(ts[..], 8, tr_nap % 1000000 * 1000);
    let _ = host_syscall(35, host_address(ts[..]), 0, 0, 0, 0, 0);
}
// Pages answer on standard output, which the runtime writes and not host_syscall.
export fn ks_tr_now() -> i64 { return if tr_state == 2 { tr_clock(1) } else { 0 }; }
export fn ks_tr_out(data: i64, len: i64, since: i64) {
    if tr_state == 2 { let _ = tr_put(3, 1, 0, len, since, tr_clock(1), 0, span(data, len), len); }
}
