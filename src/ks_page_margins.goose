// Build the margin-rule list once from the active sheets after pagination,
// consume before the next style update, and discard with the print job.
// The parent keeps its selector and layer. Repeated rules stay in source order.
import ks_pdf;

// Physical order is clockwise from the upper-left corner. Layout sizes
// each edge's three boxes together and the corners independently.
const PDF_MARGIN_NAMES: const u8[:][16] = [
    "top-left-corner", "top-left", "top-center", "top-right", "top-right-corner",
    "right-top", "right-middle", "right-bottom",
    "bottom-right-corner", "bottom-right", "bottom-center", "bottom-left", "bottom-left-corner",
    "left-bottom", "left-middle", "left-top"
];

struct PdfMarginDecl {
    d: CssDecl, text: i64 = -1, raw: i64 = -1,
    first: i64 = 0, count: i64 = 0, has_counter: bool = false,
}
struct PdfMarginBlock { parent: i64, position: i64, first: i64, count: i64 }
struct PdfNamedCounter { name: i64, running: i64 = 0, value: i64 = 0, scoped: bool = false }
root struct PdfMargins {
    counters: PdfNamedCounter[>..] = [],
    sheet: PrintCounterStyle = PrintCounterStyle {},
    used: bool[16] = [false; 16],
    blocks: PdfMarginBlock[>..] = [],
    decls: PdfMarginDecl[>..] = [],
    parts: i64[>..] = [],
    number: i64 = 0, total: i64 = 0,
}

fn pdf_margin_position(es: Es&, start: i64, end: i64) -> i64 {
    if es.units[start] != '@' { return -1; }
    var sp = SelP { pos: start + 1, end: end };
    let id = sp_ident(es, sp, false);
    if id < 0 || css_skip(es, sp.pos, end) != end { return -1; }
    let key = str_lower_ascii(es, id); // Escapes can produce uppercase ASCII.
    for name, i in PDF_MARGIN_NAMES {
        if str_eq_ascii(es, key, name) { return i; }
    }
    return -1;
}

// CSS Page §6.1. Apply the winning page declarations in reset, increment,
// set order. Only an explicit increment of "page" replaces the implicit +1.
// "pages" is read-only and comes from the final physical sheet count.
fn pdf_page_counter(es: Es&, style: const PdfStyle&) -> bool, i64 {
    if style.priority[X_COUNTER_RESET] == 0 && style.priority[X_COUNTER_INCREMENT] == 0 &&
        style.priority[X_COUNTER_SET] == 0 { return false, 1; }
    let name = atom(es, "page");
    let set, value = cnt_said_value(es, pdf_value(es, style, X_COUNTER_SET), X_COUNTER_SET, name, 0);
    if set { return true, value; }
    let reset, start = cnt_said_value(es, pdf_value(es, style, X_COUNTER_RESET), X_COUNTER_RESET, name, 0);
    let inc, step = cnt_said_value(es, pdf_value(es, style, X_COUNTER_INCREMENT), X_COUNTER_INCREMENT, name, 1);
    let delta = if inc { step } else { 1 };
    return reset, if reset { cnt_increment_value(start, delta) } else { delta };
}

// Resolve one name without touching the document's counter stack. As for
// elements, apply repeated increments separately at the signed endpoints.
fn pdf_counter_apply(es: Es&, ops: const PrintCounterStyle&, name: i64, base: i64) -> bool, bool, i64 {
    let reset, start = cnt_said_value(es, ops.reset, X_COUNTER_RESET, name, 0);
    let set, assigned = cnt_said_value(es, ops.assigned, X_COUNTER_SET, name, 0);
    if set { return reset, true, assigned; }
    var value = if reset { start } else { base };
    var scoped = reset;
    let inc = ops.increment;
    if inc.k == CV_KW && inc.s == name { scoped = true; value = cnt_increment_value(value, 1); }
    if inc.k == CV_STR {
        let s = es.strs[inc.s];
        let mark = es.vt.len;
        css_tokens(es, s.start, s.start + s.len);
        for i in mark..es.vt.len {
            let t = es.vt[i];
            if t.t == VT_IDENT && cnt_name(es, t) == name {
                scoped = true;
                value = cnt_increment_value(value, cnt_int(es, i + 1, 1));
            }
        }
        es.vt.resize(mark);
    }
    return reset, scoped, value;
}

// Document input to the print job. Only the root seed is available today.
// A fragment snapshot must come from layout, never the final DOM counter stack.
fn pdf_counter_seed(es: Es&, name: i64) -> i64 {
    if es.root_st < 0 { return 0; }
    let root_ops = PrintCounterStyle { reset: sv(es, es.root_st, X_COUNTER_RESET),
        increment: sv(es, es.root_st, X_COUNTER_INCREMENT), assigned: sv(es, es.root_st, X_COUNTER_SET) };
    let _reset, _scoped, value = pdf_counter_apply(es, root_ops, name, 0);
    return value;
}

// Advance once per final sheet, including sheets with no generated boxes.
// Speculative pagination and repeated margin measurements cannot advance it.
fn pdf_margin_advance(es: Es&, margins: PdfMargins&, page: const PrintSheet&, pages: i64) {
    margins.sheet = page.counters;
    for i in margins.counters.len {
        let c = margins.counters[i];
        let base = if margins.total == 0 { pdf_counter_seed(es, c.name) } else { c.running };
        let reset, scoped, value = pdf_counter_apply(es, page.counters, c.name, base);
        // A page reset shadows the outer sequence for this sheet alone.
        margins.counters[i].scoped = scoped;
        margins.counters[i].value = value;
        margins.counters[i].running = if reset { base } else { value };
    }
    margins.total = pages;
    margins.number = if page.page_restart { page.page_step } else { cnt_increment_value(margins.number, page.page_step) };
}

// Nonnegative parts are literal string IDs. Negative parts defer substitution
// until the matching declaration has won the cascade for a physical sheet.
const PDF_CURRENT_PAGE: i64 = -2;
const PDF_TOTAL_PAGES: i64 = -3;
const PDF_OPEN_QUOTE: i64 = -4;
const PDF_CLOSE_QUOTE: i64 = -5;
const PDF_NO_OPEN_QUOTE: i64 = -6;
const PDF_NO_CLOSE_QUOTE: i64 = -7;
const PDF_IMAGE: i64 = -8;
const PDF_FIRST_NAMED: i64 = -9;

fn pdf_margin_quote_part(es: const Es&, w: i64) -> i64 {
    if str_eq_ascii(es, w, "open-quote") { return PDF_OPEN_QUOTE; }
    if str_eq_ascii(es, w, "close-quote") { return PDF_CLOSE_QUOTE; }
    if str_eq_ascii(es, w, "no-open-quote") { return PDF_NO_OPEN_QUOTE; }
    if str_eq_ascii(es, w, "no-close-quote") { return PDF_NO_CLOSE_QUOTE; }
    return -1;
}

fn pdf_margin_is_counter(part: i64) -> bool {
    return part == PDF_CURRENT_PAGE || part == PDF_TOTAL_PAGES || part <= PDF_FIRST_NAMED;
}

fn pdf_margin_part(es: Es&, margins: PdfMargins&, t: VTok) -> i64 {
    if t.t == VT_STR { return t.s; }
    if css_is_image(es, t) { return PDF_IMAGE; }
    if t.t == VT_IDENT { return pdf_margin_quote_part(es, t.s); }
    if t.t != VT_FUNC { return -1; }
    let plural = str_eq_ascii(es, t.s, "counters");
    if !plural && !str_eq_ascii(es, t.s, "counter") { return -1; }
    var sp = SelP { pos: t.lo, end: t.hi };
    sp_ws(es, sp);
    let name = sp_ident(es, sp, false);
    if name < 0 { return -1; }
    let key = str_lower_ascii(es, name);
    if key == W_NONE || key == W_INITIAL || key == W_INHERIT || key == W_UNSET ||
        css_reverts(key) || str_eq_ascii(es, key, "default") { return -1; }
    sp_ws(es, sp);
    if plural {
        // Page and margin operations obscure outer names. With a single
        // visible value the required separator is parsed but never emitted.
        if sp_unit(es, sp, 0) != ',' { return -1; }
        sp.pos += 1;
        sp_ws(es, sp);
        let q = sp_unit(es, sp, 0);
        if q != 34 && q != 39 { return -1; }
        let _separator = sp_string(es, sp);
        sp_ws(es, sp);
    }
    if sp_unit(es, sp, 0) == ',' {
        sp.pos += 1;
        sp_ws(es, sp);
        if sp_ident(es, sp, true) != W_DECIMAL { return -1; }
        sp_ws(es, sp);
    }
    if sp.pos != sp.end { return -1; }
    if str_eq_ascii(es, name, "page") { return PDF_CURRENT_PAGE; }
    if str_eq_ascii(es, name, "pages") { return PDF_TOTAL_PAGES; }
    for c, i in margins.counters { if c.name == name { return PDF_FIRST_NAMED - i; } }
    margins.counters.push(PdfNamedCounter { name: name });
    return PDF_FIRST_NAMED - (margins.counters.len - 1);
}

