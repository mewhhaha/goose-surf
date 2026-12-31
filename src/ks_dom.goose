// The native DOM tree: node storage, mutation, text, attributes, serialization.
import es_vm;
import ks_keep;

var A_HTML: i64 = -1; var A_HEAD: i64 = -1; var A_BODY: i64 = -1; var A_TITLE: i64 = -1;
var A_SCRIPT: i64 = -1; var A_STYLE: i64 = -1; var A_TEMPLATE: i64 = -1; var A_TEXTAREA: i64 = -1;
var A_H1: i64 = -1; var A_H2: i64 = -1; var A_H3: i64 = -1; var A_H4: i64 = -1; var A_H5: i64 = -1; var A_H6: i64 = -1;
var A_DL: i64 = -1; var A_BLOCKQUOTE: i64 = -1;
var A_P: i64 = -1; var A_LI: i64 = -1; var A_BR: i64 = -1; var A_INPUT_TAG: i64 = -1;
var A_ID: i64 = -1; var A_CLASS: i64 = -1; var A_TYPE: i64 = -1; var A_OPTION: i64 = -1;
var A_GEOLOCATION: i64 = -1; var A_USERMEDIA: i64 = -1; var A_INSTALL: i64 = -1;
fn permission_control(name: i64) -> bool {
    return name == A_GEOLOCATION || name == A_USERMEDIA || name == A_INSTALL;
}
var A_SELECT: i64 = -1; var A_BUTTON: i64 = -1; var A_A: i64 = -1; var A_HREF: i64 = -1;
var A_SRC: i64 = -1; var A_IMG: i64 = -1; var A_SVG: i64 = -1; var A_USE: i64 = -1; var A_TABLE: i64 = -1;
var A_TBODY: i64 = -1; var A_TR: i64 = -1; var A_TD: i64 = -1; var A_TH: i64 = -1;
var A_DATALIST: i64 = -1; var A_HIDDEN: i64 = -1; var A_DISABLED: i64 = -1; var A_CHECKED: i64 = -1; var A_SELECTED: i64 = -1;
var A_DIV: i64 = -1; var A_SPAN: i64 = -1; var A_FORM: i64 = -1; var A_LABEL: i64 = -1;
var A_FIELDSET: i64 = -1; var A_LEGEND: i64 = -1; var A_OPTGROUP: i64 = -1; var A_SELECTEDCONTENT: i64 = -1; var A_DETAILS: i64 = -1;
var A_SUMMARY: i64 = -1; var A_OPEN: i64 = -1; var A_READONLY: i64 = -1; var A_REQUIRED: i64 = -1; var A_TABINDEX: i64 = -1; var A_EDITABLE: i64 = -1;
var A_PLACEHOLDER: i64 = -1; var A_SLOT: i64 = -1; var A_IFRAME: i64 = -1; var A_CANVAS: i64 = -1;
var A_META: i64 = -1; var A_BASE: i64 = -1; var A_FRAME: i64 = -1;
var A_WIDTH: i64 = -1; var A_HEIGHT: i64 = -1; var A_LINK: i64 = -1; var A_REL: i64 = -1;
var A_MEDIA: i64 = -1; var A_VIDEO: i64 = -1; var A_AUDIO: i64 = -1; var A_UL: i64 = -1; var A_OL: i64 = -1;
var A_HR: i64 = -1; var A_PRE: i64 = -1; var A_MULTIPLE: i64 = -1; var A_SIZE: i64 = -1;
var A_ROWS: i64 = -1; var A_COLS: i64 = -1; var A_COLSPAN: i64 = -1; var A_ROWSPAN: i64 = -1;
var A_ALIGN: i64 = -1; var A_VALIGN: i64 = -1; var A_BGCOLOR: i64 = -1; var A_BORDER: i64 = -1;
var A_START_ATTR: i64 = -1; var A_VALUE_ATTR: i64 = -1; var A_NAME_ATTR: i64 = -1;
var A_TEXT: i64 = -1; var A_DOC_FRAG: i64 = -1;
var A_PROGRESS: i64 = -1; var A_METER: i64 = -1; var A_EMBED: i64 = -1; var A_NONE: i64 = -1;
var style_row_gen: i64 = 1;
var font_cache_gen: i64 = 1;
var style_building: bool = false;
var cur_style_root: i64 = -1;
var cls_cache_gen: i64 = 1;

struct StyleRowCache {
    sgen: i64 = 0, sflags: i64 = 0,
    lgen: i64 = 0, lflags: i64 = 0,
    rfgen: i64 = 0, rface: i64 = -1,
    mgen: i64 = 0, mface: i64 = 0, mfeat: i32 = -2,
    fs: f64 = 0.0, lh: f64 = 0.0, asc: f64 = 0.0, desc: f64 = 0.0,
    xh: f64 = 0.0, sa: f64 = 0.0, sd: f64 = 0.0, sp: f64 = 0.0
}
var style_row_cache: StyleRowCache[>..] = [];

fn dom_init(es: Es&) {
    A_HTML = atom(es, "html"); A_HEAD = atom(es, "head"); A_BODY = atom(es, "body"); A_TITLE = atom(es, "title");
    A_SCRIPT = atom(es, "script"); A_STYLE = atom(es, "style"); A_TEMPLATE = atom(es, "template"); A_TEXTAREA = atom(es, "textarea");
    A_H1 = atom(es, "h1"); A_H2 = atom(es, "h2"); A_H3 = atom(es, "h3"); A_H4 = atom(es, "h4"); A_H5 = atom(es, "h5"); A_H6 = atom(es, "h6");
    A_DL = atom(es, "dl"); A_BLOCKQUOTE = atom(es, "blockquote");
    A_P = atom(es, "p"); A_LI = atom(es, "li"); A_BR = atom(es, "br"); A_INPUT_TAG = atom(es, "input");
    A_ID = atom(es, "id"); A_CLASS = atom(es, "class"); A_TYPE = atom(es, "type"); A_OPTION = atom(es, "option");
    A_GEOLOCATION = atom(es, "geolocation"); A_USERMEDIA = atom(es, "usermedia"); A_INSTALL = atom(es, "install");
    A_SELECT = atom(es, "select"); A_BUTTON = atom(es, "button"); A_A = atom(es, "a"); A_HREF = atom(es, "href");
    A_SRC = atom(es, "src"); A_IMG = atom(es, "img"); A_SVG = atom(es, "svg"); A_USE = atom(es, "use"); A_TABLE = atom(es, "table");
    A_TBODY = atom(es, "tbody"); A_TR = atom(es, "tr"); A_TD = atom(es, "td"); A_TH = atom(es, "th");
    A_HIDDEN = atom(es, "hidden"); A_DISABLED = atom(es, "disabled"); A_CHECKED = atom(es, "checked"); A_SELECTED = atom(es, "selected");
    A_DIV = atom(es, "div"); A_SPAN = atom(es, "span"); A_FORM = atom(es, "form"); A_LABEL = atom(es, "label");
    A_FIELDSET = atom(es, "fieldset"); A_LEGEND = atom(es, "legend"); A_OPTGROUP = atom(es, "optgroup"); A_SELECTEDCONTENT = atom(es, "selectedcontent"); A_DETAILS = atom(es, "details");
    A_SUMMARY = atom(es, "summary"); A_TABINDEX = atom(es, "tabindex"); A_EDITABLE = atom(es, "contenteditable"); A_OPEN = atom(es, "open"); A_READONLY = atom(es, "readonly"); A_REQUIRED = atom(es, "required");
    es.a_list = atom(es, "list"); es.a_drawable = atom(es, "drawable"); A_PLACEHOLDER = atom(es, "placeholder"); A_SLOT = atom(es, "slot"); A_IFRAME = atom(es, "iframe"); A_CANVAS = atom(es, "canvas");
    A_META = atom(es, "meta"); A_BASE = atom(es, "base"); A_FRAME = atom(es, "frame");
    A_WIDTH = atom(es, "width"); A_HEIGHT = atom(es, "height"); A_LINK = atom(es, "link"); A_REL = atom(es, "rel");
    A_MEDIA = atom(es, "media"); A_VIDEO = atom(es, "video"); A_AUDIO = atom(es, "audio"); A_UL = atom(es, "ul"); A_OL = atom(es, "ol");
    A_HR = atom(es, "hr"); A_DATALIST = atom(es, "datalist"); A_PRE = atom(es, "pre"); A_MULTIPLE = atom(es, "multiple"); A_SIZE = atom(es, "size");
    A_ROWS = atom(es, "rows"); A_COLS = atom(es, "cols"); A_COLSPAN = atom(es, "colspan"); A_ROWSPAN = atom(es, "rowspan");
    A_ALIGN = atom(es, "align"); A_VALIGN = atom(es, "valign"); A_BGCOLOR = atom(es, "bgcolor"); A_BORDER = atom(es, "border");
    A_START_ATTR = atom(es, "start"); A_VALUE_ATTR = atom(es, "value"); A_NAME_ATTR = atom(es, "name");
    A_TEXT = atom(es, "#text"); A_DOC_FRAG = atom(es, "#document-fragment");
    A_PROGRESS = atom(es, "progress"); A_METER = atom(es, "meter"); A_EMBED = atom(es, "embed"); A_NONE = atom(es, "none");
    es.doc = node_new(es, NK_DOCUMENT, atom(es, "#document"));
}

// An inspector may retain a numeric ID without a JS handle. Release it
// with its document, keeping stale IDs distinct when DOM slots are reused.
fn backend_id(es: Es&, n: i64) -> i64 {
    if n < 0 { return 0; }
    let prev = nd_backend(es, n);
    if prev > 0 { return prev; }
    let id = es.next_backend;
    if id > 0xFFFFFFFF { return 0; }
    es.next_backend += 1;
    nd_set_backend(es, n, id);
    let nr = node_realm(es, n);
    let r = if nr >= 0 && nr < es.realms.len { nr } else { realm_now(es) };
    es.backend_nodes.insert(id, BackendNode { node: n as i32, realm: r as i32 });
    return id;
}
fn dom_mut_realm(es: const Es&, n: i64) -> i64 {
    if !es.any_dom_inspect || n < 0 { return -1; }
    let doc = node_outer_root(es, n);
    let r = es.doc_realm.get(doc);
    if r && es.realms[r].dom_inspect { return r; }
    return -1;
}
fn dom_mut_push(es: Es&, r: i64, kind: i64, parent: i64, node: i64, prev: i64, name: i64, val: i64) {
    if es.dom_muts.len >= 2048 {
        if es.dom_muts[es.dom_muts.len - 1].kind != 7 || es.dom_muts[es.dom_muts.len - 1].realm != r as i32 {
            es.dom_muts.push(DomMut { kind: 7, realm: r as i32, parent: -1, node: -1, prev: -1, name: -1, val: -1 });
        }
        return;
    }
    es.dom_muts.push(DomMut { kind: kind as i32, realm: r as i32, parent: parent as i32, node: node as i32, prev: prev as i32, name: name as i32, val: val as i32 });
}
fn backend_node(es: const Es&, id: i64) -> i64 {
    let entry = es.backend_nodes.get(id);
    if entry { if !es.realms[entry.realm].gone { return entry.node; } }
    return -1;
}
fn node_new(es: Es&, kind: i64, name: i64) -> i64 {
    if kind == NK_ELEMENT && name >= 0 {
        es.doc_tags_bloom = es.doc_tags_bloom | ((1 as u64) << ((name & 63) as u64));
        if name == A_SELECTEDCONTENT { es.any_content = true; }
    }
    var trace: i32 = -1;
    var epoch: i32 = 0;
    if es.fp > 0 && es.realm >= 0 && es.realm < es.realms.len && es.realms[es.realm].trace_nodes > 0 {
        epoch = es.realms[es.realm].trace_nodes;
        // The parser may already be filling the shared text buffer.
        let mark = es.ubuf.len;
        push_stack(es, es.ubuf, es.fp - 1);
        let before = strs_len(es);
        var text = str_new_units(es, es.ubuf[mark..]);
        if text == before { text = manage_result(es, text); }
        trace = text as! i32;
        es.ubuf.resize(mark);
    }
    if es.free_node >= 0 {
        let n = es.free_node;
        es.free_node = es.nodes[n].next;
        if n < es.damage_samples.len { es.damage_samples[n] = PaintSample {}; }
        es.nodes[n] = DNode { kind: kind as u8, name: name as i32 };
        if trace >= 0 || epoch != 0 {
            let ex = nd_ext_at(es, n);
            es.node_ext[ex].creation_trace = trace;
            es.node_ext[ex].trace_epoch = epoch;
        }
        if name == A_USE { use_noted(es, n); }
        keep_listed(es, n);
        return n;
    }
    let id = es.nodes.len;
    es.nodes.push(DNode { kind: kind as u8, name: name as i32 });
    if trace >= 0 || epoch != 0 {
        let ex = nd_ext_at(es, id);
        es.node_ext[ex].creation_trace = trace;
        es.node_ext[ex].trace_epoch = epoch;
    }
    if name == A_USE { use_noted(es, id); }
    keep_listed(es, id);
    return id;
}
fn use_noted(es: Es&, n: i64) { nd_set_use_at(es, n, es.use_nodes.len); es.use_nodes.push(n as i32); es.use_ver += 1; }
fn text_new(es: Es&, data: i64) -> i64 {
    let id = node_new(es, NK_TEXT, A_TEXT);
    es.nodes[id].data = data as i32;
    return id;
}

