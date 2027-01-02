// Regular expressions: parser, backtracking matcher over UTF-16 units, and RegExp built-ins.
import es_vm;
import es_unicode_props;
import es_unicode_regexp;

// The pinned grammar rejects buffer assertions in Unicode mode.
// Opt in for the newer grammar before compiling any page scripts.
var re_buffer_boundaries: bool = false;

const RE_GLOBAL: i64 = 1;
const RE_ICASE: i64 = 2;
const RE_MULTI: i64 = 4;
const RE_DOTALL: i64 = 8;
const RE_UNICODE: i64 = 16;
const RE_STICKY: i64 = 32;
const RE_INDICES: i64 = 64;
const RE_VSETS: i64 = 128;

const RN_CHAR: i64 = 1;
const RN_ANY: i64 = 2;
const RN_CLASS: i64 = 3;
const RN_SEQ: i64 = 4;
const RN_ALT: i64 = 5;
const RN_GROUP: i64 = 6;
const RN_REPEAT: i64 = 7;
const RN_BOL: i64 = 8;
const RN_EOL: i64 = 9;
const RN_WORDB: i64 = 10;
const RN_NWORDB: i64 = 11;
const RN_BACKREF: i64 = 12;
const RN_LOOK: i64 = 13;
const RN_EMPTY: i64 = 14;
const RN_NAMED_BACKREF: i64 = 15;
const RN_WORDS: i64 = 16;

// What follows a part of the pattern, see ReNext.
const RK_SEQ: i64 = 0;       // a: sequence, b: how many of its parts are done
const RK_GROUP_END: i64 = 1; // a: capture, b: where the group began
const RK_REPEAT: i64 = 2;    // a: repeat, b: rounds with this one, c: where it began
const RK_LOOK_END: i64 = 3;  // b: its RB_LOOK in es.re_undo

// What to do when the match can't go on, see ReUndo.
const RB_CAP: i64 = 0;    // a: capture; put back its range, pos to k, and look further
const RB_GO: i64 = 1;     // go on with k at pos
const RB_ALT: i64 = 2;    // a: the arm to try at pos
const RB_ROUND: i64 = 3;  // a: lazy repeat to enter once more; its rounds are below
const RB_GREEDY: i64 = 4; // a: repeat of one character to end one earlier; its lowest end is below
const RB_LAZY: i64 = 5;   // a: repeat of one character to end one later; its rounds are below
const RB_LOOK: i64 = 6;   // a: lookaround that found nothing; what was around it is below

const RE_CLASS_BITS: i64 = 7; // where a class keeps a bit for each ASCII character, for re_mask

const RQ_GREEDY: i64 = 1;
const RQ_ONE: i64 = 2; // repeats one character, whose group may be a capture

const RE_STEP_LIMIT: i64 = 30000000;
// A long text takes more steps without being a runaway.
const RE_STEPS_PER_UNIT: i64 = 16;
// 16 bytes each. Every host reserves at least 256M for an array.
const RE_STATE_LIMIT: i64 = 14000000;
const RE_STATE_KEEP: i64 = 250000;
const RE_NO_ROOM: i64 = -2;

// Program record layout in es.re_progs (stride 8):
// root, ncap, flags, names_start, first_char, meta (bit 0 = has_names, bits 1.. = fast_kind), fast_a, fast_b
const RP_STRIDE: i64 = 8;
const RP_HAS_NAMES: i32 = 1;
const RF_NONE: i64 = 0;
const RF_LIT: i64 = 1;
const RF_LIT_BOL: i64 = 2;
const RF_LIT_EOL: i64 = 3;
const RF_LIT_BOTH: i64 = 4;
const RF_ILIT: i64 = 5;
const RF_ILIT_BOL: i64 = 6;
const RF_ILIT_EOL: i64 = 7;
const RF_ILIT_BOTH: i64 = 8;
const RF_ATOM_BOL: i64 = 9;
const RF_ATOM_EOL: i64 = 10;
const RF_ATOM_BOTH: i64 = 11;

root struct RParse {
    lst: i64[>..] = [],
    vs: i64[>..] = [],   // the ranges of classes being read
    // String members of Unicode sets, separate from the single-code-point ranges.
    words: i64[>..] = [], // offsets into data, each prefixed by its code point count
    data: i64[>..] = [],
    pat: u16[>..] = [],
    pos: i64 = 0,
    ncap: i64 = 1,
    total_caps: i64 = 0,
    flags: i64 = 0,
    err: bool = false,
    msg: u8[>..] = [],
    names: i64[>..] = [],
    has_names: bool = false,
    back: bool = false,
    may_strings: bool = false, // static semantics of the last set operand
    visible: i64[>..] = [], // named captures that may participate in this alternative
}

fn rp_err(rp: RParse&, msg: const u8[:]) {
    if !rp.err { rp.err = true; rp.msg.clear(); rp.msg.append(msg); }
}
fn rp_peek(rp: const RParse&) -> i64 { if rp.pos < rp.pat.len { return rp.pat[rp.pos] as i64; } return -1; }
fn rp_at(rp: const RParse&, i: i64) -> i64 { if i < rp.pat.len { return rp.pat[i] as i64; } return -1; }
fn rp_unicode(rp: const RParse&) -> bool { return (rp.flags & (RE_UNICODE | RE_VSETS)) != 0; }

fn re_node(es: Es&, kind: i64, a: i64, b: i64, c: i64, d: i64) -> i64 {
    let id = es.re_code.len;
    es.re_code.push(kind as i32);
    es.re_code.push(a as i32);
    es.re_code.push(b as i32);
    es.re_code.push(c as i32);
    // What matches one place keeps the i, m and s flags it was read under.
    let leaf = kind == RN_CHAR || kind == RN_ANY || kind == RN_CLASS || kind == RN_BOL || kind == RN_EOL || kind == RN_WORDB || kind == RN_NWORDB || kind == RN_BACKREF || kind == RN_NAMED_BACKREF;
    if leaf { es.re_code.push(es.re_mods as i32); } else { es.re_code.push(d as i32); }
    es.re_code.push(-1);
    es.re_code.push(-1);
    if kind == RN_CLASS { re_class_ascii(es, id); }
    return id;
}
// Adds a bit for each ASCII character to a class, for re_class_match.
fn re_class_ascii(es: Es&, nd: i64) {
    let flags = es.re_code[nd + 4];
    let st = es.re_code[nd + 1];
    var bits: i32[4] = [0, 0, 0, 0];
    for i in es.re_code[nd + 2] {
        // A pattern that turned out to be wrong can have -1 here.
        for c in max(es.re_code[st + i * 2], 0)..min(es.re_code[st + i * 2 + 1], 127) + 1 { bits[c >> 5] |= 1 << (c & 31); }
    }
    if (flags & RE_ICASE) != 0 {
        // Upper and lower case letters have the same places in two words.
        let letters = (bits[2] | bits[3]) & 0x7FFFFFE;
        bits[2] |= letters;
        bits[3] |= letters;
        // Only the K sign and the long s fold to ASCII, and only in Unicode mode.
        if (flags & (RE_UNICODE | RE_VSETS)) != 0 {
            for c in "ks" {
                if re_class_search(es, nd, c as i64) == (es.re_code[nd + 3] != 0) { continue; }
                bits[2] |= 1 << (c & 31);
                bits[3] |= 1 << (c & 31);
            }
        }
    }
    for word in bits { es.re_code.push(if es.re_code[nd + 3] != 0 { ~word } else { word }); }
}
fn re_list(es: Es&, items: const i64[:]) -> i64 {
    let st = es.re_code.len;
    for x in items { es.re_code.push(x as i32); }
    return st;
}

// The part that tests the first character an item reads, or -1.
fn re_lead(es: const Es&, item: i64, back: bool) -> i64 {
    var nd = item;
    loop {
        let k = es.re_code[nd];
        if k == RN_GROUP { nd = es.re_code[nd + 2]; }
        else if k == RN_SEQ { nd = es.re_code[es.re_code[nd + 1] + (if back { es.re_code[nd + 2] - 1 } else { 0 })]; }
        else if k == RN_REPEAT && es.re_code[nd + 1] > 0 { nd = es.re_code[nd + 4]; }
        else { return if re_is_single(es, nd) { nd } else { -1 }; }
    }
}
// The matcher reads arms, pairs of a lead and an item up to an item of -1.
fn re_alt(es: Es&, items: const i64[:], back: bool) -> i64 {
    let l = re_list(es, items);
    let arms = es.re_code.len;
    for x in items {
        let lead = re_lead(es, x, back);
        es.re_code.push(lead as i32);
        es.re_code.push(x as i32);
    }
    es.re_code.push(-1);
    es.re_code.push(-1);
    return re_node(es, RN_ALT, l, items.len, 0, arms);
}

// Count capturing groups up-front (for backreference disambiguation).
fn rp_count_groups(rp: RParse&) {
    var i: i64 = 0;
    var class_depth: i64 = 0;
    let vsets = (rp.flags & RE_VSETS) != 0;
    var n: i64 = 0;
    while i < rp.pat.len {
        let c = rp.pat[i] as i64;
        if c == 92 { i += 2; continue; }
        if class_depth > 0 {
            if c == 93 { class_depth -= 1; }
            else if vsets && c == 91 { class_depth += 1; }
            i += 1;
            continue;
        }
        if c == 91 { class_depth = 1; i += 1; continue; }
        if c == 40 {
            if rp_at(rp, i + 1) != 63 { n += 1; }
            else if rp_at(rp, i + 2) == 60 && rp_at(rp, i + 3) != 61 && rp_at(rp, i + 3) != 33 { n += 1; rp.has_names = true; }
        }
        i += 1;
    }
    rp.total_caps = n;
}

recursive fn rp_disjunction(es: Es&, rp: RParse&) -> i64 {
    let mark = rp.lst.len;
    let names = rp.visible.len;
    let first_cap = rp.ncap;
    let first = rp_alternative(es, rp);
    rp.lst.push(first);
    while rp_peek(rp) == 124 {
        rp.pos += 1;
        rp.visible.resize(names);
        let a = rp_alternative(es, rp);
        rp.lst.push(a);
    }
    let n = rp.lst.len - mark;
    if n == 1 { rp.lst.resize(mark); return first; }
    // A name can be reused between alternatives, but not after the group.
    rp.visible.resize(names);
    for i in first_cap..rp.names.len { if rp.names[i] >= 0 { rp.visible.push(rp.names[i]); } }
    let alt = re_alt(es, rp.lst[mark..], rp.back);
    rp.lst.resize(mark);
    return alt;
}

recursive fn rp_alternative(es: Es&, rp: RParse&) -> i64 {
    let mark = rp.lst.len;
    loop {
        let c = rp_peek(rp);
        if c < 0 || c == 124 || c == 41 || rp.err { break; }
        let t = rp_term(es, rp);
        if t >= 0 { rp.lst.push(t); }
    }
    let n = rp.lst.len - mark;
    if n == 0 { return re_node(es, RN_EMPTY, 0, 0, 0, 0); }
    if n == 1 { let x = rp.lst[mark]; rp.lst.resize(mark); return x; }
    let l = es.re_code.len;
    for i in n { es.re_code.push(rp.lst[mark + i] as i32); }
    rp.lst.resize(mark);
    return re_node(es, RN_SEQ, l, n, 0, 0);
}

fn rp_digits(rp: RParse&) -> i64 {
    var v: i64 = -1;
    while rp.pos < rp.pat.len {
        let c = rp.pat[rp.pos] as i64;
        if c < 48 || c > 57 { break; }
        if v < 0 { v = 0; }
        if v < 100000000 { v = v * 10 + (c - 48); }
        rp.pos += 1;
    }
    return v;
}

recursive fn rp_term(es: Es&, rp: RParse&) -> i64 {
    let c = rp_peek(rp);
    let cap_before = rp.ncap;
    var atom: i64 = -1;
    var quantifiable = true;
    if c == 94 { rp.pos += 1; return re_node(es, RN_BOL, 0, 0, 0, 0); }
    if c == 36 { rp.pos += 1; return re_node(es, RN_EOL, 0, 0, 0, 0); }
    // Unicode buffer assertions are independent of multiline mode.
    // Outside Unicode mode these remain identity escapes.
    if c == 92 && re_buffer_boundaries && rp_unicode(rp) {
        let d = rp_at(rp, rp.pos + 1);
        if d == 'A' || d == 'z' || d == 'Z' {
            rp.pos += 2;
            let nd = re_node(es, if d == 'A' { RN_BOL } else { RN_EOL }, d, 0, 0, 0);
            es.re_code[nd + 4] = (es.re_mods & ~RE_MULTI) as i32;
            return nd;
        }
    }
    if c == 92 && (rp_at(rp, rp.pos + 1) == 98 || rp_at(rp, rp.pos + 1) == 66) {
        let b = rp_at(rp, rp.pos + 1) == 98;
        rp.pos += 2;
        if b { return re_node(es, RN_WORDB, 0, 0, 0, 0); }
        return re_node(es, RN_NWORDB, 0, 0, 0, 0);
    }
    if c == 40 {
        rp.pos += 1;
        if rp_peek(rp) == 63 {
            let d = rp_at(rp, rp.pos + 1);
            if d == 58 {
                rp.pos += 2;
                let inner = rp_disjunction(es, rp);
                if rp_peek(rp) != 41 { rp_err(rp, "Unterminated group"); return -1; }
                rp.pos += 1;
                atom = re_node(es, RN_GROUP, -1, inner, 0, 0);
            } else if d == 61 || d == 33 || (d == 60 && (rp_at(rp, rp.pos + 2) == 61 || rp_at(rp, rp.pos + 2) == 33)) {
                var behind: i64 = 0;
                var neg: i64 = 0;
                if d == 60 { behind = 1; if rp_at(rp, rp.pos + 2) == 33 { neg = 1; } rp.pos += 3; }
                else { if d == 33 { neg = 1; } rp.pos += 2; }
                let back = rp.back;
                rp.back = behind != 0;
                let inner = rp_disjunction(es, rp);
                rp.back = back;
                if rp_peek(rp) != 41 { rp_err(rp, "Unterminated group"); return -1; }
                rp.pos += 1;
                atom = re_node(es, RN_LOOK, behind, neg, inner, 0);
                es.re_code[atom + 5] = cap_before as i32;
                es.re_code[atom + 6] = rp.ncap as i32;
                quantifiable = behind == 0 && !rp_unicode(rp);
            } else if d == 60 {
                rp.pos += 2;
                let nm = rp_group_name(es, rp);
                if nm < 0 { rp_err(rp, "Invalid capture group name"); return -1; }
                let idx = rp.ncap;
                rp.ncap += 1;
                while rp.names.len <= idx { rp.names.push(-1); }
                if rp.visible.contains(nm) { rp_err(rp, "Duplicate capture group name"); return -1; }
                rp.visible.push(nm);
                rp.names[idx] = nm;
                let inner = rp_disjunction(es, rp);
                if rp_peek(rp) != 41 { rp_err(rp, "Unterminated group"); return -1; }
                rp.pos += 1;
                atom = re_node(es, RN_GROUP, idx, inner, 0, 0);
            } else {
                rp.pos += 1;
                var on: i64 = 0;
                var off: i64 = 0;
                var dash = false;
                loop {
                    let f = rp_peek(rp);
                    if f == 58 { break; }
                    var bit: i64 = 0;
                    if f == 105 { bit = RE_ICASE; }
                    if f == 109 { bit = RE_MULTI; }
                    if f == 115 { bit = RE_DOTALL; }
                    let again = ((on | off) & bit) != 0;
                    if (f == 45 && dash) || (f != 45 && bit == 0) || again { rp_err(rp, "Invalid group"); return -1; }
                    if f == 45 { dash = true; } else if dash { off = off | bit; } else { on = on | bit; }
                    rp.pos += 1;
                }
                if dash && on == 0 && off == 0 { rp_err(rp, "Invalid group"); return -1; }
                rp.pos += 1;
                let mods = es.re_mods;
                es.re_mods = (mods | on) - ((mods | on) & off);
                let flags = rp.flags;
                rp.flags = (flags | on) - ((flags | on) & off);
                let inner = rp_disjunction(es, rp);
                rp.flags = flags;
                es.re_mods = mods;
                if rp_peek(rp) != 41 { rp_err(rp, "Invalid group"); return -1; }
                rp.pos += 1;
                atom = re_node(es, RN_GROUP, -1, inner, 0, 0);
            }
        } else {
            let idx = rp.ncap;
            rp.ncap += 1;
            while rp.names.len <= idx { rp.names.push(-1); }
            let inner = rp_disjunction(es, rp);
            if rp_peek(rp) != 41 { rp_err(rp, "Unterminated group"); return -1; }
            rp.pos += 1;
            atom = re_node(es, RN_GROUP, idx, inner, 0, 0);
        }
    } else if c == 46 {
        rp.pos += 1;
        atom = re_node(es, RN_ANY, 0, 0, 0, 0);
    } else if c == 91 {
        atom = rp_class(es, rp);
    } else if c == 92 {
        atom = rp_atom_escape(es, rp);
    } else if c == 42 || c == 43 || c == 63 {
        rp_err(rp, "Nothing to repeat");
        return -1;
    } else if (c == 123 || c == 125 || c == 93) && rp_unicode(rp) {
        rp_err(rp, "Lone quantifier brackets");
        return -1;
    } else if c == 41 {
        rp_err(rp, "Unmatched ')'");
        return -1;
    } else {
        if c == 123 {
            // Annex B permits a literal brace only when it cannot start a quantifier.
            let save = rp.pos;
            rp.pos += 1;
            let lo = rp_digits(rp);
            if rp_peek(rp) == ',' { rp.pos += 1; let _hi = rp_digits(rp); }
            if lo >= 0 && rp_peek(rp) == '}' { rp_err(rp, "Nothing to repeat"); return -1; }
            rp.pos = save;
        }
        var cp = c;
        rp.pos += 1;
        if rp_unicode(rp) && cp >= 0xD800 && cp < 0xDC00 && rp_peek(rp) >= 0xDC00 && rp_peek(rp) < 0xE000 {
            cp = ((cp - 0xD800) << 10) + (rp_peek(rp) - 0xDC00) + 0x10000;
            rp.pos += 1;
        }
        atom = re_node(es, RN_CHAR, cp, 0, 0, 0);
    }
    if atom < 0 { return -1; }
    // quantifier
    let q = rp_peek(rp);
    var min: i64 = -1;
    var max: i64 = -1;
    if q == 42 { min = 0; max = -1; rp.pos += 1; }
    else if q == 43 { min = 1; max = -1; rp.pos += 1; }
    else if q == 63 { min = 0; max = 1; rp.pos += 1; }
    else if q == 123 {
        let save = rp.pos;
        rp.pos += 1;
        let lo = rp_digits(rp);
        var ok = lo >= 0;
        var hi = lo;
        if ok && rp_peek(rp) == 44 {
            rp.pos += 1;
            hi = rp_digits(rp);
            if hi < 0 { hi = -1; }
        }
        if ok && rp_peek(rp) == 125 {
            rp.pos += 1;
            min = lo;
            max = hi;
            if max >= 0 && max < min { rp_err(rp, "numbers out of order in {} quantifier"); return -1; }
        } else {
            rp.pos = save;
            if rp_unicode(rp) { rp_err(rp, "Incomplete quantifier"); return -1; }
        }
    }
    if min < 0 { return atom; }
    if !quantifiable { rp_err(rp, "Invalid quantifier"); return -1; }
    var how = RQ_GREEDY;
    if rp_peek(rp) == 63 { how = 0; rp.pos += 1; }
    let body = if es.re_code[atom] == RN_GROUP { es.re_code[atom + 2] as i64 } else { atom };
    if re_is_single(es, body) { how |= RQ_ONE; }
    let r = re_node(es, RN_REPEAT, min, max, how, atom);
    es.re_code[r + 5] = cap_before as i32;
    es.re_code[r + 6] = rp.ncap as i32;
    return r;
}

fn unicode_member(ranges: i64[>..]&, key: const u8[:], c: i64) -> bool {
    if ranges.len == 0 { let _ok = add_property_ranges(key, ranges); }
    var lo: i64 = 0;
    var hi = ranges.len / 2;
    while lo < hi {
        let mid = (lo + hi) / 2;
        if ranges[mid * 2 + 1] < c { lo = mid + 1; }
        else { hi = mid; }
    }
    return lo * 2 < ranges.len && ranges[lo * 2] <= c;
}
fn rp_group_name(es: Es&, rp: RParse&) -> i64 {
    var name: u16[>..] = [];
    var start: i64[>..] = [];
    var part: i64[>..] = [];
    while rp.pos < rp.pat.len && rp_peek(rp) != '>' {
        var c = rp_peek(rp);
        rp.pos += 1;
        if c == 92 {
            if rp_peek(rp) != 'u' { return -1; }
            // Group identifiers use Unicode escapes even in a legacy pattern.
            let flags = rp.flags;
            rp.flags |= RE_UNICODE;
            c = rp_char_escape(rp, false);
            rp.flags = flags;
            if rp.err { return -1; }
        } else if c >= 0xd800 && c < 0xdc00 && rp_peek(rp) >= 0xdc00 && rp_peek(rp) < 0xe000 {
            c = ((c - 0xd800) << 10) + rp_peek(rp) - 0xdc00 + 0x10000;
            rp.pos += 1;
        }
        if c < 128 {
            if c == 92 || (!id_start(c) && (name.len == 0 || !id_part(c))) { return -1; }
        } else if name.len == 0 {
            if !unicode_member(start, "ID_Start", c) { return -1; }
        } else if c != 0x200c && c != 0x200d && !unicode_member(part, "ID_Continue", c) { return -1; }
        push_cp(name, c);
    }
    if rp.pos >= rp.pat.len || name.len == 0 { return -1; }
    rp.pos += 1;
    return atom_units(es, name[..]);
}

fn rp_hex(rp: RParse&, n: i64) -> i64 {
    var v: i64 = 0;
    for i in n {
        let c = rp_at(rp, rp.pos + i);
        let d = digit_val(c);
        if c < 0 || d < 0 || d > 15 { return -1; }
        v = v * 16 + d;
    }
    rp.pos += n;
    return v;
}

