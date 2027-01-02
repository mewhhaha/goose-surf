// Built-ins part 2: String, Number, Boolean, Symbol, Math, JSON, globals, Error, iterators, console.
import es_vm;
import es_normalize;
import es_unicode_case;

fn unit_at(es: const Es&, s: i64, i: i64) -> i64 { return es.units[es.strs[s].start + i] as i64; }

fn is_space_unit(c: i64) -> bool {
    return c == 9 || c == 10 || c == 11 || c == 12 || c == 13 || c == 32 || c == 0xA0 || c == 0x1680
        || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F
        || c == 0x3000 || c == 0xFEFF;
}

// Find needle in hay starting at from; -1 when absent.
fn str_find(es: const Es&, hay: i64, needle: i64, from: i64) -> i64 {
    let h = es.strs[hay];
    let n = es.strs[needle];
    if n.len == 0 { if from <= h.len { return from; } return h.len; }
    var i = from;
    if i < 0 { i = 0; }
    let limit = h.len - n.len;
    if i > limit { return -1; }
    let h_start = h.start;
    let n_start = n.start;
    let first = es.units[n_start];
    if n.len == 1 {
        while i <= limit {
            if es.units[h_start + i] == first { return i; }
            i += 1;
        }
        return -1;
    }
    while i <= limit {
        if es.units[h_start + i] == first {
            var j: i64 = 1;
            while j < n.len && es.units[h_start + i + j] == es.units[n_start + j] { j += 1; }
            if j == n.len { return i; }
        }
        i += 1;
    }
    return -1;
}
fn str_rfind(es: const Es&, hay: i64, needle: i64, from: i64) -> i64 {
    let h = es.strs[hay];
    let n = es.strs[needle];
    var i = from;
    if i + n.len > h.len { i = h.len - n.len; }
    while i >= 0 {
        var j: i64 = 0;
        while j < n.len && es.units[h.start + i + j] == es.units[n.start + j] { j += 1; }
        if j == n.len { return i; }
        i -= 1;
    }
    return -1;
}

fn case_number(t: const u8[:], i: i64) -> i64 {
    return (prop_digit(t[i]) << 12) | (prop_digit(t[i + 1]) << 6) | prop_digit(t[i + 2]);
}
fn append_case(out: u16[>..]&, c: i64, ranges: const u8[:], extra: const u8[:]) {
    var lo: i64 = 0;
    var hi = ranges.len / 10;
    while lo < hi {
        let mid = (lo + hi) / 2;
        let at = mid * 10;
        let start = case_number(ranges, at);
        if c < start { hi = mid; }
        else if c > case_number(ranges, at + 3) { lo = mid + 1; }
        else {
            if ranges[at + 9] == '2' && ((c - start) & 1) != 0 { break; }
            let dest = case_number(ranges, at + 6);
            if dest < 0x20000 { push_cp(out, dest + c - start); }
            else {
                for j in 3 {
                    let cp = case_number(extra, dest - 0x20000 + 3 * j);
                    if cp != 0 { push_cp(out, cp); }
                }
            }
            return;
        }
    }
    push_cp(out, c);
}
fn case_point(es: const Es&, s: i64, i: i64) -> i64 {
    let c = unit_at(es, s, i);
    if c >= 0xd800 && c < 0xdc00 && i + 1 < es.strs[s].len {
        let d = unit_at(es, s, i + 1);
        if d >= 0xdc00 && d < 0xe000 { return ((c - 0xd800) << 10) + d - 0xdc00 + 0x10000; }
    }
    return c;
}
// Final_Sigma looks past case-ignorable code points on either side.
fn adjacent_cased(es: const Es&, s: i64, pos: i64, step: i64, ignore: i64[>..]&, cased: i64[>..]&) -> bool {
    var i = pos + step;
    while i >= 0 && i < es.strs[s].len {
        if step < 0 && i > 0 && case_point(es, s, i - 1) > 0xffff { i -= 1; }
        let c = case_point(es, s, i);
        if !unicode_member(ignore, "Case_Ignorable", c) { return unicode_member(cased, "Cased", c); }
        i += step;
        if step > 0 && c > 0xffff { i += 1; }
    }
    return false;
}
// Answers -1 when the text would be too long.
fn string_case(es: Es&, s: i64, lower: bool) -> i64 {
    let st = es.units.len;
    var ignore: i64[>..] = [];
    var cased: i64[>..] = [];
    var i: i64 = 0;
    var look: i64 = 0;
    while i < es.strs[s].len {
        if !text_goes_on(es, look) { return text_done(es, st, false); }
        let c = case_point(es, s, i);
        if c < 128 {
            if lower { es.units.push(lower_unit(c) as! u16); }
            else { es.units.push(upper_unit(c) as! u16); }
        } else if !lower { append_case(es.units, c, CASE_UPPER[..], EXTRA_UPPER[..]); }
        else if c == 0x3a3 && adjacent_cased(es, s, i, -1, ignore, cased) && !adjacent_cased(es, s, i, 1, ignore, cased) {
            es.units.push(0x3c2);
        } else { append_case(es.units, c, CASE_LOWER[..], EXTRA_LOWER[..]); }
        i += 1;
        if c > 0xffff { i += 1; }
    }
    return text_done(es, st, true);
}

// A mapping to one other UTF-16 unit. Longer ones keep the character.
fn case_unit(c: i64, ranges: const u8[:]) -> i64 {
    if c >= 0xD800 && c < 0xE000 { return c; }
    var lo: i64 = 0;
    var hi = ranges.len / 10;
    while lo < hi {
        let mid = (lo + hi) / 2;
        let at = mid * 10;
        let start = case_number(ranges, at);
        if c < start { hi = mid; }
        else if c > case_number(ranges, at + 3) { lo = mid + 1; }
        else {
            let dest = case_number(ranges, at + 6) + c - start;
            if ranges[at + 9] == '2' && ((c - start) & 1) != 0 || dest >= 0x10000 { return c; }
            return dest;
        }
    }
    return c;
}
fn lower_unit(c: i64) -> i64 {
    if c >= 65 && c <= 90 { return c + 32; }
    if c < 128 { return c; }
    if (c >= 0xC0 && c <= 0xDE && c != 0xD7) { return c + 32; }
    if c >= 0x391 && c <= 0x3A9 && c != 0x3A2 { return c + 32; }
    if c >= 0x410 && c <= 0x42F { return c + 32; }
    if c >= 0x400 && c <= 0x40F { return c + 80; }
    if c >= 0x100 && c <= 0x17F && c != 0x130 && c != 0x131 && c != 0x138 && c != 0x149 && c != 0x17F {
        if (c >= 0x139 && c <= 0x148) || (c >= 0x179 && c <= 0x17E) { if (c & 1) == 1 { return c + 1; } return c; }
        if (c & 1) == 0 { return c + 1; }
    }
    return case_unit(c, CASE_LOWER[..]);
}
fn upper_unit(c: i64) -> i64 {
    if c >= 97 && c <= 122 { return c - 32; }
    // Capitals of Latin-1, Greek and Cyrillic are their own.
    if c < 128 || (c >= 0xC0 && c <= 0xDE) || (c >= 0x391 && c <= 0x3A9) || (c >= 0x400 && c <= 0x42F) { return c; }
    if (c >= 0xE0 && c <= 0xFE && c != 0xF7) { return c - 32; }
    if c == 0xFF { return 0x178; }
    if c >= 0x3B1 && c <= 0x3C9 && c != 0x3C2 { return c - 32; }
    if c == 0x3C2 { return 0x3A3; }
    if c >= 0x430 && c <= 0x44F { return c - 32; }
    if c >= 0x450 && c <= 0x45F { return c - 80; }
    if c >= 0x100 && c <= 0x17F && c != 0x130 && c != 0x131 && c != 0x138 && c != 0x149 && c != 0x17F {
        if (c >= 0x139 && c <= 0x148) || (c >= 0x179 && c <= 0x17E) { if (c & 1) == 0 { return c - 1; } return c; }
        if (c & 1) == 1 { return c - 1; }
    }
    return case_unit(c, CASE_UPPER[..]);
}

fn str_trim(es: Es&, s: i64, start: bool, end: bool) -> i64 {
    let len = es.strs[s].len;
    var lo: i64 = 0;
    var hi = len;
    if start { while lo < hi && is_space_unit(unit_at(es, s, lo)) { lo += 1; } }
    if end { while hi > lo && is_space_unit(unit_at(es, s, hi - 1)) { hi -= 1; } }
    return str_slice(es, s, lo, hi);
}

recursive fn string_replace(es: Es&, this: Val, pat: Val, rep: Val, all: bool) -> Val, bool {
    if pat.k == VK_OBJ {
        if this.k == VK_STR && es.objs[pat.r].cls == OC_REGEXP && regexp_replace_fast_ok(es, pat.r, all) {
            return regexp_replace(es, pat.r, this.r, rep);
        }
        if all && !require_global_regexp(es, pat) { return v_undef(), false; }
        let m, ok = get(es, pat, key_sym(SYM_REPLACE));
        if !ok { return v_undef(), false; }
        if !is_nullish(m) {
            if this.k == VK_STR && m.k == VK_OBJ && es.objs[m.r].cls == OC_NATIVE && es.objs[m.r].a == 964 &&
               ((!child_builtin(es.objs[m.r]) && builtin_world(es) == 0) ||
                (child_builtin(es.objs[m.r]) && world_realm(pv_r(es.objs[m.r].pv)) == builtin_world(es))) {
                return regexp_replace(es, pat.r, this.r, rep);
            }
            if !is_callable(es, m) { return v_undef(), throw_type(es, "Symbol.replace must be callable"); }
            return call2(es, m, pat, this, rep);
        }
    }
    let s, ok1 = this_string(es, this, "replace");
    if !ok1 { return v_undef(), false; }
    let ps, ok2 = to_string(es, pat);
    if !ok2 { return v_undef(), false; }
    let fnrep = is_callable(es, rep);
    var rs = A_EMPTY;
    if !fnrep { let x, ok3 = to_string(es, rep); if !ok3 { return v_undef(), false; } rs = x; }
    let plen = es.strs[ps].len;
    if !fnrep {
        let p0 = str_find(es, s, ps, 0);
        if p0 < 0 { return v_str(s), true; }
        var has_dollar = false;
        let rs_st = es.strs[rs];
        for ri in rs_st.len { if es.units[rs_st.start + ri] == 36 { has_dollar = true; break; } }
        if !has_dollar {
            let ss = es.strs[s];
            if !all {
                let total = ss.len - plen + rs_st.len;
                if total == 0 { return v_str(A_EMPTY), true; }
                if !text_fits(es, total) { return v_undef(), throw_length(es); }
                let st = es.units.len;
                es.units.resize(st + total, 0);
                if p0 > 0 { es.units[st..st + p0].copy_from(es.units[ss.start..ss.start + p0]); }
                if rs_st.len > 0 { es.units[st + p0..st + p0 + rs_st.len].copy_from(es.units[rs_st.start..rs_st.start + rs_st.len]); }
                let tail = p0 + plen;
                let tlen = ss.len - tail;
                if tlen > 0 { es.units[st + p0 + rs_st.len..st + total].copy_from(es.units[ss.start + tail..ss.start + ss.len]); }
                return v_str(js_tail(es, st)), true;
            }
            let st = es.units.len;
            es.ubuf.clear();
            var whole = true;
            var last: i64 = 0;
            var p = p0;
            let step = max(plen, 1);
            loop {
                whole = text_put(es, ss.start + last, ss.start + p) && text_put(es, rs_st.start, rs_st.start + rs_st.len);
                if !whole { break; }
                last = p + plen;
                let from = p + step;
                if from > ss.len { break; }
                p = str_find(es, s, ps, from);
                if p < 0 { break; }
            }
            whole = whole && text_put(es, ss.start + last, ss.start + ss.len);
            return text_result(es, text_put_done(es, st, whole));
        }
    }
    let mark = es.ktmp.len;
    var from: i64 = 0;
    loop {
        let p = str_find(es, s, ps, from);
        if p < 0 { break; }
        es.ktmp.push(p);
        if !all { break; }
        from = p + max(plen, 1);
        if from > es.strs[s].len { break; }
    }
    let npos = es.ktmp.len - mark;
    if npos == 0 { return v_str(s), true; }
    let cb_plain_fn = fnrep && rep.k == VK_OBJ && es.objs[rep.r].cls == OC_FUNC &&
        (es.tmpls[es.objs[rep.r].a].flags & (TF_GEN | TF_ASYNC | TF_CTOR)) == 0;
    // parts are appended after the positions
    var last: i64 = 0;
    for pi in npos {
        let p = es.ktmp[mark + pi];
        es.ktmp.push(str_slice(es, s, last, p));
        if fnrep {
            var r = v_undef();
            var ok4 = false;
            if cb_plain_fn {
                let base = es.sp;
                if base + 5 > es.stack.len { es.stack.resize(base + 16, Val {}); }
                es.stack[base] = rep;
                es.stack[base + 1] = v_undef();
                es.stack[base + 2] = v_str(ps);
                es.stack[base + 3] = v_int(p);
                es.stack[base + 4] = v_str(s);
                es.sp = base + 5;
                let rv, okc = call_plain_func(es, rep.r, base + 2, 3);
                r = rv; ok4 = okc;
            } else {
                let rv, okc = call3(es, rep, v_undef(), v_str(ps), v_int(p), v_str(s));
                r = rv; ok4 = okc;
            }
            if !ok4 { es.ktmp.resize(mark); return v_undef(), false; }
            let x, ok5 = to_string(es, r);
            if !ok5 { es.ktmp.resize(mark); return v_undef(), false; }
            es.ktmp.push(x);
        } else {
            let expanded, ok4 = expand_replacement_vals(es, rs, s, p, ps, es.sp, 0, v_undef());
            if !ok4 { es.ktmp.resize(mark); return v_undef(), false; }
            es.ktmp.push(expanded);
        }
        last = p + plen;
    }
    es.ktmp.push(str_slice(es, s, last, es.strs[s].len));
    let r = concat_ktmp(es, mark + npos);
    es.ktmp.resize(mark);
    return text_result(es, r);
}

// Concatenate strings es.ktmp[mark..] and pop them. Answers -1 if that is too long.
fn concat_ktmp(es: Es&, mark: i64) -> i64 {
    let n = es.ktmp.len;
    if n == mark { return A_EMPTY; }
    if n == mark + 1 {
        let r = es.ktmp[mark];
        es.ktmp.resize(mark);
        return r;
    }
    var total: i64 = 0;
    for i in mark..n { total += es.strs[es.ktmp[i]].len; }
    if total == 0 { es.ktmp.resize(mark); return A_EMPTY; }
    if !text_fits(es, total) { es.ktmp.resize(mark); return -1; }
    let st = es.units.len;
    es.units.resize(st + total, 0);
    var dst = st;
    for i in mark..n {
        let ps = es.strs[es.ktmp[i]];
        if ps.len > 0 {
            es.units[dst..dst + ps.len].copy_from(es.units[ps.start..ps.start + ps.len]);
            dst += ps.len;
        }
    }
    es.ktmp.resize(mark);
    return js_tail(es, st);
}
fn concat_parts(es: Es&, parts: const i64[:]) -> i64 {
    var total: i64 = 0;
    for p in parts { total += es.strs[p].len; }
    if total == 0 { return A_EMPTY; }
    if !text_fits(es, total) { return -1; }
    let st = es.units.len;
    es.units.resize(st + total, 0);
    var dst = st;
    for p in parts {
        let ps = es.strs[p];
        if ps.len > 0 {
            es.units[dst..dst + ps.len].copy_from(es.units[ps.start..ps.start + ps.len]);
            dst += ps.len;
        }
    }
    return str_from_tail(es, st);
}

recursive fn string_split(es: Es&, this: Val, sepv: Val, limv: Val) -> Val, bool {
    if is_nullish(this) { return v_undef(), throw_type(es, "String.prototype.split called on null or undefined"); }
    if sepv.k == VK_OBJ {
        let m, ok = get(es, sepv, key_sym(SYM_SPLIT));
        if !ok { return v_undef(), false; }
        if !is_nullish(m) {
            // Dispatch a local built-in directly once @@split has been read.
            // A foreign method must allocate results in its own realm.
            if this.k == VK_STR && sepv.k == VK_OBJ && m.k == VK_OBJ &&
               es.objs[m.r].cls == OC_NATIVE && es.objs[m.r].a == 966 &&
               ((!child_builtin(es.objs[m.r]) && builtin_world(es) == 0) ||
                (child_builtin(es.objs[m.r]) && world_realm(pv_r(es.objs[m.r].pv)) == builtin_world(es))) {
                return regexp_split(es, sepv.r, this.r, limv);
            }
            if !is_callable(es, m) { return v_undef(), throw_type(es, "Symbol.split must be callable"); }
            return call2(es, m, sepv, this, limv);
        }
    }
    let s, ok1 = this_string(es, this, "split");
    if !ok1 { return v_undef(), false; }
    var lim: i64 = 4294967295;
    if limv.k != VK_UNDEF {
        let n, ok = to_number(es, limv);
        if !ok { return v_undef(), false; }
        lim = to_uint32(n);
    }
    let sep, ok2 = to_string(es, sepv);
    if !ok2 { return v_undef(), false; }
    let out = array_new(es);
    if lim == 0 { return v_obj(out), true; }
    if sepv.k == VK_UNDEF { el_push(es, out, v_str(s)); return v_obj(out), true; }
    let len = es.strs[s].len;
    let sl = es.strs[sep].len;
    if sl == 0 {
        for i in len {
            if es.objs[out].el_len >= lim { break; }
            el_push(es, out, v_str(str_slice(es, s, i, i + 1)));
        }
        return v_obj(out), true;
    }
    var last: i64 = 0;
    loop {
        let p = str_find(es, s, sep, last);
        if p < 0 { break; }
        el_push(es, out, v_str(str_slice(es, s, last, p)));
        if es.objs[out].el_len >= lim { return v_obj(out), true; }
        last = p + sl;
    }
    el_push(es, out, v_str(str_slice(es, s, last, len)));
    return v_obj(out), true;
}