// Children live in a template's content fragment when parsing or cloning.
fn template_content(es: Es&, n: i64) -> i64 {
    if nd_content(es, n) < 0 {
        let f = node_new(es, NK_FRAGMENT, A_DOC_FRAG);
        nd_set_content(es, n, f);
    }
    return nd_content(es, n);
}

// Dirty the tree: anything cached about style or layout is stale.
fn dom_touch(es: Es&) { es.dom_ver += 1; es.use_ver += 1; es.render_all = es.dom_ver; es.sd_full = true; es.layout_struct_dirty = true; }
// Dirty only the currently shown document's tree without invalidating unrelated realms.
fn touch_shown(es: Es&) {
    es.dom_ver += 1;
    es.realms[es.shown].render_ver = es.dom_ver;
    es.render_tree = es.dom_ver;
    es.sd_full = true;
}
// What SVG images show may have changed: paint them again.
fn drawings_drop(es: Es&) { es.drawn.clear(); es.drawn_of.clear(); es.drawn_rgba.clear(); }
// The same, but no more than styles can be different.
fn touch_styles(es: Es&) {
    touch_shown(es);
    keep_known(es);
}
fn touch_shown_inc(es: Es&) {
    es.dom_ver += 1;
    es.realms[es.shown].render_ver = es.dom_ver;
    es.render_tree = es.dom_ver;
    keep_known(es);
}
// The elements that `from` is shown in, from itself on. False if not all of
// them can be marked, or it isn't in the document shown.
fn shown_chain(es: Es&, from: i64, out: i64[>..]&) -> bool {
    if from >= 0 && !node_root_shown(es, from) { return false; }
    var x = from;
    while x >= 0 {
        if es.nodes[x].kind == NK_ELEMENT {
            // What a <use> shows has its copies of this.
            if es.nodes[x].ns != 0 && es.use_nodes.len > 0 { return false; }
            out.push(x);
        }
        x = shown_in(es, x);
    }
    return true;
}
fn chain_has(line: const i64[>..]&, n: i64) -> bool { for x in line { if x == n { return true; } } return false; }
// The focus, and the hosts of the trees it is in: they match :focus.
fn focus_hosts(es: const Es&, from: i64, out: i64[>..]&) {
    var x = from;
    while x >= 0 { out.push(x); x = nd_host(es, node_root(es, x)); }
}
// Drop what both lines end with.
fn chains_part(a: i64[>..]&, b: i64[>..]&) {
    while a.len > 0 && b.len > 0 && a[a.len - 1] == b[b.len - 1] { a.pop(); b.pop(); }
}
fn mark_pseudo_node(es: Es&, x: i64, which: i64, anc_bit: i64, sib_bit: i64) {
    if x < 0 || x >= es.nodes.len || es.nodes[x].kind != NK_ELEMENT { return; }
    if (sx_pseudo_dep & anc_bit) != 0 && node_hits_pseudo_anc(es, x, which) {
        style_mark(es, x);
    } else {
        style_mark_own(es, x);
    }
    if (sx_pseudo_dep & sib_bit) != 0 { style_siblings(es, x); }
}
fn mark_pointer_change(es: Es&, is_hover: bool, old_at: i64, old_end: i64, old_also: i64, new_at: i64, new_end: i64, new_also: i64) {
    let use_bit = if is_hover { 2 } else { 4 };
    let anc_bit = if is_hover { 16 } else { 32 };
    let sib_bit = if is_hover { 128 } else { 256 };
    let has_bit = if is_hover { 2048 } else { 4096 };
    let gate_bit = if is_hover { 2 } else { 4 };
    let which = if is_hover { 1 } else { 2 };
    if !es.rule_stale && (sx_pseudo_dep & use_bit) == 0 && (es.has_gate_mask & gate_bit) == 0 &&
       (sx_pseudo_dep & has_bit) == 0 && es.forced_pseudo.count == 0 { return; }
    if es.sd_full || es.rule_stale || (es.has_gate_mask & gate_bit) != 0 || (sx_pseudo_dep & has_bit) != 0 ||
       es.forced_pseudo.count > 0 || es.any_parts || es.vts.len > 0 || old_end != -1 || new_end != -1 {
        touch_styles(es);
        return;
    }
    var was: i64[>..] = [];
    var now: i64[>..] = [];
    if !shown_chain(es, old_at, was) || !shown_chain(es, new_at, now) { touch_styles(es); return; }
    chains_part(was, now);
    let also_diff = old_also != new_also;
    if was.len == 0 && now.len == 0 && !also_diff { return; }
    touch_shown_inc(es);
    for x in was { mark_pseudo_node(es, x, which, anc_bit, sib_bit); }
    for x in now { mark_pseudo_node(es, x, which, anc_bit, sib_bit); }
    if also_diff {
        if old_also >= 0 { mark_pseudo_node(es, old_also, which, anc_bit, sib_bit); }
        if new_also >= 0 { mark_pseudo_node(es, new_also, which, anc_bit, sib_bit); }
    }
}
fn mark_focus_change(es: Es&, old_f: i64, old_seen: bool, had_part: i64, new_f: i64, new_seen: bool) {
    if old_f == new_f && had_part < 0 && (old_f < 0 || old_seen == new_seen) { return; }
    // Snapping and cut-off text in editors go by the focus too. In a field such
    // text is only painted in another way. Scroll anchors are chosen again by
    // the next layout, or by layout_ensure if there is none.
    let old_field = old_f >= 0 && is_text_control(es, old_f);
    let new_field = new_f >= 0 && is_text_control(es, new_f);
    if old_f != new_f && ((old_f >= 0 && !old_field && sel_writable(es, old_f)) || (new_f >= 0 && !new_field && sel_writable(es, new_f))) {
        touch_shown(es);
        return;
    }
    // Snapping is seen to after the layout, whatever that keeps.
    if old_f != new_f && es.snaps.len > 0 {
        touch_styles(es);
        return;
    }
    if !es.rule_stale && (sx_pseudo_dep & 1) == 0 && (es.has_gate_mask & 1) == 0 &&
       (sx_pseudo_dep & 1024) == 0 && es.forced_pseudo.count == 0 {
        if old_field || new_field || es.anchors.len > 0 { touch_shown_inc(es); }
        return;
    }
    if es.sd_full || es.rule_stale || (es.has_gate_mask & 1) != 0 || (sx_pseudo_dep & 1024) != 0 ||
       es.forced_pseudo.count > 0 || es.any_parts || es.vts.len > 0 || had_part >= 0 {
        touch_styles(es);
        return;
    }
    // :focus-within goes by all that the focus is shown in, :focus by the hosts.
    var was: i64[>..] = [];
    var now: i64[>..] = [];
    if !shown_chain(es, old_f, was) || !shown_chain(es, new_f, now) { touch_styles(es); return; }
    chains_part(was, now);
    if (sx_pseudo_dep & 512) == 0 { was.clear(); now.clear(); }
    var had: i64[>..] = [];
    var has: i64[>..] = [];
    focus_hosts(es, old_f, had);
    focus_hosts(es, new_f, has);
    if old_f == new_f { had.resize(1); has.clear(); } else { chains_part(had, has); }
    touch_shown_inc(es);
    for x in had { if !chain_has(was, x) { was.push(x); } }
    for x in has { if !chain_has(now, x) { now.push(x); } }
    for x in was { mark_pseudo_node(es, x, 0, 8, 64); }
    for x in now { mark_pseudo_node(es, x, 0, 8, 64); }
}
// -- what styles a change to the document can change
fn style_mark(es: Es&, n: i64) {
    if es.motion_base.count > 0 { es.motion_base.remove(n); }
    if es.sd_full || es.nodes[n].kind != NK_ELEMENT { return; }
    if es.nodes[n].sdirty == 0 { es.sd_nodes.push(n); }
    es.nodes[n].sdirty = 1;
    if es.sd_nodes.len > 400 { es.sd_full = true; }
}
fn style_mark_anim(es: Es&, n: i64) {
    // What :host() asks of n bears on its shadow tree.
    if ever_parsed_host && nd_shadow(es, n) >= 0 { style_mark(es, n); return; }
    style_mark_own(es, n);
}
fn style_mark_own(es: Es&, n: i64) {
    if es.motion_base.count > 0 { es.motion_base.remove(n); }
    if es.sd_full || es.nodes[n].kind != NK_ELEMENT { return; }
    let sd = es.nodes[n].sdirty;
    if sd == 0 {
        es.sd_nodes.push(n);
        es.nodes[n].sdirty = 4;
        if es.sd_nodes.len > 400 { es.sd_full = true; }
    } else if sd == 5 {
        es.nodes[n].sdirty = 4;
    }
}
fn style_mark_motion(es: Es&, n: i64) {
    if es.sd_full || es.nodes[n].kind != NK_ELEMENT { return; }
    if es.nodes[n].sdirty == 0 {
        es.sd_nodes.push(n);
        es.nodes[n].sdirty = 5;
        if es.sd_nodes.len > 400 { es.sd_full = true; }
    }
}
fn link_is_stylesheet(es: const Es&, n: i64) -> bool {
    if es.nodes[n].ns != 0 || es.sheet_base.contains(n) || nd_value(es, n) >= 0 { return true; }
    var a = es.nodes[n].attr;
    while a >= 0 {
        if es.attrs[a].ns == 0 && str_eq_ascii(es, es.attrs[a].name, "rel") {
            let v = es.attrs[a].val;
            if v < 0 { return false; }
            let s = es.strs[v];
            var i: i64 = 0;
            while i < s.len {
                while i < s.len && (es.units[s.start + i] == 32 || es.units[s.start + i] == 9 || es.units[s.start + i] == 10 || es.units[s.start + i] == 13 || es.units[s.start + i] == 12) { i += 1; }
                let t0 = i;
                while i < s.len && !(es.units[s.start + i] == 32 || es.units[s.start + i] == 9 || es.units[s.start + i] == 10 || es.units[s.start + i] == 13 || es.units[s.start + i] == 12) { i += 1; }
                if i - t0 == 10 {
                    let word = "stylesheet";
                    var eq = true;
                    for j in 10 {
                        let c = es.units[s.start + t0 + j] as i64;
                        let lc = if c >= 65 && c <= 90 { c + 32 } else { c };
                        if lc != (word[j] as i64) { eq = false; break; }
                    }
                    if eq { return true; }
                }
            }
            return false;
        }
        a = es.attrs[a].next;
    }
    return false;
}
// Does the element (or what's under it) say how the document is styled?
// 1: with style sheets, its own or those in its shadow tree. 2: otherwise.
recursive fn styles_doc(es: Es&, n: i64) -> i64 {
    if es.nodes[n].kind != NK_ELEMENT { return 0; }
    let k = es.nodes[n].name;
    if k == A_LINK { return if link_is_stylesheet(es, n) { 1 } else { 0 }; }
    if k == A_SLOT || k == A_HTML || k == A_BODY || k == A_HEAD { return 2; }
    if es.nodes[n].ns == 0 && (k == A_META || k == A_BASE) { return 2; }
    var says: i64 = if k == A_STYLE || nd_shadow(es, n) >= 0 { 1 } else { 0 };
    var c = es.nodes[n].first;
    while c >= 0 && says < 2 { says = max(says, styles_doc(es, c)); c = es.nodes[c].next; }
    return says;
}
fn advance_dom_ver_inert(es: Es&) {
    let prev_ver = es.dom_ver;
    es.dom_ver += 1;
    if es.style_ver == prev_ver { es.style_ver = es.dom_ver; }
    if es.layout_ver == prev_ver { es.layout_ver = es.dom_ver; }
    if es.kept_ver == prev_ver { es.kept_ver = es.dom_ver; }
    if es.raster_ver == prev_ver { es.raster_ver = es.dom_ver; }
    if es.flow_ver == prev_ver { es.flow_ver = es.dom_ver; }
    if es.hi_measured == prev_ver { es.hi_measured = es.dom_ver; }
}
// All mutations affect live DOM collections. Only a connected tree needs
// rendering, and only the document currently shown can use partial styles.
fn touch_node(es: Es&, n: i64) -> bool { return touch_in(es, n, SHADOW_ALL); }
// The same for a change that is followed into and out of shadow trees.
fn touch_any(es: Es&, n: i64) -> bool { return touch_in(es, n, SHADOW_SHEETS); }
const SHADOW_ALL: i64 = 0;   // a change in a shadow tree has everything styled again
const SHADOW_ALONE: i64 = 1; // not if it stays among the elements of that tree
const SHADOW_SHEETS: i64 = 2; // style_sheets finds what else it concerns
fn touch_in(es: Es&, n: i64, shadow: i64) -> bool {
    let root = node_root(es, n);
    var doc = root;
    while nd_host(es, doc) >= 0 { doc = node_root(es, nd_host(es, doc)); }
    let realm = es.doc_realm.get(doc);
    if doc != es.doc && !realm {
        advance_dom_ver_inert(es);
        return false;
    }
    if doc != es.doc {
        // The document shown is as it was, but for the picture of a frame in it.
        let painted = es.raster_ver;
        advance_dom_ver_inert(es);
        es.raster_ver = painted;
        if realm { es.realms[realm].render_ver = es.dom_ver; es.render_tree = es.dom_ver; }
        return false;
    }
    es.dom_ver += 1;
    if realm {
        es.realms[realm].render_ver = es.dom_ver;
        es.render_tree = es.dom_ver;
    }
    if es.sd_full && es.realms.len == 1 { es.render_all = es.dom_ver; return false; }
    if root != doc {
        es.layout_struct_dirty = true;
        if shadow == SHADOW_ALL || shadow == SHADOW_ALONE && (es.sx_has > 0 || es.sx_auto_dir || shadow_slots(es, root)) { es.sd_full = true; }
    }
    return !es.sd_full;
}
// Can anything outside of the shadow tree of root inherit from what is in it?
fn shadow_slots(es: const Es&, root: i64) -> bool {
    var host = nd_host(es, root);
    while host >= 0 {
        if es.nodes[host].first >= 0 { return true; }
        host = nd_host(es, node_root(es, host));
    }
    return false;
}
// A change whose effect may extend anywhere in the node's document.
fn touch_document(es: Es&, n: i64) {
    es.use_ver += 1;
    if touch_node(es, n) { es.sd_full = true; }
}
// The style sheet of element n changed, or those that the root n adopted.
fn touch_sheets(es: Es&, n: i64) {
    es.use_ver += 1;
    if touch_in(es, n, SHADOW_SHEETS) { es.sheets_dirty = true; }
    keep_known(es);
}
// Element n comes into the top layer or leaves it, or is a popover or modal
// from now on, or no longer.
fn touch_top(es: Es&, n: i64) {
    es.use_ver += 1;
    if !node_connected(es, n) { touch_shown_inc(es); es.layout_struct_dirty = true; return; }
    let light = touch_in(es, n, SHADOW_ALONE);
    keep_note(es, n, true);
    if !light { return; }
    if es.any_parts || es.vts.len > 0 || es.nodes[n].parent == es.doc ||
       es.sx_has > 0 && (es.has_any || es.has_state || es.has_gate_any || es.has_gate_state || (es.has_gate_mask & 8) != 0) { es.sd_full = true; return; }
    es.layout_struct_dirty = true;
    style_mark(es, n);
    style_siblings(es, n);
}
// Node n is to be painted again: styles and layout go by nothing that changed.
fn touch_paint(es: Es&, n: i64) {
    var doc = node_root(es, n);
    while nd_host(es, doc) >= 0 { doc = node_root(es, nd_host(es, doc)); }
    let realm = es.doc_realm.get(doc);
    let painted = es.raster_ver;
    advance_dom_ver_inert(es);
    if !realm { return; }
    es.raster_ver = painted;
    let styled = es.realms[realm].styled_ver == max(es.render_all, es.realms[realm].render_ver);
    es.realms[realm].render_ver = es.dom_ver;
    es.render_tree = es.dom_ver;
    if styled { es.realms[realm].styled_ver = es.dom_ver; }
}
// The value of a control is new, or the bits `changed` of its state are.
fn touch_control(es: Es&, n: i64, changed: i64, value: bool) {
    let nm = es.nodes[n].name;
    let known = NS_CHECKED | NS_CHECK_DIRTY | NS_SELECTED | NS_SEL_DIRTY | NS_INDETERMINATE | NS_USER_VALIDITY | NS_CONSTRAINTS | NS_INVALID;
    if es.nodes[n].ns != 0 || nm != A_INPUT_TAG && nm != A_TEXTAREA && nm != A_SELECT && nm != A_OPTION || (changed & ~known) != 0 {
        touch_document(es, n);
        return;
    }
    es.use_ver += 1;
    let light = touch_node(es, n);
    keep_note(es, n, true);
    if !light { return; }
    // An option bears on the others, on what its select shows, and on
    // whether that is valid.
    var x = n;
    if nm == A_OPTION { let up, _group = option_owner(es, n); if up >= 0 { x = up; } }
    let p = es.nodes[x].parent;
    if es.rule_stale || es.any_parts || es.vts.len > 0 || ever_parsed_context || nd_shadow(es, p) >= 0 ||
       value && (es.sx_auto_dir || input_type_is(es, n, "file")) ||
       es.sx_has > 0 && has_gate_active(es) && (es.has_gate_any || es.has_gate_state) { es.sd_full = true; return; }
    // The control may be as big as what it shows.
    if es.has_field_sizing || es.nodes[x].name == A_SELECT && (nd_picker(es, x) >= 0 || base_control(es, x)) { es.layout_struct_dirty = true; }
    if es.nodes[x].name == A_SELECT { style_mark(es, x); }
    mark_control(es, x, 8192 | 65536, 16384 | 131072);
    if (sx_pseudo_dep & 32768) == 0 { return; }
    let form = sel_form_owner(es, x);
    mark_validity(es, form, p);
    // One radio button that is checked will do for its group.
    if (changed & NS_CHECKED) == 0 || !input_type_is(es, x, "radio") { return; }
    let name = attr_get(es, x, A_NAME_ATTR);
    if name < 0 { return; }
    var c = node_next(es, es.doc, es.doc);
    while c >= 0 && !es.sd_full {
        if c != x && is_el(es, c, A_INPUT_TAG) && input_type_is(es, c, "radio") {
            let other = attr_get(es, c, A_NAME_ATTR);
            if other >= 0 && str_eq(es, other, name) && sel_form_owner(es, c) == form {
                mark_control(es, c, 65536, 131072);
                // A group can span fieldsets. Each reflects its own members' validity.
                if es.nodes[c].parent != p { mark_validity(es, form, es.nodes[c].parent); }
            }
        }
        c = node_next(es, c, es.doc);
    }
}
// A form and fieldsets are as valid as the controls in them.
fn mark_validity(es: Es&, form: i64, from: i64) {
    if form >= 0 { mark_control(es, form, 65536, 131072); }
    var up = from;
    while up >= 0 {
        if up != form && (is_el(es, up, A_FIELDSET) || is_el(es, up, A_FORM)) { mark_control(es, up, 65536, 131072); }
        up = es.nodes[up].parent;
    }
}
// What is below n comes to parent or leaves it, controls maybe among it.
fn mark_controls_moved(es: Es&, parent: i64, n: i64) {
    mark_select(es, parent);
    if (sx_pseudo_dep & 32768) == 0 { return; }
    var c = n;
    var found = false;
    while c >= 0 {
        let k = es.nodes[c].name;
        if es.nodes[c].ns == 0 && (k == A_INPUT_TAG || k == A_TEXTAREA || k == A_SELECT || k == A_OPTION || (es.nodes[c].state & (NS_FORM_ASSOC as u16)) != 0) {
            // A radio button leaves a group, and this one may belong to any form.
            if attr_has(es, c, A_FORM) || es.parser_form_pairs.len > 0 || k == A_INPUT_TAG && input_type_is(es, c, "radio") { es.sd_full = true; return; }
            found = true;
        }
        c = node_next(es, c, n);
    }
    if found { mark_validity(es, -1, parent); }
}
// Another option may be the chosen one of the select that `from` is or is in.
fn mark_select(es: Es&, from: i64) {
    var up = from;
    while up >= 0 && !is_el(es, up, A_SELECT) { up = es.nodes[up].parent; }
    if up < 0 { return; }
    style_mark(es, up);
    mark_control(es, up, 8192 | 65536, 16384 | 131072);
}
fn mark_control(es: Es&, x: i64, anc_bits: i64, sib_bits: i64) {
    if (sx_pseudo_dep & anc_bits) != 0 { style_mark(es, x); } else { style_mark_anim(es, x); }
    if (sx_pseudo_dep & sib_bits) != 0 || es.sx_nth_of { style_siblings(es, x); }
    if es.sx_has > 0 && (es.has_state || es.has_any) { has_invalidate(es, es.nodes[x].parent); }
}
// Might what :has() says of anything change, for a class or id attribute's value?
fn has_words(es: Es&, v: i64) -> bool {
    if v < 0 { return false; }
    let s = es.strs[v];
    var i: i64 = 0;
    while i < s.len {
        while i < s.len && is_css_space(es.units[s.start + i] as i64) { i += 1; }
        let at = i;
        while i < s.len && !is_css_space(es.units[s.start + i] as i64) { i += 1; }
        if i == at { break; }
        let a = word_name(es, s.start + at, s.start + i);
        if a >= 0 && es.has_feat.contains(a) { return true; }
    }
    return false;
}
// Is element n one :has() may see?
fn has_sees(es: Es&, n: i64) -> bool {
    if es.nodes[n].kind != NK_ELEMENT { return false; }
    if es.has_feat.contains(es.nodes[n].name) { return true; }
    let id = attr_get_ns0(es, n, A_ID);
    if id >= 0 { let x = node_name(es, atom_of(es, id)); if es.has_feat.contains(x) { return true; } }
    let c0, cn = node_classes(es, n);
    for k in cn { if es.has_feat.contains(node_name(es, es.cls_pool[c0 + k])) { return true; } }
    var a = es.nodes[n].attr;
    while a >= 0 { if es.has_attr.contains(es.attrs[a].name) { return true; } a = es.attrs[a].next; }
    return false;
}
recursive fn has_sees_under(es: Es&, n: i64) -> bool {
    if has_sees(es, n) { return true; }
    var c = es.nodes[n].first;
    while c >= 0 { if es.nodes[c].kind == NK_ELEMENT && has_sees_under(es, c) { return true; } c = es.nodes[c].next; }
    return false;
}
// Is something :active?
fn pressing(es: const Es&) -> bool { return es.pressed >= 0 || es.pressed_also >= 0; }
// Does an attribute make a state that :has() asks about?
fn has_state_attr_name(es: const Es&, n: i64, name: i64) -> bool {
    if name == A_CLASS || name == A_ID || name == A_STYLE { return false; }
    if es.nodes[n].ns != 0 { return str_eq_ascii(es, name, "href"); }
    for plain in ["src", "width", "height", "alt", "title", "role", "tabindex", "name"] { if str_eq_ascii(es, name, plain) { return false; } }
    return !str_starts_ascii(es, name, "data-") && !str_starts_ascii(es, name, "aria-");
}
fn has_state_attr(es: const Es&, n: i64, name: i64) -> bool {
    if !es.has_state { return false; }
    return has_state_attr_name(es, n, name);
}
fn has_gate_words(es: Es&, v: i64) -> bool {
    if v < 0 || es.has_gate_feat.count == 0 { return false; }
    let s = es.strs[v];
    var i: i64 = 0;
    while i < s.len {
        while i < s.len && is_css_space(es.units[s.start + i] as i64) { i += 1; }
        let at = i;
        while i < s.len && !is_css_space(es.units[s.start + i] as i64) { i += 1; }
        if i == at { break; }
        let a = word_name(es, s.start + at, s.start + i);
        if a >= 0 && es.has_gate_feat.contains(a) { return true; }
    }
    return false;
}
// An attribute (or state) of element n is changing from was to now (string ids or -1).
fn touch_attr(es: Es&, n: i64, name: i64, was: i64, now: i64) {
    if name == A_FORM && was != now && es.parser_form_pairs.len > 0 { parsed_form_remove(es, n); }
    if es.nodes[n].ns == 1 || name == A_ID { es.use_ver += 1; }
    if name == A_ID || name == A_NAME || name == A_FORM || name == A_TYPE { es.form_ver += 1; }
    // :has() invalidation may read and cache the old class list. Drop
    // it after invalidation, just before mutating the attribute.
    mark_attr_change(es, n, name, was, now);
    if name == A_CLASS { es.nodes[n].csrc = -1; }
    if es.any_dom_inspect {
        let r = dom_mut_realm(es, n);
        if r >= 0 {
            if now >= 0 { dom_mut_push(es, r, 3, -1, n, -1, name, now); }
            else if was >= 0 { dom_mut_push(es, r, 4, -1, n, -1, name, -1); }
        }
    }
}
fn has_gate_active(es: const Es&) -> bool {
    let m = es.has_gate_mask;
    if m == 0 { return false; }
    if es.forced_pseudo.count > 0 { return true; }
    if (m & 1) != 0 && es.focus >= 0 { return true; }
    if (m & 2) != 0 && es.hover >= 0 { return true; }
    if (m & 4) != 0 && pressing(es) { return true; }
    if (m & 8) != 0 {
        for t in es.tops { if (es.nodes[t].state & 512) != 0 { return true; } }
    }
    if (m & 16) != 0 && es.targets.count > 0 { return true; }
    return false;
}
// Does n hold what has the focus, the pointer or a press, in shadow trees too?
fn holds_gated(es: const Es&, n: i64) -> bool {
    for at in [es.focus, es.hover, es.hover_also, es.pressed, es.pressed_also] {
        var x = at;
        while x >= 0 {
            if x == n { return true; }
            x = if es.nodes[x].parent >= 0 { es.nodes[x].parent as i64 } else { nd_host(es, x) };
        }
    }
    return false;
}
// Can :has() of a state change because n comes or goes? Where it only names
// the element that has the state, that one has to come or go with n.
fn has_gate_moved(es: const Es&, n: i64) -> bool {
    if !has_gate_active(es) { return false; }
    return es.has_gate_any || es.has_gate_state || es.has_gate_struct || es.has_gate_wide || es.has_rel_sib ||
        (es.has_gate_mask & 24) != 0 || es.forced_pseudo.count > 0 || es.nodes[n].name == A_SUMMARY || holds_gated(es, n);
}
fn has_subj_sees(es: Es&, n: i64) -> bool {
    if es.nodes[n].kind != NK_ELEMENT { return false; }
    if es.has_subj_feat.contains(es.nodes[n].name) { return true; }
    let id = attr_get_ns0(es, n, A_ID);
    if id >= 0 { let x = node_name(es, atom_of(es, id)); if es.has_subj_feat.contains(x) { return true; } }
    let c0, cn = node_classes(es, n);
    for k in cn { if es.has_subj_feat.contains(node_name(es, es.cls_pool[c0 + k])) { return true; } }
    if es.has_subj_attr.count > 0 {
        var a = es.nodes[n].attr;
        while a >= 0 { if es.has_subj_attr.contains(es.attrs[a].name) { return true; } a = es.attrs[a].next; }
    }
    return false;
}
fn has_invalidate(es: Es&, start: i64) {
    // :host can have it too.
    if es.has_wide || start >= 0 && node_root(es, start) != es.doc {
        es.sd_full = true;
        es.layout_struct_dirty = true;
        return;
    }
    if es.has_rel_sib { es.has_due_all = true; return; }
    var anc = start;
    while anc >= 0 {
        if es.nodes[anc].kind == NK_ELEMENT && !es.has_due_at.contains(anc) && (es.has_subj_any || has_subj_sees(es, anc)) {
            es.has_due_at.insert(anc, true);
            es.has_due.push(anc);
            if es.has_due.len > 400 { es.sd_full = true; return; }
        }
        anc = es.nodes[anc].parent;
    }
}
// Before a partial pass: mark the elements of which a :has() now says something
// else than what the styles go by.
fn has_ask_again(es: Es&) {
    if es.rule_stale && es.sheets_dirty { es.sd_full = true; return; }
    if es.rule_stale { css_index(es); }
    if es.has_due_all {
        // Those a :has() with a sibling is said of can be anywhere. A full pass
        // would ask all of them too.
        if has_asked_late || es.has_bare { es.sd_full = true; }
        for i in es.has_keys.len {
            if es.sd_full { break; }
            let n = es.has_keys[i] >> 32;
            if es.nodes[n].kind == NK_ELEMENT && has_said_other(es, es.has_keys[i]) { has_mark(es, n, es.has_keys[i] & 0xffffffff); }
        }
    } else {
        for i in es.has_due.len {
            let n = es.has_due[i];
            if es.nodes[n].kind == NK_ELEMENT {
                let l = has_changed(es, n);
                if l >= 0 || has_asked_late || es.has_bare { has_mark(es, n, l); }
            }
            if es.sd_full { break; }
        }
    }
    has_due_clear(es);
}
// Element n has another style: the :has() with list l says something else of it.
fn has_mark(es: Es&, n: i64, l: i64) {
    if (sx_has_in_anc || has_passes_on(es, n, l)) && holds_most(es, n) { es.sd_full = true; return; }
    if sx_has_in_anc { style_mark(es, n); } else { style_mark_anim(es, n); }
    style_siblings(es, n);
}
// Do the rules that this has a say in set what children inherit?
fn has_passes_on(es: Es&, n: i64, l: i64) -> bool {
    for i in es.has_own.len {
        let own = es.has_own[i];
        if own.list != l && !has_said_other(es, (n << 32) | own.list) { continue; }
        css_rule_ready(es, own.rule);
        let r = es.rules[own.rule];
        for k in r.dn {
            let p = es.decls[r.d0 + k].prop as i64;
            if p < 0 && p != -4 || p >= 0 && prop_for_children(es, p) { return true; }
        }
    }
    return false;
}
// Is most of a large page in element n? A full pass is faster than a partial
// one over that much, since only a full one shares styles between elements.
fn holds_most(es: const Es&, n: i64) -> bool {
    let most = max(1000, es.sd_styles / 2);
    var count: i64 = 0;
    var c = node_next(es, n, n);
    while c >= 0 {
        if es.nodes[c].kind == NK_ELEMENT { count += 1; if count > most { return true; } }
        c = node_next(es, c, n);
    }
    return false;
}
fn has_due_clear(es: Es&) {
    es.has_due_all = false;
    if es.has_due.len > 0 { es.has_due.resize(0); es.has_due_at.clear(); }
}
fn words_hit_bloom256(es: Es&, v: i64, bloom: const u64[:]) -> bool {
    if v < 0 || (bloom[0] | bloom[1] | bloom[2] | bloom[3]) == 0 { return false; }
    let s = es.strs[v];
    var i: i64 = 0;
    while i < s.len {
        while i < s.len && is_css_space(es.units[s.start + i] as i64) { i += 1; }
        let at = i;
        while i < s.len && !is_css_space(es.units[s.start + i] as i64) { i += 1; }
        if i == at { break; }
        let a = word_name(es, s.start + at, s.start + i);
        if a >= 0 && bloom256_has(bloom, a) { return true; }
    }
    return false;
}
fn extract_class_atoms(es: Es&, v: i64, out: i32[:]) -> i64 {
    if v < 0 { return 0; }
    let s = es.strs[v];
    var i: i64 = 0;
    var n: i64 = 0;
    while i < s.len {
        while i < s.len && is_css_space(es.units[s.start + i] as i64) { i += 1; }
        let at = i;
        while i < s.len && !is_css_space(es.units[s.start + i] as i64) { i += 1; }
        if i == at { break; }
        let a = word_name(es, s.start + at, s.start + i);
        if a >= 0 {
            if n >= out.len { return -1; }
            out[n] = a as i32;
            n += 1;
        }
    }
    return n;
}
fn class_diff_hits(es: Es&, was: i64, now: i64, want_anc: bool, want_sib: bool) -> bool, bool {
    if !want_anc && !want_sib { return false, false; }
    let anc_any = want_anc && (anc_cls_bloom[0] | anc_cls_bloom[1] | anc_cls_bloom[2] | anc_cls_bloom[3]) != 0;
    let sib_any = want_sib && (sib_cls_bloom[0] | sib_cls_bloom[1] | sib_cls_bloom[2] | sib_cls_bloom[3]) != 0;
    if !anc_any && !sib_any { return false, false; }
    if was == now { return false, false; }
    var wa: i32[64] = [0; 64];
    var na: i32[64] = [0; 64];
    let wn = extract_class_atoms(es, was, wa[..]);
    let nn = if wn >= 0 { extract_class_atoms(es, now, na[..]) } else { -1 };
    if wn < 0 || nn < 0 {
        let ha = anc_any && (words_hit_bloom256(es, was, anc_cls_bloom[..]) || words_hit_bloom256(es, now, anc_cls_bloom[..]));
        let hs = sib_any && (words_hit_bloom256(es, was, sib_cls_bloom[..]) || words_hit_bloom256(es, now, sib_cls_bloom[..]));
        return ha, hs;
    }
    var ha = false;
    var hs = false;
    for i in wn {
        let a = wa[i];
        var same = false;
        for j in nn { if na[j] == a { same = true; break; } }
        if !same {
            let ai = a as i64;
            if anc_any && !ha && bloom256_has(anc_cls_bloom[..], ai) { ha = true; }
            if sib_any && !hs && bloom256_has(sib_cls_bloom[..], ai) { hs = true; }
            if (!anc_any || ha) && (!sib_any || hs) { return ha, hs; }
        }
    }
    for j in nn {
        let a = na[j];
        var same = false;
        for i in wn { if wa[i] == a { same = true; break; } }
        if !same {
            let ai = a as i64;
            if anc_any && !ha && bloom256_has(anc_cls_bloom[..], ai) { ha = true; }
            if sib_any && !hs && bloom256_has(sib_cls_bloom[..], ai) { hs = true; }
            if (!anc_any || ha) && (!sib_any || hs) { return ha, hs; }
        }
    }
    return ha, hs;
}
fn str_atom_hits_bloom256(es: Es&, v: i64, bloom: const u64[:]) -> bool {
    if v < 0 || (bloom[0] | bloom[1] | bloom[2] | bloom[3]) == 0 { return false; }
    let s = es.strs[v];
    let a = if s.atom >= 0 { node_name(es, s.atom) } else { word_name(es, s.start, s.start + s.len) };
    return a >= 0 && bloom256_has(bloom, a);
}
fn mark_attr_change(es: Es&, n: i64, name: i64, was: i64, now: i64) {
    let light = touch_any(es, n);
    // Boxes can go by the other attributes, and content by all of them.
    let st: i64 = es.nodes[n].style;
    keep_note(es, n, name != A_CLASS && name != A_ID && name != A_STYLE || st >= 0 && es.styles[st].extra >= 0);
    if !light { return; }
    let k = es.nodes[n].name;
    let p = es.nodes[n].parent;
    if es.sx_has > 0 {
        if has_state_attr(es, n, name) { es.sd_full = true; es.layout_struct_dirty = true; return; }
        if has_gate_active(es) && (es.has_gate_any || (es.has_gate_state && has_state_attr_name(es, n, name)) ||
            es.has_gate_attr.contains(name) ||
            ((name == A_CLASS || name == A_ID) && (has_gate_words(es, was) || has_gate_words(es, now)))) {
            es.sd_full = true; es.layout_struct_dirty = true; return;
        }
        if es.has_any || es.has_attr.contains(name) || ((name == A_CLASS || name == A_ID) && (has_words(es, was) || has_words(es, now) || has_sees(es, n))) {
            has_invalidate(es, p);
            if es.sd_full { return; }
        }
    }
    if k == A_STYLE || k == A_LINK { es.sheets_dirty = true; }
    if name == A_SLOT || (ever_parsed_context && name != A_STYLE) || k == A_SLOT || k == A_HTML || k == A_BODY || (es.nodes[n].ns == 0 && (k == A_META || k == A_BASE)) { es.sd_full = true; es.layout_struct_dirty = true; return; }
    if es.nodes[n].ns == 0 && (k == A_OPTION || k == A_OPTGROUP) && name == A_DISABLED { mark_select(es, p); }
    if (sx_pseudo_dep & 32768) != 0 && es.nodes[n].ns == 0 {
        let control = k == A_INPUT_TAG || k == A_SELECT || k == A_TEXTAREA;
        // With these a control leaves the form or group whose validity it bore on.
        if control && (name == A_FORM || name == A_NAME_ATTR || name == A_REQUIRED || str_eq_ascii(es, name, "type")) ||
           k == A_FIELDSET && name == A_DISABLED { es.sd_full = true; es.layout_struct_dirty = true; return; }
        if control && (name == A_DISABLED || name == A_READONLY) { let form = sel_form_owner(es, n); mark_validity(es, form, p); }
    }
    let css_only = name == A_CLASS || name == A_ID || name == A_STYLE ||
        (name >= 0 && (str_starts_ascii(es, name, "data-") || str_starts_ascii(es, name, "aria-") ||
        str_eq_ascii(es, name, "role") || str_eq_ascii(es, name, "title") || str_eq_ascii(es, name, "tabindex") ||
        (str_eq_ascii(es, name, "name") && (k == A_INPUT_TAG || k == A_BUTTON || k == A_SELECT || k == A_TEXTAREA || k == A_FORM))));
    if !css_only {
        es.layout_struct_dirty = true;
    }
    var affects_desc = true;
    var affects_sib = true;
    if css_only && !es.rule_stale {
        if name == A_CLASS {
            affects_desc = bloom256_has(anc_attr_bloom[..], name);
            affects_sib = bloom256_has(sib_attr_bloom[..], name);
            if !affects_desc || !affects_sib {
                let da, ds = class_diff_hits(es, was, now, !affects_desc, !affects_sib);
                affects_desc = affects_desc || da;
                affects_sib = affects_sib || ds;
            }
        } else if name == A_ID {
            affects_desc = bloom256_has(anc_attr_bloom[..], name) ||
                str_atom_hits_bloom256(es, was, anc_id_bloom[..]) ||
                str_atom_hits_bloom256(es, now, anc_id_bloom[..]);
            affects_sib = bloom256_has(sib_attr_bloom[..], name) ||
                str_atom_hits_bloom256(es, was, sib_id_bloom[..]) ||
                str_atom_hits_bloom256(es, now, sib_id_bloom[..]);
        } else {
            affects_desc = bloom256_has(anc_attr_bloom[..], name);
            affects_sib = bloom256_has(sib_attr_bloom[..], name);
        }
    }
    if affects_desc { style_mark(es, n); } else { style_mark_anim(es, n); }
    if es.sx_auto_dir && name == atom(es, "dir") { if nd_shadow(es, n) >= 0 { es.sd_full = true; return; } touch_direction(es, p); }
    if (name == A_CLASS || name == A_STYLE) && es.layout_ver == es.dom_ver - 1 &&
        node_root(es, n) == es.doc && nd_shadow(es, n) < 0 && nd_shadow(es, p) < 0 {
        es.flow_ver = es.dom_ver;
        es.flow_node = n;
        es.flow_inline = name == A_STYLE;
        es.flow_edit = 0;
        es.flow_base = es.layout_ver;
    }
    if affects_sib { style_siblings(es, n); }
}
fn node_hits_sib_anc(es: Es&, s: i64) -> bool {
    if !sx_sib_in_anc { return false; }
    if sib_anc_any || es.rule_stale { return true; }
    if es.nodes[s].kind != NK_ELEMENT { return false; }
    if sib_anc_has_tag && bloom256_has(sib_anc_tag[..], es.nodes[s].name) { return true; }
    if sib_anc_has_cls {
        let c0, cn = node_classes(es, s);
        for k in cn { if bloom256_has(sib_anc_cls[..], node_name(es, es.cls_pool[c0 + k])) { return true; } }
    }
    if sib_anc_has_attr {
        var a = es.nodes[s].attr;
        while a >= 0 {
            if bloom256_has(sib_anc_attr[..], es.attrs[a].name) { return true; }
            a = es.attrs[a].next;
        }
    }
    return false;
}
fn style_mark_sib(es: Es&, s: i64) {
    if !node_hits_sib_anc(es, s) && !es.rule_stale { style_mark_anim(es, s); }
    else { style_mark(es, s); }
}
fn style_siblings(es: Es&, n: i64) {
    if es.sx_sib || es.sx_nth_of {
        var s = es.nodes[n].next;
        while s >= 0 { style_mark_sib(es, s); s = es.nodes[s].next; }
        if es.sx_nth_of { s = es.nodes[n].prev; while s >= 0 { style_mark_sib(es, s); s = es.nodes[s].prev; } }
    }
}
// A parent gaining or losing text can change :empty, including in
// :has(), adjacent sibling selectors and :nth-child(... of :empty).
fn touch_empty(es: Es&, parent: i64) {
    if !es.sx_empty { return; }
    if es.has_struct || es.sx_has > 0 && has_gate_active(es) && (es.has_gate_struct || es.has_gate_any) { es.sd_full = true; return; }
    if !sx_empty_in_anc && !es.rule_stale { style_mark_anim(es, parent); }
    else { style_mark(es, parent); }
    style_siblings(es, parent);
}
// A change to the first strong character can affect inherited direction
// and :dir() on either side of a sibling combinator. Stop at isolation.
fn touch_direction(es: Es&, parent: i64) {
    var n = parent;
    while n >= 0 && es.nodes[n].kind == NK_ELEMENT {
        if nd_shadow(es, n) >= 0 { es.sd_full = true; return; }
        if dir_apart(es, n) {
            let d = attr_get(es, n, atom(es, "dir"));
            if is_el(es, n, atom(es, "bdi")) || (d >= 0 && str_is_fold(es, d, "auto")) {
                if es.sx_has > 0 { es.sd_full = true; return; }
                style_mark(es, n);
                style_siblings(es, n);
            }
            return;
        }
        n = es.nodes[n].parent;
    }
    if n >= 0 && nd_host(es, n) >= 0 { es.sd_full = true; }
}
fn css_text_is_noop(es: const Es&, lo: i64, hi: i64) -> bool {
    var i = lo;
    var in_block = false;
    while i < hi {
        let c = es.units[i] as i64;
        if c == 32 || c == 9 || c == 10 || c == 13 || c == 12 { i += 1; continue; }
        if c == '/' && i + 1 < hi && (es.units[i + 1] as i64) == '*' {
            i += 2;
            while i + 1 < hi && !((es.units[i] as i64) == '*' && (es.units[i + 1] as i64) == '/') { i += 1; }
            if i + 1 >= hi { return false; }
            i += 2;
            continue;
        }
        if in_block {
            if c == ';' { i += 1; continue; }
            if c == '}' { in_block = false; i += 1; continue; }
            return false;
        }
        if c == '@' || c == '}' || c == '"' || c == '\'' || c == '\\' { return false; }
        if c == '{' { in_block = true; }
        i += 1;
    }
    return !in_block;
}
fn noop_style_in_head(es: Es&, parent: i64, n: i64) -> bool {
    let nd = es.nodes[n];
    if nd.kind != NK_ELEMENT || nd.ns != 0 || nd.next >= 0 { return false; }
    let is_style = nd.name == A_STYLE && nd.attr < 0;
    let is_inert_link = nd.name == A_LINK && !link_is_stylesheet(es, n);
    let is_script = nd.name == A_SCRIPT;
    if !is_style && !is_inert_link && !is_script { return false; }
    let pd = es.nodes[parent];
    if pd.kind != NK_ELEMENT || pd.name != A_HEAD || pd.ns != 0 || pd.box >= 0 { return false; }
    if es.layout_ver < 0 || es.layout_ver < es.render_all || es.layout_ver < es.render_tree ||
       es.sx_reverse || es.sx_empty || es.sx_auto_dir { return false; }
    if es.sx_has > 0 && (has_gate_active(es) || es.has_any || has_sees_under(es, n)) { return false; }
    // Require established display:none on <head>; display:contents produces no
    // box on <head> while still allowing visible <style> children.
    if pd.style < 0 { return false; }
    let pv = es.styles[pd.style].values;
    if pv < 0 || es.cvals[pv].k != CV_KW || es.cvals[pv].s != A_NONE { return false; }
    if nd_shadow(es, n) >= 0 || nd_shadow(es, parent) >= 0 || nd_value(es, n) >= 0 || es.sheet_base.contains(n) { return false; }
    if node_root(es, parent) != es.doc { return false; }
    if is_inert_link || is_script { return true; }
    var c = nd.first;
    while c >= 0 {
        let cd = es.nodes[c];
        if !is_text(cd.kind) { return false; }
        if cd.data >= 0 {
            let s = es.strs[cd.data];
            if !css_text_is_noop(es, s.start, s.start + s.len) { return false; }
        }
        c = cd.next;
    }
    return true;
}
// Node n comes into or (gone) goes out of parent's children.
fn touch_tree(es: Es&, parent: i64, n: i64, gone: bool) {
    if es.nodes[n].kind == NK_ELEMENT { es.element_ver += 1; es.form_ver += 1; }
    if es.nodes[n].ns == 1 || es.nodes[parent].ns == 1 || es.nodes[n].first >= 0 || es.nodes[n].ext >= 0 || es.nodes[n].kind == NK_ELEMENT && attr_has(es, n, A_ID) { es.use_ver += 1; }
    if noop_style_in_head(es, parent, n) {
        advance_dom_ver_inert(es);
        return;
    }
    es.layout_struct_dirty = true;
    let clean = es.layout_ver >= es.render_tree && es.layout_ver >= es.render_all;
    let light = touch_any(es, parent);
    keep_note(es, parent);
    if !light { return; }
    if es.sx_auto_dir { touch_direction(es, parent); }
    if es.nodes[n].kind == NK_ELEMENT { mark_controls_moved(es, parent, n); }
    if es.sx_has > 0 && es.nodes[n].kind == NK_ELEMENT {
        if has_gate_moved(es, n) { es.sd_full = true; return; }
        var seen = es.has_any || has_sees_under(es, n);
        if !seen && es.has_struct { var s = es.nodes[parent].first; while s >= 0 && !seen { seen = has_sees(es, s); s = es.nodes[s].next; } }
        if !seen && es.has_next {
            // What comes and goes before an element changes what it is next to.
            var s: i64 = es.nodes[n].next;
            while s >= 0 && es.nodes[s].kind != NK_ELEMENT { s = es.nodes[s].next; }
            seen = s >= 0 && has_sees(es, s);
        }
        if seen { has_invalidate(es, parent); if es.sd_full { return; } }
    }
    let says = styles_doc(es, n);
    if says == 1 || es.nodes[parent].name == A_STYLE { es.sheets_dirty = true; }
    if es.nodes[parent].kind != NK_ELEMENT && nd_host(es, parent) < 0 || nd_shadow(es, parent) >= 0 || says == 2 || es.nodes[parent].name == A_TEXTAREA || es.nodes[parent].name == A_HTML && es.nodes[n].kind != NK_ELEMENT { es.sd_full = true; return; }
    if es.nodes[n].name == A_SUMMARY && is_details(es, parent) { style_mark(es, parent); }
    if !gone { style_mark(es, n); }
    if es.nodes[n].kind != NK_ELEMENT {
        if is_text(es.nodes[n].kind) && es.strs[es.nodes[n].data].len > 0 { touch_empty(es, parent); }
        if es.nodes[n].kind == NK_TEXT && es.nodes[n].next < 0 && es.nodes[n].prev < 0 && node_root(es, parent) == es.doc {
            // replaceAll removes the old text and inserts its successor.
            // Keep the DOM operations separate, including their notifications.
            if gone && clean {
                es.flow_base = es.layout_ver;
                es.flow_ver = es.dom_ver;
                es.flow_node = parent;
                es.flow_edit = -1;
            } else if !gone && es.flow_ver == es.dom_ver - 1 && es.flow_edit == -1 && es.flow_node == parent {
                es.flow_ver = es.dom_ver;
                es.flow_edit = 1;
                es.flow_inline = false;
            }
        }
        return;
    }
    // Adding or removing the last child cannot change earlier siblings'
    // forward indices, and plain :last-child/:last-of-type only affect the
    // immediately preceding element (or same-tag element) when appending/removing at the end.
    var prev_el: i64 = es.nodes[n].prev;
    while prev_el >= 0 && es.nodes[prev_el].kind != NK_ELEMENT { prev_el = es.nodes[prev_el].prev; }
    var next_el: i64 = es.nodes[n].next;
    while next_el >= 0 && es.nodes[next_el].kind != NK_ELEMENT { next_el = es.nodes[next_el].next; }
    // sibling-count() of them all changes, and what's inside a container
    // follows what its query asks.
    if es.sib_query { es.sd_full = true; return; }
    if es.sib_used {
        var s = es.nodes[parent].first;
        while s >= 0 {
            if es.nodes[s].kind == NK_ELEMENT && s != n { style_mark(es, s); }
            s = es.nodes[s].next;
        }
    }
    let empty = es.sx_empty && prev_el < 0 && next_el < 0;
    if empty {
        if !sx_empty_in_anc && !es.rule_stale { style_mark_anim(es, parent); }
        else { style_mark(es, parent); }
        style_siblings(es, parent);
    } else if next_el < 0 && !es.sx_nth_rev {
        if es.sx_reverse && prev_el >= 0 {
            style_mark_sib(es, prev_el);
            if es.sx_last_type {
                let want_name = es.nodes[n].name;
                let want_ns = es.nodes[n].ns;
                var s = prev_el;
                while s >= 0 {
                    if es.nodes[s].kind == NK_ELEMENT && es.nodes[s].name == want_name && es.nodes[s].ns == want_ns {
                        if s != prev_el { style_mark_sib(es, s); }
                        break;
                    }
                    s = es.nodes[s].prev;
                }
            }
        }
    } else if es.sx_reverse {
        var s = es.nodes[parent].first;
        while s >= 0 {
            if es.nodes[s].kind == NK_ELEMENT && s != n { style_mark_sib(es, s); }
            s = es.nodes[s].next;
        }
    } else if (es.sx_struct > 0 || es.sx_sib) && next_el >= 0 {
        var s = next_el;
        while s >= 0 {
            if es.nodes[s].kind == NK_ELEMENT { style_mark_sib(es, s); }
            s = es.nodes[s].next;
        }
    }
}
// The data of text node n changed.
fn change_text(es: Es&, n: i64, data: i64) {
    let old = es.nodes[n].data;
    es.nodes[n].data = data as i32;
    if es.nodes[n].parent >= 0 && es.nodes[es.nodes[n].parent as i64].ns == 1 { es.use_ver += 1; }
    if es.any_dom_inspect {
        let r = dom_mut_realm(es, n);
        if r >= 0 { dom_mut_push(es, r, 5, -1, n, -1, -1, data); }
    }
    let p = es.nodes[n].parent;
    let light = touch_any(es, n);
    keep_note(es, n);
    if !light || p < 0 { return; }
    es.layout_struct_dirty = true;
    if es.sx_auto_dir { touch_direction(es, p); }
    let empty_flip = (es.strs[old].len == 0) != (es.strs[data].len == 0);
    if (empty_flip && es.sx_has > 0 && (es.has_struct || es.has_any || (has_gate_active(es) && (es.has_gate_struct || es.has_gate_any)))) || es.nodes[p].kind != NK_ELEMENT && nd_host(es, p) < 0 || es.nodes[p].name == A_TEXTAREA { es.sd_full = true; return; }
    if es.nodes[p].name == A_STYLE { es.sheets_dirty = true; }
    if empty_flip { touch_empty(es, p); }
    if es.layout_ver == es.dom_ver - 1 && es.nodes[n].kind == NK_TEXT && es.nodes[n].prev < 0 && es.nodes[n].next < 0 && node_root(es, n) == es.doc {
        es.flow_ver = es.dom_ver;
        es.flow_node = p;
        es.flow_base = es.layout_ver;
        es.flow_edit = 1;
        es.flow_inline = false;
    }
}

