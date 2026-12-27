// Counter styles: the numbers they make, those of the browser and those of
// @counter-style rules (CSS Counter Styles).
import ks_css;

// ---------------------------------------------------------------- numbers
// Styles of which the digits follow each other: name, system (n numeric, a
// alphabetic), first digit, how many.
const COUNTER_RANGES = "arabic-indic n 660 10;bengali n 9e6 10;cambodian n 17e0 10;khmer n 17e0 10;devanagari n 966 10;gujarati n ae6 10;gurmukhi n a66 10;kannada n ce6 10;lao n ed0 10;malayalam n d66 10;mongolian n 1810 10;myanmar n 1040 10;oriya n b66 10;persian n 6f0 10;tamil n be6 10;telugu n c66 10;thai n e50 10;tibetan n f20 10;lower-alpha a 61 26;lower-latin a 61 26;upper-alpha a 41 26;upper-latin a 41 26;";
// Those that have them all over the place.
const COUNTER_LISTS = "cjk-decimal n 3007 4e00 4e8c 4e09 56db 4e94 516d 4e03 516b 4e5d;lower-greek a 3b1 3b2 3b3 3b4 3b5 3b6 3b7 3b8 3b9 3ba 3bb 3bc 3bd 3be 3bf 3c0 3c1 3c3 3c4 3c5 3c6 3c7 3c8 3c9;hiragana a 3042 3044 3046 3048 304a 304b 304d 304f 3051 3053 3055 3057 3059 305b 305d 305f 3061 3064 3066 3068 306a 306b 306c 306d 306e 306f 3072 3075 3078 307b 307e 307f 3080 3081 3082 3084 3086 3088 3089 308a 308b 308c 308d 308f 3090 3091 3092 3093;hiragana-iroha a 3044 308d 306f 306b 307b 3078 3068 3061 308a 306c 308b 3092 308f 304b 3088 305f 308c 305d 3064 306d 306a 3089 3080 3046 3090 306e 304a 304f 3084 307e 3051 3075 3053 3048 3066 3042 3055 304d 3086 3081 307f 3057 3091 3072 3082 305b 3059;katakana a 30a2 30a4 30a6 30a8 30aa 30ab 30ad 30af 30b1 30b3 30b5 30b7 30b9 30bb 30bd 30bf 30c1 30c4 30c6 30c8 30ca 30cb 30cc 30cd 30ce 30cf 30d2 30d5 30d8 30db 30de 30df 30e0 30e1 30e2 30e4 30e6 30e8 30e9 30ea 30eb 30ec 30ed 30ef 30f0 30f1 30f2 30f3;katakana-iroha a 30a4 30ed 30cf 30cb 30db 30d8 30c8 30c1 30ea 30cc 30eb 30f2 30ef 30ab 30e8 30bf 30ec 30bd 30c4 30cd 30ca 30e9 30e0 30a6 30f0 30ce 30aa 30af 30e4 30de 30b1 30d5 30b3 30a8 30c6 30a2 30b5 30ad 30e6 30e1 30df 30b7 30f1 30d2 30e2 30bb 30b9;cjk-earthly-branch f 5b50 4e11 5bc5 536f 8fb0 5df3 5348 672a 7533 9149 620c 4ea5;cjk-heavenly-stem f 7532 4e59 4e19 4e01 620a 5df1 5e9a 8f9b 58ec 7678;";
// Those that add up: weight and letters (in hexadecimal, + between).
const COUNTER_SUMS = "lower-roman 1000 6d 900 63+6d 500 64 400 63+64 100 63 90 78+63 50 6c 40 78+6c 10 78 9 69+78 5 76 4 69+76 1 69;upper-roman 1000 4d 900 43+4d 500 44 400 43+44 100 43 90 58+43 50 4c 40 58+4c 10 58 9 49+58 5 56 4 49+56 1 49;armenian 9000 554 8000 553 7000 552 6000 551 5000 550 4000 54f 3000 54e 2000 54d 1000 54c 900 54b 800 54a 700 549 600 548 500 547 400 546 300 545 200 544 100 543 90 542 80 541 70 540 60 53f 50 53e 40 53d 30 53c 20 53b 10 53a 9 539 8 538 7 537 6 536 5 535 4 534 3 533 2 532 1 531;upper-armenian 9000 554 8000 553 7000 552 6000 551 5000 550 4000 54f 3000 54e 2000 54d 1000 54c 900 54b 800 54a 700 549 600 548 500 547 400 546 300 545 200 544 100 543 90 542 80 541 70 540 60 53f 50 53e 40 53d 30 53c 20 53b 10 53a 9 539 8 538 7 537 6 536 5 535 4 534 3 533 2 532 1 531;lower-armenian 9000 584 8000 583 7000 582 6000 581 5000 580 4000 57f 3000 57e 2000 57d 1000 57c 900 57b 800 57a 700 579 600 578 500 577 400 576 300 575 200 574 100 573 90 572 80 571 70 570 60 56f 50 56e 40 56d 30 56c 20 56b 10 56a 9 569 8 568 7 567 6 566 5 565 4 564 3 563 2 562 1 561;georgian 10000 10f5 9000 10f0 8000 10ef 7000 10f4 6000 10ee 5000 10ed 4000 10ec 3000 10eb 2000 10ea 1000 10e9 900 10e8 800 10e7 700 10e6 600 10e5 500 10e4 400 10f3 300 10e2 200 10e1 100 10e0 90 10df 80 10de 70 10dd 60 10f2 50 10dc 40 10db 30 10da 20 10d9 10 10d8 9 10d7 8 10f1 7 10d6 6 10d5 5 10d4 4 10d3 3 10d2 2 10d1 1 10d0;hebrew 400 5ea 300 5e9 200 5e8 100 5e7 90 5e6 80 5e4 70 5e2 60 5e1 50 5e0 40 5de 30 5dc 20 5db 19 5d9+5d8 18 5d9+5d7 17 5d9+5d6 16 5d8+5d6 15 5d8+5d5 10 5d9 9 5d8 8 5d7 7 5d6 6 5d5 5 5d4 4 5d3 3 5d2 2 5d1 1 5d0;";