fn pdf_margin_quote_word(es: Es&, part: i64) -> i64 {
    if part == PDF_OPEN_QUOTE { return atom(es, "open-quote"); }
    if part == PDF_CLOSE_QUOTE { return atom(es, "close-quote"); }
    if part == PDF_NO_OPEN_QUOTE { return atom(es, "no-open-quote"); }
    return atom(es, "no-close-quote");
}

fn pdf_margin_counter_val(es: Es&, margins: const PdfMargins&, id: i64, ops: PrintCounterStyle) -> bool, i64 {
    if id == PDF_TOTAL_PAGES { return true, margins.total; }
    let c = if id == PDF_CURRENT_PAGE {
        PdfNamedCounter { name: atom(es, "page"), value: margins.number, scoped: true }
    } else { margins.counters[PDF_FIRST_NAMED - id] };
    let _reset, scoped, local = pdf_counter_apply(es, ops, c.name, c.value);
    // Unshadowed document values need the actual stack at the
    // fragment boundary. Keep those labels unsupported for now.
    if !scoped && !c.scoped { return false, 0; }
    return true, local;
}

fn pdf_margin_collapse_push(es: Es&, start: i64, text: i64, space: bool&) {
    let part = es.strs[text];
    for j in part.start..part.start + part.len {
        let c = es.units[j];
        if is_css_space(c) { space = es.cnt_buf.len > start; continue; }
        if space { es.cnt_buf.push(32); space = false; }
        es.cnt_buf.push(c);
    }
}

fn pdf_margin_raw_concat(es: Es&, margins: const PdfMargins&, first: i64, count: i64) -> i64 {
    let u0 = es.units.len;
    for i in first..first + count {
        let id = margins.parts[i];
        if id >= 0 { units_add(es, id); }
    }
    return str_from_tail(es, u0);
}

fn pdf_margin_text(es: Es&, margins: const PdfMargins&, first: i64, count: i64, ops: PrintCounterStyle, st: i64 = -1) -> i64 {
    let start = es.cnt_buf.len;
    let saved_quote = es.quote_at;
    es.quote_at = 0;
    var space = false;
    for i in first..first + count {
        let id = margins.parts[i];
        if id == PDF_IMAGE { continue; }
        if id <= PDF_OPEN_QUOTE && id >= PDF_NO_CLOSE_QUOTE {
            if st >= 0 {
                let q = css_quote(es, st, pdf_margin_quote_word(es, id));
                if q >= 0 { pdf_margin_collapse_push(es, start, q, space); }
            }
            continue;
        }
        if id < 0 {
            if space { es.cnt_buf.push(32); space = false; }
            let ok, value = pdf_margin_counter_val(es, margins, id, ops);
            if !ok { es.cnt_buf.resize(start); es.quote_at = saved_quote; return -1; }
            cnt_decimal(es, value, 0);
            continue;
        }
        pdf_margin_collapse_push(es, start, id, space);
    }
    es.quote_at = saved_quote;
    let text = es.units.len;
    es.units.append(es.cnt_buf[start..]);
    es.cnt_buf.resize(start);
    return str_from_tail(es, text);
}

// Compile once. Keep the literal fast path and suppress the entire label
// for unsupported content instead of printing a misleading partial number.
fn pdf_margin_decl(es: Es&, margins: PdfMargins&, d: CssDecl) -> PdfMarginDecl {
    var result = PdfMarginDecl { d: d };
    if d.prop != X_CONTENT { return result; }
    if d.v.k == CV_KW {
        let q = pdf_margin_quote_part(es, d.v.s);
        if q < 0 { return result; }
        result.first = margins.parts.len;
        result.count = 1;
        margins.parts.push(q);
        return result;
    }
    if d.v.k != CV_STR { return result; }
    let raw = es.strs[d.v.s];
    let mark = es.vt.len;
    css_tokens(es, raw.start, raw.start + raw.len);
    let first = margins.parts.len;
    var dynamic = false;
    var has_counter = false;
    for i in mark..es.vt.len {
        let t = es.vt[i];
        if t.t == VT_CHAR && t.s == '/' { break; }
        let part = pdf_margin_part(es, margins, t);
        if part == -1 { margins.parts.resize(first); break; }
        if part < 0 { dynamic = true; }
        if pdf_margin_is_counter(part) { has_counter = true; }
        margins.parts.push(part);
    }
    es.vt.resize(mark);
    let count = margins.parts.len - first;
    if count > 0 {
        result.has_counter = has_counter;
        if dynamic { result.first = first; result.count = count; }
        else {
            result.text = pdf_margin_text(es, margins, first, count, PrintCounterStyle {});
            result.raw = pdf_margin_raw_concat(es, margins, first, count);
            margins.parts.resize(first);
        }
    }
    return result;
}

fn pdf_margin_rules(es: Es&, margins: PdfMargins&) {
    margins.used = [false; 16];
    margins.blocks.clear();
    margins.decls.clear();
    margins.parts.clear();
    margins.counters.clear();
    margins.number = 0; margins.total = 0;
    if !es.print { return; }
    for parent, i in es.named_use {
        let rule = es.named_rules[parent];
        if !rule.page || es.named_roots[i] != es.doc { continue; }
        let body = es.strs[rule.body];
        let end = body.start + body.len;
        var p = body.start;
        while p < end {
            p = css_skip(es, p, end);
            if p >= end { break; }
            // A custom property's value may include several blocks.
            if p + 1 < end && es.units[p] == '-' && es.units[p + 1] == '-' {
                p = css_scan(es, p, end, ';', -1, -1) + 1;
                continue;
            }
            let open = css_scan(es, p, end, ';', '{', -1);
            if open >= end { break; }
            if es.units[open] == ';' { p = open + 1; continue; }
            let close = css_scan(es, open + 1, end, '}', -1, -1);
            if close >= end { break; }
            let position = pdf_margin_position(es, p, open);
            p = close + 1;
            if position < 0 { continue; }
            // Parse only direct declarations. The ordinary declaration parser
            // skips further nested blocks. Its scratch range never enters the
            // page's own declaration list or inline cache.
            let mark = es.decls.len;
            let flow = es.css_flow;
            css_decl_list(es, open + 1, close);
            margins.used[position] = true;
            // Expand substitutions before compiling content. Layout, logical
            // properties and resource discovery must all see the same tokens.
            let first = margins.decls.len;
            let end_decl = es.decls.len;
            for j in mark..end_decl {
                let d = es.decls[j];
                if d.prop != -3 {
                    let decl = pdf_margin_decl(es, margins, d);
                    margins.decls.push(decl);
                    continue;
                }
                if es.root_st < 0 { continue; }
                let old = es.sub_node;
                es.sub_node = es.styles[es.root_st].node;
                let resolved = css_subst_decl(es, d, es.styles[es.root_st].vars);
                es.sub_node = old;
                if resolved >= 0 {
                    let v = es.strs[resolved];
                    css_decl(es, d.name, v.start, v.start + v.len, d.imp);
                }
                if es.decls.len == end_decl && dict_or(es.css_ids, d.name, -1) == X_CONTENT {
                    // Invalid at computed-value time: an earlier label must not win.
                    es.decls.push(CssDecl { prop: X_CONTENT as i16, name: d.name, v: cv_kw(W_NORMAL), imp: d.imp });
                }
                for k in end_decl..es.decls.len {
                    let decl = pdf_margin_decl(es, margins, es.decls[k]);
                    margins.decls.push(decl);
                }
                es.decls.resize(end_decl);
            }
            margins.blocks.push(PdfMarginBlock { parent: parent, position: position,
                first: first, count: margins.decls.len - first });
            es.decls.resize(mark);
            es.css_flow = flow;
        }
    }
}

// CSS Page 3 §4.2.1: Margin boxes always establish their own formatting
// context in the page margin grid; positioning, display, columns, transforms,
// floats, and flex/grid container properties do not apply.
fn pdf_margin_inapplicable(p: i64) -> bool {
    if p == X_DISPLAY || p == X_POSITION || p == X_FLOAT || p == X_CLEAR { return true; }
    if p >= X_TOP && p <= X_LEFT { return true; }
    if p >= X_FLEX_DIRECTION && p <= X_ORDER { return true; }
    if p >= X_FLEX_GROW && p <= X_COLUMN_GAP { return true; }
    if p == X_TRANSFORM || p == X_TRANSFORM_ORIGIN || p == X_COLUMN_COUNT { return true; }
    if p >= X_GRID_TEMPLATE_COLUMNS && p <= X_JUSTIFY_SELF { return true; }
    if p == X_CONTAIN || p == X_CONTENT_VISIBILITY || p == X_CONTAINER_TYPE || p == X_CONTAINER_NAME { return true; }
    if p == X_RESIZE || p == X_APPEARANCE || p == X_WILL_CHANGE || p == X_SCROLL_BEHAVIOR { return true; }
    if p >= X_TRANSITION_BEHAVIOR && p <= X_TRANSITION_PROPERTY { return true; }
    if p >= X_ANIMATION_DELAY && p <= X_TRANSITION_TIMING_FUNCTION { return true; }
    if p == X_SCROLL_MARGIN_TOP || (p >= X_SCROLL_MARGIN_RIGHT && p <= X_SCROLL_MARGIN_LEFT) { return true; }
    if p == X_MAX_LINES || p == X_CONTINUE || p == X_BLOCK_ELLIPSIS { return true; }
    return false;
}

