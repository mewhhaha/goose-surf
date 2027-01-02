// CSS selectors: parsed once per distinct string into es.sel, then matched
// against the DOM.
//   list:    [count, complex...]
//   complex: [specificity, pseudo-element atom or -1, ncompounds, (comb, simples, nsimples)...]
//            compounds run right to left; comb links a compound to the one on
//            its left (0 none, or ' ' '>' '+' '~').
//   simple:  [kind, a, b, c, d]
import ks_dom;

const SEL_DEPTH: i64 = 256;  // how deep lists can be in lists

const SK_TAG: i64 = 1;
const SK_ID: i64 = 2;
const SK_CLASS: i64 = 3;
const SK_ATTR: i64 = 4;
const SK_UNIV: i64 = 5;
const SK_PSEUDO: i64 = 6;
const SK_NOT: i64 = 7;
const SK_IS: i64 = 8;
const SK_HAS: i64 = 9;
const SK_NTH: i64 = 10;
const SK_HOST: i64 = 11;
const SK_NS: i64 = 12;      // the namespace, as a node has it
const SK_LANG: i64 = 13;
const SK_DIR: i64 = 14;
const SK_PICKER: i64 = 16;  // of ::picker(select): a pseudo-class it is in
const SK_WAY: i64 = 17;     // of ::scroll-button(): the direction in its parentheses
const SK_STATE: i64 = 18;   // a state of a custom element
const SK_VT: i64 = 15;      // of a view transition pseudo-element: a name, a class, or :only-child
// Flags of an attribute selector; its name as written is above them.
const AS_FOLD: i64 = 1;
const AS_ANY: i64 = 2;      // in a namespace: its number plus one is above the operator, 0 for any
const AS_HTML: i64 = 4;     // HTML folds this attribute's value

const PS_ROOT: i64 = 1; const PS_EMPTY: i64 = 2; const PS_CHECKED: i64 = 3; const PS_DISABLED: i64 = 4;
const PS_ENABLED: i64 = 5; const PS_FOCUS: i64 = 6; const PS_FOCUS_WITHIN: i64 = 7; const PS_HOVER: i64 = 8;
const PS_ACTIVE: i64 = 9; const PS_LINK: i64 = 10; const PS_NEVER: i64 = 11; const PS_REQUIRED: i64 = 12;
const PS_OPTIONAL: i64 = 13; const PS_READ_ONLY: i64 = 14; const PS_READ_WRITE: i64 = 15; const PS_PLACEHOLDER: i64 = 16;
const PS_SCOPE: i64 = 17; const PS_INDETERMINATE: i64 = 18; const PS_ALWAYS: i64 = 19; const PS_OPEN: i64 = 20; const PS_BASE: i64 = 45; const PS_THE_BUTTON: i64 = 46; const PS_LIST: i64 = 47;
const PS_FULLSCREEN: i64 = 59; const PS_PAST: i64 = 60; const PS_FUTURE: i64 = 61;
const PS_VALID: i64 = 21; const PS_INVALID: i64 = 22; const PS_DEFINED: i64 = 23; const PS_POPOVER: i64 = 24;
const PS_DEFAULT: i64 = 25; const PS_IN_RANGE: i64 = 26; const PS_OUT_RANGE: i64 = 27; const PS_TOOL: i64 = 28; const PS_TARGET: i64 = 29; const PS_MODAL: i64 = 30; const PS_FOCUS_VISIBLE: i64 = 31;
const PS_USER_VALID: i64 = 32; const PS_USER_INVALID: i64 = 33; const PS_VISITED: i64 = 34;
const PS_MARK_CURRENT: i64 = 48; const PS_MARK_BEFORE: i64 = 49; const PS_MARK_AFTER: i64 = 50; const PS_PIP: i64 = 51;
const PS_PLAYING: i64 = 52; const PS_PAUSED: i64 = 53; const PS_SEEKING: i64 = 54; const PS_MUTED: i64 = 55; const PS_BUFFERING: i64 = 56; const PS_HTML: i64 = 57; const PS_TOP: i64 = 58;

var ever_parsed_host: bool = false;
var ever_parsed_context: bool = false;   // :host-context()
var ever_parsed_state: bool = false;
var sel_nth2_target: i64 = -1;
var sel_nth2_hit: bool = false;

// mode: 1 inside :has(), 2 a single compound, 4 without pseudo-elements.
const SP_SELECTOR: i64 = 256; // selector identifiers allow non-ASCII >= U+0080
const SP_DOM_NAME: i64 = 128; // custom property name serialized from a DOMString
const SP_PICKER: i64 = 64; // in SelP.mode: inside of a :not() or :is() on ::picker(select)
struct SelP { pos: i64, end: i64, err: bool = false, mode: i64 = 0, deep: i64 = 0 }

fn sp_unit(es: const Es&, sp: const SelP&, off: i64) -> i64 {
    if sp.pos + off >= sp.end { return -1; }
    return es.units[sp.pos + off];
}
fn sp_ws(es: const Es&, sp: SelP&) -> bool {
    let st = sp.pos;
    loop {
        let c = sp_unit(es, sp, 0);
        if c == '/' && sp_unit(es, sp, 1) == '*' {
            sp.pos += 2;
            while sp.pos < sp.end && !(sp_unit(es, sp, 0) == '*' && sp_unit(es, sp, 1) == '/') { sp.pos += 1; }
            sp.pos = min(sp.pos + 2, sp.end);
            continue;
        }
        if c == 32 || c == 9 || c == 10 || c == 13 || c == 12 { sp.pos += 1; continue; }
        break;
    }
    return sp.pos > st;
}
fn is_css_non_ascii_ident(c: i64) -> bool {
    return c == 0x00B7 || (c >= 0x00C0 && c <= 0x00D6) || (c >= 0x00D8 && c <= 0x00F6) ||
        (c >= 0x00F8 && c <= 0x037D) || (c >= 0x037F && c <= 0x1FFF) ||
        c == 0x200C || c == 0x200D || c == 0x203F || c == 0x2040 ||
        (c >= 0x2070 && c <= 0x218F) || (c >= 0x2C00 && c <= 0x2FEF) ||
        (c >= 0x3001 && c <= 0xD7FF) || (c >= 0xF900 && c <= 0xFDCF) ||
        (c >= 0xFDF0 && c <= 0xFFFD) || c >= 0x10000;
}
// The scanner sees UTF-16 units. A surrogate starts either a supplementary
// code point or U+FFFD, both allowed. sp_push_unit consumes the pair once.
fn is_css_ident_start(c: i64) -> bool { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '\\' || c == 0 || (c >= 0x80 && (is_css_non_ascii_ident(c) || c >= 0xD800 && c <= 0xDFFF)); }
fn is_css_ident(c: i64) -> bool { return is_css_ident_start(c) || (c >= '0' && c <= '9') || c == '-'; }
fn sp_is_ident_start(sp: const SelP&, c: i64) -> bool {
    if (sp.mode & SP_SELECTOR) != 0 && c >= 0x80 { return true; }
    return is_css_ident_start(c);
}
fn sp_is_ident(sp: const SelP&, c: i64) -> bool {
    return sp_is_ident_start(sp, c) || (c >= '0' && c <= '9') || c == '-';
}
fn is_css_nl(c: i64) -> bool { return c == 10 || c == 12 || c == 13; }
fn css_hex(c: i64) -> i64 {
    if c >= '0' && c <= '9' { return c - '0'; }
    if c >= 'a' && c <= 'f' { return c - 'a' + 10; }
    if c >= 'A' && c <= 'F' { return c - 'A' + 10; }
    return -1;
}
// Push one preprocessed CSS code point starting at unit c (already consumed from sp).
fn sp_push_unit(es: const Es&, sp: SelP&, c: i64, out: u16[>..]&, lower: bool) {
    if c == 0 { out.push(0xFFFD); return; }
    if c >= 0xD800 && c <= 0xDBFF {
        let c2 = sp_unit(es, sp, 0);
        if c2 >= 0xDC00 && c2 <= 0xDFFF {
            sp.pos += 1;
            out.push(c as u16);
            out.push(c2 as u16);
            return;
        }
        out.push(0xFFFD);
        return;
    }
    if c >= 0xDC00 && c <= 0xDFFF { out.push(0xFFFD); return; }
    if lower && c >= 'A' && c <= 'Z' { out.push((c + 32) as u16); return; }
    out.push(c as u16);
}
// Consume a CSS escape after the backslash; appends to out.
fn sp_escape(es: const Es&, sp: SelP&, out: u16[>..]&) {
    var v = 0;
    var n = 0;
    while n < 6 && css_hex(sp_unit(es, sp, 0)) >= 0 {
        v = v * 16 + css_hex(sp_unit(es, sp, 0));
        sp.pos += 1;
        n += 1;
    }
    if n > 0 {
        let c = sp_unit(es, sp, 0);
        if c == 32 || c == 9 || c == 10 || c == 12 || c == 13 {
            sp.pos += 1;
            if c == 13 && sp_unit(es, sp, 0) == 10 { sp.pos += 1; }
        }
        if v == 0 || v >= 0xD800 && v <= 0xDFFF {
            // CSSOM keys can contain units that CSS source cannot express.
            if (sp.mode & SP_DOM_NAME) != 0 { out.push(v as! u16); return; }
            v = 0xFFFD;
        }
        if v > 0x10FFFF { v = 0xFFFD; }
        push_cp(out, v);
        return;
    }
    let c = sp_unit(es, sp, 0);
    if c < 0 { out.push(0xFFFD); return; }
    sp.pos += 1;
    sp_push_unit(es, sp, c, out, false);
}
// Identifier as an atom, or -1.
fn sp_ident(es: Es&, sp: SelP&, lower: bool) -> i64 {
    return sp_name(es, sp, lower, false);
}
fn sp_name(es: Es&, sp: SelP&, lower: bool, class_name: bool) -> i64 {
    var b: u16[>..] = [];
    let c0 = sp_unit(es, sp, 0);
    if c0 == '-' {
        let c1 = sp_unit(es, sp, 1);
        if !sp_is_ident_start(sp, c1) && c1 != '-' { return -1; }
        if c1 == '\\' && is_css_nl(sp_unit(es, sp, 2)) { return -1; }
    } else if !sp_is_ident_start(sp, c0) || (c0 == '\\' && is_css_nl(sp_unit(es, sp, 1))) { return -1; }
    sp_ident_rest(es, sp, b, lower);
    if class_name {
        let id = traced_atom(es, b[..]);
        if es.strs[id].managed { es.sel_names.push(id); }
        return id;
    }
    return atom_units(es, b[..]);
}
fn sp_ident_rest(es: const Es&, sp: SelP&, b: u16[>..]&, lower: bool) {
    loop {
        let c = sp_unit(es, sp, 0);
        if c < 0 || !sp_is_ident(sp, c) { break; }
        if c == '\\' {
            if is_css_nl(sp_unit(es, sp, 1)) { break; }
            sp.pos += 1;
            sp_escape(es, sp, b);
            if lower && b[b.len - 1] >= 'A' && b[b.len - 1] <= 'Z' { b[b.len - 1] += 32; }
            continue;
        }
        sp.pos += 1;
        sp_push_unit(es, sp, c, b, lower);
    }
}
// A string ends at an unescaped line break too, which stays and makes
// what the string is part of an error.
fn sp_string(es: Es&, sp: SelP&) -> i64 {
    var b: u16[>..] = [];
    let q = sp_unit(es, sp, 0);
    sp.pos += 1;
    loop {
        let c = sp_unit(es, sp, 0);
        if c < 0 { break; }
        if is_css_nl(c) { sp.err = true; break; }
        sp.pos += 1;
        if c == q { break; }
        if c == '\\' {
            let next = sp_unit(es, sp, 0);
            if next < 0 { break; }
            if is_css_nl(next) { sp.pos += if next == 13 && sp_unit(es, sp, 1) == 10 { 2 } else { 1 }; continue; }
            sp_escape(es, sp, b);
            continue;
        }
        sp_push_unit(es, sp, c, b, false);
    }
    return atom_units(es, b[..]);
}