recursive fn native_string(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    if id == 400 {
        var s = A_EMPTY;
        if argc > 0 {
            if a0.k == VK_SYM && !construct {
                let d = es.syms[a0.r].desc;
                if d >= 0 && !text_fits(es, es.strs[d].len * 2) { return v_undef(), throw_length(es); }
                es.buf.clear();
                es.buf.append("Symbol(");
                if d >= 0 { str_utf8(es, d, es.buf); }
                es.buf.append(")");
                return v_str(js_new(es, es.buf[..])), true;
            }
            let x, ok = js_conversion_text(es, a0);
            if !ok { return v_undef(), false; }
            s = x;
        }
        if construct {
            let o, ok = ordinary_create_from(es, nt, P_STRING, OC_STRING);
            if !ok { return v_undef(), false; }
            es.objs[o].pv = pv_tag(VK_STR, s as i32);
            return v_obj(o), true;
        }
        return v_str(s), true;
    }
    if id == 401 {
        let mark = es.ktmp.len;
        for i in argc {
            let n, ok = to_number(es, es.stack[ab + i]);
            if !ok { es.ktmp.resize(mark); return v_undef(), false; }
            es.ktmp.push(to_uint32(n) & 0xFFFF);
        }
        let st = es.units.len;
        for i in mark..es.ktmp.len { es.units.push(es.ktmp[i] as! u16); }
        es.ktmp.resize(mark);
        return v_str(js_tail(es, st)), true;
    }
    if id == 402 {
        let mark = es.ktmp.len;
        for i in argc {
            let n, ok = to_number(es, es.stack[ab + i]);
            if !ok { es.ktmp.resize(mark); return v_undef(), false; }
            if n != floor(n) || n < 0.0 || n > 1114111.0 { es.ktmp.resize(mark); throw_range(es, "Invalid code point"); return v_undef(), false; }
            es.ktmp.push(n as! i64);
        }
        let st = es.units.len;
        for i in mark..es.ktmp.len { push_cp(es.units, es.ktmp[i]); }
        es.ktmp.resize(mark);
        return v_str(js_tail(es, st)), true;
    }
    if id == 403 {
        let raw, ok = get(es, a0, A_RAW);
        if !ok { return v_undef(), false; }
        let len, ok2 = len_of(es, raw);
        if !ok2 { return v_undef(), false; }
        let mark = es.ktmp.len;
        for i in len {
            let v, ok3 = get_index(es, raw, i as f64);
            if !ok3 { es.ktmp.resize(mark); return v_undef(), false; }
            let s, ok4 = to_string(es, v);
            if !ok4 { es.ktmp.resize(mark); return v_undef(), false; }
            es.ktmp.push(s);
            if i + 1 < len && i + 1 < argc {
                let s2, ok5 = to_string(es, es.stack[ab + i + 1]);
                if !ok5 { es.ktmp.resize(mark); return v_undef(), false; }
                es.ktmp.push(s2);
            }
        }
        return text_result(es, concat_ktmp(es, mark));
    }
    if id == 440 || id == 441 {
        if this.k == VK_STR { return this, true; }
        if this.k == VK_OBJ && es.objs[this.r].cls == OC_STRING { return val_unpack(es.objs[this.r].pv), true; }
        throw_type(es, "String.prototype.toString requires that 'this' be a String");
        return v_undef(), false;
    }
    if id == 427 || id == 428 {
        if is_nullish(this) { throw_type(es, "String.prototype.replace called on null or undefined"); return v_undef(), false; }
        return string_replace(es, this, a0, a1, id == 428);
    }
    if id == 426 {
        if is_nullish(this) { throw_type(es, "String.prototype.split called on null or undefined"); return v_undef(), false; }
        return string_split(es, this, a0, a1);
    }
    if id == 429 || id == 430 || id == 431 {
        if is_nullish(this) { throw_type(es, "String.prototype.match called on null or undefined"); return v_undef(), false; }
        var sym = SYM_MATCH;
        if id == 430 { sym = SYM_MATCH_ALL; }
        if id == 431 { sym = SYM_SEARCH; }
        if a0.k == VK_OBJ {
            if id == 430 && !require_global_regexp(es, a0) { return v_undef(), false; }
            let m, ok = get(es, a0, key_sym(sym));
            if !ok { return v_undef(), false; }
            if !is_nullish(m) {
                if this.k == VK_STR && m.k == VK_OBJ && es.objs[m.r].cls == OC_NATIVE &&
                   ((!child_builtin(es.objs[m.r]) && builtin_world(es) == 0) ||
                    (child_builtin(es.objs[m.r]) && world_realm(pv_r(es.objs[m.r].pv)) == builtin_world(es))) {
                    let mid = es.objs[m.r].a;
                    if id == 429 && mid == 963 { return regexp_match(es, a0.r, this.r); }
                    if id == 431 && mid == 965 { return regexp_search(es, a0.r, this.r); }
                }
                if !is_callable(es, m) { return v_undef(), throw_type(es, "RegExp method must be callable"); }
                return call1(es, m, a0, this);
            }
        }
        let s, ok = to_string(es, this);
        if !ok { return v_undef(), false; }
        var src = A_EMPTY;
        if a0.k != VK_UNDEF { let x, ok2 = to_string(es, a0); if !ok2 { return v_undef(), false; } src = x; }
        var flags = A_EMPTY;
        if id == 430 { flags = atom(es, "g"); }
        let r, ok3 = regexp_create(es, src, flags);
        if !ok3 { return v_undef(), false; }
        let method, ok4 = get(es, v_obj(r), key_sym(sym));
        if !ok4 { return v_undef(), false; }
        return call1(es, method, v_obj(r), v_str(s));
    }
    if id == 439 {
        let s, ok = this_string(es, this, "[Symbol.iterator]");
        if !ok { return v_undef(), false; }
        let it = obj_new(es, js_intrinsic(es, P_STRING_ITER), OC_ITER);
        es.objs[it].a = ITK_STRING;
        es.objs[it].b = s;
        es.objs[it].c = 0;
        return v_obj(it), true;
    }
    let s, ok = this_string(es, this, "method");
    if !ok { return v_undef(), false; }
    let len = es.strs[s].len;
    match id {
        410, 411, 412, 436 => {
            let n, ok2 = to_number(es, a0);
            if !ok2 { return v_undef(), false; }
            var i = to_integer_f(n);
            if id == 436 && i < 0.0 { i = i + (len as f64); }
            if i < 0.0 || i >= (len as f64) {
                if id == 410 { return v_str(A_EMPTY), true; }
                if id == 411 { return v_num(0.0 / 0.0), true; }
                return v_undef(), true;
            }
            let ii = i as! i64;
            if id == 410 || id == 436 { return v_str(str_slice(es, s, ii, ii + 1)), true; }
            let c = unit_at(es, s, ii);
            if id == 412 && c >= 0xD800 && c < 0xDC00 && ii + 1 < len {
                let d = unit_at(es, s, ii + 1);
                if d >= 0xDC00 && d < 0xE000 { return v_int(((c - 0xD800) << 10) + (d - 0xDC00) + 0x10000), true; }
            }
            return v_int(c), true;
        },
        413, 415 => {
            if id == 415 && a0.k == VK_OBJ {
                let re, read = is_regexp(es, a0);
                if !read { return v_undef(), false; }
                if re { return v_undef(), throw_type(es, "First argument to String.prototype.includes must not be a regular expression"); }
            }
            let needle, ok2 = to_string(es, a0);
            if !ok2 { return v_undef(), false; }
            let n, ok3 = to_number(es, a1); if !ok3 { return v_undef(), false; }
            let from = rel_index_pos(n, len);
            let p = str_find(es, s, needle, from);
            if id == 415 { return v_bool(p >= 0), true; }
            return v_int(p), true;
        },
        414 => {
            let needle, ok2 = to_string(es, a0);
            if !ok2 { return v_undef(), false; }
            var from = len;
            if a1.k != VK_UNDEF { let n, ok3 = to_number(es, a1); if !ok3 { return v_undef(), false; } if n == n { from = rel_index_pos(n, len); } }
            return v_int(str_rfind(es, s, needle, from)), true;
        },
        416, 417 => {
            let re, read = is_regexp(es, a0);
            if !read { return v_undef(), false; }
            if re { return v_undef(), throw_type(es, "First argument must not be a regular expression"); }
            let needle, ok2 = to_string(es, a0);
            if !ok2 { return v_undef(), false; }
            let nl = es.strs[needle].len;
            var pos: i64 = 0;
            if id == 416 {
                if a1.k != VK_UNDEF { let n, ok3 = to_number(es, a1); if !ok3 { return v_undef(), false; } pos = rel_index_pos(n, len); }
            } else {
                pos = len;
                if a1.k != VK_UNDEF { let n, ok3 = to_number(es, a1); if !ok3 { return v_undef(), false; } pos = rel_index_pos(n, len); }
                pos = pos - nl;
            }
            if pos < 0 || pos + nl > len { return v_bool(false), true; }
            for j in nl { if unit_at(es, s, pos + j) != unit_at(es, needle, j) { return v_bool(false), true; } }
            return v_bool(true), true;
        },
        418 => {
            var start: i64 = 0;
            var end = len;
            if a0.k != VK_UNDEF { let n, ok2 = to_number(es, a0); if !ok2 { return v_undef(), false; } start = rel_index(n, len); }
            if a1.k != VK_UNDEF { let n, ok2 = to_number(es, a1); if !ok2 { return v_undef(), false; } end = rel_index(n, len); }
            if start >= end { return v_str(A_EMPTY), true; }
            return v_str(str_slice(es, s, start, end)), true;
        },
        419 => {
            var start: i64 = 0;
            var end = len;
            if a0.k != VK_UNDEF { let n, ok2 = to_number(es, a0); if !ok2 { return v_undef(), false; } start = rel_index_pos(n, len); }
            if a1.k != VK_UNDEF { let n, ok2 = to_number(es, a1); if !ok2 { return v_undef(), false; } end = rel_index_pos(n, len); }
            if start > end { let t = start; start = end; end = t; }
            return v_str(str_slice(es, s, start, end)), true;
        },
        420 => {
            let n, ok2 = to_number(es, a0); if !ok2 { return v_undef(), false; }
            let start = rel_index(n, len);
            var cnt = len - start;
            if a1.k != VK_UNDEF { let m, ok3 = to_number(es, a1); if !ok3 { return v_undef(), false; } let mi = to_integer_f(m); if mi < (cnt as f64) { if mi < 0.0 { cnt = 0; } else { cnt = mi as! i64; } } }
            return v_str(str_slice(es, s, start, start + cnt)), true;
        },
        421, 422 => { return text_result(es, string_case(es, s, id == 421)); },
        423 => { return v_str(str_trim(es, s, true, true)), true; },
        424 => { return v_str(str_trim(es, s, true, false)), true; },
        425 => { return v_str(str_trim(es, s, false, true)), true; },
        432, 433 => {
            let n, ok2 = to_number(es, a0); if !ok2 { return v_undef(), false; }
            let target = to_integer_f(n);
            if target <= (len as f64) { return v_str(s), true; }
            var fill = atom(es, " ");
            if a1.k != VK_UNDEF { let x, ok3 = to_string(es, a1); if !ok3 { return v_undef(), false; } fill = x; }
            let fl = es.strs[fill].len;
            if fl == 0 { return v_str(s), true; }
            let need = (target as! i64) - len;
            if need > 100000000 || !text_fits(es, need + len) { return v_undef(), throw_length(es); }
            let st = es.units.len;
            if id == 433 { for i in len { es.units.push(es.units[es.strs[s].start + i]); } }
            for k in need { es.units.push(es.units[es.strs[fill].start + (k % fl)]); }
            if id == 432 { for i in len { es.units.push(es.units[es.strs[s].start + i]); } }
            return v_str(js_tail(es, st)), true;
        },
        434 => {
            let n, ok2 = to_number(es, a0); if !ok2 { return v_undef(), false; }
            let c = to_integer_f(n);
            if c < 0.0 || c == 1.0 / 0.0 { throw_range(es, "Invalid count value"); return v_undef(), false; }
            return repeat_text(es, s, c);
        },
        435 => {
            let mark = es.ktmp.len;
            es.ktmp.push(s);
            for i in argc {
                let x, ok2 = to_string(es, es.stack[ab + i]);
                if !ok2 { es.ktmp.resize(mark); return v_undef(), false; }
                es.ktmp.push(x);
            }
            return text_result(es, concat_ktmp(es, mark));
        },
        437 => {
            let t, ok2 = to_string(es, a0);
            if !ok2 { return v_undef(), false; }
            let plain = locale_plain(es, s) && locale_plain(es, t);
            // Only the browser prelude uses true to request a collator fallback.
            // In standalone JS, true is an ordinary locales argument.
            if !plain && a1.k == VK_BOOL && a1.r != 0 && prelude_runs(es) { return v_undef(), true; }
            if plain { return v_int(locale_compare(es, s, t)), true; }
            let left = normalized_string(es, s, false, true);
            let right = normalized_string(es, t, false, true);
            if left < 0 || right < 0 { return v_undef(), throw_length(es); }
            return v_int(locale_compare(es, left, right)), true;
        },
        438 => {
            var compatible = false;
            var compose = true;
            if a0.k != VK_UNDEF {
                let form, ok2 = to_string(es, a0);
                if !ok2 { return v_undef(), false; }
                compatible = str_eq_ascii(es, form, "NFKC") || str_eq_ascii(es, form, "NFKD");
                compose = str_eq_ascii(es, form, "NFC") || str_eq_ascii(es, form, "NFKC");
                if !compatible && !compose && !str_eq_ascii(es, form, "NFD") {
                    throw_range(es, "Invalid normalization form");
                    return v_undef(), false;
                }
            }
            return text_result(es, normalized_string(es, s, compatible, compose));
        },
        445 => {
            var lone = false;
            if !text_fits(es, len) { return v_undef(), throw_length(es); }
            let u0 = es.units.len;
            var i: i64 = 0;
            while i < len {
                let c = unit_at(es, s, i);
                var u = c;
                if c >= 0xD800 && c < 0xE000 {
                    if c < 0xDC00 && i + 1 < len && unit_at(es, s, i + 1) >= 0xDC00 && unit_at(es, s, i + 1) < 0xE000 {
                        es.units.push(c as! u16);
                        i += 1;
                        u = unit_at(es, s, i);
                    } else { u = 0xFFFD; lone = true; }
                }
                es.units.push(u as! u16);
                i += 1;
            }
            if !lone { es.units.resize(u0); return v_str(s), true; }
            return v_str(js_tail(es, u0)), true;
        },
        444 => {
            var i: i64 = 0;
            while i < len {
                let c = unit_at(es, s, i);
                if c >= 0xD800 && c < 0xDC00 {
                    if i + 1 < len && unit_at(es, s, i + 1) >= 0xDC00 && unit_at(es, s, i + 1) < 0xE000 { i += 2; continue; }
                    return v_bool(false), true;
                }
                if c >= 0xDC00 && c < 0xE000 { return v_bool(false), true; }
                i += 1;
            }
            return v_bool(true), true;
        },
        446 => { return create_html(es, s, "a", "name", a0, true); },
        447 => { return create_html(es, s, "big", "", v_undef(), false); },
        448 => { return create_html(es, s, "blink", "", v_undef(), false); },
        449 => { return create_html(es, s, "b", "", v_undef(), false); },
        450 => { return create_html(es, s, "tt", "", v_undef(), false); },
        451 => { return create_html(es, s, "font", "color", a0, true); },
        452 => { return create_html(es, s, "font", "size", a0, true); },
        453 => { return create_html(es, s, "i", "", v_undef(), false); },
        454 => { return create_html(es, s, "a", "href", a0, true); },
        455 => { return create_html(es, s, "small", "", v_undef(), false); },
        456 => { return create_html(es, s, "strike", "", v_undef(), false); },
        457 => { return create_html(es, s, "sub", "", v_undef(), false); },
        458 => { return create_html(es, s, "sup", "", v_undef(), false); },
        _ => { return v_undef(), true; },
    }
}
recursive fn create_html(es: Es&, s: i64, tag: const u8[:], attr: const u8[:], val: Val, has_attr: bool) -> Val, bool {
    var vs: i64 = -1;
    var vlen: i64 = 0;
    var vesc: i64 = 0;
    if has_attr {
        let v_id, ok = to_string(es, val);
        if !ok { return v_undef(), false; }
        vs = v_id;
        vlen = es.strs[vs].len;
        let vst = es.strs[vs].start;
        for i in vlen {
            if es.units[vst + i] == 0x22 { vesc += 6; } else { vesc += 1; }
        }
    }
    let slen = es.strs[s].len;
    let extra = if has_attr { 1 + attr.len + 2 + vesc + 1 } else { 0 };
    let total = 1 + tag.len + extra + 1 + slen + 2 + tag.len + 1;
    if !text_fits(es, total) { return v_undef(), throw_length(es); }
    let u0 = es.units.len;
    es.units.push('<');
    for b in tag { es.units.push(b); }
    if has_attr {
        es.units.push(' ');
        for b in attr { es.units.push(b); }
        es.units.push('=');
        es.units.push('"');
        let vst = es.strs[vs].start;
        for i in vlen {
            let c = es.units[vst + i];
            if c == 0x22 {
                es.units.push('&');
                es.units.push('q');
                es.units.push('u');
                es.units.push('o');
                es.units.push('t');
                es.units.push(';');
            } else {
                es.units.push(c);
            }
        }
        es.units.push('"');
    }
    es.units.push('>');
    let sst = es.strs[s].start;
    for i in slen { es.units.push(es.units[sst + i]); }
    es.units.push('<');
    es.units.push('/');
    for b in tag { es.units.push(b); }
    es.units.push('>');
    return fresh_text_result(es, js_tail(es, u0)), true;
}
fn rel_index_pos(n: f64, len: i64) -> i64 {
    let x = to_integer_f(n);
    if x < 0.0 { return 0; }
    if x > (len as f64) { return len; }
    return x as! i64;
}
// Letters and digits of ASCII and spaces only, so that no collation rule applies.
fn locale_plain(es: const Es&, s: i64) -> bool {
    let st = es.strs[s];
    for u in es.units[st.start..st.start + st.len] {
        if !(u == 32 || (u >= 48 && u <= 57) || (u >= 65 && u <= 90) || (u >= 97 && u <= 122)) { return false; }
    }
    return true;
}
// Simplified localeCompare: case-insensitive first, then lowercase-before-uppercase.
fn locale_compare(es: const Es&, a: i64, b: i64) -> i64 {
    let la = es.strs[a].len;
    let lb = es.strs[b].len;
    var i: i64 = 0;
    while i < la && i < lb {
        let ca = lower_unit(unit_at(es, a, i));
        let cb = lower_unit(unit_at(es, b, i));
        if ca != cb { if ca < cb { return -1; } return 1; }
        i += 1;
    }
    if la != lb { if la < lb { return -1; } return 1; }
    i = 0;
    while i < la {
        let ca = unit_at(es, a, i);
        let cb = unit_at(es, b, i);
        if ca != cb { if ca > cb { return -1; } return 1; }
        i += 1;
    }
    return 0;
}

// ---------------------------------------------------------------------------
// Number

recursive fn this_number(es: Es&, this: Val) -> f64, bool {
    if this.k == VK_NUM { return this.n, true; }
    if this.k == VK_OBJ && es.objs[this.r].cls == OC_NUMBER { return pv_num(es.objs[this.r].pv), true; }
    throw_type(es, "Number.prototype.valueOf requires that 'this' be a Number");
    return 0.0, false;
}

fn radix_string(es: Es&, n: f64, radix: i64) -> i64 {
    if n != n { return atom(es, "NaN"); }
    if n == 1.0 / 0.0 { return atom(es, "Infinity"); }
    if n == -1.0 / 0.0 { return atom(es, "-Infinity"); }
    var x = n;
    var neg = false;
    if x < 0.0 { neg = true; x = -x; }
    var ip = floor(x);
    var fp = x - ip;
    var digits: u16[>..] = [];
    if ip == 0.0 { digits.push(48); }
    while ip >= 1.0 {
        let d = (ip - floor(ip / (radix as f64)) * (radix as f64)) as! i64;
        digits.push(digit_char(d));
        ip = floor(ip / (radix as f64));
    }
    var out: u16[>..] = [];
    if neg { out.push(45); }
    var k = digits.len - 1;
    while k >= 0 { out.push(digits[k]); k -= 1; }
    if fp > 0.0 {
        out.push(46);
        var cnt = 0;
        while fp > 0.0 && cnt < 52 {
            fp = fp * (radix as f64);
            let d = floor(fp);
            out.push(digit_char(d as! i64));
            fp = fp - d;
            cnt += 1;
        }
    }
    return js_units(es, out[..]);
}
fn digit_char(d: i64) -> u16 {
    if d < 10 { return (48 + d) as! u16; }
    return (87 + d) as! u16;
}

// The same for 0 <= v < 2^63 without a big number, or false when v is too small
// to do so. The fraction is held exactly, 60 bits in `a` and what is below them in `b`.
fn short_fixed(out: u16[>..]&, v: f64, digits: i64) -> bool {
    let bits = f64_bits(v);
    let e = ((bits >> 52) & 0x7FF) as! i64;
    var m = bits & 0xFFFFFFFFFFFFF;
    if e != 0 { m = m | 0x10000000000000; }
    if m != 0 && (e < 956 || e > 1085) { return false; }
    let below: i64 = if m == 0 { 0 } else { 1075 - e };  // how many bits of m are fraction
    var whole: u64 = m;
    var a: u64 = 0;
    var b: u64 = 0;
    var rest: u64 = 0;
    if below <= 0 { whole = m << ((-below) as! u64); }
    else {
        whole = if below < 64 { m >> (below as! u64) } else { 0 };
        let f = if below < 64 { m & (((1 as u64) << (below as! u64)) - 1) } else { m };
        if below <= 60 { a = f << ((60 - below) as! u64); }
        else {
            rest = (below - 60) as! u64;
            a = f >> rest;
            b = f & (((1 as u64) << rest) - 1);
        }
    }
    let start = out.len;
    var ip: u16[20] = [0; 20];
    var n: i64 = 0;
    loop { ip[n] = (48 + whole % 10) as! u16; whole = whole / 10; n += 1; if whole == 0 { break; } }
    while n > 0 { n -= 1; out.push(ip[n]); }
    if digits > 0 { out.push(46); }
    let ones: u64 = ((1 as u64) << 60) - 1;
    for _i in digits {
        b = b * 10;
        a = a * 10 + (b >> rest);
        b = b & (((1 as u64) << rest) - 1);
        out.push((48 + (a >> 60)) as! u16);
        a = a & ones;
    }
    if (a >> 59) == 0 { return true; }
    var j = out.len - 1;
    while j >= start {
        if out[j] == 57 { out[j] = 48; }
        else if out[j] != 46 { out[j] = out[j] + 1; return true; }
        j -= 1;
    }
    // all nines: 9.99 -> 10.00
    out.push(48);
    j = out.len - 1;
    while j > start { out[j] = out[j - 1]; j -= 1; }
    out[start] = 49;
    return true;
}
// Format with fixed fraction digits (correctly rounded using integer arithmetic where feasible).
fn to_fixed_units(out: u16[>..]&, x: f64, digits: i64) {
    var v = x;
    if v < 0.0 { out.push(45); v = -v; }
    if v >= 1e21 {
        var sc: u8[>..] = [];
        num_to_units(out, v, sc);
        return;
    }
    if short_fixed(out, v, digits) { return; }
    // Exact decimal expansion of the double, then round half up on the digit string.
    var dec: u8[>..] = [];
    exact_decimal(v, dec);
    // dec holds "int.frac" digits exactly
    var dot = dec.len;
    for c, i in dec { if c == 46 { dot = i; break; } }
    var frac: u8[>..] = [];
    if dot + 1 < dec.len { frac.append(dec[dot + 1..dec.len]); }
    while frac.len < digits + 1 { frac.push(48); }
    // round at position digits
    var all: u8[>..] = [];
    if dot > 0 { all.append(dec[0..dot]); }
    if digits > 0 { all.append(frac[0..digits]); }
    var round_up = frac[digits] >= 53;
    if round_up {
        var j = all.len - 1;
        loop {
            if j < 0 { insert_at(all, 0, 49 as u8); break; }
            if all[j] == 57 { all[j] = 48; j -= 1; continue; }
            all[j] = all[j] + 1;
            break;
        }
    }
    let ilen = all.len - digits;
    for j in ilen { out.push(all[j] as u16); }
    if digits > 0 {
        out.push(46);
        for j in digits { out.push(all[ilen + j] as u16); }
    }
}
// Exact decimal representation of a non-negative finite double.
fn exact_decimal(v: f64, out: u8[>..]&) {
    let bits = f64_bits(v);
    let e = ((bits >> 52) & 0x7FF) as! i64;
    var m = bits & 0xFFFFFFFFFFFFF;
    var exp: i64 = 0;
    if e == 0 { exp = -1074; } else { m = m | 0x10000000000000; exp = e - 1075; }
    // value = m * 2^exp. Use big decimal digits array (little-endian base 10).
    var d: i64[>..] = [];
    var mm = m;
    if mm == 0 { d.push(0); }
    while mm > 0 { d.push((mm % 10) as! i64); mm = mm / 10; }
    var frac_digits: i64 = 0;
    if exp > 0 {
        for k in exp {
            var carry: i64 = 0;
            for j in d.len { let t = d[j] * 2 + carry; d[j] = t % 10; carry = t / 10; }
            if carry > 0 { d.push(carry); }
        }
    } else if exp < 0 {
        // multiply by 5^-exp and shift decimal point by -exp
        for k in -exp {
            var carry: i64 = 0;
            for j in d.len { let t = d[j] * 5 + carry; d[j] = t % 10; carry = t / 10; }
            while carry > 0 { d.push(carry % 10); carry = carry / 10; }
        }
        frac_digits = -exp;
    }
    while d.len <= frac_digits { d.push(0); }
    var k = d.len - 1;
    while k >= frac_digits { out.push((48 + d[k]) as! u8); k -= 1; }
    if frac_digits > 0 {
        out.push(46);
        k = frac_digits - 1;
        while k >= 0 { out.push((48 + d[k]) as! u8); k -= 1; }
    }
}

// toPrecision / toExponential via exact decimal digits.
fn sig_digits(v: f64, p: i64, digs: u8[>..]&) -> i64 {
    return rounded_digits(v, p, digs, false);
}
fn rounded_digits(v: f64, p: i64, digs: u8[>..]&, ties_even: bool) -> i64 {
    // returns decimal exponent e such that value ≈ 0.d1d2... * 10^(e+1) i.e. d1.d2... * 10^e
    var dec: u8[>..] = [];
    exact_decimal(v, dec);
    var all: u8[>..] = [];
    var dot = dec.len;
    for c, i in dec { if c == 46 { dot = i; } else { all.push(c); } }
    // first nonzero
    var first: i64 = 0;
    while first < all.len && all[first] == 48 { first += 1; }
    if first == all.len { for i in p { digs.push(48); } return 0; }
    let e = dot - 1 - first;
    for i in p {
        if first + i < all.len { digs.push(all[first + i]); } else { digs.push(48); }
    }
    var round_up = first + p < all.len && all[first + p] >= 53;
    if ties_even && round_up && all[first + p] == 53 && (digs[p - 1] & 1) == 0 {
        round_up = false;
        for i in first + p + 1..all.len { if all[i] != 48 { round_up = true; break; } }
    }
    var exp = e;
    if round_up {
        var j = p - 1;
        loop {
            if j < 0 { insert_at(digs, 0, 49 as u8); digs.pop(); exp += 1; break; }
            if digs[j] == 57 { digs[j] = 48; j -= 1; continue; }
            digs[j] = digs[j] + 1;
            break;
        }
    }
    return exp;
}

