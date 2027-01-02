// Array buffers and their views. An OC_BUFFER's bytes are a region of
// es.bytes (a = start, b = length, c = maximum or -1, d = flags and
// capacity). An OC_HOST object is an integer-indexed view: a = element kind, b =
// buffer object, c = byte offset, d = length, or -1 when it follows its buffer.
// An OC_DATAVIEW has the same without a kind.
// The classes themselves are in web/1-typed.js.
import es_vm;
import binary;

const TK_U8: i64 = 0;
const TK_I8: i64 = 1;
const TK_U16: i64 = 2;
const TK_I16: i64 = 3;
const TK_U32: i64 = 4;
const TK_I32: i64 = 5;
const TK_F32: i64 = 6;
const TK_F64: i64 = 7;
const TK_U8C: i64 = 8;
const TK_I64: i64 = 9;
const TK_U64: i64 = 10;
const TK_F16: i64 = 11;

const BF_DETACHED: i64 = 1;
const BF_SHARED: i64 = 2;
const BF_KEEP: i64 = 4;      // may not be detached

fn buffer_capacity(o: Obj) -> i64 {
    // Resizable buffers reserve only the allocated bytes. Wasm memory
    // tracks its reserved region separately from any exported view.
    if o.d < 0 { return o.b; }
    if (o.d & BF_DETACHED) != 0 { return 0; }
    return max(o.b, o.d >> 8);
}

// Keep the capacity of a resizable JS buffer above its flag byte in d.
// The visible length (b) and the permitted maximum (c) are independent.
// Fixed buffers and views of Wasm memory need no extra capacity here.
fn buffer_flags(es: const Es&, o: i64) -> i64 { return max(0, es.objs[o].d) & 255; }
// Says no when the page has no room for it.
fn buffer_resize(es: Es&, o: i64, size: i64) -> bool {
    let v = es.objs[o];
    let capacity = buffer_capacity(v);
    var cap = capacity;
    if size > capacity {
        if v.a + capacity == es.bytes.len {
            // The arena already grows geometrically at its end.
            if !bytes_fit(es, size - capacity) { return false; }
            cap = size;
            bytes_grow_zero(es, size - capacity);
        } else {
            // Other buffers follow this one. Keep spare room for gradual
            // growth and let GC reclaim the old range at its next pass.
            cap = max(size, min(v.c, max(64, capacity + capacity / 2)));
            if !bytes_fit(es, cap) { cap = size; }
            if !bytes_fit(es, cap) { return false; }
            let at = es.bytes.len;
            bytes_grow_zero(es, cap);
            es.bytes[at..at + v.b].copy_from(es.bytes[v.a..v.a + v.b]);
            es.objs[o].a = at;
        }
    } else if size < v.b && size * 4 < capacity && capacity >= 65536 {
        cap = size;
        if v.a + capacity == es.bytes.len { es.bytes.resize(v.a + size); }
        // A tail shrink reduces gc_weight before the collector samples it.
        // Include large releases in the next command's page trim.
        if capacity - size >= 4194304 { es.gc_finish = true; }
    }
    // A formerly hidden suffix can contain data from before a shrink.
    let at = es.objs[o].a;
    for i in v.b..min(size, capacity) { es.bytes[at + i] = 0; }
    es.objs[o].d = (cap << 8) | (v.d & 255);
    es.objs[o].b = size;
    return true;
}
// Elements a view has now.
fn typed_len(es: const Es&, o: i64) -> i64 {
    let x = es.objs[o];
    let b = es.objs[x.b];
    if b.d >= 0 && (b.d & BF_DETACHED) != 0 { return 0; }
    let n = b.b;
    if x.d < 0 { if x.c > n { return 0; } return (n - x.c) / typed_size(x.a); }
    if x.c + x.d * typed_size(x.a) > n { return 0; }
    return x.d;
}
// Byte start, element count, kind, and element size in a single object/buffer read.
fn typed_span(es: const Es&, o: i64) -> i64, i64, i64, i64 {
    // One field at a time: a copy of both objects takes longer than the rest.
    let kind = es.objs[o].a;
    let buffer = es.objs[o].b;
    let from = es.objs[o].c;
    let count = es.objs[o].d;
    let flags = es.objs[buffer].d;
    let n = es.objs[buffer].b;
    let size = typed_size(kind);
    if flags >= 0 && (flags & BF_DETACHED) != 0 { return 0, 0, kind, size; }
    if count < 0 {
        if from > n { return 0, 0, kind, size; }
        return es.objs[buffer].a + from, (n - from) / size, kind, size;
    }
    if from + count * size > n { return 0, 0, kind, size; }
    return es.objs[buffer].a + from, count, kind, size;
}
// Original inherited %TypedArray%.prototype.length getter check, or -1 if overridden.
fn typed_plain_length(es: Es&, o: i64, site: i64) -> i64 {
    if es.objs[o].count != 0 || es.objs[o].seed_idx >= 0 { return -1; }
    let p = cached_proto_prop(es, site, es.objs[o].proto, A_LENGTH);
    if p >= 0 && (es.props[p].flags & PF_ACCESSOR) != 0 {
        let g = es.accessors[prop_access(es.props[p])].getter;
        if g >= 0 && es.objs[g].cls == OC_FUNC && es.tmpl_tier[es.objs[g].a] == -11 {
            return typed_len(es, o);
        }
    }
    return -1;
}
// Is all of it outside of its buffer?
fn typed_lost(es: const Es&, o: i64) -> bool {
    let x = es.objs[o];
    if (buffer_flags(es, x.b) & BF_DETACHED) != 0 { return true; }
    if x.d < 0 { return x.c > es.objs[x.b].b; }
    return x.c + x.d * typed_size(x.a) > es.objs[x.b].b;
}
fn typed_size(k: i64) -> i64 {
    if k == TK_U8 || k == TK_I8 || k == TK_U8C { return 1; }
    if k == TK_U16 || k == TK_I16 || k == TK_F16 { return 2; }
    if k == TK_U32 || k == TK_I32 || k == TK_F32 { return 4; }
    if k == TK_F64 || k == TK_I64 || k == TK_U64 { return 8; }
    return 1;
}
// Little-endian unsigned number at `at`.
fn bytes_load(es: const Es&, at: i64, n: i64, little: bool) -> u64 {
    var v: u64 = 0;
    for i in n {
        var j = n - 1 - i;
        if !little { j = i; }
        v = (v << 8) | (es.bytes[at + j] as u64);
    }
    return v;
}
// IEEE half precision, to the nearest and to even.
fn half_of(x: f64) -> u64 {
    let bits = f64_bits(x);
    let sign = (bits >> 48) & 32768;
    if x != x { return 32256; }
    var a = x;
    if a < 0.0 { a = -a; }
    if a >= 65520.0 { return sign | 31744; }
    // units in the last place of the result
    var ulp = 0.000000059604644775390625;
    var e: u64 = 0;
    while a >= ulp * 2048.0 { ulp = ulp * 2.0; e += 1; }
    let q = a / ulp;
    let f = floor(q);
    var n = f as! u64;
    if q - f > 0.5 || (q - f == 0.5 && (n & 1) == 1) { n += 1; }
    // a significand from 1024 on adds the first exponent bit by itself
    return sign | ((e << 10) + n);
}
fn half_to(u: u64) -> f64 {
    let e = (u >> 10) & 31;
    var m = (u & 1023) as f64;
    if e == 31 { if (u & 1023) != 0 { return 0.0 / 0.0; } m = 1.0 / 0.0; }
    else {
        if e != 0 { m += 1024.0; }
        m = m * 0.000000059604644775390625;
        var i = e;
        while i > 1 { m = m * 2.0; i -= 1; }
    }
    if (u & 32768) != 0 { return -m; }
    return m;
}
fn bytes_read(es: const Es&, at: i64, k: i64, little: bool) -> f64 {
    let n = typed_size(k);
    let u = bytes_load(es, at, n, little);
    if k == TK_F64 { return f64_from(u); }
    if k == TK_F32 { return binary::f32_of_bits(u as! u32) as f64; }
    if k == TK_F16 { return half_to(u); }
    if k == TK_U64 { return u as f64; }
    if k == TK_I64 {
        if (u >> 63) != 0 { return -((18446744073709551615 - u + 1) as f64); }
        return u as f64;
    }
    let i = u as! i64;
    if (k == TK_I8 || k == TK_I16 || k == TK_I32) && (i >> (n * 8 - 1)) != 0 { return (i - (1 << (n * 8))) as f64; }
    return i as f64;
}
fn bytes_write(es: Es&, at: i64, k: i64, x: f64, little: bool) {
    let n = typed_size(k);
    var u: u64 = 0;
    if k == TK_F64 { u = f64_bits(x); }
    else if k == TK_F32 { u = binary::bits_of_f32(x as! f32) as u64; }
    else if k == TK_F16 { u = half_of(x); }
    else if k == TK_U8C {
        var c = x;
        if !(c > 0.0) { c = 0.0; }
        if c > 255.0 { c = 255.0; }
        let f = floor(c);
        var i = f as! i64;
        if c - f > 0.5 || (c - f == 0.5 && (i & 1) == 1) { i += 1; }
        u = i as! u64;
    }
    else if n == 8 {
        // modulo 2^64, as far as a double tells
        let t = trunc_f(x);
        let hi = to_uint32(floor(t / 4294967296.0));
        let lo = to_uint32(t);
        u = ((hi as! u64) << 32) | (lo as! u64);
    }
    else { u = to_uint32(x) as! u64; }
    for i in n {
        var j = i;
        if !little { j = n - 1 - i; }
        es.bytes[at + j] = ((u >> ((i * 8) as! u64)) & 255) as! u8;
    }
}

