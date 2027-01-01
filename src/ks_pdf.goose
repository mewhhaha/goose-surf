// Page.printToPDF: the display list as vector pages. The Liberation fonts
// share their metrics with the PDF base fonts, so none are embedded. The
// letters of other fonts that are used become Type 3 fonts.
import ks_paint;
import ks_page_margins;
import dictionary;

struct PdfPage {
    index: i64 = 0, clip_sides: bool = false, clip_left: f64 = 0.0, width: f64 = 0.0, canvas: i64 = -1,
    has_clip: bool = false, clip_x0: f64 = -1.0e9, clip_y0: f64 = -1.0e9, clip_x1: f64 = 1.0e9, clip_y1: f64 = 1.0e9,
    x: f64, y: f64, k: f64, top: f64, bottom: f64
}

fn pdf_num(es: Es&, o: u8[>..]&, v: f64) {
    var r = floor(v * 100.0 + 0.5) as! i64;
    if r < 0 { o.push('-'); r = -r; }
    let whole = r / 100;
    let frac = r % 100;
    push_int(o, whole);
    if frac > 0 { o.push('.'); o.push((48 + frac / 10) as! u8); o.push((48 + frac % 10) as! u8); }
    o.push(' ');
    let _e = es.vw;
}
fn push_int(o: u8[>..]&, v: i64) {
    if v >= 10 { push_int_rest(o, v / 10); }
    o.push((48 + v % 10) as! u8);
}
fn push_int_rest(o: u8[>..]&, v: i64) {
    var d: i64 = 1;
    while d * 10 <= v { d *= 10; }
    while d > 0 { o.push((48 + (v / d) % 10) as! u8); d /= 10; }
}
// The page, document canvas and boxes are separate layers. Leave
// compositing to the PDF reader and share each used opacity across pages.
fn pdf_color(es: Es&, o: u8[>..]&, c: i64, alpha: f64, stroke: bool) -> bool {
    let a = clamp8(((c & 255) as f64) * alpha);
    if a < 255 {
        es.pdf_alpha[a] = true;
        o.append("q /A"); push_int(o, a); o.append(" gs ");
    }
    for s in 3 { pdf_frac(es, o, ((c >> (24 - s * 8)) & 255) as f64 / 255.0); }
    if stroke { o.append("RG\n"); } else { o.append("rg\n"); }
    return a < 255;
}
fn pdf_frac(es: Es&, o: u8[>..]&, v: f64) { let r = floor(v * 1000.0 + 0.5) / 1000.0; var t = floor(r * 1000.0) as! i64; if t >= 1000 { o.append("1 "); return; } o.append("0."); o.push((48 + t / 100) as! u8); o.push((48 + t / 10 % 10) as! u8); o.push((48 + t % 10) as! u8); o.push(' '); let _e = es.vw; }
fn pdf_rect(es: Es&, o: u8[>..]&, g: const PdfPage&, x0: f64, y0: f64, x1: f64, y1: f64, c: i64, alpha: f64) {
    if (c & 255) == 0 || x1 <= x0 || y1 <= y0 { return; }
    var a = max(y0, g.top);
    var b = min(y1, g.bottom);
    // Trim vertical page strips before rasterization, as for top/bottom
    // above. A PDF clip alone can leave a fringe outside the paper area.
    var left = if g.clip_sides { max(x0, g.clip_left) } else { x0 };
    var right = if g.clip_sides { min(x1, g.clip_left + g.width) } else { x1 };
    if g.has_clip {
        left = max(left, g.clip_x0); right = min(right, g.clip_x1);
        a = max(a, g.clip_y0); b = min(b, g.clip_y1);
    }
    if b <= a || right <= left { return; }
    let saved = pdf_color(es, o, c, alpha, false);
    pdf_num(es, o, g.x + left * g.k);
    pdf_num(es, o, g.y - (b - g.top) * g.k);
    pdf_num(es, o, (right - left) * g.k);
    pdf_num(es, o, (b - a) * g.k);
    o.append("re f\n");
    if saved { o.append("Q\n"); }
}
fn win_ansi(c: i64) -> i64 {
    if c < 0x80 || (c >= 0xA0 && c < 0x100) { return c; }
    if c == 0x2018 { return 0x91; } if c == 0x2019 { return 0x92; } if c == 0x201C { return 0x93; } if c == 0x201D { return 0x94; }
    if c == 0x2022 { return 0x95; } if c == 0x2013 { return 0x96; } if c == 0x2014 { return 0x97; } if c == 0x2026 { return 0x85; } if c == 0x20AC { return 0x80; }
    return 63;
}
// Downloaded faces have no entry in the PDF base font dictionary. Write
// each letter's outline once, as a glyph of a Type 3 font. Readers fill it
// like any other path, whichever way the face stores or varies its glyphs.
struct PdfLetter { width: f64, start: i64, text: i64, end: i64, unit: i64 = -1, next: i64 = -1 }
// Codes are one byte, so a face can need several fonts. The last code is
// for a name without a glyph, see pdf_font_objects.
const PDF_CODES: i64 = 255;
struct PdfFont { id: i64, n: i64 = 0, letters: i64[256] = [0; 256] }
// Advances rounded to pixels differ between sizes in proportion to the em.
// Such a face has fonts of its own at each size. font: the one that takes
// new letters, or -1 for a face that may not be embedded.
struct PdfFace { face: i64, size: f64, font: i64 = -1 }
const PDF_EM: f64 = 10000.0;

fn pdf_face(es: Es&, images: PdfImages&, face: i64, fs: f64) -> i64 {
    let size = if es.faces[face].whole { fs } else { 0.0 };
    let key = (face << 32) | floor(size * 64.0) as! i64;
    let hit = images.face_at.get(key);
    if hit { return hit; }
    let at = images.faces.len;
    images.faces.push(PdfFace { face: face, size: size });
    if es.faces[face].allow_subset { images.faces[at].font = pdf_font_open(images); }
    images.face_at.insert(key, at);
    return at;
}
fn pdf_font_open(images: PdfImages&) -> i64 {
    images.fonts.push(PdfFont { id: images.font_base + images.fonts.len });
    return images.fonts.len - 1;
}
fn pdf_hex(o: u8[>..]&, v: i64, digits: i64) {
    for i in digits { let d = (v >> ((digits - 1 - i) * 4)) & 15; o.push((if d < 10 { 48 + d } else { 55 + d }) as! u8); }
}
// The characters a glyph stands for, as UTF-16 in hexadecimal. Undo the
// joined forms that shaping gave to Arabic letters.
fn pdf_unicode(es: const Es&, o: u8[>..]&, lo: i64, n: i64) {
    for i in lo..lo + n {
        let c = es.ltext[i] as i64;
        if (c >= 0xFB50 && c < 0xFE00) || (c >= 0xFE70 && c < 0xFEFF) {
            var plain: u32[>..] = [];
            norm_expand(plain, c, true);
            norm_compose(plain);
            for u in plain { pdf_hex(o, (u >> 8) as i64, 4); }
        } else if c >= 0xD800 && c < 0xE000 && !(c < 0xDC00 && inside_pair(es, i, 1, lo + n - i) || c >= 0xDC00 && i > lo && inside_pair(es, lo, i - lo, n)) {
            pdf_hex(o, 0xFFFD, 4);
        } else { pdf_hex(o, c, 4); }
    }
}
// The font and code of a glyph that stands for the text es.ltext[lo..lo+n].
// The same glyph for other text has another code, so that both copy right.
fn pdf_letter(es: Es&, images: PdfImages&, set: i64, shown: i64, glyph: i64, em: f64, lo: i64, n: i64) -> i64 {
    let key = (set << 16) | glyph;
    let unit = if n == 1 { es.ltext[lo] as i64 } else { -1 };
    let start = images.shapes.len;
    if unit < 0 { pdf_unicode(es, images.shapes, lo, n); }
    var last: i64 = -1;
    let first = images.letter_at.get(key);
    if first {
        last = first;
        loop {
            let x = images.letters[images.fonts[last >> 8].letters[last & 255]];
            if x.unit == unit && (unit >= 0 || images.shapes[x.text..x.end] == images.shapes[start..]) { images.shapes.resize(start); return last; }
            if x.next < 0 { break; }
            last = x.next;
        }
    }
    images.shapes.resize(start);
    let k = PDF_EM / es.faces[shown].upem;
    let mark = es.segs.len;
    pdf_outline(es, shown, glyph, k, 0.0, 0.0);
    for i in mark..es.segs.len { let v = es.segs[i]; es.segs[i] = floor(v + 0.5); }
    pdf_contours(es, images.shapes, mark);
    let text = images.shapes.len;
    pdf_unicode(es, images.shapes, lo, n);
    if images.fonts[images.faces[set].font].n == PDF_CODES { images.faces[set].font = pdf_font_open(images); }
    let font = images.faces[set].font;
    let code = images.fonts[font].n;
    images.fonts[font].letters[code] = images.letters.len;
    images.fonts[font].n += 1;
    // Some readers keep widths in whole thousandths of the em, and would
    // drift along a line. pdf_show makes up for the rest.
    images.letters.push(PdfLetter { width: floor(em * 1000.0 + 0.5) * PDF_EM / 1000.0, start: start, text: text, end: images.shapes.len, unit: unit });
    let to = font * 256 + code;
    if last >= 0 { images.letters[images.fonts[last >> 8].letters[last & 255]].next = to; }
    else { images.letter_at.insert(key, to); }
    return to;
}
// A glyph's outline with its curves. The next one drops where they are.
fn pdf_outline(es: Es&, face: i64, glyph: i64, k: f64, x: f64, y: f64) {
    es.curve_at.clear();
    es.keep_curves = true;
    glyph_outline(es, face, glyph, k, 0.0, if es.faces[face].slant { k * 0.25 } else { 0.0 }, k, x, y, 0);
    es.keep_curves = false;
}
fn pdf_contours(es: Es&, o: u8[>..]&, mark: i64) {
    // Close each contour explicitly. Degenerate edges and
    // duplicate endpoints can turn a straight pixel edge into
    // an antialiased seam in a PDF reader.
    var start = mark;
    var j = mark;
    var next: i64 = 0;
    while j < es.segs.len {
        let curve = next < es.curve_at.len && es.curve_at[next] == j;
        let end = if curve { j + 12 } else { j + 4 };
        let x0 = es.segs[j]; let y0 = es.segs[j + 1];
        let x1 = es.segs[end - 2]; let y1 = es.segs[end - 1];
        if j == start || x0 != es.segs[j - 2] || y0 != es.segs[j - 1] {
            start = j;
            pdf_num(es, o, x0); pdf_num(es, o, y0); o.append("m\n");
        }
        if curve {
            next += 1;
            // Both control points, each of which is said twice.
            pdf_num(es, o, es.segs[j + 2]); pdf_num(es, o, es.segs[j + 3]);
            pdf_num(es, o, es.segs[j + 6]); pdf_num(es, o, es.segs[j + 7]);
            pdf_num(es, o, x1); pdf_num(es, o, y1); o.append("c\n");
        }
        if curve || x0 != x1 || y0 != y1 {
            if x1 == es.segs[start] && y1 == es.segs[start + 1] {
                o.append("h\n");
                start = end;
            } else if !curve { pdf_num(es, o, x1); pdf_num(es, o, y1); o.append("l\n"); }
        }
        j = end;
    }
    if j > mark { o.append("f\n"); es.segs.resize(mark, 0.0); }
}
// A text object being written: its font, whether a line and a string are
// open, and where the reader's pen is after what is written so far.
struct PdfPen { open: bool = false, line: bool = false, word: bool = false, font: i64 = -1, size: f64, gap: f64, x: f64 = 0.0, y: f64 = 0.0 }
fn pdf_pen_line(o: u8[>..]&, pen: PdfPen&) {
    if pen.word { o.push(')'); }
    if pen.line { o.append("] TJ\n"); }
    pen.word = false; pen.line = false;
}
fn pdf_pen_close(o: u8[>..]&, pen: PdfPen&) {
    pdf_pen_line(o, pen);
    if pen.open { o.append("ET\n"); }
    pen.open = false; pen.font = -1;
}
fn pdf_show(es: Es&, o: u8[>..]&, images: const PdfImages&, pen: PdfPen&, letter: i64, x: f64, y: f64) {
    if pen.size <= 0.0 { return; }
    if !pen.open { o.append("BT "); pdf_num(es, o, pen.gap); o.append("Tc\n"); pen.open = true; }
    let font = letter >> 8;
    if pen.font != font {
        pdf_pen_line(o, pen);
        o.append("/T"); push_int(o, images.fonts[font].id); o.push(' '); pdf_num(es, o, pen.size); o.append("Tf ");
        pen.font = font;
    }
    if pen.line && y != pen.y { pdf_pen_line(o, pen); }
    if !pen.line {
        o.append("1 0 0 1 "); pdf_num(es, o, x); pdf_num(es, o, y); o.append("Tm [");
        pen.x = floor(x * 100.0 + 0.5) / 100.0; pen.y = y;
        pen.line = true;
    }
    if abs_f(x - pen.x) > 0.005 {
        if pen.word { o.push(')'); pen.word = false; }
        let by = floor((pen.x - x) * 100000.0 / pen.size + 0.5) / 100.0;
        pdf_num(es, o, by);
        pen.x -= by * pen.size / 1000.0;
    }
    if !pen.word { o.push('('); pen.word = true; }
    let code = letter & 255;
    if code == '(' || code == ')' || code == '\\' { o.push('\\'); }
    // A bare CR in a string reads as LF.
    if code == 13 { o.append("\\r"); } else { o.push(code as! u8); }
    pen.x += images.letters[images.fonts[font].letters[code]].width * pen.size / PDF_EM + pen.gap;
}
// Reuse the screen shaper to place the letters in page coordinates.
fn pdf_letters(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, st: i64, face: i64, lo: i64, n: i64, x: f64, y: f64) {
    let fs = s_fs(es, st);
    let spacing = s_len(es, st, X_LETTER_SPACING, 0.0);
    var pen = x;
    var prev: i64 = -1;
    var pf: i64 = -1;
    var spot = MarkSpot {};
    var i = lo;
    var set: i64 = -1;
    // A line over the edge of a sheet is drawn on both, but stands for text
    // only on the one with its baseline. Copies would have it twice otherwise.
    let here = y >= g.top && y < g.bottom;
    let from = o.len;
    if !here { o.append("/Span<</ActualText()>>BDC\n"); }
    let start = o.len;
    var out = PdfPen { size: floor(fs * g.k * 100.0 + 0.5) / 100.0, gap: floor(spacing * g.k * 100.0 + 0.5) / 100.0 };
    let mark = es.segs.len;
    while i < lo + n {
        let shown, glyph, used, cp = next_glyph(es, face, i, lo + n, spacing == 0.0);
        i += used;
        if pf == shown && prev >= 0 { pen += pair_px(es, shown, prev, glyph, fs); }
        if !is_unseen(cp) { pf = shown; prev = glyph; }
        let mark_x, mark_y = mark_shift(es, spot, shown, glyph, cp, pen, fs / es.faces[shown].upem);
        let adv = adv_px(es, shown, glyph, cp, fs);
        if !is_unseen(cp) {
            if set < 0 || images.faces[set].face != shown { set = pdf_face(es, images, shown, fs); }
            let left = g.x + (pen + mark_x) * g.k; let base = g.y - (y - mark_y - g.top) * g.k;
            if images.faces[set].font >= 0 {
                let letter = pdf_letter(es, images, set, shown, glyph, if fs > 0.0 { adv / fs } else { 0.0 }, i - used, used);
                pdf_show(es, o, images, out, letter, left, base);
            } else {
                pdf_pen_close(o, out);
                let k = fs * g.k / es.faces[shown].upem;
                pdf_outline(es, shown, glyph, k, left, base);
                pdf_contours(es, o, mark);
            }
        }
        else if (cp == 0x200C || cp == 0x200D) && set >= 0 && images.faces[set].font >= 0 {
            // Joiners belong to the spelling of a word. No glyph has this number.
            let letter = pdf_letter(es, images, set, images.faces[set].face, 0xFFFF, 0.0, i - used, used);
            pdf_show(es, o, images, out, letter, g.x + pen * g.k, g.y - (y - g.top) * g.k);
        }
        pen += adv + letter_gap(es, lo, i - used, i, lo + n, spacing);
    }
    pdf_pen_close(o, out);
    if o.len == start { o.resize(from); }
    else if !here { o.append("EMC\n"); }
}
fn pdf_text(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, st: i64, lo: i64, n: i64, x: f64, y: f64, c: i64, alpha: f64) {
    if n == 0 || (c & 255) == 0 { return; }
    let face = style_face(es, st);
    // An oversized line may put a glyph on two sheets. Its baseline
    // alone does not determine which pages receive the outline.
    var clip = false;
    if face >= BUILTIN_FACES && g.width > 0.0 {
        let fs = s_fs(es, st);
        let top = y - face_asc(es, face, fs);
        let bottom = y + face_desc(es, face, fs);
        if bottom <= g.top || top >= g.bottom { return; }
        clip = top < g.top || bottom > g.bottom;
        if clip {
            o.append("q ");
            pdf_num(es, o, g.x); pdf_num(es, o, g.y - (g.bottom - g.top) * g.k);
            pdf_num(es, o, g.width * g.k); pdf_num(es, o, (g.bottom - g.top) * g.k);
            o.append("re W n\n");
        }
    } else if y < g.top || y >= g.bottom { return; }
    let saved = pdf_color(es, o, c, alpha, false);
    if face >= BUILTIN_FACES {
        pdf_letters(es, o, images, g, st, face, lo, n, x, y);
        if saved { o.append("Q\n"); }
        if clip { o.append("Q\n"); }
        return;
    }
    // WinAnsi would drop C0 codes and reinterpret C1 as punctuation.
    // Outline just the control glyphs so surrounding text stays selectable.
    var pen = x;
    var start = lo;
    for i in lo..lo + n {
        if !visible_control(es.ltext[i] as i64) { continue; }
        let fs = s_fs(es, st);
        let spacing = s_len(es, st, X_LETTER_SPACING, 0.0);
        if i > start {
            pdf_base_text(es, o, g, st, face, start, i - start, pen, y);
            pen += text_width(es, face, fs, spacing, start, i - start);
        }
        pdf_letters(es, o, images, g, st, face, i, 1, pen, y);
        pen += text_width(es, face, fs, spacing, i, 1);
        start = i + 1;
    }
    if start < lo + n { pdf_base_text(es, o, g, st, face, start, lo + n - start, pen, y); }
    if saved { o.append("Q\n"); }
}
fn pdf_base_text(es: Es&, o: u8[>..]&, g: const PdfPage&, st: i64, face: i64, lo: i64, n: i64, x: f64, y: f64) {
    o.append("BT /F");
    push_int(o, face + 1);
    o.push(' ');
    pdf_num(es, o, s_fs(es, st) * g.k);
    o.append("Tf ");
    pdf_num(es, o, s_len(es, st, X_LETTER_SPACING, 0.0) * g.k);
    o.append("Tc ");
    // Collapsed whitespace may split otherwise identical lines into
    // different runs. Anchor words to layout advances, so rounding of
    // base-font widths in a PDF reader does not accumulate across spaces.
    var pen = x;
    var start = 0;
    for i in n {
        if i == 0 || es.ltext[lo + i - 1] == ' ' && es.ltext[lo + i] != ' ' {
            if i > 0 {
                o.append(") Tj ");
                pen += text_width(es, face, s_fs(es, st), s_len(es, st, X_LETTER_SPACING, 0.0), lo + start, i - start);
                pen += pair_of(es, face, 32, es.ltext[lo + i], font_size(s_fs(es, st)));
                start = i;
            }
            o.append("1 0 0 1 ");
            pdf_num(es, o, g.x + pen * g.k);
            pdf_num(es, o, g.y - (y - g.top) * g.k);
            o.append("Tm (");
        }
        let w = win_ansi(es.ltext[lo + i] as i64);
        if w == '(' || w == ')' || w == '\\' { o.push('\\'); }
        o.push(w as! u8);
    }
    o.append(") Tj ET\n");
}
fn pdf_string(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, st: i64, s: i64, x: f64, y: f64, c: i64, alpha: f64) {
    let lo = es.ltext.len;
    let q = es.strs[s];
    for i in q.len { es.ltext.push(es.units[q.start + i]); }
    pdf_text(es, o, images, g, st, lo, q.len, x, y, c, alpha);
    es.ltext.resize(lo);
}
// A zero-length dash with a round cap paints a circle. Distribute the
// intervals along the edge so the first and last dots meet the corners.
fn pdf_edge(es: Es&, o: u8[>..]&, g: const PdfPage&, x0: f64, y0: f64, x1: f64, y1: f64, c: i64, alpha: f64, dotted: bool) {
    if !dotted { pdf_rect(es, o, g, x0, y0, x1, y1, c, alpha); return; }
    let thickness = min(x1 - x0, y1 - y0);
    if thickness <= 0.0 || (c & 255) == 0 || y0 >= g.bottom || y1 <= g.top { return; }
    let length = max(x1 - x0, y1 - y0) - thickness;
    if length <= 0.0 { pdf_rect(es, o, g, x0, y0, x1, y1, c, alpha); return; }
    let count = max(1.0, floor(length / (2.0 * thickness) + 0.5));
    o.append("q ");
    let saved = pdf_color(es, o, c, alpha, true);
    pdf_num(es, o, thickness * g.k);
    o.append("w 1 J [0 ");
    pdf_num(es, o, max(0.01, length * g.k / count));
    o.append("] 0 d ");
    let r = thickness * 0.5;
    pdf_num(es, o, g.x + (x0 + r) * g.k);
    pdf_num(es, o, g.y - (y0 + r - g.top) * g.k);
    o.append("m ");
    pdf_num(es, o, g.x + (x1 - r) * g.k);
    pdf_num(es, o, g.y - (y1 - r - g.top) * g.k);
    o.append("l S Q\n");
    if saved { o.append("Q\n"); }
}
// Only the artwork is rasterized. Text, rules and simple fills remain vector
// commands. RGB and its optional soft mask are separate PDF image streams.
// channels: of a picture that is the JPEG it came from, else 0.
struct PdfImage { w: i64, h: i64, start: i64, alpha: i64, end: i64, form: bool = false, channels: i64 = 0 }
struct PdfChild { node: i64, index: i64 }
root struct PdfImages {
    items: PdfImage[>..] = [], bytes: u8[>..] = [],
    children: PdfChild[>..] = [], offset: i64 = 0,
    // Letters by font and code, their outlines and text, and which of
    // them a face and glyph have (font * 256 + code).
    fonts: PdfFont[>..] = [], letters: PdfLetter[>..] = [], shapes: u8[>..] = [],
    faces: PdfFace[>..] = [], font_base: i64 = 0,
    // Which item is the file of a picture.
    photo_at: dictionary<i64, i64> = dictionary<i64, i64> {},
    face_at: dictionary<i64, i64> = dictionary<i64, i64> {}, letter_at: dictionary<i64, i64> = dictionary<i64, i64> {},
}