fn hex_at(t: const u8[:], i: i64, e: i64) -> i64 { var v: i64 = 0; for k in i..e { v = v * 16 + css_hex(t[k] as i64); } return v; }
fn push_code(es: Es&, c: i64) {
    if c < 0x10000 { es.cnt_buf.push(c as! u16); return; }
    es.cnt_buf.push((0xD800 + ((c - 0x10000) >> 10)) as! u16);
    es.cnt_buf.push((0xDC00 + ((c - 0x10000) & 0x3FF)) as! u16);
}
// Where a name's entry in one of the lists is, past the name; -1 for none.
fn cnt_entry(es: const Es&, t: const u8[:], name: i64) -> i64 {
    var i: i64 = 0;
    while i < t.len {
        let e = css_word_end(t, i);
        if str_eq_ascii(es, name, t[i..e]) { return e + 1; }
        i = e;
        while i < t.len && t[i] != ';' { i += 1; }
        i += 1;
    }
    return -1;
}
// Digits es.ktmp[m..] of a number, the first the greatest.
fn cnt_digits(es: Es&, k0: i64, base: i64, letters: bool) {
    let m = es.ktmp.len;
    var k = k0;
    loop {
        if letters { k -= 1; }
        es.ktmp.push(k % base);
        k = k / base;
        if k <= 0 { break; }
    }
    var a = m; var b = es.ktmp.len - 1;
    while a < b { let x = es.ktmp[a]; let y = es.ktmp[b]; es.ktmp[a] = y; es.ktmp[b] = x; a += 1; b -= 1; }
}
fn cnt_decimal(es: Es&, k: i64, least: i64) {
    var v = k;
    if v < 0 { es.cnt_buf.push('-'); v = 0 - v; }
    let m = es.ktmp.len;
    cnt_digits(es, v, 10, false);
    for _i in es.ktmp.len - m..least { es.cnt_buf.push('0'); let _j = _i; }
    for i in m..es.ktmp.len { es.cnt_buf.push(('0' as i64 + es.ktmp[i]) as! u16); }
    es.ktmp.resize(m);
}

// Those that count the places of a number, four digits at a time: name, what
// is special, the digits, the marks of tens, hundreds and thousands, those of
// 10,000 and 100,000,000, and what stands before a negative number.
// z: one zero stands for those between other digits. t: no one before the ten
// of 10 to 19. o: no one before tens, hundreds and thousands. w: nor before
// 10,000. s: a space after every four digits.
const COUNTER_EAST = "simp-chinese-informal zt 96f6 4e00 4e8c 4e09 56db 4e94 516d 4e03 516b 4e5d 5341 767e 5343 4e07 4ebf 8d1f;trad-chinese-informal zt 96f6 4e00 4e8c 4e09 56db 4e94 516d 4e03 516b 4e5d 5341 767e 5343 842c 5104 8ca0;cjk-ideographic zt 96f6 4e00 4e8c 4e09 56db 4e94 516d 4e03 516b 4e5d 5341 767e 5343 842c 5104 8ca0;simp-chinese-formal z 96f6 58f9 8d30 53c1 8086 4f0d 9646 67d2 634c 7396 62fe 4f70 4edf 4e07 4ebf 8d1f;trad-chinese-formal z 96f6 58f9 8cb3 53c3 8086 4f0d 9678 67d2 634c 7396 62fe 4f70 4edf 842c 5104 8ca0;japanese-informal o 3007 4e00 4e8c 4e09 56db 4e94 516d 4e03 516b 4e5d 5341 767e 5343 4e07 5104 30de 30a4 30ca 30b9;japanese-formal - 96f6 58f1 5f10 53c2 56db 4f0d 516d 4e03 516b 4e5d 62fe 767e 9621 842c 5104 30de 30a4 30ca 30b9;korean-hangul-formal s c601 c77c c774 c0bc c0ac c624 c721 ce60 d314 ad6c c2ed bc31 cc9c b9cc c5b5 b9c8 c774 b108 c2a4 20;korean-hanja-informal osw 96f6 4e00 4e8c 4e09 56db 4e94 516d 4e03 516b 4e5d 5341 767e 5343 842c 5104 b9c8 c774 b108 c2a4 20;korean-hanja-formal s 96f6 58f9 8cb3 53c3 56db 4e94 516d 4e03 516b 4e5d 62fe 767e 4edf 842c 5104 b9c8 c774 b108 c2a4 20";

const CS_CYCLIC: i64 = 0;
const CS_NUMERIC: i64 = 1;
const CS_ALPHABETIC: i64 = 2;
const CS_SYMBOLIC: i64 = 3;
const CS_ADDITIVE: i64 = 4;
const CS_FIXED: i64 = 5;
const CS_EXTENDS: i64 = 6;
const CS_EAST: i64 = 7;
const CS_ETHIOPIC: i64 = 8;
const CS_HEBREW: i64 = 9;
const CS_ARROW: i64 = 10;
// What a rule says itself, and needn't take from the one it extends.
const CG_PREFIX: i64 = 1;
const CG_SUFFIX: i64 = 2;
const CG_NEGATIVE: i64 = 4;
const CG_PAD: i64 = 8;
const CG_RANGE: i64 = 16;
const CG_FALLBACK: i64 = 32;
const CS_FAR: i64 = 1000000000000;
// No mark gets longer than this.
const CS_LONGEST: i64 = 120;

