// Built-ins part 3: Map/Set/WeakMap/WeakSet, Promise, Reflect/Proxy, Date, BigInt.
import es_vm;
import es_typed;

// ---------------------------------------------------------------------------
// Hash tables for Map/Set (map_key_hash_pv, map_slot, map_new_tab, map_rehash live in es_core)

fn map_find(es: Es&, tab: i64, key: Val) -> i64 {
    let nb = es.map_buckets.len;
    if nb == 0 { return -1; }
    var pk = val_pack(key);
    if pk == 0x8000000000000000 { pk = 0; }
    let slot = (map_slot(tab, map_key_hash_pv(es, pk)) & ((nb - 1) as u64)) as! i64;
    let is_str = key.k == VK_STR;
    let is_big = key.k == VK_BIG;
    var e: i64 = es.map_buckets[slot];
    while e >= 0 {
        if es.mapents[e].live && es.mapents[e].tab == tab {
            let ek = es.mapents[e].key;
            if ek == pk { return e; }
            if is_str && ek >= PV_TAG && ((ek >> 32) & 0xFFFF) == VK_STR && str_eq(es, pv_r(ek), key.r) { return e; }
            if is_big && ek >= PV_TAG && ((ek >> 32) & 0xFFFF) == VK_BIG && same_value_zero(es, val_unpack(ek), key) { return e; }
        }
        e = es.mapents[e].chain;
    }
    return -1;
}
fn map_put(es: Es&, tab: i64, key: Val, v: Val) {
    var pk = val_pack(key);
    if pk == 0x8000000000000000 { pk = 0; }
    let pv = val_pack(v);
    let h = map_slot(tab, map_key_hash_pv(es, pk));
    let nb = es.map_buckets.len;
    if nb > 0 {
        let slot0 = (h & ((nb - 1) as u64)) as! i64;
        let is_str = key.k == VK_STR;
        let is_big = key.k == VK_BIG;
        var e: i64 = es.map_buckets[slot0];
        while e >= 0 {
            if es.mapents[e].live && es.mapents[e].tab == tab {
                let ek = es.mapents[e].key;
                if ek == pk ||
                    (is_str && ek >= PV_TAG && ((ek >> 32) & 0xFFFF) == VK_STR && str_eq(es, pv_r(ek), key.r)) ||
                    (is_big && ek >= PV_TAG && ((ek >> 32) & 0xFFFF) == VK_BIG && same_value_zero(es, val_unpack(ek), key)) {
                    es.mapents[e].v = pv;
                    return;
                }
            }
            e = es.mapents[e].chain;
        }
        if es.map_live >= nb { map_rehash(es, nb * 2); }
    } else {
        es.map_buckets.resize(64, -1);
    }
    let slot = (h & ((es.map_buckets.len - 1) as u64)) as! i64;
    var id: i64 = 0;
    let chain = es.map_buckets[slot];
    if es.jit_live_mapents >= 0 && es.jit_live_mapents < es.mapents.len {
        id = es.jit_live_mapents;
        es.jit_live_mapents = id + 1;
        es.mapents[id] = MapEnt { key: pk, v: pv, tab: tab as i32, chain: chain };
    } else {
        if es.jit_live_mapents >= 0 { es.jit_live_mapents = -1; }
        id = es.mapents.len;
        es.mapents.push(MapEnt { key: pk, v: pv, tab: tab as i32, chain: chain });
    }
    es.map_buckets[slot] = id as i32;
    es.map_live += 1;
    let last = es.maptabs[tab].last;
    if last >= 0 { es.mapents[last].next = id as i32; }
    if es.maptabs[tab].first < 0 { es.maptabs[tab].first = id as i32; }
    es.maptabs[tab].last = id as i32;
    es.maptabs[tab].size += 1;
}
// Deletion must preserve the insertion-order link for suspended iterators.
// The bucket chain, in contrast, must not keep accumulating dead matches.
fn map_erase(es: Es&, tab: i64, e: i64) {
    let slot = (map_slot(tab, map_key_hash_pv(es, es.mapents[e].key)) & ((es.map_buckets.len - 1) as u64)) as! i64;
    var prev: i64 = es.map_buckets[slot];
    if prev == e { es.map_buckets[slot] = es.mapents[e].chain; }
    else {
        while es.mapents[prev].chain != e { prev = es.mapents[prev].chain; }
        es.mapents[prev].chain = es.mapents[e].chain;
    }
    es.mapents[e].live = false;
    es.mapents[e].key = PV_UNDEF;
    es.mapents[e].v = PV_UNDEF;
    es.maptabs[tab].size -= 1;
    if es.maptabs[tab].size == 0 { es.maptabs[tab].first = -1; }
    else if es.maptabs[tab].first == e {
        // Every walk starts here, so don't leave dead entries in front. A
        // cursor on one of them still finds the way on through its link.
        var first = e;
        while !es.mapents[first].live { first = es.mapents[first].next; }
        es.maptabs[tab].first = first as i32;
    }
    es.map_live -= 1;
}
fn map_remove(es: Es&, tab: i64, key: Val) -> bool {
    let e = map_find(es, tab, key);
    if e < 0 { return false; }
    map_erase(es, tab, e);
    return true;
}
fn map_clear(es: Es&, tab: i64) {
    var e: i64 = es.maptabs[tab].first;
    while e >= 0 {
        if es.mapents[e].live { map_erase(es, tab, e); }
        e = es.mapents[e].next;
    }
}

fn init_collections(es: Es&) {
    let cm = def_ctor(es, "Map", 800, 0, P_MAP);
    def_fn(es, P_MAP, "get", 801, 1);
    def_fn(es, P_MAP, "getOrInsert", 811, 2);
    def_fn(es, P_MAP, "getOrInsertComputed", 812, 2);
    def_fn(es, P_MAP, "set", 802, 2);
    def_fn(es, P_MAP, "has", 803, 1);
    def_fn(es, P_MAP, "delete", 804, 1);
    def_fn(es, P_MAP, "clear", 805, 0);
    def_getter(es, P_MAP, "size", 806);
    def_fn(es, P_MAP, "forEach", 807, 1);
    def_fn(es, P_MAP, "keys", 808, 0);
    def_fn(es, P_MAP, "values", 809, 0);
    let me = def_fn(es, P_MAP, "entries", 810, 0);
    put_prop(es, P_MAP, key_sym(SYM_ITERATOR), v_obj(me), PF_HIDDEN);
    put_prop(es, P_MAP, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "Map")), PF_CONF);
    def_fn(es, cm, "groupBy", 860, 2);
    let sg = make_native(es, 870, "get [Symbol.species]", 0);
    put_accessor(es, cm, key_sym(SYM_SPECIES), sg, -1, PF_CONF);

    let cs = def_ctor(es, "Set", 820, 0, P_SET);
    def_fn(es, P_SET, "add", 821, 1);
    def_fn(es, P_SET, "has", 822, 1);
    def_fn(es, P_SET, "delete", 823, 1);
    def_fn(es, P_SET, "clear", 824, 0);
    def_getter(es, P_SET, "size", 825);
    def_fn(es, P_SET, "forEach", 826, 1);
    let sv = def_fn(es, P_SET, "values", 827, 0);
    put_prop(es, P_SET, atom(es, "keys"), v_obj(sv), PF_HIDDEN);
    put_prop(es, P_SET, key_sym(SYM_ITERATOR), v_obj(sv), PF_HIDDEN);
    def_fn(es, P_SET, "entries", 828, 0);
    put_prop(es, P_SET, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "Set")), PF_CONF);
    def_fn(es, P_SET, "union", 829, 1);
    def_fn(es, P_SET, "intersection", 830, 1);
    def_fn(es, P_SET, "difference", 831, 1);
    def_fn(es, P_SET, "symmetricDifference", 832, 1);
    def_fn(es, P_SET, "isSubsetOf", 833, 1);
    def_fn(es, P_SET, "isSupersetOf", 834, 1);
    def_fn(es, P_SET, "isDisjointFrom", 835, 1);
    let species = make_native(es, 870, "get [Symbol.species]", 0);
    put_accessor(es, cs, key_sym(SYM_SPECIES), species, -1, PF_CONF);

    def_ctor(es, "WeakMap", 840, 0, P_WEAKMAP);
    def_fn(es, P_WEAKMAP, "get", 841, 1);
    def_fn(es, P_WEAKMAP, "getOrInsert", 845, 2);
    def_fn(es, P_WEAKMAP, "getOrInsertComputed", 846, 2);
    def_fn(es, P_WEAKMAP, "set", 842, 2);
    def_fn(es, P_WEAKMAP, "has", 843, 1);
    def_fn(es, P_WEAKMAP, "delete", 844, 1);
    put_prop(es, P_WEAKMAP, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "WeakMap")), PF_CONF);
    def_ctor(es, "WeakSet", 850, 0, P_WEAKSET);
    def_fn(es, P_WEAKSET, "add", 851, 1);
    def_fn(es, P_WEAKSET, "has", 852, 1);
    def_fn(es, P_WEAKSET, "delete", 853, 1);
    put_prop(es, P_WEAKSET, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "WeakSet")), PF_CONF);

    let pwr = obj_new(es, js_intrinsic(es, P_OBJECT), OC_PLAIN);
    P_WEAKREF = pwr;
    def_ctor(es, "WeakRef", 861, 1, pwr);
    def_fn(es, pwr, "deref", 862, 0);
    put_prop(es, pwr, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "WeakRef")), PF_CONF);
    let pfr = obj_new(es, js_intrinsic(es, P_OBJECT), OC_PLAIN);
    P_FINALIZATION = pfr;
    def_ctor(es, "FinalizationRegistry", 863, 1, pfr);
    def_fn(es, pfr, "register", 864, 2);
    def_fn(es, pfr, "unregister", 865, 1);
    put_prop(es, pfr, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "FinalizationRegistry")), PF_CONF);
}

recursive fn this_coll(es: Es&, this: Val, cls: i64, name: const u8[:]) -> i64, bool {
    if this.k == VK_OBJ && es.objs[this.r].cls == cls { return es.objs[this.r].a, true; }
    var b: u8[>..] = [];
    b.append("Method ");
    b.append(name);
    b.append(" called on incompatible receiver");
    throw_type(es, b[..]);
    return -1, false;
}