// Partial restyles skip detached subtrees. Clear their style indices
// now so stale indices cannot pin unreachable nodes until a full restyle.
// Keep any live layout boxes until the next layout pass.
recursive fn detach_styles(es: Es&, root: i64, motion: bool) {
    var n = root;
    let parts = if !motion { 0 } else if es.pseudo_motion { MOTION_PARTS } else { 1 };
    while n >= 0 {
        if es.nodes[n].kind == NK_ELEMENT {
            es.nodes[n].style = -1;
            es.nodes[n].style_told = -1;
            for part in parts {
                let slot = es.css_slot.get(motion_key(n, part));
                if slot { es.css_held[slot] = false; }
            }
            let shadow = nd_shadow(es, n);
            if shadow >= 0 { detach_styles(es, shadow, motion); }
        }
        n = node_next(es, n, root);
    }
}
// What the pointer is on goes with n: until it moves again, it is on parent. So the
// elements around stay :hover, and what takes the place of n has only itself styled.
fn hover_leave(es: Es&, n: i64, parent: i64) {
    if es.hover_end != -1 || es.hover_also >= 0 || es.nodes[parent].kind != NK_ELEMENT || nd_shadow(es, parent) >= 0 { return; }
    if node_contains(es, n, es.hover) && node_connected(es, parent) { es.hover = parent; }
}
fn node_detach(es: Es&, n: i64) {
    let d = es.nodes[n];
    if d.parent < 0 { return; }
    if es.parser_form_pairs.len > 0 && d.kind == NK_ELEMENT {
        var f: i64 = 0;
        while f < es.parser_form_pairs.len {
            let pair = es.parser_form_pairs[f];
            // The two stay together while they are in the same tree.
            if node_contains(es, n, pair.control) != node_contains(es, n, pair.owner) { parsed_form_remove_at(es, f); }
            else { f += 1; }
        }
    }
    if es.hp_observe || (es.hp_slots && nd_shadow(es, d.parent) >= 0) {
        es.hp_changes.push(ParseChange { parent: d.parent, node: n, prev: d.prev, next: d.next, added: false });
    }
    if es.any_dom_inspect {
        let r = dom_mut_realm(es, d.parent);
        if r >= 0 { dom_mut_push(es, r, 2, d.parent, n, -1, -1, -1); }
    }
    touch_tree(es, d.parent, n, true);
    if d.style >= 0 {
        detach_styles(es, n, es.css_motion && es.css_slot.count > 0);
    }
    if d.prev >= 0 { es.nodes[d.prev].next = d.next; } else { es.nodes[d.parent].first = d.next; }
    if es.hover >= 0 { hover_leave(es, n, d.parent); }
    if d.next >= 0 { es.nodes[d.next].prev = d.prev; } else { es.nodes[d.parent].last = d.prev; }
    es.nodes[d.parent].child_ver += 1;
    es.nodes[n].parent = -1;
    es.nodes[n].next = -1;
    es.nodes[n].prev = -1;
}
// Insert a single (already detached) node before `before`, or append when it is -1.
fn node_insert(es: Es&, parent: i64, n: i64, before: i64) {
    var prev: i64 = -1;
    if before >= 0 { prev = es.nodes[before].prev; } else { prev = es.nodes[parent].last; }
    if es.hp_observe || (es.hp_slots && nd_shadow(es, parent) >= 0) {
        es.hp_changes.push(ParseChange { parent: parent, node: n, prev: prev, next: before, added: true });
    }
    es.nodes[n].parent = parent as i32;
    es.nodes[n].prev = prev as i32;
    es.nodes[n].next = before as i32;
    if prev >= 0 { es.nodes[prev].next = n as i32; } else { es.nodes[parent].first = n as i32; }
    if before >= 0 { es.nodes[before].prev = n as i32; } else { es.nodes[parent].last = n as i32; }
    es.nodes[parent].child_ver += 1;
    keep_joined(es, n);
    if es.any_dom_inspect {
        let r = dom_mut_realm(es, parent);
        if r >= 0 { dom_mut_push(es, r, 1, parent, n, prev, -1, -1); }
    }
    touch_tree(es, parent, n, false);
}
fn node_append(es: Es&, parent: i64, n: i64) { node_insert(es, parent, n, -1); }