// ----------------------------------------------------------------- symbols
fn cs_letters(es: Es&, t: const u8[:]) -> CounterSym {
    let lo = es.cst_text.len;
    for c in t { es.cst_text.push(c as u16); }
    return CounterSym { lo: lo, hi: es.cst_text.len };
}
fn cs_code(es: Es&, c: i64) {
    if c < 0x10000 { es.cst_text.push(c as! u16); return; }
    es.cst_text.push((0xD800 + ((c - 0x10000) >> 10)) as! u16);
    es.cst_text.push((0xDC00 + ((c - 0x10000) & 0x3FF)) as! u16);
}
// The codes in t[a..b], with a + between them.
fn cs_codes(es: Es&, t: const u8[:], a: i64, b: i64) -> CounterSym {
    let lo = es.cst_text.len;
    var q = a;
    while q < b {
        var r = q;
        while r < b && t[r] != '+' && t[r] != ' ' { r += 1; }
        cs_code(es, hex_at(t, q, r));
        q = r + 1;
    }
    return CounterSym { lo: lo, hi: es.cst_text.len };
}
fn cs_put(es: Es&, s: CounterSym) {
    for i in max(0, s.lo)..max(0, s.hi) { let c = es.cst_text[i]; es.cnt_buf.push(c); }
}
// How long a symbol is: a surrogate pair is one, and accents don't count.
fn cs_long(es: const Es&, s: CounterSym) -> i64 {
    var k: i64 = 0;
    for i in max(0, s.lo)..max(0, s.hi) { let c = es.cst_text[i] as i64; if (c < 0xDC00 || c > 0xDFFF) && !is_joined(c) { k += 1; } }
    return k;
}
fn cnt_units(es: const Es&, lo: i64, hi: i64) -> i64 {
    var k: i64 = 0;
    for i in lo..hi { let c = es.cnt_buf[i] as i64; if (c < 0xDC00 || c > 0xDFFF) && !is_joined(c) { k += 1; } }
    return k;
}
fn cs_wide(es: const Es&, s: i64) -> bool {
    return str_eq_ascii(es, s, "inherit") || str_eq_ascii(es, s, "initial") || str_eq_ascii(es, s, "unset") ||
        str_eq_ascii(es, s, "revert") || str_eq_ascii(es, s, "revert-layer") || str_eq_ascii(es, s, "default");
}
// A string or a name. No text (lo < 0) for anything else.
fn cs_symbol(es: Es&, t: VTok) -> CounterSym {
    var s: i64 = -1;
    if t.t == VT_STR { s = t.s; }
    else if t.t == VT_IDENT && !cs_wide(es, t.s) { s = css_tok_raw_ident(es, t); }
    if s < 0 { return CounterSym {}; }
    let lo = es.cst_text.len;
    let q = es.strs[s];
    for i in q.len { let c = es.units[q.start + i]; es.cst_text.push(c); }
    return CounterSym { lo: lo, hi: es.cst_text.len };
}
fn cs_whole(es: Es&, t: VTok) -> bool, i64 {
    if t.t == VT_NUM { return t.a == floor(t.a) && abs_f(t.a) < 1.0e12, t.a as! i64; }
    if t.t == VT_FUNC && css_is_math(es, t.s) { return true, cnt_seed(es, t); }
    return false, 0;
}

