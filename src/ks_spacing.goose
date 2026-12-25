// Space that text-autospace puts between East Asian and other letters.
import es_core;
import es_regex;
import ks_layout;
import ks_columns;
import ks_case;

// The first and last of each run of what counts as East Asian: ideographs, kana,
// Hangul and Bopomofo, without their punctuation and fullwidth forms.
const EAST_ASIAN: i64[48] = [0x1100, 0x11FF, 0x3005, 0x3007, 0x3013, 0x3013, 0x3021, 0x3029, 0x3031, 0x3035, 0x3038, 0x303C, 0x3041, 0x3096, 0x309B, 0x309F, 0x30A1, 0x30FA, 0x30FC, 0x318E, 0x31A0, 0x31BF, 0x31F0, 0x31FF, 0x3400, 0x4DBF, 0x4E00, 0xA48C, 0xA960, 0xA97C, 0xAC00, 0xD7FB, 0xF900, 0xFAD9, 0x16FE0, 0x16FE1, 0x16FE3, 0x16FE3, 0x16FF2, 0x18DF2, 0x1AFF0, 0x1B2FB, 0x20000, 0x2EE5D, 0x2F800, 0x2FA1D, 0x30000, 0x31FFF];
fn east_asian(c: i64) -> bool {
    if c < 0x1100 { return false; }
    var lo: i64 = 0;
    var hi = EAST_ASIAN.len / 2;
    while lo < hi {
        let mid = (lo + hi) / 2;
        if EAST_ASIAN[mid * 2 + 1] < c { lo = mid + 1; } else { hi = mid; }
    }
    return lo * 2 < EAST_ASIAN.len && EAST_ASIAN[lo * 2] <= c;
}
// Any other letter or digit.
fn other_letter(es: Es&, c: i64, box: i64) -> bool {
    if c < 128 { return c >= '0' && c <= '9' || is_alpha_unit(c) || c > 32 && c < 127 && chinese_point(es, c, box); }
    if c >= 0xFF00 && c <= 0xFFEF { return false; }
    return unicode_member(es.space_letters, "L", c) || unicode_member(es.space_digits, "Nd", c) || c < 0xFE00 && chinese_point(es, c, box);
}
// Chinese has a gap beside punctuation too, unless it can be East Asian itself.
fn chinese_point(es: Es&, c: i64, box: i64) -> bool {
    if c == '"' || c == '&' || c == '\'' || c == '*' || c == '/' || c == 0xB7 || c == 0x2020 || c == 0x2021 || c == 0x2026 || c >= 0x3000 && c <= 0x30FF { return false; }
    return unicode_member(es.space_points, "Po", c) && box_chinese(es, box) >= 0;
}
fn autospace_on(es: Es&, st: i64) -> bool {
    // Letters side by side in a vertical line are one square.
    if es.axis_box >= 0 && !es.axis_sideways {
        let v, _which = kept_of(es, st, "text-combine-upright", "", "", true);
        if v >= 0 && !str_is_nocase(es, v, "none") { return false; }
    }
    let v, which = kept_of(es, st, "text-autospace", "text-spacing", "", true);
    if v < 0 { return false; }
    let text = es.strs[v];
    if which == 0 { return str_is_nocase(es, v, "normal"); }
    if str_is_nocase(es, v, "none") || str_is_nocase(es, v, "auto") { return false; }
    return !has_word(es, v, "no-autospace");
}
// Is the letter beside a gap one that stands upright in a vertical line?
fn stands_upright(es: const Es&, st: i64) -> bool { return es.axis_box >= 0 && !es.axis_sideways && text_orientation(es, st) > 0; }
// The gap between two words, 0 for none: an eighth of the East Asian one's font.
fn autospace_between(es: Es&, a: LItem, b: LItem) -> f64 {
    let last, _l = last_code(es, a);
    let next = first_code(es, b);
    let left = east_asian(last);
    if !left && !east_asian(next) { return 0.0; }
    if left && !other_letter(es, next, b.box) || !left && !other_letter(es, last, a.box) || left && east_asian(next) { return 0.0; }
    let sa = es.boxes[a.box].st;
    let sb = es.boxes[b.box].st;
    if !autospace_on(es, sa) || sb != sa && !autospace_on(es, sb) || stands_upright(es, if left { sb } else { sa }) { return 0.0; }
    return s_fs(es, if left { sa } else { sb }) / 8.0;
}
// The last character of a word that isn't a mark on another.
fn last_code(es: const Es&, it: LItem) -> i64, i64 {
    var k = it.n;
    while k > 0 {
        let u = es.ltext[it.s + k - 1] as i64;
        var c = u;
        var size: i64 = 1;
        if u >= 0xDC00 && u < 0xE000 && k > 1 {
            let h = es.ltext[it.s + k - 2] as i64;
            if h >= 0xD800 && h < 0xDC00 { c = ((h - 0xD800) << 10) + u - 0xDC00 + 0x10000; size = 2; }
        }
        k -= size;
        if c < 0x300 || !(c >= 0xFE00 && c <= 0xFE0F || c >= 0xE0100 && c <= 0xE01EF || norm_class(c) != 0) { return c, k; }
    }
    return -1, 0;
}
fn first_code(es: const Es&, it: LItem) -> i64 {
    var k: i64 = 0;
    while k < it.n {
        let c, n = char_at(es.ltext[it.s..it.s + it.n], k);
        if !(c >= 0xFE00 && c <= 0xFE0F || c >= 0xE0100 && c <= 0xE01EF) { return c; }
        k += n;
    }
    return -1;
}
// Puts the gaps between the items from mark on. Each is a space of its own
// that no text belongs to, and goes at the start and end of lines.
fn autospace_items(es: Es&, mark: i64) {
    let end = es.items.len;
    var last: i64 = -1;
    var copy = mark;
    for j in mark..end {
        let it = es.items[j];
        if it.k == IT_OPEN || it.k == IT_CLOSE || it.k == IT_ABS { continue; }
        if it.k != IT_WORD || it.n <= 0 || it.tab > 0.0 { last = -1; continue; }
        if first_code(es, it) < 0 { continue; }
        if last >= 0 {
            let was = es.items[last];
            let w = autospace_between(es, was, it);
            if w > 0.0 {
                while copy <= last { es.items.push(es.items[copy]); copy += 1; }
                let at = es.ltext.len;
                es.ltext.push(32);
                es.items.push(LItem { k: IT_SPACE, box: was.box, s: at, n: 1, d0: was.d0 + was.dn, dn: 0, w: w, wrap: was.brk && was.wrap });
            }
        }
        last = j;
    }
    if copy == mark { return; }
    while copy < end { es.items.push(es.items[copy]); copy += 1; }
    let count = es.items.len - end;
    for i in count { es.items[mark + i] = es.items[end + i]; }
    es.items.resize(mark + count);
}

