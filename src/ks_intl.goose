// Primitive operations used by host/native-intl.mjs. No per-page state.
namespace ks_intl;

import std;
import json;
import ks_json_parse;
import ks_intl_data;
import ks_intl_ranges;

fn field(o: json::Node?, key: const u8[:], fallback: const u8[:] = "") -> const u8[:] {
    let node = json::member(o, key);
    let s, ok = json::as_string(node);
    if ok { return s; }
    let b, valid = json::as_bool(node);
    if valid {
        if b { return "true"; }
        return "false";
    }
    return fallback;
}

fn integer(o: json::Node?, key: const u8[:], fallback: i64 = 0) -> i64 {
    let n, ok = json::as_i64(json::member(o, key));
    if ok { return n; }
    return fallback;
}

fn head(s: const u8[:], sep: u8 = '-') -> const u8[:] {
    let a, _, _ = split_once(s, sep);
    return a;
}

fn lookup(table: const u8[:], key: const u8[:], fallback: const u8[:] = "") -> const u8[:] {
    if contains(key,'|') || contains(key,'=') { return fallback; }
    if key.len <= 126 {
        var buf: u8[128] = [0; 128];
        buf[0] = '|';
        buf[1..1 + key.len].copy_from(key);
        buf[1 + key.len] = '=';
        let at = find(table, buf[..key.len + 2]);
        if at < 0 { return fallback; }
        return head(table[at + key.len + 2..], '|');
    }
    var prefix: u8[>..] = [];
    prefix.push('|'); prefix.append(key); prefix.push('=');
    let at = find(table, prefix[..]);
    if at < 0 { return fallback; }
    return head(table[at + prefix.len..], '|');
}

fn lookup2(table: const u8[:], a: const u8[:], b: const u8[:], fallback: const u8[:] = "") -> const u8[:] {
    let n = a.len + b.len;
    if n <= 126 {
        var buf: u8[128] = [0; 128];
        buf[..a.len].copy_from(a);
        buf[a.len..n].copy_from(b);
        return lookup(table, buf[..n], fallback);
    }
    var buf: u8[>..] = [];
    buf.append(a); buf.append(b);
    return lookup(table, buf[..], fallback);
}

fn has(list: const u8[:], s: const u8[:]) -> bool {
    if s.len == 0 || contains(s, ' ') { return false; }
    var i = 0;
    while i < list.len {
        let n = find(list[i..], s);
        if n < 0 { return false; }
        i += n;
        let end = i + s.len;
        if (i == 0 || list[i-1] == ' ') && (end == list.len || list[end] == ' ') { return true; }
        i = end;
    }
    return false;
}

fn array(out: u8[>..]&, list: const u8[:]) {
    out.push('[');
    var first = true;
    each_word(list) { item =>
        if !first { out.push(','); }
        json::format_string(out, item);
        first = false;
    }
    out.push(']');
}

fn prop(out: u8[>..]&, key: const u8[:], value: const u8[:]) {
    if out[out.len-1] != '{' { out.push(','); }
    json::format_key(out, key);
    json::format_string(out, value);
}

// Fixed-size sorted records. Each printable byte carries six bits, with
// 'p' standing in for backslash. Range records store only change points.
fn unpack(data: const u8[:], start: i64, size: i64) -> i64 {
    var v = 0;
    for i in start..start+size {
        var c = data[i] as i64;
        if c == 112 { c = 92; }
        v = (v << 6) + c - 48;
    }
    return v;
}

fn record(data: const u8[:], key: i64, width: i64, size: i64, exact: bool = false) -> i64 {
    var lo = 0;
    var hi = data.len / size;
    while lo < hi {
        let mid = (lo + hi) / 2;
        if unpack(data, mid*size, width) <= key { lo = mid + 1; }
        else { hi = mid; }
    }
    if lo == 0 { return 0; }
    let at = (lo - 1)*size;
    if exact && unpack(data, at, width) != key { return 0; }
    return unpack(data, at + width, size - width);
}

fn mapped(at: i64) -> const u8[:] { return head(mapping_pool()[at..], 0); }

fn convert(out: u8[>..]&, cp: i64, upper: bool) {
    var table = lower_data();
    if upper { table = upper_data(); }
    let pos = record(table, cp, 4, 7, true);
    if pos > 0 { out.append(mapped(pos)); }
    else { push_utf8(out, cp); }
}

fn case_map(out: u8[>..]&, s: const u8[:], lang: const u8[:], upper: bool) {
    let turkic = lang == "tr" || lang == "az";
    var before = false;
    var sigma = false;
    var dotted = false;
    each_utf8(s) { c =>
        let word = (record(break_data(), c, 4, 8) >> 5) & 31;
        let letter = word == 1 || word == 14;
        if sigma {
            if letter { out.append("σ"); } else { out.append("ς"); }
            sigma = false;
        }
        if dotted && (idna_prop(c) & 255) == 230 { push_utf8(out,0x307); }
        dotted = lang == "lt" && !upper && (c == 'I' || c == 'J' || c == 0x12e);
        if turkic && upper && c == 'i' { out.append("İ"); }
        else if turkic && !upper && c == 0x130 { out.push('i'); }
        else if upper && lang == "el" && c >= 0x370 && c < 0x2000 {
            let at = record(decomp_data(),c,4,7,true);
            if at == 0 { convert(out,c,true); }
            else {
                each_utf8(mapped(at)) { d =>
                    if d != 0x301 && d != 0x300 && d != 0x342 { convert(out,d,true); }
                }
            }
        }
        else if turkic && !upper && c == 'I' { out.append("ı"); }
        else if !upper && c == 0x3a3 && before { sigma = true; }
        else { convert(out, c, upper); }
        if word != 9 { before = letter; }
    }
    if sigma { out.append("ς"); }
}

// RFC 3492. Both directions use the same adaptive generalized integer.
fn adapt(delta: i64, count: i64, first: bool) -> i64 {
    var d = delta / 2;
    if first { d = delta / 700; }
    d += d / count;
    var k = 0;
    while d > 455 { d /= 35; k += 36; }
    return k + (36*d)/(d+38);
}

fn puny_encode(label: const i64[:], out: u8[>..]&) -> bool {
    let digits = "abcdefghijklmnopqrstuvwxyz0123456789";
    var basic = 0;
    for c in label { if c < 128 { basic += 1; } }
    if basic < label.len { out.append("xn--"); }
    for c in label { if c < 128 { out.push(c as u8); } }
    if basic > 0 && basic < label.len { out.push('-'); }
    var done = basic;
    var n = 128;
    var bias = 72;
    var delta = 0;
    while done < label.len {
        var m = 0x110000;
        for c in label { if c >= n { m = min(m, c); } }
        delta += (m-n)*(done+1);
        n = m;
        for c in label {
            if c < n { delta += 1; }
            if c != n { continue; }
            var q = delta;
            var k = 36;
            loop {
                let t = clamp(k-bias, 1, 26);
                if q < t { break; }
                out.push(digits[t + (q-t)%(36-t)]);
                q = (q-t)/(36-t);
                k += 36;
            }
            out.push(digits[q]);
            bias = adapt(delta, done+1, done == basic);
            delta = 0;
            done += 1;
        }
        delta += 1;
        n += 1;
    }
    return true;
}

fn puny_decode(s: const u8[:], label: i64[>..]&) -> bool {
    let dash = rfind(s, "-");
    var pos = 0;
    if dash > 0 {
        for c in s[..dash] { label.push(c); }
        pos = dash + 1;
    }
    if pos == s.len { return false; }
    var n = 128;
    var bias = 72;
    var i = 0;
    while pos < s.len {
        var k = 36;
        var weight = 1;
        let old = i;
        loop {
            if pos >= s.len || weight > 0x7fffffff { return false; }
            let digit = position("abcdefghijklmnopqrstuvwxyz0123456789", s[pos]);
            if digit < 0 { return false; }
            pos += 1;
            i += digit*weight;
            if i > 0x7fffffff { return false; }
            let t = clamp(k-bias, 1, 26);
            if digit < t { break; }
            weight *= 36-t;
            k += 36;
        }
        let count = label.len + 1;
        bias = adapt(i-old, count, old == 0);
        n += i/count;
        if n > 0x10ffff { return false; }
        i %= count;
        insert_at(label, i, n);
        i += 1;
    }
    return true;
}

fn compose(a: i64, b: i64) -> i64 {
    if a >= 0x1100 && a <= 0x1112 && b >= 0x1161 && b <= 0x1175 {
        return 0xac00 + ((a-0x1100)*21 + b-0x1161)*28;
    }
    if a >= 0xac00 && a <= 0xd7a3 && (a-0xac00)%28 == 0 && b > 0x11a7 && b <= 0x11c2 {
        return a + b - 0x11a7;
    }
    return record(compose_data(), (a << 21) + b, 7, 11, true);
}

fn idna_prop(c: i64) -> i64 { return record(idna_data(), c, 4, 10); }

fn normalized(s: const u8[:], label: i64[>..]&) {
    var chars: i64[>..] = [];
    normalize_into(s,label,chars);
}

fn normalize_into(s: const u8[:], label: i64[>..]&, chars: i64[>..]&) {
    label.clear();
    chars.clear();
    fn combining_class(c: i64) -> i64 {
        if c < 128 { return 0; }
        return idna_prop(c) & 255;
    }
    fn add(c: i64) {
        let cls = combining_class(c);
        if cls == 0 { chars.push(c); return; }
        var pos = chars.len;
        while pos > 0 && combining_class(chars[pos-1]) > cls { pos -= 1; }
        insert_at(chars, pos, c);
    }
    each_utf8(s) { c =>
        var offset = 0;
        if c >= 128 { offset = record(decomp_data(), c, 4, 7, true); }
        if offset == 0 { add(c); }
        else { each_utf8(mapped(offset)) { d => add(d); } }
    }
    var starter = -1;
    var last = 0;
    for c in chars {
        // ASCII can start a composition (e + acute), but never finishes one.
        let cls = combining_class(c);
        if c >= 128 && starter >= 0 && (last == 0 || last < cls) {
            let v = compose(label[starter], c);
            if v > 0 { label[starter] = v; continue; }
        }
        if cls == 0 { starter = label.len; }
        last = cls;
        label.push(c);
    }
}

fn valid_join(label: const i64[:], i: i64) -> bool {
    if i == 0 { return false; }
    if (idna_prop(label[i-1]) & 255) == 9 { return true; }
    if label[i] == 0x200d { return false; }
    var j = i;
    var left = 5;
    while j > 0 && left == 5 { j -= 1; left = (idna_prop(label[j]) >> 12) & 7; }
    if left != 2 && left != 3 { return false; }
    for k in i+1..label.len {
        let right = (idna_prop(label[k]) >> 12) & 7;
        if right != 5 { return right == 2 || right == 4; }
    }
    return false;
}

fn domain_label(s: const u8[:], unicode: bool, out: u8[>..]&, bidi: bool&, bad: bool&) -> bool {
    if s.len == 0 { return true; }
    var label: i64[>..] = [];
    let ace = starts_with(s, "xn--");
    if ace {
        if !puny_decode(s[4..], label) { return false; }
        var utf: u8[>..] = [];
        for c in label { push_utf8(utf, c); }
        var check: i64[>..] = [];
        normalized(utf[..], check);
        if check[..] != label[..] { return false; }
    } else { normalized(s, label); }
    var seen = 0;
    var last = 0;
    var first = 0;
    for i in label.len {
        let c = label[i];
        let p = idna_prop(c);
        if p >> 15 != 0 || c == '.' || (i == 0 && (p & 2048) != 0) { return false; }
        if (c == 0x200c || c == 0x200d) && !valid_join(label[..], i) { return false; }
        let dir = (p >> 8) & 7;
        if i == 0 { first = dir; }
        if dir != 6 { last = dir; }
        seen |= 1 << dir;
    }
    if (seen & 44) != 0 {
        bidi = true;
        if (first != 2 && first != 3) || last < 2 || (seen & 2) != 0 || (seen & 48) == 48 { return false; }
    } else if first != 1 || (last != 1 && last != 4) { bad = true; }
    if unicode {
        for c in label { push_utf8(out, c); }
        return true;
    }
    return puny_encode(label[..], out);
}

fn domain_ascii(input: const u8[:], to_unicode: bool, out: u8[>..]&) -> bool {
    out.clear();
    var name: u8[>..] = [];
    var rejected = false;
    each_utf8(input) { c =>
        if !rejected {
            let p = idna_prop(c);
            if (p & 32768) != 0 { rejected = true; }
            else if (p >> 18) != 0 { name.append(mapped(p >> 18)); }
            else if (p & 131072) != 0 { convert(name, c, false); }
            else if (p & 65536) == 0 { push_utf8(name, c); }
        }
    }
    if rejected { return false; }
    var bidi = false;
    var bad = false;
    var start = 0;
    for i in 0..name.len+1 {
        if i < name.len && name[i] != '.' { continue; }
        if i > 0 && start > 0 { out.push('.'); }
        if !domain_label(name[start..i], to_unicode, out, bidi, bad) { out.clear(); return false; }
        start = i+1;
    }
    if bidi && bad { out.clear(); }
    return out.len > 0;
}
// Unicode boundary properties packed as GCB, WB, SB, LB, Extended_Pictographic
// and Indic_Conjunct_Break. Collapse graphemes before higher-level breaks.
struct Cluster { cp: i64, pos: i64, word: i64, sentence: i64, line: i64, boundary: i64 }

fn clusters(s: const u8[:], end: i64&, stop: i64) -> Cluster[>..] {
    var result: Cluster[>..] = [];
    var last = -1;
    var flags = 0;
    var emoji = false;
    var joined = false;
    var indic = 0;
    var stopped = false;
    each_utf8(s) { c =>
        if !stopped {
            let p = record(break_data(), c, 4, 8);
            var g = p & 31;
            if g == 6 && (c-0xac00)%28 != 0 { g = 7; }
            let pic = (p & 1048576) != 0;
            let incb = p >> 21;
            var keep = last == 2 && g == 5;
            if last >= 0 && last != 1 && last != 2 && last != 5 && g != 1 && g != 2 && g != 5 {
                keep = g == 3 || g == 10 || g == 17 || last == 11 || (joined && pic)
                    || (last == 4 && (g == 4 || g == 6 || g == 7 || g == 9))
                    || ((last == 6 || last == 9) && (g == 9 || g == 8))
                    || ((last == 7 || last == 8) && g == 8)
                    || (g == 12 && flags%2 == 1) || (incb == 1 && indic == 2);
            }
            if !keep {
                if stop >= 0 && end > stop { stopped = true; }
                else { result.push(Cluster { c, end, (p >> 5) & 31, (p >> 10) & 15, (p >> 14) & 63, 0 }); }
            }
            if !stopped {
                if incb == 1 { indic = 1; }
                else if incb == 3 && indic > 0 { indic = 2; }
                else if incb != 2 { indic = 0; }
                joined = emoji && g == 17;
                if g != 3 { emoji = pic; }
                if g == 12 { flags += 1; } else { flags = 0; }
                last = g;
                end += 1;
                if c > 65535 { end += 1; }
            }
        }
    }
    return result;
}