// ------------------------------------------------------------------- rules
fn cs_name_is(es: const Es&, i: i64, z: i64, name: const u8[:]) -> bool {
    if z - i != name.len { return false; }
    for c, k in name { if ascii_lower(es.units[i + k] as i64) != c as i64 { return false; } }
    return true;
}
// One descriptor of a rule, whose value is es.vt[m..]. What isn't right
// leaves an earlier one in place.
fn cs_descriptor(es: Es&, c: CounterStyle&, i: i64, z: i64, m: i64) {
    let n = es.vt.len - m;
    if n == 0 { return; }
    let t = es.vt[m];
    if cs_name_is(es, i, z, "system") {
        if t.t != VT_IDENT { return; }
        if str_eq_ascii(es, t.s, "extends") {
            if n != 2 || es.vt[m + 1].t != VT_IDENT || cs_wide(es, es.vt[m + 1].s) || es.vt[m + 1].s == W_NONE { return; }
            c.sys = CS_EXTENDS; c.base = cnt_style_name(es, es.vt[m + 1]);
            return;
        }
        if str_eq_ascii(es, t.s, "fixed") {
            var first: i64 = 1;
            if n == 2 { let ok, k = cs_whole(es, es.vt[m + 1]); if !ok { return; } first = k; }
            else if n != 1 { return; }
            c.sys = CS_FIXED; c.first = first;
            return;
        }
        if n != 1 { return; }
        if str_eq_ascii(es, t.s, "cyclic") { c.sys = CS_CYCLIC; }
        else if str_eq_ascii(es, t.s, "numeric") { c.sys = CS_NUMERIC; }
        else if str_eq_ascii(es, t.s, "alphabetic") { c.sys = CS_ALPHABETIC; }
        else if str_eq_ascii(es, t.s, "symbolic") { c.sys = CS_SYMBOLIC; }
        else if str_eq_ascii(es, t.s, "additive") { c.sys = CS_ADDITIVE; }
        return;
    }
    if cs_name_is(es, i, z, "symbols") {
        let at = es.cst_syms.len;
        for k in m..m + n {
            let s = cs_symbol(es, es.vt[k]);
            if s.lo < 0 { es.cst_syms.resize(at); return; }
            es.cst_syms.push(s);
        }
        c.syms = at; c.nsyms = n;
        return;
    }
    if cs_name_is(es, i, z, "additive-symbols") {
        let at = es.cst_syms.len;
        var k = m;
        var last = CS_FAR;
        while k < m + n {
            var good = k + 1 < m + n;
            if good {
                var a = es.vt[k]; var b = es.vt[k + 1];
                var num, w = cs_whole(es, a);
                if !num { let x = a; a = b; b = x; let num2, w2 = cs_whole(es, a); num = num2; w = w2; }
                // A sum can't leave the range of a weight.
                if a.t == VT_FUNC { w = max(0, w); }
                var s = cs_symbol(es, b);
                s.weight = w;
                good = num && w >= 0 && w < last && s.lo >= 0 && (k + 2 == m + n || es.vt[k + 2].t == VT_CHAR && es.vt[k + 2].s == ',' && k + 3 < m + n);
                last = w;
                if good { es.cst_syms.push(s); }
            }
            if !good { es.cst_syms.resize(at); return; }
            k += 3;
        }
        c.sums = at; c.nsums = es.cst_syms.len - at;
        return;
    }
    if cs_name_is(es, i, z, "range") {
        if n == 1 && t.t == VT_IDENT && t.s == W_AUTO { c.nranges = 0; c.got |= CG_RANGE; return; }
        let at = es.cst_ranges.len;
        var k = m;
        while k < m + n {
            var good = k + 1 < m + n && (k + 2 == m + n || es.vt[k + 2].t == VT_CHAR && es.vt[k + 2].s == ',' && k + 3 < m + n);
            var lo = -CS_FAR; var hi = CS_FAR;
            if good {
                let a = es.vt[k]; let b = es.vt[k + 1];
                if !(a.t == VT_IDENT && str_eq_ascii(es, a.s, "infinite")) { let ok, w = cs_whole(es, a); good = good && ok; lo = w; }
                if !(b.t == VT_IDENT && str_eq_ascii(es, b.s, "infinite")) { let ok, w = cs_whole(es, b); good = good && ok; hi = w; }
            }
            if !good || lo > hi { es.cst_ranges.resize(at); return; }
            es.cst_ranges.push(CounterRange { lo: lo, hi: hi });
            k += 3;
        }
        c.ranges = at; c.nranges = es.cst_ranges.len - at; c.got |= CG_RANGE;
        return;
    }
    if cs_name_is(es, i, z, "pad") {
        if n != 2 { return; }
        var a = t; var b = es.vt[m + 1];
        var num, w = cs_whole(es, a);
        if !num { let x = a; a = b; b = x; let num2, w2 = cs_whole(es, a); num = num2; w = w2; }
        let s = cs_symbol(es, b);
        if !num || w < 0 || s.lo < 0 { return; }
        c.pad_n = w; c.fill = s; c.got |= CG_PAD;
        return;
    }
    if cs_name_is(es, i, z, "negative") {
        if n > 2 { return; }
        let a = cs_symbol(es, t);
        var b = CounterSym { lo: 0, hi: 0 };
        if n == 2 { b = cs_symbol(es, es.vt[m + 1]); }
        if a.lo < 0 || b.lo < 0 { return; }
        c.before = a; c.after = b; c.got |= CG_NEGATIVE;
        return;
    }
    if n != 1 { return; }
    if cs_name_is(es, i, z, "prefix") { let s = cs_symbol(es, t); if s.lo >= 0 { c.prefix = s; c.got |= CG_PREFIX; } return; }
    if cs_name_is(es, i, z, "suffix") { let s = cs_symbol(es, t); if s.lo >= 0 { c.suffix = s; c.got |= CG_SUFFIX; } return; }
    if cs_name_is(es, i, z, "fallback") && t.t == VT_IDENT && !cs_wide(es, t.s) && t.s != W_NONE {
        c.fall = cnt_style_name(es, t); c.got |= CG_FALLBACK;
    }
}
fn cs_blank(es: Es&, root: i64) -> CounterStyle {
    var c = CounterStyle { root: root, fill: CounterSym {}, before: CounterSym {}, after: CounterSym {}, prefix: CounterSym {}, suffix: CounterSym {}, fall_root: root };
    c.suffix = cs_letters(es, ". ");
    c.before = cs_letters(es, "-");
    c.fall = atom(es, "decimal");
    return c;
}
// Reads the body of a rule. Not valid without the symbols its system needs.
fn cs_read(es: Es&, body: i64, root: i64) -> CounterStyle, bool {
    var c = cs_blank(es, root);
    c.sys = CS_SYMBOLIC;
    let s = es.strs[body];
    var i = s.start;
    let end = s.start + s.len;
    while i < end {
        i = css_skip(es, i, end);
        var e = i;
        while e < end && es.units[e] as i64 != ':' && es.units[e] as i64 != ';' { e += 1; }
        var f = e;
        var q: i64 = 0;
        while f < end && (q != 0 || es.units[f] as i64 != ';') {
            let u = es.units[f] as i64;
            if q == 0 && (u == '"' || u == '\'') { q = u; } else if q != 0 && u == q { q = 0; }
            else if u == '\\' { f += 1; }
            f += 1;
        }
        f = min(f, end);
        var z = e;
        while z > i && is_css_space(es.units[z - 1] as i64) { z -= 1; }
        if e < f && z > i {
            let m = es.vt.len;
            css_tokens(es, e + 1, f);
            cs_descriptor(es, c, i, z, m);
            es.vt.resize(m);
        }
        i = f + 1;
    }
    if c.sys == CS_EXTENDS { return c, c.nsyms == 0 && c.nsums == 0; }
    if c.sys == CS_ADDITIVE { let ok = c.nsums > 0; c.syms = c.sums; c.nsyms = c.nsums; return c, ok; }
    return c, c.nsyms >= (if c.sys == CS_NUMERIC || c.sys == CS_ALPHABETIC { 2 } else { 1 });
}
// Does a rule define a style? Those of the browser that can't be replaced
// and rules without what they need don't.
fn cs_rule_counts(es: Es&, name: i64, body: i64) -> bool {
    if name == W_NONE || name == W_DISC || name == W_CIRCLE || name == W_SQUARE || str_eq_ascii(es, name, "decimal") ||
        str_eq_ascii(es, name, "disclosure-open") || str_eq_ascii(es, name, "disclosure-closed") { return false; }
    let text = es.cst_text.len; let syms = es.cst_syms.len; let ranges = es.cst_ranges.len;
    let _c, ok = cs_read(es, body, -1);
    es.cst_text.resize(text); es.cst_syms.resize(syms); es.cst_ranges.resize(ranges);
    return ok;
}
// Forgets the styles of earlier sheets.
fn cs_forget(es: Es&) {
    es.cstyles.clear(); es.cst_at.clear();
    es.cst.clear(); es.cst_syms.clear(); es.cst_ranges.clear(); es.cst_text.clear();
}