const TS_NORMAL = 0; const TS_SPACE_ALL = 1; const TS_SPACE_FIRST = 2; const TS_TRIM_START = 3;
fn spacing_trim(es: Es&, st: i64) -> i64 {
    if !es.has_spacing_trim { return TS_NORMAL; }
    let v, which = kept_of(es, st, "text-spacing-trim", "text-spacing", "", true);
    if v < 0 { return TS_NORMAL; }
    if which == 1 && str_is_nocase(es, v, "none") || has_word(es, v, "space-all") { return TS_SPACE_ALL; }
    if has_word(es, v, "space-first") { return TS_SPACE_FIRST; }
    return if has_word(es, v, "trim-start") { TS_TRIM_START } else { TS_NORMAL };
}
// Is a box's text Chinese? -1 for no, 1 for the traditional kind.
fn box_chinese(es: Es&, b: i64) -> i64 {
    var p = b;
    while p >= 0 && es.boxes[p].node < 0 { p = es.boxes[p].parent; }
    let v = if p >= 0 { element_lang(es, es.boxes[p].node) } else { es.doc_lang };
    if v < 0 || es.strs[v].len < 2 { return -1; }
    let s = es.strs[v];
    if ascii_lower(es.units[s.start] as i64) != 'z' || ascii_lower(es.units[s.start + 1] as i64) != 'h' || s.len > 2 && es.units[s.start + 2] as i64 != '-' { return -1; }
    return if s.len > 2 && (str_holds(es, v, "ant") || str_holds(es, v, "ANT") || str_holds(es, v, "TW") || str_holds(es, v, "tw") || str_holds(es, v, "HK") || str_holds(es, v, "hk")) { 1 } else { 0 };
}
fn mark_kind(es: Es&, it: LItem, c0: i64) -> i64, i64 {
    let st = es.boxes[it.box].st;
    let c = if it.lv % 2 != 0 { bidi_mirror(c0) } else { c0 };
    if c < 128 && c != '(' && c != ')' && c != '[' && c != ']' && c != '{' && c != '}' { return 0, -1; }
    let face = face_for(es, style_face(es, st), c);
    let chinese = box_chinese(es, it.box);
    let upright = es.axis_box >= 0 && !es.axis_sideways && text_orientation(es, st) >= 0;
    let dot = c == 0x3001 || c == 0x3002 || c == 0xFF0C || c == 0xFF0E;
    return half_kind(es, face, c, upright, dot && chinese > 0, chinese >= 0), if !es.faces[face].fixed_marks && has_halves(es, face, upright) && mark_adv(es, face, c) >= 1.0 { face } else { -1 };
}
// Two marks beside each other can share a blank half.
fn share_halves(es: Es&, last: i64, j: i64) -> bool {
    let a = es.items[last];
    let b = es.items[j];
    let ca, _p = last_code(es, a);
    let cb, _n = char_at(es.ltext[b.s..b.s + b.n], 0);
    if ca < 0 { return false; }
    let ka, fa = mark_kind(es, a, ca);
    if ka == 0 { return false; }
    let kb, fb = mark_kind(es, b, cb);
    let which = half_of_pair(ka, kb);
    if which == 0 { return false; }
    let to = if which == 1 { last } else { j };
    if (if which == 1 { fa } else { fb }) < 0 { return false; }
    let st = es.boxes[es.items[to].box].st;
    es.has_halves = true;
    if spacing_trim(es, st) == TS_SPACE_ALL { return true; }
    take_half(es, to, which == 2);
    return true;
}
// The first half of a mark, or the last.
fn take_half(es: Es&, j: i64, first: bool) {
    let it = es.items[j];
    let half = 0.5 * font_size(s_fs(es, es.boxes[it.box].st));
    es.items[j].w = it.w - half;
    if first { es.items[j].half = half; }
    if first != (it.lv % 2 != 0) { es.items[j].trim_start = true; }
}
// Whether an opening mark at the start of a line has its blank half.
// `fresh`: the line isn't one that the text was wrapped to.
fn line_start_half(es: Es&, j: i64, fresh: bool) {
    let it = es.items[j];
    if it.n <= 0 { return; }
    let c, _n = char_at(es.ltext[it.s..it.s + it.n], 0);
    if c < 0x2018 { return; }
    let how = spacing_trim(es, es.boxes[it.box].st);
    let trim = how == TS_TRIM_START || how == TS_SPACE_FIRST && !fresh;
    if !trim && it.half > 0.0 {
        es.items[j].w = it.w + it.half;
        es.items[j].half = 0.0;
        es.items[j].trim_start = false;
    } else if trim && it.half == 0.0 {
        let kind, face = mark_kind(es, it, c);
        if kind == HK_OPEN && face >= 0 { take_half(es, j, true); }
    }
}
// How much a closing bracket can give up to end a line.
fn line_end_half(es: Es&, j: i64) -> f64 {
    let it = es.items[j];
    let c, _p = last_code(es, it);
    if c < 0x2018 || c == 0x3001 || c == 0x3002 || c == 0xFF0C || c == 0xFF0E { return 0.0; }
    let kind, face = mark_kind(es, it, c);
    let st = es.boxes[it.box].st;
    let half = 0.5 * font_size(s_fs(es, st));
    // The half can be gone already, to a mark after this one.
    if kind != HK_CLOSE || face < 0 || spacing_trim(es, st) == TS_SPACE_ALL || it.w < half * 1.5 { return 0.0; }
    return half;
}