fn alpha(w: i64) -> bool { return w == 1 || w == 14; }
fn core(w: i64) -> bool { return alpha(w) || w == 3 || w == 6; }
fn bridge_word(a: i64, mid: i64, b: i64) -> bool {
    if mid == 16 && a == 14 && b == 14 { return true; }
    if alpha(a) && alpha(b) { return mid == 4 || mid == 11 || mid == 15; }
    return a == 6 && b == 6 && (mid == 5 || mid == 11 || mid == 15);
}

fn word_end(v: const Cluster[:], start: i64) -> i64, bool {
    var i = start + 1;
    var a = v[start].word;
    var like = core(a) || a == 23;
    while i < v.len {
        let b = v[i].word;
        if (b == 2 || b == 9 || b == 21) && a != 8 && a != 10 && a != 12 { i += 1; continue; }
        if i+1 < v.len && bridge_word(a, b, v[i+1].word) {
            a = v[i+1].word;
            i += 2;
            continue;
        }
        if a == 14 && b == 15 { i += 1; break; }
        if !((a == 22 && b == 22) || (a == 3 && b == 3)
             || ((alpha(a) || a == 6) && (alpha(b) || b == 6))
             || (a == 7 && (b == 7 || core(b))) || (core(a) && b == 7)) { break; }
        if core(b) { like = true; }
        a = b;
        i += 1;
    }
    return i, like;
}

fn hard(s: i64) -> bool { return s == 7 || s == 11 || s == 13; }

fn sentence_end(v: const Cluster[:], start: i64) -> i64 {
    var i = start;
    while i < v.len {
        let a = v[i].sentence;
        i += 1;
        if hard(a) { return i; }
        if i == v.len || (a != 1 && a != 9) { continue; }
        let b = v[i].sentence;
        if a == 1 && (b == 5 || (b == 10 && i > 1 && (v[i-2].sentence == 4 || v[i-2].sentence == 10))) { continue; }
        while i < v.len && v[i].sentence == 2 { i += 1; }
        while i < v.len && v[i].sentence == 8 { i += 1; }
        if i == v.len { break; }
        let next = v[i].sentence;
        if next == 14 || next == 1 || next == 9 { continue; }
        if a == 1 {
            var j = i;
            while j < v.len {
                let t = v[j].sentence;
                if t == 4 || t == 6 || t == 10 || t == 1 || t == 9 || hard(t) { break; }
                j += 1;
            }
            if j < v.len && v[j].sentence == 4 { continue; }
        }
        if hard(next) { i += 1; }
        return i;
    }
    return i;
}

fn east(l: i64) -> bool { return l == 14 || l == 31 || l == 37 || l == 39 || l == 40; }
fn line_end(v: const Cluster[:], start: i64) -> i64 {
    for i in start+1..v.len {
        if v[i].boundary > i && v[i-1].line == 24 { return i; }
        let a = v[i-1].line;
        let b = v[i].line;
        if a == 6 || a == 10 || a == 17 || a == 29 { return i; }
        if b == 6 || b == 10 || b == 17 || b == 29 || b == 26 || b == 28 { continue; }
        if a == 28 { return i; }
        if a == 30 || b == 30 || a == 12 || a == 20 || b == 8 || b == 11 || b == 36 || b == 27 || b == 16 { continue; }
        if a == 26 { return i; }
        if b == 12 || b == 18 || b == 37 || b == 13 || b == 4 || b == 48 { continue; }
        if a == 4 || a == 13 || a == 27 || a == 48 || a == 3 || b == 3 || east(a) || east(b) { return i; }
    }
    return v.len;
}

fn segment(s: const u8[:], kind: const u8[:], caret: bool, pos: i64, out: u8[>..]&) {
    var units = 0;
    var stop = -1;
    if caret { stop = pos; }
    var v = clusters(s, units, stop);
    if !caret && (kind == "line" || kind == "word") { mark_words(s,v[..],kind == "line"); }
    out.push('[');
    var i = 0;
    while i < v.len {
        let start = v[i].pos;
        var like = false;
        if caret {
            if pos >= start && pos < units && i == v.len - 1 { format(out, start, ",", units); }
            i += 1;
            continue;
        }
        if i > 0 { out.push(','); }
        if kind == "word" && v[i].boundary > i { i = v[i].boundary; like = true; }
        else if kind == "word" { i, like = word_end(v[..], i); }
        else if kind == "line" { i = line_end(v[..], i); }
        else if kind == "sentence" { i = sentence_end(v[..], i); }
        else { i += 1; }
        if kind == "line" {
            var end = units;
            if i < v.len { end = v[i].pos; }
            format_int(out, end);
        } else {
            out.push('[');
            format_int(out, start);
            if kind == "word" { out.push(','); json::format_bool(out, like); }
            out.push(']');
        }
    }
    out.push(']');
}

fn base_tag(tag: const u8[:]) -> const u8[:] {
    for i in 1..tag.len {
        if tag[i-1] == '-' && i+1 < tag.len && tag[i+1] == '-' { return tag[..i-1]; }
    }
    return tag;
}

fn keyword(tag: const u8[:], key: const u8[:]) -> const u8[:] {
    let _, ext, found = split_once(head_private(tag), "-u-");
    if !found { return ""; }
    var i = 0;
    while i < ext.len {
        let t = head(ext[i..]);
        if t.len == 1 { break; }
        i += t.len + 1;
        if t != key { continue; }
        let start = i;
        while i < ext.len && head(ext[i..]).len > 2 { i += head(ext[i..]).len+1; }
        if i == start { return "true"; }
        return ext[start..i-1];
    }
    return "";
}
fn head_private(tag: const u8[:]) -> const u8[:] {
    let s, _, _ = split_once(tag, "-x-");
    return s;
}

fn canonical(input: const u8[:], out: u8[>..]&) -> bool {
    if input == "i-klingon" { out.append("tlh"); return true; }
    if input.len < 2 || input.len > 255 { return false; }
    var raw: u8[>..] = [];
    raw.append(input);
    to_lower(raw[..]);
    let tags = split(raw[..], '-');
    for t in tags {
        if t.len < 1 || t.len > 8 { return false; }
        for c in t { if !ascii::is_alnum(c) { return false; } }
    }
    let lang = tags[0];
    if lang.len < 2 { return false; }
    for c in lang { if !ascii::is_alpha(c) { return false; } }
    out.append(lookup(aliases(), lang, lang));
    var i = 1;
    if i < tags.len && tags[i].len == 4 && ascii::is_alpha(tags[i][0]) {
        let script = tags[i];
        for c in script { if !ascii::is_alpha(c) { return false; } }
        if lang == "sh" { out.clear(); out.append("sr"); }
        out.push('-');
        out.push(script[0]-32);
        out.append(script[1..]);
        i += 1;
    }
    if i < tags.len && (tags[i].len == 2 || tags[i].len == 3) {
        let region = tags[i];
        for c in region {
            if (region.len == 2 && !ascii::is_alpha(c)) || (region.len == 3 && !ascii::is_digit(c)) { return false; }
        }
        let at = out.len;
        out.push('-');
        out.append(lookup("|bu=mm|dd=de|fx=fr|tp=tl|yd=ye|zr=cd|uk=gb|su=ru|", region, region));
        to_upper(out[at+1..]);
        i += 1;
    }
    var variants: const u8[:][>..] = [];
    while i < tags.len && tags[i].len > 1 {
        let v = tags[i];
        if (v.len < 5 && !(v.len == 4 && ascii::is_digit(v[0]))) || contains(variants[..], v) { return false; }
        variants.push(v);
        i += 1;
    }
    sort(variants[..]) { a, b => compare(a, b) < 0 }
    for v in variants {
        if v == "posix" && i == tags.len { out.append("-u-va-posix"); }
        else { out.push('-'); out.append(v); }
    }
    var seen: u8[>..] = [];
    while i < tags.len {
        let id = tags[i];
        i += 1;
        if id.len != 1 || i == tags.len || contains(seen[..], id[0]) { return false; }
        seen.push(id[0]);
        out.push('-');
        out.append(id);
        if id != "x" && tags[i].len == 1 { return false; }
        if id != "u" {
            while i < tags.len && (tags[i].len > 1 || id == "x") {
                out.push('-'); out.append(tags[i]); i += 1;
            }
            continue;
        }
        while i < tags.len && tags[i].len > 2 { out.push('-'); out.append(tags[i]); i += 1; }
        var keys: i64[>..] = [];
        while i < tags.len && tags[i].len == 2 {
            if !ascii::is_alpha(tags[i][1]) { return false; }
            keys.push(i);
            i += 1;
            while i < tags.len && tags[i].len > 2 { i += 1; }
        }
        sort(keys[..]) { a, b => compare(tags[a], tags[b]) < 0 || (tags[a] == tags[b] && a < b) }
        var last = tags[0][..0];
        for k in keys {
            if tags[k] == last { continue; }
            last = tags[k];
            out.push('-'); out.append(last);
            var j = k+1;
            while j < tags.len && tags[j].len > 2 { j += 1; }
            var value: u8[>..] = [];
            join(value, tags[k+1..j], "-");
            if value.len == 0 || value[..] == "true" || value[..] == "yes" { continue; }
            out.push('-');
            if last == "ca" && value[..] == "islamicc" { out.append("islamic-civil"); }
            else if last == "ca" && value[..] == "ethiopic-amete-alem" { out.append("ethioaa"); }
            else { out.append(value[..]); }
        }
    }
    return true;
}

fn supported(base: const u8[:], list: const u8[:]) -> const u8[:] {
    var tag = base;
    while !has(list, tag) {
        let end = rfind(tag, "-");
        if end < 0 { return ""; }
        tag = tag[..end];
    }
    return tag;
}

fn expand(base: const u8[:], full_out: u8[>..]&, small_out: u8[>..]&) {
    full_out.clear();
    small_out.clear();
    var tag = base;
    while tag.len > 0 {
        let pair = lookup(likely(), tag);
        if pair.len > 0 {
            let full, small, _ = split_once(pair, ',');
            if tag.len == base.len { full_out.append(full); small_out.append(small); return; }
            let extra = base[tag.len+1..];
            let sub = head(extra);
            if sub.len == 4 && ascii::is_alpha(sub[0]) {
                let t = split(full, '-');
                if t.len == 3 {
                    let r = if extra.len > 4 { extra[5..] } else { t[2] };
                    full_out.append(t[0]); full_out.push('-'); full_out.append(sub); full_out.push('-'); full_out.append(r);
                    let exact = lookup(likely(), full_out[..]);
                    if exact.len > 0 {
                        let _, m, _ = split_once(exact, ',');
                        small_out.append(m);
                        return;
                    }
                    if sub == t[1] { small_out.append(small); return; }
                    small_out.append(base);
                    return;
                }
            }
            if sub.len == 2 || sub.len == 3 {
                let end = rfind(full, "-");
                if end > 0 {
                    full_out.append(full[..end+1]); full_out.append(extra);
                    small_out.append(base);
                    return;
                }
            }
            full_out.append(full); full_out.push('-'); full_out.append(extra);
            small_out.append(small); small_out.push('-'); small_out.append(extra);
            return;
        }
        let cut = rfind(tag, "-");
        if cut < 0 { break; }
        tag = tag[..cut];
    }
    full_out.append(base);
    small_out.append(base);
}

fn region_of(base: const u8[:]) -> const u8[:] {
    let _, rest, _ = split_once(base, '-');
    var r = head(rest);
    if r.len == 4 && ascii::is_alpha(r[0]) && rest.len > 4 { r = head(rest[5..]); }
    if r.len == 2 || r.len == 3 { return r; }
    return "";
}

fn digits(tag: const u8[:]) -> const u8[:] {
    let nu = keyword(tag, "nu");
    if has(numberingSystem_values(), nu) { return nu; }
    let base = base_tag(tag);
    return lookup(digits_list(), base, lookup(digits_list(), head(base), "latn"));
}
fn currency_digits(code: const u8[:]) -> i64 {
    if code == "CLF" || code == "UYW" { return 4; }
    let n, _ = parse_int(lookup(currency_places(), code, "2"));
    return n;
}
fn values(key: const u8[:]) -> const u8[:] {
    if key == "calendar" { return calendar_values(); }
    if key == "currency" { return currency_values(); }
    if key == "collation" { return collation_values(); }
    if key == "numberingSystem" { return numberingSystem_values(); }
    if key == "timeZone" { return timeZone_values(); }
    return "";
}