fn weak_target(es: const Es&, x: Val) -> bool {
    return x.k == VK_OBJ || x.k == VK_SYM && !es.syms[x.r].registered;
}
// Only holdings are strong. A cleared target is represented by undefined,
// which cannot be registered. Callers never observe the order of cells.
fn registry_remove(es: Es&, id: i64, pos: i64) {
    let o = es.objs[id];
    let last = (o.el_len as i64) - 3;
    if pos != last {
        for j in 3 { es.els[o.el_start + pos + j] = es.els[o.el_start + last + j]; }
    }
    es.objs[id].el_len = last as u32;
}
fn registry_schedule(es: Es&, id: i64) {
    let o = es.objs[id];
    if o.b == 1 || o.owner_realm < 0 || o.owner_realm >= es.realms.len || es.realms[o.owner_realm].gone { return; }
    es.objs[id].b = 1;
    es.page_tasks.push(PageTask { callback: id as i32, realm: o.owner_realm });
}
// Remove each cell before the callback. A callback can register, unregister,
// throw or allocate enough to move the element arena.
recursive fn registry_cleanup(es: Es&, id: i64) -> bool {
    es.objs[id].b = 0;
    var limit: i64 = es.objs[id].el_len;
    while limit > 0 {
        let o = es.objs[id];
        limit = min(limit, o.el_len as i64);
        if limit == 0 { break; }
        limit -= 3;
        if es.els[o.el_start + limit] != PV_UNDEF { continue; }
        let held = val_unpack(es.els[o.el_start + limit + 1]);
        registry_remove(es, id, limit);
        let result, ok = call1(es, val_unpack(o.pv), v_undef(), held);
        if !ok {
            if limit > 0 { registry_schedule(es, id); }
            return false;
        }
    }
    return true;
}
// IteratorClose on an abrupt completion keeps the original exception,
// including when the iterator's return getter itself throws.
recursive fn close_collection_iterator(es: Es&, it: Val) -> Val, bool {
    let error = es.exc;
    iter_close(es, it);
    es.exc = error;
    return v_undef(), false;
}
// Set operations observe the argument's size, has and keys in order, even
// if comparison by size alone determines the result. The receiver and the
// result always use their internal data, ignoring user overrides of add,
// has, the constructor, and the iterator.
recursive fn set_method(es: Es&, id: i64, this: Val, other: Val) -> Val, bool {
    let own, valid = this_coll(es, this, OC_SET, "Set method");
    if !valid { return v_undef(), false; }
    if other.k != VK_OBJ { return v_undef(), throw_type(es, "Expected a set-like object"); }
    let count, got = get(es, other, atom(es, "size"));
    if !got { return v_undef(), false; }
    let number, numeric = to_number(es, count);
    if !numeric { return v_undef(), false; }
    if number != number { return v_undef(), throw_type(es, "Invalid set size"); }
    let size = to_integer_f(number);
    if size < 0.0 { return v_undef(), throw_range(es, "Negative set size"); }
    let has, ok = get(es, other, atom(es, "has"));
    if !ok { return v_undef(), false; }
    if !is_callable(es, has) { return v_undef(), throw_type(es, "has is not callable"); }
    let keys, got_keys = get(es, other, atom(es, "keys"));
    if !got_keys { return v_undef(), false; }
    if !is_callable(es, keys) { return v_undef(), throw_type(es, "keys is not callable"); }
    let n = es.maptabs[own].size as f64;
    let union = id == 829;
    let intersection = id == 830;
    let difference = id == 831;
    let symmetric = id == 832;
    let subset = id == 833;
    let superset = id == 834;
    let disjoint = id == 835;
    if subset && n > size || superset && n < size { return v_bool(false), true; }
    var out: i64 = -1;
    var table: i64 = -1;
    if id <= 832 {
        out = obj_new(es, js_intrinsic(es, P_SET), OC_SET);
        table = map_new_tab(es);
        es.objs[out].a = table;
        if !intersection {
            var e = es.maptabs[own].first;
            while e >= 0 {
                let item = es.mapents[e];
                if item.live {
                    let k = val_unpack(item.key);
                    map_put(es, table, k, k);
                }
                e = item.next;
            }
        }
    }
    if subset || (intersection || difference || disjoint) && n <= size {
        // Difference visits a snapshot. The other operations visit the
        // live receiver and must observe keys appended by other.has().
        let source = if difference { table } else { own };
        var e = es.maptabs[source].first;
        while e >= 0 {
            let item = es.mapents[e];
            if item.live {
                let k = val_unpack(item.key);
                let found, called = call1(es, has, other, k);
                if !called { return v_undef(), false; }
                if truthy(es, found) {
                    if disjoint { return v_bool(false), true; }
                    if intersection { map_put(es, table, k, k); }
                    if difference { map_erase(es, table, e); }
                } else if subset { return v_bool(false), true; }
            }
            e = es.mapents[e].next;
        }
    } else {
        let it, next, started = iterator_from_method(es, other, keys);
        if !started { return v_undef(), false; }
        loop {
            let k, done, stepped = iter_step(es, it, next);
            if !stepped { return v_undef(), false; }
            if done { break; }
            if union { map_put(es, table, k, k); continue; }
            if difference { map_remove(es, table, k); continue; }
            let present = map_find(es, own, k) >= 0;
            if superset && !present || disjoint && present {
                let stop, got_stop = get(es, it, A_RETURN);
                if !got_stop { return v_undef(), false; }
                if !is_nullish(stop) {
                    let r, stopped = call0(es, stop, it);
                    if !stopped { return v_undef(), false; }
                    if r.k != VK_OBJ { return v_undef(), throw_type(es, "Iterator return result is not an object"); }
                }
                return v_bool(false), true;
            }
            if intersection && present { map_put(es, table, k, k); }
            if symmetric {
                if present { map_remove(es, table, k); }
                else { map_put(es, table, k, k); }
            }
        }
    }
    if out >= 0 { return v_obj(out), true; }
    return v_bool(true), true;
}
recursive fn native_collection(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    if id == 800 || id == 820 || id == 840 || id == 850 {
        if !construct {
            throw_type(es, "Constructor requires 'new'");
            return v_undef(), false;
        }
        var cls = OC_MAP;
        var proto = P_MAP;
        if id == 820 { cls = OC_SET; proto = P_SET; }
        if id == 840 { cls = OC_WEAKMAP; proto = P_WEAKMAP; }
        if id == 850 { cls = OC_WEAKSET; proto = P_WEAKSET; }
        let o, ok = ordinary_create_from(es, nt, proto, cls);
        if !ok { return v_undef(), false; }
        es.objs[o].a = map_new_tab(es);
        if is_nullish(a0) { return v_obj(o), true; }
        let tab = es.objs[o].a;
        // fast paths when adder is pristine
        var adder_name = A_SET;
        if id == 820 || id == 850 { adder_name = atom(es, "add"); }
        let adder, ok0 = get(es, v_obj(o), adder_name);
        if !ok0 { return v_undef(), false; }
        if !is_callable(es, adder) { return v_undef(), throw_type(es, "Collection adder is not callable"); }
        let adder_id = if id == 800 || id == 840 { id + 2 } else { id + 1 };
        let pristine = es.objs[adder.r].cls == OC_NATIVE && es.objs[adder.r].a == adder_id;
        if id == 820 && pristine && a0.k == VK_OBJ && es.objs[a0.r].cls == OC_ARRAY &&
            es.objs[a0.r].el_len <= es.objs[a0.r].el_cap && array_iter_pristine(es, a0.r) {
            let slen = es.objs[a0.r].el_len as i64;
            let sstart = es.objs[a0.r].el_start as i64;
            for i in slen {
                let eu = es.els[sstart + i];
                let ev = if eu == PV_HOLE { v_undef() } else { val_unpack(eu) };
                map_put(es, tab, ev, ev);
            }
            return v_obj(o), true;
        }
        let it, nx, ok2 = get_iterator(es, a0);
        if !ok2 { return v_undef(), false; }
        var pace = call_pace(es);
        loop {
            between_calls(es, pace);
            let e, done, ok3 = iter_step(es, it, nx);
            if !ok3 { return v_undef(), false; }
            if done { break; }
            if id == 820 || id == 850 {
                if pristine {
                    if id == 850 && !weak_target(es, e) { iter_close(es, it); throw_type(es, "Invalid value used in weak set"); return v_undef(), false; }
                    map_put(es, tab, e, e);
                } else {
                    let r, ok4 = call1(es, adder, v_obj(o), e);
                    if !ok4 { return close_collection_iterator(es, it); }
                }
            } else {
                if e.k != VK_OBJ { iter_close(es, it); throw_type(es, "Iterator value is not an entry object"); return v_undef(), false; }
                let k, ok5 = get_index(es, e, 0.0);
                if !ok5 { return close_collection_iterator(es, it); }
                let v, ok6 = get_index(es, e, 1.0);
                if !ok6 { return close_collection_iterator(es, it); }
                if pristine {
                    if id == 840 && !weak_target(es, k) { iter_close(es, it); throw_type(es, "Invalid value used as weak map key"); return v_undef(), false; }
                    map_put(es, tab, k, v);
                } else {
                    let r, ok7 = call2(es, adder, v_obj(o), k, v);
                    if !ok7 { return close_collection_iterator(es, it); }
                }
            }
        }
        return v_obj(o), true;
    }
    match id {
        801 => { let t, ok = this_coll(es, this, OC_MAP, "Map.prototype.get"); if !ok { return v_undef(), false; } let e = map_find(es, t, a0); if e < 0 { return v_undef(), true; } return val_unpack(es.mapents[e].v), true; },
        802 => { let t, ok = this_coll(es, this, OC_MAP, "Map.prototype.set"); if !ok { return v_undef(), false; } map_put(es, t, a0, a1); return this, true; },
        803 => { let t, ok = this_coll(es, this, OC_MAP, "Map.prototype.has"); if !ok { return v_undef(), false; } return v_bool(map_find(es, t, a0) >= 0), true; },
        804 => { let t, ok = this_coll(es, this, OC_MAP, "Map.prototype.delete"); if !ok { return v_undef(), false; } return v_bool(map_remove(es, t, a0)), true; },
        805 => { let t, ok = this_coll(es, this, OC_MAP, "Map.prototype.clear"); if !ok { return v_undef(), false; } map_clear(es, t); return v_undef(), true; },
        806 => { let t, ok = this_coll(es, this, OC_MAP, "get Map.prototype.size"); if !ok { return v_undef(), false; } return v_int(es.maptabs[t].size), true; },
        821 => { let t, ok = this_coll(es, this, OC_SET, "Set.prototype.add"); if !ok { return v_undef(), false; } map_put(es, t, a0, a0); return this, true; },
        822 => { let t, ok = this_coll(es, this, OC_SET, "Set.prototype.has"); if !ok { return v_undef(), false; } return v_bool(map_find(es, t, a0) >= 0), true; },
        823 => { let t, ok = this_coll(es, this, OC_SET, "Set.prototype.delete"); if !ok { return v_undef(), false; } return v_bool(map_remove(es, t, a0)), true; },
        824 => { let t, ok = this_coll(es, this, OC_SET, "Set.prototype.clear"); if !ok { return v_undef(), false; } map_clear(es, t); return v_undef(), true; },
        825 => { let t, ok = this_coll(es, this, OC_SET, "get Set.prototype.size"); if !ok { return v_undef(), false; } return v_int(es.maptabs[t].size), true; },
        811, 812, 845, 846 => {
            let weak = id >= 845;
            let cls = if weak { OC_WEAKMAP } else { OC_MAP };
            let t, ok = this_coll(es, this, cls, "getOrInsert");
            if !ok { return v_undef(), false; }
            let computed = id == 812 || id == 846;
            if computed && !is_callable(es, a1) { return v_undef(), throw_type(es, "Callback is not a function"); }
            if weak && !weak_target(es, a0) { return v_undef(), throw_type(es, "Invalid value used as weak map key"); }
            let e = map_find(es, t, a0);
            if e >= 0 { return val_unpack(es.mapents[e].v), true; }
            var key = a0;
            if key.k == VK_NUM && key.n == 0.0 { key = v_num(0.0); }
            var result = a1;
            if computed {
                let v, called = call1(es, a1, v_undef(), key);
                if !called { return v_undef(), false; }
                result = v;
            }
            // The callback can insert or delete this key before returning.
            map_put(es, t, key, result);
            return result, true;
        },
        829, 830, 831, 832, 833, 834, 835 => { return set_method(es, id, this, a0); },
        807, 826 => {
            var cls = OC_MAP;
            if id == 826 { cls = OC_SET; }
            let t, ok = this_coll(es, this, cls, "forEach");
            if !ok { return v_undef(), false; }
            if !is_callable(es, a0) { throw_type(es, "forEach callback is not a function"); return v_undef(), false; }
            let cb_plain_fn = a0.k == VK_OBJ && es.objs[a0.r].cls == OC_FUNC &&
                (es.tmpls[es.objs[a0.r].a].flags & (TF_GEN | TF_ASYNC | TF_CTOR)) == 0;
            var pace = call_pace(es);
            var e: i64 = es.maptabs[t].first;
            while e >= 0 {
                if es.mapents[e].live {
                    let ent = es.mapents[e];
                    var ok2 = true;
                    if cb_plain_fn {
                        let base = es.sp;
                        if base + 5 > es.stack.len { es.stack.resize(base + 16, Val {}); }
                        es.stack[base] = a0;
                        es.stack[base + 1] = a1;
                        es.stack[base + 2] = val_unpack(if id == 826 { ent.key } else { ent.v });
                        es.stack[base + 3] = val_unpack(ent.key);
                        es.stack[base + 4] = this;
                        es.sp = base + 5;
                        let _, okc = call_plain_func(es, a0.r, base + 2, 3);
                        ok2 = okc;
                    } else {
                        let _, okc = call3(es, a0, a1, val_unpack(if id == 826 { ent.key } else { ent.v }), val_unpack(ent.key), this);
                        ok2 = okc;
                    }
                    if !ok2 { return v_undef(), false; }
                    // An entry added since then could move away from `e`.
                    if pace.limit == 0 || e < pace.before.mapents { between_calls(es, pace); }
                }
                e = es.mapents[e].next;
            }
            return v_undef(), true;
        },
        808, 809, 810, 827, 828 => {
            var cls = OC_MAP;
            var proto = P_MAP_ITER;
            if id >= 827 { cls = OC_SET; proto = P_SET_ITER; }
            let t, ok = this_coll(es, this, cls, "iterator");
            if !ok { return v_undef(), false; }
            let it = obj_new(es, js_intrinsic(es, proto), OC_ITER);
            var kind = ITK_MAP_ENTRIES;
            if id == 808 { kind = ITK_MAP_KEYS; }
            if id == 809 { kind = ITK_MAP_VALUES; }
            if id == 827 { kind = ITK_SET_VALUES; }
            if id == 828 { kind = ITK_SET_ENTRIES; }
            es.objs[it].a = kind;
            es.objs[it].b = t;
            es.objs[it].c = -2;
            return v_obj(it), true;
        },
        841 => { let t, ok = this_coll(es, this, OC_WEAKMAP, "WeakMap.prototype.get"); if !ok { return v_undef(), false; } let e = map_find(es, t, a0); if e < 0 { return v_undef(), true; } return val_unpack(es.mapents[e].v), true; },
        842 => {
            let t, ok = this_coll(es, this, OC_WEAKMAP, "WeakMap.prototype.set");
            if !ok { return v_undef(), false; }
            if !weak_target(es, a0) { throw_type(es, "Invalid value used as weak map key"); return v_undef(), false; }
            map_put(es, t, a0, a1);
            return this, true;
        },
        843 => { let t, ok = this_coll(es, this, OC_WEAKMAP, "WeakMap.prototype.has"); if !ok { return v_undef(), false; } return v_bool(map_find(es, t, a0) >= 0), true; },
        844 => { let t, ok = this_coll(es, this, OC_WEAKMAP, "WeakMap.prototype.delete"); if !ok { return v_undef(), false; } return v_bool(map_remove(es, t, a0)), true; },
        851 => {
            let t, ok = this_coll(es, this, OC_WEAKSET, "WeakSet.prototype.add");
            if !ok { return v_undef(), false; }
            if !weak_target(es, a0) { throw_type(es, "Invalid value used in weak set"); return v_undef(), false; }
            map_put(es, t, a0, a0);
            return this, true;
        },
        852 => { let t, ok = this_coll(es, this, OC_WEAKSET, "WeakSet.prototype.has"); if !ok { return v_undef(), false; } return v_bool(map_find(es, t, a0) >= 0), true; },
        853 => { let t, ok = this_coll(es, this, OC_WEAKSET, "WeakSet.prototype.delete"); if !ok { return v_undef(), false; } return v_bool(map_remove(es, t, a0)), true; },
        860 => {
            if !is_callable(es, a1) { return v_undef(), throw_type(es, "Callback is not a function"); }
            let m = obj_new(es, js_intrinsic(es, P_MAP), OC_MAP);
            let t = map_new_tab(es);
            es.objs[m].a = t;
            let it, nx, ok = get_iterator(es, a0);
            if !ok { return v_undef(), false; }
            var i: i64 = 0;
            var pace = call_pace(es);
            loop {
                let e, done, ok2 = iter_step(es, it, nx);
                if !ok2 { return v_undef(), false; }
                if done { break; }
                let k, ok3 = call2(es, a1, v_undef(), e, v_int(i));
                if !ok3 { return close_collection_iterator(es, it); }
                var ent = map_find(es, t, k);
                if ent < 0 { map_put(es, t, k, v_obj(array_new(es))); ent = map_find(es, t, k); }
                el_push(es, pv_r(es.mapents[ent].v), e);
                i += 1;
                between_calls(es, pace);
            }
            return v_obj(m), true;
        },
        861 => {
            if !construct { return v_undef(), throw_type(es, "Constructor WeakRef requires 'new'"); }
            if !weak_target(es, a0) { return v_undef(), throw_type(es, "Invalid WeakRef target"); }
            let o, ok = ordinary_create_from(es, nt, P_WEAKREF, OC_WEAKREF);
            if !ok { return v_undef(), false; }
            es.objs[o].pv = val_pack(a0);
            return v_obj(o), true;
        },
        862 => {
            if this.k != VK_OBJ || es.objs[this.r].cls != OC_WEAKREF { return v_undef(), throw_type(es, "Invalid WeakRef receiver"); }
            return val_unpack(es.objs[this.r].pv), true;
        },
        863 => {
            if !construct { return v_undef(), throw_type(es, "Constructor FinalizationRegistry requires 'new'"); }
            if !is_callable(es, a0) { return v_undef(), throw_type(es, "Cleanup callback is not a function"); }
            let o, ok = ordinary_create_from(es, nt, P_FINALIZATION, OC_FINALIZATION);
            if !ok { return v_undef(), false; }
            es.objs[o].owner_realm = builtin_world(es) as i32;
            es.objs[o].pv = val_pack(a0);
            return v_obj(o), true;
        },
        864, 865 => {
            if this.k != VK_OBJ || es.objs[this.r].cls != OC_FINALIZATION { return v_undef(), throw_type(es, "Invalid registry receiver"); }
            if !weak_target(es, a0) { return v_undef(), throw_type(es, "Invalid registry target or token"); }
            let idr = this.r;
            if id == 864 {
                let token = arg(es, ab, argc, 2);
                if same_value(es, a0, a1) { return v_undef(), throw_type(es, "Registry target and holdings must differ"); }
                if token.k != VK_UNDEF && !weak_target(es, token) { return v_undef(), throw_type(es, "Invalid unregister token"); }
                el_push(es, idr, a0);
                el_push(es, idr, a1);
                el_push(es, idr, token);
                return v_undef(), true;
            }
            let o = es.objs[idr];
            let key = val_pack(a0);
            var pos: i64 = o.el_len;
            while pos > 0 {
                pos -= 3;
                if es.els[o.el_start + pos + 2] == key { registry_remove(es, idr, pos); }
            }
            return v_bool(o.el_len != es.objs[idr].el_len), true;
        },
        _ => { return v_undef(), true; },
    }
}

// ---------------------------------------------------------------------------
// Promise

fn init_promise(es: Es&) {
    let c = def_ctor(es, "Promise", 900, 1, P_PROMISE);
    C_PROMISE = c;
    def_fn(es, P_PROMISE, "then", 901, 2);
    def_fn(es, P_PROMISE, "catch", 902, 1);
    def_fn(es, P_PROMISE, "finally", 903, 1);
    put_prop(es, P_PROMISE, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "Promise")), PF_CONF);
    def_fn(es, c, "resolve", 904, 1);
    def_fn(es, c, "reject", 905, 1);
    def_fn(es, c, "all", 906, 1);
    def_fn(es, c, "allSettled", 907, 1);
    def_fn(es, c, "race", 908, 1);
    def_fn(es, c, "any", 909, 1);
    def_fn(es, c, "withResolvers", 910, 0);
    def_fn(es, c, "try", 911, 1);
    let sg = make_native(es, 870, "get [Symbol.species]", 0);
    put_accessor(es, c, key_sym(SYM_SPECIES), sg, -1, PF_CONF);
}

// A promise of another window's constructor is that window's, which hears of it
// if nothing handles its rejection.
fn promise_made_by(es: Es&, p: i64, maker: Val) {
    if maker.k != VK_OBJ || !child_builtin(es.objs[maker.r]) && es.fp > 0 && world_realm(es.frames[es.fp - 1].world) == 0 { return; }
    let r = callable_realm(es, maker);
    if r >= 0 && !es.realms[r].gone { es.promises[es.objs[p].a].realm = r as! i32; }
}

fn make_promise_fn(es: Es&, id: i64, length: i64) -> i64 {
    let o = make_native_anon(es, id, length);
    if es.realms.len >= 2 { es.objs[o].pv = pv_tag(1, world_make(builtin_world(es), 0) as i32); }
    return o;
}

recursive fn promise_resolving_functions(es: Es&, p: i64) -> i64, i64 {
    let res, rej = resolving_functions(es, p);
    if es.realms.len >= 2 {
        let w = pv_tag(1, world_make(builtin_world(es), 0) as i32);
        es.objs[res].pv = w;
        es.objs[rej].pv = w;
    }
    return res, rej;
}

