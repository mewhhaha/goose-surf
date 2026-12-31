// Exercise the engine's stylesheet parser and PDF cascade with no page host.
import ks_engine;
import ks_page_margins;

fn near(a: f64, b: f64) -> bool { return abs_f(a - b) < 0.01; }

fn activate(es: Es&, lines: const u8[:][:], root: i64) {
    var source: u8[>..] = [];
    for line in lines { source.append(line); }
    let sheet = css_sheet(es, atom(es, source[..]), -1);
    css_activate(es, sheet, 1, root);
}

fn pdf_margin_style(es: Es&, margins: const PdfMargins&, position: i64, name: i64, index: i64) -> PdfStyle {
    var style = PdfStyle { width: 0.0, height: 0.0, values: [CVal {}; NX], priority: [0; NX] };
    let _text = pdf_margin_resolve(es, margins, position, name, index, style);
    return style;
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
    // empty string and the non-generating keywords in the raw cascade.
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

extern fn fill_font(data: u8[:]);

fn bounds(b: PdfMarginBox, x: f64, y: f64, w: f64, h: f64) -> bool {
    return b.text >= 0 && b.x == x && b.y == y && b.w == w && b.h == h;
}

export fn check_geometry(length: i32) -> i32 {
    var es = Es {};
    es_init(es);
    dom_init(es);
    css_init(es);
    es.print = true;
    es.page_settings = PrintSettings { width: 480.0, height: 288.0, prefer: true };
    es.fdata.resize(length as i64, 0);
    fill_font(es.fdata[..]);
    while es.faces.len < 12 { es.faces.push(Face {}); }
    face_parse(es, 4, 0, 0);
    let st = style_new(es, -1, -1);
    es.root_st = st;
    es.cvals[es.styles[st].values + X_FONT_SIZE] = CVal { k: CV_LEN, a: 16.0 };
    if style_face(es, st) != 4 || line_height(es, st) <= 0.0 { return 12; }
    let doc = es.doc;
    var margins = PdfMargins {};
    var boxes = [PdfMarginBox {}; 16];
    // The geometry and generation matrix of content-001-print.html.
    activate(es, ["@page { size:400px; margin:100px;",
        "@top-left-corner {width:50px; height:50px; background:red}",
        "@top-left {width:100px; text-align:left; vertical-align:top; content:'PASS'; background:hotpink}",
        "@top-right {text-align:left; vertical-align:top; content:'PA' 'SS'; background:yellow}",
        "@bottom-left {content:''; background:yellow}",
        "@bottom-left-corner {width:50px; height:50px; content:none; background:red}",
        "@bottom-right-corner {width:50px; height:50px; content:normal; background:red} }"][..], doc);
    pdf_margin_rules(es, margins);
    let sheet = pdf_sheet(es, -1, 0, 0.0);
    if sheet.pw != 300.0 || sheet.ph != 300.0 || sheet.w != 200.0 || sheet.h != 200.0 { return 13; }
    if !pdf_margin_layout(es, margins, sheet, 0, boxes) { return 14; }
    for b, i in boxes {
        if i != 1 && i != 3 && i != 11 && b.text >= 0 { return 15; }
    }
    if !bounds(boxes[1], 100.0, 0.0, 100.0, 100.0) || !bounds(boxes[3], 200.0, 0.0, 100.0, 100.0) ||
        !bounds(boxes[11], 100.0, 300.0, 200.0, 100.0) || es.strs[boxes[11].text].len != 0 { return 16; }
    if boxes[1].background != 0xff69b4ff || boxes[3].background != 0xffff00ff || boxes[11].background != 0xffff00ff { return 17; }
    if !str_eq_ascii(es, boxes[1].text, "PASS") || !str_eq_ascii(es, boxes[3].text, "PASS") ||
        boxes[1].advance <= 0.0 || boxes[1].advance != boxes[3].advance { return 18; }
    if boxes[1].pen != 100.0 || boxes[3].pen != 200.0 || boxes[1].baseline != boxes[3].baseline ||
        boxes[1].baseline != face_asc(es, 4, 16.0) + floor(face_gap(es, 4, 16.0) / 2.0) { return 19; }
    var images = PdfImages {};
    var stream: u8[>..] = [];
    pdf_margin_paint(es, stream, images, sheet, boxes, true);
    if !has_sub(stream[..], "75 225 75 75 re f") || !has_sub(stream[..], "150 225 75 75 re f") ||
        !has_sub(stream[..], "75 0 150 75 re f") || !has_sub(stream[..], "75 289.50 Tm (PASS)") ||
        !has_sub(stream[..], "150 289.50 Tm (PASS)") { return 20; }
    stream.clear();
    pdf_margin_paint(es, stream, images, sheet, boxes, false);
    if has_sub(stream[..], "re f") || !has_sub(stream[..], "(PASS)") { return 21; }
    // Non-square sheet, asymmetric margins and page edges. Zoom affects
    // the document area, while the physical page margins stay unchanged.
    activate(es, ["@page report { size:600px 440px; margin:40px 60px 80px 100px; padding:6px; border:4px solid;",
        "@top-left-corner {content:'A'; width:50%; height:50%}",
        "@top-left {content:'L'; width:auto} @top-center {content:'C'; width:80px} @top-right {content:'R'}",
        "@top-right-corner {content:'B'}",
        "@right-top {content:'T'} @right-middle {content:'M'; height:50%} @right-bottom {content:'B'}",
        "@bottom-right-corner {content:'C'; width:auto; height:auto} @bottom-right {content:'A'} @bottom-left {content:'A'}",
        "@bottom-left-corner {content:'D'; width:auto; height:auto}",
        "@left-top {content:'N'; height:80px} @left-bottom {content:'S'} }",
        "@page report:left { @top-left {content:none} @top-right {content:normal}",
        "@top-center {content:'chapter ' counter(page)} @bottom-left {content:'  last ' '  line   '} }"][..], doc);
    pdf_margin_rules(es, margins);
    es.page_settings.scale = 2.0;
    let name = atom(es, "report");
    let a = pdf_sheet(es, name, 0, 0.0);
    let second = pdf_sheet(es, name, 1, a.h);
    if a.w != 210.0 || a.h != 150.0 || !pdf_margin_layout(es, margins, a, 0, boxes) { return 22; }
    if !bounds(boxes[0], 50.0, 20.0, 50.0, 20.0) || !bounds(boxes[4], 540.0, 0.0, 60.0, 40.0) ||
        !bounds(boxes[8], 540.0, 360.0, 60.0, 80.0) || !bounds(boxes[12], 0.0, 360.0, 100.0, 80.0) { return 23; }
    // Liberation Serif A advances 1479/2048 em. The inline formatter
    // reserves the next 1/64px for alignment, preserving the glyph width.
    let advance = 16.0 * 1479.0 / 2048.0;
    if !bounds(boxes[1], 100.0, 0.0, 180.0, 40.0) || !bounds(boxes[2], 280.0, 0.0, 80.0, 40.0) ||
        !bounds(boxes[3], 360.0, 0.0, 180.0, 40.0) ||
        boxes[0].advance != advance || boxes[0].pen != 100.0 - ceil(advance * 64.0) / 64.0 { return 24; }
    if !bounds(boxes[5], 540.0, 40.0, 60.0, 80.0) || !bounds(boxes[6], 540.0, 120.0, 60.0, 160.0) ||
        !bounds(boxes[7], 540.0, 280.0, 60.0, 80.0) || boxes[7].baseline - boxes[5].baseline != 320.0 - boxes[7].line { return 25; }
    if !bounds(boxes[9], 320.0, 360.0, 220.0, 80.0) || !bounds(boxes[11], 100.0, 360.0, 220.0, 80.0) ||
        !bounds(boxes[13], 0.0, 120.0, 100.0, 240.0) || !bounds(boxes[15], 0.0, 40.0, 100.0, 80.0) { return 26; }
    // Until pagination finishes there is no number to substitute. Never
    // emit the literal prefix alone. The winning keywords still suppress.
    if !pdf_margin_layout(es, margins, second, 1, boxes) || boxes[1].text >= 0 || boxes[2].text >= 0 ||
        boxes[3].text >= 0 || boxes[11].y != 360.0 || !str_eq_ascii(es, boxes[11].text, "last line") { return 27; }
    pdf_margin_advance(es, margins, a, 2);
    pdf_margin_advance(es, margins, second, 2);
    if !pdf_margin_layout(es, margins, second, 1, boxes) || boxes[2].text < 0 ||
        !str_eq_ascii(es, boxes[2].text, "chapter 2") { return 39; }
    es.page_settings.prefer = false;
    es.page_settings.width = 360.0;
    es.page_settings.height = 220.0;
    let fitted = pdf_sheet(es, name, 0, 0.0);
    if !pdf_margin_layout(es, margins, fitted, 0, boxes) || !bounds(boxes[4], 600.0, 0.0, 60.0, 40.0) ||
        fitted.k / es.page_settings.scale != 0.375 { return 28; }
    es.print = false;
    if pdf_margin_layout(es, margins, fitted, 0, boxes) || boxes[4].text >= 0 { return 29; }
    // A new print job can count pages before emitting any labels. Reusing
    // a left or right sheet's style must not reuse its displayed number.
    es.print = true;
    es.named_use.clear();
    es.named_roots.clear();
    es.page_settings = PrintSettings { width: 480.0, height: 288.0, prefer: true };
    activate(es, ["@page { margin:4em;",
        "@top-center {content:'Page ' counter(page) ' of ' counter(pages, decimal); text-align:left; vertical-align:top}",
        "@bottom-center {content:counter(page); text-align:left; vertical-align:top}",
        "@top-left {content:'partial' counter(Page)} @top-right {content:counter(page, upper-roman)}",
        "@bottom-left {content:counter(page) counter(chapter)} }",
        "@page :first { @top-center {content:none} @bottom-center {content:none} }"][..], doc);
    pdf_margin_rules(es, margins);
    for i in 3 {
        let next = pdf_sheet(es, if i == 1 { name } else { -1 }, i, (i * 160) as f64);
        es.page_sheets.push(next);
        pdf_margin_advance(es, margins, next, 3);
        let visible = pdf_margin_layout(es, margins, next, i, boxes);
        if i == 0 { if visible { return 30; } continue; }
        if !visible || boxes[2].text < 0 || boxes[10].text < 0 || boxes[1].text >= 0 || boxes[3].text >= 0 || boxes[11].text >= 0 { return 31; }
        if !bounds(boxes[2], 64.0, 0.0, 352.0, 64.0) || !bounds(boxes[10], 64.0, 224.0, 352.0, 64.0) ||
            boxes[2].pen != 64.0 || boxes[10].pen != 64.0 { return 32; }
        if !str_eq_ascii(es, boxes[2].text, if i == 1 { "Page 2 of 3" } else { "Page 3 of 3" }) ||
            !str_eq_ascii(es, boxes[10].text, if i == 1 { "2" } else { "3" }) { return 33; }
        if !pdf_margin_layout(es, margins, next, i, boxes) || margins.number != i + 1 { return 34; }
        stream.clear();
        pdf_margin_paint(es, stream, images, next, boxes, true);
        // The base-font writer positions each word separately.
        if !has_sub(stream[..], "48 205.50 Tm (Page ) Tj") || !has_sub(stream[..], " (of ) Tj") ||
            !has_sub(stream[..], if i == 1 { "48 37.50 Tm (2) Tj" } else { "48 37.50 Tm (3) Tj" }) { return 35; }
    }
    activate(es, ["@page {counter-increment:page 2; counter-reset:pages 10}",
        "@page :first { @bottom-center {content:counter(page) '/' counter(pages)} }"][..], doc);
    pdf_margin_rules(es, margins);
    es.page_sheets.clear();
    for i in 4 {
        let next = pdf_sheet(es, -1, i, (i * 160) as f64);
        es.page_sheets.push(next);
        pdf_margin_advance(es, margins, next, 4);
        if !pdf_margin_layout(es, margins, next, i, boxes) || margins.number != (i + 1) * 2 { return 36; }
        if i == 0 && (boxes[10].text < 0 || !str_eq_ascii(es, boxes[10].text, "2/4")) { return 37; }
    }
    activate(es, ["@page :left {counter-increment:page 3} @page :right {counter-increment:page 0}"][..], doc);
    pdf_margin_rules(es, margins);
    es.page_sheets.clear();
    let labels = ["0/4", "3", "3", "6"];
    for i in 4 {
        let next = pdf_sheet(es, -1, i, (i * 160) as f64);
        es.page_sheets.push(next);
        pdf_margin_advance(es, margins, next, 4);
        if !pdf_margin_layout(es, margins, next, i, boxes) || boxes[10].text < 0 || !str_eq_ascii(es, boxes[10].text, labels[i]) { return 38; }
    }
    // A page reset precedes its increment. A subsequent set replaces both.
    // Even an explicit attempt to set pages cannot change the physical total.
    activate(es, ["@page report { counter-reset:page 7; counter-increment:page 2; counter-set:pages 19 }",
        "@page report:left { counter-set:page 4 }"][..], doc);
    pdf_margin_rules(es, margins);
    let front = pdf_sheet(es, name, 0, 0.0);
    let back = pdf_sheet(es, name, 1, 160.0);
    pdf_margin_advance(es, margins, front, 2);
    if !pdf_margin_layout(es, margins, front, 0, boxes) || boxes[10].text < 0 ||
        !str_eq_ascii(es, boxes[10].text, "9/2") { return 40; }
    pdf_margin_advance(es, margins, back, 2);
    if !pdf_margin_layout(es, margins, back, 1, boxes) || boxes[10].text < 0 ||
        !str_eq_ascii(es, boxes[10].text, "4") { return 41; }
    // Overshoot from a reset must keep its seed, not clamp it. The next
    // sheet reaches the endpoint exactly and the third cannot pass it.
    for side in 2 {
        es.named_use.clear();
        es.named_roots.clear();
        es.page_sheets.clear();
        if side == 0 {
            activate(es, ["@page:first { counter-reset:page 2147483646; counter-increment:page 2 }"][..], doc);
        } else {
            activate(es, ["@page { counter-increment:page -1 }",
                "@page:first { counter-reset:page -2147483647; counter-increment:page -2 }"][..], doc);
        }
        pdf_margin_rules(es, margins);
        let endpoint = if side == 0 { 2147483647 } else { -2147483648 };
        for i in 3 {
            let next = pdf_sheet(es, -1, i, (i * 160) as f64);
            es.page_sheets.push(next);
            pdf_margin_advance(es, margins, next, 3);
            if i == 0 {
                if margins.number != (if side == 0 { 2147483646 } else { -2147483647 }) { return 42; }
            } else if margins.number != endpoint { return 43; }
        }
    }
    es.named_use.clear();
    es.named_roots.clear();
    es.page_sheets.clear();
    activate(es, ["@page {size:500px 400px; margin:100px; color:blue; visibility:hidden;",
        "@top-left {content:'X'; width:20%; height:20%; border:solid; visibility:visible}",
        "@top-right {content:''; border:solid red; background:pink}",
        "@left-top {content:''; height:198px}",
        "@left-bottom {content:''; border:4px solid; visibility:initial; border-left:6px solid green}",
        "@bottom-left {content:''} @bottom-center {content:''} @bottom-right {content:''} }"][..], doc);
    pdf_margin_rules(es, margins);
    let edged = pdf_sheet(es, -1, 0, 0.0);
    if !pdf_margin_layout(es, margins, edged, 0, boxes) { return 44; }
    if !bounds(boxes[1], 100.0, 74.0, 66.0, 26.0) || boxes[1].pen != 103.0 ||
        boxes[1].ink != 0x0000ffff || boxes[1].color[0] != boxes[1].ink { return 45; }
    if !bounds(boxes[3], 166.0, 0.0, 234.0, 100.0) || boxes[3].color[1] != 0 ||
        boxes[3].background != 0 || boxes[3].border[1] != 3.0 { return 46; }
    // Even when only two pixels remain, both solid edges have to fit.
    if !bounds(boxes[13], 0.0, 292.0, 100.0, 8.0) || boxes[13].color[3] != 0x008000ff ||
        boxes[13].color[1] != boxes[1].ink || boxes[13].border[3] != 6.0 { return 47; }
    if !bounds(boxes[10], 200.0, 300.0, 100.0, 100.0) { return 48; }
    // The same arena slots will be reused on the next sheet, including
    // after a selector that generates nothing. Exercise both exit paths.
    es.named_use.clear();
    es.named_roots.clear();
    activate(es, ["@page {size:400px 300px; margin:0}",
        "@page :left { @left-middle {writing-mode:vertical-lr; content:open-quote 'Z' close-quote; quotes:'[' ']'}",
        "@top-right-corner {width:calc(0px / 0); height:0; content:''} }"][..], doc);
    pdf_margin_rules(es, margins);
    for i in 4 {
        let next = pdf_sheet(es, -1, i, 0.0);
        let mark = pdf_margin_save(es);
        pdf_margin_advance(es, margins, next, 4);
        let visible = pdf_margin_layout(es, margins, next, i, boxes);
        if visible != (i % 2 == 1) { return 49; }
        if visible {
            if !bounds(boxes[4], 400.0, 0.0, 0.0, 0.0) || boxes[14].w != 0.0 { return 50; }
            stream.clear();
            pdf_margin_paint(es, stream, images, next, boxes, true);
        }
        pdf_margin_restore(es, mark);
        if es.styles.len != mark.styles || es.cvals.len != mark.cvals || es.cvars.len != mark.cvars ||
            es.style_ext.len != mark.style_ext || es.boxes.len != mark.boxes || es.b_lay.len != mark.b_lay ||
            es.b_edges.len != mark.b_edges || es.b_ext.len != mark.b_ext || es.frags.len != mark.frags ||
            es.ltext.len != mark.ltext || es.slices.len != mark.slices || es.axis_styles.len != 0 ||
            es.cx_st != mark.cx_st || es.cx_lh != mark.cx_lh || es.cx_flow != mark.cx_flow ||
            es.keep_taint != mark.keep_taint || es.quote_at != mark.quote_at || es.root_st != st { return 51; }
    }
    // Negative auto page margins center an oversized page area inside the sheet.
    es.named_use.clear();
    es.named_roots.clear();
    es.page_sheets.clear();
    es.page_settings = PrintSettings { width: 480.0, height: 288.0, scale: 1.0, prefer: true,
        left: 48.0, right: 48.0, top: 48.0, bottom: 48.0 };
    activate(es, ["@page { size: 300px; width: 340px; height: 340px; margin: auto; }"][..], doc);
    let neg = pdf_sheet(es, -1, 0, 0.0);
    if !near(neg.pw, 225.0) || !near(neg.ph, 225.0) || !near(neg.w, 340.0) || !near(neg.h, 340.0) ||
        !near(neg.ml, -15.0) || !near(neg.mt, -15.0) || !near(neg.mb, -15.0) { return 52; }
    // page-margin-safety: add / clamp on @page and margin boxes with safePrintableInset = 24px (0.635cm).
    es.named_use.clear();
    es.named_roots.clear();
    es.page_sheets.clear();
    es.page_settings = PrintSettings { width: 480.0, height: 288.0, scale: 1.0, prefer: true,
        left: 48.0, right: 48.0, top: 48.0, bottom: 48.0, safe_inset: 24.0 };
    activate(es, [
        "@page { size: 400px 250px; margin: 30px; border: 1px solid; page-margin-safety: add;",
        "@top-left { page-margin-safety: add; content: ''; }",
        "@top-center { page-margin-safety: add; margin-top: 10px; content: ''; }",
        "@top-right { page-margin-safety: clamp; margin-top: 10px; content: ''; }",
        "@bottom-left { content: ''; }",
        "@bottom-center { page-margin-safety: clamp; margin-bottom: 30px; content: ''; }",
        "@bottom-right { page-margin-safety: clamp; margin: auto; height: 20px; content: ''; }",
        "@left-top { page-margin-safety: clamp; margin: auto; width: 10px; content: ''; }",
        "@left-middle { page-margin-safety: clamp; margin: auto; width: 30px; content: ''; }",
        "@left-bottom { page-margin-safety: clamp; margin: auto; width: 40px; content: ''; }",
        "@top-right-corner { page-margin-safety: add; margin-top: 10px; margin-right: 10px; content: ''; }",
        "@bottom-right-corner { page-margin-safety: clamp; content: ''; }",
        "@bottom-left-corner { page-margin-safety: clamp; content: ''; margin: auto; width: 10px; height: 10px; } }"
    ][..], doc);
    pdf_margin_rules(es, margins);
    let safe_sheet = pdf_sheet(es, -1, 0, 0.0);
    if !near(safe_sheet.pw, 300.0) || !near(safe_sheet.ph, 187.5) ||
        !near(safe_sheet.w, 290.0) || !near(safe_sheet.h, 140.0) { return 53; }
    if !pdf_margin_layout(es, margins, safe_sheet, 0, boxes) { return 54; }
    if !near(boxes[1].y, 24.0) || !near(boxes[1].h, 30.0) ||
        !near(boxes[2].y, 34.0) || !near(boxes[2].h, 20.0) ||
        !near(boxes[3].y, 24.0) || !near(boxes[3].h, 30.0) { return 55; }
    if !near(boxes[11].y, 196.0) || !near(boxes[11].h, 54.0) ||
        !near(boxes[10].y, 196.0) || !near(boxes[10].h, 24.0) ||
        !near(boxes[9].y, 206.0) || !near(boxes[9].h, 20.0) { return 56; }
    if !near(boxes[15].x, 24.0) || !near(boxes[15].w, 10.0) ||
        !near(boxes[14].x, 24.0) || !near(boxes[14].w, 30.0) ||
        !near(boxes[13].x, 14.0) || !near(boxes[13].w, 40.0) { return 57; }
    if !bounds(boxes[4], 346.0, 34.0, 20.0, 20.0) ||
        !bounds(boxes[8], 346.0, 196.0, 30.0, 30.0) ||
        !bounds(boxes[12], 24.0, 216.0, 10.0, 10.0) { return 58; }
    // Huge safe_inset falls back cleanly to default paper and margins.
    es.named_use.clear();
    es.named_roots.clear();
    es.page_settings.safe_inset = 100.0 * 96.0 / 2.54;
    activate(es, ["@page { page-margin-safety: clamp; margin: 0; }"][..], doc);
    let fallback = pdf_sheet(es, -1, 0, 0.0);
    if !near(fallback.w, 384.0) || !near(fallback.h, 192.0) || es.page_settings.invalid { return 59; }
    // A definite content area must not turn a huge inset into a poster.
    activate(es, ["@page { size: 300px; width: 200px; height: 200px; margin: auto; page-margin-safety: add; }"][..], doc);
    let huge = pdf_sheet(es, -1, 0, 0.0);
    if !near(huge.pw, 360.0) || !near(huge.ph, 216.0) || !near(huge.h, 192.0) { return 60; }

    es.named_use.clear();
    es.named_roots.clear();
    es.page_settings.safe_inset = 24.0;
    activate(es, [
        "@page { margin: 40px; page-margin-safety: AdD; page-margin-safety: clamp none !important;",
        "@top-left { content: ''; page-margin-safety: inherit; }",
        "@top-center { content: ''; page-margin-safety: add; page-margin-safety: unset; }",
        "@top-right { content: ''; page-margin-safety: CLAMP !important; page-margin-safety: add() !important; page-margin-safety: none; } }",
        "@page :left { page-margin-safety: inherit; }"
    ][..], doc);
    pdf_margin_rules(es, margins);
    let right_page = pdf_sheet(es, -1, 0, 0.0);
    let left_page = pdf_sheet(es, -1, 1, right_page.h);
    if !near(right_page.mt, 48.0) || !near(left_page.mt, 30.0) { return 61; }
    if !pdf_margin_layout(es, margins, right_page, 0, boxes) ||
        !near(boxes[1].y, 24.0) || !near(boxes[2].y, 0.0) || !near(boxes[3].y, 24.0) { return 62; }
    if !pdf_margin_layout(es, margins, left_page, 1, boxes) || !near(boxes[1].y, 0.0) { return 63; }
    // A positive page area can still produce a zero or negative sheet.
    for margin in ["-50px", "-60px"] {
        es.named_use.clear();
        es.named_roots.clear();
        activate(es, ["@page { width: 100px; height: 100px; margin: ", margin, "; }"][..], doc);
        let collapsed = pdf_sheet(es, -1, 0, 0.0);
        if !near(collapsed.pw, 360.0) || !near(collapsed.ph, 216.0) || collapsed.k <= 0.0 { return 64; }
    }
    return 0;
}

fn main() {}