recursive fn native_number(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    match id {
        500 => {
            var n = 0.0;
            if argc > 0 {
                let x, ok = to_numeric(es, a0);
                if !ok { return v_undef(), false; }
                n = x.n;
                if x.k == VK_BIG { n = big_to_num(es, x.r); }
            }
            if construct {
                let o, ok = ordinary_create_from(es, nt, P_NUMBER, OC_NUMBER);
                if !ok { return v_undef(), false; }
                es.objs[o].pv = val_pack_num(n);
                return v_obj(o), true;
            }
            return v_num(n), true;
        },
        501 => { return v_bool(a0.k == VK_NUM && a0.n != a0.n), true; },
        502 => { return v_bool(a0.k == VK_NUM && num_is_finite(a0.n)), true; },
        503 => { return v_bool(a0.k == VK_NUM && num_is_finite(a0.n) && floor(a0.n) == a0.n), true; },
        504 => { return v_bool(a0.k == VK_NUM && num_is_finite(a0.n) && floor(a0.n) == a0.n && abs(a0.n) <= 9007199254740991.0), true; },
        510, 514 => {
            let n, ok = this_number(es, this);
            if !ok { return v_undef(), false; }
            var radix: i64 = 10;
            if id == 510 && a0.k != VK_UNDEF {
                let r, ok2 = to_number(es, a0);
                radix = to_integer_f(r) as! i64;
                if radix < 2 || radix > 36 { throw_range(es, "toString() radix must be between 2 and 36"); return v_undef(), false; }
            }
            if radix == 10 { return v_str(number_text(es, n, true)), true; }
            return v_str(radix_string(es, n, radix)), true;
        },
        511 => {
            let n, ok = this_number(es, this);
            if !ok { return v_undef(), false; }
            let dn, ok2 = to_number(es, a0);
            let d = to_integer_f(dn);
            if d < 0.0 || d > 100.0 { throw_range(es, "toFixed() digits argument must be between 0 and 100"); return v_undef(), false; }
            if n != n { return v_str(atom(es, "NaN")), true; }
            if !num_is_finite(n) { return v_str(num_to_str(es, n)), true; }
            var out: u16[>..] = [];
            var x = n;
            if x == 0.0 { x = 0.0; }
            to_fixed_units(out, x, d as! i64);
            if out.len > 1 && out[0] == 45 {
                // "-0.00" -> keep sign only when nonzero digits? JS keeps "-0.00" for -0.001; but (-0).toFixed -> "0"
            }
            return v_str(js_units(es, out[..])), true;
        },
        512 => { let n, ok = this_number(es, this); return v_num(n), ok; },
        513, 515 => {
            let n, ok = this_number(es, this);
            if !ok { return v_undef(), false; }
            if a0.k == VK_UNDEF && id == 513 { return v_str(num_to_str(es, n)), true; }
            if !num_is_finite(n) { return v_str(num_to_str(es, n)), true; }
            let pn, ok2 = to_number(es, a0);
            var p = to_integer_f(pn) as! i64;
            var out: u16[>..] = [];
            var x = n;
            if x < 0.0 { out.push(45); x = -x; }
            if id == 515 {
                if a0.k == VK_UNDEF {
                    // as many digits as necessary
                    var sc: u8[>..] = [];
                    var tmp: u16[>..] = [];
                    num_to_units(tmp, x, sc);
                    // count significant digits from shortest repr
                    var sig: i64 = 0;
                    var seen = false;
                    for c in tmp {
                        if c == 101 { break; }
                        if c >= 49 && c <= 57 { seen = true; }
                        if c >= 48 && c <= 57 && seen { sig += 1; }
                    }
                    // trailing zeros of integer part counted; strip them
                    p = max(sig - 1, 0);
                    var digs2: u8[>..] = [];
                    let e2 = sig_digits(x, p + 1, digs2);
                    while p > 0 && digs2[p] == 48 { p -= 1; }
                    emit_exp(out, digs2[..p + 1], e2);
                    return v_str(js_units(es, out[..])), true;
                }
                if p < 0 || p > 100 { throw_range(es, "toExponential() argument must be between 0 and 100"); return v_undef(), false; }
                var digs: u8[>..] = [];
                var e = 0;
                if x == 0.0 { for i in p + 1 { digs.push(48); } } else { e = sig_digits(x, p + 1, digs); }
                emit_exp(out, digs[..], e);
                return v_str(js_units(es, out[..])), true;
            }
            if p < 1 || p > 100 { throw_range(es, "toPrecision() argument must be between 1 and 100"); return v_undef(), false; }
            var digs: u8[>..] = [];
            var e: i64 = 0;
            if x == 0.0 { for i in p { digs.push(48); } } else { e = sig_digits(x, p, digs); }
            if e < -6 || e >= p {
                emit_exp(out, digs[..], e);
            } else if e >= 0 {
                for i in e + 1 { out.push(digs[i] as u16); }
                if p > e + 1 { out.push(46); for i in e + 1..p { out.push(digs[i] as u16); } }
            } else {
                out.push(48); out.push(46);
                for i in -e - 1 { out.push(48); }
                for c in digs { out.push(c as u16); }
            }
            return v_str(js_units(es, out[..])), true;
        },
        520 => {
            let b = truthy(es, a0);
            if construct {
                let o, ok = ordinary_create_from(es, nt, P_BOOLEAN, OC_BOOLEAN);
                if !ok { return v_undef(), false; }
                es.objs[o].pv = if b { PV_TRUE } else { PV_FALSE };
                return v_obj(o), true;
            }
            return v_bool(b), true;
        },
        521, 522 => {
            var b = false;
            if this.k == VK_BOOL { b = this.r != 0; }
            else if this.k == VK_OBJ && es.objs[this.r].cls == OC_BOOLEAN { b = pv_r(es.objs[this.r].pv) != 0; }
            else { throw_type(es, "Boolean.prototype method requires that 'this' be a Boolean"); return v_undef(), false; }
            if id == 522 { return v_bool(b), true; }
            if b { return v_str(A_TRUE), true; }
            return v_str(A_FALSE), true;
        },
        530 => {
            if construct { throw_type(es, "Symbol is not a constructor"); return v_undef(), false; }
            var d: i64 = -1;
            if a0.k != VK_UNDEF { let s, ok = to_string(es, a0); if !ok { return v_undef(), false; } d = s; }
            return v_sym(sym_new(es, d)), true;
        },
        531 => {
            let s, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let k = intern(es, s);
            let found = es.host_obj_cache.get(k + 8000000000000);
            if found { return v_sym(found), true; }
            let sy = sym_new(es, k);
            es.syms[sy].registered = true;
            es.host_obj_cache.insert(k + 8000000000000, sy);
            return v_sym(sy), true;
        },
        532 => {
            if a0.k != VK_SYM { throw_type(es, "Symbol.keyFor argument is not a symbol"); return v_undef(), false; }
            if es.syms[a0.r].registered { return v_str(es.syms[a0.r].desc), true; }
            return v_undef(), true;
        },
        533, 534, 535 => {
            var sy: i64 = -1;
            if this.k == VK_SYM { sy = this.r; }
            else if this.k == VK_OBJ && es.objs[this.r].cls == OC_SYMBOL { sy = pv_r(es.objs[this.r].pv); }
            else { throw_type(es, "Symbol.prototype method requires a Symbol"); return v_undef(), false; }
            if id == 534 { return v_sym(sy), true; }
            let d = es.syms[sy].desc;
            if id == 535 { if d < 0 { return v_undef(), true; } return v_str(d), true; }
            // Twice, see below.
            if d >= 0 && !text_fits(es, es.strs[d].len * 2) { return v_undef(), throw_length(es); }
            es.ubuf.clear();
            push_ascii(es.ubuf, "Symbol(");
            if d >= 0 { for i in es.strs[d].len { es.ubuf.push(es.units[es.strs[d].start + i]); } }
            push_ascii(es.ubuf, ")");
            return v_str(js_units(es, es.ubuf[..])), true;
        },
        _ => { return v_undef(), true; },
    }
}
fn emit_exp(out: u16[>..]&, digs: const u8[:], e: i64) {
    out.push(digs[0] as u16);
    if digs.len > 1 { out.push(46); for i in 1..digs.len { out.push(digs[i] as u16); } }
    out.push(101);
    if e < 0 { out.push(45); } else { out.push(43); }
    var sc: u8[>..] = [];
    format(sc, abs(e));
    for c in sc { out.push(c as u16); }
}

// ---------------------------------------------------------------------------
// Math

fn xorshift(es: Es&) -> f64 {
    var x = es.random_state;
    x = x ^ (x << 13);
    x = x ^ (x >> 7);
    x = x ^ (x << 17);
    es.random_state = x;
    return ((x >> 11) as f64) / 9007199254740992.0;
}

fn js_round(x: f64) -> f64 {
    if x != x || !num_is_finite(x) { return x; }
    if x == 0.0 { return x; }
    if x > 0.0 && x < 0.5 { return 0.0; }
    if x < 0.0 && x >= -0.5 { return -0.0; }
    return floor(x + 0.5);
}

recursive fn native_math(es: Es&, id: i64, this: Val, ab: i64, argc: i64) -> Val, bool {
    if id == 628 || id == 629 || id == 631 {
        var r = 1.0 / 0.0;
        if id == 629 { r = -1.0 / 0.0; }
        if id == 631 { r = 0.0; }
        var nan = false;
        var inf = false;
        for i in argc {
            let n, ok = to_number(es, es.stack[ab + i]);
            if !ok { return v_undef(), false; }
            if n != n { nan = true; continue; }
            if id == 631 { if !num_is_finite(n) { inf = true; } r = r + n * n; continue; }
            if id == 628 { if n < r || (n == 0.0 && r == 0.0 && is_neg_zero(n)) { r = n; } }
            else { if n > r || (n == 0.0 && r == 0.0 && is_neg_zero(r)) { r = n; } }
        }
        if id == 631 { if inf { return v_num(1.0 / 0.0), true; } if nan { return v_num(0.0 / 0.0), true; } return v_num(sqrt(r)), true; }
        if nan { return v_num(0.0 / 0.0), true; }
        return v_num(r), true;
    }
    if id == 630 { return v_num(xorshift(es)), true; }
    let x, ok = to_number(es, arg(es, ab, argc, 0));
    if !ok { return v_undef(), false; }
    if id == 608 || id == 621 || id == 633 {
        let y, ok2 = to_number(es, arg(es, ab, argc, 1));
        if !ok2 { return v_undef(), false; }
        if id == 608 { return v_num(js_pow(x, y)), true; }
        if id == 621 { return v_num(m_atan2(x, y)), true; }
        let a = to_int32(x);
        let b = to_int32(y);
        return v_int(to_int32(((a * b) & 0xFFFFFFFF) as f64)), true;
    }
    var r = 0.0;
    match id {
        600 => { r = abs(x); },
        601 => { r = floor(x); },
        602 => { r = ceil(x); },
        603 => { r = js_round(x); },
        604 => { r = trunc_f(x); if x != x { r = x; } },
        605 => { if x > 0.0 { r = 1.0; } else if x < 0.0 { r = -1.0; } else { r = x; } },
        606 => { r = sqrt(x); },
        607 => { if x < 0.0 { r = -m_pow(-x, 1.0 / 3.0); } else { r = m_pow(x, 1.0 / 3.0); } let rr = js_round(r); if rr * rr * rr == x { r = rr; } },
        609 => { r = m_exp(x); },
        610 => { if abs(x) < 1e-5 { r = x + x * x / 2.0 + x * x * x / 6.0; } else { r = m_exp(x) - 1.0; } },
        611 => { r = m_log(x); },
        612 => { r = m_log(x) / 0.6931471805599453; let rr = js_round(r); if m_pow(2.0, rr) == x { r = rr; } },
        613 => { r = m_log(x) / 2.302585092994046; let rr = js_round(r); if m_pow(10.0, rr) == x { r = rr; } },
        614 => { if abs(x) < 1e-5 { r = x - x * x / 2.0 + x * x * x / 3.0; } else { r = m_log(1.0 + x); } },
        615 => { r = m_sin(x); },
        616 => { r = m_cos(x); },
        617 => { r = m_tan(x); },
        618 => { r = m_asin(x); },
        619 => { r = m_acos(x); },
        620 => { r = m_atan(x); },
        622 => { r = (m_exp(x) - m_exp(-x)) / 2.0; },
        623 => { r = (m_exp(x) + m_exp(-x)) / 2.0; },
        624 => { if x > 20.0 { r = 1.0; } else if x < -20.0 { r = -1.0; } else { let a = m_exp(2.0 * x); r = (a - 1.0) / (a + 1.0); } },
        625 => { if x == 0.0 { r = x; } else { r = m_log(x + sqrt(x * x + 1.0)); } },
        626 => { r = m_log(x + sqrt(x * x - 1.0)); },
        627 => { r = 0.5 * m_log((1.0 + x) / (1.0 - x)); },
        632 => { r = (x as f32) as f64; },
        634 => {
            var u = to_uint32(x);
            var c: i64 = 0;
            if u == 0 { r = 32.0; } else {
                while (u & 0x80000000) == 0 { u = u << 1; c += 1; }
                r = c as f64;
            }
        },
        _ => {},
    }
    return v_num(r), true;
}
fn is_neg_zero(x: f64) -> bool { return x == 0.0 && 1.0 / x < 0.0; }

// ---------------------------------------------------------------------------
// JSON

struct JsonP {
    s: i64, pos: i64, len: i64,
    base: i64 = 0, // where the text of s starts in es.units
    capture: bool = false,
    // Records repeat their names in the same order, so the name that came after
    // the last one before is probably next. Only names written without escapes.
    last_key: i64 = 0,
    after: i32[32] = [-1; 32],
}

fn json_record(es: Es&, obj: i64, key: i64, v: Val, start: i64, end: i64) {
    let k = pkey(obj, key);
    es.jkeys.push(k);
    es.jsources.insert(k, JsonSource { value: val_pack(v), start: start as i32, end: end as i32 });
}