// Fast cached check that Promise.prototype.{constructor,then} and Promise.{[Symbol.species],resolve}
// are pristine in the active builtin realm. Any mutation to either object bumps es.proto_ver.
fn promise_stock(es: Es&) -> bool {
    let r = builtin_world(es);
    if !es.kept_any && r < es.realms.len && es.realms[r].promise_stock_ver == es.proto_ver { return true; }
    let p_prom = intrinsic_in(es, r, P_PROMISE);
    let c_prom = intrinsic_in(es, r, C_PROMISE);
    let cp = own_prop(es, p_prom, A_CONSTRUCTOR);
    if cp < 0 || (es.props[cp].flags & PF_ACCESSOR) != 0 || es.props[cp].v != val_pack(v_obj(c_prom)) { return false; }
    let tp = own_prop(es, p_prom, A_THEN);
    if tp < 0 || (es.props[tp].flags & PF_ACCESSOR) != 0 || pv_k(es.props[tp].v) != VK_OBJ { return false; }
    let tfn = pv_r(es.props[tp].v);
    if es.objs[tfn].cls != OC_NATIVE || es.objs[tfn].a != 901 { return false; }
    let sp = own_prop(es, c_prom, key_sym(SYM_SPECIES));
    if sp < 0 || (es.props[sp].flags & PF_ACCESSOR) == 0 { return false; }
    let sg = es.accessors[prop_access(es.props[sp])].getter;
    if sg < 0 || es.objs[sg].cls != OC_NATIVE || es.objs[sg].a != 870 { return false; }
    let rp = own_prop(es, c_prom, A_RESOLVE_KEY);
    if rp < 0 || (es.props[rp].flags & PF_ACCESSOR) != 0 || pv_k(es.props[rp].v) != VK_OBJ { return false; }
    let rfn = pv_r(es.props[rp].v);
    if es.objs[rfn].cls != OC_NATIVE || es.objs[rfn].a != 904 { return false; }
    if !es.kept_any && r < es.realms.len {
        mark_proto(es, p_prom);
        mark_proto(es, c_prom);
        es.realms[r].promise_stock_ver = es.proto_ver;
    }
    return true;
}

// Fast check whether a Promise instance's SpeciesConstructor is the stock %Promise%.
fn intrinsic_promise_species(es: Es&, obj: i64) -> bool {
    if es.objs[obj].count != 0 || es.objs[obj].seed_idx >= 0 { return false; }
    let p_prom = js_intrinsic(es, P_PROMISE);
    if es.objs[obj].proto != p_prom { return false; }
    return promise_stock(es);
}

// SpeciesConstructor(O, %Promise%)
recursive fn promise_species_ctor(es: Es&, obj: i64) -> Val, bool {
    if es.objs[obj].cls == OC_PROMISE && intrinsic_promise_species(es, obj) {
        return v_obj(js_intrinsic(es, C_PROMISE)), true;
    }
    let c, ok = get(es, v_obj(obj), A_CONSTRUCTOR);
    if !ok { return v_undef(), false; }
    if c.k == VK_UNDEF { return v_obj(js_intrinsic(es, C_PROMISE)), true; }
    if c.k != VK_OBJ { return v_undef(), throw_type(es, "Promise constructor property is not an object"); }
    let s, ok2 = get(es, c, key_sym(SYM_SPECIES));
    if !ok2 { return v_undef(), false; }
    if s.k == VK_UNDEF || s.k == VK_NULL { return v_obj(js_intrinsic(es, C_PROMISE)), true; }
    if is_ctor(es, s) { return s, true; }
    return v_undef(), throw_type(es, "Promise species is not a constructor");
}

// NewPromiseCapability(C). Returns (promise, resolve, reject, fast_native_p_or_-1, ok).
recursive fn new_promise_capability(es: Es&, cv: Val) -> Val, Val, Val, i64, bool {
    if cv.k == VK_OBJ && cv.r == js_intrinsic(es, C_PROMISE) {
        let p = promise_new(es);
        promise_made_by(es, p, cv);
        let res, rej = promise_resolving_functions(es, p);
        return v_obj(p), v_obj(res), v_obj(rej), p, true;
    }
    if !is_ctor(es, cv) {
        return v_undef(), v_undef(), v_undef(), -1, throw_type(es, "Promise constructor is not a constructor");
    }
    let cap = obj_new(es, -1, OC_ARRAY);
    el_push(es, cap, v_undef());
    el_push(es, cap, v_undef());
    el_push(es, cap, v_undef());
    let exec = make_promise_fn(es, 923, 2);
    es.objs[exec].d = 4;
    el_push(es, exec, v_obj(cap));
    let base = es.sp;
    push(es, cv);
    push(es, v_undef());
    push(es, v_obj(exec));
    let pv, ok = construct_at(es, base + 2, 1, cv);
    if !ok { return v_undef(), v_undef(), v_undef(), -1, false; }
    let res = el_get(es, cap, 1);
    let rej = el_get(es, cap, 2);
    if !is_callable(es, res) || !is_callable(es, rej) {
        return v_undef(), v_undef(), v_undef(), -1, throw_type(es, "Promise resolve or reject function is not callable");
    }
    return pv, res, rej, -1, true;
}

// PromiseResolve(C, x). Caller must verify C is an Object.
recursive fn promise_resolve_spec(es: Es&, cv: Val, v: Val) -> Val, bool {
    let c_prom = js_intrinsic(es, C_PROMISE);
    let is_stock_c = cv.k == VK_OBJ && cv.r == c_prom;
    if v.k == VK_OBJ && es.objs[v.r].cls == OC_PROMISE {
        if is_stock_c && es.objs[v.r].count == 0 && es.objs[v.r].seed_idx < 0 &&
           es.objs[v.r].proto == js_intrinsic(es, P_PROMISE) && promise_stock(es) {
            return v, true;
        }
        let ctor, ok = get(es, v, A_CONSTRUCTOR);
        if !ok { return v_undef(), false; }
        if same_value(es, ctor, cv) { return v, true; }
    }
    if is_stock_c {
        let p = promise_new(es);
        promise_made_by(es, p, cv);
        promise_resolve_val(es, p, v);
        return v_obj(p), true;
    }
    let pv, res, _, _, ok2 = new_promise_capability(es, cv);
    if !ok2 { return v_undef(), false; }
    let _, ok3 = call1(es, res, v_undef(), v);
    if !ok3 { return v_undef(), false; }
    return pv, true;
}

// GetPromiseResolve(promiseConstructor)
recursive fn get_promise_resolve(es: Es&, cv: Val) -> Val, bool {
    let pr, ok = get(es, cv, A_RESOLVE_KEY);
    if !ok { return v_undef(), false; }
    if !is_callable(es, pr) { return v_undef(), throw_type(es, "Promise resolve is not a function"); }
    return pr, true;
}

// IfAbruptRejectPromise(value, capability)
recursive fn promise_abrupt_reject(es: Es&, pv: Val, rej: Val, fast_p: i64) -> Val, bool {
    let e = es.exc;
    if fast_p >= 0 {
        promise_reject(es, fast_p, e);
        return pv, true;
    }
    let _, ok = call1(es, rej, v_undef(), e);
    if !ok { return v_undef(), false; }
    return pv, true;
}

// IteratorClose for abrupt completion inside Promise combinators: preserves original es.exc.
recursive fn promise_iter_close_abrupt(es: Es&, it: Val) {
    let saved = es.exc;
    if it.k == VK_OBJ && !iter_no_return(es, it.r) {
        let m, ok = get(es, it, A_RETURN);
        if ok && m.k != VK_UNDEF && m.k != VK_NULL && is_callable(es, m) {
            call0(es, m, it);
        }
    }
    es.exc = saved;
}

// then() on any thenable promise-ish value.
recursive fn invoke_then(es: Es&, p: Val, onf: Val, onr: Val) -> bool {
    if p.k == VK_OBJ && es.objs[p.r].cls == OC_PROMISE {
        if es.objs[p.r].count == 0 && es.objs[p.r].seed_idx < 0 &&
           es.objs[p.r].proto == js_intrinsic(es, P_PROMISE) && promise_stock(es) {
            let d = promise_new(es);
            es.promises[es.objs[d].a].handled = true;
            promise_then(es, p.r, onf, onr, d);
            return true;
        }
        let t, ok = get(es, p, A_THEN);
        if !ok { return false; }
        if t.k == VK_OBJ && es.objs[t.r].cls == OC_NATIVE && es.objs[t.r].a == 901 &&
           intrinsic_promise_species(es, p.r) {
            let d = promise_new(es);
            es.promises[es.objs[d].a].handled = true;
            promise_then(es, p.r, onf, onr, d);
            return true;
        }
        let _, ok2 = call2(es, t, p, onf, onr);
        return ok2;
    }
    let t, ok = get(es, p, A_THEN);
    if !ok { return false; }
    let _, ok2 = call2(es, t, p, onf, onr);
    return ok2;
}

fn make_aggregate_all_rejected(es: Es&, realm: i64, values: i64) -> Val {
    let err = make_realm_error(es, realm, P_AGGREGATE_ERROR, "All promises were rejected");
    let arr = array_new(es);
    let n = es.objs[values].el_len as i64;
    for i in n { el_push(es, arr, el_get(es, values, i)); }
    put_prop(es, err.r, A_ERRORS, v_obj(arr), PF_HIDDEN);
    return err;
}

recursive fn native_promise_then_slow(es: Es&, this: Val, onf_in: Val, onr_in: Val) -> Val, bool {
    var onf = onf_in;
    var onr = onr_in;
    let cv, okc = promise_species_ctor(es, this.r);
    if !okc { return v_undef(), false; }
    if cv.k == VK_OBJ && cv.r == js_intrinsic(es, C_PROMISE) {
        if !is_callable(es, onf) { onf = v_undef(); }
        if !is_callable(es, onr) { onr = v_undef(); }
        let d = promise_new(es);
        promise_then(es, this.r, onf, onr, d);
        return v_obj(d), true;
    }
    let pv, res, rej, _, okcap = new_promise_capability(es, cv);
    if !okcap { return v_undef(), false; }
    let cap = obj_new(es, -1, OC_PLAIN);
    add_prop(es, cap, A_RESOLVE_KEY, res, PF_DEFAULT);
    add_prop(es, cap, A_REJECT_KEY, rej, PF_DEFAULT);
    if !is_callable(es, onf) {
        let idf = make_promise_fn(es, 923, 1);
        es.objs[idf].d = 2;
        onf = v_obj(idf);
    }
    if !is_callable(es, onr) {
        let thf = make_promise_fn(es, 923, 1);
        es.objs[thf].d = 3;
        onr = v_obj(thf);
    }
    promise_then(es, this.r, onf, onr, cap);
    return pv, true;
}

recursive fn native_promise(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    if id == 901 {
        if this.k != VK_OBJ || es.objs[this.r].cls != OC_PROMISE {
            throw_type(es, "Method Promise.prototype.then called on incompatible receiver");
            return v_undef(), false;
        }
        if es.objs[this.r].count == 0 && es.objs[this.r].seed_idx < 0 &&
           es.realms.len == 1 && es.objs[this.r].proto == P_PROMISE &&
           !es.kept_any && es.realms[0].promise_stock_ver == es.proto_ver {
            var onf = a0;
            var onr = a1;
            if !is_callable(es, onf) { onf = v_undef(); }
            if !is_callable(es, onr) { onr = v_undef(); }
            let d = promise_new(es);
            promise_then(es, this.r, onf, onr, d);
            return v_obj(d), true;
        }
        return native_promise_then_slow(es, this, a0, a1);
    }
    if id == 920 || id == 921 {
        let rec = es.objs[f].d;
        if es.objs[rec].c != 0 { return v_undef(), true; }
        es.objs[rec].c = 1;
        let p = es.objs[f].b;
        if id == 920 { promise_resolve_val(es, p, a0); }
        else { promise_reject(es, p, a0); debug_pause_rejection(es, p, a0); }
        return v_undef(), true;
    }
    if id == 900 {
        if !construct { throw_type(es, "Promise constructor cannot be invoked without 'new'"); return v_undef(), false; }
        if !is_callable(es, a0) { throw_type(es, "Promise resolver is not a function"); return v_undef(), false; }
        let p = promise_new(es);
        promise_made_by(es, p, v_obj(f));
        if nt.k == VK_OBJ && nt.r != f {
            let proto, ok = constructor_proto(es, nt, P_PROMISE);
            if !ok { return v_undef(), false; }
            es.objs[p].proto = proto as i32;
        }
        let res, rej = if es.realms.len < 2 { resolving_functions(es, p) } else { promise_resolving_functions(es, p) };
        var ok = false;
        if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_FUNC &&
           (es.tmpls[es.objs[a0.r].a].flags & (TF_GEN | TF_ASYNC | TF_CTOR)) == 0 {
            let base = es.sp;
            if base + 4 > es.stack.len { es.stack.resize(base + 16, Val {}); }
            es.stack[base] = a0;
            es.stack[base + 1] = v_undef();
            es.stack[base + 2] = v_obj(res);
            es.stack[base + 3] = v_obj(rej);
            es.sp = base + 4;
            let _, okc = call_plain_func(es, a0.r, base + 2, 2);
            ok = okc;
        } else {
            let _, okc = call2(es, a0, v_undef(), v_obj(res), v_obj(rej));
            ok = okc;
        }
        if !ok {
            let e = es.exc;
            if es.objs[res].c == 0 { es.objs[res].c = 1; promise_reject(es, p, e); }
        }
        return v_obj(p), true;
    }
    if id == 904 {
        if this.k != VK_OBJ { return v_undef(), throw_type(es, "Promise.resolve called on non-object"); }
        if es.realms.len == 1 && this.r == C_PROMISE {
            if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_PROMISE &&
               es.objs[a0.r].count == 0 && es.objs[a0.r].seed_idx < 0 &&
               es.objs[a0.r].proto == P_PROMISE && !es.kept_any &&
               es.realms[0].promise_stock_ver == es.proto_ver {
                return a0, true;
            }
            if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_PROMISE {
                let p = promise_new(es);
                promise_made_by(es, p, this);
                promise_resolve_val(es, p, a0);
                return v_obj(p), true;
            }
        }
        return promise_resolve_spec(es, this, a0);
    }
    return native_promise_slow(es, id, f, this, ab, argc, a0, a1);
}