// The resources of all pages, with the fonts they name. A map to Unicode
// lets readers search and copy the text.
fn pdf_font_objects(es: Es&, o: u8[>..]&, at: i64[>..]&, images: const PdfImages&) {
    for font in images.fonts {
        let id = at.len + 1;
        pdf_obj(o, at);
        // An empty box: readers must not clip to it. Poppler takes the size
        // of Type 3 text from the width of "m", and would otherwise find
        // another size, and so another line, for each font of a word.
        o.append("<</Type/Font/Subtype/Type3/FontBBox[0 0 0 0]/FontMatrix[.0001 0 0 .0001 0 0]/Resources<<>>/FirstChar 0/LastChar ");
        push_int(o, font.n);
        o.append("/Widths[");
        for i in font.n { pdf_num(es, o, images.letters[font.letters[i]].width); }
        o.append("6000]/Encoding<</Differences[0");
        for i in font.n { o.append("/g"); push_int(o, i); }
        o.append("/m]>>/CharProcs<<");
        for i in font.n { o.append("/g"); push_int(o, i); o.push(' '); push_int(o, id + 2 + i); o.append(" 0 R"); }
        o.append(">>/ToUnicode "); push_int(o, id + 1); o.append(" 0 R>>\nendobj\n");
        var c: u8[>..] = [];
        c.append("/CIDInit/ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName/T");
        push_int(c, font.id);
        c.append(" def\n/CMapType 2 def\n1 begincodespacerange\n<00><FF>\nendcodespacerange\n");
        for i in font.n {
            if i % 100 == 0 { push_int(c, min(100, font.n - i)); c.append(" beginbfchar\n"); }
            let x = images.letters[font.letters[i]];
            c.push('<'); pdf_hex(c, i, 2); c.append("><"); c.append(images.shapes[x.text..x.end]); c.append(">\n");
            if i % 100 == 99 || i == font.n - 1 { c.append("endbfchar\n"); }
        }
        c.append("endcmap\nCMapName currentdict/CMap defineresource pop\nend\nend");
        pdf_stream(es, o, at, c[..]);
        for i in font.n {
            let x = images.letters[font.letters[i]];
            c.clear();
            pdf_num(es, c, x.width);
            // Without ink, as for a bitmap emoji, a glyph needs a box for
            // some readers to select its text. No other gets one, because
            // readers may then cache its picture and move it by whole pixels.
            if x.start == x.text { c.append("0 0 0 "); pdf_num(es, c, x.width); c.append("8000 d1"); }
            else { c.append("0 d0\n"); c.append(images.shapes[x.start..x.text]); }
            pdf_stream(es, o, at, c[..]);
        }
    }
}
fn pdf_stream(es: Es&, o: u8[>..]&, at: i64[>..]&, data: const u8[:]) {
    es.zin.clear();
    es.zin.append(data);
    zlib(es);
    pdf_obj(o, at);
    o.append("<</Filter/FlateDecode/Length "); push_int(o, es.zout.len); o.append(">>\nstream\n");
    o.append(es.zout[..]); o.append("\nendstream\nendobj\n");
}
fn pdf_image_objects(o: u8[>..]&, at: i64[>..]&, images: const PdfImages&) {
    pdf_obj(o, at);
    o.append("<<");
    var id = at.len + 1;
    for i in images.items.len {
        o.append("/Im"); push_int(o, i); o.push(' '); push_int(o, id); o.append(" 0 R");
        id += if images.items[i].alpha < images.items[i].end { 2 } else { 1 };
    }
    o.append(">>\nendobj\n");
    for im in images.items {
        if im.form {
            pdf_obj(o, at);
            o.append("<</Type/XObject/Subtype/Form/BBox[0 0 ");
            push_int(o, im.w); o.push(' '); push_int(o, im.h);
            o.append("]/Resources 3 0 R/Length "); push_int(o, im.end - im.start);
            o.append(">>\nstream\n"); o.append(images.bytes[im.start..im.end]);
            o.append("\nendstream\nendobj\n");
            continue;
        }
        for plane in 2 {
            let start = if plane == 0 { im.start } else { im.alpha };
            let end = if plane == 0 { im.alpha } else { im.end };
            if start == end { continue; }
            pdf_obj(o, at);
            o.append("<</Type/XObject/Subtype/Image/Width "); push_int(o, im.w);
            o.append("/Height "); push_int(o, im.h);
            o.append("/BitsPerComponent 8/ColorSpace");
            if plane == 1 || im.channels == 1 { o.append("/DeviceGray"); }
            else {
                o.append("/DeviceRGB");
                if im.alpha < im.end { o.append("/SMask "); push_int(o, at.len + 1); o.append(" 0 R"); }
            }
            o.append(if im.channels > 0 { "/Filter/DCTDecode/Length " } else { "/Filter/FlateDecode/Length " }); push_int(o, end - start);
            o.append(">>\nstream\n"); o.append(images.bytes[start..end]); o.append("\nendstream\nendobj\n");
        }
    }
}

// Trim empty rows and columns before compressing. A small non-repeating
// background on a large sheet should occupy only its actual bounds.
fn pdf_image_tile(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, opacity: f64) {
    var left = es.pw; var right: i64 = 0;
    var top = es.ph; var bottom: i64 = 0;
    for y in es.ph {
        let row = es.la_at + y * es.pw;
        for x in es.pw {
            if es.la[row + x] == 0 { continue; }
            left = min(left, x); right = max(right, x + 1);
            top = min(top, y); bottom = y + 1;
        }
    }
    if bottom <= top { return; }
    let w = right - left; let h = bottom - top;
    let start = images.bytes.len;
    var alpha = start;
    for plane in 2 {
        es.zin.clear();
        var opaque = true;
        for y in top..bottom {
            let pos = y * es.pw + left;
            if plane == 0 {
                let i = es.fb_at + pos * 3;
                es.zin.append(es.fb[i..i + w * 3]);
            } else {
                let i = es.la_at + pos;
                es.zin.append(es.la[i..i + w]);
                if opaque { for j in i..i + w { if es.la[j] != 255 { opaque = false; break; } } }
            }
        }
        if plane == 1 && opaque { break; }
        zlib(es);
        images.bytes.append(es.zout[..]);
        if plane == 0 { alpha = images.bytes.len; }
    }
    // Fixed artwork and repeated backgrounds often recur on consecutive
    // sheets. Limit the search cost even for a document of unique photos.
    var index = images.items.len;
    for i in max(0, images.items.len - 16)..images.items.len {
        let im = images.items[i];
        if !im.form && im.channels == 0 && im.w == w && im.h == h && im.alpha - im.start == alpha - start &&
            im.end - im.start == images.bytes.len - start && images.bytes[im.start..im.end] == images.bytes[start..] {
            index = i; images.bytes.resize(start); break;
        }
    }
    if index == images.items.len {
        images.items.push(PdfImage { w: w, h: h, start: start, alpha: alpha, end: images.bytes.len });
    }
    o.append("q ");
    let a = clamp8(255.0 * opacity);
    if a < 255 { es.pdf_alpha[a] = true; o.append("/A"); push_int(o, a); o.append(" gs "); }
    // PDF readers can sample both endpoints of a scaled image, and
    // nested form transforms can drift a boundary across a pixel edge
    // in floating-point arithmetic. Inset every edge by one output
    // coordinate unit so each tile covers its exact pixel span.
    let inset = min(0.01, g.k * 0.1);
    pdf_num(es, o, w * g.k - inset * 2.0); o.append("0 0 "); pdf_num(es, o, h * g.k - inset * 2.0);
    pdf_num(es, o, g.x + (es.p_x + left) * g.k + inset);
    pdf_num(es, o, g.y - (es.p_y + bottom - g.top) * g.k + inset);
    o.append("cm /Im"); push_int(o, index + images.offset); o.append(" Do Q\n");
}

// The part of a box that has round corners, as a clip.
fn pdf_round(es: Es&, o: u8[>..]&, g: const PdfPage&, s: const Shape&) {
    let rx = [s.tl, s.tr, s.br, s.bl];
    let ry = [down_of(s.tl, s.tlv), down_of(s.tr, s.trv), down_of(s.br, s.brv), down_of(s.bl, s.blv)];
    // Clockwise from the left end of the first arc. An arc leaves its first
    // point along (ux, uy) and comes to the second along (vx, vy).
    for i in 4 {
        let cx = if i == 0 || i == 3 { s.x0 } else { s.x1 }; let cy = if i < 2 { s.y0 } else { s.y1 };
        let ux = if i == 1 { 1.0 } else if i == 3 { -1.0 } else { 0.0 }; let uy = if i == 0 { -1.0 } else if i == 2 { 1.0 } else { 0.0 };
        let vx = if i == 0 { 1.0 } else if i == 2 { -1.0 } else { 0.0 }; let vy = if i == 1 { 1.0 } else if i == 3 { -1.0 } else { 0.0 };
        pdf_point(es, o, g, cx - ux * rx[i], cy - uy * ry[i]);
        o.append(if i == 0 { "m " } else { "l " });
        let k = 0.4477152501692064; // of the radius, from the corner to a control point
        pdf_point(es, o, g, cx - ux * rx[i] * k, cy - uy * ry[i] * k);
        pdf_point(es, o, g, cx + vx * rx[i] * k, cy + vy * ry[i] * k);
        pdf_point(es, o, g, cx + vx * rx[i], cy + vy * ry[i]);
        o.append("c\n");
    }
    o.append("h W n\n");
}
fn pdf_point(es: Es&, o: u8[>..]&, g: const PdfPage&, x: f64, y: f64) {
    pdf_num(es, o, g.x + x * g.k); pdf_num(es, o, g.y - (y - g.top) * g.k);
}
// Has the PDF hold the JPEG that picture `img` was decoded from, once for all
// of its uses: its number, or -1 when its pixels should be drawn. These take
// less for a large photo that is shown small in `room` pixels.
fn pdf_photo_item(es: Es&, images: PdfImages&, img: i64, room: f64) -> i64 {
    let hit = images.photo_at.get(img);
    if hit { return hit; }
    let m = es.imgs[img]; let f = m.file;
    let file = es.jpegs[f.at..f.at + f.len];
    var index: i64 = 0;
    while index < images.items.len {
        let im = images.items[index];
        if im.channels > 0 && im.end - im.start == f.len && images.bytes[im.start..im.end] == file { break; }
        index += 1;
    }
    if index == images.items.len {
        if (f.len as f64) > room * 3.0 { return -1; }
        let start = images.bytes.len;
        images.bytes.append(file);
        let end = images.bytes.len;
        images.items.push(PdfImage { w: if f.turn >= 5 { m.h } else { m.w }, h: if f.turn >= 5 { m.w } else { m.h },
            start: start, alpha: end, end: end, channels: f.channels });
    }
    images.photo_at.insert(img, index);
    return index;
}
// Shows the photo of replaced box b, which takes up r, by the file it came
// from. False if that is gone or doesn't say all of how the photo looks.
fn pdf_photo(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, b: i64, r: Rect, page: Shape, opacity: f64) -> bool {
    let q = es.boxes[b];
    if q.node < 0 || q.ctl == CT_GENERATED || es.nodes[q.node].ns == NS_VT || content_is_image(es, q.st) { return false; }
    let img = dict_or(es.node_img, q.node, -1);
    if img < 0 { return false; }
    let m = es.imgs[img];
    // A script can have drawn on it, or it moves.
    if m.file.at < 0 || m.written != 0 || m.now >= 0 { return false; }
    if m.orientation != 1 && s_kw(es, q.st, X_IMAGE_ORIENTATION) == W_NONE { return false; }
    if sv(es, q.st, X_MASK_IMAGE).k == CV_STR || sv(es, q.st, X_BORDER_SHAPE).k == CV_STR || picture_near(es, q.st) { return false; }
    let s, at, ok = picture_place(es, b, img);
    if !ok { return false; }
    let round = is_round(s);
    if round && (s.tl > 0.0 && s.tlk != 1.0 || s.tr > 0.0 && s.trk != 1.0 || s.br > 0.0 && s.brk != 1.0 || s.bl > 0.0 && s.blk != 1.0) { return false; }
    // What there is to see of it, on all pages and on this one.
    let x0 = max(at.x, max(s.x0, r0(r.x))); let x1 = min(at.x + at.w, min(s.x1, r0(r.x + r.w)));
    let y0 = max(at.y, max(s.y0, r0(r.y))); let y1 = min(at.y + at.h, min(s.y1, r0(r.y + r.h)));
    let left = max(x0, page.x0); let right = min(x1, page.x1);
    let top = max(y0, page.y0); let bottom = min(y1, page.y1);
    if right <= left || bottom <= top { return true; }
    let index = pdf_photo_item(es, images, img, (x1 - x0) * (y1 - y0));
    if index < 0 { return false; }
    o.append("q ");
    let a = clamp8(255.0 * opacity);
    if a < 255 { es.pdf_alpha[a] = true; o.append("/A"); push_int(o, a); o.append(" gs "); }
    if left > at.x || right < at.x + at.w || top > at.y || bottom < at.y + at.h {
        pdf_num(es, o, g.x + left * g.k); pdf_num(es, o, g.y - (bottom - g.top) * g.k);
        pdf_num(es, o, (right - left) * g.k); pdf_num(es, o, (bottom - top) * g.k);
        o.append("re W n\n");
    }
    if round { pdf_round(es, o, g, s); }
    // The corners of the file's picture at the bottom left, bottom right and
    // top left, turned as its orientation says.
    let turn = m.file.turn;
    var x: f64[3] = [0.0; 3]; var y: f64[3] = [0.0; 3];
    for i in 3 {
        var u = if i == 1 { 1.0 } else { 0.0 }; var v = if i == 2 { 0.0 } else { 1.0 };
        if turn == 2 || turn == 3 || turn == 7 || turn == 8 { u = 1.0 - u; }
        if turn == 3 || turn == 4 || turn == 6 || turn == 7 { v = 1.0 - v; }
        x[i] = g.x + (at.x + at.w * (if turn >= 5 { v } else { u })) * g.k;
        y[i] = g.y - (at.y + at.h * (if turn >= 5 { u } else { v }) - g.top) * g.k;
    }
    pdf_num(es, o, x[1] - x[0]); pdf_num(es, o, y[1] - y[0]);
    pdf_num(es, o, x[2] - x[0]); pdf_num(es, o, y[2] - y[0]);
    pdf_num(es, o, x[0]); pdf_num(es, o, y[0]);
    o.append("cm /Im"); push_int(o, index + images.offset); o.append(" Do Q\n");
    return true;
}