fn bytes_store(es: Es&, at: i64, u: u64, little: bool) {
    for i in 8 {
        var j = i;
        if !little { j = 7 - i; }
        es.bytes[at + j] = ((u >> ((i * 8) as! u64)) & 255) as! u8;
    }
}
fn typed_read_num(es: const Es&, at: i64, k: i64) -> f64 {
    if k == TK_I64 || k == TK_U64 { return bytes_read(es, at, k, true); }
    return typed_load(es.bytes[..], at, k);
}
fn typed_load(bytes: const u8[:], at: i64, k: i64) -> f64 {
    match k {
        TK_U8, TK_U8C => { return bytes[at] as f64; },
        TK_I8 => { return ((bytes[at] as! i8) as i64) as f64; },
        TK_U16 => { return ((bytes[at] as i64) | ((bytes[at + 1] as i64) << 8)) as f64; },
        TK_I16 => {
            let u = (bytes[at] as i64) | ((bytes[at + 1] as i64) << 8);
            return (if u >= 32768 { u - 65536 } else { u }) as f64;
        },
        TK_U32 => {
            let u = (bytes[at] as u64) | ((bytes[at + 1] as u64) << 8) |
                ((bytes[at + 2] as u64) << 16) | ((bytes[at + 3] as u64) << 24);
            return u as f64;
        },
        TK_I32 => {
            let u = (bytes[at] as i64) | ((bytes[at + 1] as i64) << 8) |
                ((bytes[at + 2] as i64) << 16) | ((bytes[at + 3] as i64) << 24);
            return (if u >= 2147483648 { u - 4294967296 } else { u }) as f64;
        },
        TK_F32 => {
            let u = (bytes[at] as u32) | ((bytes[at + 1] as u32) << 8) |
                ((bytes[at + 2] as u32) << 16) | ((bytes[at + 3] as u32) << 24);
            return binary::f32_of_bits(u) as f64;
        },
        TK_F64 => {
            let u = (bytes[at] as u64) | ((bytes[at + 1] as u64) << 8) |
                ((bytes[at + 2] as u64) << 16) | ((bytes[at + 3] as u64) << 24) |
                ((bytes[at + 4] as u64) << 32) | ((bytes[at + 5] as u64) << 40) |
                ((bytes[at + 6] as u64) << 48) | ((bytes[at + 7] as u64) << 56);
            return f64_from(u);
        },
        TK_F16 => {
            let u = (bytes[at] as u64) | ((bytes[at + 1] as u64) << 8);
            return half_to(u);
        },
        _ => { return 0.0; },
    }
}
fn typed_write_num(es: Es&, at: i64, k: i64, x: f64) {
    if k == TK_I64 || k == TK_U64 { bytes_write(es, at, k, x, true); }
    else { typed_store(es.bytes[..], at, k, x); }
}
fn typed_store(bytes: u8[:], at: i64, k: i64, x: f64) {
    match k {
        TK_U8, TK_I8 => {
            bytes[at] = ((x as! i64) & 255) as! u8;
        },
        TK_U8C => {
            var c = x;
            if !(c > 0.0) { c = 0.0; }
            if c > 255.0 { c = 255.0; }
            let f = floor(c);
            var i = f as! i64;
            if c - f > 0.5 || (c - f == 0.5 && (i & 1) == 1) { i += 1; }
            bytes[at] = i as! u8;
        },
        TK_U16, TK_I16 => {
            let u = x as! i64;
            bytes[at] = (u & 255) as! u8;
            bytes[at + 1] = ((u >> 8) & 255) as! u8;
        },
        TK_U32, TK_I32 => {
            let u = x as! i64;
            bytes[at] = (u & 255) as! u8;
            bytes[at + 1] = ((u >> 8) & 255) as! u8;
            bytes[at + 2] = ((u >> 16) & 255) as! u8;
            bytes[at + 3] = ((u >> 24) & 255) as! u8;
        },
        TK_F32 => {
            let u = binary::bits_of_f32(x as! f32);
            bytes[at] = (u & 255) as! u8;
            bytes[at + 1] = ((u >> 8) & 255) as! u8;
            bytes[at + 2] = ((u >> 16) & 255) as! u8;
            bytes[at + 3] = ((u >> 24) & 255) as! u8;
        },
        TK_F64 => {
            let u = f64_bits(x);
            bytes[at] = (u & 255) as! u8;
            bytes[at + 1] = ((u >> 8) & 255) as! u8;
            bytes[at + 2] = ((u >> 16) & 255) as! u8;
            bytes[at + 3] = ((u >> 24) & 255) as! u8;
            bytes[at + 4] = ((u >> 32) & 255) as! u8;
            bytes[at + 5] = ((u >> 40) & 255) as! u8;
            bytes[at + 6] = ((u >> 48) & 255) as! u8;
            bytes[at + 7] = ((u >> 56) & 255) as! u8;
        },
        TK_F16 => {
            let u = half_of(x);
            bytes[at] = (u & 255) as! u8;
            bytes[at + 1] = ((u >> 8) & 255) as! u8;
        },
        _ => {},
    }
}
fn typed_at(es: const Es&, o: i64, i: i64) -> i64 {
    let x = es.objs[o];
    return es.objs[x.b].a + x.c + i * typed_size(x.a);
}
// A shared wrapper keeps its original buffer alive through the GC-traced
// payload. Only that original holds the host handle, if it has been sent.
fn shared_root(es: const Es&, buffer: i64) -> i64 {
    let v = es.objs[buffer].pv;
    if pv_k(v) == VK_OBJ { return pv_r(v); }
    return buffer;
}
fn shared_access(es: Es&, buffer: i64, at: i64, size: i64, write: bool) {
    if (buffer_flags(es, buffer) & BF_SHARED) == 0 { return; }
    let id = val_unpack(es.objs[shared_root(es, buffer)].pv);
    if id.k != VK_NUM { return; }
    var done: i64 = 0;
    while done < size {
        let n = min(size - done, 4096);
        host_shared(es, id.n as! i64, at + done, at + done - es.objs[buffer].a, n, write);
        done += n;
    }
}

