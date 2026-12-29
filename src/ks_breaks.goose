// Where lines may break: Unicode's rules (UAX #14, revision 55), with what CSS
// line-break and word-break change about them. The numbers name the rules.
import es_core;
import ks_break_tables;
import ks_layout;

// What changes the rules.
const LBW_STRICT = 1; const LBW_NORMAL = 2; const LBW_LOOSE = 4;
const LBW_CJ = 8;       // Chinese or Japanese text
const LBW_ALL = 16; const LBW_KEEP = 32;
const LBW_ANYWHERE = 64;
const LBW_SPACES = 128;    // white-space: break-spaces
// Halves of flags that end there: an odd or even number, if it's known.
const LBW_ODD = 256; const LBW_EVEN = 512;
// Does a box's text have marks that Chinese breaks lines beside in its own way?
var marks_text: i64 = -1;
var marks_from: i64 = -1;
var marks_gen: i64 = -1;    // a collection can free the text
var marks_there = false;
fn own_marks(es: const Es&, b: i64) -> bool {
    let t = es.boxes[b].txt;
    if t < 0 { return true; }
    let s = es.strs[t];
    if t == marks_text && s.start == marks_from && es.sh_cache_gen == marks_gen { return marks_there; }
    marks_text = t;
    marks_gen = es.sh_cache_gen;
    marks_from = s.start;
    marks_there = false;
    for i in s.len {
        let c = es.units[s.start + i];
        if c >= 0x201C && (c <= 0x201D || c == 0x301C || c == 0x30A0) { marks_there = true; break; }
    }
    return marks_there;
}
fn break_ways(es: Es&, b: i64, st: i64) -> i64 {
    var ways: i64 = 0;
    let how = s_kw(es, st, X_LINE_BREAK);
    if how == W_STRICT { ways = LBW_STRICT; }
    else if how == W_LOOSE { ways = LBW_LOOSE; }
    else if how == W_NORMAL { ways = LBW_NORMAL; }
    if (ways == LBW_LOOSE || ways == LBW_NORMAL) && cjk_lang(es, b) { ways |= LBW_CJ; }
    // Chinese is normal by itself.
    else if ways == 0 && how == W_AUTO && own_marks(es, b) && box_chinese(es, b) >= 0 { ways = LBW_CJ; }
    let word = s_kw(es, st, X_WORD_BREAK);
    if word == W_BREAK_ALL { ways |= LBW_ALL; } else if word == W_KEEP_ALL { ways |= LBW_KEEP; }
    if how == W_ANYWHERE { ways |= LBW_ANYWHERE; }
    if s_kw(es, st, X_WHITE_SPACE) == W_BREAK_SPACES { ways |= LBW_SPACES; }
    return ways;
}
// 0 is a letter, as AL is.
fn break_class(c: i64) -> i64 {
    if c >= 0xAC00 && c <= 0xD7A3 { return if (c - 0xAC00) % 28 == 0 { LBC_H2 } else { LBC_H3 }; }
    if c <= 32 { return LBC_SP; }
    let at = range_at(LBC_FROM[..], LBC_TO[..], c);
    return if at >= 0 { LBC_CLASS[at] as i64 } else { 0 };
}
fn class_with(c: i64, ways: i64) -> i64 {
    let k = break_class(c);
    if k == LBC_CJ { return if ways & LBW_STRICT != 0 { LBC_NS } else { LBC_ID }; }
    if ways & (LBW_CJ | LBW_LOOSE) == 0 || c < 0x2000 { return k; }
    if ways & LBW_CJ != 0 {
        if c == 0x301C || c == 0x30A0 { return LBC_FREE; }
        if c == 0x201C { return LBC_OP; }
        if c == 0x201D { return LBC_CL; }
    }
    if ways & LBW_LOOSE != 0 {
        if in_list(c, LB_MARK[..]) || ways & LBW_CJ != 0 && in_list(c, LB_DOT[..]) { return LBC_FREE; }
    }
    return k;
}
fn scalar_at(u: const u16[:], i: i64) -> i64, i64 {
    let c = u[i] as i64;
    if c >= 0xD800 && c < 0xDC00 && i + 1 < u.len {
        let d = u[i + 1] as i64;
        if d >= 0xDC00 && d < 0xE000 { return ((c - 0xD800) << 10) + d - 0xDC00 + 0x10000, 2; }
    }
    return c, 1;
}
// The character that ends before `i`, and where it starts.
fn scalar_before(u: const u16[:], i: i64) -> i64, i64 {
    let d = u[i - 1] as i64;
    if d >= 0xDC00 && d < 0xE000 && i > 1 {
        let c = u[i - 2] as i64;
        if c >= 0xD800 && c < 0xDC00 { return ((c - 0xD800) << 10) + d - 0xDC00 + 0x10000, i - 2; }
    }
    return d, i - 1;
}
fn break_mark(k: i64) -> bool { return k == LBC_CM || k == LBC_ZWJ; }
// 9: marks count as part of what they follow, or as a letter after nothing.
// Gives that character, its class and where it starts; -1 at the start.
fn base_before(u: const u16[:], i: i64, ways: i64) -> i64, i64, i64 {
    if i <= 0 { return -1, -1, -1; }
    var c, at = scalar_before(u, i);
    var k = class_with(c, ways);
    while break_mark(k) && at > 0 {
        let c2, at2 = scalar_before(u, at);
        let k2 = class_with(c2, ways);
        if k2 == LBC_SP || k2 == LBC_ZW { break; }
        c = c2; at = at2; k = k2;
    }
    return c, if break_mark(k) { 0 } else { k }, at;
}
// The next character that isn't a mark, its class and where it ends.
fn base_after(u: const u16[:], i: i64, ways: i64) -> i64, i64, i64 {
    var at = i;
    while at < u.len {
        let c, n = scalar_at(u, at);
        let k = class_with(c, ways);
        at += n;
        if !break_mark(k) { return c, k, at; }
    }
    return -1, -1, at;
}
fn break_letter(k: i64) -> bool { return k == 0 || k == LBC_HL; }
fn break_hangul(k: i64) -> bool { return k >= LBC_JL && k <= LBC_H3; }
fn break_ideo(k: i64) -> bool { return k == LBC_ID || k == LBC_EB || k == LBC_EM; }
fn takes_column(c: i64) -> bool {
    return is_cjk(c) || c >= 0x1100 && (c <= 0x115F || range_at(COLUMN_FROM[..], COLUMN_TO[..], c) >= 0);
}
// Do numbers end before `i`, with signs like , and / in them?
fn ends_number(u: const u16[:], i: i64, ways: i64) -> bool {
    var at = i;
    loop {
        let _c, k, from = base_before(u, at, ways);
        if k == LBC_NU { return true; }
        if k != LBC_SY && k != LBC_IS { return false; }
        at = from;
    }
}
const LOOSE_BEFORE: i64[9] = [0xA4, 0xB1, 0x20AC, 0x2116, 0xFE69, 0xFF04, 0xFFE1, 0xFFE5, 0xFFE6];
const LOOSE_AFTER: i64[10] = [0xB0, 0x2030, 0x2032, 0x2033, 0x2035, 0x2103, 0x2109, 0xFE6A, 0xFF05, 0xFFE0];
fn unicode_break(u: const u16[:], i: i64, ways: i64) -> bool {
    let qc, qn = scalar_at(u, i);
    var q = class_with(qc, ways);
    if q == LBC_SP || q == LBC_ZW { return false; }                          // 7
    let last, last_at = scalar_before(u, i);
    let before = class_with(last, ways);
    if before == LBC_ZW { return true; }                                    // 8
    if before == LBC_SP { return true; }                                    // 18
    if last == 0xAD { return false; }                                       // Only hyphens end lines there.
    // Modifiers and killers of vowels are part of the character before.
    if before == LBC_ZWJ || break_mark(q) || q == LBC_EM || q == LBC_VI || q == LBC_VF { return false; }
    let pc, p, p_at = base_before(u, i, ways);
    if q == LBC_WJ || p == LBC_WJ || p == LBC_GL { return false; }           // 11, 12
    if q == LBC_GL && p != LBC_BA && p != LBC_HY && p != LBC_HH { return false; }
    if q == LBC_CL || q == LBC_CP || q == LBC_EX || q == LBC_SY || q == LBC_IS || p == LBC_OP { return false; }  // 13 to 15d
    let _oc, o, _o_at = base_before(u, p_at, ways);
    let nc, n, n_at = base_after(u, i + qn, ways);
    if p == LBC_QI && (o < 0 || o == LBC_OP || o >= LBC_QU && o <= LBC_GL || o == LBC_SP || o == LBC_ZW) { return false; }
    if q == LBC_QF && (n < 0 || n == LBC_SP || n == LBC_WJ || n == LBC_ZW || n >= LBC_CL && n <= LBC_GL || n >= LBC_EX && n <= LBC_IS) { return false; }
    if (p == LBC_CL || p == LBC_CP) && q == LBC_NS || p == LBC_B2 && q == LBC_B2 { return false; }  // 16, 17
    if q >= LBC_QU && q <= LBC_QF {                                         // 19
        if q != LBC_QI || !takes_column(pc) || n < 0 || !takes_column(nc) { return false; }
    }
    if p >= LBC_QU && p <= LBC_QF {
        if p != LBC_QF || !takes_column(qc) || o < 0 || !takes_column(_oc) { return false; }
    }
    if p == LBC_CB || q == LBC_CB { return true; }                           // 20
    let hyphen = p == LBC_HY || p == LBC_HH;
    if hyphen && break_letter(q) && (o < 0 || o == LBC_SP || o == LBC_ZW || o == LBC_CB || o == LBC_GL) { return false; }
    if q == LBC_HH && p == LBC_ID && ways & LBW_LOOSE != 0 { return true; }
    if q == LBC_BA || q == LBC_HH || q == LBC_HY || q == LBC_NS || p == LBC_BB { return false; }  // 21
    if hyphen && o == LBC_HL && q != LBC_HL || p == LBC_SY && q == LBC_HL { return false; }
    if q == LBC_IN { return ways & LBW_LOOSE != 0 && (p == LBC_IN || takes_column(pc)); }  // 22
    if break_letter(p) && q == LBC_NU || p == LBC_NU && break_letter(q) { return false; }  // 23
    if ways & LBW_LOOSE != 0 && ways & LBW_CJ != 0 {
        if in_list(pc, LOOSE_BEFORE[..]) || in_list(qc, LOOSE_BEFORE[..]) && p != LBC_NU ||
            in_list(qc, LOOSE_AFTER[..]) && !break_letter(p) { return true; }
    }
    if p == LBC_PR && break_ideo(q) || break_ideo(p) && q == LBC_PO { return false; }
    if (p == LBC_PR || p == LBC_PO) && break_letter(q) || break_letter(p) && (q == LBC_PR || q == LBC_PO) { return false; }  // 24
    if q == LBC_PO || q == LBC_PR {                                         // 25
        if ends_number(u, if p == LBC_CL || p == LBC_CP { p_at } else { i }, ways) { return false; }
    }
    if (p == LBC_PO || p == LBC_PR) && q == LBC_OP {
        if n == LBC_NU { return false; }
        if n == LBC_IS {
            let _c, k, _at = base_after(u, n_at, ways);
            if k == LBC_NU { return false; }
        }
    }
    if q == LBC_NU && (p == LBC_PO || p == LBC_PR || p == LBC_HY || p == LBC_IS || ends_number(u, i, ways)) { return false; }
    if break_hangul(p) || break_hangul(q) {                                 // 26, 27
        if p == LBC_JL && (q == LBC_JL || q == LBC_JV || q == LBC_H2 || q == LBC_H3) ||
            (p == LBC_JV || p == LBC_H2) && (q == LBC_JV || q == LBC_JT) || (p == LBC_JT || p == LBC_H3) && q == LBC_JT ||
            break_hangul(p) && q == LBC_PO || p == LBC_PR && break_hangul(q) { return false; }
    }
    if break_letter(q) && (break_letter(p) || p == LBC_IS) { return false; }  // 28, 29
    if p == LBC_AK || p == LBC_AP || p == LBC_AS || p == LBC_VI || pc == 0x25CC {  // 28a
        let syllable = q == LBC_AK || q == LBC_AS || qc == 0x25CC;
        if p == LBC_AP && syllable { return false; }
        if p == LBC_VI && (q == LBC_AK || qc == 0x25CC) && (o == LBC_AK || o == LBC_AS || _oc == 0x25CC) { return false; }
        if p != LBC_AP && p != LBC_VI && syllable && n == LBC_VF { return false; }
    }
    if (break_letter(p) || p == LBC_NU) && q == LBC_OP && !takes_column(qc) ||
        p == LBC_CP && !takes_column(pc) && (break_letter(q) || q == LBC_NU) { return false; }  // 30
    if p == LBC_RI && q == LBC_RI {                                         // 30a
        if ways & (LBW_ODD | LBW_EVEN) != 0 { return ways & LBW_EVEN != 0; }
        var count = 0;
        var at = i;
        loop {
            let _c, k, from = base_before(u, at, ways);
            if k != LBC_RI { break; }
            count += 1;
            at = from;
        }
        return count % 2 == 0;
    }
    return true;
}
// How many halves of flags in a row end at `to`, when `n` did at `from`.
fn flag_halves(u: const u16[:], from: i64, to: i64, n: i64) -> i64 {
    var count = n;
    var at = from;
    while at < to {
        let c, size = scalar_at(u, at);
        if c >= 0x1F1E6 && c <= 0x1F1FF { count += 1; }
        else if count > 0 && !break_mark(break_class(c)) { count = 0; }
        at += size;
    }
    return count;
}
fn ascii_word(c: i64) -> bool { return is_alpha_unit(c) || is_digit_unit(c); }
// Letters that never have a break between them.
fn simple_letter(c: i64) -> bool {
    return if c < 128 { is_alpha_unit(c) } else { c >= 0xC0 && c < 0x250 && c != 0xD7 && c != 0xF7 || c >= 0x388 && c < 0x483 || c >= 0x620 && c < 0x64B };
}
// Browsers have rules of their own between ASCII characters: addresses break
// after ? and -, but not after /.
fn ascii_break(u: const u16[:], i: i64) -> bool {
    let p = u[i - 1] as i64;
    let q = u[i] as i64;
    if q <= 32 { return false; }
    if p == '-' {
        if is_digit_unit(q) { return i > 1 && ascii_word(u[i - 2] as i64); }
        return !(q == '!' || q == '$' || q == ')' || q == ',' || q == '.' || q == '/' || q == ':' || q == ';' || q == '?' || q == ']' || q == '}');
    }
    if p == '?' {
        return !(q == '"' || q == 39 || q == '!' || q == ')' || q == ',' || q == '.' || q == '/' || q == ':' || q == ';' || q == '?' || q == ']' || q == '}');
    }
    if q != '(' && q != '<' && q != '[' && q != '{' { return false; }
    return !(ascii_word(p) || p == '$' || p == 39 || p == '(' || p == '/' || p == '<' || p == '@' || p == '[' || p == '^' || p == '_' || p == '`' || p == '{');
}
// Only beside these can there be a break between ASCII characters.
fn ascii_turn(p: i64, q: i64) -> bool { return p == '-' || p == '?' || q == '(' || q == '<' || q == '[' || q == '{'; }
// Classes that words are made of, for word-break.
fn word_class(c: i64, k: i64) -> bool {
    return !break_mark(k) && k != LBC_VI && k != LBC_VF && (c < 0x10000 || c >= 0x20000) && keep_word_unit(c);
}
// May a line end before u[i]? What's before and after it in `u` counts too.
fn line_break_at(u: const u16[:], i: i64, ways: i64) -> bool {
    let p = u[i - 1] as i64;
    let q = u[i] as i64;
    if ways & (LBW_ALL | LBW_KEEP) == 0 {
        if simple_letter(p) && simple_letter(q) { return false; }
        if p < 128 && q < 128 { return ascii_break(u, i); }
        return unicode_break(u, i, ways);
    }
    let both_ascii = p < 128 && q < 128;
    if p == 0x200D { return false; }
    var pc, _from = scalar_before(u, i);
    let qc, _n = scalar_at(u, i);
    var a = break_class(pc);
    let b = break_class(qc);
    if break_mark(a) {
        let c, k, _at = base_before(u, i, 0);
        if !break_mark(break_class(c)) && (break_letter(k) || k == LBC_NU || ways & LBW_KEEP != 0) { pc = c; a = k; }
    }
    if ways & LBW_KEEP != 0 {
        if word_class(pc, a) && word_class(qc, b) { return false; }
        return if both_ascii { ascii_break(u, i) } else { unicode_break(u, i, ways) };
    }
    // break-all takes letters and numbers for ideographs.
    let first = break_letter(a) || a == LBC_NU || p == '|';
    let second = break_letter(b) || b == LBC_NU || q == '|';
    if b == LBC_HH && first && ways & LBW_LOOSE != 0 { return true; }
    if first && (second || b == LBC_PR || b == LBC_HY || b == LBC_OP) { return true; }
    if (p == '+' || a == LBC_PO || a == LBC_CP || a == LBC_IS || a == LBC_SY) && (second || b == LBC_HY) { return true; }
    if (a == LBC_EX || a == LBC_BA || a == LBC_CL) && (b == LBC_HY || q == '|') || a == LBC_HY && b == LBC_NU { return true; }
    if both_ascii && (ascii_break(u, i) || p == '$' && b == LBC_OP ||
        (b == LBC_PO || b == LBC_PR && q != '+') && (a == LBC_IS || a == LBC_PR || a == LBC_CP || a == LBC_SY)) { return ascii_break(u, i); }
    return unicode_break(u, i, ways);
}
// The same, with CSS's rules for spaces.
fn may_break(u: const u16[:], i: i64, ways: i64) -> bool {
    if ways & LBW_ANYWHERE != 0 { return true; }
    let p = u[i - 1] as i64;
    let c = u[i] as i64;
    if p == 32 { return true; }
    if space_ba(c) || c == 32 && ways & LBW_SPACES != 0 { return ways & LBW_SPACES != 0 && space_ba(p); }
    return line_break_at(u, i, ways);
}
// The text of an item as it was, with the letters that others have taken in.
fn item_text(es: const Es&, it: LItem) -> u16[>..] {
    var text: u16[>..] = [];
    text.append(es.ltext[it.s..it.s + it.n]);
    let txt = es.boxes[it.box].txt;
    if it.n != it.dn || txt < 0 { return text; }
    let s = es.strs[txt];
    for i in it.n { if text[i] == 0x200B && it.d0 + i < s.len { text[i] = es.units[s.start + it.d0 + i]; } }
    return text;
}
// The same between two items of a line, over the edges of elements.
fn items_break(es: Es&, mark: i64, a: i64, j: i64, b: i64, st: i64, more: i64 = 0) -> bool {
    var text: u16[>..] = [];
    var first = a;
    var size = es.items[a].n;
    while first > mark && size < 16 {
        let it = es.items[first - 1];
        if it.k == IT_OPEN || it.k == IT_CLOSE || it.k == IT_ABS { first -= 1; continue; }
        if it.k != IT_WORD || it.tab > 0.0 { break; }
        first -= 1;
        size += it.n;
    }
    for k in first..a + 1 {
        let it = es.items[k];
        if it.k == IT_WORD { let part = item_text(es, it); text.append(part[..]); }
    }
    let at = text.len;
    var k = j;
    while k < es.items.len && text.len < at + 16 {
        let it = es.items[k];
        k += 1;
        if it.k == IT_OPEN || it.k == IT_CLOSE || it.k == IT_ABS { continue; }
        if it.k != IT_WORD || it.tab > 0.0 { break; }
        let part = item_text(es, it);
        text.append(part[..]);
    }
    let ways = break_ways(es, b, st) | more;
    return at > 0 && at < text.len && may_break(text[..], at, ways);
}
// Between two units with nothing known around them.
fn pair_breaks(es: Es&, b: i64, st: i64, p: i64, q: i64) -> bool {
    let text: u16[2] = [p as! u16, q as! u16];
    let ways = break_ways(es, b, st);
    return may_break(text[..], 1, ways);
}
