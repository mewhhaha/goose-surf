extern fn check93() -> i64;
extern fn report93(marker: i64, used: i64, count: i64, workers: i64, regs: i64, versions: i64, shared: i64, entries: i64, alive: i64, text: i64, ok: i64);
fn sample93(es: Es&, marker: i64) {
    var ok: i64 = 0;
    if marker == 2 { if gc_collect(es) { ok = 1; } }
    if marker == 3 { gc_scratch(es); if trim_memory() { ok = 1; } }
    var n: i64 = 0;
    var workers: i64 = 0;
    var regs: i64 = 0;
    var versions: i64 = 0;
    var shared: i64 = 0;
    for obj in es.objs {
        if obj.cls < 0 { continue; }
        n += 1;
        var p: i64 = obj.first;
        var shape: i64 = 0;
        while p >= 0 {
            let prop = es.props[p];
            p = prop.next;
            let k = prop.key;
            if k < 0 || k >= es.strs.len || (prop.flags & PF_DELETED) != 0 { continue; }
            if str_eq_ascii(es, k, "parents") { shape |= 1; }
            if str_eq_ascii(es, k, "autoAttach") { shape |= 2; }
            if str_eq_ascii(es, k, "workers") { shape |= 4; }
            if str_eq_ascii(es, k, "scope") { shape |= 8; }
            if str_eq_ascii(es, k, "storageSite") { shape |= 16; }
            if str_eq_ascii(es, k, "imports") { shape |= 32; }
            if str_eq_ascii(es, k, "reg") { shape |= 64; }
            if str_eq_ascii(es, k, "requests") { shape |= 128; }
            if str_eq_ascii(es, k, "starting") { shape |= 256; }
            if str_eq_ascii(es, k, "documents") { shape |= 512; }
            if str_eq_ascii(es, k, "source") { shape |= 1024; }
            if str_eq_ascii(es, k, "module") { shape |= 2048; }
        }
        if (shape & 7) == 7 { workers += 1; }
        if (shape & 56) == 56 { regs += 1; }
        if (shape & 448) == 448 { versions += 1; }
        if (shape & 3584) == 3584 { shared += 1; }
    }
    var entries: i64 = 0;
    for mt in es.maptabs { entries += mt.size; }
    var alive: i64 = 0;
    for t in es.timers { if t.live { alive += 1; } }
    report93(marker, heap_used(es), n, workers, regs, versions, shared, entries, alive, es.gc_text_size, ok);
}