// Parse the escape after a backslash that denotes a single character; returns code point or -1.
fn rp_char_escape(rp: RParse&, in_class: bool) -> i64 {
    let c = rp_peek(rp);
    rp.pos += 1;
    if c == 110 { return 10; }
    if c == 114 { return 13; }
    if c == 116 { return 9; }
    if c == 118 { return 11; }
    if c == 102 { return 12; }
    if c == 48 && !(rp_peek(rp) >= 48 && rp_peek(rp) <= 57) { return 0; }
    if c == 98 && in_class { return 8; }
    if c == 99 {
        let d = rp_peek(rp);
        if (d >= 65 && d <= 90) || (d >= 97 && d <= 122) { rp.pos += 1; return d % 32; }
        if in_class && ((d >= 48 && d <= 57) || d == 95) && !rp_unicode(rp) { rp.pos += 1; return d % 32; }
        if rp_unicode(rp) { rp_err(rp, "Invalid control escape"); }
        rp.pos -= 1;
        return 92;
    }
    if c == 120 {
        let v = rp_hex(rp, 2);
        if v >= 0 { return v; }
        if rp_unicode(rp) { rp_err(rp, "Invalid escape"); }
        return 120;
    }
    if c == 117 {
        if rp_peek(rp) == 123 && rp_unicode(rp) {
            rp.pos += 1;
            var v: i64 = 0;
            var n: i64 = 0;
            while rp_peek(rp) >= 0 && rp_peek(rp) != 125 {
                let d = digit_val(rp_peek(rp));
                if d < 0 || d > 15 { rp_err(rp, "Invalid Unicode escape"); return 0; }
                v = v * 16 + d;
                if v > 0x10ffff { rp_err(rp, "Invalid Unicode escape"); return 0; }
                n += 1;
                rp.pos += 1;
            }
            if rp_peek(rp) != 125 || n == 0 || v > 0x10FFFF { rp_err(rp, "Invalid Unicode escape"); return 0; }
            rp.pos += 1;
            return v;
        }
        let v = rp_hex(rp, 4);
        if v >= 0 {
            if rp_unicode(rp) && v >= 0xD800 && v < 0xDC00 && rp_peek(rp) == 92 && rp_at(rp, rp.pos + 1) == 117 {
                let save = rp.pos;
                rp.pos += 2;
                let w = rp_hex(rp, 4);
                if w >= 0xDC00 && w < 0xE000 { return ((v - 0xD800) << 10) + (w - 0xDC00) + 0x10000; }
                rp.pos = save;
            }
            return v;
        }
        if rp_unicode(rp) { rp_err(rp, "Invalid Unicode escape"); }
        return 117;
    }
    if c >= 48 && c <= 55 && !rp_unicode(rp) {
        // legacy octal
        var v = c - 48;
        if rp_peek(rp) >= 48 && rp_peek(rp) <= 55 { v = v * 8 + rp_peek(rp) - 48; rp.pos += 1;
            if v < 32 && rp_peek(rp) >= 48 && rp_peek(rp) <= 55 { v = v * 8 + rp_peek(rp) - 48; rp.pos += 1; } }
        return v;
    }
    if rp_unicode(rp) {
        let syntax = c == 94 || c == 36 || c == 92 || c == 46 || c == 42 || c == 43 || c == 63 || c == 40 || c == 41 || c == 91 || c == 93 || c == 123 || c == 125 || c == 124 || c == 47 || (in_class && c == 45);
        if !syntax { rp_err(rp, "Invalid escape"); }
    }
    if c < 0 { rp_err(rp, "\\ at end of pattern"); return 92; }
    if c >= 0xD800 && c < 0xDC00 && rp_unicode(rp) && rp_peek(rp) >= 0xDC00 && rp_peek(rp) < 0xE000 {
        let d = rp_peek(rp);
        rp.pos += 1;
        return ((c - 0xD800) << 10) + (d - 0xDC00) + 0x10000;
    }
    return c;
}

// Append predefined class ranges.
fn add_ranges_d(r: i64[>..]&) { r.push(48); r.push(57); }
fn add_ranges_w(r: i64[>..]&) { r.push(48); r.push(57); r.push(65); r.push(90); r.push(95); r.push(95); r.push(97); r.push(122); }
fn add_ranges_s(r: i64[>..]&) {
    r.push(9); r.push(13); r.push(32); r.push(32); r.push(0xA0); r.push(0xA0); r.push(0x1680); r.push(0x1680);
    r.push(0x2000); r.push(0x200A); r.push(0x2028); r.push(0x2029); r.push(0x202F); r.push(0x202F);
    r.push(0x205F); r.push(0x205F); r.push(0x3000); r.push(0x3000); r.push(0xFEFF); r.push(0xFEFF);
}
fn sort_ranges(r: i64[>..]&) {
    // insertion sort on pairs
    let n = r.len / 2;
    var i: i64 = 1;
    while i < n {
        let lo = r[i * 2];
        let hi = r[i * 2 + 1];
        var j = i - 1;
        while j >= 0 && r[j * 2] > lo { r[j * 2 + 2] = r[j * 2]; r[j * 2 + 3] = r[j * 2 + 1]; j -= 1; }
        r[j * 2 + 2] = lo;
        r[j * 2 + 3] = hi;
        i += 1;
    }
}
fn negate_ranges(src: const i64[:], out: i64[>..]&) {
    var tmp: i64[>..] = [];
    tmp.append(src);
    sort_ranges(tmp);
    var next: i64 = 0;
    var i: i64 = 0;
    while i < tmp.len {
        let lo = tmp[i];
        let hi = tmp[i + 1];
        if lo > next { out.push(next); out.push(lo - 1); }
        if hi + 1 > next { next = hi + 1; }
        i += 2;
    }
    if next <= 0x10FFFF { out.push(next); out.push(0x10FFFF); }
}
fn prop_digit(c: u8) -> i64 {
    if c >= 'A' && c <= 'Z' { return (c - 'A') as i64; }
    if c >= 'a' && c <= 'z' { return (c - 'a') as i64 + 26; }
    if c >= '0' && c <= '9' { return (c - '0') as i64 + 52; }
    if c == '-' { return 62; }
    return 63;
}
// Adds the code points of a Unicode property; `name` is as in es_unicode_props.
fn add_property_ranges(name: const u8[:], r: i64[>..]&) -> bool {
    let t = unicode_props();
    var i: i64 = 0;
    while i < t.len {
        var found = false;
        loop {
            let st = i;
            while t[i] != ',' && t[i] != ':' { i += 1; }
            if t[st..i] == name { found = true; }
            i += 1;
            if t[i - 1] == ':' { break; }
        }
        if !found { while t[i] != ';' { i += 1; } i += 1; continue; }
        var at: i64 = 0;
        var first = true;
        while t[i] != ';' {
            var n: i64 = 0;
            var sh: i64 = 1;
            loop {
                let d = prop_digit(t[i]);
                i += 1;
                n += (d & 31) * sh;
                sh = sh * 32;
                if d < 32 { break; }
            }
            at += n;
            r.push(at);
            if !first { at += 1; }
            first = !first;
        }
        return true;
    }
    return false;
}

// \p{Name} or \P{Name}; pos is after 'p'/'P'. Appends ranges (possibly negated).
fn emoji_num(data: const u8[:], start: i64) -> i64, i64 {
    var n: i64 = 0;
    var shift: i64 = 0;
    var i = start;
    loop {
        let d = prop_digit(data[i]);
        i += 1;
        n |= (d & 31) << shift;
        if d < 32 { return n, i; }
        shift += 5;
    }
}
// The generated tables store code point ranges followed by prefix-compressed
// strings. Decode only the properties used by the pattern.
fn emoji_set(rp: RParse&, r: i64[>..]&, data: const u8[:]) {
    let count, first = emoji_num(data, 0);
    var pos = first;
    for _i in count {
        let cp, next = emoji_num(data, pos);
        let delta, end = emoji_num(data, next);
        r.push(cp); r.push(cp + delta);
        pos = end;
    }
    var prev: i64 = 0;
    while pos < data.len {
        let shared, next = emoji_num(data, pos);
        let added, end = emoji_num(data, next);
        pos = end;
        let at = rp.data.len;
        rp.words.push(at);
        rp.data.push(shared + added);
        for i in shared { rp.data.push(rp.data[prev + 1 + i]); }
        for _i in added {
            let cp, after = emoji_num(data, pos);
            rp.data.push(cp);
            pos = after;
        }
        prev = at;
    }
}
fn rp_property(rp: RParse&, neg: bool, r: i64[>..]&) {
    if rp_peek(rp) != 123 { rp_err(rp, "Invalid property name"); return; }
    rp.pos += 1;
    var name: u8[>..] = [];
    while rp_peek(rp) >= 0 && rp_peek(rp) != 125 {
        if rp_peek(rp) > 127 { rp_err(rp, "Invalid property name"); return; }
        name.push(rp_peek(rp) as! u8);
        rp.pos += 1;
    }
    if rp_peek(rp) != 125 { rp_err(rp, "Invalid property name"); return; }
    rp.pos += 1;
    if !neg && (rp.flags & RE_VSETS) != 0 {
        let all = name[..] == "RGI_Emoji";
        let mark = rp.words.len;
        if all || name[..] == "Basic_Emoji" { emoji_set(rp, r, data_basic_emoji()); }
        if all || name[..] == "Emoji_Keycap_Sequence" { emoji_set(rp, r, data_emoji_keycap()); }
        if all || name[..] == "RGI_Emoji_Modifier_Sequence" { emoji_set(rp, r, data_rgi_modifier()); }
        if all || name[..] == "RGI_Emoji_Flag_Sequence" { emoji_set(rp, r, data_rgi_flag()); }
        if all || name[..] == "RGI_Emoji_Tag_Sequence" { emoji_set(rp, r, data_rgi_tag()); }
        if all || name[..] == "RGI_Emoji_ZWJ_Sequence" { emoji_set(rp, r, data_rgi_zwj()); }
        if rp.words.len != mark { return; }
    }
    var st: i64 = 0;
    for c, i in name { if c == '=' { st = i; } }
    var tmp: i64[>..] = [];
    var key: u8[>..] = [];
    if st == 0 { key.append(name[..]); }
    else if name[..st] == "General_Category" || name[..st] == "gc" { key.append(name[st + 1..]); }
    else if name[..st] == "Script" || name[..st] == "sc" { key.append("sc"); key.append(name[st..]); }
    else if name[..st] == "Script_Extensions" || name[..st] == "scx" { key.append("scx"); key.append(name[st..]); }
    if (st == 0 && name.contains('=')) || !add_property_ranges(key[..], tmp) { rp_err(rp, "Invalid property name"); return; }
    if neg && (rp.flags & (RE_VSETS | RE_ICASE)) == (RE_VSETS | RE_ICASE) { vs_fold(tmp); }
    if neg { negate_ranges(tmp[..], r); } else { r.append(tmp[..]); }
}

// Class escape inside or outside []: \d \D \w \W \s \S \p \P. Returns true if handled.
fn rp_class_escape(rp: RParse&, c: i64, r: i64[>..]&) -> bool {
    if c == 100 || c == 68 || c == 119 || c == 87 || c == 115 || c == 83 {
        var tmp: i64[>..] = [];
        if c == 100 || c == 68 { add_ranges_d(tmp); }
        if c == 119 || c == 87 {
            add_ranges_w(tmp);
            // Long s and Kelvin sign fold to ASCII under Unicode ignoreCase.
            if rp_unicode(rp) && (rp.flags & RE_ICASE) != 0 {
                tmp.push(0x17f); tmp.push(0x17f);
                tmp.push(0x212a); tmp.push(0x212a);
            }
        }
        if c == 115 || c == 83 { add_ranges_s(tmp); }
        if c == 68 || c == 87 || c == 83 { negate_ranges(tmp[..], r); } else { r.append(tmp[..]); }
        rp.pos += 1;
        return true;
    }
    if (c == 112 || c == 80) && rp_unicode(rp) {
        rp.pos += 1;
        rp_property(rp, c == 80, r);
        return true;
    }
    return false;
}

// Sets of characters, for classes with the v flag: ranges in order, apart.
fn vs_tidy(r: i64[>..]&) {
    var i: i64 = 2;
    while i < r.len {
        let lo = r[i];
        let hi = r[i + 1];
        var j = i - 2;
        while j >= 0 && r[j] > lo { r[j + 2] = r[j]; r[j + 3] = r[j + 1]; j -= 2; }
        r[j + 2] = lo; r[j + 3] = hi;
        i += 2;
    }
    var n: i64 = 0;
    i = 0;
    while i < r.len {
        if n > 0 && r[i] <= r[n - 1] + 1 { if r[i + 1] > r[n - 1] { r[n - 1] = r[i + 1]; } }
        else { r[n] = r[i]; r[n + 1] = r[i + 1]; n += 2; }
        i += 2;
    }
    r.resize(n, 0);
}
fn vs_not(a: i64[>..]&, r: i64[>..]&) {
    vs_tidy(a);
    var at: i64 = 0;
    var i: i64 = 0;
    while i < a.len {
        if a[i] > at { r.push(at); r.push(a[i] - 1); }
        at = a[i + 1] + 1;
        i += 2;
    }
    if at <= 0x10FFFF { r.push(at); r.push(0x10FFFF); }
}
fn vs_and(a: i64[>..]&, b: i64[>..]&) {
    vs_tidy(a); vs_tidy(b);
    var r: i64[>..] = [];
    var i: i64 = 0;
    var j: i64 = 0;
    while i < a.len && j < b.len {
        let lo = max(a[i], b[j]);
        let hi = min(a[i + 1], b[j + 1]);
        if lo <= hi { r.push(lo); r.push(hi); }
        if a[i + 1] < b[j + 1] { i += 2; } else { j += 2; }
    }
    a.clear();
    a.append(r[..]);
}
// Is c one that stands for nothing by itself in such a class?
fn vs_syntax(c: i64) -> bool { return c == '(' || c == ')' || c == '[' || c == ']' || c == '{' || c == '}' || c == '/' || c == '-' || c == '|'; }
fn vs_double(c: i64) -> bool { return c == '&' || c == '!' || c == '#' || c == '$' || c == '%' || c == '*' || c == '+' || c == ',' || c == '.' || c == ':' || c == ';' || c == '<' || c == '=' || c == '>' || c == '?' || c == '@' || c == '^' || c == '`' || c == '~'; }
fn vs_char(rp: RParse&) -> i64 {
    let c = rp_peek(rp);
    if c == 92 {
        rp.pos += 1;
        let d = rp_peek(rp);
        if d == 45 || (vs_double(d) && d != '$' && d != '^') { rp.pos += 1; return d; }
        return rp_char_escape(rp, true);
    }
    if vs_syntax(c) || (vs_double(c) && rp_at(rp, rp.pos + 1) == c) { rp_err(rp, "Invalid character in character class"); return -1; }
    rp.pos += 1;
    if c >= 0xD800 && c < 0xDC00 && rp_peek(rp) >= 0xDC00 && rp_peek(rp) < 0xE000 {
        let lo = rp_peek(rp);
        rp.pos += 1;
        return ((c - 0xD800) << 10) + (lo - 0xDC00) + 0x10000;
    }
    return c;
}
// A v-mode set operation must see entire simple-fold classes before
// taking a complement, intersection or difference. Ordinary unions can
// still fold at match time. Walk the sorted fold table instead of every
// scalar in large Unicode property ranges.
fn vs_fold(r: i64[>..]&) {
    vs_tidy(r);
    let end = r.len;
    if end == 0 { return; }
    if end == 2 && r[0] == r[1] {
        let c = r[0];
        var other = fold_next(c);
        while other != c { r.push(other); r.push(other); other = fold_next(other); }
        return;
    }
    let table = fold_next();
    var range = 0;
    for i in table.len / 6 {
        let c = case_number(table, i * 6);
        while range < end && r[range + 1] < c { range += 2; }
        if range == end { break; }
        if c < r[range] { continue; }
        var other = case_number(table, i * 6 + 3);
        while other != c {
            if other < r[range] || other > r[range + 1] {
                r.push(other); r.push(other);
            }
            other = fold_next(other);
        }
    }
}
// The set from mark on, without or only with what is in the one from m2 on.
fn vs_combine(rp: RParse&, mark: i64, m2: i64, without: bool) {
    var a: i64[>..] = [];
    var b: i64[>..] = [];
    if mark < m2 { a.append(rp.vs[mark..m2]); }
    if m2 < rp.vs.len { b.append(rp.vs[m2..rp.vs.len]); }
    if (rp.flags & RE_ICASE) != 0 { vs_fold(a); vs_fold(b); }
    if without { var nb: i64[>..] = []; vs_not(b, nb); vs_and(a, nb); } else { vs_and(a, b); }
    rp.vs.resize(mark, 0);
    rp.vs.append(a[..]);
}
fn vs_flip(rp: RParse&, mark: i64) {
    var a: i64[>..] = [];
    var r: i64[>..] = [];
    if mark < rp.vs.len { a.append(rp.vs[mark..rp.vs.len]); }
    if (rp.flags & RE_ICASE) != 0 { vs_fold(a); }
    vs_not(a, r);
    rp.vs.resize(mark, 0);
    rp.vs.append(r[..]);
}
fn vs_escape(rp: RParse&, d: i64) -> bool {
    var r: i64[>..] = [];
    if !rp_class_escape(rp, d, r) { return false; }
    rp.vs.append(r[..]);
    return true;
}
// One thing in a class: whether it was a single character.
recursive fn vs_operand(rp: RParse&) -> bool {
    rp.may_strings = false;
    let c = rp_peek(rp);
    if c == '[' { rp.pos += 1; vs_set(rp); return false; }
    if c == 92 {
        let d = rp_at(rp, rp.pos + 1);
        if d == 'q' && rp_at(rp, rp.pos + 2) == '{' {
            rp.pos += 3;
            loop {
                let at = rp.data.len;
                rp.data.push(0);
                while rp_peek(rp) != '|' && rp_peek(rp) != '}' {
                    if rp_peek(rp) < 0 { rp_err(rp, "Invalid escape"); return false; }
                    let cp = vs_char(rp);
                    if rp.err { return false; }
                    rp.data.push(cp);
                }
                let n = rp.data.len - at - 1;
                if n == 1 {
                    let x = rp.data[at + 1];
                    rp.vs.push(x); rp.vs.push(x);
                    rp.data.resize(at);
                } else {
                    rp.may_strings = true;
                    rp.data[at] = n;
                    rp.words.push(at);
                }
                let last = rp_peek(rp) == '}';
                rp.pos += 1;
                if last { break; }
            }
            return false;
        }
        rp.pos += 1;
        let before = rp.words.len;
        if vs_escape(rp, d) { rp.may_strings = rp.words.len != before; return false; }
        rp.pos -= 1;
    }
    let x = vs_char(rp);
    rp.vs.push(x); rp.vs.push(x);
    return true;
}
fn vs_same(rp: const RParse&, a: i64, b: i64) -> bool {
    if rp.data[a] != rp.data[b] { return false; }
    for i in rp.data[a] {
        let x = rp.data[a + 1 + i];
        let y = rp.data[b + 1 + i];
        if x != y && ((rp.flags & RE_ICASE) == 0 || !re_equiv(x, y, true)) { return false; }
    }
    return true;
}
fn vs_words(rp: RParse&, start: i64, right: i64, without: bool) {
    var end = start;
    for i in start..right {
        var found = false;
        for j in right..rp.words.len {
            if vs_same(rp, rp.words[i], rp.words[j]) { found = true; break; }
        }
        if found != without { rp.words[end] = rp.words[i]; end += 1; }
    }
    rp.words.resize(end);
}
// Keep each string prefix once. Edges in re_code are indexed by (parent,
// scalar), with a linked list for collisions. Zero denotes the trie root.
fn vs_key(c: i64, flags: i64) -> i64 {
    if (flags & RE_ICASE) == 0 { return c; }
    var key = c;
    var x = fold_next(c);
    while x != c { if x < key { key = x; } x = fold_next(x); }
    return key;
}
fn vs_bucket(base: i64, count: i64, parent: i64, cp: i64) -> i64 {
    return base + (parent * 65537 + cp) % count;
}
fn vs_edge(es: const Es&, bucket: i64, parent: i64, cp: i64) -> i64 {
    var p = es.re_code[bucket] as i64;
    while p > 0 {
        if es.re_code[p] == parent && es.re_code[p + 1] == cp { return p; }
        p = es.re_code[p + 2];
    }
    return 0;
}
fn vs_node(es: Es&, rp: const RParse&, ranges: const i64[:]) -> i64 {
    if rp.words.len == 0 {
        let st = re_list(es, ranges);
        return re_node(es, RN_CLASS, st, ranges.len / 2, 0, 0);
    }
    var choices: i64[>..] = [];
    var count: i64 = 0;
    var empty = false;
    for at in rp.words { count += rp.data[at]; }
    let base = es.re_code.len;
    for _i in count { es.re_code.push(0); }
    for at in rp.words {
        let n = rp.data[at];
        if n == 0 { empty = true; continue; }
        var parent: i64 = 0;
        for i in n {
            let index = if rp.back { at + n - i } else { at + 1 + i };
            let cp = vs_key(rp.data[index], rp.flags);
            let slot = vs_bucket(base, count, parent, cp);
            var p = vs_edge(es, slot, parent, cp);
            if p == 0 {
                p = es.re_code.len;
                es.re_code.push(parent as i32);
                es.re_code.push(cp as i32);
                es.re_code.push(es.re_code[slot]);
                es.re_code.push(0);
                es.re_code[slot] = p as i32;
            }
            parent = p;
        }
        es.re_code[parent + 3] = 1;
    }
    if count > 0 { choices.push(re_node(es, RN_WORDS, base, count, rp.flags, 0)); }
    if ranges.len > 0 {
        let st = re_list(es, ranges);
        choices.push(re_node(es, RN_CLASS, st, ranges.len / 2, 0, 0));
    }
    if empty { choices.push(re_node(es, RN_EMPTY, 0, 0, 0, 0)); }
    if choices.len == 1 { return choices[0]; }
    return re_alt(es, choices[..], rp.back);
}
// A class, after its opening bracket: its ranges go on rp.vs.
recursive fn vs_set(rp: RParse&) {
    var neg = false;
    if rp_peek(rp) == 94 { neg = true; rp.pos += 1; }
    let mark = rp.vs.len;
    let words = rp.words.len;
    var may = false;
    var first = true;
    var op: i64 = 0;   // '&' or '-' once one was seen; 1 for a union
    while !rp.err {
        let c = rp_peek(rp);
        if c < 0 { rp_err(rp, "Unterminated character class"); return; }
        if c == 93 { rp.pos += 1; break; }
        if !first && (c == '&' || c == '-') && rp_at(rp, rp.pos + 1) == c {
            if op != 0 && op != c { rp_err(rp, "Invalid set operation in character class"); return; }
            op = c;
            rp.pos += 2;
            if rp_peek(rp) == '&' { rp_err(rp, "Invalid character in character class"); return; }
            let m2 = rp.vs.len;
            let right = rp.words.len;
            let _one = vs_operand(rp);
            // Subtraction inherits the left operand, intersection requires both.
            if c == '&' { may = may && rp.may_strings; }
            vs_words(rp, words, right, c == '-');
            vs_combine(rp, mark, m2, c == '-');
            continue;
        }
        if op == '&' || op == '-' { rp_err(rp, "Invalid set operation in character class"); return; }
        if !first { op = 1; }
        let one = vs_operand(rp);
        may = may || rp.may_strings;
        if one && rp_peek(rp) == '-' && rp_at(rp, rp.pos + 1) != '-' {
            rp.pos += 1;
            let hi = vs_char(rp);
            let at = rp.vs.len - 1;
            if hi < rp.vs[at] { rp_err(rp, "Range out of order in character class"); return; }
            rp.vs[at] = hi;
            op = 1;
        }
        first = false;
    }
    rp.may_strings = may;
    if neg {
        if may { rp_err(rp, "Negated class may contain strings"); return; }
        vs_flip(rp, mark);
    }
}