// Counter properties are not inherited by default. Explicit inherit takes
// the winning page declaration, independently of the current counter value.
fn pdf_margin_op(style: const PdfStyle&, prop: i64, parent: CVal) -> CVal {
    if style.priority[prop] == 0 { return CVal {}; }
    let v = style.values[prop];
    return if v.k == CV_KW && v.s == W_INHERIT { parent } else { v };
}

fn pdf_margin_apply_decl(es: Es&, style: PdfStyle&, d: CssDecl, rank: i64, mode: i64, rtl: bool, decl_index: i64, winner: i64&, page_safety: i64 = 0) {
    if d.prop == -4 && str_eq_ascii(es, d.name, "page-margin-safety") {
        if rank >= style.safety_rank {
            let s = pdf_parse_margin_safety(es, d.v.s, page_safety);
            if s >= 0 { style.safety = s; style.safety_rank = rank; }
        }
        return;
    }
    if d.prop < 0 || d.prop >= NX { return; }
    let p = if d.flow { flow_prop_for(d.prop, mode, rtl) } else { d.prop };
    if p < 0 || p >= NX || pdf_margin_inapplicable(p) { return; }
    if rank >= style.priority[p] {
        style.priority[p] = rank;
        style.values[p] = d.v;
        if p == X_CONTENT { winner = decl_index; }
    }
}

fn pdf_margin_resolve_flow(es: Es&, margins: const PdfMargins&, position: i64, name: i64, index: i64,
    page_mode: i64, page_rtl: bool) -> i64, bool {
    var mode_v = cv_kw(page_mode);
    var dir_v = cv_kw(if page_rtl { W_RTL } else { W_LTR });
    var mode_rank: i64 = 0;
    var dir_rank: i64 = 0;
    for entry in margins.blocks {
        if entry.position != position { continue; }
        let parent = es.named_rules[entry.parent];
        let specificity = pdf_selector(es, parent.name, name, index);
        if specificity < 0 { continue; }
        let layer = css_layer_at(es, parent.layer);
        for i in entry.first..entry.first + entry.count {
            let d = margins.decls[i].d;
            let rank = pdf_decl_rank(d, layer, specificity);
            if d.prop == X_WRITING_MODE && rank >= mode_rank { mode_rank = rank; mode_v = d.v; }
            else if d.prop == X_DIRECTION && rank >= dir_rank { dir_rank = rank; dir_v = d.v; }
        }
    }
    var mode = page_mode;
    if mode_rank > 0 && mode_v.k == CV_KW {
        if mode_v.s == W_INITIAL { mode = W_HORIZONTAL_TB; }
        else if mode_v.s != W_INHERIT && mode_v.s != W_UNSET { mode = mode_v.s; }
    }
    var rtl = page_rtl;
    if dir_rank > 0 && dir_v.k == CV_KW {
        if dir_v.s == W_INITIAL { rtl = false; }
        else if dir_v.s != W_INHERIT && dir_v.s != W_UNSET { rtl = dir_v.s == W_RTL; }
    }
    return mode, rtl;
}

fn pdf_margin_resolve_ex(es: Es&, margins: const PdfMargins&, position: i64, name: i64, index: i64,
    page_mode: i64, page_rtl: bool, style: PdfStyle&, page_safety: i64 = 0) -> i64, i64 {
    style.values = [CVal {}; NX];
    style.priority = [0; NX];
    style.safety = PMS_NONE;
    style.safety_rank = 0;
    let mode, rtl = pdf_margin_resolve_flow(es, margins, position, name, index, page_mode, page_rtl);
    var winner: i64 = -1;
    for entry in margins.blocks {
        if entry.position != position { continue; }
        let parent = es.named_rules[entry.parent];
        let specificity = pdf_selector(es, parent.name, name, index);
        if specificity < 0 { continue; }
        let layer = css_layer_at(es, parent.layer);
        for i in entry.first..entry.first + entry.count {
            let d = margins.decls[i].d;
            let rank = pdf_decl_rank(d, layer, specificity);
            pdf_margin_apply_decl(es, style, d, rank, mode, rtl, i, winner, page_safety);
        }
    }
    if winner < 0 { return -1, -1; }
    let decl = margins.decls[winner];
    if decl.count == 0 { return decl.text, winner; }
    if decl.has_counter && margins.total == 0 { return -1, -1; }
    let ops = PrintCounterStyle { reset: pdf_margin_op(style, X_COUNTER_RESET, margins.sheet.reset),
        increment: pdf_margin_op(style, X_COUNTER_INCREMENT, margins.sheet.increment),
        assigned: pdf_margin_op(style, X_COUNTER_SET, margins.sheet.assigned) };
    let text = pdf_margin_text(es, margins, decl.first, decl.count, ops);
    return text, if text >= 0 { winner } else { -1 };
}

fn pdf_margin_resolve(es: Es&, margins: const PdfMargins&, position: i64, name: i64, index: i64, style: PdfStyle&) -> i64 {
    let page_mode = if es.root_st >= 0 { s_kw(es, es.root_st, X_WRITING_MODE) } else { W_HORIZONTAL_TB };
    let page_rtl = es.root_st >= 0 && s_kw(es, es.root_st, X_DIRECTION) == W_RTL;
    let text, _winner = pdf_margin_resolve_ex(es, margins, position, name, index, page_mode, page_rtl, style);
    return text;
}

// Physical CSS pixels from the upper-left corner of the output paper.
// Sheet fitting applies at paint time. Document zoom and fragment offsets
// never change the size of page furniture.
struct PdfMarginBox {
    text: i64 = -1, ink: i64 = 0, background: i64 = 0,
    x: f64 = 0.0, y: f64 = 0.0, w: f64 = 0.0, h: f64 = 0.0,
    border: f64[4] = [0.0; 4], color: i64[4] = [0; 4],
    padding: f64[4] = [0.0; 4], dotted: bool[4] = [false; 4],
    align: i64 = W_CENTER, valign: i64 = W_MIDDLE,
    advance: f64 = 0.0, line: f64 = 0.0, pen: f64 = 0.0, baseline: f64 = 0.0,
    box: i64 = -1, style: i64 = -1, z_index: i64 = 0, z_auto: bool = true, hidden: bool = false,
}

struct PdfMarginMark {
    styles: i64 = 0, cvals: i64 = 0, cvars: i64 = 0, style_ext: i64 = 0,
    boxes: i64 = 0, b_edges: i64 = 0, b_ext: i64 = 0,
    frags: i64 = 0, ltext: i64 = 0, slices: i64 = 0,
    turn_memos: i64 = 0, turn_last: i64 = 0, row_cache: i64 = 0,
    math_dom: i64 = -1, quote_at: i64 = 0, keep_taint: i64 = 0,
    b_lay: i64 = 0, overflow_cuts: i64 = 0, wide_memos: i64 = 0, wide_last: i64 = 0,
    lay_memos: i64 = 0, lay_last: i64 = 0, shared_styles: i64 = 0,
    cx_st: i64 = -1, cx_lh: i64 = -1, cx_node: i64 = -1, cx_flow: i64 = -1, cx_zoom: f64 = 1.0,
    reg_st: i64 = -1, cvup: i64 = -1, sub_node: i64 = -1, css_flow: bool = false,
}

fn pdf_margin_save(es: const Es&) -> PdfMarginMark {
    return PdfMarginMark {
        styles: es.styles.len, cvals: es.cvals.len, cvars: es.cvars.len, style_ext: es.style_ext.len,
        boxes: es.boxes.len, b_edges: es.b_edges.len, b_ext: es.b_ext.len,
        frags: es.frags.len, ltext: es.ltext.len, slices: es.slices.len,
        turn_memos: es.turn_memos.len, turn_last: es.turn_last.len,
        row_cache: es.cvals.len / NX, math_dom: es.math_dom, quote_at: es.quote_at, keep_taint: es.keep_taint,
        b_lay: es.b_lay.len, overflow_cuts: es.overflow_cuts.len,
        wide_memos: es.wide_memos.len, wide_last: es.wide_last.len,
        lay_memos: es.lay_memos.len, lay_last: es.lay_last.len, shared_styles: es.shared_styles.len,
        cx_st: es.cx_st, cx_lh: es.cx_lh, cx_node: es.cx_node, cx_flow: es.cx_flow, cx_zoom: es.cx_zoom,
        reg_st: es.reg_st, cvup: es.cvup, sub_node: es.sub_node, css_flow: es.css_flow,
    };
}