const PDF_BACKGROUND: i64 = 0;
const PDF_REPLACED: i64 = 1;
const PDF_CANVAS: i64 = 2;
const PDF_SHEET: i64 = 3;
const PDF_MARKER: i64 = 4;

// The painter uses a device-space clip and a CSS-space positioning area.
// Tile the visible part only, keeping the same origin for every tile.
fn pdf_art(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, kind: i64, b: i64, r: Rect, areas: Rect[3], st: i64, opacity: f64) {
    let x0 = r0(max(0.0, r.x)) as! i64;
    let x1 = r0(min(g.width, r.x + r.w)) as! i64;
    let y0 = r0(max(g.top, r.y)) as! i64;
    let y1 = r0(min(g.bottom, r.y + r.h)) as! i64;
    if x0 >= x1 || y0 >= y1 || opacity <= 0.0 { return; }
    let sx = es.p_x; let sy = es.p_y; let scale = es.p_s; let zoom = es.cx_zoom;
    es.p_x = 0.0; es.p_y = 0.0; es.p_s = 1.0;
    let whole = kind == PDF_REPLACED && pdf_photo(es, o, images, g, b, r, Shape { x0: x0 as f64, y0: y0 as f64, x1: x1 as f64, y1: y1 as f64 }, opacity);
    var y = if whole { y1 } else { y0 };
    while y < y1 {
        let h = min(512, y1 - y);
        var x = x0;
        while x < x1 {
            let w = min(512, x1 - x);
            let v = layer_open(es, x, y, w, h);
            if kind == PDF_MARKER { draw_marker_image(es, b); }
            else if kind == PDF_REPLACED {
                draw_replaced_image(es, b);
            } else if kind == PDF_BACKGROUND {
                let shape = box_shape(es, b, r.x, r.y, r.w, r.h);
                draw_backgrounds(es, b, shape, r);
            } else {
                let shape = Shape { x0: 0.0, y0: 0.0, x1: w as f64, y1: h as f64 };
                var i = list_len(es, st, X_BACKGROUND_IMAGE);
                while i > 0 {
                    i -= 1;
                    let origin = if kind == PDF_SHEET { named_box(es, st, X_BACKGROUND_ORIGIN, i) } else { 0 };
                    draw_layer(es, st, -1, false, i, shape, areas[min(2, origin)], list_mode(es, st, i));
                }
            }
            if kind == PDF_BACKGROUND || kind == PDF_REPLACED { mask_layer(es, b, w, h); }
            pdf_image_tile(es, o, images, g, opacity);
            layer_restore(es, v);
            if v.round { set_clip(es, v.clip); }
            es.clip_now = v.clip;
            es.cx0 = v.x0; es.cx1 = v.x1; es.cy0 = v.y0; es.cy1 = v.y1;
            x += w;
        }
        y += h;
    }
    es.p_x = sx; es.p_y = sy; es.p_s = scale; es.cx_zoom = zoom;
}

fn pdf_decor(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, b: i64, x: f64, y: f64, w: f64, h: f64, bg: bool) {
    let q = es.boxes[b];
    if bg && b != es.root_box && b != g.canvas {
        if sv(es, q.st, X_BACKGROUND_IMAGE).k == CV_STR || sv(es, q.st, X_MASK_IMAGE).k == CV_STR {
            let r = Rect { x: x, y: y, w: w, h: h };
            pdf_art(es, o, images, g, PDF_BACKGROUND, b, r, [r; 3], q.st, lb_alpha(es, q));
        } else { pdf_rect(es, o, g, x, y, x + w, y + h, s_color(es, q.st, X_BACKGROUND_COLOR), lb_alpha(es, q)); }
    }
    pdf_edge(es, o, g, x, y, x + w, y + lb_bt(es, q), edge_color(es, q.st, 0), lb_alpha(es, q), s_kw(es, q.st, X_BORDER_TOP_STYLE) == W_DOTTED);
    pdf_edge(es, o, g, x, y + h - lb_bb(es, q), x + w, y + h, s_color(es, q.st, X_BORDER_BOTTOM_COLOR), lb_alpha(es, q), s_kw(es, q.st, X_BORDER_BOTTOM_STYLE) == W_DOTTED);
    pdf_edge(es, o, g, x, y, x + lb_bl(es, q), y + h, s_color(es, q.st, X_BORDER_LEFT_COLOR), lb_alpha(es, q), s_kw(es, q.st, X_BORDER_LEFT_STYLE) == W_DOTTED);
    pdf_edge(es, o, g, x + w - lb_br(es, q), y, x + w, y + h, s_color(es, q.st, X_BORDER_RIGHT_COLOR), lb_alpha(es, q), s_kw(es, q.st, X_BORDER_RIGHT_STYLE) == W_DOTTED);
}
recursive fn pdf_item(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, d: DItem, bg: bool) {
    if d.k >= 3 { return; }
    if d.k == 2 && es.has_fit && es.frags[d.f].fit > 0.0 {
        let k = es.frags[d.f].fit;
        fit_fragment(es, d.f);
        es.frags[d.f].fit = 0.0;
        pdf_item(es, o, images, g, d, bg);
        es.frags[d.f].fit = k;
        fit_leave(es);
        return;
    }
    if d.k == 2 {
        let f = visible_fragment(es, d.f);
        if f.k == 1 && f.n == 0 { return; }
        let q = es.boxes[f.box];
        if is_hidden(es, q.st) { return; }
        if f.k == 2 { pdf_decor(es, o, images, g, f.box, q.ax + f.x, q.ay + f.y, f.w, f.h, bg); return; }
        if q.vertical_stack {
            // After transposition the baseline is an x coordinate. The
            // line advances along y, reversed for sideways-lr.
            let up = s_kw(es, q.st, X_WRITING_MODE) == W_SIDEWAYS_LR;
            let y = q.ay + f.y;
            if y + f.h <= g.top || y >= g.bottom { return; }
            if up { o.append("q 0 1 -1 0 "); }
            else { o.append("q 0 -1 1 0 "); }
            pdf_num(es, o, g.x + (q.ax + f.base) * g.k);
            pdf_num(es, o, g.y - (y - g.top + (if up { f.h } else { 0.0 })) * g.k);
            o.append("cm\n");
            let run = PdfPage { x: 0.0, y: 0.0, top: 0.0, bottom: 1.0, k: g.k };
            pdf_text(es, o, images, run, q.st, f.s, f.n, 0.0, 0.0, text_ink(es, q.st), lb_alpha(es, q));
            o.append("Q\n");
            return;
        }
        pdf_text(es, o, images, g, q.st, f.s, f.n, text_ink_x(es, f, q.st, q.ax + f.x), q.ay + f.base, text_ink(es, q.st), lb_alpha(es, q));
        // underlines of links
        if (sv(es, q.st, X_TEXT_DECORATION_LINE).a as! i64) % 2 == 1 { let y = q.ay + f.base + s_fs(es, q.st) * 0.11; pdf_rect(es, o, g, q.ax + f.x, y, q.ax + f.x + f.w, y + 1.0, s_color_own(es, q.st), lb_alpha(es, q)); }
        return;
    }
    let q = es.boxes[d.box];
    if lb_mkind(es, q) == MARK_IMAGE && !is_hidden(es, q.st) {
        let r, _pic, _tok = marker_image_rect(es, d.box);
        pdf_art(es, o, images, g, PDF_MARKER, d.box, r, [r; 3], q.st, lb_alpha(es, q));
        if q.ctl == CT_MARK { return; }
    }
    if q.ctl == CT_GENERATED && !is_hidden(es, q.st) {
        let r = own_rect(es, d.box);
        pdf_art(es, o, images, g, PDF_REPLACED, d.box, r, [r; 3], q.st, lb_alpha(es, q));
        return;
    }
    if q.kind == BX_REPL && q.ctl == CT_MARK && !is_hidden(es, q.st) {
        let u0 = es.units.len;
        es.units.push(0x2022 as u16);
        pdf_string(es, o, images, g, q.st, str_from_tail(es, u0), q.ax, q.ay + q.h, s_color_own(es, q.st), lb_alpha(es, q));
        return;
    }
    if q.anon || is_hidden(es, q.st) { return; }
    if lb_sl_n(es, q) > 0 && !q.vertical_stack {
        for j in lb_sl(es, q)..lb_sl(es, q) + lb_sl_n(es, q) {
            let slice = es.slices[j];
            let y = q.ay + slice.y;
            var clip = g;
            clip.top = max(g.top, y);
            clip.bottom = min(g.bottom, y + slice.h);
            if clip.top >= clip.bottom { continue; }
            clip.y -= (clip.top - g.top) * g.k;
            pdf_decor(es, o, images, clip, d.box, q.ax + slice.x, y - slice.off, slice.w, slice.all, bg);
        }
    } else { pdf_decor(es, o, images, g, d.box, q.ax, q.ay, q.w, q.h, bg); }
    if q.kind == BX_REPL && q.node >= 0 {
        // A screen capture may have populated node_img with a stale snapshot.
        // The form's bounding box clips the child's continuous viewport.
        let tag = es.nodes[q.node].name;
        if es.nodes[q.node].ns == 0 && (tag == A_IFRAME || tag == A_FRAME || tag == A_OBJECT || tag == A_EMBED) {
            var placed = false;
            let x = q.ax + lb_bl(es, q) + lb_pl(es, q);
            let y = q.ay + lb_bt(es, q) + lb_pt(es, q);
            let h = r0(q.h - vedge(es, d.box));
            for sub in images.children {
                if sub.node != q.node { continue; }
                placed = true;
                if y >= g.bottom || y + h <= g.top { break; }
                o.append("q ");
                let a = clamp8(255.0 * lb_alpha(es, q));
                if a < 255 { es.pdf_alpha[a] = true; o.append("/A"); push_int(o, a); o.append(" gs "); }
                pdf_num(es, o, g.x); pdf_num(es, o, g.y - (g.bottom - g.top) * g.k);
                pdf_num(es, o, g.width * g.k); pdf_num(es, o, (g.bottom - g.top) * g.k);
                o.append("re W n ");
                pdf_num(es, o, g.k); o.append("0 0 "); pdf_num(es, o, g.k);
                pdf_num(es, o, g.x + x * g.k); pdf_num(es, o, g.y - (y + h - g.top) * g.k);
                o.append("cm /Im"); push_int(o, sub.index); o.append(" Do Q\n");
                break;
            }
            if placed || tag == A_IFRAME || tag == A_FRAME { return; }
        }
        if es.node_img.get(q.node) || es.node_svg.get(q.node) || es.nodes[q.node].ns == 1 || content_is_image(es, q.st) {
            let r = own_rect(es, d.box);
            pdf_art(es, o, images, g, PDF_REPLACED, d.box, r, [r; 3], q.st, lb_alpha(es, q));
        }
        var x = q.ax + lb_bl(es, q) + lb_pl(es, q);
        var s: i64 = -1;
        if q.ctl == CT_PERMISSION {
            let _icon, label = permission_offsets(es, d.box, x, q.w - hedge(es, d.box));
            x = label;
            s = permission_label(es, q.node);
        }
        if q.ctl == CT_TEXT && !input_type_is(es, q.node, "password") { s = control_value(es, q.node); }
        else if q.ctl == CT_BUTTON { s = button_label(es, q.node); }
        else if q.ctl == CT_SELECT { let op = select_shown(es, q.node); if op >= 0 { s = option_text(es, op); } }
        if s >= 0 { pdf_string(es, o, images, g, q.st, s, x, q.ay + lb_b0(es, q), s_color_own(es, q.st), lb_alpha(es, q)); }
    }
    if lb_marker(es, q) >= 0 && lb_mkind(es, q) != MARK_IMAGE {
        var base = lb_b0(es, q);
        let fs = s_fs(es, q.st);
        let face = style_face(es, q.st);
        if base < 0.0 { base = lb_bt(es, q) + lb_pt(es, q) + face_asc(es, face, fs); }
        var s = lb_marker(es, q);
        if lb_mkind(es, q) > 0 { let u0 = es.units.len; es.units.push(0x2022 as u16); s = str_from_tail(es, u0); }
        let w = text_advance(es, q.st, s);
        var off = 0.0;
        if lb_mkind(es, q) > 0 { off = fs * 0.45; }
        pdf_string(es, o, images, g, q.st, s, q.ax - w - off, q.ay + base, s_color_own(es, q.st), lb_alpha(es, q));
    }
}
// Paint and display-list culling must agree on the source interval.
// Each previous continuation consumed its sheet minus both cloned edges.
fn pdf_clone_range(band: const PageBand&, ay: f64, height: f64, index: i64, top: f64, bottom: f64) -> f64, f64, f64 {
    let resume = ay + band.resume_y;
    let start = max(top, resume);
    let edges = band.before + band.after;
    let source = ay + band.resume_src + (start - resume) - (index - band.resume_page) * edges;
    let size = max(0.0, min(ay + height, bottom) - start - edges);
    return start, source, size;
}
// A row moved to a fresh sheet leaves a gap in continuous layout.
// On an early break the repeated footer follows the last row, before
// that gap. Locate the boundary in visual row order, including rowspans.
fn pdf_footer_gap(es: const Es&, band: const PageBand&, page: const PdfPage&) -> f64 {
    let id = bx_tbl(es, band.box);
    if id < 0 || band.sliced { return 0.0; }
    let table = es.tinfo[id];
    let h = page.bottom - page.top;
    let shift = ceil((page.top - es.boxes[band.box].ay) / h) * (band.before + band.after);
    let edge = page.bottom - shift - band.after;
    var lo: i64 = 0;
    var hi = table.nr;
    while lo < hi {
        let mid = (lo + hi) / 2;
        if es.boxes[es.trows[table.rows + mid]].ay < edge - 0.001 { lo = mid + 1; }
        else { hi = mid; }
    }
    if lo == 0 || lo == table.nr || es.boxes[es.trows[table.rows + lo]].ay > edge + 0.001 { return 0.0; }
    let last = es.boxes[es.trows[table.rows + lo - 1]];
    return max(0.0, edge - last.ay - last.h - table_rowspacing(es, band.box));
}