fn locale_op(op: const u8[:], tag: const u8[:], a: const u8[:], out: u8[>..]&, wrapped: bool) -> bool {
    let base = base_tag(tag);
    let lang = head(base);
    if op == "canonical" { json::format_string(out, tag); }
    else if op == "supportedLocale" { json::format_bool(out, supported(base, all_locales()).len > 0); }
    else if op == "collatorLocale" { json::format_bool(out, supported(base, ucol_locales()).len > 0); }
    else if op == "numberLocale" { json::format_string(out, supported(base, unum_locales())); }
    else if op == "pluralLocale" { json::format_string(out, supported(base, plural_locales())); }
    else if op == "zoneNames" { array(out, zoneNames_values()); }
    else if op == "supportedValues" {
        let list = values(a);
        if list.len == 0 { return false; }
        array(out, list);
    } else if op == "currencyDigits" { format_int(out, currency_digits(a)); }
    else if op == "digits" { json::format_string(out, digits(tag)); }
    else if op == "getNumberingSystems" { array(out, digits(tag)); }
    else if op == "getTimeZones" {
        let r = region_of(base);
        if r.len == 0 { return false; }
        array(out, lookup(getTimeZones_list(), r));
    } else if op == "getCollations" {
        array(out, lookup(getCollations_list(), base, lookup(getCollations_list(), base[..min(7,base.len)], lookup(getCollations_list(), lang, "emoji eor"))));
    } else {
        var full: u8[>..] = [];
        var small: u8[>..] = [];
        expand(base, full, small);
        let suffix = tag[base.len..];
        var region: u8[>..] = [];
        region.append(region_of(full[..]));
        var override = keyword(tag, "rg");
        if override.len == 0 && region_of(base).len == 0 { override = keyword(tag, "sd"); }
        if override.len >= 3 { region.clear(); region.append(override[..2]); to_upper(region[..]); }
        let r = region[..];
        if op == "localeInfo" {
            out.push('{');
            prop(out, "baseName", base);
            var max_s: u8[>..] = []; max_s.append(full[..]); max_s.append(suffix);
            var min_s: u8[>..] = []; min_s.append(small[..]); min_s.append(suffix);
            prop(out, "max", max_s[..]);
            prop(out, "min", min_s[..]);
            out.push('}');
        } else if op == "getCalendars" { array(out, lookup(getCalendars_list(), r, "gregory")); }
        else if op == "calendar" {
            let ca = keyword(tag, "ca");
            if has(calendar_values(), ca) { json::format_string(out, ca); }
            else { json::format_string(out, head(lookup(getCalendars_list(), r, "gregory"), ' ')); }
        } else if op == "getHourCycles" { array(out, lookup(getHourCycles_list(), r, "h23")); }
        else if op == "getTextInfo" {
            let _, rest, _ = split_once(full[..], '-');
            let script = head(rest);
            out.push('{');
            if has("Arab Aran Hebr Adlm Syrc Thaa Nkoo Rohg Mand Samr", script) { prop(out, "direction", "rtl"); }
            else if script.len == 4 && !has("Zzzz Zyyy Zinh Brai", script) { prop(out, "direction", "ltr"); }
            out.push('}');
        } else if op == "getWeekInfo" {
            let info = lookup(getWeekInfo_list(), r, "{\"firstDay\":1,\"weekend\":[6,7]}");
            out.append(info[..info.len-1]);
            if wrapped {
                var days = 1;
                if has("AD AT AX BE BG CH CZ DE DK EE ES FI FJ FO FR GB GF GG GI GP GR HU IE IM IS IT JE LI LT LU MC MQ NL NO PL PT RE RU SE SJ SK VA", r) { days = 4; }
                format(out, ",\"minimalDays\":", days);
            }
            out.push('}');
        } else { return false; }
    }
    return true;
}

fn operate(req: json::Node?, wrapped: bool, out: u8[>..]&) -> bool {
    let op = field(req, "method", field(req, "op"));
    if op.len == 0 { return false; }
    if !wrapped && field(req,"locale").len == 0 { return false; }
    var tag_buf: u8[>..] = [];
    if !canonical(field(req, "locale", "en-US"), tag_buf) { return false; }
    let tag = tag_buf[..];
    let o = json::member(req, "options");
    var arg = json::member(req, "a");
    if wrapped { arg .= json::member(req, "value"); }
    let a, valid = json::as_string(arg);
    let end_key = if wrapped { "end" } else { "b" };
    let b, valid_end = json::as_string(json::member(req,end_key));
    let metadata = has("canonical supportedLocale collatorLocale numberLocale pluralLocale localeInfo digits calendar zoneNames supportedValues",op) || starts_with(op,"get");
    if !wrapped && !metadata {
        guard o else { return false; }
        match o.val { Obj => {}, _ => { return false; }, }
    }
    if !valid && has("compare displayName currencyDigits relative date dateRange number numberRange select pluralRange",op) { return false; }
    if !valid_end && has("compare relative dateRange numberRange pluralRange",op) { return false; }
    if has("number numbers numberRange select pluralRange pluralCategories",op) { return numbers(op,tag,o,arg,b,out); }
    if has("compare order weigh collatorOptions",op) { return collation(op,tag,o,arg,b,out); }
    if op == "list" { return list_format(tag,o,arg,out); }
    if op == "relative" { return relative(tag,o,a,b,out); }
    if op == "displayName" { return display_name(tag,o,a,out); }
    if op == "calFields" || op == "calResolve" { return temporal(o,out); }
    if op == "zoneSpan" { return zone_span(field(o,"timeZone"),a,out); }
    if has("date datePattern dateRange",op) { return dates(op,tag,o,a,b,out); }
    if op == "segment" || op == "segmentAt" {
        if !valid { return false; }
        let caret = op == "segmentAt";
        if caret && !json::member(req,end_key) { return false; }
        segment(a, field(o, "granularity"), caret, integer(req,end_key,-1), out);
    } else if op == "lower" || op == "upper" {
        if !valid { return false; }
        var result: u8[>..] = [];
        case_map(result, a, head(tag), op == "upper");
        json::format_string(out, result[..]);
    } else { return locale_op(op, tag, a, out, wrapped); }
    return true;
}

// Keep offsets into one owned byte buffer. Parts and the flattened string
// always use the same formatting path, including shared range fields.
struct Piece { key: i64, start: i64, end: i64, source: i64 }
root struct Parts { text: u8[>..] = [], spans: Piece[>..] = [] }

fn kind(p: const Parts&, i: i64) -> const u8[:] {
    return p.text[p.spans[i].key..p.spans[i].start];
}
fn value(p: const Parts&, i: i64) -> const u8[:] {
    return p.text[p.spans[i].start..p.spans[i].end];
}
fn part(p: Parts&, name: const u8[:], s: const u8[:], source: i64 = 0) {
    if s.len == 0 { return; }
    let i = p.spans.len - 1;
    if i >= 0 && name == "literal" && kind(p,i) == name && p.spans[i].source == source {
        p.text.append(s);
        p.spans[i].end = p.text.len;
        return;
    }
    let at = p.text.len;
    p.text.append(name);
    p.text.append(s);
    p.spans.push(Piece { at, at+name.len, p.text.len, source });
}
fn result(p: const Parts&, split_parts: bool, out: u8[>..]&, unit: const u8[:] = "") {
    if !split_parts {
        var s: u8[>..] = [];
        for i in p.spans.len { s.append(value(p,i)); }
        json::format_string(out, s[..]);
        return;
    }
    out.push('[');
    for i in p.spans.len {
        if i > 0 { out.push(','); }
        out.push('{');
        let name = kind(p,i);
        prop(out, "type", name);
        prop(out, "value", value(p,i));
        let src = p.spans[i].source;
        if src == 1 { prop(out, "source", "startRange"); }
        if src == 2 { prop(out, "source", "endRange"); }
        if src == 3 { prop(out, "source", "shared"); }
        if unit.len > 0 && name != "literal" { prop(out, "unit", unit); }
        out.push('}');
    }
    out.push(']');
}
fn same(a: const Parts&, i: i64, b: const Parts&, j: i64) -> bool {
    return kind(a,i) == kind(b,j) && value(a,i) == value(b,j);
}
fn interval(a: const Parts&, b: const Parts&, split_parts: bool, out: u8[>..]&) {
    var p = Parts {};
    let n = a.spans.len;
    let m = b.spans.len;
    var left = 0;
    var right = 0;
    var sep: const u8[:] = "–";
    if a.text[..] == b.text[..] {
        part(p, "approximatelySign", "~", 3);
        left = n;
    } else {
        if n > 0 && m > 0 && has("unit percentSign",kind(a,n-1)) && same(a,n-1,b,m-1) {
            right = 1;
            if min(n,m) > 1 && kind(a,n-2) == "literal" && same(a,n-2,b,m-2) { right = 2; }
        }
        for i in n-right {
            if has("currency percentSign minusSign plusSign",kind(a,i)) { sep = " – "; }
        }
        if m > 0 && has("minusSign plusSign",kind(b,0)) { sep = " – "; }
    }
    for i in 0..left { part(p,kind(a,i),value(a,i),3); }
    if left < n {
        for i in left..n-right { part(p,kind(a,i),value(a,i),1); }
        part(p, "literal", sep, 3);
        for i in left..m-right { part(p,kind(b,i),value(b,i),2); }
        for i in m-right..m { part(p,kind(b,i),value(b,i),3); }
    }
    result(p,split_parts,out);
}

fn nth(s: const u8[:], index: i64, delim: u8 = ',') -> const u8[:] {
    var rest = s;
    for i in index {
        let _, tail, ok = split_once(rest, delim);
        if !ok { return ""; }
        rest = tail;
    }
    return head(rest, delim);
}
fn digit_base(tag: const u8[:]) -> i64 {
    let n, _ = parse_int(lookup(digit_zero(), digits(tag), "48"));
    return n;
}
fn numeric_part(p: Parts&, name: const u8[:], s: const u8[:], zero: i64) {
    if zero == 48 { part(p,name,s); return; }
    var buf: u8[>..] = [];
    for c in s {
        if !ascii::is_digit(c) { buf.push(c); }
        else if zero == 0x3007 {
            let at = (c as i64 - 48)*3;
            buf.append("〇一二三四五六七八九"[at..at+3]);
        } else { push_utf8(buf, zero + c - 48); }
    }
    part(p,name,buf[..]);
}

// March-based 400-year cycles keep leap days at the end of each cycle.
fn floordiv(n: i64, d: i64) -> i64 {
    if n < 0 { return (n-d+1)/d; }
    return n/d;
}
fn civil(days: i64) -> i64, i64, i64 {
    let z = days + 719468;
    let era = floordiv(z,146097);
    let d = z - era*146097;
    let y = (d - d/1460 + d/36524 - d/146096)/365;
    let ordinal = d - (365*y + y/4 - y/100);
    let m = (5*ordinal+2)/153;
    let day = ordinal - (153*m+2)/5 + 1;
    if m < 10 { return era*400+y, m+3, day; }
    return era*400+y+1, m-9, day;
}
fn month_length(y: i64, m: i64) -> i64 {
    if m == 2 {
        if y%4 == 0 && (y%100 != 0 || y%400 == 0) { return 29; }
        return 28;
    }
    if m == 4 || m == 6 || m == 9 || m == 11 { return 30; }
    return 31;
}
fn temporal(o: json::Node?, out: u8[>..]&) -> bool {
    let cal = field(o,"calendar","iso8601");
    if cal != "iso8601" && cal != "gregory" { return false; }
    let y = integer(o,"year");
    var m = integer(o,"month",1);
    let code = field(o,"monthCode");
    if code.len > 1 {
        let month, ok = parse_int(code[1..min(code.len,3)]);
        if !ok { return false; }
        m = month;
    }
    m = clamp(m,1,12);
    let limit = month_length(y,m);
    let d = clamp(integer(o,"day"),1,limit);
    format(out,"{\"isoYear\":",y,",\"isoMonth\":",m,",\"isoDay\":",d,",\"year\":",y);
    if cal == "gregory" {
        var year = y;
        if y <= 0 { year = 1-y; }
        format(out,",\"eraYear\":",year);
    }
    format(out,",\"month\":",m,",\"monthCode\":\"M");
    format_int(out,m,10,2,'0');
    format(out,"\",\"day\":",d,",\"monthsInYear\":12,\"daysInMonth\":",limit,"}");
    return true;
}

fn zone_rows(tz: const u8[:]) -> const u8[:] {
    let id = lookup("|Canada/East-Saskatchewan=America/Regina|US/Pacific-New=America/Los_Angeles|",tz,tz);
    let a,b,found = split_once(lookup(zone_index(),id),',');
    if !found { return ""; }
    let start,_ = parse_int(a);
    let len,_ = parse_int(b);
    return zone_history()[start..start+len];
}

fn zone(tz: const u8[:], ms: i64) -> i64, const u8[:] {
    if tz == "" || tz == "UTC" || tz == "Etc/UTC" || tz == "GMT" { return 0,"UTC"; }
    var s = tz;
    if starts_with(s,"GMT") { s = s[3..]; }
    if s.len == 6 && (s[0] == '+' || s[0] == '-') && s[3] == ':' {
        let hours, ok = parse_int(s[1..3]);
        let mins, valid = parse_int(s[4..]);
        if !ok || !valid || hours > 23 || mins > 59 { return 0,""; }
        var secs = (hours*60+mins)*60;
        if s[0] == '-' { secs = -secs; }
        return secs,"GMT";
    }
    let rows = zone_rows(tz);
    if rows.len == 0 { return 0,""; }
    // Transition keys are UTC seconds biased by 2^35. The future POSIX
    // rules are expanded through 2100. Use the boundary offset outside.
    let stamp = clamp(floordiv(ms,1000),-34359738368,4133980799);
    let idx = record(rows,stamp+34359738368,6,8);
    if idx == 0 { return 0,""; }
    let seconds, name, _ = split_once(nth(zone_offsets(),idx-1,'|'),',');
    let off,_ = parse_int(seconds);
    return off,name;
}

// The milliseconds around a time in which zone() gives the same answer,
// and the offset, so that a page can work out local times itself.
fn zone_span(tz: const u8[:], input: const u8[:], out: u8[>..]&) -> bool {
    let ms, ok = parse_int(input);
    let off, name = zone(tz,ms);
    if !ok || name.len == 0 { return false; }
    var from = -9000000000000000;
    var to = 9000000000000000;
    let rows = zone_rows(tz);
    for i in rows.len/8 {
        let at = unpack(rows,i*8,6)-34359738368;
        if at > 4133980799 { break; }
        if at*1000 > ms { to = at*1000; break; }
        if at > -34359738368 { from = at*1000; }
    }
    format(out,"[",from,",",to,",",off*1000,"]");
    return true;
}

fn zone_label(ms: i64, tz: const u8[:], abbr: const u8[:], offset: i64, c: u8, width: i64, buf: u8[>..]&) {
    buf.clear();
    if c == 'z' && abbr == "UTC" {
        if width == 4 { buf.append("Coordinated Universal Time"); return; }
        buf.append("UTC");
        return;
    }
    if (c == 'z' || c == 'v') && ms >= 0 && starts_with(tz,"America/") && has("EST EDT CST CDT MST MDT PST PDT",abbr) {
        let region = lookup("|E=Eastern|C=Central|M=Mountain|P=Pacific|",abbr[..1]);
        if width == 4 {
            buf.append(region);
            if c == 'v' { buf.append(" Time"); return; }
            if abbr[1] == 'D' { buf.append(" Daylight Time"); return; }
            buf.append(" Standard Time");
            return;
        }
        if c == 'v' { buf.append(abbr[..1]); buf.push('T'); return; }
        buf.append(abbr);
        return;
    }
    if width == 4 && c == 'z' {
        let name = lookup("|CET=Central European Standard Time|CEST=Central European Summer Time|JST=Japan Standard Time|BST=British Summer Time|GMT=Greenwich Mean Time|IST=India Standard Time|AEST=Australian Eastern Standard Time|AEDT=Australian Eastern Daylight Time|",abbr);
        if name.len > 0 { buf.append(name); return; }
    }
    buf.append("GMT");
    if offset == 0 { return; }
    if offset < 0 { buf.push('-'); } else { buf.push('+'); }
    let mins = abs(offset)/60;
    var padding = 1;
    if width == 4 { padding = 2; }
    format_int(buf,mins/60,10,padding,'0');
    if mins%60 != 0 || padding == 2 { buf.push(':'); format_int(buf,mins%60,10,2,'0'); }
}