fn rp_class(es: Es&, rp: RParse&) -> i64 {
    rp.pos += 1;
    if (rp.flags & RE_VSETS) != 0 {
        rp.vs.clear(); rp.words.clear(); rp.data.clear();
        vs_set(rp);
        if rp.err { return -1; }
        // Membership uses binary search, including for simple unions.
        vs_tidy(rp.vs);
        return vs_node(es, rp, rp.vs[..]);
    }
    var neg: i64 = 0;
    if rp_peek(rp) == 94 { neg = 1; rp.pos += 1; }
    var r: i64[>..] = [];
    loop {
        let c = rp_peek(rp);
        if c < 0 { rp_err(rp, "Unterminated character class"); return -1; }
        if c == 93 { rp.pos += 1; break; }
        // nested class (v flag) — treat [ literally otherwise
        var lo: i64 = -1;
        if c == 92 {
            rp.pos += 1;
            let d = rp_peek(rp);
            if rp_class_escape(rp, d, r) {
                if rp_unicode(rp) && rp_peek(rp) == '-' && rp_at(rp, rp.pos + 1) != ']' { rp_err(rp, "Invalid class range"); return -1; }
                continue;
            }
            if d == 45 { rp.pos += 1; lo = 45; }
            else { lo = rp_char_escape(rp, true); }
        } else {
            rp.pos += 1;
            lo = c;
            if rp_unicode(rp) && c >= 0xD800 && c < 0xDC00 && rp_peek(rp) >= 0xDC00 && rp_peek(rp) < 0xE000 {
                lo = ((c - 0xD800) << 10) + (rp_peek(rp) - 0xDC00) + 0x10000;
                rp.pos += 1;
            }
        }
        if rp_peek(rp) == 45 && rp_at(rp, rp.pos + 1) != 93 && rp_at(rp, rp.pos + 1) >= 0 {
            let save = rp.pos;
            rp.pos += 1;
            var hi: i64 = -1;
            let e = rp_peek(rp);
            if e == 92 {
                rp.pos += 1;
                let d = rp_peek(rp);
                var tmp: i64[>..] = [];
                if rp_class_escape(rp, d, tmp) {
                    if rp_unicode(rp) { rp_err(rp, "Invalid class range"); return -1; }
                    // [a-\d]: literal '-' in annex B
                    r.push(lo); r.push(lo); r.push(45); r.push(45);
                    r.append(tmp[..]);
                    continue;
                }
                hi = rp_char_escape(rp, true);
            } else {
                rp.pos += 1;
                hi = e;
                if rp_unicode(rp) && e >= 0xD800 && e < 0xDC00 && rp_peek(rp) >= 0xDC00 && rp_peek(rp) < 0xE000 {
                    hi = ((e - 0xD800) << 10) + (rp_peek(rp) - 0xDC00) + 0x10000;
                    rp.pos += 1;
                }
            }
            if hi < lo { rp_err(rp, "Range out of order in character class"); return -1; }
            let _s = save;
            r.push(lo); r.push(hi);
            continue;
        }
        r.push(lo); r.push(lo);
    }
    vs_tidy(r);
    let st = re_list(es, r[..]);
    return re_node(es, RN_CLASS, st, r.len / 2, neg, 0);
}

fn rp_atom_escape(es: Es&, rp: RParse&) -> i64 {
    rp.pos += 1;
    let c = rp_peek(rp);
    var r: i64[>..] = [];
    rp.words.clear(); rp.data.clear();
    if rp_class_escape(rp, c, r) {
        vs_tidy(r);
        if rp.words.len > 0 { return vs_node(es, rp, r[..]); }
        let st = re_list(es, r[..]);
        return re_node(es, RN_CLASS, st, r.len / 2, 0, 0);
    }
    if c >= 49 && c <= 57 {
        let save = rp.pos;
        let n = rp_digits(rp);
        if n <= rp.total_caps || rp_unicode(rp) {
            if n > rp.total_caps { rp_err(rp, "Invalid escape"); return -1; }
            return re_node(es, RN_BACKREF, n, 0, 0, 0);
        }
        rp.pos = save;
        if c >= 56 { rp.pos += 1; return re_node(es, RN_CHAR, c, 0, 0, 0); }
    }
    if c == 107 && (rp.has_names || rp_unicode(rp)) {
        rp.pos += 1;
        if rp_peek(rp) != 60 { rp_err(rp, "Invalid named reference"); return -1; }
        rp.pos += 1;
        let name = rp_group_name(es, rp);
        if name < 0 { rp_err(rp, "Invalid named reference"); return -1; }
        return re_node(es, RN_NAMED_BACKREF, name, 0, 0, 0);
    }
    let cp = rp_char_escape(rp, false);
    return re_node(es, RN_CHAR, cp, 0, 0, 0);
}

fn re_unwrap_nc(es: const Es&, nd: i64) -> i64 {
    var cur = nd;
    while es.re_code[cur] == RN_GROUP && es.re_code[cur + 1] < 0 { cur = es.re_code[cur + 2]; }
    return cur;
}

// Compile pattern; returns program index (into re_progs / RP_STRIDE) or -1 with error message in es.buf.
fn re_compile(es: Es&, src: i64, flags: i64) -> i64 {
    let key = (src as u64) * 1024 + (flags as u64);
    let cached = es.re_prog_cache.get(key);
    if cached { return cached; }
    var rp = RParse {};
    for u in str_units(es, src) { rp.pat.push(u); }
    rp.flags = flags;
    rp.names.push(-1);
    rp_count_groups(rp);
    let code_mark = es.re_code.len;
    es.re_mods = flags;
    let root = rp_disjunction(es, rp);
    if !rp.err && rp.pos < rp.pat.len { rp_err(rp, "Unmatched ')'"); }
    if !rp.err {
        while rp.names.len < rp.ncap { rp.names.push(-1); }
        // resolve named backrefs: walk nodes created in this compile
        if (rp.has_names || rp_unicode(rp)) && !re_fix_named(es, root, rp.names[..]) {
            rp_err(rp, "Invalid named capture referenced");
        }
    }
    if rp.err {
        let flag_text = re_flags_string(es, flags);
        es.buf.clear();
        es.buf.append("Invalid regular expression: /");
        str_utf8(es, src, es.buf);
        es.buf.push('/');
        str_utf8(es, flag_text, es.buf);
        es.buf.append(": ");
        es.buf.append(rp.msg[..]);
        es.re_code.resize(code_mark);
        return -1;
    }
    let names_start = re_list(es, rp.names[..]);
    var first = re_first_char(es, root);
    // A unit search could land inside a pair. Use the code point path instead.
    if (flags & (RE_UNICODE | RE_VSETS)) != 0 && first >= 0xDC00 && first < 0xE000 { first = -1; }
    if first < 0 { first = re_start_hint(es, root); }
    var fast_kind: i64 = RF_NONE;
    var fast_a: i64 = 0;
    var fast_b: i64 = 0;
    if rp.ncap == 1 {
        let uni = (flags & (RE_UNICODE | RE_VSETS)) != 0;
        let top = re_unwrap_nc(es, root);
        let tk = es.re_code[top];
        if tk == RN_CHAR {
            let cp: i64 = es.re_code[top + 1];
            let ic = (es.re_code[top + 4] & RE_ICASE) != 0;
            if !ic {
                if (!uni && cp >= 0 && cp < 0x10000) || (uni && ((cp >= 0 && cp < 0xD800) || (cp >= 0xE000 && cp < 0x10000))) {
                    fast_a = es.re_code.len;
                    es.re_code.push(cp as i32);
                    fast_b = 1;
                    fast_kind = RF_LIT;
                }
            } else if cp >= 0 && cp < 128 && (!uni || ((cp | 32) != 'k' && (cp | 32) != 's')) {
                let is_let = (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122);
                fast_a = es.re_code.len;
                if is_let {
                    es.re_code.push(((32 << 16) | (cp | 32)) as i32);
                    fast_kind = RF_ILIT;
                } else {
                    es.re_code.push(cp as i32);
                    fast_kind = RF_LIT;
                }
                fast_b = 1;
            }
        } else if tk == RN_SEQ {
            let sl: i64 = es.re_code[top + 1];
            let sn: i64 = es.re_code[top + 2];
            var si: i64 = 0;
            var se = sn;
            var anch_s = false;
            var anch_e = false;
            if sn >= 2 {
                let first_nd = re_unwrap_nc(es, es.re_code[sl]);
                if es.re_code[first_nd] == RN_BOL && (es.re_code[first_nd + 4] & RE_MULTI) == 0 {
                    anch_s = true;
                    si = 1;
                }
            }
            if se - si >= 2 {
                let last_nd = re_unwrap_nc(es, es.re_code[sl + se - 1]);
                if es.re_code[last_nd] == RN_EOL && (es.re_code[last_nd + 4] & RE_MULTI) == 0 && es.re_code[last_nd + 1] != 'Z' {
                    anch_e = true;
                    se -= 1;
                }
            }
            let nmid = se - si;
            if nmid >= 1 {
                var all_char = true;
                var any_ic = false;
                var all_ic = true;
                var ok_exact = true;
                var ok_ic_ascii = true;
                var any_ascii_letter = false;
                for k in si..se {
                    let ch = re_unwrap_nc(es, es.re_code[sl + k]);
                    if es.re_code[ch] != RN_CHAR { all_char = false; break; }
                    let cp: i64 = es.re_code[ch + 1];
                    let ic = (es.re_code[ch + 4] & RE_ICASE) != 0;
                    if ic { any_ic = true; } else { all_ic = false; }
                    if uni {
                        if cp < 0 || cp >= 0x10000 || (cp >= 0xD800 && cp < 0xE000) { ok_exact = false; }
                    } else if cp < 0 || cp >= 0x10000 {
                        ok_exact = false;
                    }
                    if cp < 0 || cp >= 128 || (uni && ((cp | 32) == 'k' || (cp | 32) == 's')) {
                        ok_ic_ascii = false;
                    } else if (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) {
                        any_ascii_letter = true;
                    }
                }
                if all_char && ((!any_ic && ok_exact) || (all_ic && ok_ic_ascii && !any_ascii_letter)) {
                    fast_a = es.re_code.len;
                    for k in si..se {
                        let ch = re_unwrap_nc(es, es.re_code[sl + k]);
                        es.re_code.push(es.re_code[ch + 1]);
                    }
                    fast_b = nmid;
                    fast_kind = if anch_s && anch_e { RF_LIT_BOTH } else if anch_s { RF_LIT_BOL } else if anch_e { RF_LIT_EOL } else { RF_LIT };
                } else if all_char && all_ic && ok_ic_ascii {
                    fast_a = es.re_code.len;
                    for k in si..se {
                        let ch = re_unwrap_nc(es, es.re_code[sl + k]);
                        let cp: i64 = es.re_code[ch + 1];
                        let is_let = (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122);
                        let code = if is_let { (32 << 16) | (cp | 32) } else { cp };
                        es.re_code.push(code as i32);
                    }
                    fast_b = nmid;
                    fast_kind = if anch_s && anch_e { RF_ILIT_BOTH } else if anch_s { RF_ILIT_BOL } else if anch_e { RF_ILIT_EOL } else { RF_ILIT };
                } else if !uni && (anch_s || anch_e) && nmid == 1 {
                    let mid = re_unwrap_nc(es, es.re_code[sl + si]);
                    let mk = es.re_code[mid];
                    var atom_nd: i64 = -1;
                    var rep_nd: i64 = -1;
                    if mk == RN_CLASS || mk == RN_ANY || mk == RN_CHAR {
                        atom_nd = mid;
                    } else if mk == RN_REPEAT && (es.re_code[mid + 3] & (RQ_GREEDY | RQ_ONE)) == (RQ_GREEDY | RQ_ONE) {
                        let inner = re_unwrap_nc(es, es.re_code[mid + 4]);
                        let ik = es.re_code[inner];
                        if ik == RN_CLASS || ik == RN_ANY || ik == RN_CHAR {
                            atom_nd = inner;
                            rep_nd = mid;
                        }
                    }
                    if atom_nd >= 0 {
                        fast_a = atom_nd;
                        fast_b = rep_nd;
                        fast_kind = if anch_s && anch_e { RF_ATOM_BOTH } else if anch_s { RF_ATOM_BOL } else { RF_ATOM_EOL };
                    }
                }
            }
        }
    }
    let id = es.re_progs.len / RP_STRIDE;
    es.re_progs.push(root as i32);
    es.re_progs.push(rp.ncap as i32);
    es.re_progs.push(flags as i32);
    es.re_progs.push(names_start as i32);
    es.re_progs.push(first as i32);
    let meta: i32 = (if rp.has_names { RP_HAS_NAMES } else { 0 }) | ((fast_kind as i32) << 1);
    es.re_progs.push(meta);
    es.re_progs.push(fast_a as i32);
    es.re_progs.push(fast_b as i32);
    if es.re_prog_cache.count < 4096 { es.re_prog_cache.insert(key, id); }
    return id;
}
// Validate a regular expression literal's flags and pattern during parsing
// without keeping compiled nodes or mutating the program table.
fn re_validate(es: Es&, src: i64, flags: i64) -> bool {
    let bits = re_flag_bits(es, flags);
    if bits < 0 { return false; }
    let key = (src as u64) * 1024 + (bits as u64);
    if es.re_prog_cache.get(key) { return true; }
    var rp = RParse {};
    for u in str_units(es, src) { rp.pat.push(u); }
    rp.flags = bits;
    rp.names.push(-1);
    rp_count_groups(rp);
    let code_mark = es.re_code.len;
    let saved_mods = es.re_mods;
    es.re_mods = bits;
    let root = rp_disjunction(es, rp);
    if !rp.err && rp.pos < rp.pat.len { rp_err(rp, "Unmatched ')'"); }
    if !rp.err && (rp.has_names || rp_unicode(rp)) {
        while rp.names.len < rp.ncap { rp.names.push(-1); }
        if !re_fix_named(es, root, rp.names[..]) { rp_err(rp, "Invalid named capture referenced"); }
    }
    es.re_mods = saved_mods;
    es.re_code.resize(code_mark);
    return !rp.err;
}
recursive fn re_fix_named(es: Es&, n: i64, names: const i64[:]) -> bool {
    let k = es.re_code[n];
    if k == RN_NAMED_BACKREF {
        let nm = es.re_code[n + 1];
        var indices: i64[>..] = [];
        for x, i in names { if x == nm { indices.push(i); } }
        if indices.len == 0 { return false; }
        es.re_code[n] = RN_BACKREF as i32;
        es.re_code[n + 1] = 0;
        if indices.len == 1 { es.re_code[n + 1] = indices[0] as i32; }
        if indices.len > 1 {
            let start = re_list(es, indices[..]);
            es.re_code[n + 2] = start as i32;
            es.re_code[n + 3] = indices.len as i32;
        }
        return true;
    }
    if k == RN_SEQ || k == RN_ALT {
        let l = es.re_code[n + 1];
        for i in es.re_code[n + 2] { if !re_fix_named(es, es.re_code[l + i], names) { return false; } }
        return true;
    }
    if k == RN_GROUP { return re_fix_named(es, es.re_code[n + 2], names); }
    if k == RN_REPEAT { return re_fix_named(es, es.re_code[n + 4], names); }
    if k == RN_LOOK { return re_fix_named(es, es.re_code[n + 3], names); }
    return true;
}
// A mandatory literal is stored directly. -1 means nullable or unknown,
// -2 means only position zero, and smaller values point to a FIRST set
// in re_code (two 64-bit ASCII masks and a possible non-ASCII start).
const RE_AT_START: i64 = -2;
// Fifth word after the two masks. 0 rules out non-ASCII, 1 permits it,
// 2 also requires a non-ASCII second unit after any ASCII start.
const RE_WIDE_PREFIX: i32 = 2;
struct RHead {
    bits: u64[2] = [0; 2],
    non_ascii: bool = false,
    unknown: bool = false,
    anchored: bool = false,
    consumes: bool = false,
    loose: bool = false, // take assertions for empty
}

fn re_mark(h: RHead&, c: i64) {
    if c >= 128 { h.non_ascii = true; return; }
    h.bits[c >> 6] |= (1 as u64) << ((c & 63) as u64);
}

// Return whether this prefix could match without consuming a character.
// Visit all alternatives, but only the nullable prefix and first required
// term of each sequence. Backreferences disable skipping, and so do
// assertions unless the head is loose.
recursive fn re_head(es: const Es&, nd: i64, h: RHead&) -> bool {
    let kind = es.re_code[nd];
    if kind == RN_EMPTY { return true; }
    if h.loose && (kind == RN_BOL || kind == RN_EOL || kind == RN_WORDB || kind == RN_NWORDB || kind == RN_LOOK) { return true; }
    if kind == RN_BOL && (es.re_code[nd + 4] & RE_MULTI) == 0 { h.anchored = true; return false; }
    if kind == RN_GROUP { return re_head(es, es.re_code[nd + 2], h); }
    if kind == RN_REPEAT {
        if es.re_code[nd + 2] == 0 { return true; }
        let empty = re_head(es, es.re_code[nd + 4], h);
        return empty || es.re_code[nd + 1] == 0;
    }
    if kind == RN_SEQ || kind == RN_ALT {
        let l = es.re_code[nd + 1];
        var empty = false;
        for i in es.re_code[nd + 2] {
            let zero = re_head(es, es.re_code[l + i], h);
            if h.unknown || (kind == RN_SEQ && !zero) { return false; }
            if zero { empty = true; }
        }
        return empty || kind == RN_SEQ;
    }
    let flags = es.re_code[nd + 4];
    let icase = (flags & RE_ICASE) != 0;
    let unicode = (flags & (RE_UNICODE | RE_VSETS)) != 0;
    if kind == RN_CHAR {
        let x = es.re_code[nd + 1];
        h.consumes = true;
        re_mark(h, x);
        if icase && unicode {
            var c = fold_next(x);
            while c != x { re_mark(h, c); c = fold_next(c); }
        } else if icase && x < 128 {
            re_mark(h, lower_unit(x));
            re_mark(h, upper_unit(x));
        }
        return false;
    }
    if kind == RN_CLASS {
        h.consumes = true;
        let st = es.re_code[nd + 1];
        let n = es.re_code[nd + 2];
        let negated = es.re_code[nd + 3] != 0;
        if negated || (n > 0 && es.re_code[st + 2 * n - 1] >= 128) || (unicode && icase) {
            h.non_ascii = true;
        }
        for i in 2 { h.bits[i] |= re_mask(es, nd + RE_CLASS_BITS + i * 2); }
        return false;
    }
    if kind == RN_ANY {
        h.consumes = true;
        h.non_ascii = true;
        for c in 128 {
            if (flags & RE_DOTALL) != 0 || !re_is_lt(c) { re_mark(h, c); }
        }
        return false;
    }
    h.unknown = true;
    return false;
}

// Some alternatives start with punctuation or a digit only as part of a
// longer Unicode sequence. Prove that every arm needs a non-ASCII unit
// either first or immediately after a single ASCII character.
fn re_needs_non_ascii(es: const Es&, root: i64) -> bool {
    if es.re_code[root] != RN_ALT { return false; }
    let arms = es.re_code[root + 1];
    for i in es.re_code[root + 2] {
        let arm = es.re_code[arms + i];
        var head = RHead {};
        if re_head(es, arm, head) || head.unknown || head.anchored { return false; }
        if (head.bits[0] | head.bits[1]) == 0 { continue; }
        if es.re_code[arm] != RN_SEQ { return false; }
        let items = es.re_code[arm + 1];
        if !re_is_single(es, es.re_code[items]) { return false; }
        var tail = RHead {};
        var empty = true;
        for j in 1..es.re_code[arm + 2] {
            empty = re_head(es, es.re_code[items + j], tail);
            if !empty { break; }
        }
        if empty || tail.unknown || tail.anchored || (tail.bits[0] | tail.bits[1]) != 0 { return false; }
    }
    return true;
}

fn re_start_hint(es: Es&, root: i64) -> i64 {
    var head = RHead {};
    let can_match_empty = re_head(es, root, head);
    if !can_match_empty && !head.unknown && head.anchored && !head.consumes { return RE_AT_START; }
    if can_match_empty || head.unknown || head.anchored {
        // Without the assertions the set has the same characters or more, so
        // no start is missed.
        head = RHead { loose: true };
        if re_head(es, root, head) || head.unknown { return -1; }
    }
    if !head.consumes { return -1; }
    let at = es.re_code.len;
    for bits in head.bits {
        es.re_code.push(bits as! i32);
        es.re_code.push((bits >> 32) as! i32);
    }
    var mode = head.non_ascii as i32;
    if head.non_ascii && (head.bits[0] | head.bits[1]) != 0 && re_needs_non_ascii(es, root) {
        mode = RE_WIDE_PREFIX;
    }
    es.re_code.push(mode);
    return -3 - at;
}

recursive fn re_first_char(es: Es&, n: i64) -> i64 {
    let k = es.re_code[n];
    if k == RN_CHAR && (es.re_code[n + 4] & RE_ICASE) != 0 { return -1; }
    if k == RN_CHAR { let c = es.re_code[n + 1]; if c < 0x10000 { return c; } return -1; }
    if k == RN_SEQ { return re_first_char(es, es.re_code[es.re_code[n + 1]]); }
    if k == RN_GROUP { return re_first_char(es, es.re_code[n + 2]); }
    if k == RN_REPEAT && es.re_code[n + 1] > 0 { return re_first_char(es, es.re_code[n + 4]); }
    return -1;
}

// ---------------------------------------------------------------------------
// Matcher