fn pdf_clip_bounds(es: const Es&, clip_id: i64) -> bool, f64, f64, f64, f64 {
    if clip_id <= 0 || clip_id >= es.clips.len { return false, -1.0e9, -1.0e9, 1.0e9, 1.0e9; }
    let cl = es.clips[clip_id];
    if cl.x0 <= -1.0e8 && cl.y0 <= -1.0e8 && cl.x1 >= 1.0e8 && cl.y1 >= 1.0e8 {
        return false, cl.x0, cl.y0, cl.x1, cl.y1;
    }
    return true, cl.x0, cl.y0, cl.x1, cl.y1;
}
fn pdf_item_clip_id(es: Es&, d: DItem) -> i64 {
    if d.k == 2 {
        let f = visible_fragment(es, d.f);
        let q = es.boxes[f.box];
        return if q.kind == BX_BLOCK && (f.k == 1 || f.st >= 0) { q.iclip } else { q.clip };
    }
    return es.boxes[d.box].clip;
}
fn pdf_emit_clip_rect(es: Es&, o: u8[>..]&, g: const PdfPage&, x0: f64, y0: f64, x1: f64, y1: f64) -> bool {
    let cx0 = max(x0, -1.0e5);
    let cy0 = max(y0, g.top - 1.0e5);
    let cx1 = min(x1, 1.0e5);
    let cy1 = min(y1, g.bottom + 1.0e5);
    if cx1 <= cx0 || cy1 <= cy0 { return false; }
    pdf_num(es, o, g.x + cx0 * g.k);
    pdf_num(es, o, g.y - (cy1 - g.top) * g.k);
    pdf_num(es, o, (cx1 - cx0) * g.k);
    pdf_num(es, o, (cy1 - cy0) * g.k);
    o.append("re W n\n");
    return true;
}
fn pdf_clipped_item(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, d: DItem, bg: bool) {
    let bounded, cx0, cy0, cx1, cy1 = pdf_clip_bounds(es, pdf_item_clip_id(es, d));
    if !bounded { pdf_item(es, o, images, g, d, bg); return; }
    if cx1 <= cx0 || cy1 <= cy0 { return; }
    var cg = g;
    if cg.has_clip {
        cg.clip_x0 = max(cg.clip_x0, cx0); cg.clip_y0 = max(cg.clip_y0, cy0);
        cg.clip_x1 = min(cg.clip_x1, cx1); cg.clip_y1 = min(cg.clip_y1, cy1);
    } else {
        cg.has_clip = true;
        cg.clip_x0 = cx0; cg.clip_y0 = cy0; cg.clip_x1 = cx1; cg.clip_y1 = cy1;
    }
    if cg.clip_x1 <= cg.clip_x0 || cg.clip_y1 <= cg.clip_y0 { return; }
    let mark = o.len;
    o.append("q ");
    if !pdf_emit_clip_rect(es, o, cg, cg.clip_x0, cg.clip_y0, cg.clip_x1, cg.clip_y1) { o.resize(mark); return; }
    let start = o.len;
    pdf_item(es, o, images, cg, d, bg);
    if o.len > start { o.append("Q\n"); } else { o.resize(mark); }
}
// Map the page clip back to source coordinates. Repeated groups are
// translated independently, so their cells, text and borders move together.
fn pdf_fragment(es: Es&, o: u8[>..]&, images: PdfImages&, page: const PdfPage&, d: DItem, bg: bool) {
    if d.k >= 3 { return; }
    let b = if d.k == 2 { es.frags[d.f].box } else { d.box };
    if b < 0 || b >= es.page_boxes.len || es.page_boxes[b].band < 0 { pdf_clipped_item(es, o, images, page, d, bg); return; }
    let info = es.page_boxes[b];
    let band = es.page_bands[info.band];
    if band.first_top >= 0.0 { pdf_clipped_item(es, o, images, page, d, bg); return; }
    let box = es.boxes[band.box];
    if box.ay >= page.bottom || box.ay + box.h <= page.top { return; }
    if band.resume_src >= 0.0 {
        let frag1_end = box.ay + band.resume_src + band.after;
        let split_doc = box.ay + band.resume_y;
        if b == band.box {
            if d.k != 2 && !is_hidden(es, box.st) {
                if page.top < frag1_end && page.bottom > box.ay {
                    pdf_decor(es, o, images, page, b, box.ax, box.ay, box.w, band.resume_src + band.after, bg);
                }
                let frag_top = max(split_doc, page.top);
                let frag_bot = min(box.ay + box.h, page.bottom);
                if frag_bot > frag_top {
                    pdf_decor(es, o, images, page, b, box.ax, frag_top, box.w, frag_bot - frag_top, bg);
                }
            }
            return;
        }
        let src_cut = box.ay + band.resume_src;
        if page.top < src_cut && page.bottom > box.ay {
            var g1 = page;
            if g1.bottom > src_cut { g1.bottom = src_cut; }
            pdf_clipped_item(es, o, images, g1, d, bg);
        }
        let start, source, size = pdf_clone_range(band, box.ay, box.h, page.index, page.top, page.bottom);
        if size > 0.0 {
            var g = page;
            g.top = source;
            g.bottom = source + size;
            g.y -= (start + band.before - page.top) * g.k;
            pdf_clipped_item(es, o, images, g, d, bg);
        }
        return;
    }
    if b == band.box {
        if band.clone && d.k != 2 && !is_hidden(es, box.st) {
            let top = max(box.ay, page.top);
            pdf_decor(es, o, images, page, b, box.ax, top, box.w, min(box.ay + box.h, page.bottom) - top, bg);
        } else { pdf_clipped_item(es, o, images, page, d, bg); }
        return;
    }
    let first = box.ay >= page.top;
    let last = box.ay + box.h <= page.bottom;
    var g = page;
    if band.sliced && ((info.group == band.head && first) || (info.group == band.foot && last)) {
        pdf_clipped_item(es, o, images, page, d, bg);
        return;
    }
    if info.group == band.head && !first {
        let inset = if band.clone { lb_bt(es, box) + lb_pt(es, box) } else { 0.0 };
        g.top = es.boxes[band.head].ay;
        g.bottom = g.top + es.boxes[band.head].h;
        g.y -= inset * g.k;
    } else if info.group == band.foot && !last {
        let inset = if band.clone { lb_bb(es, box) + lb_pb(es, box) } else { 0.0 };
        g.top = es.boxes[band.foot].ay;
        g.bottom = g.top + es.boxes[band.foot].h;
        g.y -= (page.bottom - page.top - inset - es.boxes[band.foot].h - pdf_footer_gap(es, band, page)) * g.k;
    } else {
        let h = page.bottom - page.top;
        let shift = ceil((page.top - box.ay) / h) * (band.before + band.after);
        g.top -= shift;
        g.bottom -= shift;
        if !first { g.top += band.before; g.y -= band.before * g.k; }
        if !last { g.bottom -= band.after; }
    }
    pdf_clipped_item(es, o, images, g, d, bg);
}
// Whether a transformed box actually fragments across multiple sheets.
// An unfragmented box keeps its single fragment's transform origin on every
// sheet, even when transformed ink overflows onto another page.
fn pdf_tf_box_fragmented(es: const Es&, box: i64) -> bool {
    if es.page_sheets.len == 0 { return false; }
    let x = es.boxes[box];
    if x.h <= 0.0 { return false; }
    for sheet in es.page_sheets {
        if x.ay >= sheet.top - 0.5 && x.ay + x.h <= sheet.top + sheet.h + 0.5 { return false; }
    }
    return true;
}
fn pdf_tf_chain_unfragmented(es: const Es&, unfrag: const bool[:], tf: i64) -> bool {
    var k = tf;
    while k >= 0 && k < unfrag.len {
        if !unfrag[k] { return false; }
        k = es.tforms[k].parent;
    }
    return tf >= 0;
}
fn pdf_tf_unfrag_table(es: const Es&, out: bool[>..]&) {
    out.resize(es.tforms.len, true);
    for form in es.form3 {
        if form.tf >= 0 && form.tf < out.len && pdf_tf_box_fragmented(es, form.box) {
            out[form.tf] = false;
        }
    }
}
// A transformed box can have a different transform origin on every
// sheet. Descendants outside its last fragment still use that page's
// coordinate system, with a zero-height containing fragment.
fn pdf_origins(es: Es&, g: const PdfPage&) {
    for form in es.form3 {
        if form.tf < 0 { continue; }
        let b = form.box;
        if !pdf_tf_box_fragmented(es, b) { continue; }
        let x = es.boxes[b];
        let t = es.tforms[form.tf];
        if t.g != 0.0 || t.h != 0.0 || t.w != 1.0 || (t.c == 0.0 && t.d == 1.0) { continue; }
        let start = if x.ay < g.bottom { max(x.ay, g.top) } else { g.top };
        let h = if x.ay >= g.bottom { 0.0 } else { max(0.0, min(x.ay + x.h, g.bottom) - start) };
        let _x, full = transform_origin(es, b);
        let _u, part = transform_origin(es, b, h);
        let delta = start + part - x.ay - full;
        es.tforms[form.tf].e = form.m[12] - t.c * delta;
        es.tforms[form.tf].f = form.m[13] + (1.0 - t.d) * delta;
    }
}
fn pdf_emit_tform_step(es: Es&, o: u8[>..]&, g: const PdfPage&, k: i64) {
    let t = es.tforms[k];
    let e, f = tf_map(t, 0.0, 0.0);
    let xx, xy = tf_map(t, 1.0, 0.0);
    let yx, yy = tf_map(t, 0.0, 1.0);
    let a = xx - e; let c = yx - e;
    let v = xy - f; let w = yy - f;
    let y = g.y + g.k * g.top;
    pdf_num(es, o, a); pdf_num(es, o, -v); pdf_num(es, o, -c); pdf_num(es, o, w);
    pdf_num(es, o, (1.0 - a) * g.x + c * y + g.k * e);
    pdf_num(es, o, (1.0 - w) * y + v * g.x - g.k * f);
    o.append("cm\n");
}
// Conjugate the CSS matrix by the CSS-to-PDF change of coordinates.
fn pdf_transformed(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, d: DItem, bg: bool, unfrag: const bool[:]) {
    if d.k >= 3 { return; }
    let b = if d.k == 2 { es.frags[d.f].box } else { d.box };
    let i = bx_tf(es, b);
    if i < 0 { pdf_fragment(es, o, images, g, d, bg); return; }
    var tg = g;
    if pdf_tf_chain_unfragmented(es, unfrag, i) {
        let span = pdf_span(es, d);
        let lo = min(g.top, span[0] - 10.0);
        let hi = max(g.bottom, span[1] + 10.0);
        tg.top = lo;
        tg.bottom = hi;
        tg.y = g.y + g.k * (g.top - lo);
    }
    var clipped = false;
    var k = i;
    while k >= 0 {
        let bounded, _x0, _y0, _x1, _y1 = pdf_clip_bounds(es, es.tforms[k].clip);
        if bounded { clipped = true; break; }
        k = es.tforms[k].parent;
    }
    let mark = o.len;
    if !clipped {
        let e, f = tf_out(es, i, 0.0, 0.0);
        let xx, xy = tf_out(es, i, 1.0, 0.0);
        let yx, yy = tf_out(es, i, 0.0, 1.0);
        let a = xx - e; let c = yx - e;
        let v = xy - f; let w = yy - f;
        let y = g.y + g.k * g.top;
        // A very large scale can put even the PDF matrix translation
        // outside the reader's numeric range. Cut solid fills to the sheet
        // in page coordinates before serializing them.
        let dx = (1.0 - a) * g.x + c * y + g.k * e;
        let dy = (1.0 - w) * y + v * g.x - g.k * f;
        if d.k != 2 && c == 0.0 && v == 0.0 && max(max(abs(a), abs(w)), max(abs(dx), abs(dy))) > 32767.0 &&
            pdf_tf_chain_unfragmented(es, unfrag, i) && (b >= es.page_boxes.len || es.page_boxes[b].band < 0) {
            let q = es.boxes[b];
            if q.kind == BX_BLOCK && !q.anon && q.ctl != CT_GENERATED && lb_marker(es, q) < 0 && lb_mkind(es, q) != MARK_IMAGE &&
                lb_sl_n(es, q) == 0 && lb_bt(es, q) + lb_bb(es, q) + lb_bl(es, q) + lb_br(es, q) == 0.0 &&
                sv(es, q.st, X_BACKGROUND_IMAGE).k != CV_STR && sv(es, q.st, X_MASK_IMAGE).k != CV_STR {
                if bg && b != es.root_box && b != g.canvas && !is_hidden(es, q.st) {
                    let r = pdf_tf_rect(es, d, i, Rect { x: q.ax, y: q.ay, w: q.w, h: q.h });
                    pdf_rect(es, o, g, max(0.0, r.x), r.y, min(g.width, r.x + r.w), r.y + r.h, s_color(es, q.st, X_BACKGROUND_COLOR), lb_alpha(es, q));
                }
                return;
            }
        }
        o.append("q ");
        pdf_num(es, o, a); pdf_num(es, o, -v); pdf_num(es, o, -c); pdf_num(es, o, w);
        pdf_num(es, o, dx); pdf_num(es, o, dy);
        o.append("cm\n");
        let start = o.len;
        pdf_fragment(es, o, images, tg, d, bg);
        if o.len > start { o.append("Q\n"); } else { o.resize(mark); }
        return;
    }
    var chain: i64[>..] = [];
    k = i;
    while k >= 0 { chain.push(k); k = es.tforms[k].parent; }
    // The entire chain shares one save. Each clip stays in effect through the child transforms.
    o.append("q\n");
    var idx = chain.len - 1;
    while idx >= 0 {
        let step = chain[idx];
        let bounded, cx0, cy0, cx1, cy1 = pdf_clip_bounds(es, es.tforms[step].clip);
        if bounded {
            if !pdf_emit_clip_rect(es, o, g, cx0, cy0, cx1, cy1) { o.resize(mark); return; }
        }
        pdf_emit_tform_step(es, o, g, step);
        idx -= 1;
    }
    let start = o.len;
    pdf_fragment(es, o, images, tg, d, bg);
    if o.len > start {
        o.append("Q\n");
    } else {
        o.resize(mark);
    }
}
fn pdf_obj(o: u8[>..]&, at: i64[>..]&) { at.push(o.len); push_int(o, at.len); o.append(" 0 obj\n"); }
fn pdf_font(o: u8[>..]&, i: i64) {
    let v = i % 4;
    if i < 4 { if v == 0 { o.append("Helvetica"); } else if v == 1 { o.append("Helvetica-Bold"); } else if v == 2 { o.append("Helvetica-Oblique"); } else { o.append("Helvetica-BoldOblique"); } }
    else if i < 8 { if v == 0 { o.append("Times-Roman"); } else if v == 1 { o.append("Times-Bold"); } else if v == 2 { o.append("Times-Italic"); } else { o.append("Times-BoldItalic"); } }
    else { if v == 0 { o.append("Courier"); } else if v == 1 { o.append("Courier-Bold"); } else if v == 2 { o.append("Courier-Oblique"); } else { o.append("Courier-BoldOblique"); } }
}
const PMS_NONE: i64 = 0;
const PMS_CLAMP: i64 = 1;
const PMS_ADD: i64 = 2;

fn pdf_apply_safety(es: Es&, style: PdfStyle&, raw: i64, rank: i64, inherited: i64) {
    if raw < 0 || rank < style.safety_rank { return; }
    let v = es.strs[raw];
    let m = es.vt.len;
    css_tokens(es, v.start, v.start + v.len);
    let n = es.vt.len - m;
    var out: i64 = -1;
    if n == 1 && es.vt[m].t == VT_IDENT {
        let s = es.vt[m].s;
        if s == W_NONE || s == W_INITIAL || s == W_UNSET { out = PMS_NONE; }
        else if s == W_INHERIT { out = inherited; }
        else if str_eq_ascii(es, s, "clamp") { out = PMS_CLAMP; }
        else if str_eq_ascii(es, s, "add") { out = PMS_ADD; }
    }
    es.vt.resize(m);
    if out >= 0 { style.safety = out; style.safety_rank = rank; }
}