fn date_locale(tag: const u8[:]) -> const u8[:] {
    let base = base_tag(tag);
    if has("en-GB en-CA en-IN pt-PT zh-TW",base) { return base; }
    if has("en-AU en-NZ en-IE en-ZA",base) { return "en-GB"; }
    return head(base);
}

fn repeat_char(s: u8[>..]&, c: u8, n: i64) { for i in n { s.push(c); } }

fn fields(pattern: const u8[:], s: u8[>..]&) {
    s.clear();
    var count: i64[128] = [0;128];
    var quoted = false;
    for c in pattern {
        if c == '\'' { quoted = !quoted; }
        else if !quoted && ascii::is_alpha(c) { count[c] += 1; }
    }
    for c in "GyYuUrQqMLwWEecdDFgabBhHKkjmsSAzZOvVXx" { repeat_char(s,c,count[c]); }
}

fn date_pattern(tag: const u8[:], o: json::Node?, pat: u8[>..]&) {
    pat.clear();
    let loc = date_locale(tag);
    let ds = field(o,"dateStyle");
    let ts = field(o,"timeStyle");
    if ds.len+ts.len > 0 {
        var id: u8[3] = [0; 3];
        var idn = 0;
        if ds.len > 0 { id[idn] = ds[0]; idn += 1; }
        id[idn] = '.'; idn += 1;
        if ts.len > 0 { id[idn] = ts[0]; idn += 1; }
        let ids = id[..idn];
        pat.append(lookup2(styles(), loc, ids, lookup2(styles(), "en", ids)));
        return;
    }
    let sk = field(o,"skeleton");
    if sk.len > 255 { return; }
    var ordered: u8[>..] = [];
    fields(sk, ordered);
    let s = ordered[..];
    var skey: u8[>..] = [];
    skey.push(':'); skey.append(s);
    let special = localized(more_patterns(),loc,skey[..]);
    if special.len > 0 && keyword(tag,"ca") != "iso8601" { pat.append(special); return; }
    var cut = 0;
    while cut < s.len && contains("GyYuUrQqMLwWEecdDFg",s[cut]) { cut += 1; }
    let date = s[..cut];
    if date.len > 0 {
        var kbuf: u8[>..] = [];
        kbuf.push(':'); kbuf.append(date);
        let match_loc = lookup2(patterns(), loc, kbuf[..]);
        let en = lookup2(patterns(), "en", kbuf[..]);
        let iso = lookup(iso_patterns(),date);
        if iso.len > 0 && keyword(tag,"ca") == "iso8601" { pat.append(iso); }
        else if match_loc.len > 0 { pat.append(match_loc); }
        else if en.len > 0 { pat.append(en); }
        else {
            var names: u8[>..] = [];
            for c in date { if c == 'E' { names.push(c); } }
            if names.len > 0 { repeat_char(pat,'E',max(3,names.len)); pat.append(", "); }
            let long = find(date,"MMM") >= 0;
            var order: const u8[:] = "dMy";
            if loc == "en" || loc == "en-CA" { order = "Mdy"; }
            if has("ja zh sv",loc) { order = "yMd"; }
            var prev: u8 = 0;
            for c in order {
                if !contains(date,c) { continue; }
                if prev > 0 {
                    if !long { pat.push('/'); }
                    else if c == 'y' && prev == 'd' { pat.append(", "); }
                    else { pat.push(' '); }
                }
                for d in date { if c == d { pat.push(c); } }
                prev = c;
            }
            if contains(date,'G') {
                if pat.len > 0 { pat.push(' '); }
                for c in date { if c == 'G' { pat.push(c); } }
            }
        }
    }
    if cut == s.len { return; }
    if pat.len > 0 {
        var style: const u8[:] = "yMd";
        if find(date,"MMMM") >= 0 { style = "yMMMMd"; }
        else if find(date,"MMM") >= 0 { style = "yMMMd"; }
        pat.append(lookup2(date_glue(), loc, style, ", "));
    }
    var tkbuf: u8[>..] = [];
    tkbuf.push(':'); tkbuf.append(s[cut..]);
    let time_pattern = lookup2(patterns(), loc, tkbuf[..], lookup2(patterns(), "en", tkbuf[..]));
    if time_pattern.len > 0 { pat.append(time_pattern); return; }
    var hour: u8 = 0;
    var width = 0;
    var period = 0;
    for c in s[cut..] {
        if contains("hHKkj",c) { hour = c; width += 1; }
        if c == 'B' { period += 1; }
    }
    if hour == 'j' {
        hour = 'H';
        if has("en en-CA en-IN ar hi",loc) { hour = 'h'; }
    }
    if hour == 'H' || hour == 'k' { width = 2; }
    repeat_char(pat,hour,width);
    var separator: u8 = ':';
    if loc == "fi" || loc == "da" { separator = '.'; }
    if contains(s,'m') {
        if width > 0 { pat.push(separator); }
        pat.push('m');
        if width > 0 || contains(s,'s') { pat.push('m'); }
    }
    if contains(s,'s') {
        if contains(s,'m') || width > 0 { pat.push(separator); pat.push('s'); }
        pat.push('s');
    }
    if contains(s,'S') {
        if contains(s,'s') {
            if has("fr de sv es it",loc) { pat.push(','); } else { pat.push('.'); }
        }
        for c in s { if c == 'S' { pat.push('S'); } }
    }
    if period > 0 || hour == 'h' || hour == 'K' {
        if width > 0 { pat.append(" "); }
        if period > 0 { repeat_char(pat,'B',period); } else { pat.push('a'); }
    }
    var zone_started = false;
    for c in s {
        if contains("zOv",c) {
            if !zone_started && pat.len > 0 { pat.push(' '); }
            zone_started = true;
            pat.push(c);
        }
    }
}

fn calendar_name(loc: const u8[:], c: u8, width: i64, index: i64) -> const u8[:] {
    var key: u8[>..] = [];
    repeat_char(key,c,width);
    let list = lookup2(date_names(), loc, key[..], lookup2(date_names(), head(loc), key[..]));
    if list.len > 0 { return nth(list,index); }
    if c == 'L' {
        for i in key.len { key[i] = 'M'; }
        let months = lookup2(date_names(), loc, key[..], lookup2(date_names(), head(loc), key[..]));
        if months.len > 0 { return nth(months,index); }
    }
    return nth(lookup2(date_names(), "en", key[..]), index);
}

fn render_date(tag: const u8[:], tz: const u8[:], pattern: const u8[:], input: const u8[:], p: Parts&) -> bool {
    let ms, ok = parse_int(head(input,'.'));
    if !ok || ms < -8640000000000000 || ms > 8640000000000000 { return false; }
    let off, abbr = zone(tz,ms);
    if abbr.len == 0 { return false; }
    let time = ms + off*1000;
    let days = floordiv(time,86400000);
    let y,m,d = civil(days);
    let tod = time-days*86400000;
    let hour = tod/3600000;
    let loc = date_locale(tag);
    let zero = digit_base(tag);
    var i = 0;
    var quote = false;
    while i < pattern.len {
        let c = pattern[i];
        let start = i;
        i += 1;
        if c == '\'' {
            if i < pattern.len && pattern[i] == c { part(p,"literal","'"); i += 1; }
            else { quote = !quote; }
            continue;
        }
        if quote || !ascii::is_alpha(c) {
            while i < pattern.len && pattern[i] != '\'' && (quote || !ascii::is_alpha(pattern[i])) { i += 1; }
            part(p,"literal",pattern[start..i]);
            continue;
        }
        while i < pattern.len && pattern[i] == c { i += 1; }
        let w = i-start;
        var name: const u8[:] = "";
        var n = 0;
        var width = w;
        if c == 'y' || c == 'Y' || c == 'u' {
            name = "year"; n = y;
            if y <= 0 && c != 'u' { n = 1-y; }
            if keyword(tag,"ca") == "buddhist" || (head(tag) == "th" && keyword(tag,"ca").len == 0) { n += 543; }
            if w == 2 { n %= 100; }
        } else if c == 'M' || c == 'L' {
            if w >= 3 { part(p,"month",calendar_name(loc,c,min(w,5),m-1)); continue; }
            name = "month"; n = m;
        } else if c == 'd' { name = "day"; n = d; }
        else if contains("Eec",c) {
            let day = (days%7+11)%7;
            let names = lookup2(week_names(), loc, pattern[start..i]);
            if names.len > 0 { part(p,"weekday",nth(names,day)); }
            else { part(p,"weekday",calendar_name(loc,'E',clamp(w,3,5),day)); }
            continue;
        } else if c == 'G' {
            var era = 1;
            if y <= 0 { era = 0; }
            var ew = min(w,5);
            if w < 4 { ew = 1; }
            part(p,"era",calendar_name(loc,'G',ew,era));
            continue;
        } else if contains("hHkK",c) {
            name = "hour"; n = hour;
            if c == 'h' || c == 'K' { n %= 12; }
            if n == 0 && c == 'h' { n = 12; }
            if n == 0 && c == 'k' { n = 24; }
        } else if c == 'm' { name = "minute"; n = tod/60000%60; }
        else if c == 's' { name = "second"; n = tod/1000%60; }
        else if c == 'S' {
            name = "fractionalSecond"; n = tod%1000;
            width = min(w,3);
            for j in width..3 { n /= 10; }
        } else if c == 'a' || c == 'b' {
            part(p,"dayPeriod",calendar_name(loc,'a',1,hour/12)); continue;
        } else if c == 'B' {
            var period: const u8[:] = "at night";
            if hour >= 6 && hour < 12 { period = "in the morning"; }
            if hour >= 12 && hour < 18 { period = "in the afternoon"; }
            if tod == 43200000 { period = "noon"; }
            if hour >= 18 && hour < 21 { period = "in the evening"; }
            part(p,"dayPeriod",period); continue;
        } else if contains("zOvVZXx",c) {
            var zone_name: u8[>..] = [];
            zone_label(ms,tz,abbr,off,c,w,zone_name);
            part(p,"timeZoneName",zone_name[..]); continue;
        } else { return false; }
        var buf: u8[>..] = [];
        format_int(buf,n,10,width,'0');
        numeric_part(p,name,buf[..],zero);
    }
    return !quote && pattern.len > 0;
}

// The next letters of a pattern that stand for a field, from `i` on: which
// letter (0 at the end) and how many.
fn next_field(pattern: const u8[:], i: i64&) -> u8, i64 {
    var quote = false;
    while i < pattern.len {
        let c = pattern[i];
        let start = i;
        i += 1;
        if c == '\'' { quote = !quote; }
        if quote || !ascii::is_alpha(c) { continue; }
        while i < pattern.len && pattern[i] == c { i += 1; }
        return c, i-start;
    }
    return 0 as! u8, 0;
}

// One letter for all those of the same field.
fn field_kind(c: u8) -> u8 {
    if contains("Yu",c) { return 'y'; }
    if c == 'L' { return 'M'; }
    if contains("ec",c) { return 'E'; }
    if contains("HkK",c) { return 'h'; }
    if contains("bB",c) { return 'a'; }
    if contains("OvVXx",c) { return 'z'; }
    return c;
}
// How small the field is, from years (0) to fractions of a second.
fn field_level(c: u8) -> i64 {
    var kind = field_kind(c);
    if kind == 'E' { kind = 'd'; }
    if kind == 'a' { kind = 'h'; }
    return position("yMdhmsS",kind);
}

// The largest field that differs between two dates, or 0.
fn first_difference(tz: const u8[:], a: const u8[:], b: const u8[:]) -> u8 {
    let from,_ = parse_int(head(a,'.'));
    let to,_ = parse_int(head(b,'.'));
    let from_offset,_ = zone(tz,from);
    let to_offset,_ = zone(tz,to);
    let x = from+from_offset*1000;
    let y = to+to_offset*1000;
    let from_year,from_month,from_day = civil(floordiv(x,86400000));
    let to_year,to_month,to_day = civil(floordiv(y,86400000));
    if from_year != to_year { return 'y'; }
    if from_month != to_month { return 'M'; }
    if from_day != to_day { return 'd'; }
    if floordiv(x,43200000) != floordiv(y,43200000) { return 'a'; }
    if floordiv(x,3600000) != floordiv(y,3600000) { return 'h'; }
    if floordiv(x,60000) != floordiv(y,60000) { return 'm'; }
    if floordiv(x,1000) != floordiv(y,1000) { return 's'; }
    if x != y { return 'S'; }
    return 0 as! u8;
}

// Does a pattern have a field of that level?
fn shows(pattern: const u8[:], level: i64) -> bool {
    var i = 0;
    while true {
        let c,_ = next_field(pattern,i);
        if c == 0 { return false; }
        if field_level(c) == level { return true; }
    }
}

// Where the time in a pattern starts, or the zone if that comes first.
fn first_clock(pattern: const u8[:]) -> i64 {
    var i = 0;
    while true {
        let c,w = next_field(pattern,i);
        if c == 0 { return pattern.len; }
        if field_level(c) >= 3 || field_kind(c) == 'z' { return i-w; }
    }
}

// What a pattern shows, as the rows of range_patterns() are named.
fn range_key(pattern: const u8[:], key: u8[>..]&) {
    var letters: u8[128] = [0; 128];
    var widths: i64[128] = [0; 128];
    var i = 0;
    while true {
        let c,w = next_field(pattern,i);
        if c == 0 { break; }
        letters[field_kind(c)] = c;
        widths[field_kind(c)] = w;
    }
    for c in "GyMEdhmsSz" {
        if letters[c] == 0 { continue; }
        if c == 'M' && widths[c] == 4 { key.append("MMMM"); }
        else if c == 'M' && widths[c] >= 3 { key.append("MMM"); }
        else if c == 'E' && widths[c] == 4 { key.append("EEEE"); }
        else if c == 'h' && contains("Hk",letters[c]) { key.push('H'); }
        else { key.push(c); }
    }
}

// Adds one side of a range (`source` 1 or 2), or what both share (3).
fn range_side(tag: const u8[:], tz: const u8[:], pattern: const u8[:], input: const u8[:], source: i64, p: Parts&) -> bool {
    if pattern.len == 0 { return true; }
    var side = Parts {};
    if !render_date(tag,tz,pattern,input,side) { return false; }
    for i in side.spans.len {
        // Text around the fields is of neither side.
        var of = source;
        if (i == 0 || i == side.spans.len-1) && kind(side,i) == "literal" { of = 3; }
        part(p,kind(side,i),value(side,i),of);
    }
    return true;
}