fn node_contains(es: const Es&, a: i64, b: i64) -> bool {
    var n = b;
    while n >= 0 { if n == a { return true; } n = es.nodes[n].parent; }
    return false;
}
// What c is shown in: the slot or the parent it has, or the host of its tree.
// Nothing for the top layer: what is around an element of it isn't hovered,
// pressed or focused with it.
fn shown_in(es: Es&, c: i64) -> i64 {
    for t in es.tops { if t == c { return -1; } }
    let p = es.nodes[c].parent as i64;
    if p < 0 { return nd_host(es, c); }
    let s = if nd_shadow(es, p) >= 0 { slot_of(es, c) } else { -1 };
    return if s >= 0 { s } else { p };
}
// Is the focus in the shadow tree of an element, or in one inside that?
fn host_has_focus(es: const Es&, n: i64) -> bool {
    if es.focus < 0 || nd_shadow(es, n) < 0 { return false; }
    var c = es.focus;
    loop {
        c = nd_host(es, node_root(es, c));
        if c < 0 { return false; }
        if c == n { return true; }
    }
    return false;
}
// Is the focus on an element, or in what is shown inside it?
fn holds_focus(es: Es&, n: i64) -> bool {
    if es.focus < 0 { return false; }
    if n == es.focus { return true; }
    // Finding the slot of a child looks through a whole shadow tree, and
    // styling asks this for each element.
    if es.focus_line_of != es.focus || es.focus_line_ver != es.dom_ver {
        es.focus_line.clear();
        es.focus_line_of = es.focus;
        es.focus_line_ver = es.dom_ver;
        var c = es.focus;
        while c >= 0 { es.focus_line.insert(c, 1); c = shown_in(es, c); }
    }
    return dict_or(es.focus_line, n, 0) != 0;
}
// Topmost ancestor; shadow roots are their own roots.
fn node_root(es: const Es&, n: i64) -> i64 {
    var r = n;
    while es.nodes[r].parent >= 0 { r = es.nodes[r].parent; }
    return r;
}
// The root of a node's tree, looking through shadow roots.
fn node_outer_root(es: const Es&, n: i64) -> i64 {
    var r = n;
    loop {
        while es.nodes[r].parent >= 0 { r = es.nodes[r].parent; }
        if nd_host(es, r) < 0 { break; }
        r = nd_host(es, r);
    }
    return r;
}
fn node_connected(es: const Es&, n: i64) -> bool {
    return es.nodes[node_outer_root(es, n)].kind == NK_DOCUMENT;
}
// Pre-order successor within root, or -1.
fn node_next(es: const Es&, n: i64, root: i64) -> i64 {
    if es.nodes[n].first >= 0 { return es.nodes[n].first; }
    return node_skip(es, n, root);
}
fn node_skip(es: const Es&, n: i64, root: i64) -> i64 {
    var c = n;
    while c >= 0 && c != root {
        if es.nodes[c].next >= 0 { return es.nodes[c].next; }
        c = es.nodes[c].parent;
    }
    return -1;
}
fn node_depth(es: const Es&, n: i64) -> i64 {
    var d = 0;
    var c = es.nodes[n].parent;
    while c >= 0 { d += 1; c = es.nodes[c].parent; }
    return d;
}
// Document order: -1 when a precedes b, 1 when it follows, 0 same, 2 disconnected.
fn node_order(es: const Es&, a: i64, b: i64) -> i64 {
    if a == b { return 0; }
    if node_root(es, a) != node_root(es, b) { return 2; }
    var x = a;
    var y = b;
    var dx = node_depth(es, a);
    var dy = node_depth(es, b);
    while dx > dy { x = es.nodes[x].parent; dx -= 1; if x == b { return 1; } }
    while dy > dx { y = es.nodes[y].parent; dy -= 1; if y == a { return -1; } }
    while es.nodes[x].parent != es.nodes[y].parent { x = es.nodes[x].parent; y = es.nodes[y].parent; }
    var c = es.nodes[x].next;
    while c >= 0 { if c == y { return -1; } c = es.nodes[c].next; }
    return 1;
}