fn pdf_margin_restore(es: Es&, m: PdfMarginMark) {
    for k in m.styles..es.styles.len {
        if es.fit_styles.count > 0 { es.fit_styles.remove(k); }
        let n = es.styles[k].node;
        if n >= 0 && n < es.nodes.len && es.nodes[n].style == k { es.nodes[n].style = -1; }
    }
    for k in m.boxes..es.boxes.len {
        let n = es.boxes[k].node;
        if n >= 0 && n < es.nodes.len && es.nodes[n].box == k { es.nodes[n].box = -1; }
    }
    es.styles.resize(m.styles);
    es.cvals.resize(m.cvals);
    css_vars_cut(es, m.cvars);
    // SVG images may have populated shared templates with offsets into
    // these temporary style rows. Invalidate both lookup paths together.
    if es.shared_styles.len > m.shared_styles {
        es.shared_at.clear(); es.shared_styles.clear();
        es.shared_rules.clear(); es.shared_hints.clear();
        es.sh_cache_gen += 1;
    }
    es.cx_st = m.cx_st; es.cx_lh = m.cx_lh; es.cx_node = m.cx_node;
    es.cx_flow = m.cx_flow; es.cx_zoom = m.cx_zoom;
    es.reg_st = m.reg_st; es.cvup = m.cvup; es.sub_node = m.sub_node; es.css_flow = m.css_flow;
    es.keep_taint = m.keep_taint;
    es.b_lay.resize(m.b_lay);
    es.overflow_cuts.resize(m.overflow_cuts);
    es.wide_memos.resize(m.wide_memos); es.wide_last.resize(m.wide_last);
    es.lay_memos.resize(m.lay_memos); es.lay_last.resize(m.lay_last); es.lay_debt.resize(m.lay_last);
    es.style_ext.resize(m.style_ext);
    es.boxes.resize(m.boxes);
    es.b_edges.resize(m.b_edges);
    es.b_ext.resize(m.b_ext);
    es.frags.resize(m.frags);
    es.ltext.resize(m.ltext);
    es.slices.resize(m.slices);
    es.turn_memos.resize(m.turn_memos);
    es.turn_last.resize(m.turn_last);
    if style_row_cache.len > m.row_cache { style_row_cache.resize(m.row_cache); }
    es.math_dom = m.math_dom;
    es.quote_at = m.quote_at;
}

// Columns and rows in the physical 3x3 grid formed by the page border
// edges. The four corners have both dimensions fixed. Each non-corner
// edge is resolved as a group in ascending physical coordinate order.
const PDF_MARGIN_COL: i64[16] = [0,1,1,1,2, 2,2,2, 2,1,1,1,0, 0,0,0];
const PDF_MARGIN_ROW: i64[16] = [0,0,0,0,0, 1,1,1, 2,2,2,2,2, 1,1,1];

// CSS Page 3 §6.2 Table 2 default alignment per margin box position.
fn pdf_margin_default_align(pos: i64) -> i64, i64 {
    var align = W_CENTER;
    var valign = W_MIDDLE;
    if pos == 0 || pos == 12 || pos == 3 || pos == 9 { align = W_RIGHT; }
    else if pos == 4 || pos == 8 || pos == 1 || pos == 11 { align = W_LEFT; }
    if pos == 5 || pos == 15 { valign = W_TOP; }
    else if pos == 7 || pos == 13 { valign = W_BOTTOM; }
    return align, valign;
}

fn pdf_margin_finalize_style(es: Es&, st: i64) {
    let at = es.styles[st].values;
    for side in 4 {
        let p = at + X_BORDER_TOP_WIDTH + side;
        let line = at + X_BORDER_TOP_STYLE + side;
        var width = max(0.0, css_in_range(es.cvals[p].a));
        let w = width * es.dpr;
        if w > 0.0 && w != floor(w) {
            let whole = if w < 1.0 { 1.0 } else { floor(w + 0.0001) };
            width = whole / es.dpr;
        }
        let s = es.cvals[line].s;
        if s == W_NONE || s == W_HIDDEN {
            es.cvals[line].a = width;
            es.cvals[p] = cv_px(0.0);
        } else if width != es.cvals[p].a { es.cvals[p] = cv_px(width); }
    }
    style_spaces(es, st);
    if es.col_any { style_colors(es, st); }
    es.cvals[at + X_DISPLAY] = cv_kw(W_BLOCK);
    es.cvals[at + X_POSITION] = cv_kw(W_STATIC);
    es.cvals[at + X_FLOAT] = cv_kw(W_NONE);
    es.cvals[at + X_CLEAR] = cv_kw(W_NONE);
}

fn pdf_margin_apply_passes(es: Es&, st: i64, decls: const PdfStyle&, skip_content: bool) {
    let saved_fs_base = es.fs_base;
    for p in NX {
        if decls.priority[p] == 0 || style_pass(p) != 1 || pdf_margin_inapplicable(p) { continue; }
        style_set(es, st, p, decls.values[p]);
    }
    style_font_base(es, st);
    for pass in 2..5 {
        // Use the same font-size bounds as the document cascade.
        if pass == 3 {
            let at = es.styles[st].values + X_FONT_SIZE;
            let size = css_in_range(s_fs(es, st));
            es.cvals[at].a = if size < 1.1920928955078125e-7 { 0.0 } else { min(10000.0, size) };
        }
        for p in NX {
            if decls.priority[p] == 0 || style_pass(p) != pass || pdf_margin_inapplicable(p) ||
                (skip_content && p == X_CONTENT) { continue; }
            style_set(es, st, p, decls.values[p]);
        }
    }
    es.fs_base = saved_fs_base;
}

fn pdf_margin_build_page_style(es: Es&, page_css: const PdfStyle&) -> i64 {
    let st = style_new(es, -1, es.root_st);
    pdf_margin_apply_passes(es, st, page_css, true);
    pdf_margin_finalize_style(es, st);
    return st;
}

fn pdf_margin_build_style(es: Es&, page_st: i64, pos: i64, decls: const PdfStyle&) -> i64 {
    let st = style_new(es, -1, page_st);
    let at = es.styles[st].values;
    let align, valign = pdf_margin_default_align(pos);
    es.cvals[at + X_DISPLAY] = cv_kw(W_BLOCK);
    es.cvals[at + X_TEXT_ALIGN] = cv_kw(align);
    es.cvals[at + X_VERTICAL_ALIGN] = cv_kw(valign);
    pdf_margin_apply_passes(es, st, decls, false);
    pdf_margin_finalize_style(es, st);
    return st;
}

fn pdf_has_pending_font(es: const Es&, r: i64) -> bool {
    for w in es.web_fonts {
        if w.live && w.face < 0 && !w.wanted && w.realm == r { return true; }
    }
    return false;
}

fn pdf_face_pending(es: const Es&, face: i64, r: i64) -> bool {
    if face < BUILTIN_FACES || face >= es.faces.len { return false; }
    let f = es.faces[face];
    if f.chain < 0 { return false; }
    for k in f.chain_n {
        let x = es.links[f.chain + k];
        if x.face < 0 {
            let slot = -2 - x.face;
            if slot < 0 || slot >= es.web_fonts.len { continue; }
            let w = es.web_fonts[slot];
            if w.live && w.face < 0 && !w.wanted && w.realm == r { return true; }
        }
    }
    return false;
}

fn pdf_margin_probe_font(es: Es&, st: i64, text: i64) {
    let r = es.shown;
    let face = style_face(es, st);
    if !pdf_face_pending(es, face, r) { return; }
    let _sp = face_for(es, face, 32);
    let _zero = face_for(es, face, '0');
    let _x = face_for(es, face, 'x');
    if text >= 0 && pdf_face_pending(es, face, r) {
        let s = es.strs[text];
        var i: i64 = 0;
        while i < s.len && pdf_face_pending(es, face, r) {
            let cp, step = utf16_scalar(es.units[s.start..s.start + s.len], i);
            i += step;
            let _shown = face_for(es, face, max(cp, 32));
        }
    }
}

fn pdf_margin_want_fonts(es: Es&, margins: const PdfMargins&, w: f64, h: f64) {
    if !pdf_has_pending_font(es, es.shown) { return; }
    let mark = pdf_margin_save(es);
    let page_css = pdf_style(es, w, h, -1, -1);
    let page_st = pdf_margin_build_page_style(es, page_css);
    let page_mode = s_kw(es, page_st, X_WRITING_MODE);
    let page_rtl = s_kw(es, page_st, X_DIRECTION) == W_RTL;
    pdf_margin_probe_font(es, page_st, -1);
    var page_scan = PdfStyle { width: w, height: h, values: [CVal {}; NX], priority: [0; NX] };
    var page_rules: PdfDecl[>..] = [];
    pdf_declarations(es, page_scan, page_rules, -1, -1);
    for rule in page_rules {
        if !pdf_has_pending_font(es, es.shown) { break; }
        let d = rule.d;
        if d.prop == X_FONT_FAMILY {
            let tmp = style_new(es, -1, page_st);
            style_set(es, tmp, X_FONT_FAMILY, d.v);
            pdf_margin_probe_font(es, tmp, -1);
        }
    }
    for entry in margins.blocks {
        if !pdf_has_pending_font(es, es.shown) { break; }
        var decls = PdfStyle { width: w, height: h, values: [CVal {}; NX], priority: [0; NX] };
        var winner: i64 = -1;
        for i in entry.first..entry.first + entry.count {
            let d = margins.decls[i].d;
            pdf_margin_apply_decl(es, decls, d, 1, page_mode, page_rtl, i, winner);
        }
        let st = pdf_margin_build_style(es, page_st, entry.position, decls);
        if winner < 0 { pdf_margin_probe_font(es, st, -1); continue; }
        let label = margins.decls[winner];
        pdf_margin_probe_font(es, st, label.raw);
        // A counter or quote makes the label dynamic. Its literal runs can
        // still be the only glyphs covered by a unicode-range face.
        for j in label.first..label.first + label.count {
            if !pdf_has_pending_font(es, es.shown) { break; }
            let part = margins.parts[j];
            if part >= 0 { pdf_margin_probe_font(es, st, part); }
        }
    }
    pdf_margin_restore(es, mark);
}