// The page box is in CSS px until fitting it to the output paper. Margin
// percentages depend on the winning size, even if it was declared later.
struct PdfStyle {
    width: f64, height: f64, rotate: i64 = 0, safety: i64 = 0,
    values: CVal[NX], priority: i64[NX],
    size_rank: i64 = 0, rotate_rank: i64 = 0, safety_rank: i64 = 0, fs: f64 = 16.0,
}
struct PdfDecl { d: CssDecl, rank: i64 }
fn pdf_paper_name(es: const Es&, name: i64) -> f64, f64 {
    let mm = 96.0 / 25.4;
    if str_eq_ascii(es, name, "a5") { return 148.0 * mm, 210.0 * mm; }
    if str_eq_ascii(es, name, "a4") { return 210.0 * mm, 297.0 * mm; }
    if str_eq_ascii(es, name, "a3") { return 297.0 * mm, 420.0 * mm; }
    if str_eq_ascii(es, name, "b5") { return 176.0 * mm, 250.0 * mm; }
    if str_eq_ascii(es, name, "b4") { return 250.0 * mm, 353.0 * mm; }
    if str_eq_ascii(es, name, "jis-b5") { return 182.0 * mm, 257.0 * mm; }
    if str_eq_ascii(es, name, "jis-b4") { return 257.0 * mm, 364.0 * mm; }
    if str_eq_ascii(es, name, "letter") { return 816.0, 1056.0; }
    if str_eq_ascii(es, name, "legal") { return 816.0, 1344.0; }
    if str_eq_ascii(es, name, "ledger") { return 1056.0, 1632.0; }
    return 0.0, 0.0;
}
fn pdf_size(es: Es&, m: i64, n: i64, pw: f64, ph: f64) -> f64, f64 {
    if n < 1 || n > 2 { return 0.0, 0.0; }
    let a = es.vt[m];
    if a.t != VT_IDENT {
        let w, wok = css_media_num(es, m, 1, FK_LEN);
        let h, hok = css_media_num(es, m + n - 1, 1, FK_LEN);
        if wok && hok { return w, h; }
        return 0.0, 0.0;
    }
    if n == 1 && (a.s == W_AUTO || a.s == W_INITIAL || a.s == W_UNSET) { return pw, ph; }
    var direction: i64 = 0;
    var sheet: i64 = -1;
    for i in m..m + n {
        let t = es.vt[i];
        if t.t != VT_IDENT { return 0.0, 0.0; }
        if str_eq_ascii(es, t.s, "portrait") || str_eq_ascii(es, t.s, "landscape") {
            if direction != 0 { return 0.0, 0.0; }
            direction = if str_eq_ascii(es, t.s, "landscape") { 1 } else { -1 };
        } else {
            if sheet >= 0 { return 0.0, 0.0; }
            sheet = t.s;
        }
    }
    if sheet < 0 {
        if direction > 0 { return max(pw, ph), min(pw, ph); }
        return min(pw, ph), max(pw, ph);
    }
    let w, h = pdf_paper_name(es, sheet);
    if direction > 0 { return h, w; }
    return w, h;
}
fn pdf_descriptor(es: Es&, page: PdfStyle&, key: i64, m: i64, n: i64, rank: i64, pw: f64, ph: f64) {
    if n < 1 || n > 2 { return; }
    if str_eq_ascii(es, key, "size") {
        if rank < page.size_rank { return; }
        let w, h = pdf_size(es, m, n, pw, ph);
        if w >= 1.0 && h >= 1.0 && w <= 1000000.0 && h <= 1000000.0 {
            page.width = w; page.height = h; page.size_rank = rank;
        }
        return;
    }
    if str_eq_ascii(es, key, "page-orientation") {
        if n != 1 || es.vt[m].t != VT_IDENT || rank < page.rotate_rank { return; }
        let s = es.vt[m].s;
        if str_eq_ascii(es, s, "rotate-left") { page.rotate = 270; }
        else if str_eq_ascii(es, s, "rotate-right") { page.rotate = 90; }
        else if str_eq_ascii(es, s, "upright") { page.rotate = 0; }
        else { return; }
        page.rotate_rank = rank;
        return;
    }
}
fn pdf_decl_rank(d: CssDecl, layer: i64, specificity: i64) -> i64 {
    return (if d.imp { 10000 - layer } else { 1 + layer }) * 131072 + specificity;
}
// Use ordinary expanded CSS declarations, but keep the winners separate
// from the document root. Page styles never cascade back to its children.
fn pdf_collect(page: PdfStyle&, rules: PdfDecl[>..]&, d: CssDecl, layer: i64, specificity: i64) {
    let rank = pdf_decl_rank(d, layer, specificity);
    if d.prop == X_WRITING_MODE || d.prop == X_DIRECTION || d.prop == X_FONT_SIZE {
        if rank >= page.priority[d.prop] {
            page.values[d.prop] = d.v;
            page.priority[d.prop] = rank;
        }
    } else { rules.push(PdfDecl { d: d, rank: rank }); }
}
fn pdf_value(es: const Es&, page: const PdfStyle&, p: i64) -> CVal {
    let v = page.values[p];
    if page.priority[p] != 0 && (v.k != CV_KW || (v.s != W_INITIAL && v.s != W_INHERIT && v.s != W_UNSET)) { return v; }
    if es.root_st >= 0 && (v.s == W_INHERIT || v.s != W_INITIAL && es.css_inh[p]) { return sv(es, es.root_st, p); }
    return es.css_init[p];
}
fn pdf_ink(es: Es&, page: const PdfStyle&, p: i64, current: i64) -> i64 {
    let v = pdf_value(es, page, p);
    if v.k == CV_COLOR { return cv_rgba(v); }
    if v.k == CV_STR && es.root_st >= 0 { return col_text(es, v.s, current, es.root_st); }
    if v.k == CV_KW && (v.s == W_CURRENTCOLOR || v.s == W_AUTO) { return current; }
    return 0;
}
fn pdf_length(es: Es&, page: const PdfStyle&, p: i64, basis: f64, fallback: f64) -> f64 {
    if page.priority[p] == 0 { return fallback; }
    let v = pdf_value(es, page, p);
    if v.k == CV_LEN { return css_in_range(v.a); }
    if v.k == CV_DIM && v.s == U_PCT { return css_in_range(basis * v.a / 100.0); }
    es.cx_st = -1; es.cx_node = -1; es.cx_lh = -1; es.cx_zoom = 1.0;
    if v.k == CV_CALC { return css_calc(es, v.s, page.fs, basis); }
    if v.k == CV_DIM { return css_in_range(css_abs_px(es, v.a, v.s, page.fs)); }
    return if v.k == CV_KW && v.s == W_AUTO && p >= X_MARGIN_TOP && p <= X_MARGIN_LEFT { 0.0 } else { fallback };
}
fn pdf_line_width(es: Es&, page: const PdfStyle&, style: i64, width: i64) -> f64 {
    let kind = pdf_value(es, page, style).s;
    if kind == W_NONE || kind == W_HIDDEN || page.priority[style] == 0 { return 0.0; }
    return max(0.0, pdf_length(es, page, width, 0.0, 3.0));
}
// A page selector list uses the strongest matching selector. The three
// specificity components count page names, first/blank and left/right.
fn pdf_selector(es: Es&, selector: i64, name: i64, index: i64) -> i64 {
    if selector < 0 { return 0; }
    let text = es.strs[selector];
    var sp = SelP { pos: text.start, end: text.start + text.len };
    let left = (index % 2 == 0) == es.page_settings.first_left;
    var best = -1;
    loop {
        sp_ws(es, sp);
        let id = sp_ident(es, sp, false);
        var ok = id < 0 || id == name;
        var first = 0;
        var side = 0;
        while sp_unit(es, sp, 0) == ':' {
            sp.pos += 1;
            let pseudo = sp_ident(es, sp, true);
            if pseudo < 0 { return -1; }
            if str_eq_ascii(es, pseudo, "first") { ok = ok && index == 0; first += 1; }
            else if str_eq_ascii(es, pseudo, "blank") { ok = false; first += 1; }
            else if str_eq_ascii(es, pseudo, "left") { ok = ok && left; side += 1; }
            else if str_eq_ascii(es, pseudo, "right") { ok = ok && !left; side += 1; }
            else { return -1; }
        }
        if id < 0 && first + side == 0 { return -1; }
        if ok { best = max(best, (if id < 0 { 0 } else { 65536 }) + min(first, 255) * 256 + min(side, 255)); }
        sp_ws(es, sp);
        if sp.pos == sp.end { return best; }
        if sp_unit(es, sp, 0) != ',' { return -1; }
        sp.pos += 1;
    }
}
recursive fn pdf_paper(es: Es&, p: Val) -> PrintSettings {
    var paper_w = param_num(es, p, "paperWidth", 8.5) * 96.0;
    var paper_h = param_num(es, p, "paperHeight", 11.0) * 96.0;
    if truthy(es, param(es, p, "landscape")) { let t = paper_w; paper_w = paper_h; paper_h = t; }
    let safe_cm = param_num(es, p, "safePrintableInset", 0.0);
    let safe_inset = if safe_cm > 0.0 && safe_cm < 1.0e9 { safe_cm * 96.0 / 2.54 } else { 0.0 };
    return PrintSettings { width: paper_w, height: paper_h, scale: param_num(es, p, "scale", 1.0),
        prefer: truthy(es, param(es, p, "preferCSSPageSize")),
        left: param_num(es, p, "marginLeft", 0.4) * 96.0,
        right: param_num(es, p, "marginRight", 0.4) * 96.0,
        top: param_num(es, p, "marginTop", 0.4) * 96.0,
        bottom: param_num(es, p, "marginBottom", 0.4) * 96.0,
        safe_inset: safe_inset, shrink: param_true(es, p, "shrinkToFit") };
}

// Discover images before the synchronous PDF pass, using the same print
// media dimensions. Named sheets do not have a DOM style of their own.
fn pdf_rendered(es: Es&, n: i64) -> bool {
    if n < 0 || !node_connected(es, n) { return false; }
    let st = es.nodes[n].style;
    if st < 0 { return false; }
    let d = s_kw(es, st, X_DISPLAY);
    if d == W_NONE || d == W_CONTENTS { return false; }
    var cur = n;
    var p = flat_up(es, n);
    while p >= 0 {
        if es.nodes[p].kind == NK_ELEMENT {
            if nd_shadow(es, p) >= 0 && es.nodes[cur].parent == p && slot_of(es, cur) < 0 { return false; }
            if es.nodes[p].ns == 0 && (es.nodes[p].name == A_CANVAS || es.nodes[p].name == A_VIDEO || es.nodes[p].name == A_AUDIO || es.nodes[p].name == A_IFRAME || es.nodes[p].name == A_FRAME || es.nodes[p].name == A_TEXTAREA) { return false; }
            if es.nodes[cur].ns == 0 && es.nodes[p].ns == 1 && !str_eq_ascii(es, es.nodes[p].name, "foreignObject") { return false; }
            let pst = es.nodes[p].style;
            if pst < 0 || s_kw(es, pst, X_DISPLAY) == W_NONE { return false; }
            if hides_inside(es, p, false) { return false; }
        }
        cur = p;
        p = flat_up(es, p);
    }
    return true;
}

recursive fn pdf_wants(es: Es&, p: Val, shown: Val) {
    let settings = pdf_paper(es, p);
    if settings.scale <= 0.0 || settings.width <= 0.0 || settings.height <= 0.0 {
        if shown.k == VK_OBJ && es.objs[shown.r].cls == OC_ARRAY {
            for i in es.objs[shown.r].el_len { el_set(es, shown.r, i, v_null()); }
        }
        return;
    }
    let w, h = paper_view(settings);
    let realm = es.shown;
    let old = es.print; let vw = es.vw; let vh = es.vh; let hidden = es.realms[realm].frame_hidden;
    es.print = true; es.vw = w; es.vh = h; es.realms[realm].frame_hidden = false;
    dom_touch(es);
    style_update(es);
    if shown.k == VK_OBJ && es.objs[shown.r].cls == OC_ARRAY {
        for i in es.objs[shown.r].el_len {
            let v = el_get(es, shown.r, i);
            if !pdf_rendered(es, node_of(es, v)) { el_set(es, shown.r, i, v_null()); }
        }
    }
    let want_bg = param_true(es, p, "printBackground");
    if want_bg {
        var page = PdfStyle { width: w, height: h, values: [CVal {}; NX], priority: [0; NX] };
        var rules: PdfDecl[>..] = [];
        pdf_declarations(es, page, rules, -1, -1);
        for rule in rules {
            let d = rule.d;
            if d.prop == X_BACKGROUND_IMAGE && d.v.k == CV_STR { css_want(es, d.v.s, d.v.source); }
        }
    }
    var margins = PdfMargins {};
    pdf_margin_rules(es, margins);
    for m in margins.decls {
        let d = m.d;
        if d.prop == X_CONTENT && d.v.k == CV_STR { css_want(es, d.v.s, d.v.source); }
        else if want_bg && d.prop == X_BACKGROUND_IMAGE && d.v.k == CV_STR { css_want(es, d.v.s, d.v.source); }
    }
    pdf_margin_want_fonts(es, margins, w, h);
    es.print = old; es.vw = vw; es.vh = vh; es.realms[realm].frame_hidden = hidden;
    dom_touch(es);
}

fn pdf_declarations(es: Es&, page: PdfStyle&, rules: PdfDecl[>..]&, name: i64, index: i64) {
    for i in es.named_use.len {
        let rule = es.named_rules[es.named_use[i]];
        if !rule.page || es.named_roots[i] != es.doc { continue; }
        let specificity = if index < 0 { 0 } else { pdf_selector(es, rule.name, name, index) };
        if specificity < 0 { continue; }
        let layer = css_layer_at(es, rule.layer);
        let range = css_inline(es, rule.body);
        let start = range / 65536;
        for j in start..start + range % 65536 {
            let d = es.decls[j];
            if d.prop != -3 { pdf_collect(page, rules, d, layer, specificity); continue; }
            if es.root_st < 0 { continue; }
            let old = es.sub_node;
            es.sub_node = es.styles[es.root_st].node;
            let resolved = css_subst_decl(es, d, es.styles[es.root_st].vars);
            es.sub_node = old;
            if resolved < 0 { continue; }
            let v = es.strs[resolved];
            let mark = es.decls.len;
            css_decl(es, d.name, v.start, v.start + v.len, d.imp);
            for k in mark..es.decls.len { pdf_collect(page, rules, es.decls[k], layer, specificity); }
            es.decls.resize(mark);
        }
    }
}

fn pdf_style(es: Es&, pw: f64, ph: f64, name: i64, index: i64) -> PdfStyle {
    var page = PdfStyle { width: pw, height: ph, values: [CVal {}; NX], priority: [0; NX] };
    var rules: PdfDecl[>..] = [];
    pdf_declarations(es, page, rules, name, index);
    let mode = pdf_value(es, page, X_WRITING_MODE).s;
    let rtl = pdf_value(es, page, X_DIRECTION).s == W_RTL;
    if es.root_st >= 0 { page.fs = s_fs(es, es.root_st); }
    page.fs = pdf_length(es, page, X_FONT_SIZE, page.fs, page.fs);
    for rule in rules {
        let d = rule.d;
        if d.prop == -4 && str_eq_ascii(es, d.name, "page-margin-safety") {
            pdf_apply_safety(es, page, d.v.s, rule.rank, PMS_NONE);
        } else if d.prop == -4 && (str_eq_ascii(es, d.name, "size") || str_eq_ascii(es, d.name, "page-orientation")) {
            let v = es.strs[d.v.s];
            let m = es.vt.len;
            css_tokens(es, v.start, v.start + v.len);
            pdf_descriptor(es, page, d.name, m, es.vt.len - m, rule.rank, pw, ph);
            es.vt.resize(m);
        } else if d.prop >= 0 && d.prop < NX {
            let p = if d.flow { flow_prop_for(d.prop, mode, rtl) } else { d.prop as i64 };
            if rule.rank >= page.priority[p] {
                page.values[p] = d.v;
                page.priority[p] = rule.rank;
            }
        }
    }
    return page;
}

// With a specified page area, auto margins absorb remaining space (which may
// be negative when the page area exceeds the sheet). Apply page-margin-safety
// against the printer's unprintable inset along both outer sheet edges.
fn pdf_axis(es: Es&, page: const PdfStyle&, axis: i64, area: f64, edges: f64, m: f64[4]&, safe: f64) -> f64 {
    let paper = if axis == 0 { page.height } else { page.width };
    let a = axis; let b = axis + 2;
    let auto_a = page.priority[X_MARGIN_TOP + a] > 0 && pdf_value(es, page, X_MARGIN_TOP + a).s == W_AUTO;
    let auto_b = page.priority[X_MARGIN_TOP + b] > 0 && pdf_value(es, page, X_MARGIN_TOP + b).s == W_AUTO;
    if safe > 0.0 && page.safety != PMS_NONE {
        if area < 0.0 || !auto_a {
            if page.safety == PMS_ADD { m[a] += safe; } else { m[a] = max(m[a], safe); }
        }
        if area < 0.0 || !auto_b {
            if page.safety == PMS_ADD { m[b] += safe; } else { m[b] = max(m[b], safe); }
        }
    }
    if area < 0.0 { return paper; }
    let used = area + edges + m[a] + m[b];
    let room = paper - used;
    if auto_a && auto_b { m[a] = room * 0.5; m[b] = room * 0.5; }
    else if auto_a { m[a] = room; }
    else if auto_b { m[b] = room; }
    if safe > 0.0 && page.safety != PMS_NONE {
        if auto_a {
            if page.safety == PMS_ADD { m[a] += safe; } else { m[a] = max(m[a], safe); }
        }
        if auto_b {
            if page.safety == PMS_ADD { m[b] += safe; } else { m[b] = max(m[b], safe); }
        }
    }
    return area + edges + m[a] + m[b];
}

