// Print-only prototype. Build once from the active sheets after pagination,
// consume before the next style update, and discard with the print job.
// The parent keeps its selector and layer. Repeated rules stay in source order.
import ks_pdf;

// Physical order is clockwise from the upper-left corner. Layout will
// size each edge's three boxes together and the corners independently.
const PDF_MARGIN_NAMES: const u8[:][16] = [
    "top-left-corner", "top-left", "top-center", "top-right", "top-right-corner",
    "right-top", "right-middle", "right-bottom",
    "bottom-right-corner", "bottom-right", "bottom-center", "bottom-left", "bottom-left-corner",
    "left-bottom", "left-middle", "left-top"
];

struct PdfMarginBlock { parent: i64, position: i64, first: i64, count: i64 }
root struct PdfMargins {
    blocks: PdfMarginBlock[>..] = [],
    decls: CssDecl[>..] = [],
}

fn pdf_margin_position(es: Es&, start: i64, end: i64) -> i64 {
    if es.units[start] as i64 != '@' { return -1; }
    var sp = SelP { pos: start + 1, end: end };
    let id = sp_ident(es, sp, false);
    if id < 0 || css_skip(es, sp.pos, end) != end { return -1; }
    let key = str_lower_ascii(es, id); // Escapes can produce uppercase ASCII.
    for name, i in PDF_MARGIN_NAMES {
        if str_eq_ascii(es, key, name) { return i; }
    }
    return -1;
}

fn pdf_margin_rules(es: Es&, margins: PdfMargins&) {
    margins.blocks.clear();
    margins.decls.clear();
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
            if p + 1 < end && es.units[p] as i64 == '-' && es.units[p + 1] as i64 == '-' {
                p = css_scan(es, p, end, ';', -1, -1) + 1;
                continue;
            }
            let open = css_scan(es, p, end, ';', '{', -1);
            if open >= end { break; }
            if es.units[open] as i64 == ';' { p = open + 1; continue; }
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
            margins.blocks.push(PdfMarginBlock { parent: parent, position: position,
                first: margins.decls.len, count: es.decls.len - mark });
            margins.decls.append(es.decls[mark..]);
            es.decls.resize(mark);
            es.css_flow = flow;
        }
    }
}

// Declared physical longhands only. Keep unresolved and logical declarations
// on the block for a future computed-style pass with the page as parent.
struct PdfMarginStyle { values: CVal[NX] = [CVal {}; NX], priority: i64[NX] = [0; NX] }
fn pdf_margin_style(es: Es&, margins: const PdfMargins&, position: i64, name: i64, index: i64) -> PdfMarginStyle {
    var style = PdfMarginStyle {};
    for entry in margins.blocks {
        if entry.position != position { continue; }
        let parent = es.named_rules[entry.parent];
        let specificity = pdf_selector(es, parent.name, name, index);
        if specificity < 0 { continue; }
        let layer = css_layer_at(es, parent.layer);
        for i in entry.first..entry.first + entry.count {
            let d = margins.decls[i];
            if d.prop < 0 || d.prop >= NX || d.flow { continue; }
            let rank = pdf_decl_rank(d, layer, specificity);
            if rank >= style.priority[d.prop] {
                style.priority[d.prop] = rank;
                style.values[d.prop] = d.v;
            }
        }
    }
    return style;
}