fn pdf_margin_flush_text(es: Es&, b: i64, st: i64, start: i64) {
    if es.cnt_buf.len <= start { return; }
    let u0 = es.units.len;
    es.units.append(es.cnt_buf[start..]);
    es.cnt_buf.resize(start);
    let piece = str_from_tail(es, u0);
    text_box(es, b, -1, st, piece);
}

// Build the margin box's layout container and inline content children
// (raw text with preserved newlines/spaces for pre-wrap, quotes, counters,
// and inline generated images). Returns (box_id, collapsed_text_id).
fn pdf_margin_populate(es: Es&, margins: const PdfMargins&, decl: const PdfMarginDecl&,
    decls: const PdfStyle&, st: i64) -> i64, i64 {
    let b = box_new(es, -1, -1, st, BX_BLOCK);
    es.boxes[b].ifc = true;
    if decl.count == 0 {
        if decl.raw >= 0 && es.strs[decl.raw].len > 0 { text_box(es, b, -1, st, decl.raw); }
        return b, decl.text;
    }
    let ops = PrintCounterStyle { reset: pdf_margin_op(decls, X_COUNTER_RESET, margins.sheet.reset),
        increment: pdf_margin_op(decls, X_COUNTER_INCREMENT, margins.sheet.increment),
        assigned: pdf_margin_op(decls, X_COUNTER_SET, margins.sheet.assigned) };
    let collapsed = pdf_margin_text(es, margins, decl.first, decl.count, ops, st);
    if collapsed < 0 { return -1, -1; }
    let start = es.cnt_buf.len;
    let saved_quote = es.quote_at;
    es.quote_at = 0;
    var pictures: i64 = 0;
    var img_st: i64 = -1;
    for i in decl.first..decl.first + decl.count {
        let id = margins.parts[i];
        if id == PDF_IMAGE {
            pdf_margin_flush_text(es, b, st, start);
            // Inline images must use initial vertical-align (baseline) and
            // auto size rather than inheriting the margin box's cell style.
            if img_st < 0 {
                img_st = style_new(es, -1, st);
                let iat = es.styles[img_st].values;
                es.cvals[iat + X_DISPLAY] = cv_kw(W_INLINE);
                es.cvals[iat + X_CONTENT] = sv(es, st, X_CONTENT);
            }
            let img = box_new(es, b, -1, img_st, BX_REPL);
            es.boxes[img].ctl = CT_GENERATED as u8;
            es.boxes[img].inl = true;
            es.boxes[img].anon = true;
            if pictures > 0 { let ext = bx_ext_at(es, img); es.b_ext[ext].picture = pictures as i32; }
            pictures += 1;
            continue;
        }
        if id <= PDF_OPEN_QUOTE && id >= PDF_NO_CLOSE_QUOTE {
            let q = css_quote(es, st, pdf_margin_quote_word(es, id));
            if q >= 0 {
                let s = es.strs[q];
                for j in s.start..s.start + s.len { es.cnt_buf.push(es.units[j]); }
            }
            continue;
        }
        if id < 0 {
            let _ok, value = pdf_margin_counter_val(es, margins, id, ops);
            cnt_decimal(es, value, 0);
            continue;
        }
        let s = es.strs[id];
        for j in s.start..s.start + s.len { es.cnt_buf.push(es.units[j]); }
    }
    pdf_margin_flush_text(es, b, st, start);
    es.quote_at = saved_quote;
    return b, collapsed;
}

// Measure the content block-size of margin box `b` at a definite inner inline
// content size without mutating persistent fragments or layout text.
fn pdf_margin_measure_block(es: Es&, b: i64, is_vert: bool, inline_cw: f64) -> f64 {
    if b < 0 || es.boxes[b].first < 0 { return 0.0; }
    let cw = max(0.0, inline_cw);
    let frags_mark = es.frags.len;
    let ltext_mark = es.ltext.len;
    let slices_mark = es.slices.len;
    let old_f0 = es.boxes[b].f0;
    let old_fn = es.boxes[b].fn_;
    let had_edges = es.boxes[b].edges >= 0;
    let saved_edges = if had_edges { es.b_edges[es.boxes[b].edges] } else { BoxEdges {} };
    if had_edges { es.b_edges[es.boxes[b].edges] = BoxEdges {}; }
    var h = 0.0;
    if !is_vert {
        h = lay_inline(es, b, cw, -1.0);
    } else {
        let st = es.boxes[b].st;
        let wm = s_kw(es, st, X_WRITING_MODE);
        let axis = writing_axis(wm);
        let back = axis < 0;
        let up = axis == 2;
        let sideways = axis == 2 || wm == W_SIDEWAYS_RL;
        let outer = es.axis_box;
        let was_lr = es.axis_lr;
        let was_sw = es.axis_sideways;
        es.axis_box = b; es.axis_lr = !back; es.axis_sideways = sideways;
        let amark = es.axis_styles.len;
        axis_open_subtree(es, b, back, up, false);
        h = lay_inline(es, b, cw, -1.0);
        es.axis_box = outer; es.axis_lr = was_lr; es.axis_sideways = was_sw;
        axis_leave(es, back, amark);
    }
    if had_edges { es.b_edges[es.boxes[b].edges] = saved_edges; }
    es.boxes[b].f0 = old_f0;
    es.boxes[b].fn_ = old_fn;
    es.frags.resize(frags_mark);
    es.ltext.resize(ltext_mark);
    es.slices.resize(slices_mark);
    return h;
}

fn pdf_margin_len_limit(es: Es&, st: i64, prop: i64, cb: f64, edges: f64,
    c_min: f64, c_max: f64, avail: f64) -> f64, bool {
    let v = sv(es, st, prop);
    let border_box = s_kw(es, st, X_BOX_SIZING) == W_BORDER_BOX;
    if v.k == CV_KW {
        if v.s == W_AUTO || v.s == W_NONE { return 0.0, false; }
        if v.s == W_MIN_CONTENT { return c_min + edges, true; }
        if v.s == W_MAX_CONTENT { return c_max + edges, true; }
        if v.s == W_FIT_CONTENT { return min(c_max, max(c_min, max(0.0, avail - edges))) + edges, true; }
        return 0.0, false;
    }
    if v.k != CV_LEN && v.k != CV_CALC { return 0.0, false; }
    let raw = max(0.0, css_in_range(s_len(es, st, prop, cb)));
    let sz = if border_box { max(edges, raw) } else { raw + edges };
    return max(edges, sz), true;
}

fn pdf_margin_axis_spec(es: Es&, st: i64, vertical: bool, cb: f64, edges: f64,
    c_min: f64, c_max: f64, m_a: f64, m_b: f64) -> bool, f64, f64, f64 {
    let prop = if vertical { X_HEIGHT } else { X_WIDTH };
    let min_p = if vertical { X_MIN_HEIGHT } else { X_MIN_WIDTH };
    let max_p = if vertical { X_MAX_HEIGHT } else { X_MAX_WIDTH };
    let avail = max(0.0, cb - m_a - m_b);
    let min_v, has_min = pdf_margin_len_limit(es, st, min_p, cb, edges, c_min, c_max, avail);
    let max_v, has_max = pdf_margin_len_limit(es, st, max_p, cb, edges, c_min, c_max, avail);
    let lo = if has_min { max(edges, min_v) } else { edges };
    let hi = if has_max { max(lo, max_v) } else { 1.0e30 };
    let val, definite = pdf_margin_len_limit(es, st, prop, cb, edges, c_min, c_max, avail);
    if !definite { return true, 0.0, lo, hi; }
    return false, max(lo, min(hi, val)), lo, hi;
}

// CSS Page 3 §5.3.3 cross-axis and corner constraint solver.
// `outer` faces the paper edge; `inner` faces the page area.
// Returns (border_box_size, physical_start_pos).
fn pdf_margin_solve_axis(es: Es&, st: i64, vertical: bool, cb_start: f64, cb: f64,
    edges: f64, c_min: f64, c_max: f64, outer_first: bool,
    m_outer: f64, auto_outer: bool, m_inner: f64, auto_inner: bool,
    safety: i64 = 0, safe_inset: f64 = 0.0) -> f64, f64 {
    let safe = if safety != PMS_NONE && safe_inset > 0.0 { safe_inset } else { 0.0 };
    var u_outer = if auto_outer { safe }
        else if safety == PMS_ADD { m_outer + safe }
        else if safety == PMS_CLAMP { max(m_outer, safe) }
        else { m_outer };
    var u_inner = if auto_inner { 0.0 } else { m_inner };
    let is_auto, fixed_sz, lo, hi = pdf_margin_axis_spec(es, st, vertical, cb, edges, c_min, c_max, u_outer, u_inner);
    var box_sz = fixed_sz;
    if is_auto {
        let available = cb - u_outer - u_inner;
        box_sz = max(lo, min(hi, available));
        if box_sz == available { return box_sz, cb_start + (if outer_first { u_outer } else { u_inner }); }
        // A min/max constraint made the size definite. Solve again with
        // the original auto margins, just as for a specified size.
    }
    if auto_outer && auto_inner {
        let room = max(0.0, cb - box_sz);
        u_inner = room * 0.5;
        u_outer = cb - box_sz - u_inner;
        if safe > 0.0 && u_outer < safe {
            let shift = min(safe - u_outer, max(0.0, u_inner));
            u_outer += shift;
            u_inner -= shift;
        }
    } else if auto_inner {
        u_inner = max(0.0, cb - box_sz - u_outer);
        u_outer = cb - box_sz - u_inner;
    } else {
        u_outer = cb - box_sz - u_inner;
    }
    let pos = if outer_first { cb_start + u_outer } else { cb_start + u_inner };
    return box_sz, pos;
}