const PDF_BG_PROPS: i64[5] = [X_BACKGROUND_IMAGE, X_BACKGROUND_POSITION, X_BACKGROUND_SIZE, X_BACKGROUND_REPEAT, X_BACKGROUND_ORIGIN];
fn pdf_sheet(es: Es&, name: i64, index: i64, top: f64) -> PrintSheet {
    // Beyond :first, equal names on the same side share a cascade.
    // Avoid parsing the same declarations for every sheet of a long job.
    if index >= 3 && index - 2 < es.page_sheets.len && es.page_sheets[index - 2].name == name {
        var same = es.page_sheets[index - 2];
        same.top = top;
        return same;
    }
    let settings = es.page_settings;
    var paper_w = settings.width;
    var paper_h = settings.height;
    let scale = settings.scale;
    let prefer = settings.prefer;
    let saved_vw = es.vw;
    let saved_vh = es.vh;
    if paper_w > 0.0 && paper_h > 0.0 {
        es.vw = paper_w;
        es.vh = paper_h;
    }
    var page = pdf_style(es, paper_w, paper_h, name, index);
    var frame = PrintFrame {};
    let current = pdf_ink(es, page, X_COLOR, if es.root_st >= 0 { s_color_own(es, es.root_st) } else { 0x000000ff });
    frame.current = current;
    frame.fs = page.fs;
    frame.background = pdf_ink(es, page, X_BACKGROUND_COLOR, current);
    for i in 5 { frame.layers[i] = pdf_value(es, page, PDF_BG_PROPS[i]); }
    frame.outline = pdf_line_width(es, page, X_OUTLINE_STYLE, X_OUTLINE_WIDTH);
    let offset = pdf_value(es, page, X_OUTLINE_OFFSET);
    frame.offset = if offset.k == CV_KW && offset.s == W_INSET { -frame.outline } else { pdf_length(es, page, X_OUTLINE_OFFSET, 0.0, 0.0) };
    frame.ink = pdf_ink(es, page, X_OUTLINE_COLOR, current);
    var m = [settings.top, settings.right, settings.bottom, settings.left];
    var edge = [0.0; 4];
    for i in 4 {
        let basis = if i % 2 == 0 { page.height } else { page.width };
        m[i] = pdf_length(es, page, X_MARGIN_TOP + i, basis, m[i]);
        frame.padding[i] = max(0.0, pdf_length(es, page, X_PADDING_TOP + i, basis, 0.0));
        frame.border[i] = pdf_line_width(es, page, X_BORDER_TOP_STYLE + i, X_BORDER_TOP_WIDTH + i);
        frame.dotted[i] = pdf_value(es, page, X_BORDER_TOP_STYLE + i).s == W_DOTTED;
        frame.color[i] = pdf_ink(es, page, X_BORDER_TOP_COLOR + i, current);
        edge[i] = frame.padding[i] + frame.border[i];
    }
    let width = pdf_length(es, page, X_WIDTH, page.width, -1.0);
    let height = pdf_length(es, page, X_HEIGHT, page.height, -1.0);
    es.vw = saved_vw;
    es.vh = saved_vh;
    // A simulated printer inset cannot consume the entire sheet, even
    // when a definite area would otherwise enlarge it to fit the inset.
    let no_printable_area = page.safety != PMS_NONE && settings.safe_inset * 2.0 >= min(page.width, page.height);
    page.width = pdf_axis(es, page, 1, width, edge[1] + edge[3], m, settings.safe_inset);
    page.height = pdf_axis(es, page, 0, height, edge[0] + edge[2], m, settings.safe_inset);
    var left = m[3] + edge[3]; var right = m[1] + edge[1];
    var top_margin = m[0] + edge[0]; var bottom = m[2] + edge[2];
    // If CSS leaves no printable area, Chromium retries with the
    // requested paper and margins. Reject unusable API settings below.
    // Explicit negative margins can also collapse the sheet itself.
    if no_printable_area || page.width < 1.0 || page.height < 1.0 ||
        page.width <= left + right || page.height <= top_margin + bottom {
        page.width = paper_w; page.height = paper_h; page.rotate = 0; frame = PrintFrame {};
        left = settings.left; right = settings.right; top_margin = settings.top; bottom = settings.bottom;
    }
    let w = (page.width - left - right) / scale;
    let h = (page.height - top_margin - bottom) / scale;
    if w < 1.0 || h < 1.0 { es.page_settings.invalid = true; }
    // With fixed output paper, preserve CSS page breaks. Centre a smaller
    // sheet or shrink an oversized one uniformly, matching print preview.
    if prefer { paper_w = page.width; paper_h = page.height; }
    else if (paper_w > paper_h) != (page.width > page.height) {
        let t = paper_w; paper_w = paper_h; paper_h = t;
    }
    let fit = min(1.0, min(paper_w / page.width, paper_h / page.height));
    let pw = paper_w * 0.75; let ph = paper_h * 0.75;
    let k = 0.75 * scale * fit;
    let ml = 0.75 * ((paper_w - page.width * fit) * 0.5 + left * fit);
    let inset = (paper_h - page.height * fit) * 0.5;
    let mt = 0.75 * (inset + top_margin * fit);
    let mb = 0.75 * (inset + bottom * fit);
    // Visibility suppresses the page decorations but keeps their geometry.
    // The document itself has an independent visibility cascade.
    let visibility = pdf_value(es, page, X_VISIBILITY).s;
    if visibility == W_HIDDEN || visibility == W_COLLAPSE {
        frame.hidden = true;
    }
    frame.inset_x = 0.375 * (paper_w - page.width * fit);
    frame.inset_y = 0.375 * (paper_h - page.height * fit);
    for i in 4 {
        frame.border[i] *= 0.75 * fit;
        frame.padding[i] *= 0.75 * fit;
    }
    frame.outline *= 0.75 * fit; frame.offset *= 0.75 * fit;
    let restart, step = pdf_page_counter(es, page);
    let counters = PrintCounterStyle { reset: pdf_value(es, page, X_COUNTER_RESET),
        increment: pdf_value(es, page, X_COUNTER_INCREMENT), assigned: pdf_value(es, page, X_COUNTER_SET) };
    return PrintSheet { frame: frame, counters: counters, page_restart: restart, page_step: step, name: name, top: top, w: max(1.0, w), h: max(1.0, h),
        pw: pw, ph: ph, k: k, ml: ml, mt: mt, mb: mb, rotate: page.rotate };
}

// A propagated canvas gradient spans the strip of sheets before it
// fragments. Sample axis-aligned gradients at CSS pixel centers and
// coalesce equal colors into vector rectangles. Bound the number of
// intervals on unusually large sheets.
fn pdf_canvas_gradient(es: Es&, o: u8[>..]&, g: const PdfPage&, page: const PrintSheet&, st: i64,
    strip_width: f64, strip_x: f64, left: f64, top: f64, right: f64, bottom: f64) {
    let v = sv(es, st, X_BACKGROUND_IMAGE);
    if v.k != CV_STR { return; }
    let text = es.strs[v.s];
    let mark = es.vt.len;
    css_tokens(es, text.start, text.start + text.len);
    if es.vt.len != mark + 1 { es.vt.resize(mark); return; }
    let tok = es.vt[mark];
    es.vt.resize(mark);
    if tok.t != VT_FUNC || !is_gradient(es, tok.s) || tok.hi <= tok.lo { return; }
    let vertical = es.boxes[es.root_box].vertical_stack;
    let last = es.page_sheets[es.page_sheets.len - 1];
    let width = if vertical { strip_width } else { page.w };
    let height = if vertical { page.h } else { last.top + last.h };
    let scale = es.p_s;
    es.p_s = 1.0;
    let gr = grad_parse(es, tok, width, height, st);
    es.p_s = scale;
    if gr.k != 0 || es.gstops.len == 0 { return; }
    let across = abs_f(gr.dy * height) < 0.000001;
    if !across && abs_f(gr.dx * width) >= 0.000001 { return; }
    let x = if vertical { strip_x } else { 0.0 };
    let y = if vertical { 0.0 } else { page.top };
    let n = min(1024.0, ceil_f(if across { page.w } else { page.h })) as! i64;
    var start = 0.0;
    var color = -1;
    for i in 0..n + 1 {
        let t = (i as f64 + 0.5) / (n as f64);
        let sample = if i == n { -1 } else { grad_at(es, gr, x + page.w * t, y + page.h * t) };
        if sample == color { continue; }
        let end = (i as f64) / (n as f64);
        if i > 0 {
            if across {
                pdf_rect(es, o, g, left + start * (right - left), top, left + end * (right - left), bottom, color, 1.0);
            } else {
                pdf_rect(es, o, g, left, top + start * (bottom - top), right, top + end * (bottom - top), color, 1.0);
            }
        }
        color = sample;
        start = end;
    }
}

// Paint in sheet coordinates before clipping the document to its page
// area. The page background covers the margins. The document canvas
// extends only through the padding.
fn pdf_frame_bg(es: Es&, o: u8[>..]&, images: PdfImages&, page: const PrintSheet&, bg: bool) {
    let f = page.frame;
    let g = PdfPage { x: 0.0, y: page.ph, top: 0.0, bottom: page.ph, k: 1.0 };
    if bg && !f.hidden {
        pdf_rect(es, o, g, f.inset_x, f.inset_y, page.pw - f.inset_x, page.ph - f.inset_y, f.background, 1.0);
    }
    let left = page.ml - f.padding[3];
    let right = page.ml + page.w * page.k + f.padding[1];
    let top = page.mt - f.padding[0];
    let bottom = page.ph - page.mb + f.padding[2];
    if bg && !f.hidden && f.layers[0].k == CV_STR {
        // The page box has no DOM node. Give it a temporary computed style
        // so the normal layer painter can resolve its size and repeat lists.
        let st = es.styles.len;
        let at = es.cvals.len;
        var style = es.styles[es.root_st]; style.values = at as i32;
        es.styles.push(style);
        for i in NX { es.cvals.push(es.css_init[i]); }
        for i in 5 { es.cvals[at + PDF_BG_PROPS[i]] = f.layers[i]; }
        es.cvals[at + X_FONT_SIZE] = sv(es, es.root_st, X_FONT_SIZE);
        let k = page.k / es.page_settings.scale;
        let sheet = PdfPage { width: page.pw / k, x: 0.0, y: page.ph, k: k, top: 0.0, bottom: page.ph / k };
        let r = Rect { x: f.inset_x / k, y: f.inset_y / k, w: (page.pw - 2.0 * f.inset_x) / k, h: (page.ph - 2.0 * f.inset_y) / k };
        let padding = Rect { x: left / k, y: top / k, w: (right - left) / k, h: (bottom - top) / k };
        let border = Rect { x: (left - f.border[3]) / k, y: (top - f.border[0]) / k,
            w: padding.w + (f.border[1] + f.border[3]) / k, h: padding.h + (f.border[0] + f.border[2]) / k };
        let content = Rect { x: page.ml / k, y: page.mt / k, w: page.w * page.k / k, h: page.h * page.k / k };
        pdf_art(es, o, images, sheet, PDF_SHEET, -1, r, [border, padding, content], st, 1.0);
        es.cvals.resize(at); es.styles.resize(st);
    }
}

fn pdf_frame(es: Es&, o: u8[>..]&, images: PdfImages&, page: const PrintSheet&, canvas: i64, bg: bool, strip_width: f64, strip_x: f64, page_bg: bool = true) {
    if page_bg { pdf_frame_bg(es, o, images, page, bg); }
    let f = page.frame;
    let g = PdfPage { x: 0.0, y: page.ph, top: 0.0, bottom: page.ph, k: 1.0 };
    let left = page.ml - f.padding[3];
    let right = page.ml + page.w * page.k + f.padding[1];
    let top = page.mt - f.padding[0];
    let bottom = page.ph - page.mb + f.padding[2];
    if canvas >= 0 {
        let color = s_color(es, es.boxes[canvas].st, X_BACKGROUND_COLOR);
        pdf_rect(es, o, g, left, top, right, bottom, color, 1.0);
        let st = es.boxes[canvas].st;
        if sv(es, st, X_BACKGROUND_IMAGE).k == CV_STR {
            let mark = o.len;
            pdf_canvas_gradient(es, o, g, page, st, strip_width, strip_x, left, top, right, bottom);
            if o.len == mark {
                let k = page.k;
                let width = (right - left) / k;
                let height = (bottom - top) / k;
                let sheet = PdfPage { width: width, x: left, y: page.ph - top, k: k, top: 0.0, bottom: height };
                let r = Rect { x: 0.0, y: 0.0, w: width, h: height };
                let last = es.page_sheets[es.page_sheets.len - 1];
                let vertical = es.boxes[es.root_box].vertical_stack;
                var area = r;
                if vertical { area.x = -strip_x; area.w = strip_width; }
                else { area.y = -page.top; area.h = last.top + last.h; }
                pdf_art(es, o, images, sheet, PDF_CANVAS, canvas, r, [area; 3], st, 1.0);
            }
        }
    }
    if f.hidden { return; }
    let x0 = left - f.border[3]; let x1 = right + f.border[1];
    let y0 = top - f.border[0]; let y1 = bottom + f.border[2];
    pdf_edge(es, o, g, x0, y0, x1, top, f.color[0], 1.0, f.dotted[0]);
    pdf_edge(es, o, g, right, y0, x1, y1, f.color[1], 1.0, f.dotted[1]);
    pdf_edge(es, o, g, x0, bottom, x1, y1, f.color[2], 1.0, f.dotted[2]);
    pdf_edge(es, o, g, x0, y0, left, y1, f.color[3], 1.0, f.dotted[3]);
    if f.outline > 0.0 {
        let d = f.offset + f.outline;
        pdf_rect(es, o, g, x0 - d, y0 - d, x1 + d, y0 - f.offset, f.ink, 1.0);
        pdf_rect(es, o, g, x0 - d, y1 + f.offset, x1 + d, y1 + d, f.ink, 1.0);
        pdf_rect(es, o, g, x0 - d, y0 - d, x0 - f.offset, y1 + d, f.ink, 1.0);
        pdf_rect(es, o, g, x1 + f.offset, y0 - d, x1 + d, y1 + d, f.ink, 1.0);
    }
}

// Which items each sheet shows, in paint order: at[i]..at[i + 1] for sheet
// i. This only needs to be close. Painting clips an item to the sheet, but
// an item left out here is lost.
root struct PdfSheets { at: i64[>..] = [], items: i64[>..] = [] }
// Where a run of text with this baseline can have ink.
fn pdf_text_span(es: Es&, st: i64, base: f64, y: f64[2]&) {
    let fs = s_fs(es, st);
    let face = style_face(es, st);
    y[0] = min(y[0], base - max(0.0, face_asc(es, face, fs)));
    y[1] = max(y[1], base + max(face_desc(es, face, fs), fs * 0.11 + 1.0));
}
fn pdf_span(es: Es&, d: DItem) -> f64[2] {
    if d.k == 2 {
        let f = visible_fragment(es, d.f);
        let q = es.boxes[f.box];
        if f.k == 2 || q.vertical_stack {
            var y = [q.ay + f.y, q.ay + f.y + f.h];
            if f.k == 2 { y = [min(y[0], y[1] - lb_bb(es, q)), max(y[1], y[0] + lb_bt(es, q))]; }
            return y;
        }
        var y = [q.ay + f.base, q.ay + f.base];
        // Use the painted font metrics. An unbounded sentinel here would
        // enter the transform matrix and the overflow page calculation.
        let fitted = es.has_fit && es.frags[d.f].fit > 0.0;
        if fitted { fit_fragment(es, d.f); }
        pdf_text_span(es, es.boxes[f.box].st, q.ay + f.base, y);
        if fitted { fit_leave(es); }
        return y;
    }
    let q = es.boxes[d.box];
    var y = [min(q.ay, q.ay + q.h - lb_bb(es, q)), max(q.ay + q.h, q.ay + lb_bt(es, q))];
    if q.kind == BX_INLINE { let r = own_rect(es, d.box); y = [min(y[0], r.y), max(y[1], r.y + r.h)]; }
    for j in lb_sl(es, q)..lb_sl(es, q) + lb_sl_n(es, q) {
        y = [min(y[0], q.ay + es.slices[j].y), max(y[1], q.ay + es.slices[j].y + es.slices[j].h)];
    }
    if lb_mkind(es, q) == MARK_IMAGE {
        let r, _pic, _tok = marker_image_rect(es, d.box);
        y = [min(y[0], r.y), max(y[1], r.y + r.h)];
    }
    if q.kind == BX_REPL || lb_marker(es, q) >= 0 {
        let base = lb_b0(es, q);
        pdf_text_span(es, q.st, q.ay + q.h, y);
        pdf_text_span(es, q.st, q.ay + (if base < 0.0 { lb_bt(es, q) + lb_pt(es, q) + face_asc(es, style_face(es, q.st), s_fs(es, q.st)) } else { base }), y);
    }
    return y;
}
// The part of the source that each sheet from `first` on shows. Sheets of
// different sizes can go back within a table with repeated headings, so
// low and high bound all that comes after and before.
root struct PdfView { first: i64 = 0, low: f64[>..] = [], high: f64[>..] = [] }
fn pdf_view_close(v: PdfView&) {
    for i in 1..v.high.len { let x = v.high[i - 1]; v.high[i] = max(v.high[i], x); }
    for i in 1..v.low.len { let k = v.low.len - 1 - i; let x = v.low[k + 1]; v.low[k] = min(v.low[k], x); }
}
// The first and the past-the-last sheet that show some of y0 to y1, with a
// pixel to spare for rounding.
fn pdf_view_find(v: const PdfView&, y0: f64, y1: f64) -> i64, i64 {
    var a: i64 = 0; var z = v.high.len;
    while a < z { let m = (a + z) / 2; if v.high[m] < y0 - 1.0 { a = m + 1; } else { z = m; } }
    let first = a;
    z = v.low.len;
    while a < z { let m = (a + z) / 2; if v.low[m] <= y1 + 1.0 { a = m + 1; } else { z = m; } }
    return v.first + first, v.first + a;
}
// The rows of a table with a repeated heading or footer, as pdf_fragment
// moves them.
fn pdf_band_view(es: const Es&, v: PdfView&, band: const PageBand&, first: i64, end: i64) {
    let ay = es.boxes[band.box].ay;
    v.first = first;
    v.low.clear(); v.high.clear();
    if band.resume_src >= 0.0 {
        let src_cut = ay + band.resume_src;
        let height = es.boxes[band.box].h;
        for i in first..end {
            let page = es.page_sheets[i];
            let h = page.h;
            var lo = 1.0e300;
            var hi = -1.0e300;
            if page.top < src_cut && page.top + h > ay {
                lo = min(lo, page.top);
                hi = max(hi, min(page.top + h, src_cut));
            }
            let _start, source, size = pdf_clone_range(band, ay, height, i, page.top, page.top + h);
            if size > 0.0 {
                lo = min(lo, source);
                hi = max(hi, source + size);
            }
            v.low.push(lo);
            v.high.push(hi);
        }
        pdf_view_close(v);
        return;
    }
    for i in first..end {
        let page = es.page_sheets[i];
        let shift = ceil((page.top - ay) / page.h) * (band.before + band.after);
        v.low.push(page.top - shift);
        v.high.push(page.top + page.h - shift + band.before);
    }
    pdf_view_close(v);
}
// A single painted edge does not give the rest of the box ink.
fn pdf_decor_rect(es: Es&, b: i64, r: Rect, canvas: i64, bg: bool) -> Rect, bool {
    let q = es.boxes[b];
    if q.anon { return r, false; }
    if bg && b != es.root_box && b != canvas && ((s_color(es, q.st, X_BACKGROUND_COLOR) & 255) != 0 ||
        sv(es, q.st, X_BACKGROUND_IMAGE).k == CV_STR || sv(es, q.st, X_MASK_IMAGE).k == CV_STR) { return r, true; }
    let top = lb_bt(es, q) > 0.0 && (edge_color(es, q.st, 0) & 255) != 0;
    let bottom = lb_bb(es, q) > 0.0 && (s_color(es, q.st, X_BORDER_BOTTOM_COLOR) & 255) != 0;
    let left = lb_bl(es, q) > 0.0 && (s_color(es, q.st, X_BORDER_LEFT_COLOR) & 255) != 0;
    let right = lb_br(es, q) > 0.0 && (s_color(es, q.st, X_BORDER_RIGHT_COLOR) & 255) != 0;
    if !top && !bottom && !left && !right { return r, false; }
    if lb_sl_n(es, q) == 0 {
        if !left && !right && top != bottom {
            if top { return Rect { x: r.x, y: r.y, w: r.w, h: lb_bt(es, q) }, true; }
            return Rect { x: r.x, y: r.y + r.h - lb_bb(es, q), w: r.w, h: lb_bb(es, q) }, true;
        }
        if !top && !bottom && left != right {
            if left { return Rect { x: r.x, y: r.y, w: lb_bl(es, q), h: r.h }, true; }
            return Rect { x: r.x + r.w - lb_br(es, q), y: r.y, w: lb_br(es, q), h: r.h }, true;
        }
    }
    return r, true;
}
fn pdf_item_rect(es: Es&, d: DItem, canvas: i64 = -1, bg: bool = true) -> Rect, bool {
    if d.k == 2 {
        let f = visible_fragment(es, d.f);
        let q = es.boxes[f.box];
        if (f.k == 1 && f.n == 0) || lb_alpha(es, q) <= 0.0 || is_hidden(es, q.st) { return Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }, false; }
        let y = pdf_span(es, d);
        let r = Rect { x: q.ax + f.x, y: y[0], w: max(0.0, f.w), h: max(0.0, y[1] - y[0]) };
        if f.k == 2 { return pdf_decor_rect(es, f.box, r, canvas, bg); }
        return r, (text_ink(es, q.st) & 255) != 0;
    }
    let q = es.boxes[d.box];
    if lb_alpha(es, q) <= 0.0 || is_hidden(es, q.st) { return Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }, false; }
    let y = pdf_span(es, d);
    var x0 = q.ax; var x1 = q.ax + q.w;
    if q.kind == BX_INLINE { let r = own_rect(es, d.box); x0 = min(x0, r.x); x1 = max(x1, r.x + r.w); }
    for j in lb_sl(es, q)..lb_sl(es, q) + lb_sl_n(es, q) {
        x0 = min(x0, q.ax + es.slices[j].x); x1 = max(x1, q.ax + es.slices[j].x + es.slices[j].w);
    }
    if lb_mkind(es, q) == MARK_IMAGE {
        let r, _pic, _tok = marker_image_rect(es, d.box);
        x0 = min(x0, r.x); x1 = max(x1, r.x + r.w);
    }
    let r = Rect { x: x0, y: y[0], w: max(0.0, x1 - x0), h: max(0.0, y[1] - y[0]) };
    if q.kind == BX_REPL || q.ctl == CT_GENERATED || lb_marker(es, q) >= 0 || lb_mkind(es, q) == MARK_IMAGE { return r, true; }
    return pdf_decor_rect(es, d.box, r, canvas, bg);
}
fn pdf_intersect_clip(es: const Es&, clip_id: i64, r: Rect) -> Rect {
    let bounded, cx0, cy0, cx1, cy1 = pdf_clip_bounds(es, clip_id);
    if !bounded { return r; }
    let x0 = max(r.x, cx0); let y0 = max(r.y, cy0);
    let x1 = min(r.x + r.w, cx1); let y1 = min(r.y + r.h, cy1);
    if x1 <= x0 || y1 <= y0 { return Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }; }
    return Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// Clip a convex transformed outline against one edge. Boxing it before
