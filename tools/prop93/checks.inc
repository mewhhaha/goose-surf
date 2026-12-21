// Throwaway host only. Validate the actual packed keys and the properties
// each key points at, independently of the application-level assertions.
extern fn unexpected93(code: i64);
extern fn observation93(seq: i64, old: i64, slots: i64, count: i64, verified: i64);
struct Saved93 { entry: PMapSlot, prop: Prop }
fn check93_index(es: const Es&) {
    var occupied: i64 = 0;
    for e in es.pmap_slots {
        if e.prop < 0 { continue; }
        occupied += 1;
        let obj = (e.key >> 32) as! i64;
        if obj >= es.objs.len || e.prop >= es.props.len || !es.objs[obj].indexed ||
            e.key != pkey(obj, es.props[e.prop].key) || pmap_get(es, e.key) != e.prop { unexpected93(1); }
    }
    if occupied != es.pmap_count { unexpected93(2); }
}
fn check93_resize(es: Es&, shrink: bool) {
    let old = es.pmap_slots.len;
    let n = es.pmap_count;
    check93_index(es);
    var saved: Saved93[>..] = [];
    if shrink {
        if n > 4096 || old < 65536 || !es.gc_host { unexpected93(3); }
        for e in es.pmap_slots {
            if e.prop >= 0 { saved.push(Saved93 { entry: e, prop: es.props[e.prop] }); }
        }
        pmap_grow(es, 16384);
        if es.pmap_count != n || saved.len != n || es.pmap_slots.len != 16384 { unexpected93(4); }
        check93_index(es);
        for s in saved {
            let id = pmap_get(es, s.entry.key);
            if id != s.entry.prop { unexpected93(5); }
            let p = es.props[id];
            if p.key != s.prop.key || p.v != s.prop.v || p.flags != s.prop.flags || p.next != s.prop.next {
                unexpected93(6);
            }
        }
    }
    observation93(es.collections + 1, old, es.pmap_slots.len, n, saved.len);
}
