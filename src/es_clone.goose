// Structured clones of plain data. A walk over the value writes bytes, and a
// reader makes the copy from them, in the realm of the code that asks for it.
//
// The walk knows primitives, plain objects, class instances, arrays, Map, Set,
// Date, ArrayBuffer and typed arrays. It runs no code of the page: for a
// getter, a proxy or any other object it gives up, before anything can be seen
// from outside, and web/4-clone.js clones the value step by step.
//
// Both sides keep their own stack, so nesting has no limit. The reader checks
// all it reads: what it allocates is never more than a multiple of the bytes
// that are left.
import es_vm;
import es_typed;
import es_lib3;

const PACK_UNDEF: u8 = 0;
const PACK_NULL: u8 = 1;
const PACK_TRUE: u8 = 2;
const PACK_FALSE: u8 = 3;
const PACK_HOLE: u8 = 4;
const PACK_INT: u8 = 5;     // a whole number, its sign in the lowest bit
const PACK_NUM: u8 = 6;     // 8 bytes
const PACK_LATIN: u8 = 7;   // length, 1 byte for each unit
const PACK_TEXT: u8 = 8;    // length, 2 bytes for each unit
const PACK_BIG: u8 = 9;     // 8 bytes, signed
const PACK_BACK: u8 = 10;   // the number of an object that came before
const PACK_OBJECT: u8 = 11; // count, then keys and values
const PACK_ARRAY: u8 = 12;  // length, elements, then named properties as in an object
const PACK_SPARSE: u8 = 13; // length, count, indices and elements, then named properties
const PACK_MAP: u8 = 14;    // count, then keys and values
const PACK_SET: u8 = 15;    // count, then values
const PACK_DATE: u8 = 16;   // 8 bytes
const PACK_BUFFER: u8 = 17; // most it may hold + 1 or 0, length, its bytes
const PACK_VIEW: u8 = 18;   // kind, offset, length + 1 or 0 if it follows its buffer, then the buffer
const PACK_LONG: u8 = 19;   // the number of a string that stays outside of the bytes
// Only in a copy that is read before anything else runs, see copyPlain.
const PACK_STR: u8 = 20;    // the string itself
const PACK_SAME: u8 = 21;   // the buffer to copy from
// Strings from this length on are shared with the receiver.
const PACK_LONG_MIN: i64 = 256;

// What is left to do for an object. The two sides use the same steps.
const COPY_ELEMENTS: i64 = 0; // elements up to `end`, then COPY_NAMED
const COPY_INDICES: i64 = 1;  // elements of a sparse array
const COPY_NAMED: i64 = 2;    // the count of its named properties, then those
const COPY_FIELDS: i64 = 3;   // properties
const COPY_LISTED: i64 = 4;   // properties whose keys are in Packer.keys
const COPY_MAP: i64 = 5;
const COPY_MAP_VALUE: i64 = 6;
const COPY_SET: i64 = 7;
struct CloneStep { kind: i64, obj: i64, at: i64 = 0, end: i64 = 0, key: Val = Val {} }

// Numbers objects or keys in the order they are met.
struct NumberSlot { id: i32 = -1, number: i32 = 0 }
struct Numbered { count: i64 = 0, slots: NumberSlot[>..<] = [] }
fn numbered_slot(t: const Numbered&, id: i64) -> i64 {
    let mask = t.slots.len - 1;
    var at = ((((id as! u64) * 0x9E3779B97F4A7C15) >> 32) as! i64) & mask;
    while t.slots[at].id >= 0 && t.slots[at].id != id { at = (at + 1) & mask; }
    return at;
}
// The number of an id, or -1 if it is new and got the next one.
fn numbered(t: Numbered&, id: i64) -> i64 {
    if t.count * 2 >= t.slots.len {
        var old: NumberSlot[>..] = [];
        old.append(t.slots[..]);
        t.slots.clear();
        t.slots.resize(max(32, old.len * 4), NumberSlot {});
        for s in old { if s.id >= 0 { t.slots[numbered_slot(t, s.id)] = s; } }
    }
    let at = numbered_slot(t, id);
    if t.slots[at].id >= 0 { return t.slots[at].number; }
    t.slots[at] = NumberSlot { id: id as i32, number: t.count as i32 };
    t.count += 1;
    return -1;
}