// CSS Page 3 §5.3.2.2 proportional two-box distribution across all 3 regimes:
// (1) max fits -> distribute surplus by max; (2) min fits, max exceeds ->
// start at min and distribute by (max - min); (3) min exceeds -> shrink by min.
fn pdf_margin_distribute(avail: f64, min_a: f64, max_a: f64, min_b: f64, max_b: f64) -> f64, f64 {
    let max_sum = max_a + max_b;
    let min_sum = min_a + min_b;
    if max_sum <= avail {
        if max_sum <= 0.0 { return avail * 0.5, avail * 0.5; }
        let unused = avail - max_sum;
        return max_a + unused * max_a / max_sum, max_b + unused * max_b / max_sum;
    }
    if min_sum <= avail {
        let flex_a = max(0.0, max_a - min_a);
        let flex_b = max(0.0, max_b - min_b);
        let total = flex_a + flex_b;
        if total <= 0.0 { return min_a, min_b; }
        let unused = avail - min_sum;
        return min_a + unused * flex_a / total, min_b + unused * flex_b / total;
    }
    if min_sum <= 0.0 { return avail * 0.5, avail * 0.5; }
    let unused = avail - min_sum;
    return min_a + unused * min_a / min_sum, min_b + unused * min_b / min_sum;
}

struct MarginWork {
    gen: bool = false, is_vert: bool = false,
    box: i64 = -1, style: i64 = -1, text: i64 = -1, safety: i64 = 0,
    cb_x: f64 = 0.0, cb_y: f64 = 0.0, cb_w: f64 = 0.0, cb_h: f64 = 0.0,
    border: f64[4] = [0.0; 4], padding: f64[4] = [0.0; 4],
    m: f64[4] = [0.0; 4], m_auto: bool[4] = [false; 4],
    inl_min: f64 = 0.0, inl_max: f64 = 0.0,
    x: f64 = 0.0, y: f64 = 0.0, w: f64 = 0.0, h: f64 = 0.0,
}

fn pdf_margin_edge_solve(es: Es&, work: MarginWork[16]&, first: i64, step: i64, vertical: bool,
    start: f64, room: f64, cross_start: f64, cross_room: f64, cross_outer_first: bool) {
    let idx = [first, first + step, first + step * 2];
    var main_min = [0.0; 3];
    var main_max = [0.0; 3];
    var main_edges = [0.0; 3];
    var m_start = [0.0; 3];
    var m_end = [0.0; 3];
    var is_auto = [false; 3];
    var fixed_box = [0.0; 3];
    var min_lim = [0.0; 3];
    var max_lim = [1.0e30; 3];

    // Step 1: Boxes whose inline axis is the cross axis resolve cross-axis
    // first so we can measure their laid-out block-size along the main axis.
    for k in 3 {
        let j = idx[k];
        if !work[j].gen { continue; }
        let w = work[j];
        let st = w.style;
        let dx = w.border[3] + w.padding[3] + w.padding[1] + w.border[1];
        let dy = w.border[0] + w.padding[0] + w.padding[2] + w.border[2];
        main_edges[k] = if vertical { dy } else { dx };
        // CSS Page 3 §5.3.2: main-axis auto margins are treated as 0.
        if vertical {
            m_start[k] = if w.m_auto[0] { 0.0 } else { w.m[0] };
            m_end[k] = if w.m_auto[2] { 0.0 } else { w.m[2] };
        } else {
            m_start[k] = if w.m_auto[3] { 0.0 } else { w.m[3] };
            m_end[k] = if w.m_auto[1] { 0.0 } else { w.m[1] };
        }
        if w.is_vert != vertical {
            let cross_edges = if vertical { dx } else { dy };
            let o_side = if vertical { if cross_outer_first { 3 } else { 1 } } else { if cross_outer_first { 0 } else { 2 } };
            let i_side = if vertical { if cross_outer_first { 1 } else { 3 } } else { if cross_outer_first { 2 } else { 0 } };
            let c_sz, c_pos = pdf_margin_solve_axis(es, st, !vertical, cross_start, cross_room,
                cross_edges, w.inl_min, w.inl_max, cross_outer_first,
                w.m[o_side], w.m_auto[o_side], w.m[i_side], w.m_auto[i_side],
                w.safety, es.page_settings.safe_inset);
            if vertical { work[j].w = c_sz; work[j].x = c_pos; }
            else { work[j].h = c_sz; work[j].y = c_pos; }
            let blk = pdf_margin_measure_block(es, w.box, w.is_vert, c_sz - cross_edges);
            main_min[k] = blk;
            main_max[k] = blk;
        } else {
            main_min[k] = w.inl_min;
            main_max[k] = w.inl_max;
        }
        let a, fsz, lo, hi = pdf_margin_axis_spec(es, st, vertical, room, main_edges[k],
            main_min[k], main_max[k], m_start[k], m_end[k]);
        is_auto[k] = a;
        fixed_box[k] = fsz;
        min_lim[k] = lo;
        max_lim[k] = hi;
    }

    // First distribute using intrinsic sizes, then fix boxes that hit a
    // limit and redistribute their space (§5.3.2.3). Each retry fixes at
    // least one of the three boxes. Resolve maxima before minima.
    var outer = [0.0; 3];
    for _pass in 4 {
        var min_outer = [0.0; 3];
        var max_outer = [0.0; 3];
        for k in 3 {
            let ms = m_start[k] + m_end[k];
            outer[k] = fixed_box[k] + ms;
            if is_auto[k] {
                min_outer[k] = max(0.0, main_min[k] + main_edges[k] + ms);
                max_outer[k] = max(min_outer[k], main_max[k] + main_edges[k] + ms);
            }
        }
        if work[idx[1]].gen {
            if is_auto[1] {
                outer[1] = room;
                for side in [0, 2] {
                    var center = max(0.0, room - 2.0 * outer[side]);
                    if is_auto[side] {
                        center = room / 3.0;
                        if max_outer[side] > 0.0 || max_outer[1] > 0.0 {
                            let _double, share = pdf_margin_distribute(room,
                                2.0 * min_outer[side], 2.0 * max_outer[side], min_outer[1], max_outer[1]);
                            center = share;
                        }
                    }
                    outer[1] = min(outer[1], center);
                }
            }
            let half = max(0.0, (room - outer[1]) * 0.5);
            if is_auto[0] { outer[0] = half; }
            if is_auto[2] { outer[2] = half; }
        } else if is_auto[0] && is_auto[2] {
            let a, c = pdf_margin_distribute(room, min_outer[0], max_outer[0], min_outer[2], max_outer[2]);
            outer[0] = a; outer[2] = c;
        } else if is_auto[0] { outer[0] = max(0.0, room - outer[2]); }
        else if is_auto[2] { outer[2] = max(0.0, room - outer[0]); }
        var changed = false;
        for limit in 2 {
            for k in 3 {
                if !is_auto[k] { continue; }
                let size = outer[k] - m_start[k] - m_end[k];
                if limit == 0 && size > max_lim[k] { fixed_box[k] = max_lim[k]; }
                else if limit == 1 && size < min_lim[k] { fixed_box[k] = min_lim[k]; }
                else { continue; }
                is_auto[k] = false;
                changed = true;
            }
            if changed { break; }
        }
        if !changed { break; }
    }

    // Step 4: Convert outer sizes to border-box sizes and physical positions,
    // then solve the cross axis for boxes whose inline axis is the main axis.
    for k in 3 {
        let j = idx[k];
        if !work[j].gen { continue; }
        let ms = m_start[k] + m_end[k];
        let bsz = if is_auto[k] { max(min_lim[k], min(max_lim[k], outer[k] - ms)) } else { fixed_box[k] };
        let eff_outer = bsz + ms;
        let pos = if k == 0 { start + m_start[0] }
            else if k == 1 { start + (room - eff_outer) * 0.5 + m_start[1] }
            else { start + room - eff_outer + m_start[2] };
        if vertical { work[j].h = bsz; work[j].y = pos; }
        else { work[j].w = bsz; work[j].x = pos; }

        let w = work[j];
        if w.is_vert == vertical {
            let dx = w.border[3] + w.padding[3] + w.padding[1] + w.border[1];
            let dy = w.border[0] + w.padding[0] + w.padding[2] + w.border[2];
            let cross_edges = if vertical { dx } else { dy };
            let blk = pdf_margin_measure_block(es, w.box, w.is_vert, bsz - main_edges[k]);
            let o_side = if vertical { if cross_outer_first { 3 } else { 1 } } else { if cross_outer_first { 0 } else { 2 } };
            let i_side = if vertical { if cross_outer_first { 1 } else { 3 } } else { if cross_outer_first { 2 } else { 0 } };
            let c_sz, c_pos = pdf_margin_solve_axis(es, w.style, !vertical, cross_start, cross_room,
                cross_edges, blk, blk, cross_outer_first,
                w.m[o_side], w.m_auto[o_side], w.m[i_side], w.m_auto[i_side],
                w.safety, es.page_settings.safe_inset);
            if vertical { work[j].w = c_sz; work[j].x = c_pos; }
            else { work[j].h = c_sz; work[j].y = c_pos; }
        }
    }
}