// Attributes. Values and names are string ids; names are atoms.
fn attr_find(es: const Es&, n: i64, name: i64) -> i64 {
    var a = es.nodes[n].attr;
    while a >= 0 { if es.attrs[a].name == name { return a; } a = es.attrs[a].next; }
    return -1;
}
fn attr_get(es: const Es&, n: i64, name: i64) -> i64 {
    let a = attr_find(es, n, name);
    if a < 0 { return -1; }
    return es.attrs[a].val;
}
fn attr_get_ns0(es: const Es&, n: i64, name: i64) -> i64 {
    var a = es.nodes[n].attr;
    while a >= 0 {
        if es.attrs[a].ns == 0 && es.attrs[a].name == name { return es.attrs[a].val; }
        a = es.attrs[a].next;
    }
    return -1;
}
fn attr_has(es: const Es&, n: i64, name: i64) -> bool { return attr_find(es, n, name) >= 0; }
// Does a style attribute say anything about transitions or animations?
fn says_motion(es: const Es&, val: i64) -> bool {
    let s = es.strs[val];
    let end = s.start + s.len;
    var i = s.start;
    while i < end {
        let c = ascii_lower(es.units[i] as i64);
        if c == '\\' { return true; }
        if i + 5 < end {
            if c == 't' && ascii_lower(es.units[i + 1] as i64) == 'r' && ascii_lower(es.units[i + 4] as i64) == 's' && ascii_lower(es.units[i + 5] as i64) == 'i' { return true; }
            if c == 'a' && ascii_lower(es.units[i + 1] as i64) == 'n' && ascii_lower(es.units[i + 2] as i64) == 'i' && ascii_lower(es.units[i + 3] as i64) == 'm' { return true; }
        }
        i += 1;
    }
    return false;
}
fn is_on_attr_name(es: const Es&, s: i64) -> bool {
    if s < 0 { return false; }
    let st = es.strs[s];
    if st.len < 2 { return false; }
    return ascii_lower(es.units[st.start] as i64) == 'o' && ascii_lower(es.units[st.start + 1] as i64) == 'n';
}
fn node_has_on_attr(es: const Es&, n: i64) -> bool {
    if !es.any_on_attr || n < 0 || es.nodes[n].kind != NK_ELEMENT { return false; }
    var a = es.nodes[n].attr;
    while a >= 0 {
        if is_on_attr_name(es, es.attrs[a].name) { return true; }
        a = es.attrs[a].next;
    }
    return false;
}
fn attr_note_bloom(es: Es&, id: i64) {
    if id < 0 { return; }
    es.doc_attrs_bloom = es.doc_attrs_bloom | ((1 as u64) << ((id & 63) as u64));
    if !es.any_on_attr && is_on_attr_name(es, id) { es.any_on_attr = true; }
}
// Who has which id. Every place that sets one comes here, so an id that
// isn't in names_used is nobody's. What takes one away doesn't tell: a holder
// counts if it still has the id.
const NO_HOLDER: i64 = -1;
const MANY_HOLDERS: i64 = -2;   // too many had it to keep them all
const MOST_HOLDERS: i64 = 16;
fn name_note(es: Es&, n: i64, name: i64, k: i64) {
    let b1 = k & 1023;
    let b2 = (((k as u64) * 2654435761) >> 22) & 1023;
    es.names_bits[b1 >> 6] = es.names_bits[b1 >> 6] | ((1 as u64) << ((b1 & 63) as u64));
    es.names_bits[(b2 >> 6) as! i64] = es.names_bits[(b2 >> 6) as! i64] | ((1 as u64) << (b2 & 63));
    let first = dict_or(es.names_used, k, -3);
    if name != A_ID {
        if first == -3 { es.names_used.insert(k, NO_HOLDER); }
        return;
    }
    if !es.ids_upper { es.ids_upper = has_upper(es, k); }
    if first == MANY_HOLDERS { return; }
    var count: i64 = 0;
    var stale: i64 = -1;
    var h = first;
    while h >= 0 {
        let x = es.id_holders[h].node as i64;
        if x == n { return; }
        if stale < 0 && !has_id(es, x, k) { stale = h; }
        count += 1;
        h = es.id_holders[h].next;
    }
    if stale >= 0 { es.id_holders[stale].node = n as i32; return; }
    if count >= MOST_HOLDERS { es.names_used.insert(k, MANY_HOLDERS); return; }
    let holder = IdHolder { node: n as i32, next: (if first >= 0 { first } else { -1 }) as i32 };
    if es.free_holder >= 0 {
        h = es.free_holder;
        es.free_holder = es.id_holders[h].next;
        es.id_holders[h] = holder;
    } else { h = es.id_holders.len; es.id_holders.push(holder); }
    es.names_used.insert(k, h);
}
fn has_id(es: const Es&, n: i64, id: i64) -> bool {
    let v = attr_get_ns0(es, n, A_ID);
    return v >= 0 && (v == id || str_eq(es, v, id));
}
// The one element with this id in the tree under top: -1 when there is none,
// -2 when only a look at the whole tree can tell.
fn id_holder(es: const Es&, id: i64, top: i64) -> i64 {
    let k: i64 = es.strs[id].atom;
    if k < 0 { return -2; }
    var h = dict_or(es.names_used, k, NO_HOLDER);
    if h == MANY_HOLDERS { return -2; }
    var found: i64 = -1;
    while h >= 0 {
        let x = es.id_holders[h].node as i64;
        if has_id(es, x, k) && node_under(es, x, top) {
            if found >= 0 { return -2; }
            found = x;
        }
        h = es.id_holders[h].next;
    }
    return found;
}
// Is n somewhere below top?
fn node_under(es: const Es&, n: i64, top: i64) -> bool {
    var c: i64 = es.nodes[n].parent;
    while c >= 0 { if c == top { return true; } c = es.nodes[c].parent; }
    return false;
}
fn attr_new(es: Es&, attr: DAttr) -> i64 {
    if attr.name == es.a_drawable { es.cvd_on = true; }
    attr_note_bloom(es, attr.name);
    attr_note_bloom(es, attr.local);
    if es.free_attr >= 0 {
        let id = es.free_attr;
        es.free_attr = es.attrs[id].next;
        es.attrs[id] = attr;
        return id;
    }
    es.attrs.push(attr);
    return es.attrs.len - 1;
}
// The value to store. names_used has the atom of an id or a name, and the
// collector forgets that atom unless an attribute holds this very string.
fn attr_text(es: Es&, name: i64, val: i64) -> i64 { return if name == A_ID || name == A_NAME { atom_of(es, val) } else { val }; }
fn attr_set(es: Es&, n: i64, name: i64, value: i64) {
    let val = attr_text(es, name, value);
    let a0 = es.nodes[n].attr;
    if a0 < 0 {
        touch_attr(es, n, name, -1, val);
        if name == A_STYLE && !es.css_motion { es.css_motion = says_motion(es, val); }
        if name == A_ID || name == A_NAME { name_note(es, n, name, val); }
        es.nodes[n].attr = attr_new(es, DAttr { name: name as i32, val: val as i32 }) as i32;
        return;
    }
    let was = attr_get(es, n, name);
    // The same style can mean another picture once the base address changed.
    if was >= 0 && name != A_STYLE && str_eq(es, was, val) && !es.any_dom_inspect { return; }
    touch_attr(es, n, name, was, val);
    if name == A_STYLE && !es.css_motion { es.css_motion = says_motion(es, val); }
    if name == A_ID || name == A_NAME { name_note(es, n, name, val); }
    var last: i64 = -1;
    var a: i64 = a0;
    while a >= 0 {
        if es.attrs[a].name == name { es.attrs[a].val = val as i32; es.attrs[a].resolved = -1; return; }
        last = a;
        a = es.attrs[a].next;
    }
    let id = attr_new(es, DAttr { name: name as i32, val: val as i32 });
    if last >= 0 { es.attrs[last].next = id as i32; } else { es.nodes[n].attr = id as i32; }
}
// Attributes by namespace and local name.
fn attr_is(es: const Es&, a: i64, ns: i64, local: i64) -> bool {
    if es.attrs[a].ns != ns { return false; }
    if es.attrs[a].local >= 0 { return es.attrs[a].local == local; }
    return es.attrs[a].name == local;
}
fn attr_put(es: Es&, n: i64, name: i64, value: i64, ns: i64, local: i64) {
    let val = attr_text(es, name, value);
    var was: i64 = -1;
    if ns == 0 { was = attr_get(es, n, name); }
    touch_attr(es, n, name, was, val);
    if name == A_STYLE && !es.css_motion { es.css_motion = says_motion(es, val); }
    if name == A_ID || name == A_NAME { name_note(es, n, name, val); }
    var last: i64 = -1;
    var a: i64 = es.nodes[n].attr;
    while a >= 0 {
        if attr_is(es, a, ns, local) { es.attrs[a].val = val as i32; es.attrs[a].resolved = -1; return; }
        last = a;
        a = es.attrs[a].next;
    }
    var lo: i64 = -1;
    if local != name { lo = local; }
    let id = attr_new(es, DAttr { name: name as i32, val: val as i32, ns: ns as i32, local: lo as i32 });
    if last >= 0 { es.attrs[last].next = id as i32; } else { es.nodes[n].attr = id as i32; }
}
fn attr_free(es: Es&, a: i64) {
    es.attrs[a] = DAttr { name: -1, val: -1, next: es.free_attr as i32 };
    es.free_attr = a;
}
fn attr_drop(es: Es&, n: i64, ns: i64, local: i64) {
    var last: i64 = -1;
    var a = es.nodes[n].attr;
    while a >= 0 {
        let nx = es.attrs[a].next;
        if attr_is(es, a, ns, local) {
            touch_attr(es, n, es.attrs[a].name, es.attrs[a].val, -1);
            if last >= 0 { es.attrs[last].next = nx; } else { es.nodes[n].attr = nx; }
            attr_free(es, a);
            return;
        }
        last = a;
        a = nx;
    }
}
fn attr_del(es: Es&, n: i64, name: i64) {
    var last: i64 = -1;
    var a = es.nodes[n].attr;
    while a >= 0 {
        let nx = es.attrs[a].next;
        if es.attrs[a].name == name {
            touch_attr(es, n, name, es.attrs[a].val, -1);
            if last >= 0 { es.attrs[last].next = nx; } else { es.nodes[n].attr = nx; }
            attr_free(es, a);
            return;
        }
        last = a;
        a = nx;
    }
}

