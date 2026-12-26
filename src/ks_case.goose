// text-transform: a whole text at once, since what a letter becomes depends on
// those beside it and on the language, and can take more or less room.
import es_core;
import es_lib2;
import es_regex;
import es_normalize;
import es_unicode_case;
import ks_css;
import ks_breaks;
import ks_fallback;
import ks_math;

const CL_NONE = 0; const CL_TURKIC = 1; const CL_LITHUANIAN = 2; const CL_GREEK = 3; const CL_DUTCH = 4;
// The language of an element or text, as far as letter case goes by it.
fn case_lang(es: Es&, node: i64) -> i64 {
    let v = if node >= 0 { element_lang(es, node) } else { es.doc_lang };
    return if v >= 0 { case_lang_of(es, v) } else { CL_NONE };
}
fn case_lang_of(es: const Es&, a: i64) -> i64 {
    let s = es.strs[a];
    if s.len < 2 || s.len > 2 && es.units[s.start + 2] != '-' && es.units[s.start + 2] != '_' { return CL_NONE; }
    // Cyrillic text has no dotless i.
    if str_holds(es, a, "-cyrl") { return CL_NONE; }
    let x = ascii_lower(es.units[s.start] as i64);
    let y = ascii_lower(es.units[s.start + 1] as i64);
    if x == 't' && y == 'r' || x == 'a' && y == 'z' { return CL_TURKIC; }
    if x == 'l' && y == 't' { return CL_LITHUANIAN; }
    if x == 'e' && y == 'l' { return CL_GREEK; }
    if x == 'n' && y == 'l' { return CL_DUTCH; }
    return CL_NONE;
}
fn box_case_lang(es: Es&, b: i64) -> i64 {
    var p = b;
    while p >= 0 && es.boxes[p].node < 0 { p = es.boxes[p].parent; }
    return if p >= 0 { case_lang(es, es.boxes[p].node) } else { CL_NONE };
}
fn case_mark(c: i64) -> bool {
    if c < 0xAD { return false; }
    return c == 0xAD || c >= 0x200C && c <= 0x200F || c >= 0x202A && c <= 0x202E || c >= 0x2060 && c <= 0x2064 ||
        c >= 0xFE00 && c <= 0xFE0F || c == 0xFEFF || norm_class(c) != 0;
}
// A letter that words of an alphabet are made of.
fn case_letter(es: Es&, c: i64) -> bool {
    if c < 128 { return is_alpha_unit(c); }
    if c >= 0x2E80 && c < 0xA000 || c >= 0xF900 && c < 0xFB00 || c >= 0x20000 && c < 0x40000 || c >= 0xFF66 && c < 0xFFA0 || c >= 0xAC00 && c < 0xD7A4 { return false; }
    return unicode_member(es.case_alpha, "Alphabetic", c);
}
fn case_wordish(es: Es&, c: i64) -> bool { return c == '_' || is_digit_unit(c) || case_letter(es, c) || c > 0x600 && unicode_member(es.case_digits, "Decimal_Number", c); }
fn case_code(es: const Es&, i: i64, end: i64) -> i64 {
    let u = es.units[i] as i64;
    if u >= 0xD800 && u < 0xDC00 && i + 1 < end {
        let d = es.units[i + 1] as i64;
        if d >= 0xDC00 && d < 0xE000 { return ((u - 0xD800) << 10) + d - 0xDC00 + 0x10000; }
    }
    return u;
}
fn case_code_before(es: const Es&, lo: i64, i: i64) -> i64 {
    let u = es.units[i - 1] as i64;
    if u >= 0xDC00 && u < 0xE000 && i - 2 >= lo {
        let h = es.units[i - 2] as i64;
        if h >= 0xD800 && h < 0xDC00 { return ((h - 0xD800) << 10) + u - 0xDC00 + 0x10000; }
    }
    return u;
}
// What comes before a place in a text, without marks: the last two characters,
// and whether underscores there join on to a word.
struct CaseBefore { last: i64 = -1, prior: i64 = -1, joined: bool = false }
fn case_pass(es: Es&, was: CaseBefore, c: i64) -> CaseBefore {
    if case_mark(c) { return was; }
    let joined = if c != '_' { false } else if was.last == '_' { was.joined } else { was.last >= 0 && case_wordish(es, was.last) };
    return CaseBefore { last: c, prior: was.last, joined: joined };
}
// Does a word begin with c?
fn case_starts(es: Es&, before: CaseBefore, c: i64) -> bool {
    let last = before.last;
    // A line joins letters to one word, whose capital can come after it.
    if last == '_' { return !before.joined; }
    if last < 0 { return true; }
    if case_wordish(es, last) { return false; }
    // An apostrophe or a middle dot between letters doesn't end a word.
    if last != 39 && last != 0x2019 && last != 0x2018 && last != 0xB7 && last != 0x2027 && last != 0xFF07 { return true; }
    return before.prior < 0 || !case_letter(es, before.prior) || !case_letter(es, c);
}
// Final_Sigma looks past what case ignores on either side.
fn case_beside(es: Es&, lo: i64, end: i64, at: i64, back: bool) -> bool {
    var i = at;
    while if back { i > lo } else { i < end } {
        let c = if back { case_code_before(es, lo, i) } else { case_code(es, i, end) };
        if !unicode_member(es.case_ignorable, "Case_Ignorable", c) { return unicode_member(es.case_cased, "Cased", c); }
        i += (if c >= 0x10000 { 2 } else { 1 }) * (if back { -1 } else { 1 });
    }
    return false;
}
// Is a mark drawn over what ends at i: a dot, or any?
fn case_above(es: const Es&, i0: i64, end: i64, dot: bool) -> bool {
    var i = i0;
    while i < end {
        let c = case_code(es, i, end);
        let k = norm_class(c);
        if dot && c == 0x307 { return true; }
        if k == 0 { return false; }
        if k == 230 { return !dot; }
        i += if c >= 0x10000 { 2 } else { 1 };
    }
    return false;
}
// What the letter before i is, if only marks that aren't above it are between.
fn case_under(es: const Es&, lo: i64, i0: i64) -> i64 {
    var i = i0;
    while i > lo {
        let c = case_code_before(es, lo, i);
        let k = norm_class(c);
        if k == 0 { return c; }
        if k == 230 { return -1; }
        i -= if c >= 0x10000 { 2 } else { 1 };
    }
    return -1;
}