fn pdf_margin_final_layout(es: Es&, w: const MarginWork&, b_out: PdfMarginBox&) {
    let b = w.box;
    let st = w.style;
    if b < 0 || es.boxes[b].first < 0 { return; }
    let va = s_kw(es, st, X_VERTICAL_ALIGN);
    let bt = w.border[0]; let br = w.border[1]; let bb = w.border[2]; let bl = w.border[3];
    let pt = w.padding[0]; let pr = w.padding[1]; let pb = w.padding[2]; let pl = w.padding[3];
    if !w.is_vert {
        let e = bx_edges_at(es, b);
        es.b_edges[e] = BoxEdges { pt: pt, pr: pr, pb: pb, pl: pl, bt: bt, br: br, bb: bb, bl: bl };
        let cw = max(0.0, w.w - bl - pl - pr - br);
        let ch = max(0.0, w.h - bt - pt - pb - bb);
        es.boxes[b].w = w.w; es.boxes[b].h = w.h;
        let content_h = lay_inline(es, b, cw, ch);
        let room = ch - content_h;
        let dy = if va == W_BOTTOM { room } else if va == W_MIDDLE { room * 0.5 } else { 0.0 };
        if dy != 0.0 { shift_inside(es, b, dy); }
        es.boxes[b].x = w.x; es.boxes[b].y = w.y;
        es.boxes[b].ax = w.x; es.boxes[b].ay = w.y;
    } else {
        let wm = s_kw(es, st, X_WRITING_MODE);
        let axis = writing_axis(wm);
        let back = axis < 0;
        let up = axis == 2;
        let sideways = axis == 2 || wm == W_SIDEWAYS_RL;
        let e = bx_edges_at(es, b);
        // Logical edges in vertical writing mode match turn_edges(cross=false).
        let lpt = if back { pr } else { pl }; let lpb = if back { pl } else { pr };
        let lpl = if up { pb } else { pt }; let lpr = if up { pt } else { pb };
        let lbt = if back { br } else { bl }; let lbb = if back { bl } else { br };
        let lbl = if up { bb } else { bt }; let lbr = if up { bt } else { bb };
        es.b_edges[e] = BoxEdges { pt: lpt, pr: lpr, pb: lpb, pl: lpl, bt: lbt, br: lbr, bb: lbb, bl: lbl };
        let log_w = w.h; let log_h = w.w;
        let cw = max(0.0, log_w - lbl - lpl - lpr - lbr);
        let ch = max(0.0, log_h - lbt - lpt - lpb - lbb);
        let outer = es.axis_box; let was_lr = es.axis_lr; let was_sw = es.axis_sideways;
        es.axis_box = b; es.axis_lr = !back; es.axis_sideways = sideways;
        let amark = es.axis_styles.len;
        axis_open_subtree(es, b, back, up, false);
        es.boxes[b].w = log_w; es.boxes[b].h = log_h;
        let content_h = lay_inline(es, b, cw, ch);
        let room = ch - content_h;
        let dy = if va == W_BOTTOM { room } else if va == W_MIDDLE { room * 0.5 } else { 0.0 };
        if dy != 0.0 { shift_inside(es, b, dy); }
        es.axis_box = outer; es.axis_lr = was_lr; es.axis_sideways = was_sw;
        axis_leave(es, back, amark);
        axis_close_subtree(es, b, w.w, w.h, back, up);
        es.boxes[b].x = w.x; es.boxes[b].y = w.y;
        es.boxes[b].ax = w.x; es.boxes[b].ay = w.y;
    }
    // These boxes bypass document placement, which normally propagates
    // opacity to text fragments and replaced images.
    let alpha = max(0.0, min(1.0, s_num(es, st, X_OPACITY, 1.0)));
    bx_set_alpha(es, b, alpha);
    var c = es.boxes[b].first;
    while c >= 0 {
        bx_set_alpha(es, c, alpha);
        if es.boxes[c].kind == BX_TEXT {
            es.boxes[c].ax = w.x;
            es.boxes[c].ay = w.y;
        } else {
            es.boxes[c].ax = w.x + es.boxes[c].x;
            es.boxes[c].ay = w.y + es.boxes[c].y;
        }
        c = es.boxes[c].next;
    }
    // Expose first-fragment metrics for offline geometry assertions.
    b_out.line = line_height(es, st);
    let f0 = es.boxes[b].f0;
    let fn_ = es.boxes[b].fn_;
    for j in f0..f0 + fn_ {
        let f = es.frags[j];
        if f.k == 1 {
            b_out.pen = w.x + f.x;
            b_out.baseline = w.y + f.base;
            b_out.advance = f.w;
            break;
        }
    }
}