fn is_el(es: const Es&, n: i64, name: i64) -> bool { return n >= 0 && es.nodes[n].kind == NK_ELEMENT && es.nodes[n].name == name && es.nodes[n].ns == 0; }
fn next_el(es: const Es&, n: i64) -> i64 {
    var c = n;
    while c >= 0 && es.nodes[c].kind != NK_ELEMENT { c = es.nodes[c].next; }
    return c;
}
fn prev_el(es: const Es&, n: i64) -> i64 {
    var c = n;
    while c >= 0 && es.nodes[c].kind != NK_ELEMENT { c = es.nodes[c].prev; }
    return c;
}
fn doc_element(es: const Es&) -> i64 { return next_el(es, es.nodes[es.doc].first); }
fn doc_child(es: const Es&, name: i64) -> i64 {
    let h = doc_element(es);
    if h < 0 { return -1; }
    var c = es.nodes[h].first;
    while c >= 0 { if is_el(es, c, name) { return c; } c = es.nodes[c].next; }
    return -1;
}

// Append a string's units to the tail of the arena. One that does not fit is
// left out, and those that text is for look at text_full.
fn units_add(es: Es&, id: i64) {
    let s = es.strs[id];
    if !text_fits(es, s.len) { es.text_full = true; return; }
    for j in s.len { es.units.push(es.units[s.start + j]); }
}
fn units_ascii(es: Es&, b: const u8[:]) { for c in b { es.units.push(c as u16); } }

