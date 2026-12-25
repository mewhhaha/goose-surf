// Where the lines of justified text stretch (text-justify).
import es_core;
import ks_css;
import ks_fallback;
import ks_layout;

const TJ_AUTO = 0; const TJ_NONE = 1; const TJ_WORD = 2; const TJ_LETTER = 3;
fn justify_kind(es: Es&, st: i64) -> i64 {
    if !es.has_justify_kind { return TJ_AUTO; }
    let v, _which = kept_of(es, st, "text-justify", "", "", true);
    if v < 0 { return TJ_AUTO; }
    if str_is_nocase(es, v, "none") { return TJ_NONE; }
    if str_is_nocase(es, v, "inter-word") { return TJ_WORD; }
    if str_is_nocase(es, v, "inter-character") || str_is_nocase(es, v, "distribute") { return TJ_LETTER; }
    return TJ_AUTO;
}
// Letters that join their neighbours.
fn joins_letters(c: i64) -> bool {
    return c >= 0x600 && c <= 0x8FF || c >= 0xFB50 && c <= 0xFDFF || c >= 0xFE70 && c <= 0xFEFE || c >= 0x1800 && c <= 0x18AF;
}
// In justified text a no-break space is an item of its own, and with
// inter-character so is each letter.
fn justify_split(es: Es&, b: i64, mark: i64) {
    let st: i64 = es.boxes[b].st;
    if text_alignment(es, st) != W_JUSTIFY && last_alignment(es, st) != W_JUSTIFY { return; }
    let end = es.items.len;
    var copy = mark;
    for j in mark..end {
        let it = es.items[j];
        if it.k != IT_WORD || it.n < 2 || it.n != it.dn || it.tab > 0.0 || it.hyphen { continue; }
        let own: i64 = es.boxes[it.box].st;
        let letters = justify_kind(es, own) == TJ_LETTER;
        if !letters {
            var still = true;
            for k in it.n { if es.ltext[it.s + k] == 0xA0 { still = false; break; } }
            if still { continue; }
        }
        while copy < j { es.items.push(es.items[copy]); copy += 1; }
        let face = style_face(es, own);
        let fs = s_fs(es, own);
        let sp = s_len(es, own, X_LETTER_SPACING, 0.0);
        let orient = if es.axis_box >= 0 && !es.axis_sideways { text_orientation(es, own) } else { -1 };
        var k: i64 = 0;
        while k < it.n {
            var m = char_span(es.ltext[it.s..it.s + it.n], k);
            if !letters && es.ltext[it.s + k] != 0xA0 { while k + m < it.n && es.ltext[it.s + k + m] != 0xA0 { m += 1; } }
            // Joined letters stay together.
            while letters && k + m < it.n && joins_letters(es.ltext[it.s + k + m - 1] as i64) && joins_letters(es.ltext[it.s + k + m] as i64) { m += char_span(es.ltext[it.s..it.s + it.n], k + m); }
            var piece = it;
            piece.s = it.s + k; piece.n = m; piece.d0 = it.d0 + k; piece.dn = m;
            piece.w = line_width(es, orient, face, fs, sp, it.s + k, m);
            piece.word_head = it.word_head && k == 0;
            if k + m < it.n { piece.brk = false; }
            es.items.push(piece);
            k += m;
        }
        copy = j + 1;
    }
    if copy == mark { return; }
    while copy < end { es.items.push(es.items[copy]); copy += 1; }
    let count = es.items.len - end;
    for i in count { es.items[mark + i] = es.items[end + i]; }
    es.items.resize(mark + count);
}
// Counts where the items can get further apart and moves them so by `add`: at
// spaces, and on both sides of ideographs or, with inter-character, any letter.
// What's before the first and after the last doesn't count.
fn justify_gaps(es: Es&, start: i64, end: i64, add: f64) -> i64 {
    var count: i64 = 0;
    var prev: i64 = -1;     // what comes before on the line
    var after = true;       // is there already a gap after that?
    var waits = false;      // does it need something after it to count?
    var last_st: i64 = -1;
    var kind = TJ_AUTO;
    for j in start..end {
        let it = es.items[j];
        if it.k == IT_WORD && it.dn > 0 || it.k == IT_SPACE && it.w > 0.0 && it.dn > 0 {
            if it.k == IT_WORD && it.w == 0.0 && (only_bidi_controls(es, it.s, it.n) || it.n == 1 && (es.ltext[it.s] == 0x200B || es.ltext[it.s] == 0xAD)) { continue; }
            if waits {
                count += 1;
                if add > 0.0 { es.items[prev].w += add; }
                waits = false;
            }
            let st: i64 = es.boxes[it.box].st;
            if st != last_st { last_st = st; kind = justify_kind(es, st); }
            if kind == TJ_NONE { after = false; }
            else if justify_space(es, it) {
                count += 1;
                if add > 0.0 { es.items[j].w += add; }
                after = true;
            } else {
                let c, _n = char_at(es.ltext[it.s..it.s + it.n], 0);
                if kind == TJ_LETTER && !joins_letters(c) || kind == TJ_AUTO && (c >= 0x20000 && c < 0x40000 || is_cjk(c) && !(c >= 0x1100 && c <= 0x11FF || c >= 0x3130 && c <= 0x318F || c >= 0xA960 && c <= 0xA97F || c >= 0xAC00 && c <= 0xD7FF) || c > 0x2000 && emoji_by_itself(c)) {
                    if !after && prev >= 0 {
                        count += 1;
                        if add > 0.0 { es.items[prev].w += add; }
                    }
                    after = true;
                    waits = true;
                } else { after = false; }
            }
            prev = j;
        } else if it.k == IT_ATOM || it.k == IT_RUBY_CONT {
            if waits {
                count += 1;
                if add > 0.0 { es.items[prev].w += add; }
                waits = false;
            }
            after = false;
            prev = j;
        }
    }
    return count;
}
// The same between what is in ruby, where a word space can expand on both sides
// and inline boundaries do not break a run of ideographs.
fn ruby_gaps(es: Es&, start: i64, end: i64, add: f64) -> i64 {
    var count: i64 = 0;
    var prev: i64 = -1;
    for j in start..end {
        let it = es.items[j];
        if it.k == IT_OPEN || it.k == IT_CLOSE || it.k == IT_ABS { continue; }
        if it.k == IT_WORD && it.w == 0.0 && only_bidi_controls(es, it.s, it.n) { continue; }
        if it.k == IT_WORD && it.n > 0 && (is_cjk(es.ltext[it.s] as i64) || other_separator(es.ltext[it.s] as i64)) {
            if prev >= 0 {
                count += 1;
                if add > 0.0 { es.items[prev].w += add; }
            }
            prev = j;
        } else {
            if justify_space(es, it) {
                // In ruby a word space can expand on both sides.
                count += 2;
                if add > 0.0 { es.items[j].w += add * 2.0; }
            }
            prev = -1;
        }
    }
    return count;
}