const GK_ACCENT = 1; const GK_DIALYTIKA = 2; const GK_IOTA = 4; const GK_OTHER = 8;
fn greek_mark(c: i64) -> i64 {
    if c == 0x300 || c == 0x301 || c == 0x342 || c == 0x302 || c == 0x303 || c == 0x311 { return GK_ACCENT; }
    if c == 0x308 { return GK_DIALYTIKA; }
    if c == 0x344 { return GK_DIALYTIKA | GK_ACCENT; }
    if c == 0x345 { return GK_IOTA; }
    if c == 0x304 || c == 0x306 || c == 0x313 || c == 0x314 || c == 0x343 { return GK_OTHER; }
    return 0;
}
// The capital of a Greek letter without its marks, and which it has.
fn greek_letter(c: i64) -> i64, i64 {
    if c < 0x370 || c > 0x3FF && c < 0x1F00 || c > 0x1FFF { return 0, 0; }
    var parts: u32[>..] = [];
    norm_expand(parts, c, false);
    let base = (parts[0] as i64) >> 8;
    var marks: i64 = 0;
    for k in 1..parts.len { marks |= greek_mark((parts[k] as i64) >> 8); }
    let up = if base == 0x3C2 { 0x3A3 } else if base >= 0x3B1 && base <= 0x3C9 { base - 32 } else { base };
    if up < 0x391 || up > 0x3A9 { return 0, 0; }
    return up, marks;
}
fn greek_vowel(c: i64) -> bool { return c == 0x391 || c == 0x395 || c == 0x397 || c == 0x399 || c == 0x39F || c == 0x3A5 || c == 0x3A9; }