// --------------------------------------------------- styles of the browser
fn cs_range(es: Es&, c: CounterStyle&, lo: i64, hi: i64) {
    c.ranges = es.cst_ranges.len; c.nranges = 1;
    es.cst_ranges.push(CounterRange { lo: lo, hi: hi });
}
// One of the browser's, or decimal for a name it doesn't have.
fn cs_builtin(es: Es&, name: i64) -> CounterStyle {
    var c = cs_blank(es, -1);
    c.syms = es.cst_syms.len;
    c.builtin = true;
    var dot: i64 = 0;
    if name == W_DISC { dot = 0x2022; }
    if name == W_CIRCLE { dot = 0x25E6; }
    if name == W_SQUARE { dot = 0x25AA; }
    if dot > 0 {
        let lo = es.cst_text.len;
        cs_code(es, dot);
        es.cst_syms.push(CounterSym { lo: lo, hi: lo + 1 });
        c.nsyms = 1; c.suffix = cs_letters(es, " ");
        return c;
    }
    let open = str_eq_ascii(es, name, "disclosure-open");
    if open || str_eq_ascii(es, name, "disclosure-closed") {
        c.sys = CS_ARROW; c.first = if open { 1 } else { 0 }; c.suffix = cs_letters(es, " ");
        return c;
    }
    if str_eq_ascii(es, name, "ethiopic-numeric") {
        c.sys = CS_ETHIOPIC; c.suffix = cs_letters(es, "/ ");
        cs_range(es, c, 1, CS_FAR);
        return c;
    }
    let t = COUNTER_RANGES;
    var e = cnt_entry(es, t, name);
    if e >= 0 {
        let a = css_word_end(t, e + 2);
        let b = css_word_end(t, a + 1);
        let first = hex_at(t, e + 2, a);
        var n: i64 = 0;
        for i in (a + 1)..b { n = n * 10 + (t[i] as i64) - '0'; }
        for i in n { let lo = es.cst_text.len; cs_code(es, first + i); es.cst_syms.push(CounterSym { lo: lo, hi: es.cst_text.len }); }
        c.nsyms = n;
        c.sys = if t[e] == 'a' { CS_ALPHABETIC } else { CS_NUMERIC };
        return c;
    }
    let l = COUNTER_LISTS;
    e = cnt_entry(es, l, name);
    if e >= 0 {
        var i = e + 2;
        while i < l.len && l[i - 1] != ';' { let a = css_word_end(l, i); let s = cs_codes(es, l, i, a); es.cst_syms.push(s); i = a + 1; }
        c.nsyms = es.cst_syms.len - c.syms;
        c.sys = if l[e] == 'a' { CS_ALPHABETIC } else if l[e] == 'n' { CS_NUMERIC } else { CS_FIXED };
        if !str_eq_ascii(es, name, "lower-greek") { let lo = es.cst_text.len; cs_code(es, 0x3001); c.suffix = CounterSym { lo: lo, hi: lo + 1 }; }
        if c.sys == CS_NUMERIC { cs_range(es, c, 0, CS_FAR); }
        if c.sys == CS_FIXED { c.fall = atom(es, "cjk-decimal"); }
        return c;
    }
    let r = COUNTER_EAST;
    e = cnt_entry(es, r, name);
    if e >= 0 {
        c.sys = CS_EAST; c.first = e;
        var i = css_word_end(r, e) + 1;
        for _k in 15 { let a = css_word_end(r, i); let s = cs_codes(es, r, i, a); es.cst_syms.push(s); i = a + 1; let _z = _k; }
        var z = i;
        while z < r.len && r[z] != ';' { z += 1; }
        c.before = cs_codes(es, r, i, z);
        c.nsyms = 15;
        if has_word(es, name, "korean") { c.suffix = cs_letters(es, ", "); }
        else { let lo = es.cst_text.len; cs_code(es, 0x3001); c.suffix = CounterSym { lo: lo, hi: lo + 1 }; }
        c.fall = atom(es, "cjk-decimal");
        return c;
    }
    let s = COUNTER_SUMS;
    e = cnt_entry(es, s, name);
    if e >= 0 {
        c.sys = if has_word(es, name, "hebrew") { CS_HEBREW } else { CS_ADDITIVE };
        var i = e;
        while i < s.len && s[i - 1] != ';' {
            let a = css_word_end(s, i);
            var w: i64 = 0;
            for j in i..a { w = w * 10 + (s[j] as i64) - '0'; }
            let b = css_word_end(s, a + 1);
            var y = cs_codes(es, s, a + 1, b);
            y.weight = w;
            es.cst_syms.push(y);
            i = b + 1;
        }
        c.nsyms = es.cst_syms.len - c.syms;
        var most: i64 = 3999;
        if has_word(es, name, "menian") { most = 9999; }
        if has_word(es, name, "georg") { most = 19999; }
        if has_word(es, name, "hebrew") { most = 10999; }
        cs_range(es, c, 1, most);
        return c;
    }
    c.sys = CS_NUMERIC;
    for i in 10 { let lo = es.cst_text.len; es.cst_text.push(('0' as i64 + i) as! u16); es.cst_syms.push(CounterSym { lo: lo, hi: lo + 1 }); }
    c.nsyms = 10;
    if str_eq_ascii(es, name, "decimal-leading-zero") { c.pad_n = 2; c.fill = es.cst_syms[c.syms]; }
    return c;
}
// A style's name: case matters, unless it's one of the browser's.
fn cnt_style_name(es: Es&, t: VTok) -> i64 {
    let raw = css_tok_raw_ident(es, t);
    if raw < 0 { return t.s; }
    let s = es.strs[raw];
    let a = atom_units(es, es.units[s.start..s.start + s.len]);
    if a == t.s { return a; }
    let x = COUNTER_RANGES; let y = COUNTER_LISTS; let z = COUNTER_SUMS; let w = COUNTER_EAST;
    if cnt_entry(es, x, t.s) >= 0 || cnt_entry(es, y, t.s) >= 0 || cnt_entry(es, z, t.s) >= 0 || cnt_entry(es, w, t.s) >= 0 { return t.s; }
    if t.s == W_DISC || t.s == W_CIRCLE || t.s == W_SQUARE || t.s == W_NONE || str_eq_ascii(es, t.s, "decimal") ||
        str_eq_ascii(es, t.s, "decimal-leading-zero") || str_eq_ascii(es, t.s, "ethiopic-numeric") ||
        str_eq_ascii(es, t.s, "disclosure-open") || str_eq_ascii(es, t.s, "disclosure-closed") { return t.s; }
    return a;
}