recursive fn native_promise_slow(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, a0: Val, a1: Val) -> Val, bool {
    match id {
        902 => {
            if this.k == VK_OBJ && es.objs[this.r].cls == OC_PROMISE {
                let t, ok = get(es, this, A_THEN);
                if !ok { return v_undef(), false; }
                if !(t.k == VK_OBJ && es.objs[t.r].cls == OC_NATIVE && es.objs[t.r].a == 901) {
                    return call2(es, t, this, v_undef(), a0);
                }
                return native_promise_then_slow(es, this, v_undef(), a0);
            }
            let obj, ok = to_object(es, this);
            if !ok { return v_undef(), false; }
            let t, ok2 = get_from(es, obj, A_THEN, this);
            if !ok2 { return v_undef(), false; }
            return call2(es, t, this, v_undef(), a0);
        },
        903 => {
            if this.k != VK_OBJ { throw_type(es, "Promise.prototype.finally called on non-object"); return v_undef(), false; }
            let cv, okc = promise_species_ctor(es, this.r);
            if !okc { return v_undef(), false; }
            if !is_callable(es, a0) {
                let t, ok = get(es, this, A_THEN);
                if !ok { return v_undef(), false; }
                return call2(es, t, this, a0, a0);
            }
            let tf = make_promise_fn(es, 922, 1);
            es.objs[tf].b = a0.r;
            el_push(es, tf, cv);
            let cf = make_promise_fn(es, 924, 1);
            es.objs[cf].b = a0.r;
            el_push(es, cf, cv);
            let t, ok = get(es, this, A_THEN);
            if !ok { return v_undef(), false; }
            return call2(es, t, this, v_obj(tf), v_obj(cf));
        },
        922, 924 => {
            // thenFinally / catchFinally
            let onf = v_obj(es.objs[f].b);
            let cv = el_get(es, f, 0);
            let r, ok = call0(es, onf, v_undef());
            if !ok { return v_undef(), false; }
            let p, ok2 = promise_resolve_spec(es, cv, r);
            if !ok2 { return v_undef(), false; }
            let thunk = make_promise_fn(es, 923, 0);
            es.objs[thunk].pv = val_pack(a0);
            es.objs[thunk].d = if id == 924 { 1 } else { 0 };
            let t, ok3 = get(es, p, A_THEN);
            if !ok3 { return v_undef(), false; }
            return call1(es, t, p, v_obj(thunk));
        },
        923 => {
            let mode = es.objs[f].d;
            if mode == 0 { return val_unpack(es.objs[f].pv), true; }
            if mode == 1 { es.exc = val_unpack(es.objs[f].pv); return v_undef(), false; }
            if mode == 2 { return a0, true; }
            if mode == 3 { es.exc = a0; return v_undef(), false; }
            // mode == 4: GetCapabilitiesExecutor
            let cap = el_get(es, f, 0).r;
            if el_get(es, cap, 1).k != VK_UNDEF || el_get(es, cap, 2).k != VK_UNDEF {
                return v_undef(), throw_type(es, "Promise executor already called");
            }
            el_set(es, cap, 1, a0);
            el_set(es, cap, 2, a1);
            return v_undef(), true;
        },
        905 => {
            if this.k == VK_OBJ && this.r == js_intrinsic(es, C_PROMISE) {
                let p = promise_new(es);
                promise_made_by(es, p, this);
                promise_reject(es, p, a0);
                debug_pause_rejection(es, p, a0);
                return v_obj(p), true;
            }
            let pv, _, rej, _, ok = new_promise_capability(es, this);
            if !ok { return v_undef(), false; }
            let _, ok2 = call1(es, rej, v_undef(), a0);
            if !ok2 { return v_undef(), false; }
            return pv, true;
        },
        906, 907, 909 => {
            let pv, res, rej, fast_p, okp = new_promise_capability(es, this);
            if !okp { return v_undef(), false; }
            var stock_resolve = fast_p >= 0 && promise_stock(es);
            var prom_resolve = v_undef();
            if !stock_resolve {
                let pr, okr = get_promise_resolve(es, this);
                if !okr { return promise_abrupt_reject(es, pv, rej, fast_p); }
                prom_resolve = pr;
                stock_resolve = fast_p >= 0 && prom_resolve.k == VK_OBJ &&
                    es.objs[prom_resolve.r].cls == OC_NATIVE && es.objs[prom_resolve.r].a == 904;
            }
            let it, nx, ok = get_iterator(es, a0);
            if !ok { return promise_abrupt_reject(es, pv, rej, fast_p); }
            let values = array_new(es);
            var rec: i64 = -1;
            if fast_p >= 0 {
                rec = obj_new(es, -1, OC_PLAIN);
                es.objs[rec].a = 1;
                es.objs[rec].b = values;
                es.objs[rec].c = fast_p;
                es.objs[rec].d = -1;
                es.objs[rec].pv = pv_tag(VK_OBJ, res.r as i32);
            } else {
                rec = obj_new(es, -1, OC_ARRAY);
                el_push(es, rec, v_int(1));                 // 0: remaining
                el_push(es, rec, v_obj(values));            // 1: values / errors
                el_push(es, rec, pv);                       // 2: capability.promise
                el_push(es, rec, res);                      // 3: capability.resolve
                el_push(es, rec, rej);                      // 4: capability.reject
                el_push(es, rec, v_int(-1));                // 5: fast_p
                el_push(es, rec, v_int(id));                // 6: combinator id
                el_push(es, rec, v_int(builtin_world(es))); // 7: realm
            }
            let rbase = es.sp;
            push(es, v_obj(rec));
            var idx: i64 = 0;
            loop {
                let v, done, ok2 = iter_step(es, it, nx);
                if !ok2 { es.sp = rbase; return promise_abrupt_reject(es, pv, rej, fast_p); }
                if done { break; }
                el_set(es, values, idx, v_undef());
                var np = v_undef();
                var ok3 = false;
                if stock_resolve {
                    let nv, okv = promise_resolve_spec(es, this, v);
                    np = nv; ok3 = okv;
                } else {
                    let nv, okv = call1(es, prom_resolve, this, v);
                    np = nv; ok3 = okv;
                }
                if !ok3 {
                    promise_iter_close_abrupt(es, it);
                    es.sp = rbase;
                    return promise_abrupt_reject(es, pv, rej, fast_p);
                }
                if fast_p >= 0 { es.objs[rec].a += 1; }
                else { el_set(es, rec, 0, v_int((el_get(es, rec, 0).n as! i64) + 1)); }
                var onf = rej;
                var onr = rej;
                if id == 906 {
                    let ef = make_promise_fn(es, 926, 1);
                    es.objs[ef].b = idx; es.objs[ef].c = rec; es.objs[ef].d = 0;
                    onf = v_obj(ef);
                } else if id == 907 {
                    let ef = make_promise_fn(es, 927, 1);
                    es.objs[ef].b = idx; es.objs[ef].c = rec; es.objs[ef].d = 0;
                    let rf = make_promise_fn(es, 928, 1);
                    es.objs[rf].b = idx; es.objs[rf].c = rec; es.objs[rf].d = 0;
                    el_push(es, ef, v_obj(rf));
                    el_push(es, rf, v_obj(ef));
                    onf = v_obj(ef);
                    onr = v_obj(rf);
                } else {
                    let rf = make_promise_fn(es, 929, 1);
                    es.objs[rf].b = idx; es.objs[rf].c = rec; es.objs[rf].d = 0;
                    onf = res;
                    onr = v_obj(rf);
                }
                if !invoke_then(es, np, onf, onr) {
                    promise_iter_close_abrupt(es, it);
                    es.sp = rbase;
                    return promise_abrupt_reject(es, pv, rej, fast_p);
                }
                idx += 1;
            }
            es.sp = rbase;
            var rem_end: i64 = 0;
            if fast_p >= 0 {
                es.objs[rec].a -= 1;
                rem_end = es.objs[rec].a;
            } else {
                rem_end = (el_get(es, rec, 0).n as! i64) - 1;
                el_set(es, rec, 0, v_int(rem_end));
            }
            if rem_end == 0 {
                if id == 909 {
                    let err = make_aggregate_all_rejected(es, builtin_world(es), values);
                    if fast_p >= 0 {
                        if es.objs[res.r].c == 0 { es.objs[res.r].c = 1; promise_reject(es, fast_p, err); }
                    } else {
                        let _, okc = call1(es, rej, v_undef(), err);
                        if !okc { return promise_abrupt_reject(es, pv, rej, fast_p); }
                    }
                } else {
                    if fast_p >= 0 {
                        if es.objs[res.r].c == 0 { es.objs[res.r].c = 1; promise_resolve_val(es, fast_p, v_obj(values)); }
                    } else {
                        let _, okc = call1(es, res, v_undef(), v_obj(values));
                        if !okc { return promise_abrupt_reject(es, pv, rej, fast_p); }
                    }
                }
            }
            return pv, true;
        },
        926, 927, 928, 929 => {
            if es.objs[f].d != 0 { return v_undef(), true; }
            es.objs[f].d = 1;
            if id == 927 || id == 928 {
                let other = el_get(es, f, 0);
                if other.k == VK_OBJ { es.objs[other.r].d = 1; }
            }
            let rec = es.objs[f].c;
            let fast_rec = es.objs[rec].cls == OC_PLAIN;
            let values = if fast_rec { es.objs[rec].b } else { el_get(es, rec, 1).r };
            let idx = es.objs[f].b;
            var stored = a0;
            if id == 927 || id == 928 {
                let o = plain_obj(es);
                if id == 927 {
                    add_prop(es, o, A_STATUS, v_str(A_FULFILLED), PF_DEFAULT);
                    add_prop(es, o, A_VALUE, a0, PF_DEFAULT);
                } else {
                    add_prop(es, o, A_STATUS, v_str(A_REJECTED), PF_DEFAULT);
                    add_prop(es, o, A_REASON, a0, PF_DEFAULT);
                }
                stored = v_obj(o);
            }
            el_set(es, values, idx, stored);
            if fast_rec {
                es.objs[rec].a -= 1;
                if es.objs[rec].a == 0 {
                    let p = es.objs[rec].c;
                    let res_f = pv_r(es.objs[rec].pv);
                    if es.objs[res_f].c == 0 {
                        es.objs[res_f].c = 1;
                        if id == 929 {
                            let err = make_aggregate_all_rejected(es, es.promises[es.objs[p].a].realm as i64, values);
                            promise_reject(es, p, err);
                        } else {
                            promise_resolve_val(es, p, v_obj(values));
                        }
                    }
                }
                return v_undef(), true;
            }
            let rem = (el_get(es, rec, 0).n as! i64) - 1;
            el_set(es, rec, 0, v_int(rem));
            if rem == 0 {
                if id == 929 {
                    let realm = el_get(es, rec, 7).n as! i64;
                    let err = make_aggregate_all_rejected(es, realm, values);
                    return call1(es, el_get(es, rec, 4), v_undef(), err);
                }
                return call1(es, el_get(es, rec, 3), v_undef(), v_obj(values));
            }
            return v_undef(), true;
        },
        908 => {
            let pv, res, rej, fast_p, okp = new_promise_capability(es, this);
            if !okp { return v_undef(), false; }
            var stock_resolve = fast_p >= 0 && promise_stock(es);
            var prom_resolve = v_undef();
            if !stock_resolve {
                let pr, okr = get_promise_resolve(es, this);
                if !okr { return promise_abrupt_reject(es, pv, rej, fast_p); }
                prom_resolve = pr;
                stock_resolve = fast_p >= 0 && prom_resolve.k == VK_OBJ &&
                    es.objs[prom_resolve.r].cls == OC_NATIVE && es.objs[prom_resolve.r].a == 904;
            }
            let it, nx, ok = get_iterator(es, a0);
            if !ok { return promise_abrupt_reject(es, pv, rej, fast_p); }
            loop {
                let v, done, ok2 = iter_step(es, it, nx);
                if !ok2 { return promise_abrupt_reject(es, pv, rej, fast_p); }
                if done { break; }
                var np = v_undef();
                var ok3 = false;
                if stock_resolve {
                    let nv, okv = promise_resolve_spec(es, this, v);
                    np = nv; ok3 = okv;
                } else {
                    let nv, okv = call1(es, prom_resolve, this, v);
                    np = nv; ok3 = okv;
                }
                if !ok3 {
                    promise_iter_close_abrupt(es, it);
                    return promise_abrupt_reject(es, pv, rej, fast_p);
                }
                if !invoke_then(es, np, res, rej) {
                    promise_iter_close_abrupt(es, it);
                    return promise_abrupt_reject(es, pv, rej, fast_p);
                }
            }
            return pv, true;
        },
        910 => {
            let pv, res, rej, _, okp = new_promise_capability(es, this);
            if !okp { return v_undef(), false; }
            let o = plain_obj(es);
            add_prop(es, o, atom(es, "promise"), pv, PF_DEFAULT);
            add_prop(es, o, A_RESOLVE_KEY, res, PF_DEFAULT);
            add_prop(es, o, A_REJECT_KEY, rej, PF_DEFAULT);
            return v_obj(o), true;
        },
        911 => {
            if this.k != VK_OBJ { return v_undef(), throw_type(es, "Promise.try called on non-object"); }
            let base = es.sp;
            push(es, a0);
            push(es, v_undef());
            var n_args: i64 = 0;
            if argc > 1 {
                n_args = argc - 1;
                for i in n_args { push(es, es.stack[ab + 1 + i]); }
            }
            let val, ok = call_at(es, base + 2, n_args);
            if !ok {
                let err = es.exc;
                let pv, _, rej, fast_p, okc = new_promise_capability(es, this);
                if !okc { return v_undef(), false; }
                if fast_p >= 0 {
                    promise_reject(es, fast_p, err);
                    debug_pause_rejection(es, fast_p, err);
                    return pv, true;
                }
                let _, okr = call1(es, rej, v_undef(), err);
                if !okr { return v_undef(), false; }
                return pv, true;
            }
            return promise_resolve_spec(es, this, val);
        },
        _ => { return v_undef(), true; },
    }
}

// ---------------------------------------------------------------------------
// Reflect and Proxy

fn init_reflect(es: Es&) {
    let r = plain_obj(es);
    put_prop(es, es.global, atom(es, "Reflect"), v_obj(r), PF_HIDDEN);
    put_prop(es, r, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "Reflect")), PF_CONF);
    def_fn(es, r, "apply", 1100, 3);
    def_fn(es, r, "construct", 1101, 2);
    def_fn(es, r, "defineProperty", 1102, 3);
    def_fn(es, r, "deleteProperty", 1103, 2);
    def_fn(es, r, "get", 1104, 2);
    def_fn(es, r, "getOwnPropertyDescriptor", 1105, 2);
    def_fn(es, r, "getPrototypeOf", 1106, 1);
    def_fn(es, r, "has", 1107, 2);
    def_fn(es, r, "isExtensible", 1108, 1);
    def_fn(es, r, "ownKeys", 1109, 1);
    def_fn(es, r, "preventExtensions", 1110, 1);
    def_fn(es, r, "set", 1111, 3);
    def_fn(es, r, "setPrototypeOf", 1112, 2);
    let px = make_native(es, 1150, "Proxy", 2);
    es.objs[px].ctor = true;
    put_prop(es, es.global, atom(es, "Proxy"), v_obj(px), PF_HIDDEN);
    def_fn(es, px, "revocable", 1151, 2);
}