// Adds one whole date after the other.
fn range_whole(tag: const u8[:], tz: const u8[:], loc: const u8[:], pattern: const u8[:], a: const u8[:], b: const u8[:], p: Parts&) -> bool {
    if !range_side(tag,tz,pattern,a,1,p) { return false; }
    part(p,"literal",lookup2(range_patterns(),loc,":-"," – "),3);
    return range_side(tag,tz,pattern,b,2,p);
}

// How the language writes a range for dates that first differ in `diff`. The
// pattern for one date tells the fields, and what a row leaves open about them.
fn range_row(loc: const u8[:], single: const u8[:], diff: u8, out: u8[>..]&) {
    var key: u8[>..] = [];
    key.push(':');
    range_key(single,key);
    key.push('.');
    key.push(if diff == 'S' { 's' } else { diff });
    let row = lookup2(range_patterns(),loc,key[..]);
    var i = 0;
    var done = 0;
    while true {
        let c,w = next_field(row,i);
        if c == 0 { break; }
        out.append(row[done..i-w]);
        done = i;
        var letter = c;
        var width = w;
        var j = 0;
        while true {
            let d,n = next_field(single,j);
            if d == 0 { break; }
            if field_kind(d) != field_kind(c) { continue; }
            if contains("GyazS",c) || n == 5 { width = n; }
            if contains("azhH",c) { letter = d; }
            break;
        }
        repeat_char(out,letter,width);
    }
    out.append(row[done..]);
}

// The pattern for each of two whole dates, or the one for a single date.
fn range_one(loc: const u8[:], single: const u8[:], diff: u8, out: u8[>..]&) {
    var row: u8[>..] = [];
    range_row(loc,single,diff,row);
    let before,first,_ = split_once(row[..],'{');
    let fields,_,sides = split_once(first,'}');
    out.append(before);
    out.append(fields);
    if sides { out.append(row[rfind(row[..],"}")+1..]); }
    if row.len == 0 { out.append(single); }
}

fn date_range(tag: const u8[:], tz: const u8[:], pattern: const u8[:], a: const u8[:], b: const u8[:], p: Parts&) -> bool {
    var loc = date_locale(tag);
    if lookup2(range_patterns(),loc,":-").len == 0 { loc = "en"; }
    let diff = first_difference(tz,a,b);
    let level = field_level(diff);
    var smallest = -1;
    var date_end = 0;
    let clock = first_clock(pattern);
    var i = 0;
    while true {
        let c,_ = next_field(pattern,i);
        if c == 0 { break; }
        smallest = max(smallest,field_level(c));
        if i <= clock { date_end = i; }
    }
    if level < 0 || level > smallest { return range_side(tag,tz,pattern,a,3,p); }
    var rest = pattern;
    var row: u8[>..] = [];
    if clock < pattern.len && date_end > 0 {
        let between = pattern[date_end..clock];
        var glue = 0;
        while glue < between.len && between[between.len-1-glue] == ' ' { glue += 1; }
        for style in split("yMd yMMMMd yMMMd",' ') {
            let known = lookup2(date_glue(),loc,style);
            if known.len > glue && ends_with(between,known) { glue = known.len; }
        }
        // The date comes with the month or the year that differs.
        var day: u8[>..] = [];
        if level < 3 && !shows(pattern,level) { range_one(loc,pattern[..clock-glue],diff,day); }
        else { range_one(loc,pattern[..clock-glue],'t',day); }
        if level < 3 {
            var time: u8[>..] = [];
            range_one(loc,pattern[clock..],'d',time);
            day.append(pattern[clock-glue..clock]);
            day.append(time[first_clock(time[..])..]);
            return range_whole(tag,tz,loc,day[..],a,b,p);
        }
        if !range_side(tag,tz,day[..],a,3,p) { return false; }
        part(p,"literal",lookup2(range_patterns(),loc,":,",", "),3);
        rest = pattern[clock..];
    }
    if clock < pattern.len && level < 3 {
        // Times of different days come with their dates, whichever part of those differs.
        range_row(loc,rest,'d',row);
    } else if !(keyword(tag,"ca") == "iso8601" && starts_with(rest,"y")) {
        // That calendar has an order of its own, which the rows don't know.
        range_row(loc,rest,diff,row);
    }
    if row.len == 0 { return range_whole(tag,tz,loc,rest,a,b,p); }
    let before,first,_ = split_once(row[..],'{');
    let from,middle,_ = split_once(first,'}');
    let between,last,_ = split_once(middle,'{');
    let to,after,_ = split_once(last,'}');
    return range_side(tag,tz,before,a,3,p) && range_side(tag,tz,from,a,1,p) && range_side(tag,tz,between,a,3,p) &&
        range_side(tag,tz,to,b,2,p) && range_side(tag,tz,after,a,3,p);
}

fn dates(op: const u8[:], tag: const u8[:], o: json::Node?, a: const u8[:], b: const u8[:], out: u8[>..]&) -> bool {
    var pattern: u8[>..] = [];
    pattern.append(field(o,"pattern"));
    if pattern.len == 0 { date_pattern(tag,o,pattern); }
    if pattern.len == 0 || pattern.len > 512 { return false; }
    if op == "datePattern" {
        var sk: u8[>..] = [];
        fields(pattern[..], sk);
        out.push('{');
        prop(out,"pattern",pattern[..]);
        prop(out,"skeleton",sk[..]);
        out.push('}');
        return sk.len > 0;
    }
    let tz = field(o,"timeZone","UTC");
    let parts = field(o,"parts") == "true";
    var p = Parts {};
    if op == "dateRange" {
        if !date_range(tag,tz,pattern[..],a,b,p) { return false; }
    } else if !render_date(tag,tz,pattern[..],a,p) { return false; }
    result(p,parts,out);
    return true;
}

// Parse the precision stems produced by numberSkeleton in native-intl.
// Keep the input decimal, including the sign of zero and all BigInt digits.
struct Precision {
    places: i64 = 3, minimum: i64 = 0, whole: i64 = 1,
    sig: i64 = 0, min_sig: i64 = 0, priority: i64 = 0,
    increment: i64 = 1, strip: bool = false,
}
fn stem(sk: const u8[:], prefix: const u8[:], fallback: const u8[:] = "") -> const u8[:] {
    var i = 0;
    while i < sk.len {
        while i < sk.len && sk[i] == ' ' { i += 1; }
        let start = i;
        while i < sk.len && sk[i] != ' ' { i += 1; }
        if i > start && starts_with(sk[start..i], prefix) {
            return sk[start + prefix.len..i];
        }
    }
    return fallback;
}
fn precision(o: json::Node?, sk: const u8[:], currency: const u8[:], percent: bool, compact: bool) -> Precision {
    var p = Precision {};
    if percent { p.places = 0; }
    if currency.len > 0 { p.minimum = currency_digits(currency); p.places = p.minimum; }
    if compact { p.places = 0; p.minimum = 0; p.sig = 2; p.min_sig = 1; p.priority = 1; }
    p.whole = clamp(integer(o,"minimumIntegerDigits",1),1,21);
    p.places = clamp(integer(o,"maximumFractionDigits",max(p.places,integer(o,"minimumFractionDigits"))),0,100);
    p.minimum = clamp(integer(o,"minimumFractionDigits",p.minimum),0,p.places);
    if json::member(o,"maximumSignificantDigits") || json::member(o,"minimumSignificantDigits") {
        p.sig = clamp(integer(o,"maximumSignificantDigits",21),1,21);
        p.min_sig = clamp(integer(o,"minimumSignificantDigits",1),1,p.sig);
    }
    p.strip = field(o,"trailingZeroDisplay") == "stripIfInteger";
    p.increment = clamp(integer(o,"roundingIncrement",1),1,5000);
    for token in words(sk) {
        if starts_with(token,"integer-width/+") { p.whole = min(21,token.len-15); }
        if ends_with(token,"/w") { p.strip = true; }
        if starts_with(token,"precision-increment/") {
            let inc = head(token[20..],'/');
            let whole,frac,_ = split_once(inc,'.');
            var ibuf: u8[>..] = [];
            ibuf.append(whole); ibuf.append(frac);
            let n,_ = parse_int(ibuf[..]);
            p.increment = clamp(n,1,5000);
            p.minimum = frac.len; p.places = frac.len;
            continue;
        }
        if token[0] != '.' && token[0] != '@' && !starts_with(token,"precision-integer") { continue; }
        p.sig = 0; p.min_sig = 0; p.minimum = 0; p.places = 0; p.priority = 0;
        var significant = false;
        for c in token {
            if c == '@' { significant = true; p.min_sig += 1; p.sig += 1; }
            if c == '0' { p.minimum += 1; p.places += 1; }
            if c == '#' {
                if significant { p.sig += 1; } else { p.places += 1; }
            }
            if significant && c == 'r' { p.priority = 1; }
            if significant && c == 's' { p.priority = -1; }
        }
    }
    return p;
}

struct Decimal {
    negative: bool = false, zero: bool = false, exponent: i64 = 0,
    dot: i64 = 1, digits: u8[>..] = [],
}

fn round_up(mode: const u8[:], negative: bool, cmp: i64, odd: bool) -> bool {
    if mode == "ceiling" || mode == "ceil" { return !negative; }
    if mode == "floor" { return negative; }
    if mode == "up" || mode == "expand" { return true; }
    if mode == "down" || mode == "trunc" { return false; }
    if cmp != 0 { return cmp > 0; }
    if mode == "half-even" || mode == "halfEven" { return odd; }
    if mode == "half-floor" || mode == "halfFloor" { return negative; }
    if mode == "half-ceiling" || mode == "halfCeil" { return !negative; }
    return mode != "half-down" && mode != "halfTrunc";
}

fn decimal(input: const u8[:], p: Precision, mode: const u8[:], notation: const u8[:], percent: bool, x: Decimal&, scales: const u8[:] = "") -> bool {
    var s = input;
    if s.len > 0 && (s[0] == '-' || s[0] == '+') {
        x.negative = s[0] == '-'; s = s[1..];
    }
    var raw: u8[>..] = [];
    var dot = -1;
    var exp = 0;
    for i in s.len {
        let c = s[i];
        if ascii::is_digit(c) { raw.push(c); }
        else if c == '.' && dot < 0 { dot = raw.len; }
        else if c == 'e' || c == 'E' {
            let e,ok = parse_int(s[i+1..]);
            if !ok || e < -10000 || e > 10000 { return false; }
            exp = e; break;
        } else { return false; }
    }
    if raw.len == 0 { return false; }
    if dot < 0 { dot = raw.len; }
    dot += exp;
    if percent { dot += 2; }
    var start = 0;
    while start < raw.len && raw[start] == '0' { start += 1; }
    dot -= start;
    if start == raw.len { dot = 1; }
    if notation == "scientific" { x.exponent = dot-1; }
    if notation == "engineering" { x.exponent = floordiv(dot-1,3)*3; }
    if notation == "compact" && scales.len > 0 { x.exponent = (scales[clamp(dot-1,0,scales.len-1)] as i64)-65; }
    dot -= x.exponent;
    var places = p.places;
    var minimum = p.minimum;
    var sig = false;
    if p.sig > 0 {
        let candidate = p.sig-dot;
        sig = p.priority == 0 || (p.priority > 0 && candidate > places) || (p.priority < 0 && candidate < places);
        if sig { places = candidate; minimum = max(0,p.min_sig-dot); }
    }
    // Work in multiples of the rounding increment at the chosen scale.
    // The remainder and first discarded digit decide ties without floats.
    let cut = dot + places;
    var rem = 0;
    for i in 0..max(0,cut) {
        var digit: u8 = '0';
        if start+i < raw.len { digit = raw[start+i]; }
        x.digits.push(digit);
        rem = (rem*10 + digit - 48)%(2*p.increment);
    }
    let odd = rem >= p.increment;
    rem %= p.increment;
    var next = 0;
    if cut >= 0 && start+cut < raw.len { next = raw[start+cut] as i64 - 48; }
    var sticky = false;
    for j in max(start,start+cut+1)..raw.len {
        if raw[j] != '0' { sticky = true; break; }
    }
    var cmp = rem*10+next-p.increment*5;
    if cmp == 0 && sticky { cmp = 1; }
    var add = -rem;
    if (rem != 0 || next != 0 || sticky) && round_up(mode,x.negative,cmp,odd) { add += p.increment; }
    var i = x.digits.len;
    while i > 0 && add != 0 {
        i -= 1;
        let v = (x.digits[i] as i64) - 48 + add;
        add = floordiv(v,10);
        x.digits[i] = (48+v-10*add) as u8;
    }
    while add > 0 { insert_at(x.digits,0,(48+add%10) as u8); add /= 10; }
    if x.digits.len == 0 { x.digits.push('0'); }
    x.dot = x.digits.len - places;
    x.zero = true;
    for c in x.digits { if c != '0' { x.zero = false; break; } }
    if x.zero { x.dot = 1; x.digits.clear(); x.digits.push('0'); }
    if (notation == "scientific" && x.dot > 1) || (notation == "engineering" && x.dot > 3) {
        x.exponent += x.dot-1; x.dot = 1;
    }
    if notation == "compact" && scales.len > 0 {
        let exponent = (scales[clamp(x.exponent+x.dot-1,0,scales.len-1)] as i64)-65;
        x.dot += x.exponent-exponent;
        x.exponent = exponent;
    }
    if sig { minimum = max(0,p.min_sig-x.dot); }
    while x.digits.len > x.dot && x.digits[x.digits.len-1] == '0' { x.digits.pop(); }
    if p.strip && x.digits.len <= x.dot { minimum = 0; }
    repeat_char(x.digits,'0',max(0,x.dot+minimum-x.digits.len));
    if x.dot < 1 {
        let n = 1-x.dot;
        let len = x.digits.len;
        repeat_char(x.digits,'0',n);
        x.digits[n..].move_from(x.digits[..len]);
        for j in n { x.digits[j] = '0'; }
        x.dot = 1;
    }
    return true;
}

