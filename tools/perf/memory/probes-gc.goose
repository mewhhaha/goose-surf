// tools/perf/memory: time each run of the collector.
fn mp_count(es: const Es&) -> i64[8] {
    return [gc_weight(es), es.objs.len, es.props.len, es.els.len, es.strs.len, es.units.len, es.nodes.len, es.bytes.len + es.ipix.len];
}
fn mp_begin(es: Es&, kind: i64) {
    let t = time_ns();
    es.mp_on = true;
    es.mp_now = MpGc { kind: kind, why: es.mp_why, at: t, was: mp_count(es) };
    es.mp_why = 0;
    es.mp_lap_at = t;
}
fn mp_lap(es: Es&, phase: i64) {
    if !es.mp_on { return; }
    let t = time_ns();
    es.mp_now.ph[phase] += t - es.mp_lap_at;
    es.mp_lap_at = t;
}
fn mp_end(es: Es&) {
    if !es.mp_on { return; }
    es.mp_on = false;
    es.mp_now.ns = time_ns() - es.mp_now.at;
    es.mp_now.now = mp_count(es);
    es.mp_now.now[1] -= es.gc_holes;
    es.mp_now.now[4] -= es.gc_text_free.len;
    if es.mp_log.len >= 20000 { es.mp_lost += 1; return; }
    let g = es.mp_now;
    es.mp_log.push(g);
}
// The conditions of gc_idle, one bit each.
fn mp_reason(es: const Es&, used: i64, text_limit: i64) -> i64 {
    var w: i64 = 0;
    if es.gc_finish { w += 1; }
    if es.inline_next <= 0 { w += 2; }
    if gc_frames_due(es) { w += 4; }
    if text_pending(es) >= text_limit { w += 8; }
    if !es.gc_host && es.units.len >= es.gc_units_at + 4194304 { w += 16; }
    if es.bytes.len >= es.gc_byte_next { w += 32; }
    if es.ipix.len >= es.gc_pixel_next { w += 64; }
    if es.scripts.len >= es.gc_script_next { w += 128; }
    if es.nodes.len >= es.gc_node_next { w += 256; }
    if used >= es.gc_next { w += 512; }
    return w;
}