recursive fn native_reflect(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    let a2 = arg(es, ab, argc, 2);
    if id == 1150 || id == 1151 {
        if id == 1150 && !construct { throw_type(es, "Constructor Proxy requires 'new'"); return v_undef(), false; }
        if a0.k != VK_OBJ || a1.k != VK_OBJ { throw_type(es, "Cannot create proxy with a non-object as target or handler"); return v_undef(), false; }
        let p = obj_new(es, -1, OC_PROXY);
        es.objs[p].a = a0.r;
        es.objs[p].b = a1.r;
        es.objs[p].callable = es.objs[a0.r].callable;
        es.objs[p].ctor = es.objs[a0.r].ctor;
        es.objs[p].proto = es.objs[a0.r].proto;
        if id == 1150 { return v_obj(p), true; }
        let o = plain_obj(es);
        add_prop(es, o, atom(es, "proxy"), v_obj(p), PF_DEFAULT);
        let rv = make_native_anon(es, 1152, 0);
        es.objs[rv].b = p;
        add_prop(es, o, atom(es, "revoke"), v_obj(rv), PF_DEFAULT);
        return v_obj(o), true;
    }
    if id == 1152 {
        let p = es.objs[f].b;
        if p >= 0 { es.objs[p].b = -1; }
        return v_undef(), true;
    }
    if a0.k != VK_OBJ && id != 1100 { throw_type(es, "Reflect method called on non-object"); return v_undef(), false; }
    if es.page_trap == es.fp && id >= 1102 && id <= 1111 {
        let was = page_view_on(es);
        let v, ok = reflect_call(es, id, a0, a1, a2, ab, argc);
        page_view_off(es, was);
        return v, ok;
    }
    return reflect_call(es, id, a0, a1, a2, ab, argc);
}
recursive fn reflect_call(es: Es&, id: i64, a0: Val, a1: Val, a2: Val, ab: i64, argc: i64) -> Val, bool {
    match id {
        1100 => {
            let base = es.sp;
            push(es, a0);
            push(es, a1);
            var n: i64 = 0;
            if a2.k == VK_OBJ {
                let len, ok = len_of(es, a2);
                if !ok { return v_undef(), false; }
                for i in len { let v, ok2 = get_index(es, a2, i as f64); push(es, v); }
                n = len;
            }
            return call_at(es, base + 2, n);
        },
        1101 => {
            var ntv = a0;
            if argc > 2 { ntv = a2; }
            if !is_ctor(es, a0) { throw_type(es, "Reflect.construct target is not a constructor"); return v_undef(), false; }
            if !is_ctor(es, ntv) { return v_undef(), throw_type(es, "Reflect.construct newTarget is not a constructor"); }
            if a1.k != VK_OBJ { return v_undef(), throw_type(es, "Reflect.construct requires an object argument list"); }
            let len, ok = len_of(es, a1);
            if !ok { return v_undef(), false; }
            let base = es.sp;
            push(es, a0);
            push(es, v_undef());
            for i in len {
                let v, ok2 = get_index(es, a1, i as f64);
                if !ok2 { es.sp = base; return v_undef(), false; }
                push(es, v);
            }
            return construct_at(es, base + 2, len, ntv);
        },
        1102 => {
            let key, ok = to_key(es, a1);
            if !ok { return v_undef(), false; }
            let accepted, done = define_result(es, a0.r, key, a2);
            return v_bool(accepted), done;
        },
        1103 => {
            let key, ok = to_key(es, a1);
            if !ok { return v_undef(), false; }
            let removed, done = delete_result(es, a0.r, key);
            return v_bool(removed), done;
        },
        1104 => {
            var key: i64 = 0;
            if a1.k == VK_STR { key = intern(es, a1.r); }
            else if a1.k == VK_SYM { key = key_sym(a1.r); }
            else {
                let k, ok = to_key(es, a1);
                if !ok { return v_undef(), false; }
                key = k;
            }
            let recv = if argc > 2 { a2 } else { a0 };
            let target = if es.kept_any { kept_view(es, a0.r) } else { a0.r };
            let cls = es.objs[target].cls;
            if cls == OC_PLAIN {
                let p = own_prop(es, target, key);
                if p >= 0 {
                    let pr = es.props[p];
                    if (pr.flags & PF_ACCESSOR) == 0 { return val_unpack(pr.v), true; }
                    let getter = es.accessors[prop_access(pr)].getter;
                    if getter < 0 { return v_undef(), true; }
                    return call0(es, v_obj(getter), recv);
                }
                let proto: i64 = es.objs[target].proto;
                if proto < 0 { return v_undef(), true; }
                let tp = if es.kept_any { kept_view(es, proto) } else { proto };
                if es.objs[tp].cls == OC_PLAIN && es.objs[tp].proto < 0 {
                    let pp = own_prop(es, tp, key);
                    if pp < 0 { return v_undef(), true; }
                    let pr = es.props[pp];
                    if (pr.flags & PF_ACCESSOR) == 0 { return val_unpack(pr.v), true; }
                    let getter = es.accessors[prop_access(pr)].getter;
                    if getter < 0 { return v_undef(), true; }
                    return call0(es, v_obj(getter), recv);
                }
                let pp = cached_proto_prop(es, proto * 31 + key, proto, key);
                if pp == -1 { return v_undef(), true; }
                if pp >= 0 {
                    let pr = es.props[pp];
                    if (pr.flags & PF_ACCESSOR) == 0 { return val_unpack(pr.v), true; }
                    let getter = es.accessors[prop_access(pr)].getter;
                    if getter < 0 { return v_undef(), true; }
                    return call0(es, v_obj(getter), recv);
                }
            } else if cls == OC_ARRAY {
                if !key_is_sym(key) {
                    if key == A_LENGTH { return v_int(es.objs[target].el_len), true; }
                    let idx = str_index(es, key);
                    if idx >= 0 {
                        let v = el_get(es, target, idx);
                        if v.k != VK_HOLE { return v, true; }
                        if es.objs[target].count == 0 && es.objs[target].seed_idx < 0 &&
                            plain_array_proto_for(es, es.objs[target].proto as i64) { return v_undef(), true; }
                        return get_from(es, a0.r, key, recv);
                    }
                }
                let p = own_prop(es, target, key);
                if p >= 0 {
                    let pr = es.props[p];
                    if (pr.flags & PF_ACCESSOR) == 0 { return val_unpack(pr.v), true; }
                    let getter = es.accessors[prop_access(pr)].getter;
                    if getter < 0 { return v_undef(), true; }
                    return call0(es, v_obj(getter), recv);
                }
                let proto: i64 = es.objs[target].proto;
                if proto < 0 { return v_undef(), true; }
                let tp = if es.kept_any { kept_view(es, proto) } else { proto };
                if es.objs[tp].cls == OC_PLAIN && es.objs[tp].proto < 0 {
                    let pp = own_prop(es, tp, key);
                    if pp < 0 { return v_undef(), true; }
                    let pr = es.props[pp];
                    if (pr.flags & PF_ACCESSOR) == 0 { return val_unpack(pr.v), true; }
                    let getter = es.accessors[prop_access(pr)].getter;
                    if getter < 0 { return v_undef(), true; }
                    return call0(es, v_obj(getter), recv);
                }
                let pp = cached_proto_prop(es, proto * 31 + key, proto, key);
                if pp == -1 { return v_undef(), true; }
                if pp >= 0 {
                    let pr = es.props[pp];
                    if (pr.flags & PF_ACCESSOR) == 0 { return val_unpack(pr.v), true; }
                    let getter = es.accessors[prop_access(pr)].getter;
                    if getter < 0 { return v_undef(), true; }
                    return call0(es, v_obj(getter), recv);
                }
            } else if cls == OC_NODE {
                let pp = inherited_node_prop(es, a0.r, key);
                if pp == -1 { return v_undef(), true; }
                if pp >= 0 {
                    let pr = es.props[pp];
                    if (pr.flags & PF_ACCESSOR) == 0 { return val_unpack(pr.v), true; }
                    let getter = es.accessors[prop_access(pr)].getter;
                    if getter < 0 { return v_undef(), true; }
                    return call0(es, v_obj(getter), recv);
                }
            }
            return get_from(es, a0.r, key, recv);
        },
        1105 => {
            let key, ok = to_key(es, a1);
            if !ok { return v_undef(), false; }
            return from_property_descriptor(es, a0.r, key);
        },
        1106 => { return object_prototype(es, a0.r); },
        1107 => {
            let key, ok = to_key(es, a1);
            if !ok { return v_undef(), false; }
            let r, ok2 = has_property(es, a0.r, key);
            return v_bool(r), ok2;
        },
        1108 => { let r, ok = is_extensible(es, a0.r); return v_bool(r), ok; },
        1109 => {
            let kmark = es.ktmp.len;
            if !own_keys(es, a0.r, true, true, false) { es.ktmp.resize(kmark); return v_undef(), false; }
            let kend = es.ktmp.len;
            let out = array_new(es);
            for kix in kmark..kend {
                let k = es.ktmp[kix]; el_push(es, out, key_to_val(es, k)); }
            es.ktmp.resize(kmark);
            return v_obj(out), true;
        },
        1110 => { let r, ok = prevent_extensions(es, a0.r); return v_bool(r), ok; },
        1111 => {
            let key, ok = to_key(es, a1);
            if !ok { return v_undef(), false; }
            var recv = a0;
            if argc > 3 { recv = arg(es, ab, argc, 3); }
            let r = set_on(es, a0.r, key, a2, recv);
            let kept = !es.set_failed;
            es.set_failed = false;
            return v_bool(kept), r;
        },
        1112 => { let r, ok = set_prototype(es, a0.r, a1); return v_bool(r), ok; },
        _ => { return v_undef(), true; },
    }
}

// Proxy trap helpers. Returns trap function (or undefined) and ok.
recursive fn proxy_trap(es: Es&, p: i64, name: i64) -> Val, bool {
    let h = es.objs[p].b;
    if h < 0 { throw_type(es, "Cannot perform operation on a revoked proxy"); return v_undef(), false; }
    let t, ok = get_from(es, h, name, v_obj(h));
    if !ok { return v_undef(), false; }
    if is_nullish(t) { return v_undef(), true; }
    if !is_callable(es, t) { return v_undef(), throw_type(es, "Proxy trap must be callable"); }
    return t, true;
}

// The trap for one key. A trap of the page doesn't learn the symbols of the
// prelude, so they go to the target as if there were none.
recursive fn proxy_key_trap(es: Es&, p: i64, name: i64, key: i64) -> Val, bool {
    let t, ok = proxy_trap(es, p, name);
    if ok && t.k == VK_OBJ && unseen_key(es, key) &&
        !(es.objs[t.r].cls == OC_FUNC && is_prelude(es, es.objs[t.r].a)) { return v_undef(), true; }
    return t, ok;
}

recursive fn proxy_check_value(es: Es&, target: i64, key: i64, value: Val, write: bool) -> bool {
    if es.objs[target].cls == OC_PLAIN {
        let p = own(es, target, key);
        if p < 0 || (es.props[p].flags & PF_CONF) != 0 { return true; }
    }
    let current, ok = from_property_descriptor(es, target, key);
    if !ok { return false; }
    if current.k == VK_UNDEF || truthy(es, descriptor_field(es, current, A_CONFIGURABLE)) { return true; }
    let writable = descriptor_field(es, current, A_WRITABLE);
    if writable.k == VK_HOLE {
        let method = descriptor_field(es, current, if write { A_SET } else { A_GET });
        if method.k != VK_UNDEF || (!write && value.k == VK_UNDEF) { return true; }
    } else if truthy(es, writable) || same_value(es, value, descriptor_field(es, current, A_VALUE)) { return true; }
    return throw_type(es, "Proxy returned an incompatible value for a non-configurable property");
}

recursive fn proxy_can_hide(es: Es&, target: i64, current: Val) -> bool {
    if current.k == VK_UNDEF { return true; }
    if !truthy(es, descriptor_field(es, current, A_CONFIGURABLE)) { return throw_type(es, "Proxy cannot hide a non-configurable property"); }
    let ext, ok = is_extensible(es, target);
    if !ok { return false; }
    if !ext { return throw_type(es, "Proxy cannot hide a property of a non-extensible target"); }
    return true;
}

recursive fn proxy_get(es: Es&, p: i64, key: i64, receiver: Val) -> Val, bool {
    // The trap of a token list only knows more about its items (liveHandler in web/1-core.js).
    if es.objs[p].c == LIST_TOKENS && receiver.k == VK_OBJ && receiver.r == p && (key_is_sym(key) || str_index(es, key) < 0) {
        return get_from(es, es.objs[p].a, key, receiver);
    }
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return v_undef(), throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = proxy_get_inner(es, p, key, receiver);
    es.depth -= 1;
    return r, ok;
}
recursive fn proxy_get_inner(es: Es&, p: i64, key: i64, receiver: Val) -> Val, bool {
    if es.dom_watch >= 0 && receiver.k == VK_OBJ && receiver.r == p {
        let v, known = host_style_get(es, p, key);
        if known { return v, true; }
    }
    let handler = es.objs[p].b;
    let t, ok = proxy_key_trap(es, p, atom(es, "get"), key);
    if !ok { return v_undef(), false; }
    let target = es.objs[p].a;
    if t.k == VK_UNDEF { return get_from(es, target, key, receiver); }
    let base = es.sp;
    push(es, t); push(es, v_obj(handler));
    push(es, v_obj(target)); push(es, key_to_val(es, key)); push(es, receiver);
    let was = trap_enter(es);
    let r, done = call_at(es, base + 2, 3);
    trap_leave(es, was);
    if !done { return v_undef(), false; }
    return r, proxy_check_value(es, target, key, r, false);
}
recursive fn proxy_set(es: Es&, p: i64, key: i64, v: Val, receiver: Val) -> bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return throw_range(es, "Maximum call stack size exceeded"); }
    let r = proxy_set_inner(es, p, key, v, receiver);
    es.depth -= 1;
    return r;
}
recursive fn proxy_set_inner(es: Es&, p: i64, key: i64, v: Val, receiver: Val) -> bool {
    let handler = es.objs[p].b;
    let t, ok = proxy_key_trap(es, p, atom(es, "set"), key);
    if !ok { return false; }
    let target = es.objs[p].a;
    if t.k == VK_UNDEF { return set_on(es, target, key, v, receiver); }
    let base = es.sp;
    push(es, t); push(es, v_obj(handler));
    push(es, v_obj(target)); push(es, key_to_val(es, key)); push(es, v); push(es, receiver);
    let was = trap_enter(es);
    let r, ok2 = call_at(es, base + 2, 4);
    trap_leave(es, was);
    if !ok2 { return false; }
    es.set_failed = !truthy(es, r);
    if es.set_failed { return true; }
    return proxy_check_value(es, target, key, v, true);
}
recursive fn proxy_has(es: Es&, p: i64, key: i64) -> bool, bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return false, throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = proxy_has_inner(es, p, key);
    es.depth -= 1;
    return r, ok;
}
recursive fn proxy_has_inner(es: Es&, p: i64, key: i64) -> bool, bool {
    let handler = es.objs[p].b;
    let t, ok = proxy_key_trap(es, p, atom(es, "has"), key);
    if !ok { return false, false; }
    let target = es.objs[p].a;
    if t.k == VK_UNDEF { return has_property(es, target, key); }
    let was = trap_enter(es);
    let r, ok2 = call2(es, t, v_obj(handler), v_obj(target), key_to_val(es, key));
    trap_leave(es, was);
    if !ok2 { return false, false; }
    if truthy(es, r) { return true, true; }
    let current, read = from_property_descriptor(es, target, key);
    if !read { return false, false; }
    return false, proxy_can_hide(es, target, current);
}

recursive fn delete_result(es: Es&, p: i64, key: i64) -> bool, bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return false, throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = delete_result_inner(es, p, key);
    es.depth -= 1;
    return r, ok;
}
recursive fn delete_result_inner(es: Es&, p: i64, key: i64) -> bool, bool {
    if es.objs[p].cls == OC_WASM_OBJ { return false, throw_type(es, "Cannot delete property of WebAssembly object"); }
    if es.objs[p].cls != OC_PROXY { return delete_prop(es, p, key), true; }
    let handler = es.objs[p].b;
    let target = es.objs[p].a;
    let t, ok = proxy_key_trap(es, p, atom(es, "deleteProperty"), key);
    if !ok { return false, false; }
    if t.k == VK_UNDEF { return delete_result(es, target, key); }
    let was = trap_enter(es);
    let r, called = call2(es, t, v_obj(handler), v_obj(target), key_to_val(es, key));
    trap_leave(es, was);
    if !called || !truthy(es, r) { return false, called; }
    let current, read = from_property_descriptor(es, target, key);
    if !read { return false, false; }
    let valid = proxy_can_hide(es, target, current);
    return valid, valid;
}

// These temporary sets are local to a single pass, so a trap which
// enumerates another proxy can never see the outer invocation's keys.
fn proxy_duplicates(es: Es&, start: i64) -> bool {
    var seen = dictionary<i64, i32> {};
    for i in start..es.ktmp.len {
        let key = es.ktmp[i];
        if seen.contains(key) { return true; }
        seen.insert(key, 1);
    }
    return false;
}
fn proxy_includes_keys(es: Es&, start: i64, base: i64, end: i64) -> bool {
    if base == end { return true; }
    var seen = dictionary<i64, i32> {};
    for i in start..base { seen.insert(es.ktmp[i], 1); }
    for i in base..end {
        if !seen.contains(es.ktmp[i]) { return false; }
    }
    return true;
}

recursive fn proxy_own_keys(es: Es&, p: i64, strings: bool, symbols: bool, enum_only: bool) -> bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return throw_range(es, "Maximum call stack size exceeded"); }
    let r = proxy_own_keys_inner(es, p, strings, symbols, enum_only);
    es.depth -= 1;
    return r;
}
recursive fn proxy_own_keys_inner(es: Es&, p: i64, strings: bool, symbols: bool, enum_only: bool) -> bool {
    let handler = es.objs[p].b;
    let target = es.objs[p].a;
    let t, ok = proxy_trap(es, p, atom(es, "ownKeys"));
    if !ok { return false; }
    let start = es.ktmp.len;
    if t.k == VK_UNDEF {
        if !own_keys(es, target, true, true, false) { return false; }
    } else {
        let r, called = call1(es, t, v_obj(handler), v_obj(target));
        if !called { return false; }
        if r.k != VK_OBJ { return throw_type(es, "Proxy ownKeys must return an array-like object"); }
        let len, sized = len_of(es, r);
        if !sized { return false; }
        for i in len {
            let v, read = get_index(es, r, i as f64);
            if !read { return false; }
            if v.k == VK_STR { let k = intern(es, v.r); es.ktmp.push(k); }
            else if v.k == VK_SYM { es.ktmp.push(key_sym(v.r)); }
            else { return throw_type(es, "Proxy ownKeys must contain only strings and symbols"); }
        }
        // Check for duplicates after reading all entries. A later getter
        // can throw before a duplicate is reported.
        if proxy_duplicates(es, start) { return throw_type(es, "Proxy ownKeys returned duplicate entries"); }
        let ext, checked = is_extensible(es, target);
        if !checked { return false; }
        let base = es.ktmp.len;
        if !own_keys(es, target, true, true, false) { return false; }
        let end = es.ktmp.len;
        var required = base;
        for i in base..end {
            let key = es.ktmp[i];
            var fixed = false;
            if es.objs[target].cls == OC_PLAIN {
                let item = own(es, target, key);
                fixed = item >= 0 && (es.props[item].flags & PF_CONF) == 0;
            } else {
                let d, got = from_property_descriptor(es, target, key);
                if !got { return false; }
                fixed = d.k == VK_OBJ && !truthy(es, descriptor_field(es, d, A_CONFIGURABLE));
            }
            if !ext || fixed {
                es.ktmp[required] = key;
                required += 1;
            }
        }
        let valid = (ext || end - base == base - start) && proxy_includes_keys(es, start, base, required);
        es.ktmp.resize(base);
        if !valid { return throw_type(es, "Proxy ownKeys returned keys inconsistent with its target"); }
    }
    let end = es.ktmp.len;
    var at = start;
    for i in start..end {
        let key = es.ktmp[i];
        if (key_is_sym(key) && !symbols) || (!key_is_sym(key) && !strings) { continue; }
        if enum_only {
            let d, got = proxy_get_own_descriptor(es, p, key);
            if !got { return false; }
            if d.k != VK_OBJ || !truthy(es, descriptor_field(es, d, A_ENUMERABLE)) { continue; }
        }
        es.ktmp[at] = key;
        at += 1;
    }
    es.ktmp.resize(at);
    return true;
}