fn case_upper(es: Es&, c: i64) {
    if c < 128 { es.case_out.push(upper_unit(c) as! u16); }
    else { append_case(es.case_out, c, CASE_UPPER[..], EXTRA_UPPER[..]); }
}
fn case_sources(es: Es&, n: i64) {
    if es.case_out.len != n { es.case_odd = true; }
    // The place in the result of all that the source had until here.
    while n > 0 && es.case_at.len <= n { es.case_at.push(es.case_out.len as i32); }
}
// Capitals of Greek don't have accents. A dialytika then tells apart what
// the accent did, and a lone eta that means "or" keeps its own.
fn case_greek(es: Es&, lo: i64, n: i64) {
    let end = lo + n;
    var i = lo;
    var hiatus = false;
    while i < end {
        let c = case_code(es, i, end);
        let size = if c >= 0x10000 { 2 } else { 1 };
        let up, own = greek_letter(c);
        if up == 0 {
            case_upper(es, c);
            i += size;
            case_sources(es, i - lo);
            hiatus = false;
            continue;
        }
        var marks = own;
        let was = i;
        if hiatus && (up == 0x399 || up == 0x3A5) { marks |= GK_DIALYTIKA; }
        i += 1;
        var iotas = if (marks & GK_IOTA) != 0 { 1 } else { 0 };
        while i < end {
            let m = greek_mark(es.units[i] as i64);
            if m == 0 { break; }
            marks |= m;
            if (m & GK_IOTA) != 0 { iotas += 1; }
            i += 1;
        }
        hiatus = greek_vowel(up) && (marks & (GK_ACCENT | GK_DIALYTIKA)) == GK_ACCENT;
        if up == 0x397 && (marks & GK_ACCENT) != 0 && iotas == 0 && !case_beside(es, lo, end, was, true) && !case_beside(es, lo, end, i, false) {
            if (own & GK_ACCENT) != 0 { es.case_out.push(0x389); } else { es.case_out.push(0x397); es.case_out.push(0x301); }
        } else if (marks & GK_DIALYTIKA) != 0 {
            if up == 0x399 { es.case_out.push(0x3AA); } else if up == 0x3A5 { es.case_out.push(0x3AB); }
            else { es.case_out.push(up as! u16); es.case_out.push(0x308); }
        } else { es.case_out.push(up as! u16); }
        for _k in iotas { es.case_out.push(0x399); }
        case_sources(es, i - lo);
    }
}
// The first letter of a word.
fn case_title(es: Es&, c: i64, lang: i64) {
    if lang == CL_TURKIC && c == 'i' { es.case_out.push(0x130); return; }
    if c >= 0x1C4 && c <= 0x1CC { es.case_out.push((0x1C5 + (c - 0x1C4) / 3 * 3) as! u16); return; }
    if c >= 0x1F1 && c <= 0x1F3 { es.case_out.push(0x1F2); return; }
    if c >= 0x10D0 && c <= 0x10FF { es.case_out.push(c as! u16); return; }
    if c >= 0x1F80 && c <= 0x1FAF { es.case_out.push((c | 8) as! u16); return; }
    if c == 0x1FB3 || c == 0x1FC3 || c == 0x1FF3 { es.case_out.push((c + 9) as! u16); return; }
    if c == 0x1FBC || c == 0x1FCC || c == 0x1FFC { es.case_out.push(c as! u16); return; }
    let from = es.case_out.len;
    case_upper(es, c);
    if c >= 0x10000 || es.case_out[from] == 0x2BC { return; }
    // Of letters joined in one, only the first is a capital.
    for k in from + 1..es.case_out.len {
        let u = es.case_out[k] as i64;
        es.case_out[k] = if u == 0x399 { 0x345 } else { lower_unit(u) as! u16 };
    }
}
// The n units of es.units at lo as text-transform has them, on es.case_out.
// What becomes of unit i is es.case_at[i] to es.case_at[i + 1] of it. `head`:
// the first can begin a word.
fn case_text(es: Es&, lo: i64, n: i64, tt: i64, lang: i64, head: bool) {
    es.case_out.clear();
    es.case_at.clear();
    es.case_at.push(0);
    es.case_odd = false;
    if tt == W_UPPERCASE && lang == CL_GREEK { case_greek(es, lo, n); return; }
    let end = lo + n;
    var i = lo;
    var before = CaseBefore {};
    while i < end {
        let c = case_code(es, i, end);
        let was = i;
        i += if c >= 0x10000 { 2 } else { 1 };
        if tt == W_UPPERCASE {
            if lang == CL_TURKIC && c == 'i' { es.case_out.push(0x130); }
            else if lang == CL_LITHUANIAN && c == 0x307 && soft_dotted(case_under(es, lo, was)) { }
            else { case_upper(es, c); }
        } else if tt == W_LOWERCASE {
            if c == 0x3A3 { es.case_out.push(if case_beside(es, lo, end, was, true) && !case_beside(es, lo, end, i, false) { 0x3C2 } else { 0x3C3 }); }
            else if lang == CL_TURKIC && c == 'I' { es.case_out.push(if case_above(es, i, end, true) { 'i' } else { 0x131 }); }
            else if lang == CL_TURKIC && c == 0x130 { es.case_out.push('i'); }
            else if lang == CL_TURKIC && c == 0x307 && case_under(es, lo, was) == 'I' { }
            else if lang == CL_LITHUANIAN && (c == 'I' || c == 'J' || c == 0x12E) {
                es.case_out.push(lower_unit(c) as! u16);
                if case_above(es, i, end, false) { es.case_out.push(0x307); }
            } else if lang == CL_LITHUANIAN && (c == 0xCC || c == 0xCD || c == 0x128) {
                es.case_out.push('i');
                es.case_out.push(0x307);
                es.case_out.push(if c == 0xCC { 0x300 } else if c == 0xCD { 0x301 } else { 0x303 });
            }
            else if c < 128 { es.case_out.push(lower_unit(c) as! u16); }
            else { append_case(es.case_out, c, CASE_LOWER[..], EXTRA_LOWER[..]); }
        } else if tt == W_CAPITALIZE && (c < 128 && is_alpha_unit(c) || c > 0xAD && (c < 0x24B6 || c > 0x24E9)) && (if was == lo { head } else { case_starts(es, before, c) }) {
            case_title(es, c, lang);
            if lang == CL_DUTCH && (c == 'i' || c == 'I' || c == 0x131) && i < end && (es.units[i] == 'j' || es.units[i] == 'J') && (i + 1 >= end || norm_class(es.units[i + 1] as i64) == 0) {
                case_sources(es, i - lo);
                es.case_out.push('J');
                i += 1;
            }
        } else { push_cp(es.case_out, c); }
        if tt == W_CAPITALIZE { before = case_pass(es, before, case_code_before(es, lo, i)); }
        // Both halves of a pair have one of the two that it becomes.
        if c >= 0x10000 && es.case_out.len == (es.case_at[was - lo] as i64) + 2 { es.case_at.push((es.case_out.len - 1) as i32); }
        case_sources(es, i - lo);
    }
}
// A string as text-transform has it, in the language of an element.
fn cased_text(es: Es&, id: i64, tt: i64, node: i64) -> i64 {
    let s = es.strs[id];
    case_text(es, s.start, s.len, tt, case_lang(es, node), true);
    let from = es.units.len;
    for u in es.case_out { es.units.push(u); }
    return str_from_tail(es, from);
}
// A letter that loses its dot under an accent.
fn soft_dotted(c: i64) -> bool { return c == 'i' || c == 'j' || c == 0x12F || c == 0x268 || c == 0x456 || c == 0x458 || c == 0x1E2D || c == 0x1ECB; }
// The same for a text that is math-auto, which one letter changes in.
fn case_math(es: Es&, lo: i64, n: i64) {
    es.case_out.clear();
    es.case_at.clear();
    es.case_at.push(0);
    es.case_odd = false;
    let k, c = math_letter(es, es.units[lo..lo + n]);
    for i in n {
        if c > 0 && i == k { push_cp(es.case_out, c); } else { es.case_out.push(es.units[lo + i]); }
        es.case_at.push(es.case_out.len as i32);
    }
}
// The same for text node n of a box, by the last text before it on its line.
fn case_head_box(es: Es&, b: i64) -> bool {
    var cur = b;
    var last: i64 = -1;
    while cur >= 0 && last < 0 {
        let p = es.boxes[cur].parent;
        if p < 0 { return true; }
        var c = es.boxes[p].first;
        while c >= 0 && c != cur { if es.boxes[c].out < 3 { last = c; } c = es.boxes[c].next; }
        if last < 0 && es.boxes[p].kind != BX_INLINE { return true; }
        cur = p;
    }
    while last >= 0 && es.boxes[last].kind == BX_INLINE {
        var c = es.boxes[last].first;
        last = -1;
        while c >= 0 { if es.boxes[c].out < 3 { last = c; } c = es.boxes[c].next; }
    }
    if last < 0 || es.boxes[last].kind != BX_TEXT { return true; }
    let s = es.strs[es.boxes[last].txt];
    return s.len == 0 || !case_joins(case_code_before(es, s.start, s.start + s.len));
}
// Does what ends an element leave the first letter after it as it is? Only a
// letter of any kind does, not a number or a mark.
fn case_joins(c: i64) -> bool { return if c < 128 { is_alpha_unit(c) } else { unicode_member(wrap_letters, "Letter", c) }; }
// Can the text after es.items[mark..] begin with the first letter of a word?
fn case_head(es: Es&, mark: i64) -> bool {
    if es.il_ws { return true; }
    var j = es.items.len;
    while j > mark {
        j -= 1;
        let prior = es.items[j];
        if trim_boundary(prior) || prior.k == IT_WBR { continue; }
        if prior.k != IT_WORD || prior.n <= 0 { return true; }
        let text = item_text(es, prior);
        let c, _at = scalar_before(text[..], text.len);
        return !case_joins(c);
    }
    return true;
}