fn re_unit(es: const Es&, pos: i64) -> i64 { return es.units[es.re_s_start + pos] as i64; }
fn re_read(es: const Es&, pos: i64) -> i64, i64 {
    let c = re_unit(es, pos);
    if (es.re_flags & (RE_UNICODE | RE_VSETS)) != 0 && c >= 0xD800 && c < 0xDC00 && pos + 1 < es.re_s_len {
        let d = re_unit(es, pos + 1);
        if d >= 0xDC00 && d < 0xE000 { return ((c - 0xD800) << 10) + (d - 0xDC00) + 0x10000, 2; }
    }
    return c, 1;
}
// Unicode ignoreCase uses simple folds (never a multi-character expansion).
fn fold_next(c: i64) -> i64 {
    let t = fold_next();
    var lo: i64 = 0;
    var hi = t.len / 6;
    while lo < hi {
        let mid = (lo + hi) / 2;
        let key = case_number(t, mid * 6);
        if c < key { hi = mid; }
        else if c > key { lo = mid + 1; }
        else { return case_number(t, mid * 6 + 3); }
    }
    return c;
}
// Canonicalize without Unicode mode: a letter's upper case, unless that is
// longer than one unit or takes a non-ASCII letter into ASCII.
fn re_upper(c: i64) -> i64 {
    let u = upper_unit(c);
    return if c >= 128 && u < 128 { c } else { u };
}
fn re_equiv(a: i64, b: i64, unicode: bool) -> bool {
    if !unicode || (a < 128 && b < 128) { return re_upper(a) == re_upper(b); }
    var cp = a;
    loop {
        if cp == b { return true; }
        cp = fold_next(cp);
        if cp == a { return false; }
    }
}
fn re_is_word(c: i64, folded: bool) -> bool { return (folded && (c == 0x17f || c == 0x212a)) || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c == 95; }
fn re_is_lt(c: i64) -> bool { return c == 10 || c == 13 || c == 0x2028 || c == 0x2029; }

fn re_in_ranges(es: const Es&, st: i64, n: i64, c: i64) -> bool {
    var lo: i64 = 0;
    var hi = n;
    while lo < hi {
        let mid = (lo + hi) / 2;
        if c > es.re_code[st + mid * 2 + 1] { lo = mid + 1; }
        else if c < es.re_code[st + mid * 2] { hi = mid; }
        else { return true; }
    }
    return false;
}
fn re_class_match(es: const Es&, nd: i64, c: i64) -> bool {
    if c < 128 { return (es.re_code[nd + RE_CLASS_BITS + (c >> 5)] & (1 << (c & 31))) != 0; }
    return re_class_search(es, nd, c);
}
fn re_class_search(es: const Es&, nd: i64, c: i64) -> bool {
    let st = es.re_code[nd + 1];
    let n = es.re_code[nd + 2];
    var hit = re_in_ranges(es, st, n, c);
    if !hit && (es.re_code[nd + 4] & RE_ICASE) != 0 {
        let unicode = (es.re_code[nd + 4] & (RE_UNICODE | RE_VSETS)) != 0;
        // Letters with the same upper case are always in one fold cycle, but
        // a cycle can also hold letters that only Unicode mode takes for equal.
        // Most letters have one other form, so try it before the table of cycles.
        if !unicode {
            let l = lower_unit(c);
            let other = if l != c { l } else { re_upper(c) };
            if other != c && re_upper(other) == re_upper(c) && re_in_ranges(es, st, n, other) { return es.re_code[nd + 3] == 0; }
        }
        var cp = fold_next(c);
        while cp != c {
            if (unicode || re_upper(cp) == re_upper(c)) && re_in_ranges(es, st, n, cp) { hit = true; break; }
            cp = fold_next(cp);
        }
    }
    if es.re_code[nd + 3] != 0 { return !hit; }
    return hit;
}
// Single-character node test at pos. Returns width or -1.
// Is this atom always exactly one character, with no captures?
recursive fn re_is_single(es: const Es&, nd: i64) -> bool {
    let k = es.re_code[nd];
    if k == RN_CHAR || k == RN_ANY || k == RN_CLASS { return true; }
    if k == RN_GROUP { return es.re_code[nd + 1] < 0 && re_is_single(es, es.re_code[nd + 2]); }
    if k == RN_SEQ { return es.re_code[nd + 2] == 1 && re_is_single(es, es.re_code[es.re_code[nd + 1]]); }
    if k == RN_ALT {
        for i in es.re_code[nd + 2] { if !re_is_single(es, es.re_code[es.re_code[nd + 1] + i]) { return false; } }
        return true;
    }
    return false;
}
fn re_next_point(es: const Es&, pos: i64) -> i64, i64 {
    var at = pos;
    if es.re_back {
        if at == 0 { return -1, 0; }
        at -= 1;
        if at > 0 && (es.re_flags & (RE_UNICODE | RE_VSETS)) != 0 {
            let lo = re_unit(es, at);
            let hi = re_unit(es, at - 1);
            if lo >= 0xdc00 && lo < 0xe000 && hi >= 0xd800 && hi < 0xdc00 { at -= 1; }
        }
    }
    if at >= es.re_s_len { return -1, 0; }
    return re_read(es, at);
}
recursive fn re_single(es: const Es&, nd: i64, pos: i64) -> i64 {
    let kd = es.re_code[nd];
    if kd == RN_GROUP { return re_single(es, es.re_code[nd + 2], pos); }
    if kd == RN_SEQ { return re_single(es, es.re_code[es.re_code[nd + 1]], pos); }
    if kd == RN_ALT {
        for i in es.re_code[nd + 2] {
            let w = re_single(es, es.re_code[es.re_code[nd + 1] + i], pos);
            if w >= 0 { return w; }
        }
        return -1;
    }
    let c, w = re_next_point(es, pos);
    if w == 0 { return -1; }
    let k = es.re_code[nd];
    if k == RN_CHAR {
        let want = es.re_code[nd + 1];
        if c == want { return w; }
        if (es.re_code[nd + 4] & RE_ICASE) != 0 && re_equiv(c, want, (es.re_flags & (RE_UNICODE | RE_VSETS)) != 0) { return w; }
        return -1;
    }
    if k == RN_ANY {
        if (es.re_code[nd + 4] & RE_DOTALL) == 0 && re_is_lt(c) { return -1; }
        return w;
    }
    if re_class_match(es, nd, c) { return w; }
    return -1;
}

inline fn re_op(kind: i64, a: i64) -> i32 { return (a * 8 + kind) as i32; }
inline fn re_push_next(es: Es&, kind: i64, a: i64, b: i64, c: i64, next: i64) {
    es.re_next.push(ReNext { op: re_op(kind, a), b: b as i32, c: c as i32, next: next as i32 });
}
// Everything in es.re_next at this moment stays until the entry is taken back.
inline fn re_push_undo(es: Es&, kind: i64, a: i64, pos: i64, k: i64) {
    es.re_undo.push(ReUndo { op: re_op(kind, a), pos: pos as i32, k: k as i32, nexts: es.re_next.len as i32 });
}
fn re_set_cap(es: Es&, cap: i64, start: i64, end: i64) {
    if es.re_undo.len > 0 { re_push_undo(es, RB_CAP, cap, es.re_caps[cap * 2], es.re_caps[cap * 2 + 1]); }
    es.re_caps[cap * 2] = start;
    es.re_caps[cap * 2 + 1] = end;
}
// The part for one character that k begins with, or -1.
fn re_follow(es: const Es&, k: i64) -> i64 {
    var at = k;
    while at >= 0 {
        let f = es.re_next[at];
        let kind = f.op & 7;
        if kind == RK_SEQ {
            let nd: i64 = f.op >> 3;
            let l = es.re_code[nd + 1];
            let child = es.re_code[if es.re_back { l + es.re_code[nd + 2] - 1 - f.b } else { l + f.b }];
            let ck = es.re_code[child];
            return if ck == RN_CHAR || ck == RN_ANY || ck == RN_CLASS { child } else { -1 };
        }
        if kind != RK_GROUP_END { break; }
        at = f.next;
    }
    return -1;
}
// Where the last character read before p began.
fn re_step_back(es: const Es&, p: i64, limit: i64) -> i64 {
    let step: i64 = if es.re_back { 1 } else { -1 };
    let last = p + step;
    if (es.re_flags & (RE_UNICODE | RE_VSETS)) == 0 || last == limit { return last; }
    if last + step < 0 || last + step > es.re_s_len { return last; }
    let hi = re_unit(es, if es.re_back { p } else { p - 2 });
    let lo = re_unit(es, if es.re_back { p + 1 } else { p - 1 });
    if hi >= 0xD800 && hi < 0xDC00 && lo >= 0xDC00 && lo < 0xE000 { return last + step; }
    return last;
}
// A repeated character in a capture leaves its last round there: from last to pos, or none.
fn re_cap_last(es: Es&, nd: i64, last: i64, pos: i64, any: bool) {
    let cap = es.re_code[nd + 5];
    es.re_caps[cap * 2] = if any { min(last, pos) } else { -1 };
    es.re_caps[cap * 2 + 1] = if any { max(last, pos) } else { -1 };
}
fn re_at_bol(es: const Es&, nd: i64, pos: i64) -> bool {
    return pos == 0 || ((es.re_code[nd + 4] & RE_MULTI) != 0 && re_is_lt(re_unit(es, pos - 1)));
}
fn re_at_eol(es: const Es&, nd: i64, pos: i64) -> bool {
    if pos == es.re_s_len { return true; }
    if (es.re_code[nd + 4] & RE_MULTI) != 0 && re_is_lt(re_unit(es, pos)) { return true; }
    if es.re_code[nd + 1] != 'Z' { return false; }
    // The final sequence may be CRLF. Matching immediately
    // before its LF also leaves one final line terminator.
    let left = es.re_s_len - pos;
    return (left == 1 && re_is_lt(re_unit(es, pos))) || (left == 2 && re_unit(es, pos) == 13 && re_unit(es, pos + 1) == 10);
}
// The end of a backreference matched at pos, or -1.
fn re_backref(es: const Es&, nd: i64, pos: i64) -> i64 {
    var n = es.re_code[nd + 1];
    // Alternatives may use the same name. Only one capture can be live.
    if es.re_code[nd + 3] > 0 {
        let start = es.re_code[nd + 2];
        for i in es.re_code[nd + 3] {
            let idx = es.re_code[start + i];
            if es.re_caps[idx * 2] >= 0 { n = idx; break; }
        }
    }
    let s = es.re_caps[n * 2];
    let e = es.re_caps[n * 2 + 1];
    if s < 0 || e < 0 { return pos; }
    let len = e - s;
    let start = if es.re_back { pos - len } else { pos };
    if start < 0 || start + len > es.re_s_len { return -1; }
    let unicode = (es.re_flags & (RE_UNICODE | RE_VSETS)) != 0;
    for i in len {
        var a = re_unit(es, s + i);
        var b = re_unit(es, start + i);
        if a != b {
            if (es.re_code[nd + 4] & RE_ICASE) == 0 { return -1; }
            // The two halves of a character fold as one. The case never changes the first half.
            if unicode && i > 0 && a >= 0xDC00 && a < 0xE000 && b >= 0xDC00 && b < 0xE000 {
                let lead = re_unit(es, start + i - 1);
                if lead >= 0xD800 && lead < 0xDC00 {
                    a += (lead - 0xD800) * 0x400 + 0x2400;
                    b += (lead - 0xD800) * 0x400 + 0x2400;
                }
            }
            if !re_equiv(a, b, unicode) { return -1; }
        }
    }
    return if es.re_back { start } else { pos + len };
}
// Leaves an RB_GO for every string of the set at pos, the longest on top.
fn re_push_words(es: Es&, nd: i64, pos: i64, k: i64) {
    let base = es.re_code[nd + 1];
    let count = es.re_code[nd + 2];
    let flags = es.re_code[nd + 3];
    var parent: i64 = 0;
    var at = pos;
    loop {
        let c, w = re_next_point(es, at);
        if w == 0 { break; }
        let cp = vs_key(c, flags);
        parent = vs_edge(es, vs_bucket(base, count, parent, cp), parent, cp);
        if parent == 0 { break; }
        if es.re_back { at -= w; } else { at += w; }
        if es.re_code[parent + 3] != 0 { re_push_undo(es, RB_GO, 0, at, k); }
    }
}

// What re_run does next.
const RG_NODE: i64 = 0;   // match nd at pos, then go on with k
const RG_SEQ: i64 = 1;    // the same with sequence nd from its part idx on
const RG_ALT: i64 = 2;    // try the arms from idx on at pos
const RG_REPEAT: i64 = 3; // `count` rounds of nd ended at pos
const RG_ROUND: i64 = 4;  // enter one more round of nd
const RG_LAZY: i64 = 5;   // end lazy nd after `count` characters at pos
const RG_NEXT: i64 = 6;   // go on with k at pos
const RG_BACK: i64 = 7;   // take back until there is another way

// Match from `root` at `start`. Returns the end, -1, or RE_NO_ROOM. es.re_next holds
// what is left to match, as chains, and es.re_undo the other ways to go: a long
// text can take millions of rounds, too deep for calls.
fn re_run(es: Es&, root: i64, start: i64) -> i64 {
    var go = RG_NODE;
    var nd = root;
    var pos = start;
    var k: i64 = -1;
    var idx: i64 = 0;
    var count: i64 = 0;
    var last: i64 = 0;        // where the last round of one character began
    // No way back needs what es.re_next has from here on.
    var kept: i64 = 0;
    loop {
        if go == RG_NEXT {
            if k < 0 { return pos; }
            let f = es.re_next[k];
            if k >= kept { es.re_next.resize(k); }
            let kind = f.op & 7;
            let a: i64 = f.op >> 3;
            k = f.next;
            if kind == RK_SEQ { nd = a; idx = f.b; go = RG_SEQ; }
            else if kind == RK_REPEAT {
                if pos == f.c && f.b > es.re_code[a + 1] { go = RG_BACK; }
                else { nd = a; count = f.b; go = RG_REPEAT; }
            } else if kind == RK_GROUP_END {
                if es.re_back { re_set_cap(es, a, pos, f.b); } else { re_set_cap(es, a, f.b, pos); }
                continue;
            } else {
                // The ways inside a lookaround end with it.
                let at: i64 = f.b;
                let around = es.re_undo[at];
                let look = es.re_undo[at + 1];
                es.re_undo.resize(at);
                es.re_next.resize(look.nexts);
                kept = around.nexts;
                es.re_back = around.pos != 0;
                pos = look.pos;
                k = look.k;
                if es.re_code[(look.op >> 3) + 2] != 0 { go = RG_BACK; }
            }
        }
        if go == RG_BACK {
            if es.re_undo.len == 0 { return -1; }
            let top = es.re_undo.len - 1;
            let u = es.re_undo[top];
            let kind = u.op & 7;
            let a: i64 = u.op >> 3;
            pos = u.pos;
            k = u.k;
            if kind == RB_CAP {
                es.re_undo.resize(top);
                es.re_caps[a * 2] = pos;
                es.re_caps[a * 2 + 1] = k;
                continue;
            }
            es.re_next.resize(u.nexts);
            kept = u.nexts;
            if kind == RB_GREEDY {
                let least: i64 = es.re_undo[top - 1].pos;
                let follow = re_follow(es, k);
                loop {
                    es.re_steps += 1;
                    pos = re_step_back(es, pos, least);
                    if pos == least || follow < 0 || re_single(es, follow, pos) >= 0 { break; }
                }
                if es.re_steps > es.re_step_limit { return -1; }
                if pos == least { es.re_undo.resize(top - 1); } else { es.re_undo[top].pos = pos as i32; }
                if es.re_code[a + 6] > es.re_code[a + 5] {
                    // The lowest end is after a round only if the pattern asks for one.
                    let any = pos != least || es.re_code[a + 1] > 0;
                    re_cap_last(es, a, if any { re_step_back(es, pos, -1) } else { -1 }, pos, any);
                }
                go = RG_NEXT;
                continue;
            }
            if kind == RB_GO { es.re_undo.resize(top); go = RG_NEXT; continue; }
            if kind == RB_ALT { es.re_undo.resize(top); idx = a; go = RG_ALT; }
            else if kind == RB_ROUND { count = es.re_undo[top - 1].pos; es.re_undo.resize(top - 1); nd = a; go = RG_ROUND; }
            else if kind == RB_LAZY {
                count = es.re_undo[top - 1].pos;
                es.re_undo.resize(top - 1);
                nd = a;
                let child = es.re_code[nd + 4];
                let follow = re_follow(es, k);
                loop {
                    es.re_steps += 1;
                    let w = re_single(es, child, pos);
                    if w < 0 { break; }
                    last = pos;
                    pos = if es.re_back { pos - w } else { pos + w };
                    count += 1;
                    if count == es.re_code[nd + 2] || follow < 0 || re_single(es, follow, pos) >= 0 { go = RG_LAZY; break; }
                }
                if es.re_steps > es.re_step_limit { return -1; }
                if go == RG_BACK { continue; }
            } else {
                let around = es.re_undo[top - 1];
                es.re_undo.resize(top - 1);
                kept = around.nexts;
                es.re_back = around.pos != 0;
                if es.re_code[a + 2] == 0 { continue; }
                go = RG_NEXT;
                continue;
            }
        }
        if go == RG_NODE {
            es.re_steps += 1;
            if es.re_steps > es.re_step_limit { return -1; }
            let kind = es.re_code[nd];
            if kind == RN_CHAR || kind == RN_ANY || kind == RN_CLASS {
                let w = re_single(es, nd, pos);
                if w < 0 { go = RG_BACK; continue; }
                pos = if es.re_back { pos - w } else { pos + w };
                go = RG_NEXT;
                continue;
            }
            if kind == RN_GROUP {
                let cap = es.re_code[nd + 1];
                if cap >= 0 {
                    re_push_next(es, RK_GROUP_END, cap, pos, 0, k);
                    k = es.re_next.len - 1;
                }
                nd = es.re_code[nd + 2];
                continue;
            }
            if kind == RN_SEQ { idx = 0; go = RG_SEQ; }
            else if kind == RN_ALT { idx = es.re_code[nd + 4]; go = RG_ALT; }
            else if kind == RN_REPEAT {
                count = 0;
                go = RG_REPEAT;
                let how = es.re_code[nd + 3];
                if (how & RQ_ONE) != 0 {
                    let least: i64 = es.re_code[nd + 1];
                    let most = if how == RQ_ONE { least } else { es.re_code[nd + 2] as i64 };
                    let child = es.re_code[nd + 4];
                    var low = pos;
                    while most < 0 || count < most {
                        let w = re_single(es, child, pos);
                        if w < 0 { break; }
                        last = pos;
                        pos = if es.re_back { pos - w } else { pos + w };
                        count += 1;
                        if count == least { low = pos; }
                    }
                    if count < least { go = RG_BACK; continue; }
                    let caught = es.re_code[nd + 6] > es.re_code[nd + 5];
                    if caught { re_set_cap(es, es.re_code[nd + 5], -1, -1); }
                    if how == RQ_ONE { go = RG_LAZY; }
                    else {
                        if caught { re_cap_last(es, nd, last, pos, count > 0); }
                        if pos != low {
                            re_push_undo(es, 0, 0, low, 0);
                            re_push_undo(es, RB_GREEDY, nd, pos, k);
                            kept = es.re_next.len;
                        }
                        go = RG_NEXT;
                        continue;
                    }
                }
            } else if kind == RN_BOL { go = if re_at_bol(es, nd, pos) { RG_NEXT } else { RG_BACK }; continue; }
            else if kind == RN_EOL { go = if re_at_eol(es, nd, pos) { RG_NEXT } else { RG_BACK }; continue; }
            else if kind == RN_WORDB || kind == RN_NWORDB {
                let folded = (es.re_flags & (RE_UNICODE | RE_VSETS)) != 0 && (es.re_code[nd + 4] & RE_ICASE) != 0;
                let a = pos > 0 && re_is_word(re_unit(es, pos - 1), folded);
                let b = pos < es.re_s_len && re_is_word(re_unit(es, pos), folded);
                go = if (kind == RN_WORDB) == (a != b) { RG_NEXT } else { RG_BACK };
                continue;
            } else if kind == RN_BACKREF {
                pos = re_backref(es, nd, pos);
                go = if pos < 0 { RG_BACK } else { RG_NEXT };
                continue;
            } else if kind == RN_LOOK {
                // Its captures come back here when the rest fails: a success drops the ways inside.
                for i in es.re_code[nd + 5]..es.re_code[nd + 6] { re_set_cap(es, i, es.re_caps[i * 2], es.re_caps[i * 2 + 1]); }
                let at = es.re_undo.len;
                es.re_undo.push(ReUndo { op: 0, pos: if es.re_back { 1 } else { 0 }, k: 0, nexts: kept as i32 });
                re_push_undo(es, RB_LOOK, nd, pos, k);
                kept = es.re_next.len;
                re_push_next(es, RK_LOOK_END, 0, at, 0, -1);
                k = es.re_next.len - 1;
                // A lookaround selects its own matching direction, including when
                // nested in the opposite kind of assertion. Alternatives stay ordered.
                es.re_back = es.re_code[nd + 1] != 0;
                nd = es.re_code[nd + 3];
                continue;
            } else if kind == RN_WORDS { re_push_words(es, nd, pos, k); go = RG_BACK; continue; }
            else { go = RG_NEXT; continue; }
        }
        if go == RG_SEQ {
            let l = es.re_code[nd + 1];
            let n = es.re_code[nd + 2];
            let from = idx;
            var child: i64 = -1;
            while idx < n {
                child = es.re_code[if es.re_back { l + n - 1 - idx } else { l + idx }];
                let ck = es.re_code[child];
                if ck == RN_CHAR || ck == RN_ANY || ck == RN_CLASS {
                    let w = re_single(es, child, pos);
                    if w < 0 { go = RG_BACK; break; }
                    pos = if es.re_back { pos - w } else { pos + w };
                } else if ck == RN_BOL {
                    if !re_at_bol(es, child, pos) { go = RG_BACK; break; }
                } else if ck == RN_EOL {
                    if !re_at_eol(es, child, pos) { go = RG_BACK; break; }
                } else { break; }
                idx += 1;
            }
            if go == RG_BACK { continue; }
            es.re_steps += idx - from;
            if idx >= n { go = RG_NEXT; continue; }
            if idx < n - 1 {
                re_push_next(es, RK_SEQ, nd, idx + 1, 0, k);
                k = es.re_next.len - 1;
            }
            nd = child;
            go = RG_NODE;
            continue;
        }
        if go == RG_ALT {
            let from = idx;
            var w: i64 = 0;
            loop {
                nd = es.re_code[idx + 1];
                if nd < 0 { break; }
                w = if es.re_code[idx] < 0 { 0 } else { re_single(es, es.re_code[idx], pos) };
                if w >= 0 { break; }
                idx += 2;
            }
            if nd < 0 { es.re_steps += (idx - from) / 2; go = RG_BACK; continue; }
            let lead = es.re_code[idx];
            idx += 2;
            // In a repeat, only an arm that can begin here is worth keeping for every round.
            if k >= 0 && (es.re_next[k].op & 7) == RK_REPEAT {
                while es.re_code[idx + 1] >= 0 && es.re_code[idx] >= 0 && re_single(es, es.re_code[idx], pos) < 0 { idx += 2; }
            }
            es.re_steps += (idx - from) / 2;
            if es.re_code[idx + 1] >= 0 {
                re_push_undo(es, RB_ALT, idx, pos, k);
                kept = es.re_next.len;
            }
            // Go on behind the character that was just read.
            go = RG_NODE;
            if lead == nd { go = RG_NEXT; }
            else if lead >= 0 && es.re_code[nd] == RN_SEQ && !es.re_back && es.re_code[es.re_code[nd + 1]] == lead { idx = 1; go = RG_SEQ; }
            if go != RG_NODE { pos = if es.re_back { pos - w } else { pos + w }; }
            continue;
        }
        if go == RG_REPEAT {
            let least = es.re_code[nd + 1];
            let most = es.re_code[nd + 2];
            go = RG_ROUND;
            if count >= least {
                if most >= 0 && count >= most { go = RG_NEXT; continue; }
                if (es.re_code[nd + 3] & RQ_GREEDY) != 0 { re_push_undo(es, RB_GO, 0, pos, k); }
                else {
                    re_push_undo(es, 0, 0, count, 0);
                    re_push_undo(es, RB_ROUND, nd, pos, k);
                    go = RG_NEXT;
                }
                kept = es.re_next.len;
                if go == RG_NEXT { continue; }
            }
        }
        if go == RG_ROUND {
            // Only rounds add to the state without bound.
            let size = max(es.re_undo.len, es.re_next.len);
            if size > RE_STATE_KEEP {
                es.re_large = true;
                if size > RE_STATE_LIMIT { return RE_NO_ROOM; }
            }
            re_push_next(es, RK_REPEAT, nd, count + 1, pos, k);
            k = es.re_next.len - 1;
            // captures inside the quantified atom reset for each iteration
            for i in es.re_code[nd + 5]..es.re_code[nd + 6] { if es.re_caps[i * 2] >= 0 { re_set_cap(es, i, -1, -1); } }
            nd = es.re_code[nd + 4];
            go = RG_NODE;
            continue;
        }
        if go == RG_LAZY {
            if es.re_code[nd + 6] > es.re_code[nd + 5] {
                re_cap_last(es, nd, last, pos, count > 0);
            }
            if count != es.re_code[nd + 2] {
                re_push_undo(es, 0, 0, count, 0);
                re_push_undo(es, RB_LAZY, nd, pos, k);
                kept = es.re_next.len;
            }
            go = RG_NEXT;
        }
    }
}