// Push a simple selector tuple on es.ktmp.
fn sp_simple(es: Es&, kind: i64, a: i64, b: i64, c: i64, d: i64) {
    if kind == SK_NTH {
        es.sx_struct += 1;
        if c == 1 || c == 3 {
            es.sx_reverse = true;
            if a != 0 || b != 1 || d >= 0 { es.sx_nth_rev = true; }
            if c == 3 { es.sx_last_type = true; }
        }
        if d >= 0 { es.sx_nth_of = true; }
    }
    else if kind == SK_HAS { es.sx_has += 1; }
    else if kind == SK_PSEUDO && a == PS_ACTIVE { if es.ua_sheet >= 0 { es.uses_active = true; } }
    else if kind == SK_PSEUDO && a >= PS_MARK_CURRENT && a <= PS_MARK_AFTER { es.any_parts = true; }
    else if kind == SK_PSEUDO && a == PS_DEFINED { es.asks_defined = true; }
    else if kind == SK_PSEUDO && a == PS_EMPTY { es.sx_struct += 1; es.sx_empty = true; }
    else if kind == SK_ATTR && a == A_STYLE { es.sx_style_attr = true; }
    es.ktmp.push(kind); es.ktmp.push(a); es.ktmp.push(b); es.ktmp.push(c); es.ktmp.push(d);
}
fn has_pseudo_gate(ps: i64) -> i64 {
    if ps == PS_FOCUS || ps == PS_FOCUS_VISIBLE || ps == PS_FOCUS_WITHIN { return 1; }
    if ps == PS_HOVER { return 2; }
    if ps == PS_ACTIVE { return 4; }
    if ps == PS_MODAL { return 8; }
    if ps == PS_TARGET { return 16; }
    return 0;
}
recursive fn has_compound_gate(es: const Es&, soff: i64, ns: i64) -> i64 {
    var gate: i64 = 0;
    for i in ns {
        let base = soff + i * 5;
        let kind = es.sel[base] as i64;
        let a = es.sel[base + 1] as i64;
        if kind == SK_PSEUDO {
            gate = gate | has_pseudo_gate(a);
        } else if kind == SK_IS {
            let n = es.sel[a] as i64;
            if n > 0 {
                var all_gated = true;
                var is_gate: i64 = 0;
                for j in n {
                    let c = es.sel[a + 1 + j] as i64;
                    let nc = es.sel[c + 2] as i64;
                    var cg: i64 = 0;
                    for k in nc {
                        let cs = es.sel[c + 3 + k * 3 + 1] as i64;
                        let cns = es.sel[c + 3 + k * 3 + 2] as i64;
                        cg = cg | has_compound_gate(es, cs, cns);
                    }
                    if cg == 0 { all_gated = false; break; }
                    is_gate = is_gate | cg;
                }
                if all_gated { gate = gate | is_gate; }
            }
        }
    }
    return gate;
}
// Notes a name in :has(), and what documents in quirks mode know it by.
fn has_name(es: Es&, names: dictionary<i64, bool>&, a: i64) { names.insert(a, true); names.insert(name_lower(es, a, true), true); }
recursive fn has_record_gated_compound(es: Es&, soff: i64, ns: i64) {
    for i in ns {
        let base = soff + i * 5;
        let kind = es.sel[base] as i64;
        let a = es.sel[base + 1] as i64;
        let d = es.sel[base + 4] as i64;
        if kind == SK_ID {
            has_name(es, es.has_gate_feat, intern(es, a));
        } else if kind == SK_CLASS {
            has_name(es, es.has_gate_feat, a);
        } else if kind == SK_ATTR {
            es.has_gate_attr.insert(a, true);
            if d >= 256 { es.has_gate_attr.insert(d / 256, true); }
        } else if kind == SK_IS || kind == SK_NOT {
            if a >= 0 { has_record_gated_list(es, a); }
        } else if kind == SK_NTH {
            es.has_gate_struct = true;
            if d >= 0 { has_record_gated_list(es, d); }
        } else if kind == SK_PSEUDO {
            if a == PS_EMPTY { es.has_gate_struct = true; }
            else if has_pseudo_gate(a) == 0 && a != PS_ROOT && a != PS_SCOPE && a != PS_NEVER && a != PS_ALWAYS {
                es.has_gate_state = true;
            }
        } else if kind == SK_LANG || kind == SK_DIR || kind == SK_STATE {
            es.has_gate_state = true;
        } else if kind == SK_HOST || kind == SK_PICKER || kind == SK_WAY || kind == SK_VT || kind == SK_HAS {
            es.has_gate_any = true;
        }
    }
}
recursive fn has_record_gated_list(es: Es&, l: i64) {
    for j in es.sel[l] as i64 {
        has_record_gated_complex(es, es.sel[l + 1 + j] as i64);
    }
}
recursive fn has_record_gated_complex(es: Es&, c: i64) {
    let nc = es.sel[c + 2] as i64;
    if nc > 1 { es.has_gate_wide = true; }
    for k in nc {
        let cs = es.sel[c + 3 + k * 3 + 1] as i64;
        let cns = es.sel[c + 3 + k * 3 + 2] as i64;
        has_record_gated_compound(es, cs, cns);
    }
}
recursive fn has_collect_compound(es: Es&, soff: i64, ns: i64) -> bool {
    var rank: i64 = 0;
    var key: i64 = -1;
    var has_attr_hit = false;
    var has_is_idx: i64 = -1;
    for i in ns {
        let base = soff + i * 5;
        let kind = es.sel[base] as i64;
        let a = es.sel[base + 1] as i64;
        let b = es.sel[base + 2] as i64;
        let d = es.sel[base + 4] as i64;
        if kind == SK_ID {
            let k = intern(es, a);
            if 4 > rank { rank = 4; key = k; }
        } else if kind == SK_CLASS {
            if 3 > rank { rank = 3; key = a; }
        } else if kind == SK_ATTR {
            es.has_attr.insert(a, true);
            if d >= 256 { es.has_attr.insert(d / 256, true); }
            has_attr_hit = true;
        } else if kind == SK_TAG && a == b {
            if 1 > rank { rank = 1; key = a; }
        } else if kind == SK_NTH || (kind == SK_PSEUDO && a == PS_EMPTY) {
            es.has_struct = true;
        } else if kind == SK_IS && has_is_idx < 0 {
            has_is_idx = a;
        }
    }
    if rank > 0 { has_name(es, es.has_feat, key); return true; }
    if has_attr_hit { return true; }
    if has_is_idx >= 0 {
        let n = es.sel[has_is_idx] as i64;
        if n == 0 { return true; }
        var all_ok = true;
        for j in n {
            let c = es.sel[has_is_idx + 1 + j] as i64;
            let nc = es.sel[c + 2] as i64;
            var cg: i64 = 0;
            for k in nc {
                let cs = es.sel[c + 3 + k * 3 + 1] as i64;
                let cns = es.sel[c + 3 + k * 3 + 2] as i64;
                cg = cg | has_compound_gate(es, cs, cns);
            }
            if cg != 0 { es.has_gate_mask = es.has_gate_mask | cg; has_record_gated_complex(es, c); continue; }
            for k in nc {
                let cs = es.sel[c + 3 + k * 3 + 1] as i64;
                let cns = es.sel[c + 3 + k * 3 + 2] as i64;
                if !has_collect_compound(es, cs, cns) { all_ok = false; }
            }
        }
        return all_ok;
    }
    es.has_any = true;
    return false;
}
// What a compound in :has() asks about, apart from its own words. With
// `words`, those too.
recursive fn has_note(es: Es&, soff: i64, ns: i64, words: bool, tags: bool) {
    for i in ns {
        let base = soff + i * 5;
        let kind = es.sel[base] as i64;
        let a = es.sel[base + 1] as i64;
        let d = es.sel[base + 4] as i64;
        if kind == SK_IS || kind == SK_NOT || kind == SK_HOST { if a >= 0 { has_note_list(es, a); } }
        else if kind == SK_NTH { es.has_struct = true; if d >= 0 { has_note_list(es, d); } }
        else if kind == SK_PSEUDO && a == PS_EMPTY { es.has_struct = true; }
        else if (kind == SK_PSEUDO && has_pseudo_gate(a) == 0 && a != PS_ROOT && a != PS_SCOPE && a != PS_NEVER && a != PS_ALWAYS) || kind == SK_LANG || kind == SK_DIR || kind == SK_STATE { es.has_state = true; }
        else if !words { continue; }
        else if kind == SK_ID { has_name(es, es.has_feat, intern(es, a)); }
        else if kind == SK_CLASS { has_name(es, es.has_feat, a); }
        else if kind == SK_ATTR { es.has_attr.insert(a, true); if d >= 256 { es.has_attr.insert(d / 256, true); } }
        else if kind == SK_TAG && tags { es.has_feat.insert(a, true); }
    }
}
// A list in one of its compounds.
recursive fn has_note_list(es: Es&, l: i64) {
    for j in es.sel[l] as i64 {
        let c = es.sel[l + 1 + j] as i64;
        let nc = es.sel[c + 2] as i64;
        if nc > 1 { es.has_wide = true; }
        for k in nc {
            if es.sel[c + 3 + k * 3] == '+' { es.has_next = true; }
            has_note(es, es.sel[c + 3 + k * 3 + 1] as i64, es.sel[c + 3 + k * 3 + 2] as i64, true, nc > 1);
        }
    }
}
fn has_analyze_list(es: Es&, list_off: i64) -> bool {
    let n = es.sel[list_off] as i64;
    var any_ungated = false;
    for j in n {
        let c = es.sel[list_off + 1 + j] as i64;
        let nc = es.sel[c + 2] as i64;
        if nc <= 0 { continue; }
        // Compound nc-1 is leftmost (holds relative leading combinator).
        let lead = es.sel[c + 3 + (nc - 1) * 3] as i64;
        if lead == '+' || lead == '~' { es.has_rel_sib = true; }
        var cg: i64 = 0;
        for k in nc {
            let cs = es.sel[c + 3 + k * 3 + 1] as i64;
            let cns = es.sel[c + 3 + k * 3 + 2] as i64;
            cg = cg | has_compound_gate(es, cs, cns);
        }
        if cg != 0 {
            es.has_gate_mask = es.has_gate_mask | cg;
            has_record_gated_complex(es, c);
            continue;
        }
        any_ungated = true;
        for k in nc {
            let cs = es.sel[c + 3 + k * 3 + 1] as i64;
            let cns = es.sel[c + 3 + k * 3 + 2] as i64;
            let _ok = has_collect_compound(es, cs, cns);
            if es.sel[c + 3 + k * 3] == '+' { es.has_next = true; }
            has_note(es, cs, cns, false, false);
        }
    }
    return any_ungated;
}
recursive fn has_try_record_subject(es: Es&, soff: i64, ns: i64) -> bool {
    var rank: i64 = 0;
    var key: i64 = -1;
    var attr_a: i64 = -1;
    var attr_d: i64 = 0;
    var is_off: i64 = -1;
    for i in ns {
        let base = soff + i * 5;
        let kind = es.sel[base] as i64;
        let a = es.sel[base + 1] as i64;
        let b = es.sel[base + 2] as i64;
        let d = es.sel[base + 4] as i64;
        if kind == SK_ID {
            let k = intern(es, a);
            if 4 > rank { rank = 4; key = k; }
        } else if kind == SK_CLASS {
            if 3 > rank { rank = 3; key = a; }
        } else if kind == SK_ATTR {
            if attr_a < 0 { attr_a = a; attr_d = d; }
        } else if kind == SK_TAG && a == b {
            if 1 > rank { rank = 1; key = a; }
        } else if kind == SK_IS && is_off < 0 {
            is_off = a;
        }
    }
    if rank >= 3 { has_name(es, es.has_subj_feat, key); return true; }
    if attr_a >= 0 {
        es.has_subj_attr.insert(attr_a, true);
        if attr_d >= 256 { es.has_subj_attr.insert(attr_d / 256, true); }
        return true;
    }
    if rank > 0 { has_name(es, es.has_subj_feat, key); return true; }
    if is_off >= 0 {
        let n = es.sel[is_off] as i64;
        if n > 0 {
            for j in n {
                let c = es.sel[is_off + 1 + j] as i64;
                if (es.sel[c + 2] as i64) != 1 { return false; }
            }
            for j in n {
                let c = es.sel[is_off + 1 + j] as i64;
                let cs = es.sel[c + 3 + 1] as i64;
                let cns = es.sel[c + 3 + 2] as i64;
                if !has_try_record_subject(es, cs, cns) { return false; }
            }
            return true;
        }
    }
    return false;
}
recursive fn sp_nth(es: Es&, sp: SelP&, kind: i64) -> i64 {
    // an+b | odd | even, and of which elements; returns their list or -1
    sp_ws(es, sp);
    var a = 0;
    var b = 0;
    if sp_word(es, sp, "odd") { a = 2; b = 1; }
    else if sp_word(es, sp, "even") { a = 2; b = 0; }
    else {
        var sign = 1;
        let c = sp_unit(es, sp, 0);
        if c == '+' { sp.pos += 1; } else if c == '-' { sign = -1; sp.pos += 1; }
        var any = false;
        let v = sp_digits(es, sp, any);
        let n = sp_unit(es, sp, 0);
        if n == 'n' || n == 'N' {
            sp.pos += 1;
            a = sign * v;
            if !any { a = sign; }
            sp_ws(es, sp);
            let s = sp_unit(es, sp, 0);
            if s == '+' || s == '-' {
                sp.pos += 1;
                sp_ws(es, sp);
                var some = false;
                let w = sp_digits(es, sp, some);
                if !some { sp.err = true; }
                b = w;
                if s == '-' { b = -w; }
            }
        } else if any { b = sign * v; }
        else { sp.err = true; }
        // `1of` is one word.
        if sp_is_ident(sp, sp_unit(es, sp, 0)) { let last = es.units[sp.pos - 1] as i64; if last >= '0' && last <= '9' { sp.err = true; } }
    }
    var of: i64 = -1;
    sp_ws(es, sp);
    if kind < 2 && sp_word(es, sp, "of") {
        of = sel_parse_list(es, sp, true, false, false);
        if sp.err { return -1; }
    } else if sp_unit(es, sp, 0) == ')' { sp.pos += 1; }
    else if sp_unit(es, sp, 0) >= 0 { sp.err = true; }
    sp_simple(es, SK_NTH, a, b, kind, of);
    return of;
}
fn sp_digits(es: const Es&, sp: SelP&, any: bool&) -> i64 {
    var v = 0;
    while sp_unit(es, sp, 0) >= '0' && sp_unit(es, sp, 0) <= '9' {
        if v < 100000000 { v = v * 10 + sp_unit(es, sp, 0) - '0'; }
        any = true;
        sp.pos += 1;
    }
    return v;
}
// Take a word, in any case, that nothing of an identifier follows.
fn sp_word(es: const Es&, sp: SelP&, w: const u8[:]) -> bool {
    for j in w.len { if fold_unit(sp_unit(es, sp, j), true) != (w[j] as i64) { return false; } }
    let c = sp_unit(es, sp, w.len);
    if c >= 0 && sp_is_ident(sp, c) { return false; }
    sp.pos += w.len;
    return true;
}
// Past what is wrong, to the comma or parenthesis that ends it.
fn sp_recover(es: const Es&, sp: SelP&) {
    var d = 0;
    while sp.pos < sp.end {
        let c = sp_unit(es, sp, 0);
        if d == 0 && (c == ',' || c == ')') { return; }
        if c == '"' || c == '\'' {
            sp.pos += 1;
            while sp.pos < sp.end && sp_unit(es, sp, 0) != c { if sp_unit(es, sp, 0) == '\\' { sp.pos += 1; } sp.pos += 1; }
        }
        else if c == '\\' { sp.pos += 1; }
        else if c == '(' || c == '[' || c == '{' { d += 1; }
        else if c == ')' || c == ']' || c == '}' { d -= 1; }
        sp.pos += 1;
    }
}
// Does HTML compare this attribute's values without case?
fn html_folds(es: const Es&, n: i64) -> bool {
    const NAMES = " accept accept-charset align alink axis bgcolor charset checked clear codetype color compact declare defer dir direction disabled enctype face frame hreflang http-equiv lang language link media method multiple nohref noresize noshade nowrap readonly rel rev rules scope scrolling selected shape target text type valign valuetype vlink ";
    let u = str_units(es, n);
    var i = 0;
    while i < NAMES.len {
        let st = i + 1;
        var e = st;
        while e < NAMES.len && NAMES[e] != ' ' { e += 1; }
        if e - st == u.len && u.len > 0 {
            var same = true;
            for j in u.len { if (NAMES[st + j] as i64) != (u[j] as i64) { same = false; break; } }
            if same { return true; }
        }
        i = e;
    }
    return false;
}
// Skip to the matching ')', having consumed '('.
fn sp_skip_paren(es: const Es&, sp: SelP&) {
    var d = 1;
    while sp.pos < sp.end && d > 0 {
        let c = sp_unit(es, sp, 0);
        if c == '(' { d += 1; } else if c == ')' { d -= 1; }
        sp.pos += 1;
    }
}

// A sound or a video. 3-n-media.js keeps in its state what selectors ask.
fn is_player(es: const Es&, n: i64) -> bool {
    return es.nodes[n].ns == 0 && (es.nodes[n].name == A_VIDEO || es.nodes[n].name == A_AUDIO);
}
fn pseudo_id(es: const Es&, n: i64) -> i64 {
    if str_eq_ascii(es, n, "root") { return PS_ROOT; }
    if str_eq_ascii(es, n, "empty") { return PS_EMPTY; }
    if str_eq_ascii(es, n, "checked") { return PS_CHECKED; }
    if str_eq_ascii(es, n, "disabled") { return PS_DISABLED; }
    if str_eq_ascii(es, n, "enabled") { return PS_ENABLED; }
    if str_eq_ascii(es, n, "focus") { return PS_FOCUS; }
    if str_eq_ascii(es, n, "focus-visible") { return PS_FOCUS_VISIBLE; }
    if str_eq_ascii(es, n, "focus-within") { return PS_FOCUS_WITHIN; }
    if str_eq_ascii(es, n, "hover") { return PS_HOVER; }
    if str_eq_ascii(es, n, "active") { return PS_ACTIVE; }
    if str_eq_ascii(es, n, "link") || str_eq_ascii(es, n, "any-link") { return PS_LINK; }
    if str_eq_ascii(es, n, "required") { return PS_REQUIRED; }
    if str_eq_ascii(es, n, "optional") { return PS_OPTIONAL; }
    if str_eq_ascii(es, n, "read-only") { return PS_READ_ONLY; }
    if str_eq_ascii(es, n, "read-write") { return PS_READ_WRITE; }
    if str_eq_ascii(es, n, "placeholder-shown") { return PS_PLACEHOLDER; }
    if str_eq_ascii(es, n, "scope") { return PS_SCOPE; }
    if str_eq_ascii(es, n, "indeterminate") { return PS_INDETERMINATE; }
    if str_eq_ascii(es, n, "defined") { return PS_DEFINED; }
    if str_eq_ascii(es, n, "popover-open") { return PS_POPOVER; }
    if str_eq_ascii(es, n, "open") { return PS_OPEN; }
    // Only for the browser's own sheet, which comes first.
    if es.ua_sheet < 0 {
        if str_eq_ascii(es, n, "-ks-base") { return PS_BASE; }
        if str_eq_ascii(es, n, "-ks-select-button") { return PS_THE_BUTTON; }
        if str_eq_ascii(es, n, "-ks-list") { return PS_LIST; }
        if str_eq_ascii(es, n, "-ks-html") { return PS_HTML; }
        if str_eq_ascii(es, n, "-ks-top") { return PS_TOP; }
    }
    if str_eq_ascii(es, n, "modal") { return PS_MODAL; }
    if str_eq_ascii(es, n, "default") { return PS_DEFAULT; }
    if str_eq_ascii(es, n, "in-range") { return PS_IN_RANGE; }
    if str_eq_ascii(es, n, "out-of-range") { return PS_OUT_RANGE; }
    if str_eq_ascii(es, n, "user-valid") { return PS_USER_VALID; }
    if str_eq_ascii(es, n, "valid") { return PS_VALID; }
    if str_eq_ascii(es, n, "user-invalid") { return PS_USER_INVALID; }
    if str_eq_ascii(es, n, "invalid") { return PS_INVALID; }
    if str_eq_ascii(es, n, "visited") { return PS_VISITED; }
    if str_eq_ascii(es, n, "fullscreen") || str_eq_ascii(es, n, "-webkit-full-screen") { return PS_FULLSCREEN; }
    if str_eq_ascii(es, n, "autofill") || str_eq_ascii(es, n, "-webkit-autofill") { return PS_NEVER; }
    if str_eq_ascii(es, n, "tool-form-active") || str_eq_ascii(es, n, "tool-submit-active") { return PS_TOOL; }
    if str_eq_ascii(es, n, "target") { return PS_TARGET; }
    if str_eq_ascii(es, n, "target-current") { return PS_MARK_CURRENT; }
    if str_eq_ascii(es, n, "target-before") { return PS_MARK_BEFORE; }
    if str_eq_ascii(es, n, "target-after") { return PS_MARK_AFTER; }
    if str_eq_ascii(es, n, "target-within") || str_eq_ascii(es, n, "current") { return PS_NEVER; }
    if str_eq_ascii(es, n, "picture-in-picture") { return PS_PIP; }
    if str_eq_ascii(es, n, "playing") { return PS_PLAYING; }
    if str_eq_ascii(es, n, "past") { return PS_PAST; }
    if str_eq_ascii(es, n, "future") { return PS_FUTURE; }
    if str_eq_ascii(es, n, "paused") { return PS_PAUSED; }
    if str_eq_ascii(es, n, "seeking") { return PS_SEEKING; }
    if str_eq_ascii(es, n, "muted") { return PS_MUTED; }
    if str_eq_ascii(es, n, "buffering") { return PS_BUFFERING; }
    // No volume here is locked, and a download that stands still isn't noticed.
    if str_eq_ascii(es, n, "volume-locked") || str_eq_ascii(es, n, "stalled") { return PS_NEVER; }
    return -1;
}
fn is_pseudo_el(es: const Es&, n: i64) -> bool {
    return str_eq_ascii(es, n, "before") || str_eq_ascii(es, n, "after") || str_eq_ascii(es, n, "first-line") || str_eq_ascii(es, n, "first-letter");
}
// Is it a part that a scroll container has a node for?
fn part_pe(es: const Es&, pe: i64) -> bool { return pe_starts(es, pe, "scroll-") || str_eq_ascii(es, pe, "column::scroll-marker"); }
// Can a select's picker have this part?
fn in_picker_too(es: const Es&, n: i64) -> bool {
    let s = es.strs[n];
    return is_pseudo_el(es, n) || words_have(es, " picker placeholder backdrop marker selection highlight target-text search-text spelling-error grammar-error ", s.start, s.start + s.len);
}

// May pseudo-element pe be in pseudo-class c?
fn sel_after_pe(es: const Es&, pe: i64, c: i64) -> bool {
    if str_eq_ascii(es, pe, "picker") && str_eq_ascii(es, c, "popover-open") { return false; }
    if str_eq_ascii(es, pe, "part") || pe_starts(es, pe, "-webkit-") || pe_starts(es, pe, "scroll-") || str_eq_ascii(es, pe, "column::scroll-marker") || pe_starts(es, pe, "picker") { return true; }
    if str_eq_ascii(es, pe, "file-selector-button") || str_eq_ascii(es, pe, "placeholder") || str_eq_ascii(es, pe, "details-content") || str_eq_ascii(es, pe, "checkmark") || str_eq_ascii(es, pe, "cue") {
        return str_eq_ascii(es, c, "hover") || str_eq_ascii(es, c, "active") || str_eq_ascii(es, c, "focus") || str_eq_ascii(es, c, "focus-visible") || str_eq_ascii(es, c, "focus-within") || str_eq_ascii(es, c, "enabled") || str_eq_ascii(es, c, "disabled") || str_eq_ascii(es, c, "state") || str_eq_ascii(es, c, "window-inactive") || str_eq_ascii(es, c, "horizontal") || str_eq_ascii(es, c, "vertical") || str_eq_ascii(es, c, "is") || str_eq_ascii(es, c, "where") || str_eq_ascii(es, c, "not") || str_eq_ascii(es, c, "past") || str_eq_ascii(es, c, "future") || str_eq_ascii(es, c, "popover-open") || str_eq_ascii(es, c, "open");
    }
    if pe_starts(es, pe, "view-transition-") { return str_eq_ascii(es, c, "only-child"); }
    if str_eq_ascii(es, pe, "selection") { return str_eq_ascii(es, c, "window-inactive"); }
    return str_eq_ascii(es, pe, "search-text") && (str_eq_ascii(es, c, "current") || str_eq_ascii(es, c, "not"));
}
fn pe_starts(es: const Es&, s: i64, t: const u8[:]) -> bool {
    let x = es.strs[s];
    if x.len < t.len { return false; }
    for i in t.len { if es.units[x.start + i] as i64 != t[i] as i64 { return false; } }
    return true;
}
// Keep custom names case-sensitive. The prefix separates named highlights
// (including an escaped asterisk) from ::highlight(*) and other pseudos.
fn highlight_pe(es: Es&, name: i64, create: bool) -> i64 {
    let v = es.strs[name];
    var b: u16[>..] = [];
    b.push(':' as u16);
    b.append(es.units[v.start..v.start + v.len]);
    if create { return atom_units(es, b[..]); }
    let pe = existing_atom(es, b[..], str_hash_units(b[..]));
    if pe >= 0 && !es.strs[pe].managed { return pe; }
    return atom(es, "highlight");
}
fn sp_highlight(es: Es&, sp: SelP&, create: bool) -> i64 {
    sp_ws(es, sp);
    var pe: i64 = -1;
    if sp_unit(es, sp, 0) == '*' { sp.pos += 1; pe = atom(es, "highlight"); }
    else {
        // A computed style read can supply arbitrarily many unused names.
        // Only a stylesheet needs a permanent atom for the selector.
        let mark = es.sel_names.len;
        let name = sp_name(es, sp, false, !create);
        es.sel_names.resize(mark);
        if name < 0 { return -1; }
        let v = es.strs[name];
        if words_have(es, " default inherit initial unset revert revert-layer ", v.start, v.start + v.len) { return -1; }
        pe = highlight_pe(es, name, create);
    }
    sp_ws(es, sp);
    if sp_unit(es, sp, 0) != ')' { return -1; }
    sp.pos += 1;
    return pe;
}
// The name and classes in ::view-transition-group(name.class). The pseudo-
// element counts only when it is told apart from others.
const VT_NAME: i64 = 0;
const VT_CLASS: i64 = 1;
const VT_ONLY: i64 = 2;
const VT_ACTIVE: i64 = 3;
const VT_TYPE: i64 = 4;
const VT_CUE: i64 = 5;      // ::cue, or ::cue-region: the node that has this name
const VT_CUE_IN: i64 = 6;   // ::cue(list), or ::cue-region(list): a node in the one with the name
fn sp_transition(es: Es&, lo: i64, hi: i64) -> i64 {
    var q = SelP { pos: lo, end: hi, mode: SP_SELECTOR };
    sp_ws(es, q);
    var spec: i64 = 0;
    if sp_unit(es, q, 0) == '*' { q.pos += 1; }
    else if sp_unit(es, q, 0) != '.' {
        let name = sp_ident(es, q, false);
        if name >= 0 { sp_simple(es, SK_VT, VT_NAME, name, 0, 0); spec = 1; }
    }
    while sp_unit(es, q, 0) == '.' {
        q.pos += 1;
        let name = sp_ident(es, q, false);
        if name < 0 { break; }
        sp_simple(es, SK_VT, VT_CLASS, name, 0, 0);
        spec = 1;
    }
    return spec;
}
fn sel_transition(es: const Es&, at: i64, kind: i64, a: i64) -> bool {
    if kind >= VT_ACTIVE {
        let types = dict_or(es.vt_types, at, -1);
        if types < 0 { return false; }
        if kind == VT_ACTIVE { return true; }
        for i in es.sel[a] { if has_word(es, types, es.sel[a + 1 + i], false) { return true; } }
        return false;
    }
    let n = es.vt_now;
    if n < 0 { return false; }
    if kind == VT_ONLY && es.vt_ghost { return false; }
    if kind == VT_ONLY { return es.nodes[n].prev < 0 && es.nodes[n].next < 0; }
    let v = attr_get(es, n, if kind == VT_NAME { A_NAME_ATTR } else { A_CLASS });
    if v < 0 { return false; }
    return if kind == VT_NAME { str_eq(es, v, a) } else { has_word(es, v, a, false) };
}
// Does a node of a cue fit the list in ::cue()? For that list the tree ends at the cue.
recursive fn sel_cue(es: Es&, l: i64, name: i64) -> bool {
    let n = es.vt_now;
    if n < 0 { return false; }
    var top = n;
    while es.nodes[top].name != name {
        top = es.nodes[top].parent as i64;
        if top < 0 || es.nodes[top].ns != NS_CUE { return false; }
    }
    let up = es.nodes[top].parent;
    es.nodes[top].parent = -1;
    let fits = sel_list_match(es, n, l, -1);
    es.nodes[top].parent = up;
    return fits;
}
// Is what's between the parentheses, es.units[lo..hi], good for pseudo-element nm?
fn sel_pe_arg(es: const Es&, nm: i64, lo0: i64, hi0: i64) -> bool {
    let trans = pe_starts(es, nm, "view-transition-");
    let picker = str_eq_ascii(es, nm, "picker");
    if !trans && !picker && !str_eq_ascii(es, nm, "scroll-button") { return true; }
    var lo = lo0;
    var hi = hi0;
    if hi <= lo || es.units[hi - 1] as i64 != ')' { return false; }
    hi -= 1;
    while lo < hi && is_css_space(es.units[lo] as i64) { lo += 1; }
    while hi > lo && is_css_space(es.units[hi - 1] as i64) { hi -= 1; }
    if hi == lo { return false; }
    if picker { return words_have(es, " select ", lo, hi); }
    var start = true;     // may a name, or a *, begin here?
    var i = lo;
    while i < hi {
        let c = es.units[i] as i64;
        i += 1;
        if c == 92 && i < hi { i += 1; start = false; }
        else if c == '*' { if i - 1 != lo { return false; } start = false; }
        else if c == '.' { if !trans || i - 1 > lo && start { return false; } start = true; }
        else if start { if !is_css_ident_start(c) && c < 0x80 && c != '-' { return false; } start = false; }
        else if es.units[lo] as i64 == '*' && i - 2 == lo || !is_css_ident_start(c) && c < 0x80 && c != '-' && !(c >= '0' && c <= '9') { return false; }
    }
    if !trans {
        const WAYS = " * up down left right next prev block-start block-end inline-start inline-end ";
        return words_have(es, WAYS, lo, hi);
    }
    const WIDES = " default inherit initial unset revert revert-layer ";
    return !start && !words_have(es, WIDES, lo, hi);
}
// Is es.units[lo..hi], in any case, one of a list of words with a space around each?
fn words_have(es: const Es&, all: const u8[:], lo: i64, hi: i64) -> bool {
    let n = hi - lo;
    for i in all.len {
        if i + n + 1 >= all.len || all[i] != ' ' || all[i + 1 + n] != ' ' { continue; }
        var same = true;
        for k in n { if fold_unit(es.units[lo + k] as i64, true) != all[i + 1 + k] as i64 { same = false; break; } }
        if same { return true; }
    }
    return false;
}