// A command line is transient. JSON strings decoded from it have their
// own storage, so keep the input outside the VM's persistent text arena.
fn json_unit(es: const Es&, p: const JsonP&, pos: i64) -> i64 {
    if p.s < 0 { return es.wire_text[pos] as i64; }
    return es.units[p.base + pos] as i64;
}
fn json_ws(es: const Es&, p: JsonP&) {
    let len = p.len;
    if p.pos >= len { return; }
    if p.s >= 0 {
        let base = es.strs[p.s].start;
        while p.pos < len {
            let c: i64 = es.units[base + p.pos];
            if c == 32 || c == 9 || c == 10 || c == 13 { p.pos += 1; } else { break; }
        }
    } else {
        while p.pos < len {
            let c: i64 = es.wire_text[p.pos];
            if c == 32 || c == 9 || c == 10 || c == 13 { p.pos += 1; } else { break; }
        }
    }
}
fn json_err(es: Es&, p: const JsonP&) -> bool {
    es.buf.clear();
    if p.pos >= p.len { es.buf.append("Unexpected end of JSON input"); }
    else {
        es.buf.append("Unexpected token '");
        push_utf8_cp(es.buf, json_unit(es, p, p.pos));
        es.buf.append("', ... is not valid JSON");
    }
    es.exc = make_error(es, P_SYNTAX_ERROR, es.buf[..]);
    return false;
}
inline fn json_skip_ws(es: const Es&, p: JsonP&) {
    if p.pos < p.len && json_unit(es, p, p.pos) <= 32 { json_ws(es, p); }
}
fn json_key(es: Es&, p: JsonP&) -> i64, bool {
    let saved = p.pos;
    p.pos += 1;
    let start = p.pos;
    let s = p.s;
    let len = p.len;
    if s >= 0 {
        let base = p.base;
        let slot = p.last_key & 31;
        let guess: i64 = p.after[slot];
        if guess >= 0 {
            let name = es.strs[guess];
            let end = start + name.len;
            if end < len && es.units[base + end] == 34 && es.units[base + start..base + end] == es.units[name.start..name.start + name.len] {
                p.pos = end + 1;
                p.last_key = guess;
                return guess, true;
            }
        }
        while p.pos < len {
            let c: i64 = es.units[base + p.pos];
            if c == 34 {
                let end = p.pos;
                p.pos += 1;
                let slen = end - start;
                if slen == 0 { return A_EMPTY, true; }
                let ubase = base + start;
                let hit = existing_atom(es, es.units[ubase..ubase + slen], str_hash_units(es.units[ubase..ubase + slen]));
                let key = if hit >= 0 { permanent_atom(es, hit) } else { intern(es, str_slice(es, s, start, end)) };
                p.after[slot] = key as i32;
                p.last_key = key;
                return key, true;
            }
            if c < 32 || c == 92 { break; }
            p.pos += 1;
        }
    } else {
        while p.pos < len {
            let c: i64 = es.wire_text[p.pos];
            if c == 34 {
                let end = p.pos;
                p.pos += 1;
                let slen = end - start;
                if slen == 0 { return A_EMPTY, true; }
                let hit = existing_atom(es, es.wire_text[start..end], str_hash_units(es.wire_text[start..end]));
                if hit >= 0 { return permanent_atom(es, hit), true; }
                let ustart = es.units.len;
                es.units.append(es.wire_text[start..end]);
                return intern(es, str_from_tail(es, ustart)), true;
            }
            if c < 32 || c == 92 { break; }
            p.pos += 1;
        }
    }
    p.pos = saved;
    let k, ok = json_string(es, p);
    if !ok { return A_EMPTY, false; }
    return intern(es, k), true;
}
recursive fn json_value(es: Es&, p: JsonP&, depth: i64) -> Val, bool {
    json_skip_ws(es, p);
    if p.pos >= p.len { json_err(es, p); return v_undef(), false; }
    if depth > 5000 { throw_range(es, "Maximum call stack size exceeded"); return v_undef(), false; }
    let c = json_unit(es, p, p.pos);
    if c == 123 {
        p.pos += 1;
        let o = plain_obj(es);
        json_skip_ws(es, p);
        if p.pos < p.len && json_unit(es, p, p.pos) == 125 { p.pos += 1; return v_obj(o), true; }
        loop {
            json_skip_ws(es, p);
            if p.pos >= p.len || json_unit(es, p, p.pos) != 34 { json_err(es, p); return v_undef(), false; }
            let key, ok = json_key(es, p);
            if !ok { return v_undef(), false; }
            json_skip_ws(es, p);
            if p.pos >= p.len || json_unit(es, p, p.pos) != 58 { json_err(es, p); return v_undef(), false; }
            p.pos += 1;
            if p.capture { json_skip_ws(es, p); }
            let start = p.pos;
            let v, ok2 = json_value(es, p, depth + 1);
            if !ok2 { return v_undef(), false; }
            if p.capture { json_record(es, o, key, v, start, p.pos); }
            if es.objs[o].count == 0 { add_prop(es, o, key, v, PF_DEFAULT); }
            else { put_prop(es, o, key, v, PF_DEFAULT); }
            json_skip_ws(es, p);
            if p.pos >= p.len { json_err(es, p); return v_undef(), false; }
            let d = json_unit(es, p, p.pos);
            p.pos += 1;
            if d == 44 { continue; }
            if d == 125 { break; }
            p.pos -= 1;
            json_err(es, p);
            return v_undef(), false;
        }
        return v_obj(o), true;
    }
    if c == 91 {
        p.pos += 1;
        let a = array_new(es);
        json_skip_ws(es, p);
        if p.pos < p.len && json_unit(es, p, p.pos) == 93 { p.pos += 1; return v_obj(a), true; }
        loop {
            if p.capture { json_skip_ws(es, p); }
            let start = p.pos;
            let v, ok = json_value(es, p, depth + 1);
            if !ok { return v_undef(), false; }
            if p.capture {
                let key = index_atom(es, es.objs[a].el_len);
                json_record(es, a, key, v, start, p.pos);
            }
            el_push(es, a, v);
            json_skip_ws(es, p);
            if p.pos >= p.len { json_err(es, p); return v_undef(), false; }
            let d = json_unit(es, p, p.pos);
            p.pos += 1;
            if d == 44 { continue; }
            if d == 93 { break; }
            p.pos -= 1;
            json_err(es, p);
            return v_undef(), false;
        }
        return v_obj(a), true;
    }
    if c == 34 {
        let s, ok = json_string(es, p);
        return v_str(s), ok;
    }
    if c == 116 && json_lit(es, p, "true") { return v_bool(true), true; }
    if c == 102 && json_lit(es, p, "false") { return v_bool(false), true; }
    if c == 110 && json_lit(es, p, "null") { return v_null(), true; }
    if c == 45 || (c >= 48 && c <= 57) {
        let st = p.pos;
        var neg = false;
        if c == 45 { neg = true; p.pos += 1; }
        if p.pos >= p.len { json_err(es, p); return v_undef(), false; }
        let first = json_unit(es, p, p.pos);
        var acc: i64 = 0;
        var digits: i64 = 0;
        if first == 48 {
            p.pos += 1;
            digits = 1;
        } else if first >= 49 && first <= 57 {
            while p.pos < p.len {
                let d = json_unit(es, p, p.pos);
                if d < 48 || d > 57 { break; }
                if digits < 15 { acc = acc * 10 + (d - 48); }
                digits += 1;
                p.pos += 1;
            }
        } else { json_err(es, p); return v_undef(), false; }
        var is_flt = false;
        if p.pos < p.len && json_unit(es, p, p.pos) == 46 {
            is_flt = true;
            p.pos += 1;
            if p.pos >= p.len || !is_digit_u(json_unit(es, p, p.pos)) { json_err(es, p); return v_undef(), false; }
            var scale: i64 = 1;
            while p.pos < p.len {
                let d = json_unit(es, p, p.pos);
                if d < 48 || d > 57 { break; }
                if digits < 15 { acc = acc * 10 + (d - 48); scale *= 10; }
                digits += 1;
                p.pos += 1;
            }
            // Both are exact, so the division rounds once.
            if digits <= 15 && (p.pos >= p.len || (json_unit(es, p, p.pos) | 32) != 101) {
                let value = (acc as f64) / (scale as f64);
                return v_num(if neg { -value } else { value }), true;
            }
        }
        if p.pos < p.len && (json_unit(es, p, p.pos) == 101 || json_unit(es, p, p.pos) == 69) {
            is_flt = true;
            p.pos += 1;
            if p.pos < p.len && (json_unit(es, p, p.pos) == 43 || json_unit(es, p, p.pos) == 45) { p.pos += 1; }
            if p.pos >= p.len || !is_digit_u(json_unit(es, p, p.pos)) { json_err(es, p); return v_undef(), false; }
            while p.pos < p.len && is_digit_u(json_unit(es, p, p.pos)) { p.pos += 1; }
        }
        if !is_flt && digits <= 15 {
            if neg {
                if acc == 0 { return v_num(-0.0), true; }
                return v_num(-(acc as f64)), true;
            }
            return v_num(acc as f64), true;
        }
        es.buf.clear();
        let d0 = if neg { st + 1 } else { st };
        for i in d0..p.pos { es.buf.push(json_unit(es, p, i) as! u8); }
        let fv, fok = parse_flt(es.buf[..]);
        if !fok { return v_num(0.0 / 0.0), true; }
        if neg { return v_num(-fv), true; }
        return v_num(fv), true;
    }
    json_err(es, p);
    return v_undef(), false;
}
fn is_digit_u(c: i64) -> bool { return c >= 48 && c <= 57; }
fn json_lit(es: const Es&, p: JsonP&, lit: const u8[:]) -> bool {
    if p.pos + lit.len > p.len { return false; }
    for c, i in lit { if json_unit(es, p, p.pos + i) != (c as i64) { return false; } }
    p.pos += lit.len;
    return true;
}
// Automation clients repeatedly send the same helpers. Native command
// strings already outlive the call. Reuse an exact match before appending
// another copy. This table never holds a collectible JS string.
fn wire_string(es: Es&, text: const u16[:]) -> i64 {
    if es.wire_ids.len == 0 { es.wire_ids.resize(256, -1); }
    let slot = (text.len ^ (str_hash_units(text[..32]) as! i64)) & 255;
    let old = es.wire_ids[slot];
    if old >= 0 && str_units(es, old) == text { return old; }
    // This branch only handles strings longer than the short text cache,
    // so the new entry can take a free slot before any consumer sees it.
    let id = manage_result(es, str_new_units(es, text));
    es.wire_ids[slot] = id;
    return id;
}
fn json_string_esc(es: Es&, p: JsonP&, start: i64) -> i64, bool {
    let s = p.s;
    let len = p.len;
    let base = if s >= 0 { es.strs[s].start } else { 0 };
    var st: i64[2] = [0, 0];
    let rc = if s >= 0 {
        jit_json_str_measure(es.units[base..base + len], start, p.pos, st[..])
    } else {
        jit_json_str_measure(es.wire_text[0..len], start, p.pos, st[..])
    };
    if rc == 0 {
        p.pos = st[0];
        json_err(es, p);
        return A_EMPTY, false;
    }
    if rc == 1 {
        let after_q = st[0];
        let out_len = st[1];
        p.pos = after_q;
        let ustart = es.units.len;
        es.units.resize(ustart + out_len, 0);
        if s >= 0 {
            jit_json_str_decode(es.units[base..base + len], start, after_q - 1, es.units[ustart..ustart + out_len]);
        } else {
            jit_json_str_decode(es.wire_text[0..len], start, after_q - 1, es.units[ustart..ustart + out_len]);
        }
        if s < 0 && out_len > 128 && !es.gc_host {
            if es.wire_ids.len == 0 { es.wire_ids.resize(256, -1); }
            let slot = (out_len ^ (str_hash_units(es.units[ustart..ustart + 32]) as! i64)) & 255;
            let old = es.wire_ids[slot];
            if old >= 0 && str_units(es, old) == es.units[ustart..ustart + out_len] {
                es.units.resize(ustart);
                return old, true;
            }
            let id = manage_result(es, str_from_tail(es, ustart));
            es.wire_ids[slot] = id;
            return id, true;
        }
        if es.gc_host || es.gc_floor > 0 { return js_tail(es, ustart), true; }
        return str_from_tail(es, ustart), true;
    }
    var out: u16[>..] = [];
    if p.pos > start {
        if s >= 0 {
            out.append(es.units[base + start..base + p.pos]);
        } else {
            out.append(es.wire_text[start..p.pos]);
        }
    }
    while p.pos < len {
        let run0 = p.pos;
        var c: i64 = 0;
        if s >= 0 {
            while p.pos < len {
                c = es.units[base + p.pos] as i64;
                if c == 34 || c == 92 || c < 32 { break; }
                p.pos += 1;
            }
            if p.pos > run0 { out.append(es.units[base + run0..base + p.pos]); }
        } else {
            while p.pos < len {
                c = es.wire_text[p.pos] as i64;
                if c == 34 || c == 92 || c < 32 { break; }
                p.pos += 1;
            }
            if p.pos > run0 { out.append(es.wire_text[run0..p.pos]); }
        }
        if p.pos >= len { break; }
        if c == 34 {
            p.pos += 1;
            if s < 0 && out.len > 128 && !es.gc_host { return wire_string(es, out[..]), true; }
            if es.gc_host || es.gc_floor > 0 {
                let ustart = es.units.len;
                es.units.append(out[..]);
                return js_tail(es, ustart), true;
            }
            return str_new_units(es, out[..]), true;
        }
        if c < 32 { json_err(es, p); return A_EMPTY, false; }
        p.pos += 1;
        if p.pos >= len { break; }
        let e = if s >= 0 { es.units[base + p.pos] as i64 } else { es.wire_text[p.pos] as i64 };
        p.pos += 1;
        if e == 34 { out.push(34); }
        else if e == 92 { out.push(92); }
        else if e == 47 { out.push(47); }
        else if e == 98 { out.push(8); }
        else if e == 102 { out.push(12); }
        else if e == 110 { out.push(10); }
        else if e == 114 { out.push(13); }
        else if e == 116 { out.push(9); }
        else if e == 117 {
            var v: i64 = 0;
            for k in 4 {
                if p.pos >= len { json_err(es, p); return A_EMPTY, false; }
                let h = if s >= 0 { es.units[base + p.pos] as i64 } else { es.wire_text[p.pos] as i64 };
                let d = digit_val(h);
                if d < 0 || d > 15 { json_err(es, p); return A_EMPTY, false; }
                v = v * 16 + d;
                p.pos += 1;
            }
            out.push(v as! u16);
        } else { p.pos -= 1; json_err(es, p); return A_EMPTY, false; }
    }
    json_err(es, p);
    return A_EMPTY, false;
}
fn json_string(es: Es&, p: JsonP&) -> i64, bool {
    p.pos += 1;
    let start = p.pos;
    let s = p.s;
    let len = p.len;
    if s >= 0 {
        let base = es.strs[s].start;
        while p.pos < len {
            let c: i64 = es.units[base + p.pos];
            if c == 34 {
                let end = p.pos;
                p.pos += 1;
                let slen = end - start;
                if slen == 0 { return A_EMPTY, true; }
                if !es.gc_host { return str_slice(es, s, start, end), true; }
                let ubase = base + start;
                if slen <= 128 && (es.gc_floor > 0 || es.tmpls.len > 0) {
                    let before = strs_len(es);
                    let part = short_text(es, ubase, slen, true);
                    if part < before { return part, true; }
                    if es.gc_floor == 0 { return js_text(es, part), true; }
                    return manage_result(es, part), true;
                }
                let nid = str_push(es, Str { start: ubase, len: slen });
                if es.gc_floor == 0 { return js_text(es, nid), true; }
                return manage_result(es, nid), true;
            }
            if c < 32 { json_err(es, p); return A_EMPTY, false; }
            if c == 92 { return json_string_esc(es, p, start); }
            p.pos += 1;
        }
    } else {
        while p.pos < len {
            let c: i64 = es.wire_text[p.pos];
            if c == 34 {
                let end = p.pos;
                p.pos += 1;
                let slen = end - start;
                if slen == 0 { return A_EMPTY, true; }
                if slen > 128 && !es.gc_host { return wire_string(es, es.wire_text[start..end]), true; }
                if es.gc_host || es.gc_floor > 0 {
                    let ustart = es.units.len;
                    es.units.append(es.wire_text[start..end]);
                    return js_tail(es, ustart), true;
                }
                return str_new_units(es, es.wire_text[start..end]), true;
            }
            if c < 32 { json_err(es, p); return A_EMPTY, false; }
            if c == 92 { return json_string_esc(es, p, start); }
            p.pos += 1;
        }
    }
    json_err(es, p);
    return A_EMPTY, false;
}

// A reviver can replace a sibling, install an accessor or substitute a
// proxy. Ignore rejected writes and deletes, but propagate thrown errors.
recursive fn json_update(es: Es&, p: JsonP&, obj: Val, key: i64, reviver: Val, matched: bool, depth: i64) -> bool {
    let nv, ok = json_revive(es, p, obj, key, reviver, matched, depth + 1);
    if !ok { return false; }
    if nv.k == VK_UNDEF {
        let deleted, done = delete_result(es, obj.r, key);
        return done;
    }
    let yes = v_bool(true);
    let defined, applied = apply_descriptor(es, obj.r, key, [yes,yes,nv,yes,v_hole(),v_hole()]);
    return applied;
}

recursive fn json_revive(es: Es&, p: JsonP&, holder: Val, key: i64, reviver: Val, original: bool, depth: i64) -> Val, bool {
    if depth > 5000 { return v_undef(), throw_range(es, "Maximum call stack size exceeded"); }
    let v, ok = get(es, holder, key);
    if !ok { return v_undef(), false; }
    // Source belongs to this occurrence in the parse tree. A replacement
    // object loses its subtree's source even if it has equal leaf values.
    var matched = false;
    var source: i64 = -1;
    if original {
        let entry = es.jsources.get(pkey(holder.r, key));
        if entry {
            matched = same_value(es, val_unpack(entry.value), v);
            if matched && v.k != VK_OBJ { source = str_slice(es, p.s, entry.start, entry.end); }
        }
    }
    if v.k == VK_OBJ {
        let array, checked = array_receiver(es, v);
        if !checked { return v_undef(), false; }
        if array {
            let len, ok2 = len_of(es, v);
            if !ok2 { return v_undef(), false; }
            for i in len {
                let k = index_atom(es, i);
                if !json_update(es, p, v, k, reviver, matched, depth) { return v_undef(), false; }
            }
        } else {
            let kmark = es.ktmp.len;
            var done = own_keys(es, v.r, true, false, true);
            if done {
                let kend = es.ktmp.len;
                for kix in kmark..kend {
                    let k = es.ktmp[kix];
                    if !json_update(es, p, v, k, reviver, matched, depth) { done = false; break; }
                }
            }
            es.ktmp.resize(kmark);
            if !done { return v_undef(), false; }
        }
    }
    let context = plain_obj(es);
    if source >= 0 { add_prop(es, context, atom(es, "source"), v_str(source), PF_DEFAULT); }
    return call3(es, reviver, holder, v_str(key), v, v_obj(context));
}

inline fn json_push_null(out: u16[>..]&) {
    out.push(110); out.push(117); out.push(108); out.push(108);
}
inline fn json_push_true(out: u16[>..]&) {
    out.push(116); out.push(114); out.push(117); out.push(101);
}
inline fn json_push_false(out: u16[>..]&) {
    out.push(102); out.push(97); out.push(108); out.push(115); out.push(101);
}

fn json_no_tojson_protos(es: Es&, arr_p: i64, obj_p: i64) -> bool {
    if es.json_proto_ver == es.proto_ver && es.json_proto_gc == es.collections &&
       es.json_proto_kept == es.kept_any && es.json_proto_arr == arr_p && es.json_proto_obj == obj_p &&
       es.objs[arr_p].count == es.json_proto_acnt && es.objs[obj_p].count == es.json_proto_ocnt {
        return true;
    }
    if es.objs[obj_p].proto >= 0 || es.objs[arr_p].proto != obj_p ||
       own_prop(es, obj_p, A_TO_JSON) >= 0 || own_prop(es, arr_p, A_TO_JSON) >= 0 {
        return false;
    }
    mark_proto(es, obj_p);
    mark_proto(es, arr_p);
    es.json_proto_ver = es.proto_ver;
    es.json_proto_gc = es.collections;
    es.json_proto_kept = es.kept_any;
    es.json_proto_arr = arr_p;
    es.json_proto_obj = obj_p;
    es.json_proto_acnt = es.objs[arr_p].count;
    es.json_proto_ocnt = es.objs[obj_p].count;
    return true;
}

fn json_quote(es: Es&, s: i64) {
    let st = es.strs[s];
    if !json_fits(es, st.len + 2) { es.text_full = true; return; }
    es.jout.push(34);
    var i: i64 = 0;
    while i < st.len {
        let from_ = i;
        i = json_plain_end(es, s, i);
        if i > from_ { es.jout.append(es.units[(st.start + from_)..(st.start + i)]); }
        if i >= st.len { break; }
        let end = min(st.len, i + 64);
        if !json_fits(es, st.len - i + 384) { es.text_full = true; return; }
        let from = es.jout.len;
        es.jout.resize(from + (end - i) * 6, 0);
        let n = json_escape(es, s, i, end, es.jout[from..]);
        es.jout.resize(from + n);
        i = end;
    }
    es.jout.push(34);
}
// The same at the end of es.units. Text that does not fit is left out.
fn json_quote_units(es: Es&, s: i64) {
    let st = es.strs[s];
    if !text_fits(es, st.len + 2) { es.text_full = true; return; }
    var from = es.units.len;
    es.units.resize(from + st.len + 2, 34);
    var i: i64 = 0;
    // Most text is short and stands for itself.
    while i < st.len {
        let u = es.units[st.start + i];
        if !json_plain(u) { break; }
        es.units[from + 1 + i] = u;
        i += 1;
    }
    if i == st.len { return; }
    es.units.resize(from + 1 + i);
    while i < st.len {
        let end = min(st.len, i + 64);
        if !text_fits(es, st.len - i + 384) { es.text_full = true; return; }
        from = es.units.len;
        es.units.resize(from + (end - i) * 6, 0);
        let n = json_escape(es, s, i, end, es.units[from..]);
        es.units.resize(from + n);
        i = json_plain_end(es, s, end);
        if i > end {
            es.units.resize(from + n + i - end, 0);
            es.units[(from + n)..(from + n + i - end)].copy_from(es.units[(st.start + end)..(st.start + i)]);
        }
    }
    es.units.push(34);
}
inline fn json_plain(u: u16) -> bool { return u >= 32 && u != 34 && u != 92 && (u < 0xD800 || u >= 0xE000); }
fn json_plain_end(es: const Es&, s: i64, from: i64) -> i64 {
    let st = es.strs[s];
    var i = from;
    while i < st.len && json_plain(es.units[st.start + i]) { i += 1; }
    return i;
}
// Writes the units from i to end to out, which has room for them at their longest.
// Text with much to escape, such as bytes, then costs no check for room at every unit.
fn json_escape(es: const Es&, s: i64, first: i64, end: i64, out: u16[:]) -> i64 {
    let start = es.strs[s].start;
    var n: i64 = 0;
    for i in first..end {
        let u = es.units[start + i];
        if json_plain(u) || (u >= 0xD800 && u < 0xE000 && paired_surrogate(es, s, i)) {
            out[n] = u;
            n += 1;
        } else {
            out[n] = 92;
            let short: u16 = match u {
                34 => 34, 92 => 92, 8 => 98, 12 => 102, 10 => 110, 13 => 114, 9 => 116, _ => 0
            };
            if short != 0 { out[n + 1] = short; n += 2; }
            else {
                let hex = "0123456789abcdef";
                out[n + 1] = 'u';
                out[n + 2] = hex[u >> 12];
                out[n + 3] = hex[(u >> 8) & 15];
                out[n + 4] = hex[(u >> 4) & 15];
                out[n + 5] = hex[u & 15];
                n += 6;
            }
        }
    }
    return n;
}
fn paired_surrogate(es: const Es&, s: i64, i: i64) -> bool {
    let c = unit_at(es, s, i);
    let len = es.strs[s].len;
    if c < 0xDC00 { return i + 1 < len && unit_at(es, s, i + 1) >= 0xDC00 && unit_at(es, s, i + 1) < 0xE000; }
    return i > 0 && unit_at(es, s, i - 1) >= 0xD800 && unit_at(es, s, i - 1) < 0xDC00;
}

fn json_newline(es: Es&) {
    if !json_fits(es, es.jind.len + 1) { es.text_full = true; return; }
    es.jout.push(10);
    if es.jind.len > 0 { es.jout.append(es.jind[..]); }
}

// scratch is only room to work in: every caller passes es.json_num_scratch.
fn json_number(out: u16[>..]&, n: f64, scratch: u8[>..]&) {
    if !num_is_finite(n) { json_push_null(out); return; }
    if n > -9007199254740992.0 && n < 9007199254740992.0 && n == floor(n) {
        var v = n as! i64;
        if v < 0 { out.push(45); v = -v; }
        push_int(out, v);
        return;
    }
    num_to_units(out, n, scratch);
}

// Serialize one property value into es.jout. Returns (wrote, ok).
// replacer: function or undefined; allow: array of allowed keys or -1; gap: gap string id.
recursive fn json_ser(es: Es&, replacer: Val, allow: i64, gap: i64, holder: Val, key: i64, value: Val, protocol: bool) -> bool, bool {
    var v = value;
    if !protocol && (v.k == VK_OBJ || v.k == VK_BIG) {
        let tj, ok = get(es, v, A_TO_JSON);
        if !ok { return false, false; }
        if is_callable(es, tj) {
            let r, ok2 = call1(es, tj, v, key_to_val(es, key));
            if !ok2 { return false, false; }
            v = r;
        }
    }
    if replacer.k == VK_OBJ {
        let r, ok = call2(es, replacer, holder, key_to_val(es, key), v);
        if !ok { return false, false; }
        v = r;
    }
    if v.k == VK_OBJ {
        let cls = es.objs[v.r].cls;
        if !protocol && cls == OC_RAW_JSON {
            let raw = es.strs[pv_r(es.objs[v.r].pv)];
            if !json_fits(es, raw.len) { return false, throw_length(es); }
            es.jout.append(es.units[raw.start..raw.start + raw.len]);
            return true, true;
        }
        if cls == OC_NUMBER && pv_k(es.objs[v.r].pv) == VK_BIG { v = val_unpack(es.objs[v.r].pv); }
        else if cls == OC_NUMBER { let n, ok = to_number(es, v); if !ok { return false, false; } v = v_num(n); }
        else if cls == OC_STRING { let s, ok = to_string(es, v); if !ok { return false, false; } v = v_str(s); }
        else if cls == OC_BOOLEAN { v = val_unpack(es.objs[v.r].pv); }
    }
    if v.k == VK_NULL { push_ascii(es.jout, "null"); return true, true; }
    if v.k == VK_BOOL { if v.r != 0 { push_ascii(es.jout, "true"); } else { push_ascii(es.jout, "false"); } return true, true; }
    if v.k == VK_STR { json_quote(es, v.r); return true, true; }
    if v.k == VK_BIG { throw_type(es, "Do not know how to serialize a BigInt"); return false, false; }
    if v.k == VK_NUM { json_number(es.jout, v.n, es.json_num_scratch); return true, true; }
    if v.k != VK_OBJ || is_callable(es, v) { return false, true; }
    for x in es.jstk { if x == v.r { throw_type(es, "Converting circular structure to JSON"); return false, false; } }
    // Chromium's CDP response has three containers around the returned
    // value. Its 300-level wire limit is independent of JSON.stringify.
    if protocol && es.jstk.len >= 297 { return false, false; }
    if es.jstk.len > 3000 { throw_range(es, "Maximum call stack size exceeded"); return false, false; }
    if es.text_full || !json_fits(es, 0) { return false, throw_length(es); }
    es.jstk.push(v.r);
    let gl = es.strs[gap].len;
    let ind_len = es.jind.len;
    for i in gl { es.jind.push(es.units[es.strs[gap].start + i]); }
    let array, checked = array_receiver(es, v);
    if !checked { return false, false; }
    if array {
        es.jout.push(91);
        let len, ok = len_of(es, v);
        if !ok { return false, false; }
        for i in len {
            if i > 0 { es.jout.push(44); }
            if gl > 0 { json_newline(es); }
            if es.text_full || (i & 1023) == 1023 && !json_fits(es, 65536) { return false, throw_length(es); }
            let ev, ok2 = get_index(es, v, i as f64);
            if !ok2 { return false, false; }
            // Only a replacer or toJSON can observe the string index.
            // Keep the indexed Get above for holes and accessors.
            if ev.k == VK_NUM && replacer.k != VK_OBJ {
                json_number(es.jout, ev.n, es.json_num_scratch);
                continue;
            }
            let k = if replacer.k == VK_OBJ || (!protocol && (ev.k == VK_OBJ || ev.k == VK_BIG)) { index_atom(es, i) } else { A_EMPTY };
            let wrote, ok3 = json_ser(es, replacer, allow, gap, v, k, ev, protocol);
            if !ok3 { return false, false; }
            if !wrote { push_ascii(es.jout, "null"); }
        }
        es.jind.resize(ind_len);
        if gl > 0 && len > 0 { json_newline(es); }
        es.jout.push(93);
    } else {
        es.jout.push(123);
        let kmark = es.ktmp.len;
        if allow >= 0 {
            for i in es.objs[allow].el_len { es.ktmp.push(pv_r(es.els[es.objs[allow].el_start + i])); }
        } else {
            if !own_keys(es, v.r, true, false, true) { return false, false; }
        }
        let kend = es.ktmp.len;
        var any = false;
        for kix in kmark..kend {
            if es.text_full { return false, throw_length(es); }
            let k = es.ktmp[kix];
            let ev, ok2 = get(es, v, k);
            if !ok2 { return false, false; }
            let mark = es.jout.len;
            if any { es.jout.push(44); }
            if gl > 0 { json_newline(es); }
            json_quote(es, k);
            es.jout.push(58);
            if gl > 0 { es.jout.push(32); }
            let wrote, ok3 = json_ser(es, replacer, allow, gap, v, k, ev, protocol);
            if !ok3 { return false, false; }
            if !wrote { es.jout.resize(mark); } else { any = true; }
        }
        es.ktmp.resize(kmark);
        es.jind.resize(ind_len);
        if gl > 0 && any { json_newline(es); }
        es.jout.push(125);
    }
    es.jstk.pop();
    return true, true;
}