// the last rotation can make a pair of opposing rotations grow a page.
fn pdf_cut_edge(points: ClipVertex[>..]&, scratch: ClipVertex[>..]&, x: bool, low: bool, edge: f64) {
    if points.len == 0 { return; }
    scratch.clear();
    var prev = points[points.len - 1];
    var a = if x { prev.x } else { prev.y };
    for p in points {
        let b = if x { p.x } else { p.y };
        if (a < edge) != (b < edge) {
            let t = (edge - a) / (b - a);
            scratch.push(ClipVertex { x: prev.x + t * (p.x - prev.x), y: prev.y + t * (p.y - prev.y) });
        }
        if (b >= edge) == low { scratch.push(p); }
        prev = p; a = b;
    }
    points.clear();
    points.append(scratch[..]);
}
fn pdf_tf_rect(es: Es&, d: DItem, tf: i64, r: Rect) -> Rect {
    let cur = pdf_intersect_clip(es, pdf_item_clip_id(es, d), r);
    if cur.w <= 0.0 || cur.h <= 0.0 { return cur; }
    var k = tf;
    while k >= 0 {
        let bounded, _, _, _, _ = pdf_clip_bounds(es, es.tforms[k].clip);
        if bounded { break; }
        k = es.tforms[k].parent;
    }
    if k < 0 { return tf_bounds(es, tf, cur.x, cur.y, cur.w, cur.h); }
    var points: ClipVertex[>..] = [];
    var scratch: ClipVertex[>..] = [];
    points.push(ClipVertex { x: cur.x, y: cur.y });
    points.push(ClipVertex { x: cur.x + cur.w, y: cur.y });
    points.push(ClipVertex { x: cur.x + cur.w, y: cur.y + cur.h });
    points.push(ClipVertex { x: cur.x, y: cur.y + cur.h });
    k = tf;
    while k >= 0 {
        let t = es.tforms[k];
        for i in points.len {
            let x, y = tf_map(t, points[i].x, points[i].y);
            points[i] = ClipVertex { x: x, y: y };
        }
        let bounded, x0, y0, x1, y1 = pdf_clip_bounds(es, t.clip);
        if bounded {
            pdf_cut_edge(points, scratch, true, true, x0);
            pdf_cut_edge(points, scratch, true, false, x1);
            pdf_cut_edge(points, scratch, false, true, y0);
            pdf_cut_edge(points, scratch, false, false, y1);
            if points.len < 3 { return Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }; }
        }
        k = t.parent;
    }
    var left = points[0].x; var right = left;
    var top = points[0].y; var bottom = top;
    for p in points {
        left = min(left, p.x); right = max(right, p.x);
        top = min(top, p.y); bottom = max(bottom, p.y);
    }
    return Rect { x: left, y: top, w: right - left, h: bottom - top };
}
fn pdf_in_flow_chain(es: const Es&, box: i64) -> bool {
    var cur = box;
    while cur >= 0 {
        if es.boxes[cur].out >= 3 { return false; }
        cur = es.boxes[cur].parent;
    }
    return true;
}
fn pdf_transformed_extent(es: Es&, base_y: f64, bg: bool) -> f64 {
    var unfrag: bool[>..] = [];
    pdf_tf_unfrag_table(es, unfrag);
    let page0 = es.page_sheets[0];
    let canvas = if bg && es.root_box >= 0 { canvas_source(es) } else { -1 };
    let limit = base_y + page0.h * 32.0;
    var end_y = base_y;
    for d in es.dl {
        if d.k >= 3 { continue; }
        let b = if d.k == 2 { es.frags[d.f].box } else { d.box };
        if b < 0 { continue; }
        let tf = bx_tf(es, b);
        if tf < 0 || !pdf_tf_chain_unfragmented(es, unfrag[..], tf) || !pdf_in_flow_chain(es, b) { continue; }
        let raw, visible = pdf_item_rect(es, d, canvas, bg);
        if !visible || raw.w <= 0.0 || raw.h <= 0.0 { continue; }
        let tr = pdf_tf_rect(es, d, tf, raw);
        if tr.w <= 0.0 || tr.h <= 0.0 || tr.x + tr.w <= 0.0 || tr.x >= page0.w { continue; }
        // Preserve the work bound without allocating blank sheets for
        // ink wholly beyond it, or cutting visible ink off after one sheet.
        if tr.y >= limit { continue; }
        let reach = tr.y + tr.h;
        if reach > end_y { end_y = min(limit, reach); }
    }
    return end_y;
}
fn pdf_sheets(es: Es&, pages: i64, out: PdfSheets&) {
    var plain = PdfView {};
    for i in pages { let page = es.page_sheets[i]; plain.low.push(page.top); plain.high.push(page.top + page.h); }
    pdf_view_close(plain);
    out.at.resize(pages + 2, 0);
    var unfrag: bool[>..] = [];
    if es.tforms.len > 0 { pdf_tf_unfrag_table(es, unfrag); }
    var ranges: i64[>..] = [];
    var rows = PdfView {};
    var last: i64 = -1;
    for d in es.dl {
        var from: i64 = 0; var to = pages;
        let b = if d.k == 2 { es.frags[d.f].box } else { d.box };
        let known = b >= 0 && b < es.page_boxes.len;
        if d.k >= 3 { to = 0; }
        else if known && es.page_boxes[b].fixed { }
        else if known && es.page_boxes[b].band >= 0 {
            let info = es.page_boxes[b];
            let band = es.page_bands[info.band];
            if band.first_top >= 0.0 { from, to = pdf_view_find(plain, band.first_top, band.last_top); }
            else {
                let box = es.boxes[band.box];
                from, to = pdf_view_find(plain, box.ay, box.ay + box.h);
                if b != band.box && info.group != band.head && info.group != band.foot {
                    if info.band != last { last = info.band; pdf_band_view(es, rows, band, from, to); }
                    let y = pdf_span(es, d);
                    from, to = pdf_view_find(rows, y[0], y[1]);
                }
            }
        } else if es.tforms.len > 0 && b >= 0 && bx_tf(es, b) >= 0 && pdf_tf_chain_unfragmented(es, unfrag[..], bx_tf(es, b)) {
            let raw, _vis = pdf_item_rect(es, d);
            let tr = pdf_tf_rect(es, d, bx_tf(es, b), raw);
            if tr.w <= 0.0 || tr.h <= 0.0 { to = 0; }
            else { from, to = pdf_view_find(plain, tr.y, tr.y + tr.h); }
        } else {
            let y = pdf_span(es, d);
            from, to = pdf_view_find(plain, y[0], y[1]);
        }
        ranges.push(from); ranges.push(to);
        for i in from..to { out.at[i + 2] += 1; }
    }
    for i in 2..pages + 2 { let x = out.at[i - 1]; out.at[i] += x; }
    let total = out.at[pages + 1];
    out.items.resize(total, 0);
    for k in es.dl.len {
        for i in ranges[k * 2]..ranges[k * 2 + 1] { let at = out.at[i + 1]; out.items[at] = k; out.at[i + 1] = at + 1; }
    }
}

fn pdf_contents(es: Es&, c: u8[>..]&, images: PdfImages&, items: const i64[:], page: const PrintSheet&, canvas: i64, bg: bool, strip_width: f64, strip_x: f64, page_bg: bool = true, index: i64 = 0) {
    let w = page.w; let h = page.h; let ph = page.ph; let k = page.k;
    let ml = page.ml; let mt = page.mt; let mb = page.mb;
    let top = page.top;
    let g = PdfPage { index: index, width: w, canvas: canvas, x: ml, y: ph - mt, k: k, top: top, bottom: top + h };
    if es.root_box >= 0 { pdf_frame(es, c, images, page, canvas, bg, strip_width, strip_x, page_bg); }
    var unfrag: bool[>..] = [];
    if es.tforms.len > 0 {
        pdf_tf_unfrag_table(es, unfrag);
        pdf_origins(es, g);
    }
    if es.tforms.len > 0 || es.page_bands.len > 0 && es.root_box >= 0 && es.boxes[es.root_box].vertical_stack {
        pdf_num(es, c, ml); pdf_num(es, c, mb);
        pdf_num(es, c, w * k); pdf_num(es, c, h * k);
        c.append("re W n\n");
    }
    for i in items {
        let item = es.dl[i];
        let b = if item.k == 2 { es.frags[item.f].box } else { item.box };
        var clip = g;
        if b >= 0 && b < es.page_boxes.len && es.page_boxes[b].fixed {
            clip.top = 0.0;
            clip.bottom = h;
            // Fixed fills use the page area's origin on every sheet.
            // Transformed output already has a sheet-space clip above.
            clip.clip_sides = es.tforms.len == 0;
        } else if b >= 0 && b < es.page_boxes.len && es.page_boxes[b].band >= 0 {
            let band = es.page_bands[es.page_boxes[b].band];
            if band.first_top >= 0.0 {
                if top < band.first_top || top > band.last_top { continue; }
                clip.x += (if es.doc_back { strip_x + w - band.strip } else { band.strip - strip_x }) * k;
                clip.top = band.first_top;
                clip.bottom = band.first_top + h;
            }
        } else if b >= 0 && b < es.page_boxes.len && es.page_boxes[b].float_owner >= 0 {
            let owner = es.page_boxes[b].float_owner;
            let f = es.boxes[owner];
            if top >= f.ay + es.page_boxes[owner].left_exclusion_end && top < f.ay + f.h {
                // Remove only the exclusion, retaining the containing
                // block's content origin and the float's own margin.
                clip.x -= (f.x - inline_origin(es, f.parent) - lb_ml(es, f)) * k;
            }
        }
        if es.tforms.len == 0 && es.root_box >= 0 && es.boxes[es.root_box].vertical_stack {
            clip.clip_sides = true;
            clip.clip_left = (ml - clip.x) / k;
        }
        if es.tforms.len > 0 { pdf_transformed(es, c, images, clip, item, bg, unfrag[..]); }
        else { pdf_fragment(es, c, images, clip, item, bg); }
    }
}

fn pdf_layout(es: Es&, child: bool, bg: bool) -> i64 {
    if child {
        es.page_boxes.clear(); es.page_bands.clear(); es.page_sheets.clear();
        display_list(es);
        es.page_sheets.push(PrintSheet { name: -1, top: 0.0, w: es.vw, h: es.vh, pw: es.vw, ph: es.vh,
            ml: 0.0, mt: 0.0, mb: 0.0, k: 1.0, rotate: 0 });
        return 1;
    }
    es.paginating = true;
    // The first page name can come from an in-flow descendant. Resolve
    // the initial containing block again if that changes its dimensions.
    var first = pdf_sheet(es, -1, 0, 0.0);
    let initial_invalid = es.page_settings.invalid;
    // A changed sheet width may rewrap earlier content and move a later
    // break. Bound the number of relayouts even for oscillating documents.
    for pass in 4 {
        es.page_settings.changed = false;
        es.page_boxes.clear(); es.page_bands.clear(); es.page_sheets.clear();
        es.page_settings.invalid = false;
        es.vw = first.w; es.vh = first.h;
        dom_touch(es);
        display_list(es);
        if es.page_sheets.len == 0 {
            es.page_settings.invalid = initial_invalid;
            es.page_sheets.push(first);
            break;
        }
        first = es.page_sheets[0];
        if !es.page_settings.changed && es.vw == first.w && es.vh == first.h { break; }
    }
    es.page_constraints.clear();
    es.paginating = false;
    var end_y = max(es.page_min_h, es.doc_h);
    if es.tforms.len > 0 && es.page_sheets.len > 0 {
        end_y = pdf_transformed_extent(es, end_y, bg);
    }
    return page_at(es, end_y - 0.5) + 1;
}

// Reads pageRanges, such as "1-3, 7, 9-", into pairs of a first and a last
// page. False when it says something else, or a range runs backwards.
fn pdf_ranges(es: const Es&, text: i64, out: i64[>..]&) -> bool {
    if text < 0 { return true; }
    let n = es.strs[text].len;
    let most = 1000000000;
    var i = 0;
    while i <= n {
        var ends = [-1, -1];
        var side = 0;
        while i < n && unit_at(es, text, i) != ',' {
            let c = unit_at(es, text, i);
            i += 1;
            if is_space_unit(c) { continue; }
            if c == '-' && side == 0 { side = 1; continue; }
            if c < '0' || c > '9' { return false; }
            // Two numbers with only a space between them.
            if ends[side] >= 0 && is_space_unit(unit_at(es, text, i - 2)) { return false; }
            ends[side] = min(most, max(0, ends[side]) * 10 + c - '0');
        }
        i += 1;
        if side == 0 && ends[0] < 0 { continue; }
        if ends[0] == 0 || ends[0] < 0 && ends[1] < 0 { return false; }
        let first = max(1, ends[0]);
        let last = if side == 0 { first } else if ends[1] < 0 { most } else { ends[1] };
        if last < first { return false; }
        out.push(first);
        out.push(last);
    }
    return true;
}
fn pdf_in_ranges(ranges: const i64[:], page: i64) -> bool {
    for i in ranges.len / 2 { if page >= ranges[i * 2] && page <= ranges[i * 2 + 1] { return true; } }
    return ranges.len == 0;
}