fn re_no_room(es: Es&) -> bool { return throw_range(es, "Maximum call stack size exceeded"); }

fn re_mask(es: const Es&, at: i64) -> u64 {
    return (es.re_code[at] as! u32) | ((es.re_code[at + 1] as! u64) << 32);
}

inline fn re_ascii(lo: u64, hi: u64, c: i64) -> bool {
    var bits = lo;
    if c >= 64 { bits = hi; }
    return ((bits >> ((c & 63) as u64)) & 1) != 0;
}

fn re_find_unit(units: const u16[:], from: i64, c: i64) -> i64 {
    var p = from;
    while p + 4 <= units.len {
        if units[p] == c || units[p + 1] == c || units[p + 2] == c || units[p + 3] == c { break; }
        p += 4;
    }
    while p < units.len && units[p] != c { p += 1; }
    return p;
}

fn re_find_unit_icase(units: const u16[:], from: i64, want_lo: i64) -> i64 {
    var p = from;
    while p + 4 <= units.len {
        if (units[p] | 32) == want_lo || (units[p + 1] | 32) == want_lo ||
           (units[p + 2] | 32) == want_lo || (units[p + 3] | 32) == want_lo { break; }
        p += 4;
    }
    while p < units.len && (units[p] | 32) != want_lo { p += 1; }
    return p;
}

inline fn re_atom_unit_ok(es: const Es&, atom: i64, ak: i64, ach: i64, aflags: i64, c: i64) -> bool {
    if ak == RN_ANY { return (aflags & RE_DOTALL) != 0 || !re_is_lt(c); }
    if c == ach { return true; }
    return (aflags & RE_ICASE) != 0 && re_equiv(c, ach, false);
}

fn re_exec_atom_anchored(es: Es&, fk: i64, atom: i64, rep: i64, u0: i64, slen: i64, st: i64, sticky: bool) -> i64 {
    let least: i64 = if rep >= 0 { es.re_code[rep + 1] } else { 1 };
    let most: i64 = if rep >= 0 { es.re_code[rep + 2] } else { 1 };
    let ak = es.re_code[atom];
    if fk == RF_ATOM_BOL {
        if st != 0 { return -1; }
        let max_end = if most >= 0 && most < slen { most } else { slen };
        var p: i64 = 0;
        if ak == RN_CLASS {
            let alo = re_mask(es, atom + RE_CLASS_BITS);
            let ahi = re_mask(es, atom + RE_CLASS_BITS + 2);
            while p < max_end {
                let c: i64 = es.units[u0 + p];
                if c < 128 { if !re_ascii(alo, ahi, c) { break; } }
                else if !re_class_search(es, atom, c) { break; }
                p += 1;
            }
        } else {
            let ach: i64 = es.re_code[atom + 1];
            let aflags: i64 = es.re_code[atom + 4];
            while p < max_end {
                if !re_atom_unit_ok(es, atom, ak, ach, aflags, es.units[u0 + p]) { break; }
                p += 1;
            }
        }
        if p < least { return -1; }
        es.re_caps[0] = 0;
        es.re_caps[1] = p;
        return 0;
    }
    if fk == RF_ATOM_BOTH {
        if st != 0 || slen < least || (most >= 0 && slen > most) { return -1; }
        if ak == RN_CLASS {
            let alo = re_mask(es, atom + RE_CLASS_BITS);
            let ahi = re_mask(es, atom + RE_CLASS_BITS + 2);
            for p in slen {
                let c: i64 = es.units[u0 + p];
                if c < 128 { if !re_ascii(alo, ahi, c) { return -1; } }
                else if !re_class_search(es, atom, c) { return -1; }
            }
        } else {
            let ach: i64 = es.re_code[atom + 1];
            let aflags: i64 = es.re_code[atom + 4];
            for p in slen {
                if !re_atom_unit_ok(es, atom, ak, ach, aflags, es.units[u0 + p]) { return -1; }
            }
        }
        es.re_caps[0] = 0;
        es.re_caps[1] = slen;
        return 0;
    }
    // RF_ATOM_EOL
    if st > slen { return -1; }
    if sticky {
        let rem = slen - st;
        if rem < least || (most >= 0 && rem > most) { return -1; }
        if ak == RN_CLASS {
            let alo = re_mask(es, atom + RE_CLASS_BITS);
            let ahi = re_mask(es, atom + RE_CLASS_BITS + 2);
            for p in st..slen {
                let c: i64 = es.units[u0 + p];
                if c < 128 { if !re_ascii(alo, ahi, c) { return -1; } }
                else if !re_class_search(es, atom, c) { return -1; }
            }
        } else {
            let ach: i64 = es.re_code[atom + 1];
            let aflags: i64 = es.re_code[atom + 4];
            for p in st..slen {
                if !re_atom_unit_ok(es, atom, ak, ach, aflags, es.units[u0 + p]) { return -1; }
            }
        }
        es.re_caps[0] = st;
        es.re_caps[1] = slen;
        return st;
    }
    if slen - st < least { return -1; }
    let lim = if most >= 0 && slen - most > st { slen - most } else { st };
    var p = slen;
    if ak == RN_CLASS {
        let alo = re_mask(es, atom + RE_CLASS_BITS);
        let ahi = re_mask(es, atom + RE_CLASS_BITS + 2);
        while p > lim {
            let c: i64 = es.units[u0 + p - 1];
            if c < 128 { if !re_ascii(alo, ahi, c) { break; } }
            else if !re_class_search(es, atom, c) { break; }
            p -= 1;
        }
    } else {
        let ach: i64 = es.re_code[atom + 1];
        let aflags: i64 = es.re_code[atom + 4];
        while p > lim {
            if !re_atom_unit_ok(es, atom, ak, ach, aflags, es.units[u0 + p - 1]) { break; }
            p -= 1;
        }
    }
    if slen - p < least { return -1; }
    es.re_caps[0] = p;
    es.re_caps[1] = slen;
    return p;
}

// A rejected ASCII unit is always a whole code point. When non-ASCII
// cannot match either, skipping both halves of a pair is safe too.
fn re_skip(es: const Es&, from: i64, first: i64, lo: u64, hi: u64, mode: i32) -> i64 {
    let base = es.re_s_start;
    let end = base + es.re_s_len;
    var p = base + from;
    if first >= 0 {
        return re_find_unit(es.units[base..end], from, first);
    } else if (lo | hi) == 0 || mode == RE_WIDE_PREFIX {
        if mode == 0 { return es.re_s_len; }
        while p + 4 <= end {
            if (es.units[p] | es.units[p + 1] | es.units[p + 2] | es.units[p + 3]) >= 128 { break; }
            p += 4;
        }
        while p < end && es.units[p] < 128 { p += 1; }
        // The last ASCII unit before this boundary may start the match.
        if mode == RE_WIDE_PREFIX && p < end && p > base + from && re_ascii(lo, hi, es.units[p - 1]) { p -= 1; }
    } else if hi == 0 && mode != 0 {
        while p < end {
            let c = es.units[p];
            if c >= 128 || (c < 64 && ((lo >> (c as u64)) & 1) != 0) { break; }
            p += 1;
        }
    } else {
        while p < end {
            let c = es.units[p];
            if c >= 128 {
                if mode != 0 { break; }
            } else if re_ascii(lo, hi, c) { break; }
            p += 1;
        }
    }
    return p - base;
}

// Run program on string s from index `from`. Returns match start or -1; captures in es.re_caps.
fn re_exec_at(es: Es&, prog: i64, s: i64, from: i64, sticky: bool) -> i64 {
    let base = prog * RP_STRIDE;
    let flags: i64 = es.re_progs[base + 2];
    let u0: i64 = es.strs[s].start;
    let slen: i64 = es.strs[s].len;
    var st = from;
    if (flags & (RE_UNICODE | RE_VSETS)) != 0 && st > 0 && st < slen {
        let c: i64 = es.units[u0 + st];
        if c >= 0xDC00 && c < 0xE000 {
            let prev: i64 = es.units[u0 + st - 1];
            if prev >= 0xD800 && prev < 0xDC00 { st -= 1; }
        }
    }
    let fk: i64 = es.re_progs[base + 5] >> 1;
    if fk != RF_NONE {
        if es.re_caps.len < 2 { es.re_caps.resize(2, -1); }
        if fk <= RF_LIT_BOTH {
            let lit_start: i64 = es.re_progs[base + 6];
            let lit_len: i64 = es.re_progs[base + 7];
            if fk == RF_LIT_BOL {
                if st != 0 || lit_len > slen { return -1; }
                for k in lit_len {
                    if es.units[u0 + k] != es.re_code[lit_start + k] { return -1; }
                }
                es.re_caps[0] = 0;
                es.re_caps[1] = lit_len;
                return 0;
            }
            if fk == RF_LIT_BOTH {
                if st != 0 || slen != lit_len { return -1; }
                for k in lit_len {
                    if es.units[u0 + k] != es.re_code[lit_start + k] { return -1; }
                }
                es.re_caps[0] = 0;
                es.re_caps[1] = lit_len;
                return 0;
            }
            if fk == RF_LIT_EOL {
                let pos = slen - lit_len;
                if pos < st || (sticky && pos != st) { return -1; }
                for k in lit_len {
                    if es.units[u0 + pos + k] != es.re_code[lit_start + k] { return -1; }
                }
                es.re_caps[0] = pos;
                es.re_caps[1] = slen;
                return pos;
            }
            let lim = slen - lit_len;
            if st > lim { return -1; }
            let c0: i64 = es.re_code[lit_start];
            if sticky {
                for k in lit_len {
                    if es.units[u0 + st + k] != es.re_code[lit_start + k] { return -1; }
                }
                es.re_caps[0] = st;
                es.re_caps[1] = st + lit_len;
                return st;
            }
            while st <= lim {
                st = re_find_unit(es.units[u0..u0 + lim + 1], st, c0);
                if st > lim { return -1; }
                if lit_len == 1 {
                    es.re_caps[0] = st;
                    es.re_caps[1] = st + 1;
                    return st;
                }
                var matched = true;
                for k in 1..lit_len {
                    if es.units[u0 + st + k] != es.re_code[lit_start + k] { matched = false; break; }
                }
                if matched {
                    es.re_caps[0] = st;
                    es.re_caps[1] = st + lit_len;
                    return st;
                }
                st += 1;
            }
            return -1;
        }
        if fk <= RF_ILIT_BOTH {
            let lit_start: i64 = es.re_progs[base + 6];
            let lit_len: i64 = es.re_progs[base + 7];
            if fk == RF_ILIT_BOL {
                if st != 0 || lit_len > slen { return -1; }
                for k in lit_len {
                    let code: i64 = es.re_code[lit_start + k];
                    if (es.units[u0 + k] | (code >> 16)) != (code & 0xFFFF) { return -1; }
                }
                es.re_caps[0] = 0;
                es.re_caps[1] = lit_len;
                return 0;
            }
            if fk == RF_ILIT_BOTH {
                if st != 0 || slen != lit_len { return -1; }
                for k in lit_len {
                    let code: i64 = es.re_code[lit_start + k];
                    if (es.units[u0 + k] | (code >> 16)) != (code & 0xFFFF) { return -1; }
                }
                es.re_caps[0] = 0;
                es.re_caps[1] = lit_len;
                return 0;
            }
            if fk == RF_ILIT_EOL {
                let pos = slen - lit_len;
                if pos < st || (sticky && pos != st) { return -1; }
                for k in lit_len {
                    let code: i64 = es.re_code[lit_start + k];
                    if (es.units[u0 + pos + k] | (code >> 16)) != (code & 0xFFFF) { return -1; }
                }
                es.re_caps[0] = pos;
                es.re_caps[1] = slen;
                return pos;
            }
            let lim = slen - lit_len;
            if st > lim { return -1; }
            if sticky {
                for k in lit_len {
                    let code: i64 = es.re_code[lit_start + k];
                    if (es.units[u0 + st + k] | (code >> 16)) != (code & 0xFFFF) { return -1; }
                }
                es.re_caps[0] = st;
                es.re_caps[1] = st + lit_len;
                return st;
            }
            let code0: i64 = es.re_code[lit_start];
            let mask0 = code0 >> 16;
            let want0 = code0 & 0xFFFF;
            while st <= lim {
                st = if mask0 != 0 { re_find_unit_icase(es.units[u0..u0 + lim + 1], st, want0) }
                     else { re_find_unit(es.units[u0..u0 + lim + 1], st, want0) };
                if st > lim { return -1; }
                if lit_len == 1 {
                    es.re_caps[0] = st;
                    es.re_caps[1] = st + 1;
                    return st;
                }
                var matched = true;
                for k in 1..lit_len {
                    let code: i64 = es.re_code[lit_start + k];
                    if (es.units[u0 + st + k] | (code >> 16)) != (code & 0xFFFF) { matched = false; break; }
                }
                if matched {
                    es.re_caps[0] = st;
                    es.re_caps[1] = st + lit_len;
                    return st;
                }
                st += 1;
            }
            return -1;
        }
        return re_exec_atom_anchored(es, fk, es.re_progs[base + 6], es.re_progs[base + 7], u0, slen, st, sticky);
    }
    let root = es.re_progs[base];
    let ncap = es.re_progs[base + 1];
    let first = es.re_progs[base + 4];
    if first == RE_AT_START && st != 0 { return -1; }
    es.re_flags = flags;
    es.re_s_start = u0;
    es.re_s_len = slen;
    es.re_ncap = ncap;
    es.re_steps = 0;
    if ncap == 1 {
        if es.re_caps.len < 2 { es.re_caps.resize(2, -1); }
    } else {
        es.re_caps.resize(ncap * 2, -1);
    }
    var lo: u64 = 0;
    var hi: u64 = 0;
    var mode: i32 = 0;
    if first < RE_AT_START {
        let mask = -3 - first;
        lo = re_mask(es, mask);
        hi = re_mask(es, mask + 2);
        mode = es.re_code[mask + 4];
    }
    let skip = !sticky && (first >= 0 || first < RE_AT_START);
    if ncap == 1 && (es.re_flags & (RE_UNICODE | RE_VSETS)) == 0 {
        let rk = es.re_code[root];
        var atom: i64 = root;
        var least: i64 = 1;
        var most: i64 = 1;
        if rk == RN_REPEAT && (es.re_code[root + 3] & (RQ_GREEDY | RQ_ONE)) == (RQ_GREEDY | RQ_ONE) {
            least = es.re_code[root + 1];
            most = es.re_code[root + 2];
            atom = es.re_code[root + 4];
        }
        // For a single character the mask is exact on ASCII. Reuse it for
        // every unit in a greedy run, including failed short runs of spaces.
        if least > 0 && (atom != root || rk == RN_CHAR || rk == RN_CLASS || rk == RN_ANY) {
            while st < es.re_s_len {
                if skip {
                    st = re_skip(es, st, first, lo, hi, mode);
                    if st >= es.re_s_len { return -1; }
                }
                var p = st;
                while p < es.re_s_len && (most < 0 || p - st < most) {
                    let c = re_unit(es, p);
                    if first >= 0 {
                        if c != first { break; }
                    } else if c < 128 && first < RE_AT_START {
                        if !re_ascii(lo, hi, c) { break; }
                    } else if re_single(es, atom, p) < 0 { break; }
                    p += 1;
                }
                if p - st >= least {
                    es.re_caps[0] = st;
                    es.re_caps[1] = p;
                    return st;
                }
                if sticky { return -1; }
                st = p + 1; // p failed the same atom
            }
            return -1;
        }
    }
    es.re_step_limit = RE_STEP_LIMIT + RE_STEPS_PER_UNIT * (es.re_s_len - st);
    var caps_dirty = ncap > 1;
    while st <= es.re_s_len {
        if skip {
            st = re_skip(es, st, first, lo, hi, mode);
            if st >= es.re_s_len { return -1; }
        }
        if caps_dirty {
            for i in ncap * 2 { es.re_caps[i] = -1; }
        }
        let end = re_run(es, root, st);
        // Hitting a limit in a lookbehind can skip its normal exit. The next
        // match may use re_single directly, before it ever enters re_run.
        es.re_back = false;
        es.re_next.clear();
        es.re_undo.clear();
        if es.re_large {
            host_discard_matches(es);
            es.re_large = false;
        }
        if end >= 0 {
            es.re_caps[0] = st;
            es.re_caps[1] = end;
            return st;
        }
        if end == RE_NO_ROOM { return end; }
        caps_dirty = ncap > 1;
        if sticky || first == RE_AT_START || es.re_steps > es.re_step_limit { return -1; }
        // advance (by code point in unicode mode)
        if (es.re_flags & (RE_UNICODE | RE_VSETS)) != 0 && st < es.re_s_len {
            let c, w = re_read(es, st);
            st += w;
        } else {
            st += 1;
        }
    }
    return -1;
}

// ---------------------------------------------------------------------------
// RegExp objects

fn re_flag_bits(es: const Es&, f: i64) -> i64 {
    var bits: i64 = 0;
    for i in es.strs[f].len {
        let c = unit_at(es, f, i);
        var b: i64 = 0;
        if c == 103 { b = RE_GLOBAL; }
        else if c == 105 { b = RE_ICASE; }
        else if c == 109 { b = RE_MULTI; }
        else if c == 115 { b = RE_DOTALL; }
        else if c == 117 { b = RE_UNICODE; }
        else if c == 121 { b = RE_STICKY; }
        else if c == 100 { b = RE_INDICES; }
        else if c == 118 { b = RE_VSETS; }
        if b == 0 || (bits & b) != 0 { return -1; }
        bits = bits | b;
    }
    if (bits & RE_UNICODE) != 0 && (bits & RE_VSETS) != 0 { return -1; }
    return bits;
}
fn re_flags_string(es: Es&, bits: i64) -> i64 {
    if bits == 0 { return A_EMPTY; }
    let idx = bits & 255;
    if es.re_flags_gc != es.collections || es.re_flags_floor != es.gc_floor || es.re_flags_atoms.len != 256 {
        es.re_flags_atoms.resize(256, -1);
        for i in 256 { es.re_flags_atoms[i] = -1; }
        es.re_flags_gc = es.collections;
        es.re_flags_floor = es.gc_floor;
    } else {
        let hit = es.re_flags_atoms[idx] as i64;
        if hit >= 0 { return hit; }
    }
    var b: u8[8] = [0; 8];
    var n: i64 = 0;
    if (bits & RE_INDICES) != 0 { b[n] = 'd'; n += 1; }
    if (bits & RE_GLOBAL) != 0 { b[n] = 'g'; n += 1; }
    if (bits & RE_ICASE) != 0 { b[n] = 'i'; n += 1; }
    if (bits & RE_MULTI) != 0 { b[n] = 'm'; n += 1; }
    if (bits & RE_DOTALL) != 0 { b[n] = 's'; n += 1; }
    if (bits & RE_UNICODE) != 0 { b[n] = 'u'; n += 1; }
    if (bits & RE_VSETS) != 0 { b[n] = 'v'; n += 1; }
    if (bits & RE_STICKY) != 0 { b[n] = 'y'; n += 1; }
    let id = atom(es, b[0..n]);
    es.re_flags_atoms[idx] = id as i32;
    return id;
}

// Create a RegExp object. src and flags are string ids.
fn regexp_create(es: Es&, src: i64, flags: i64) -> i64, bool { return regexp_create_as(es, js_intrinsic(es, P_REGEXP), src, flags); }
fn regexp_create_as(es: Es&, proto: i64, src: i64, flags: i64) -> i64, bool {
    let bits = re_flag_bits(es, flags);
    if bits < 0 {
        es.buf.clear();
        es.buf.append("Invalid flags supplied to RegExp constructor '");
        str_utf8(es, flags, es.buf);
        es.buf.append("'");
        es.exc = make_error(es, P_SYNTAX_ERROR, es.buf[..]);
        return -1, false;
    }
    let sa = intern(es, src);
    let prog = re_compile(es, sa, bits);
    if prog < 0 {
        es.exc = make_error(es, P_SYNTAX_ERROR, es.buf[..]);
        return -1, false;
    }
    let o = obj_new(es, proto, OC_REGEXP);
    es.objs[o].a = sa;
    es.objs[o].b = bits;
    es.objs[o].c = prog;
    add_prop(es, o, A_LAST_INDEX, v_int(0), PF_WRITE);
    return o, true;
}