// Is there such a pseudo-element? Those of other engines may be anything.
fn sel_pe_known(es: const Es&, n: i64, func: bool) -> bool {
    if func { return str_eq_ascii(es, n, "part") || str_eq_ascii(es, n, "cue") || str_eq_ascii(es, n, "cue-region") || str_eq_ascii(es, n, "highlight") || str_eq_ascii(es, n, "picker") || str_eq_ascii(es, n, "scroll-button") || str_eq_ascii(es, n, "view-transition-group") || str_eq_ascii(es, n, "view-transition-group-children") || str_eq_ascii(es, n, "view-transition-image-pair") || str_eq_ascii(es, n, "view-transition-old") || str_eq_ascii(es, n, "view-transition-new"); }
    if is_pseudo_el(es, n) || es.ua_sheet < 0 && str_eq_ascii(es, n, "-internal-summary") { return true; }
    let s = es.strs[n];
    let t: const u8[:] = "-webkit-";
    if s.len > 8 { var w = true; for c, i in t { if es.units[s.start + i] as i64 != c as i64 { w = false; } } if w { return true; } }
    let all: const u8[:] = " selection marker placeholder file-selector-button backdrop cue cue-region view-transition details-content grammar-error spelling-error target-text search-text scroll-marker scroll-marker-group column checkmark picker-icon ";
    var i: i64 = 0;
    while i + s.len + 1 < all.len {
        if all[i] == ' ' && all[i + 1 + s.len] == ' ' {
            var same = true;
            for k in s.len { if es.units[s.start + k] as i64 != all[i + 1 + k] as i64 { same = false; break; } }
            if same { return true; }
        }
        i += 1;
    }
    return false;
}
// Parse a comma list into es.sel. `nested` stops at ')' and consumes it;
// `relative` allows a leading combinator (inside :has). Returns the offset.
recursive fn sel_parse_list(es: Es&, sp: SelP&, nested: bool, relative: bool, forgiving: bool) -> i64 {
    // Parsing and matching recurse once for each list in a list.
    if sp.deep >= SEL_DEPTH { sp.err = true; return -1; }
    sp.deep += 1;
    let lmark = es.ktmp.len;          // complex offsets collected here
    let mode = sp.mode;
    loop {
        let before = es.ktmp.len;
        let start = sp.pos;
        let c = sel_parse_complex(es, sp, nested, relative);
        if sp.err && forgiving {
            sp.err = false;
            sp.mode = mode;
            es.ktmp.resize(before);
            sp.pos = start;
            sp_recover(es, sp);
            let z = sp_unit(es, sp, 0);
            if z == ',' { sp.pos += 1; continue; }
            if z == ')' { sp.pos += 1; break; }
            break;
        }
        if sp.err { es.ktmp.resize(lmark); sp.deep -= 1; return -1; }
        es.ktmp.push(c);
        sp_ws(es, sp);
        let u = sp_unit(es, sp, 0);
        if u == ',' { sp.pos += 1; continue; }
        if nested && u == ')' { sp.pos += 1; break; }
        if u < 0 { break; }
        if forgiving {
            es.ktmp.resize(before);
            sp_recover(es, sp);
            if sp_unit(es, sp, 0) == ',' { sp.pos += 1; continue; }
            sp.pos += 1;
            break;
        }
        sp.err = true;
        es.ktmp.resize(lmark);
        sp.deep -= 1;
        return -1;
    }
    let off = es.sel.len;
    let n = es.ktmp.len - lmark;
    es.sel.push(n as i32);
    for i in n { es.sel.push(es.ktmp[lmark + i] as i32); }
    es.ktmp.resize(lmark);
    sp.deep -= 1;
    return off;
}

// The namespace a prefix stands for, or -1.
fn sp_prefix(es: const Es&, p: i64) -> i64 {
    var i = es.sel_ns.len - 2;
    while i >= 0 { if es.sel_ns[i] == p { return es.sel_ns[i + 1]; } i -= 2; }
    return -1;
}
// A type selector's name, -1 when there is none.
fn sp_type(es: Es&, sp: SelP&) -> i64 {
    let save = sp.pos;
    let lo = sp_ident(es, sp, true);
    if lo < 0 { return -1; }
    sp.pos = save;
    let orig = sp_ident(es, sp, false);
    sp_simple(es, SK_TAG, lo, orig, 0, 0);
    return lo;
}
// The languages of :lang(...), as a counted list.
fn sp_langs(es: Es&, sp: SelP&) -> i64 {
    var ids: i64[>..] = [];
    loop {
        sp_ws(es, sp);
        let c = sp_unit(es, sp, 0);
        var id: i64 = -1;
        if c == '"' || c == '\'' { id = sp_string(es, sp); }
        else {
            var b: u16[>..] = [];
            // A number isn't a language.
            if c >= '0' && c <= '9' { return -1; }
            if c == '*' { b.push('*' as u16); sp.pos += 1; }
            sp_ident_rest(es, sp, b, false);
            if b.len > 0 { id = atom_units(es, b[..]); }
        }
        if id < 0 { return -1; }
        ids.push(id);
        sp_ws(es, sp);
        let e = sp_unit(es, sp, 0);
        if e < 0 || e == ')' { sp.pos += 1; break; }
        if e != ',' { return -1; }
        sp.pos += 1;
    }
    let off = es.sel.len;
    es.sel.push(ids.len as i32);
    for i in ids.len { es.sel.push(ids[i] as i32); }
    return off;
}
recursive fn sel_parse_complex(es: Es&, sp: SelP&, nested: bool, relative: bool) -> i64 {
    let cmark = es.ktmp.len;          // (comb-to-left, simples, nsimples) left to right
    var spec = 0;
    var pe: i64 = -1;
    sp_ws(es, sp);
    var comb: i64 = 0;
    if relative {
        comb = ' ';
        let u = sp_unit(es, sp, 0);
        if u == '>' || u == '+' || u == '~' { comb = u; sp.pos += 1; sp_ws(es, sp); }
    }
    loop {
        // one compound
        var smark = es.ktmp.len;
        let struct0 = es.sx_struct;
        let hu0 = es.sx_has_ungated;
        let first = sp_unit(es, sp, 0);
        let plain = first == '.' || first == '#' || first == '[' || first == ':';
        loop {
            let u = sp_unit(es, sp, 0);
            if u < 0 { break; }
            if es.sel_ns_any >= 0 && es.ktmp.len == smark && (u == '.' || u == '#' || u == '[' || u == ':') { sp_simple(es, SK_NS, es.sel_ns_any, 0, 0, 0); }
            if u == '*' {
                if es.ktmp.len != smark { sp.err = true; return -1; }
                sp.pos += 1;
                if sp_unit(es, sp, 0) == '|' && sp_unit(es, sp, 1) != '=' {
                    sp.pos += 1;
                    let z = sp_unit(es, sp, 0);
                    if z != '*' && !sp_is_ident_start(sp, z) && z != '-' { sp.err = true; return -1; }
                    if z == '*' { sp.pos += 1; } else { let t = sp_type(es, sp); if t < 0 { sp.err = true; return -1; } spec += 1; continue; }
                }
                else if es.sel_ns_any >= 0 { sp_simple(es, SK_NS, es.sel_ns_any, 0, 0, 0); }
                sp_simple(es, SK_UNIV, 0, 0, 0, 0);
            }
            else if (u == '#' || u == '.' || u == '[' || u == '&') && (pe >= 0 || comb == 'p') { sp.err = true; return -1; }
            else if u == '#' {
                sp.pos += 1;
                let id = sp_ident(es, sp, false);
                if id < 0 { sp.err = true; return -1; }
                sp_simple(es, SK_ID, id, 0, 0, 0);
                spec += 1000000;
            }
            else if u == '.' {
                sp.pos += 1;
                let id = sp_name(es, sp, false, true);
                if id < 0 { sp.err = true; return -1; }
                sp_simple(es, SK_CLASS, id, 0, 0, 0);
                spec += 1000;
            }
            else if u == '[' {
                sp.pos += 1;
                sp_ws(es, sp);
                var flags = 0;
                var space: i64 = -1;
                if sp_unit(es, sp, 0) == '*' {
                    if sp_unit(es, sp, 1) != '|' { sp.err = true; return -1; }
                    sp.pos += 2;
                    flags = AS_ANY;
                } else if sp_unit(es, sp, 0) == '|' { sp.pos += 1; }
                var from = sp.pos;
                var nm = sp_ident(es, sp, true);
                if nm < 0 { sp.err = true; return -1; }
                if sp_unit(es, sp, 0) == '|' && sp_unit(es, sp, 1) != '=' {
                    sp.pos = from;
                    let pre = sp_ident(es, sp, false);
                    space = sp_prefix(es, pre);
                    if space < 0 { sp.err = true; return -1; }
                    // Without a namespace is what no prefix means too.
                    if space != 3 { flags = AS_ANY; }
                    sp.pos += 1;
                    from = sp.pos;
                    nm = sp_ident(es, sp, true);
                    if nm < 0 { sp.err = true; return -1; }
                }
                let to = sp.pos;
                sp.pos = from;
                let orig = sp_ident(es, sp, false);
                sp.pos = to;
                sp_ws(es, sp);
                var op = sp_unit(es, sp, 0);
                var val: i64 = A_EMPTY;
                if op == ']' || op < 0 { sp.pos += 1; op = 0; }
                else {
                    if op != '=' {
                        if sp_unit(es, sp, 1) != '=' || !(op == '~' || op == '|' || op == '^' || op == '$' || op == '*') { sp.err = true; return -1; }
                        sp.pos += 1;
                    }
                    sp.pos += 1;
                    sp_ws(es, sp);
                    let q = sp_unit(es, sp, 0);
                    if q == '"' || q == '\'' { val = sp_string(es, sp); }
                    else {
                        val = sp_ident(es, sp, false);
                        if val < 0 { sp.err = true; return -1; }
                    }
                    if html_folds(es, nm) { flags = flags | AS_HTML; }
                    sp_ws(es, sp);
                    let fl = sp_unit(es, sp, 0);
                    if fl == 'i' || fl == 'I' { flags = flags | AS_FOLD; sp.pos += 1; sp_ws(es, sp); }
                    else if fl == 's' || fl == 'S' { flags = flags & ~AS_HTML; sp.pos += 1; sp_ws(es, sp); }
                    let close = sp_unit(es, sp, 0);
                    if close >= 0 && close != ']' { sp.err = true; return -1; }
                    if close >= 0 { sp.pos += 1; }
                }
                // Attributes number XHTML's namespace 3.
                if space == 0 { space = 3; }
                sp_simple(es, SK_ATTR, nm, if (flags & AS_ANY) != 0 { op + (space + 1) * 256 } else { op }, val, flags + orig * 256);
                spec += 1000;
            }
            else if u == '&' { sp.pos += 1; sp_simple(es, SK_PSEUDO, PS_SCOPE, 0, 0, 0); }
            else if u == ':' {
                sp.pos += 1;
                let dbl = sp_unit(es, sp, 0) == ':';
                if dbl { sp.pos += 1; }
                let nm = sp_ident(es, sp, true);
                if nm < 0 { sp.err = true; return -1; }
                let func = sp_unit(es, sp, 0) == '(';
                if func { sp.pos += 1; }
                if comb == 's' && !dbl && !is_pseudo_el(es, nm) { sp.err = true; return -1; }
                if pe >= 0 && !dbl && (!sel_after_pe(es, pe, nm) || (func && str_eq_ascii(es, nm, "current"))) { if func { sp_skip_paren(es, sp); } sp.err = true; return -1; }
                let pe_col = pe >= 0 && (str_eq_ascii(es, pe, "column") || str_eq_ascii(es, pe, "before::column") || str_eq_ascii(es, pe, "after::column"));
                if pe >= 0 && dbl && (str_eq_ascii(es, nm, "column") && pe != W_BEFORE && pe != W_AFTER || pe_col && !str_eq_ascii(es, nm, "scroll-marker") || pe_starts(es, pe, "view-transition")) { sp.err = true; return -1; }
                let part = dbl && func && str_eq_ascii(es, nm, "part");
                if part || dbl && func && str_eq_ascii(es, nm, "slotted") {
                    // Match the exposed element first, then its slot or host.
                    if comb == 's' || comb == 'p' || pe >= 0 || sp.mode & 4 != 0 { sp.err = true; return -1; }
                    if es.ktmp.len == smark { sp_simple(es, SK_UNIV, 0, 0, 0, 0); }
                    let k = es.ktmp.len - smark;
                    let soff = es.sel.len;
                    for i in k { es.sel.push(es.ktmp[smark + i] as i32); }
                    es.ktmp.resize(smark);
                    es.ktmp.push(comb); es.ktmp.push(soff); es.ktmp.push(k / 5);
                    smark = es.ktmp.len;
                    spec += 1;
                    if part {
                        comb = 'p';
                        sp_ws(es, sp);
                        loop {
                            let name = sp_ident(es, sp, false);
                            if name < 0 { sp.err = true; return -1; }
                            // Every name must occur in the same part token list.
                            sp_simple(es, SK_ATTR, nm, '~', name, nm * 256);
                            let separated = sp_ws(es, sp);
                            if sp_unit(es, sp, 0) == ')' { sp.pos += 1; break; }
                            if !separated { sp.err = true; return -1; }
                        }
                    } else {
                        comb = 's';
                        let mode = sp.mode;
                        sp.mode = mode | 6;
                        let l = sel_parse_list(es, sp, true, false, false);
                        sp.mode = mode;
                        if sp.err || es.sel[l] != 1 { sp.err = true; return -1; }
                        spec += sel_max_spec(es, l);
                        sp_simple(es, SK_IS, l, 0, 0, 0);
                    }
                }
                else if dbl || (!func && is_pseudo_el(es, nm)) {
                    var target = nm;
                    let from_at = sp.pos;
                    if func && str_eq_ascii(es, nm, "highlight") {
                        target = sp_highlight(es, sp, true);
                        if target < 0 { sp.err = true; return -1; }
                    }
                    else if str_eq_ascii(es, nm, "cue") || str_eq_ascii(es, nm, "cue-region") {
                        if func {
                            let mode = sp.mode;
                            sp.mode = mode | 4;
                            let l = sel_parse_list(es, sp, true, false, false);
                            sp.mode = mode;
                            if sp.err { return -1; }
                            spec += sel_max_spec(es, l);
                            sp_simple(es, SK_VT, VT_CUE_IN, l, nm, 0);
                        } else { sp_simple(es, SK_VT, VT_CUE, nm, 0, 0); }
                    }
                    else if func {
                        let from = sp.pos;
                        sp_skip_paren(es, sp);
                        if !sel_pe_arg(es, nm, from, sp.pos) { sp.err = true; return -1; }
                        if pe_starts(es, nm, "view-transition-") {
                            spec += sp_transition(es, from, sp.pos - 1);
                            spec -= 1;
                        }
                    }
                    if str_eq_ascii(es, nm, "scroll-button") {
                        let way = way_named(es, from_at, sp.pos - 1);
                        if way >= 0 { sp_simple(es, SK_WAY, way, 0, 0, 0); }
                        else if es.units[sp.pos - 2] as i64 != '*' { sp_simple(es, SK_PSEUDO, PS_NEVER, 0, 0, 0); }
                    }
                    if str_starts_ascii(es, nm, "scroll-") { es.any_parts = true; }
                    if str_eq_ascii(es, nm, "column") { es.any_column = true; }
                    if str_eq_ascii(es, nm, "marker") { es.any_marker = true; }
                    if str_eq_ascii(es, nm, "first-letter") { es.any_letter = true; }
                    if sp.mode & 4 != 0 || !sel_pe_known(es, nm, func) { sp.err = true; return -1; }
                    if pe >= 0 {
                        let ok_pair = ((pe == W_BEFORE || pe == W_AFTER) && (str_eq_ascii(es, nm, "marker") || str_eq_ascii(es, nm, "column"))) ||
                            ((str_eq_ascii(es, pe, "column") || str_eq_ascii(es, pe, "before::column") || str_eq_ascii(es, pe, "after::column")) && str_eq_ascii(es, nm, "scroll-marker")) ||
                            (str_eq_ascii(es, pe, "details-content") && is_pseudo_el(es, nm)) ||
                            (str_eq_ascii(es, pe, "picker") && in_picker_too(es, nm));
                        if !ok_pair { sp.err = true; return -1; }
                        let u0 = es.units.len;
                        units_add(es, pe);
                        units_ascii(es, "::");
                        units_add(es, target);
                        pe = intern(es, str_from_tail(es, u0));
                    } else { pe = target; }
                    // ::highlight(*) has zero specificity.
                    if target != nm || !str_eq_ascii(es, nm, "highlight") { spec += 1; }
                }
                else if func {
                    let before = es.sel.len;
                    let mode = sp.mode;
                    sp.mode = mode | 4;
                    if pe >= 0 && (str_eq_ascii(es, pe, "picker") || part_pe(es, pe)) { sp.mode = mode | 4 | SP_PICKER; }
                    if str_eq_ascii(es, nm, "not") {
                        let l = sel_parse_list(es, sp, true, false, false);
                        if sp.err { return -1; }
                        sp_simple(es, SK_NOT, l, 0, 0, 0);
                        spec += sel_max_spec(es, l);
                    } else if str_eq_ascii(es, nm, "is") || str_eq_ascii(es, nm, "where") || str_eq_ascii(es, nm, "matches") || str_eq_ascii(es, nm, "-webkit-any") {
                        let l = sel_parse_list(es, sp, true, false, true);
                        if sp.err { return -1; }
                        sp_simple(es, SK_IS, l, 0, 0, 0);
                        if !str_eq_ascii(es, nm, "where") { spec += sel_max_spec(es, l); }
                    } else if str_eq_ascii(es, nm, "has") {
                        if mode & 1 != 0 { sp_skip_paren(es, sp); sp.err = true; return -1; }
                        sp.mode = mode | 5;
                        es.sx_in_has += 1;
                        let l = sel_parse_list(es, sp, true, true, false);
                        es.sx_in_has -= 1;
                        if sp.err { return -1; }
                        sp_simple(es, SK_HAS, l, 0, 0, 0);
                        if has_analyze_list(es, l) { es.sx_has_ungated += 1; }
                        spec += sel_max_spec(es, l);
                    } else if str_eq_ascii(es, nm, "host") {
                        sp.mode = mode | 6;
                        let l = sel_parse_list(es, sp, true, false, false);
                        if sp.err || es.sel[l] != 1 { sp.err = true; return -1; }
                        sp_simple(es, SK_HOST, l, 0, 0, 0);
                        ever_parsed_host = true;
                        spec += 1000 + sel_max_spec(es, l);
                    } else if str_eq_ascii(es, nm, "nth-child") { let l = sp_nth(es, sp, 0); if sp.err { return -1; } spec += 1000; if l >= 0 { spec += sel_max_spec(es, l); } }
                    else if str_eq_ascii(es, nm, "nth-last-child") { let l = sp_nth(es, sp, 1); if sp.err { return -1; } spec += 1000; if l >= 0 { spec += sel_max_spec(es, l); } }
                    else if str_eq_ascii(es, nm, "nth-of-type") { let l = sp_nth(es, sp, 2); if sp.err { return -1; } spec += 1000; if l >= 0 { spec += sel_max_spec(es, l); } }
                    else if str_eq_ascii(es, nm, "nth-last-of-type") { let l = sp_nth(es, sp, 3); if sp.err { return -1; } spec += 1000; if l >= 0 { spec += sel_max_spec(es, l); } }
                    else if str_eq_ascii(es, nm, "lang") {
                        let l = sp_langs(es, sp);
                        if l < 0 { sp.err = true; return -1; }
                        sp_simple(es, SK_LANG, l, 0, 0, 0);
                        spec += 1000;
                    }
                    else if str_eq_ascii(es, nm, "dir") {
                        sp_ws(es, sp);
                        let d = sp_ident(es, sp, true);
                        sp_ws(es, sp);
                        if d < 0 || sp_unit(es, sp, 0) != ')' { sp.err = true; return -1; }
                        sp.pos += 1;
                        sp_simple(es, SK_DIR, d, 0, 0, 0);
                        spec += 1000;
                    }
                    else if str_eq_ascii(es, nm, "state") {
                        if pe >= 0 && !str_eq_ascii(es, pe, "part") { sp.err = true; return -1; }
                        sp_ws(es, sp);
                        let d = sp_ident(es, sp, false);
                        sp_ws(es, sp);
                        if d < 0 || sp_unit(es, sp, 0) != ')' { sp.err = true; return -1; }
                        sp.pos += 1;
                        ever_parsed_state = true;
                        sp_simple(es, SK_STATE, d, 0, 0, 0);
                        spec += 1000;
                    }
                    else if str_eq_ascii(es, nm, "active-view-transition-type") {
                        // any of a list of types
                        let l = es.sel.len;
                        es.sel.push(0);
                        var names: i32[>..] = [];
                        loop {
                            sp_ws(es, sp);
                            let d = sp_ident(es, sp, false);
                            sp_ws(es, sp);
                            if d < 0 { sp.err = true; return -1; }
                            names.push(d as i32);
                            let u = sp_unit(es, sp, 0);
                            sp.pos += 1;
                            if u == ')' { break; }
                            if u != ',' { sp.err = true; return -1; }
                        }
                        es.sel[l] = names.len as i32;
                        for d in names { es.sel.push(d); }
                        sp_simple(es, SK_VT, VT_TYPE, l, 0, 0);
                        spec += 1000;
                    }
                    else if str_eq_ascii(es, nm, "host-context") {
                        sp.mode = mode | 6;
                        let l = sel_parse_list(es, sp, true, false, false);
                        if sp.err || es.sel[l] != 1 { sp.err = true; return -1; }
                        sp_simple(es, SK_HOST, l, 1, 0, 0);
                        ever_parsed_host = true;
                        ever_parsed_context = true;
                        spec += 1000 + sel_max_spec(es, l);
                    } else { sp.err = true; return -1; }
                    let _b = before;
                    if sp.err { return -1; }
                    sp.mode = mode;
                }
                else if str_eq_ascii(es, nm, "first-child") { sp_simple(es, SK_NTH, 0, 1, 0, -1); spec += 1000; }
                else if str_eq_ascii(es, nm, "last-child") { sp_simple(es, SK_NTH, 0, 1, 1, -1); spec += 1000; }
                else if pe >= 0 && pe_starts(es, pe, "view-transition-") && str_eq_ascii(es, nm, "only-child") { sp_simple(es, SK_VT, VT_ONLY, 0, 0, 0); spec += 1000; }
                else if str_eq_ascii(es, nm, "only-child") { sp_simple(es, SK_NTH, 0, 1, 0, -1); sp_simple(es, SK_NTH, 0, 1, 1, -1); spec += 1000; }
                else if str_eq_ascii(es, nm, "first-of-type") { sp_simple(es, SK_NTH, 0, 1, 2, -1); spec += 1000; }
                else if str_eq_ascii(es, nm, "last-of-type") { sp_simple(es, SK_NTH, 0, 1, 3, -1); spec += 1000; }
                else if str_eq_ascii(es, nm, "only-of-type") { sp_simple(es, SK_NTH, 0, 1, 2, -1); sp_simple(es, SK_NTH, 0, 1, 3, -1); spec += 1000; }
                else if str_eq_ascii(es, nm, "active-view-transition") { sp_simple(es, SK_VT, VT_ACTIVE, 0, 0, 0); spec += 1000; }
                else if str_eq_ascii(es, nm, "host") { sp_simple(es, SK_HOST, -1, 0, 0, 0); ever_parsed_host = true; spec += 1000; }
                else {
                    let pid = pseudo_id(es, nm);
                    if pid < 0 { sp.err = true; return -1; }
                    let of_label = pe >= 0 && str_eq_ascii(es, pe, "-internal-summary");
                    let of_picker = pe >= 0 && (of_label || str_eq_ascii(es, pe, "picker") || str_eq_ascii(es, pe, "details-content") || part_pe(es, pe)) || pe < 0 && sp.mode & SP_PICKER != 0;
                    sp_simple(es, if of_picker { SK_PICKER } else { SK_PSEUDO }, pid, if of_label { 1 } else { 0 }, 0, 0);
                    spec += 1000;
                }
            }
            else if sp_is_ident_start(sp, u) || u == '-' || u == '|' {
                if es.ktmp.len != smark { sp.err = true; return -1; }
                if u == '|' {
                    // of no namespace
                    if sp_unit(es, sp, 1) == '=' { sp.err = true; return -1; }
                    sp.pos += 1;
                    sp_simple(es, SK_NS, 3, 0, 0, 0);
                    if sp_unit(es, sp, 0) == '*' { sp.pos += 1; sp_simple(es, SK_UNIV, 0, 0, 0, 0); continue; }
                }
                else {
                    let save = sp.pos;
                    let pre = sp_ident(es, sp, false);
                    if pre >= 0 && sp_unit(es, sp, 0) == '|' && sp_unit(es, sp, 1) != '=' {
                        let ns = sp_prefix(es, pre);
                        if ns < 0 { sp.err = true; return -1; }
                        sp.pos += 1;
                        sp_simple(es, SK_NS, ns, 0, 0, 0);
                        if sp_unit(es, sp, 0) == '*' { sp.pos += 1; sp_simple(es, SK_UNIV, 0, 0, 0, 0); continue; }
                    }
                    else {
                        sp.pos = save;
                        if es.sel_ns_any >= 0 { sp_simple(es, SK_NS, es.sel_ns_any, 0, 0, 0); }
                    }
                }
                let t = sp_type(es, sp);
                if t < 0 { sp.err = true; return -1; }
                spec += 1;
            }
            else { break; }
        }
        let ns = (es.ktmp.len - smark) / 5;
        if ns == 0 && pe < 0 { sp.err = true; return -1; }
        let soff = es.sel.len;
        for i in ns * 5 { es.sel.push(es.ktmp[smark + i] as i32); }
        es.ktmp.resize(smark);
        es.ktmp.push(comb); es.ktmp.push(soff); es.ktmp.push(ns);
        let implied = nested && ns > 1 && sp.mode & 2 == 0 && es.sel_ns_any >= 0 && es.sel[soff] == SK_NS && plain;
        // combinator
        let ws = sp_ws(es, sp);
        let u = sp_unit(es, sp, 0);
        let more_compounds = !(u < 0 || u == ',' || (nested && u == ')'));
        if es.sx_in_has == 0 && es.sx_has_ungated > hu0 {
            if has_try_record_subject(es, soff, ns) {
                es.sx_has_ungated = hu0;
            } else if !nested || more_compounds {
                es.has_subj_any = true;
                es.sx_has_ungated = hu0;
            }
        }
        if !more_compounds {
            // In a list the default namespace doesn't go for the subject.
            if implied { let at = es.ktmp.len; es.ktmp[at - 2] = soff + 5; es.ktmp[at - 1] = ns - 1; }
            break;
        }
        if u == '>' || u == '+' || u == '~' { comb = u; sp.pos += 1; sp_ws(es, sp); }
        else if ws { comb = ' '; }
        else { sp.err = true; return -1; }
        if comb == '+' || comb == '~' { es.sx_sib = true; }
        if es.sx_struct != struct0 { es.sx_struct_up = true; }
        if sp.mode & 2 != 0 { sp.err = true; return -1; }
        if pe >= 0 || es.ktmp[es.ktmp.len - 3] == 'p' || es.ktmp[es.ktmp.len - 3] == 's' { sp.err = true; return -1; }
    }
    let n = (es.ktmp.len - cmark) / 3;
    let off = es.sel.len;
    es.sel.push(spec as i32);
    es.sel.push(pe as i32);
    es.sel.push(n as i32);
    var i = n - 1;
    while i >= 0 {
        es.sel.push(es.ktmp[cmark + i * 3] as i32);
        es.sel.push(es.ktmp[cmark + i * 3 + 1] as i32);
        es.sel.push(es.ktmp[cmark + i * 3 + 2] as i32);
        i -= 1;
    }
    es.ktmp.resize(cmark);
    return off;
}
fn sel_max_spec(es: const Es&, l: i64) -> i64 {
    var m = 0;
    for i in es.sel[l] { m = max(m, es.sel[es.sel[l + 1 + i]]); }
    return m;
}