// Element i of a view, undefined when out of range.
fn typed_get(es: Es&, o: i64, i: i64) -> Val {
    let base, len, kd, size = typed_span(es, o);
    if i < 0 || i >= len { return v_undef(); }
    let at = base + i * size;
    shared_access(es, es.objs[o].b, at, size, false);
    if kd == TK_I64 || kd == TK_U64 { return big_of_u64(es, bytes_load(es, at, 8, true), kd == TK_I64); }
    return v_num(typed_read_num(es, at, kd));
}
fn typed_put(es: Es&, o: i64, i: i64, x: f64) {
    let base, len, k, size = typed_span(es, o);
    if i < 0 || i >= len { return; }
    typed_write_num(es, base + i * size, k, x);
    shared_access(es, es.objs[o].b, base + i * size, size, true);
}

// ToBigInt: the r of the value.
recursive fn to_bigint(es: Es&, v: Val) -> i64, bool {
    let p, ok = to_primitive(es, v, 1);
    if !ok { return 0, false; }
    if p.k == VK_BIG { return p.r, true; }
    if p.k == VK_BOOL { if p.r != 0 { return BIG_ONE, true; } return BIG_ZERO, true; }
    if p.k == VK_STR {
        let b, whole = big_parse(es, p.r);
        if whole { return b, true; }
    }
    if p.k == VK_SYM { throw_type(es, "Cannot convert Symbol() to a BigInt"); return 0, false; }
    let s, ok2 = to_string(es, p);
    if !ok2 { return 0, false; }
    var m: u8[>..] = [];
    m.append("Cannot convert ");
    units_to_utf8(m, str_units(es, s));
    m.append(" to a BigInt");
    if p.k == VK_STR { throw_syntax(es, m[..]); } else { throw_type(es, m[..]); }
    return 0, false;
}
// The element a key names: -1 for other names; a number that cannot be an
// index names an element that is never there.
fn view_index(es: Es&, key: i64) -> i64 {
    if key_is_sym(key) { return -1; }
    let i = str_index(es, key);
    if i >= 0 { return i; }
    let s = es.strs[key];
    if s.len == 0 { return -1; }
    let c = es.units[s.start] as i64;
    if !((c >= '0' && c <= '9') || c == '-' || c == 'I' || c == 'N') { return -1; }
    if s.len == 2 && c == '-' && es.units[s.start + 1] as i64 == '0' { return 9007199254740991; }
    let x = units_to_num(str_units(es, key)); let n = num_to_str(es, x);
    if intern(es, n) == key { return 9007199254740991; }
    return -1;
}
// Forms, selects and documents have their parts as properties: what a node's
// property is when it is one of those, and whether it is.
const NODE_FORM: i64 = 1;
const NODE_SELECT: i64 = 2;
const NODE_DOC: i64 = 3;
fn node_hook(es: Es&, o: i64, name: const u8[:]) -> Val {
    let r = node_realm(es, es.objs[o].a);
    let h = es.realms[r].hooks;
    if h < 0 { return v_undef(); }
    let p = own_prop(es, h, atom(es, name));
    if p < 0 { return v_undef(); }
    return val_unpack(es.props[p].v);
}
fn node_could(es: Es&, o: i64, key: i64) -> bool {
    if key_is_sym(key) { return false; }
    if str_index(es, key) >= 0 { return es.objs[o].b != NODE_DOC; }
    return es.objs[o].b != NODE_SELECT && es.names_used.contains(key);
}
recursive fn node_named(es: Es&, o: i64, key: i64) -> Val, bool, bool {
    if !node_could(es, o, key) { return v_undef(), false, true; }
    let f = node_hook(es, o, "named");
    if f.k != VK_OBJ { return v_undef(), false, true; }
    let v, ok = call2(es, f, v_undef(), v_obj(o), v_str(key));
    return v, !ok || v.k != VK_UNDEF, ok;
}
recursive fn node_named_set(es: Es&, o: i64, key: i64, v: Val) -> bool, bool {
    if !node_could(es, o, key) { return false, true; }
    let idx = str_index(es, key);
    if es.objs[o].b == NODE_SELECT {
        if idx < 0 { return false, true; }
        let f = node_hook(es, o, "namedSet");
        if f.k != VK_OBJ { return false, true; }
        let _r, ok = call3(es, f, v_undef(), v_obj(o), v_str(key), v);
        return true, ok;
    }
    if idx >= 0 {
        // Indexed getter without setter (e.g. HTMLFormElement).
        es.set_failed = true;
        return true, true;
    }
    // Named getter without setter (HTMLFormElement, Document): per WebIDL
    // [[Set]] step 2, fall through to OrdinarySet with OrdinaryGetOwnProperty
    // so shadowed prototype setters (e.g. form.method = "post") still run.
    return false, true;
}
recursive fn node_names(es: Es&, o: i64, enum_only: bool) {
    let f = node_hook(es, o, "namedKeys");
    if f.k != VK_OBJ { return; }
    let l, ok = call2(es, f, v_undef(), v_obj(o), v_bool(enum_only));
    if !ok || l.k != VK_OBJ { return; }
    for i in es.objs[l.r].el_len { let k = el_get(es, l.r, i); let a = intern(es, k.r); es.ktmp.push(a); }
}
// Property hooks of views: value, handled?, no exception?
fn host_get(es: Es&, o: i64, key: i64, receiver: Val) -> Val, bool, bool {
    if key_is_sym(key) { return v_undef(), false, true; }
    if key == A_LENGTH {
        // Unlike an Array, a view inherits length. Only the original
        // getter applied to the view itself can read its size directly.
        if receiver.k == VK_OBJ && receiver.r == o {
            let n = typed_plain_length(es, o, o);
            if n >= 0 { return v_int(n), true, true; }
        }
        return v_undef(), false, true;
    }
    let i = view_index(es, key);
    if i < 0 { return v_undef(), false, true; }
    return typed_get(es, o, i), true, true;
}
recursive fn host_set(es: Es&, o: i64, key: i64, v: Val, receiver: Val) -> bool, bool {
    if key_is_sym(key) { return false, true; }
    let i = view_index(es, key);
    if i < 0 { return false, true; }
    if es.objs[o].a == TK_I64 || es.objs[o].a == TK_U64 {
        let b, ok = to_bigint(es, v);
        if !ok { return true, false; }
        if i < typed_len(es, o) {
            let at = typed_at(es, o, i);
            bytes_store(es, at, big_to_u64(es, b), true);
            shared_access(es, es.objs[o].b, at, 8, true);
        }
        return true, true;
    }
    let n, ok = to_number(es, v);
    if !ok { return true, false; }
    typed_put(es, o, i, n);
    return true, true;
}
fn host_has_own(es: Es&, o: i64, key: i64) -> bool {
    if key_is_sym(key) { return false; }
    let i = str_index(es, key);
    return i >= 0 && i < typed_len(es, o);
}
fn host_own_keys(es: Es&, o: i64) {
    for i in typed_len(es, o) { let k = index_atom(es, i); es.ktmp.push(k); }
}