fn plural(tag: const u8[:], ordinal: bool, x: const Decimal&) -> const u8[:] {
    let l = head(tag);
    let whole = x.digits[..x.dot];
    let v = x.digits.len-x.dot;
    let tail,_ = parse_int(whole[max(0,whole.len-7)..]);
    var n = tail;
    if whole.len > 7 { n += 10000000; }
    let a = n%10;
    let b = n%100;
    var integral = true;
    for c in x.digits[x.dot..] { if c != '0' { integral = false; } }
    if ordinal {
        if l == "en" && integral {
            if a == 1 && b != 11 { return "one"; }
            if a == 2 && b != 12 { return "two"; }
            if a == 3 && b != 13 { return "few"; }
        }
        if l == "fr" && integral && n == 1 { return "one"; }
        if l == "sv" && integral && (a == 1 || a == 2) && b != 11 && b != 12 { return "one"; }
        return "other";
    }
    if lookup(pluralCategories_list(),l,"other") == "other" { return "other"; }
    if l == "ar" {
        if !integral { return "other"; }
        if n == 0 { return "zero"; }
        if n == 1 { return "one"; }
        if n == 2 { return "two"; }
        if b >= 3 && b <= 10 { return "few"; }
        if b >= 11 { return "many"; }
        return "other";
    }
    if has("ru uk be pl",l) {
        if v != 0 { return "other"; }
        if n == 1 || (l != "pl" && a == 1 && b != 11) { return "one"; }
        if a >= 2 && a <= 4 && (b < 12 || b > 14) { return "few"; }
        return "many";
    }
    if has("cs sk",l) {
        if v != 0 { return "many"; }
        if n >= 2 && n <= 4 { return "few"; }
    }
    if has("fr es it pt ca",l) && ((v == 0 && n > 0 && n%1000000 == 0) || x.exponent >= 6) { return "many"; }
    if l == "fr" || (l == "pt" && base_tag(tag) != "pt-PT") {
        if n <= 1 { return "one"; }
    } else if has("hi fa bn",l) {
        if n == 0 || (n == 1 && integral) { return "one"; }
    } else if l == "he" && n == 2 && v == 0 { return "two"; }
    else if n == 1 && (v == 0 || (integral && !has("en de nl sv fi it he",l))) { return "one"; }
    return "other";
}

fn localized(data: const u8[:], locale: const u8[:], key: const u8[:], fallback: const u8[:] = "") -> const u8[:] {
    let v = lookup2(data, locale, key);
    if v.len > 0 { return v; }
    if head(locale) != locale {
        let lang = lookup2(data, head(locale), key);
        if lang.len > 0 { return lang; }
    }
    return lookup2(data, "en", key, fallback);
}
fn affix(p: Parts&, kind: const u8[:], s: const u8[:]) {
    var start = 0;
    var end = s.len;
    while start < end {
        if s[start] == ' ' { start += 1; }
        else if starts_with(s[start..]," ") { start += 2; }
        else if starts_with(s[start..],"‏") || starts_with(s[start..],"‎") { start += 3; }
        else { break; }
    }
    while end > start {
        if ends_with(s[..end]," ") { end -= 1; }
        else if ends_with(s[..end]," ") { end -= 2; }
        else if ends_with(s[..end],"‏") || ends_with(s[..end],"‎") { end -= 3; }
        else { break; }
    }
    part(p,"literal",s[..start]);
    part(p,kind,s[start..end]);
    part(p,"literal",s[end..]);
}
fn number_body(x: const Decimal&, p: Parts&, tag: const u8[:], minimum: i64, grouping: const u8[:], zero: i64) {
    let loc = base_tag(tag);
    let chars = localized(separators(),loc,"","-,,.");
    var codes: i64[>..] = [];
    each_utf8(chars) { c => codes.push(c); }
    var group: u8[>..] = [];
    var point: u8[>..] = [];
    if zero == 0x660 || zero == 0x6f0 { group.append("٬"); point.append("٫"); }
    else if codes.len >= 4 { push_utf8(group,codes[1]); push_utf8(point,codes[3]); }
    else { group.push(','); point.push('.'); }
    var min_group = 4;
    if grouping == "min2" || (grouping != "always" && has("es es-ES pl pl-PL pt-PT",loc)) { min_group = 5; }
    let india = ends_with(loc,"-IN") || has("hi bn ta te mr",head(loc));
    var padded: u8[>..] = [];
    repeat_char(padded,'0',max(0,minimum-x.dot));
    padded.append(x.digits[..x.dot]);
    var at = 0;
    for i in padded.len {
        let left = padded.len-i;
        if i == 0 || grouping == "false" || padded.len < min_group || left < 3 { continue; }
        if (india && (left-3)%2 == 0) || (!india && left%3 == 0) {
            numeric_part(p,"integer",padded[at..i],zero);
            part(p,"group",group[..]);
            at = i;
        }
    }
    numeric_part(p,"integer",padded[at..],zero);
    if x.dot < x.digits.len {
        part(p,"decimal",point[..]);
        numeric_part(p,"fraction",x.digits[x.dot..],zero);
    }
}
fn number(tag: const u8[:], o: json::Node?, input: const u8[:], p: Parts&, select_only: bool) -> bool {
    let loc = base_tag(tag);
    let sk = field(o,"skeleton");
    if sk.len > 1024 { return false; }
    let currency = stem(sk,"currency/",field(o,"currency"));
    let unit = stem(sk,"unit/",field(o,"unit"));
    let percent = has(sk,"percent") || field(o,"style") == "percent";
    var notation = field(o,"notation","standard");
    if has(sk,"scientific") { notation = "scientific"; }
    if has(sk,"engineering") { notation = "engineering"; }
    if stem(sk,"compact-").len > 0 { notation = "compact"; }
    let compact = notation == "compact";
    var compact_width: const u8[:] = "s";
    if has(sk,"compact-long") || field(o,"compactDisplay") == "long" { compact_width = "l"; }
    let scales = localized(compact_scales(),loc,compact_width);
    let plan = precision(o,sk,currency,percent,compact);
    var default_mode: const u8[:] = "half-even";
    if sk.len == 0 { default_mode = "half-up"; }
    let mode = stem(sk,"rounding-mode-",field(o,"roundingMode",default_mode));
    var x = Decimal {};
    let special = has("NaN Infinity -Infinity",input);
    if special { x.negative = input == "-Infinity"; }
    else if !decimal(input,plan,mode,notation,percent,x,scales) { return false; }
    if select_only {
        if special { part(p,"category","other"); }
        else { part(p,"category",plural(tag,field(o,"type") == "ordinal",x)); }
        return true;
    }
    var grouping: const u8[:] = field(o,"useGrouping","auto");
    if has(sk,"group-off") { grouping = "false"; }
    else if has(sk,"group-on-aligned") { grouping = "always"; }
    else if has(sk,"group-min2") || compact { grouping = "min2"; }
    let sign = stem(sk,"sign-",field(o,"signDisplay"));
    let except_zero = ends_with(sign,"except-zero") || sign == "exceptZero";
    let hidden = sign == "never" || ((except_zero || ends_with(sign,"negative")) && (x.zero || input == "NaN"));
    let accounting = !hidden && x.negative && (starts_with(sign,"accounting") || field(o,"currencySign") == "accounting");
    let zero = digit_base(tag);
    let arabic = zero == 0x660 || zero == 0x6f0;
    if accounting { part(p,"literal","("); }
    else if !hidden && (x.negative || ends_with(sign,"always") || except_zero) {
        if zero == 0x660 { part(p,"literal","؜"); }
        if x.negative {
            if has("sv fi fa",head(tag)) { part(p,"minusSign","−"); }
            else { part(p,"minusSign","-"); }
        } else { part(p,"plusSign","+"); }
    }
    var cat = 2;
    if !special && plural(tag,false,x) == "one" { cat = 1; }
    var style: const u8[:] = "unit";
    var pattern: u8[>..] = [];
    pattern.push('#');
    var kbuf: u8[>..] = [];
    var fbuf: u8[>..] = [];
    let width = stem(sk,"unit-width-");
    if currency.len > 0 {
        style = "currency";
        var id: const u8[:] = "s";
        let disp = field(o,"currencyDisplay");
        if width == "full-name" || disp == "name" { id = "f"; }
        else if width == "iso-code" || disp == "code" { id = "i"; }
        else if width == "narrow" || disp == "narrowSymbol" { id = "n"; }
        if id != "f" { cat = 2; }
        format(kbuf,currency,id,cat);
        fbuf.append(currency); fbuf.append(" #");
        pattern.clear();
        pattern.append(localized(money_formats(),loc,kbuf[..],fbuf[..]));
        if arabic && head(loc) == "en" && id != "f" {
            let symbol = head(pattern[..],'#');
            let sym,_,_ = split_once(symbol," ");
            fbuf.clear(); fbuf.append("# "); fbuf.append(sym);
            pattern.clear(); pattern.append(fbuf[..]);
        }
    } else if unit.len > 0 {
        var id: const u8[:] = "s";
        if width == "full-name" || field(o,"unitDisplay") == "long" { id = "f"; }
        if width == "narrow" || field(o,"unitDisplay") == "narrow" { id = "n"; }
        format(kbuf,":",unit,":",id,cat);
        fbuf.append("# "); fbuf.append(unit);
        pattern.clear();
        pattern.append(localized(unit_formats(),loc,kbuf[..],fbuf[..]));
        if unit == "percent" && id != "f" { style = "percentSign"; }
    } else if percent {
        style = "percentSign";
        pattern.clear();
        if arabic { pattern.append("#٪"); }
        else { pattern.append(localized(percent_formats(),loc,"","#%")); }
    }
    let prefix,suffix,_ = split_once(pattern[..],'#');
    affix(p,style,prefix);
    if input == "NaN" { part(p,"integer","NaN"); }
    else if special { part(p,"integer","∞"); }
    else {
        number_body(x,p,tag,plan.whole,grouping,zero);
        if notation == "scientific" || notation == "engineering" {
            part(p,"exponentSeparator",localized(scientific_symbols(),loc,"","E"));
            if x.exponent < 0 { part(p,"exponentMinusSign","-"); }
            kbuf.clear(); format(kbuf,abs(x.exponent));
            numeric_part(p,"exponentInteger",kbuf[..],zero);
        }
        if compact && x.exponent > 0 {
            kbuf.clear(); format(kbuf,compact_width,x.exponent,"_",cat);
            let fmt = localized(compact_forms(),loc,kbuf[..]);
            let _,tail,_ = split_once(fmt,'#');
            affix(p,"compact",tail);
        }
    }
    affix(p,style,suffix);
    if arabic && percent { part(p,"literal","؜"); }
    if accounting { part(p,"literal",")"); }
    return true;
}
fn string_list(node: json::Node?, limit: i64) -> const u8[:][>..], bool {
    var items: const u8[:][>..] = [];
    guard node else { return items,false; }
    match node.val {
        Arr a => { if a.count > limit { return items,false; } },
        _ => { return items,false; },
    }
    var child = node.first;
    while child {
        let s,ok = json::as_string(child);
        if !ok { return items,false; }
        items.push(s);
        child .= child.next;
    }
    return items,true;
}

fn numbers(op: const u8[:], tag: const u8[:], o: json::Node?, arg: json::Node?, b: const u8[:], out: u8[>..]&) -> bool {
    let parts = field(o,"parts") == "true";
    if op == "pluralCategories" {
        var table = pluralCategories_list();
        if field(o,"type") == "ordinal" { table = ordinal_list(); }
        array(out,lookup(table,head(tag),"other"));
        return true;
    }
    if op == "numbers" {
        let list,ok = string_list(arg,2048);
        if !ok { return false; }
        out.push('[');
        for i in list.len {
            if i > 0 { out.push(','); }
            var p = Parts {};
            if list[i].len > 32 || !number(tag,o,list[i],p,false) { return false; }
            result(p,parts,out);
        }
        out.push(']');
        return true;
    }
    let a,ok = json::as_string(arg);
    let selecting = op == "select" || op == "pluralRange";
    var left = Parts {};
    if !ok || !number(tag,o,a,left,selecting) { return false; }
    if op == "select" { json::format_string(out,value(left,0)); }
    else if op == "number" { result(left,parts,out); }
    else {
        var right = Parts {};
        if !number(tag,o,b,right,selecting) { return false; }
        if selecting {
            let l = head(tag);
            if has("ru uk pl cs sk",l) { json::format_string(out,value(right,0)); }
            else if has("fr pt",l) && value(left,0) == "one" && value(right,0) == "one" { json::format_string(out,"one"); }
            else { json::format_string(out,"other"); }
        } else { interval(left,right,parts,out); }
    }
    return true;
}

// Compare primary weights first, then accents, then case. Sorting uses
// the original index to break ties and never changes the input strings.
struct Weight { primary: i64, accent: i64, variant: i64, digit: i64 }
struct Span { start: i64, end: i64 }

var ascii_default_weights: i64[128] = [0; 128];
var ascii_default_ready: bool = false;

// Only the sorted prefix of either table can contain ASCII overrides.
fn patch_ascii(table: const u8[:], keys: i64[:]) {
    for i in table.len / 9 {
        let c = unpack(table,i*9,3);
        if c >= 128 { break; }
        let key = unpack(table,i*9+3,6);
        if key != 0 { keys[c] = key; }
    }
}

struct Collator {
    ascii_table: i64[128],
    ignore: bool, upper: bool, case_only: bool,
    phonebook: bool, expand_ss: bool, expand_ligatures: bool,
}

fn weights(s: const u8[:], tailored: const u8[:], col: const Collator&,
           chars: i64[>..]&, decomposed: i64[>..]&, out: Weight[>..]&) {
    fn emit(c: i64, extra: i64 = 0) {
        var key = 0;
        if c < 128 { key = col.ascii_table[c]; }
        else {
            key = record(tailored,c,3,9,true);
            if key == 0 { key = record(default_weights(),c,3,9,true); }
        }
        var digit = -1;
        if c >= '0' && c <= '9' { digit = c - 48; }
        if key == 0 {
            if col.ignore && ((c >= 0x3000 && c <= 0x303f) || (c >= 0xff01 && c <= 0xff0f)) { return; }
            let is_han = (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x4e00 && c <= 0x9fff) ||
                (c >= 0xf900 && c <= 0xfaff) || (c >= 0x20000 && c <= 0x3ffff);
            let base_w = if is_han { 0x200000 + c } else { 100000 + c };
            out.push(Weight { base_w,extra,0,digit });
            return;
        }
        key -= 1;
        if (col.ignore && (key & 1) != 0) || key >> 18 == 0 { return; }
        var tertiary = (key >> 2) & 255;
        if col.upper && (key & 2) == 0 { tertiary += 256; }
        if col.case_only {
            tertiary = 0;
            if ((key & 2) != 0) != col.upper { tertiary = 1; }
        }
        out.push(Weight { key >> 18, ((key >> 10) & 255) + extra, tertiary, digit });
    }

    let ascii = all(s) { it < 128 };
    if ascii {
        for byte in s { emit(byte); }
        return;
    }

    normalize_into(s,chars,decomposed);
    for c in chars {
        if col.phonebook {
            if c == 0xe4 { emit('a',1); emit('e'); continue; }
            if c == 0xc4 { emit('A',1); emit('e'); continue; }
            if c == 0xf6 { emit('o',1); emit('e'); continue; }
            if c == 0xd6 { emit('O',1); emit('e'); continue; }
            if c == 0xfc { emit('u',1); emit('e'); continue; }
            if c == 0xdc { emit('U',1); emit('e'); continue; }
        }
        if col.expand_ss {
            if c == 0xdf { emit('s'); emit('s'); continue; }
            if c == 0x1e9e { emit('S'); emit('S'); continue; }
        }
        if col.expand_ligatures {
            if c == 0x153 { emit('o'); emit('e'); continue; }
            if c == 0x152 { emit('O'); emit('E'); continue; }
            if c == 0xe6 { emit('a'); emit('e'); continue; }
            if c == 0xc6 { emit('A'); emit('E'); continue; }
        }
        emit(c);
    }
}