// Compile the selector string; -1 when it is invalid.
fn sel_compile(es: Es&, str: i64) -> i64 {
    let plain = es.sel_ns.len == 0 && es.sel_ns_any < 0;
    let key = if es.strs[str].atom >= 0 { es.strs[str].atom as i64 } else { traced_atom(es, str_units(es, str)) };
    if plain {
        let hit = es.sel_cache.get(key);
        if hit { return hit; }
    }
    let s = es.strs[key];
    var sp = SelP { pos: s.start, end: s.start + s.len, mode: SP_SELECTOR };
    let mark = es.ktmp.len;
    var l = sel_parse_list(es, sp, false, false, false);
    es.ktmp.resize(mark);
    if sp.err { l = -1; }
    if plain {
        es.sel_cache.insert(key, l);
        if es.strs[key].managed { es.sel_names.push(key); }
    }
    return l;
}

// ---------------------------------------------------------------------------
// Matching

fn fold_unit(c: i64, ci: bool) -> i64 { if ci && c >= 'A' && c <= 'Z' { return c + 32; } return c; }
fn units_at(es: const Es&, a: i64, off: i64, b: i64, ci: bool) -> bool {
    let sa = es.strs[a];
    let sb = es.strs[b];
    if off < 0 || off + sb.len > sa.len { return false; }
    for j in sb.len { if fold_unit(es.units[sa.start + off + j], ci) != fold_unit(es.units[sb.start + j], ci) { return false; } }
    return true;
}
// Does the whitespace-separated list `a` contain the word `b`?
fn has_word(es: const Es&, a: i64, b: i64, ci: bool) -> bool {
    let sa = es.strs[a];
    let n = es.strs[b].len;
    if n == 0 { return false; }
    var i = 0;
    while i < sa.len {
        while i < sa.len && is_css_space(es.units[sa.start + i]) { i += 1; }
        let st = i;
        while i < sa.len && !is_css_space(es.units[sa.start + i]) { i += 1; }
        if i - st == n && units_at(es, a, st, b, ci) { return true; }
    }
    return false;
}
var nc_gen: i64[64] = [0; 64];
var nc_v: i64[64] = [0; 64];
var nc_c0: i64[64] = [0; 64];
var nc_cn: i64[64] = [0; 64];

// An element's classes, as atoms each once: where in es.cls_pool and how many.
fn node_classes_v(es: Es&, n: i64, v: i64) -> i64, i64 {
    if v < 0 { return 0, 0; }
    if es.nodes[n].csrc == v { return es.nodes[n].c0, es.nodes[n].cn; }
    let active = cur_style_root >= 0;
    let slot = v & 63;
    if active && nc_gen[slot] == cls_cache_gen && nc_v[slot] == v {
        let c0 = nc_c0[slot];
        let cn = nc_cn[slot];
        es.nodes[n].csrc = v as i32;
        es.nodes[n].c0 = c0 as i32;
        es.nodes[n].cn = cn as i32;
        return c0, cn;
    }
    let c0 = es.cls_pool.len;
    let s = es.strs[v];
    var i: i64 = 0;
    while i < s.len {
        while i < s.len && is_css_space(es.units[s.start + i] as i64) { i += 1; }
        let at = i;
        while i < s.len && !is_css_space(es.units[s.start + i] as i64) { i += 1; }
        if i == at { break; }
        let a = traced_atom(es, es.units[s.start + at..s.start + i]);
        var twice = false;
        for k in c0..es.cls_pool.len { if es.cls_pool[k] == a { twice = true; } }
        if !twice { es.cls_pool.push(a); }
    }
    let cn = es.cls_pool.len - c0;
    es.nodes[n].csrc = v as i32;
    es.nodes[n].c0 = c0 as i32;
    es.nodes[n].cn = cn as i32;
    if active {
        nc_gen[slot] = cls_cache_gen;
        nc_v[slot] = v;
        nc_c0[slot] = c0;
        nc_cn[slot] = cn;
    }
    return c0, cn;
}
// SMIL changes class selectors, but [class] and getAttribute still see
// the authored text. Slot 5 is separate from the text positioning lists.
fn svg_motion_class(es: const Es&, n: i64) -> i64 {
    if es.svg_motion.count > 0 && es.nodes[n].ns == 1 {
        let data = es.svg_motion.get(original(es, n));
        if data {
            let v = el_get(es, data, 5);
            if v.k == VK_STR { return v.r; }
        }
    }
    return -1;
}
fn node_classes(es: Es&, n: i64) -> i64, i64 {
    if es.nodes[n].csrc >= 0 { return es.nodes[n].c0, es.nodes[n].cn; }
    let animated = svg_motion_class(es, n);
    if animated >= 0 { return node_classes_v(es, n, animated); }
    if es.nodes[n].attr < 0 { return 0, 0; }
    return node_classes_v(es, n, attr_get(es, n, A_CLASS));
}
fn has_upper(es: const Es&, a: i64) -> bool {
    let s = es.strs[a];
    for k in s.start..(s.start + s.len) { if es.units[k] >= 'A' && es.units[k] <= 'Z' { return true; } }
    return false;
}
// The atom of class or id a in lower case. With `make` there is one from now on,
// else it is a itself when nobody has asked for the other.
fn name_lower(es: Es&, a: i64, make: bool) -> i64 {
    if !has_upper(es, a) { return a; }
    let s = es.strs[a];
    let u0 = es.units.len;
    for k in s.start..(s.start + s.len) { es.units.push(fold_unit(es.units[k] as i64, true) as! u16); }
    let low = existing_atom(es, es.units[u0..], str_hash_units(es.units[u0..]));
    if low < 0 && make { return intern(es, str_from_tail(es, u0)); }
    es.units.resize(u0);
    return if low < 0 { a } else if make { permanent_atom(es, low) } else { low };
}
// Class and id selectors match in any letter case in quirks mode. All that is
// kept by such a name of a rule, or looked up by one of an element, goes by this.
// What is kept of an element is a rule_name too: its rule may come later.
fn rule_name(es: Es&, a: i64) -> i64 { return if es.doc_quirks { name_lower(es, a, true) } else { a }; }
fn node_name(es: Es&, a: i64) -> i64 { return if es.doc_quirks { name_lower(es, a, false) } else { a }; }
// The same for the name an element has at lo..hi in es.units, or -1.
fn word_name(es: Es&, lo: i64, hi: i64) -> i64 {
    let a = existing_atom(es, es.units[lo..hi], str_hash_units(es.units[lo..hi]));
    if !es.doc_quirks { return a; }
    let u0 = es.units.len;
    for k in lo..hi { es.units.push(fold_unit(es.units[k] as i64, true) as! u16); }
    let low = existing_atom(es, es.units[u0..], str_hash_units(es.units[u0..]));
    es.units.resize(u0);
    return if low >= 0 { low } else { a };
}
// The same for the k-th class at c0, or -1 when an earlier one says the same.
// `odd` is for this alone, false at first.
fn class_name(es: Es&, c0: i64, k: i64, odd: bool&) -> i64 {
    let a = es.cls_pool[c0 + k];
    if !es.doc_quirks { return a; }
    let low = name_lower(es, a, false);
    if low != a { odd = true; }
    if odd { for j in k { if name_lower(es, es.cls_pool[c0 + j], false) == low { return -1; } } }
    return low;
}
// -- a filter of the names of the elements above the one being styled, which
// tells most selectors that need one up there that it isn't
const BL_WORDS: i64 = 16;
fn bl_bit(a: i64) -> i64 { return ((a * 40503) / 7) % 1024; }
fn bl_set(es: Es&, at: i64, a: i64) {
    if a < 0 { return; }
    let b = bl_bit(a);
    let idx = at + (b >> 6);
    es.bl_bits[idx] = es.bl_bits[idx] | (1 << (b & 63));
}
fn bl_push(es: Es&, n: i64) {
    let lv = es.bl_nodes.len;
    es.bl_nodes.push(n);
    for k in BL_WORDS { var w: i64 = 0; if lv > 0 { w = es.bl_bits[(lv - 1) * BL_WORDS + k]; } es.bl_bits.push(w); }
    let at = lv * BL_WORDS;
    bl_set(es, at, es.nodes[n].name);
    var attr = es.nodes[n].attr;
    while attr >= 0 {
        if es.attrs[attr].ns == 0 {
            let an = es.attrs[attr].name;
            bl_set(es, at, an + 131071);
            if an == A_ID { bl_set(es, at, rule_name(es, atom_of(es, es.attrs[attr].val))); }
        }
        attr = es.attrs[attr].next;
    }
    let c0, cn = node_classes(es, n);
    for k in cn { bl_set(es, at, rule_name(es, es.cls_pool[c0 + k])); }
}
// Make the filter be of what is above n. False when it can't be.
fn bl_ready(es: Es&, n: i64) -> bool {
    if es.svg_motion.count > 0 { return false; }
    if es.bl_ver != es.dom_ver { es.bl_nodes.resize(0); es.bl_bits.resize(0); es.bl_ver = es.dom_ver; }
    let p = es.nodes[n].parent;
    let lv = es.bl_nodes.len;
    if lv > 0 && es.bl_nodes[lv - 1] == p { return true; }
    if lv == 0 && (p < 0 || es.nodes[p].kind != NK_ELEMENT) { return p >= 0 && es.nodes[p].kind == NK_DOCUMENT; }
    // the elements above, from the top
    es.bl_tmp.resize(0);
    var q = p;
    while q >= 0 && es.nodes[q].kind == NK_ELEMENT { es.bl_tmp.push(q); q = es.nodes[q].parent; }
    if q < 0 || es.nodes[q].kind != NK_DOCUMENT { return false; }
    let d = es.bl_tmp.len;
    var keep: i64 = 0;
    while keep < es.bl_nodes.len && keep < d && es.bl_nodes[keep] == es.bl_tmp[d - 1 - keep] { keep += 1; }
    es.bl_nodes.resize(keep);
    es.bl_bits.resize(keep * BL_WORDS);
    for k in keep..d { let x = es.bl_tmp[d - 1 - k]; bl_push(es, x); }
    return true;
}
// The names (as filter bits, up to five) a complex selector needs on elements above its subject.
fn sel_needs(es: Es&, c: i64) -> i64 {
    var packed: i64 = 0;
    var cnt: i64 = 0;
    var up = false;     // is the compound at i an ancestor of the subject
    var i: i64 = 0;
    let len = es.sel[c + 2];
    while i < len && cnt < 5 {
        let at = c + 3 + i * 3;
        if up {
            let simples = es.sel[at + 1];
            for k in es.sel[at + 2] {
                let s = simples + k * 5;
                var a: i64 = -1;
                let kind = es.sel[s];
                if kind == SK_CLASS { a = rule_name(es, es.sel[s + 1]); }
                else if kind == SK_ID { a = rule_name(es, intern(es, es.sel[s + 1])); }
                else if kind == SK_TAG && es.sel[s + 1] == es.sel[s + 2] && es.sel[s + 1] >= 0 { a = es.sel[s + 1]; }
                else if kind == SK_ATTR {
                    let d = es.sel[s + 4];
                    if (d & AS_ANY) == 0 && d / 256 == es.sel[s + 1] && es.sel[s + 1] >= 0 { a = es.sel[s + 1] + 131071; }
                } else if kind == SK_IS {
                    let l = es.sel[s + 1];
                    if es.sel[l] == 1 {
                        let ic = es.sel[l + 1];
                        if es.sel[ic + 2] == 1 {
                            let isim = es.sel[ic + 4];
                            for ik in es.sel[ic + 5] {
                                if cnt >= 5 { break; }
                                let is_ = isim + ik * 5;
                                let ikind = es.sel[is_];
                                var ia: i64 = -1;
                                if ikind == SK_CLASS { ia = rule_name(es, es.sel[is_ + 1]); }
                                else if ikind == SK_ID { ia = rule_name(es, intern(es, es.sel[is_ + 1])); }
                                else if ikind == SK_TAG && es.sel[is_ + 1] == es.sel[is_ + 2] && es.sel[is_ + 1] >= 0 { ia = es.sel[is_ + 1]; }
                                else if ikind == SK_ATTR {
                                    let id = es.sel[is_ + 4];
                                    if (id & AS_ANY) == 0 && id / 256 == es.sel[is_ + 1] && es.sel[is_ + 1] >= 0 { ia = es.sel[is_ + 1] + 131071; }
                                }
                                if ia >= 0 { packed = packed | (bl_bit(ia) << (cnt * 10)); cnt += 1; }
                            }
                        }
                    }
                }
                if a >= 0 && cnt < 5 { packed = packed | (bl_bit(a) << (cnt * 10)); cnt += 1; }
            }
        }
        let comb = es.sel[at];
        if comb == ' ' || comb == '>' { up = true; }
        else if comb == '+' || comb == '~' { up = false; }
        else { break; }
        i += 1;
    }
    packed = packed | (cnt << 50);
    if cnt == 0 { packed = 1 << 60; }
    return packed;
}
// Might the selector match, for what is above its subject?
fn bl_may(es: Es&, rule: i64) -> bool {
    // The filter belongs to the compiled selector, whose lifetime is
    // the same as the rule. Zero means this rule has never needed it.
    var need = es.rules[rule].need;
    if need == 0 {
        need = sel_needs(es, es.rules[rule].sel);
        es.rules[rule].need = need;
    }
    let cnt = (need >> 50) & 7;
    if cnt == 0 { return true; }
    let lv = es.bl_nodes.len;
    if lv == 0 { return false; }
    let at = (lv - 1) * BL_WORDS;
    for k in cnt {
        let b = (need >> (k * 10)) & 1023;
        if es.bl_bits[at + b / 64] & (1 << (b % 64)) == 0 { return false; }
    }
    return true;
}
fn is_css_space(c: i64) -> bool { return c == 32 || c == 9 || c == 10 || c == 13 || c == 12; }