fn buffer_new(es: Es&, n: i64, proto: i64) -> i64 {
    let o = obj_new(es, proto, OC_BUFFER);
    es.objs[o].a = es.bytes.len;
    es.objs[o].b = n;
    bytes_grow_zero(es, n);
    return o;
}
// All buffers share es.bytes. Scripts can give their views properties of their
// own that say any `buffer`, `byteOffset` and `byteLength`.
fn buffer_has(es: const Es&, buffer: Val, at: f64, n: f64) -> bool {
    if buffer.k != VK_OBJ || es.objs[buffer.r].cls != OC_BUFFER { return false; }
    return n == 0.0 || at >= 0.0 && n > 0.0 && at + n <= (es.objs[buffer.r].b as f64);
}
fn buffer_copy(es: Es&, from: i64, to: i64, n: i64) {
    if n <= 0 || from == to { return; }
    if to + n <= from || from + n <= to {
        es.bytes[to..to + n].copy_from(es.bytes[from..from + n]);
    } else if from < to {
        for i in n { es.bytes[to + n - 1 - i] = es.bytes[from + n - 1 - i]; }
    } else {
        for i in n { es.bytes[to + i] = es.bytes[from + i]; }
    }
}
fn typed_new(es: Es&, kind: i64, buf: i64, offset: i64, length: i64, proto: i64) -> i64 {
    let o = obj_new(es, proto, OC_HOST);
    es.objs[o].a = kind;
    es.objs[o].b = buf;
    es.objs[o].c = offset;
    es.objs[o].d = length;
    return o;
}
fn f64_bits_to_i64_fast(bits: u64) -> i64 {
    if bits < 0x3FF0000000000000 { return 0; }
    if bits < 0x4330000000000000 {
        return (((bits & 0xFFFFFFFFFFFFF) | 0x10000000000000) >> (1075 - (bits >> 52))) as! i64;
    }
    return f64_from(bits) as! i64;
}
// Bulk write of n pre-verified packed VK_NUM values from es.els[els_start..] into es.bytes[at..].
fn typed_write_els_verified(es: Es&, at: i64, kind: i64, els_start: i64, n: i64) -> bool {
    if n <= 0 { return true; }
    let els = es.els[els_start..els_start + n];
    match kind {
        TK_U8, TK_I8 => {
            let dst = es.bytes[at..at + n];
            for i in n {
                dst[i] = (f64_bits_to_i64_fast(els[i]) & 255) as! u8;
            }
            return true;
        },
        TK_U8C => {
            let dst = es.bytes[at..at + n];
            for i in n {
                var c = f64_from(els[i]);
                if !(c > 0.0) { c = 0.0; }
                if c > 255.0 { c = 255.0; }
                let f = floor(c);
                var iv = f as! i64;
                if c - f > 0.5 || (c - f == 0.5 && (iv & 1) == 1) { iv += 1; }
                dst[i] = iv as! u8;
            }
            return true;
        },
        TK_U16, TK_I16 => {
            let dst = es.bytes[at..at + n * 2];
            var i: i64 = 0;
            while i + 4 <= n {
                let u0 = f64_bits_to_i64_fast(els[i]);
                let u1 = f64_bits_to_i64_fast(els[i + 1]);
                let u2 = f64_bits_to_i64_fast(els[i + 2]);
                let u3 = f64_bits_to_i64_fast(els[i + 3]);
                let p = i * 2;
                let d = dst[p..p + 8];
                d[0] = (u0 & 255) as! u8; d[1] = ((u0 >> 8) & 255) as! u8;
                d[2] = (u1 & 255) as! u8; d[3] = ((u1 >> 8) & 255) as! u8;
                d[4] = (u2 & 255) as! u8; d[5] = ((u2 >> 8) & 255) as! u8;
                d[6] = (u3 & 255) as! u8; d[7] = ((u3 >> 8) & 255) as! u8;
                i += 4;
            }
            while i < n {
                let u = f64_bits_to_i64_fast(els[i]);
                dst[i * 2] = (u & 255) as! u8;
                dst[i * 2 + 1] = ((u >> 8) & 255) as! u8;
                i += 1;
            }
            return true;
        },
        TK_U32, TK_I32 => {
            let dst = es.bytes[at..at + n * 4];
            for i in n {
                let u = f64_bits_to_i64_fast(els[i]);
                let p = i * 4;
                let d = dst[p..p + 4];
                d[0] = (u & 255) as! u8;
                d[1] = ((u >> 8) & 255) as! u8;
                d[2] = ((u >> 16) & 255) as! u8;
                d[3] = ((u >> 24) & 255) as! u8;
            }
            return true;
        },
        TK_F32 => {
            let dst = es.bytes[at..at + n * 4];
            for i in n {
                let u = binary::bits_of_f32(f64_from(els[i]) as! f32);
                let p = i * 4;
                let d = dst[p..p + 4];
                d[0] = (u & 255) as! u8;
                d[1] = ((u >> 8) & 255) as! u8;
                d[2] = ((u >> 16) & 255) as! u8;
                d[3] = ((u >> 24) & 255) as! u8;
            }
            return true;
        },
        TK_F64 => {
            let dst = es.bytes[at..at + n * 8];
            for i in n {
                let u = els[i];
                let p = i * 8;
                let d = dst[p..p + 8];
                d[0] = (u & 255) as! u8;
                d[1] = ((u >> 8) & 255) as! u8;
                d[2] = ((u >> 16) & 255) as! u8;
                d[3] = ((u >> 24) & 255) as! u8;
                d[4] = ((u >> 32) & 255) as! u8;
                d[5] = ((u >> 40) & 255) as! u8;
                d[6] = ((u >> 48) & 255) as! u8;
                d[7] = ((u >> 56) & 255) as! u8;
            }
            return true;
        },
        TK_F16 => {
            let dst = es.bytes[at..at + n * 2];
            for i in n {
                let u = half_of(f64_from(els[i]));
                dst[i * 2] = (u & 255) as! u8;
                dst[i * 2 + 1] = ((u >> 8) & 255) as! u8;
            }
            return true;
        },
        _ => { return false; },
    }
}
// Single-pass verified bulk write of n packed VK_NUM values from es.els[els_start..]
// into es.bytes[at..]. Returns false if any element is not a packed number.
fn typed_write_els_checked(es: Es&, at: i64, kind: i64, els_start: i64, n: i64) -> bool {
    if n <= 0 { return true; }
    let els = es.els[els_start..els_start + n];
    var hi: u64 = 0;
    for u in els { if u > hi { hi = u; } }
    if hi >= PV_TAG { return false; }
    return typed_write_els_verified(es, at, kind, els_start, n);
}
// Copy count primitive items from a packed Array into a TypedArray at offset.
// Returns false if any hole, accessor, custom prototype or value conversion hook is possible.
fn typed_copy_from(es: Es&, dst: Val, src: Val, offset: i64, count: i64) -> bool {
    if dst.k != VK_OBJ || es.objs[dst.r].cls != OC_HOST || src.k != VK_OBJ || es.objs[src.r].cls != OC_ARRAY { return false; }
    if (buffer_flags(es, es.objs[dst.r].b) & BF_SHARED) != 0 { return false; }
    if offset < 0 || count < 0 { return false; }
    let a = es.objs[src.r];
    if count > (a.el_len as i64) || a.el_len > a.el_cap { return false; }
    if a.proto != P_ARRAY || !plain_array_prototypes(es) { return false; }
    if (a.count > 0 || a.seed_idx >= 0) && indexed_properties(es, src.r) { return false; }
    let base, len, kind, size = typed_span(es, dst.r);
    if typed_lost(es, dst.r) || offset + count > len { return false; }
    if count == 0 { return true; }
    let start: i64 = a.el_start;
    let els = es.els[start..start + count];
    if kind == TK_I64 || kind == TK_U64 {
        for u in els { if u < PV_TAG || ((u >> 32) & 0xFFFF) != VK_BIG { return false; } }
        for i in count {
            let u = big_to_u64(es, pv_r(es.els[start + i]));
            bytes_store(es, base + (offset + i) * 8, u, true);
        }
        return true;
    }
    var hi: u64 = 0;
    for u in els { if u > hi { hi = u; } }
    if hi >= PV_TAG { return false; }
    return typed_write_els_verified(es, base + offset * size, kind, start, count);
}
// Reading a packed array of numbers needs no observable calls, so it is
// already the snapshot required by IterableToList. Bail out before publishing
// any objects for accessors, custom iteration, holes and values with conversion hooks.
fn typed_numbers(es: Es&, src: Val, kind: i64, proto: i64, buffer_proto: i64) -> Val {
    if src.k != VK_OBJ || es.objs[src.r].cls != OC_ARRAY || kind == TK_I64 || kind == TK_U64 { return v_undef(); }
    let a = es.objs[src.r];
    let n: i64 = a.el_len;
    let size = typed_size(kind);
    if n > a.el_cap || n * size > 2147483647 || !array_iter_pristine(es, src.r) { return v_undef(); }
    let next = own_prop(es, P_ARRAY_ITER, A_NEXT);
    if next < 0 || es.props[next].v != pv_tag(VK_OBJ, NATIVE_ITER_NEXT_OBJ as i32) { return v_undef(); }
    let start: i64 = a.el_start;
    if n > 0 {
        let els = es.els[start..start + n];
        var hi: u64 = 0;
        for u in els { if u > hi { hi = u; } }
        if hi >= PV_TAG { return v_undef(); }
    }
    let byte_start = es.bytes.len;
    let byte_len = n * size;
    if !bytes_fit(es, byte_len) { return v_undef(); }
    bytes_grow_zero(es, byte_len);
    if !typed_write_els_verified(es, byte_start, kind, start, n) {
        es.bytes.resize(byte_start);
        return v_undef();
    }
    let buf = obj_new(es, buffer_proto, OC_BUFFER);
    es.objs[buf].a = byte_start;
    es.objs[buf].b = byte_len;
    return v_obj(typed_new(es, kind, buf, 0, n, proto));
}
fn typed_copy_within(es: Es&, view: Val, tv: Val, sv: Val, ev: Val) -> Val {
    if view.k != VK_OBJ || es.objs[view.r].cls != OC_HOST || typed_lost(es, view.r) { return v_bool(false); }
    if (buffer_flags(es, es.objs[view.r].b) & BF_SHARED) != 0 { return v_bool(false); }
    if tv.k != VK_NUM || sv.k != VK_NUM || (ev.k != VK_UNDEF && ev.k != VK_NUM) { return v_bool(false); }
    let x = es.objs[view.r];
    let len = typed_len(es, view.r);
    let ti = tv.n as! i64;
    let si = sv.n as! i64;
    let ei = if ev.k == VK_UNDEF { len } else { ev.n as! i64 };
    if (ti as f64) != tv.n || (si as f64) != sv.n || (ev.k == VK_NUM && (ei as f64) != ev.n) { return v_bool(false); }
    let to = if ti < 0 { max(len + ti, 0) } else { min(ti, len) };
    let from = if si < 0 { max(len + si, 0) } else { min(si, len) };
    let fin = if ei < 0 { max(len + ei, 0) } else { min(ei, len) };
    let count = min(fin - from, len - to);
    if count > 0 {
        let size = typed_size(x.a);
        let base = es.objs[x.b].a + x.c;
        buffer_copy(es, base + from * size, base + to * size, count * size);
    }
    return v_bool(true);
}
// Bytes a DataView has now, -1 when its place in the buffer is gone.
fn dataview_len(es: const Es&, o: i64) -> i64 {
    let x = es.objs[o];
    let b = es.objs[x.b];
    if b.d >= 0 && (b.d & BF_DETACHED) != 0 { return -1; }
    if x.d < 0 { return max(b.b - x.c, -1); }
    return if x.c + x.d > b.b { -1 } else { x.d };
}
const DATAVIEW_GET: i64 = 1320; // + the element kind
const DATAVIEW_SET: i64 = 1336;
const DATAVIEW_BUFFER: i64 = 1352;
const DATAVIEW_OFFSET: i64 = 1353;
const DATAVIEW_LENGTH: i64 = 1354;
// DataView.prototype.getInt8(offset, little) and setInt8(offset, value, little),
// and the others. Converting an argument can run page code, which can resize or
// detach the buffer, so its place and length are read after that.
recursive fn native_dataview(es: Es&, id: i64, this: Val, ab: i64, argc: i64) -> Val, bool {
    if this.k != VK_OBJ || es.objs[this.r].cls != OC_DATAVIEW { return v_undef(), throw_type(es, "Receiver is not a DataView"); }
    if id == DATAVIEW_BUFFER { return v_obj(es.objs[this.r].b), true; }
    if id == DATAVIEW_OFFSET {
        if dataview_len(es, this.r) < 0 { return v_undef(), throw_type(es, "Cannot perform DataView.prototype.byteOffset on a detached ArrayBuffer"); }
        return v_int(es.objs[this.r].c), true;
    }
    if id == DATAVIEW_LENGTH {
        let n = dataview_len(es, this.r);
        if n < 0 { return v_undef(), throw_type(es, "Cannot perform DataView.prototype.byteLength on a detached ArrayBuffer"); }
        return v_int(n), true;
    }
    let set = id >= DATAVIEW_SET;
    let kind = id - (if set { DATAVIEW_SET } else { DATAVIEW_GET });
    let big = kind == TK_I64 || kind == TK_U64;
    let a0 = arg(es, ab, argc, 0);
    var index = 0.0;
    if a0.k != VK_UNDEF {
        let n, ok = to_number(es, a0);
        if !ok { return v_undef(), false; }
        if n == n { index = trunc_f(n); }
        if index < 0.0 || index > 9007199254740991.0 { return v_undef(), throw_range(es, "Invalid DataView offset"); }
    }
    var x = 0.0;
    var bits: u64 = 0;
    if set {
        let a1 = arg(es, ab, argc, 1);
        if big {
            let b, ok = to_bigint(es, a1);
            if !ok { return v_undef(), false; }
            bits = big_to_u64(es, b);
        } else {
            let n, ok = to_number(es, a1);
            if !ok { return v_undef(), false; }
            // The NaN of a conversion can have its sign set.
            x = if n == n { n } else { f64_from(0x7FF8000000000000) };
        }
    }
    let little = truthy(es, arg(es, ab, argc, if set { 2 } else { 1 }));
    let len = dataview_len(es, this.r);
    if len < 0 { return v_undef(), throw_type(es, "Cannot perform the operation on a detached ArrayBuffer"); }
    let i = index as! i64;
    if i + typed_size(kind) > len { return v_undef(), throw_range(es, "Offset is outside the bounds of the DataView"); }
    let view = es.objs[this.r];
    let at = es.objs[view.b].a + view.c + i;
    if set {
        if big { bytes_store(es, at, bits, little); }
        else { bytes_write(es, at, kind, x, little); }
        shared_access(es, view.b, at, typed_size(kind), true);
        return v_undef(), true;
    }
    shared_access(es, view.b, at, typed_size(kind), false);
    if big { return big_of_u64(es, bytes_load(es, at, 8, little), kind == TK_I64), true; }
    return v_num(bytes_read(es, at, kind, little)), true;
}
// ---- bytes as text, for the methods of Uint8Array (web/1-z-lang.js)
const BYTES_BASE64: i64 = 0;
const BYTES_BASE64URL: i64 = 1;
const BYTES_HEX: i64 = 2;
fn base64_digit(c: u16, url: bool) -> i64 {
    if c >= 'A' && c <= 'Z' { return c as i64 - 'A'; }
    if c >= 'a' && c <= 'z' { return c as i64 - 'a' + 26; }
    if c >= '0' && c <= '9' { return c as i64 - '0' + 52; }
    if url { if c == '-' { return 62; } if c == '_' { return 63; } return -1; }
    if c == '+' { return 62; }
    if c == '/' { return 63; }
    return -1;
}
// The whole chunks at the start of a text, as one unit for each byte. Returns
// the units read: up to the first that is no digit.
fn base64_units(es: const Es&, s: i64, out: u16[>..]&) -> i64 {
    let st = es.strs[s];
    let text = es.units[st.start..st.start + st.len];
    out.resize(text.len / 4 * 3, 0);
    var n: i64 = 0;
    while (n + 1) * 4 <= text.len {
        let v = base64_digit(text[n * 4], false) << 18 | base64_digit(text[n * 4 + 1], false) << 12 |
            base64_digit(text[n * 4 + 2], false) << 6 | base64_digit(text[n * 4 + 3], false);
        if v < 0 { break; }
        out[n * 3] = (v >> 16) as! u16;
        out[n * 3 + 1] = ((v >> 8) & 255) as! u16;
        out[n * 3 + 2] = (v & 255) as! u16;
        n += 1;
    }
    out.resize(n * 3);
    return n * 4;
}
fn hex_digit_of(c: u16) -> i64 {
    if c >= '0' && c <= '9' { return c as i64 - '0'; }
    let low = c | 32;
    if low >= 'a' && low <= 'f' { return low as i64 - 'a' + 10; }
    return -1;
}
fn base64_blank(text: const u16[:], from: i64) -> i64 {
    var i = from;
    while i < text.len && (text[i] == ' ' || text[i] == 9 || text[i] == 10 || text[i] == 12 || text[i] == 13) { i += 1; }
    return i;
}
// FromBase64 of the standard. The bytes before a mistake are written too.
// Returns the units read, the bytes written and whether the text was right.
fn base64_read(text: const u16[:], dst: u8[:], url: bool, strict: bool, partial: bool) -> i64, i64, bool {
    if dst.len == 0 { return 0, 0, true; }
    var read: i64 = 0; // up to the end of the last whole chunk
    var n: i64 = 0;
    var i: i64 = 0;
    var acc: i64 = 0;
    var have: i64 = 0;
    loop {
        // Most text is whole chunks without spaces.
        while have == 0 && i + 4 <= text.len && n + 3 <= dst.len {
            let a = base64_digit(text[i], url);
            let b = base64_digit(text[i + 1], url);
            let c = base64_digit(text[i + 2], url);
            let d = base64_digit(text[i + 3], url);
            if (a | b | c | d) < 0 { break; }
            let v = a << 18 | b << 12 | c << 6 | d;
            dst[n] = (v >> 16) as! u8;
            dst[n + 1] = ((v >> 8) & 255) as! u8;
            dst[n + 2] = (v & 255) as! u8;
            n += 3;
            i += 4;
            read = i;
            if n == dst.len { return read, n, true; }
        }
        i = base64_blank(text, i);
        if i >= text.len {
            if have == 0 { return text.len, n, true; }
            if partial { return read, n, true; }
            if strict || have == 1 { return read, n, false; }
            break;
        }
        let c = text[i];
        i += 1;
        if c == '=' {
            if have < 2 { return read, n, false; }
            i = base64_blank(text, i);
            if have == 2 {
                if i >= text.len { return read, n, partial; }
                if text[i] != '=' { return read, n, false; }
                i = base64_blank(text, i + 1);
            }
            if i < text.len { return read, n, false; }
            // Bits that no byte takes
            if strict && (acc & (if have == 2 { 15 } else { 3 })) != 0 { return read, n, false; }
            break;
        }
        let d = base64_digit(c, url);
        if d < 0 { return read, n, false; }
        let room = dst.len - n;
        if room == 1 && have == 2 || room == 2 && have == 3 { return read, n, true; }
        acc = acc << 6 | d;
        have += 1;
        if have == 4 {
            dst[n] = ((acc >> 16) & 255) as! u8;
            dst[n + 1] = ((acc >> 8) & 255) as! u8;
            dst[n + 2] = (acc & 255) as! u8;
            n += 3;
            acc = 0;
            have = 0;
            read = i;
            if n == dst.len { return read, n, true; }
        }
    }
    // The last chunk, of two or three digits
    acc = acc << (6 * (4 - have));
    dst[n] = ((acc >> 16) & 255) as! u8;
    n += 1;
    if have == 3 { dst[n] = ((acc >> 8) & 255) as! u8; n += 1; }
    return text.len, n, true;
}
fn hex_read(text: const u16[:], dst: u8[:]) -> i64, i64, bool {
    if text.len % 2 != 0 { return 0, 0, false; }
    var n: i64 = 0;
    while n < dst.len && n * 2 < text.len {
        let v = hex_digit_of(text[n * 2]) << 4 | hex_digit_of(text[n * 2 + 1]);
        if v < 0 { return n * 2, n, false; }
        dst[n] = v as! u8;
        n += 1;
    }
    return n * 2, n, true;
}
fn bytes_from_units(text: const u16[:], dst: u8[:], how: i64, strict: bool, partial: bool) -> i64, i64, bool {
    if how == BYTES_HEX { let r, w, ok = hex_read(text, dst); return r, w, ok; }
    let r, w, ok = base64_read(text, dst, how == BYTES_BASE64URL, strict, partial);
    return r, w, ok;
}
fn bytes_to_text(es: Es&, view: i64, how: i64, bare: bool) -> Val, bool {
    let from, n, _, _ = typed_span(es, view);
    if n > 0 { shared_access(es, es.objs[view].b, from, n, false); }
    let src = es.bytes[from..from + n];
    let u0 = es.units.len;
    if how == BYTES_HEX {
        let hex = "0123456789abcdef";
        if !text_fits(es, n * 2) { return v_undef(), throw_length(es); }
        es.units.resize(u0 + n * 2, 0);
        let out = es.units[u0..u0 + n * 2];
        for i in n { out[i * 2] = hex[src[i] >> 4]; out[i * 2 + 1] = hex[src[i] & 15]; }
        return fresh_text_result(es, js_tail(es, u0)), true;
    }
    let digits = if how == BYTES_BASE64URL { "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" }
        else { "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/" };
    let whole = n / 3;
    let rest = n % 3;
    let tail = if rest == 0 { 0 } else if bare { rest + 1 } else { 4 };
    if !text_fits(es, whole * 4 + tail) { return v_undef(), throw_length(es); }
    es.units.resize(u0 + whole * 4 + tail, '=');
    let out = es.units[u0..u0 + whole * 4 + tail];
    for i in whole {
        let v = (src[i * 3] as i64) << 16 | (src[i * 3 + 1] as i64) << 8 | src[i * 3 + 2] as i64;
        out[i * 4] = digits[v >> 18];
        out[i * 4 + 1] = digits[(v >> 12) & 63];
        out[i * 4 + 2] = digits[(v >> 6) & 63];
        out[i * 4 + 3] = digits[v & 63];
    }
    if rest > 0 {
        var v = (src[whole * 3] as i64) << 16;
        if rest == 2 { v |= (src[whole * 3 + 1] as i64) << 8; }
        out[whole * 4] = digits[v >> 18];
        out[whole * 4 + 1] = digits[(v >> 12) & 63];
        if rest == 2 { out[whole * 4 + 2] = digits[(v >> 6) & 63]; }
    }
    return fresh_text_result(es, js_tail(es, u0)), true;
}
// Primitives for web/1-typed.js, which checks every argument.
recursive fn native_bytes(es: Es&, id: i64, ab: i64, argc: i64) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    let a2 = arg(es, ab, argc, 2);
    let a3 = arg(es, ab, argc, 3);
    let a4 = arg(es, ab, argc, 4);
    if id == 1464 { // buffer(n, proto)
        if !bytes_fit(es, a0.n as! i64) { return v_undef(), throw_range(es, "Array buffer allocation failed"); }
        let o = buffer_new(es, a0.n as! i64, a1.r);
        return v_obj(o), true;
    }
    if id == 1465 { // bufferLength(x), -1 when not a buffer
        if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_BUFFER { return v_int(-1), true; }
        return v_int(es.objs[a0.r].b), true;
    }
    if id == 1466 { // typed(kind, buffer, offset, length, proto)
        return v_obj(typed_new(es, a0.n as! i64, a1.r, a2.n as! i64, a3.n as! i64, a4.r)), true;
    }
    if id == 1614 { return typed_numbers(es, a0, a1.n as! i64, a2.r, a3.r), true; }
    if id == 1621 { return v_bool(typed_copy_from(es, a0, a1, a2.n as! i64, a3.n as! i64)), true; }
    if id == 1467 { // typedInfo(x, 0 kind | 1 buffer | 2 offset | 3 length); kind -1 when not a view
        if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_HOST { return v_int(-1), true; }
        let x = es.objs[a0.r];
        if a1.n == 0.0 { return v_int(x.a), true; }
        if a1.n == 1.0 { return v_obj(x.b), true; }
        if a1.n == 2.0 { if typed_lost(es, a0.r) { return v_int(0), true; } return v_int(x.c), true; }
        if a1.n == 4.0 { return v_bool(x.d < 0), true; }
        if a1.n == 6.0 { return v_bool(x.d < 0), true; }
        if a1.n == 7.0 { return v_int(x.c), true; } // original offset for subarray, even when out of bounds
        if a1.n == 5.0 { return v_bool(typed_lost(es, a0.r)), true; }
        return v_int(typed_len(es, a0.r)), true;
    }
    if id == 1468 { // bytesCopy(from, at, to, at, n)
        if !buffer_has(es, a0, a1.n, a4.n) || !buffer_has(es, a2, a3.n, a4.n) { return v_undef(), throw_range(es, "Invalid byte range"); }
        let from = es.objs[a0.r].a + (a1.n as! i64);
        let to = es.objs[a2.r].a + (a3.n as! i64);
        let n = a4.n as! i64;
        shared_access(es, a0.r, from, n, false);
        // A custom typed-array slice can alias later bytes of the
        // source. Unlike set and copyWithin it observes earlier writes.
        if argc > 5 && truthy(es, arg(es, ab, argc, 5)) && from < to && to < from + n {
            for i in n { es.bytes[to + i] = es.bytes[from + i]; }
        } else { buffer_copy(es, from, to, n); }
        shared_access(es, a2.r, to, n, true);
        return v_undef(), true;
    }
    if id == 1469 { // dataView(buffer, offset, length or -1, proto)
        let o = obj_new(es, a3.r, OC_DATAVIEW);
        es.objs[o].b = a0.r;
        es.objs[o].c = a1.n as! i64;
        es.objs[o].d = a2.n as! i64;
        return v_obj(o), true;
    }
    if id == 1470 { // dataViewInfo(x, 0 is it one | 1 buffer | 2 offset | 3 length now, -1 when out of bounds | 4 follows its buffer)
        if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_DATAVIEW { return v_bool(false), true; }
        let x = es.objs[a0.r];
        if a1.n == 1.0 { return v_obj(x.b), true; }
        if a1.n == 2.0 { return v_int(x.c), true; }
        if a1.n == 3.0 { return v_int(dataview_len(es, a0.r)), true; }
        if a1.n == 4.0 { return v_bool(x.d < 0), true; }
        return v_bool(true), true;
    }
    if id == 1745 { // dataViewMethods(DataView.prototype)
        dataview_methods(es, a0.r);
        return v_undef(), true;
    }
    if id == 1471 { // latin1(buffer, at, n): the bytes as a string
        let offset = a1.n as! i64;
        let size = a2.n as! i64;
        if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_BUFFER || offset < 0 || size < 0 || size > es.objs[a0.r].b - offset {
            return v_undef(), throw_range(es, "Invalid source byte range");
        }
        if !text_fits(es, size) { return v_undef(), throw_length(es); }
        let st = es.objs[a0.r].a + offset;
        let u0 = es.units.len;
        es.units.resize(u0 + size, 0);
        for i in size { es.units[u0 + i] = es.bytes[st + i] as u16; }
        return v_str(js_tail(es, u0)), true;
    }
    if id == 1820 { // bytesToText(Uint8Array, 0 base64 | 1 base64url | 2 hex, leave the padding out)
        let text, ok = bytes_to_text(es, a0.r, a1.n as! i64, truthy(es, a2));
        return text, ok;
    }
    if id == 1821 { // bytesFromText(text, as above, 0 loose | 1 strict | 2 stop before a partial chunk, Uint8Array to fill or the prototype for a new buffer): [units read, bytes written, right, buffer]
        let text = es.strs[a0.r];
        let how = a1.n as! i64;
        let into = es.objs[a3.r].cls == OC_HOST;
        var at: i64 = es.bytes.len;
        var room = if how == BYTES_HEX { text.len / 2 } else { (text.len + 3) / 4 * 3 };
        if into {
            let start, n, _, _ = typed_span(es, a3.r);
            at = start;
            room = n;
        } else { bytes_grow_zero(es, room); }
        let read, wrote, ok = bytes_from_units(es.units[text.start..text.start + text.len], es.bytes[at..at + room], how, a2.n == 1.0, a2.n == 2.0);
        if into && wrote > 0 { shared_access(es, es.objs[a3.r].b, at, wrote, true); }
        let out = array_new(es);
        el_push(es, out, v_int(read));
        el_push(es, out, v_int(wrote));
        el_push(es, out, v_bool(ok));
        if !into {
            es.bytes.resize(at + (if ok { wrote } else { 0 }));
            if ok {
                let buf = obj_new(es, a3.r, OC_BUFFER);
                es.objs[buf].a = at;
                es.objs[buf].b = wrote;
                el_push(es, out, v_obj(buf));
            }
        }
        return v_obj(out), true;
    }
    if id == 1500 { // bufferInfo(buffer, 0 detached | 1 shared | 2 maximum | 3 kept | 4 root | 5 broker id)
        let fl = buffer_flags(es, a0.r);
        if a1.n == 0.0 { return v_bool((fl & BF_DETACHED) != 0), true; }
        if a1.n == 1.0 { return v_bool((fl & BF_SHARED) != 0), true; }
        if a1.n == 3.0 { return v_bool((fl & BF_KEEP) != 0), true; }
        if a1.n == 4.0 { return v_obj(shared_root(es, a0.r)), true; }
        if a1.n == 5.0 { return val_unpack(es.objs[shared_root(es, a0.r)].pv), true; }
        return v_int(es.objs[a0.r].c), true;
    }
    if id == 1505 { // classOf(object): what kind of object the engine takes it for
        if a0.k != VK_OBJ { return v_int(-1), true; }
        return v_int(es.objs[a0.r].cls), true;
    }
    if id == 1501 { // bufferMark(buffer, maximum length or -1, flags[, broker id])
        if argc == 4 { es.objs[shared_root(es, a0.r)].pv = val_pack(a3); }
        es.objs[a0.r].c = a1.n as! i64;
        es.objs[a0.r].d = a2.n as! i64;
        return a0, true;
    }
    if id == 1502 { // bufferResize(buffer, n)
        let root = shared_root(es, a0.r);
        if !buffer_resize(es, root, a1.n as! i64) { return v_undef(), throw_range(es, "Array buffer allocation failed"); }
        if (buffer_flags(es, root) & BF_SHARED) != 0 {
            let ref = val_pack(v_obj(root));
            for i in es.objs.len {
                if es.objs[i].cls == OC_BUFFER && es.objs[i].pv == ref {
                    es.objs[i].a = es.objs[root].a;
                    es.objs[i].b = es.objs[root].b;
                    es.objs[i].d = es.objs[root].d;
                }
            }
        }
        return v_undef(), true;
    }
    if id == 1503 { // detach(buffer)
        let fl = buffer_flags(es, a0.r);
        es.objs[a0.r].d = fl | BF_DETACHED;
        es.objs[a0.r].b = 0;
        return v_undef(), true;
    }
    if id == 1504 { // move(buffer, proto): detach the source unless shared
        let x = es.objs[a0.r];
        let o = obj_new(es, a1.r, OC_BUFFER);
        es.objs[o].a = x.a;
        es.objs[o].b = x.b;
        es.objs[o].c = x.c;
        es.objs[o].d = x.d;
        if (buffer_flags(es, a0.r) & BF_SHARED) != 0 {
            let root = shared_root(es, a0.r);
            es.objs[o].pv = val_pack(v_obj(root));
            if (buffer_flags(es, a0.r) & BF_KEEP) != 0 {
                for v in es.w_shared_views {
                    if v.buffer == root {
                        es.w_shared_views.push(WSharedView { memory: v.memory, buffer: o });
                        break;
                    }
                }
            }
            return v_obj(o), true;
        }
        es.objs[a0.r].d = max(0, x.d) | BF_DETACHED;
        es.objs[a0.r].b = 0;
        return v_obj(o), true;
    }
    if id == 1472 { // unlatin1(string, buffer, place): the string's units into the buffer, from its start or that place
        let place = if argc > 2 { a2 } else { v_int(0) };
        if a0.k != VK_STR || a1.k != VK_OBJ || es.objs[a1.r].cls != OC_BUFFER || place.k != VK_NUM ||
            !(place.n >= 0.0 && place.n <= (es.objs[a1.r].b - es.strs[a0.r].len) as! f64) {
            return v_undef(), throw_range(es, "Invalid destination byte range");
        }
        let s = es.strs[a0.r];
        let to = es.objs[a1.r].a + (place.n as! i64);
        for i in s.len { es.bytes[to + i] = (es.units[s.start + i] & 255) as! u8; }
        return v_undef(), true;
    }
    return v_undef(), true;
}