// No property access or callbacks between sizing and writing. A hole,
// tagged value or number needing general formatting leaves the array to Get.
fn json_dense_numbers(es: Es&, obj: i64, protocol: bool) -> i64 {
    let a = es.objs[obj];
    let arr_p: i64 = a.proto;
    if a.cls != OC_ARRAY || a.count != 0 || a.seed_idx >= 0 ||
        a.el_len > a.el_cap || es.jstk.len != 0 || !plain_array_proto_for(es, arr_p) { return -1; }
    // CDP ignores toJSON. JSON.stringify must observe even a getter for it.
    let obj_p: i64 = es.objs[arr_p].proto;
    if !protocol && (obj_p < 0 || !json_no_tojson_protos(es, arr_p, obj_p)) { return -1; }

    let start: i64 = a.el_start;
    let len: i64 = a.el_len;
    if len == 0 { return js_new(es, "[]"); }
    var size = 1 + len; // brackets and commas
    for u in es.els[start..start + len] {
        if u >= PV_TAG { return -1; }
        let n = f64_from(u);
        if n >= 0.0 && n < 1000.0 {
            if n != floor(n) { return -1; }
            size += 1 + ((n >= 10.0) as i64) + ((n >= 100.0) as i64);
        } else if !num_is_finite(n) {
            size += 4;
        } else {
            if n < -2147483648.0 || n > 2147483647.0 || n != floor(n) { return -1; }
            var x = n as! i64;
            if x < 0 { size += 1; x = -x; }
            size += 1;
            while x >= 10 { size += 1; x /= 10; }
        }
    }

    // Fill backwards so each remainder goes straight to its final position.
    let pairs = "00010203040506070809101112131415161718192021222324252627282930313233343536373839404142434445464748495051525354555657585960616263646566676869707172737475767778798081828384858687888990919293949596979899";
    if !text_fits(es, size) { return -1; }
    let st = es.units.len;
    es.units.resize(st + size, 0);
    let dst = es.units[st..st + size];
    let src = es.els[start..start + len];
    var p = size - 1;
    dst[p] = 93;
    var i = len;
    while i > 0 {
        i -= 1;
        let n = f64_from(src[i]);
        if n >= 0.0 && n < 1000.0 {
            let x = n as! i64;
            if x >= 100 {
                let q = (x * 41) >> 12;
                let d = (x - q * 100) * 2;
                p -= 3;
                dst[p] = (48 + q) as! u16;
                dst[p + 1] = pairs[d];
                dst[p + 2] = pairs[d + 1];
            } else if x >= 10 {
                let d = x * 2;
                p -= 2;
                dst[p] = pairs[d];
                dst[p + 1] = pairs[d + 1];
            } else {
                p -= 1;
                dst[p] = (48 + x) as! u16;
            }
        } else if !num_is_finite(n) {
            p -= 4;
            dst[p] = 110; dst[p + 1] = 117;
            dst[p + 2] = 108; dst[p + 3] = 108;
        } else {
            var x = n as! i64;
            if x < 0 { x = -x; }
            loop {
                if x < 10 {
                    p -= 1;
                    dst[p] = (48 + x) as! u16;
                    break;
                }
                let q = x / 100;
                let d = (x - q * 100) * 2;
                p -= 2;
                dst[p] = pairs[d];
                dst[p + 1] = pairs[d + 1];
                if q == 0 { break; }
                x = q;
            }
            if n < 0.0 { p -= 1; dst[p] = 45; }
        }
        if i > 0 { p -= 1; dst[p] = 44; }
    }
    dst[0] = 91;
    return js_tail(es, st);
}

// Direct-walk fast JSON serializer for plain objects & dense arrays with no
// replacer, no gap, no toJSON, no accessors, no numeric keys, and no cycles.
// The text is written to the end of es.units, where its string stays.
// Returns 1 if written, 0 if skipped (undefined/symbol/function), -1 to fall back.
recursive fn json_ser_fast(es: Es&, u: u64, protocol: bool, plain_arr_ok: bool, arr_p: i64, obj_p: i64) -> i64 {
    if u < PV_TAG { json_number(es.units, binary::f64_of_bits(u), es.json_num_scratch); return 1; }
    if u == PV_NULL { json_push_null(es.units); return 1; }
    if u == PV_TRUE { json_push_true(es.units); return 1; }
    if u == PV_FALSE { json_push_false(es.units); return 1; }
    if u == PV_UNDEF { return 0; }
    let k = (u >> 32) & 0xFFFF;
    if k == VK_STR { json_quote_units(es, pv_r(u)); return 1; }
    if k == VK_SYM { return 0; }
    if k != VK_OBJ { return -1; }
    let o: i64 = (u as! u32) as! i32;
    let obj = es.objs[o];
    if obj.callable { return 0; }
    if obj.seed_idx >= 0 { return -1; }
    let cls = obj.cls;
    if cls != OC_PLAIN && cls != OC_ARRAY { return -1; }
    if es.text_full || !text_fits(es, 65536) { return -1; }
    for x in es.jstk { if x == o { return -1; } }
    if (protocol && es.jstk.len >= 297) || es.jstk.len > 3000 { return -1; }
    if cls == OC_ARRAY {
        if !plain_arr_ok || obj.proto != arr_p || obj.el_len > obj.el_cap { return -1; }
        if obj.count != 0 {
            var ap: i64 = obj.first;
            while ap >= 0 {
                let pr = es.props[ap];
                if (pr.flags & PF_DELETED) == 0 {
                    let pk: i64 = pr.key;
                    if !key_is_sym(pk) {
                        if !protocol && pk == A_TO_JSON { return -1; }
                        if (pr.flags & PF_ACCESSOR) != 0 { return -1; }
                        let ks = es.strs[pk];
                        if ks.len > 0 {
                            let c0 = es.units[ks.start];
                            if c0 >= 48 && c0 <= 57 && str_index(es, pk) >= 0 { return -1; }
                        }
                    }
                }
                ap = pr.next;
            }
        } else if obj.el_len == 0 {
            es.units.push(91); es.units.push(93);
            return 1;
        }
        es.jstk.push(o);
        es.units.push(91);
        let el_start: i64 = obj.el_start;
        let el_len: i64 = obj.el_len;
        for i in el_len {
            if (i & 1023) == 1023 && !text_fits(es, 65536) { es.text_full = true; }
            if es.text_full { es.jstk.pop(); return -1; }
            if i > 0 { es.units.push(44); }
            let eu = es.els[el_start + i];
            if eu < PV_TAG { json_number(es.units, binary::f64_of_bits(eu), es.json_num_scratch); }
            else if eu == PV_NULL || eu == PV_UNDEF || eu == PV_HOLE { json_push_null(es.units); }
            else if eu == PV_TRUE { json_push_true(es.units); }
            else if eu == PV_FALSE { json_push_false(es.units); }
            else {
                let ek = (eu >> 32) & 0xFFFF;
                if ek == VK_STR { json_quote_units(es, pv_r(eu)); }
                else if ek == VK_SYM { json_push_null(es.units); }
                else {
                    let rc = json_ser_fast(es, eu, protocol, plain_arr_ok, arr_p, obj_p);
                    if rc < 0 { es.jstk.pop(); return -1; }
                    if rc == 0 { json_push_null(es.units); }
                }
            }
        }
        es.units.push(93);
        es.jstk.pop();
        return 1;
    }
    // OC_PLAIN (single-pass: validates & emits simultaneously, rolling back on toJSON/accessor/index key)
    if obj.proto != obj_p && obj.proto >= 0 { return -1; }
    if obj.first < 0 {
        es.units.push(123); es.units.push(125);
        return 1;
    }
    let obj_mark = es.units.len;
    es.jstk.push(o);
    es.units.push(123);
    var any = false;
    var p: i64 = obj.first;
    while p >= 0 {
        let pr = es.props[p];
        if (pr.flags & PF_DELETED) == 0 {
            let pk: i64 = pr.key;
            if !key_is_sym(pk) {
                if !protocol && pk == A_TO_JSON { es.units.resize(obj_mark); es.jstk.pop(); return -1; }
                if (pr.flags & PF_ENUM) != 0 {
                    if (pr.flags & PF_ACCESSOR) != 0 { es.units.resize(obj_mark); es.jstk.pop(); return -1; }
                    let ks = es.strs[pk];
                    if ks.len > 0 {
                        let c0 = es.units[ks.start];
                        if c0 >= 48 && c0 <= 57 && str_index(es, pk) >= 0 { es.units.resize(obj_mark); es.jstk.pop(); return -1; }
                    }
                    let vu = pr.v;
                    if vu != PV_UNDEF {
                        var skip = false;
                        if vu >= PV_TAG {
                            let vk = (vu >> 32) & 0xFFFF;
                            if vk == VK_SYM || (vk == VK_OBJ && es.objs[(vu as! u32) as! i32].callable) { skip = true; }
                        }
                        if !skip {
                            let mark = es.units.len;
                            if any { es.units.push(44); }
                            json_quote_units(es, pk);
                            es.units.push(58);
                            if vu < PV_TAG {
                                json_number(es.units, binary::f64_of_bits(vu), es.json_num_scratch);
                                any = true;
                            } else if vu == PV_NULL {
                                json_push_null(es.units);
                                any = true;
                            } else if vu == PV_TRUE {
                                json_push_true(es.units);
                                any = true;
                            } else if vu == PV_FALSE {
                                json_push_false(es.units);
                                any = true;
                            } else if ((vu >> 32) & 0xFFFF) == VK_STR {
                                json_quote_units(es, pv_r(vu));
                                any = true;
                            } else {
                                let rc = json_ser_fast(es, vu, protocol, plain_arr_ok, arr_p, obj_p);
                                if rc < 0 { es.units.resize(obj_mark); es.jstk.pop(); return -1; }
                                if rc == 0 { es.units.resize(mark); } else { any = true; }
                            }
                        }
                    }
                }
            }
        }
        p = pr.next;
    }
    es.units.push(125);
    es.jstk.pop();
    return 1;
}

fn json_stringify_fast_view(es: Es&, v_u: u64, protocol: bool, is_pre: bool) -> u64, bool {
    es.text_full = false;
    if (es.kept_any && is_pre) || es.jstk.len != 0 { return PV_UNDEF, false; }
    var arr_p = P_ARRAY;
    var obj_p = P_OBJECT;
    // Text, numbers and the like ask nothing of a prototype.
    let object = v_u >= PV_TAG && ((v_u >> 32) & 0xFFFF) == VK_OBJ;
    if object {
        let o: i64 = pv_r(v_u);
        let ocls = es.objs[o].cls;
        if ocls == OC_ARRAY {
            let dense = json_dense_numbers(es, o, protocol);
            if dense >= 0 { return pv_tag(VK_STR, dense as i32), true; }
            let op: i64 = es.objs[o].proto;
            if op != P_ARRAY && op >= 0 {
                let r: i64 = es.objs[op].owner_realm;
                if r > 0 && r < es.realms.len && op == intrinsic_in(es, r, P_ARRAY) {
                    arr_p = op;
                    obj_p = intrinsic_in(es, r, P_OBJECT);
                }
            }
        } else if ocls == OC_PLAIN {
            let op: i64 = es.objs[o].proto;
            if op != P_OBJECT && op >= 0 {
                let r: i64 = es.objs[op].owner_realm;
                if r > 0 && r < es.realms.len && op == intrinsic_in(es, r, P_OBJECT) {
                    obj_p = op;
                    arr_p = intrinsic_in(es, r, P_ARRAY);
                }
            }
        }
    }
    if object && !protocol && !json_no_tojson_protos(es, arr_p, obj_p) {
        return PV_UNDEF, false;
    }
    let plain_arr_ok = object && plain_array_proto_for(es, arr_p);
    let st = es.units.len;
    let jsk = es.jstk.len;
    var rc = json_ser_fast(es, v_u, protocol, plain_arr_ok, arr_p, obj_p);
    // Leave text_full set: json_stringify throws then, as the other way would.
    if es.units.len - st > TEXT_MAX { es.text_full = true; }
    if es.text_full { rc = -1; }
    if rc <= 0 {
        es.units.resize(st);
        es.jstk.resize(jsk);
        return PV_UNDEF, rc == 0;
    }
    let sid = js_tail(es, st);
    return pv_tag(VK_STR, sid as i32), true;
}

fn json_stringify_fast(es: Es&, v_u: u64, protocol: bool) -> u64, bool {
    return json_stringify_fast_view(es, v_u, protocol, prelude_runs(es));
}

recursive fn json_stringify(es: Es&, v: Val, replacer_in: Val, space: Val, protocol: bool) -> Val, bool {
    var replacer = v_undef();
    var allow: i64 = -1;
    var gap = A_EMPTY;
    if replacer_in.k == VK_OBJ {
        if is_callable(es, replacer_in) { replacer = replacer_in; }
        else {
            let is_list, checked = array_receiver(es, replacer_in);
            if !checked { return v_undef(), false; }
            if is_list {
                let al = array_new(es);
                let len, ok = len_of(es, replacer_in);
                if !ok { return v_undef(), false; }
                for i in len {
                    let e, ok2 = get_index(es, replacer_in, i as f64);
                    if !ok2 { return v_undef(), false; }
                    var item: i64 = -1;
                    if e.k == VK_STR { item = intern(es, e.r); }
                    else if e.k == VK_NUM || (e.k == VK_OBJ && (es.objs[e.r].cls == OC_NUMBER || es.objs[e.r].cls == OC_STRING)) {
                        let s, ok3 = to_string(es, e);
                        if !ok3 { return v_undef(), false; }
                        item = intern(es, s);
                    }
                    if item >= 0 {
                        var dup = false;
                        for j in es.objs[al].el_len { if pv_r(es.els[es.objs[al].el_start + j]) == item { dup = true; } }
                        if !dup { el_push(es, al, v_str(item)); }
                    }
                }
                allow = al;
            }
        }
    }
    var sp = space;
    if sp.k == VK_OBJ {
        if es.objs[sp.r].cls == OC_NUMBER && pv_k(es.objs[sp.r].pv) != VK_BIG {
            let n, ok = to_number(es, sp);
            if !ok { return v_undef(), false; }
            sp = v_num(n);
        } else if es.objs[sp.r].cls == OC_STRING {
            let s, ok = to_string(es, sp);
            if !ok { return v_undef(), false; }
            sp = v_str(s);
        }
    }
    if sp.k == VK_NUM {
        var n = to_integer_f(sp.n);
        if n > 10.0 { n = 10.0; }
        let st = es.units.len;
        var k = 0.0;
        while k < n { es.units.push(32); k += 1.0; }
        gap = str_from_tail(es, st);
    } else if sp.k == VK_STR {
        var l = es.strs[sp.r].len;
        if l > 10 { l = 10; }
        gap = str_slice(es, sp.r, 0, l);
    }
    if replacer.k == VK_UNDEF && allow < 0 && gap == A_EMPTY {
        let fast_u, fast_ok = json_stringify_fast(es, val_pack(v), protocol);
        if fast_ok { return val_unpack(fast_u), true; }
        if es.text_full { es.text_full = false; return v_undef(), throw_length(es); }
    }
    // Only the replacer function can observe the root holder as its this value.
    var holder = v_undef();
    if replacer.k == VK_OBJ {
        holder = v_obj(plain_obj(es));
        add_prop(es, holder.r, A_EMPTY, v, PF_DEFAULT);
    }
    let jo = es.jout.len;
    let ji = es.jind.len;
    let jsk = es.jstk.len;
    let keys = es.ktmp.len;
    es.text_full = false;
    var wrote, ok = json_ser(es, replacer, allow, gap, holder, A_EMPTY, v, protocol);
    es.ktmp.resize(keys);
    if ok && wrote && (es.text_full || !text_fits(es, es.jout.len - jo)) { ok = throw_length(es); }
    es.text_full = false;
    var res = v_undef();
    if ok && wrote {
        let st = es.units.len;
        es.units.append(es.jout[jo..]);
        res = v_str(js_tail(es, st));
    }
    es.jout.resize(jo);
    es.jind.resize(ji);
    es.jstk.resize(jsk);
    return res, ok;
}

recursive fn json_parse(es: Es&, s: i64, rev: Val) -> Val, bool {
    var p = JsonP { s: s, pos: 0, len: es.strs[s].len, base: es.strs[s].start, capture: is_callable(es, rev) };
    if p.capture { json_ws(es, p); }
    let start = p.pos;
    let v, ok2 = json_value(es, p, 0);
    if !ok2 { return v_undef(), false; }
    let end = p.pos;
    json_ws(es, p);
    if p.pos < p.len { json_err(es, p); return v_undef(), false; }
    if p.capture {
        let root = plain_obj(es);
        add_prop(es, root, A_EMPTY, v, PF_DEFAULT);
        json_record(es, root, A_EMPTY, v, start, end);
        return json_revive(es, p, v_obj(root), A_EMPTY, rev, true, 0);
    }
    return v, true;
}

recursive fn native_json(es: Es&, id: i64, this: Val, ab: i64, argc: i64) -> Val, bool {
    if id == 653 {
        let value = arg(es, ab, argc, 0);
        return v_bool(value.k == VK_OBJ && es.objs[value.r].cls == OC_RAW_JSON), true;
    }
    if id == 652 {
        let s, ok = to_string(es, arg(es, ab, argc, 0));
        if !ok { return v_undef(), false; }
        var p = JsonP { s: s, pos: 0, len: es.strs[s].len, base: es.strs[s].start };
        json_ws(es, p);
        if p.pos != 0 || p.len == 0 || unit_at(es, s, 0) == 123 || unit_at(es, s, 0) == 91 {
            return v_undef(), throw_syntax(es, "Expected a JSON primitive without surrounding whitespace");
        }
        let value, valid = json_value(es, p, 0);
        if !valid { return v_undef(), false; }
        if p.pos != p.len { return v_undef(), json_err(es, p); }
        let raw = obj_new(es, -1, OC_RAW_JSON);
        es.objs[raw].pv = val_pack(v_str(s));
        add_prop(es, raw, atom(es, "rawJSON"), v_str(s), PF_ENUM);
        es.objs[raw].extensible = false;
        return v_obj(raw), true;
    }
    if id == 650 {
        let s, ok = to_string(es, arg(es, ab, argc, 0));
        if !ok { return v_undef(), false; }
        let rev = arg(es, ab, argc, 1);
        let mark = es.jkeys.len;
        let result, parsed = json_parse(es, s, rev);
        if es.jkeys.len > mark {
            if mark == 0 { es.jsources.clear(); }
            else { for i in mark..es.jkeys.len { es.jsources.remove(es.jkeys[i]); } }
            es.jkeys.resize(mark);
        }
        return result, parsed;
    }
    return json_stringify(es, arg(es, ab, argc, 0), arg(es, ab, argc, 1), arg(es, ab, argc, 2), false);
}

// ---------------------------------------------------------------------------
// Global functions

fn uri_unreserved(c: i64, component: bool) -> bool {
    if (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) { return true; }
    if c == 45 || c == 95 || c == 46 || c == 33 || c == 126 || c == 42 || c == 39 || c == 40 || c == 41 { return true; }
    if !component && (c == 59 || c == 47 || c == 63 || c == 58 || c == 64 || c == 38 || c == 61 || c == 43 || c == 36 || c == 44 || c == 35) { return true; }
    return false;
}

// The digits of s from i on, too many for an integer. As in V8, a radix that is
// neither ten nor a power of two is rounded once for each group of digits.
fn many_digits(es: const Es&, s: i64, start: i64, radix: i64) -> f64 {
    let len = es.strs[s].len;
    var i = start;
    while i < len && unit_at(es, s, i) == 48 { i += 1; }
    if radix == 10 {
        var buf: u8[>..] = [];
        while i < len && is_digit_u(unit_at(es, s, i)) { buf.push(unit_at(es, s, i) as! u8); i += 1; }
        return parse_decimal(buf[..], false);
    }
    var sum = DigitSum {};
    let binary = (radix & (radix - 1)) == 0;
    var r = 0.0;
    var part: i64 = 0;
    var factor: i64 = 1;
    while i < len {
        let d = digit_val(unit_at(es, s, i));
        if d < 0 || d >= radix { break; }
        i += 1;
        if binary { sum_digit(sum, radix, d); continue; }
        if factor * radix > 0xFFFFFFFF / 36 {
            r = r * (factor as f64) + (part as f64);
            part = 0;
            factor = 1;
        }
        part = part * radix + d;
        factor *= radix;
    }
    return if binary { sum_value(sum) } else { r * (factor as f64) + (part as f64) };
}