fn is_text(k: i64) -> bool { return k == NK_TEXT || k == 4; }
// The text of a node for a script, or the RangeError when it was too long.
fn node_text(es: Es&, id: i64) -> Val, bool {
    if es.text_full { es.text_full = false; return v_undef(), throw_length(es); }
    return v_str(id), true;
}
fn node_text_end(es: Es&, start: i64) -> i64 {
    if es.units.len - start > TEXT_MAX { es.text_full = true; }
    if es.text_full { es.units.resize(start); return A_EMPTY; }
    return str_from_tail(es, start);
}
fn text_content(es: Es&, n: i64) -> i64 {
    es.text_full = false;
    let k = es.nodes[n].kind;
    if k == NK_TEXT || k == NK_COMMENT || k == 4 || k == 7 { return es.nodes[n].data; }
    // A single text child needs no copy.
    let f = es.nodes[n].first;
    if f < 0 { return A_EMPTY; }
    if es.nodes[f].next < 0 && is_text(es.nodes[f].kind) { return es.nodes[f].data; }
    let start = es.units.len;
    var c = node_next(es, n, n);
    while c >= 0 && !es.text_full {
        if is_text(es.nodes[c].kind) { units_add(es, es.nodes[c].data); }
        c = node_next(es, c, n);
    }
    return node_text_end(es, start);
}