fn sel_attr(es: const Es&, n: i64, lower: i64, op: i64, val: i64, d: i64) -> bool {
    // Connected nodes follow their current document, even after adoption.
    let html = es.nodes[n].ns == 0 && (!es.has_xml_docs ||
        (es.nodes[node_outer_root(es, n)].state & (NS_XML_DOC as u16)) == 0);
    var name = lower;
    if !html { name = d / 256; }
    let ci = (d & AS_FOLD) != 0 || ((d & AS_HTML) != 0 && html);
    var a = es.nodes[n].attr;
    while a >= 0 {
        if (d & AS_ANY) != 0 {
            var lo = es.attrs[a].local;
            if lo < 0 { lo = es.attrs[a].name; }
            if lo == name && (op < 256 || es.attrs[a].ns == op / 256 - 1) && attr_matches(es, es.attrs[a].val, op & 255, val, ci) { return true; }
        } else if es.attrs[a].name == name && es.attrs[a].ns == 0 { return attr_matches(es, es.attrs[a].val, op, val, ci); }
        a = es.attrs[a].next;
    }
    return false;
}
fn attr_matches(es: const Es&, v: i64, op: i64, val: i64, ci: bool) -> bool {
    if op == 0 { return true; }
    let vl = es.strs[v].len;
    let wl = es.strs[val].len;
    if op == '=' { return vl == wl && units_at(es, v, 0, val, ci); }
    if op == '~' { return has_word(es, v, val, ci); }
    if op == '|' { return units_at(es, v, 0, val, ci) && (vl == wl || es.units[es.strs[v].start + wl] == '-'); }
    if wl == 0 { return false; }
    if op == '^' { return units_at(es, v, 0, val, ci); }
    if op == '$' { return units_at(es, v, vl - wl, val, ci); }
    var i = 0;
    while i + wl <= vl { if units_at(es, v, i, val, ci) { return true; } i += 1; }
    return false;
}
// The last place asked for, among all elements [0] and among those of one type [1].
var nth_ver: i64 = -1;
var nth_key: i64[2] = [-1; 2];
var nth_last: NthOf[2] = [NthOf { scope: -1 }; 2];

fn same_type(es: const Es&, a: i64, b: i64) -> bool { return es.nodes[a].name == es.nodes[b].name && es.nodes[a].ns == es.nodes[b].ns; }
fn nth_forget(es: Es&) {
    es.nth_keep = false;
    if es.nth_told.count > 0 { es.nth_told.clear(); }
}
// Does element n count c, one of its siblings?
recursive fn nth_counts(es: Es&, n: i64, c: i64, typed: bool, of: i64, scope: i64) -> bool {
    if es.nodes[c].kind != NK_ELEMENT { return false; }
    if of >= 0 { return sel_list_match(es, c, of, scope); }
    return !typed || same_type(es, c, n);
}
// The place of element n among the siblings it counts. The last answer for
// them is where the next count can stop.
recursive fn nth_place(es: Es&, n: i64, was: NthOf&, typed: bool, of: i64, scope: i64, back: bool) -> i64 {
    var place: i64 = 1;
    if n == was.node { place = was.place; }
    else {
        // It can be on either side: elements are not always asked in order.
        var c = es.nodes[n].prev as i64;
        var f = if was.node >= 0 { es.nodes[n].next as i64 } else { -1 };
        var after: i64 = 0;
        while c >= 0 {
            if c == was.node { place += was.place; break; }
            if nth_counts(es, n, c, typed, of, scope) { place += 1; }
            c = es.nodes[c].prev;
            if f < 0 { continue; }
            if f == was.node { place = was.place - after - 1; break; }
            if nth_counts(es, n, f, typed, of, scope) { after += 1; }
            f = es.nodes[f].next;
        }
    }
    if back && was.total < 0 {
        was.total = place;
        var c = es.nodes[n].next as i64;
        while c >= 0 {
            if nth_counts(es, n, c, typed, of, scope) { was.total += 1; }
            c = es.nodes[c].next;
        }
    }
    was.node = n;
    was.place = place;
    return if back { was.total - place + 1 } else { place };
}
recursive fn nth_of_place(es: Es&, n: i64, of: i64, scope: i64, back: bool) -> i64 {
    let key = ((es.nodes[n].parent as i64) << 32) | of;
    var was = NthOf { scope: scope };
    let kept = es.nth_told.get(key);
    if kept { if kept.scope == scope { was = kept; } }
    let place = nth_place(es, n, was, false, of, scope, back);
    es.nth_told.insert(key, was);
    return place;
}
const NTH_SHORT: i64 = 8; // up to here a new count costs no more than keeping the last
const NTH_MOST: i64 = 1024;
// The same without a list. Going through a tree comes back to a parent after
// what is in each child, so in a pass the places in long parents are kept.
fn nth_plain_place(es: Es&, n: i64, typed: bool, back: bool) -> i64 {
    // No list is at either of these: selectors never take 2 GiB.
    let which = if typed { 0x80000000 | (es.nodes[n].name as i64) } else { 0x7fffffff };
    let key = ((es.nodes[n].parent as i64) << 32) | which;
    let i = if typed { 1 } else { 0 };
    if nth_ver != es.dom_ver {
        nth_ver = es.dom_ver;
        nth_key = [-1; 2];
    }
    if nth_key[i] != key {
        let last = nth_last[i];
        if es.nth_keep && nth_key[i] >= 0 && (last.place > NTH_SHORT || last.total > NTH_SHORT) {
            if es.nth_told.count >= NTH_MOST { es.nth_told.clear(); }
            es.nth_told.insert(nth_key[i], last);
        }
        nth_key[i] = key;
        nth_last[i] = NthOf { scope: -1 };
        if es.nth_keep && es.nth_told.count > 0 {
            let kept = es.nth_told.get(key);
            if kept { nth_last[i] = kept; }
        }
    }
    // The key has the name of a type, but not its namespace.
    if typed && nth_last[i].node >= 0 && !same_type(es, nth_last[i].node, n) { nth_last[i] = NthOf { scope: -1 }; }
    return nth_place(es, n, nth_last[i], typed, -1, -1, back);
}
recursive fn sel_nth(es: Es&, n: i64, a: i64, b: i64, kind: i64, of: i64, scope: i64) -> bool {
    if of >= 0 && !sel_list_match(es, n, of, scope) { return false; }
    var idx: i64 = 1;
    let back = kind == 1 || kind == 3;
    let typed = kind >= 2;
    let p = es.nodes[n].parent;
    let first = a == 0 && b == 1;
    if of < 0 && p >= 0 && !first {
        idx = nth_plain_place(es, n, typed, back);
    } else if of >= 0 && es.nth_keep && p >= 0 && es.part_owner < 0 && es.vt_now < 0 {
        idx = nth_of_place(es, n, of, scope, back);
    } else {
        var c = n;
        loop {
            if back { c = es.nodes[c].next; } else { c = es.nodes[c].prev; }
            if c < 0 { break; }
            if nth_counts(es, n, c, typed, of, scope) {
                if first { return false; }
                idx += 1;
            }
        }
    }
    let d = idx - b;
    if a == 0 { return d == 0; }
    return d % a == 0 && d / a >= 0;
}
fn is_disableable(es: const Es&, n: i64) -> bool {
    let nm = es.nodes[n].name;
    return es.nodes[n].ns == 0 && (nm == A_BUTTON || nm == A_INPUT_TAG || nm == A_SELECT || nm == A_TEXTAREA || nm == A_OPTION || nm == A_OPTGROUP || nm == A_FIELDSET || (es.nodes[n].state & (NS_FORM_ASSOC as u16)) != 0);
}
// The select an option belongs to and the group it is in, or -1. An option
// inside another option, a rule, a datalist or a nested group has neither.
fn option_owner(es: const Es&, n: i64) -> i64, i64 {
    var group: i64 = -1;
    var p = es.nodes[n].parent;
    while p >= 0 && es.nodes[p].kind == NK_ELEMENT {
        if es.nodes[p].ns == 0 {
            let nm = es.nodes[p].name;
            if nm == A_SELECT { return p, group; }
            if nm == A_OPTION || nm == A_HR || nm == A_DATALIST || nm == A_SELECTEDCONTENT { return -1, -1; }
            if nm == A_OPTGROUP {
                if group >= 0 { return -1, -1; }
                group = p;
            }
        }
        p = es.nodes[p].parent;
    }
    return -1, group;
}
// The select that a <selectedcontent> shows the selected option of: not when it
// is part of an option, of another <selectedcontent> or of a select in a select.
fn content_select(es: const Es&, n: i64) -> i64 {
    var select: i64 = -1;
    var p = es.nodes[n].parent;
    while p >= 0 && es.nodes[p].kind == NK_ELEMENT {
        if is_el(es, p, A_SELECT) {
            if select >= 0 { return -1; }
            select = p;
        } else if select < 0 && (is_el(es, p, A_OPTION) || is_el(es, p, A_SELECTEDCONTENT)) { return -1; }
        p = es.nodes[p].parent;
    }
    return select;
}
fn is_option_of(es: const Es&, n: i64, select: i64) -> bool {
    if es.nodes[n].kind != NK_ELEMENT || es.nodes[n].ns != 0 || es.nodes[n].name != A_OPTION { return false; }
    let s, _group = option_owner(es, n);
    return s == select;
}
// State bits of a select. NS_SELECTED on one means that a script has taken the
// choice away.
const SELECT_BASE: i64 = 1; // also of its picker: `appearance: base-select`
const SELECT_OPEN: i64 = 2;
// The button in a select that stands in for the one it draws by itself.
fn select_button(es: const Es&, n: i64) -> i64 {
    let c = next_el(es, es.nodes[n].first);
    return if c >= 0 && is_el(es, c, A_BUTTON) { c } else { -1 };
}
// Has a control, or what is in one, the look that a page can style?
fn base_control(es: const Es&, n: i64) -> bool {
    if (es.nodes[n].ns == 0 && es.nodes[n].name == A_SELECT) { return (es.nodes[n].state & (SELECT_BASE as u16)) != 0; }
    var p = n;
    if es.nodes[n].ns != NS_PICKER {
        p = es.nodes[n].parent;
        while p >= 0 && !is_el(es, p, A_SELECT) { p = es.nodes[p].parent; }
        if p < 0 { return false; }
        let pick = nd_picker(es, p);
        if pick < 0 || select_button(es, p) == n || is_list(es, p) { return (es.nodes[p].state & (SELECT_BASE as u16)) != 0; }
        p = pick;
    }
    let s = es.nodes[p].parent as i64;
    return s >= 0 && (es.nodes[p].state & (SELECT_BASE as u16)) != 0 && (es.nodes[s].state & (SELECT_BASE as u16)) != 0;
}
// A details element without a summary is not in focus when its own is.
fn has_focus_itself(es: const Es&, n: i64) -> bool {
    if es.focus < 0 { return false; }
    if es.nodes[n].ns == NS_LABEL { return label_focused(es, es.nodes[n].parent); }
    if is_part(es, n) { return es.focus_part == n; }
    if es.focus == n && es.focus_part >= 0 { return false; }
    return es.focus == n && !label_focused(es, n);
}
// Instead of such an element: over what a details element opens, not over
// something in it.
const IN_DETAILS: i64 = -2;
// Where what a pointer is on stops counting for the elements around it: at the
// select whose picker it is in.
fn pointer_end(es: const Es&, n: i64, in_picker: bool) -> i64 {
    if in_picker { return n; }
    var c = n;
    while c >= 0 {
        let p = es.nodes[c].parent as i64;
        if p >= 0 && is_el(es, p, A_SELECT) && (es.nodes[p].state & (SELECT_OPEN as u16)) != 0 && nd_picker(es, p) >= 0 && select_button(es, p) != c { return p; }
        c = p;
    }
    return -1;
}
const POINT_HOVER: i64 = 1;
const POINT_PRESS: i64 = 2;
fn point_mark(es: Es&, at: i64, end: i64, bit: i64) {
    var c = at;
    while c >= 0 { es.point_line.insert(c, dict_or(es.point_line, c, 0) | bit); c = shown_in(es, c); }
    c = if at >= 0 { end } else { -1 };
    while c >= 0 { es.point_line.insert(c, dict_or(es.point_line, c, 0) & ~bit); c = shown_in(es, c); }
}
// Is the pointer on what is shown in n, or held down on it?
recursive fn pointed(es: Es&, n: i64, bit: i64) -> bool {
    let at = if bit == POINT_HOVER { es.hover } else { es.pressed };
    let end = if bit == POINT_HOVER { es.hover_end } else { es.pressed_end };
    if at < 0 { return false; }
    if is_part(es, n) { return false; }
    if es.nodes[n].ns == NS_PICKER { return end >= 0 && es.nodes[n].parent == end; }
    if es.nodes[n].ns == NS_DETAILS {
        let owner = es.nodes[n].parent as i64;
        if at == owner { return end == IN_DETAILS; }
        if !pointed(es, owner, bit) { return false; }
        let sum = details_summary(es, owner);
        return sum < 0 || !pointed(es, sum, bit);
    }
    // Styling asks this for each element. What a <use> shows is in it.
    let of = [es.hover, es.hover_end, es.pressed, es.pressed_end];
    if es.point_line_ver != es.dom_ver || es.point_line_of[0] != of[0] || es.point_line_of[1] != of[1] ||
        es.point_line_of[2] != of[2] || es.point_line_of[3] != of[3] {
        es.point_line_ver = es.dom_ver;
        for i in 4 { es.point_line_of[i] = of[i]; }
        es.point_line.clear();
        point_mark(es, of[0], of[1], POINT_HOVER);
        point_mark(es, of[2], of[3], POINT_PRESS);
    }
    return (dict_or(es.point_line, n, 0) & bit) != 0;
}
// The displayed size accepts an unsigned 32-bit HTML integer. The DOM
// size property has a narrower range. Missing, invalid and zero use the
// same fallback for rendering.
fn select_size(es: const Es&, n: i64) -> i64 {
    return html_unsigned(es, n, A_SIZE, 0, 4294967295);
}
fn is_list(es: const Es&, n: i64) -> bool {
    return list_rows(es, n) > 0;
}
fn node_disabled(es: const Es&, n: i64) -> bool {
    if !is_disableable(es, n) { return false; }
    if attr_has(es, n, A_DISABLED) { return true; }
    if es.nodes[n].name == A_OPTION {
        let _s, group = option_owner(es, n);
        return group >= 0 && attr_has(es, group, A_DISABLED);
    }
    var child = n;
    var p = es.nodes[n].parent;
    while p >= 0 {
        if is_el(es, p, A_FIELDSET) && attr_has(es, p, A_DISABLED) {
            // the first legend's contents stay enabled
            var f = next_el(es, es.nodes[p].first);
            while f >= 0 && !is_el(es, f, A_LEGEND) { f = next_el(es, es.nodes[f].next); }
            if f < 0 || f != child { return true; }
        }
        child = p;
        p = es.nodes[p].parent;
    }
    return false;
}
// What `:disabled` says also covers what is in a disabled select. Such an
// option can still be the one that is selected.
fn shows_disabled(es: const Es&, n: i64) -> bool {
    if node_disabled(es, n) { return true; }
    if es.nodes[n].ns != 0 || es.nodes[n].name != A_OPTION && es.nodes[n].name != A_OPTGROUP { return false; }
    let select, group = option_owner(es, n);
    return select >= 0 && !(group >= 0 && es.nodes[n].name == A_OPTGROUP) && node_disabled(es, select);
}
// Does `required` mean something on this control?
fn can_require(es: const Es&, n: i64) -> bool {
    let nm = es.nodes[n].name;
    if nm == A_SELECT || nm == A_TEXTAREA { return true; }
    return nm == A_INPUT_TAG && !input_type_is(es, n, "hidden") && !input_type_is(es, n, "range") && !input_type_is(es, n, "color") &&
        !input_type_is(es, n, "submit") && !input_type_is(es, n, "image") && !input_type_is(es, n, "reset") && !input_type_is(es, n, "button");
}
fn input_type_is(es: const Es&, n: i64, t: const u8[:]) -> bool {
    let v = attr_get(es, n, A_TYPE);
    if v < 0 { return false; }
    let u = str_units(es, v);
    if u.len != t.len { return false; }
    for j in t.len { if fold_unit(u[j], true) != (t[j] as i64) { return false; } }
    return true;
}
fn is_text_control(es: const Es&, n: i64) -> bool {
    if is_el(es, n, A_TEXTAREA) { return true; }
    if !is_el(es, n, A_INPUT_TAG) { return false; }
    return !(input_type_is(es, n, "checkbox") || input_type_is(es, n, "radio") || input_type_is(es, n, "button") || input_type_is(es, n, "submit") || input_type_is(es, n, "reset")
        || input_type_is(es, n, "hidden") || input_type_is(es, n, "file") || input_type_is(es, n, "image") || input_type_is(es, n, "range") || input_type_is(es, n, "color"));
}
// Current value of a control as a string id.
fn control_value(es: Es&, n: i64) -> i64 {
    let nv = nd_value(es, n);
    if nv >= 0 { return nv; }
    if is_el(es, n, A_TEXTAREA) {
        // Only the text right in it counts, not that of elements in it.
        var c = es.nodes[n].first as i64;
        while c >= 0 && es.nodes[c].kind != NK_ELEMENT { c = es.nodes[c].next; }
        if c < 0 { return text_content(es, n); }
        let start = es.units.len;
        c = es.nodes[n].first;
        while c >= 0 {
            if is_text(es.nodes[c].kind) { units_add(es, es.nodes[c].data); }
            c = es.nodes[c].next;
        }
        return str_from_tail(es, start);
    }
    let v = attr_get(es, n, A_VALUE_ATTR);
    if v < 0 { return A_EMPTY; }
    return v;
}
// An index is checked against the length its array had before the calls in
// the index ran. A call that may add to the array has to stand before it.
fn control_empty(es: Es&, n: i64) -> bool {
    let v = control_value(es, n);
    return es.strs[v].len == 0;
}
// Once a control is edited, the forms layer supplies its complete
// ValidityState. Keep the interaction flag separate from the result so
// :user-invalid cannot match a required control on first paint.
const NS_USER_VALIDITY: i64 = 1024;
const NS_CONSTRAINTS: i64 = 2048;
const NS_INVALID: i64 = 4096;