fn pdf_document(es: Es&, id: i64, pages: i64, ranges: const i64[:], images: PdfImages&, bg: bool) {
    var shown = 0;
    for i in pages { if pdf_in_ranges(ranges, i + 1) { shown += 1; } }
    if shown == 0 { reply_error(es, id, "Page range exceeds page count"); return; }
    var o: u8[>..] = [];
    var at: i64[>..] = [];
    o.append("%PDF-1.4\n");
    pdf_obj(o, at);
    o.append("<</Type/Catalog/Pages 2 0 R>>\nendobj\n");
    pdf_obj(o, at);
    o.append("<</Type/Pages/Count ");
    push_int(o, shown);
    o.append("/Kids[");
    for i in shown { push_int(o, 4 + i * 2); o.append(" 0 R "); }
    o.append("]>>\nendobj\n");
    // The resources name the fonts of all pages, so they are written last.
    at.push(0);
    let canvas = if bg && es.root_box >= 0 { canvas_source(es) } else { -1 };
    var margins = PdfMargins {};
    pdf_margin_rules(es, margins);
    es.page_sheets.resize(pages);
    var strip_width = 0.0;
    for sheet in es.page_sheets { strip_width += sheet.w; }
    var strip_x = 0.0;
    var sheets = PdfSheets {};
    pdf_sheets(es, pages, sheets);
    for i in pages {
        let page = es.page_sheets[i];
        if !pdf_in_ranges(ranges, i + 1) {
            // Counters go on over the pages that are left out.
            if margins.blocks.len > 0 {
                let margin_mark = pdf_margin_save(es);
                pdf_margin_advance(es, margins, page, pages);
                pdf_margin_restore(es, margin_mark);
            }
            strip_x += page.w;
            continue;
        }
        let pw = page.pw; let ph = page.ph;
        pdf_obj(o, at);
        o.append("<</Type/Page/Parent 2 0 R/Resources 3 0 R/MediaBox[0 0 ");
        pdf_num(es, o, pw);
        pdf_num(es, o, ph);
        o.append("]");
        if page.rotate != 0 { o.append("/Rotate "); push_int(o, page.rotate); }
        o.append("/Contents ");
        push_int(o, at.len + 1);
        o.append(" 0 R>>\nendobj\n");
        var c: u8[>..] = [];
        c.append("1 1 1 rg\n0 0 ");
        pdf_num(es, c, pw); pdf_num(es, c, ph);
        c.append("re f\n");
        // Scope the existing document clip to its own graphics state.
        // Margin boxes belong to the sheet and never participate in breaks.
        var generated = false;
        var fg_margins: u8[>..] = [];
        if margins.blocks.len > 0 {
            var boxes = [PdfMarginBox {}; 16];
            let margin_mark = pdf_margin_save(es);
            pdf_margin_advance(es, margins, page, pages);
            generated = pdf_margin_layout(es, margins, page, i, boxes);
            if generated {
                if es.root_box >= 0 { pdf_frame_bg(es, c, images, page, bg); }
                pdf_margin_paint_layer(es, c, images, page, boxes, bg, -1);
                pdf_margin_paint_layer(es, fg_margins, images, page, boxes, bg, 0);
            }
            pdf_margin_restore(es, margin_mark);
        }
        if generated {
            c.append("q\n");
            pdf_contents(es, c, images, sheets.items[sheets.at[i]..sheets.at[i + 1]], page, canvas, bg, strip_width, strip_x, false, i);
            c.append("Q\n");
            c.append(fg_margins[..]);
        } else {
            pdf_contents(es, c, images, sheets.items[sheets.at[i]..sheets.at[i + 1]], page, canvas, bg, strip_width, strip_x, true, i);
        }
        strip_x += page.w;
        pdf_stream(es, o, at, c[..]);
    }
    pdf_obj(o, at);
    o.append("<<");
    for i in 256 {
        if !es.pdf_alpha[i] { continue; }
        o.append("/A"); push_int(o, i); o.append("<</ca ");
        pdf_frac(es, o, (i as f64) / 255.0);
        o.append("/CA "); pdf_frac(es, o, (i as f64) / 255.0);
        o.append(">>");
    }
    o.append(">>\nendobj\n");
    pdf_image_objects(o, at, images);
    let fonts = at.len;
    pdf_font_objects(es, o, at, images);
    at[2] = o.len;
    o.append("3 0 obj\n<</Font<<");
    for i in 12 { o.append("/F"); push_int(o, i + 1); o.append("<</Type/Font/Subtype/Type1/Encoding/WinAnsiEncoding/BaseFont/"); pdf_font(o, i); o.append(">>"); }
    var next = fonts + 1;
    for font in images.fonts { o.append("/T"); push_int(o, font.id); o.push(' '); push_int(o, next); o.append(" 0 R"); next += 2 + font.n; }
    o.append(">>/ExtGState ");
    push_int(o, 4 + 2 * shown);
    o.append(" 0 R/XObject "); push_int(o, 5 + 2 * shown);
    o.append(" 0 R>>\nendobj\n");
    let xref = o.len;
    o.append("xref\n0 ");
    push_int(o, at.len + 1);
    o.append("\n0000000000 65535 f \n");
    for a in at {
        var d: i64 = 1000000000;
        while d > 0 { o.push((48 + (a / d) % 10) as! u8); d /= 10; }
        o.append(" 00000 n \n");
    }
    o.append("trailer\n<</Size ");
    push_int(o, at.len + 1);
    o.append("/Root 1 0 R>>\nstartxref\n");
    push_int(o, xref);
    o.append("\n%%EOF\n");
    reply_open(es, id);
    out(es, "{\"data\":\"");
    out_base64(es, o[..]);
    out(es, "\"}");
    reply_close(es);
}

// Only the embedding document knows the box size after pagination. Return
// frame keys, never DOM handles, across the host boundary.
recursive fn pdf_children(es: Es&, entries: Val, measure: bool, images: PdfImages&) {
    if entries.k != VK_OBJ { return; }
    for i in es.objs[entries.r].el_len {
        let v = el_get(es, entries.r, i);
        let key = if measure { v } else { param(es, v, "key") };
        if key.k != VK_NUM { continue; }
        let owner, found = hook1(es, "frameElement", key);
        let n = node_of(es, owner);
        if !found || n < 0 { continue; }
        let index = if measure { key.n } else { param_num(es, v, "index", -1.0) };
        images.children.push(PdfChild { node: n, index: index as! i64 });
    }
}

fn pdf_viewports(es: Es&, id: i64, images: const PdfImages&) {
    reply_open(es, id);
    out(es, "{\"frames\":[");
    var comma = false;
    for sub in images.children {
        let n = sub.node;
        for b in es.boxes.len {
            let q = es.boxes[b];
            if q.node != n || q.kind != BX_REPL || q.anon || is_hidden(es, q.st) { continue; }
            let w = r0(q.w - hedge(es, b)); let h = r0(q.h - vedge(es, b));
            if w > 0.0 && h > 0.0 {
                if comma { out(es, ","); }
                out(es, "{\"key\":"); out_int(es, sub.index);
                out(es, ",\"width\":"); out_num(es, w);
                out(es, ",\"height\":"); out_num(es, h); out(es, "}");
                comma = true;
            }
            break;
        }
    }
    out(es, "]}");
    reply_close(es);
}

// The last resource is the form itself. Its commands use CSS pixels and
// reference the same font and graphics-state dictionary as the outer pages.
fn pdf_export(es: Es&, id: i64, images: PdfImages&, bg: bool) {
    var c: u8[>..] = [];
    let page = es.page_sheets[0];
    let canvas = if bg && es.root_box >= 0 { canvas_source(es) } else { -1 };
    var sheets = PdfSheets {};
    pdf_sheets(es, 1, sheets);
    pdf_contents(es, c, images, sheets.items[..], page, canvas, bg, page.w, 0.0);
    reply_open(es, id);
    out(es, "{\"items\":[");
    for im in images.items {
        out(es, "{\"w\":"); out_int(es, im.w); out(es, ",\"h\":"); out_int(es, im.h);
        if im.channels > 0 { out(es, ",\"channels\":"); out_int(es, im.channels); }
        out(es, ",\"data\":\""); out_base64(es, images.bytes[im.start..im.alpha]);
        if im.alpha < im.end {
            out(es, "\",\"mask\":\""); out_base64(es, images.bytes[im.alpha..im.end]);
        }
        out(es, "\"},");
    }
    out(es, "{\"form\":true,\"w\":"); out_num(es, page.w); out(es, ",\"h\":"); out_num(es, page.h);
    out(es, ",\"data\":\""); out_base64(es, c[..]);
    out(es, "\",\"letters\":[");
    var comma = false;
    for font in images.fonts {
        for i in font.n {
            let x = images.letters[font.letters[i]];
            if comma { out(es, ","); }
            comma = true;
            out(es, "{\"font\":"); out_int(es, font.id); out(es, ",\"width\":"); out_num(es, x.width);
            out(es, ",\"shape\":\""); out_base64(es, images.shapes[x.start..x.text]);
            out(es, "\",\"text\":\""); out_base64(es, images.shapes[x.text..x.end]); out(es, "\"}");
        }
    }
    out(es, "]}],\"alpha\":[");
    comma = false;
    for i in 256 {
        if !es.pdf_alpha[i] { continue; }
        if comma { out(es, ","); }
        out_int(es, i); comma = true;
    }
    out(es, "]}");
    reply_close(es);
}

// The letters of a font follow each other in the order of their codes.
recursive fn pdf_import_letters(es: Es&, list: Val, images: PdfImages&) {
    if list.k != VK_OBJ { return; }
    for i in es.objs[list.r].el_len {
        let v = el_get(es, list.r, i);
        let id = param_num(es, v, "font", 0.0) as! i64;
        let shape = param_str(es, v, "shape"); let text = param_str(es, v, "text");
        var font = images.fonts.len - 1;
        if font < 0 || images.fonts[font].id != id { font += 1; images.fonts.push(PdfFont { id: id }); }
        let code = images.fonts[font].n;
        if code == PDF_CODES { continue; }
        let start = images.shapes.len;
        es.isrc.clear();
        if shape >= 0 { image_base64(es, shape); }
        let mid = start + es.isrc.len;
        if text >= 0 { image_base64(es, text); }
        images.shapes.append(es.isrc[..]);
        es.isrc.clear();
        images.fonts[font].letters[code] = images.letters.len;
        images.fonts[font].n = code + 1;
        images.letters.push(PdfLetter { width: param_num(es, v, "width", 0.0), start: start, text: mid, end: images.shapes.len });
    }
}

recursive fn pdf_import(es: Es&, job: Val, images: PdfImages&) {
    images.offset = param_num(es, job, "offset", 0.0) as! i64;
    images.font_base = images.offset << 16;
    let states = param(es, job, "alpha");
    if states.k == VK_OBJ {
        for i in es.objs[states.r].el_len {
            let a = el_get(es, states.r, i);
            if a.k == VK_NUM && a.n >= 0.0 && a.n < 256.0 { es.pdf_alpha[a.n as! i64] = true; }
        }
    }
    let assets = param(es, job, "assets");
    if assets.k != VK_OBJ { return; }
    for i in es.objs[assets.r].el_len {
        let v = el_get(es, assets.r, i);
        let data = param_str(es, v, "data"); let mask = param_str(es, v, "mask");
        let start = images.bytes.len;
        es.isrc.clear();
        if data >= 0 { image_base64(es, data); }
        let alpha = start + es.isrc.len;
        if mask >= 0 { image_base64(es, mask); }
        images.bytes.append(es.isrc[..]);
        es.isrc.clear();
        images.items.push(PdfImage { w: r0(param_num(es, v, "w", 0.0)) as! i64, h: r0(param_num(es, v, "h", 0.0)) as! i64,
            start: start, alpha: alpha, end: images.bytes.len, form: param_true(es, v, "form"),
            channels: r0(param_num(es, v, "channels", 0.0)) as! i64 });
        pdf_import_letters(es, param(es, v, "letters"), images);
    }
    // Every frame's form is an asset, so no two frames number fonts alike.
    images.font_base = images.items.len << 16;
}

struct PdfOverlay { key: i64, text: i64 }
struct PdfScroll { index: i64, x: f64, y: f64, suspend_x: bool, suspend_y: bool }

recursive fn cdp_pdf(es: Es&, id: i64, p: Val, job: Val) {
    let settings = pdf_paper(es, p);
    if settings.scale <= 0.0 || settings.width <= 0.0 || settings.height <= 0.0 { reply_error(es, id, "invalid print dimensions"); return; }
    var ranges: i64[>..] = [];
    if !pdf_ranges(es, param_str(es, p, "pageRanges"), ranges) { reply_error(es, id, "Page range syntax error"); return; }
    let view_w, view_h = paper_view(settings);
    let bg = truthy(es, param(es, p, "printBackground"));
    let realm = es.shown;
    let vw = es.vw; let vh = es.vh; let sx = es.doc_sx; let sy = es.doc_sy; let pr = es.print; let hidden = es.realms[realm].frame_hidden;
    let child = param_true(es, job, "child");
    // Print styles can change scroll ranges and clamp nested scroll offsets.
    var scroll: PdfScroll[>..] = [];
    for i in es.node_ext.len {
        let x = es.node_ext[i].sx; let y = es.node_ext[i].sy;
        if x != 0.0 || y != 0.0 {
            scroll.push(PdfScroll { index: i, x: x, y: y, suspend_x: es.node_ext[i].suspend_x, suspend_y: es.node_ext[i].suspend_y });
        }
    }
    // Evaluate print-media rules against the requested paper before using
    // the resulting page area as the containing block for pagination.
    es.print = true; es.vw = view_w; es.vh = view_h; es.realms[realm].frame_hidden = false;
    dom_touch(es);
    style_update(es);
    var saved: PdfOverlay[>..] = [];
    var ok = true;
    if es.css_over.count > 0 {
        let changes, success = hook1(es, "printMotion", v_bool(!child));
        ok = success;
        if success && changes.k == VK_OBJ {
            for i in es.objs[changes.r].el_len / 3 {
                let n = node_of(es, el_get(es, changes.r, i * 3));
                if n < 0 { continue; }
                let key = motion_key(n, motion_arg(el_get(es, changes.r, i * 3 + 1)));
                let old = dict_or(es.css_over, key, -1);
                if old < 0 { continue; }
                saved.push(PdfOverlay { key: key, text: old });
                let text = el_get(es, changes.r, i * 3 + 2);
                if text.k == VK_STR { es.css_over.insert(key, text.r); }
                else { es.css_over.remove(key); }
            }
            dom_touch(es);
            style_update(es);
        }
    }
    if ok { pdf_capture(es, id, job, settings, ranges[..], child, bg); }
    else { reply_error(es, id, "could not sample print animations"); }
    for value in saved { es.css_over.insert(value.key, value.text); }
    for pos in scroll {
        es.node_ext[pos.index].sx = pos.x; es.node_ext[pos.index].sy = pos.y;
        es.node_ext[pos.index].suspend_x = pos.suspend_x; es.node_ext[pos.index].suspend_y = pos.suspend_y;
    }
    es.page_boxes.clear(); es.page_bands.clear(); es.page_sheets.clear();
    es.vw = vw; es.vh = vh; es.doc_sx = sx; es.doc_sy = sy; es.print = pr; es.realms[realm].frame_hidden = hidden;
    dom_touch(es);
}

// The margin of body past its content. It keeps its place on a sheet that the
// content is made smaller for.
fn pdf_end_margin(es: const Es&) -> f64 {
    var b: i64 = if es.root_box >= 0 { es.boxes[es.root_box].first as i64 } else { -1 };
    while b >= 0 && !quirk_body(es, b) { b = es.boxes[b].next; }
    if b < 0 { return 0.0; }
    return max(0.0, if es.doc_back { bx_ml(es, b) } else { bx_mr(es, b) });
}
recursive fn pdf_capture(es: Es&, id: i64, job: Val, settings: PrintSettings, ranges: const i64[:], child: bool, bg: bool) {
    es.page_settings = settings;
    es.page_settings.first_left = es.root_st >= 0 && s_kw(es, es.root_st, X_DIRECTION) == W_RTL;
    es.doc_sx = 0.0; es.doc_sy = 0.0;
    es.page_min_h = 0.0;
    let keys = param(es, job, "keys");
    var images = PdfImages {};
    if job.k == VK_OBJ {
        let entries = if keys.k == VK_OBJ { keys } else { param(es, job, "placements") };
        pdf_children(es, entries, keys.k == VK_OBJ, images);
    }
    var pages = pdf_layout(es, child, bg);
    // What is wider than the page is printed smaller, by half at most.
    if settings.shrink && !child && !es.page_settings.invalid && es.doc_w > es.vw + 0.5 {
        es.page_settings.scale = settings.scale * max(0.5, es.vw / (es.doc_w + pdf_end_margin(es)));
        es.page_min_h = 0.0;
        pages = pdf_layout(es, child, bg);
    }
    if es.page_settings.invalid {
        reply_error(es, id, "invalid print parameters: content area is empty");
    } else if keys.k == VK_OBJ {
        pdf_viewports(es, id, images);
    } else {
        for i in 256 { es.pdf_alpha[i] = false; }
        if job.k == VK_OBJ { pdf_import(es, job, images); }
        if child { pdf_export(es, id, images, bg); }
        else { pdf_document(es, id, pages, ranges, images, bg); }
    }
}