// Joins the texts of the rules that scripts gave to style sheets.
fn sheet_parts_join(es: Es&) {
    for p in es.sheet_parts {
        let start = es.units.len;
        let count: i64 = es.objs[p.texts].el_len;
        for i in count {
            if i > 0 { es.units.push('\n'); }
            let text = el_get(es, p.texts, i);
            if text.k == VK_STR { units_add(es, text.r); }
        }
        nd_set_value(es, p.owner, str_from_tail(es, start));
    }
    es.sheet_parts.resize(0);
}
recursive fn node_clone(es: Es&, n: i64, deep: bool) -> i64 {
    if es.sheet_parts.len > 0 { sheet_parts_join(es); }
    let src = es.nodes[n];
    let id = node_new(es, src.kind, src.name);
    es.nodes[id].ns = src.ns;
    es.nodes[id].data = src.data;
    nd_set_value(es, id, nd_value(es, n));
    es.nodes[id].state = src.state & 255;
    if src.kind == NK_ELEMENT && nd_is_name(es, n) >= 0 { nd_set_is_name(es, id, nd_is_name(es, n)); }
    if es.no_registries { nd_set_no_registry(es, id, nd_no_registry(es, n)); }
    var a: i64 = src.attr;
    while a >= 0 {
        attr_set(es, id, es.attrs[a].name, es.attrs[a].val);
        if es.attrs[a].ns != 0 || es.attrs[a].local >= 0 {
            let at = attr_find(es, id, es.attrs[a].name);
            es.attrs[at].ns = es.attrs[a].ns;
            es.attrs[at].local = es.attrs[a].local;
            attr_note_bloom(es, es.attrs[at].local);
        }
        a = es.attrs[a].next;
    }
    if deep {
        var c: i64 = src.first;
        while c >= 0 {
            let k = node_clone(es, c, true);
            node_append(es, id, k);
            c = es.nodes[c].next;
        }
        let scont = nd_content(es, n);
        if scont >= 0 {
            let copy = node_clone(es, scont, true);
            nd_set_content(es, id, copy);
        }
    }
    return id;
}

fn is_void_tag(es: const Es&, name: i64) -> bool {
    let u = str_units(es, name);
    if u.len < 2 || u.len > 8 { return false; }
    let c0 = u[0];
    if c0 == 'd' || c0 == 'p' && u.len != 5 || c0 == 's' && u.len != 6 || c0 == 'a' && u.len != 4 ||
       c0 == 'g' || c0 == 'n' || c0 == 'o' || c0 == 'q' || c0 == 'r' || c0 == 'u' || c0 == 'v' || c0 == 'x' || c0 == 'y' || c0 == 'z' {
        return false;
    }
    return str_eq_ascii(es, name, "br") || str_eq_ascii(es, name, "img") || str_eq_ascii(es, name, "input") || str_eq_ascii(es, name, "hr")
        || name == A_META || name == A_LINK || str_eq_ascii(es, name, "area") || name == A_BASE
        || str_eq_ascii(es, name, "basefont") || str_eq_ascii(es, name, "bgsound") || str_eq_ascii(es, name, "keygen")
        || str_eq_ascii(es, name, "col") || str_eq_ascii(es, name, "embed") || str_eq_ascii(es, name, "source") || str_eq_ascii(es, name, "track")
        || str_eq_ascii(es, name, "wbr") || str_eq_ascii(es, name, "param") || name == A_FRAME;
}
fn is_raw_tag(es: const Es&, name: i64, scripting: bool) -> bool {
    return name == A_SCRIPT || name == A_STYLE || str_eq_ascii(es, name, "xmp") || name == A_IFRAME || str_eq_ascii(es, name, "noembed") || str_eq_ascii(es, name, "noframes") || str_eq_ascii(es, name, "plaintext") || (scripting && str_eq_ascii(es, name, "noscript"));
}
fn units_escaped(es: Es&, id: i64, attr: bool) {
    let s = es.strs[id];
    var clean = true;
    for j in s.len {
        let c: i64 = es.units[s.start + j];
        if c == '&' || c == 0xA0 || c == '<' || c == '>' || (attr && c == '"') { clean = false; break; }
    }
    if clean { units_add(es, id); return; }
    var look: i64 = 0;
    for j in s.len {
        if !text_goes_on(es, look) { es.text_full = true; return; }
        let c: i64 = es.units[s.start + j];
        if c == '&' { units_ascii(es, "&amp;"); }
        else if c == 0xA0 { units_ascii(es, "&nbsp;"); }
        else if c == '"' && attr { units_ascii(es, "&quot;"); }
        else if c == '<' { units_ascii(es, "&lt;"); }
        else if c == '>' { units_ascii(es, "&gt;"); }
        else { es.units.push(c as u16); }
    }
}
fn units_attr_name(es: Es&, ns: i64, name: i64) {
    if ns != 4 && ns != 5 && ns != 6 { units_add(es, name); return; }
    let s = es.strs[name];
    var lo = 0;
    for j in s.len { if es.units[s.start + j] == ':' { lo = j + 1; break; } }
    if ns == 5 {
        units_ascii(es, "xml:");
    } else if ns == 4 {
        units_ascii(es, "xlink:");
    } else if ns == 6 {
        let rem = s.len - lo;
        let is_xmlns = rem == 5 && es.units[s.start + lo] == 'x' && es.units[s.start + lo + 1] == 'm' && es.units[s.start + lo + 2] == 'l' && es.units[s.start + lo + 3] == 'n' && es.units[s.start + lo + 4] == 's';
        if !is_xmlns { units_ascii(es, "xmlns:"); }
    }
    for j in lo..s.len { es.units.push(es.units[s.start + j]); }
}
// Notes the `is` that an element was made with. It isn't :defined until there
// is a definition for it.
fn nd_set_is_name(es: Es&, n: i64, name: i64) {
    let key = intern(es, name);
    let at = nd_ext_at(es, n);
    es.node_ext[at].is_name = key as i32;
    if es.nodes[n].ns == 0 && !has_dash(es, es.nodes[n].name) { es.nodes[n].state = es.nodes[n].state | (NS_CUSTOM as u16); }
}
// Append the HTML of node n to the unit arena.
recursive fn serialize_node(es: Es&, n: i64, scripting: bool) {
    if es.text_full { return; }
    let d = es.nodes[n];
    if is_text(d.kind) {
        if d.parent >= 0 && es.nodes[d.parent].kind == NK_ELEMENT && es.nodes[d.parent].ns == 0 && is_raw_tag(es, es.nodes[d.parent].name, scripting) { units_add(es, d.data); }
        else { units_escaped(es, d.data, false); }
        return;
    }
    if d.kind == 7 {
        units_ascii(es, "<?"); units_add(es, d.name); units_ascii(es, " ");
        units_add(es, d.data); units_ascii(es, "?>");
        return;
    }
    if d.kind == NK_COMMENT { units_ascii(es, "<!--"); units_add(es, d.data); units_ascii(es, "-->"); return; }
    if d.kind == NK_DOCTYPE { units_ascii(es, "<!DOCTYPE "); units_add(es, d.name); units_ascii(es, ">"); return; }
    if d.kind != NK_ELEMENT { serialize_children(es, n, scripting); return; }
    units_ascii(es, "<");
    units_add(es, d.name);
    if nd_is_name(es, n) >= 0 && !attr_has(es, n, atom(es, "is")) {
        units_ascii(es, " is=\"");
        units_escaped(es, nd_is_name(es, n), true);
        units_ascii(es, "\"");
    }
    var a = d.attr;
    while a >= 0 {
        units_ascii(es, " ");
        units_attr_name(es, es.attrs[a].ns, es.attrs[a].name);
        units_ascii(es, "=\"");
        units_escaped(es, es.attrs[a].val, true);
        units_ascii(es, "\"");
        a = es.attrs[a].next;
    }
    units_ascii(es, ">");
    if d.ns == 0 && is_void_tag(es, d.name) { return; }
    serialize_children(es, n, scripting);
    units_ascii(es, "</");
    units_add(es, d.name);
    units_ascii(es, ">");
}
recursive fn serialize_children(es: Es&, n: i64, scripting: bool) {
    let d = es.nodes[n];
    if d.kind == NK_ELEMENT && d.ns == 0 && is_void_tag(es, d.name) { return; }
    var from = n;
    let nc = nd_content(es, n);
    if nc >= 0 { from = nc; }
    var c = es.nodes[from].first;
    while c >= 0 { serialize_node(es, c, scripting); c = es.nodes[c].next; }
}
fn html_of(es: Es&, n: i64, outer: bool, scripting: bool) -> i64 {
    es.text_full = false;
    let start = es.units.len;
    if outer { serialize_node(es, n, scripting); } else { serialize_children(es, n, scripting); }
    return node_text_end(es, start);
}