recursive fn proxy_call(es: Es&, p: i64, argbase: i64, argc: i64, construct: bool, newtarget: Val) -> bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; es.sp = argbase - 2; return throw_range(es, "Maximum call stack size exceeded"); }
    let r = proxy_call_inner(es, p, argbase, argc, construct, newtarget);
    es.depth -= 1;
    return r;
}
recursive fn proxy_call_inner(es: Es&, p: i64, argbase: i64, argc: i64, construct: bool, newtarget: Val) -> bool {
    var name = atom(es, "apply");
    if construct { name = atom(es, "construct"); }
    let handler = es.objs[p].b;
    let t, ok = proxy_trap(es, p, name);
    if !ok { es.sp = argbase - 2; return false; }
    let target = es.objs[p].a;
    let thisv = es.stack[argbase - 1];
    if t.k == VK_UNDEF {
        es.stack[argbase - 2] = v_obj(target);
        return invoke(es, argbase, argc, construct, newtarget);
    }
    let arr = array_new(es);
    for i in argc { el_push(es, arr, es.stack[argbase + i]); }
    es.sp = argbase - 2;
    var r = v_undef();
    var okc = false;
    if construct {
        let x, ok2 = call3(es, t, v_obj(handler), v_obj(target), v_obj(arr), newtarget);
        r = x; okc = ok2;
    } else {
        let x, ok2 = call3(es, t, v_obj(handler), v_obj(target), thisv, v_obj(arr));
        r = x; okc = ok2;
    }
    if !okc { return false; }
    if construct && r.k != VK_OBJ { return throw_type(es, "Proxy constructor must return an object"); }
    push(es, r);
    return true;
}
recursive fn proxy_get_own_descriptor(es: Es&, p: i64, key: i64) -> Val, bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return v_undef(), throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = proxy_get_own_descriptor_inner(es, p, key);
    es.depth -= 1;
    return r, ok;
}
recursive fn proxy_get_own_descriptor_inner(es: Es&, p: i64, key: i64) -> Val, bool {
    let handler = es.objs[p].b;
    let target = es.objs[p].a;
    let t, ok = proxy_key_trap(es, p, atom(es, "getOwnPropertyDescriptor"), key);
    if !ok { return v_undef(), false; }
    if t.k == VK_UNDEF { return from_property_descriptor(es, target, key); }
    let was = trap_enter(es);
    let r, called = call2(es, t, v_obj(handler), v_obj(target), key_to_val(es, key));
    trap_leave(es, was);
    if !called { return v_undef(), false; }
    if r.k != VK_OBJ && r.k != VK_UNDEF { return v_undef(), throw_type(es, "Proxy property description must be an object or undefined"); }
    let current, read = from_property_descriptor(es, target, key);
    if !read { return v_undef(), false; }
    if r.k == VK_UNDEF { return v_undef(), proxy_can_hide(es, target, current); }
    let ext, checked = is_extensible(es, target);
    if !checked { return v_undef(), false; }
    var d: Val[6] = [v_hole(); 6];
    if !read_descriptor(es, r, d) { return v_undef(), false; }
    if d[0].k == VK_HOLE { d[0] = v_bool(false); }
    if d[1].k == VK_HOLE { d[1] = v_bool(false); }
    if d[4].k != VK_HOLE || d[5].k != VK_HOLE {
        if d[4].k == VK_HOLE { d[4] = v_undef(); }
        if d[5].k == VK_HOLE { d[5] = v_undef(); }
    } else {
        if d[2].k == VK_HOLE { d[2] = v_undef(); }
        if d[3].k == VK_HOLE { d[3] = v_bool(false); }
    }
    if !proxy_compatible(es, current, d, ext) { return v_undef(), false; }
    return v_obj(descriptor_object(es, d)), true;
}
recursive fn proxy_get_proto(es: Es&, p: i64) -> Val, bool {
    let handler = es.objs[p].b;
    let target = es.objs[p].a;
    let t, ok = proxy_trap(es, p, atom(es, "getPrototypeOf"));
    if !ok { return v_undef(), false; }
    if t.k == VK_UNDEF { return object_prototype(es, target); }
    let value, seen = call1(es, t, v_obj(handler), v_obj(target));
    if !seen { return v_undef(), false; }
    if value.k != VK_OBJ && value.k != VK_NULL { return v_undef(), throw_type(es, "Proxy reported an invalid prototype"); }
    let extensible, checked = is_extensible(es, target);
    if !checked { return v_undef(), false; }
    if !extensible {
        let actual, read = object_prototype(es, target);
        if !read { return v_undef(), false; }
        if !same_value(es, actual, value) { return v_undef(), throw_type(es, "Proxy reported a different prototype for a non-extensible target"); }
    }
    return value, true;
}

recursive fn object_prototype(es: Es&, o: i64) -> Val, bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return v_undef(), throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = object_prototype_inner(es, o);
    es.depth -= 1;
    return r, ok;
}
recursive fn object_prototype_inner(es: Es&, o: i64) -> Val, bool {
    if es.objs[o].cls == OC_PROXY { return proxy_get_proto(es, o); }
    let proto = es.objs[o].proto;
    if proto < 0 { return v_null(), true; }
    return v_obj(proto), true;
}

// The result and the completion are separate. Reflect exposes rejection
// as false. Object turns it into a TypeError. Either can propagate a throw.
recursive fn is_extensible(es: Es&, o: i64) -> bool, bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return false, throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = is_extensible_inner(es, o);
    es.depth -= 1;
    return r, ok;
}
recursive fn is_extensible_inner(es: Es&, o: i64) -> bool, bool {
    if es.objs[o].cls != OC_PROXY { return es.objs[o].extensible, true; }
    let target = es.objs[o].a;
    let handler = es.objs[o].b;
    let t, ok = proxy_trap(es, o, atom(es, "isExtensible"));
    if !ok { return false, false; }
    if t.k == VK_UNDEF { return is_extensible(es, target); }
    let r, called = call1(es, t, v_obj(handler), v_obj(target));
    if !called { return false, false; }
    let actual, read = is_extensible(es, target);
    if !read { return false, false; }
    if actual != truthy(es, r) { return false, throw_type(es, "Proxy reported incompatible extensibility"); }
    return actual, true;
}

recursive fn prevent_extensions(es: Es&, o: i64) -> bool, bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return false, throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = prevent_extensions_inner(es, o);
    es.depth -= 1;
    return r, ok;
}
recursive fn prevent_extensions_inner(es: Es&, o: i64) -> bool, bool {
    if es.objs[o].cls == OC_WASM_OBJ { return false, true; }
    if es.objs[o].cls != OC_PROXY { es.objs[o].extensible = false; return true, true; }
    let target = es.objs[o].a;
    let handler = es.objs[o].b;
    let t, ok = proxy_trap(es, o, atom(es, "preventExtensions"));
    if !ok { return false, false; }
    if t.k == VK_UNDEF { return prevent_extensions(es, target); }
    let r, called = call1(es, t, v_obj(handler), v_obj(target));
    if !called || !truthy(es, r) { return false, called; }
    let actual, read = is_extensible(es, target);
    if !read { return false, false; }
    if actual { return false, throw_type(es, "Proxy target is still extensible"); }
    return true, true;
}

recursive fn set_prototype(es: Es&, o: i64, v: Val) -> bool, bool {
    es.depth += 1;
    if too_deep(es) { es.depth -= 1; return false, throw_range(es, "Maximum call stack size exceeded"); }
    let r, ok = set_prototype_inner(es, o, v);
    es.depth -= 1;
    return r, ok;
}
recursive fn set_prototype_inner(es: Es&, o: i64, v: Val) -> bool, bool {
    if v.k != VK_OBJ && v.k != VK_NULL { return false, throw_type(es, "Object prototype may only be an object or null"); }
    if es.objs[o].cls == OC_PROXY {
        let target = es.objs[o].a;
        let handler = es.objs[o].b;
        let t, ok = proxy_trap(es, o, atom(es, "setPrototypeOf"));
        if !ok { return false, false; }
        if t.k == VK_UNDEF { return set_prototype(es, target, v); }
        let r, called = call2(es, t, v_obj(handler), v_obj(target), v);
        if !called || !truthy(es, r) { return false, called; }
        let ext, checked = is_extensible(es, target);
        if !checked { return false, false; }
        if ext { return true, true; }
        let actual, read = object_prototype(es, target);
        if !read { return false, false; }
        if !same_value(es, actual, v) { return false, throw_type(es, "Proxy cannot change prototype of a non-extensible target"); }
        return true, true;
    }
    let next = if v.k == VK_OBJ { v.r as i64 } else { -1 };
    if es.objs[o].proto == next { return true, true; }
    if !es.objs[o].extensible || es.objs[o].immutable_proto || o == P_OBJECT { return false, true; }
    if es.objs[o].proto < 0 {
        for r in 1..es.realms.len {
            if o == intrinsic_in(es, r, P_OBJECT) { return false, true; }
        }
    }
    // OrdinarySetPrototypeOf stops checking for cycles at exotic objects.
    var p = next;
    while p >= 0 {
        if p == o { return false, true; }
        if es.objs[p].cls == OC_PROXY { break; }
        p = es.objs[p].proto;
    }
    if es.objs[o].seed_idx != -1 {
        let copy = kept_before_write(es, o, A_CONSTRUCTOR);
        if copy >= 0 { es.objs[copy].proto = next as i32; }
    }
    proto_touch(es, o);
    if es.objs[o].cls == OC_NODE { es.node_proto_mutated = true; }
    es.objs[o].proto = next as i32;
    return true, true;
}

recursive fn set_prototype_or_throw(es: Es&, o: i64, v: Val) -> bool {
    let changed, ok = set_prototype(es, o, v);
    if !ok { return false; }
    if !changed { return throw_type(es, "Cannot set object prototype"); }
    return true;
}

recursive fn has_prototype(es: Es&, obj: i64, wanted: i64) -> bool, bool {
    var p = obj;
    var depth = 0;
    while depth < 100000 {
        if es.objs[p].cls == OC_PROXY {
            let v, ok = proxy_get_proto(es, p);
            if !ok || v.k == VK_NULL { return false, ok; }
            p = v.r;
        } else {
            p = es.objs[p].proto;
            if p < 0 { return false, true; }
        }
        if p == wanted { return true, true; }
        depth += 1;
    }
    return false, throw_range(es, "Prototype chain is too deep");
}

// ---------------------------------------------------------------------------
// Date. A controller can set a time zone, see set_date_zone; without one, local time is UTC.

fn init_date(es: Es&) {
    let c = def_ctor(es, "Date", 1000, 7, P_DATE);
    def_fn(es, c, "now", 1001, 0);
    def_fn(es, c, "parse", 1002, 1);
    def_fn(es, c, "UTC", 1003, 7);
    def_fn(es, P_DATE, "getTime", 1010, 0);
    def_fn(es, P_DATE, "valueOf", 1011, 0);
    def_fn(es, P_DATE, "toISOString", 1012, 0);
    def_fn(es, P_DATE, "toJSON", 1013, 1);
    def_fn(es, P_DATE, "toString", 1014, 0);
    def_fn(es, P_DATE, "getFullYear", 1015, 0);
    def_fn(es, P_DATE, "getMonth", 1016, 0);
    def_fn(es, P_DATE, "getDate", 1017, 0);
    def_fn(es, P_DATE, "getDay", 1018, 0);
    def_fn(es, P_DATE, "getHours", 1019, 0);
    def_fn(es, P_DATE, "getMinutes", 1020, 0);
    def_fn(es, P_DATE, "getSeconds", 1021, 0);
    def_fn(es, P_DATE, "getMilliseconds", 1022, 0);
    def_fn(es, P_DATE, "getTimezoneOffset", 1023, 0);
    def_fn(es, P_DATE, "getYear", 1024, 0);
    def_fn(es, P_DATE, "getUTCFullYear", 1050, 0);
    def_fn(es, P_DATE, "getUTCMonth", 1051, 0);
    def_fn(es, P_DATE, "getUTCDate", 1052, 0);
    def_fn(es, P_DATE, "getUTCDay", 1053, 0);
    def_fn(es, P_DATE, "getUTCHours", 1054, 0);
    def_fn(es, P_DATE, "getUTCMinutes", 1055, 0);
    def_fn(es, P_DATE, "getUTCSeconds", 1056, 0);
    def_fn(es, P_DATE, "getUTCMilliseconds", 1057, 0);
    def_fn(es, P_DATE, "setTime", 1030, 1);
    def_fn(es, P_DATE, "setFullYear", 1031, 3);
    def_fn(es, P_DATE, "setMonth", 1032, 2);
    def_fn(es, P_DATE, "setDate", 1033, 1);
    def_fn(es, P_DATE, "setHours", 1034, 4);
    def_fn(es, P_DATE, "setMinutes", 1035, 3);
    def_fn(es, P_DATE, "setSeconds", 1036, 2);
    def_fn(es, P_DATE, "setMilliseconds", 1037, 1);
    def_fn(es, P_DATE, "setUTCFullYear", 1061, 3);
    def_fn(es, P_DATE, "setUTCMonth", 1062, 2);
    def_fn(es, P_DATE, "setUTCDate", 1063, 1);
    def_fn(es, P_DATE, "setUTCHours", 1064, 4);
    def_fn(es, P_DATE, "setUTCMinutes", 1065, 3);
    def_fn(es, P_DATE, "setUTCSeconds", 1066, 2);
    def_fn(es, P_DATE, "setUTCMilliseconds", 1067, 1);
    def_fn(es, P_DATE, "toDateString", 1040, 0);
    def_fn(es, P_DATE, "toTimeString", 1041, 0);
    def_fn(es, P_DATE, "toLocaleDateString", 1042, 0);
    def_fn(es, P_DATE, "toLocaleTimeString", 1043, 0);
    def_fn(es, P_DATE, "toLocaleString", 1044, 0);
    def_fn(es, P_DATE, "toUTCString", 1045, 0);
    def_fn(es, P_DATE, "toGMTString", 1045, 0);
    def_sym_fn(es, P_DATE, SYM_TO_PRIMITIVE, "[Symbol.toPrimitive]", 1046, 1);
    let _c = c;
}

