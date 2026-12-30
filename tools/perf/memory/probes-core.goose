// tools/perf/memory: one run of the collector.
struct MpGc {
    kind: i64 = 0,    // 0 between tasks, 1 inside a script, 2 a paused command, 3 inside a script, traced only
    why: i64 = 0, at: i64 = 0, ns: i64 = 0,
    ph: i64[12] = [0; 12],
    was: i64[8] = [0; 8], now: i64[8] = [0; 8],
}
// Something that can be held or hold: its kind in the high bits, its number in the low 40.
const MP_ROOT: i64 = 0x10000000000;
const MP_OBJ: i64 = 0x20000000000;
const MP_NODE: i64 = 0x30000000000;
const MP_ENV: i64 = 0x40000000000;
const MP_SUSP: i64 = 0x50000000000;
const MP_STR: i64 = 0x60000000000;
const MP_LOW: i64 = 0xFFFFFFFFFF;
