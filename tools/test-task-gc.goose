import ks_engine;

// Synthetic weights exercise policy boundaries without allocating a large heap.
export fn check_policy() -> i32 {
    var es = Es {};
    let m: i64 = 1048576;
    let base = HeapMark {};
    if gc_skip_budget(es, base, 0) != 0 { return 1; }
    if gc_skip_budget(es, base, 384 * m) != 0 { return 2; }
    if gc_skip_budget(es, base, 384 * m - 1) != 128 * m { return 3; }
    // The relative and absolute waste limits both exclude equality.
    es.gc_text_size = 8 * m;
    if gc_skip_budget(es, base, 64 * m) != 0 { return 4; }
    es.gc_text_size -= 1;
    if gc_skip_budget(es, base, 64 * m) != 64 * m { return 5; }
    es.gc_text_size = 16 * m;
    if gc_skip_budget(es, base, 256 * m) != 0 { return 6; }
    es.gc_text_size -= 1;
    if gc_skip_budget(es, base, 256 * m) != 112 * m + 1 { return 7; }
    // The second pass can change the decision.
    es.gc_env.push(-1);
    es.envs.push(Env { parent: -1, start: 0, len: 1 });
    if gc_skip_budget(es, base, 256 * m) != 0 { return 8; }
    es.gc_env[0] = 0;
    if gc_skip_budget(es, base, 256 * m) != 112 * m + 1 { return 9; }
    es.gc_text_size = 0;
    es.bytes.resize(128, 0);
    if gc_skip_budget(es, HeapMark { bytes: 256 }, 256 * m) != 128 * m { return 10; }
    if gc_skip_budget(es, base, 256 * m) != 128 * m - 128 { return 11; }
    if gc_after_sweep(100 * m, 100 * m, 0) != 200 * m { return 12; }
    if gc_after_sweep(180 * m, 120 * m, 30 * m) != 157 * m + m / 2 { return 13; }
    if gc_after_sweep(180 * m, 180 * m, 90 * m) != 188 * m { return 14; }
    if gc_after_sweep(128 * m, 16 * m, 0) != 48 * m { return 15; }
    // Preserve the progress floor and never grant more growth than before.
    for k in 1025 {
        let used = k * m;
        for spare in [0, used / 4, used / 2, used] {
            for delta in [0, 1, 16 * m, 128 * m, 768 * m] {
                let next = gc_after_sweep(used + delta, used, spare);
                let old = used + max(8 * m, task_slack(used - spare) - spare);
                if next > old || next < used + 8 * m { return 16; }
            }
        }
        let budget = gc_skip_budget(es, base, used);
        if budget > 0 && (budget < 8 * m || budget > task_slack(used) || used >= 384 * m) { return 17; }
    }
    return 0;
}
fn main() {}