fn collate(a: const Weight[:], b: const Weight[:], numeric: bool, accents: bool, cases: bool) -> i64 {
    var i = 0;
    var j = 0;
    var secondary = 0;
    var tertiary = 0;
    while i < a.len && j < b.len {
        if numeric && a[i].digit >= 0 && b[j].digit >= 0 {
            while i < a.len && a[i].digit == 0 { i += 1; }
            while j < b.len && b[j].digit == 0 { j += 1; }
            let start = i;
            let other = j;
            while i < a.len && a[i].digit >= 0 { i += 1; }
            while j < b.len && b[j].digit >= 0 { j += 1; }
            let diff = (i-start)-(j-other);
            if diff != 0 { return clamp(diff,-1,1); }
            for k in 0..i-start {
                let d = a[start+k].digit-b[other+k].digit;
                if d != 0 { return clamp(d,-1,1); }
            }
            continue;
        }
        let diff = a[i].primary-b[j].primary;
        if diff != 0 { return clamp(diff,-1,1); }
        if secondary == 0 && accents { secondary = a[i].accent-b[j].accent; }
        if tertiary == 0 && cases { tertiary = a[i].variant-b[j].variant; }
        i += 1; j += 1;
    }
    if i < a.len { return 1; }
    if j < b.len { return -1; }
    if secondary != 0 { return clamp(secondary,-1,1); }
    return clamp(tertiary,-1,1);
}

fn pick_collation(usage: const u8[:], lang: const u8[:], available: const u8[:], co: const u8[:], want: const u8[:]) -> const u8[:] {
    if usage != "search" {
        if has(available, want) { return want; }
        if has(available, co) { return co; }
        if lang == "zh" { return head(available, ' '); }
    }
    return "default";
}

fn collation(op: const u8[:], tag: const u8[:], o: json::Node?, arg: json::Node?, b: const u8[:], out: u8[>..]&) -> bool {
    let base = supported(base_tag(tag),ucol_locales());
    let lang = head(base);
    let kn = keyword(tag,"kn");
    let kf = keyword(tag,"kf");
    let co = keyword(tag,"co");
    let usage = field(o,"usage");
    let sensitivity = field(o,"sensitivity");
    let num = field(o,"numeric",kn);
    let numeric = num == "true";
    let accents = sensitivity != "base" && sensitivity != "case";
    let cases = sensitivity != "base" && sensitivity != "accent";
    let ignore = field(o,"ignorePunctuation") == "true" || (lang == "th" && !json::member(o,"ignorePunctuation"));
    var first = field(o,"caseFirst",kf);
    if !has("upper lower false",first) {
        first = "false";
        if lang == "da" { first = "upper"; }
    }
    let available = lookup(getCollations_list(),base,lookup(getCollations_list(),lang,"emoji eor"));
    let want = field(o,"collation");
    let name = pick_collation(usage, lang, available, co, want);
    if op == "collatorOptions" {
        var locale: u8[>..] = [];
        if base.len == 0 { locale.append("en-US"); } else { locale.append(base); }
        var ext: u8[>..] = [];
        if (name == co || (co.len == 0 && name == want)) && has(available,name) { format(ext,"-co-",name); }
        if first == kf { format(ext,"-kf-",kf); }
        if num == kn && has("true false",kn) {
            ext.append("-kn");
            if !numeric { ext.append("-false"); }
        }
        if ext.len > 0 { locale.append("-u"); locale.append(ext[..]); }
        out.push('{');
        prop(out,"locale",locale[..]);
        prop(out,"usage",usage);
        prop(out,"sensitivity",sensitivity);
        out.append(",\"ignorePunctuation\":"); json::format_bool(out,ignore);
        prop(out,"collation",name);
        out.append(",\"numeric\":"); json::format_bool(out,numeric);
        prop(out,"caseFirst",first); out.push('}');
        return true;
    }
    var key = lang;
    if lang == "de" && name != "phonebk" { key = ""; }
    let table = lookup(locale_weights(),key);
    if !ascii_default_ready {
        patch_ascii(default_weights(),ascii_default_weights[..]);
        ascii_default_ready = true;
    }
    var col = Collator {
        ascii_table: ascii_default_weights,
        ignore: ignore, upper: first == "upper", case_only: sensitivity == "case",
        phonebook: key == "de", expand_ss: !accents,
        expand_ligatures: !accents && !has("sv da fi is",key),
    };
    patch_ascii(table,col.ascii_table[..]);
    var chars: i64[>..] = [];
    var decomposed: i64[>..] = [];
    var data: Weight[>..] = [];
    if op == "compare" {
        let a,ok = json::as_string(arg);
        if !ok { return false; }
        weights(a,table,col,chars,decomposed,data);
        let cut = data.len;
        weights(b,table,col,chars,decomposed,data);
        format_int(out,collate(data[..cut],data[cut..],numeric,accents,cases));
        return true;
    }
    let strings,ok = string_list(arg,8192);
    if !ok || strings.len == 0 { return false; }
    if op == "weigh" {
        for i in strings.len {
            if i == 0 { out.push('['); } else { out.append("],"); }
            out.push('[');
            data.clear();
            weights(strings[i],table,col,chars,decomposed,data);
            for j in data.len {
                if j > 0 { out.push(','); }
                let w = data[j];
                format(out,w.primary,",",w.accent,",",w.variant,",",w.digit);
            }
        }
        out.append("]]");
        return true;
    }
    var spans: Span[>..] = [];
    var order: i64[>..] = [];
    for i in strings.len {
        let start = data.len;
        weights(strings[i],table,col,chars,decomposed,data);
        spans.push(Span { start,data.len });
        order.push(i);
    }
    sort(order[..]) { i,j =>
        let x = spans[i];
        let y = spans[j];
        let cmp = collate(data[x.start..x.end],data[y.start..y.end],numeric,accents,cases);
        cmp < 0 || (cmp == 0 && i < j)
    }
    out.push('[');
    for i in order.len {
        if i > 0 { out.push(','); }
        format_int(out,order[i]);
    }
    out.push(']');
    return true;
}

fn list_format(tag: const u8[:], o: json::Node?, arg: json::Node?, out: u8[>..]&) -> bool {
    let items,ok = string_list(arg,2147483647);
    if !ok { return false; }
    let style = field(o,"style","long");
    let typ = field(o,"type","conjunction");
    if style.len == 0 || typ.len == 0 { return false; }
    var key: u8[2] = [typ[0], style[0]];
    let glue = localized(lists(),base_tag(tag),key[..]);
    var p = Parts {};
    for i in items.len {
        if i > 0 {
            var j = 1;
            if items.len == 2 { j = 0; }
            else if i == items.len-1 { j = 2; }
            part(p,"literal",nth(glue,j,'~'));
        }
        part(p,"element",items[i]);
    }
    result(p,true,out);
    return true;
}

fn relative(tag: const u8[:], o: json::Node?, input: const u8[:], unit: const u8[:], out: u8[>..]&) -> bool {
    if !has("year quarter month week day hour minute second",unit) { return false; }
    let style = field(o,"style","long");
    if style.len == 0 { return false; }
    let parts = field(o,"parts") == "true";
    var key: u8[>..] = [];
    key.push(style[0]); key.append(unit);
    let loc = base_tag(tag);
    var x = Decimal {};
    if !decimal(input,Precision {},"half-even","standard",false,x) { return false; }
    var p = Parts {};
    var kbuf: u8[>..] = [];
    if field(o,"numeric") == "auto" && x.dot == x.digits.len && x.dot == 1 && x.digits[0] <= '2' {
        var v = (x.digits[0] as i64)-48;
        if x.negative { v = -v; }
        format(kbuf,key[..],v);
        let phrase = localized(auto_time(),loc,kbuf[..]);
        if phrase.len > 0 {
            part(p,"literal",phrase);
            result(p,parts,out,unit);
            return true;
        }
    }
    var idx = 2;
    if plural(tag,false,x) == "one" { idx = 1; }
    if x.negative { idx = -idx; }
    var sign: const u8[:] = "+";
    if x.negative { sign = "-"; }
    kbuf.clear();
    format(kbuf,head(loc),key[..],sign,plural(tag,false,x));
    var fkey: u8[>..] = [];
    format(fkey,key[..],idx);
    let fmt = lookup(relative_categories(),kbuf[..],localized(relatives(),loc,fkey[..]));
    let prefix,suffix,has_num = split_once(fmt,'#');
    part(p,"literal",prefix);
    if has_num { number_body(x,p,tag,1,"auto",digit_base(tag)); }
    part(p,"literal",suffix);
    result(p,parts,out,unit);
    return fmt.len > 0;
}

fn display_name(tag: const u8[:], o: json::Node?, code: const u8[:], out: u8[>..]&) -> bool {
    let typ = field(o,"type");
    let style = field(o,"style","long");
    let loc = head(tag);
    if typ == "dateTimeField" && !has("era year quarter month weekOfYear weekday day dayPeriod hour minute second timeZoneName",code) { return false; }
    var key: u8[>..] = [];
    key.append(typ); key.append(code);
    var label: u8[>..] = [];
    label.append(localized(display_names(),loc,key[..]));
    if style.len > 0 && style != "long" {
        key.push(style[0]);
        let short = localized(display_names(),loc,key[..]);
        if short.len > 0 { label.clear(); label.append(short); }
    }
    if typ == "language" && contains(code,'-') && (label.len == 0 || field(o,"languageDisplay") != "dialect") {
        key.clear(); key.append("language"); key.append(head(code));
        let lang = localized(display_names(),loc,key[..]);
        key.clear(); key.append("region"); key.append(region_of(code));
        let region = localized(display_names(),loc,key[..]);
        let tail = nth(code,1,'-');
        key.clear(); key.append("script"); key.append(tail);
        let script = localized(display_names(),loc,key[..]);
        if lang.len > 0 && region.len+script.len > 0 {
            label.clear();
            format(label,lang," (",script);
            if region.len > 0 && script.len > 0 { label.append(", "); }
            label.append(region); label.push(')');
        }
    }
    json::format_string(out,label[..]);
    return true;
}

// Word lists are sorted in blocks of 32. A row reuses the first n
// characters of its predecessor, then stores the remaining code points.
// Chinese/Japanese rows carry a frequency cost (common entries up to 120).
fn dictionary_row(data: const u8[:], at: i64, base: i64, word: i64[:]) -> i64, i64, i64 {
    let n = unpack(data,at,1);
    let len = unpack(data,at+1,1);
    var bits = 8;
    if base == 0 { bits = 16; }
    var pos = at+2;
    var buffer = 0;
    var used = 0;
    for i in n..n+len {
        while used < bits {
            buffer = (buffer << 6) | unpack(data,pos,1);
            pos += 1;
            used += 6;
        }
        used -= bits;
        word[i] = base + ((buffer >> used) & ((1 << bits)-1));
        buffer &= (1 << used)-1;
    }
    var cost = 1;
    if base == 0 { cost = unpack(data,pos,2); pos += 2; }
    return pos,n+len,cost;
}

fn word_compare(a: const i64[:], b: const i64[:]) -> i64 {
    for i in min(a.len,b.len) {
        if a[i] != b[i] { return a[i]-b[i]; }
    }
    return a.len-b.len;
}

fn dictionary_match(data: const u8[:], blocks: const u8[:], base: i64, text: const i64[:], costs: const i64[:]) -> i64, i64 {
    var word: i64[64] = [0;64];
    var best = costs[1]+255;
    var take = 1;
    var hi = blocks.len/4;
    var limit = min(63,text.len);
    // Find the last block starting at or before the input. Earlier blocks
    // can match only a shared prefix of this block's first entry.
    while hi > 0 && limit > 0 {
        var lo = 0;
        while lo < hi {
            let mid = (lo+hi)/2;
            let _,n,_ = dictionary_row(data,unpack(blocks,mid*4,4),base,word[..]);
            if word_compare(word[..n],text[..limit]) <= 0 { lo = mid+1; }
            else { hi = mid; }
        }
        if lo == 0 { break; }
        hi = lo-1;
        var pos = unpack(blocks,hi*4,4);
        var common = 0;
        for i in 32 {
            if pos == data.len { break; }
            let end,n,cost = dictionary_row(data,pos,base,word[..]);
            pos = end;
            if i == 0 {
                while common < min(n,limit) && word[common] == text[common] { common += 1; }
                if common == n { common -= 1; }
            }
            let cmp = word_compare(word[..n],text[..min(limit,n)]);
            if cmp > 0 { break; }
            if cmp == 0 && cost+costs[n] <= best { best = cost+costs[n]; take = n; }
        }
        limit = common;
    }
    return take,best;
}

fn script_base(c: i64) -> i64 {
    if c >= 0xe00 && c < 0xe80 { return 0xe00; }
    if c >= 0xe80 && c < 0xf00 { return 0xe80; }
    if c >= 0x1000 && c < 0x10a0 { return 0x1000; }
    if c >= 0x1780 && c < 0x1800 { return 0x1780; }
    if (c >= 0x3041 && c <= 0x309f) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) { return 0; }
    return -1;
}