fn init_regexp(es: Es&) {
    let c = def_ctor(es, "RegExp", 950, 2, P_REGEXP);
    C_REGEXP = c;
    def_fn(es, P_REGEXP, "exec", 951, 1);
    def_fn(es, P_REGEXP, "test", 952, 1);
    def_fn(es, P_REGEXP, "toString", 953, 0);
    def_getter(es, P_REGEXP, "source", 954);
    def_getter(es, P_REGEXP, "flags", 955);
    def_getter(es, P_REGEXP, "global", 956);
    def_getter(es, P_REGEXP, "ignoreCase", 957);
    def_getter(es, P_REGEXP, "multiline", 958);
    def_getter(es, P_REGEXP, "sticky", 959);
    def_getter(es, P_REGEXP, "unicode", 960);
    def_getter(es, P_REGEXP, "dotAll", 961);
    def_getter(es, P_REGEXP, "hasIndices", 962);
    def_getter(es, P_REGEXP, "unicodeSets", 970);
    def_sym_fn(es, P_REGEXP, SYM_MATCH, "[Symbol.match]", 963, 1);
    def_sym_fn(es, P_REGEXP, SYM_REPLACE, "[Symbol.replace]", 964, 2);
    def_sym_fn(es, P_REGEXP, SYM_SEARCH, "[Symbol.search]", 965, 1);
    def_sym_fn(es, P_REGEXP, SYM_SPLIT, "[Symbol.split]", 966, 2);
    def_sym_fn(es, P_REGEXP, SYM_MATCH_ALL, "[Symbol.matchAll]", 967, 1);
    def_fn(es, P_REGEXP, "compile", 968, 2);
    def_fn(es, c, "escape", 969, 1);
    let sg = make_native(es, 870, "get [Symbol.species]", 0);
    put_accessor(es, c, key_sym(SYM_SPECIES), sg, -1, PF_CONF);
    put_prop(es, P_REGEXP_ITER, key_sym(SYM_TO_STRING_TAG), v_str(atom(es, "RegExp String Iterator")), PF_CONF);
}

recursive fn re_get_last_index(es: Es&, re: i64) -> i64, bool {
    let f: i64 = es.objs[re].first;
    if f >= 0 && es.props[f].key == A_LAST_INDEX && (es.props[f].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
        let pv = es.props[f].v;
        if pv < PV_TAG {
            let n = binary::f64_of_bits(pv);
            if !(n > 0.0) { return 0, true; }
            if n >= 9007199254740991.0 { return 9007199254740991, true; }
            return trunc_f(n) as! i64, true;
        }
    }
    let v, read = get_from(es, re, A_LAST_INDEX, v_obj(re));
    if !read { return 0, false; }
    let n, ok = to_number(es, v);
    if !ok { return 0, false; }
    let x = to_integer_f(n);
    if x <= 0.0 { return 0, true; }
    if x > 9007199254740991.0 { return 9007199254740991, true; }
    return x as! i64, true;
}
recursive fn re_write_index(es: Es&, re: i64, n: i64) -> bool {
    let f = es.objs[re].first as i64;
    if f >= 0 && es.props[f].key == A_LAST_INDEX && (es.props[f].flags & (PF_ACCESSOR | PF_WRITE)) == PF_WRITE {
        es.props[f].v = val_pack_num(n as f64);
        return true;
    }
    return re_assign_index(es, re, v_int(n));
}
recursive fn re_assign_index(es: Es&, re: i64, v: Val) -> bool {
    es.set_failed = false;
    if !set(es, v_obj(re), A_LAST_INDEX, v) { return false; }
    if es.set_failed {
        es.set_failed = false;
        return throw_type(es, "Cannot assign to RegExp lastIndex");
    }
    return true;
}
fn re_set_last_index(es: Es&, re: i64, v: i64) {
    let p = own_prop(es, re, A_LAST_INDEX);
    if p >= 0 { es.props[p].v = val_pack_num(v as f64); } else { add_prop(es, re, A_LAST_INDEX, v_int(v), PF_WRITE); }
}

fn re_prog(es: Es&, re: i64) -> i64 {
    let c = es.objs[re].c;
    if c >= 0 { return c; }
    let id = re_compile(es, es.objs[re].a, es.objs[re].b);
    es.objs[re].c = id;
    return id;
}

// Give groups and indices.groups the same property order. An unmatched
// alternative must not overwrite an earlier participating capture.
fn re_groups(es: Es&, array: i64, names: i64, count: i64) -> Val {
    let g = obj_new(es, -1, OC_PLAIN);
    for i in 1..count {
        let key = es.re_code[names + i];
        if key < 0 { continue; }
        let value = el_get(es, array, i);
        let p = own_prop(es, g, key);
        if p < 0 { add_prop(es, g, key, value, PF_DEFAULT); }
        else if value.k != VK_UNDEF { es.props[p].v = val_pack(value); }
    }
    return v_obj(g);
}

// Build the match result array from es.re_caps.
fn re_build_result(es: Es&, re: i64, prog: i64, s: i64) -> Val {
    let base = prog * RP_STRIDE;
    let ncap = es.re_progs[base + 1];
    let names_start = es.re_progs[base + 3];
    let has_names = (es.re_progs[base + 5] & RP_HAS_NAMES) != 0;
    let arr = array_new(es);
    for i in ncap {
        let cs = es.re_caps[i * 2];
        let ce = es.re_caps[i * 2 + 1];
        if cs < 0 || ce < 0 { el_push(es, arr, v_undef()); }
        else { el_push(es, arr, v_str(str_slice(es, s, cs, ce))); }
    }
    add_prop(es, arr, A_INDEX, v_int(es.re_caps[0]), PF_DEFAULT);
    add_prop(es, arr, A_INPUT, v_str(s), PF_DEFAULT);
    var groups = v_undef();
    if has_names { groups = re_groups(es, arr, names_start, ncap); }
    add_prop(es, arr, A_GROUPS, groups, PF_DEFAULT);
    if (es.objs[re].b & RE_INDICES) != 0 {
        let ind = array_new(es);
        for i in ncap {
            let cs = es.re_caps[i * 2];
            let ce = es.re_caps[i * 2 + 1];
            if cs < 0 { el_push(es, ind, v_undef()); continue; }
            let pair = array_new(es);
            el_push(es, pair, v_int(cs));
            el_push(es, pair, v_int(ce));
            el_push(es, ind, v_obj(pair));
        }
        var spans = v_undef();
        if has_names { spans = re_groups(es, ind, names_start, ncap); }
        add_prop(es, ind, A_GROUPS, spans, PF_DEFAULT);
        add_prop(es, arr, atom(es, "indices"), v_obj(ind), PF_DEFAULT);
    }
    return v_obj(arr);
}

// Fast boolean test for unmodified RegExp instances: skips allocating the match array and capture slices.
recursive fn regexp_builtin_test(es: Es&, re: i64, s: i64) -> Val, bool {
    let bits = es.objs[re].b;
    let gy = (bits & (RE_GLOBAL | RE_STICKY)) != 0;
    var li: i64 = 0;
    let f: i64 = es.objs[re].first;
    if f >= 0 && es.props[f].key == A_LAST_INDEX &&
       (es.props[f].flags & (PF_ACCESSOR | PF_DELETED)) == 0 && es.props[f].v < PV_TAG {
        if gy {
            let n = binary::f64_of_bits(es.props[f].v);
            if n > 0.0 {
                li = if n >= 9007199254740991.0 { 9007199254740991 } else { trunc_f(n) as! i64 };
            }
        }
    } else {
        let index, read = re_get_last_index(es, re);
        if !read { return v_undef(), false; }
        if gy { li = index; }
    }
    if li > es.strs[s].len {
        if gy && !re_write_index(es, re, 0) { return v_undef(), false; }
        return v_bool(false), true;
    }
    let m = re_exec_at(es, re_prog(es, re), s, li, (bits & RE_STICKY) != 0);
    if m < 0 {
        if m == RE_NO_ROOM { return v_undef(), re_no_room(es); }
        if gy && !re_write_index(es, re, 0) { return v_undef(), false; }
        return v_bool(false), true;
    }
    if gy && !re_write_index(es, re, es.re_caps[1]) { return v_undef(), false; }
    return v_bool(true), true;
}

// RegExpBuiltinExec: returns match array or null.
recursive fn regexp_builtin_exec(es: Es&, re: i64, s: i64) -> Val, bool {
    let bits = es.objs[re].b;
    let gy = (bits & (RE_GLOBAL | RE_STICKY)) != 0;
    var li: i64 = 0;
    let f: i64 = es.objs[re].first;
    if f >= 0 && es.props[f].key == A_LAST_INDEX &&
       (es.props[f].flags & (PF_ACCESSOR | PF_DELETED)) == 0 && es.props[f].v < PV_TAG {
        if gy {
            let n = binary::f64_of_bits(es.props[f].v);
            if n > 0.0 {
                li = if n >= 9007199254740991.0 { 9007199254740991 } else { trunc_f(n) as! i64 };
            }
        }
    } else {
        let index, read = re_get_last_index(es, re);
        if !read { return v_undef(), false; }
        if gy { li = index; }
    }
    let len = es.strs[s].len;
    if li > len {
        if gy && !re_write_index(es, re, 0) { return v_undef(), false; }
        return v_null(), true;
    }
    let prog = re_prog(es, re);
    let m = re_exec_at(es, prog, s, li, (bits & RE_STICKY) != 0);
    if m < 0 {
        if m == RE_NO_ROOM { return v_undef(), re_no_room(es); }
        if gy && !re_write_index(es, re, 0) { return v_undef(), false; }
        return v_null(), true;
    }
    if gy && !re_write_index(es, re, es.re_caps[1]) { return v_undef(), false; }
    return re_build_result(es, re, prog, s), true;
}

// RegExpExec honoring a user-defined exec method.
recursive fn regexp_exec(es: Es&, re: i64, s: i64) -> Val, bool {
    if es.exec_atom < 0 { es.exec_atom = atom(es, "exec") as i32; }
    let ex, ok = get_from(es, re, es.exec_atom, v_obj(re));
    if !ok { return v_undef(), false; }
    if ex.k == VK_OBJ && es.objs[ex.r].cls == OC_NATIVE && es.objs[ex.r].a == 951 && es.objs[re].cls == OC_REGEXP &&
       !child_builtin(es.objs[ex.r]) && builtin_world(es) == 0 {
        return regexp_builtin_exec(es, re, s);
    }
    if is_callable(es, ex) {
        let r, ok2 = call1(es, ex, v_obj(re), v_str(s));
        if !ok2 { return v_undef(), false; }
        if r.k != VK_OBJ && r.k != VK_NULL { throw_type(es, "exec result must be an object or null"); return v_undef(), false; }
        return r, true;
    }
    if es.objs[re].cls != OC_REGEXP { throw_type(es, "RegExp exec method called on incompatible receiver"); return v_undef(), false; }
    return regexp_builtin_exec(es, re, s);
}

fn advance_index(es: const Es&, s: i64, i: i64, unicode: bool) -> i64 {
    if !unicode || i + 1 >= es.strs[s].len { return i + 1; }
    let c = unit_at(es, s, i);
    if c >= 0xD800 && c < 0xDC00 {
        let d = unit_at(es, s, i + 1);
        if d >= 0xDC00 && d < 0xE000 { return i + 2; }
    }
    return i + 1;
}

// Ordinary, unmodified RegExps already carry the bits. Read and
// coerce the public flags property for overrides and borrowed methods.
recursive fn regexp_public_flags(es: Es&, re: i64, required: bool) -> i64, bool {
    if regexp_intrinsics_intact(es, re) { return es.objs[re].b, true; }
    let f, ok = get(es, v_obj(re), A_FLAGS);
    if !ok { return 0, false; }
    if required && is_nullish(f) { return 0, throw_type(es, "RegExp flags are null or undefined"); }
    let fs, coerced = to_string(es, f);
    if !coerced { return 0, false; }
    var bits: i64 = 0;
    for c in str_units(es, fs) {
        if c == 103 { bits = bits | RE_GLOBAL; }
        if c == 117 || c == 118 { bits = bits | RE_UNICODE; }
    }
    return bits, true;
}

recursive fn require_global_regexp(es: Es&, v: Val) -> bool {
    let re, checked = is_regexp(es, v);
    if !checked || !re { return checked; }
    let bits, ok = regexp_public_flags(es, v.r, true);
    if !ok { return false; }
    if (bits & RE_GLOBAL) == 0 { return throw_type(es, "Expected a global regular expression"); }
    return true;
}

recursive fn regexp_match(es: Es&, re: i64, s: i64) -> Val, bool {
    let bits, read = regexp_public_flags(es, re, false);
    if !read { return v_undef(), false; }
    if (bits & RE_GLOBAL) == 0 { return regexp_exec(es, re, s); }
    if !re_write_index(es, re, 0) { return v_undef(), false; }
    let out = array_new(es);
    let uni = (bits & (RE_UNICODE | RE_VSETS)) != 0;
    if regexp_intrinsics_intact(es, re) && builtin_world(es) == 0 {
        let prog = re_prog(es, re);
        let slen = es.strs[s].len;
        let sticky = (bits & RE_STICKY) != 0;
        var pos: i64 = 0;
        while pos <= slen {
            let m = re_exec_at(es, prog, s, pos, sticky);
            if m < 0 {
                if m == RE_NO_ROOM { return v_undef(), re_no_room(es); }
                break;
            }
            let e = es.re_caps[1];
            el_push(es, out, v_str(str_slice(es, s, m, e)));
            if e == m { pos = advance_index(es, s, e, uni); } else { pos = e; }
        }
        if !re_write_index(es, re, 0) { return v_undef(), false; }
        if es.objs[out].el_len == 0 { return v_null(), true; }
        return v_obj(out), true;
    }
    loop {
        let r, ok = regexp_exec(es, re, s);
        if !ok { return v_undef(), false; }
        if r.k == VK_NULL { break; }
        let m, ok2 = get_index(es, r, 0.0);
        if !ok2 { return v_undef(), false; }
        let ms, ok3 = to_string(es, m);
        if !ok3 { return v_undef(), false; }
        el_push(es, out, v_str(ms));
        if es.strs[ms].len == 0 {
            let li, ok4 = re_get_last_index(es, re);
            if !ok4 || !re_write_index(es, re, advance_index(es, s, li, uni)) { return v_undef(), false; }
        }
    }
    if es.objs[out].el_len == 0 { return v_null(), true; }
    return v_obj(out), true;
}

recursive fn regexp_search(es: Es&, re: i64, s: i64) -> Val, bool {
    let prev, okp = get(es, v_obj(re), A_LAST_INDEX);
    if !okp { return v_undef(), false; }
    if !same_value(es, prev, v_int(0)) && !re_write_index(es, re, 0) { return v_undef(), false; }
    let r, ok = regexp_exec(es, re, s);
    if !ok { return v_undef(), false; }
    let current, read = get(es, v_obj(re), A_LAST_INDEX);
    if !read { return v_undef(), false; }
    if !same_value(es, current, prev) && !re_assign_index(es, re, prev) { return v_undef(), false; }
    if r.k == VK_NULL { return v_int(-1), true; }
    return get(es, r, A_INDEX);
}

const RE_CUSTOM_MATCHER: i64 = 256;

// Symbol.split and Symbol.matchAll create a fresh matcher. Species, flags,
// construction and lastIndex are all separately observable operations.
recursive fn regexp_matcher(es: Es&, re: i64, split: bool) -> i64, i64, bool {
    let rx = v_obj(re);
    let ctor, got = get(es, rx, A_CONSTRUCTOR);
    if !got { return -1, 0, false; }
    var c = v_obj(js_intrinsic(es, C_REGEXP));
    if ctor.k != VK_UNDEF {
        if ctor.k != VK_OBJ { return -1, 0, throw_type(es, "RegExp constructor must be an object"); }
        let species, ok = get(es, ctor, key_sym(SYM_SPECIES));
        if !ok { return -1, 0, false; }
        if !is_nullish(species) {
            if !is_ctor(es, species) { return -1, 0, throw_type(es, "RegExp species must be a constructor"); }
            c = species;
        }
    }
    let fv, read = get(es, rx, atom(es, "flags"));
    if !read { return -1, 0, false; }
    let fs, coerced = to_string(es, fv);
    if !coerced { return -1, 0, false; }
    var bits: i64 = 0;
    for ch in str_units(es, fs) {
        if ch == 103 { bits = bits | RE_GLOBAL; }
        if ch == 117 || ch == 118 { bits = bits | RE_UNICODE; }
        if ch == 121 { bits = bits | RE_STICKY; }
    }
    var flags = fs;
    if split && (bits & RE_STICKY) == 0 { flags = str_concat(es, fs, atom(es, "y")); }
    if flags < 0 { return -1, 0, throw_length(es); }
    let base = es.sp;
    push(es, c); push(es, v_undef()); push(es, rx); push(es, v_str(flags));
    let matcher, made = construct_at(es, base + 2, 2, c);
    if !made { return -1, 0, false; }
    // Only the built-in constructor is guaranteed to return a fresh,
    // unobservable matcher. A custom species can retain its lastIndex.
    if split && c.r != js_intrinsic(es, C_REGEXP) { bits = bits | RE_CUSTOM_MATCHER; }
    return matcher.r, bits, true;
}

recursive fn regexp_match_all(es: Es&, re: i64, s: i64) -> Val, bool {
    let clone, bits, ok = regexp_matcher(es, re, false);
    if !ok { return v_undef(), false; }
    let li, ok2 = re_get_last_index(es, re);
    if !ok2 || !re_write_index(es, clone, li) { return v_undef(), false; }
    let it = obj_new(es, js_intrinsic(es, P_REGEXP_ITER), OC_ITER);
    es.objs[it].a = ITK_REGEXP;
    es.objs[it].b = clone;
    es.objs[it].c = s;
    es.objs[it].d = bits;
    return v_obj(it), true;
}

recursive fn regexp_iter_step(es: Es&, it: i64) -> Val, bool, bool {
    let bits = es.objs[it].d;
    if bits < 0 { return v_undef(), true, true; }
    let re = es.objs[it].b;
    let s = es.objs[it].c;
    let r, ok = regexp_exec(es, re, s);
    if !ok { return v_undef(), true, false; }
    if r.k == VK_NULL { es.objs[it].d = -1; return v_undef(), true, true; }
    if (bits & RE_GLOBAL) == 0 { es.objs[it].d = -1; return r, false, true; }
    let m, ok2 = get_index(es, r, 0.0);
    if !ok2 { return v_undef(), true, false; }
    let ms, ok3 = to_string(es, m);
    if !ok3 { return v_undef(), true, false; }
    if es.strs[ms].len == 0 {
        let li, ok4 = re_get_last_index(es, re);
        if !ok4 || !re_write_index(es, re, advance_index(es, s, li, (bits & RE_UNICODE) != 0)) { return v_undef(), true, false; }
    }
    return r, false, true;
}