recursive fn native_global(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    match id {
        700 => {
            let s0, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let s = str_trim(es, s0, true, false);
            let rn, ok2 = to_number(es, arg(es, ab, argc, 1));
            var radix = to_int32(rn);
            let len = es.strs[s].len;
            var i: i64 = 0;
            var neg = false;
            if i < len && (unit_at(es, s, i) == 45 || unit_at(es, s, i) == 43) { neg = unit_at(es, s, i) == 45; i += 1; }
            if radix == 0 { radix = 10; if i + 1 < len && unit_at(es, s, i) == 48 && (unit_at(es, s, i + 1) | 32) == 120 { radix = 16; i += 2; } }
            else if radix == 16 { if i + 1 < len && unit_at(es, s, i) == 48 && (unit_at(es, s, i + 1) | 32) == 120 { i += 2; } }
            if radix < 2 || radix > 36 { return v_num(0.0 / 0.0), true; }
            // Any digit still fits an integer below 2 ** 53 here.
            let first = i;
            var whole: i64 = 0;
            while i < len && whole < 1 << 47 {
                let d = digit_val(unit_at(es, s, i));
                if d < 0 || d >= radix { break; }
                whole = whole * (radix as i64) + d;
                i += 1;
            }
            if i == first { return v_num(0.0 / 0.0), true; }
            var r = whole as f64;
            if whole >= 1 << 47 { r = many_digits(es, s, first, radix as i64); }
            if neg { r = -r; }
            return v_num(r), true;
        },
        701 => {
            let s0, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let s = str_trim(es, s0, true, false);
            let len = es.strs[s].len;
            var i: i64 = 0;
            var buf: u8[>..] = [];
            var neg = false;
            if i < len && (unit_at(es, s, i) == 45 || unit_at(es, s, i) == 43) { neg = unit_at(es, s, i) == 45; i += 1; }
            // Infinity
            var inf = true;
            let word = "Infinity";
            if i + 8 <= len { for k in 8 { if unit_at(es, s, i + k) != (word[k] as i64) { inf = false; } } } else { inf = false; }
            if inf { if neg { return v_num(-1.0 / 0.0), true; } return v_num(1.0 / 0.0), true; }
            var digits = false;
            while i < len && is_digit_u(unit_at(es, s, i)) { buf.push(unit_at(es, s, i) as! u8); i += 1; digits = true; }
            if i < len && unit_at(es, s, i) == 46 {
                buf.push(46); i += 1;
                while i < len && is_digit_u(unit_at(es, s, i)) { buf.push(unit_at(es, s, i) as! u8); i += 1; digits = true; }
            }
            if !digits { return v_num(0.0 / 0.0), true; }
            if i < len && (unit_at(es, s, i) | 32) == 101 {
                let mark = buf.len;
                buf.push(101); i += 1;
                if i < len && (unit_at(es, s, i) == 45 || unit_at(es, s, i) == 43) { buf.push(unit_at(es, s, i) as! u8); i += 1; }
                var ed = false;
                while i < len && is_digit_u(unit_at(es, s, i)) { buf.push(unit_at(es, s, i) as! u8); i += 1; ed = true; }
                if !ed { buf.resize(mark); }
            }
            return v_num(parse_decimal(buf[..], neg)), true;
        },
        702 => { let n, ok = to_number(es, a0); return v_bool(n != n), ok; },
        703 => { let n, ok = to_number(es, a0); return v_bool(num_is_finite(n)), ok; },
        704, 706 => {
            let s, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let len = es.strs[s].len;
            let u0 = es.units.len;
            var look: i64 = 0;
            var i: i64 = 0;
            let hex = "0123456789ABCDEF";
            while i < len {
                if !text_goes_on(es, look) { return text_result(es, text_done(es, u0, false)); }
                let c = unit_at(es, s, i);
                if c < 128 && uri_unreserved(c, id == 704) { es.units.push(c as! u16); i += 1; continue; }
                var cp = c;
                if c >= 0xDC00 && c < 0xE000 { es.units.resize(u0); return v_undef(), throw_uri(es); }
                if c >= 0xD800 && c < 0xDC00 {
                    if i + 1 >= len { es.units.resize(u0); return v_undef(), throw_uri(es); }
                    let d = unit_at(es, s, i + 1);
                    if d < 0xDC00 || d >= 0xE000 { es.units.resize(u0); return v_undef(), throw_uri(es); }
                    cp = ((c - 0xD800) << 10) + (d - 0xDC00) + 0x10000;
                    i += 1;
                }
                var b: u8[>..] = [];
                push_utf8_cp(b, cp);
                for x in b { es.units.push(37); es.units.push(hex[(x >> 4) & 15] as u16); es.units.push(hex[x & 15] as u16); }
                i += 1;
            }
            return text_result(es, text_done(es, u0, true));
        },
        705, 707 => {
            let s, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let len = es.strs[s].len;
            var bytes: u8[>..] = [];
            let u0 = es.units.len;
            var look: i64 = 0;
            var i: i64 = 0;
            while i < len {
                if !text_goes_on(es, look) { return text_result(es, text_done(es, u0, false)); }
                let c = unit_at(es, s, i);
                if c != 37 { es.units.push(c as! u16); i += 1; continue; }
                // decode a run of %XX bytes
                bytes.clear();
                let run_start = i;
                while i < len && unit_at(es, s, i) == 37 {
                    if i + 2 >= len { es.units.resize(u0); return v_undef(), throw_uri(es); }
                    let h = digit_val(unit_at(es, s, i + 1));
                    let l = digit_val(unit_at(es, s, i + 2));
                    if h < 0 || h > 15 || l < 0 || l > 15 { es.units.resize(u0); return v_undef(), throw_uri(es); }
                    bytes.push((h * 16 + l) as! u8);
                    i += 3;
                    if (bytes[0] & 0x80) == 0 { break; }
                    if utf8_complete(bytes[..]) { break; }
                }
                if bytes.len == 0 { es.units.resize(u0); return v_undef(), throw_uri(es); }
                if bytes.len == 1 && bytes[0] < 128 {
                    let ch = bytes[0] as i64;
                    if id == 707 && uri_unreserved(ch, false) && !uri_unreserved(ch, true) {
                        for k in run_start..i { es.units.push(unit_at(es, s, k) as! u16); }
                    } else { es.units.push(ch as! u16); }
                    continue;
                }
                if !utf8_complete(bytes[..]) { es.units.resize(u0); return v_undef(), throw_uri(es); }
                utf8_to_units(es.units, bytes[..]);
            }
            return text_result(es, text_done(es, u0, true));
        },
        708 => {
            let s, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let u0 = es.units.len;
            var look: i64 = 0;
            let hex = "0123456789ABCDEF";
            for i in es.strs[s].len {
                if !text_goes_on(es, look) { return text_result(es, text_done(es, u0, false)); }
                let c = unit_at(es, s, i);
                if (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c == 64 || c == 42 || c == 95 || c == 43 || c == 45 || c == 46 || c == 47 { es.units.push(c as! u16); }
                else if c < 256 { es.units.push(37); es.units.push(hex[(c >> 4) & 15] as u16); es.units.push(hex[c & 15] as u16); }
                else { es.units.push(37); es.units.push(117); for k in 4 { es.units.push(hex[(c >> (12 - k * 4)) & 15] as u16); } }
            }
            return text_result(es, text_done(es, u0, true));
        },
        709 => {
            let s, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let u0 = es.units.len;
            var look: i64 = 0;
            let len = es.strs[s].len;
            var i: i64 = 0;
            while i < len {
                if !text_goes_on(es, look) { return text_result(es, text_done(es, u0, false)); }
                let c = unit_at(es, s, i);
                if c == 37 && i + 5 < len && unit_at(es, s, i + 1) == 117 {
                    var v: i64 = 0;
                    var good = true;
                    for k in 4 { let d = digit_val(unit_at(es, s, i + 2 + k)); if d < 0 || d > 15 { good = false; } v = v * 16 + d; }
                    if good { es.units.push(v as! u16); i += 6; continue; }
                }
                if c == 37 && i + 2 < len {
                    let h = digit_val(unit_at(es, s, i + 1));
                    let l = digit_val(unit_at(es, s, i + 2));
                    if h >= 0 && h < 16 && l >= 0 && l < 16 { es.units.push((h * 16 + l) as! u16); i += 3; continue; }
                }
                es.units.push(c as! u16);
                i += 1;
            }
            return text_result(es, text_done(es, u0, true));
        },
        710 => {
            if !is_callable(es, a0) { throw_type(es, "The callback provided as parameter 1 is not a function."); return v_undef(), false; }
            let tr = async_schedule(es, TRACE_MICROTASK);
            enqueue(es, Job { kind: JOB_CALLBACK, trace: tr, a: a0, b: v_undef(), c: v_undef(), ctx: es.ctx });
            return v_undef(), true;
        },
        711, 713, 719, 720 => {
            let dv = arg(es, ab, argc, 1);
            var delay: i64 = 0;
            if id == 719 { delay = 16; }
            if (id == 711 || id == 713) && dv.k != VK_UNDEF { let n, ok = to_number(es, dv); if !ok { return v_undef(), false; } let d = to_int32(n); if d > 0 { delay = d; } }
            host_clock(es);
            es.timer_seq += 1;
            let tid = es.timer_seq;
            var interval: i64 = -1;
            if id == 713 { interval = max(delay, 1); }
            var fv = a0;
            if !is_callable(es, fv) { fv = v_undef(); }
            let gone = es.realms[realm_now(es)].gone;
            let trace = async_schedule(es, id);
            let base = if (id == 711 || id == 713) && delay > 0 { host_timer_base(es) } else { es.now_ticks };
            es.timers.push(HostTimer { id: tid, due: base + delay * 10, fn_v: fv, interval: if interval < 0 { -1 } else { interval * 10 }, live: !es.no_timers && !gone, trace: trace, realm: realm_now(es) });
            // extra args bound through an array
            if argc > 2 && id != 719 {
                let extra = array_new(es);
                for i in 2..argc { el_push(es, extra, es.stack[ab + i]); }
                es.host_obj_cache.insert(tid + 6000000000000, extra);
            }
            return v_int(tid), true;
        },
        712, 714 => {
            let n, ok = to_number(es, a0);
            if n == n {
                let tid = n as! i64;
                for i in es.timers.len {
                    if es.timers[i].id == tid {
                        let last = es.timers.len - 1;
                        if i != last { es.timers[i] = es.timers[last]; }
                        es.timers.pop();
                        break;
                    }
                }
            }
            return v_undef(), true;
        },
        716 => {
            let s, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            var out: u16[>..] = [];
            var acc: i64 = 0;
            var bits: i64 = 0;
            if !text_fits(es, es.strs[s].len / 4 * 6) { return v_undef(), throw_length(es); }
            let whole = base64_units(es, s, out);
            for i in whole..es.strs[s].len {
                let c = unit_at(es, s, i);
                var d: i64 = -1;
                if c >= 65 && c <= 90 { d = c - 65; }
                else if c >= 97 && c <= 122 { d = c - 71; }
                else if c >= 48 && c <= 57 { d = c + 4; }
                else if c == 43 { d = 62; }
                else if c == 47 { d = 63; }
                else if c == 61 || is_space_unit(c) { continue; }
                else { es.exc = make_error(es, P_ERROR, "The string to be decoded is not correctly encoded."); return v_undef(), false; }
                acc = (acc << 6) | d;
                bits += 6;
                if bits >= 8 { bits -= 8; out.push(((acc >> bits) & 255) as! u16); }
            }
            return v_str(js_units(es, out[..])), true;
        },
        717 => {
            let s, ok = to_string(es, a0);
            if !ok { return v_undef(), false; }
            let tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            let len = es.strs[s].len;
            let from = es.strs[s].start;
            var seen: u16 = 0;
            for c in es.units[from..from + len] { seen = seen | c; }
            if seen > 255 { es.exc = make_error(es, P_ERROR, "Invalid character"); return v_undef(), false; }
            // Goes to the end of the texts at once. A large one is not copied.
            if !text_fits(es, (len + 2) / 3 * 4) { return v_undef(), throw_length(es); }
            let u0 = es.units.len;
            es.units.resize(u0 + (len + 2) / 3 * 4, 61);
            var at = u0;
            var i: i64 = 0;
            while i < len {
                var x = (es.units[from + i] as i64) << 16;
                if i + 1 < len { x = x | (es.units[from + i + 1] as i64) << 8; }
                if i + 2 < len { x = x | es.units[from + i + 2] as i64; }
                es.units[at] = tbl[(x >> 18) & 63] as u16;
                es.units[at + 1] = tbl[(x >> 12) & 63] as u16;
                if i + 1 < len { es.units[at + 2] = tbl[(x >> 6) & 63] as u16; }
                if i + 2 < len { es.units[at + 3] = tbl[x & 63] as u16; }
                i += 3;
                at += 4;
            }
            return fresh_text_result(es, js_tail(es, u0)), true;
        },
        718 => {
            var text = a0;
            let own = world_realm(pv_r(es.objs[f].pv));
            if eval_guarded(es, own) {
                let code, may = host_eval(es, own, a0, v_undef());
                if !may { return v_undef(), false; }
                text = code;
            }
            if text.k != VK_STR { return text, true; }
            let start = es.src.len;
            append_str_utf8_src(es, text.r);
            // Indirect eval runs in the world that supplied the builtin,
            // even if the caller borrowed it from another window.
            let file = es.srcs.len;
            es.eval_code = true;
            let script, world = compile_global_in(es, start, es.src.len, pv_r(es.objs[f].pv));
            es.eval_code = false;
            if (es.realms[world_realm(world)].debug_mask & 8) != 0 && !es.in_pause_loop && es.srcs.len > file {
                host_script_event(es, file, world, script < 0);
            }
            if script < 0 { return v_undef(), false; }
            return call0(es, v_obj(script), v_obj(realm_this(es, world)));
        },
        _ => { return v_undef(), true; },
    }
}
fn throw_uri(es: Es&) -> bool { es.exc = make_error(es, P_URI_ERROR, "URI malformed"); return false; }
fn utf8_complete(b: const u8[:]) -> bool {
    if b.len == 0 { return false; }
    let c = b[0];
    var need: i64 = 1;
    if c >= 0xF0 { need = 4; } else if c >= 0xE0 { need = 3; } else if c >= 0xC0 { need = 2; }
    return b.len >= need;
}

// ---------------------------------------------------------------------------
// Errors

recursive fn error_title(es: Es&, this: Val, nv: Val, original: i64) -> Val, bool {
    var name = atom(es, "Error");
    if nv.k != VK_UNDEF { let s, ok2 = to_string(es, nv); if !ok2 { return v_undef(), false; } name = s; }
    var msg = original;
    if msg < 0 {
        let mv, ok3 = get(es, this, A_MESSAGE);
        if !ok3 { return v_undef(), false; }
        msg = A_EMPTY;
        if mv.k != VK_UNDEF { let s, ok4 = to_string(es, mv); if !ok4 { return v_undef(), false; } msg = s; }
    }
    if es.strs[name].len == 0 { return v_str(msg), true; }
    if es.strs[msg].len == 0 { return v_str(name), true; }
    let parts: i64[3] = [name, atom(es, ": "), msg];
    return text_result(es, concat_parts(es, parts[..]));
}

// Keep the original constructor message separate from the captured frames.
// Ordinary captureStackTrace targets instead use their current message.
recursive fn read_trace(es: Es&, receiver: Val, holder: i64) -> Val, bool {
    if es.objs[holder].c < 0 {
        var frames: i64 = pv_r(es.objs[holder].pv);
        let original = if es.objs[receiver.r].cls == OC_ERROR { es.objs[receiver.r].b } else { -1 };
        // Guard recursive reads from name and message getters.
        es.objs[holder].c = 0;
        let saved = es.exc;
        let nv, got = get(es, receiver, A_NAME);
        let prepared = es.objs[holder].d;
        if holder == receiver.r && prepared >= 0 {
            if got && nv.k == VK_STR && nv.r == prepared {
                es.exc = saved;
                return val_unpack(es.objs[holder].pv), true;
            }
            var skip: i64 = es.strs[prepared].len;
            if es.strs[original].len > 0 { skip += 2 + es.strs[original].len; }
            frames = str_slice(es, frames, skip, es.strs[frames].len);
        }
        var title = v_undef();
        var ok = false;
        if got { title, ok = error_title(es, receiver, nv, original); }
        es.exc = saved;
        let name = if ok { title.r } else { atom(es, "<error>") };
        let stack = str_concat(es, name, frames);
        es.objs[holder].pv = val_pack(v_str(if stack < 0 { name } else { stack }));
    }
    return val_unpack(es.objs[holder].pv), true;
}

recursive fn native_error(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    if id == 762 || id == 763 {
        if this.k != VK_OBJ { throw_type(es, "Error stack requires an object"); return v_undef(), false; }
        if id == 762 {
            // The original trace is internal. Do not look through proxies or
            // inherit a trace from another Error on the prototype chain.
            if es.objs[this.r].cls != OC_ERROR { return v_undef(), true; }
            if es.objs[this.r].b >= 0 { return read_trace(es, this, this.r); }
            return val_unpack(es.objs[this.r].pv), true;
        }
        let value = arg(es, ab, argc, 0);
        if value.k != VK_STR || this.r == intrinsic_in(es, builtin_world(es), P_ERROR) {
            throw_type(es, "Invalid Error stack assignment"); return v_undef(), false;
        }
        let own, ok = owns(es, this.r, A_STACK);
        if !ok { return v_undef(), false; }
        if truthy(es, own) {
            if !set(es, this, A_STACK, value) { return v_undef(), false; }
            if es.set_failed { throw_type(es, "Cannot set stack"); return v_undef(), false; }
        } else {
            let yes = v_bool(true);
            let d: Val[6] = [yes, yes, value, yes, v_hole(), v_hole()];
            let accepted, done = apply_descriptor(es, this.r, A_STACK, d);
            if !done { return v_undef(), false; }
            if !accepted { throw_type(es, "Cannot define stack"); return v_undef(), false; }
        }
        return v_undef(), true;
    }
    if id == 758 {
        let v = arg(es, ab, argc, 0);
        return v_bool(v.k == VK_OBJ && es.objs[v.r].cls == OC_ERROR), true;
    }
    if (id >= 750 && id <= 757) || id == 759 {
        var proto = P_ERROR;
        if id == 751 { proto = P_TYPE_ERROR; }
        if id == 752 { proto = P_RANGE_ERROR; }
        if id == 753 { proto = P_SYNTAX_ERROR; }
        if id == 754 { proto = P_REFERENCE_ERROR; }
        if id == 755 { proto = P_EVAL_ERROR; }
        if id == 756 { proto = P_URI_ERROR; }
        if id == 757 { proto = P_AGGREGATE_ERROR; }
        if id == 759 { proto = P_SUPPRESSED_ERROR; }
        var ntv = nt;
        if !construct || nt.k != VK_OBJ { ntv = v_obj(f); }
        var o: i64 = -1;
        var fast_proto: i64 = -1;
        if !es.kept_any && ntv.r == f {
            fast_proto = js_intrinsic(es, proto);
            o = obj_new(es, fast_proto, OC_ERROR);
        } else {
            let oo, ok = ordinary_create_from(es, ntv, proto, OC_ERROR);
            if !ok { return v_undef(), false; }
            o = oo;
        }
        let mi = if id == 759 { 2 } else if id == 757 { 1 } else { 0 };
        let msg = arg(es, ab, argc, mi);
        var own_msg: i64 = -1;
        if msg.k != VK_UNDEF {
            let s, ok3 = to_string(es, msg);
            if !ok3 { return v_undef(), false; }
            put_prop(es, o, A_MESSAGE, v_str(s), PF_HIDDEN);
            own_msg = s;
        }
        let opts = arg(es, ab, argc, mi + 1);
        if id != 759 && opts.k == VK_OBJ {
            let has, ok4 = has_property(es, opts.r, A_CAUSE);
            if !ok4 { return v_undef(), false; }
            if has {
                let c, ok5 = get(es, opts, A_CAUSE);
                if !ok5 { return v_undef(), false; }
                put_prop(es, o, A_CAUSE, c, PF_HIDDEN);
            }
        }
        if id == 757 {
            let errs = arg(es, ab, argc, 0);
            let arr, ok2 = iterable_to_array(es, errs);
            if !ok2 { return v_undef(), false; }
            put_prop(es, o, A_ERRORS, v_obj(arr), PF_HIDDEN);
        } else if id == 759 {
            put_prop(es, o, atom(es, "error"), arg(es, ab, argc, 0), PF_HIDDEN);
            put_prop(es, o, atom(es, "suppressed"), arg(es, ab, argc, 1), PF_HIDDEN);
        }
        es.ubuf.clear();
        es.objs[o].b = if own_msg >= 0 { own_msg } else { A_EMPTY };
        // Prepare the common header without calling page code. A name
        // change before the first read invalidates only this prefix.
        if fast_proto >= 0 && !es.kept_any {
            let p = own_prop(es, fast_proto, A_NAME);
            if p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0 && pv_k(es.props[p].v) == VK_STR {
                let name = pv_r(es.props[p].v);
                // A message is here twice before it is a part of the stack.
                let long = es.strs[name].len + (if own_msg >= 0 { es.strs[own_msg].len } else { 0 });
                if es.strs[name].len > 0 && text_fits(es, long * 2) {
                    es.objs[o].d = name;
                    es.ubuf.append(str_units(es, name));
                    if own_msg >= 0 && es.strs[own_msg].len > 0 {
                        push_ascii(es.ubuf, ": ");
                        es.ubuf.append(str_units(es, own_msg));
                    }
                }
            }
        }
        push_stack(es, es.ubuf, es.fp - 1);
        es.objs[o].pv = val_pack(v_str(js_units(es, es.ubuf[..])));
        return v_obj(o), true;
    }
    if id == 760 {
        if this.k != VK_OBJ { throw_type(es, "Error.prototype.toString called on non-object"); return v_undef(), false; }
        let nv, ok = get(es, this, A_NAME);
        if !ok { return v_undef(), false; }
        return error_title(es, this, nv, -1);
    }
    if id == 761 {
        let target = arg(es, ab, argc, 0);
        if target.k != VK_OBJ || es.objs[target.r].cls == OC_PROXY || !es.objs[target.r].extensible {
            return v_undef(), throw_type(es, "Cannot capture stack on this target");
        }
        let getter = make_native_anon(es, 764, 0);
        let setter = make_native_anon(es, 765, 1);
        es.ubuf.clear();
        var from = es.fp - 1;
        let skip = arg(es, ab, argc, 1);
        if is_callable(es, skip) {
            while from >= 0 && es.frames[from].fobj != skip.r { from -= 1; }
            from -= 1;
        }
        if from >= 0 { push_stack(es, es.ubuf, from); }
        es.objs[getter].pv = val_pack(v_str(js_units(es, es.ubuf[..])));
        es.objs[getter].d = target.r;
        let desc: Val[6] = [v_bool(false), v_bool(true), v_hole(), v_hole(), v_obj(getter), v_obj(setter)];
        let defined, ok = apply_descriptor(es, target.r, A_STACK, desc);
        if !ok { return v_undef(), false; }
        if !defined { return v_undef(), throw_type(es, "Cannot redefine stack"); }
        return v_undef(), true;
    }
    if id == 764 || id == 765 {
        if this.k != VK_OBJ { return v_undef(), true; }
        let p = own_prop(es, this.r, A_STACK);
        if p >= 0 && (es.props[p].flags & PF_ACCESSOR) != 0 {
            let g = es.accessors[prop_access(es.props[p])].getter;
            if g >= 0 && es.objs[g].cls == OC_NATIVE && es.objs[g].a == 764 && es.objs[g].d == this.r {
                if id == 764 { return read_trace(es, this, g); }
                es.objs[g].c = 0;
                es.objs[g].pv = val_pack(arg(es, ab, argc, 0));
                return v_undef(), true;
            }
        }
        if es.objs[this.r].cls == OC_ERROR && p < 0 {
            return native_error(es, id - 2, f, this, ab, argc, false, v_undef());
        }
        return v_undef(), true;
    }
    return v_undef(), true;
}

// ---------------------------------------------------------------------------
// Iterator / generator natives (870-899)

const ITK_HELPER: i64 = 10;
const IH_MAP: i64 = 0;
const IH_FILTER: i64 = 1;
const IH_TAKE: i64 = 2;
const IH_DROP: i64 = 3;
const IH_FLATMAP: i64 = 4;
const IH_CONCAT: i64 = 5;
const IH_ZIP: i64 = 6;
const IH_ZIP_KEYED: i64 = 7;

const IH_STATE_START: i64 = 0;
const IH_STATE_YIELD: i64 = 1;
const IH_STATE_EXEC: i64 = 2;
const IH_STATE_DONE: i64 = 3;

const ZIP_SHORTEST: i64 = 0;
const ZIP_LONGEST: i64 = 1;
const ZIP_STRICT: i64 = 2;

fn make_iter_helper(es: Es&, kind: i64, st_arr: i64) -> i64 {
    let o = obj_new(es, js_intrinsic(es, P_ITERATOR_HELPER), OC_ITER);
    es.objs[o].a = ITK_HELPER;
    es.objs[o].b = kind;
    es.objs[o].c = IH_STATE_START;
    es.objs[o].d = 0;
    es.objs[o].pv = pv_tag(VK_OBJ, st_arr as i32);
    return o;
}

// IteratorClose ( iteratorRecord, completion ) with explicit throw-completion state.
// Returns (has_exc, exc).
recursive fn iter_close_completion(es: Es&, it: Val, has_exc: bool, exc: Val) -> bool, Val {
    if it.k != VK_OBJ { return has_exc, exc; }
    let m, ok = get(es, it, A_RETURN);
    if !ok {
        if has_exc { es.exc = exc; return true, exc; }
        return true, es.exc;
    }
    if m.k == VK_UNDEF || m.k == VK_NULL {
        if has_exc { es.exc = exc; return true, exc; }
        return false, v_undef();
    }
    if !is_callable(es, m) {
        if has_exc { es.exc = exc; return true, exc; }
        throw_type(es, "The iterator's 'return' method is not callable");
        return true, es.exc;
    }
    let r, ok2 = call0(es, m, it);
    if has_exc {
        es.exc = exc;
        return true, exc;
    }
    if !ok2 { return true, es.exc; }
    if r.k != VK_OBJ {
        throw_type(es, "Iterator result is not an object");
        return true, es.exc;
    }
    return false, v_undef();
}

// IteratorCloseAll ( iters, completion ): closes in reverse order.
// If any close throws while completion is normal, that error becomes the completion
// and remaining iterators are still closed.
recursive fn iter_close_all_arr(es: Es&, iters: i64, has_exc_in: bool, exc_in: Val) -> bool, Val {
    var has_exc = has_exc_in;
    var exc = exc_in;
    let n = es.objs[iters].el_len as i64;
    var i = n - 1;
    while i >= 0 {
        let it = el_get(es, iters, i);
        let he, ex = iter_close_completion(es, it, has_exc, exc);
        has_exc = he;
        exc = ex;
        i -= 1;
    }
    if has_exc { es.exc = exc; }
    return has_exc, exc;
}

// IteratorCloseAll for zip open-index list: open_arr holds indices into iters_arr.
recursive fn iter_close_open_zip(es: Es&, iters_arr: i64, open_arr: i64, has_exc_in: bool, exc_in: Val) -> bool, Val {
    var has_exc = has_exc_in;
    var exc = exc_in;
    let n = es.objs[open_arr].el_len as i64;
    // Snapshot open iterators then clear open_arr before calling user return().
    var snap: Val[>..] = [];
    for k in n {
        let idx = el_get(es, open_arr, k).n as! i64;
        snap.push(el_get(es, iters_arr, idx));
    }
    es.objs[open_arr].el_len = 0;
    var i = snap.len - 1;
    while i >= 0 {
        let he, ex = iter_close_completion(es, snap[i], has_exc, exc);
        has_exc = he;
        exc = ex;
        i -= 1;
    }
    if has_exc { es.exc = exc; }
    return has_exc, exc;
}

fn open_zip_remove(es: Es&, open_arr: i64, target_idx: i64) {
    let n = es.objs[open_arr].el_len as i64;
    var pos: i64 = -1;
    for i in n {
        if (el_get(es, open_arr, i).n as! i64) == target_idx { pos = i; break; }
    }
    if pos < 0 { return; }
    for i in pos..n - 1 {
        el_set(es, open_arr, i, el_get(es, open_arr, i + 1));
    }
    es.objs[open_arr].el_len = (n - 1) as u32;
}

// IteratorStep (without reading .value). Returns (done, ok).
recursive fn iter_step_only(es: Es&, it: Val, nx: Val) -> bool, bool {
    if nx.k == VK_OBJ && it.k == VK_OBJ && es.objs[it.r].cls == OC_ITER && es.objs[it.r].a != ITK_HELPER &&
       es.objs[nx.r].cls == OC_NATIVE && es.objs[nx.r].a == 872 {
        let _, done, ok = builtin_iter_step(es, it.r);
        return done, ok;
    }
    let r, ok = call0(es, nx, it);
    if !ok { return true, false; }
    if r.k != VK_OBJ { throw_type(es, "Iterator result is not an object"); return true, false; }
    let d, ok2 = get(es, r, A_DONE);
    if !ok2 { return true, false; }
    return truthy(es, d), true;
}

// GetIteratorFlattenable ( obj, reject-primitives )
recursive fn get_iterator_flattenable(es: Es&, obj: Val) -> Val, Val, bool {
    if obj.k != VK_OBJ { return v_undef(), v_undef(), throw_type(es, "Iterator value is not an object"); }
    let method, ok = get(es, obj, key_sym(SYM_ITERATOR));
    if !ok { return v_undef(), v_undef(), false; }
    var iter = obj;
    if method.k != VK_UNDEF && method.k != VK_NULL {
        if !is_callable(es, method) { return v_undef(), v_undef(), throw_type(es, "Symbol.iterator is not callable"); }
        let it, ok2 = call0(es, method, obj);
        if !ok2 { return v_undef(), v_undef(), false; }
        if it.k != VK_OBJ { return v_undef(), v_undef(), throw_type(es, "Result of the Symbol.iterator method is not an object"); }
        iter = it;
    }
    let nx, ok3 = get(es, iter, A_NEXT);
    if !ok3 { return v_undef(), v_undef(), false; }
    return iter, nx, true;
}

// Parse options for Iterator.zip / Iterator.zipKeyed. Returns (mode, paddingOpt, ok).
recursive fn zip_parse_options(es: Es&, opt: Val) -> i64, Val, bool {
    if opt.k == VK_UNDEF { return ZIP_SHORTEST, v_undef(), true; }
    if opt.k != VK_OBJ { return 0, v_undef(), throw_type(es, "Iterator.zip options must be an object"); }
    let mv, ok = get(es, opt, atom(es, "mode"));
    if !ok { return 0, v_undef(), false; }
    var mode = ZIP_SHORTEST;
    if mv.k != VK_UNDEF {
        if mv.k != VK_STR { return 0, v_undef(), throw_type(es, "Invalid Iterator.zip mode"); }
        if str_eq_ascii(es, mv.r, "shortest") { mode = ZIP_SHORTEST; }
        else if str_eq_ascii(es, mv.r, "longest") { mode = ZIP_LONGEST; }
        else if str_eq_ascii(es, mv.r, "strict") { mode = ZIP_STRICT; }
        else { return 0, v_undef(), throw_type(es, "Invalid Iterator.zip mode"); }
    }
    var pad_opt = v_undef();
    if mode == ZIP_LONGEST {
        let pv, ok2 = get(es, opt, atom(es, "padding"));
        if !ok2 { return 0, v_undef(), false; }
        if pv.k != VK_UNDEF && pv.k != VK_OBJ { return 0, v_undef(), throw_type(es, "Iterator.zip padding must be an object"); }
        pad_opt = pv;
    }
    return mode, pad_opt, true;
}

// Validate limit for take / drop, closing `this` on abrupt completion or invalid limit.
recursive fn iter_parse_limit(es: Es&, this: Val, lim: Val) -> f64, bool {
    let n, ok = to_number(es, lim);
    if !ok {
        let e = es.exc;
        iter_close_completion(es, this, true, e);
        return 0.0, false;
    }
    if n != n {
        let e = make_error(es, P_RANGE_ERROR, "Iterator limit must not be NaN");
        iter_close_completion(es, this, true, e);
        return 0.0, false;
    }
    let iv = if !num_is_finite(n) { n } else { trunc_f(n) };
    if iv < 0.0 {
        let e = make_error(es, P_RANGE_ERROR, "Iterator limit must be non-negative");
        iter_close_completion(es, this, true, e);
        return 0.0, false;
    }
    return iv, true;
}

// Step a native Iterator Helper. Returns (value, done, ok).
recursive fn iter_helper_next(es: Es&, h: i64) -> Val, bool, bool {
    let kind = es.objs[h].b;
    let st = pv_r(es.objs[h].pv);
    if kind == IH_MAP {
        let it = el_get(es, st, 0);
        let nx = el_get(es, st, 1);
        let cb = el_get(es, st, 2);
        let cnt = el_get(es, st, 3).n;
        let v, done, ok = iter_step(es, it, nx);
        if !ok { return v_undef(), true, false; }
        if done { return v_undef(), true, true; }
        el_set(es, st, 3, v_num(cnt + 1.0));
        let mapped, ok2 = call2(es, cb, v_undef(), v, v_num(cnt));
        if !ok2 {
            let e = es.exc;
            iter_close_completion(es, it, true, e);
            return v_undef(), true, false;
        }
        return mapped, false, true;
    }
    if kind == IH_FILTER {
        let it = el_get(es, st, 0);
        let nx = el_get(es, st, 1);
        let cb = el_get(es, st, 2);
        loop {
            let v, done, ok = iter_step(es, it, nx);
            if !ok { return v_undef(), true, false; }
            if done { return v_undef(), true, true; }
            let cnt = el_get(es, st, 3).n;
            el_set(es, st, 3, v_num(cnt + 1.0));
            let keep, ok2 = call2(es, cb, v_undef(), v, v_num(cnt));
            if !ok2 {
                let e = es.exc;
                iter_close_completion(es, it, true, e);
                return v_undef(), true, false;
            }
            if truthy(es, keep) { return v, false, true; }
        }
    }
    if kind == IH_TAKE {
        let it = el_get(es, st, 0);
        let nx = el_get(es, st, 1);
        let rem = el_get(es, st, 2).n;
        if rem == 0.0 {
            let he, _ = iter_close_completion(es, it, false, v_undef());
            return v_undef(), true, !he;
        }
        if num_is_finite(rem) { el_set(es, st, 2, v_num(rem - 1.0)); }
        let v, done, ok = iter_step(es, it, nx);
        if !ok { return v_undef(), true, false; }
        if done { return v_undef(), true, true; }
        return v, false, true;
    }
    if kind == IH_DROP {
        let it = el_get(es, st, 0);
        let nx = el_get(es, st, 1);
        var rem = el_get(es, st, 2).n;
        while rem > 0.0 {
            if num_is_finite(rem) { rem = rem - 1.0; el_set(es, st, 2, v_num(rem)); }
            let done, ok = iter_step_only(es, it, nx);
            if !ok { return v_undef(), true, false; }
            if done { return v_undef(), true, true; }
        }
        let v, done, ok = iter_step(es, it, nx);
        if !ok { return v_undef(), true, false; }
        if done { return v_undef(), true, true; }
        return v, false, true;
    }
    if kind == IH_FLATMAP {
        let outer = el_get(es, st, 0);
        let outer_nx = el_get(es, st, 1);
        let cb = el_get(es, st, 2);
        loop {
            let inner = el_get(es, st, 4);
            if inner.k != VK_UNDEF {
                let inner_nx = el_get(es, st, 5);
                let iv, idone, iok = iter_step(es, inner, inner_nx);
                if !iok {
                    let e = es.exc;
                    el_set(es, st, 4, v_undef());
                    el_set(es, st, 5, v_undef());
                    iter_close_completion(es, outer, true, e);
                    return v_undef(), true, false;
                }
                if !idone { return iv, false, true; }
                el_set(es, st, 4, v_undef());
                el_set(es, st, 5, v_undef());
            }
            let v, done, ok = iter_step(es, outer, outer_nx);
            if !ok { return v_undef(), true, false; }
            if done { return v_undef(), true, true; }
            let cnt = el_get(es, st, 3).n;
            el_set(es, st, 3, v_num(cnt + 1.0));
            let mapped, ok2 = call2(es, cb, v_undef(), v, v_num(cnt));
            if !ok2 {
                let e = es.exc;
                iter_close_completion(es, outer, true, e);
                return v_undef(), true, false;
            }
            let nit, nnx, ok3 = get_iterator_flattenable(es, mapped);
            if !ok3 {
                let e = es.exc;
                iter_close_completion(es, outer, true, e);
                return v_undef(), true, false;
            }
            el_set(es, st, 4, nit);
            el_set(es, st, 5, nnx);
        }
    }
    if kind == IH_CONCAT {
        let pairs = el_get(es, st, 3).r;
        let plen = es.objs[pairs].el_len as i64;
        loop {
            var cur_it = el_get(es, st, 1);
            var cur_nx = el_get(es, st, 2);
            if cur_it.k == VK_UNDEF {
                let pos = el_get(es, st, 0).n as! i64;
                if pos >= plen { return v_undef(), true, true; }
                let obj = el_get(es, pairs, pos);
                let meth = el_get(es, pairs, pos + 1);
                el_set(es, st, 0, v_int(pos + 2));
                let it, ok = call0(es, meth, obj);
                if !ok { return v_undef(), true, false; }
                if it.k != VK_OBJ { return v_undef(), true, throw_type(es, "Result of the Symbol.iterator method is not an object"); }
                let nx, ok2 = get(es, it, A_NEXT);
                if !ok2 { return v_undef(), true, false; }
                cur_it = it;
                cur_nx = nx;
                el_set(es, st, 1, cur_it);
                el_set(es, st, 2, cur_nx);
            }
            let v, done, ok3 = iter_step(es, cur_it, cur_nx);
            if !ok3 {
                el_set(es, st, 1, v_undef());
                el_set(es, st, 2, v_undef());
                return v_undef(), true, false;
            }
            if !done { return v, false, true; }
            el_set(es, st, 1, v_undef());
            el_set(es, st, 2, v_undef());
        }
    }
    if kind == IH_ZIP || kind == IH_ZIP_KEYED {
        let mode = el_get(es, st, 0).n as! i64;
        let iters_arr = el_get(es, st, 1).r;
        let nexts_arr = el_get(es, st, 2).r;
        let open_arr = el_get(es, st, 3).r;
        let pad_arr = el_get(es, st, 4).r;
        let iter_count = es.objs[iters_arr].el_len as i64;
        if iter_count == 0 { return v_undef(), true, true; }
        let results = array_new(es);
            let rbase = es.sp;
            push(es, v_obj(results));
            for i in iter_count {
                let it = el_get(es, iters_arr, i);
                var res = v_undef();
                if it.k == VK_NULL {
                    res = el_get(es, pad_arr, i);
                } else {
                    let nx = el_get(es, nexts_arr, i);
                    let v, done, ok = iter_step(es, it, nx);
                    if !ok {
                        let e = es.exc;
                        open_zip_remove(es, open_arr, i);
                        iter_close_open_zip(es, iters_arr, open_arr, true, e);
                        es.sp = rbase;
                        return v_undef(), true, false;
                    }
                    if done {
                        open_zip_remove(es, open_arr, i);
                        if mode == ZIP_SHORTEST {
                            let he, _ = iter_close_open_zip(es, iters_arr, open_arr, false, v_undef());
                            es.sp = rbase;
                            return v_undef(), true, !he;
                        } else if mode == ZIP_STRICT {
                            if i != 0 {
                                let e = make_error(es, P_TYPE_ERROR, "Iterator.zip strict mode: iterators have different lengths");
                                iter_close_open_zip(es, iters_arr, open_arr, true, e);
                                es.sp = rbase;
                                return v_undef(), true, false;
                            }
                            for k in 1..iter_count {
                                let kit = el_get(es, iters_arr, k);
                                let knx = el_get(es, nexts_arr, k);
                                let kdone, kok = iter_step_only(es, kit, knx);
                                if !kok {
                                    let e = es.exc;
                                    open_zip_remove(es, open_arr, k);
                                    iter_close_open_zip(es, iters_arr, open_arr, true, e);
                                    es.sp = rbase;
                                    return v_undef(), true, false;
                                }
                                if kdone {
                                    open_zip_remove(es, open_arr, k);
                                } else {
                                    let e = make_error(es, P_TYPE_ERROR, "Iterator.zip strict mode: iterators have different lengths");
                                    iter_close_open_zip(es, iters_arr, open_arr, true, e);
                                    es.sp = rbase;
                                    return v_undef(), true, false;
                                }
                            }
                            es.sp = rbase;
                            return v_undef(), true, true;
                        } else {
                            if (es.objs[open_arr].el_len as i64) == 0 {
                                es.sp = rbase;
                                return v_undef(), true, true;
                            }
                            el_set(es, iters_arr, i, v_null());
                            res = el_get(es, pad_arr, i);
                        }
                    } else {
                        res = v;
                    }
                }
                el_push(es, results, res);
            }
            es.sp = rbase;
        if kind == IH_ZIP { return v_obj(results), false, true; }
        let keys_arr = el_get(es, st, 5).r;
        let out = obj_new(es, -1, OC_PLAIN);
        for i in iter_count {
            let kv = el_get(es, keys_arr, i);
            let k = if kv.k == VK_STR { intern(es, kv.r) } else { key_sym(kv.r) };
            add_prop(es, out, k, el_get(es, results, i), PF_DEFAULT);
        }
        return v_obj(out), false, true;
    }
    return v_undef(), true, true;
}

// Close all underlying iterators of a native Iterator Helper on .return().
recursive fn iter_helper_close(es: Es&, h: i64, from_start: bool) -> bool {
    let kind = es.objs[h].b;
    let st = pv_r(es.objs[h].pv);
    if kind == IH_MAP || kind == IH_FILTER || kind == IH_TAKE || kind == IH_DROP {
        let it = el_get(es, st, 0);
        let he, _ = iter_close_completion(es, it, false, v_undef());
        return !he;
    }
    if kind == IH_FLATMAP {
        var has_exc = false;
        var exc = v_undef();
        if !from_start {
            let inner = el_get(es, st, 4);
            if inner.k != VK_UNDEF {
                el_set(es, st, 4, v_undef());
                el_set(es, st, 5, v_undef());
                let he, ex = iter_close_completion(es, inner, false, v_undef());
                has_exc = he;
                exc = ex;
            }
        }
        let outer = el_get(es, st, 0);
        let he2, _ = iter_close_completion(es, outer, has_exc, exc);
        return !he2;
    }
    if kind == IH_CONCAT {
        if from_start { return true; }
        let cur = el_get(es, st, 1);
        if cur.k != VK_UNDEF {
            el_set(es, st, 1, v_undef());
            el_set(es, st, 2, v_undef());
            let he, _ = iter_close_completion(es, cur, false, v_undef());
            return !he;
        }
        return true;
    }
    if kind == IH_ZIP || kind == IH_ZIP_KEYED {
        let iters_arr = el_get(es, st, 1).r;
        let open_arr = el_get(es, st, 3).r;
        let he, _ = iter_close_open_zip(es, iters_arr, open_arr, false, v_undef());
        return !he;
    }
    return true;
}

recursive fn native_iter(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    match id {
        870, 871 => { return this, true; },
        872 => {
            if this.k != VK_OBJ || es.objs[this.r].cls != OC_ITER || es.objs[this.r].a == ITK_HELPER {
                throw_type(es, "next method called on incompatible receiver");
                return v_undef(), false;
            }
            let v, done, ok = builtin_iter_step(es, this.r);
            if !ok { return v_undef(), false; }
            return iter_result(es, v, done), true;
        },
        873, 874, 875 => {
            if this.k != VK_OBJ || es.objs[this.r].cls != OC_GENERATOR { throw_type(es, "next method called on incompatible receiver"); return v_undef(), false; }
            let sid = es.objs[this.r].a;
            let base = es.sp;
            let st = gen_resume(es, sid, gen_mode(id - 873), a0);
            if st == 1 { es.sp = base; return v_undef(), false; }
            let v = pop(es);
            es.sp = base;
            if es.susp[sid].state == GEN_DELEGATE { return v, true; }
            return iter_result(es, v, st != 2), true;
        },
        876, 877, 878 => {
            if this.k != VK_OBJ || es.objs[this.r].cls != OC_GENERATOR {
                let p = promise_new(es);
                let e = make_error(es, P_TYPE_ERROR, "not an async generator");
                promise_reject(es, p, e);
                return v_obj(p), true;
            }
            let p = async_gen_enqueue(es, this.r, gen_mode(id - 876), a0);
            return v_obj(p), true;
        },
        879 => {
            if !construct || (nt.k == VK_OBJ && nt.r == f) { throw_type(es, "Abstract class Iterator not directly constructable"); return v_undef(), false; }
            let o, ok = ordinary_create_from(es, nt, P_ITERATOR, OC_PLAIN);
            return v_obj(o), ok;
        },
        880 => { // %IteratorHelperPrototype%.next()
            if this.k != VK_OBJ || es.objs[this.r].cls != OC_ITER || es.objs[this.r].a != ITK_HELPER {
                return v_undef(), throw_type(es, "Iterator Helper method called on incompatible receiver");
            }
            let h = this.r;
            let gstate = es.objs[h].c;
            if gstate == IH_STATE_EXEC { return v_undef(), throw_type(es, "Generator is already executing"); }
            if gstate == IH_STATE_DONE { return iter_result(es, v_undef(), true), true; }
            es.objs[h].c = IH_STATE_EXEC;
            let v, done, ok = iter_helper_next(es, h);
            if !ok { es.objs[h].c = IH_STATE_DONE; return v_undef(), false; }
            if done { es.objs[h].c = IH_STATE_DONE; return iter_result(es, v, true), true; }
            es.objs[h].c = IH_STATE_YIELD;
            return iter_result(es, v, false), true;
        },
        881 => { // %IteratorHelperPrototype%.return()
            if this.k != VK_OBJ || es.objs[this.r].cls != OC_ITER || es.objs[this.r].a != ITK_HELPER {
                return v_undef(), throw_type(es, "Iterator Helper method called on incompatible receiver");
            }
            let h = this.r;
            let gstate = es.objs[h].c;
            if gstate == IH_STATE_EXEC { return v_undef(), throw_type(es, "Generator is already executing"); }
            if gstate == IH_STATE_DONE { return iter_result(es, v_undef(), true), true; }
            if gstate == IH_STATE_START {
                es.objs[h].c = IH_STATE_DONE;
                let ok = iter_helper_close(es, h, true);
                if !ok { return v_undef(), false; }
                return iter_result(es, v_undef(), true), true;
            }
            es.objs[h].c = IH_STATE_EXEC;
            let ok = iter_helper_close(es, h, false);
            es.objs[h].c = IH_STATE_DONE;
            if !ok { return v_undef(), false; }
            return iter_result(es, v_undef(), true), true;
        },
        882, 883, 886 => { // Iterator.prototype.map / filter / flatMap
            if this.k != VK_OBJ { return v_undef(), throw_type(es, "Iterator.prototype method called on incompatible receiver"); }
            if !is_callable(es, a0) {
                let e = make_error(es, P_TYPE_ERROR, "Iterator callback is not a function");
                iter_close_completion(es, this, true, e);
                return v_undef(), false;
            }
            let nx, ok = get(es, this, A_NEXT);
            if !ok { return v_undef(), false; }
            let st = obj_new(es, -1, OC_ARRAY);
            el_push(es, st, this);
            el_push(es, st, nx);
            el_push(es, st, a0);
            el_push(es, st, v_num(0.0));
            var kind = IH_MAP;
            if id == 883 { kind = IH_FILTER; }
            else if id == 886 {
                kind = IH_FLATMAP;
                el_push(es, st, v_undef());
                el_push(es, st, v_undef());
            }
            return v_obj(make_iter_helper(es, kind, st)), true;
        },
        884, 885 => { // Iterator.prototype.take / drop
            if this.k != VK_OBJ { return v_undef(), throw_type(es, "Iterator.prototype method called on incompatible receiver"); }
            let lim, ok = iter_parse_limit(es, this, a0);
            if !ok { return v_undef(), false; }
            let nx, ok2 = get(es, this, A_NEXT);
            if !ok2 { return v_undef(), false; }
            let st = obj_new(es, -1, OC_ARRAY);
            el_push(es, st, this);
            el_push(es, st, nx);
            el_push(es, st, v_num(lim));
            let kind = if id == 884 { IH_TAKE } else { IH_DROP };
            return v_obj(make_iter_helper(es, kind, st)), true;
        },
        887 => { // Iterator.concat(...items)
            let pairs = obj_new(es, -1, OC_ARRAY);
            for i in argc {
                let item = es.stack[ab + i];
                if item.k != VK_OBJ { return v_undef(), throw_type(es, "Iterator.concat argument is not an object"); }
                let meth, ok = get(es, item, key_sym(SYM_ITERATOR));
                if !ok { return v_undef(), false; }
                if meth.k == VK_UNDEF || meth.k == VK_NULL || !is_callable(es, meth) {
                    return v_undef(), throw_type(es, "Iterator.concat argument is not iterable");
                }
                el_push(es, pairs, item);
                el_push(es, pairs, meth);
            }
            let st = obj_new(es, -1, OC_ARRAY);
            el_push(es, st, v_int(0));
            el_push(es, st, v_undef());
            el_push(es, st, v_undef());
            el_push(es, st, v_obj(pairs));
            return v_obj(make_iter_helper(es, IH_CONCAT, st)), true;
        },
        888 => { // Iterator.zip(iterables [, options])
            if a0.k != VK_OBJ { return v_undef(), throw_type(es, "Iterator.zip iterables must be an object"); }
            let mode, pad_opt, ok = zip_parse_options(es, a1);
            if !ok { return v_undef(), false; }
            let iters_arr = obj_new(es, -1, OC_ARRAY);
            let nexts_arr = obj_new(es, -1, OC_ARRAY);
            let pad_arr = obj_new(es, -1, OC_ARRAY);
            let rbase = es.sp;
            push(es, v_obj(iters_arr));
            push(es, v_obj(nexts_arr));
            push(es, v_obj(pad_arr));
            let in_it, in_nx, oki = get_iterator(es, a0);
            if !oki { es.sp = rbase; return v_undef(), false; }
            loop {
                let v, done, oks = iter_step(es, in_it, in_nx);
                if !oks {
                    let e = es.exc;
                    iter_close_all_arr(es, iters_arr, true, e);
                    es.sp = rbase;
                    return v_undef(), false;
                }
                if done { break; }
                let sub_it, sub_nx, okf = get_iterator_flattenable(es, v);
                if !okf {
                    let e = es.exc;
                    // Close [inputIter, ...iters] in reverse: iters[n-1..0] then inputIter.
                    let he, ex = iter_close_all_arr(es, iters_arr, true, e);
                    iter_close_completion(es, in_it, he, ex);
                    es.sp = rbase;
                    return v_undef(), false;
                }
                el_push(es, iters_arr, sub_it);
                el_push(es, nexts_arr, sub_nx);
            }
            let iter_count = es.objs[iters_arr].el_len as i64;
            if mode == ZIP_LONGEST {
                if pad_opt.k == VK_UNDEF {
                    for _ in iter_count { el_push(es, pad_arr, v_undef()); }
                } else {
                    let pit, pnx, okp = get_iterator(es, pad_opt);
                    if !okp {
                        let e = es.exc;
                        iter_close_all_arr(es, iters_arr, true, e);
                        es.sp = rbase;
                        return v_undef(), false;
                    }
                    var using_iter = true;
                    for _ in iter_count {
                        if using_iter {
                            let pv, pdone, okps = iter_step(es, pit, pnx);
                            if !okps {
                                let e = es.exc;
                                iter_close_all_arr(es, iters_arr, true, e);
                                es.sp = rbase;
                                return v_undef(), false;
                            }
                            if pdone { using_iter = false; }
                            else { el_push(es, pad_arr, pv); }
                        }
                        if !using_iter { el_push(es, pad_arr, v_undef()); }
                    }
                    if using_iter {
                        let he, ex = iter_close_completion(es, pit, false, v_undef());
                        if he {
                            iter_close_all_arr(es, iters_arr, true, ex);
                            es.sp = rbase;
                            return v_undef(), false;
                        }
                    }
                }
            }
            es.sp = rbase;
            let open_arr = obj_new(es, -1, OC_ARRAY);
            for i in iter_count { el_push(es, open_arr, v_int(i)); }
            let st = obj_new(es, -1, OC_ARRAY);
            el_push(es, st, v_int(mode));
            el_push(es, st, v_obj(iters_arr));
            el_push(es, st, v_obj(nexts_arr));
            el_push(es, st, v_obj(open_arr));
            el_push(es, st, v_obj(pad_arr));
            return v_obj(make_iter_helper(es, IH_ZIP, st)), true;
        },
        889 => { // Iterator.zipKeyed(iterables [, options])
            if a0.k != VK_OBJ { return v_undef(), throw_type(es, "Iterator.zipKeyed iterables must be an object"); }
            let mode, pad_opt, ok = zip_parse_options(es, a1);
            if !ok { return v_undef(), false; }
            let iters_arr = obj_new(es, -1, OC_ARRAY);
            let nexts_arr = obj_new(es, -1, OC_ARRAY);
            let pad_arr = obj_new(es, -1, OC_ARRAY);
            let keys_arr = obj_new(es, -1, OC_ARRAY);
            let rbase = es.sp;
            push(es, v_obj(iters_arr));
            push(es, v_obj(nexts_arr));
            push(es, v_obj(pad_arr));
            push(es, v_obj(keys_arr));
            let kmark = es.ktmp.len;
            if !own_keys(es, a0.r, true, true, false) { es.ktmp.resize(kmark); es.sp = rbase; return v_undef(), false; }
            var all_keys: i64[>..] = [];
            for kix in kmark..es.ktmp.len { all_keys.push(es.ktmp[kix]); }
            es.ktmp.resize(kmark);
            for key in all_keys {
                let desc, okd = from_property_descriptor(es, a0.r, key);
                if !okd {
                    let e = es.exc;
                    iter_close_all_arr(es, iters_arr, true, e);
                    es.sp = rbase;
                    return v_undef(), false;
                }
                if desc.k != VK_UNDEF && truthy(es, descriptor_field(es, desc, A_ENUMERABLE)) {
                    let v, okg = get(es, a0, key);
                    if !okg {
                        let e = es.exc;
                        iter_close_all_arr(es, iters_arr, true, e);
                        es.sp = rbase;
                        return v_undef(), false;
                    }
                    if v.k != VK_UNDEF {
                        let sub_it, sub_nx, okf = get_iterator_flattenable(es, v);
                        if !okf {
                            let e = es.exc;
                            iter_close_all_arr(es, iters_arr, true, e);
                            es.sp = rbase;
                            return v_undef(), false;
                        }
                        el_push(es, keys_arr, key_to_val(es, key));
                        el_push(es, iters_arr, sub_it);
                        el_push(es, nexts_arr, sub_nx);
                    }
                }
            }
            let iter_count = es.objs[iters_arr].el_len as i64;
            if mode == ZIP_LONGEST {
                if pad_opt.k == VK_UNDEF {
                    for _ in iter_count { el_push(es, pad_arr, v_undef()); }
                } else {
                    for i in iter_count {
                        let kv = el_get(es, keys_arr, i);
                        let key = if kv.k == VK_STR { intern(es, kv.r) } else { key_sym(kv.r) };
                        let pv, okp = get(es, pad_opt, key);
                        if !okp {
                            let e = es.exc;
                            iter_close_all_arr(es, iters_arr, true, e);
                            es.sp = rbase;
                            return v_undef(), false;
                        }
                        el_push(es, pad_arr, pv);
                    }
                }
            }
            es.sp = rbase;
            let open_arr = obj_new(es, -1, OC_ARRAY);
            for i in iter_count { el_push(es, open_arr, v_int(i)); }
            let st = obj_new(es, -1, OC_ARRAY);
            el_push(es, st, v_int(mode));
            el_push(es, st, v_obj(iters_arr));
            el_push(es, st, v_obj(nexts_arr));
            el_push(es, st, v_obj(open_arr));
            el_push(es, st, v_obj(pad_arr));
            el_push(es, st, v_obj(keys_arr));
            return v_obj(make_iter_helper(es, IH_ZIP_KEYED, st)), true;
        },
        _ => { return v_undef(), true; },
    }
}

// next/return/throw method order -> resume mode (0 next, 1 throw, 2 return).
fn gen_mode(method: i64) -> i64 {
    if method == 1 { return 2; }
    if method == 2 { return 1; }
    return 0;
}

// ---------------------------------------------------------------------------
// console

fn init_console(es: Es&) {
    let c = plain_obj(es);
    put_prop(es, es.global, atom(es, "console"), v_obj(c), PF_HIDDEN);
    def_fn(es, c, "log", 1200, 0);
    def_fn(es, c, "info", 1205, 0);
    def_fn(es, c, "debug", 1206, 0);
    def_fn(es, c, "warn", 1201, 0);
    def_fn(es, c, "error", 1204, 0);
    def_fn(es, c, "trace", 1207, 0);
    def_fn(es, c, "dir", 1208, 0);
    def_fn(es, c, "assert", 1202, 0);
    def_fn(es, c, "timeEnd", 1215, 0);
    def_fn(es, c, "group", 1212, 0);
    def_fn(es, c, "groupCollapsed", 1213, 0);
    def_fn(es, c, "groupEnd", 1214, 0);
    def_fn(es, c, "table", 1209, 0);
    def_fn(es, c, "count", 1211, 0);
    def_fn(es, c, "clear", 1210, 0);
    def_fn(es, c, "dirxml", 1216, 0);
}

fn ib_str(es: Es&, s: i64) {
    let st = es.strs[s];
    var i: i64 = 0;
    while i < st.len {
        var c = es.units[st.start + i] as i64;
        if c >= 0xD800 && c < 0xDC00 && i + 1 < st.len {
            let d = es.units[st.start + i + 1] as i64;
            if d >= 0xDC00 && d < 0xE000 { c = ((c - 0xD800) << 10) + (d - 0xDC00) + 0x10000; i += 1; }
        }
        push_utf8_cp(es.ibuf, c);
        i += 1;
    }
}

// Inspect-ish formatting for console output.
recursive fn inspect(es: Es&, v: Val, depth: i64, top: bool) {
    if v.k == VK_STR {
        if top { ib_str(es, v.r); return; }
        es.ibuf.push('\'');
        ib_str(es, v.r);
        es.ibuf.push('\'');
        return;
    }
    if v.k == VK_NUM { if is_neg_zero(v.n) { es.ibuf.append("-0"); return; } let s = num_to_str(es, v.n); ib_str(es, s); return; }
    if v.k == VK_BIG { let s = big_text(es, v.r, 10); ib_str(es, s); es.ibuf.push('n'); return; }
    if v.k == VK_UNDEF { es.ibuf.append("undefined"); return; }
    if v.k == VK_NULL { es.ibuf.append("null"); return; }
    if v.k == VK_BOOL { if v.r != 0 { es.ibuf.append("true"); } else { es.ibuf.append("false"); } return; }
    if v.k == VK_SYM {
        es.ibuf.append("Symbol(");
        let d = es.syms[v.r].desc;
        if d >= 0 { ib_str(es, d); }
        es.ibuf.append(")");
        return;
    }
    if v.k != VK_OBJ { return; }
    let o = v.r;
    let cls = es.objs[o].cls;
    if es.objs[o].callable {
        let nv, ok = get(es, v, A_NAME);
        if es.objs[o].cls == OC_FUNC && (es.tmpls[es.objs[o].a].flags & TF_CTOR) != 0 { es.ibuf.append("[class "); } else { es.ibuf.append("[Function: "); }
        if ok && nv.k == VK_STR && es.strs[nv.r].len > 0 { ib_str(es, nv.r); } else { es.ibuf.append("(anonymous)"); }
        es.ibuf.append("]");
        return;
    }
    if cls == OC_ERROR {
        let sv, ok = get(es, v, A_STACK);
        if ok && sv.k == VK_STR { ib_str(es, sv.r); return; }
        let s, ok2 = to_string(es, v);
        if ok2 { ib_str(es, s); }
        return;
    }
    if cls == OC_STRING { es.ibuf.append("[String: "); inspect(es, val_unpack(es.objs[o].pv), depth, false); es.ibuf.append("]"); return; }
    if cls == OC_NUMBER { es.ibuf.append("[Number: "); inspect(es, val_unpack(es.objs[o].pv), depth, false); es.ibuf.append("]"); return; }
    if cls == OC_BOOLEAN { es.ibuf.append("[Boolean: "); inspect(es, val_unpack(es.objs[o].pv), depth, false); es.ibuf.append("]"); return; }
    if cls == OC_REGEXP { let s, ok = to_string(es, v); if ok { ib_str(es, s); } return; }
    if cls == OC_DATE { let s, ok = date_iso(es, pv_num(es.objs[o].pv)); ib_str(es, s); return; }
    if cls == OC_PROMISE {
        es.ibuf.append("Promise { ");
        let st = es.promises[es.objs[o].a].state;
        if st == PS_PENDING { es.ibuf.append("<pending>"); }
        else { if st == PS_REJECTED { es.ibuf.append("<rejected> "); } inspect(es, es.promises[es.objs[o].a].value, depth + 1, false); }
        es.ibuf.append(" }");
        return;
    }
    if depth > 2 { if cls == OC_ARRAY { es.ibuf.append("[Array]"); } else { es.ibuf.append("[Object]"); } return; }
    if cls == OC_MAP || cls == OC_SET {
        let tab = es.objs[o].a;
        if cls == OC_MAP { es.ibuf.append("Map("); } else { es.ibuf.append("Set("); }
        let sz = es.maptabs[tab].size;
        format(es.ibuf, sz);
        es.ibuf.append(") {");
        var e = es.maptabs[tab].first;
        var first = true;
        while e >= 0 {
            if es.mapents[e].live {
                if !first { es.ibuf.append(","); }
                es.ibuf.append(" ");
                first = false;
                inspect(es, val_unpack(es.mapents[e].key), depth + 1, false);
                if cls == OC_MAP { es.ibuf.append(" => "); inspect(es, val_unpack(es.mapents[e].v), depth + 1, false); }
            }
            e = es.mapents[e].next;
        }
        if !first { es.ibuf.append(" "); }
        es.ibuf.append("}");
        return;
    }
    if cls == OC_ARRAY {
        if es.objs[o].seed_idx >= 0 { seed_materialize_all_props(es, o); }
        let n = es.objs[o].el_len;
        es.ibuf.append("[");
        if n == 0 && es.objs[o].count == 0 { es.ibuf.append("]"); return; }
        es.ibuf.append(" ");
        var holes: i64 = 0;
        var first = true;
        for i in n {
            let e = el_get(es, o, i);
            if e.k == VK_HOLE { holes += 1; continue; }
            if holes > 0 {
                if !first { es.ibuf.append(", "); }
                es.ibuf.append("<");
                format(es.ibuf, holes);
                es.ibuf.append(" empty item");
                if holes > 1 { es.ibuf.append("s"); }
                es.ibuf.append(">");
                holes = 0;
                first = false;
            }
            if !first { es.ibuf.append(", "); }
            first = false;
            inspect(es, e, depth + 1, false);
        }
        if holes > 0 {
            if !first { es.ibuf.append(", "); }
            es.ibuf.append("<");
            format(es.ibuf, holes);
            es.ibuf.append(" empty item");
            if holes > 1 { es.ibuf.append("s"); }
            es.ibuf.append(">");
            first = false;
        }
        var p = es.objs[o].first;
        while p >= 0 {
            if (es.props[p].flags & PF_ENUM) != 0 && !key_is_sym(es.props[p].key) {
                if !first { es.ibuf.append(", "); }
                first = false;
                ib_str(es, es.props[p].key);
                es.ibuf.append(": ");
                inspect(es, val_unpack(es.props[p].v), depth + 1, false);
            }
            p = es.props[p].next;
        }
        es.ibuf.append(" ]");
        return;
    }
    let kmark = es.ktmp.len;
    own_keys(es, o, true, true, true);
    let kend = es.ktmp.len;
    // class name prefix
    let proto = es.objs[o].proto;
    if proto < 0 { es.ibuf.append("[Object: null prototype] "); }
    else if proto != P_OBJECT {
        let cv, ok = get_from(es, proto, A_CONSTRUCTOR, v_obj(proto));
        if ok && cv.k == VK_OBJ {
            let nv, ok2 = get(es, cv, A_NAME);
            if ok2 && nv.k == VK_STR && es.strs[nv.r].len > 0 && !str_eq_ascii(es, nv.r, "Object") { ib_str(es, nv.r); es.ibuf.append(" "); }
        }
    }
    if (kend - kmark) == 0 { es.ibuf.append("{}"); return; }
    es.ibuf.append("{ ");
    for kix in kmark..kend {
        let k = es.ktmp[kix];
        let i = kix - kmark;
        if i > 0 { es.ibuf.append(", "); }
        if key_is_sym(k) { es.ibuf.append("["); inspect(es, v_sym(key_sym_id(k)), depth, false); es.ibuf.append("]"); }
        else if is_ident_key(es, k) { ib_str(es, k); }
        else { es.ibuf.append("'"); ib_str(es, k); es.ibuf.append("'"); }
        es.ibuf.append(": ");
        let p = own(es, o, k);
        if p >= 0 && (es.props[p].flags & PF_ACCESSOR) != 0 {
            let acc = prop_access(es.props[p]);
            if es.accessors[acc].getter >= 0 && es.accessors[acc].setter >= 0 { es.ibuf.append("[Getter/Setter]"); }
            else if es.accessors[acc].getter >= 0 { es.ibuf.append("[Getter]"); }
            else { es.ibuf.append("[Setter]"); }
            continue;
        }
        let e, ok = get(es, v, k);
        if ok { inspect(es, e, depth + 1, false); }
    }
    es.ktmp.resize(kmark);
    es.ibuf.append(" }");
}
fn is_ident_key(es: const Es&, k: i64) -> bool {
    let s = es.strs[k];
    if s.len == 0 { return false; }
    for i in s.len {
        let c = es.units[s.start + i] as i64;
        let ok = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c == 95 || c == 36 || (i > 0 && c >= 48 && c <= 57);
        if !ok { return false; }
    }
    return true;
}

// printf-style console formatting appended to es.ibuf.
recursive fn console_format(es: Es&, ab: i64, argc: i64) {
    if argc > 0 && es.stack[ab].k == VK_STR {
        let fmt = es.stack[ab].r;
        let len = es.strs[fmt].len;
        var has_fmt = false;
        for k in len { if unit_at(es, fmt, k) == 37 { has_fmt = true; } }
        if has_fmt {
            var ai: i64 = 1;
            var i: i64 = 0;
            var lit: i64 = 0;
            while i < len {
                let c = unit_at(es, fmt, i);
                if c == 37 && i + 1 < len {
                    let d = unit_at(es, fmt, i + 1);
                    if d == 37 { ib_units(es, fmt, lit, i + 1); i += 2; lit = i; continue; }
                    if d == 99 { ib_units(es, fmt, lit, i); ai += 1; i += 2; lit = i; continue; }
                    if (d == 115 || d == 100 || d == 105 || d == 102 || d == 111 || d == 79 || d == 106) && ai < argc {
                        ib_units(es, fmt, lit, i);
                        let v = es.stack[ab + ai];
                        ai += 1;
                        if d == 100 || d == 105 {
                            let n, ok = to_number(es, v);
                            var x = n;
                            if d == 105 { x = trunc_f(n); }
                            inspect(es, v_num(x), 0, true);
                        } else if d == 102 { let n, ok = to_number(es, v); inspect(es, v_num(n), 0, true); }
                        else if d == 115 && v.k != VK_OBJ { inspect(es, v, 0, true); }
                        else { inspect(es, v, 0, d == 115 && v.k == VK_STR); }
                        i += 2;
                        lit = i;
                        continue;
                    }
                }
                i += 1;
            }
            ib_units(es, fmt, lit, len);
            for j in ai..argc { es.ibuf.push(' '); inspect(es, es.stack[ab + j], 0, true); }
            return;
        }
    }
    for j in argc {
        if j > 0 { es.ibuf.push(' '); }
        inspect(es, es.stack[ab + j], 0, true);
    }
}
fn ib_units(es: Es&, s: i64, lo: i64, hi: i64) {
    if hi <= lo { return; }
    let sub = str_slice(es, s, lo, hi);
    ib_str(es, sub);
}

recursive fn native_console(es: Es&, id: i64, this: Val, ab: i64, argc: i64) -> Val, bool {
    // A browser page sends structured arguments over CDP. Only the
    // standalone VM and the host have a second, plain-text console sink.
    if es.hosted {
        console_call(es, id, ab, argc);
        return v_undef(), true;
    }
    let mark = es.ibuf.len;
    if id == 1202 {
        if argc > 0 && truthy(es, es.stack[ab]) { return v_undef(), true; }
        es.ibuf.append("Assertion failed");
        if argc > 1 { es.ibuf.append(": "); console_format(es, ab + 1, argc - 1); }
    } else {
        console_format(es, ab, argc);
    }
    es.ibuf.push('\n');
    console_call(es, id, ab, argc);
    emit_console(es, mark);
    return v_undef(), true;
}
// Move es.ibuf[mark..] to the console sink and pop it.
fn emit_console(es: Es&, mark: i64) {
    if mark < es.ibuf.len { es.console.append(es.ibuf[mark..es.ibuf.len]); }
    es.ibuf.resize(mark);
}