fn sel_form_owner(es: Es&, n: i64) -> i64 {
    let owner = attr_get(es, n, A_FORM);
    if owner >= 0 && node_connected(es, n) {
        if es.strs[owner].len == 0 { return -1; }
        let root = node_root(es, n);
        let one = id_holder(es, atom_of(es, owner), root);
        if one >= -1 { return if one >= 0 && es.nodes[one].name == A_FORM { one } else { -1 }; }
        var item = node_next(es, root, root);
        while item >= 0 {
            if es.nodes[item].kind == NK_ELEMENT {
                let id = attr_get_ns0(es, item, A_ID);
                if id >= 0 && str_eq(es, owner, id) {
                    if es.nodes[item].name == A_FORM { return item; }
                    return -1;
                }
            }
            item = node_next(es, item, root);
        }
        return -1;
    }
    let parsed = parsed_form_get(es, n);
    if parsed >= 0 { return parsed; }
    var p = es.nodes[n].parent;
    while p >= 0 && !is_el(es, p, A_FORM) { p = es.nodes[p].parent; }
    return p;
}
fn is_listed(es: const Es&, n: i64) -> bool {
    let nm = es.nodes[n].name;
    return nm == A_INPUT_TAG || nm == A_BUTTON || nm == A_SELECT || nm == A_TEXTAREA || nm == A_OBJECT ||
        str_eq_ascii(es, nm, "fieldset") || str_eq_ascii(es, nm, "output");
}
// What form f has by a name or id: its controls, or its images if there are none
// and they count. Undefined for none, the element if it is the only one, true for
// more. Null if a custom element or a reference target has a say in it.
fn form_named(es: Es&, f: i64, key: i64, images: bool) -> Val {
    let root = node_root(es, f);
    var control: i64 = -1; var image: i64 = -1; var more = false;
    var n = node_next(es, root, root);
    while n >= 0 {
        let c = n;
        n = node_next(es, n, root);
        if es.nodes[c].kind != NK_ELEMENT || es.nodes[c].ns != 0 { continue; }
        let name = attr_get(es, c, A_NAME_ATTR); let id = attr_get(es, c, A_ID);
        if (name < 0 || !str_eq(es, name, key)) && (id < 0 || !str_eq(es, id, key)) { continue; }
        let listed = is_listed(es, c);
        if !listed {
            if (es.nodes[c].state & ((NS_CUSTOM | NS_FORM_ASSOC) as u16)) != 0 { return v_null(); }
            if !images || es.nodes[c].name != A_IMG { continue; }
        } else if es.nodes[c].name == A_INPUT_TAG && input_type_is(es, c, "image") { continue; }
        let owner = sel_form_owner(es, c);
        if owner < 0 {
            let said = attr_get(es, c, A_FORM);
            if said >= 0 && es.strs[said].len > 0 { return v_null(); }
        }
        if owner != f { continue; }
        if listed {
            if control >= 0 { return v_bool(true); }
            control = c;
        } else if image >= 0 { more = true; } else { image = c; }
    }
    if control >= 0 { return v_node(es, control); }
    if more { return v_bool(true); }
    return if image >= 0 { v_node(es, image) } else { v_undef() };
}
// The place in es.radios of the first radio button in the group of n, or -1.
// Groups hold for their whole tree until one of its controls changes form, name
// or type, so they are all collected at once.
fn radio_group(es: Es&, n: i64) -> i64 {
    if es.radio_ver != es.form_ver {
        es.radios.resize(0); es.radio_at.clear(); es.radio_roots.clear();
        es.radio_ver = es.form_ver;
    }
    let root = node_root(es, n);
    if !es.radio_roots.contains(root) {
        es.radio_roots.insert(root, true);
        var groups = dictionary<i64, i64> {};
        var c = root;
        while c >= 0 {
            if is_el(es, c, A_INPUT_TAG) && input_type_is(es, c, "radio") {
                let name = attr_get(es, c, A_NAME_ATTR);
                if name >= 0 && es.strs[name].len > 0 {
                    let key = (sel_form_owner(es, c) + 1) << 32 | atom_of(es, name);
                    let at = es.radios.len;
                    let first = dict_or(groups, key, at);
                    es.radios.push(Radio { node: c, first: first, last: at });
                    if first == at { groups.insert(key, at); }
                    else { es.radios[es.radios[first].last].next = at; es.radios[first].last = at; }
                    es.radio_at.insert(c, at);
                }
            }
            c = node_next(es, c, root);
        }
    }
    let at = dict_or(es.radio_at, n, -1);
    return if at < 0 { -1 } else { es.radios[at].first };
}
// A radio's group can change without a value edit (insertion, moving a
// control, changing a form owner). Resolve the group at selector time.
fn sel_radio_missing(es: Es&, n: i64) -> bool {
    if (es.nodes[n].state & NS_CHECKED) != 0 { return false; }
    var required = false;
    var at = radio_group(es, n);
    while at >= 0 {
        let c = es.radios[at].node;
        if (es.nodes[c].state & NS_CHECKED) != 0 { return false; }
        if attr_has(es, c, A_REQUIRED) { required = true; }
        at = es.radios[at].next;
    }
    return required;
}