fn pdf_margin_layout(es: Es&, margins: const PdfMargins&, page: const PrintSheet&, index: i64, boxes: PdfMarginBox[16]&) -> bool {
    boxes = [PdfMarginBox {}; 16];
    if !es.print || es.root_st < 0 || margins.blocks.len == 0 { return false; }
    if es.page_settings.scale <= 0.0 || page.k <= 0.0 { return false; }
    let k = page.k / es.page_settings.scale;
    let f = page.frame;
    let x = [f.inset_x / k, (page.ml - f.padding[3] - f.border[3]) / k,
        (page.ml + page.w * page.k + f.padding[1] + f.border[1]) / k, (page.pw - f.inset_x) / k];
    let y = [f.inset_y / k, (page.mt - f.padding[0] - f.border[0]) / k,
        (page.ph - page.mb + f.padding[2] + f.border[2]) / k, (page.ph - f.inset_y) / k];

    // Viewport units inside @page and margin boxes resolve against the
    // default page box size (CSS Values 4 / CSSWG #5437).
    let saved_vw = es.vw;
    let saved_vh = es.vh;
    let def_w = es.page_settings.width;
    let def_h = es.page_settings.height;
    if def_w > 0.0 && def_h > 0.0 { es.vw = def_w; es.vh = def_h; }

    let page_css = pdf_style(es, def_w, def_h, page.name, index);
    let page_st = pdf_margin_build_page_style(es, page_css);
    let page_mode = s_kw(es, page_st, X_WRITING_MODE);
    let page_rtl = s_kw(es, page_st, X_DIRECTION) == W_RTL;

    var work = [MarginWork {}; 16];
    var generated = false;
    var decls = PdfStyle { width: 0.0, height: 0.0, values: [CVal {}; NX], priority: [0; NX] };
    for i in 16 {
        if !margins.used[i] { continue; }
        let resolved, winner = pdf_margin_resolve_ex(es, margins, i, page.name, index, page_mode, page_rtl, decls, page_css.safety);
        if resolved < 0 || winner < 0 { continue; }
        let st = pdf_margin_build_style(es, page_st, i, decls);
        let b, text = pdf_margin_populate(es, margins, margins.decls[winner], decls, st);
        if b < 0 || text < 0 { continue; }
        generated = true;
        let col = PDF_MARGIN_COL[i];
        let row = PDF_MARGIN_ROW[i];
        let cb_w = max(0.0, x[col + 1] - x[col]);
        let cb_h = max(0.0, y[row + 1] - y[row]);
        let is_vert = writing_axis(s_kw(es, st, X_WRITING_MODE)) != 0;
        var w = MarginWork {
            gen: true, is_vert: is_vert, box: b, style: st, text: text, safety: decls.safety,
            cb_x: x[col], cb_y: y[row], cb_w: cb_w, cb_h: cb_h,
        };
        // CSS Page 3 §5.3.1: vertical percentage margins/padding resolve
        // against cb_h; horizontal ones resolve against cb_w.
        for side in 4 {
            let basis = if side % 2 == 0 { cb_h } else { cb_w };
            w.border[side] = s_px(es, st, X_BORDER_TOP_WIDTH + side);
            w.padding[side] = max(0.0, css_in_range(s_len(es, st, X_PADDING_TOP + side, basis)));
            w.m_auto[side] = s_kw(es, st, X_MARGIN_TOP + side) == W_AUTO;
            w.m[side] = if w.m_auto[side] { 0.0 } else { css_in_range(s_len(es, st, X_MARGIN_TOP + side, basis)) };
        }
        if es.boxes[b].first >= 0 {
            if !is_vert {
                let lo, hi = intrinsic_content(es, b);
                w.inl_min = lo; w.inl_max = hi;
            } else {
                let lo, hi = orthogonal_intrinsic_height(es, b, true);
                w.inl_min = lo; w.inl_max = hi;
            }
        }
        work[i] = w;
    }
    if !generated {
        es.vw = saved_vw; es.vh = saved_vh;
        return false;
    }

    // Solve the four corners independently (inline axis first, then block axis).
    for i in [0, 4, 8, 12] {
        if !work[i].gen { continue; }
        let w = work[i];
        let col = PDF_MARGIN_COL[i];
        let row = PDF_MARGIN_ROW[i];
        let dx = w.border[3] + w.padding[3] + w.padding[1] + w.border[1];
        let dy = w.border[0] + w.padding[0] + w.padding[2] + w.border[2];
        let h_outer = if col == 0 { 3 } else { 1 };
        let h_inner = if col == 0 { 1 } else { 3 };
        let v_outer = if row == 0 { 0 } else { 2 };
        let v_inner = if row == 0 { 2 } else { 0 };
        let safe_in = es.page_settings.safe_inset;
        if !w.is_vert {
            let bw, bx = pdf_margin_solve_axis(es, w.style, false, w.cb_x, w.cb_w,
                dx, w.inl_min, w.inl_max, col == 0,
                w.m[h_outer], w.m_auto[h_outer], w.m[h_inner], w.m_auto[h_inner],
                w.safety, safe_in);
            let blk = pdf_margin_measure_block(es, w.box, false, bw - dx);
            let bh, by = pdf_margin_solve_axis(es, w.style, true, w.cb_y, w.cb_h,
                dy, blk, blk, row == 0,
                w.m[v_outer], w.m_auto[v_outer], w.m[v_inner], w.m_auto[v_inner],
                w.safety, safe_in);
            work[i].x = bx; work[i].y = by; work[i].w = bw; work[i].h = bh;
        } else {
            let bh, by = pdf_margin_solve_axis(es, w.style, true, w.cb_y, w.cb_h,
                dy, w.inl_min, w.inl_max, row == 0,
                w.m[v_outer], w.m_auto[v_outer], w.m[v_inner], w.m_auto[v_inner],
                w.safety, safe_in);
            let blk = pdf_margin_measure_block(es, w.box, true, bh - dy);
            let bw, bx = pdf_margin_solve_axis(es, w.style, false, w.cb_x, w.cb_w,
                dx, blk, blk, col == 0,
                w.m[h_outer], w.m_auto[h_outer], w.m[h_inner], w.m_auto[h_inner],
                w.safety, safe_in);
            work[i].x = bx; work[i].y = by; work[i].w = bw; work[i].h = bh;
        }
    }

    // Solve the four non-corner edges as 3-box groups.
    pdf_margin_edge_solve(es, work, 1, 1, false, x[1], max(0.0, x[2] - x[1]), y[0], max(0.0, y[1] - y[0]), true);
    pdf_margin_edge_solve(es, work, 5, 1, true, y[1], max(0.0, y[2] - y[1]), x[2], max(0.0, x[3] - x[2]), false);
    pdf_margin_edge_solve(es, work, 11, -1, false, x[1], max(0.0, x[2] - x[1]), y[2], max(0.0, y[3] - y[2]), false);
    pdf_margin_edge_solve(es, work, 15, -1, true, y[1], max(0.0, y[2] - y[1]), x[0], max(0.0, x[1] - x[0]), true);

    // Final inline/vertical layout and paint metadata for all generated boxes.
    for i in 16 {
        if !work[i].gen { continue; }
        let w = work[i];
        let st = w.style;
        let vis = s_kw(es, st, X_VISIBILITY);
        let hidden = vis == W_HIDDEN || vis == W_COLLAPSE;
        let zv = sv(es, st, X_Z_INDEX);
        let z_auto = zv.k != CV_NUM;
        let z_index = if z_auto { 0 } else { floor(zv.a + 0.5) as! i64 };
        var out = PdfMarginBox {
            text: w.text,
            ink: if hidden { 0 } else { s_color_own(es, st) },
            background: if hidden { 0 } else { s_color(es, st, X_BACKGROUND_COLOR) },
            x: w.x, y: w.y, w: w.w, h: w.h,
            border: w.border, padding: w.padding,
            align: s_kw(es, st, X_TEXT_ALIGN),
            valign: s_kw(es, st, X_VERTICAL_ALIGN),
            box: w.box, style: st, z_index: z_index, z_auto: z_auto, hidden: hidden,
        };
        for side in 4 {
            let bs = s_kw(es, st, X_BORDER_TOP_STYLE + side);
            out.dotted[side] = bs == W_DOTTED;
            if !hidden && bs != W_NONE && bs != W_HIDDEN {
                out.color[side] = s_color(es, st, X_BORDER_TOP_COLOR + side);
            }
        }
        pdf_margin_final_layout(es, w, out);
        boxes[i] = out;
    }

    es.vw = saved_vw;
    es.vh = saved_vh;
    return true;
}

fn pdf_margin_paint_one(es: Es&, o: u8[>..]&, images: PdfImages&, g: const PdfPage&, b: const PdfMarginBox&, bg: bool) {
    if b.text < 0 || b.hidden { return; }
    let right = b.x + b.w;
    let bottom = b.y + b.h;
    let alpha = max(0.0, min(1.0, s_num(es, b.style, X_OPACITY, 1.0)));
    if alpha <= 0.0 { return; }
    if bg {
        pdf_rect(es, o, g, b.x, b.y, right, bottom, b.background, alpha);
        if sv(es, b.style, X_BACKGROUND_IMAGE).k == CV_STR {
            let br = Rect { x: b.x, y: b.y, w: b.w, h: b.h };
            let pr = Rect {
                x: b.x + b.border[3], y: b.y + b.border[0],
                w: max(0.0, b.w - b.border[3] - b.border[1]),
                h: max(0.0, b.h - b.border[0] - b.border[2]),
            };
            let cr = Rect {
                x: pr.x + b.padding[3], y: pr.y + b.padding[0],
                w: max(0.0, pr.w - b.padding[3] - b.padding[1]),
                h: max(0.0, pr.h - b.padding[0] - b.padding[2]),
            };
            pdf_art(es, o, images, g, PDF_SHEET, -1, br, [br, pr, cr], b.style, alpha);
        }
    }
    pdf_edge(es, o, g, b.x, b.y, right, b.y + b.border[0], b.color[0], alpha, b.dotted[0]);
    pdf_edge(es, o, g, right - b.border[1], b.y, right, bottom, b.color[1], alpha, b.dotted[1]);
    pdf_edge(es, o, g, b.x, bottom - b.border[2], right, bottom, b.color[2], alpha, b.dotted[2]);
    pdf_edge(es, o, g, b.x, b.y, b.x + b.border[3], bottom, b.color[3], alpha, b.dotted[3]);
    if b.box >= 0 {
        let q = es.boxes[b.box];
        for j in q.f0..q.f0 + q.fn_ {
            pdf_item(es, o, images, g, DItem { k: 2, box: b.box as i32, f: j }, bg);
        }
        var c = q.first;
        while c >= 0 {
            if es.boxes[c].kind == BX_REPL {
                pdf_item(es, o, images, g, DItem { k: 1, box: c, f: 0 }, bg);
            }
            c = es.boxes[c].next;
        }
    }
}

// Paint one z-index band of margin boxes in CSS Page 3 §6.3 order:
// layer < 0: negative z-index (ascending z-index, tie-broken clockwise 0..15)
// layer == 0: z-index auto/0 (clockwise 0..15), then positive z-index (ascending z, clockwise 0..15)
// layer > 0: all margin boxes in full z-index stacking order (negative, auto/0, positive).
fn pdf_margin_paint_layer(es: Es&, o: u8[>..]&, images: PdfImages&, page: const PrintSheet&,
    boxes: const PdfMarginBox[16]&, bg: bool, layer: i64) {
    if es.page_settings.scale <= 0.0 || page.k <= 0.0 { return; }
    let k = page.k / es.page_settings.scale;
    let g = PdfPage { width: page.pw / k, x: 0.0, y: page.ph, top: 0.0, bottom: page.ph / k, k: k };
    var order: i64[16] = [0; 16];
    var n: i64 = 0;
    for i in 16 {
        let b = boxes[i];
        if b.text < 0 || b.hidden { continue; }
        let neg = !b.z_auto && b.z_index < 0;
        if layer < 0 && !neg { continue; }
        if layer == 0 && neg { continue; }
        order[n] = i;
        n += 1;
    }
    // Insertion sort by (effective z-index, clockwise position 0..15).
    for i in 1..n {
        let cur = order[i];
        let cz = if boxes[cur].z_auto { 0 } else { boxes[cur].z_index };
        var j = i;
        while j > 0 {
            let prev = order[j - 1];
            let pz = if boxes[prev].z_auto { 0 } else { boxes[prev].z_index };
            if pz < cz || (pz == cz && prev < cur) { break; }
            order[j] = prev;
            j -= 1;
        }
        order[j] = cur;
    }
    for i in n {
        pdf_margin_paint_one(es, o, images, g, boxes[order[i]], bg);
    }
}

// The PDF surface already applies page-orientation to the entire sheet.
// Use the same base fonts, advances, colour and alpha resources as the body.
fn pdf_margin_paint(es: Es&, o: u8[>..]&, images: PdfImages&, page: const PrintSheet&, boxes: const PdfMarginBox[16]&, bg: bool) {
    pdf_margin_paint_layer(es, o, images, page, boxes, bg, 1);
}