fn mark_words(s: const u8[:], v: Cluster[:], lines: bool) {
    var needed = false;
    for item in v {
        let base = script_base(item.cp);
        if base > 0 || (!lines && base == 0) { needed = true; break; }
    }
    if !needed { return; }
    var text: i64[>..] = [];
    each_utf8(s) { c =>
        text.push(c);
        if c > 65535 { text.push(-1); }
    }
    var costs: i64[>..] = [];
    var steps: i64[>..] = [];
    var i = 0;
    while i < v.len {
        let base = script_base(v[i].cp);
        if base < 0 || (base == 0 && lines) { i += 1; continue; }
        var data = cj_words();
        var blocks = cj_blocks();
        if base == 0xe00 { data = thai_words(); blocks = thai_blocks(); }
        if base == 0xe80 { data = lao_words(); blocks = lao_blocks(); }
        if base == 0x1000 { data = burmese_words(); blocks = burmese_blocks(); }
        if base == 0x1780 { data = khmer_words(); blocks = khmer_blocks(); }
        let start = v[i].pos;
        var end = start+1;
        while end < text.len && script_base(text[end]) == base { end += 1; }
        costs.resize(end-start+1,0);
        steps.resize(end-start,0);
        costs[end-start] = 0;
        var pos = end;
        while pos > start {
            pos -= 1;
            let take,best = dictionary_match(data,blocks,base,text[pos..end],costs[pos-start..]);
            steps[pos-start] = take;
            costs[pos-start] = best;
        }
        while i < v.len && v[i].pos < end {
            let next = v[i].pos+steps[v[i].pos-start];
            let first = i;
            i += 1;
            while i < v.len && v[i].pos < next { i += 1; }
            v[first].boundary = i;
        }
    }
}

// The native bridge sends method/a/b and consumes the raw JSON primitive.
// Also accept op/value/end for callers using a value envelope.
fn dispatch(req_json: const u8[:], out: u8[>..]&) -> bool {
    out.clear();
    var doc: json::Node[>..] = [];
    var decoded: u8[>..] = [];
    let root, ok = ks_json_parse(req_json, doc, decoded);
    if !ok || !root { return false; }
    let wrapped = field(root, "method").len == 0;
    if wrapped { out.append("{\"value\":"); }
    if !operate(root, wrapped, out) { out.clear(); return false; }
    if wrapped { out.push('}'); }
    else {
        // json-c's plain encoding also escapes slashes in strings.
        var slashes = 0;
        for c in out { if c == '/' { slashes += 1; } }
        if slashes > 0 {
            var i = out.len;
            repeat_char(out,0,slashes);
            while slashes > 0 {
                i -= 1;
                let c = out[i];
                out[i+slashes] = c;
                if c == '/' { slashes -= 1; out[i+slashes] = 92; }
            }
        }
    }
    return true;
}

// Locale and Unicode data (ICU 78, Unicode 16, UTS #46, IANA tzdata).
// These literals need neither global slice storage nor runtime data files.

// Word break dictionaries. ICU 78, UTF-16 code points for CJK and
// byte offsets within each Southeast Asian script. See dictionary_match.

// Data notices from ICU 78.3
// UNICODE LICENSE V3
//
// COPYRIGHT AND PERMISSION NOTICE
//
// Copyright © 2016-2025 Unicode, Inc.
//
// NOTICE TO USER: Carefully read the following legal agreement. BY
// DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
// SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
// TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
// DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of data files and any associated documentation (the "Data Files") or
// software and any associated documentation (the "Software") to deal in the
// Data Files or Software without restriction, including without limitation
// the rights to use, copy, modify, merge, publish, distribute, and/or sell
// copies of the Data Files or Software, and to permit persons to whom the
// Data Files or Software are furnished to do so, provided that either (a)
// this copyright and permission notice appear with all copies of the Data
// Files or Software, or (b) this copyright and permission notice appear in
// associated Documentation.
//
// THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
// KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
// THIRD PARTY RIGHTS.
//
// IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
// BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
// OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
// WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
// ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
// FILES OR SOFTWARE.
//
// Except as contained in this notice, the name of a copyright holder shall
// not be used in advertising or otherwise to promote the sale, use or other
// dealings in these Data Files or Software without prior written
// authorization of the copyright holder.
//
// SPDX-License-Identifier: Unicode-3.0
//
// Chinese/Japanese Word Break Dictionary Data (cjdict.txt)
//
//  #     The Google Chrome software developed by Google is licensed under
//  # the BSD license. Other software included in this distribution is
//  # provided under other licenses, as set forth below.
//  #
//  #  The BSD License
//  #  http://opensource.org/licenses/bsd-license.php
//  #  Copyright (C) 2006-2008, Google Inc.
//  #
//  #  All rights reserved.
//  #
//  #  Redistribution and use in source and binary forms, with or without
//  # modification, are permitted provided that the following conditions are met:
//  #
//  #  Redistributions of source code must retain the above copyright notice,
//  # this list of conditions and the following disclaimer.
//  #  Redistributions in binary form must reproduce the above
//  # copyright notice, this list of conditions and the following
//  # disclaimer in the documentation and/or other materials provided with
//  # the distribution.
//  #  Neither the name of  Google Inc. nor the names of its
//  # contributors may be used to endorse or promote products derived from
//  # this software without specific prior written permission.
//  #
//  #
//  #  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND
//  # CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
//  # INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
//  # MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
//  # DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
//  # LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
//  # CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
//  # SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR
//  # BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
//  # LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
//  # NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
//  # SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
//  #
//  #
//  #  The word list in cjdict.txt are generated by combining three word lists
//  # listed below with further processing for compound word breaking. The
//  # frequency is generated with an iterative training against Google web
//  # corpora.
//  #
//  #  * Libtabe (Chinese)
//  #    - https://sourceforge.net/project/?group_id=1519
//  #    - Its license terms and conditions are shown below.
//  #
//  #  * IPADIC (Japanese)
//  #    - http://chasen.aist-nara.ac.jp/chasen/distribution.html
//  #    - Its license terms and conditions are shown below.
//  #
//  #  ---------COPYING.libtabe ---- BEGIN--------------------
//  #
//  #  /*
//  #   * Copyright (c) 1999 TaBE Project.
//  #   * Copyright (c) 1999 Pai-Hsiang Hsiao.
//  #   * All rights reserved.
//  #   *
//  #   * Redistribution and use in source and binary forms, with or without
//  #   * modification, are permitted provided that the following conditions
//  #   * are met:
//  #   *
//  #   * . Redistributions of source code must retain the above copyright
//  #   *   notice, this list of conditions and the following disclaimer.
//  #   * . Redistributions in binary form must reproduce the above copyright
//  #   *   notice, this list of conditions and the following disclaimer in
//  #   *   the documentation and/or other materials provided with the
//  #   *   distribution.
//  #   * . Neither the name of the TaBE Project nor the names of its
//  #   *   contributors may be used to endorse or promote products derived
//  #   *   from this software without specific prior written permission.
//  #   *
//  #   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
//  #   * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
//  #   * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
//  #   * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
//  #   * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
//  #   * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
//  #   * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
//  #   * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
//  #   * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
//  #   * STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
//  #   * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
//  #   * OF THE POSSIBILITY OF SUCH DAMAGE.
//  #   */
//  #
//  #  /*
//  #   * Copyright (c) 1999 Computer Systems and Communication Lab,
//  #   *                    Institute of Information Science, Academia
//  #       *                    Sinica. All rights reserved.
//  #   *
//  #   * Redistribution and use in source and binary forms, with or without
//  #   * modification, are permitted provided that the following conditions
//  #   * are met:
//  #   *
//  #   * . Redistributions of source code must retain the above copyright
//  #   *   notice, this list of conditions and the following disclaimer.
//  #   * . Redistributions in binary form must reproduce the above copyright
//  #   *   notice, this list of conditions and the following disclaimer in
//  #   *   the documentation and/or other materials provided with the
//  #   *   distribution.
//  #   * . Neither the name of the Computer Systems and Communication Lab
//  #   *   nor the names of its contributors may be used to endorse or
//  #   *   promote products derived from this software without specific
//  #   *   prior written permission.
//  #   *
//  #   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
//  #   * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
//  #   * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
//  #   * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
//  #   * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
//  #   * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
//  #   * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
//  #   * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
//  #   * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
//  #   * STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
//  #   * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
//  #   * OF THE POSSIBILITY OF SUCH DAMAGE.
//  #   */
//  #
//  #  Copyright 1996 Chih-Hao Tsai @ Beckman Institute,
//  #      University of Illinois
//  #  c-tsai4@uiuc.edu  http://casper.beckman.uiuc.edu/~c-tsai4
//  #
//  #  ---------------COPYING.libtabe-----END--------------------------------
//  #
//  #
//  #  ---------------COPYING.ipadic-----BEGIN-------------------------------
//  #
//  #  Copyright 2000, 2001, 2002, 2003 Nara Institute of Science
//  #  and Technology.  All Rights Reserved.
//  #
//  #  Use, reproduction, and distribution of this software is permitted.
//  #  Any copy of this software, whether in its original form or modified,
//  #  must include both the above copyright notice and the following
//  #  paragraphs.
//  #
//  #  Nara Institute of Science and Technology (NAIST),
//  #  the copyright holders, disclaims all warranties with regard to this
//  #  software, including all implied warranties of merchantability and
//  #  fitness, in no event shall NAIST be liable for
//  #  any special, indirect or consequential damages or any damages
//  #  whatsoever resulting from loss of use, data or profits, whether in an
//  #  action of contract, negligence or other tortuous action, arising out
//  #  of or in connection with the use or performance of this software.
//  #
//  #  A large portion of the dictionary entries
//  #  originate from ICOT Free Software.  The following conditions for ICOT
//  #  Free Software applies to the current dictionary as well.
//  #
//  #  Each User may also freely distribute the Program, whether in its
//  #  original form or modified, to any third party or parties, PROVIDED
//  #  that the provisions of Section 3 ("NO WARRANTY") will ALWAYS appear
//  #  on, or be attached to, the Program, which is distributed substantially
//  #  in the same form as set out herein and that such intended
//  #  distribution, if actually made, will neither violate or otherwise
//  #  contravene any of the laws and regulations of the countries having
//  #  jurisdiction over the User or the intended distribution itself.
//  #
//  #  NO WARRANTY
//  #
//  #  The program was produced on an experimental basis in the course of the
//  #  research and development conducted during the project and is provided
//  #  to users as so produced on an experimental basis.  Accordingly, the
//  #  program is provided without any warranty whatsoever, whether express,
//  #  implied, statutory or otherwise.  The term "warranty" used herein
//  #  includes, but is not limited to, any warranty of the quality,
//  #  performance, merchantability and fitness for a particular purpose of
//  #  the program and the nonexistence of any infringement or violation of
//  #  any right of any third party.
//  #
//  #  Each user of the program will agree and understand, and be deemed to
//  #  have agreed and understood, that there is no warranty whatsoever for
//  #  the program and, accordingly, the entire risk arising from or
//  #  otherwise connected with the program is assumed by the user.
//  #
//  #  Therefore, neither ICOT, the copyright holder, or any other
//  #  organization that participated in or was otherwise related to the
//  #  development of the program and their respective officials, directors,
//  #  officers and other employees shall be held liable for any and all
//  #  damages, including, without limitation, general, special, incidental
//  #  and consequential damages, arising out of or otherwise in connection
//  #  with the use or inability to use the program or any product, material
//  #  or result produced or otherwise obtained by using the program,
//  #  regardless of whether they have been advised of, or otherwise had
//  #  knowledge of, the possibility of such damages at any time during the
//  #  project or thereafter.  Each user will be deemed to have agreed to the
//  #  foregoing by his or her commencement of use of the program.  The term
//  #  "use" as used herein includes, but is not limited to, the use,
//  #  modification, copying and distribution of the program and the
//  #  production of secondary products from the program.
//  #
//  #  In the case where the program, whether in its original form or
//  #  modified, was distributed or delivered to or received by a user from
//  #  any person, organization or entity other than ICOT, unless it makes or
//  #  grants independently of ICOT any specific warranty to the user in
//  #  writing, such person, organization or entity, will also be exempted
//  #  from and not be held liable to the user for any such damages as noted
//  #  above as far as the program is concerned.
//  #
//  #  ---------------COPYING.ipadic-----END----------------------------------
//
// ----------------------------------------------------------------------
//
// Lao Word Break Dictionary Data (laodict.txt)
//
//  # Copyright (C) 2016 and later: Unicode, Inc. and others.
//  # License & terms of use: http://www.unicode.org/copyright.html
//  # Copyright (c) 2015 International Business Machines Corporation
//  # and others. All Rights Reserved.
//  #
//  # Project: https://github.com/rober42539/lao-dictionary
//  # Dictionary: https://github.com/rober42539/lao-dictionary/laodict.txt
//  # License: https://github.com/rober42539/lao-dictionary/LICENSE.txt
//  #          (copied below)
//  #
//  #	This file is derived from the above dictionary version of Nov 22, 2020
//  #  ----------------------------------------------------------------------
//  #  Copyright (C) 2013 Brian Eugene Wilson, Robert Martin Campbell.
//  #  All rights reserved.
//  #
//  #  Redistribution and use in source and binary forms, with or without
//  #  modification, are permitted provided that the following conditions are met:
//  #
//  #  Redistributions of source code must retain the above copyright notice, this
//  #  list of conditions and the following disclaimer. Redistributions in binary
//  #  form must reproduce the above copyright notice, this list of conditions and
//  #  the following disclaimer in the documentation and/or other materials
//  #  provided with the distribution.
//  #
//  # THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
//  # "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
//  # LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
//  # FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
//  # COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
//  # INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
//  # (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
//  # SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
//  # HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
//  # STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
//  # ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
//  # OF THE POSSIBILITY OF SUCH DAMAGE.
//  #  --------------------------------------------------------------------------
//
// ----------------------------------------------------------------------
//
// Burmese Word Break Dictionary Data (burmesedict.txt)
//
//  #  Copyright (c) 2014 International Business Machines Corporation
//  #  and others. All Rights Reserved.
//  #
//  #  This list is part of a project hosted at:
//  #    github.com/kanyawtech/myanmar-karen-word-lists
//  #
//  #  --------------------------------------------------------------------------
//  #  Copyright (c) 2013, LeRoy Benjamin Sharon
//  #  All rights reserved.
//  #
//  #  Redistribution and use in source and binary forms, with or without
//  #  modification, are permitted provided that the following conditions
//  #  are met: Redistributions of source code must retain the above
//  #  copyright notice, this list of conditions and the following
//  #  disclaimer.  Redistributions in binary form must reproduce the
//  #  above copyright notice, this list of conditions and the following
//  #  disclaimer in the documentation and/or other materials provided
//  #  with the distribution.
//  #
//  #    Neither the name Myanmar Karen Word Lists, nor the names of its
//  #    contributors may be used to endorse or promote products derived
//  #    from this software without specific prior written permission.
//  #
//  #  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND
//  #  CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
//  #  INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
//  #  MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
//  #  DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS
//  #  BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
//  #  EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
//  #  TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
//  #  DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
//  #  ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
//  #  TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF
//  #  THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
//  #  SUCH DAMAGE.
//  #  --------------------------------------------------------------------------
//