// Is t a symbols() function that means something?
fn cs_symbols_ok(es: Es&, t: VTok) -> bool {
    let m = es.vt.len;
    css_tokens(es, t.lo, t.hi);
    var least: i64 = 1;
    var n: i64 = 0;
    var ok = true;
    for i in m..es.vt.len {
        let q = es.vt[i];
        if q.t == VT_STR { n += 1; continue; }
        if i != m || q.t != VT_IDENT { ok = false; break; }
        if str_eq_ascii(es, q.s, "numeric") || str_eq_ascii(es, q.s, "alphabetic") { least = 2; }
        else if !(str_eq_ascii(es, q.s, "cyclic") || str_eq_ascii(es, q.s, "symbolic") || str_eq_ascii(es, q.s, "fixed")) { ok = false; }
    }
    es.vt.resize(m);
    return ok && n >= least;
}
// And a counter() or counters()?
fn cs_counter_ok(es: Es&, t: VTok) -> bool {
    let many = str_eq_ascii(es, t.s, "counters");
    let m = es.vt.len;
    css_tokens(es, t.lo, t.hi);
    let n = es.vt.len - m;
    let last = if many { 3 } else { 1 };
    var ok = n == last || n == last + 2;
    if ok {
        let a = es.vt[m];
        ok = a.t == VT_IDENT && a.s != W_NONE && !cs_wide(es, a.s);
        for i in n { if i % 2 == 1 { let c = es.vt[m + i]; ok = ok && c.t == VT_CHAR && c.s == ','; } }
        if many { ok = ok && es.vt[m + 2].t == VT_STR; }
        if ok && n == last + 2 {
            let s = es.vt[m + n - 1];
            ok = s.t == VT_IDENT && !cs_wide(es, s.s) || s.t == VT_FUNC && str_eq_ascii(es, s.s, "symbols") && cs_symbols_ok(es, s);
        }
    }
    es.vt.resize(m);
    return ok;
}
// Can es.vt[m..m + n] be the value of `content`?
fn content_ok(es: Es&, m: i64, n: i64) -> bool {
    var other = false;
    for i in m..m + n {
        let t = es.vt[i];
        if t.t == VT_STR { continue; }
        if t.t == VT_FUNC {
            if (str_eq_ascii(es, t.s, "counter") || str_eq_ascii(es, t.s, "counters")) && !cs_counter_ok(es, t) { return false; }
            continue;
        }
        if t.t == VT_CHAR && t.s == '/' && i > m && i < m + n - 1 && !other { other = true; continue; }
        if t.t != VT_IDENT { return false; }
        if str_eq_ascii(es, t.s, "open-quote") || str_eq_ascii(es, t.s, "close-quote") ||
            str_eq_ascii(es, t.s, "no-open-quote") || str_eq_ascii(es, t.s, "no-close-quote") { continue; }
        if n != 1 && !(other && n == 3 && i == m) || t.s != W_NONE && t.s != W_NORMAL { return false; }
    }
    return true;
}