root struct Packer {
    now: bool = false,        // read before anything else runs
    out: u8[>..] = [],
    seen: Numbered = Numbered {},
    names: Numbered = Numbered {},
    steps: CloneStep[>..] = [],
    keys: i64[>..] = [],
    protos: i64[>..] = [],    // prototypes of class instances, for the caller to judge
    shares: bool = false,     // the reader is in this process
    texts: i64[>..] = [],     // and gets the long strings apart
}
fn pack_num(p: Packer&, n: i64) {
    var u = n as! u64;
    while u >= 128 { p.out.push(((u & 127) | 128) as! u8); u = u >> 7; }
    p.out.push(u as! u8);
}
fn pack_bits(p: Packer&, u: u64) { for i in 8 { p.out.push(((u >> ((i * 8) as! u64)) & 255) as! u8); } }
fn pack_text(es: const Es&, p: Packer&, id: i64) {
    let s = es.strs[id];
    let units = es.units[s.start..s.start + s.len];
    var bits: u16 = 0;
    for u in units { bits |= u; }
    p.out.push(if bits < 256 { PACK_LATIN } else { PACK_TEXT });
    pack_num(p, s.len);
    let base = p.out.len;
    if bits < 256 {
        p.out.resize(base + s.len, 0);
        let to = p.out[base..base + s.len];
        for u, i in units { to[i] = u as! u8; }
        return;
    }
    p.out.resize(base + s.len * 2, 0);
    let to = p.out[base..base + s.len * 2];
    for u, i in units { to[i * 2] = (u & 255) as! u8; to[i * 2 + 1] = (u >> 8) as! u8; }
}
// A key is written once, and its number + 1 from then on.
fn pack_key(es: const Es&, p: Packer&, key: i64) {
    if p.now { pack_num(p, key); return; }
    let known = numbered(p.names, key);
    pack_num(p, known + 1);
    if known < 0 { pack_text(es, p, key); }
}
// Class instances are copied as plain objects, and platform objects are not.
// Only the prelude can tell which prototype is which.
fn pack_proto(es: const Es&, p: Packer&, proto: i64) -> bool {
    for i in p.protos.len { if p.protos[p.protos.len - 1 - i] == proto { return true; } }
    if p.protos.len == 64 { return false; }
    var o = proto;
    for _i in 64 {
        if o < 0 { p.protos.push(proto); return true; }
        if es.objs[o].cls == OC_PROXY { return false; }
        o = es.objs[o].proto;
    }
    return false;
}
// How many enumerable properties with a name it has, and whether some of them
// are indices, which come first in another order. -1: not for this walk.
fn pack_fields(es: const Es&, o: i64) -> i64, bool {
    var n: i64 = 0;
    var indices = false;
    var at: i64 = es.objs[o].first;
    while at >= 0 {
        let prop = es.props[at];
        at = prop.next;
        if key_is_sym(prop.key) {
            if unseen_key(es, prop.key) { return -1, false; }
            continue;
        }
        if (prop.flags & PF_ENUM) == 0 { continue; }
        if (prop.flags & PF_ACCESSOR) != 0 { return -1, false; }
        if str_index(es, prop.key) >= 0 { indices = true; }
        n += 1;
    }
    return n, indices;
}
// Its keys in order, for objects where that isn't the order of the properties:
// indices come first, by their size.
fn pack_list(es: Es&, p: Packer&, o: i64) -> i64, i64 {
    let mark = es.ktmp.len;
    let ob = es.objs[o];
    if el_compact(es, o) && es.els[ob.el_start] == PV_HOLE {
        for b in max(0, (ob.el_cap as i64) - 2) >> 1 {
            let at = (ob.el_start as i64) + 2 + (b << 1);
            let i = ((pv_r(es.els[at]) as! u32) as i64) - 1;
            if i >= 0 && i < ob.el_len && es.els[at + 1] != PV_HOLE { let key = index_atom(es, i); es.ktmp.push(key); }
        }
    } else { for i in ob.el_len as i64 { if el_get(es, o, i).k != VK_HOLE { let key = index_atom(es, i); es.ktmp.push(key); } } }
    for named in 2 {
        var at: i64 = ob.first;
        while at >= 0 {
            let prop = es.props[at];
            at = prop.next;
            if key_is_sym(prop.key) || (prop.flags & PF_ENUM) == 0 { continue; }
            if (str_index(es, prop.key) < 0) == (named == 1) { es.ktmp.push(prop.key); }
        }
        if named == 0 { sort_index_keys(es, mark); }
    }
    let from = p.keys.len;
    for i in mark..es.ktmp.len { p.keys.push(es.ktmp[i]); }
    es.ktmp.resize(mark);
    return from, p.keys.len;
}
fn pack_buffer(es: const Es&, p: Packer&, o: i64) -> bool {
    let known = numbered(p.seen, o);
    if known >= 0 { p.out.push(PACK_BACK); pack_num(p, known); return true; }
    if (buffer_flags(es, o) & (BF_DETACHED | BF_SHARED)) != 0 { return false; }
    let b = es.objs[o];
    if p.now { p.out.push(PACK_SAME); pack_num(p, o); return true; }
    p.out.push(PACK_BUFFER);
    pack_num(p, max(b.c, -1) + 1);
    pack_num(p, b.b);
    p.out.append(es.bytes[b.a..b.a + b.b]);
    return true;
}
// False when the walk has to give up.
fn pack_value(es: Es&, p: Packer&, v: Val) -> bool {
    if v.k == VK_NUM {
        if v.n >= -9007199254740991.0 && v.n <= 9007199254740991.0 {
            let n = v.n as! i64;
            if n == v.n && !is_neg_zero(v.n) {
                p.out.push(PACK_INT);
                pack_num(p, if n < 0 { -n * 2 - 1 } else { n * 2 });
                return true;
            }
        }
        p.out.push(PACK_NUM);
        pack_bits(p, val_pack_num(v.n));
        return true;
    }
    if v.k == VK_STR {
        if p.now { p.out.push(PACK_STR); pack_num(p, v.r); }
        else if p.shares && es.strs[v.r].len >= PACK_LONG_MIN { p.out.push(PACK_LONG); pack_num(p, p.texts.len); p.texts.push(v.r); }
        else { pack_text(es, p, v.r); }
        return true;
    }
    if v.k == VK_UNDEF { p.out.push(PACK_UNDEF); return true; }
    if v.k == VK_NULL { p.out.push(PACK_NULL); return true; }
    if v.k == VK_BOOL { p.out.push(if v.r != 0 { PACK_TRUE } else { PACK_FALSE }); return true; }
    if v.k == VK_HOLE { p.out.push(PACK_HOLE); return true; }
    if v.k == VK_BIG {
        let u = big_to_u64(es, v.r);
        if big_compare(es, big_of_u64(es, u, true).r, v.r) != 0 { return false; }
        p.out.push(PACK_BIG);
        pack_bits(p, u);
        return true;
    }
    if v.k != VK_OBJ { return false; }
    let o: i64 = v.r;
    let ob = es.objs[o];
    if ob.cls == OC_BUFFER { return pack_buffer(es, p, o); }
    let known = numbered(p.seen, o);
    if known >= 0 { p.out.push(PACK_BACK); pack_num(p, known); return true; }
    if ob.seed_idx != -1 || ob.callable { return false; }
    if ob.cls == OC_PLAIN {
        if ob.proto >= 0 && ob.proto != js_intrinsic(es, P_OBJECT) && !pack_proto(es, p, ob.proto) { return false; }
        let n, indices = pack_fields(es, o);
        if n < 0 { return false; }
        p.out.push(PACK_OBJECT);
        pack_num(p, n);
        if n == 0 { return true; }
        if indices {
            let from, to = pack_list(es, p, o);
            p.steps.push(CloneStep { kind: COPY_LISTED, obj: o, at: from, end: to });
        } else { p.steps.push(CloneStep { kind: COPY_FIELDS, obj: o, at: ob.first, end: n }); }
        return true;
    }
    if ob.cls == OC_ARRAY {
        if ob.c == WEAK_RECORDS { return false; }
        if ob.proto != js_intrinsic(es, P_ARRAY) && ob.proto >= 0 && !pack_proto(es, p, ob.proto) { return false; }
        let n, indices = pack_fields(es, o);
        if n < 0 { return false; }
        let gaps = el_compact(es, o) && es.els[ob.el_start] == PV_HOLE;
        if !indices && !gaps {
            p.out.push(PACK_ARRAY);
            pack_num(p, ob.el_len);
            p.steps.push(CloneStep { kind: COPY_ELEMENTS, obj: o, end: ob.el_len });
            return true;
        }
        let from, to = pack_list(es, p, o);
        var named = from;
        while named < to && str_index(es, p.keys[named]) >= 0 { named += 1; }
        p.out.push(PACK_SPARSE);
        pack_num(p, ob.el_len);
        pack_num(p, named - from);
        p.steps.push(CloneStep { kind: COPY_NAMED, obj: o });
        p.steps.push(CloneStep { kind: COPY_INDICES, obj: o, at: from, end: named });
        return true;
    }
    // The walk doesn't look at the properties of what follows, as they are not
    // copied. But the prelude marks its own objects with some that nobody sees.
    if ob.count > 0 { let n, _indices = pack_fields(es, o); if n < 0 { return false; } }
    if ob.cls == OC_MAP || ob.cls == OC_SET {
        let tab = es.maptabs[ob.a];
        p.out.push(if ob.cls == OC_MAP { PACK_MAP } else { PACK_SET });
        pack_num(p, tab.size);
        if tab.size > 0 { p.steps.push(CloneStep { kind: if ob.cls == OC_MAP { COPY_MAP } else { COPY_SET }, obj: o, at: tab.first, end: tab.size }); }
        return true;
    }
    if ob.cls == OC_DATE {
        p.out.push(PACK_DATE);
        pack_bits(p, val_pack_num(pv_num(ob.pv)));
        return true;
    }
    if ob.cls == OC_HOST {
        if typed_lost(es, o) { return false; }
        p.out.push(PACK_VIEW);
        pack_num(p, ob.a);
        pack_num(p, ob.c);
        pack_num(p, if ob.d < 0 { 0 } else { ob.d + 1 });
        return pack_buffer(es, p, ob.b);
    }
    return false;
}
// The entry `at` of a map or set, or the next one that is still in it.
fn pack_entry(es: const Es&, at: i64) -> i64 {
    var e = at;
    while !es.mapents[e].live { e = es.mapents[e].next; }
    return e;
}
// Does what the last step asks for until another step comes on top of it.
fn pack_step(es: Es&, p: Packer&) -> bool {
    let i = p.steps.len - 1;
    let o = p.steps[i].obj;
    while p.steps.len == i + 1 {
        let s = p.steps[i];
        var v = v_undef();
        match s.kind {
            COPY_ELEMENTS => {
                if s.at == s.end { p.steps[i].kind = COPY_NAMED; continue; }
                v = el_get(es, o, s.at);
                p.steps[i].at += 1;
            },
            COPY_NAMED => {
                let n, indices = pack_fields(es, o);
                if !indices {
                    pack_num(p, n);
                    p.steps[i] = CloneStep { kind: COPY_FIELDS, obj: o, at: es.objs[o].first, end: n };
                    continue;
                }
                var from, to = pack_list(es, p, o);
                while from < to && str_index(es, p.keys[from]) >= 0 { from += 1; }
                pack_num(p, to - from);
                p.steps[i] = CloneStep { kind: COPY_LISTED, obj: o, at: from, end: to };
                continue;
            },
            COPY_FIELDS => {
                if s.end == 0 { p.steps.pop(); return true; }
                var at = s.at;
                while key_is_sym(es.props[at].key) || (es.props[at].flags & PF_ENUM) == 0 { at = es.props[at].next; }
                pack_key(es, p, es.props[at].key);
                v = val_unpack(es.props[at].v);
                p.steps[i].at = es.props[at].next;
                p.steps[i].end -= 1;
            },
            COPY_LISTED, COPY_INDICES => {
                if s.at == s.end { p.steps.pop(); return true; }
                let key = p.keys[s.at];
                let index = if s.kind == COPY_INDICES { str_index(es, key) } else { -1 };
                if index >= 0 { pack_num(p, index); } else { pack_key(es, p, key); }
                let at = own_prop(es, o, key);
                v = if at >= 0 { val_unpack(es.props[at].v) } else { el_get(es, o, index) };
                p.steps[i].at += 1;
            },
            COPY_MAP, COPY_SET => {
                if s.end == 0 { p.steps.pop(); return true; }
                let at = pack_entry(es, s.at);
                v = val_unpack(es.mapents[at].key);
                if s.kind == COPY_MAP { p.steps[i].kind = COPY_MAP_VALUE; p.steps[i].at = at; }
                else { p.steps[i].at = es.mapents[at].next; p.steps[i].end -= 1; }
            },
            _ => { // COPY_MAP_VALUE
                v = val_unpack(es.mapents[s.at].v);
                p.steps[i].kind = COPY_MAP;
                p.steps[i].at = es.mapents[s.at].next;
                p.steps[i].end -= 1;
            },
        }
        if !pack_value(es, p, v) { return false; }
    }
    return true;
}
fn pack_all(es: Es&, p: Packer&, v: Val) -> bool {
    if !pack_value(es, p, v) { return false; }
    while p.steps.len > 0 { if !pack_step(es, p) { return false; } }
    return true;
}