// 0 barred from validation, 1 valid, 2 invalid.
fn sel_control_validity(es: Es&, n: i64) -> i64 {
    let nm = es.nodes[n].name;
    let custom = (es.nodes[n].state & (NS_FORM_ASSOC as u16)) != 0;
    if nm != A_INPUT_TAG && nm != A_TEXTAREA && nm != A_SELECT && nm != A_BUTTON && !custom { return 0; }
    if node_disabled(es, n) || (nm == A_TEXTAREA || nm == A_INPUT_TAG || custom) && attr_has(es, n, A_READONLY) { return 0; }
    if nm == A_BUTTON && !is_submit(es, n) { return 0; }
    if nm == A_INPUT_TAG && (input_type_is(es, n, "hidden") || input_type_is(es, n, "reset") || input_type_is(es, n, "button")) { return 0; }
    var p = es.nodes[n].parent;
    while p >= 0 {
        if es.nodes[p].kind == NK_ELEMENT && str_eq_ascii(es, es.nodes[p].name, "datalist") { return 0; }
        p = es.nodes[p].parent;
    }
    let bits = es.nodes[n].state;
    if nm == A_INPUT_TAG && input_type_is(es, n, "radio") {
        if (bits & NS_INVALID) != 0 || sel_radio_missing(es, n) { return 2; }
        return 1;
    }
    if (bits & NS_CONSTRAINTS) != 0 {
        if (bits & NS_INVALID) != 0 { return 2; }
        return 1;
    }
    if custom || is_submit(es, n) { return 1; }
    if attr_has(es, n, A_REQUIRED) {
        if nm == A_INPUT_TAG && input_type_is(es, n, "checkbox") {
            if (bits & NS_CHECKED) == 0 { return 2; }
        } else if nm == A_SELECT {
            let option = select_shown(es, n);
            if option < 0 { return 2; }
            let _s, group = option_owner(es, option);
            if list_rows(es, n) == 0 && group < 0 {
                let v = attr_get(es, option, A_VALUE_ATTR);
                if v == A_EMPTY { return 2; }
                if v < 0 { let t = option_text(es, option); if es.strs[t].len == 0 { return 2; } }
            }
        } else if control_empty(es, n) { return 2; }
    }
    if sel_range(es, n) == 2 { return 2; }
    return 1;
}
fn sel_validity(es: Es&, n: i64) -> i64 {
    let nm = es.nodes[n].name;
    if nm != A_FORM && nm != A_FIELDSET { return sel_control_validity(es, n); }
    var root = n;
    if nm == A_FORM && attr_has(es, n, A_ID) { root = node_root(es, n); }
    var c = node_next(es, root, root);
    while c >= 0 {
        if es.nodes[c].kind == NK_ELEMENT && sel_control_validity(es, c) == 2 &&
            (nm != A_FORM || sel_form_owner(es, c) == n) { return 2; }
        c = node_next(es, c, root);
    }
    return 1;
}
fn sel_pseudo(es: Es&, n: i64, id: i64, scope: i64) -> bool {
    let nm = es.nodes[n].name;
    match id {
        PS_ROOT => { let p = es.nodes[n].parent; return if p < 0 { es.nodes[n].ns == NS_CUE } else { es.nodes[p].kind == NK_DOCUMENT }; },
        PS_EMPTY => {
            var c = es.nodes[n].first;
            while c >= 0 {
                if es.nodes[c].kind == NK_ELEMENT || (is_text(es.nodes[c].kind) && es.strs[es.nodes[c].data].len > 0) { return false; }
                c = es.nodes[c].next;
            }
            return true;
        },
        PS_CHECKED => {
            if nm == A_OPTION {
                let up, _group = option_owner(es, n);
                if (es.nodes[n].state & NS_SELECTED) != 0 {
                    // Several can be marked. The last one counts, unless a select takes more.
                    return up < 0 || attr_has(es, up, A_MULTIPLE) || select_shown(es, up) == n;
                }
                if (es.nodes[n].state & NS_SEL_DIRTY) != 0 { return false; }
                // the one a menu shows though nobody chose it
                if up < 0 || list_rows(es, up) > 0 { return false; }
                var at = n;
                while at != up {
                    var before = es.nodes[at].prev as i64;
                    while before >= 0 {
                        var c = before;
                        while c >= 0 {
                            if is_option_of(es, c, up) && !node_disabled(es, c) { return false; }
                            c = node_next(es, c, before);
                        }
                        before = es.nodes[before].prev;
                    }
                    at = es.nodes[at].parent;
                }
                return select_shown(es, up) == n;
            }
            return nm == A_INPUT_TAG && (es.nodes[n].state & NS_CHECKED) != 0;
        },
        PS_DISABLED => { return nd_mark(es, n) == MARK_DISABLED || shows_disabled(es, n); },
        PS_ENABLED => { return es.nodes[n].ns == NS_BUTTON && nd_mark(es, n) != MARK_DISABLED || is_disableable(es, n) && !shows_disabled(es, n); },
        PS_MARK_CURRENT => { return nd_mark(es, n) == MARK_CURRENT; },
        PS_MARK_BEFORE => { return nd_mark(es, n) == MARK_BEFORE; },
        PS_MARK_AFTER => { return nd_mark(es, n) == MARK_AFTER; },
        PS_ACTIVE => { return is_part(es, n) && part_pointed(es, n, es.press_part) || pointed(es, n, POINT_PRESS) || n == es.pressed_also || (es.forced_pseudo.count > 0 && (dict_or(es.forced_pseudo, n, 0) & 1) != 0); },
        PS_FOCUS => { return has_focus_itself(es, n) || host_has_focus(es, n) || (es.forced_pseudo.count > 0 && (dict_or(es.forced_pseudo, n, 0) & 2) != 0); },
        PS_FOCUS_VISIBLE => { return (has_focus_itself(es, n) && es.focus_seen) || (es.forced_pseudo.count > 0 && (dict_or(es.forced_pseudo, n, 0) & 32) != 0); },
        PS_FOCUS_WITHIN => { return is_part(es, n) && part_pointed(es, n, es.focus_part) || holds_focus(es, n) || es.nodes[n].ns == NS_LABEL && label_focused(es, es.nodes[n].parent) || (es.forced_pseudo.count > 0 && (dict_or(es.forced_pseudo, n, 0) & 16) != 0); },
        PS_HOVER => { return is_part(es, n) && part_pointed(es, n, es.hover_part) || pointed(es, n, POINT_HOVER) || n == es.hover_also || (es.forced_pseudo.count > 0 && (dict_or(es.forced_pseudo, n, 0) & 4) != 0); },
        PS_VISITED => { return es.forced_pseudo.count > 0 && (dict_or(es.forced_pseudo, n, 0) & 8) != 0; },
        PS_LINK => { return (nm == A_A || str_eq_ascii(es, nm, "area")) && (attr_has(es, n, A_HREF) || es.nodes[n].ns == 1 && attr_get(es, n, atom(es, "xlink:href")) >= 0); },
        PS_REQUIRED => { return can_require(es, n) && attr_has(es, n, A_REQUIRED); },
        PS_OPTIONAL => { return (nm == A_INPUT_TAG || nm == A_SELECT || nm == A_TEXTAREA) && !(can_require(es, n) && attr_has(es, n, A_REQUIRED)); },
        PS_READ_WRITE => { return sel_writable(es, n); },
        PS_READ_ONLY => { return !sel_writable(es, n); },
        PS_PLACEHOLDER => { return is_text_control(es, n) && attr_has(es, n, A_PLACEHOLDER) && control_empty(es, n); },
        PS_SCOPE => { if scope >= 0 && es.nodes[scope].kind == NK_ELEMENT { return n == scope; } let p = es.nodes[n].parent; return p >= 0 && es.nodes[p].kind == NK_DOCUMENT; },
        PS_INDETERMINATE => { return (es.nodes[n].state & NS_INDETERMINATE) != 0 || (es.nodes[n].ns == 0 && str_eq_ascii(es, nm, "progress") && !attr_has(es, n, A_VALUE_ATTR)); },
        PS_ALWAYS => { return true; },
        PS_TOOL => { return (es.nodes[n].state & 128) != 0; },
        PS_TARGET => {
            if es.forced_pseudo.count > 0 && (dict_or(es.forced_pseudo, n, 0) & 64) != 0 { return true; }
            if es.svg_target >= 0 { return n == es.svg_target; }
            let from = nd_from(es, n);
            if from >= 0 {
                // In another file it is what the address of the <use> names.
                let up = es.nodes[n].parent;
                return es.use_files.contains(node_root(es, from)) && up >= 0 && es.nodes[up].kind == NK_FRAGMENT;
            }
            let t = dict_or(es.targets, node_realm(es, n), -1);
            if t == -1 { return false; }
            // A document without a window has no target.
            let top = node_outer_root(es, n);
            if es.nodes[top].kind == NK_DOCUMENT && !es.doc_realm.contains(top) { return false; }
            if t < 0 { return t == -2 - n; }
            let v = attr_get_ns0(es, n, A_ID);
            return v >= 0 && str_eq(es, v, t);
        },
        PS_DEFINED => { return es.nodes[n].ns != 0 || has_dash(es, nm) == ((es.nodes[n].state & NS_CUSTOM) != 0) || is_reserved_dash(es, nm); },
        PS_POPOVER => { return (es.nodes[n].state & 768) == 256; },
        PS_MODAL => { return (es.nodes[n].state & 512) != 0; },
        // Shown as a popover and modal at once, which nothing else can be.
        PS_FULLSCREEN => { return (es.nodes[n].state & 768) == 768; },
        // A dialog that was modal, until its overlay has gone.
        PS_TOP => {
            if (es.nodes[n].state & 512) != 0 { return true; }
            if attr_has(es, n, atom(es, "popover")) { return false; }
            for t in es.tops { if t == n { return true; } }
            return false;
        },
        // The attributes say on which side of the time a node of a cue is.
        PS_PAST => { return es.nodes[n].ns == NS_CUE && attr_has(es, n, atom(es, "past")); },
        PS_FUTURE => { return es.nodes[n].ns == NS_CUE && attr_has(es, n, atom(es, "future")); },
        PS_PIP => { return es.nodes[n].name == A_VIDEO && (es.nodes[n].state & 1024) != 0; },
        PS_PLAYING => { return is_player(es, n) && (es.nodes[n].state & 2048) != 0; },
        PS_PAUSED => { return is_player(es, n) && (es.nodes[n].state & 2048) == 0; },
        PS_SEEKING => { return is_player(es, n) && (es.nodes[n].state & 4096) != 0; },
        PS_MUTED => {
            if !is_player(es, n) { return false; }
            if (es.nodes[n].state & 2) != 0 { return (es.nodes[n].state & 1) != 0; }
            return attr_has(es, n, atom(es, "muted"));
        },
        PS_BUFFERING => { return is_player(es, n) && (es.nodes[n].state & 4) != 0; },
        PS_DEFAULT => { return sel_default(es, n); },
        PS_IN_RANGE => { return sel_range(es, n) == 1; },
        PS_OUT_RANGE => { return sel_range(es, n) == 2; },
        PS_OPEN => {
            if es.nodes[n].ns != 0 { return false; }
            let nm = es.nodes[n].name;
            if nm == A_SELECT { return (es.nodes[n].state & (SELECT_OPEN as u16)) != 0; }
            return attr_has(es, n, A_OPEN);
        },
        PS_BASE => { return base_control(es, n); },
        PS_HTML => { return tag_folds(es, n); },
        PS_LIST => { return is_el(es, n, A_SELECT) && is_list(es, n); },
        PS_THE_BUTTON => { let p = es.nodes[n].parent; return p >= 0 && is_el(es, p, A_SELECT) && select_button(es, p) == n; },
        PS_VALID, PS_INVALID, PS_USER_VALID, PS_USER_INVALID => {
            let user = id == PS_USER_VALID || id == PS_USER_INVALID;
            if user && ((es.nodes[n].state & NS_USER_VALIDITY) == 0 || is_submit(es, n)) { return false; }
            let state = sel_validity(es, n);
            if id == PS_INVALID || id == PS_USER_INVALID { return state == 2; }
            return state == 1;
        },
        _ => { return false; },
    }
}
fn sel_writable(es: Es&, n: i64) -> bool {
    if is_text_control(es, n) { return !attr_has(es, n, A_READONLY) && !node_disabled(es, n); }
    let name = atom(es, "contenteditable");
    var c = n;
    while c >= 0 && es.nodes[c].kind == NK_ELEMENT {
        let v = attr_get(es, c, name);
        if v >= 0 { return !str_eq_ascii(es, v, "false"); }
        c = es.nodes[c].parent;
    }
    return false;
}
fn sel_editing_host(es: Es&, n: i64) -> bool {
    if n < 0 || es.nodes[n].kind != NK_ELEMENT { return false; }
    let v = attr_get(es, n, atom(es, "contenteditable"));
    if v < 0 || str_eq_ascii(es, v, "false") { return false; }
    let p = es.nodes[n].parent;
    return p < 0 || es.nodes[p].kind != NK_ELEMENT || !sel_writable(es, p);
}
// The form's first submit button, or what starts out chosen.
fn sel_default(es: Es&, n: i64) -> bool {
    if is_el(es, n, A_OPTION) { return attr_has(es, n, A_SELECTED); }
    if is_el(es, n, A_INPUT_TAG) && (input_type_is(es, n, "checkbox") || input_type_is(es, n, "radio")) { return attr_has(es, n, A_CHECKED); }
    if !is_submit(es, n) { return false; }
    let f = sel_form_owner(es, n);
    if f < 0 { return false; }
    // A named form can own submitters elsewhere in its tree, including
    // controls inside a different form whose form attribute overrides it.
    let id = attr_get_ns0(es, f, A_ID);
    let root = if id >= 0 && es.strs[id].len > 0 && node_connected(es, f) { node_root(es, f) } else { f };
    var c = node_next(es, root, root);
    while c >= 0 {
        if is_submit(es, c) && sel_form_owner(es, c) == f { return c == n; }
        c = node_next(es, c, root);
    }
    return false;
}
fn is_submit(es: Es&, n: i64) -> bool {
    if is_el(es, n, A_BUTTON) {
        if input_type_is(es, n, "submit") { return true; }
        if input_type_is(es, n, "button") || input_type_is(es, n, "reset") { return false; }
        // Missing and invalid type values are Auto. Match the reflected
        // HTMLButtonElement.type and form activation for this state.
        let parent = es.nodes[n].parent;
        if parent >= 0 && is_el(es, parent, A_SELECT) { return false; }
        let command = atom(es, "command");
        let command_for = atom(es, "commandfor");
        return !attr_has(es, n, command) && !attr_has(es, n, command_for);
    }
    return is_el(es, n, A_INPUT_TAG) && (input_type_is(es, n, "submit") || input_type_is(es, n, "image"));
}
fn str_number(es: Es&, id: i64) -> f64, bool {
    if id < 0 { return 0.0, false; }
    let v = units_to_num(str_units(es, id));
    return v, v == v && es.strs[id].len > 0;
}
// 0 no range, 1 in it, 2 outside.
fn sel_range(es: Es&, n: i64) -> i64 {
    if !is_el(es, n, A_INPUT_TAG) || !(input_type_is(es, n, "number") || input_type_is(es, n, "range")) || node_disabled(es, n) || attr_has(es, n, A_READONLY) { return 0; }
    let lo, has_lo = str_number(es, attr_get(es, n, atom(es, "min")));
    let hi, has_hi = str_number(es, attr_get(es, n, atom(es, "max")));
    if !has_lo && !has_hi { return 0; }
    let v, has = str_number(es, control_value(es, n));
    if has && ((has_lo && v < lo) || (has_hi && v > hi)) { return 2; }
    return 1;
}
// Names with a dash that no custom element can have.
fn is_reserved_dash(es: const Es&, id: i64) -> bool {
    for t in ["annotation-xml", "color-profile", "font-face", "font-face-src", "font-face-uri", "font-face-format", "font-face-name", "missing-glyph"] {
        if str_eq_ascii(es, id, t) { return true; }
    }
    return false;
}
fn has_dash(es: const Es&, id: i64) -> bool { for c in str_units(es, id) { if c == '-' { return true; } } return false; }
// Extract a single pragma/header Content-Language tag (HTML §4.2.5.3).
fn parse_lang_tag(es: Es&, id: i64, allow_comma: bool) -> i64 {
    let s = es.strs[id];
    var i = 0;
    while i < s.len && is_css_space(es.units[s.start + i]) { i += 1; }
    var j = i;
    while j < s.len && !is_css_space(es.units[s.start + j]) && es.units[s.start + j] != ',' { j += 1; }
    if j == i { return -1; }
    if !allow_comma {
        var k = j;
        while k < s.len && is_css_space(es.units[s.start + k]) { k += 1; }
        if k < s.len { return -1; }
    }
    var b: u16[>..] = [];
    for k in i..j { b.push(es.units[s.start + k]); }
    return atom_units(es, b[..]);
}
var lang_cache_ver: i64 = -1;
var lang_cache_gen: i64 = -1;   // a collection can free its text
var lang_cache_node: i64 = -1;
var lang_cache_val: i64 = -1;
// The <meta> that names a document's language, or -1.
var lang_meta_ver: i64 = -1;
var lang_meta_doc: i64 = -1;
var lang_meta: i64 = -1;
fn meta_lang(es: Es&, n: i64) -> i64 {
    if !is_el(es, n, A_META) { return -1; }
    let he = attr_get(es, n, atom(es, "http-equiv"));
    if he < 0 || !str_is_fold(es, he, "content-language") { return -1; }
    let ct = attr_get(es, n, atom(es, "content"));
    return if ct >= 0 { parse_lang_tag(es, ct, false) } else { -1 };
}
// The inherited content language used for :lang() and hyphenation.
fn element_lang(es: Es&, n: i64) -> i64 {
    let a_lang = atom(es, "lang");
    if es.dom_ver == lang_cache_ver && es.sh_cache_gen == lang_cache_gen && n == lang_cache_node { return lang_cache_val; }
    var v: i64 = -1;
    var c = n;
    var doc: i64 = -1;
    while c >= 0 && v < 0 {
        if es.nodes[c].kind == NK_DOCUMENT { doc = c; break; }
        if es.nodes[c].kind == NK_ELEMENT {
            var a = es.nodes[c].attr;
            while a >= 0 {
                if es.attrs[a].ns == 5 {
                    let s = es.strs[es.attrs[a].name];
                    var lo = 0;
                    for j in s.len { if es.units[s.start + j] == ':' { lo = j + 1; break; } }
                    if s.len - lo == 4 && es.units[s.start + lo] == 'l' && es.units[s.start + lo + 1] == 'a' && es.units[s.start + lo + 2] == 'n' && es.units[s.start + lo + 3] == 'g' {
                        v = es.attrs[a].val;
                        break;
                    }
                }
                a = es.attrs[a].next;
            }
            if v < 0 && (es.nodes[c].ns == 0 || es.nodes[c].ns == 1) {
                a = es.nodes[c].attr;
                while a >= 0 {
                    if es.attrs[a].ns == 0 && es.attrs[a].name == a_lang { v = es.attrs[a].val; break; }
                    a = es.attrs[a].next;
                }
            }
        }
        if es.nodes[c].parent < 0 { c = nd_host(es, c); } else { c = es.nodes[c].parent; }
    }
    if v < 0 && doc >= 0 {
        if es.dom_ver != lang_meta_ver || doc != lang_meta_doc {
            var m = node_next(es, doc, doc);
            while m >= 0 && meta_lang(es, m) < 0 { m = node_next(es, m, doc); }
            lang_meta_ver = es.dom_ver;
            lang_meta_doc = doc;
            lang_meta = m;
        }
        if lang_meta >= 0 { v = meta_lang(es, lang_meta); }
        if v < 0 && doc == es.doc && es.doc_lang >= 0 { v = es.doc_lang; }
    }
    lang_cache_ver = es.dom_ver;
    lang_cache_gen = es.sh_cache_gen;
    lang_cache_node = n;
    lang_cache_val = v;
    return v;
}
fn sel_lang(es: Es&, n: i64, l: i64) -> bool {
    let v = element_lang(es, n);
    if v < 0 { return false; }
    for i in es.sel[l] { if lang_matches(es, v, es.sel[l + 1 + i]) { return true; } }
    return false;
}
// RFC 4647's extended filtering.
fn lang_matches(es: const Es&, tag: i64, range: i64) -> bool {
    let t = str_units(es, tag);
    let r = str_units(es, range);
    if r.len == 0 || t.len == 0 { return r.len == 0 && t.len == 0; }
    // No part of a language tag is longer than eight characters.
    var part = 0;
    for u in t { part = if u == '-' { 0 } else { part + 1 }; if part > 8 { return false; } }
    var ti = 0;
    var ri = 0;
    var first = true;
    while ri <= r.len {
        var re = ri;
        while re < r.len && r[re] != '-' { re += 1; }
        if re - ri == 1 && r[ri] == '*' {
            if first { while ti < t.len && t[ti] != '-' { ti += 1; } ti += 1; }
        } else {
            loop {
                if ti > t.len { return false; }
                var te = ti;
                while te < t.len && t[te] != '-' { te += 1; }
                var same = te - ti == re - ri;
                if same { for j in re - ri { if fold_unit(t[ti + j], true) != fold_unit(r[ri + j], true) { same = false; break; } } }
                let one = te - ti == 1;
                ti = te + 1;
                if same { break; }
                if first || one || te >= t.len { return false; }
            }
        }
        first = false;
        ri = re + 1;
    }
    return true;
}
// Is the element right to left?
recursive fn node_rtl(es: Es&, n: i64) -> bool {
    if n < 0 { return false; }
    if es.nodes[n].kind != NK_ELEMENT { let h = nd_host(es, n); if h >= 0 { return node_rtl(es, h); } return false; }
    let d = attr_get(es, n, atom(es, "dir"));
    if d >= 0 && es.nodes[n].ns == 0 {
        if str_is_fold(es, d, "rtl") { return true; }
        if str_is_fold(es, d, "ltr") { return false; }
        if str_is_fold(es, d, "auto") { return auto_rtl(es, n); }
    }
    if es.nodes[n].ns == 0 && es.nodes[n].name == atom(es, "bdi") { return auto_rtl(es, n); }
    if is_el(es, n, A_INPUT_TAG) && input_type_is(es, n, "tel") { return false; }
    return node_rtl(es, es.nodes[n].parent);
}
fn str_is_fold(es: const Es&, id: i64, w: const u8[:]) -> bool {
    let u = str_units(es, id);
    if u.len != w.len { return false; }
    for j in w.len { if fold_unit(u[j], true) != (w[j] as i64) { return false; } }
    return true;
}
fn has_dir(es: Es&, n: i64) -> bool {
    let d = attr_get(es, n, atom(es, "dir"));
    return d >= 0 && es.nodes[n].ns == 0 && (str_is_fold(es, d, "rtl") || str_is_fold(es, d, "ltr") || str_is_fold(es, d, "auto"));
}
// What has a direction of its own, or no text that counts for one's.
fn dir_apart(es: Es&, n: i64) -> bool {
    if es.nodes[n].ns != 0 { return false; }
    let nm = es.nodes[n].name;
    return nm == A_SCRIPT || nm == A_STYLE || nm == A_TEXTAREA || nm == atom(es, "bdi") || has_dir(es, n);
}
// First strong character among the assigned nodes of a <slot>, plus whether any were assigned.
recursive fn slot_text_dir(es: Es&, n: i64) -> i64, bool {
    let root = node_root(es, n);
    let host = nd_host(es, root);
    if host < 0 { return -1, false; }
    var any = false;
    if nd_slot_manual(es, root) {
        let s0 = nd_slot_start(es, n);
        let sn = nd_slot_len(es, n);
        for i in sn {
            let c = es.slot_pool[s0 + i];
            if c < 0 || c >= es.nodes.len || es.nodes[c].parent != host || nd_slot_node(es, c) != n { continue; }
            any = true;
            var d: i64 = -1;
            if is_text(es.nodes[c].kind) { let v = es.strs[es.nodes[c].data]; d = units_dir(es, v.start, v.start + v.len); }
            else if es.nodes[c].kind == NK_ELEMENT && !dir_apart(es, c) { d = text_dir(es, c); }
            if d >= 0 { return d, true; }
        }
        return -1, any;
    }
    let mine = attr_get(es, n, A_NAME_ATTR);
    let named = mine >= 0 && es.strs[mine].len > 0;
    var c = es.nodes[host].first;
    while c >= 0 {
        var d: i64 = -1;
        if is_text(es.nodes[c].kind) { if !named { any = true; let v = es.strs[es.nodes[c].data]; d = units_dir(es, v.start, v.start + v.len); } }
        else if es.nodes[c].kind == NK_ELEMENT && slot_of(es, c) == n { any = true; if !dir_apart(es, c) { d = text_dir(es, c); } }
        if d >= 0 { return d, true; }
        c = es.nodes[c].next;
    }
    return -1, any;
}
// By what is in n: does it read from right to left?
recursive fn auto_rtl(es: Es&, n: i64) -> bool {
    es.sx_auto_dir = true;
    if is_el(es, n, A_TEXTAREA) || is_el(es, n, A_INPUT_TAG) {
        if is_el(es, n, A_INPUT_TAG) && ((!is_text_control(es, n) && !input_type_is(es, n, "hidden") && !input_type_is(es, n, "submit") && !input_type_is(es, n, "reset") && !input_type_is(es, n, "button")) ||
            input_type_is(es, n, "number") || input_type_is(es, n, "date") || input_type_is(es, n, "month") || input_type_is(es, n, "week") || input_type_is(es, n, "time") || input_type_is(es, n, "datetime-local")) { return false; }
        let value = control_value(es, n);
        let v = es.strs[value];
        return units_dir(es, v.start, v.start + v.len) == 1;
    }
    if is_el(es, n, A_SLOT) {
        let d, any = slot_text_dir(es, n);
        if d >= 0 { return d == 1; }
        if any { return false; }
    }
    return text_dir(es, n) == 1;
}
// The direction of the first strong character below n, or -1.
recursive fn text_dir(es: Es&, n: i64) -> i64 {
    var c = node_next(es, n, n);
    while c >= 0 {
        if es.nodes[c].kind == NK_ELEMENT {
            if dir_apart(es, c) { c = node_skip(es, c, n); continue; }
            if is_el(es, c, A_SLOT) { let h = nd_host(es, node_root(es, c)); if h >= 0 { return css_yes(node_rtl(es, h)); } }
        }
        if is_text(es.nodes[c].kind) { let v = es.strs[es.nodes[c].data]; let d = units_dir(es, v.start, v.start + v.len); if d >= 0 { return d; } }
        c = node_next(es, c, n);
    }
    return -1;
}
// Does a type selector match element n in any letter case?
fn tag_folds(es: const Es&, n: i64) -> bool {
    return es.nodes[n].ns == 0 && (!es.has_xml_docs || (es.nodes[node_outer_root(es, n)].state & (NS_XML_DOC as u16)) == 0);
}
recursive fn sel_simple(es: Es&, n: i64, at: i64, scope: i64) -> bool {
    let a = es.sel[at + 1];
    match es.sel[at] {
        SK_TAG => { return es.nodes[n].name == (if tag_folds(es, n) { a } else { es.sel[at + 2] }); },
        SK_ID => { let v = attr_get_ns0(es, n, A_ID); return v >= 0 && (v == a || str_eq(es, v, a) || (es.doc_quirks && es.strs[v].len == es.strs[a].len && units_at(es, v, 0, a, true))); },
        SK_CLASS => {
            if es.doc_quirks {
                let animated = svg_motion_class(es, n);
                let v = if animated >= 0 { animated } else { attr_get(es, n, A_CLASS) };
                return v >= 0 && (v == a || has_word(es, v, a, true));
            }
            let c0, cn = node_classes(es, n);
            for k in cn { if es.cls_pool[c0 + k] == a { return true; } }
            return false;
        },
        // The nodes of a cue have no namespace, which is number 3.
        SK_NS => { return es.nodes[n].ns == a || a == 3 && es.nodes[n].ns == NS_CUE; },
        SK_LANG => { return sel_lang(es, n, a); },
        SK_DIR => { if es.sh_track_impure { es.sh_impure_hit = true; } let rtl = node_rtl(es, n); if rtl { return str_eq_ascii(es, a, "rtl"); } return str_eq_ascii(es, a, "ltr"); },
        SK_ATTR => { return sel_attr(es, n, a, es.sel[at + 2], es.sel[at + 3], es.sel[at + 4]); },
        SK_UNIV => { return true; },
        SK_VT => {
            if a >= VT_ACTIVE && es.sh_track_impure { es.sh_impure_hit = true; }
            if a == VT_CUE { return es.vt_now >= 0 && es.nodes[es.vt_now].name == es.sel[at + 2]; }
            if a == VT_CUE_IN { return sel_cue(es, es.sel[at + 2], es.sel[at + 3]); }
            return sel_transition(es, n, a, es.sel[at + 2]);
        },
        SK_PSEUDO => {
            if es.sh_track_impure && (a == PS_EMPTY || a == PS_CHECKED || a == PS_PLACEHOLDER ||
                a == PS_SCOPE || a == PS_TARGET || a == PS_DEFAULT ||
                a == PS_READ_WRITE || a == PS_READ_ONLY ||
                a == PS_VALID || a == PS_INVALID || a == PS_USER_VALID || a == PS_USER_INVALID ||
                (es.focus >= 0 && (a == PS_FOCUS || a == PS_FOCUS_VISIBLE ||
                    (a == PS_FOCUS_WITHIN && holds_focus(es, n))))) {
                es.sh_impure_hit = true;
            }
            return sel_pseudo(es, n, a, scope);
        },
        SK_STATE => { if es.sh_track_impure { es.sh_impure_hit = true; } let x = es.nodes[n].ext; return x >= 0 && es.node_ext[x].states >= 0 && has_word(es, es.node_ext[x].states, a, false); },
        SK_WAY => { return es.part_owner >= 0 && way_fits(es, a, es.part_side, es.part_owner); },
        SK_PICKER => { if es.sh_track_impure { es.sh_impure_hit = true; }
            if es.part_owner >= 0 { return es.part_ask || es.part_now >= 0 && sel_pseudo(es, es.part_now, a, scope); }
            let p = nd_picker(es, n);
            if p < 0 || (es.nodes[p].ns == NS_DETAILS) != (es.nodes[n].name == A_DETAILS) { return false; }
            return sel_pseudo(es, if es.sel[at + 2] == 1 { nd_picker(es, p) } else { p }, a, scope);
        },
        SK_NOT => { return !sel_list_match(es, n, a, scope); },
        SK_IS => { return sel_list_match(es, n, a, scope); },
        SK_NTH => {
            if es.sh_track_impure {
                if n == sel_nth2_target && a == 2 && (es.sel[at + 2] == 0 || es.sel[at + 2] == 1) && es.sel[at + 3] == 0 && es.sel[at + 4] < 0 {
                    sel_nth2_hit = true;
                } else {
                    es.sh_impure_hit = true;
                }
            }
            return sel_nth(es, n, a, es.sel[at + 2], es.sel[at + 3], es.sel[at + 4], scope);
        },
        SK_HAS => { if es.sh_track_impure { es.sh_impure_hit = true; } let was = es.sel_anchor; es.sel_anchor = n; let hit = has_kept(es, n, a, scope); es.sel_anchor = was; return hit; },
        // Only host_fit() sees an element as a host.
        SK_HOST => { return false; },
        _ => { return false; },
    }
}
// While styles are worked out nothing changes, and many elements ask the same.
recursive fn has_kept(es: Es&, n: i64, l: i64, scope: i64) -> bool {
    if !es.has_pass { return sel_has(es, n, l, scope); }
    let key = (n << 32) | l;
    let told = dict_or(es.has_told, key, 0);
    if told >> 34 == es.has_pass_no && has_told_scope(told) == scope { return told & 1 != 0; }
    let hit = sel_has(es, n, l, scope);
    let mixed = told != 0 && (told & 2 != 0 || has_told_scope(told) != scope);
    let now = (es.has_pass_no << 34) | ((scope + 1) << 2) | (if mixed { 2 } else { 0 }) | (if hit { 1 } else { 0 });
    if told != 0 { es.has_told.update(key, now) { it = now; }; return hit; }
    es.has_told.insert(key, now);
    es.has_keys.push(key);
    if !es.has_list_seen.contains(l) { es.has_list_seen.insert(l, true); es.has_lists.push(l); }
    return hit;
}
// An answer in has_told: the pass it is from, the scope plus one, whether it
// was asked in more scopes than that one, and what it was.
fn has_told_scope(told: i64) -> i64 { return ((told >> 2) & 0xffffffff) - 1; }
// Would a :has() now say something else of element n than it last did? One that
// wasn't asked of n had no part in how anything looks.
// Returns the list of that :has(), or -1.
fn has_changed(es: Es&, n: i64) -> i64 {
    for i in es.has_lists.len { if has_said_other(es, (n << 32) | es.has_lists[i]) { return es.has_lists[i]; } }
    return -1;
}
fn has_said_other(es: Es&, key: i64) -> bool {
    let told = dict_or(es.has_told, key, 0);
    if told == 0 { return false; }
    if told & 2 != 0 { return true; }
    let n = key >> 32;
    let was = es.sel_anchor;
    es.sel_anchor = n;
    let hit = has_kept(es, n, key & 0xffffffff, has_told_scope(told));
    es.sel_anchor = was;
    return hit != (told & 1 != 0);
}
recursive fn sel_has(es: Es&, n: i64, l: i64, scope: i64) -> bool {
    for i in es.sel[l] {
        let c = es.sel[l + 1 + i];
        // Candidates: descendants, or following siblings and their descendants.
        let ncomp = es.sel[c + 2];
        let lead = es.sel[c + 3 + (ncomp - 1) * 3];
        var d: i64 = -1;
        var root = n;
        if lead == '+' || lead == '~' { root = es.nodes[n].parent; d = es.nodes[n].next; if root < 0 { continue; } }
        else { d = es.nodes[n].first; }
        if lead == '+' {
            // Only the next element can fit, or something in it, unless
            // the rest of the selector goes on to its siblings.
            d = next_el(es, d);
            if d < 0 { continue; }
            let then = if ncomp > 1 { es.sel[c + 3 + (ncomp - 2) * 3] as i64 } else { 0 };
            if then == 0 { if sel_complex(es, d, c, 0, scope) { return true; } continue; }
            if then == ' ' || then == '>' { root = d; d = es.nodes[d].first; }
        }
        while d >= 0 {
            if es.nodes[d].kind == NK_ELEMENT && sel_complex(es, d, c, 0, scope) { return true; }
            d = node_next(es, d, root);
        }
    }
    return false;
}
// The slot element n is shown in, or -1.
fn slot_of(es: Es&, n: i64) -> i64 {
    let p = es.nodes[n].parent;
    if p < 0 || es.nodes[p].kind != NK_ELEMENT || nd_shadow(es, p) < 0 { return -1; }
    let root = nd_shadow(es, p);
    if nd_slot_manual(es, root) {
        let s = nd_slot_node(es, n);
        if s >= 0 && s < es.nodes.len && is_el(es, s, A_SLOT) && node_root(es, s) == root { return s; }
        return -1;
    }
    let s = attr_get(es, n, A_SLOT);
    var c = node_next(es, root, root);
    while c >= 0 {
        if is_el(es, c, A_SLOT) {
            let t = attr_get(es, c, A_NAME_ATTR);
            let a = s >= 0 && es.strs[s].len > 0;
            let b = t >= 0 && es.strs[t].len > 0;
            if a == b && (!a || str_eq(es, s, t)) { return c; }
        }
        c = node_next(es, c, root);
    }
    return -1;
}
fn sel_relates(es: const Es&, n: i64, anchor: i64, comb: i64) -> bool {
    if comb == ' ' { return n != anchor && node_contains(es, anchor, n); }
    if comb == '>' { return es.nodes[n].parent == anchor; }
    if comb == '+' { return prev_el(es, es.nodes[n].prev) == anchor; }
    var p = es.nodes[n].prev;
    while p >= 0 { if p == anchor { return true; } p = es.nodes[p].prev; }
    return false;
}
// Does compound i of complex selector c test :host?
fn sel_hosts(es: const Es&, c: i64, i: i64) -> bool {
    let simples = es.sel[c + 4 + i * 3];
    for k in es.sel[c + 5 + i * 3] { if es.sel[simples + k * 5] == SK_HOST { return true; } }
    return false;
}
// The same for one of its lists: may the compound match a host?
recursive fn sel_host_able(es: const Es&, c: i64, i: i64) -> bool {
    if i + 1 != es.sel[c + 2] { return false; }
    let simples = es.sel[c + 4 + i * 3];
    for k in es.sel[c + 5 + i * 3] {
        let sk = es.sel[simples + k * 5];
        if sk == SK_HOST { return true; }
        if sk == SK_IS || sk == SK_NOT {
            let l = es.sel[simples + k * 5 + 1];
            for j in es.sel[l] { if sel_host_able(es, es.sel[l + 1 + j], 0) { return true; } }
        }
    }
    return false;
}
// Host n as its own shadow tree sees it: it has no name, classes or
// attributes there, only :host. Does compound i of complex selector c match
// it (1), not match it (0) or say nothing about hosts (-1)?
recursive fn host_fit(es: Es&, n: i64, c: i64, i: i64, scope: i64) -> i64 {
    if i + 1 != es.sel[c + 2] || nd_shadow(es, n) < 0 { return -1; }
    if es.sh_track_impure { es.sh_impure_hit = true; }
    let simples = es.sel[c + 4 + i * 3];
    var said = false;
    var inner = false;
    var named = false;
    var fits = true;
    for k in es.sel[c + 5 + i * 3] {
        let at = simples + k * 5;
        let a = es.sel[at + 1];
        match es.sel[at] {
            SK_TAG, SK_ID, SK_CLASS, SK_ATTR, SK_UNIV => { return -1; },
            SK_NS => { named = true; },
            SK_HOST => {
                said = true;
                var hit = a < 0;
                var p = n;
                while !hit && p >= 0 {
                    if es.nodes[p].kind == NK_ELEMENT { hit = sel_list_match(es, p, a, scope); }
                    if es.sel[at + 2] == 0 { break; }
                    p = if es.nodes[p].parent >= 0 { es.nodes[p].parent as i64 } else { nd_host(es, p) };
                }
                if !hit { fits = false; }
            },
            SK_IS, SK_NOT => {
                inner = true;
                var best: i64 = -1;
                for j in es.sel[a] { best = max(best, host_fit(es, n, es.sel[a + 1 + j], 0, scope)); }
                if best < 0 { return -1; }
                said = true;
                if (best == 1) != (es.sel[at] == SK_IS) { fits = false; }
            },
            SK_HAS => {
                // With :host next to it, what it has is in its shadow tree.
                let was = es.sel_anchor;
                let from = if sel_hosts(es, c, i) { nd_shadow(es, n) } else { n };
                es.sel_anchor = from;
                if !has_kept(es, from, a, scope) { fits = false; }
                es.sel_anchor = was;
            },
            _ => { if !sel_simple(es, n, at, scope) { fits = false; } },
        }
    }
    if !said || (named && inner) { return -1; }
    return if fits { 1 } else { 0 };
}
// Does element n expose part name `want` to tree `target_root` (directly or via exportparts)?
// Returns the shadow host in `target_root`, or -1.
fn part_exposed_host(es: Es&, n: i64, target_root: i64, want: i64) -> i64 {
    let part_attr = attr_get(es, n, atom(es, "part"));
    if part_attr < 0 { return -1; }
    var host = nd_host(es, node_root(es, n));
    if host < 0 { return -1; }
    // The sheets of the tree the part is in reach it from :host.
    if node_root(es, host) == target_root || node_root(es, n) == target_root {
        if has_word(es, part_attr, want, false) { return host; }
        return -1;
    }
    var cur: i64[>..] = [];
    let ps = es.strs[part_attr];
    var i = ps.start;
    let pe = ps.start + ps.len;
    while i < pe {
        while i < pe && is_css_space(es.units[i] as i64) { i += 1; }
        let a = i;
        while i < pe && !is_css_space(es.units[i] as i64) { i += 1; }
        if i > a { cur.push(atom_units(es, es.units[a..i])); }
    }
    if cur.len == 0 { return -1; }
    let exp_atom = atom(es, "exportparts");
    var next_names: i64[>..] = [];
    var depth: i64 = 0;
    while host >= 0 && node_root(es, host) != target_root && depth < 16 {
        let ex = attr_get(es, host, exp_atom);
        if ex < 0 { return -1; }
        next_names.clear();
        let xs = es.strs[ex];
        var p = xs.start;
        let xe = xs.start + xs.len;
        while p < xe {
            var q = p;
            while q < xe && es.units[q] as i64 != ',' { q += 1; }
            var sp = SelP { pos: p, end: q };
            sp_ws(es, sp);
            let from_start = sp.pos;
            while sp.pos < sp.end && !is_css_space(es.units[sp.pos] as i64) && es.units[sp.pos] as i64 != ':' { sp.pos += 1; }
            if sp.pos > from_start {
                let from_a = atom_units(es, es.units[from_start..sp.pos]);
                var to_a = from_a;
                sp_ws(es, sp);
                if sp.pos < sp.end && es.units[sp.pos] as i64 == ':' {
                    sp.pos += 1;
                    sp_ws(es, sp);
                    let to_start = sp.pos;
                    while sp.pos < sp.end && !is_css_space(es.units[sp.pos] as i64) && es.units[sp.pos] as i64 != ':' { sp.pos += 1; }
                    if sp.pos > to_start { to_a = atom_units(es, es.units[to_start..sp.pos]); }
                    else { to_a = -1; }
                }
                if to_a >= 0 {
                    sp_ws(es, sp);
                    if sp.pos == sp.end {
                        for nm in cur { if nm == from_a { next_names.push(to_a); break; } }
                    }
                }
            }
            p = q + 1;
        }
        if next_names.len == 0 { return -1; }
        cur.clear();
        for nm in next_names { cur.push(nm); }
        host = nd_host(es, node_root(es, host));
        depth += 1;
    }
    if host < 0 || node_root(es, host) != target_root { return -1; }
    for nm in cur { if nm == want { return host; } }
    return -1;
}
// Does element n match complex selector c from compound i leftwards?
recursive fn sel_complex(es: Es&, n: i64, c: i64, i: i64, scope: i64) -> bool {
    let at = c + 3 + i * 3;
    let comb = es.sel[at];
    let simples = es.sel[at + 1];
    let nsim = es.sel[at + 2];
    var part_host: i64 = -1;
    var deferred_impure = false;
    if comb == 'p' {
        if es.sh_track_impure { es.sh_impure_hit = true; }
        let part_atom = atom(es, "part");
        for k in nsim {
            let sat = simples + k * 5;
            if es.sel[sat] == SK_ATTR && es.sel[sat + 1] == part_atom && es.sel[sat + 2] == '~' {
                let h = part_exposed_host(es, n, es.part_target_root, es.sel[sat + 3]);
                if h < 0 { return false; }
                part_host = h;
            } else if !sel_simple(es, n, sat, scope) { return false; }
        }
    } else if es.sh_track_impure && i + 1 < es.sel[c + 2] && (comb == '>' || comb == ' ') {
        for k in nsim {
            let sat = simples + k * 5;
            let sk = es.sel[sat];
            if sk == SK_TAG {
                if es.nodes[n].name != (if tag_folds(es, n) { es.sel[sat + 1] } else { es.sel[sat + 2] }) { return false; }
            } else if sk == SK_CLASS && !es.doc_quirks {
                let a = es.sel[sat + 1];
                let c0, cn = node_classes(es, n);
                var ok = false;
                for j in cn { if es.cls_pool[c0 + j] == a { ok = true; break; } }
                if !ok { return false; }
            } else if sk == SK_ID || sk == SK_ATTR || sk == SK_NS || sk == SK_UNIV || sk == SK_CLASS {
                if !sel_simple(es, n, sat, scope) { return false; }
            } else if sk == SK_IS && !es.sh_impure_hit {
                // Mostly a list of tags. Trying it first keeps a chain of
                // these from searching the ancestors of every ancestor.
                let prev_nth2 = sel_nth2_hit;
                sel_nth2_hit = false;
                let hit = sel_simple(es, n, sat, scope);
                let impure = es.sh_impure_hit || sel_nth2_hit;
                es.sh_impure_hit = false;
                sel_nth2_hit = prev_nth2;
                if !hit && !impure { return false; }
                if impure { deferred_impure = true; }
            } else {
                deferred_impure = true;
            }
        }
    } else {
        for k in nsim {
            let sat = simples + k * 5;
            let sk = es.sel[sat];
            if sk == SK_TAG {
                if es.nodes[n].name != (if tag_folds(es, n) { es.sel[sat + 1] } else { es.sel[sat + 2] }) { return false; }
            } else if sk == SK_CLASS && !es.doc_quirks {
                let a = es.sel[sat + 1];
                let c0, cn = node_classes(es, n);
                var ok = false;
                for j in cn { if es.cls_pool[c0 + j] == a { ok = true; break; } }
                if !ok { return false; }
            } else if !sel_simple(es, n, sat, scope) { return false; }
        }
    }
    if i + 1 >= es.sel[c + 2] {
        if comb == 0 { return true; }
        if es.sh_track_impure && (comb == '+' || comb == '~') { es.sh_impure_hit = true; }
        return sel_relates(es, n, es.sel_anchor, comb);
    }
    if comb == 'p' {
        let host = if part_host >= 0 { part_host } else { nd_host(es, node_root(es, n)) };
        es.part_matched_host = host as i32;
        return host >= 0 && (node_root(es, n) != es.part_target_root && sel_complex(es, host, c, i + 1, scope) || (ever_parsed_host && node_root(es, n) == es.part_target_root && sel_host_able(es, c, i + 1) && host_fit(es, host, c, i + 1, scope) == 1));
    }
    if comb == 's' {
        if es.sh_track_impure { es.sh_impure_hit = true; }
        var p = slot_of(es, n);
        while p >= 0 {
            if node_root(es, p) == es.slotted_root { return sel_complex(es, p, c, i + 1, scope); }
            p = slot_of(es, p);
        }
        return false;
    }
    if comb == '+' {
        if es.sh_track_impure { es.sh_impure_hit = true; }
        let p = prev_el(es, es.nodes[n].prev);
        return p >= 0 && sel_complex(es, p, c, i + 1, scope);
    }
    if comb == '~' {
        if es.sh_track_impure { es.sh_impure_hit = true; }
        var p = prev_el(es, es.nodes[n].prev);
        while p >= 0 {
            if sel_complex(es, p, c, i + 1, scope) { return true; }
            p = prev_el(es, es.nodes[p].prev);
        }
        return false;
    }
    var anc_ok = false;
    if ever_parsed_host && sel_host_able(es, c, i + 1) {
        if es.sh_track_impure { es.sh_impure_hit = true; }
        var top = n;
        while es.nodes[top].parent >= 0 && es.nodes[es.nodes[top].parent].kind == NK_ELEMENT && comb == ' ' { top = es.nodes[top].parent; }
        let r = es.nodes[top].parent;
        anc_ok = r >= 0 && es.nodes[r].kind == NK_FRAGMENT && nd_host(es, r) >= 0 && host_fit(es, nd_host(es, r), c, i + 1, scope) == 1;
    }
    if anc_ok || (ever_parsed_host && sel_hosts(es, c, i + 1)) {}
    else if comb == '>' {
        let p = es.nodes[n].parent;
        if p >= 0 && es.nodes[p].kind == NK_ELEMENT { anc_ok = sel_complex(es, p, c, i + 1, scope); }
        else if p >= 0 && es.nodes[p].kind == NK_FRAGMENT && scope >= 0 && nd_host(es, p) == scope {
            anc_ok = sel_complex(es, scope, c, i + 1, scope);
        }
    } else {
        var p = es.nodes[n].parent;
        while p >= 0 && es.nodes[p].kind == NK_ELEMENT {
            if sel_complex(es, p, c, i + 1, scope) { anc_ok = true; break; }
            p = es.nodes[p].parent;
        }
        if !anc_ok && p >= 0 && es.nodes[p].kind == NK_FRAGMENT && scope >= 0 && nd_host(es, p) == scope {
            anc_ok = sel_complex(es, scope, c, i + 1, scope);
        }
    }
    if !anc_ok { return false; }
    if deferred_impure {
        for k in nsim {
            let sat = simples + k * 5;
            let sk = es.sel[sat];
            if sk != SK_TAG && sk != SK_CLASS && sk != SK_ID && sk != SK_ATTR && sk != SK_NS && sk != SK_UNIV {
                if !sel_simple(es, n, sat, scope) { return false; }
            }
        }
    }
    return true;
}
recursive fn sel_list_match(es: Es&, n: i64, l: i64, scope: i64) -> bool {
    for i in es.sel[l] {
        let c = es.sel[l + 1 + i];
        if es.sel[c + 1] < 0 && es.sel[c + 3] != 's' && es.sel[c + 3] != 'p' && sel_complex(es, n, c, 0, scope) { return true; }
    }
    return false;
}
fn sel_complex_possible(es: const Es&, c: i64) -> bool {
    if es.sel[c + 1] >= 0 || es.sel[c + 3] == 's' || es.sel[c + 3] == 'p' { return false; }
    let simples = es.sel[c + 4];
    let nsimples = es.sel[c + 5];
    for j in nsimples {
        let at = simples + j * 5;
        let kind = es.sel[at];
        if kind == SK_TAG {
            let a = es.sel[at + 1];
            let b = es.sel[at + 2];
            let mask = ((1 as u64) << ((a & 63) as u64)) | (if b >= 0 { (1 as u64) << ((b & 63) as u64) } else { 0 as u64 });
            if (es.doc_tags_bloom & mask) == 0 { return false; }
        } else if kind == SK_ATTR {
            let lower = es.sel[at + 1];
            let raw = es.sel[at + 4] / 256;
            let mask = ((1 as u64) << ((lower & 63) as u64)) | (if raw >= 0 { (1 as u64) << ((raw & 63) as u64) } else { 0 as u64 });
            if (es.doc_attrs_bloom & mask) == 0 { return false; }
        }
    }
    return true;
}
fn sel_list_possible(es: const Es&, l: i64) -> bool {
    for i in es.sel[l] {
        if sel_complex_possible(es, es.sel[l + 1 + i]) { return true; }
    }
    return false;
}
// The id that a compound asks for, or -1.
fn sel_id(es: Es&, at: i64) -> i64 {
    for j in es.sel[at + 2] {
        let s = es.sel[at + 1] + j * 5;
        if es.sel[s] == SK_ID { return rule_name(es, es.sel[s + 1]); }
    }
    return -1;
}
// Append matches below root (in document order) to es.sel_out.
recursive fn sel_query(es: Es&, root: i64, l: i64, all: bool) {
    if !sel_list_possible(es, l) { return; }
    var top = root;
    // An id says where to look: `#a` is at most one element, and
    // `#a .b` is under one. Where letter case doesn't count that takes ids
    // that are all in lower case.
    if es.sel[l] == 1 && (!es.doc_quirks || !es.ids_upper) {
        let c = es.sel[l + 1];
        let id = sel_id(es, c + 3);
        if id >= 0 {
            let one = id_holder(es, id, root);
            if one >= 0 && sel_list_match(es, one, l, root) { es.sel_out.push(one); }
            if one >= -1 { return; }
        } else if es.nodes[root].kind == NK_DOCUMENT {
            var i: i64 = 0;
            while i + 1 < es.sel[c + 2] && (es.sel[c + 3 + i * 3] == ' ' || es.sel[c + 3 + i * 3] == '>') {
                i += 1;
                let above = sel_id(es, c + 3 + i * 3);
                if above < 0 { continue; }
                let one = id_holder(es, above, root);
                if one == -1 { return; }
                if one >= 0 { top = one; }
                break;
            }
        }
    }
    es.nth_keep = true;
    var n = node_next(es, top, top);
    while n >= 0 {
        if es.nodes[n].kind == NK_ELEMENT && sel_list_match(es, n, l, root) {
            es.sel_out.push(n);
            if !all { break; }
        }
        n = node_next(es, n, top);
    }
    nth_forget(es);
}