// Answers -1 when it takes too many steps, and -2 when the text would be too long.
fn re_replace_plain(es: Es&, prog: i64, s: i64, rs: i64, m0: i64, global: bool, sticky: bool, uni: bool) -> i64, i64 {
    let slen = es.strs[s].len;
    let rlen = es.strs[rs].len;
    let s_start = es.strs[s].start;
    let rs_start = es.strs[rs].start;
    let base = prog * RP_STRIDE;
    let first: i64 = es.re_progs[base + 4];
    let fk: i64 = es.re_progs[base + 5] >> 1;
    let single = !global || first == RE_AT_START || fk == RF_LIT_EOL || fk == RF_ILIT_EOL ||
                 (fk == RF_ATOM_EOL && (es.re_progs[base + 7] < 0 || es.re_code[es.re_progs[base + 7] + 1] > 0));
    if single {
        let e = es.re_caps[1];
        let total = m0 + rlen + (slen - e);
        if total == 0 { return A_EMPTY, e; }
        if !text_fits(es, total) { return -2, 0; }
        let u0 = es.units.len;
        es.units.resize(u0 + total, 0);
        if m0 > 0 { es.units[u0..u0 + m0].copy_from(es.units[s_start..s_start + m0]); }
        if rlen > 0 { es.units[u0 + m0..u0 + m0 + rlen].copy_from(es.units[rs_start..rs_start + rlen]); }
        let tlen = slen - e;
        if tlen > 0 { es.units[u0 + m0 + rlen..u0 + total].copy_from(es.units[s_start + e..s_start + slen]); }
        return js_tail(es, u0), e;
    }
    if !sticky && fk == RF_LIT {
        let lit_start: i64 = es.re_progs[base + 6];
        let lit_len: i64 = es.re_progs[base + 7];
        let c0: i64 = es.re_code[lit_start];
        let lim = slen - lit_len;
        let from = es.units.len;
        es.ubuf.clear();
        var whole = true;
        var next_pos: i64 = 0;
        var m = m0;
        var end_e: i64 = 0;
        loop {
            let e = m + lit_len;
            end_e = e;
            whole = text_put(es, s_start + next_pos, s_start + m) && text_put(es, rs_start, rs_start + rlen);
            if !whole { break; }
            next_pos = e;
            var st = e;
            if st > lim { break; }
            m = -1;
            while st <= lim {
                st = re_find_unit(es.units[s_start..s_start + lim + 1], st, c0);
                if st > lim { break; }
                if lit_len == 1 { m = st; break; }
                var ok = true;
                for k in 1..lit_len {
                    if es.units[s_start + st + k] != es.re_code[lit_start + k] { ok = false; break; }
                }
                if ok { m = st; break; }
                st += 1;
            }
            if m < 0 { break; }
        }
        let id = text_put_done(es, from, whole && text_put(es, s_start + next_pos, s_start + slen));
        return if id < 0 { -2 } else { id }, end_e;
    }
    if !sticky && fk == RF_ILIT {
        let lit_start: i64 = es.re_progs[base + 6];
        let lit_len: i64 = es.re_progs[base + 7];
        let code0: i64 = es.re_code[lit_start];
        let mask0 = code0 >> 16;
        let want0 = code0 & 0xFFFF;
        let lim = slen - lit_len;
        let from = es.units.len;
        es.ubuf.clear();
        var whole = true;
        var next_pos: i64 = 0;
        var m = m0;
        var end_e: i64 = 0;
        loop {
            let e = m + lit_len;
            end_e = e;
            whole = text_put(es, s_start + next_pos, s_start + m) && text_put(es, rs_start, rs_start + rlen);
            if !whole { break; }
            next_pos = e;
            var st = e;
            if st > lim { break; }
            m = -1;
            while st <= lim {
                st = if mask0 != 0 { re_find_unit_icase(es.units[s_start..s_start + lim + 1], st, want0) }
                     else { re_find_unit(es.units[s_start..s_start + lim + 1], st, want0) };
                if st > lim { break; }
                if lit_len == 1 { m = st; break; }
                var ok = true;
                for k in 1..lit_len {
                    let code: i64 = es.re_code[lit_start + k];
                    if (es.units[s_start + st + k] | (code >> 16)) != (code & 0xFFFF) { ok = false; break; }
                }
                if ok { m = st; break; }
                st += 1;
            }
            if m < 0 { break; }
        }
        let id = text_put_done(es, from, whole && text_put(es, s_start + next_pos, s_start + slen));
        return if id < 0 { -2 } else { id }, end_e;
    }
    let ncap: i64 = es.re_progs[base + 1];
    if !sticky && fk == RF_NONE && ncap == 1 && !uni {
        let root: i64 = es.re_progs[base];
        let rk = es.re_code[root];
        var atom: i64 = root;
        var least: i64 = 1;
        var most: i64 = 1;
        if rk == RN_REPEAT && (es.re_code[root + 3] & (RQ_GREEDY | RQ_ONE)) == (RQ_GREEDY | RQ_ONE) {
            least = es.re_code[root + 1];
            most = es.re_code[root + 2];
            atom = es.re_code[root + 4];
        }
        if least > 0 && (atom != root || rk == RN_CHAR || rk == RN_CLASS || rk == RN_ANY) {
            es.re_s_start = s_start;
            es.re_s_len = slen;
            es.re_flags = es.re_progs[base + 2];
            var lo: u64 = 0;
            var hi: u64 = 0;
            var mode: i32 = 0;
            if first < RE_AT_START {
                let mask = -3 - first;
                lo = re_mask(es, mask);
                hi = re_mask(es, mask + 2);
                mode = es.re_code[mask + 4];
            }
            let skip = first >= 0 || first < RE_AT_START;
            let from = es.units.len;
            es.ubuf.clear();
            var whole = true;
            var next_pos: i64 = 0;
            var m = m0;
            var e = es.re_caps[1];
            var end_e: i64 = 0;
            loop {
                end_e = e;
                whole = text_put(es, s_start + next_pos, s_start + m) && text_put(es, rs_start, rs_start + rlen);
                if !whole { break; }
                next_pos = e;
                var st = e;
                m = -1;
                while st < slen {
                    if skip {
                        st = re_skip(es, st, first, lo, hi, mode);
                        if st >= slen { break; }
                    }
                    var p = st;
                    while p < slen && (most < 0 || p - st < most) {
                        let c: i64 = es.units[s_start + p];
                        if first >= 0 {
                            if c != first { break; }
                        } else if c < 128 && first < RE_AT_START {
                            if !re_ascii(lo, hi, c) { break; }
                        } else if re_single(es, atom, p) < 0 { break; }
                        p += 1;
                    }
                    if p - st >= least {
                        m = st;
                        e = p;
                        break;
                    }
                    st = p + 1;
                }
                if m < 0 { break; }
            }
            let id = text_put_done(es, from, whole && text_put(es, s_start + next_pos, s_start + slen));
            return if id < 0 { -2 } else { id }, end_e;
        }
    }
    let from = es.units.len;
    es.ubuf.clear();
    var next_pos: i64 = 0;
    var m = m0;
    var end_e: i64 = 0;
    loop {
        let e = es.re_caps[1];
        end_e = e;
        if m > next_pos && !text_put(es, s_start + next_pos, s_start + m) || !text_put(es, rs_start, rs_start + rlen) { es.units.resize(from); return -2, 0; }
        next_pos = e;
        let npos = if e == m { advance_index(es, s, e, uni) } else { e };
        if npos > slen { break; }
        m = re_exec_at(es, prog, s, npos, sticky);
        if m < 0 {
            if m == RE_NO_ROOM { es.units.resize(from); return -1, 0; }
            break;
        }
    }
    let whole = next_pos >= slen || text_put(es, s_start + next_pos, s_start + slen);
    let id = text_put_done(es, from, whole);
    return if id < 0 { -2 } else { id }, end_e;
}

