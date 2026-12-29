
// Stage clock for the instrumented browser. build.sh in tools/perf/render appends
// this to a copy of ks_linux_host.goose, the module both programs link.
//
// A page process may not open or map files, so the factory maps
// $TMPDIR/ks-stages.bin before it forks pages. render.mjs makes that file.
// Without it every call returns at once. Each fork takes its own slot.
// render.mjs reads this layout, all of it 8-byte fields:
//   file:  next slot, glyphs, clock, 5 unused | 512 slots | 512 * 64 documents
//   slot:  pid, state, turns, base, lost, tick0, ns0, tick1, ns1, realms, 6 unused |
//          self[128] | total[128] | calls[128] | units[128] | counters[32]
//   document: context, 7 unused | self[128] | counters[32]
// state: 0 no command yet, 1 idle, 2 busy. base: time outside every span.
const ST_SLOTS: i64 = 512;
const ST_DEPTH: i64 = 65536;
const ST_REALMS: i64 = 64;
const ST_SLOT: i64 = 4480;
const ST_REALM: i64 = 1344;
const ST_SELF: i64 = 128;
const ST_TOTAL: i64 = 1152;
const ST_CALLS: i64 = 2176;
const ST_UNITS: i64 = 3200;
const ST_COUNTS: i64 = 4224;
var st_map: i64 = 0;    // the shared file
var st_at: i64 = 0;     // this process's slot
var st_of: i64 = 0;     // its documents
var st_mine: i64 = 0;   // private: open[128], then a stack of start, id, realm
var st_last: i64 = 0;
var st_depth: i64 = 0;
var st_ticks: bool = false;

fn st_ns() -> i64 { return ksl_clock_monotonic_ns(); }
// A system call for each reading would cost more than many spans. ticker.c writes the time
// into the file all the time instead.
fn st_now() -> i64 {
    if st_ticks { return host_load64(st_map + 16); }
    return st_ns();
}
fn st_add(at: i64, n: i64) { host_store64(at, host_load64(at) + n); }
fn st_take_slot() {
    let n = (host_load64(st_map) - 1) % ST_SLOTS;
    st_at = st_map + 64 + n * ST_SLOT;
    st_of = st_map + 64 + ST_SLOTS * ST_SLOT + n * ST_REALMS * ST_REALM;
    st_depth = 0;
    host_store64(st_at, host_syscall(NR_GETPID, 0, 0, 0, 0, 0, 0));
    st_ticks = host_load64(st_map + 16) != 0;
    host_store64(st_at + 48, st_ns());
    st_last = st_now();
    host_store64(st_at + 40, st_last);
}
fn st_charge(now: i64) {
    let d = now - st_last;
    st_last = now;
    if st_depth == 0 { st_add(st_at + 24, d); return; }
    let top = st_mine + 1024 + (st_depth - 1) * 24;
    let id = host_load64(top + 8);
    let realm = host_load64(top + 16);
    st_add(st_at + ST_SELF + id * 8, d);
    if realm >= 0 { st_add(st_of + realm * ST_REALM + 64 + id * 8, d); }
}
fn st_realm(realm: i64) -> i64 {
    let r = if realm >= ST_REALMS { ST_REALMS - 1 } else { realm };
    if r >= host_load64(st_at + 72) { host_store64(st_at + 72, r + 1); }
    return r;
}
// realm: -1 for work of no single document, -2 for that of the span around.
export fn ks_st_in(id: i64, realm: i64) {
    if st_at == 0 { return; }
    let now = st_now();
    st_charge(now);
    st_add(st_at + ST_CALLS + id * 8, 1);
    if st_depth == ST_DEPTH { st_add(st_at + 32, 1); return; }
    st_add(st_mine + id * 8, 1);
    let top = st_mine + 1024 + st_depth * 24;
    host_store64(top, now);
    host_store64(top + 8, id);
    host_store64(top + 16, if realm >= 0 { st_realm(realm) } else if realm == -2 && st_depth > 0 { host_load64(top - 8) } else { -1 });
    st_depth += 1;
    if id == 0 {
        st_add(st_at + 16, 1);
        host_store64(st_at + 56, now);
        host_store64(st_at + 64, st_ns());
        host_store64(st_at + 8, 1);
    }
}
export fn ks_st_out(id: i64) {
    if st_at == 0 { return; }
    let now = st_now();
    st_charge(now);
    if id == 0 { host_store64(st_at + 8, 2); }
    // An abandoned script stack can leave spans open above this one.
    while st_depth > 0 {
        st_depth -= 1;
        let at = st_mine + 1024 + st_depth * 24;
        let top = host_load64(at + 8);
        let open = host_load64(st_mine + top * 8) - 1;
        host_store64(st_mine + top * 8, open);
        if open == 0 { st_add(st_at + ST_TOTAL + top * 8, now - host_load64(at)); }
        if top == id { break; }
        st_add(st_at + 32, 1);
    }
}
export fn ks_st_units(id: i64, n: i64) { if st_at != 0 { st_add(st_at + ST_UNITS + id * 8, n); } }
export fn ks_st_count(id: i64, n: i64) {
    if st_at == 0 { return; }
    st_add(st_at + ST_COUNTS + id * 8, n);
    let realm = if st_depth > 0 { host_load64(st_mine + 1024 + st_depth * 24 - 8) } else { -1 };
    if realm >= 0 { st_add(st_of + realm * ST_REALM + 1088 + id * 8, n); }
}
export fn ks_st_glyphs() -> i64 { return if st_at != 0 { host_load64(st_map + 8) } else { 0 }; }
export fn ks_st_document(realm: i64, context: i64) {
    if st_at != 0 && realm >= 0 { host_store64(st_of + st_realm(realm) * ST_REALM, context); }
}
// Only in builds that were asked to be slow.
export fn ks_st_burn(us: i64) {
    let end = st_ns() + us * 1000;
    while st_at != 0 && st_ns() < end {}
}
export fn ks_st_begin(ptr: i64, len: i64) {
    var path: u8[4096] = [0; 4096];
    if !copy_cpath(ptr, len, path[..]) { return; }
    let fd = again(NR_OPENAT, -100, host_address(path[..]), 2, 0); // O_RDWR
    if fd < 0 { return; }
    let size = 64 + ST_SLOTS * (ST_SLOT + ST_REALMS * ST_REALM);
    let map = host_syscall(NR_MMAP, 0, size, 3, 1, fd, 0);         // shared
    let mine = host_syscall(NR_MMAP, 0, 1024 + ST_DEPTH * 24, 3, 0x22, -1, 0); // private, anonymous
    let _ = host_syscall(NR_CLOSE, fd, 0, 0, 0, 0, 0);
    if map < 0 || mine < 0 { return; }
    st_map = map;
    st_mine = mine;
}
export fn ksl_fork() -> i64 {
    if st_map != 0 { st_add(st_map, 1); }
    let pid = host_syscall(NR_FORK, 0, 0, 0, 0, 0, 0);
    if pid == 0 && st_map != 0 { st_take_slot(); }
    return pid;
}
