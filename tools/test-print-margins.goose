// Exercise the engine's stylesheet parser and PDF cascade with no page host.
import ks_engine;
import ks_page_margins;

fn activate(es: Es&, lines: const u8[:][:], root: i64) {
    var source: u8[>..] = [];
    for line in lines { source.append(line); }
    let sheet = css_sheet(es, atom(es, source[..]), -1);
    css_activate(es, sheet, 1, root);
}

export fn check_margins() -> i32 {
    var es = Es {};
    es_init(es);
    dom_init(es);
    css_init(es);
    es.print = true;
    let doc = es.doc;
    var margins = PdfMargins {};

    // Each block gets a distinct width. Require the exact physical positions
    // independently of the names table used by the code under test.
    activate(es, ["@page { size: 6in 5in; margin: 21px;",
        "@top-left-corner { width: 1px } @top-left { width: 2px }",
        "@TOP-CENTER /**/ { width: 3px } @top-right { width: 4px }",
        "@top-right-corner { width: 5px }",
        "@right-top { width: 6px } @right-middle { width: 7px } @right-bottom { width: 8px }",
        "@bottom-right-corner { width: 9px } @bottom-right { width: 10px }",
        "@bottom-center { width: 11px } @bottom-left { width: 12px }",
        "@bottom-left-corner { width: 13px }",
        "@left-bottom { width: 14px } @left-middle { width: 15px } @left-top { width: 16px }",
        "margin-left: 29px; }"][..], doc);
    let before = pdf_style(es, 480.0, 288.0, -1, 0);
    let saved = es.decls.len;
    pdf_margin_rules(es, margins);
    if margins.blocks.len != 16 || margins.decls.len != 16 || es.decls.len != saved { return 1; }
    for i in 16 {
        let style = pdf_margin_style(es, margins, i, -1, 0);
        if margins.blocks[i].position != i || style.values[X_WIDTH].a != (i + 1) as f64 { return 2; }
    }
    let after = pdf_style(es, 480.0, 288.0, -1, 0);
    if after.width != 576.0 || after.height != 480.0 || after.priority[X_WIDTH] != 0 ||
        after.values[X_MARGIN_TOP].a != 21.0 || after.values[X_MARGIN_LEFT].a != 29.0 { return 3; }
    for i in NX {
        if before.priority[i] != after.priority[i] || before.values[i].k != after.values[i].k ||
            before.values[i].s != after.values[i].s || before.values[i].a != after.values[i].a { return 4; }
    }

    // Invalid preludes, statements, nested groups, other roots and braced
    // custom-property values cannot introduce a margin rule.
    activate(es, ["@page {",
        "@unknown { @left-top { width: 77px } }",
        "@top-left extra { width: 77px } @top-center() { width: 77px }",
        "@ right-top { width: 77px } @left-top;",
        "@media print { @bottom-center { width: 77px } }",
        "--data: { a } @right-top { width: 77px };",
        "/* @top-right { width: 77px } */",
        "@left-middle { width: invalid; @top-left { width: 77px } }",
        "@right-top { content: 'a};{' 'b'; width: 17px }",
        "}"][..], doc);
    activate(es, ["@media screen { @page { @top-left { width: 77px } } }"][..], doc);
    activate(es, ["@page { @top-left { width: 77px } }"][..], doc + 1);
    pdf_margin_rules(es, margins);
    if margins.blocks.len != 18 { return 5; }
    for i in 16 {
        let style = pdf_margin_style(es, margins, i, -1, 0);
        if style.values[X_WIDTH].a != (if i == 5 { 17.0 } else { (i + 1) as f64 }) { return 6; }
    }

    // Within one position later equal ranks win per property, including
    // across separate sheets. Named and side selectors stay sheet-relative.
    activate(es, ["@page { @left-top { height: 1px; padding: 1px; padding: 2px 4px; width: 10px }",
        "@left-top { width: 11px } }",
        "@page report:first { @left-top { width: 12px } }",
        "@page report:left, other { @left-top { width: 13px } }",
        "@page :right { @left-top { width: 14px } }",
        "@page :unknown { @left-top { width: 99px } }"][..], doc);
    activate(es, ["@media print { @page { @left-top { height: 2px } } }"][..], doc);
    pdf_margin_rules(es, margins);
    let report = atom(es, "report");
    let first = pdf_margin_style(es, margins, 15, report, 0);
    let second = pdf_margin_style(es, margins, 15, report, 1);
    let third = pdf_margin_style(es, margins, 15, report, 2);
    let unnamed = pdf_margin_style(es, margins, 15, -1, 1);
    if first.values[X_WIDTH].a != 12.0 || second.values[X_WIDTH].a != 13.0 ||
        third.values[X_WIDTH].a != 14.0 || unnamed.values[X_WIDTH].a != 11.0 ||
        unnamed.values[X_HEIGHT].a != 2.0 || unnamed.values[X_PADDING_LEFT].a != 4.0 { return 7; }
    es.page_settings.first_left = true;
    let rtl = pdf_margin_style(es, margins, 15, report, 2);
    if rtl.values[X_WIDTH].a != 13.0 { return 8; }

    activate(es, ["@layer early { @page { @right-middle { height: 23px !important; width: 5px } } }",
        "@layer late { @page { @right-middle { height: 24px !important; width: 6px } } }",
        "@page report { @right-middle { height: 25px !important; width: 7px } }"][..], doc);
    css_layer_order(es, -1, 0);
    pdf_margin_rules(es, margins);
    let ranked = pdf_margin_style(es, margins, 6, report, 0);
    if ranked.values[X_HEIGHT].a != 23.0 || ranked.values[X_WIDTH].a != 7.0 { return 9; }
    // Preserve specified content and the distinction between absence, an
    // empty string and the non-generating keywords. No text is evaluated.
    activate(es, ["@page { @bottom-center { content: '' }",
        "@bottom-right { content: normal } @bottom-right-corner { content: none }",
        "@left-middle { content: 'left' 'edge' } }"][..], doc);
    pdf_margin_rules(es, margins);
    let empty = pdf_margin_style(es, margins, 10, -1, 0);
    let normal = pdf_margin_style(es, margins, 9, -1, 0);
    let none = pdf_margin_style(es, margins, 8, -1, 0);
    let absent = pdf_margin_style(es, margins, 11, -1, 0);
    let parts = pdf_margin_style(es, margins, 14, -1, 0);
    if empty.values[X_CONTENT].k != CV_STR || !str_eq_ascii(es, empty.values[X_CONTENT].s, "''") ||
        normal.values[X_CONTENT].s != W_NORMAL || none.values[X_CONTENT].s != W_NONE ||
        absent.priority[X_CONTENT] != 0 || parts.values[X_CONTENT].k != CV_STR ||
        !str_eq_ascii(es, parts.values[X_CONTENT].s, "'left' 'edge'") { return 10; }
    es.print = false;
    pdf_margin_rules(es, margins);
    if margins.blocks.len != 0 || margins.decls.len != 0 { return 11; }
    return 0;
}

fn main() {}