recursive fn regexp_replace(es: Es&, re: i64, s: i64, rep: Val) -> Val, bool {
    let fnrep = is_callable(es, rep);
    var rs = A_EMPTY;
    if !fnrep { let x, ok = to_string(es, rep); if !ok { return v_undef(), false; } rs = x; }
    let intact = regexp_intrinsics_intact(es, re);
    var bits: i64 = 0;
    if intact {
        bits = es.objs[re].b;
    } else {
        let fb, read = regexp_public_flags(es, re, false);
        if !read { return v_undef(), false; }
        bits = fb;
    }
    let global = (bits & RE_GLOBAL) != 0;
    let uni = (bits & (RE_UNICODE | RE_VSETS)) != 0;
    if intact && builtin_world(es) == 0 {
        let sticky = (bits & RE_STICKY) != 0;
        let slen = es.strs[s].len;
        let prog0 = re_prog(es, re);
        let pbase0 = prog0 * RP_STRIDE;
        let has_names0 = (es.re_progs[pbase0 + 5] & RP_HAS_NAMES) != 0;
        if !fnrep {
            var has_dollar = false;
            let rlen = es.strs[rs].len;
            let rs_start = es.strs[rs].start;
            for i in rlen { if es.units[rs_start + i] == 36 { has_dollar = true; break; } }
            if !has_dollar || !has_names0 {
                var pos: i64 = 0;
                if global {
                    if !re_write_index(es, re, 0) { return v_undef(), false; }
                } else {
                    let f_li: i64 = es.objs[re].first;
                    if f_li >= 0 && es.props[f_li].key == A_LAST_INDEX &&
                       (es.props[f_li].flags & (PF_ACCESSOR | PF_DELETED)) == 0 && es.props[f_li].v < PV_TAG {
                        if sticky {
                            let n = binary::f64_of_bits(es.props[f_li].v);
                            if n > 0.0 {
                                pos = if n >= 9007199254740991.0 { 9007199254740991 } else { trunc_f(n) as! i64 };
                            }
                        }
                    } else {
                        let idx, ok_li = re_get_last_index(es, re);
                        if !ok_li { return v_undef(), false; }
                        if sticky { pos = idx; }
                    }
                }
                if pos > slen {
                    if sticky && !re_write_index(es, re, 0) { return v_undef(), false; }
                    return v_str(s), true;
                }
                let prog = re_prog(es, re);
                let ncap = es.re_progs[prog * RP_STRIDE + 1];
                let m0 = re_exec_at(es, prog, s, pos, sticky);
                if m0 < 0 {
                    if m0 == RE_NO_ROOM { return v_undef(), re_no_room(es); }
                    if (global || sticky) && !re_write_index(es, re, 0) { return v_undef(), false; }
                    return v_str(s), true;
                }
                if !has_dollar {
                    let res_id, end_e = re_replace_plain(es, prog, s, rs, m0, global, sticky, uni);
                    if res_id < 0 { return v_undef(), if res_id == -1 { re_no_room(es) } else { throw_length(es) }; }
                    if global {
                        if !re_write_index(es, re, 0) { return v_undef(), false; }
                    } else if sticky {
                        if !re_write_index(es, re, end_e) { return v_undef(), false; }
                    }
                    return v_str(res_id), true;
                }
                let s_start = es.strs[s].start;
                let r_start = es.strs[rs].start;
                let from = es.units.len;
                es.ubuf.clear();
                var whole = true;
                var next_pos: i64 = 0;
                var m = m0;
                var end_e: i64 = 0;
                loop {
                    let e = es.re_caps[1];
                    end_e = e;
                    if m > next_pos { whole = whole && text_put(es, s_start + next_pos, s_start + m); }
                    var ri: i64 = 0;
                    var seg: i64 = 0;
                    while ri < rlen {
                        if es.units[r_start + ri] == 36 && ri + 1 < rlen {
                            let d = es.units[r_start + ri + 1] as i64;
                            if d == 36 {
                                if ri > seg { whole = whole && text_put(es, r_start + seg, r_start + ri); }
                                es.ubuf.push(36);
                                ri += 2; seg = ri; continue;
                            }
                            if d == 38 {
                                if ri > seg { whole = whole && text_put(es, r_start + seg, r_start + ri); }
                                if e > m { whole = whole && text_put(es, s_start + m, s_start + e); }
                                ri += 2; seg = ri; continue;
                            }
                            if d == 96 {
                                if ri > seg { whole = whole && text_put(es, r_start + seg, r_start + ri); }
                                if m > 0 { whole = whole && text_put(es, s_start, s_start + m); }
                                ri += 2; seg = ri; continue;
                            }
                            if d == 39 {
                                if ri > seg { whole = whole && text_put(es, r_start + seg, r_start + ri); }
                                if e < slen { whole = whole && text_put(es, s_start + e, s_start + slen); }
                                ri += 2; seg = ri; continue;
                            }
                            if d >= 48 && d <= 57 {
                                var num = d - 48;
                                var used: i64 = 2;
                                if ri + 2 < rlen {
                                    let d2 = es.units[r_start + ri + 2] as i64;
                                    if d2 >= 48 && d2 <= 57 && num * 10 + (d2 - 48) < ncap && num * 10 + (d2 - 48) >= 1 {
                                        num = num * 10 + (d2 - 48);
                                        used = 3;
                                    }
                                }
                                if num >= 1 && num < ncap {
                                    if ri > seg { whole = whole && text_put(es, r_start + seg, r_start + ri); }
                                    let cs = es.re_caps[num * 2];
                                    let ce = es.re_caps[num * 2 + 1];
                                    if cs >= 0 && ce > cs { whole = whole && text_put(es, s_start + cs, s_start + ce); }
                                    ri += used; seg = ri; continue;
                                }
                            }
                        }
                        ri += 1;
                    }
                    if seg < rlen { whole = whole && text_put(es, r_start + seg, r_start + rlen); }
                    if !whole { break; }
                    next_pos = e;
                    if !global { break; }
                    let npos = if e == m { advance_index(es, s, e, uni) } else { e };
                    if npos > slen { break; }
                    m = re_exec_at(es, prog, s, npos, sticky);
                    if m < 0 {
                        if m == RE_NO_ROOM { es.units.resize(from); return v_undef(), re_no_room(es); }
                        break;
                    }
                }
                if next_pos < slen { whole = whole && text_put(es, s_start + next_pos, s_start + slen); }
                let res_id = text_put_done(es, from, whole);
                if res_id < 0 { return v_undef(), throw_length(es); }
                if global {
                    if !re_write_index(es, re, 0) { return v_undef(), false; }
                } else if sticky {
                    if !re_write_index(es, re, end_e) { return v_undef(), false; }
                }
                return v_str(res_id), true;
            }
        } else if !has_names0 {
            let f_li: i64 = es.objs[re].first;
            let plain_li = global || (f_li >= 0 && es.props[f_li].key == A_LAST_INDEX &&
                (es.props[f_li].flags & (PF_ACCESSOR | PF_DELETED)) == 0 && es.props[f_li].v < PV_TAG);
            if plain_li {
                var pos: i64 = 0;
                if global {
                    if !re_write_index(es, re, 0) { return v_undef(), false; }
                } else if sticky {
                    let n = binary::f64_of_bits(es.props[f_li].v);
                    if n > 0.0 {
                        pos = if n >= 9007199254740991.0 { 9007199254740991 } else { trunc_f(n) as! i64 };
                    }
                }
                if pos > slen {
                    if sticky && !re_write_index(es, re, 0) { return v_undef(), false; }
                    return v_str(s), true;
                }
                let prog = prog0;
                let ncap = es.re_progs[pbase0 + 1];
                let m0 = re_exec_at(es, prog, s, pos, sticky);
                if m0 < 0 {
                    if m0 == RE_NO_ROOM { return v_undef(), re_no_room(es); }
                    if (global || sticky) && !re_write_index(es, re, 0) { return v_undef(), false; }
                    return v_str(s), true;
                }
                let cb_plain_fn = rep.k == VK_OBJ && es.objs[rep.r].cls == OC_FUNC &&
                    (es.tmpls[es.objs[rep.r].a].flags & (TF_GEN | TF_ASYNC | TF_CTOR)) == 0;
                if !global {
                    let e0 = es.re_caps[1];
                    if sticky && !re_write_index(es, re, e0) { return v_undef(), false; }
                    let cb0 = es.sp;
                    push(es, rep);
                    push(es, v_undef());
                    push(es, v_str(str_slice(es, s, m0, e0)));
                    for ci in 1..ncap {
                        let cs = es.re_caps[ci * 2];
                        let ce = es.re_caps[ci * 2 + 1];
                        if cs < 0 || ce < 0 { push(es, v_undef()); }
                        else { push(es, v_str(str_slice(es, s, cs, ce))); }
                    }
                    push(es, v_int(m0));
                    push(es, v_str(s));
                    var x = v_undef();
                    var ok8 = false;
                    if cb_plain_fn {
                        let rv, okc = call_plain_func(es, rep.r, cb0 + 2, ncap + 2);
                        x = rv; ok8 = okc;
                    } else {
                        let rv, okc = call_at(es, cb0 + 2, ncap + 2);
                        x = rv; ok8 = okc;
                    }
                    if !ok8 { return v_undef(), false; }
                    let xs, ok9 = to_string(es, x);
                    if !ok9 { return v_undef(), false; }
                    let s_start = es.strs[s].start;
                    let xs_st = es.strs[xs];
                    let from = es.units.len;
                    es.ubuf.clear();
                    let whole = text_put(es, s_start, s_start + m0) && text_put(es, xs_st.start, xs_st.start + xs_st.len) &&
                        text_put(es, s_start + e0, s_start + slen);
                    return text_result(es, text_put_done(es, from, whole));
                }
                let stride = ncap * 2;
                let cmark = es.ktmp.len;
                var m = m0;
                loop {
                    let e = es.re_caps[1];
                    es.ktmp.append(es.re_caps[0..stride]);
                    let npos = if e == m { advance_index(es, s, e, uni) } else { e };
                    if npos > slen { break; }
                    m = re_exec_at(es, prog, s, npos, sticky);
                    if m < 0 {
                        if m == RE_NO_ROOM { es.ktmp.resize(cmark); return v_undef(), re_no_room(es); }
                        break;
                    }
                }
                if !re_write_index(es, re, 0) { es.ktmp.resize(cmark); return v_undef(), false; }
                let nmatches = (es.ktmp.len - cmark) / stride;
                let rb = es.sp;
                var pace = call_pace(es);
                for mi in nmatches {
                    let off = cmark + mi * stride;
                    let ms0 = es.ktmp[off];
                    let me0 = es.ktmp[off + 1];
                    let cb0 = es.sp;
                    push(es, rep);
                    push(es, v_undef());
                    push(es, v_str(str_slice(es, s, ms0, me0)));
                    for ci in 1..ncap {
                        let cs = es.ktmp[off + ci * 2];
                        let ce = es.ktmp[off + ci * 2 + 1];
                        if cs < 0 || ce < 0 { push(es, v_undef()); }
                        else { push(es, v_str(str_slice(es, s, cs, ce))); }
                    }
                    push(es, v_int(ms0));
                    push(es, v_str(s));
                    var x = v_undef();
                    var ok8 = false;
                    if cb_plain_fn {
                        let rv, okc = call_plain_func(es, rep.r, cb0 + 2, ncap + 2);
                        x = rv; ok8 = okc;
                    } else {
                        let rv, okc = call_at(es, cb0 + 2, ncap + 2);
                        x = rv; ok8 = okc;
                    }
                    if !ok8 { es.sp = rb; es.ktmp.resize(cmark); return v_undef(), false; }
                    let xs, ok9 = to_string(es, x);
                    if !ok9 { es.sp = rb; es.ktmp.resize(cmark); return v_undef(), false; }
                    push(es, v_str(xs));
                    between_calls(es, pace);
                }
                let s_start = es.strs[s].start;
                let from = es.units.len;
                es.ubuf.clear();
                var whole = true;
                var next_pos: i64 = 0;
                for mi in nmatches {
                    let off = cmark + mi * stride;
                    let ms0 = es.ktmp[off];
                    let me0 = es.ktmp[off + 1];
                    let rep_id = es.stack[rb + mi].r;
                    let rep_st = es.strs[rep_id];
                    whole = text_put(es, s_start + next_pos, s_start + ms0) && text_put(es, rep_st.start, rep_st.start + rep_st.len);
                    if !whole { break; }
                    next_pos = me0;
                }
                es.sp = rb;
                es.ktmp.resize(cmark);
                whole = whole && text_put(es, s_start + next_pos, s_start + slen);
                return text_result(es, text_put_done(es, from, whole));
            }
        }
    }
    if global && !re_write_index(es, re, 0) { return v_undef(), false; }
    // collect match results on the value stack
    let rb = es.sp;
    loop {
        let r, ok = regexp_exec(es, re, s);
        if !ok { es.sp = rb; return v_undef(), false; }
        if r.k == VK_NULL { break; }
        push(es, r);
        if !global { break; }
        let m, ok2 = get_index(es, r, 0.0);
        if !ok2 { es.sp = rb; return v_undef(), false; }
        let ms, ok3 = to_string(es, m);
        if !ok3 { es.sp = rb; return v_undef(), false; }
        if es.strs[ms].len == 0 {
            let li, ok4 = re_get_last_index(es, re);
            if !ok4 || !re_write_index(es, re, advance_index(es, s, li, uni)) { es.sp = rb; return v_undef(), false; }
        }
    }
    let nres = es.sp - rb;
    let slen = es.strs[s].len;
    let mark = es.ktmp.len;
    var next_pos: i64 = 0;
    for ri in nres {
        let r = es.stack[rb + ri];
        let nc, okn = len_of(es, r);
        if !okn { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
        let mv, ok1 = get_index(es, r, 0.0);
        if !ok1 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
        let matched, ok2 = to_string(es, mv);
        if !ok2 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
        let mlen = es.strs[matched].len;
        let pv, ok3 = get(es, r, A_INDEX);
        if !ok3 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
        let pn, ok4 = to_number(es, pv);
        if !ok4 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
        let pos = rel_index_pos(pn, slen);
        // captures on the stack: [rep, undefined, matched, caps..., pos, s, groups?]
        let cb0 = es.sp;
        push(es, rep);
        push(es, v_undef());
        push(es, v_str(matched));
        let cb = es.sp;
        for i in 1..max(nc, 1) {
            let cv, ok5 = get_index(es, r, i as f64);
            if !ok5 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
            if cv.k != VK_UNDEF {
                let x, ok6 = to_string(es, cv);
                if !ok6 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
                push(es, v_str(x));
            } else { push(es, v_undef()); }
        }
        let ncaps = es.sp - cb;
        let gv, ok7 = get(es, r, A_GROUPS);
        if !ok7 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
        var replacement = A_EMPTY;
        if fnrep {
            push(es, v_int(pos));
            push(es, v_str(s));
            var n = 3 + ncaps;
            if gv.k != VK_UNDEF { push(es, gv); n += 1; }
            let x, ok8 = call_at(es, cb0 + 2, n);
            if !ok8 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
            let xs, ok9 = to_string(es, x);
            if !ok9 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
            replacement = xs;
        } else {
            var groups = gv;
            if gv.k != VK_UNDEF && gv.k != VK_OBJ {
                let obj, boxed = to_object(es, gv);
                if !boxed { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
                groups = v_obj(obj);
            }
            let expanded, ok8 = expand_replacement_vals(es, rs, s, pos, matched, cb, ncaps, groups);
            if !ok8 { es.sp = rb; es.ktmp.resize(mark); return v_undef(), false; }
            replacement = expanded;
        }
        es.sp = cb0;
        if pos >= next_pos {
            es.ktmp.push(str_slice(es, s, next_pos, pos));
            es.ktmp.push(replacement);
            next_pos = pos + mlen;
        }
    }
    es.sp = rb;
    if next_pos < slen { es.ktmp.push(str_slice(es, s, next_pos, slen)); }
    return text_result(es, concat_ktmp(es, mark));
}

// Replacement template expansion with capture values (strings or undefined).
// Captures are es.stack[cb..cb+m] (strings or undefined).
// The parts go to es.ktmp first, each as a string, where it begins there and its length.
fn expand_part(es: Es&, id: i64, from: i64, len: i64) {
    if len > 0 { es.ktmp.push(id); es.ktmp.push(from); es.ktmp.push(len); }
}
recursive fn expand_replacement_vals(es: Es&, repl: i64, s: i64, pos: i64, matched: i64, cb: i64, m: i64, groups: Val) -> i64, bool {
    // Named capture getters and coercion can append arbitrary strings to
    // the engine's string store. Keep partial output private until done.
    let mlen = es.strs[matched].len;
    let mark = es.ktmp.len;
    let rl = es.strs[repl].len;
    let slen = es.strs[s].len;
    var i: i64 = 0;
    while i < rl && unit_at(es, repl, i) != 36 { i += 1; }
    if i == rl { return repl, true; }
    var text: i64 = 0; // plain text of repl up to i that is no part yet
    while i < rl {
        let c = unit_at(es, repl, i);
        if c == 36 && i + 1 < rl {
            let d = unit_at(es, repl, i + 1);
            if d == 36 { expand_part(es, repl, text, i + 1 - text); i += 2; text = i; continue; }
            if d == 38 { expand_part(es, repl, text, i - text); expand_part(es, matched, 0, mlen); i += 2; text = i; continue; }
            if d == 96 { expand_part(es, repl, text, i - text); expand_part(es, s, 0, pos); i += 2; text = i; continue; }
            if d == 39 { expand_part(es, repl, text, i - text); expand_part(es, s, pos + mlen, slen - pos - mlen); i += 2; text = i; continue; }
            if d >= 48 && d <= 57 {
                var num = d - 48;
                var used: i64 = 2;
                if i + 2 < rl {
                    let e = unit_at(es, repl, i + 2);
                    if e >= 48 && e <= 57 && num * 10 + (e - 48) <= m && num * 10 + (e - 48) >= 1 { num = num * 10 + (e - 48); used = 3; }
                }
                if num >= 1 && num <= m {
                    let cv = es.stack[cb + num - 1];
                    expand_part(es, repl, text, i - text);
                    if cv.k == VK_STR { expand_part(es, cv.r, 0, es.strs[cv.r].len); }
                    i += used;
                    text = i;
                    continue;
                }
            }
            if d == 60 && groups.k != VK_UNDEF {
                var j = i + 2;
                while j < rl && unit_at(es, repl, j) != 62 { j += 1; }
                if j < rl {
                    expand_part(es, repl, text, i - text);
                    let name = str_slice(es, repl, i + 2, j);
                    let key = intern(es, name);
                    let gv, ok = get(es, groups, key);
                    if !ok { es.ktmp.resize(mark); return -1, false; }
                    if gv.k != VK_UNDEF {
                        let gs, ok2 = to_string(es, gv);
                        if !ok2 { es.ktmp.resize(mark); return -1, false; }
                        expand_part(es, gs, 0, es.strs[gs].len);
                    }
                    i = j + 1;
                    text = i;
                    continue;
                }
            }
        }
        i += 1;
    }
    expand_part(es, repl, text, rl - text);
    let start = es.units.len;
    var whole = true;
    var k = mark;
    while whole && k < es.ktmp.len {
        let lo = es.strs[es.ktmp[k]].start + es.ktmp[k + 1];
        whole = units_copy(es, lo, lo + es.ktmp[k + 2]);
        k += 3;
    }
    es.ktmp.resize(mark);
    let id = text_done(es, start, whole);
    if id < 0 { return -1, throw_length(es); }
    return id, true;
}

fn regexp_getter(es: Es&, obj: i64, key: i64, id: i64) -> bool {
    let p = own(es, obj, key);
    if p < 0 || (es.props[p].flags & PF_ACCESSOR) == 0 { return false; }
    let g = es.accessors[prop_access(es.props[p])].getter;
    return g >= 0 && es.objs[g].cls == OC_NATIVE && es.objs[g].a == id;
}

// The prototype version covers property additions,
// removals, descriptor changes and GC. Assignment to writable data
// properties can keep the same slots, so always read their values.
fn regexp_intrinsics_intact(es: Es&, rx: i64) -> bool {
    if es.objs[rx].cls != OC_REGEXP || es.objs[rx].count != 1 || es.objs[rx].seed_idx >= 0 { return false; }
    let f = es.objs[rx].first as i64;
    if f < 0 || es.props[f].key != A_LAST_INDEX { return false; }
    let proto = js_intrinsic(es, P_REGEXP);
    if es.objs[rx].proto != proto { return false; }
    let ctor = js_intrinsic(es, C_REGEXP);
    if es.regexp_proto != proto || es.regexp_proto_ver != es.proto_ver {
        let cp = own(es, proto, A_CONSTRUCTOR);
        if es.exec_atom < 0 { es.exec_atom = atom(es, "exec") as i32; }
        let ep = own(es, proto, es.exec_atom);
        let mp = own(es, proto, key_sym(SYM_MATCH));
        let rp = own(es, proto, key_sym(SYM_REPLACE));
        if cp < 0 || ep < 0 || mp < 0 || ((es.props[cp].flags | es.props[ep].flags | es.props[mp].flags) & PF_ACCESSOR) != 0 { return false; }
        if !regexp_getter(es, ctor, key_sym(SYM_SPECIES), 870) ||
           !regexp_getter(es, proto, A_FLAGS, 955) || !regexp_getter(es, proto, A_GLOBAL, 956) ||
           !regexp_getter(es, proto, atom(es, "ignoreCase"), 957) || !regexp_getter(es, proto, atom(es, "multiline"), 958) ||
           !regexp_getter(es, proto, atom(es, "sticky"), 959) || !regexp_getter(es, proto, atom(es, "unicode"), 960) ||
           !regexp_getter(es, proto, atom(es, "dotAll"), 961) || !regexp_getter(es, proto, atom(es, "hasIndices"), 962) ||
           !regexp_getter(es, proto, atom(es, "unicodeSets"), 970) { return false; }
        mark_proto(es, proto);
        mark_proto(es, ctor);
        es.regexp_proto = proto;
        es.regexp_proto_ver = es.proto_ver;
        es.regexp_ctor_slot = cp;
        es.regexp_exec_slot = ep;
        es.regexp_match_slot = mp;
        es.regexp_replace_slot = if rp >= 0 && (es.props[rp].flags & PF_ACCESSOR) == 0 { rp } else { -1 };
    }
    let exec = val_unpack(es.props[es.regexp_exec_slot].v);
    return es.props[es.regexp_ctor_slot].v == val_pack(v_obj(ctor)) &&
        exec.k == VK_OBJ && es.objs[exec.r].cls == OC_NATIVE && es.objs[exec.r].a == 951;
}

fn regexp_replace_fast_ok(es: Es&, rx: i64, all: bool) -> bool {
    if es.kept_any || !regexp_intrinsics_intact(es, rx) { return false; }
    let rp = es.regexp_replace_slot;
    if rp < 0 { return false; }
    let mv = es.props[rp].v;
    if mv < PV_TAG || pv_k(mv) != VK_OBJ { return false; }
    let mo = pv_r(mv) as i64;
    if es.objs[mo].cls != OC_NATIVE || es.objs[mo].a != 964 { return false; }
    let bw = builtin_world(es);
    if !((!child_builtin(es.objs[mo]) && bw == 0) ||
         (child_builtin(es.objs[mo]) && world_realm(pv_r(es.objs[mo].pv)) == bw)) {
        return false;
    }
    if all {
        let mp = es.regexp_match_slot;
        if mp < 0 { return false; }
        if !truthy(es, val_unpack(es.props[mp].v)) { return false; }
        if (es.objs[rx].b & RE_GLOBAL) == 0 { return false; }
    }
    return true;
}

fn regexp_flags_getters_intact(es: Es&, rx: i64) -> bool {
    if es.kept_any || es.objs[rx].cls != OC_REGEXP || es.objs[rx].seed_idx >= 0 { return false; }
    let cnt = es.objs[rx].count as i64;
    if cnt > 1 { return false; }
    if cnt == 1 {
        let f = es.objs[rx].first as i64;
        if f < 0 || es.props[f].key != A_LAST_INDEX { return false; }
    }
    let proto: i64 = es.objs[rx].proto;
    if proto < 0 || es.objs[proto].cls != OC_PLAIN { return false; }
    if es.regexp_flags_proto == proto && es.regexp_flags_ver == es.proto_ver { return true; }
    if !regexp_getter(es, proto, A_GLOBAL, 956) ||
       !regexp_getter(es, proto, atom(es, "ignoreCase"), 957) ||
       !regexp_getter(es, proto, atom(es, "multiline"), 958) ||
       !regexp_getter(es, proto, atom(es, "sticky"), 959) ||
       !regexp_getter(es, proto, atom(es, "unicode"), 960) ||
       !regexp_getter(es, proto, atom(es, "dotAll"), 961) ||
       !regexp_getter(es, proto, atom(es, "hasIndices"), 962) ||
       !regexp_getter(es, proto, atom(es, "unicodeSets"), 970) { return false; }
    mark_proto(es, proto);
    es.regexp_flags_proto = proto;
    es.regexp_flags_ver = es.proto_ver;
    return true;
}

recursive fn regexp_split(es: Es&, rx: i64, s: i64, limv: Val) -> Val, bool {
    // An object limit can run code between creating and using the splitter.
    if (limv.k == VK_UNDEF || limv.k == VK_NUM) && regexp_intrinsics_intact(es, rx) {
        let limit = if limv.k == VK_UNDEF { 4294967295 } else { to_uint32(limv.n) };
        let result = array_new(es);
        if limit == 0 { return v_obj(result), true; }
        return regexp_split_native(es, rx, s, limit, result);
    }
    let re, flags, ok = regexp_matcher(es, rx, true);
    if !ok { return v_undef(), false; }
    var lim: i64 = 4294967295;
    if limv.k != VK_UNDEF {
        let n, converted = to_number(es, limv);
        if !converted { return v_undef(), false; }
        lim = to_uint32(n);
    }
    let out = array_new(es);
    if lim == 0 { return v_obj(out), true; }
    let proto = js_intrinsic(es, P_REGEXP);
    // Retain bulk scanning only for a native sticky matcher with no
    // observable overrides. A species constructor can return any object.
    if (flags & RE_CUSTOM_MATCHER) == 0 && es.objs[re].cls == OC_REGEXP &&
       es.objs[re].proto == proto && es.objs[re].count == 1 &&
       (es.objs[re].b & RE_STICKY) != 0 && (es.objs[re].b & (RE_UNICODE | RE_VSETS) != 0) == ((flags & RE_UNICODE) != 0) {
        let p = own(es, proto, atom(es, "exec"));
        if p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0 {
            let v = val_unpack(es.props[p].v);
            let last = own_prop(es, re, A_LAST_INDEX);
            if v.k == VK_OBJ && es.objs[v.r].cls == OC_NATIVE && es.objs[v.r].a == 951 &&
               last >= 0 && (es.props[last].flags & PF_WRITE) != 0 {
                return regexp_split_native(es, re, s, lim, out);
            }
        }
    }
    let size = es.strs[s].len;
    let uni = (flags & RE_UNICODE) != 0;
    if size == 0 {
        let match_value, read = regexp_exec(es, re, s);
        if !read { return v_undef(), false; }
        if match_value.k == VK_NULL { el_push(es, out, v_str(s)); }
        return v_obj(out), true;
    }
    var p: i64 = 0;
    var q: i64 = 0;
    while q < size {
        if !re_write_index(es, re, q) { return v_undef(), false; }
        let result, done = regexp_exec(es, re, s);
        if !done { return v_undef(), false; }
        if result.k == VK_NULL { q = advance_index(es, s, q, uni); continue; }
        let index, read = re_get_last_index(es, re);
        if !read { return v_undef(), false; }
        let end = min(index, size);
        if end == p { q = advance_index(es, s, q, uni); continue; }
        el_push(es, out, v_str(str_slice(es, s, p, q)));
        if es.objs[out].el_len >= lim { return v_obj(out), true; }
        p = end;
        let len, sized = len_of(es, result);
        if !sized { return v_undef(), false; }
        for i in 1..len {
            let cap, got = get_index(es, result, i as f64);
            if !got { return v_undef(), false; }
            el_push(es, out, cap);
            if es.objs[out].el_len >= lim { return v_obj(out), true; }
        }
        q = p;
    }
    el_push(es, out, v_str(str_slice(es, s, p, size)));
    return v_obj(out), true;
}

recursive fn regexp_split_native(es: Es&, re: i64, s: i64, lim: i64, out: i64) -> Val, bool {
    let prog = re_prog(es, re);
    let size = es.strs[s].len;
    let uni = (es.objs[re].b & (RE_UNICODE | RE_VSETS)) != 0;
    if size == 0 {
        let m = re_exec_at(es, prog, s, 0, true);
        if m < 0 {
            if m == RE_NO_ROOM { return v_undef(), re_no_room(es); }
            el_push(es, out, v_str(s));
        }
        return v_obj(out), true;
    }
    let ncap: i64 = es.re_progs[prog * RP_STRIDE + 1];
    var p: i64 = 0;
    var q: i64 = 0;
    while q < size {
        let ms = re_exec_at(es, prog, s, q, false);
        if ms < 0 || ms >= size {
            if ms == RE_NO_ROOM { return v_undef(), re_no_room(es); }
            break;
        }
        var e = es.re_caps[1];
        if e > size { e = size; }
        if e == p { q = advance_index(es, s, ms, uni); continue; }
        el_push(es, out, v_str(str_slice(es, s, p, ms)));
        if es.objs[out].el_len >= lim { return v_obj(out), true; }
        for i in 1..ncap {
            if es.re_caps[i * 2] < 0 { el_push(es, out, v_undef()); }
            else { el_push(es, out, v_str(str_slice(es, s, es.re_caps[i * 2], es.re_caps[i * 2 + 1]))); }
            if es.objs[out].el_len >= lim { return v_obj(out), true; }
        }
        p = e;
        q = p;
        if e == ms { q = advance_index(es, s, ms, uni); }
    }
    el_push(es, out, v_str(str_slice(es, s, p, size)));
    return v_obj(out), true;
}

// Answers -1 when the text would be too long.
fn regexp_source_escaped(es: Es&, src: i64) -> i64 {
    let n = es.strs[src].len;
    if n == 0 { return atom(es, "(?:)"); }
    var need = false;
    for i in n { let c = unit_at(es, src, i); if c == 47 || re_is_lt(c) { need = true; } }
    if !need { return src; }
    let start = es.units.len;
    var look: i64 = 0;
    var in_class = false;
    var i: i64 = 0;
    while i < n {
        if !text_goes_on(es, look) { return text_done(es, start, false); }
        var c = unit_at(es, src, i);
        if c == 92 && i + 1 < n {
            i += 1;
            c = unit_at(es, src, i);
            if !re_is_lt(c) { es.units.push(92); es.units.push(c as! u16); i += 1; continue; }
        }
        if c == 91 { in_class = true; }
        if c == 93 { in_class = false; }
        if c == 47 && !in_class { es.units.push(92); es.units.push(47); }
        else if c == 10 { push_ascii(es.units, "\\n"); }
        else if c == 13 { push_ascii(es.units, "\\r"); }
        else if c == 0x2028 { push_ascii(es.units, "\\u2028"); }
        else if c == 0x2029 { push_ascii(es.units, "\\u2029"); }
        else { es.units.push(c as! u16); }
        i += 1;
    }
    return text_done(es, start, true);
}

recursive fn this_regexp(es: Es&, this: Val, name: const u8[:]) -> i64, bool {
    if this.k == VK_OBJ && es.objs[this.r].cls == OC_REGEXP { return this.r, true; }
    var b: u8[>..] = [];
    b.append("RegExp.prototype.");
    b.append(name);
    b.append(" requires that 'this' be a RegExp object");
    throw_type(es, b[..]);
    return -1, false;
}

recursive fn is_regexp(es: Es&, v: Val) -> bool, bool {
    if v.k != VK_OBJ { return false, true; }
    let matcher, ok = get(es, v, key_sym(SYM_MATCH));
    if !ok { return false, false; }
    if matcher.k != VK_UNDEF { return truthy(es, matcher), true; }
    return es.objs[v.r].cls == OC_REGEXP, true;
}

// Answers -1 when the text would be too long.
fn regexp_escape(es: Es&, s: i64) -> i64 {
    let hex = "0123456789abcdef";
    let start = es.units.len;
    let len = es.strs[s].len;
    var i: i64 = 0;
    var look: i64 = 0;
    while i < len {
        if !text_goes_on(es, look) { return text_done(es, start, false); }
        let c = unit_at(es, s, i);
        let first = i == 0 && ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'));
        let syntax = c == '^' || c == '$' || c == 92 || c == '.' || c == '*' || c == '+' || c == '?' ||
                     c == '(' || c == ')' || c == '[' || c == ']' || c == '{' || c == '}' || c == '|' || c == '/';
        let punct = c == ',' || c == '-' || c == '=' || c == '<' || c == '>' || c == '#' || c == '&' ||
                    c == '!' || c == '%' || c == ':' || c == ';' || c == '@' || c == '~' || c == 39 || c == 96 || c == 34;
        if c >= 0xD800 && c < 0xDC00 && i + 1 < len {
            let lo = unit_at(es, s, i + 1);
            if lo >= 0xDC00 && lo < 0xE000 {
                es.units.push(c as! u16); es.units.push(lo as! u16); i += 2; continue;
            }
        }
        if syntax { es.units.push(92); es.units.push(c as! u16); }
        else if c >= 9 && c <= 13 {
            es.units.push(92); es.units.push("tnvfr"[c - 9] as u16);
        } else if first || punct || is_space_unit(c) || (c >= 0xD800 && c < 0xE000) {
            es.units.push(92);
            if c > 255 {
                es.units.push('u');
                es.units.push(hex[c >> 12] as u16);
                es.units.push(hex[(c >> 8) & 15] as u16);
            } else { es.units.push('x'); }
            es.units.push(hex[(c >> 4) & 15] as u16);
            es.units.push(hex[c & 15] as u16);
        } else { es.units.push(c as! u16); }
        i += 1;
    }
    return text_done(es, start, true);
}

recursive fn native_regexp(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    let a0 = arg(es, ab, argc, 0);
    let a1 = arg(es, ab, argc, 1);
    if id == 950 {
        let native = a0.k == VK_OBJ && es.objs[a0.r].cls == OC_REGEXP;
        let is_re, checked = is_regexp(es, a0);
        if !checked { return v_undef(), false; }
        if !construct && is_re && a1.k == VK_UNDEF {
            let cv, ok = get(es, a0, A_CONSTRUCTOR);
            if !ok { return v_undef(), false; }
            if cv.k == VK_OBJ && cv.r == f { return a0, true; }
        }
        var pattern = a0;
        var options = a1;
        if native {
            pattern = v_str(es.objs[a0.r].a);
            if a1.k == VK_UNDEF { options = v_str(re_flags_string(es, es.objs[a0.r].b)); }
        } else if is_re {
            let source, ok = get(es, a0, A_SOURCE);
            if !ok { return v_undef(), false; }
            pattern = source;
            if a1.k == VK_UNDEF {
                let flags, got = get(es, a0, A_FLAGS);
                if !got { return v_undef(), false; }
                options = flags;
            }
        }
        var proto = js_intrinsic(es, P_REGEXP);
        if construct && nt.k == VK_OBJ && nt.r != f {
            let p, ok = constructor_proto(es, nt, P_REGEXP);
            if !ok { return v_undef(), false; }
            proto = p;
        }
        var src = A_EMPTY;
        var flags = A_EMPTY;
        if pattern.k != VK_UNDEF { let s, ok = to_string(es, pattern); if !ok { return v_undef(), false; } src = s; }
        if options.k != VK_UNDEF { let s, ok = to_string(es, options); if !ok { return v_undef(), false; } flags = s; }
        let r, ok = regexp_create(es, src, flags);
        if !ok { return v_undef(), false; }
        es.objs[r].proto = proto as i32;
        return v_obj(r), true;
    }
    if id == 969 {
        if a0.k != VK_STR { return v_undef(), throw_type(es, "RegExp.escape requires a string"); }
        return text_result(es, regexp_escape(es, a0.r));
    }
    if id == 955 {
        if this.k != VK_OBJ { throw_type(es, "RegExp.prototype.flags getter called on non-object"); return v_undef(), false; }
        if regexp_flags_getters_intact(es, this.r) {
            return v_str(re_flags_string(es, es.objs[this.r].b)), true;
        }
        let names: i64[8] = [atom(es, "hasIndices"), atom(es, "global"), atom(es, "ignoreCase"), atom(es, "multiline"),
                             atom(es, "dotAll"), atom(es, "unicode"), atom(es, "unicodeSets"), atom(es, "sticky")];
        let flags: i64[8] = [RE_INDICES, RE_GLOBAL, RE_ICASE, RE_MULTI, RE_DOTALL, RE_UNICODE, RE_VSETS, RE_STICKY];
        var bits: i64 = 0;
        for key, i in names {
            let v, read = get(es, this, key);
            if !read { return v_undef(), false; }
            if truthy(es, v) { bits = bits | flags[i]; }
        }
        return v_str(re_flags_string(es, bits)), true;
    }
    if id >= 954 && id <= 962 || id == 970 {
        if this.k == VK_OBJ && this.r == js_intrinsic(es, P_REGEXP) {
            if id == 954 { return v_str(atom(es, "(?:)")), true; }
            return v_undef(), true;
        }
        let re, ok = this_regexp(es, this, "getter");
        if !ok { return v_undef(), false; }
        let bits = es.objs[re].b;
        match id {
            954 => { return text_result(es, regexp_source_escaped(es, es.objs[re].a)); },
            956 => { return v_bool((bits & RE_GLOBAL) != 0), true; },
            957 => { return v_bool((bits & RE_ICASE) != 0), true; },
            958 => { return v_bool((bits & RE_MULTI) != 0), true; },
            959 => { return v_bool((bits & RE_STICKY) != 0), true; },
            960 => { return v_bool((bits & RE_UNICODE) != 0), true; },
            961 => { return v_bool((bits & RE_DOTALL) != 0), true; },
            962 => { return v_bool((bits & RE_INDICES) != 0), true; },
            970 => { return v_bool((bits & RE_VSETS) != 0), true; },
            _ => { return v_undef(), true; },
        }
    }
    if id == 953 {
        if this.k != VK_OBJ { throw_type(es, "RegExp.prototype.toString called on non-object"); return v_undef(), false; }
        let sv, ok = get(es, this, A_SOURCE);
        if !ok { return v_undef(), false; }
        let ss, ok2 = to_string(es, sv);
        if !ok2 { return v_undef(), false; }
        let fv, ok3 = get(es, this, A_FLAGS);
        if !ok3 { return v_undef(), false; }
        let fs, ok4 = to_string(es, fv);
        if !ok4 { return v_undef(), false; }
        let slash = atom(es, "/");
        let mark = es.ktmp.len;
        es.ktmp.push(slash); es.ktmp.push(ss); es.ktmp.push(slash); es.ktmp.push(fs);
        return text_result(es, concat_ktmp(es, mark));
    }
    if this.k != VK_OBJ { throw_type(es, "RegExp method called on non-object"); return v_undef(), false; }
    let s, ok = to_string(es, a0);
    if !ok { return v_undef(), false; }
    match id {
        951 => {
            let re, ok2 = this_regexp(es, this, "exec");
            if !ok2 { return v_undef(), false; }
            return regexp_builtin_exec(es, re, s);
        },
        952 => {
            if regexp_intrinsics_intact(es, this.r) && !child_builtin(es.objs[f]) && builtin_world(es) == 0 {
                return regexp_builtin_test(es, this.r, s);
            }
            let r, ok2 = regexp_exec(es, this.r, s);
            if !ok2 { return v_undef(), false; }
            return v_bool(r.k != VK_NULL), true;
        },
        963 => { return regexp_match(es, this.r, s); },
        964 => { return regexp_replace(es, this.r, s, a1); },
        965 => { return regexp_search(es, this.r, s); },
        966 => { return regexp_split(es, this.r, s, a1); },
        967 => { return regexp_match_all(es, this.r, s); },
        968 => {
            let re, ok2 = this_regexp(es, this, "compile");
            if !ok2 { return v_undef(), false; }
            var fl = A_EMPTY;
            if a1.k != VK_UNDEF { let x, ok3 = to_string(es, a1); fl = x; }
            let r2, ok4 = regexp_create(es, s, fl);
            if !ok4 { return v_undef(), false; }
            es.objs[re].a = es.objs[r2].a;
            es.objs[re].b = es.objs[r2].b;
            es.objs[re].c = es.objs[r2].c;
            re_set_last_index(es, re, 0);
            return this, true;
        },
        _ => { return v_undef(), true; },
    }
}