// ---------------------------------------------------------------- finding
// The style a name means in the tree of root, and in those around it: its
// place in es.cst. One that extends another is there as its rule says it.
fn cs_seek(es: Es&, name: i64, root: i64) -> i64 {
    if es.cstyles.count > 0 {
        var r = root;
        while r >= 0 {
            let key = (r + 1) * 0x100000000 + name;
            let body = dict_or(es.cstyles, key, -1);
            if body >= 0 {
                let had = dict_or(es.cst_at, key, -1);
                if had >= 0 { return had; }
                let c, _ok = cs_read(es, body, r);
                es.cst.push(c);
                es.cst_at.insert(key, es.cst.len - 1);
                return es.cst.len - 1;
            }
            let host = nd_host(es, r);
            if host < 0 { break; }
            r = node_root(es, host);
        }
    }
    let had = dict_or(es.cst_at, name, -1);
    if had >= 0 { return had; }
    let c = cs_builtin(es, name);
    es.cst.push(c);
    es.cst_at.insert(name, es.cst.len - 1);
    return es.cst.len - 1;
}
// The same, with what it takes from the styles it extends. Those that go
// around in a circle extend decimal.
fn cs_find(es: Es&, name: i64, root: i64) -> i64 {
    let at = cs_seek(es, name, root);
    if es.cst[at].sys != CS_EXTENDS { return at; }
    let m = es.ktmp.len;
    var c = at;
    while es.cst[c].sys == CS_EXTENDS && es.cst[c].path == 0 {
        es.ktmp.push(c);
        es.cst[c].path = es.ktmp.len - m;
        let next = es.cst[c].base; let scope = es.cst[c].root;
        c = cs_seek(es, next, scope);
    }
    if es.cst[c].sys == CS_EXTENDS {
        let plain = cs_seek(es, atom(es, "decimal"), -1);
        let from = m + es.cst[c].path - 1;
        for i in from..es.ktmp.len { let k = es.ktmp[i]; cs_take(es, k, plain); }
        es.ktmp.resize(from);
    }
    while es.ktmp.len > m { let k = es.ktmp[es.ktmp.len - 1]; es.ktmp.resize(es.ktmp.len - 1); cs_take(es, k, c); c = k; }
    return at;
}
fn cs_take(es: Es&, k: i64, from: i64) {
    let b = es.cst[from];
    var c = es.cst[k];
    c.sys = b.sys; c.first = b.first; c.syms = b.syms; c.nsyms = b.nsyms; c.path = 0;
    if c.got & CG_PREFIX == 0 { c.prefix = b.prefix; }
    if c.got & CG_SUFFIX == 0 { c.suffix = b.suffix; }
    if c.got & CG_NEGATIVE == 0 { c.before = b.before; c.after = b.after; }
    if c.got & CG_PAD == 0 { c.fill = b.fill; c.pad_n = b.pad_n; }
    if c.got & CG_RANGE == 0 { c.ranges = b.ranges; c.nranges = b.nranges; }
    if c.got & CG_FALLBACK == 0 { c.fall = b.fall; c.fall_root = b.fall_root; }
    es.cst[k] = c;
}
// The style of a symbols() function with this text.
fn cs_function(es: Es&, text: i64) -> i64 {
    let s = es.strs[text];
    let key = -1 - atom_units(es, es.units[s.start..s.start + s.len]);
    let had = dict_or(es.cst_at, key, -1);
    if had >= 0 { return had; }
    var c = cs_blank(es, -1);
    c.sys = CS_SYMBOLIC;
    c.suffix = cs_letters(es, " ");
    let m = es.vt.len;
    css_tokens(es, s.start, s.start + s.len);
    if es.vt.len > m {
        let f = es.vt[m];
        es.vt.resize(m);
        css_tokens(es, f.lo, f.hi);
        c.syms = es.cst_syms.len;
        for i in m..es.vt.len {
            let t = es.vt[i];
            if t.t == VT_STR { let y = cs_symbol(es, t); es.cst_syms.push(y); continue; }
            if t.t != VT_IDENT { continue; }
            if str_eq_ascii(es, t.s, "cyclic") { c.sys = CS_CYCLIC; }
            if str_eq_ascii(es, t.s, "numeric") { c.sys = CS_NUMERIC; }
            if str_eq_ascii(es, t.s, "alphabetic") { c.sys = CS_ALPHABETIC; }
            if str_eq_ascii(es, t.s, "fixed") { c.sys = CS_FIXED; }
        }
        c.nsyms = es.cst_syms.len - c.syms;
    }
    es.vt.resize(m);
    es.cst.push(c);
    es.cst_at.insert(key, es.cst.len - 1);
    return es.cst.len - 1;
}
// The style of an atom or of the text of a symbols() function, where es.cnt_root is.
fn cs_of(es: Es&, style: i64) -> i64 {
    if style < 0 { return cs_find(es, atom(es, "decimal"), -1); }
    if has_word(es, style, "symbols(") { return cs_function(es, style); }
    return cs_find(es, style, es.cnt_root);
}