fn floor_div(a: i64, b: i64) -> i64 {
    var q = a / b;
    if (a % b != 0) && ((a < 0) != (b < 0)) { q -= 1; }
    return q;
}
fn days_from_civil(y0: i64, m: i64, d: i64) -> i64 {
    var y = y0;
    if m <= 2 { y -= 1; }
    let era = floor_div(y, 400);
    let yoe = y - era * 400;
    var mp = m + 9;
    if m > 2 { mp = m - 3; }
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + doe - 719468;
}
// returns y, m (1-12), d
fn civil_from_days(z0: i64) -> i64, i64, i64 {
    let z = z0 + 719468;
    let era = floor_div(z, 146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    var m = mp + 3;
    if mp >= 10 { m = mp - 9; }
    var yy = y;
    if m <= 2 { yy += 1; }
    return yy, m, d;
}
// Milliseconds of a date and a time of day. They can be out of range by the offset of a zone.
fn make_day_time(y: f64, mo: f64, d: f64, h: f64, mi: f64, s: f64, ms: f64) -> f64 {
    if !num_is_finite(y) || !num_is_finite(mo) || !num_is_finite(d) || !num_is_finite(h) || !num_is_finite(mi) || !num_is_finite(s) || !num_is_finite(ms) { return 0.0 / 0.0; }
    if abs(y) > 1000000.0 || abs(mo) > 10000000.0 { return 0.0 / 0.0; }
    let yi = trunc_f(y) as! i64;
    let moi = trunc_f(mo) as! i64;
    let ym = yi + floor_div(moi, 12);
    let mn = moi - floor_div(moi, 12) * 12;
    let days = days_from_civil(ym, mn + 1, 1) as f64 + trunc_f(d) - 1.0;
    let t = days * 86400000.0 + trunc_f(h) * 3600000.0 + trunc_f(mi) * 60000.0 + trunc_f(s) * 1000.0 + trunc_f(ms);
    if abs(t) > 8.7e15 { return 0.0 / 0.0; }
    return t;
}
fn time_clip(t: f64) -> f64 {
    if abs(t) > 8.64e15 { return 0.0 / 0.0; }
    return t + 0.0;
}

// The zone's offset from UTC, from each change of it on. The host has the data; asking it for
// every getter would take too long. One process shows one page, so all its realms share the zone.
struct ZoneSpan { from: i64, offset: i64, summer: bool }
var zone_on: bool = false;
var zone_asked: u8[>..] = [];
var zone_id: u8[>..] = [];
var zone_spans: ZoneSpan[>..] = [];
var zone_last: i64 = 0; // the span of the last answer
var zone_standard: u8[>..] = [];
var zone_summer: u8[>..] = [];

// dateZone(): UTC. dateZone(asked): puts a zone in force that is known, and returns its id.
// dateZone(asked, id, spans, standard, summer): its spans as "from,offset,summer;", and its names.
fn set_date_zone(es: Es&, ab: i64, argc: i64) -> Val {
    zone_on = false;
    if argc == 0 { return v_undef(); }
    var asked: u8[>..] = [];
    str_utf8(es, arg(es, ab, argc, 0).r, asked);
    if argc == 1 {
        zone_on = zone_spans.len > 0 && asked[..] == zone_asked[..];
        if !zone_on { return v_undef(); }
        return v_str(js_new(es, zone_id[..]));
    }
    zone_asked.clear(); zone_asked.append(asked[..]);
    zone_id.clear(); str_utf8(es, arg(es, ab, argc, 1).r, zone_id);
    zone_standard.clear(); str_utf8(es, arg(es, ab, argc, 3).r, zone_standard);
    zone_summer.clear(); str_utf8(es, arg(es, ab, argc, 4).r, zone_summer);
    zone_spans.clear();
    zone_last = 0;
    var text: u8[>..] = [];
    str_utf8(es, arg(es, ab, argc, 2).r, text);
    var nums: i64[3] = [0; 3];
    var k: i64 = 0;
    var minus = false;
    for c in text {
        if c == '-' { minus = true; }
        else if c >= '0' && c <= '9' { nums[k] = nums[k] * 10 + (c - '0') as i64; }
        else {
            if minus { nums[k] = -nums[k]; }
            minus = false;
            k += 1;
            if c == ';' {
                zone_spans.push(ZoneSpan { from: nums[0], offset: nums[1], summer: nums[2] != 0 });
                k = 0;
            }
            if k > 2 { break; }
            if k == 0 { nums = [0; 3]; }
        }
    }
    zone_on = zone_spans.len > 0;
    return v_undef();
}
fn zone_span_at(t: i64) -> i64 {
    let n = zone_spans.len;
    let i = zone_last;
    if (i == 0 || t >= zone_spans[i].from) && (i + 1 == n || t < zone_spans[i + 1].from) { return i; }
    var lo: i64 = 0;
    var hi = n;
    while hi - lo > 1 {
        let mid = (lo + hi) / 2;
        if zone_spans[mid].from <= t { lo = mid; } else { hi = mid; }
    }
    zone_last = lo;
    return lo;
}
// The same moment of a year from 2008 to 2035 that has the same days of the week, and so the
// same days of change by the rules of now.
fn zone_like_now(t: i64) -> i64 {
    let y, _m, _d = civil_from_days(floor_div(t, 86400000));
    let first = days_from_civil(y, 1, 1);
    var wd = (first + 4) % 7;
    if wd < 0 { wd += 7; }
    var like = 1967 + (wd * 12) % 28;
    if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 { like -= 11; }
    return t + (days_from_civil(2008 + (like + 84 - 2008) % 28, 1, 1) - first) * 86400000;
}
const ZONE_RULES_FROM: i64 = 4070908800000; // 2099: a zone that changes after it does so forever
const ZONE_TABLE_END: i64 = 4102444800000;  // 2100
const YEARS_56: i64 = 1767225600000;
fn zone_offset(t: i64) -> i64 {
    if t >= ZONE_TABLE_END && zone_spans[zone_spans.len - 1].from >= ZONE_RULES_FROM {
        return zone_spans[zone_span_at(zone_like_now(t) + YEARS_56)].offset;
    }
    return zone_spans[zone_span_at(t)].offset;
}
// The name for a time. As in V8, those that 31 bits of seconds don't hold use the rules of now.
fn zone_label_at(t: i64) -> const u8[:] {
    var at = t;
    if t < 0 || t > 2147483647000 { at = zone_like_now(t); }
    if zone_spans[zone_span_at(at)].summer { return zone_summer[..]; }
    return zone_standard[..];
}
fn local_from_utc(t: f64) -> f64 {
    if !zone_on || t != t { return t; }
    return t + zone_offset(t as! i64) as f64;
}
// An hour that comes twice means the first one. One that is skipped counts on from before the change.
fn utc_from_local(t: f64) -> f64 {
    if !zone_on || t != t { return time_clip(t); }
    let ti = t as! i64;
    let before = zone_offset(ti - 86400000);
    let after = zone_offset(ti + 86400000);
    if before != after && zone_offset(ti - before) != before && zone_offset(ti - after) == after { return time_clip(t - after as f64); }
    return time_clip(t - before as f64);
}
struct DateParts { y: i64, mo: i64, d: i64, h: i64, mi: i64, s: i64, ms: i64, wd: i64 }
fn date_parts(t: f64) -> DateParts {
    let ti = t as! i64;
    let days = floor_div(ti, 86400000);
    let msday = ti - days * 86400000;
    let y, m, d = civil_from_days(days);
    var wd = (days + 4) % 7;
    if wd < 0 { wd += 7; }
    return DateParts { y: y, mo: m - 1, d: d, h: msday / 3600000, mi: (msday / 60000) % 60, s: (msday / 1000) % 60, ms: msday % 1000, wd: wd };
}
// What the getters answer for a time: 1010 to 1024, and in UTC 1050 to 1057.
fn date_get(id: i64, t: f64) -> f64 {
    if id <= 1011 || t != t { return t; }
    var at = t;
    if zone_on && id < 1050 {
        let offset = zone_offset(t as! i64);
        if id == 1023 { return (0 - offset) as f64 / 60000.0; }
        at = t + offset as f64;
    }
    if id == 1023 { return 0.0; }
    let p = date_parts(at);
    let part = match id {
        1015, 1050 => p.y, 1016, 1051 => p.mo, 1017, 1052 => p.d, 1018, 1053 => p.wd,
        1019, 1054 => p.h, 1020, 1055 => p.mi, 1021, 1056 => p.s, 1024 => p.y - 1900, _ => p.ms,
    };
    return part as f64;
}
fn date_getter(id: i64) -> bool { return id >= 1010 && id <= 1057 && (id <= 1011 || id >= 1050 || (id >= 1015 && id <= 1024)); }
fn pad_num(out: u8[>..]&, v: i64, w: i64) {
    var sc: u8[>..] = [];
    format(sc, abs(v));
    var k = sc.len;
    while k < w { out.push('0'); k += 1; }
    out.append(sc[..]);
}
fn date_iso(es: Es&, t: f64) -> i64, bool {
    if t != t { throw_range(es, "Invalid time value"); return A_EMPTY, false; }
    let p = date_parts(t);
    es.buf.clear();
    if p.y < 0 || p.y > 9999 { if p.y < 0 { es.buf.push('-'); } else { es.buf.push('+'); } pad_num(es.buf, p.y, 6); }
    else { pad_num(es.buf, p.y, 4); }
    es.buf.push('-'); pad_num(es.buf, p.mo + 1, 2);
    es.buf.push('-'); pad_num(es.buf, p.d, 2);
    es.buf.push('T'); pad_num(es.buf, p.h, 2);
    es.buf.push(':'); pad_num(es.buf, p.mi, 2);
    es.buf.push(':'); pad_num(es.buf, p.s, 2);
    es.buf.push('.'); pad_num(es.buf, p.ms, 3);
    es.buf.push('Z');
    return js_new(es, es.buf[..]), true;
}
fn date_string(es: Es&, t: f64, mode: i64) -> i64 {
    if t != t { return atom(es, "Invalid Date"); }
    var at = t;
    if mode != 3 { at = local_from_utc(t); }
    let p = date_parts(at);
    let days = "SunMonTueWedThuFriSat";
    let months = "JanFebMarAprMayJunJulAugSepOctNovDec";
    es.buf.clear();
    if mode == 3 {
        es.buf.append(days[p.wd * 3..p.wd * 3 + 3]);
        es.buf.append(", ");
        pad_num(es.buf, p.d, 2);
        es.buf.push(' ');
        es.buf.append(months[p.mo * 3..p.mo * 3 + 3]);
        es.buf.push(' ');
        if p.y < 0 { es.buf.push('-'); }
        pad_num(es.buf, p.y, 4);
        es.buf.push(' ');
        pad_num(es.buf, p.h, 2); es.buf.push(':'); pad_num(es.buf, p.mi, 2); es.buf.push(':'); pad_num(es.buf, p.s, 2);
        es.buf.append(" GMT");
        return js_new(es, es.buf[..]);
    }
    if mode == 4 {
        // toLocaleString-ish: M/D/YYYY, h:mm:ss AM
        var sc: u8[>..] = [];
        format(sc, p.mo + 1, "/", p.d, "/", p.y);
        es.buf.append(sc[..]);
        return js_new(es, es.buf[..]);
    }
    if mode != 2 {
        es.buf.append(days[p.wd * 3..p.wd * 3 + 3]);
        es.buf.push(' ');
        es.buf.append(months[p.mo * 3..p.mo * 3 + 3]);
        es.buf.push(' ');
        pad_num(es.buf, p.d, 2);
        es.buf.push(' ');
        if p.y < 0 { es.buf.push('-'); }
        pad_num(es.buf, p.y, 4);
    }
    if mode == 0 { es.buf.push(' '); }
    if mode != 1 {
        pad_num(es.buf, p.h, 2); es.buf.push(':'); pad_num(es.buf, p.mi, 2); es.buf.push(':'); pad_num(es.buf, p.s, 2);
        if zone_on {
            let minutes = (at - t) as! i64 / 60000;
            es.buf.append(" GMT");
            if minutes < 0 { es.buf.push('-'); } else { es.buf.push('+'); }
            pad_num(es.buf, abs(minutes) / 60, 2); pad_num(es.buf, abs(minutes) % 60, 2);
            es.buf.append(" ("); es.buf.append(zone_label_at(t as! i64)); es.buf.push(')');
        } else { es.buf.append(" GMT+0000 (Coordinated Universal Time)"); }
    }
    return js_new(es, es.buf[..]);
}

// Reads dates as V8 does: the format of the standard first, and what doesn't fit goes on in the
// loose one, where words before the first number and text in parentheses don't count.
const DT_END: i64 = 0;
const DT_NUMBER: i64 = 1;
const DT_SYMBOL: i64 = 2; // : - + . )
const DT_SPACE: i64 = 3;
const DT_WORD: i64 = 4;
const DT_OTHER: i64 = 5;
const DW_NONE: i64 = 0;
const DW_MONTH: i64 = 1;
const DW_HALF: i64 = 2; // am and pm
const DW_ZONE: i64 = 3;
const DW_T: i64 = 4;
struct DateReader {
    at: i64 = 0,
    // the token that comes next
    kind: i64 = 0, len: i64 = 0, n: i64 = 0, word: i64 = 0,
    days: i64[3] = [0; 3], day_count: i64 = 0, month: i64 = 0, iso: bool = false,
    times: i64[4] = [0; 4], time_count: i64 = 0, half: i64 = -1,
    // the offset from UTC, -1 where nothing is known
    sign: i64 = 0, zone_hour: i64 = -1, zone_minute: i64 = -1,
}
fn date_space(b: const u8[:], i: i64) -> i64 {
    let c = b[i];
    if c == ' ' || (c >= 9 && c <= 13) { return 1; }
    if c < 0x80 { return 0; }
    if c == 0xC2 && i + 1 < b.len && b[i + 1] == 0xA0 { return 2; }
    if i + 2 >= b.len { return 0; }
    let d = b[i + 1]; let e = b[i + 2];
    if c == 0xE2 && d == 0x80 && (e <= 0x8A || e == 0xA8 || e == 0xA9 || e == 0xAF) { return 3; }
    if (c == 0xE2 && d == 0x81 && e == 0x9F) || (c == 0xE3 && d == 0x80 && e == 0x80) || (c == 0xE1 && d == 0x9A && e == 0x80) || (c == 0xEF && d == 0xBB && e == 0xBF) { return 3; }
    return 0;
}
fn date_word(r: DateReader&, w: const u8[:], len: i64) {
    r.word = DW_NONE;
    let months = "janfebmaraprmayjunjulaugsepoctnovdec";
    if len >= 3 {
        for m in 12 { if w[..3] == months[m * 3..m * 3 + 3] { r.word = DW_MONTH; r.n = m + 1; return; } }
    }
    if len == 2 && w[1] == 'm' && (w[0] == 'a' || w[0] == 'p') { r.word = DW_HALF; r.n = if w[0] == 'p' { 12 } else { 0 }; return; }
    r.n = 0;
    if (len == 2 && w[..2] == "ut") || (len == 3 && (w[..3] == "utc" || w[..3] == "gmt")) { r.word = DW_ZONE; return; }
    if len != 3 || w[2] != 't' || (w[1] != 's' && w[1] != 'd') { return; }
    let zones = "ecmp";
    for k in 4 {
        if w[0] == zones[k] { r.word = DW_ZONE; r.n = -5 - k; if w[1] == 'd' { r.n += 1; } }
    }
}
// Reads the token after the one at hand.
fn date_next(r: DateReader&, b: const u8[:]) {
    let start = r.at;
    r.n = 0;
    r.len = 0;
    if start >= b.len { r.kind = DT_END; return; }
    let c = b[start];
    if c >= '0' && c <= '9' {
        r.kind = DT_NUMBER;
        var i = start;
        while i < b.len && b[i] == '0' { i += 1; }
        let first = i;
        var n: i64 = 0;
        while i < b.len && b[i] >= '0' && b[i] <= '9' {
            if i - first < 9 { n = n * 10 + (b[i] - '0') as i64; }
            i += 1;
        }
        r.n = n;
        r.at = i;
        r.len = i - start;
        return;
    }
    if c == ':' || c == '-' || c == '+' || c == '.' || c == ')' { r.kind = DT_SYMBOL; r.n = c as i64; r.at += 1; return; }
    if c >= 'A' && c < 0x80 && (start + 1 == b.len || b[start + 1] < 'A') { // a T or Z, mostly
        r.kind = DT_WORD;
        r.len = 1;
        r.at += 1;
        r.word = DW_NONE;
        if (c | 32) == 't' { r.word = DW_T; } else if (c | 32) == 'z' { r.word = DW_ZONE; }
        return;
    }
    let space = date_space(b, start);
    if space > 0 { r.kind = DT_SPACE; r.at += space; return; }
    if c >= 'A' {
        r.kind = DT_WORD;
        var w: u8[3] = [0; 3];
        while r.at < b.len && b[r.at] >= 'A' && date_space(b, r.at) == 0 {
            if r.len < 3 { w[r.len] = b[r.at] | 32; }
            r.len += 1;
            r.at += 1;
        }
        date_word(r, w[..], r.len);
        return;
    }
    r.kind = DT_OTHER;
    r.at += 1;
    if c == '(' {
        var open: i64 = 1;
        while r.at < b.len && open > 0 {
            if b[r.at] == '(' { open += 1; } else if b[r.at] == ')' { open -= 1; }
            r.at += 1;
        }
    }
}
fn date_symbol(r: const DateReader&, c: u8) -> bool { return r.kind == DT_SYMBOL && r.n == c as i64; }
fn date_sign(r: const DateReader&) -> bool { return date_symbol(r, '+') || date_symbol(r, '-'); }
fn date_skip(r: DateReader&, b: const u8[:], c: u8) -> bool {
    if !date_symbol(r, c) { return false; }
    date_next(r, b);
    return true;
}
fn date_fixed(r: const DateReader&, len: i64, least: i64, most: i64) -> bool {
    return r.kind == DT_NUMBER && r.len == len && r.n >= least && r.n <= most;
}
fn date_add_day(r: DateReader&, n: i64) -> bool {
    if r.day_count == 3 { return false; }
    r.days[r.day_count] = n;
    r.day_count += 1;
    return true;
}
fn date_add_time(r: DateReader&, n: i64) -> bool {
    if r.time_count == 4 { return false; }
    r.times[r.time_count] = n;
    r.time_count += 1;
    return true;
}
// The number at hand, behind a point, in milliseconds.
fn date_fraction(r: const DateReader&) -> i64 {
    if r.len == 1 { return r.n * 100; }
    if r.len == 2 { return r.n * 10; }
    var n = r.n;
    for _i in max(0, min(r.len, 9) - 3) { n = n / 10; }
    return n;
}
// Reads the standard's format as far as it goes. False if there is no date in the text.
fn date_standard(r: DateReader&, b: const u8[:]) -> bool {
    if date_sign(r) {
        let minus = date_symbol(r, '-');
        let sign_at = r.at;
        date_next(r, b);
        let fits = date_fixed(r, 6, 0, 999999);
        if !fits || (minus && r.n == 0) {
            // The sign goes to the loose format, where it says nothing before a number. As in V8,
            // the year -000000 is lost.
            if !fits { r.at = sign_at; }
            r.kind = DT_SYMBOL;
            r.n = if minus { '-' as i64 } else { '+' as i64 };
            return true;
        }
        let _a = date_add_day(r, if minus { -r.n } else { r.n });
    } else if date_fixed(r, 4, 0, 9999) { let _a = date_add_day(r, r.n); }
    else { return true; }
    date_next(r, b);
    if date_skip(r, b, '-') {
        if !date_fixed(r, 2, 1, 12) { return true; }
        let _a = date_add_day(r, r.n);
        date_next(r, b);
        if date_skip(r, b, '-') {
            if !date_fixed(r, 2, 1, 31) { return true; }
            let _b = date_add_day(r, r.n);
            date_next(r, b);
        }
    }
    if r.kind == DT_WORD && r.word == DW_T {
        date_next(r, b);
        if !date_fixed(r, 2, 0, 24) { return false; }
        let last = r.n == 24;
        let _a = date_add_time(r, r.n);
        date_next(r, b);
        if !date_skip(r, b, ':') { return false; }
        if !date_fixed(r, 2, 0, if last { 0 } else { 59 }) { return false; }
        let _b = date_add_time(r, r.n);
        date_next(r, b);
        if date_skip(r, b, ':') {
            if !date_fixed(r, 2, 0, if last { 0 } else { 59 }) { return false; }
            let _c = date_add_time(r, r.n);
            date_next(r, b);
            if date_skip(r, b, '.') {
                if r.kind != DT_NUMBER || (last && r.n > 0) { return false; }
                let _d = date_add_time(r, date_fraction(r));
                date_next(r, b);
            }
        }
        if r.kind == DT_WORD && r.word == DW_ZONE && r.len == 1 {
            r.sign = 1; r.zone_hour = 0; r.zone_minute = 0;
            date_next(r, b);
        } else if date_sign(r) {
            r.sign = if date_symbol(r, '+') { 1 } else { -1 };
            date_next(r, b);
            if r.kind == DT_NUMBER && r.len == 4 {
                if r.n / 100 > 23 || r.n % 100 > 59 { return false; }
                r.zone_hour = r.n / 100;
                r.zone_minute = r.n % 100;
            } else {
                if !date_fixed(r, 2, 0, 23) { return false; }
                r.zone_hour = r.n;
                date_next(r, b);
                if !date_skip(r, b, ':') { return false; }
                if !date_fixed(r, 2, 0, 59) { return false; }
                r.zone_minute = r.n;
            }
            date_next(r, b);
        }
        if r.kind != DT_END { return false; }
    } else if r.kind != DT_END { return true; }
    // A date alone is in UTC, one with a time is local.
    if r.sign == 0 && r.time_count == 0 { r.sign = 1; r.zone_hour = 0; r.zone_minute = 0; }
    r.iso = true;
    return true;
}
// Each step begins with a token at hand, and leaves the one it hasn't used.
fn date_loose(r: DateReader&, b: const u8[:]) -> bool {
    var numbers = r.day_count > 0;
    while r.kind != DT_END {
        if r.kind == DT_NUMBER {
            numbers = true;
            let n = r.n;
            let next = r.time_count;
            let time = (next == 1 && n < 60) || (next == 2 && n < 60) || (next == 3 && n < 1000);
            date_next(r, b);
            if date_skip(r, b, ':') {
                if date_skip(r, b, ':') {
                    if r.time_count > 0 { return false; }
                    let _a = date_add_time(r, n) && date_add_time(r, 0);
                } else {
                    if !date_add_time(r, n) { return false; }
                    let _p = date_skip(r, b, '.');
                }
            } else if date_symbol(r, '.') && time {
                date_next(r, b);
                let _a = date_add_time(r, n);
                if r.kind != DT_NUMBER { return false; }
                let ms = date_fraction(r);
                let _b = date_add_time(r, ms);
                while date_add_time(r, 0) {}
                date_next(r, b);
            } else if r.zone_hour >= 0 && r.zone_minute < 0 && n < 60 { r.zone_minute = n; }
            else if time {
                while date_add_time(r, if r.time_count == next { n } else { 0 }) {}
                if r.kind != DT_END && r.kind != DT_SPACE && !date_sign(r) && !(r.kind == DT_WORD && r.word == DW_ZONE && r.len == 1) { return false; }
            } else {
                if !date_add_day(r, n) { return false; }
                let _d = date_skip(r, b, '-');
            }
        } else if r.kind == DT_WORD {
            let word = r.word;
            let n = r.n;
            date_next(r, b);
            if word == DW_HALF && r.time_count > 0 { r.half = n; }
            else if word == DW_MONTH { r.month = n; let _d = date_skip(r, b, '-'); }
            else if word == DW_ZONE && numbers { r.sign = if n < 0 { -1 } else { 1 }; r.zone_hour = abs(n); r.zone_minute = 0; }
            else if numbers || r.kind == DT_NUMBER { return false; }
        } else if date_sign(r) && ((r.zone_hour == 0 && r.zone_minute == 0) || r.time_count > 0) {
            r.sign = if date_symbol(r, '+') { 1 } else { -1 };
            numbers = true;
            date_next(r, b);
            var n: i64 = 0;
            var len: i64 = 0;
            if r.kind == DT_NUMBER { n = r.n; len = r.len; date_next(r, b); }
            if date_symbol(r, ':') { r.zone_hour = n; r.zone_minute = -1; }
            else if len == 1 || len == 2 { r.zone_hour = n; r.zone_minute = 0; }
            else if len == 3 || len == 4 { r.zone_hour = n / 100; r.zone_minute = n % 100; }
            else { return false; }
        } else if (date_sign(r) || date_symbol(r, ')')) && numbers { return false; }
        else { date_next(r, b); }
    }
    return true;
}
// Two digits, or a large negative number.
fn date_two(u: const u16[:], i: i64) -> i64 {
    let a = u[i] as i64 - '0' as i64; let b = u[i + 1] as i64 - '0' as i64;
    if a < 0 || a > 9 || b < 0 || b > 9 { return -100000; }
    return a * 10 + b;
}
// The most common texts: those of toISOString, with or without milliseconds, and a date alone.
fn date_quick(u: const u16[:]) -> f64, bool {
    let n = u.len;
    if (n != 10 && n != 20 && n != 24) || u[4] != '-' || u[7] != '-' { return 0.0, false; }
    let y = date_two(u, 0) * 100 + date_two(u, 2);
    let mo = date_two(u, 5); let d = date_two(u, 8);
    if y < 0 || mo < 1 || mo > 12 || d < 1 || d > 31 { return 0.0, false; }
    let days = days_from_civil(y, mo, d);
    if n == 10 { return days as f64 * 86400000.0, true; }
    if u[10] != 'T' || u[13] != ':' || u[16] != ':' || u[n - 1] != 'Z' { return 0.0, false; }
    let h = date_two(u, 11); let mi = date_two(u, 14); let sec = date_two(u, 17);
    var ms: i64 = 0;
    if n == 24 {
        if u[19] != '.' || u[22] < '0' || u[22] > '9' { return 0.0, false; }
        ms = date_two(u, 20) * 10 + (u[22] - '0') as i64;
    }
    if h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59 || ms < 0 { return 0.0, false; }
    return ((((days * 24 + h) * 60 + mi) * 60 + sec) * 1000 + ms) as f64, true;
}
fn date_parse(es: Es&, s: i64) -> f64 {
    let nan = 0.0 / 0.0;
    let text = es.strs[s];
    let quick, known = date_quick(es.units[text.start..text.start + text.len]);
    if known { return quick; }
    var b: u8[>..] = [];
    str_utf8(es, s, b);
    var r = DateReader {};
    date_next(r, b[..]);
    if !date_standard(r, b[..]) || (!r.iso && !date_loose(r, b[..])) || r.day_count == 0 { return nan; }
    while r.day_count < 3 { let _a = date_add_day(r, 1); }
    let one = r.days[0]; let two = r.days[1]; let three = r.days[2];
    var y: i64 = 0; var mo: i64 = 0; var d: i64 = 0;
    if r.month > 0 {
        mo = r.month;
        if one < 1 || one > 31 { y = one; d = two; } else { d = one; y = two; }
    } else if r.iso || one < 1 || one > 31 { y = one; mo = two; d = three; }
    else { mo = one; d = two; y = three; }
    if !r.iso {
        if y >= 0 && y <= 49 { y += 2000; } else if y >= 50 && y <= 99 { y += 1900; }
    }
    if mo < 1 || mo > 12 || d < 1 || d > 31 { return nan; }
    while r.time_count < 4 { let _a = date_add_time(r, 0); }
    var h = r.times[0]; let mi = r.times[1]; let sec = r.times[2]; let ms = r.times[3];
    if r.half >= 0 {
        if h > 12 { return nan; }
        h = h % 12 + r.half;
    }
    if (h > 23 || mi > 59 || sec > 59 || ms > 999) && !(h == 24 && mi == 0 && sec == 0 && ms == 0) { return nan; }
    let t = make_day_time(y as f64, (mo - 1) as f64, d as f64, h as f64, mi as f64, sec as f64, ms as f64);
    if r.sign == 0 { return utc_from_local(t); }
    let offset = (max(r.zone_hour, 0) * 60 + max(r.zone_minute, 0)) * r.sign;
    return time_clip(t - offset as f64 * 60000.0);
}

fn date_from_parts(es: const Es&, pb: i64) -> f64 {
    var yv = es.stack[pb].n;
    if yv == yv && trunc_f(yv) >= 0.0 && trunc_f(yv) <= 99.0 { yv = 1900.0 + trunc_f(yv); }
    return make_day_time(yv, es.stack[pb + 1].n, es.stack[pb + 2].n, es.stack[pb + 3].n, es.stack[pb + 4].n, es.stack[pb + 5].n, es.stack[pb + 6].n);
}

recursive fn this_time(es: Es&, this: Val) -> f64, bool {
    if this.k == VK_OBJ && es.objs[this.r].cls == OC_DATE { return pv_num(es.objs[this.r].pv), true; }
    throw_type(es, "this is not a Date object.");
    return 0.0, false;
}

recursive fn native_date(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    if id == 1000 {
        let now = host_now_ms(es);
        if !construct { return v_str(date_string(es, now, 0)), true; }
        let o, ok = ordinary_create_from(es, nt, P_DATE, OC_DATE);
        if !ok { return v_undef(), false; }
        var t = now;
        if argc == 1 {
            if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_DATE { t = pv_num(es.objs[a0.r].pv); }
            else {
                let pv, ok2 = to_primitive(es, a0, 0);
                if !ok2 { return v_undef(), false; }
                if pv.k == VK_STR { t = date_parse(es, pv.r); }
                else { let n, ok3 = to_number(es, pv); if !ok3 { return v_undef(), false; } t = n; if abs(t) > 8.64e15 { t = 0.0 / 0.0; } else { t = trunc_f(t) + 0.0; } }
            }
        } else if argc > 1 {
            let pb = es.sp;
            for i in 7 {
                if i < argc { let n, ok2 = to_number(es, es.stack[ab + i]); if !ok2 { es.sp = pb; return v_undef(), false; } push(es, v_num(n)); }
                else if i == 2 { push(es, v_num(1.0)); } else { push(es, v_num(0.0)); }
            }
            t = utc_from_local(date_from_parts(es, pb));
            es.sp = pb;
        }
        es.objs[o].pv = val_pack_num(t);
        return v_obj(o), true;
    }
    if id == 1001 { return v_num(host_now_ms(es)), true; }
    if id == 1002 { let s, ok = to_string(es, a0); if !ok { return v_undef(), false; } return v_num(date_parse(es, s)), true; }
    if id == 1003 {
        let pb = es.sp;
        for i in 7 {
            if i < argc { let n, ok2 = to_number(es, es.stack[ab + i]); if !ok2 { es.sp = pb; return v_undef(), false; } push(es, v_num(n)); }
            else if i == 2 { push(es, v_num(1.0)); } else { push(es, v_num(0.0)); }
        }
        let t = time_clip(date_from_parts(es, pb));
        es.sp = pb;
        return v_num(t), true;
    }
    if id == 1013 {
        let tv, ok = to_primitive(es, this, 2);
        if !ok { return v_undef(), false; }
        if tv.k == VK_NUM && !num_is_finite(tv.n) { return v_null(), true; }
        let m, ok2 = get(es, this, atom(es, "toISOString"));
        if !ok2 { return v_undef(), false; }
        return call0(es, m, this);
    }
    if id == 1046 {
        let hint, ok = to_string(es, a0);
        if !ok { return v_undef(), false; }
        var order: i64 = 1;
        if str_eq_ascii(es, hint, "number") { order = 2; }
        else if !str_eq_ascii(es, hint, "string") && !str_eq_ascii(es, hint, "default") { throw_type(es, "Invalid hint"); return v_undef(), false; }
        let t, ok2 = this_time(es, this);
        if !ok2 { return v_undef(), false; }
        if order == 2 { return v_num(t), true; }
        return v_str(date_string(es, t, 0)), true;
    }
    let t, ok = this_time(es, this);
    if !ok { return v_undef(), false; }
    if date_getter(id) { return v_num(date_get(id, t)), true; }
    match id {
        1012 => { let s, ok2 = date_iso(es, t); return v_str(s), ok2; },
        1014 => { return v_str(date_string(es, t, 0)), true; },
        1040 => { return v_str(date_string(es, t, 1)), true; },
        1041 => { return v_str(date_string(es, t, 2)), true; },
        1045 => { return v_str(date_string(es, t, 3)), true; },
        1042, 1043, 1044 => { return v_str(date_string(es, t, 4)), true; },
        1030 => {
            let n, ok2 = to_number(es, a0);
            var nt2 = trunc_f(n);
            if abs(n) > 8.64e15 || n != n { nt2 = 0.0 / 0.0; }
            es.objs[this.r].pv = val_pack_num(nt2);
            return v_num(nt2), true;
        },
        1031, 1032, 1033, 1034, 1035, 1036, 1037, 1061, 1062, 1063, 1064, 1065, 1066, 1067 => {
            let utc = id >= 1061;
            let part = if utc { id - 30 } else { id };
            let vb = es.sp;
            for i in argc { let n, ok2 = to_number(es, es.stack[ab + i]); if !ok2 { es.sp = vb; return v_undef(), false; } push(es, v_num(n)); }
            let nv = es.sp - vb;
            es.sp = vb;
            var vals: f64[8] = [0.0 / 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
            for i in min(nv, 8) { vals[i] = es.stack[vb + i].n; }
            var base = t;
            if !utc { base = local_from_utc(t); }
            if base != base { if part == 1031 { base = 0.0; } else { return v_num(base), true; } }
            let p = date_parts(base);
            var y = p.y as f64; var mo = p.mo as f64; var d = p.d as f64;
            var h = p.h as f64; var mi = p.mi as f64; var s = p.s as f64; var ms = p.ms as f64;
            if part == 1031 { y = vals[0]; if nv > 1 { mo = vals[1]; } if nv > 2 { d = vals[2]; } }
            if part == 1032 { mo = vals[0]; if nv > 1 { d = vals[1]; } }
            if part == 1033 { d = vals[0]; }
            if part == 1034 { h = vals[0]; if nv > 1 { mi = vals[1]; } if nv > 2 { s = vals[2]; } if nv > 3 { ms = vals[3]; } }
            if part == 1035 { mi = vals[0]; if nv > 1 { s = vals[1]; } if nv > 2 { ms = vals[2]; } }
            if part == 1036 { s = vals[0]; if nv > 1 { ms = vals[1]; } }
            if part == 1037 { ms = vals[0]; }
            let made = make_day_time(y, mo, d, h, mi, s, ms);
            let nt2 = if utc { time_clip(made) } else { utc_from_local(made) };
            es.objs[this.r].pv = val_pack_num(nt2);
            return v_num(nt2), true;
        },
        _ => { return v_undef(), true; },
    }
}

// ---------------------------------------------------------------------------
// BigInt

fn init_bigint(es: Es&) {
    P_BIGINT = obj_new(es, js_intrinsic(es, P_OBJECT), OC_PLAIN);
    let bi = def_ctor(es, "BigInt", 1301, 1, P_BIGINT);
    def_fn(es, P_BIGINT, "toString", 1302, 0);
    def_fn(es, P_BIGINT, "toLocaleString", 1303, 0);
    def_fn(es, P_BIGINT, "valueOf", 1304, 0);
    def_fn(es, bi, "asIntN", 1305, 2);
    def_fn(es, bi, "asUintN", 1306, 2);
    put_prop(es, P_BIGINT, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "BigInt")), PF_CONF);
}