root struct Unpacker {
    now: bool = false,
    b: u8[>..] = [],
    pos: i64 = 0,
    bad: bool = false,   // the bytes don't make a value
    full: bool = false,  // the page has no room for a buffer
    made: i64[>..] = [],
    keys: i64[>..] = [],
    texts: i64[>..] = [],
    steps: CloneStep[>..] = [],
}
fn unpack_num(u: Unpacker&) -> i64 {
    var n: u64 = 0;
    for i in 9 {
        if u.pos >= u.b.len { break; }
        let c = u.b[u.pos] as u64;
        u.pos += 1;
        n |= (c & 127) << ((i * 7) as! u64);
        if c < 128 { return n as! i64; }
    }
    u.bad = true;
    return 0;
}
// A count of things that take at least `size` bytes each.
fn unpack_count(u: Unpacker&, size: i64) -> i64 {
    let n = unpack_num(u);
    if n > (u.b.len - u.pos) / size { u.bad = true; return 0; }
    return n;
}
fn unpack_bits(u: Unpacker&) -> u64 {
    if u.pos + 8 > u.b.len { u.bad = true; return 0; }
    var n: u64 = 0;
    for i in 8 { n |= (u.b[u.pos + i] as u64) << ((i * 8) as! u64); }
    u.pos += 8;
    return n;
}
fn unpack_text(es: Es&, u: Unpacker&, tag: u8) -> i64 {
    let n = unpack_count(u, if tag == PACK_TEXT { 2 } else { 1 });
    if u.bad || n == 0 { return A_EMPTY; }
    if !text_fits(es, n) { u.bad = true; return A_EMPTY; }
    let start = es.units.len;
    es.units.resize(start + n, 0);
    let to = es.units[start..start + n];
    if tag == PACK_TEXT {
        for i in n { to[i] = u.b[u.pos + i * 2] | ((u.b[u.pos + i * 2 + 1] as u16) << 8); }
        u.pos += n * 2;
    } else {
        for c, i in u.b[u.pos..u.pos + n] { to[i] = c; }
        u.pos += n;
    }
    return js_tail(es, start);
}
fn unpack_key(es: Es&, u: Unpacker&) -> i64 {
    let n = unpack_num(u);
    if u.now { return n; }
    if n > 0 {
        if n > u.keys.len { u.bad = true; return A_EMPTY; }
        return u.keys[n - 1];
    }
    if u.bad || u.pos >= u.b.len { u.bad = true; return A_EMPTY; }
    let tag = u.b[u.pos];
    u.pos += 1;
    if tag != PACK_LATIN && tag != PACK_TEXT { u.bad = true; return A_EMPTY; }
    let key = intern(es, unpack_text(es, u, tag));
    u.keys.push(key);
    return key;
}
fn unpack_made(u: Unpacker&, o: i64) -> Val { u.made.push(o); return v_obj(o); }
fn unpack_proto(es: Es&, u: Unpacker&, key: i64) -> i64 {
    let proto = realm_proto(es, builtin_world(es), key);
    if proto < 0 { u.bad = true; }
    return proto;
}
fn unpack_back(u: Unpacker&) -> Val {
    let n = unpack_num(u);
    if n >= u.made.len { u.bad = true; return v_undef(); }
    return v_obj(u.made[n]);
}
fn unpack_buffer(es: Es&, u: Unpacker&, tag: u8) -> Val {
    let proto = unpack_proto(es, u, -100);
    if tag == PACK_SAME && u.now {
        let from = es.objs[unpack_num(u)];
        if !bytes_fit(es, from.b) { u.bad = true; u.full = true; return v_undef(); }
        let o = buffer_new(es, from.b, proto);
        buffer_copy(es, from.a, es.objs[o].a, from.b);
        if from.c >= 0 { es.objs[o].c = from.c; es.objs[o].d = 0; }
        return unpack_made(u, o);
    }
    let most = unpack_num(u) - 1;
    let n = unpack_count(u, 1);
    if tag != PACK_BUFFER || most >= 0 && (most < n || most > 2147483647) { u.bad = true; }
    if !u.bad && !bytes_fit(es, n) { u.bad = true; u.full = true; }
    if u.bad { return v_undef(); }
    let o = obj_new(es, proto, OC_BUFFER);
    es.objs[o].a = es.bytes.len;
    es.objs[o].b = n;
    if most >= 0 { es.objs[o].c = most; es.objs[o].d = 0; }
    es.bytes.append(u.b[u.pos..u.pos + n]);
    u.pos += n;
    return unpack_made(u, o);
}
// A value. An object is still empty: the steps for what is in it come on top.
fn unpack_value(es: Es&, u: Unpacker&) -> Val {
    if u.bad || u.pos >= u.b.len { u.bad = true; return v_undef(); }
    let tag = u.b[u.pos];
    u.pos += 1;
    match tag {
        PACK_UNDEF => { return v_undef(); },
        PACK_NULL => { return v_null(); },
        PACK_TRUE => { return v_bool(true); },
        PACK_FALSE => { return v_bool(false); },
        PACK_INT => {
            let n = unpack_num(u);
            return v_int(if (n & 1) != 0 { -(n >> 1) - 1 } else { n >> 1 });
        },
        PACK_NUM => { return v_num(f64_from(unpack_bits(u))); },
        PACK_LATIN, PACK_TEXT => { return v_str(unpack_text(es, u, tag)); },
        PACK_BIG => { return big_of_u64(es, unpack_bits(u), true); },
        PACK_BACK => { return unpack_back(u); },
        PACK_OBJECT => {
            let n = unpack_count(u, 2);
            let o = plain_obj(es);
            if n > 0 { u.steps.push(CloneStep { kind: COPY_FIELDS, obj: o, end: n }); }
            return unpack_made(u, o);
        },
        PACK_ARRAY => {
            let n = unpack_count(u, 1);
            let o = array_new(es);
            if n > 0 { el_reserve(es, o, n); es.objs[o].el_len = n as u32; }
            u.steps.push(CloneStep { kind: COPY_ELEMENTS, obj: o, end: n });
            return unpack_made(u, o);
        },
        PACK_SPARSE => {
            let len = unpack_num(u);
            let n = unpack_count(u, 2);
            if len > 4294967295 || n > len { u.bad = true; }
            if u.bad { return v_undef(); }
            let o = array_new(es);
            // From here on el_patch has room for all of them.
            if len >= n * 32 + 136 { el_repeat(es, o, len, v_hole()); }
            else if len > 0 {
                el_reserve(es, o, len);
                es.objs[o].el_len = len as u32;
            }
            u.steps.push(CloneStep { kind: COPY_NAMED, obj: o });
            u.steps.push(CloneStep { kind: COPY_INDICES, obj: o, end: n });
            return unpack_made(u, o);
        },
        PACK_MAP, PACK_SET => {
            let map = tag == PACK_MAP;
            let n = unpack_count(u, if map { 2 } else { 1 });
            let o = obj_new(es, js_intrinsic(es, if map { P_MAP } else { P_SET }), if map { OC_MAP } else { OC_SET });
            es.objs[o].a = map_new_tab(es);
            if n > 0 { u.steps.push(CloneStep { kind: if map { COPY_MAP } else { COPY_SET }, obj: o, end: n }); }
            return unpack_made(u, o);
        },
        PACK_DATE => {
            let t = f64_from(unpack_bits(u));
            if t == t && (abs(t) > 8640000000000000.0 || trunc_f(t) != t) { u.bad = true; }
            let o = obj_new(es, js_intrinsic(es, P_DATE), OC_DATE);
            es.objs[o].pv = val_pack_num(t);
            return unpack_made(u, o);
        },
        PACK_BUFFER, PACK_SAME => { return unpack_buffer(es, u, tag); },
        PACK_VIEW => {
            let kind = unpack_num(u);
            let offset = unpack_num(u);
            let len = unpack_num(u) - 1;
            if kind > TK_F16 { u.bad = true; return v_undef(); }
            let size = typed_size(kind);
            let proto = unpack_proto(es, u, -103 - kind);
            if u.bad || u.pos >= u.b.len || offset % size != 0 { u.bad = true; return v_undef(); }
            // The view has its number before the buffer, as in the walk.
            let place = u.made.len;
            u.made.push(-1);
            let next = u.b[u.pos];
            u.pos += 1;
            let held = if next == PACK_BACK { unpack_back(u) } else { unpack_buffer(es, u, next) };
            if u.bad || held.r < 0 || es.objs[held.r].cls != OC_BUFFER { u.bad = true; return v_undef(); }
            let buf: i64 = held.r;
            let room = es.objs[buf].b - offset;
            if room < 0 || (buffer_flags(es, buf) & BF_DETACHED) != 0 { u.bad = true; }
            if len < 0 && es.objs[buf].c < 0 || len > room / size { u.bad = true; }
            if u.bad { return v_undef(); }
            let o = typed_new(es, kind, buf, offset, len, proto);
            u.made[place] = o;
            return v_obj(o);
        },
        PACK_LONG => {
            let n = unpack_num(u);
            if n < u.texts.len { return v_str(u.texts[n]); }
        },
        PACK_STR => { if u.now { return v_str(unpack_num(u)); } },
        _ => {},
    }
    u.bad = true;
    return v_undef();
}
fn unpack_step(es: Es&, u: Unpacker&) {
    let i = u.steps.len - 1;
    let o = u.steps[i].obj;
    while u.steps.len == i + 1 && !u.bad {
        let s = u.steps[i];
        match s.kind {
            COPY_ELEMENTS => {
                if s.at == s.end { u.steps[i].kind = COPY_NAMED; continue; }
                u.steps[i].at += 1;
                if u.pos < u.b.len && u.b[u.pos] == PACK_HOLE { u.pos += 1; continue; }
                let v = unpack_value(es, u);
                es.els[es.objs[o].el_start + s.at] = val_pack(v);
            },
            COPY_INDICES => {
                if s.end == 0 { u.steps.pop(); return; }
                u.steps[i].end -= 1;
                let index = unpack_num(u);
                if index >= es.objs[o].el_len { u.bad = true; return; }
                el_set(es, o, index, unpack_value(es, u));
            },
            COPY_NAMED => {
                let n = unpack_count(u, 2);
                u.steps[i] = CloneStep { kind: COPY_FIELDS, obj: o, end: n };
            },
            COPY_FIELDS => {
                if s.end == 0 { u.steps.pop(); return; }
                u.steps[i].end -= 1;
                let key = unpack_key(es, u);
                if !u.now {
                    // Those of an array are elsewhere.
                    if es.objs[o].cls == OC_ARRAY && (key == A_LENGTH || str_index(es, key) >= 0) || own_prop(es, o, key) >= 0 { u.bad = true; }
                }
                if u.bad { return; }
                add_prop(es, o, key, unpack_value(es, u), PF_DEFAULT);
            },
            COPY_MAP => {
                if s.end == 0 { u.steps.pop(); return; }
                u.steps[i].kind = COPY_MAP_VALUE;
                u.steps[i].key = unpack_value(es, u);
            },
            COPY_MAP_VALUE => {
                u.steps[i].kind = COPY_MAP;
                u.steps[i].end -= 1;
                map_put(es, es.objs[o].a, s.key, unpack_value(es, u));
            },
            _ => { // COPY_SET
                if s.end == 0 { u.steps.pop(); return; }
                u.steps[i].end -= 1;
                let v = unpack_value(es, u);
                map_put(es, es.objs[o].a, v, v);
            },
        }
    }
}
const UNREADABLE: const u8[:] = "The data of a clone could not be read";
fn unpack_all(es: Es&, u: Unpacker&) -> Val, bool {
    let v = unpack_value(es, u);
    while u.steps.len > 0 && !u.bad { unpack_step(es, u); }
    if u.full { return v_undef(), throw_range(es, "Array buffer allocation failed"); }
    if u.bad || u.pos != u.b.len { return v_undef(), throw_type(es, UNREADABLE); }
    return v, true;
}
fn clone_protos(es: Es&, p: const Packer&, list: Val) {
    for proto in p.protos { el_push(es, list.r, v_obj(proto)); }
}
// The parts of web/4-clone.js that are not written in JavaScript.
fn native_clone(es: Es&, id: i64, ab: i64, argc: i64) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    if id == 1790 { // copyPlain(value, prototypes): its clone, or undefined if there is more to it. Lists the prototypes of class instances
        var p = Packer { now: true };
        if !pack_all(es, p, a0) { return v_undef(), true; }
        clone_protos(es, p, a1);
        var u = Unpacker { now: true };
        u.b.append(p.out[..]);
        let v, ok = unpack_all(es, u);
        return v, ok;
    }
    if id == 1791 { // packPlain(value, prototypes, moved, texts): a buffer with its bytes, or undefined. Objects in the list `moved` get only a number, long strings go to the list `texts`. Without `texts` the buffer holds those too, for another process
        let moved = arg(es, ab, argc, 2);
        let texts = arg(es, ab, argc, 3);
        var p = Packer { shares: texts.k == VK_OBJ };
        for i in es.objs[moved.r].el_len as i64 { let _n = numbered(p.seen, el_get(es, moved.r, i).r); }
        if !pack_all(es, p, a0) { return v_undef(), true; }
        clone_protos(es, p, a1);
        for s in p.texts { el_push(es, texts.r, v_str(s)); }
        let o = buffer_new(es, 0, realm_proto(es, builtin_world(es), -100));
        es.objs[o].b = p.out.len;
        es.bytes.append(p.out[..]);
        return v_obj(o), true;
    }
    // 1792: unpackPlain(buffer, moved, texts): what packPlain made the buffer of, with these objects for the moved ones
    var u = Unpacker {};
    if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_BUFFER { return v_undef(), throw_type(es, UNREADABLE); }
    let from = es.objs[a0.r];
    u.b.append(es.bytes[from.a..from.a + from.b]);
    for i in es.objs[a1.r].el_len as i64 { u.made.push(el_get(es, a1.r, i).r); }
    let texts = arg(es, ab, argc, 2);
    for i in es.objs[texts.r].el_len as i64 { u.texts.push(el_get(es, texts.r, i).r); }
    let v, ok = unpack_all(es, u);
    return v, ok;
}