// ---------------------------------------------------------------- writing
fn cs_put_at(es: Es&, c: CounterStyle, i: i64) { let s = es.cst_syms[c.syms + i]; cs_put(es, s); }
fn cs_east(es: Es&, c: CounterStyle, k: i64) {
    if k == 0 { cs_put_at(es, c, 0); return; }
    let r = COUNTER_EAST;
    let e = c.first;
    let end = css_word_end(r, e);
    var zeros = false; var ten = false; var bare = false; var bare_group = false; var space = false;
    for i in e..end { let f = r[i]; zeros = zeros || f == 'z'; ten = ten || f == 't'; bare = bare || f == 'o'; bare_group = bare_group || f == 'w'; space = space || f == 's'; }
    let m = es.ktmp.len;
    var v = k;
    while v > 0 && es.ktmp.len - m < 3 { es.ktmp.push(if es.ktmp.len - m == 2 { v } else { v % 10000 }); v = v / 10000; }
    var gap = false;
    var any = false;
    var g = es.ktmp.len - m - 1;
    while g >= 0 {
        let part = es.ktmp[m + g] % 10000;
        if part > 0 && any && space { es.cnt_buf.push(' '); }
        if !(part == 1 && g == 1 && bare_group) {
            var w: i64 = 1000;
            var place: i64 = 3;
            while place >= 0 {
                let d = part / w % 10;
                if d == 0 { gap = any; }
                else {
                    if gap && zeros { cs_put_at(es, c, 0); }
                    gap = false; any = true;
                    if !(d == 1 && place > 0 && (bare || ten && place == 1 && part < 20)) { cs_put_at(es, c, d); }
                    if place > 0 { cs_put_at(es, c, 9 + place); }
                }
                w = w / 10; place -= 1;
            }
        }
        if part > 0 && g > 0 { cs_put_at(es, c, 12 + g); any = true; }
        g -= 1;
    }
    es.ktmp.resize(m);
}
// The Ethiopic numbers count in pairs of digits.
fn cs_ethiopic(es: Es&, k: i64) {
    if k == 1 { push_code(es, 0x1369); return; }
    let m = es.ktmp.len;
    var v = k;
    while v > 0 { es.ktmp.push(v % 100); v = v / 100; }
    let top = es.ktmp.len - m - 1;
    var g = top;
    while g >= 0 {
        let part = es.ktmp[m + g];
        if part != 0 && !(part == 1 && (g == top || g % 2 == 1)) {
            if part >= 10 { push_code(es, 0x1372 + part / 10 - 1); }
            if part % 10 > 0 { push_code(es, 0x1369 + part % 10 - 1); }
        }
        if g % 2 == 1 { if part != 0 { push_code(es, 0x137B); } }
        else if g > 0 { push_code(es, 0x137C); }
        g -= 1;
    }
    es.ktmp.resize(m);
}
fn cs_arrow(es: Es&, open: bool) {
    let axis = if es.cnt_st >= 0 { writing_axis(s_kw(es, es.cnt_st, X_WRITING_MODE)) } else { 0 };
    let rtl = es.cnt_st >= 0 && s_kw(es, es.cnt_st, X_DIRECTION) == W_RTL;
    // which way it points: right, down, left or up
    var way: i64 = 0;
    if open { way = if axis == 0 { 1 } else if axis < 0 { 2 } else { 0 }; }
    else if axis == 0 { way = if rtl { 2 } else { 0 }; }
    else { way = if rtl != (axis == 2) { 3 } else { 1 }; }
    push_code(es, if way == 0 { 0x25B8 } else if way == 1 { 0x25BE } else if way == 2 { 0x25C2 } else { 0x25B4 });
}
// Adds what the style makes of v, without a sign. false where it can't.
fn cs_write(es: Es&, c: CounterStyle, k: i64, v0: i64) -> bool {
    let u0 = es.cnt_buf.len;
    let n = c.nsyms;
    var v = v0;
    if c.sys == CS_ARROW { cs_arrow(es, c.first == 1); return true; }
    if c.sys == CS_ETHIOPIC { if k < 1 { return false; } cs_ethiopic(es, k); return true; }
    if n == 0 { return false; }
    if c.sys == CS_EAST { cs_east(es, c, v); return true; }
    if c.sys == CS_CYCLIC { cs_put_at(es, c, ((k - 1) % n + n) % n); return true; }
    if c.sys == CS_FIXED { if k < c.first || k >= c.first + n { return false; } cs_put_at(es, c, k - c.first); return true; }
    if c.sys == CS_SYMBOLIC {
        if v < 1 { return false; }
        let times = (v + n - 1) / n;
        if times > CS_LONGEST { return false; }
        for _j in times { cs_put_at(es, c, (v - 1) % n); let _z = _j; }
        return es.cnt_buf.len - u0 <= CS_LONGEST;
    }
    if c.sys == CS_NUMERIC || c.sys == CS_ALPHABETIC {
        if c.sys == CS_ALPHABETIC && v < 1 || n < 2 { return false; }
        let q = es.ktmp.len;
        cnt_digits(es, v, n, c.sys == CS_ALPHABETIC);
        for j in q..es.ktmp.len { let d = es.ktmp[j]; cs_put_at(es, c, d); }
        es.ktmp.resize(q);
        return es.cnt_buf.len - u0 <= CS_LONGEST;
    }
    // what adds up
    if c.sys == CS_HEBREW && v >= 1000 {
        cs_sum(es, c, v / 1000);
        push_code(es, 0x5F3);
        v = v % 1000;
        if v == 0 { return true; }
    }
    if v == 0 {
        for i in n { if es.cst_syms[c.syms + i].weight == 0 { cs_put_at(es, c, i); return true; } }
        return false;
    }
    return cs_sum(es, c, v) == 0;
}
fn cs_sum(es: Es&, c: CounterStyle, v0: i64) -> i64 {
    var v = v0;
    let u0 = es.cnt_buf.len;
    for i in c.nsyms {
        let w = es.cst_syms[c.syms + i].weight;
        if w <= 0 { break; }
        if v / w > CS_LONGEST { return v; }
        while v >= w { cs_put_at(es, c, i); v -= w; }
        if es.cnt_buf.len - u0 > CS_LONGEST { return max(v, 1); }
    }
    return v;
}
// Adds a counter's value to es.cnt_buf, in the style at c0 in es.cst.
fn cs_number(es: Es&, k: i64, c0: i64) {
    var at = c0;
    let u0 = es.cnt_buf.len;
    for depth in 32 {
        let c = es.cst[at];
        var ok = true;
        let system = c.sys;
        if c.nranges > 0 {
            ok = false;
            for i in c.nranges { let r = es.cst_ranges[c.ranges + i]; if k >= r.lo && k <= r.hi { ok = true; } }
        }
        else if system == CS_ALPHABETIC || system == CS_SYMBOLIC { ok = k > 0; }
        else if system == CS_ADDITIVE || system == CS_HEBREW { ok = k >= 0; }
        let signed = k < 0 && (system == CS_NUMERIC || system == CS_ALPHABETIC || system == CS_SYMBOLIC || system == CS_ADDITIVE || system == CS_HEBREW || system == CS_EAST);
        if ok && signed { cs_put(es, c.before); }
        if ok && c.pad_n > 0 {
            // The number itself says how much goes before it.
            let u1 = es.cnt_buf.len;
            ok = cs_write(es, c, k, if signed { -k } else { k });
            var need = c.pad_n - cnt_units(es, u1, es.cnt_buf.len);
            if signed { need -= cs_long(es, c.before) + cs_long(es, c.after); }
            let one = cs_long(es, c.fill);
            if ok && need > 0 && one > 0 {
                es.cnt_buf.resize(u1);
                if need * one > CS_LONGEST { ok = false; }
                else { for _j in need { cs_put(es, c.fill); let _z = _j; } cs_write(es, c, k, if signed { -k } else { k }); }
            }
        } else if ok { ok = cs_write(es, c, k, if signed { -k } else { k }); }
        if ok { if signed { cs_put(es, c.after); } return; }
        es.cnt_buf.resize(u0);
        if depth > 16 { break; }
        at = cs_find(es, c.fall, c.fall_root);
    }
    cnt_decimal(es, k, 0);
}
fn cnt_write(es: Es&, k: i64, style: i64) {
    if style == W_NONE { return; }
    let c = cs_of(es, style);
    cs_number(es, k, c);
}
