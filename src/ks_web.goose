// Native primitives behind the web platform prelude (web.js). They hang off
// one hidden object that only the prelude sees.
import ks_dom;
import ks_realm;
import ks_encoding;
import es_typed;
import ks_audio;
import ks_film;
import es_clone;
import ks_image;
import ks_html;
import ks_sel;
import ks_snap;
import es_wasm_run;
import ks_sandbox;
import ks_discard;
import ks_sha;
import os;

// runPicture([id], file, base64, time, state): shows the frame of an animated picture for a time since its start, in milliseconds.
// Gives the time of its next frame, or -1. The state is a list that this alone reads and writes.
fn native_run_picture(es: Es&, picture: Val, file: Val, coded: bool, time: i64, state: Val) -> Val {
    if picture.k != VK_OBJ || es.objs[picture.r].cls != OC_ARRAY || state.k != VK_OBJ || es.objs[state.r].cls != OC_ARRAY { return v_int(-1); }
    let id = el_get(es, picture.r, 0).n as! i64;
    if id < 0 || id >= es.imgs.len || es.imgs[id].owner != picture.r { return v_int(-1); }
    let t = web_str(es, file);
    es.isrc.clear();
    if coded { if !image_base64(es, t) { es.isrc.clear(); return v_int(-1); } }
    else { let s = es.strs[t]; for i in s.len { es.isrc.push((es.units[s.start + i] & 255) as! u8); } }
    var v: i64[15] = [0; 15];
    if es.objs[state.r].el_len == 15 { for i in 15 { v[i] = el_get(es, state.r, i).n as! i64; } }
    else {
        v[0] = img_new(es, es.imgs[id].w, es.imgs[id].h, -1);
        es.imgs[v[0]].owner = picture.r;
        v[1] = -1; v[6] = -1; v[13] = -1;
        for i in 15 { el_push(es, state.r, v_int(v[i])); }
    }
    var reel = Reel { now: v[0], saved: v[1], at: v[2], start: v[3], since: v[4], wait: v[5], frame: v[7], shows: v[6], round: v[8], drop: v[9], x: v[10], y: v[11], w: v[12], h: v[14], clear: v[13] };
    let due = reel_run(es, reel, time);
    let left: i64[15] = [reel.now, reel.saved, reel.at, reel.start, reel.since, reel.wait, reel.shows, reel.frame, reel.round, reel.drop, reel.x, reel.y, reel.w, reel.clear, reel.h];
    for i in 15 { el_set(es, state.r, i, v_int(left[i])); }
    es.isrc.clear(); es.idat.clear(); es.itmp.clear();
    es.paint_serial += 1;
    es.imgs[reel.now].serial = es.paint_serial;
    // From now on it isn't kept in a drawing, see svg_image_in.
    if es.imgs[id].now < 0 { drawings_drop(es); }
    es.imgs[id].now = reel.now;
    es.raster_ver = -1; es.frame_ready = false; es.scene_capture = -1;
    return v_int(due);
}
fn page_ticks(es: const Es&) -> i64 {
    if !es.hosted { return 0; }
    return ks_clock_ticks() - es.start_ticks;
}
fn host_init(es: Es&) { tags_init(es); }
fn host_now_ms(es: Es&) -> f64 { return floor((time_ns() as f64) / 1000000.0); }
fn host_now_ms_fast() -> f64 { return (time_ns() / 1000000) as f64; }

const PK_HTML_DEFAULT: i64 = -1;
const PK_SVG: i64 = -2;
const PK_OTHER: i64 = -3;
const PK_SHADOW: i64 = -4;
// -(10 + kind) for non-elements

// Where a realm's prototypes start in Es.protos.
fn proto_base(es: const Es&, n: i64) -> i64 { return node_realm(es, n) << 40; }
// Make the document of realm r the one that es.doc, layout and the rest are about.
fn show_realm(es: Es&, r: i64) {
    let o = es.shown;
    if r == o { return; }
    es.shown = r;
    es.use_ver += 1;
    if es.web_fonts.len > 0 { es.face_of.clear(); font_cache_gen += 1; }
    es.realms[o].doc = es.doc; es.realms[o].focus = es.focus; es.realms[o].hover = es.hover; es.realms[o].focus_part = es.focus_part; es.realms[o].adopted = es.adopted;
    es.realms[o].quirks = es.doc_quirks; es.realms[o].doc_lang = es.doc_lang; es.realms[o].limited = es.doc_limited; es.realms[o].vw = es.vw; es.realms[o].vh = es.vh; es.realms[o].dpr = es.dpr;
    es.realms[o].mobile = es.mobile; es.realms[o].print = es.print; es.realms[o].dark = es.dark; es.realms[o].reduced = es.reduced;
    es.realms[o].media_type = es.media_type; es.realms[o].contrast = es.contrast; es.realms[o].forced_colors = es.forced_colors; es.realms[o].reduced_transparency = es.reduced_transparency; es.realms[o].inverted_colors = es.inverted_colors;
    es.realms[o].sx = es.doc_sx; es.realms[o].sy = es.doc_sy;
    view_leave(es, o);
    // its parser's stacks make room
    es.realms[o].h = es.h;
    es.realms[o].h_at = es.parsers.len;
    es.realms[o].h_stack = es.hp_stack.len; es.realms[o].h_fmt = es.hp_fmt.len; es.realms[o].h_options = es.hp_options.len; es.realms[o].h_tmodes = es.hp_tmodes.len; es.realms[o].h_into = es.hp_into.len;
    if es.hp_stack.len > 0 { es.parsers.append(es.hp_stack[..]); }
    if es.hp_fmt.len > 0 { es.parsers.append(es.hp_fmt[..]); }
    if es.hp_options.len > 0 { es.parsers.append(es.hp_options[..]); }
    if es.hp_tmodes.len > 0 { es.parsers.append(es.hp_tmodes[..]); }
    for x in es.hp_into { es.parsers.push(x.node); es.parsers.push(x.parent); es.parsers.push(x.start); es.parsers.push(x.end); es.parsers.push(x.kind); es.parsers.push(x.ns); }
    es.hp_into.clear();
    es.hp_stack.clear(); es.hp_fmt.clear(); es.hp_options.clear(); es.hp_tmodes.clear();
    let n = es.realms[r];
    es.doc = n.doc; es.focus = n.focus; es.hover = n.hover; es.hover_also = -1; es.focus_part = n.focus_part; es.hover_part = -1; es.press_part = -1; es.adopted = n.adopted;
    es.doc_quirks = n.quirks; es.doc_lang = n.doc_lang; es.doc_limited = n.limited; es.vw = n.vw; es.vh = n.vh; es.dpr = n.dpr;
    es.mobile = n.mobile; es.print = n.print; es.dark = n.dark; es.reduced = n.reduced;
    es.media_type = n.media_type; es.contrast = n.contrast; es.forced_colors = n.forced_colors; es.reduced_transparency = n.reduced_transparency; es.inverted_colors = n.inverted_colors;
    es.doc_sx = n.sx; es.doc_sy = n.sy;
    es.h = n.h;
    var at = n.h_at;
    if n.h_stack > 0 { es.hp_stack.append(es.parsers[at..at + n.h_stack]); }
    at += n.h_stack;
    if n.h_fmt > 0 { es.hp_fmt.append(es.parsers[at..at + n.h_fmt]); }
    at += n.h_fmt;
    if n.h_options > 0 { es.hp_options.append(es.parsers[at..at + n.h_options]); }
    at += n.h_options;
    if n.h_tmodes > 0 { es.hp_tmodes.append(es.parsers[at..at + n.h_tmodes]); }
    at += n.h_tmodes;
    for i in n.h_into {
        let k = at + i * 6;
        es.hp_into.push(Into { node: es.parsers[k], parent: es.parsers[k + 1], start: es.parsers[k + 2], end: es.parsers[k + 3], kind: es.parsers[k + 4], ns: es.parsers[k + 5] });
    }
    if at + n.h_into * 6 == es.parsers.len { es.parsers.resize(n.h_at, 0); }
    es.style_ver = -1;
    es.raster_ver = -1;
    es.sd_full = true;     // the styles there are of the other document
    es.motion_base.clear();
    es.layout_ver = -1;
    es.dl_ver = -1;
    view_return(es, r);
}
// A parent can resize its iframe and synchronously read the child's
// layout in the same task, before the next host frameSize message. Only
// lay out embedding documents that changed since the preceding read.
fn frame_dark(es: Es&, n: i64) -> bool { return picture_night(es, es.nodes[n].style); }
recursive fn sync_frame_layout(es: Es&, r: i64) {
    if r <= 0 || es.realms[r].gone || es.realms[r].retired || es.realms[r].layout_off { return; }
    let n = es.realms[r].frame_owner;
    let parent = es.realms[r].parent;
    if n < 0 || n >= es.nodes.len || parent < 0 || parent == r || es.realms[parent].retired || es.realms[parent].gone { return; }
    if parent > 0 { sync_frame_layout(es, parent); }
    let version = max(es.render_all, es.realms[parent].render_ver);
    if version == es.realms[r].frame_ver { return; }
    if node_realm(es, n) != parent { es.realms[r].frame_ver = version; return; }
    show_realm(es, parent);
    layout_update(es);
    // Read the sizes of all its frames now. Each would lay the document out
    // again after the engine has shown another one.
    for q in 1..es.realms.len {
        let f = es.realms[q].frame_owner;
        if es.realms[q].parent != parent || es.realms[q].gone || es.realms[q].retired || es.realms[q].layout_off ||
            f < 0 || f >= es.nodes.len || es.realms[q].frame_ver == version || node_realm(es, f) != parent { continue; }
        es.realms[q].frame_ver = version;
        let w, h, z, hidden = frame_metrics(es, f);
        let dpr = es.dpr * z / es.realms[parent].frame_zoom;
        let was = es.realms[q];
        let dark = frame_dark(es, f);
        es.realms[q].dark = dark;
        es.realms[q].dark_owner = s_night(es, es.nodes[f].style);
        if dark == was.dark && hidden == was.frame_hidden && (hidden || w == was.vw && h == was.vh && z == was.frame_zoom && dpr == was.dpr) { continue; }
        es.realms[q].frame_hidden = hidden;
        if !hidden {
            es.realms[q].vw = w;
            es.realms[q].vh = h;
            es.realms[q].frame_zoom = z;
            es.realms[q].dpr = dpr;
        }
        es.realms[q].render_ver = es.dom_ver;
        if es.dom_ver > es.render_tree { es.render_tree = es.dom_ver; }
    }
}
// The script compiled next is a URL's, from a line of it.
fn source_is(es: Es&, url: Val, line: Val) {
    if url.k == VK_STR { es.src_url = url.r; }
    if line.k == VK_NUM { es.src_line = line.n as! i64; }
}
// The rest of what a page says of the last font: [least and greatest width,
// least and greatest angle, what is left to the file, ascent, descent, line
// gap, scale], and the texts of its axis settings and features.
// Up to six hexadecimal digits from `at` on: their value, how many there are.
fn range_digits(es: const Es&, at: i64, end: i64) -> i64, i64 {
    var v: i64 = 0; var n: i64 = 0;
    while n < 6 && at + n < end {
        let h = hex_digit_of(es.units[at + n]);
        if h < 0 { break; }
        v = v * 16 + h;
        n += 1;
    }
    return v, n;
}
// The value of unicode-range: as it is told back, or as pairs of numbers with
// spaces between them, "" for all characters. null if it isn't one.
fn unicode_range(es: Es&, text: i64, numbers: bool) -> Val {
    let s = es.strs[text];
    let end = s.start + s.len;
    let u0 = es.units.len;
    var p = s.start;
    while true {
        while p < end && is_space_unit(es.units[p] as i64) { p += 1; }
        if p + 1 >= end || (es.units[p] | 32) != 'u' || es.units[p + 1] != '+' { break; }
        let lo, digits = range_digits(es, p + 2, end);
        p += 2 + digits;
        var a = lo; var b = lo;
        var some = digits;
        while some < 6 && p < end && es.units[p] == '?' { a = a * 16; b = b * 16 + 15; some += 1; p += 1; }
        if some == 0 { break; }
        if some == digits && p < end && es.units[p] == '-' {
            let hi, more = range_digits(es, p + 1, end);
            if more == 0 { break; }
            b = hi;
            p += 1 + more;
        }
        while p < end && is_space_unit(es.units[p] as i64) { p += 1; }
        if a > b || b > 0x10FFFF || (p < end && es.units[p] != ',') { break; }
        if numbers {
            if es.units.len > u0 { es.units.push(' '); }
            else if a == 0 && b == 0x10FFFF && p == end { return v_str(js_tail(es, u0)); }
            num_to_units(es.units, a as f64, es.buf); es.units.push(' '); num_to_units(es.units, b as f64, es.buf);
        } else {
            if es.units.len > u0 { units_ascii(es, ", "); }
            units_ascii(es, "U+"); hex_to_units(es.units, a);
            if a != b { es.units.push('-'); hex_to_units(es.units, b); }
        }
        if p == end { return v_str(js_tail(es, u0)); }
        p += 1;
    }
    es.units.resize(u0);
    return v_null();
}
fn hex_to_units(out: u16[>..]&, v: i64) {
    var shift: i64 = 20;
    while shift > 0 && (v >> shift) == 0 { shift -= 4; }
    while shift >= 0 {
        let d = (v >> shift) & 15;
        out.push((if d < 10 { '0' + d } else { 'A' + d - 10 }) as! u16);
        shift -= 4;
    }
}
fn web_font_limits(es: Es&, limits: Val, axes: Val, feats: Val) {
    let i = es.web_fonts.len - 1;
    es.cv_num.clear();
    let at, n = cv_read(es, limits);
    if n < 10 { return; }
    es.web_fonts[i].wide_lo = es.cv_num[at]; es.web_fonts[i].wide_hi = es.cv_num[at + 1];
    es.web_fonts[i].lean_lo = es.cv_num[at + 2]; es.web_fonts[i].lean_hi = es.cv_num[at + 3];
    es.web_fonts[i].auto = es.cv_num[at + 4] as! i64;
    es.web_fonts[i].asc = es.cv_num[at + 5]; es.web_fonts[i].desc = es.cv_num[at + 6]; es.web_fonts[i].gap = es.cv_num[at + 7];
    es.web_fonts[i].scale = es.cv_num[at + 8];
    es.web_fonts[i].optional = es.cv_num[at + 9] != 0.0;
    if axes.k == VK_STR && es.strs[axes.r].len > 0 { es.web_fonts[i].axes = intern(es, axes.r); }
    if feats.k == VK_STR && es.strs[feats.r].len > 0 { es.web_fonts[i].feats = intern(es, feats.r); }
}
fn fonts_changed(es: Es&) {
    drawings_drop(es);
    view_forget(es);
    es.raster_ver = -1; es.face_of.clear(); font_cache_gen += 1; es.layout_ver = -1; es.dl_ver = -1; es.layout_struct_dirty = true;
    if es.font_unit_used || es.has_math { es.style_ver = -1; for i in es.realms.len { es.realms[i].styled_ver = -1; } }
}
fn realm_has_pending_font(es: const Es&, r: i64) -> bool {
    for i in es.web_fonts.len {
        let w = es.web_fonts[i];
        if w.live && w.face < 0 && !w.wanted && w.realm == r { return true; }
    }
    return false;
}
fn face_has_pending_font(es: const Es&, face: i64, r: i64) -> bool {
    if face < BUILTIN_FACES || face >= es.faces.len { return false; }
    let f = es.faces[face];
    if f.chain < 0 { return false; }
    for k in f.chain_n {
        let x = es.links[f.chain + k];
        if x.face < 0 {
            let w = es.web_fonts[-2 - x.face];
            if w.live && w.face < 0 && !w.wanted && w.realm == r { return true; }
        }
    }
    return false;
}
// Mark unloaded web fonts referenced by rendered text without running a full
// fallback-font layout pass. Falls back to layout_update only if shadow roots,
// form controls, or pseudo-elements might still reference an unrequested font.
fn font_scan_wanted(es: Es&, r: i64, allow_layout: bool) {
    if !realm_has_pending_font(es, r) { return; }
    if es.layout_ver == es.dom_ver { return; }
    if r != es.shown { layout_update(es); return; }
    style_now(es);
    if es.realms[es.shown].frame_hidden || es.realms[es.shown].layout_off || es.doc < 0 { return; }
    let root = doc_element(es);
    if root < 0 { return; }
    var need_fallback = false;
    var cur_parent: i64 = -1;
    var cur_face: i64 = -1;
    var cur_pending = false;
    var cur_keeps = false;
    var n: i64 = root;
    while n >= 0 {
        let q = es.nodes[n];
        if q.kind == NK_ELEMENT {
            if nd_shadow(es, n) >= 0 { need_fallback = true; }
            let st = q.style as i64;
            if st < 0 || s_kw(es, st, X_DISPLAY) == W_NONE {
                n = node_skip(es, n, root);
                continue;
            }
            if q.ns == 1 && q.name == A_SVG {
                svg_text_fonts(es, n);
                if !realm_has_pending_font(es, r) { return; }
                n = node_skip(es, n, root);
                continue;
            }
            if q.ns == 2 { math_want(es, style_face(es, st)); }
            // A line has the height of its block's font without any text in it.
            let show = s_kw(es, st, X_DISPLAY);
            if (show == W_INLINE_BLOCK || show == W_INLINE_FLEX || show == W_INLINE_GRID || show == W_INLINE_TABLE || show == W_INLINE && q.ns == 0 && q.name == A_IMG) &&
                q.parent >= 0 && es.nodes[q.parent].style >= 0 {
                let line = style_face(es, es.nodes[q.parent].style);
                if face_has_pending_font(es, line, r) { let _shown = face_for(es, line, 32); }
            }
            // So has an empty inline box that shows its own edges.
            if show == W_INLINE && q.ns == 0 && q.first < 0 && face_has_pending_font(es, style_face(es, st), r) &&
                (s_kw(es, st, X_BORDER_TOP_STYLE) != W_NONE || s_kw(es, st, X_BORDER_LEFT_STYLE) != W_NONE || s_kw(es, st, X_BORDER_RIGHT_STYLE) != W_NONE) {
                let _shown = face_for(es, style_face(es, st), 32);
            }
            if !need_fallback {
                if q.ns == 0 && (q.name == A_INPUT_TAG || q.name == A_TEXTAREA || q.name == A_SELECT || q.name == A_OPTGROUP || q.name == A_OPTION) {
                    if face_has_pending_font(es, style_face(es, st), r) { need_fallback = true; }
                } else if overflow_mark(es, st) >= 0 && face_has_pending_font(es, style_face(es, st), r) {
                    need_fallback = true; // what stands where a line is cut off
                } else if es.styles[st].extra >= 0 {
                    let pb = st_before(es, st);
                    let pa = st_after(es, st);
                    let pm = st_marker(es, st);
                    let pf = st_first_line(es, st);
                    if (pb >= 0 && face_has_pending_font(es, style_face(es, pb), r)) ||
                       (pa >= 0 && face_has_pending_font(es, style_face(es, pa), r)) ||
                       (pm >= 0 && face_has_pending_font(es, style_face(es, pm), r)) ||
                       (pf >= 0 && face_has_pending_font(es, style_face(es, pf), r)) {
                        need_fallback = true;
                    }
                }
            }
            n = node_next(es, n, root);
            continue;
        }
        if is_text(q.kind) && q.data >= 0 {
            let p = q.parent as i64;
            if p != cur_parent {
                cur_parent = p;
                let pst = if p >= 0 { es.nodes[p].style as i64 } else { -1 };
                cur_face = if pst >= 0 { style_face(es, pst) } else { -1 };
                cur_pending = if cur_face >= 0 { face_has_pending_font(es, cur_face, r) } else { false };
                let ws = if cur_pending { s_kw(es, pst, X_WHITE_SPACE) } else { W_NORMAL };
                cur_keeps = ws == W_PRE || ws == W_PRE_WRAP || ws == W_BREAK_SPACES || ws == W_SPACES_NOWRAP;
            }
            if cur_pending {
                let s = es.strs[q.data];
                var i: i64 = 0;
                while i < s.len {
                    let cp, step = utf16_scalar(es.units[s.start..s.start + s.len], i);
                    i += step;
                    // Spaces that aren't collapsed are as wide as the font has them.
                    if cp <= 32 && (cp != 32 && cp != 9 || !cur_keeps) { continue; }
                    let _shown = face_for(es, cur_face, max(cp, 32));
                    if !face_has_pending_font(es, cur_face, r) {
                        cur_pending = false;
                        if !realm_has_pending_font(es, r) { return; }
                        break;
                    }
                }
            }
        }
        n = node_next(es, n, root);
    }
    if allow_layout && need_fallback && realm_has_pending_font(es, r) { layout_update(es); }
}
fn font_from(es: Es&, t: i64) -> i64 {
    let s = es.strs[t];
    es.isrc.clear();
    for i in s.len { es.isrc.push((es.units[s.start + i] & 255) as! u8); }
    let face = font_add(es);
    es.isrc.clear();
    return face;
}
// Is this an element that offsetParent passes by, whatever is asked for? Only
// a no here has to be looked at closer.
fn never_offset_parent(es: const Es&, n: i64, zoom: f64) -> bool {
    let e = es.nodes[n];
    let st = e.style as i64;
    if e.kind != NK_ELEMENT || e.ns != 0 || st < 0 || es.cvd_on { return false; }
    if e.name == A_BODY || e.name == A_TABLE || e.name == A_TD || e.name == A_TH { return false; }
    // Perspective and transform-style are in the styles that are deep.
    return !es.styles[st].deep && st_zoom(es, st) == zoom && s_kw(es, st, X_POSITION) == W_STATIC &&
        s_kw(es, st, X_TRANSFORM) == W_NONE && s_kw(es, st, X_FILTER) == W_NONE && s_kw(es, st, X_BACKDROP_FILTER) == W_NONE &&
        s_kw(es, st, X_CONTAIN) == W_NONE && s_kw(es, st, X_WILL_CHANGE) == W_AUTO;
}
// Is this node, or one above it, watched by a mutation observer?
fn node_watched(es: const Es&, n: i64) -> bool {
    if es.watched_nodes.count == 0 { return false; }
    var c = n;
    while c >= 0 {
        if es.watched_nodes.contains(c) { return true; }
        c = es.nodes[c].parent;
    }
    return false;
}
// A node and those above it, up to the first one that is disabled if `press`
// says so. Null if there is a shadow tree on the way.
fn event_path(es: Es&, n: i64, press: bool) -> Val {
    if n < 0 { return v_null(); }
    var c = n;
    loop {
        if nd_host(es, c) >= 0 { return v_null(); }
        c = es.nodes[c].parent;
        if c < 0 { break; }
        if nd_shadow(es, c) >= 0 { return v_null(); }
    }
    let path = array_new(es);
    c = n;
    while c >= 0 {
        if press && es.nodes[c].name != A_FIELDSET && node_disabled(es, c) { break; }
        el_push(es, path, v_node(es, c));
        c = es.nodes[c].parent;
    }
    return v_obj(path);
}
// The next place in the path of an event, from `from` on in steps of `step`,
// where something can listen: what is no node, or has either of two properties
// that hold listeners or an attribute for a handler. -1 if there is none.
fn next_hearer(es: Es&, path: i64, from: i64, step: i64, listeners: i64, handlers: i64) -> i64 {
    var i = from + step;
    while i >= 0 && i < es.objs[path].el_len {
        let v = el_get(es, path, i);
        let n = node_of(es, v);
        if n < 0 || node_has_on_attr(es, n) || own_prop(es, v.r, listeners) >= 0 || own_prop(es, v.r, handlers) >= 0 { return i; }
        i += step;
    }
    return -1;
}
// Whether what a native answers depends on the document shown.
fn about_document(id: i64) -> bool {
    return ((id >= 1684 && id <= 1688) || (id >= 1690 && id <= 1695) || id == 1674 || id == 1677 || id == 1678 || id >= 1656 && id <= 1668 || (id >= 1716 && id <= 1719 || id >= 1721 && id <= 1723) || id == 1725) || (id >= 1450 && id <= 1461) || (id >= 1475 && id <= 1479) || (id >= 1423 && id <= 1425) || id == 1435 || id == 1436 || (id >= 1444 && id <= 1448) || id == 1485 || id == 1495 || id == 1525 || id == 1526 || id == 1527 || id == 1529 || id == 1515 || id == 1565 || id == 1567 || id == 1572 || id == 1575 || id == 1609 || id == 1618 || id == 1619 || id == 1620 || id == 1622 || id == 1656 || id == 1702 ||
        id == 1740 || id == 1810 || id == 1850;
}
var any_node_listeners_ever: bool = false;
var html_proto_gen: i64 = 0;
var html_proto_count: i64 = -1;
var html_proto_arr: i32[512] = [0; 512];
var html_proto_child_realm: i64 = -1;
var html_proto_child_global: i64 = -1;
var html_proto_child_gc: i64 = -1;
var html_proto_child_gen: i64 = 0;
var html_proto_child_count: i64 = -1;
var html_proto_child_arr: i32[512] = [0; 512];

fn valid_custom_name(es: const Es&, nm: i64) -> bool {
    if nm < 0 { return false; }
    let u = str_units(es, nm);
    if u.len < 2 || u[0] < 'a' || u[0] > 'z' { return false; }
    var dash = false;
    for i in 1..u.len {
        let c = u[i] as i64;
        if c == '-' { dash = true; }
        else if c >= 'A' && c <= 'Z' { return false; }
    }
    if !dash { return false; }
    if str_eq_ascii(es, nm, "annotation-xml") || str_eq_ascii(es, nm, "color-profile") ||
       str_eq_ascii(es, nm, "font-face") || str_eq_ascii(es, nm, "font-face-src") ||
       str_eq_ascii(es, nm, "font-face-uri") || str_eq_ascii(es, nm, "font-face-format") ||
       str_eq_ascii(es, nm, "font-face-name") || str_eq_ascii(es, nm, "missing-glyph") { return false; }
    return true;
}
fn node_interface(es: Es&, n: i64, nr: i64) -> i64 {
    let kind = es.nodes[n].kind;
    let ns = es.nodes[n].ns;
    let nm: i64 = es.nodes[n].name;
    var proto = P_OBJECT;
    if kind == NK_ELEMENT && ns == 0 {
        if nr == 0 && nm >= 0 && nm < 512 {
            if html_proto_gen != proto_cache_gen || html_proto_count != es.protos.count {
                for i in 512 { html_proto_arr[i] = 0; }
                html_proto_gen = proto_cache_gen;
                html_proto_count = es.protos.count;
            }
            let cached = html_proto_arr[nm] as i64;
            if cached > 0 {
                proto = cached - 1;
            } else {
                let hit = es.protos.get(nm);
                if hit { proto = hit; }
                else {
                    let fk = if valid_custom_name(es, nm) { PK_HTML_DEFAULT } else { -6 };
                    let fhit = es.protos.get(fk);
                    if fhit { proto = fhit; }
                }
                html_proto_arr[nm] = (proto + 1) as! i32;
            }
        } else if nr > 0 && nr < es.realms.len && nm >= 0 && nm < 512 {
            let rg = es.realms[nr].global;
            if html_proto_child_realm != nr || html_proto_child_global != rg || html_proto_child_gc != es.collections ||
               html_proto_child_gen != proto_cache_gen || html_proto_child_count != es.protos.count {
                for i in 512 { html_proto_child_arr[i] = 0; }
                html_proto_child_realm = nr;
                html_proto_child_global = rg;
                html_proto_child_gc = es.collections;
                html_proto_child_gen = proto_cache_gen;
                html_proto_child_count = es.protos.count;
            }
            let cached = html_proto_child_arr[nm] as i64;
            if cached > 0 {
                proto = cached - 1;
            } else {
                let hit = realm_proto(es, nr, nm);
                if hit >= 0 { proto = hit; }
                else {
                    let fk = if valid_custom_name(es, nm) { PK_HTML_DEFAULT } else { -6 };
                    let fhit = realm_proto(es, nr, fk);
                    if fhit >= 0 { proto = fhit; }
                }
                html_proto_child_gen = proto_cache_gen;
                html_proto_child_count = es.protos.count;
                html_proto_child_arr[nm] = (proto + 1) as! i32;
            }
        } else {
            let hit = realm_proto(es, nr, nm);
            if hit >= 0 { proto = hit; }
            else {
                let fk = if valid_custom_name(es, nm) { PK_HTML_DEFAULT } else { -6 };
                let fhit = realm_proto(es, nr, fk);
                if fhit >= 0 { proto = fhit; }
            }
        }
    } else {
        var key: i64 = -(10 + (kind as i64));
        if kind == NK_ELEMENT {
            key = PK_OTHER;
            if ns == 1 {
                es.buf.clear();
                es.buf.append("svg ");
                str_utf8(es, nm, es.buf);
                key = atom(es, es.buf[..]);
                if realm_proto(es, nr, key) < 0 { key = PK_SVG; }
            }
            if ns == 2 { key = -5; }
        }
        if kind == NK_FRAGMENT && nd_host(es, n) >= 0 { key = PK_SHADOW; }
        let hit = realm_proto(es, nr, key);
        if hit >= 0 { proto = hit; }
    }
    return proto;
}

fn node_wrap(es: Es&, n: i64) -> i64 {
    if es.nodes[n].wrap >= 0 { return es.nodes[n].wrap; }
    return new_node_wrapper(es, n, wrapper_realm(es, n));
}
fn new_node_wrapper(es: Es&, n: i64, realm: i64) -> i64 {
    let kind = es.nodes[n].kind;
    let ns = es.nodes[n].ns;
    let nm: i64 = es.nodes[n].name;
    let proto = node_interface(es, n, realm);
    let o = obj_new(es, proto, OC_NODE);
    es.objs[o].a = n;
    if kind == NK_DOCUMENT { es.objs[o].b = NODE_DOC; }
    else if kind == NK_ELEMENT && ns == 0 {
        if nm == A_FORM { es.objs[o].b = NODE_FORM; }
        else if nm == A_SELECT { es.objs[o].b = NODE_SELECT; }
    }
    es.nodes[n].wrap = o as i32;
    return o;
}
fn v_node(es: Es&, n: i64) -> Val {
    if n < 0 { return v_null(); }
    return v_obj(node_wrap(es, n));
}
fn node_of(es: const Es&, v: Val) -> i64 {
    if v.k == VK_OBJ && es.objs[v.r].cls == OC_NODE { return es.objs[v.r].a; }
    return -1;
}
// Why the parser stopped, for the page's code: null for the end of the source,
// a script, true for a new element, the name and attributes of a custom
// element to make, and lists that start with what they are about.
fn feed_answer(es: Es&, s: i64, records: Val, slots: Val) -> Val {
    es.hp_custom = false;
    es.hp_prebuilt = -1;
    finish_parse_changes(es, records, slots);
    if s == HP_INSERTED { return v_bool(true); }
    if s >= -1 { return v_node(es, s); }
    let l = array_new(es);
    if s == HP_CONSTRUCT || s == HP_JUDGE {
        if s == HP_JUDGE { el_push(es, l, v_int(es.hp_tag_ns)); }
        el_push(es, l, v_str(es.hp_tag));
        for i in es.hp_an.len {
            el_push(es, l, v_str(es.hp_an[i]));
            el_push(es, l, v_str(es.hp_av[i]));
        }
        return v_obj(l);
    }
    if s == HP_SHADOW { el_push(es, l, v_bool(true)); }
    else if s == HP_SHADOW_END { el_push(es, l, v_null()); }
    else {
        el_push(es, l, v_bool(false));
        var n = es.hp_event[0];
        while n >= 0 && n != es.hp_event[1] { el_push(es, l, v_node(es, n)); n = es.nodes[n].next; }
        return v_obj(l);
    }
    el_push(es, l, v_node(es, es.hp_event[0]));
    if s == HP_SHADOW { el_push(es, l, v_node(es, es.hp_event[1])); }
    return v_obj(l);
}
// Only the synchronous HTML parser writes this buffer. Deliver the
// changes in tree-edit order before the parser runs another script.
// The JS layer routes each record through the normal observer queue.
fn finish_parse_changes(es: Es&, list: Val, slots: Val) {
    if !es.hp_observe && !es.hp_slots { return; }
    es.hp_observe = false;
    es.hp_slots = false;
    if list.k == VK_OBJ { el_reserve(es, list.r, es.hp_changes.len * 5); }
    var last: i64 = -1;
    for i in es.hp_changes.len {
        let c = es.hp_changes[i];
        if slots.k == VK_OBJ {
            let root = nd_shadow(es, c.parent);
            if root >= 0 && root != last {
                el_push(es, slots.r, v_node(es, root));
                last = root;
            }
        }
        if list.k != VK_OBJ { continue; }
        el_push(es, list.r, v_node(es, c.parent));
        el_push(es, list.r, v_node(es, c.node));
        if c.node < 0 { el_push(es, list.r, v_str_or_null(c.prev)); } else { el_push(es, list.r, v_node(es, c.prev)); }
        el_push(es, list.r, v_node(es, c.next));
        el_push(es, list.r, v_bool(c.added));
    }
    es.hp_changes.clear();
}
fn node_list(es: Es&, mark: i64) -> Val {
    let a = array_new(es);
    for i in mark..es.sel_out.len { el_push(es, a, v_node(es, es.sel_out[i])); }
    es.sel_out.resize(mark);
    return v_obj(a);
}
fn v_str_or_null(id: i64) -> Val { if id < 0 { return v_null(); } return v_str(id); }

fn web_fn(es: Es&, o: i64, name: const u8[:], id: i64) { def_fn(es, o, name, id, 0); }

fn native_bytes_install(es: Es&, o: i64) {
    let methods = obj_new(es, -1, OC_PLAIN);
    sequence_methods(es, methods, true);
    def_value(es, o, "viewMethods", v_obj(methods));
    // Species construction happens on opposite sides of these loops.
    def_fn(es, o, "viewMap", 327 + TYPED_METHOD_OFFSET, 4);
    def_fn(es, o, "viewFilter", 326 + TYPED_METHOD_OFFSET, 2);
    web_fn(es, o, "buffer", 1464);
    web_fn(es, o, "bufferLength", 1465);
    web_fn(es, o, "typed", 1466);
    web_fn(es, o, "typedNumbers", 1614);
    web_fn(es, o, "typedCopyFrom", 1621);
    web_fn(es, o, "typedInfo", 1467);
    web_fn(es, o, "bytesCopy", 1468);
    web_fn(es, o, "audioMix", 2401);
    web_fn(es, o, "audioScale", 2402);
    web_fn(es, o, "audioWave", 2403);
    web_fn(es, o, "audioHarmonics", 2404);
    web_fn(es, o, "audioFilter", 2405);
    web_fn(es, o, "audioPlay", 2406);
    web_fn(es, o, "audioTurn", 2407);
    web_fn(es, o, "audioTimes", 2408);
    web_fn(es, o, "filmBlocks", 2409);
    web_fn(es, o, "filmTimes", 2410);
    web_fn(es, o, "dataView", 1469);
    web_fn(es, o, "dataViewInfo", 1470);
    web_fn(es, o, "dataViewMethods", 1745);
    web_fn(es, o, "latin1", 1471);
    web_fn(es, o, "unlatin1", 1472);
    web_fn(es, o, "bytesToText", 1820);
    web_fn(es, o, "bytesFromText", 1821);
    web_fn(es, o, "digest", 2200);
    web_fn(es, o, "bufferInfo", 1500);
    web_fn(es, o, "bufferMark", 1501);
    web_fn(es, o, "bufferResize", 1502);
    web_fn(es, o, "detach", 1503);
    web_fn(es, o, "move", 1504);
    web_fn(es, o, "classOf", 1505);
    web_fn(es, o, "copyPlain", 1790); web_fn(es, o, "packPlain", 1791); web_fn(es, o, "unpackPlain", 1792);
    web_fn(es, o, "checkpoint", 1506);
    web_fn(es, o, "realm", 1507);
    web_fn(es, o, "incumbent", 1508);
    web_fn(es, o, "symbol", 1509);
    web_fn(es, o, "collatorSort", 1615);
    web_fn(es, o, "cssNumber", 1616);
    web_fn(es, o, "numberMap", 1617);
    web_fn(es, o, "dateZone", 1793);
    web_fn(es, o, "wipe", 1510);
    web_fn(es, o, "realmGone", 1511);
    web_fn(es, o, "addFont", 1520);
    web_fn(es, o, "dropFont", 1521);
    web_fn(es, o, "useFont", 1522);
    def_value(es, o, "brotliStreams", v_bool(ks_has_br_stream() != 0));
    def_value(es, o, "nativeWoff2", v_bool(ks_has_brotli() != 0));
    web_fn(es, o, "fontGot", 1574);
    web_fn(es, o, "fontWants", 1575);
    web_fn(es, o, "unicodeRange", 2400);
    web_fn(es, o, "zoom", 1576);
    web_fn(es, o, "offsetSkip", 1740);
    web_fn(es, o, "holdDrawing", 1810);
    web_fn(es, o, "bitmap", 1530);
    web_fn(es, o, "draw", 1531);
    web_fn(es, o, "strokePath", 1532);
    web_fn(es, o, "inPath", 1533);
    web_fn(es, o, "textPath", 1534);
    web_fn(es, o, "getPixels", 1535);
    web_fn(es, o, "putPixels", 1536);
    web_fn(es, o, "encodeImage", 1537);
    web_fn(es, o, "copyBitmap", 1538);
    web_fn(es, o, "filterBitmap", 1714); web_fn(es, o, "drawingBitmap", 1715);
    web_fn(es, o, "drawnList", 1716); web_fn(es, o, "drawnBox", 1717); web_fn(es, o, "drawnPaint", 1718); web_fn(es, o, "drawnPlace", 1719);
    web_fn(es, o, "drawsContent", 1720); web_fn(es, o, "pagePaint", 1721); web_fn(es, o, "pageLive", 1722); web_fn(es, o, "freshHighlights", 1723); web_fn(es, o, "useHit", 1724); web_fn(es, o, "usesTold", 1725); web_fn(es, o, "pageGet", 1726); web_fn(es, o, "pageCall", 1727); web_fn(es, o, "noRegistry", 1728); web_fn(es, o, "isName", 1729);
    web_fn(es, o, "triangles", 1589);
    web_fn(es, o, "graphics", 1610);
    web_fn(es, o, "colorName", 1523);
    web_fn(es, o, "systemColor", 1539);
    web_fn(es, o, "svgInfo", 1512);
    web_fn(es, o, "randomBytes", 1524);
    web_fn(es, o, "cascaded", 1525);
    web_fn(es, o, "computed", 1526);
    web_fn(es, o, "unitPx", 1517);
    web_fn(es, o, "registered", 1519);
    web_fn(es, o, "knowProps", 1518);
    web_fn(es, o, "customs", 1527);
    web_fn(es, o, "wasmModule", 1540);
    web_fn(es, o, "wasmNames", 1541);
    web_fn(es, o, "wasmBytes", 1542);
    web_fn(es, o, "wasmInstance", 1543);
    web_fn(es, o, "wasmLink", 1544);
    web_fn(es, o, "wasmStart", 1545);
    web_fn(es, o, "wasmThing", 1546);
    web_fn(es, o, "wasmFunc", 1547);
    web_fn(es, o, "wasmFuncOf", 1548);
    web_fn(es, o, "wasmFuncObject", 1549);
    web_fn(es, o, "wasmCall", 1550);
    web_fn(es, o, "wasmGlobal", 1551);
    web_fn(es, o, "wasmGlobalGet", 1552);
    web_fn(es, o, "wasmGlobalSet", 1553);
    web_fn(es, o, "wasmTable", 1554);
    web_fn(es, o, "wasmTableDo", 1555);
    web_fn(es, o, "wasmInfo", 1556);
    web_fn(es, o, "wasmMemory", 1557);
    web_fn(es, o, "wasmBuffer", 1558);
    web_fn(es, o, "wasmMemoryGrow", 1559);
    web_fn(es, o, "wasmTag", 1560);
    web_fn(es, o, "wasmException", 1561);
    web_fn(es, o, "wasmExceptionOf", 1562);
    web_fn(es, o, "wasmExceptionGet", 1563);
    web_fn(es, o, "wasmHooks", 1564);
    web_fn(es, o, "place", 1513);
    web_fn(es, o, "embedder", 1514);
}
fn fast_units_to_utf8(out: u8[>..]&, u: const u16[:]) {
    let ulen = u.len;
    if ulen == 0 { return; }
    let base = out.len;
    out.resize(base + ulen, 0);
    var i: i64 = 0;
    {
        let dst = out[base..base + ulen];
        while i + 16 <= ulen {
            let c0 = u[i]; let c1 = u[i + 1]; let c2 = u[i + 2]; let c3 = u[i + 3];
            let c4 = u[i + 4]; let c5 = u[i + 5]; let c6 = u[i + 6]; let c7 = u[i + 7];
            let c8 = u[i + 8]; let c9 = u[i + 9]; let c10 = u[i + 10]; let c11 = u[i + 11];
            let c12 = u[i + 12]; let c13 = u[i + 13]; let c14 = u[i + 14]; let c15 = u[i + 15];
            if ((c0 | c1 | c2 | c3 | c4 | c5 | c6 | c7 | c8 | c9 | c10 | c11 | c12 | c13 | c14 | c15) & 0xFF80) != 0 { break; }
            dst[i] = c0 as! u8; dst[i + 1] = c1 as! u8; dst[i + 2] = c2 as! u8; dst[i + 3] = c3 as! u8;
            dst[i + 4] = c4 as! u8; dst[i + 5] = c5 as! u8; dst[i + 6] = c6 as! u8; dst[i + 7] = c7 as! u8;
            dst[i + 8] = c8 as! u8; dst[i + 9] = c9 as! u8; dst[i + 10] = c10 as! u8; dst[i + 11] = c11 as! u8;
            dst[i + 12] = c12 as! u8; dst[i + 13] = c13 as! u8; dst[i + 14] = c14 as! u8; dst[i + 15] = c15 as! u8;
            i += 16;
        }
        while i < ulen && u[i] < 0x80 {
            dst[i] = u[i] as! u8;
            i += 1;
        }
    }
    if i >= ulen { return; }
    var at = base + i;
    while i < ulen {
        let rem = ulen - i;
        if at + rem + 4 > out.len {
            out.resize(at + rem + max(64, rem >> 3), 0);
        }
        {
            let dst = out[at..at + rem];
            let us = u[i..ulen];
            var k: i64 = 0;
            while k + 16 <= rem {
                let c0 = us[k]; let c1 = us[k + 1]; let c2 = us[k + 2]; let c3 = us[k + 3];
                let c4 = us[k + 4]; let c5 = us[k + 5]; let c6 = us[k + 6]; let c7 = us[k + 7];
                let c8 = us[k + 8]; let c9 = us[k + 9]; let c10 = us[k + 10]; let c11 = us[k + 11];
                let c12 = us[k + 12]; let c13 = us[k + 13]; let c14 = us[k + 14]; let c15 = us[k + 15];
                if ((c0 | c1 | c2 | c3 | c4 | c5 | c6 | c7 | c8 | c9 | c10 | c11 | c12 | c13 | c14 | c15) & 0xFF80) != 0 { break; }
                dst[k] = c0 as! u8; dst[k + 1] = c1 as! u8; dst[k + 2] = c2 as! u8; dst[k + 3] = c3 as! u8;
                dst[k + 4] = c4 as! u8; dst[k + 5] = c5 as! u8; dst[k + 6] = c6 as! u8; dst[k + 7] = c7 as! u8;
                dst[k + 8] = c8 as! u8; dst[k + 9] = c9 as! u8; dst[k + 10] = c10 as! u8; dst[k + 11] = c11 as! u8;
                dst[k + 12] = c12 as! u8; dst[k + 13] = c13 as! u8; dst[k + 14] = c14 as! u8; dst[k + 15] = c15 as! u8;
                k += 16;
            }
            while k < rem && us[k] < 0x80 {
                dst[k] = us[k] as! u8;
                k += 1;
            }
            i += k;
            at += k;
        }
        if i >= ulen { break; }
        let c: i64 = u[i];
        if c < 0x800 {
            out[at] = (0xC0 | (c >> 6)) as! u8;
            out[at + 1] = (0x80 | (c & 0x3F)) as! u8;
            at += 2;
            i += 1;
        } else {
            let cp, width = utf16_scalar(u, i);
            i += width;
            if cp >= 0x10000 {
                out[at] = (0xF0 | (cp >> 18)) as! u8;
                out[at + 1] = (0x80 | ((cp >> 12) & 0x3F)) as! u8;
                out[at + 2] = (0x80 | ((cp >> 6) & 0x3F)) as! u8;
                out[at + 3] = (0x80 | (cp & 0x3F)) as! u8;
                at += 4;
            } else {
                out[at] = (0xE0 | (cp >> 12)) as! u8;
                out[at + 1] = (0x80 | ((cp >> 6) & 0x3F)) as! u8;
                out[at + 2] = (0x80 | (cp & 0x3F)) as! u8;
                at += 3;
            }
        }
    }
    out.resize(at);
}
// Code that is in use already has the number of the first page that ran it.
fn number_script(es: Es&, t: i64, serial: i64) {
    let file = src_index_at(es, es.tmpls[t].src_start);
    if file >= 0 && es.srcs[file].script_id == 0 { es.srcs[file].script_id = -serial; }
}
struct ModSidHit {
    src_hash: u64 = 0,
    url_hash: u64 = 0,
    src_len: i32 = 0,
    line: i32 = 0,
    script_idx: i32 = -1,
    tmpl: i32 = -1,
    files: i32 = -1,
}
var mod_sid_cache: ModSidHit[1024] = [ModSidHit {}; 1024];
var mod_sid_rr: u8[512] = [0; 512];

fn module_value(es: Es&, t: i64, world: i64) -> i64 {
    let out = array_new(es);
    let f = closure_in_world(es, t, -1, world);
    var parts: i64[3] = [0, 0, 0];
    var at: i64 = 0;
    for part in 3 {
        let width: i64 = if part == 2 { 3 } else { 2 };
        let l = array_new(es);
        let n = es.mod_out[at];
        at += 1;
        if n > 0 {
            let total = n * width;
            el_reserve(es, l, total);
            let ls: i64 = es.objs[l].el_start;
            var k: i64 = 0;
            for _i in n {
                for j in width {
                    let x = es.mod_out[at];
                    at += 1;
                    // request numbers, and the rest strings
                    let number = (part == 1 && j == 0) || (part == 2 && j == 1);
                    let v = if number { v_int(x) } else if x < 0 { v_null() } else { v_str(x) };
                    es.els[ls + k] = val_pack(v);
                    k += 1;
                }
            }
            es.objs[l].el_len = total as u32;
        }
        parts[part] = l;
    }
    el_reserve(es, out, 5);
    let os: i64 = es.objs[out].el_start;
    es.els[os] = val_pack(v_obj(f));
    es.els[os + 1] = val_pack(v_obj(parts[0]));
    es.els[os + 2] = val_pack(v_obj(parts[1]));
    es.els[os + 3] = val_pack(v_obj(parts[2]));
    es.els[os + 4] = val_pack(v_bool(es.mod_out[at] == 1));
    es.objs[out].el_len = 5;
    return out;
}
// These native functions read the calling realm. Allocate them once
// before gc_init, alongside the shared language builtins. The prelude
// adds its own JS helpers to a private object for each document.
fn install_web(es: Es&, global: i64) {
    let o = plain_obj(es);
    copy_props(es, es.web_methods, o);
    put_prop(es, global, atom(es, "__ks"), v_obj(o), PF_HIDDEN);
}
fn web_init(es: Es&) {
    let o = plain_obj(es);
    es.web_methods = o;
    web_fn(es, o, "proto", 1400);
    web_fn(es, o, "intrinsicPrototype", 1611);
    web_fn(es, o, "create", 1401);
    web_fn(es, o, "kind", 1402);
    web_fn(es, o, "name", 1403);
    web_fn(es, o, "ns", 1404);
    web_fn(es, o, "parent", 1405);
    web_fn(es, o, "first", 1406);
    web_fn(es, o, "last", 1407);
    web_fn(es, o, "next", 1408);
    web_fn(es, o, "prev", 1409);
    web_fn(es, o, "data", 1410);
    web_fn(es, o, "setData", 1411);
    web_fn(es, o, "insert", 1412);
    web_fn(es, o, "lowerDOM", 1587);
    web_fn(es, o, "tryAppend", 1579);
    web_fn(es, o, "argumentCount", 1584);
    web_fn(es, o, "asciiLower", 1585);
    web_fn(es, o, "validAttrName", 1586);
    web_fn(es, o, "tryElement", 1581);
    web_fn(es, o, "tryAppendMany", 1582);
    web_fn(es, o, "tryInitialText", 1583);
    web_fn(es, o, "remove", 1413);
    web_fn(es, o, "attr", 1414);
    web_fn(es, o, "setAttr", 1415);
    web_fn(es, o, "delAttr", 1416);
    web_fn(es, o, "attrNames", 1417);
    web_fn(es, o, "text", 1418);
    web_fn(es, o, "clone", 1419);
    web_fn(es, o, "contains", 1420);
    web_fn(es, o, "order", 1421);
    web_fn(es, o, "index", 1746);
    web_fn(es, o, "html", 1422);
    web_fn(es, o, "parse", 1423);
    web_fn(es, o, "query", 1424);
    web_fn(es, o, "matches", 1425);
    web_fn(es, o, "content", 1426);
    web_fn(es, o, "shadow", 1427);
    web_fn(es, o, "hostOf", 1428);
    web_fn(es, o, "markWatched", 1743);
    web_fn(es, o, "watched", 1744);
    web_fn(es, o, "sameTransitions", 2140);
    web_fn(es, o, "followed", 1750);
    web_fn(es, o, "eventPath", 1741);
    web_fn(es, o, "nextHearer", 1742);
    web_fn(es, o, "connected", 1429);
    web_fn(es, o, "root", 1430);
    web_fn(es, o, "value", 1431);
    web_fn(es, o, "setValue", 1432);
    web_fn(es, o, "state", 1433);
    web_fn(es, o, "setState", 1434);
    web_fn(es, o, "top", 1572);
    web_fn(es, o, "selectedText", 1573);
    web_fn(es, o, "focus", 1435);
    web_fn(es, o, "gestureAt", 1655);
    web_fn(es, o, "hover", 1436);
    web_fn(es, o, "document", 1437);
    web_fn(es, o, "isNode", 1438);
    web_fn(es, o, "backendId", 1588);
    web_fn(es, o, "inspectedNode", 1590);
    web_fn(es, o, "isConstructor", 1591);
    web_fn(es, o, "callbackHook", 1592);
    web_fn(es, o, "nodeFilterCallback", 1612);
    web_fn(es, o, "listSnapshot", 1593);
    web_fn(es, o, "childVersion", 1631);
    web_fn(es, o, "typedCopyWithin", 1632);
    web_fn(es, o, "exoticDefine", 1633);
    web_fn(es, o, "domInspect", 1634);
    web_fn(es, o, "takeDomMuts", 1635);
    web_fn(es, o, "uaCss", 1636);
    web_fn(es, o, "matchInspect", 1637);
    web_fn(es, o, "forcePseudo", 1638);
    web_fn(es, o, "asyncTrace", 1639);
    web_fn(es, o, "interfaceNames", 1596);
    web_fn(es, o, "publishMembers", 1599);
    web_fn(es, o, "publishHandlers", 1600);
    web_fn(es, o, "hasName", 1603);
    web_fn(es, o, "clockTicks", 1604);
    web_fn(es, o, "queueTask", 1605);
    web_fn(es, o, "kids", 1439);
    web_fn(es, o, "post", 1440);
    web_fn(es, o, "run", 1441);
    web_fn(es, o, "video", 1641);
    web_fn(es, o, "videoCodec", 1642);
    web_fn(es, o, "audioCodec", 1643);
    web_fn(es, o, "decodeImage", 1474);
    web_fn(es, o, "rawImage", 1648);
    web_fn(es, o, "imageFrame", 1644);
    web_fn(es, o, "frameDisplay", 1645);
    web_fn(es, o, "showImage", 1475);
    web_fn(es, o, "module", 1473);
    web_fn(es, o, "defineModuleNS", 1852);
    web_fn(es, o, "disabled", 1442);
    web_fn(es, o, "hooks", 1443);
    web_fn(es, o, "closest", 1444);
    web_fn(es, o, "parseOpen", 1445);
    web_fn(es, o, "feed", 1446);
    web_fn(es, o, "rest", 1447);
    web_fn(es, o, "parseEnd", 1448);
    web_fn(es, o, "seen", 1449);
    web_fn(es, o, "version", 1480);
    web_fn(es, o, "renderVersion", 1577);
    web_fn(es, o, "walkNext", 1578);
    web_fn(es, o, "attrs", 1481);
    web_fn(es, o, "attrNS", 1482);
    web_fn(es, o, "setNS", 1483);
    web_fn(es, o, "doctype", 1484);
    web_fn(es, o, "quirks", 1485);
    web_fn(es, o, "list", 1486);
    web_fn(es, o, "count", 1487);
    web_fn(es, o, "putAttr", 1488);
    web_fn(es, o, "dropAttr", 1489);
    web_fn(es, o, "rect", 1450);
    web_fn(es, o, "framePoints", 1622);
    web_fn(es, o, "offset", 1529);
    web_fn(es, o, "hit", 1451);
    web_fn(es, o, "caretAt", 1567);
    web_fn(es, o, "linesBeyond", 1850);
    web_fn(es, o, "thrownAt", 1569);
    web_fn(es, o, "feedLines", 1570);
    web_fn(es, o, "places", 1709);
    web_fn(es, o, "shown", 1713);
    web_fn(es, o, "madeAt", 1711); web_fn(es, o, "spent", 1712);
    web_fn(es, o, "codec", 1580);
    web_fn(es, o, "codecOpen", 1623);
    web_fn(es, o, "codecStep", 1624);
    web_fn(es, o, "codecClose", 1625);
    web_fn(es, o, "eventListenerHook", 1626);
    web_fn(es, o, "setSlotMode", 1627);
    web_fn(es, o, "setSlotNodes", 1628);
    web_fn(es, o, "immutableProto", 1629);
    web_fn(es, o, "docLang", 1630);
    web_fn(es, o, "dropTimers", 1571);
    web_fn(es, o, "selection", 1568);
    web_fn(es, o, "highlight", 1613);
    web_fn(es, o, "style", 1452);
    web_fn(es, o, "animStyles", 1619);
    web_fn(es,o,"watchMotion",1620);
    web_fn(es, o, "metrics", 1453);
    web_fn(es, o, "scrollTo", 1454);
    web_fn(es, o, "scrollUpdates", 1609);
    web_fn(es, o, "commitFrameLayout", 1646);
    web_fn(es, o, "revealContents", 1647);
    web_fn(es, o, "selectionRange", 1649);
    web_fn(es, o, "skipsContents", 1650);
    web_fn(es, o, "atScrollOrigin", 1651);
    web_fn(es, o, "parserForm", 1652);
    web_fn(es, o, "hasScrollSnap", 1653);
    web_fn(es, o, "hide", 1654);
    web_fn(es, o, "scrollAnchor", 1618);
    web_fn(es, o, "rects", 1455);
    web_fn(es, o, "viewport", 1456);
    web_fn(es, o, "framedSize", 1656);
    web_fn(es, o, "vtTree", 1657);
    web_fn(es, o, "vtNamed", 1658);
    web_fn(es, o, "vtHold", 1659);
    web_fn(es, o, "vtBox", 1660);
    web_fn(es, o, "vtShot", 1661);
    web_fn(es, o, "vtActive", 1662);
    web_fn(es, o, "vtFreeze", 1663);
    web_fn(es, o, "vtRule", 1664);
    web_fn(es, o, "vtTaken", 1665);
    web_fn(es, o, "vtGive", 1666);
    web_fn(es, o, "press", 1667);
    web_fn(es, o, "picker", 1668);
    web_fn(es, o, "contents", 1669);
    web_fn(es, o, "options", 1670);
    web_fn(es, o, "choice", 1671);
    web_fn(es, o, "choose", 1672);
    web_fn(es, o, "selectOf", 1673);
    web_fn(es, o, "locked", 1674);
    web_fn(es, o, "skips", 1675);
    web_fn(es, o, "stir", 1676);
    web_fn(es, o, "cells", 1677);
    web_fn(es, o, "tabStops", 1678);
    web_fn(es, o, "openedDetails", 1679);
    web_fn(es, o, "scriptHost", 1680);
    web_fn(es, o, "streamOpen", 1681);
    web_fn(es, o, "streamFeed", 1682);
    web_fn(es, o, "piAttrs", 1683);
    web_fn(es, o, "scrollParts", 1684);
    web_fn(es, o, "partAt", 1685);
    web_fn(es, o, "partMark", 1686);
    web_fn(es, o, "partInfo", 1687);
    web_fn(es, o, "targetPlaces", 1688);
    web_fn(es, o, "snapTo", 1690);
    web_fn(es, o, "snapNews", 1691);
    web_fn(es, o, "snapHold", 1692);
    web_fn(es, o, "snapAsks", 1693);
    web_fn(es, o, "boxEdges", 1694);
    web_fn(es, o, "mediaLook", 1695);
    web_fn(es, o, "scanAhead", 1696);
    web_fn(es, o, "setStates", 1697);
    web_fn(es, o, "hitList", 1698);
    web_fn(es, o, "runPicture", 1699);
    web_fn(es, o, "scrollStates", 1700);
    web_fn(es, o, "scrolled", 1701);
    web_fn(es, o, "anchorShift", 1702);
    web_fn(es, o, "lastJob", 1703); web_fn(es, o, "taskState", 1730); web_fn(es, o, "idleFor", 1731); web_fn(es, o, "inputAgo", 1851);
    web_fn(es, o, "formVersion", 1732);
    web_fn(es, o, "radioGroup", 1733);
    web_fn(es, o, "formNamed", 2160);
    web_fn(es, o, "hasToken", 2161);
    web_fn(es, o, "editToken", 2162);
    web_fn(es, o, "dataValue", 2163);
    web_fn(es, o, "dataName", 2164);
    web_fn(es, o, "tokenList", 2165);
    web_fn(es, o, "shadowTree", 2166);
    web_fn(es, o, "markHTMLDDA", 2167);
    web_fn(es, o, "isProxy", 1704);
    web_fn(es, o, "guardEval", 1705);
    web_fn(es, o, "guardAttrs", 1706);
    web_fn(es, o, "guarded", 1707);
    web_fn(es, o, "muteStyle", 1708);
    web_fn(es, o, "cssSeek", 1710);
    web_fn(es, o, "byId", 1689);
    web_fn(es, o, "media", 1457);
    web_fn(es, o, "motion", 1476);
    web_fn(es, o, "animate", 1477);
    web_fn(es, o, "keyframes", 1478);
    web_fn(es, o, "target", 1565);
    web_fn(es, o, "nsIndex", 1566);
    web_fn(es, o, "imageWants", 1515);
    web_fn(es, o, "imageGot", 1516);
    web_fn(es, o, "longhands", 1479);
    web_fn(es, o, "innerText", 1458);
    web_fn(es, o, "supports", 1459);
    web_fn(es, o, "touch", 1460);
    web_fn(es, o, "rangeRect", 1461);
    web_fn(es, o, "utf8", 1462);
    web_fn(es, o, "unutf8", 1463);
    web_fn(es, o, "decodeText", 1594);
    web_fn(es, o, "encodeText", 1595);
    web_fn(es, o, "encodeInto", 1597);
    web_fn(es, o, "encodedBuffer", 1598);
    web_fn(es, o, "randomBase", 1640);
    native_bytes_install(es, o);
    page_natives(es, o);
    install_web(es, es.global);
}

// String argument as an id (already a string in every prelude call).
recursive fn web_str(es: Es&, v: Val) -> i64 {
    if v.k == VK_STR { return v.r; }
    let s, ok = to_string(es, v);
    if !ok { es.exc = v_undef(); return A_EMPTY; }
    return s;
}

// ------------------------------------------------------------------ realms
// Takes every property off an object.
fn wipe_object(es: Es&, o: i64) {
    proto_touch(es, o);
    if es.objs[o].indexed {
        var p = es.objs[o].first;
        while p >= 0 {
            let pr = es.props[p];
            pmap_remove(es, pkey(o, pr.key));
            p = pr.next;
        }
        es.objs[o].indexed = false;
    }
    es.objs[o].shape = -1;
    es.objs[o].first = -1;
    es.objs[o].last = -1;
    es.objs[o].count = 0;
    es.objs[o].seed_idx = -1;
    es.objs[o].owner_realm = -1;
    es.objs[o].proto = P_OBJECT as i32;
    es.objs[o].extensible = true;
    es.objs[o].immutable_proto = false;
}
fn copy_props(es: Es&, from: i64, to: i64) {
    if es.objs[from].seed_idx >= 0 { seed_materialize_all_props(es, from); }
    var p = es.objs[from].first;
    while p >= 0 {
        let pr = es.props[p];
        p = pr.next;
        let is_acc = (pr.flags & PF_ACCESSOR) != 0;
        add_prop(es, to, pr.key, if is_acc { v_undef() } else { val_unpack(pr.v) }, pr.flags);
        if is_acc {
            let pair = es.accessors[prop_access(pr)];
            set_access(es, es.objs[to].last, pair.getter, pair.setter);
        }
    }
}
fn realm_end(es: Es&, r: i64) {
    if !es.realms[r].gone && es.realms[r].embedded {
        if es.realms[r].seed_dir >= 0 {
            es.gc_retired += (es.realms[r].seed_slots as i64) + 1024;
        } else {
            es.gc_retired += es.seed_objs.len + es.seed_props.len + es.seed_vals.len + es.seed_entries.len;
        }
    }
    es.realms[r].gone = true;
    // Nobody is left to hear of what was rejected here.
    for p in es.rejects { let rec = es.objs[p].a; if es.promises[rec].realm == r { es.promises[rec].handled = true; } }
    if es.vts.len > 0 || es.vt_shots.len > 0 || es.realms[r].vt_page >= 0 { vt_end(es, r); }
    for i in es.task_head..es.page_tasks.len {
        if es.page_tasks[i].realm == r { es.page_tasks[i].callback = -1; }
    }
    for i in es.timers.len { if es.timers[i].realm == r { es.timers[i].live = false; } }
}
// The isolated world of a realm: the standard globals as they are before the
// page can touch them, and whatever the world's own scripts define.
fn world_init(es: Es&, r: i64, off: i64) {
    // An isolated world may be created from another document's stack.
    // Allocate its overlay and namespace copies in the target realm.
    let old_r = es.builtin_realm;
    let old_fp = es.builtin_fp;
    es.builtin_fp = es.fp;
    es.builtin_realm = r;
    world_install(es, r, off);
    es.builtin_realm = old_r;
    es.builtin_fp = old_fp;
}
fn world_install(es: Es&, r: i64, off: i64) {
    let g = es.realms[r].global;
    // Keep globalThis writes on the same overlay as isolated declarations.
    // Inherit DOM accessors, symbol-keyed state (including window listeners)
    // and the current document. Only named globals need the checks below.
    let w = obj_new(es, g, OC_PLAIN);
    // The brand tells the platform's members that this is their window.
    let brand = es.hidden_syms.get(atom(es, "global"));
    if brand { add_prop(es, w, key_sym(brand), v_obj(realm_this(es, world_make(r, 0))), PF_CONF); }
    // Keep the live viewport getters in the isolated world even if page
    // code shadows its own geometry with data properties.
    let src_g = if off > 1 && es.realms[r].alone >= 0 { es.realms[r].alone } else { g };
    for field in ["innerWidth", "innerHeight", "outerWidth", "outerHeight", "devicePixelRatio"] {
        let key = atom(es, field);
        var p = own_prop(es, src_g, key);
        if p < 0 || (es.props[p].flags & PF_ACCESSOR) == 0 { p = own_prop(es, g, key); }
        if p >= 0 && (es.props[p].flags & PF_ACCESSOR) != 0 {
            let pair = es.accessors[prop_access(es.props[p])];
            put_accessor(es, w, key, pair.getter, pair.setter, es.props[p].flags);
        }
    }
    // Preserve isolated-world self aliases after window/self/frames/parent/top became accessors.
    for name in ["window", "self", "frames"] {
        add_prop(es, w, atom(es, name), v_obj(w), PF_DEFAULT);
    }
    if es.realms[r].slot == 0 {
        for name in ["parent", "top"] {
            add_prop(es, w, atom(es, name), v_obj(w), PF_DEFAULT);
        }
    }
    if es.realms[r].seed_dir >= 0 {
        let so = es.seed_objs[0];
        let sfirst: i64 = so.first;
        let scount: i64 = so.count;
        for i in scount {
            let sp = es.seed_props[sfirst + i];
            if key_is_sym(sp.key) || (sp.flags & PF_ACCESSOR) != 0 || pv_k(sp.v) != VK_OBJ { continue; }
            let ref: i64 = pv_r(sp.v);
            if ref == -2 - SEED_LINKS {
                if es.realms[r].slot == 0 || !(str_eq_ascii(es, sp.key, "parent") || str_eq_ascii(es, sp.key, "top")) {
                    add_prop(es, w, sp.key, v_obj(w), PF_DEFAULT);
                }
                continue;
            }
            if str_eq_ascii(es, sp.key, "JSON") && es.clean_json >= 0 {
                let ns = plain_obj(es);
                copy_props(es, es.clean_json, ns);
                add_prop(es, w, sp.key, v_obj(ns), PF_DEFAULT);
                continue;
            }
            if str_eq_ascii(es, sp.key, "Math") && es.clean_math >= 0 {
                let ns = plain_obj(es);
                copy_props(es, es.clean_math, ns);
                add_prop(es, w, sp.key, v_obj(ns), PF_DEFAULT);
                continue;
            }
            if str_eq_ascii(es, sp.key, "Reflect") && es.clean_reflect >= 0 {
                let ns = plain_obj(es);
                copy_props(es, es.clean_reflect, ns);
                add_prop(es, w, sp.key, v_obj(ns), PF_DEFAULT);
                continue;
            }
            if ref < -1 {
                let local = -2 - ref;
                if local >= SEED_LINKS {
                    let t = es.seed_objs[local - SEED_LINKS];
                    if !(t.cls == OC_NATIVE && t.a == 718) && !t.callable && t.cls != OC_PLAIN { continue; }
                }
            }
            let pr_obj = seed_obj_for(es, r, ref);
            let cls = es.objs[pr_obj].cls;
            if cls == OC_NATIVE && es.objs[pr_obj].a == 718 {
                let eval_fn = make_native(es, 718, "eval", 1);
                es.objs[eval_fn].pv = pv_tag(1, world_make(r, off) as i32);
                add_prop(es, w, sp.key, v_obj(eval_fn), PF_DEFAULT);
            } else if es.objs[pr_obj].callable || cls == OC_PLAIN {
                add_prop(es, w, sp.key, v_obj(pr_obj), PF_DEFAULT);
            }
        }
        if off == 1 { es.realms[r].alone = w; }
        else { let wk = world_make(r, off); es.iso_worlds.insert(wk, w); es.iso_world_keys.push(wk); }
        return;
    }
    var p = es.objs[g].first;
    while p >= 0 {
        var pr = es.props[p];
        p = pr.next;
        if (pr.flags & PF_PAGE) != 0 {
            let was = kept_prop(es, g, pr.key);
            if was < 0 { continue; }
            pr = es.props[was];
        }
        if key_is_sym(pr.key) || (pr.flags & PF_ACCESSOR) != 0 || pv_k(pr.v) != VK_OBJ { continue; }
        let pr_obj: i64 = pv_r(pr.v);
        let cls = es.objs[pr_obj].cls;
        if pr_obj == g {
            if es.realms[r].slot == 0 || !(str_eq_ascii(es, pr.key, "parent") || str_eq_ascii(es, pr.key, "top")) {
                add_prop(es, w, pr.key, v_obj(w), PF_DEFAULT);
            }
            continue;
        }
        // Scripts often replace namespace methods in place. Saving just
        // the namespace reference would also replace the client's copy.
        if str_eq_ascii(es, pr.key, "JSON") || str_eq_ascii(es, pr.key, "Math") || str_eq_ascii(es, pr.key, "Reflect") {
            let ns = plain_obj(es);
            copy_props(es, pr_obj, ns);
            add_prop(es, w, pr.key, v_obj(ns), PF_DEFAULT);
        } else if cls == OC_NATIVE && es.objs[pr_obj].a == 718 {
            let eval_fn = make_native(es, 718, "eval", 1);
            es.objs[eval_fn].pv = pv_tag(1, world_make(r, off) as i32);
            add_prop(es, w, pr.key, v_obj(eval_fn), PF_DEFAULT);
        } else if es.objs[pr_obj].callable || cls == OC_PLAIN {
            add_prop(es, w, pr.key, v_obj(pr_obj), PF_DEFAULT);
        }
    }
    if off == 1 { es.realms[r].alone = w; }
    else { let wk = world_make(r, off); es.iso_worlds.insert(wk, w); es.iso_world_keys.push(wk); }
}
fn ensure_world(es: Es&, r: i64, off: i64) {
    if r < 0 || off <= 0 || off >= 256 { return; }
    if off == 1 {
        if es.realms[r].alone < 0 { world_init(es, r, 1); }
    } else if !es.iso_worlds.contains(world_make(r, off)) {
        world_init(es, r, off);
    }
}
fn allocate_realm(es: Es&) -> i64 {
    if es.free_realms.len > 0 {
        let r = es.free_realms[es.free_realms.len - 1];
        es.free_realms.pop();
        return r;
    }
    let r = es.realms.len;
    es.realms.push(Realm {});
    return r;
}
// A place for a frame's documents, with none in it yet.
fn place_new(es: Es&, embedded: bool) -> i64 {
    let slot = es.next_place;
    es.next_place += 1;
    let r = allocate_realm(es);
    es.slots.push(slot);
    es.place_realm.insert(slot, r);
    let g = obj_new(es, P_OBJECT, OC_PLAIN);
    let parent = realm_now(es);
    es.realms[r] = Realm { embedded: embedded, global: g, slot: slot, parent: parent, gone: true, ctx: 0 };
    return slot;
}
// Move the old global's bindings as a unit. The frame element and any
// saved WindowProxy still see the same object. Code from the previous
// document keeps resolving unqualified names in its own environment.
// The outer window alone must not retain every previous environment.
fn detach_bindings(es: Es&, r: i64) {
    if es.realms[r].window_proxy >= 0 || es.realms[r].doc < 0 { return; }
    let g = es.realms[r].global;
    let saved = plain_obj(es);
    es.objs[saved] = es.objs[g];
    wipe_object(es, g);
    if es.objs[saved].indexed {
        var p = es.objs[saved].first;
        while p >= 0 {
            pmap_insert(es, pkey(saved, es.props[p].key), p);
            p = es.props[p].next;
        }
    }
    es.realms[r].global = saved;
    es.realms[r].window_proxy = g;
}
// A new empty document in a place, keeping its outer window.
recursive fn realm_new(es: Es&, slot: i64) -> i64 {
    let was = slot_realm(es, slot);
    let r = if es.realms[was].doc < 0 { was } else { allocate_realm(es) };
    let g = realm_this(es, world_make(was, 0));
    let parent = es.realms[was].parent;
    let embedded = es.realms[was].embedded;
    let owner = es.realms[was].frame_owner;
    realm_end(es, was);
    if r != was {
        detach_bindings(es, was);
        es.realms[was].retired = true;
    }
    wipe_object(es, g);
    es.place_realm.insert(slot, r);
    let d = node_new(es, NK_DOCUMENT, atom(es, "#document"));
    let dpr = if parent == es.shown { es.dpr } else { es.realms[parent].dpr };
    let dark = if parent == es.shown { es.dark } else { es.realms[parent].dark };
    let print = if parent == es.shown { es.print } else { es.realms[parent].print };
    let reduced = if parent == es.shown { es.reduced } else { es.realms[parent].reduced };
    let media_type = if parent == es.shown { es.media_type } else { es.realms[parent].media_type };
    let contrast = if parent == es.shown { es.contrast } else { es.realms[parent].contrast };
    let forced_colors = if parent == es.shown { es.forced_colors } else { es.realms[parent].forced_colors };
    let reduced_transparency = if parent == es.shown { es.reduced_transparency } else { es.realms[parent].reduced_transparency };
    let inverted_colors = if parent == es.shown { es.inverted_colors } else { es.realms[parent].inverted_colors };
    es.realms[r] = Realm { embedded: embedded, frame_owner: owner, layout_off: es.realms[parent].layout_off, global: g, ctx: 0, slot: slot, parent: parent, doc: d, dpr: dpr, print: print, dark: dark, reduced: reduced, media_type: media_type, contrast: contrast, forced_colors: forced_colors, reduced_transparency: reduced_transparency, inverted_colors: inverted_colors };
    es.doc_realm.insert(d, r);
    if embedded && es.seed_valid && seed_restore(es, r) {
        return r;
    }
    jit_flush_spares(es);
    let record = embedded && !es.seed_tried && !es.loading_prelude;
    let base = es.objs.len;
    let env = es.envs.len;
    let pins = es.gc_owned.len;
    let free = es.gc_free;
    if record {
        // Allocate this setup contiguously, so the recorder can tell
        // references to earlier objects from its own allocations.
        es.seed_tried = true;
        es.gc_free = -1;
    }
    // A replacement may be created by a callback in the outgoing
    // document. The new intrinsics must never retain that callback's
    // realm as their owner. Restore the caller before entering JS.
    let old_r = es.builtin_realm;
    let old_fp = es.builtin_fp;
    es.builtin_fp = es.fp;
    es.builtin_realm = r;
    install_language(es, r, g);
    install_web(es, g);
    es.builtin_realm = old_r;
    es.builtin_fp = old_fp;
    // Instantiate fresh closures and globals over the shared prelude.
    let f = closure_in_world(es, es.prelude, -1, world_make(r, 0));
    let prior = es.loading_prelude;
    es.loading_prelude = true;
    let v, ok = call0(es, v_obj(f), v_obj(g));
    es.loading_prelude = prior;
    if record {
        es.gc_free = free;
        if ok && !es.seed_custom { seed_record(es, r, base, env, pins); stock_mark_seeds(es); }
    }
    if !ok { let e = es.exc; page_error(es, e); }
    if record && es.seed_valid {
        // Re-instantiate the first embedded frame lazily too so a long-lived
        // initial frame does not permanently retain all ~13k eager objects.
        for i in pins..es.gc_owned.len { es.protos.remove(es.gc_owned[i].key); }
        es.gc_owned.resize(pins);
        proto_cache_gen += 1;
        wipe_object(es, g);
        es.nodes[d].wrap = -1;
        for i in 4 { es.realms[r].w_hooks[i] = -1; }
        es.realms[r].hooks = -1;
        if seed_restore(es, r) { return r; }
    }
    stock_mark(es, r);
    world_init(es, r, 1);
    return r;
}
recursive fn native_realm(es: Es&, id: i64, a0: Val, a1: Val, a2: Val) -> Val, bool {
    if id == 1507 { // realm(place, frameMetrics) or realm(place, popupWidth, popupHeight)
        if slot_realm(es, a0.n as! i64) < 0 { return v_undef(), true; }
        let r = realm_new(es, a0.n as! i64);
        if a1.k == VK_OBJ {
            let outer = es.realms[r].parent;
            let z = el_get(es, a1.r, 2).n;
            es.realms[r].vw = el_get(es, a1.r, 0).n;
            es.realms[r].vh = el_get(es, a1.r, 1).n;
            es.realms[r].frame_zoom = z;
            es.realms[r].framed = true;
            es.realms[r].frame_hidden = truthy(es, el_get(es, a1.r, 3));
            let owner = es.realms[r].frame_owner;
            if owner >= 0 && owner < es.nodes.len && node_realm(es, owner) == es.shown { es.realms[r].dark = frame_dark(es, owner); es.realms[r].dark_owner = s_night(es, es.nodes[owner].style); }
            es.realms[r].dpr *= z / es.realms[outer].frame_zoom;
            es.realms[r].frame_ver = max(es.render_all, es.realms[outer].render_ver);
        } else {
            es.realms[r].vw = a1.n;
            es.realms[r].vh = a2.n;
        }
        return v_obj(es.realms[r].hooks), true;
    }
    if id == 1513 { // place(embedded): popup or iframe and its stable global
        let slot = place_new(es, a0.k == VK_BOOL && a0.r != 0);
        let owner = node_of(es, a1);
        let realm = slot_realm(es, slot);
        es.realms[realm].frame_owner = owner;
        let l = array_new(es);
        el_push(es, l, v_int(slot));
        el_push(es, l, v_obj(es.realms[slot_realm(es, slot)].global));
        return v_obj(l), true;
    }
    if id == 1514 { // embedder(): [hooks of the document around this one, this one's place]
        let r = realm_now(es);
        if es.realms[r].slot == 0 { return v_undef(), true; }
        let l = array_new(es);
        el_push(es, l, v_obj(es.realms[es.realms[r].parent].hooks));
        el_push(es, l, v_int(es.realms[r].slot));
        return v_obj(l), true;
    }
    if id == 1508 { // incumbent(boundary, entry): the global object of the page's code that is running
        // With entry, that of the code which the browser called: it called
        // what is running now, perhaps through functions of other windows.
        let entry = a1.k == VK_BOOL && a1.r != 0;
        var i = es.fp - 1;
        var world: i64 = -1;
        while i >= 0 {
            let t = es.frames[i].tmpl;
            if !is_prelude(es, t) {
                world = es.frames[i].world;
                // What a script runs into is of no concern: it was entered last.
                if !entry || (es.tmpls[t].flags & (TF_SCRIPT as! u16)) != 0 { return v_obj(realm_global(es, es.frames[i].world)), true; }
            }
            // For local postMessage only, stop at the listener invocation.
            // A bound platform method has no page frame of its own. Use
            // its registration global instead of the script dispatching
            // the event. Ordinary page callbacks win above this boundary.
            if a0.k == VK_OBJ && es.frames[i].fobj == a0.r {
                if world >= 0 { break; }
                let caller = arg(es, es.frames[i].args, es.frames[i].argc, 0);
                if caller.k == VK_OBJ { return caller, true; }
            }
            i -= 1;
        }
        if world >= 0 { return v_obj(realm_global(es, world)), true; }
        return v_obj(es.realms[realm_now(es)].global), true;
    }
    if id == 1509 { // symbol(name): the same in every realm
        let k = intern(es, web_str(es, a0));
        let hit = es.hidden_syms.get(k);
        if hit { return v_sym(hit), true; }
        let s = sym_new(es, k);
        es.syms[s].private_kind = 3;
        es.hidden_syms.insert(k, s);
        return v_sym(s), true;
    }
    if id == 1510 { wipe_object(es, a0.r); return v_undef(), true; }
    if id == 1511 { // realmGone(place)
        let slot = a0.n as! i64;
        let r = slot_realm(es, slot);
        if r < 0 { return v_undef(), true; }
        realm_end(es, r);
        // Keep a slot for a remote window until it navigates back or
        // is removed. Preserve its previous local bindings before wiping.
        if a1.k == VK_BOOL && a1.r != 0 {
            for i in es.realms.len {
                if es.realms[i].slot == slot { es.realms[i].retired = true; }
            }
        } else { detach_bindings(es, r); }
        return v_undef(), true;
    }
    return v_undef(), true;
}
// Places in domWatch (web/5-window.js).
const WATCH_RANGES: i64 = 1;
const WATCH_ITERATORS: i64 = 2;
const WATCH_CUSTOMS: i64 = 3;
const WATCH_EDIT: i64 = 4;
const WATCH_FORM_REACTIONS: i64 = 5;
const WATCH_UPGRADED: i64 = 21;
const WATCH_ATTR_NODES: i64 = 22;
const WATCH_ARIA_REFS: i64 = 23;
const WATCH_OWNER: i64 = 24;
const WATCH_TEMPLATE: i64 = 25;
const WATCH_SCOPED: i64 = 26;
const WATCH_NODE: i64 = 27;
const WATCH_PARENT_GETTERS: i64 = 29;
const WATCH_SIBLING_GETTERS: i64 = 38;
const WATCH_LEN: i64 = 42;
inline fn watch_values(es: const Es&, w: i64) -> i64 {
    if w < 0 || es.objs[w].el_len < WATCH_LEN || es.objs[w].el_cap < es.objs[w].el_len { return -1; }
    return es.objs[w].el_start;
}
// Where the values of a window's domWatch are in es.els, or -1.
fn window_watch(es: Es&, r: i64) -> i64 {
    if es.realms[r].dom_watch < 0 && es.realms[r].hooks >= 0 {
        // The prelude of a frame comes from a record, without a call to lowerDOM.
        let p = own_prop(es, es.realms[r].hooks, es.dom_watch_atom);
        if p >= 0 {
            let v = val_unpack(es.props[p].v);
            if v.k == VK_OBJ && es.objs[v.r].cls == OC_ARRAY { es.realms[r].dom_watch = v.r; }
        }
    }
    return watch_values(es, es.realms[r].dom_watch);
}
// Does a wrapper inherit from the Node of the window with this domWatch? That
// window is its home, see HOME_DOC.
fn wrapper_of(es: const Es&, ws: i64, wrap: i64) -> bool {
    let home = val_unpack(es.els[ws + WATCH_NODE]);
    if home.k != VK_OBJ { return false; }
    var o: i64 = es.objs[wrap].proto;
    while o >= 0 && o != home.r as i64 { o = es.objs[o].proto; }
    return o >= 0;
}
// The realm for a new wrapper. Another window can be the first to look at a
// node of a detached tree, which is still from where those around it are.
fn wrapper_realm(es: Es&, n: i64) -> i64 {
    let r = node_realm(es, n);
    if es.realms.len == 1 { return r; }
    let root = node_root(es, n);
    if es.nodes[root].kind == NK_DOCUMENT || nd_host(es, root) >= 0 { return r; }
    var up: i64 = es.nodes[n].parent;
    while up >= 0 && es.nodes[up].wrap < 0 { up = es.nodes[up].parent; }
    if up < 0 { return r; }
    for i in es.realms.len {
        let ws = window_watch(es, i);
        if ws >= 0 && wrapper_of(es, ws, es.nodes[up].wrap) { return i; }
    }
    return r;
}
// The window that is running: where the values of its domWatch are in es.els,
// and its document. No values when there is nothing to go by, the window has
// gone, or an edit wants to hear of every change.
struct OwnWindow { ws: i64 = -1, realm: i64 = 0, doc: i64 = -1 }
inline fn own_window(es: Es&) -> OwnWindow {
    if es.realms.len == 1 {
        let ws = watch_values(es, es.dom_watch);
        if ws < 0 || es.els[ws + WATCH_EDIT] != PV_FALSE { return OwnWindow {}; }
        return OwnWindow { ws: ws, doc: es.doc };
    }
    let r = builtin_world(es);
    if r < 0 || r >= es.realms.len || es.realms[r].gone || es.realms[r].retired { return OwnWindow {}; }
    let ws = window_watch(es, r);
    if ws < 0 || es.els[ws + WATCH_EDIT] != PV_FALSE { return OwnWindow {}; }
    return OwnWindow { ws: ws, realm: r, doc: if r == es.shown { es.doc } else { es.realms[r].doc } };
}
// For host_leaf ops called across realms, use the callee method's own realm
// (which owns the closed-over domWatch / document) when stack[base - 2] holds it.
inline fn callee_window(es: Es&, op: i64, base: i64) -> OwnWindow {
    if es.realms.len == 1 {
        let ws = watch_values(es, es.dom_watch);
        if ws < 0 || es.els[ws + WATCH_EDIT] != PV_FALSE { return OwnWindow {}; }
        return OwnWindow { ws: ws, doc: es.doc };
    }
    var r: i64 = -1;
    let cf = es.stack[base - 2];
    if cf.k == VK_OBJ && es.objs[cf.r].cls == OC_FUNC {
        let t = es.objs[cf.r].a;
        if t >= 0 && t < es.tmpl_tier.len && es.tmpl_tier[t] == (-2 - op) as i16 {
            r = world_realm(fn_world(es.objs[cf.r].pv));
        }
    }
    if r < 0 { r = builtin_world(es); }
    if r < 0 || r >= es.realms.len || es.realms[r].gone || es.realms[r].retired { return OwnWindow {}; }
    let ws = window_watch(es, r);
    if ws < 0 || es.els[ws + WATCH_EDIT] != PV_FALSE { return OwnWindow {}; }
    return OwnWindow { ws: ws, realm: r, doc: if r == es.shown { es.doc } else { es.realms[r].doc } };
}
// The key of a symbol that the prelude has in domWatch.
fn watched_key(es: const Es&, w: const OwnWindow&, i: i64) -> i64 {
    let v = val_unpack(es.els[w.ws + i]);
    return if v.k == VK_SYM { -(v.r as i64) - 1 } else { 0 };
}
fn watched_none(es: const Es&, w: const OwnWindow&, i: i64) -> bool {
    let v = val_unpack(es.els[w.ws + i]);
    return v.k == VK_OBJ && es.objs[v.r].cls == OC_ARRAY && es.objs[v.r].el_len == 0;
}
// May any element have a custom element definition, perhaps of another window?
fn any_customs(es: Es&, w: const OwnWindow&) -> bool {
    let v = val_unpack(es.els[w.ws + WATCH_CUSTOMS]);
    if es.els[w.ws + WATCH_SCOPED] != PV_FALSE || v.k != VK_OBJ || es.objs[v.r].cls != OC_MAP || es.objs[v.r].a < 0 || es.maptabs[es.objs[v.r].a].size != 0 {
        return true;
    }
    if es.realms.len == 1 { return false; }
    if es.realms.len > 32 { return true; }
    for i in es.realms.len {
        if i == w.realm || es.realms[i].gone || es.realms[i].retired { continue; }
        let ws = window_watch(es, i);
        if ws < 0 || es.els[ws + WATCH_SCOPED] != PV_FALSE { return true; }
        let cv = val_unpack(es.els[ws + WATCH_CUSTOMS]);
        if cv.k != VK_OBJ || es.objs[cv.r].cls != OC_MAP || es.objs[cv.r].a < 0 || es.maptabs[es.objs[cv.r].a].size != 0 { return true; }
    }
    return false;
}
// Is it, by its tag or `is`, one that a definition can be for?
fn custom_named(es: const Es&, n: i64) -> bool {
    let name: i64 = es.nodes[n].name;
    return nd_is_name(es, n) >= 0 || !(name >= 0 && name < 512 && (tag_code_arr[name] & 65536) != 0) && has_dash(es, name);
}
// Can custom elements hear when this element comes or goes: itself, or those
// in a form that go by a legend or an ID?
fn custom_concern(es: const Es&, w: const OwnWindow&, n: i64) -> bool {
    return custom_named(es, n) || es.els[w.ws + WATCH_FORM_REACTIONS] != PV_FALSE &&
        (es.nodes[n].name == A_LEGEND || nd_shadow(es, n) >= 0 || attr_has(es, n, A_ID));
}
// For the root of a tree, does docOf in web/2-dom.js answer with the page's own
// document, and is that HTML? Not for shadow trees and the contents of
// templates, which have more around them.
fn own_root(es: Es&, w: const OwnWindow&, root: i64) -> bool {
    let kind = es.nodes[root].kind;
    if w.doc < 0 || (es.nodes[w.doc].state & (NS_XML_DOC as u16)) != 0 { return false; }
    if kind == NK_DOCUMENT { return root == w.doc; }
    let wrap: i64 = es.nodes[root].wrap;
    if kind == NK_FRAGMENT && (wrap < 0 || nd_host(es, root) >= 0) { return false; }
    if wrap < 0 { return true; }
    if es.realms.len > 1 && !wrapper_of(es, w.ws, wrap) { return false; }
    if es.objs[wrap].count == 0 && es.objs[wrap].seed_idx < 0 { return true; }
    if own_prop(es, wrap, watched_key(es, w, WATCH_TEMPLATE)) >= 0 { return false; }
    let p = own_prop(es, wrap, watched_key(es, w, WATCH_OWNER));
    return p < 0 || node_of(es, val_unpack(es.props[p].v)) == w.doc;
}
fn select_around(es: const Es&, n: i64) -> i64 {
    var s = n;
    while s >= 0 && (es.nodes[s].name != A_SELECT || es.nodes[s].ns != 0) { s = es.nodes[s].parent; }
    return s;
}
// Does a select have to look at its options again when they change?
fn choice_matters(es: const Es&, select: i64) -> bool {
    return (es.nodes[select].state & (NS_SELECTED as u16)) != 0 || attr_has(es, select, A_REQUIRED);
}
// The next token of a list that is an attribute's value: from where to where, in es.units.
fn next_token(es: const Es&, from: i64, end: i64) -> i64, i64 {
    var i = from;
    while i < end && is_css_space(es.units[i] as i64) { i += 1; }
    let at = i;
    while i < end && !is_css_space(es.units[i] as i64) { i += 1; }
    return at, i;
}
fn units_same(es: const Es&, a: i64, b: i64, len: i64) -> bool {
    for i in len { if es.units[a + i] != es.units[b + i] { return false; } }
    return true;
}
// Is a string one of the tokens in val (a string id or -1)? With len, what is in
// es.units at `at` is looked for in the part of val before it.
fn token_seen(es: const Es&, val: i64, at: i64, len: i64, token: i64) -> bool {
    if val < 0 { return false; }
    let start: i64 = es.strs[val].start;
    let end = if len > 0 { at } else { start + es.strs[val].len };
    let what = if len > 0 { at } else { es.strs[token].start as i64 };
    let size = if len > 0 { len } else { es.strs[token].len as i64 };
    var i = start;
    while i < end {
        let lo, hi = next_token(es, i, end);
        if hi > lo && hi - lo == size && units_same(es, lo, what, size) { return true; }
        i = hi;
    }
    return false;
}
// The value of a token list after a token was put in or taken out. Undefined if
// that is none, null when there is no attribute and nothing to put in it.
fn edit_token(es: Es&, val: i64, token: i64, on: bool) -> Val {
    let s = es.strs[token];
    let lo, hi = next_token(es, s.start as i64, s.start as i64 + s.len as i64);
    if s.len == 0 || lo != s.start as i64 || hi - lo != s.len as i64 { return v_undef(); }
    if val < 0 && !on { return v_null(); }
    let tail: i64 = es.units.len;
    var found = false;
    if val >= 0 {
        var i: i64 = es.strs[val].start;
        let end = i + es.strs[val].len as i64;
        while i < end {
            let a, b = next_token(es, i, end);
            i = b;
            if a == b { break; }
            let same = b - a == hi - lo && units_same(es, a, lo, b - a);
            if same && (!on || found) || token_seen(es, val, a, b - a, -1) { continue; }
            if same { found = true; }
            if es.units.len > tail { es.units.push(32); }
            for j in a..b { let u = es.units[j]; es.units.push(u); }
        }
    }
    if on && !found {
        if es.units.len > tail { es.units.push(32); }
        for j in lo..hi { let u = es.units[j]; es.units.push(u); }
    }
    return v_str(js_tail(es, tail));
}
// The attribute that a key of dataset stands for, or null.
fn data_name(es: Es&, key: i64) -> Val {
    let s = es.strs[key];
    let tail: i64 = es.units.len;
    for c in "data-" { es.units.push(c as u16); }
    for i in s.start as i64..s.start as i64 + s.len as i64 {
        let u = es.units[i];
        if u >= 'A' && u <= 'Z' { es.units.push('-' as u16); es.units.push(u + 32); continue; }
        if u == '-' && i + 1 < s.start as i64 + s.len as i64 && es.units[i + 1] >= 'a' && es.units[i + 1] <= 'z' { es.units.resize(tail); return v_null(); }
        es.units.push(u);
    }
    return v_str(js_tail(es, tail));
}
// Is an attribute's name the one that a key of dataset stands for?
fn data_named(es: const Es&, name: i64, key: i64) -> bool {
    let u = str_units(es, name); let k = str_units(es, key);
    if u.len < 5 + k.len || u[0] != 'd' || u[1] != 'a' || u[2] != 't' || u[3] != 'a' || u[4] != '-' { return false; }
    var i: i64 = 5;
    for j in k.len {
        var c = k[j];
        if c == '-' && j + 1 < k.len && k[j + 1] >= 'a' && k[j + 1] <= 'z' { return false; }
        if c >= 'A' && c <= 'Z' {
            if i >= u.len || u[i] != '-' { return false; }
            i += 1; c += 32;
        }
        if i >= u.len || u[i] != c { return false; }
        i += 1;
    }
    return i == u.len;
}
fn data_value(es: const Es&, n: i64, key: i64) -> Val {
    var a: i64 = es.nodes[n].attr;
    while a >= 0 {
        let d = es.attrs[a];
        if d.ns == 0 && data_named(es, if d.local >= 0 { d.local as i64 } else { d.name as i64 }, key) { return v_str(d.val); }
        a = d.next;
    }
    return v_null();
}
// Ordinary append without removal or JS insertion steps. The caller
// excludes observers.
// Fail before touching the tree so insertNode can perform full validation.
fn can_append(es: Es&, w: const OwnWindow&, parent: i64, child: i64) -> bool {
    if parent < 0 || child < 0 || es.nodes[child].parent >= 0 || es.any_content { return false; }
    let pk = es.nodes[parent].kind;
    let ck = es.nodes[child].kind;
    if pk != NK_ELEMENT && pk != NK_FRAGMENT { return false; }
    if ck != NK_ELEMENT && ck != NK_TEXT && ck != NK_COMMENT && ck != NK_FRAGMENT { return false; }
    // Media element children update a live TextTrackList, and those of a <picture> its image, even when detached.
    if pk == NK_ELEMENT {
        let pname = es.nodes[parent].name;
        if pname == A_VIDEO || pname == A_AUDIO || (es.strs[pname].len == 7 && str_eq_ascii(es, pname, "picture")) { return false; }
    }
    // An option that is selected takes the choice from the others.
    if ck == NK_ELEMENT && es.nodes[child].name == A_OPTION && (es.nodes[child].state & (NS_SELECTED as u16)) != 0 { return false; }
    var root = parent;
    var select: i64 = -1;
    var form: i64 = -1;
    loop {
        let name = es.nodes[root].name;
        if select < 0 && name == A_SELECT && es.nodes[root].ns == 0 { select = root; }
        if form < 0 && name == A_FORM && es.nodes[root].kind == NK_ELEMENT { form = root; }
        if es.nodes[root].parent < 0 { break; }
        root = es.nodes[root].parent;
    }
    if select >= 0 && (choice_matters(es, select) || ck == NK_FRAGMENT || es.nodes[child].first >= 0 && es.nodes[child].name != A_OPTION) { return false; }
    // What a host has is shown in the slots of its shadow tree.
    if nd_shadow(es, parent) >= 0 { return false; }
    // Ranges and iterators may be at what leaves a fragment.
    if ck == NK_FRAGMENT && !(watched_none(es, w, WATCH_RANGES) && watched_none(es, w, WATCH_ITERATORS)) { return false; }
    // A detached child can only contain parent if it is parent's root.
    if root == child || !own_root(es, w, root) || !own_root(es, w, child) { return false; }
    let customs = any_customs(es, w);
    if es.nodes[root].kind == NK_DOCUMENT {
        let name = es.nodes[parent].name;
        if name == A_SCRIPT || name == A_STYLE { return false; }
        let has_guard = es.realms[if es.realms.len == 1 { 0 } else { node_realm(es, parent) }].attr_guard;
        // Keep this in sync with inserted() in web/2-dom.js.
        var n = child;
        while n >= 0 {
            if es.nodes[n].kind == NK_ELEMENT {
                let tag = es.nodes[n].name;
                let has_attr = es.nodes[n].attr >= 0;
                if es.nodes[n].ns != 0 || nd_shadow(es, n) >= 0 || (es.nodes[n].state & (NS_CHECKED as u16)) != 0 || permission_control(tag) || tag == A_SCRIPT || tag == A_STYLE || tag == A_LINK ||
                    customs && custom_concern(es, w, n) || tag == A_VIDEO || tag == A_AUDIO || tag == A_INPUT_TAG && h_input_seen(es, n) ||
                    tag == A_IMG || tag == A_IFRAME || tag == A_FRAME || tag == A_OBJECT || tag == A_EMBED || tag == A_META ||
                    (has_attr && (tag == A_FORM && attr_has(es, n, atom(es, "toolname")) || tag == A_DETAILS && attr_has(es, n, A_OPEN) && attr_has(es, n, A_NAME_ATTR) || attr_has(es, n, es.hp_autofocus) ||
                    // The prelude hides nonces.
                    has_guard && attrs_guarded(es, n))) { return false; }
            }
            n = node_next(es, n, child);
        }
    } else {
        // A checked radio button unchecks the others of a form, detached or not.
        // Custom elements hear of their form and its fieldsets there too.
        let forms = customs && es.els[w.ws + WATCH_FORM_REACTIONS] != PV_FALSE;
        var n = if form >= 0 || forms { child } else { -1 };
        while n >= 0 {
            if es.nodes[n].kind == NK_ELEMENT && ((es.nodes[n].state & (NS_CHECKED as u16)) != 0 || forms && custom_concern(es, w, n)) { return false; }
            n = node_next(es, n, child);
        }
    }
    return true;
}
fn try_append(es: Es&, w: const OwnWindow&, parent: i64, child: i64) -> bool {
    if w.ws < 0 || !can_append(es, w, parent, child) { return false; }
    if es.nodes[child].kind == NK_FRAGMENT {
        while es.nodes[child].first >= 0 {
            let c = es.nodes[child].first;
            node_detach(es, c);
            node_append(es, parent, c);
        }
    } else { node_append(es, parent, child); }
    return true;
}
// The list is the prelude's fresh rest array. Validate the entire batch
// before inserting anything. Repeated nodes, moves and fragments require
// the ordinary temporary DocumentFragment and its adoption semantics.
fn append_many(es: Es&, w: const OwnWindow&, parent: i64, list: Val) -> bool {
    if w.ws < 0 || list.k != VK_OBJ || es.objs[list.r].cls != OC_ARRAY { return false; }
    return append_batch(es, w, parent, list.r, 0, es.objs[list.r].el_len);
}
fn append_batch(es: Es&, w: const OwnWindow&, parent: i64, list: i64, base: i64, n: i64) -> bool {
    if n < 1 || n > 32 { return false; }
    var kids: i64[32] = [0; 32];
    for i in n {
        let c = node_of(es, if list < 0 { es.stack[base + i] } else { el_get(es, list, i) });
        if c < 0 || es.nodes[c].kind == NK_FRAGMENT || !can_append(es, w, parent, c) { return false; }
        for j in i { if kids[j] == c { return false; } }
        kids[i] = c;
    }
    for i in n { node_append(es, parent, kids[i]); }
    return true;
}
// A subset of valid HTML names which need no case conversion. Leave
// non-ASCII names, invalid names and custom elements to the prelude.
fn ordinary_tag(es: const Es&, name: i64) -> bool {
    if name >= 0 && name < 512 && ((tag_code_arr[name] as i64) & 65536) != 0 { return true; }
    let s = str_units(es, name);
    if s.len == 0 { return false; }
    for i in s.len {
        let c = s[i];
        if c >= 'a' && c <= 'z' { continue; }
        if i == 0 || c < '0' || c > '9' { return false; }
    }
    return true;
}
// DOM name folding is ASCII-only, including on strings with non-ASCII
// code units. The common already-lowercase case needs no allocation.
fn web_lower(es: Es&, id: i64) -> i64 {
    let s = es.strs[id];
    let n = s.len;
    let src_start = s.start;
    var first_upper: i64 = -1;
    {
        let u = es.units[src_start..src_start + n];
        for i in n {
            let c = u[i];
            if c >= 'A' && c <= 'Z' { first_upper = i; break; }
        }
    }
    if first_upper < 0 { return id; }
    let start = es.units.len;
    es.units.resize(start + n, 0);
    if first_upper > 0 {
        es.units[start..start + first_upper].copy_from(es.units[src_start..src_start + first_upper]);
    }
    for j in first_upper..n {
        let c = es.units[src_start + j];
        es.units[start + j] = if c >= 'A' && c <= 'Z' { (c | 32) as u16 } else { c };
    }
    return js_tail(es, start);
}
fn attr_name_valid(es: const Es&, id: i64) -> bool {
    if es.strs[id].len == 0 { return false; }
    for c in str_units(es, id) {
        if c == 0 || c == 9 || c == 10 || c == 12 || c == 13 ||
            c == ' ' || c == '/' || c == '=' || c == '>' { return false; }
    }
    return true;
}
// The new text of an element. Which window it is from has to be noted while
// that is known: another one may be the first to look at it.
fn append_text(es: Es&, parent: i64, text: i64, realm: i64) {
    let child = text_new(es, text);
    if es.realms.len > 1 { let _w = new_node_wrapper(es, child, realm); }
    node_append(es, parent, child);
}
fn initial_text(es: Es&, w: const OwnWindow&, parent: i64, text: Val) -> bool {
    if w.ws < 0 || parent < 0 || text.k != VK_STR ||
        es.nodes[parent].kind != NK_ELEMENT { return false; }
    let tag = es.nodes[parent].name;
    if tag == A_STYLE || tag == A_SCRIPT || (es.nodes[parent].ns == 0 && tag == A_TEXTAREA) { return false; }
    // A slot shows its own text when it is given nothing else.
    if nd_shadow(es, parent) >= 0 || tag == A_SLOT { return false; }
    if es.realms.len > 1 && !own_root(es, w, node_root(es, parent)) { return false; }
    let f = es.nodes[parent].first;
    let l = es.nodes[parent].last;
    let tlen = es.strs[text.r].len;
    let select = if f >= 0 || tag == A_OPTION { select_around(es, parent) } else { -1 };
    if select >= 0 && (f >= 0 || choice_matters(es, select)) { return false; }
    if f < 0 {
        if tlen > 0 { append_text(es, parent, text.r, w.realm); }
        return true;
    }
    // Removing existing children must attach transient subtree observers even
    // when no observer watches childList.
    if node_watched(es, parent) { return false; }
    // Ranges and iterators leave what goes, and it notes its document.
    if !watched_none(es, w, WATCH_RANGES) || !watched_none(es, w, WATCH_ITERATORS) || !own_root(es, w, node_root(es, parent)) { return false; }
    if f == l && es.nodes[f].kind == NK_TEXT {
        // textContent replaces the Text node. Reuse its storage only
        // while script has no wrapper through which to observe identity.
        if tlen > 0 && es.nodes[f].wrap < 0 {
            change_text(es, f, text.r);
        } else {
            // It may still have a note from another document it once was in.
            if !own_root(es, w, f) { return false; }
            node_detach(es, f);
            if tlen > 0 { append_text(es, parent, text.r, w.realm); }
        }
        return true;
    }
    let focus = if es.shown == w.realm { es.focus } else { es.realms[w.realm].focus };
    if tlen == 0 && focus < 0 && es.tops.len == 0 && es.tops_shown.count == 0 {
        let customs = any_customs(es, w);
        if es.nodes[parent].name == A_VIDEO || es.nodes[parent].name == A_AUDIO { return false; }
        // Fast-clear ordinary subtrees with no frames, styles, scripts, shadows, or special hooks.
        var n: i64 = f;
        while n >= 0 {
            let nk = es.nodes[n].kind;
            if nk == NK_ELEMENT {
                let tag = es.nodes[n].name;
                if es.nodes[n].ns != 0 || nd_shadow(es, n) >= 0 || customs && custom_concern(es, w, n) ||
                   tag == A_SCRIPT || tag == A_STYLE || tag == A_LINK || tag == A_IMG ||
                   tag == A_IFRAME || tag == A_FRAME || tag == A_OBJECT || tag == A_EMBED ||
                   tag == A_META || tag == A_SLOT || tag == A_BASE ||
                   tag == A_TEMPLATE || tag == A_FORM || tag == A_INPUT_TAG || tag == A_SELECT ||
                   tag == A_TEXTAREA || tag == A_BUTTON { return false; }
            } else if nk != NK_TEXT && nk != NK_COMMENT { return false; }
            n = node_next(es, n, parent);
        }
        var c: i64 = f;
        while c >= 0 {
            if !own_root(es, w, c) { return false; }
            c = es.nodes[c].next;
        }
        c = f;
        while c >= 0 {
            let nx: i64 = es.nodes[c].next;
            // As in append_text: script can hold something inside it.
            if es.realms.len > 1 && es.nodes[c].first >= 0 { node_wrap(es, c); }
            node_detach(es, c);
            c = nx;
        }
        return true;
    }
    return false;
}
// The first element below root with exactly this id, or -1.
fn node_by_id(es: Es&, root: i64, id: i64) -> i64 {
    let u = str_units(es, id);
    let k = existing_atom(es, u, str_hash_units(u));
    if k < 0 || u.len == 0 { return -1; }
    var one = id_holder(es, k, root);
    if one == -2 {
        one = node_next(es, root, root);
        while one >= 0 && !(es.nodes[one].kind == NK_ELEMENT && has_id(es, one, k)) { one = node_next(es, one, root); }
    }
    return one;
}
// Element.prototype.attributes (38), once the JS body has made the map, and
// Document.prototype.getElementById (41). False leaves the call to the JS
// body, which has the errors and everything that is not decided here.
fn node_leaf(es: Es&, op: i64, base: i64, argc: i64) -> bool {
    let this = es.stack[base - 1];
    let n = node_of(es, this);
    if n < 0 || es.nodes[n].kind != (if op == 38 { NK_ELEMENT } else { NK_DOCUMENT }) { return false; }
    if op == 38 {
        let w = es.dom_watch;
        if w < 0 || es.objs[w].el_len < 20 || es.objs[w].el_cap < 20 { return false; }
        let sym = val_unpack(es.els[(es.objs[w].el_start as i64) + 19]);
        let c = if sym.k == VK_SYM { own_prop(es, this.r, key_sym(sym.r)) } else { -1 };
        if c < 0 { return false; }
        let kept = val_unpack(es.props[c].v);
        let p = if kept.k == VK_OBJ { own_prop(es, kept.r, atom(es, "attributes")) } else { -1 };
        if p < 0 { return false; }
        es.stack[base - 2] = val_unpack(es.props[p].v);
    } else {
        let id = arg(es, base, argc, 0);
        if id.k != VK_STR { return false; }
        es.stack[base - 2] = v_node(es, node_by_id(es, n, id.r));
    }
    es.sp = base - 1;
    return true;
}
// Is it one of these words?
fn word_of(es: const Es&, name: i64, words: const u8[:]) -> bool {
    let s = str_units(es, name);
    var at: i64 = 0;
    while at < words.len {
        var i: i64 = 0;
        while at + i < words.len && i < s.len && words[at + i] as i64 == s[i] as i64 { i += 1; }
        if i == s.len && (at + i == words.len || words[at + i] == ' ') { return i > 0; }
        while at < words.len && words[at] != ' ' { at += 1; }
        at += 1;
    }
    return false;
}
const FOLLOW_NONE: i64 = 0;
const FOLLOW_PRELUDE: i64 = 1;
const FOLLOW_CONTROL: i64 = 2;
// Who has something to do when this attribute without a namespace changes on
// this element? Nobody but the style engine for most; the prelude, in
// attrChanged or holdChoice in web/2-dom.js and web/3-i-forms.js, which ask
// here first; or only the validity of a text field or the like. What has to do
// with observers, custom elements, references and policies is asked elsewhere.
fn attr_follow(es: const Es&, n: i64, name: i64) -> i64 {
    let s = str_units(es, name);
    if s.len == 0 { return FOLLOW_NONE; }
    let c = s[0];
    if c == 'o' && s.len > 1 && s[1] == 'n' || (c == 'i' || c == 'p' || c == 'c') && word_of(es, name, "inert popover popovertarget commandfor") { return FOLLOW_PRELUDE; }
    if name == A_SLOT {
        let up = es.nodes[n].parent;
        return if up >= 0 && nd_shadow(es, up) >= 0 { FOLLOW_PRELUDE } else { FOLLOW_NONE };
    }
    let tag: i64 = es.nodes[n].name;
    let t = str_units(es, tag);
    if t.len < 3 { return FOLLOW_NONE; }
    var words: const u8[:] = "";
    match t[0] {
        'a' => {
            if word_of(es, tag, "animate animateMotion animateTransform") { return FOLLOW_PRELUDE; }
            if tag == A_AUDIO { words = "src loading controls muted"; }
        },
        'c' => { if tag == A_CANVAS { words = "width height"; } },
        'd' => { if tag == A_DETAILS || str_eq_ascii(es, tag, "dialog") { words = "open name"; } },
        'e' => { if tag == A_EMBED { words = "src type"; } },
        'f' => {
            if tag == A_FORM { words = "toolname tooldescription"; }
            else if tag == A_FRAME { words = "src srcdoc"; }
            else if str_eq_ascii(es, tag, "feImage") { words = "href xlink:href"; }
        },
        'i' => {
            if tag == A_INPUT_TAG {
                if word_of(es, name, "type value name disabled readonly min max step minlength maxlength form size") { return FOLLOW_CONTROL; }
                words = "src checked required multiple pattern";
            } else if tag == A_IMG { words = "src srcset sizes crossorigin referrerpolicy loading"; }
            else if tag == A_IFRAME { words = "src srcdoc loading sandbox allow allowfullscreen csp"; }
            else if str_eq_ascii(es, tag, "image") { words = "href xlink:href"; }
        },
        'l' => { if tag == A_LINK { words = "href rel disabled as"; } },
        'm' => { if tag == A_META { words = "content http-equiv name"; } },
        'o' => {
            if tag == A_OPTION || tag == A_OPTGROUP { words = "selected disabled"; }
            else if tag == A_OBJECT { words = "data type"; }
        },
        's' => {
            if str_eq_ascii(es, tag, "set") { return FOLLOW_PRELUDE; }
            if tag == A_SELECT { words = "type value checked required disabled readonly multiple pattern min max step minlength maxlength name form size"; }
            else if tag == A_SCRIPT { words = "async src href xlink:href"; }
            else if tag == A_STYLE { words = "type"; }
            else if tag == A_SVG && es.nodes[n].parent >= 0 && es.nodes[es.nodes[n].parent].kind == NK_DOCUMENT { words = "width height viewBox style"; }
            else if tag == A_SLOT { words = "name"; }
            else if str_eq_ascii(es, tag, "source") { words = "srcset sizes media type"; }
        },
        't' => {
            if tag == A_TEXTAREA {
                if word_of(es, name, "value name disabled readonly min max step minlength maxlength form size") { return FOLLOW_CONTROL; }
                words = "type checked required multiple pattern";
            } else if str_eq_ascii(es, tag, "track") { words = "src"; }
        },
        'v' => { if tag == A_VIDEO { words = "src poster loading controls muted disablepictureinpicture"; } },
        _ => {},
    }
    return if words.len > 0 && word_of(es, name, words) { FOLLOW_PRELUDE } else { FOLLOW_NONE };
}
// A field that is valid whatever these attributes say: it needs no value, and
// its type takes any. Keep this in sync with anyValueFits in web/3-i-forms.js.
// `now` is a new value of the attribute `name`, or -1.
fn any_value_fits(es: const Es&, n: i64, name: i64, now: i64) -> bool {
    if es.nodes[n].ns != 0 || attr_has(es, n, A_REQUIRED) { return false; }
    if es.nodes[n].name == A_TEXTAREA { return true; }
    let type_now = attr_get(es, n, A_TYPE);
    // Another type can change what the field has.
    if name == A_TYPE { return now >= 0 && str_eq_ascii(es, now, "text") && (type_now < 0 || str_eq_ascii(es, type_now, "text")) && !word_has(es, n, "pattern"); }
    return (type_now < 0 || word_of(es, type_now, "text search tel password hidden checkbox submit reset button")) && !word_has(es, n, "pattern");
}
fn word_has(es: const Es&, n: i64, name: const u8[:]) -> bool {
    var a: i64 = es.nodes[n].attr;
    while a >= 0 { if str_eq_ascii(es, es.attrs[a].name, name) { return true; } a = es.attrs[a].next; }
    return false;
}
// Can an observer hear of a change to this attribute?
fn attribute_watched(es: const Es&, w: const OwnWindow&, n: i64, key: i64) -> bool {
    if watched_none(es, w, 0) { return false; }
    let u7 = es.els[w.ws + 7];
    if u7 >= PV_TAG { return true; }
    let mfl: i64 = val_unpack(u7).n as! i64;
    if (mfl & 3) == 0 || !node_watched(es, n) { return false; }
    if (mfl & 1) != 0 { return true; }
    let names = val_unpack(es.els[w.ws + 8]);
    if names.k == VK_NULL || names.k == VK_UNDEF { return false; }
    if names.k != VK_OBJ || es.objs[names.r].cls != OC_ARRAY || es.objs[names.r].el_len > es.objs[names.r].el_cap { return true; }
    let from: i64 = es.objs[names.r].el_start;
    for i in es.objs[names.r].el_len {
        let v = val_unpack(es.els[from + i]);
        if v.k != VK_STR || str_eq(es, v.r, key) { return true; }
    }
    return false;
}
// setAttribute, the setters of className and id, removeAttribute, and
// setAttributeNS without a namespace, when no code of the prelude or the page
// has to know. Values whose text needs no code are fine as well. Leave
// observers, existing Attr wrappers and custom element reactions to JS. Named
// attribute setters do not dispatch through this.setAttribute.
fn simple_attribute(es: Es&, op: i64, base: i64, argc: i64, n: i64, w: const OwnWindow&) -> bool {
    let receiver = es.stack[base - 1];
    if es.nodes[n].kind != NK_ELEMENT || es.objs[receiver.r].seed_idx >= 0 { return false; }
    // Of all that the prelude keeps on an element, a write has to know only
    // of these: keep this in sync with setStringAttribute in web/2-dom.js.
    var aria_refs = false;
    var kept = false;
    if es.objs[receiver.r].count > 0 {
        let upgraded = watched_key(es, w, WATCH_UPGRADED);
        let nodes = watched_key(es, w, WATCH_ATTR_NODES);
        let refs = watched_key(es, w, WATCH_ARIA_REFS);
        var pp: i64 = es.objs[receiver.r].first;
        while pp >= 0 {
            let k = es.props[pp].key as i64;
            if (es.props[pp].flags & PF_DELETED) == 0 && k < 0 {
                if k == upgraded || k == nodes { return false; }
                if k == refs { aria_refs = true; }
                kept = true;
            }
            pp = es.props[pp].next;
        }
    }
    let gone = op == 42;
    let name_at: i64 = if op == 43 { 1 } else { 0 };
    let value_at: i64 = if op == 6 { 1 } else if op == 43 { 2 } else { 0 };
    if argc <= value_at { return false; }
    let value = arg(es, base, argc, value_at);
    if !gone && value.k != VK_STR && value.k != VK_NUM && value.k != VK_BOOL && value.k != VK_NULL && value.k != VK_UNDEF { return false; }
    if op == 43 {
        let ns = arg(es, base, argc, 0);
        if ns.k != VK_NULL && ns.k != VK_UNDEF && !(ns.k == VK_STR && es.strs[ns.r].len == 0) { return false; }
    }
    var key = if op == 7 { A_CLASS } else { A_ID };
    if op != 7 && op != 8 {
        let v = arg(es, base, argc, name_at);
        if v.k != VK_STR { return false; }
        key = v.r;
        if !attr_name_valid(es, key) { return false; }
        if op == 43 {
            if str_eq_ascii(es, key, "xmlns") { return false; }
            for c in str_units(es, key) { if c == ':' { return false; } }
        } else if es.nodes[n].ns == 0 {
            // Only the names in HTML documents are lower-cased.
            key = web_lower(es, key);
            if key != v.r && es.has_xml_docs && !own_root(es, w, node_root(es, n)) { return false; }
        }
        if es.strs[key].atom != key { key = intern(es, key); }
    }
    let at = if gone { attr_find(es, n, key) } else { -1 };
    if gone {
        if at >= 0 && es.attrs[at].ns != 0 { return false; }
        if at < 0 {
            es.stack[base - 2] = v_undef();
            es.sp = base - 1;
            return true;
        }
    }
    let follow = attr_follow(es, n, key);
    if follow == FOLLOW_PRELUDE || aria_refs && str_starts_ascii(es, key, "aria-") { return false; }
    // An ID can retarget a custom form control elsewhere in the tree, and the
    // others change what one belongs to and whether it works.
    if es.els[w.ws + WATCH_FORM_REACTIONS] != PV_FALSE && (key == A_ID || key == A_FORM || key == A_DISABLED) { return false; }
    // Policies have a say in styles.
    if key == A_STYLE && es.realms[w.realm].attr_guard { return false; }
    if attribute_watched(es, w, n, key) { return false; }
    if follow == FOLLOW_CONTROL && (kept || !any_value_fits(es, n, key, if !gone && value.k == VK_STR { value.r } else { -1 })) { return false; }
    if gone {
        attr_drop(es, n, 0, key);
    } else {
        let text: i64 = if value.k == VK_STR { value.r } else if value.k == VK_NUM { num_to_str(es, value.n) } else if value.k == VK_NULL { atom(es, "null") }
            else if value.k == VK_UNDEF { atom(es, "undefined") } else if truthy(es, value) { atom(es, "true") } else { atom(es, "false") };
        if op == 43 { attr_put(es, n, key, text, 0, key); } else { attr_set(es, n, key, text); }
    }
    if follow == FOLLOW_CONTROL {
        let was: i64 = es.nodes[n].state as i64;
        let now = (was | NS_CONSTRAINTS) & ~NS_INVALID;
        if now != was {
            es.nodes[n].state = now as! u16;
            touch_control(es, n, was ^ now, false);
        }
    }
    es.stack[base - 2] = v_undef();
    es.sp = base - 1;
    return true;
}
// The same question as childrenWatched() in web/2-dom.js.
fn children_watched(es: const Es&, w: const OwnWindow&, n: i64) -> bool {
    let flags = es.els[w.ws + 7];
    if flags >= PV_TAG { return true; }
    return ((val_unpack(flags).n as! i64) & 4) != 0 && node_watched(es, n);
}
// Places in domWatch (web/5-window.js) with what computed styles are made of.
const WATCH_MOTION: i64 = 9;
const WATCH_STYLE_PROTO: i64 = 10;
const WATCH_STYLE_PROXY: i64 = 11;
const WATCH_STYLE_OF: i64 = 12;
const WATCH_STYLE_PART: i64 = 16; // then 'before' and 'after'
const WATCH_STYLES: i64 = 28;
// Computed styles. What getComputedStyle returns is a proxy of the prelude's
// (styleProxy in web/2-c-css-style.js). Its target says which element it is of,
// and gets the rest of its data once something asks the JavaScript.
fn style_leaf(es: Es&, op: i64, base: i64, argc: i64) -> bool {
    let this = es.stack[base - 1];
    let a0 = arg(es, base, argc, 0);
    if op == 35 { // getPropertyValue
        if this.k != VK_OBJ || a0.k != VK_STR || es.objs[this.r].cls != OC_PROXY { return false; }
        var r: i64 = 0;
        var w: i64 = -1;
        if es.realms.len == 1 {
            w = watch_values(es, es.dom_watch);
        } else {
            let hp: i64 = es.objs[this.r].b;
            if hp < 0 || hp >= es.objs.len { return false; }
            r = if es.objs[hp].owner_realm >= 0 { es.objs[hp].owner_realm } else { 0 };
            if r < 0 || r >= es.realms.len || es.realms[r].gone || es.realms[r].retired { return false; }
            w = window_watch(es, r);
        }
        if w < 0 { return false; }
        let v, known = computed_of(es, w, r, this.r, a0, true);
        if !known { return false; }
        es.stack[base - 2] = v;
        es.sp = base - 1;
        return true;
    }
    var r: i64 = 0;
    var w: i64 = -1;
    if es.realms.len == 1 {
        w = watch_values(es, es.dom_watch);
    } else {
        let cf = es.stack[base - 2];
        if cf.k == VK_OBJ && es.objs[cf.r].cls == OC_FUNC {
            r = world_realm(fn_world(es.objs[cf.r].pv));
        } else {
            r = builtin_world(es);
        }
        if r < 0 || r >= es.realms.len || es.realms[r].gone || es.realms[r].retired { return false; }
        w = window_watch(es, r);
    }
    if w < 0 { return false; }
    let ok_this = this.k == VK_UNDEF || this.k == VK_NULL ||
        (this.k == VK_OBJ && (this.r == es.realms[r].global ||
            (es.realms[r].window_proxy >= 0 && this.r == es.realms[r].window_proxy) ||
            (es.fp > 0 && world_realm(es.frames[es.fp - 1].world) == r && this.r == realm_this(es, es.frames[es.fp - 1].world))));
    if !ok_this { return false; }
    let n = node_of(es, a0);
    if n < 0 || es.nodes[n].kind != NK_ELEMENT { return false; }
    let pseudo = arg(es, base, argc, 1);
    var part = v_undef();
    if pseudo.k == VK_STR {
        if str_eq_ascii(es, pseudo.r, "::before") || str_eq_ascii(es, pseudo.r, ":before") { part = val_unpack(es.els[w + WATCH_STYLE_PART + 1]); }
        else if str_eq_ascii(es, pseudo.r, "::after") || str_eq_ascii(es, pseudo.r, ":after") { part = val_unpack(es.els[w + WATCH_STYLE_PART + 2]); }
        else if es.strs[pseudo.r].len > 0 { return false; }
    } else if pseudo.k != VK_UNDEF && pseudo.k != VK_NULL { return false; }
    let proto_v = val_unpack(es.els[w + WATCH_STYLE_PROTO]);
    let handler_v = val_unpack(es.els[w + WATCH_STYLE_PROXY]);
    let of_v = val_unpack(es.els[w + WATCH_STYLE_OF]);
    let pk_v = val_unpack(es.els[w + WATCH_STYLE_PART]);
    if proto_v.k != VK_OBJ || handler_v.k != VK_OBJ || of_v.k != VK_SYM || pk_v.k != VK_SYM { return false; }
    let proto = proto_v.r as i64;
    let handler = handler_v.r as i64;
    let element = -(of_v.r as i64) - 1;
    let part_key = -(pk_v.r as i64) - 1;
    let target = obj_new(es, proto, OC_PLAIN);
    es.objs[target].owner_realm = r as i32;
    add_prop(es, target, element, a0, PF_HIDDEN);
    if part.k == VK_STR { add_prop(es, target, part_key, part, PF_HIDDEN); }
    let style = obj_new(es, proto, OC_PROXY);
    es.objs[style].owner_realm = r as i32;
    es.objs[style].a = target;
    es.objs[style].b = handler;
    es.stack[base - 2] = v_obj(style);
    es.sp = base - 1;
    return true;
}
// A property of a computed style that its proxy is asked for.
recursive fn host_style_get(es: Es&, p: i64, key: i64) -> Val, bool {
    if key_is_sym(key) { return v_undef(), false; }
    var r: i64 = 0;
    var w: i64 = -1;
    if es.realms.len == 1 {
        w = watch_values(es, es.dom_watch);
    } else {
        let hp: i64 = es.objs[p].b;
        if hp < 0 || hp >= es.objs.len { return v_undef(), false; }
        r = if es.objs[hp].owner_realm >= 0 { es.objs[hp].owner_realm } else { 0 };
        if r < 0 || r >= es.realms.len || es.realms[r].gone || es.realms[r].retired { return v_undef(), false; }
        w = window_watch(es, r);
    }
    if w < 0 { return v_undef(), false; }
    let handler = val_unpack(es.els[w + WATCH_STYLE_PROXY]);
    if handler.k != VK_OBJ || handler.r != es.objs[p].b { return v_undef(), false; }
    // Its methods, and whatever the page has put in the way.
    var o: i64 = es.objs[p].a;
    while o >= 0 {
        if es.kept_any { o = kept_view(es, o); }
        if es.objs[o].cls != OC_PLAIN { return v_undef(), false; }
        let at = own_prop(es, o, key);
        if at >= 0 { return val_unpack(es.props[at].v), (es.props[at].flags & PF_ACCESSOR) == 0; }
        o = es.objs[o].proto;
    }
    return computed_of(es, w, r, p, v_str(key), false);
}
fn mentions_display(es: Es&, text: i64) -> bool {
    let want = "display";
    var at: i64 = 0;
    for c in str_units(es, text) {
        let low = if c >= 'A' && c <= 'Z' { c + 32 } else { c };
        at = if low == want[at] { at + 1 } else if low == 'd' { 1 } else { 0 };
        if at == want.len { return true; }
    }
    return false;
}
// A value that many elements have, and what has to hold for it (see learnShared
// in web/2-c-css-style.js). False if that isn't so for this element.
recursive fn shared_value(es: Es&, element: Val, n: i64, list: i64) -> Val, bool {
    let no = v_undef();
    if es.objs[list].cls != OC_ARRAY || es.objs[list].el_len < 2 { return no, false; }
    let word = el_get(es, list, 0);
    let of = el_get(es, list, 1);
    if word.k != VK_STR {
        let a, _ = native_layout(es, 1452, element, of, no);
        let b, _ = native_layout(es, 1452, element, el_get(es, list, 2), no);
        return a, str_eq(es, a.r, b.r);
    }
    let said, _ = native_layout(es, 1452, element, if of.k == VK_NULL { v_str(es.css_names[X_DISPLAY]) } else { of }, no);
    if of.k == VK_NUM { if !truthy(es, said) { return no, false; } }
    else if es.strs[said.r].len == 0 { return said, true; }
    else if of.k == VK_STR && !str_eq(es, said.r, word.r) { return no, false; }
    let count = es.objs[list].el_len - 2;
    if count > 0 {
        var names: i64[16] = [0; 16];
        if count > names.len { return no, false; }
        for i in count { names[i] = intern(es, el_get(es, list, i + 2).r); }
        let hit, _ = style_kept(es, es.cvars[..], es.styles[..], es.nodes[n].style, names[0..count], false, false);
        if hit >= 0 { return no, false; }
    }
    return word, true;
}
// The value of a property of a computed style, by its name in CSS or, unless
// `css`, in script. False leaves it to the JavaScript. The prelude lists in
// domWatch which names it answers with what layout says, see `direct` there.
recursive fn computed_of(es: Es&, w: i64, r: i64, p: i64, name: Val, css: bool) -> Val, bool {
    let no = v_undef();
    if es.objs[p].cls != OC_PROXY || es.objs[p].b != val_unpack(es.els[w + WATCH_STYLE_PROXY]).r { return no, false; }
    let names = val_unpack(es.els[w + WATCH_STYLES]);
    if names.k != VK_OBJ { return no, false; }
    let e = map_find(es, es.objs[names.r].a, name);
    if e < 0 { return no, false; }
    let prop = val_unpack(es.mapents[e].v);
    // Some names are as scripts write them, like backgroundColor.
    if css { for c in str_units(es, name.r) { if c >= 'A' as u16 && c <= 'Z' as u16 { return no, false; } } }
    let target: i64 = es.objs[p].a;
    let of = own_prop(es, target, -(val_unpack(es.els[w + WATCH_STYLE_OF]).r as i64) - 1);
    if of < 0 { return no, false; }
    let element = val_unpack(es.props[of].v);
    let n = node_of(es, element);
    if n < 0 { return no, false; }
    let outer = node_outer_root(es, n);
    let connected = es.nodes[outer].kind == NK_DOCUMENT;
    if connected {
        if es.realms.len > 1 {
            let hit = es.doc_realm.get(outer);
            if !hit { return no, false; }
            let er: i64 = hit;
            if er < 0 || er >= es.realms.len || es.realms[er].gone || es.realms[er].retired || er != r { return no, false; }
            sync_frame_layout(es, er);
            show_realm(es, er);
        }
    } else if es.realms.len > 1 && !wrapper_of(es, w, element.r) {
        return no, false;
    }
    // Animations may have to start or go on first, see motionCheck.
    let seen = val_unpack(es.els[w + WATCH_MOTION]);
    let cur_ver = max(es.render_all, es.render_tree);
    if seen.k != VK_NUM || seen.n != cur_ver { return no, false; }
    if !connected { return v_str(A_EMPTY), true; }
    let id = if prop.k == VK_STR { dict_or(es.css_ids, intern(es, prop.r), -1) } else { -1 };
    let part = own_prop(es, target, -(val_unpack(es.els[w + WATCH_STYLE_PART]).r as i64) - 1);
    if part >= 0 {
        // Few elements have the pseudo-element that a script asks about.
        let asked = if id == X_CONTENT { prop } else { v_str(es.css_names[X_DISPLAY]) };
        let said, _ = native_layout(es, 1452, element, asked, val_unpack(es.props[part].v));
        return said, es.strs[said.r].len == 0 || said.r as i64 == W_NONE && id == X_CONTENT;
    }
    if prop.k == VK_OBJ { return shared_value(es, element, n, prop.r); }
    let value, _ = native_layout(es, 1452, element, prop, no);
    let text: i64 = value.r;
    if es.strs[text].len == 0 { return value, true; }
    if id == X_DISPLAY || id == X_CURSOR || id == X_CONTENT {
        // Layout keeps less than all of some values. Others say what they mean.
        let st: i64 = es.nodes[n].style;
        if sv(es, st, id).k != CV_KW || str_units(es, text)[0] == '-' { return no, false; }
        if id == X_DISPLAY {
            let own_text = attr_get(es, n, atom(es, "style"));
            if es.nodes[n].ns == 2 || own_text >= 0 && mentions_display(es, own_text) { return no, false; }
            let written: i64[2] = [es.css_names[X_DISPLAY] as i64, atom(es, "all")];
            let hit, _ = style_kept(es, es.cvars[..], es.styles[..], st, written[..], false, false);
            if hit >= 0 { return no, false; }
        }
        return value, true;
    }
    for c in str_units(es, text) { if c == '%' { return no, false; } }
    return value, !str_starts_ascii(es, text, "calc-size(");
}
// The document of a node that isn't one, or -1 if only docOf in web/2-dom.js can tell.
fn document_of(es: Es&, n: i64) -> i64 {
    let root = node_root(es, n);
    if es.nodes[root].kind == NK_DOCUMENT { return root; }
    // Templates and shadow trees have a host to ask, and nodes
    // of other documents a note at the root of their tree.
    let w = es.nodes[root].wrap;
    if es.nodes[root].kind == NK_FRAGMENT ||
        (w >= 0 && (es.objs[w].count != 0 || es.objs[w].seed_idx >= 0)) { return -1; }
    if es.realms.len == 1 { return es.doc; }
    if w < 0 { return -1; }
    let wp: i64 = es.objs[w].proto;
    if wp < 0 || wp >= es.objs.len { return -1; }
    let dr: i64 = if es.objs[wp].owner_realm >= 0 { es.objs[wp].owner_realm } else { 0 };
    if dr < 0 || dr >= es.realms.len || es.realms[dr].gone || es.realms[dr].retired { return -1; }
    let ws = window_watch(es, dr);
    if ws < 0 || !wrapper_of(es, ws, w) { return -1; }
    return if dr == es.shown { es.doc } else { es.realms[dr].doc };
}
// What scripts ask nodes about themselves, by the order of the members in
// 5-window.js from Document's head on.
const LEAF_HEAD: i64 = 44;
fn question_leaf(es: Es&, question: i64, base: i64, argc: i64) -> bool {
    let n = node_of(es, es.stack[base - 1]);
    if n < 0 { return false; }
    let kind = es.nodes[n].kind;
    var r = v_null();
    match question {
        0 => { // head
            if kind != NK_DOCUMENT { return false; }
            var e = es.nodes[n].first;
            while e >= 0 && es.nodes[e].kind != NK_ELEMENT { e = es.nodes[e].next; }
            if e >= 0 && es.nodes[e].ns == 0 && es.nodes[e].name == A_HTML {
                let head = atom(es, "head");
                e = es.nodes[e].first;
                while e >= 0 && !(es.nodes[e].kind == NK_ELEMENT && es.nodes[e].ns == 0 && es.nodes[e].name == head) { e = es.nodes[e].next; }
                if e >= 0 { r = v_node(es, e); }
            }
        },
        1 => { // contains
            let o = arg(es, base, argc, 0);
            if o.k == VK_NULL { r = v_bool(false); }
            else {
                let c = node_of(es, o);
                if c < 0 { return false; }
                r = v_bool(node_contains(es, n, c));
            }
        },
        2, 3 => { // nodeValue, textContent
            var t = n;
            if question == 3 && (kind == NK_ELEMENT || kind == NK_FRAGMENT) {
                t = es.nodes[n].first;
                if t < 0 {
                    r = v_str(A_EMPTY);
                } else if es.nodes[t].next >= 0 || !is_text(es.nodes[t].kind) {
                    let start = es.units.len;
                    es.text_full = false;
                    var c = node_next(es, n, n);
                    while c >= 0 {
                        if is_text(es.nodes[c].kind) { units_add(es, es.nodes[c].data); }
                        c = node_next(es, c, n);
                    }
                    // The getter does it again and throws.
                    if es.text_full { es.text_full = false; es.units.resize(start); return false; }
                    r = v_str(if es.units.len == start { A_EMPTY } else { js_tail(es, start) });
                    t = -1;
                }
            } else if kind != NK_TEXT && kind != NK_COMMENT {
                if kind != NK_ELEMENT && kind != NK_FRAGMENT && kind != NK_DOCUMENT && kind != NK_DOCTYPE { return false; }
                t = -1;
            }
            if t >= 0 { r = v_str(es.nodes[t].data); }
        },
        4, 5 => { // matches, closest
            let v = arg(es, base, argc, 0);
            // Class names fold in quirks mode, and each document has its own.
            if kind != NK_ELEMENT || v.k != VK_STR { return false; }
            let doc = document_of(es, n);
            if doc < 0 { return false; }
            if es.realms.len == 1 {
                if doc != es.doc { return false; }
            } else {
                let hit = es.doc_realm.get(doc);
                if !hit { return false; }
                let dr: i64 = hit;
                if dr < 0 || dr >= es.realms.len || es.realms[dr].gone || es.realms[dr].retired { return false; }
                let rdoc = if dr == es.shown { es.doc } else { es.realms[dr].doc };
                if rdoc != doc { return false; }
                show_realm(es, dr);
            }
            let l = sel_compile(es, v.r);
            if l < 0 { return false; }
            if question == 4 { r = v_bool(sel_list_match(es, n, l, n)); }
            else {
                var c = n;
                while c >= 0 && es.nodes[c].kind == NK_ELEMENT && !sel_list_match(es, c, l, n) { c = es.nodes[c].parent; }
                if c >= 0 && es.nodes[c].kind == NK_ELEMENT { r = v_node(es, c); }
            }
        },
        6 => { // assignedSlot
            if kind != NK_ELEMENT { return false; }
            let p = es.nodes[n].parent;
            if p >= 0 && nd_shadow(es, p) >= 0 { return false; }
        },
        7, 8 => { // scrollTop, scrollLeft
            if kind != NK_ELEMENT { return false; }
            if !node_connected(es, n) {
                r = v_num(0.0);
            } else {
                if es.realms.len > 1 {
                    let outer = node_outer_root(es, n);
                    let hit = es.doc_realm.get(outer);
                    if !hit { return false; }
                    let dr: i64 = hit;
                    if dr < 0 || dr >= es.realms.len || es.realms[dr].gone || es.realms[dr].retired { return false; }
                    sync_frame_layout(es, dr);
                    show_realm(es, dr);
                }
                r = v_num(scrolled_by(es, n, question == 7));
            }
        },
        9 => { // checkVisibility without options
            let o = arg(es, base, argc, 0);
            if kind != NK_ELEMENT || o.k != VK_UNDEF && o.k != VK_NULL { return false; }
            if !node_connected(es, n) {
                r = v_bool(false);
            } else {
                if es.realms.len > 1 {
                    let outer = node_outer_root(es, n);
                    let hit = es.doc_realm.get(outer);
                    if !hit { return false; }
                    let dr: i64 = hit;
                    if dr < 0 || dr >= es.realms.len || es.realms[dr].gone || es.realms[dr].retired { return false; }
                    sync_frame_layout(es, dr);
                    show_realm(es, dr);
                }
                let shown = shows_boxes(es, n);
                if shown < 0 { return false; }
                r = v_bool(shown == 1);
            }
        },
        _ => { return false; },
    }
    es.stack[base - 2] = r;
    es.sp = base - 1;
    return true;
}
// Negative snapshot owners use the document version. Preserve the list
// brand independently of any changes to the proxy target's prototype.
const LIST_ATTRIBUTES: i64 = -3;

// Only original prelude templates can reach this tier. Method lookup and
// argument evaluation have already run. A guard miss resumes at the JS
// entry point without invoking any getter or mutating the tree.
fn host_leaf(es: Es&, op: i64, base: i64, argc: i64) -> bool {
    // The usual property lookup selected the original getter. A proxy,
    // a live list, or an arbitrary receiver must still run the JS body.
    if op == 4 || op == 5 {
        let v = es.stack[base - 1];
        if v.k != VK_OBJ { return false; }
        let o = v.r;
        let cls = es.objs[o].cls;
        if op == 4 && cls == OC_ARGUMENTS && es.objs[o].d == 1 {
            es.stack[base - 2] = v_int(es.objs[o].el_len);
            es.sp = base - 1;
            return true;
        }
        if cls == OC_PROXY {
            let items = live_snapshot(es, o);
            let target = es.objs[o].a;
            if items >= 0 && target >= 0 && target < es.objs.len {
                var ws: i64 = -1;
                if es.realms.len == 1 {
                    let dw = es.dom_watch;
                    if dw >= 0 && es.objs[dw].el_len > 15 && es.objs[dw].el_cap > 15 {
                        ws = es.objs[dw].el_start;
                    }
                } else {
                    let tp: i64 = es.objs[target].proto;
                    if tp >= 0 && tp < es.objs.len {
                        let r: i64 = if es.objs[tp].owner_realm >= 0 { es.objs[tp].owner_realm } else { 0 };
                        if r >= 0 && r < es.realms.len && !es.realms[r].gone && !es.realms[r].retired {
                            ws = window_watch(es, r);
                        }
                    }
                }
                if ws >= 0 {
                    let pu = es.els[ws + (if op == 4 { 14 } else { 15 })];
                    if pu >= PV_TAG && ((pu >> 32) & 0xFFFF) == VK_OBJ && es.objs[target].proto == pv_r(pu) {
                        es.stack[base - 2] = v_int(es.objs[items].el_len);
                        es.sp = base - 1;
                        return true;
                    }
                }
            }
        }
        return false;
    }
    if op == 39 || op == 40 { // NamedNodeMap.prototype.length / DOMTokenList.prototype.length
        let v = es.stack[base - 1];
        let brand = if op == 39 { LIST_ATTRIBUTES } else { LIST_TOKENS };
        if v.k == VK_OBJ && es.objs[v.r].cls == OC_PROXY && es.objs[v.r].c == brand {
            let items = live_snapshot(es, v.r);
            if items >= 0 {
                es.stack[base - 2] = v_int(es.objs[items].el_len);
                es.sp = base - 1;
                return true;
            }
        }
        return false;
    }
    if op == 9 { // TypedArray.prototype.length
        let v = es.stack[base - 1];
        if v.k != VK_OBJ || es.objs[v.r].cls != OC_HOST { return false; }
        es.stack[base - 2] = v_int(typed_len(es, v.r));
        es.sp = base - 1;
        return true;
    }
    if op == 10 {
        let n = node_of(es, es.stack[base - 1]);
        if n < 0 { return false; }
        let f = es.nodes[n].first;
        es.stack[base - 2] = if f >= 0 { v_node(es, f) } else { v_null() };
        es.sp = base - 1;
        return true;
    }
    if op == 38 || op == 41 { return node_leaf(es, op, base, argc); }
    if op >= 11 && op <= 16 {
        let n = node_of(es, es.stack[base - 1]);
        if n < 0 { return false; }
        if op == 11 {
            es.stack[base - 2] = v_int(es.nodes[n].kind as i64);
        } else if op == 12 {
            let nx = es.nodes[n].next;
            es.stack[base - 2] = if nx >= 0 { v_node(es, nx) } else { v_null() };
        } else if op == 13 {
            let pa = es.nodes[n].parent;
            es.stack[base - 2] = if pa >= 0 { v_node(es, pa) } else { v_null() };
        } else if op == 14 {
            let la = es.nodes[n].last;
            es.stack[base - 2] = if la >= 0 { v_node(es, la) } else { v_null() };
        } else if op == 15 {
            let pv = es.nodes[n].prev;
            es.stack[base - 2] = if pv >= 0 { v_node(es, pv) } else { v_null() };
        } else {
            if es.nodes[n].kind != NK_ELEMENT || nd_shadow(es, n) >= 0 { return false; }
            es.stack[base - 2] = v_null();
        }
        es.sp = base - 1;
        return true;
    }
    if op == 17 || op == 18 {
        let v = es.stack[base - 1];
        if v.k != VK_OBJ || es.objs[v.r].cls != OC_NODE { return false; }
        let n = node_of(es, v);
        if n < 0 { return false; }
        let k = es.nodes[n].kind;
        if op == 17 && (k == NK_TEXT || k == NK_COMMENT || k == NK_DOCUMENT || k == NK_DOCTYPE || k == NK_FRAGMENT) {
            es.stack[base - 2] = v_str(es.nodes[n].name);
            es.sp = base - 1;
            return true;
        }
        if k == NK_ELEMENT {
            var ws: i64 = -1;
            if es.realms.len == 1 || (!es.realms[0].gone && !es.realms[0].retired) {
                let dw = es.dom_watch;
                if dw >= 0 && es.objs[dw].el_len >= 7 && es.objs[dw].el_cap >= 7 {
                    ws = es.objs[dw].el_start;
                }
            } else {
                let r = builtin_world(es);
                if r >= 0 && r < es.realms.len && !es.realms[r].gone && !es.realms[r].retired {
                    ws = window_watch(es, r);
                }
            }
            var no_sym = ws >= 0 && es.els[ws + 6] == PV_FALSE;
            if !no_sym && es.objs[v.r].seed_idx < 0 {
                if es.objs[v.r].count == 0 {
                    no_sym = true;
                } else if !es.objs[v.r].indexed && es.objs[v.r].shape == -1 && es.objs[v.r].count <= 8 {
                    no_sym = true;
                    var pp: i64 = es.objs[v.r].first;
                    while pp >= 0 {
                        if es.props[pp].key < 0 { no_sym = false; break; }
                        pp = es.props[pp].next;
                    }
                }
                if !no_sym {
                    let psym = es.hidden_syms.get(atom(es, "prefix"));
                    if !psym { no_sym = true; }
                    else { no_sym = own_prop(es, v.r, key_sym(psym)) < 0; }
                }
            }
            if no_sym {
                if es.nodes[n].ns != 0 {
                    es.stack[base - 2] = v_str(es.nodes[n].name);
                    es.sp = base - 1;
                    return true;
                }
                if tag_folds(es, n) {
                    let nm = es.nodes[n].name;
                    let s = es.strs[nm];
                    var all_ascii = true;
                    if s.len <= 64 {
                        var sb: u8[64] = [0; 64];
                        for i in s.len {
                            let c = es.units[s.start + i] as i64;
                            if c >= 128 { all_ascii = false; break; }
                            sb[i] = (if c >= 97 && c <= 122 { c - 32 } else { c }) as u8;
                        }
                        if all_ascii {
                            es.stack[base - 2] = v_str(atom(es, sb[..s.len]));
                            es.sp = base - 1;
                            return true;
                        }
                    } else {
                        var ub: u8[>..] = [];
                        for i in s.len {
                            let c = es.units[s.start + i] as i64;
                            if c >= 128 { all_ascii = false; break; }
                            ub.push((if c >= 97 && c <= 122 { c - 32 } else { c }) as u8);
                        }
                        if all_ascii {
                            es.stack[base - 2] = v_str(atom(es, ub[..]));
                            es.sp = base - 1;
                            return true;
                        }
                    }
                }
            }
        }
        return false;
    }
    if op == 19 || op == 20 { // Element.prototype.getAttribute / hasAttribute
        let n = node_of(es, es.stack[base - 1]);
        if n < 0 || es.nodes[n].kind != NK_ELEMENT || argc < 1 { return false; }
        let a0 = es.stack[base];
        if a0.k != VK_STR { return false; }
        if es.nodes[n].attr < 0 {
            es.stack[base - 2] = if op == 19 { v_null() } else { v_bool(false) };
            es.sp = base - 1;
            return true;
        }
        var lookup: i64 = a0.r;
        let s0 = es.strs[lookup];
        var has_upper = false;
        for i in s0.len {
            let ch = es.units[s0.start + i];
            if ch >= 'A' && ch <= 'Z' { has_upper = true; break; }
        }
        if has_upper {
            if es.nodes[n].ns == 0 {
                // Only the names in HTML documents are lower-cased.
                if es.has_xml_docs { return false; }
                lookup = web_lower(es, lookup);
            }
        }
        let kat = es.strs[lookup].atom;
        var at: i64 = es.nodes[n].attr;
        if kat >= 0 {
            while at >= 0 {
                if es.attrs[at].name == kat {
                    let av = es.attrs[at].val;
                    es.stack[base - 2] = if op == 19 { if av < 0 { v_null() } else { v_str(av) } } else { v_bool(true) };
                    es.sp = base - 1;
                    return true;
                }
                at = es.attrs[at].next;
            }
        } else {
            while at >= 0 {
                if str_eq(es, es.attrs[at].name, lookup) {
                    let av = es.attrs[at].val;
                    es.stack[base - 2] = if op == 19 { if av < 0 { v_null() } else { v_str(av) } } else { v_bool(true) };
                    es.sp = base - 1;
                    return true;
                }
                at = es.attrs[at].next;
            }
        }
        es.stack[base - 2] = if op == 19 { v_null() } else { v_bool(false) };
        es.sp = base - 1;
        return true;
    }
    if op >= 21 && op <= 33 {
        let n = node_of(es, es.stack[base - 1]);
        if n < 0 { return false; }
        if op == 21 { // parentElement
            let pa = es.nodes[n].parent;
            es.stack[base - 2] = if pa >= 0 && es.nodes[pa].kind == NK_ELEMENT { v_node(es, pa) } else { v_null() };
        } else if op == 22 { // localName
            if es.nodes[n].kind != NK_ELEMENT { return false; }
            es.stack[base - 2] = v_str(es.nodes[n].name);
        } else if op == 23 { // isConnected
            es.stack[base - 2] = v_bool(node_connected(es, n));
        } else if op == 24 { // hasChildNodes
            es.stack[base - 2] = v_bool(es.nodes[n].first >= 0);
        } else if op == 25 || op == 26 { // id / className getter
            if es.nodes[n].kind != NK_ELEMENT { return false; }
            let av = attr_get(es, n, if op == 25 { A_ID } else { A_CLASS });
            es.stack[base - 2] = v_str(if av >= 0 { av } else { A_EMPTY });
        } else if op >= 27 && op <= 31 { // firstElementChild..childElementCount
            let w = callee_window(es, op, base);
            if w.ws < 0 { return false; }
            let kind = es.nodes[n].kind;
            var slot = WATCH_PARENT_GETTERS;
            if op == 29 || op == 30 {
                slot = WATCH_SIBLING_GETTERS + op - 29;
                if is_text(kind) || kind == NK_COMMENT || kind == 7 { slot += 2; }
                else if kind != NK_ELEMENT { return false; }
            } else {
                if kind == NK_DOCUMENT { slot += 3; }
                else if kind == NK_FRAGMENT { slot += 6; }
                else if kind != NK_ELEMENT { return false; }
                slot += if op == 31 { 2 } else { op - 27 };
            }
            if es.els[w.ws + slot] != val_pack(es.stack[base - 2]) { return false; }
            if op != 31 {
                var c: i64 = -1;
                if op == 27 { c = next_el(es, es.nodes[n].first); }
                if op == 28 { c = prev_el(es, es.nodes[n].last); }
                if op == 29 { c = next_el(es, es.nodes[n].next); }
                if op == 30 { c = prev_el(es, es.nodes[n].prev); }
                es.stack[base - 2] = if c >= 0 { v_node(es, c) } else { v_null() };
            } else {
                var cnt: i64 = 0;
                var c = es.nodes[n].first;
                while c >= 0 { if es.nodes[c].kind == NK_ELEMENT { cnt += 1; } c = es.nodes[c].next; }
                es.stack[base - 2] = v_int(cnt);
            }
        } else if op == 32 { // Document.prototype.documentElement
            if es.nodes[n].kind != NK_DOCUMENT { return false; }
            var c = es.nodes[n].first;
            while c >= 0 && es.nodes[c].kind != NK_ELEMENT { c = es.nodes[c].next; }
            es.stack[base - 2] = if c >= 0 { v_node(es, c) } else { v_null() };
        } else { // op == 33: Document.prototype.body
            if es.nodes[n].kind != NK_DOCUMENT { return false; }
            var h = es.nodes[n].first;
            while h >= 0 && es.nodes[h].kind != NK_ELEMENT { h = es.nodes[h].next; }
            var res = v_null();
            if h >= 0 && es.nodes[h].ns == 0 && es.nodes[h].name == A_HTML {
                var c = es.nodes[h].first;
                while c >= 0 {
                    if es.nodes[c].kind == NK_ELEMENT && es.nodes[c].ns == 0 {
                        let cn = es.nodes[c].name;
                        if cn == A_BODY || (es.strs[cn].len == 8 && str_eq_ascii(es, cn, "frameset")) {
                            res = v_node(es, c); break;
                        }
                    }
                    c = es.nodes[c].next;
                }
            }
            es.stack[base - 2] = res;
        }
        es.sp = base - 1;
        return true;
    }
    if op == 36 { // Node.prototype.childNodes (cached fast path)
        let v = es.stack[base - 1];
        if node_of(es, v) < 0 { return false; }
        let dw = es.dom_watch;
        if dw >= 0 && es.objs[dw].el_len > 19 && es.objs[dw].el_cap > 19 {
            let sym_u = es.els[(es.objs[dw].el_start as i64) + 19];
            if sym_u >= PV_TAG && ((sym_u >> 32) & 0xFFFF) == VK_SYM {
                let cp = own_prop(es, v.r, key_sym(pv_r(sym_u)));
                if cp >= 0 && (es.props[cp].flags & PF_ACCESSOR) == 0 {
                    let co_u = es.props[cp].v;
                    if co_u >= PV_TAG && ((co_u >> 32) & 0xFFFF) == VK_OBJ {
                        let co: i64 = pv_r(co_u);
                        if es.objs[co].cls == OC_PLAIN && es.objs[co].seed_idx < 0 {
                            var pp: i64 = es.objs[co].first;
                            while pp >= 0 {
                                if (es.props[pp].flags & (PF_DELETED | PF_ACCESSOR)) == 0 && str_eq_ascii(es, es.props[pp].key, "childNodes") {
                                    let cv = es.props[pp].v;
                                    if cv >= PV_TAG && ((cv >> 32) & 0xFFFF) == VK_OBJ {
                                        es.stack[base - 2] = val_unpack(cv);
                                        es.sp = base - 1;
                                        return true;
                                    }
                                    return false;
                                }
                                pp = es.props[pp].next;
                            }
                        }
                    }
                }
            }
        }
        return false;
    }
    if op == 37 { // Node.prototype.ownerDocument
        let n = node_of(es, es.stack[base - 1]);
        if n < 0 { return false; }
        if es.nodes[n].kind == NK_DOCUMENT {
            es.stack[base - 2] = v_null();
            es.sp = base - 1;
            return true;
        }
        let w = callee_window(es, op, base);
        if w.ws < 0 || es.nodes[n].kind == 2 || es.realms.len > 1 && !wrapper_of(es, w.ws, es.stack[base - 1].r) ||
            !own_root(es, w, node_root(es, n)) { return false; }
        es.stack[base - 2] = v_node(es, w.doc);
        es.sp = base - 1;
        return true;
    }
    if op == 34 || op == 35 { return style_leaf(es, op, base, argc); }
    if op >= LEAF_HEAD { return question_leaf(es, op - LEAF_HEAD, base, argc); }
    if op == 9 || op >= 19 && op != 42 && op != 43 { return false; } // guarded in scan_items, host_get, or JS prelude
    let w = callee_window(es, op, base);
    let parent = node_of(es, es.stack[base - 1]);
    if w.ws < 0 || parent < 0 { return false; }
    // This has the window of the caller. For a node from another one, the
    // prelude of that one has to do it.
    if es.realms.len > 1 && !wrapper_of(es, w.ws, es.stack[base - 1].r) { return false; }
    if op >= 6 && op <= 8 || op == 42 || op == 43 { return simple_attribute(es, op, base, argc, parent, w); }
    let v = arg(es, base, argc, 0);
    var result = v_undef();
    if op == 0 {
        if es.realms[w.realm].trace_nodes > 0 || (es.realm >= 0 && es.realm < es.realms.len && es.realms[es.realm].trace_nodes > 0) { return false; }
        if parent != w.doc || (es.nodes[w.doc].state & (NS_XML_DOC as u16)) != 0 || v.k != VK_STR || arg(es, base, argc, 1).k != VK_UNDEF || !ordinary_tag(es, v.r) { return false; }
        let global = es.realms[w.realm].global;
        var d: i64 = es.dom_doc_prop;
        if es.dom_doc_ver != es.proto_ver || es.dom_doc_global != global || d < 0 || es.props[d].key != es.dom_document || (es.props[d].flags & PF_DELETED) != 0 {
            mark_proto(es, global);
            d = own_prop(es, global, es.dom_document);
            if d < 0 { return false; }
            es.dom_doc_global = global;
            es.dom_doc_prop = d as i32;
            es.dom_doc_ver = es.proto_ver;
        }
        if (es.props[d].flags & PF_ACCESSOR) != 0 {
            let g = es.accessors[prop_access(es.props[d])].getter;
            if es.dom_doc_getter < 0 || g < 0 || es.objs[g].cls != OC_FUNC || es.objs[g].a != es.dom_doc_getter as i64 { return false; }
        } else {
            let dv = es.props[d].v;
            if dv < PV_TAG || ((dv >> 32) & 0xFFFF) != VK_OBJ || es.objs[pv_r(dv)].cls != OC_NODE || es.objs[pv_r(dv)].a != parent { return false; }
        }
        var name: i64 = v.r;
        if es.strs[name].atom != name {
            text_escape(es, v);
            name = intern(es, name);
        }
        // A fresh node has no document ancestor. The interpreter frame can
        // belong to the parent of the JIT caller, so use the verified document.
        let n = node_new(es, NK_ELEMENT, name);
        result = v_obj(new_node_wrapper(es, n, w.realm));
    } else {
        // The prelude has records to make for observers that can hear of this.
        if !watched_none(es, w, 0) && children_watched(es, w, parent) { return false; }
        if op == 1 {
            let child = node_of(es, v);
            // A fragment tells its own observers that it is empty.
            if child >= 0 && es.nodes[child].kind == NK_FRAGMENT && children_watched(es, w, child) { return false; }
            if !try_append(es, w, parent, child) { return false; }
            result = v;
        } else if op == 2 {
            if !append_batch(es, w, parent, -1, base, argc) { return false; }
        } else if !initial_text(es, w, parent, v) { return false; }
    }
    es.stack[base - 2] = result;
    es.sp = base - 1;
    return true;
}
// A plain, padded Base64 raster can go straight into the decoder.
// Return false for any other syntax so the general data URL parser
// handles whitespace, missing padding and errors.
fn image_base64(es: Es&, text: i64) -> bool {
    let n = es.strs[text].len;
    if n == 0 || n % 4 != 0 { return false; }
    var acc: i64 = 0;
    var bits: i64 = 0;
    for i in n {
        let c = unit_at(es, text, i);
        var d: i64 = 0;
        if c >= 65 && c <= 90 { d = c - 65; }
        else if c >= 97 && c <= 122 { d = c - 71; }
        else if c >= 48 && c <= 57 { d = c + 4; }
        else if c == 43 { d = 62; }
        else if c == 47 { d = 63; }
        else if c == 61 { return i == n - 1 || (i == n - 2 && unit_at(es, text, i+1) == 61); }
        else { return false; }
        acc = ((acc & 255) << 6) | d;
        bits += 6;
        if bits >= 8 { bits -= 8; es.isrc.push(((acc >> bits) & 255) as! u8); }
    }
    return true;
}
// A binding that can save a raw string ID in an untraced native record
// must promote its inputs. Reading a node, copying JS values into a list,
// consuming drawing data or sending a CDP reply has no such side effect.
fn native_text_inputs(es: Es&, id: i64, ab: i64, argc: i64) {
    match id {
        1429, 1438, 1453, 1576, 1578, 1619, 1620, 1622 => { return; }, // connected, isNode, metrics, zoom, walkNext, animStyles, typed bulk
        1486, 1487, 1497, 1498 => { return; }, // list, count, CDP promise replies
        1400, 1510, 1564, 1611 => { return; }, // wrappers and traced prototypes
        1430, 1431, 1433, 1434, 1435, 1436, 1439, 1442 => { return; }, // node reads, focus and state
        1423 => { return; }, // the parser copies all that it keeps of its source
        1424, 1425, 1444, 1689 => { return; }, // source traced with the compiled selector
        1414, 1482 => { return; }, // attribute lookups keep only the canonical name
        1411, 1583 => { return; }, // gc_text traces text nodes and layout boxes
        1432 => { return; }, // gc_text traces a node's value and the addresses of its style sheet
        1441, 1473 => { return; }, // source copied into the compiler, URL traced by srcs
        1446, 1448 => { return; }, // parser returns its unread input to the JS caller
        1440, 1443, 1605 => { return; }, // synchronous post, traced hooks and queued callbacks
        1507 => { return; }, // realm reads only numeric dimensions, zoom and visibility
        1543, 1556, 1557, 1558 => { return; }, // Wasm instance and memory owners are traced objects, never raw strings
        1450, 1451, 1454, 1455, 1458, 1529, 1850 => { return; }, // geometry and text reads
        1579, 1582, 1587, 1588, 1590, 1591, 1592, 1593, 1596, 1599, 1600, 1612, 1626, 1627, 1628, 1629, 1630, 1631, 1632, 1633, 1634, 1635, 1636, 1637, 1638, 1639, 1654 => { return; }, // append and prelude setup
        1740, 1810 => { return; }, // offsetSkip, holdDrawing
        1741, 1742, 1743, 1744, 2140 => { return; }, // paths of events, watched nodes, compared styles
        1750 => { return; }, // looks a name up
        1477 => { return; }, // gc_text traces each active animation overlay
        1585, 1603, 1704, 1710, 2411 => { return; }, // asciiLower, hasName, isProxy, cssSeek, brandOf only read the input
        1462, 1463, 1474, 1531, 1594, 1595, 1597, 1598 => { return; }, // UTF-8 conversion, image decode, draw
        1711, 1714, 1715, 1716, 1717, 1718, 1719, 1720, 1721, 1722, 1723, 1724, 1725, 1726, 1727, 1728, 1729, 1730, 1731, 1732, 1733, 1851, 1852, 2160, 2161, 2162, 2163, 2164, 2165, 2166, 2167, 2168 => { return; }, // where a function was written, filters on a bitmap, a drawing on one
        _ => {},
    }
    // The node accessors take an opaque node wrapper first.
    let first = if (id >= 1402 && id <= 1422) || id == 1424 || id == 1425 || id == 1427 { 1 } else { 0 };
    for i in first..argc {
        let v = es.stack[ab+i];
        if v.k == VK_OBJ && es.objs[v.r].cls == OC_NODE { continue; }
        // The collector traces the values of attributes.
        if (id == 1415 && i >= 2 || id == 1488 && i == 2) && v.k == VK_STR { continue; }
        text_escape(es, v);
    }
}
fn doc_has_no_author_styles_or_media(es: const Es&) -> bool {
    if es.style_ver >= 0 || es.adopted >= 0 || es.sheet_parts.len > 0 ||
        es.inline_count > 0 || es.use_nodes.len > 0 || es.vts.len > 0 ||
        es.cssi.len > 0 || es.css_motion || es.css_moving.len > 0 ||
        es.css_moves.len > 0 || es.anim_new.len > 0 || es.reg_js.len > 0 ||
        es.shadow_sheets.count > 0 || es.doc < 0 {
        return false;
    }
    var n = node_next(es, es.doc, es.doc);
    var count: i64 = 0;
    while n >= 0 {
        count += 1;
        if count > 16 { return false; }
        let nd = es.nodes[n];
        if nd.kind == NK_ELEMENT {
            if nd.ns != 0 || nd.name == A_STYLE || nd.name == A_LINK ||
                nd.attr >= 0 || nd.ext >= 0 {
                return false;
            }
        }
        n = node_next(es, n, es.doc);
    }
    return true;
}
fn pending_images(es: Es&, doc: i64) -> Val {
    let l = array_new(es);
    for i in es.cssi.len {
        let c = es.cssi[i];
        if c.how != 0 || c.doc != doc { continue; }
        es.cssi[i].how = 1;
        let o = array_new(es);
        el_push(es, o, v_int(i));
        el_push(es, o, v_str(c.url));
        if c.filter != IMG_PLAIN || c.source >= 0 { el_push(es, o, v_int(c.filter)); }
        if c.source >= 0 { el_push(es, o, v_str(c.source)); }
        el_push(es, l, v_obj(o));
    }
    return v_obj(l);
}
recursive fn native_host(es: Es&, id: i64, f: i64, this: Val, ab: i64, argc: i64, construct: bool, nt: Val) -> Val, bool {
    // Byte bindings copy data or keep traced buffer/prototype references.
    // They never retain raw string IDs, even when passed a JS object.
    if id == 2200 { // digest(bits of SHA-1, 256, 384 or 512, buffer, at, n, proto): a buffer
        let b = arg(es, ab, argc, 1);
        let at = arg(es, ab, argc, 2).n as! i64;
        let n = arg(es, ab, argc, 3).n as! i64;
        let bits = arg(es, ab, argc, 0).n as! i64;
        let size = ks_sha::width(bits);
        if size == 0 || b.k != VK_OBJ || es.objs[b.r].cls != OC_BUFFER || at < 0 || n < 0 || n > es.objs[b.r].b - at {
            return v_undef(), throw_range(es, "Invalid source byte range");
        }
        let from = es.objs[b.r].a + at;
        var sum: u8[64] = [0; 64];
        ks_sha::digest(bits, es.bytes[from..from + n], sum);
        let made = buffer_new(es, size, arg(es, ab, argc, 4).r);
        let to = es.objs[made].a;
        es.bytes[to..to + size].copy_from(sum[..size]);
        return v_obj(made), true;
    }
    if id == 1614 || id == 1621 || id == 1745 || (id >= 1464 && id <= 1472) || id == 1820 || id == 1821 || (id >= 1500 && id <= 1505) { return native_bytes(es, id, ab, argc); }
    if id >= 2401 && id <= 2408 { return native_audio(es, id, ab, argc); }
    if id == 2409 || id == 2410 { return native_film(es, id, ab, argc); }
    if id >= 1790 && id <= 1792 { return native_clone(es, id, ab, argc); }
    if id == 1793 { return set_date_zone(es, ab, argc), true; }
    // Fast early dispatch for hot pure read-only DOM/host primitives that
    // neither retain untracked strings nor depend on es.shown (about_document).
    match id {
        1604 => { return v_int(page_ticks(es)), true; },
        1402 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_int(es.nodes[n].kind), true;
        },
        1403 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_str(es.nodes[n].name), true;
        },
        1404 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_int(es.nodes[n].ns), true;
        },
        1405 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_node(es, es.nodes[n].parent), true;
        },
        1406 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_node(es, es.nodes[n].first), true;
        },
        1407 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_node(es, es.nodes[n].last), true;
        },
        1408 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_node(es, es.nodes[n].next), true;
        },
        1409 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_node(es, es.nodes[n].prev), true;
        },
        1410 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            if es.nodes[n].kind == NK_DOCTYPE { return v_null(), true; }
            return v_str_or_null(es.nodes[n].data), true;
        },
        1414 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            let a1 = arg(es, ab, argc, 1);
            if a1.k == VK_STR {
                if es.nodes[n].attr < 0 { return v_null(), true; }
                let a = es.strs[a1.r].atom;
                let nm = if a >= 0 { a } else { intern(es, a1.r) };
                return v_str_or_null(if argc > 2 { attr_get_ns0(es, n, nm) } else { attr_get(es, n, nm) }), true;
            }
            let nm = intern(es, web_str(es, a1));
            return v_str_or_null(if argc > 2 { attr_get_ns0(es, n, nm) } else { attr_get(es, n, nm) }), true;
        },
        1429 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_bool(node_connected(es, n)), true;
        },
        1430 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_node(es, node_root(es, n)), true;
        },
        1433 => {
            let n = node_of(es, arg(es, ab, argc, 0));
            if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
            return v_int(es.nodes[n].state), true;
        },
        1438 => { return v_bool(node_of(es, arg(es, ab, argc, 0)) >= 0), true; },
        1480 => {
            let a0 = arg(es, ab, argc, 0);
            if a0.k == VK_BOOL && a0.r != 0 { return v_int(es.element_ver), true; }
            return v_int(es.dom_ver), true;
        },
        1585 => {
            let a0 = arg(es, ab, argc, 0);
            if a0.k == VK_STR { return v_str(web_lower(es, a0.r)), true; }
        },
        1712 => {
            let a0 = arg(es, ab, argc, 0);
            let which = if a0.k == VK_NUM { a0.n as! i64 } else { 0 };
            if which == 2 { es.script_from = page_ticks(es); es.script_spent = (es.style_spent << 26) + es.layout_spent; return v_undef(), true; }
            if which == 3 { return v_num((page_ticks(es) - es.script_from) as f64), true; }
            return v_num((if which == 1 { es.spent_before } else if which == 4 { es.script_spent } else { (es.style_spent << 26) + es.layout_spent }) as f64), true;
        },
        1742 => {
            return v_int(next_hearer(es, arg(es, ab, argc, 0).r, arg(es, ab, argc, 1).n as! i64, arg(es, ab, argc, 2).n as! i64, key_sym(arg(es, ab, argc, 3).r), key_sym(arg(es, ab, argc, 4).r))), true;
        },
        _ => {},
    }
    if !text_untracked(es) { native_text_inputs(es, id, ab, argc); }
    let a0 = arg(es, ab, argc, 0);
    if id == 1655 { return v_num(es.gesture_at), true; }
    if id == 1616 && a0.k == VK_NUM {
        let start = es.units.len;
        units_num(es, a0.n);
        return v_str(str_from_tail(es, start)), true;
    }
    if id == 1615 || id == 1617 {
        // Only the prelude can supply a side-effect-free bulk operation.
        let batch = arg(es, ab, argc, 1);
        if a0.k == VK_OBJ && is_callable(es, batch) {
            var key = if id == 1615 { es.sort_key } else { es.number_map_key };
            if key == 0 {
                key = key_sym(es.syms.len);
                es.syms.push(Sym { private_kind: 2 });
                if id == 1615 { es.sort_key = key; }
                else { es.number_map_key = key; }
            }
            put_prop(es, a0.r, key, batch, 0);
        }
        return v_undef(), true;
    }
    // A read of pending image URLs or motion state need not evict
    // another document's current styles. Mutations invalidate styled_ver.
    if id == 1476 || (id == 1515 && a0.k != VK_OBJ) {
        let r = realm_now(es);
        // An explicit getAnimations() must take account of an iframe
        // resize even before the next host viewport notification.
        if id == 1476 && r > 0 && a0.k == VK_BOOL { sync_frame_layout(es, r); }
        if es.realms[r].styled_ver == max(es.render_all, es.realms[r].render_ver) {
            if id == 1476 && !es.css_motion { return v_null(), true; }
            if id == 1515 {
                let doc = if r == es.shown { es.doc } else { es.realms[r].doc };
                // First letters get their styles, and so their images, with their boxes.
                let laid = !es.any_letter || r == es.shown && es.layout_ver == es.dom_ver;
                if laid && !es.css_decode_bytes.contains(doc) { return pending_images(es, doc), true; }
            }
        }
    }
    // Serve read-only queries that do not need es.shown switched before about_document().
    if id == 1687 && a0.k != VK_OBJ { return v_bool(es.any_parts), true; }
    if es.realms.len > 1 && argc == 0 && (id == 1435 || id == 1485) {
        let r = realm_now(es);
        if r != es.shown {
            if id == 1485 { return v_bool(es.realms[r].quirks), true; }
            let foc = es.realms[r].focus;
            if foc < 0 || node_connected(es, foc) { return v_node(es, foc), true; }
        }
    }
    if es.realms.len > 1 && about_document(id) {
        // Serve read-only main-frame viewport/hit/framePoints queries from cached geometry
        // without switching es.shown away from an active child iframe (which wipes its styles/layout).
        if es.shown != 0 && realm_now(es) == 0 {
            if id == 1456 && argc >= 2 {
                let a1 = arg(es, ab, argc, 1);
                if (a1.k == VK_NUM && a1.n == 0.0) || (a1.k == VK_BOOL && !truthy(es, a1) && es.realms[0].sx == 0.0 && es.realms[0].sy == 0.0) {
                    let o = array_new(es);
                    var vw = es.realms[0].vw;
                    var vh = es.realms[0].vh;
                    if a0.k == VK_BOOL && truthy(es, a0) {
                        let z = es.realms[0].frame_zoom;
                        let bias = if z > 1.0 { 0.5 } else { 0.0 };
                        vw = floor((vw * z + bias) / z + 1e-7);
                        vh = floor((vh * z + bias) / z + 1e-7);
                    }
                    el_push(es, o, v_num(vw)); el_push(es, o, v_num(vh));
                    el_push(es, o, v_num(es.realms[0].sx)); el_push(es, o, v_num(es.realms[0].sy));
                    el_push(es, o, v_num(es.realms[0].dpr));
                    return v_obj(o), true;
                }
            } else if id == 1451 && (argc < 3 || !truthy(es, arg(es, ab, argc, 2))) {
                let ver = max(es.render_all, es.realms[0].render_ver) + es.scroll_seq;
                if ver == es.hit_c_ver && es.hit_c_node >= 0 && es.hit_c_node < es.nodes.len && es.nodes[es.hit_c_node].kind != 0 {
                    let hx = a0.n; let hy = arg(es, ab, argc, 1).n;
                    if (hx == es.hit_c_x && hy == es.hit_c_y) ||
                       (es.hit_c_x1 > es.hit_c_x0 && hx >= es.hit_c_x0 && hx < es.hit_c_x1 && hy >= es.hit_c_y0 && hy < es.hit_c_y1) {
                        return v_node(es, es.hit_c_node), true;
                    }
                }
            } else if id == 1622 {
                let n = node_of(es, a0);
                let a1 = arg(es, ab, argc, 1);
                let ver = max(es.render_all, es.realms[0].render_ver) + es.scroll_seq;
                if n >= 0 && n == es.fp_node && ver == es.fp_ver && es.fp_z > 0.0 && a1.k == VK_OBJ && es.objs[a1.r].cls == OC_ARRAY {
                    let result = array_new(es);
                    let inv = truthy(es, arg(es, ab, argc, 2));
                    let sx = es.realms[0].sx; let sy = es.realms[0].sy;
                    let ox = es.fp_ox; let oy = es.fp_oy; let z = es.fp_z;
                    var i: i64 = 0;
                    while i + 1 < es.objs[a1.r].el_len {
                        let x = el_get(es, a1.r, i).n;
                        let y = el_get(es, a1.r, i + 1).n;
                        if inv {
                            el_push(es, result, v_num((x + sx - ox) / z));
                            el_push(es, result, v_num((y + sy - oy) / z));
                        } else {
                            el_push(es, result, v_num(ox + x * z - sx));
                            el_push(es, result, v_num(oy + y * z - sy));
                        }
                        i += 2;
                    }
                    return v_obj(result), true;
                }
            }
        }
        // the document of the node asked about, if it is in one
        let k = node_of(es, if id == 1495 { arg(es, ab, argc, 1) } else { a0 });
        let r = if k >= 0 { node_realm(es, k) } else { realm_now(es) };
        if (id >= 1450 && id <= 1458) || id == 1461 || id == 1850 || id == 1526 || id == 1529 || id == 1609 || id == 1618 || id == 1619 || id == 1674 || id == 1677 || id == 1678 || id == 1684 || id == 1688 || id >= 1656 && id <= 1668 || (id >= 1716 && id <= 1719 || id >= 1721 && id <= 1723) { sync_frame_layout(es, r); }
        show_realm(es, r);
    }
    if id == 1620 {
        let n = node_of(es,a0);
        if n >= 0 {
            if truthy(es,arg(es,ab,argc,1)) { es.anim_watch.insert(n,0); es.css_motion = true; }
            else { es.anim_watch.remove(n); }
        }
        return v_undef(), true;
    }
    if id == 1619 {
        let n = node_of(es, a0);
        if n < 0 || !in_flat_tree(es, n) { return v_null(), true; }
        style_now(es);
        let st = motion_style(es, n, motion_arg(arg(es, ab, argc, 1)));
        if st < 0 { return v_null(), true; }
        let o = array_new(es);
        for i in 8 { el_push(es, o, v_str(css_value_text(es, st, MOTION_PROPS[i]))); }
        return v_obj(o), true;
    }
    if (id >= 1490 && id < 1500) || id == 1601 || id == 1602 || id == 1606 || id == 1607 || id == 1608 || (id >= 1711 && id <= 1713) || id == 2168 || id == 2411 || id == 2412 { return native_page(es, id, f, this, ab, argc); }
    if id == 1574 { // fontGot(number, bytes): the file of a font that had none yet; false if it can't be read
        let t = web_str(es, arg(es, ab, argc, 1));
        let face = font_from(es, t);
        if face < 0 { return v_bool(false), true; }
        es.web_fonts[a0.n as! i64].face = face;
        fonts_changed(es);
        return v_bool(true), true;
    }
    // Called directly from a prelude method. The method frame already
    // knows its actual arity, without allocating an arguments object.
    if id == 1587 {
        if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_ARRAY {
            // domWatch[1] and [2] are the Range and NodeIterator lists.
            for i in 1..3 {
                let v = el_get(es, a0.r, i);
                if v.k == VK_OBJ && es.objs[v.r].cls == OC_ARRAY { es.objs[v.r].c = WEAK_RECORDS; }
            }
            let r = realm_now(es);
            if r >= 0 && r < es.realms.len { es.realms[r].dom_watch = a0.r; }
        }
        if !es.hosted && es.dom_watch < 0 && argc >= 11 && a0.k == VK_OBJ && es.objs[a0.r].cls == OC_ARRAY {
            es.dom_watch = a0.r;
            es.dom_document = atom(es, "document");
            es.dom_watch_atom = atom(es, "domWatch");
            for i in 10 {
                let v = es.stack[ab + 1 + i];
                if v.k == VK_OBJ && es.objs[v.r].cls == OC_FUNC { es.tmpl_tier[es.objs[v.r].a] = (-2 - i) as i16; }
            }
            if argc >= 12 {
                let dg = es.stack[ab + 11];
                if dg.k == VK_OBJ && es.objs[dg.r].cls == OC_FUNC { es.dom_doc_getter = es.objs[dg.r].a as i32; }
            }
            if argc >= 13 {
                for j in argc - 12 {
                    let gv = es.stack[ab + 12 + j];
                    if gv.k == VK_OBJ && es.objs[gv.r].cls == OC_FUNC { es.tmpl_tier[es.objs[gv.r].a] = (-12 - j) as i16; }
                }
            }
        }
        return v_undef(), true;
    }
    if id == 1611 {
        let key = arg(es, ab, argc, 1);
        if !is_ctor(es, a0) || key.k != VK_NUM || !(key.n >= -116 && key.n <= -100) { return v_undef(), true; }
        let r, ok = constructor_realm(es, a0.r);
        if !ok { return v_undef(), false; }
        let o = realm_proto(es, r, key.n as! i64);
        if o < 0 { return v_undef(), true; }
        return v_obj(o), true;
    }
    if id == 1588 { return v_int(backend_id(es, node_of(es, a0))), true; }
    if id == 1604 { return v_int(page_ticks(es)), true; }
    if id == 1605 {
        let realm = realm_now(es);
        if !es.no_timers && !es.realms[realm].gone && is_callable(es, a0) {
            var tr: i32 = 0;
            if argc >= 2 {
                let t1 = arg(es, ab, argc, 1);
                if t1.k == VK_NUM { tr = t1.n as! i32; }
                else if t1.k == VK_STR {
                    var kind = TRACE_TASK;
                    if str_eq_ascii(es, t1.r, "fetch") { kind = TRACE_NETWORK; }
                    else if str_eq_ascii(es, t1.r, "postMessage") { kind = TRACE_POSTMESSAGE; }
                    else if str_eq_ascii(es, t1.r, "microtask") { kind = TRACE_MICROTASK; }
                    tr = async_schedule(es, kind);
                }
            } else {
                tr = async_schedule(es, TRACE_TASK);
            }
            es.page_tasks.push(PageTask { callback: a0.r, realm: realm as i32, trace: tr });
        }
        return v_undef(), true;
    }
    if id == 1639 {
        var kind = TRACE_TASK;
        if a0.k == VK_STR {
            if str_eq_ascii(es, a0.r, "fetch") { kind = TRACE_NETWORK; }
            else if str_eq_ascii(es, a0.r, "postMessage") { kind = TRACE_POSTMESSAGE; }
            else if str_eq_ascii(es, a0.r, "microtask") { kind = TRACE_MICROTASK; }
        }
        return v_int(async_schedule(es, kind) as i64), true;
    }
    if id == 1603 {
        let s = web_str(es, a0);
        let u = str_units(es, s);
        let a = existing_atom(es, u, str_hash_units(u));
        return v_bool(a >= 0 && es.names_used.contains(a)), true;
    }
    if id == 1689 {
        let n = node_of(es, a0);
        let id = web_str(es, arg(es, ab, argc, 1));
        return v_node(es, if n < 0 { -1 } else { node_by_id(es, n, id) }), true;
    }
    if id == 1599 && a0.k == VK_OBJ {
        // Only used on freshly constructed interface prototypes. Update
        // their own class descriptors without materializing JS copies.
        if es.objs[a0.r].seed_idx >= 0 { seed_materialize_all_props(es, a0.r); }
        var p = es.objs[a0.r].first;
        while p >= 0 {
            let item = es.props[p];
            if (item.flags & (PF_CONF | PF_ENUM)) == PF_CONF && !key_is_sym(item.key) {
                let key = str_units(es, item.key);
                if (key.len == 0 || key[0] != 95) && !str_eq_ascii(es, item.key, "constructor") {
                    es.props[p].flags = (item.flags | PF_ENUM) as u8;
                }
            }
            p = item.next;
        }
        return v_undef(), true;
    }
    if id == 1600 && a0.k == VK_OBJ {
        // The prelude supplies a literal with named getter/setter pairs.
        // Each target gets its own descriptors and function identities.
        let source = arg(es, ab, argc, 1);
        if source.k != VK_OBJ { return v_undef(), true; }
        if es.objs[source.r].seed_idx >= 0 { seed_materialize_all_props(es, source.r); }
        var p = es.objs[source.r].first;
        while p >= 0 {
            let item = es.props[p];
            if (item.flags & PF_ACCESSOR) != 0 {
                let pair = es.accessors[prop_access(item)];
                put_accessor(es, a0.r, item.key, pair.getter, pair.setter, item.flags);
            }
            p = item.next;
        }
        return v_undef(), true;
    }
    if id == 1596 && a0.k == VK_OBJ {
        // The prelude also installs accessors with defineProperty. Name
        // those at interface setup, leaving user-defined descriptors alone.
        if es.objs[a0.r].seed_idx >= 0 { seed_materialize_all_props(es, a0.r); }
        var p = es.objs[a0.r].first;
        while p >= 0 {
            let item = es.props[p];
            let acc = prop_access(item);
            if acc > 0 && !key_is_sym(item.key) {
                let pair = es.accessors[acc];
                if pair.getter >= 0 { set_accessor_name(es, pair.getter, item.key, 1); }
                if pair.setter >= 0 { set_accessor_name(es, pair.setter, item.key, 2); }
            }
            p = item.next;
        }
        return v_undef(), true;
    }
    if id == 1746 { // index(n): how many siblings come before it
        let n = node_of(es, a0);
        if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
        var before: i64 = 0;
        var c = es.nodes[n].prev;
        while c >= 0 { before += 1; c = es.nodes[c].prev; }
        return v_int(before), true;
    }
    if id == 1631 {
        let n = node_of(es, a0);
        return v_int(if n >= 0 { es.nodes[n].child_ver as i64 } else { es.dom_ver }), true;
    }
    if id == 1632 {
        return typed_copy_within(es, a0, arg(es, ab, argc, 1), arg(es, ab, argc, 2), arg(es, ab, argc, 3)), true;
    }
    if id == 1633 {
        if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_PROXY { es.objs[a0.r].c = -2; }
        return a0, true;
    }
    if id == 1634 {
        let on = truthy(es, a0);
        es.realms[es.realm].dom_inspect = on;
        var any = false;
        for i in es.realms.len { if !es.realms[i].gone && es.realms[i].dom_inspect { any = true; break; } }
        es.any_dom_inspect = any;
        if !on {
            var keep: DomMut[>..] = [];
            for m in es.dom_muts { if m.realm != es.realm as i32 { keep.push(m); } }
            es.dom_muts.clear();
            es.dom_muts.append(keep[..]);
        }
        return v_undef(), true;
    }
    if id == 1635 {
        if es.dom_muts.len == 0 { return v_str(atom(es, "")), true; }
        let r = es.realm as i32;
        var found = false;
        for m in es.dom_muts { if m.realm == r { found = true; break; } }
        if !found { return v_str(atom(es, "")), true; }
        let start = es.out.len;
        out(es, "[");
        var first = true;
        var keep: DomMut[>..] = [];
        for m in es.dom_muts {
            if m.realm != r { keep.push(m); continue; }
            if !first { out(es, ","); }
            first = false;
            out(es, "{\"k\":"); out_int(es, m.kind);
            if m.kind == 1 {
                out(es, ",\"p\":"); out_int(es, backend_id(es, m.parent));
                out(es, ",\"prev\":"); out_int(es, if m.prev >= 0 { backend_id(es, m.prev) } else { 0 });
                var cnt: i64 = 0;
                var ch = es.nodes[m.parent].first;
                while ch >= 0 { cnt += 1; ch = es.nodes[ch].next; }
                out(es, ",\"cnt\":"); out_int(es, cnt);
                out(es, ",\"node\":"); out_node_shallow(es, m.node);
            } else if m.kind == 2 {
                out(es, ",\"p\":"); out_int(es, backend_id(es, m.parent));
                out(es, ",\"id\":"); out_int(es, backend_id(es, m.node));
                var cnt: i64 = 0;
                var ch = es.nodes[m.parent].first;
                while ch >= 0 { cnt += 1; ch = es.nodes[ch].next; }
                out(es, ",\"cnt\":"); out_int(es, cnt);
            } else if m.kind == 3 {
                out(es, ",\"id\":"); out_int(es, backend_id(es, m.node));
                out(es, ",\"name\":"); out_q(es, m.name);
                out(es, ",\"val\":"); out_q(es, m.val);
            } else if m.kind == 4 {
                out(es, ",\"id\":"); out_int(es, backend_id(es, m.node));
                out(es, ",\"name\":"); out_q(es, m.name);
            } else if m.kind == 5 {
                out(es, ",\"id\":"); out_int(es, backend_id(es, m.node));
                out(es, ",\"val\":"); out_q(es, m.val);
            } else if m.kind == 6 {
                out(es, ",\"p\":"); out_int(es, backend_id(es, m.parent));
                out(es, ",\"node\":"); out_node_shallow(es, m.node);
            }
            out(es, "}");
        }
        out(es, "]");
        es.dom_muts.clear();
        es.dom_muts.append(keep[..]);
        return v_str(take_output_string(es, start)), true;
    }
    if id == 1636 {
        var ub: u8[>..] = [];
        ua_css(ub);
        return v_str(str_new(es, ub[..])), true;
    }
    if id == 1637 {
        let n = node_of(es, a0);
        if n < 0 || es.nodes[n].kind != NK_ELEMENT { return v_null(), true; }
        let sel_s = web_str(es, arg(es, ab, argc, 1));
        let pe_v = arg(es, ab, argc, 2);
        var pe: i64 = -1;
        if pe_v.k == VK_STR && es.strs[pe_v.r].len > 0 { pe = intern(es, pe_v.r); }
        let ar_root = node_of(es, arg(es, ab, argc, 3));
        let cont_v = arg(es, ab, argc, 4);
        let scope_v = arg(es, ab, argc, 5);
        let is_ua = argc >= 7 && truthy(es, arg(es, ab, argc, 6));
        style_now(es);
        if cont_v.k == VK_STR && es.strs[cont_v.r].len > 0 { layout_update(es); }
        let saved_any = es.sel_ns_any;
        if is_ua {
            es.sel_ns.clear();
            es.sel_ns_any = 0;
            es.sel_ns.push(atom(es, "svg")); es.sel_ns.push(1);
            es.sel_ns.push(atom(es, "math")); es.sel_ns.push(2);
        }
        let in_scope = scope_v.k == VK_OBJ && es.objs[scope_v.r].el_len >= 3;
        let l = sel_compile(es, if in_scope { css_nest(es, sel_s, scope_parent(es)) } else { sel_s });
        if is_ua {
            es.sel_ns.clear();
            es.sel_ns_any = saved_any;
        }
        if l < 0 || es.sel[l] < 1 { return v_null(), true; }
        let c = es.sel[l + 1];
        if es.sel[c + 1] != pe { return v_null(), true; }
        let root = node_root(es, n);
        let host = nd_shadow(es, n);
        let part = es.sel[c + 3] == 'p';
        var slotted = false;
        var seen_as = n;
        if part {
            var outer = nd_host(es, root);
            while outer >= 0 && ar_root != root && node_root(es, outer) != ar_root { outer = nd_host(es, node_root(es, outer)); }
            if outer < 0 { return v_null(), true; }
            seen_as = outer;
        } else if ar_root >= 0 {
            slotted = es.sel[c + 3] == 's';
            if slotted {
                let np = es.nodes[n].parent;
                var at = if np >= 0 && es.nodes[np].kind == NK_ELEMENT && nd_shadow(es, np) >= 0 { slot_of(es, n) } else { -1 };
                while at >= 0 && node_root(es, at) != ar_root { at = slot_of(es, at); }
                if at < 0 { return v_null(), true; }
                seen_as = at;
            } else if ar_root != root && ar_root != host { return v_null(), true; }
        }
        // Evaluate nested @scope chain if provided as [startText, endText, ownerNode, ...].
        var has_scope = false;
        var proximity: i64 = 0;
        if scope_v.k == VK_OBJ && es.objs[scope_v.r].el_len >= 3 {
            has_scope = true;
            let saved_sc = es.scopes.len;
            var up_sc: i64 = -1;
            var si: i64 = 0;
            var ok_sc = true;
            while si + 2 < es.objs[scope_v.r].el_len {
                let st_v = el_get(es, scope_v.r, si);
                let en_v = el_get(es, scope_v.r, si + 1);
                let ow_v = el_get(es, scope_v.r, si + 2);
                var st_sel: i64 = -1;
                var en_sel: i64 = -1;
                if st_v.k == VK_STR && es.strs[st_v.r].len > 0 {
                    let st_txt = if si > 0 { css_nest(es, st_v.r, scope_parent(es)) } else { st_v.r };
                    st_sel = sel_compile(es, st_txt);
                    if st_sel < 0 { ok_sc = false; break; }
                }
                if en_v.k == VK_STR && es.strs[en_v.r].len > 0 {
                    en_sel = sel_compile(es, css_nest(es, en_v.r, scope_parent(es)));
                    if en_sel < 0 { ok_sc = false; break; }
                }
                let ow = node_of(es, ow_v);
                es.scopes.push(CssScope { start: st_sel as i32, end: en_sel as i32, up: up_sc as i32, owner: ow as i32 });
                up_sc = es.scopes.len - 1;
                si += 3;
            }
            if part { es.part_target_root = ar_root; es.part_matched_host = -1; }
            if ok_sc && up_sc >= 0 { proximity = scope_steps(es, n, c, up_sc, ar_root, seen_as, !slotted && ar_root >= 0 && ar_root == host); }
            else { proximity = -1; }
            es.scopes.resize(saved_sc);
            if proximity < 0 { return v_null(), true; }
        }
        let is_host_rule = !slotted && ar_root >= 0 && ar_root == host;
        var as_host = has_scope;
        if !slotted && !has_scope {
            if is_host_rule {
                if host_fit(es, n, c, 0, root) != 1 { return v_null(), true; }
                as_host = true;
            } else if ever_parsed_host && sel_hosts(es, c, 0) { return v_null(), true; }
        }
        if part { es.part_target_root = ar_root; es.part_matched_host = -1; }
        let match_scope = if part { ar_root } else { root };
        if !as_host && !sel_complex(es, n, c, 0, match_scope) { return v_null(), true; }
        if cont_v.k == VK_STR && es.strs[cont_v.r].len > 0 {
            let cs = es.strs[cont_v.r];
            var p = cs.start;
            let hi = cs.start + cs.len;
            while p < hi {
                var e = p;
                while e < hi && es.units[e] as i64 != 10 { e += 1; }
                var any_c = false;
                var q = p;
                loop {
                    let comma = css_scan(es, q, e, ',', -1, -1);
                    if cq_one(es, n, q, comma, pe >= 0, false) { any_c = true; break; }
                    if comma >= e { break; }
                    q = comma + 1;
                }
                if !any_c { return v_null(), true; }
                p = e + 1;
            }
        }
        let out_a = array_new(es);
        el_push(es, out_a, v_int(es.sel[c] as i64));
        el_push(es, out_a, v_int(proximity));
        el_push(es, out_a, v_int(if is_host_rule { 1 } else { 0 }));
        el_push(es, out_a, v_int(if slotted { 1 } else { 0 }));
        el_push(es, out_a, v_int(if part { 1 } else { 0 }));
        return v_obj(out_a), true;
    }
    if id == 1640 {
        let n = node_of(es, a0);
        let pe_v = arg(es, ab, argc, 1);
        let pe = if pe_v.k == VK_STR && es.strs[pe_v.r].len > 0 { intern(es, pe_v.r) } else { 0 };
        let elem_scoped = truthy(es, arg(es, ab, argc, 2));
        let dv = arg(es, ab, argc, 3);
        let dashed = if dv.k == VK_STR && es.strs[dv.r].len > 0 { dv.r } else { -1 };
        let uv = arg(es, ab, argc, 4);
        let ua = if uv.k == VK_STR && es.strs[uv.r].len > 0 { uv.r } else { -1 };
        return v_num(css_random_base(es, n, pe, elem_scoped, dashed, ua)), true;
    }
    if id == 1638 {
        let n = node_of(es, a0);
        let mask = arg(es, ab, argc, 1).n as! i64;
        let was = if n >= 0 { dict_or(es.forced_pseudo, n, 0) } else { 0 };
        if n >= 0 {
            if mask == 0 { es.forced_pseudo.remove(n); }
            else { es.forced_pseudo.insert(n, mask); }
            touch_document(es, n);
        }
        return v_int(was), true;
    }
    if id == 1593 {
        // Only the prelude can attach a snapshot. The proxy already
        // retains the JS array through the closure, and GC traces pv.
        let a1 = arg(es, ab, argc, 1);
        let a2 = arg(es, ab, argc, 2);
        let handler = arg(es, ab, argc, 3);
        let version = arg(es, ab, argc, 4);
        let owner = node_of(es, arg(es, ab, argc, 5));
        let cur_ver = if owner >= 0 { es.nodes[owner].child_ver as i64 } else { es.dom_ver };
        if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_PROXY &&
           a1.k == VK_OBJ && es.objs[a1.r].cls == OC_ARRAY &&
           a2.k == VK_OBJ && es.objs[a2.r].cls == OC_PLAIN &&
           handler.k == VK_OBJ && es.objs[a0.r].a == a2.r && es.objs[a0.r].b == handler.r &&
           version.k == VK_NUM && version.n == cur_ver as f64 {
            es.objs[a0.r].pv = val_pack(a1);
            es.objs[a0.r].c = owner;
            let brand = arg(es, ab, argc, 6);
            if owner < 0 && brand.k == VK_STR {
                if str_eq_ascii(es, brand.r, "NamedNodeMap") { es.objs[a0.r].c = LIST_ATTRIBUTES; }
                if str_eq_ascii(es, brand.r, "DOMTokenList") { es.objs[a0.r].c = LIST_TOKENS; }
            }
            es.objs[a0.r].d = cur_ver;
        }
        return v_undef(), true;
    }
    if id == 1591 { return v_bool(is_ctor(es, a0)), true; }
    if id == 1612 && a0.k == VK_OBJ {
        let o = es.objs[a0.r];
        var r: i64 = max(0, o.owner_realm);
        if o.cls == OC_FUNC { r = world_realm(fn_world(o.pv)); }
        else if child_builtin(o) { r = world_realm(pv_r(o.pv)); }
        if es.realms[r].gone { return v_undef(), true; }
        return hook_at(es, r, "acceptFilter"), true;
    }
    if id == 1627 {
        let sr = node_of(es, a0);
        if sr >= 0 {
            nd_set_slot_manual(es, sr, truthy(es, arg(es, ab, argc, 1)));
            dom_touch(es);
        }
        return v_undef(), true;
    }
    if id == 1628 {
        let sl = node_of(es, a0);
        let arr = arg(es, ab, argc, 1);
        if sl >= 0 {
            let s0 = nd_slot_start(es, sl);
            let sn = nd_slot_len(es, sl);
            for i in sn {
                let prev = es.slot_pool[s0 + i];
                if prev >= 0 && prev < es.nodes.len && nd_slot_node(es, prev) == sl { nd_set_slot_node(es, prev, -1); }
            }
            let n0 = es.slot_pool.len;
            var nn = 0;
            if arr.k == VK_OBJ {
                for i in es.objs[arr.r].el_len {
                    let c = node_of(es, el_get(es, arr.r, i));
                    if c < 0 { continue; }
                    nd_set_slot_node(es, c, sl);
                    es.slot_pool.push(c);
                    nn += 1;
                }
            }
            nd_set_slot_span(es, sl, n0, nn);
            dom_touch(es);
        }
        return v_undef(), true;
    }
    if id == 1629 {
        if a0.k == VK_OBJ {
            var cur = a0.r;
            var steps = 0;
            while cur >= 0 && steps < 32 {
                if es.objs[cur].cls != OC_PROXY { es.objs[cur].immutable_proto = true; }
                let nxt = es.objs[cur].proto;
                if es.objs[cur].cls == OC_PROXY {
                    let pv, ok = proxy_get_proto(es, cur);
                    if !ok || pv.k != VK_OBJ { break; }
                    cur = pv.r;
                } else { cur = nxt; }
                steps += 1;
            }
        }
        return v_undef(), true;
    }
    if id == 1630 {
        let s = web_str(es, a0);
        es.doc_lang = if es.strs[s].len > 0 { parse_lang_tag(es, s, false) } else { -1 };
        touch_shown(es);
        es.layout_struct_dirty = true;
        return v_undef(), true;
    }
    if id == 1626 && a0.k == VK_OBJ {
        let r = max(0, callable_realm(es, a0));
        if es.realms[r].gone { return v_undef(), true; }
        return hook_at(es, r, "invokeListener"), true;
    }
    if id == 1592 {
        // Run the relevant prelude hook in the realm of the callback.
        // Follow bound functions and proxies without invoking JS getters.
        if a0.k != VK_OBJ { return v_undef(), true; }
        var target: i64 = a0.r;
        while target >= 0 {
            let cls = es.objs[target].cls;
            if cls == OC_FUNC {
                let r = world_realm(fn_world(es.objs[target].pv));
                // Is the document of the callback gone?
                if arg(es, ab, argc, 1).k == VK_NUM { return v_bool(es.realms[r].gone), true; }
                if truthy(es, arg(es, ab, argc, 1)) { return hook_at(es, r, "deliverMutations"), true; }
                return hook_at(es, r, "report"), true;
            }
            if cls != OC_PROXY && cls != OC_BOUND { break; }
            target = es.objs[target].a;
        }
        return v_undef(), true;
    }
    if id == 1590 {
        if a0.k == VK_NUM && a0.n >= 1.0 && a0.n < es.next_backend as f64 {
            let n = backend_node(es, a0.n as! i64);
            if n >= 0 && node_realm(es, n) == realm_now(es) && (es.nodes[n].kind == NK_ELEMENT || truthy(es, arg(es, ab, argc, 1))) {
                return v_node(es, n), true;
            }
        }
        return v_null(), true;
    }
    if id == 1584 { return v_int(if es.fp > 0 { es.frames[es.fp - 1].argc } else { 0 }), true; }
    if id == 1585 && a0.k == VK_STR { return v_str(web_lower(es, a0.r)), true; }
    if id == 1586 { return v_bool(a0.k == VK_STR && attr_name_valid(es, a0.r)), true; }
    if id == 1581 {
        if a0.k != VK_STR || !ordinary_tag(es, a0.r) { return v_null(), true; }
        let name = intern(es, a0.r);
        return v_node(es, node_new(es, NK_ELEMENT, name)), true;
    }
    if id == 1582 {
        let w = own_window(es);
        return v_bool(append_many(es, w, node_of(es, a0), arg(es, ab, argc, 1))), true;
    }
    if id == 1583 {
        let w = own_window(es);
        return v_bool(initial_text(es, w, node_of(es, a0), arg(es, ab, argc, 1))), true;
    }
    if id == 1579 {
        let w = own_window(es);
        return v_bool(try_append(es, w, node_of(es, a0), node_of(es, arg(es, ab, argc, 1)))), true;
    }
    if id == 1578 {
        // TreeWalker without a callback. Skip unrequested node types
        // without materializing JS wrappers or crossing back into the VM.
        let at = node_of(es, a0);
        let root = node_of(es, arg(es, ab, argc, 1));
        let show = arg(es, ab, argc, 2).n as! i64;
        if show == -5 { any_node_listeners_ever = true; return v_undef(), true; }
        if show == -4 { return v_bool(es.any_on_attr || (es.realms.len > 1 && any_node_listeners_ever)), true; }
        if show == -3 { return v_bool(at >= 0 && node_has_on_attr(es, at)), true; }
        if at < 0 || root < 0 { return v_null(), true; }
        var c = node_next(es, at, root);
        if show == -2 {
            while c >= 0 && es.nodes[c].wrap < 0 && nd_shadow(es, c) < 0 && !node_has_on_attr(es, c) {
                c = node_next(es, c, root);
            }
            return v_node(es, c), true;
        }
        while c >= 0 && (show & (1 << (es.nodes[c].kind - 1))) == 0 { c = node_next(es, c, root); }
        return v_node(es, c), true;
    }
    if id == 1577 {
        // renderVersion(1 of any document, 2 with scrolling too): what depends on
        // where things are also changes when anything is scrolled. 3: do styles
        // depend on how big containers are? 4: like 2, and it changes with each
        // layout too, as a picture that arrives asks for one without a
        // change to the document. -1 while a layout is due.
        if a0.k == VK_NUM && a0.n == 3.0 { return v_bool(es.cq_used), true; }
        if a0.k == VK_NUM && a0.n == 4.0 { return v_int(laid_version(es)), true; }
        let version = if truthy(es, a0) { es.render_tree } else { es.realms[realm_now(es)].render_ver };
        let moved = if a0.k == VK_NUM && a0.n == 2.0 { es.scroll_seq } else { 0 };
        return v_int(max(es.render_all, version) + moved), true;
    }
    if id == 1576 { // zoom(element): how much bigger than they say its lengths are
        style_now(es);
        let n = node_of(es, a0);
        if n < 0 || es.nodes[n].style < 0 { return v_int(1), true; }
        return v_num(st_zoom(es, es.nodes[n].style)), true;
    }
    if id == 1743 { // markWatched(node): null takes all marks away
        let n = node_of(es, a0);
        if n >= 0 { es.watched_nodes.insert(n, true); } else { es.watched_nodes.clear(); }
        return v_undef(), true;
    }
    if id == 1744 { return v_bool(node_watched(es, node_of(es, a0))), true; }
    if id == 2140 { return v_bool(same_transitions(es, node_of(es, a0), node_of(es, arg(es, ab, argc, 1)))), true; } // sameTransitions(element, element)
    if id == 1750 { // followed(element, name): see attr_follow
        let n = node_of(es, a0);
        if n < 0 { return v_bool(true), true; }
        let name = intern(es, web_str(es, arg(es, ab, argc, 1)));
        return v_bool(attr_follow(es, n, name) != FOLLOW_NONE), true;
    }
    if id == 1741 { return event_path(es, node_of(es, a0), truthy(es, arg(es, ab, argc, 1))), true; }
    if id == 1742 { // nextHearer(path, from, step, two symbols): see next_hearer
        return v_int(next_hearer(es, a0.r, arg(es, ab, argc, 1).n as! i64, arg(es, ab, argc, 2).n as! i64, key_sym(arg(es, ab, argc, 3).r), key_sym(arg(es, ab, argc, 4).r))), true;
    }
    if id == 1810 { // holdDrawing(on): the document isn't drawn until the style sheets of its head are there
        es.realms[es.shown].undrawn = if truthy(es, a0) { 1 } else { 2 };
        if !truthy(es, a0) { touch_shown(es); }
        return v_undef(), true;
    }
    if id == 1740 { // offsetSkip(element, of): the element, or the first ancestor that could be the offset parent of what is in it
        style_now(es);
        var n = node_of(es, a0);
        let of = node_of(es, arg(es, ab, argc, 1));
        if n < 0 || of < 0 || es.nodes[of].style < 0 || !in_flat_tree(es, of) { return a0, true; }
        let zoom = st_zoom(es, es.nodes[of].style);
        while never_offset_parent(es, n, zoom) {
            // Slots and hosts are a matter of the caller.
            let up = es.nodes[n].parent;
            if up < 0 || es.nodes[up].kind != NK_ELEMENT || nd_shadow(es, up) >= 0 { break; }
            n = up;
        }
        return v_node(es, n), true;
    }
    if id == 1575 { // fontWants(whether to lay out first; 2 = style-only scan): the numbers of fonts without a file that text goes by
        let r = realm_now(es);
        if truthy(es, a0) { font_scan_wanted(es, r, !(a0.k == VK_NUM && a0.n == 2.0)); }
        let l = array_new(es);
        for i in es.web_fonts.len {
            let w = es.web_fonts[i];
            if w.live && w.wanted && w.face < 0 && w.realm == r { es.web_fonts[i].wanted = false; el_push(es, l, v_int(i)); }
        }
        return v_obj(l), true;
    }
    if id == 2400 { // unicodeRange(text, whether as numbers): see unicode_range
        if a0.k != VK_STR { return v_null(), true; }
        return unicode_range(es, web_str(es, a0), truthy(es, arg(es, ab, argc, 1))), true;
    }
    if id == 1520 { // addFont(bytes or null, family, lowest weight, highest, slant, characters, limits, axis settings, features, sheet owner, offset): its number or null
        var face: i64 = -1;
        if a0.k != VK_NULL {
            let t = web_str(es, a0);
            face = font_from(es, t);
            if face < 0 { return v_null(), true; }
        }
        let name = intern(es, web_str(es, arg(es, ab, argc, 1)));
        let lo = arg(es, ab, argc, 2).n; let hi = arg(es, ab, argc, 3).n;
        let at = es.font_ranges.len;
        let which = web_str(es, arg(es, ab, argc, 5));
        let z = es.strs[which];
        var num: i64 = -1;
        for i in z.len + 1 {
            let c = if i < z.len { es.units[z.start + i] as i64 } else { 32 };
            if c >= '0' && c <= '9' { num = max(num, 0) * 10 + c - '0'; } else if num >= 0 { es.font_ranges.push(num); num = -1; }
        }
        let owner = node_of(es, arg(es, ab, argc, 9));
        let offset = if owner < 0 { -1 } else { arg(es, ab, argc, 10).n as! i64 };
        // The fonts of a picture belong to its document.
        let own = owner >= 0 && es.nodes[owner].kind == NK_DOCUMENT;
        es.web_fonts.push(WebFont { family: name, lo: lo, hi: hi, slant: arg(es, ab, argc, 4).n as! i64, face: face, realm: if own { -2 - owner } else { realm_now(es) }, ranges_at: at, ranges_n: (es.font_ranges.len - at) / 2, owner: if own { -1 } else { owner }, offset: offset });
        web_font_limits(es, arg(es, ab, argc, 6), arg(es, ab, argc, 7), arg(es, ab, argc, 8));
        fonts_changed(es);
        return v_int(es.web_fonts.len - 1), true;
    }
    if id == 1522 { // useFont(number, family, lowest weight, highest, slant, characters, limits, axis settings, features): a font again, under another number
        let face = es.web_fonts[a0.n as! i64].face;
        let name = intern(es, web_str(es, arg(es, ab, argc, 1)));
        let lo = arg(es, ab, argc, 2).n; let hi = arg(es, ab, argc, 3).n;
        let at = es.font_ranges.len;
        let which = web_str(es, arg(es, ab, argc, 5));
        let z = es.strs[which];
        var num: i64 = -1;
        for i in z.len + 1 {
            let c = if i < z.len { es.units[z.start + i] as i64 } else { 32 };
            if c >= '0' && c <= '9' { num = max(num, 0) * 10 + c - '0'; } else if num >= 0 { es.font_ranges.push(num); num = -1; }
        }
        es.web_fonts.push(WebFont { family: name, lo: lo, hi: hi, slant: arg(es, ab, argc, 4).n as! i64, face: face, realm: realm_now(es), ranges_at: at, ranges_n: (es.font_ranges.len - at) / 2 });
        web_font_limits(es, arg(es, ab, argc, 6), arg(es, ab, argc, 7), arg(es, ab, argc, 8));
        fonts_changed(es);
        return v_int(es.web_fonts.len - 1), true;
    }
    if id == 1524 { // randomBytes(buffer, from, n), from the system's own source
        if !buffer_has(es, a0, arg(es, ab, argc, 1).n, arg(es, ab, argc, 2).n) { return v_undef(), throw_range(es, "Invalid byte range"); }
        let at = es.objs[a0.r].a + (arg(es, ab, argc, 1).n as! i64);
        let n = arg(es, ab, argc, 2).n as! i64;
        var got: u64 = 0;
        for i in n {
            if i % 8 == 0 { got = random_seed(); }
            es.bytes[at + i] = (got & 255) as! u8;
            got = got >> 8;
        }
        if n > 0 { shared_access(es, a0.r, at, n, true); }
        return a0, true;
    }
    if id == 1539 { // systemColor(name, dark): 0xRRGGBBAA or -1
        let name = intern(es, web_str(es, a0));
        let dark = arg(es, ab, argc, 1);
        return v_int(col_system(es, name, truthy(es, dark))), true;
    }
    if id == 1523 { // colorName(name): 0xRRGGBBAA or -1
        let hit = es.css_colors.get(intern(es, web_str(es, a0)));
        if hit { return v_int(hit), true; }
        return v_int(-1), true;
    }
    if id == 1521 { es.web_fonts[a0.n as! i64].live = false; fonts_changed(es); return v_undef(), true; }
    if id >= 1540 && id < 1565 { return native_wasm(es, id, ab, argc); }
    if id == 1518 { // knowProps(name): a property only the prelude knows
        let s = web_str(es, a0);
        es.css_known.insert(intern(es, s), 1);
        return v_undef(), true;
    }
    if id == 1519 { // registered(name [, syntax, inherits, initial value or null]): the syntax a custom property is registered with
        // registered(): a number that differs when the registrations do
        if argc == 0 {
            if es.realms.len > 1 { show_realm(es, realm_now(es)); }
            style_update(es);
            var h: i64 = 0;
            for i in es.regs.len {
                let r = es.regs[i];
                for x in [r.name, r.syntax, r.initial, if r.inherits { 1 } else { 0 }] { h = (h * 31 + x + 2) % 4503599627370449; }
            }
            return v_num(h as f64), true;
        }
        let nm = web_str(es, a0);
        let name = intern(es, nm);
        let a = arg(es, ab, argc, 1);
        if a.k == VK_STR {
            let c = arg(es, ab, argc, 3);
            var initial: i64 = -1;
            if c.k == VK_STR { initial = c.r; }
            let b = truthy(es, arg(es, ab, argc, 2));
            es.reg_js.push(CssReg { name: name, syntax: a.r, inherits: b, initial: initial });
            dom_touch(es);
            return v_undef(), true;
        }
        if a.k == VK_BOOL { // registered(name, true): its initial value as computed, or null
            style_update(es);
            let at = dict_or(es.reg_at, name, -1);
            if at < 0 || es.regs[at].slot < 0 || es.cvars[es.regs[at].slot].val < 0 { return v_null(), true; }
            return v_str(es.cvars[es.regs[at].slot].val), true;
        }
        if a.k == VK_NUM { // registered(name, 0): does it inherit?
            style_update(es);
            let at = dict_or(es.reg_at, name, -1);
            return v_bool(at < 0 || es.regs[at].inherits), true;
        }
        for r in es.reg_js { if r.name == name { return v_str(r.syntax), true; } }
        style_update(es);
        let at = dict_or(es.reg_at, name, -1);
        if at >= 0 { return v_str(es.regs[at].syntax), true; }
        return v_null(), true;
    }
    if id == 1517 { return native_unit_px(es, a0, arg(es, ab, argc, 1), arg(es, ab, argc, 2)); }
    if id == 1526 { return native_computed(es, a0, arg(es, ab, argc, 1), arg(es, ab, argc, 2)); }
    if id == 1529 { return native_layout(es, id, a0, arg(es, ab, argc, 1), arg(es, ab, argc, 2)); }
    if id == 1850 { return lines_beyond(es, node_of(es, a0), truthy(es, arg(es, ab, argc, 1)), arg(es, ab, argc, 2).n, arg(es, ab, argc, 3).n, arg(es, ab, argc, 4).n, arg(es, ab, argc, 5).n as! i64), true; }
    if id == 1528 { return v_num(es.dom_ver as f64), true; }
    if id == 1527 { return native_customs(es, a0); }
    if id == 1525 {
        let up = truthy(es, arg(es, ab, argc, 2));
        let mode = arg(es, ab, argc, 4);
        var m: i64 = 0;
        if mode.k == VK_NUM { m = mode.n as! i64; }
        return native_cascaded(es, a0, arg(es, ab, argc, 1), up, arg(es, ab, argc, 3), m);
    }
    if id == 1512 { // svgInfo(element, 0 for its bounding box | 1 for its length | 2 for the point that far along | 3, 4 whether a point is inside or on it, ...)
        let x = arg(es, ab, argc, 2);
        let y = arg(es, ab, argc, 3);
        let n = node_of(es, a0);
        let mode = arg(es, ab, argc, 1).n as! i64;
        if n >= 0 && mode != 8 && es.realms.len > 1 {
            // Another document can be the one that was laid out last. Whether an
            // animation counts (8) is asked before layout and needs none.
            let r = node_realm(es, n);
            sync_frame_layout(es, r);
            show_realm(es, r);
        }
        if mode == 13 {
            // whether it is in the area between four places in its own units
            if n < 0 || x.k != VK_OBJ || es.objs[x.r].el_len < 8 { return v_bool(false), true; }
            var q: f64[8] = [0.0; 8];
            for i in 8 { q[i] = el_get(es, x.r, i).n; }
            layout_update(es);
            svg_info_space(es, n);
            return v_bool(svg_meets(es, n, q)), true;
        }
        if mode == 12 {
            // the view that the address of a document names
            if n >= 0 {
                if x.k == VK_STR && es.strs[x.r].len > 0 { es.node_svg_frag.insert(n, x.r); } else { let _f = es.node_svg_frag.remove(n); }
                es.layout_ver = -1; touch_shown(es);
            }
            return v_undef(), true;
        }
        if mode == 9 {
            let scale = arg(es, ab, argc, 4).n;
            if n >= 0 && num_is_finite(x.n) && num_is_finite(y.n) && num_is_finite(scale) {
                es.svg_pan.insert(n, SvgPan { x: x.n, y: y.n, scale: scale });
                touch_shown(es);
            }
            return v_undef(), true;
        }
        return svg_info(es, n, mode, x.n, y.n), true;
    }
    if id == 1724 { // useHit(use): the elements it shows copies of where the last hit on it was, from the inside, or null
        let n = node_of(es, a0);
        if n < 0 || es.hit_copy < 0 || nd_from(es, es.hit_copy) < 0 || use_around(es, es.hit_copy) != n { return v_null(), true; }
        let o = array_new(es);
        var c = es.hit_copy;
        while c >= 0 && c != n {
            if nd_from(es, c) >= 0 && es.nodes[c].kind == NK_ELEMENT { el_push(es, o, v_node(es, nd_from(es, c))); }
            let p: i64 = es.nodes[c].parent;
            c = if p >= 0 { p } else { nd_host(es, c) };
        }
        return v_obj(o), true;
    }
    // noRegistry(n, set): does this node have no custom element registry (2: for good)?
    // Without a node: is there any such node?
    if id == 1728 {
        if argc == 0 { return v_bool(es.no_registries), true; }
        let n = node_of(es, arg(es, ab, argc, 0));
        if n < 0 { return v_int(0), true; }
        if argc > 1 { nd_set_no_registry(es, n, arg(es, ab, argc, 1).n as! i64); }
        return v_int(nd_no_registry(es, n)), true;
    }
    if id == 1729 { // isName(n, set): the `is` that this element was made with
        let n = node_of(es, arg(es, ab, argc, 0));
        if n < 0 { return v_null(), true; }
        if argc > 1 { nd_set_is_name(es, n, arg(es, ab, argc, 1).r); }
        let name = nd_is_name(es, n);
        return if name < 0 { v_null() } else { v_str(name) }, true;
    }
    if id == 1727 { // pageCall(f, value, self): if f is a built-in, it looks things up as if the page had called it
        let was = es.page_view;
        es.page_view = es.fp;
        let v, ok = call1(es, arg(es, ab, argc, 0), arg(es, ab, argc, 2), arg(es, ab, argc, 1));
        es.page_view = was;
        return v, ok;
    }
    if id == 1726 { // pageGet(o, key): what the page finds there, also when it changed a built-in prototype
        let key, ok = to_key(es, arg(es, ab, argc, 1));
        let o = arg(es, ab, argc, 0);
        if !ok || o.k != VK_OBJ { return v_undef(), ok; }
        let was = es.page_view;
        es.page_view = es.fp;
        let v, ok2 = get_from(es, o.r, key, o);
        es.page_view = was;
        return v, ok2;
    }
    if id == 1725 { // usesTold(): [<use> element, was its file there?, ...] since the last time
        if truthy(es, a0) { return v_bool(es.use_told.len > 0), true; } // is there anything to tell?
        style_now(es);
        let o = array_new(es);
        // Nothing is told to those that show something of their own page by now.
        for i in es.use_told.len {
            if i % 2 == 0 && nd_said(es, es.use_told[i]) >= 0 {
                el_push(es, o, v_node(es, es.use_told[i]));
                el_push(es, o, v_bool(es.use_told[i + 1] != 0));
            }
        }
        es.use_told.clear();
        return v_obj(o), true;
    }
    if id == 1515 { // imageWants(): images the styles newly mention, [number, text, filter?, source?]
        if a0.k == VK_OBJ { pdf_wants(es, a0, if argc > 1 { arg(es, ab, argc, 1) } else { v_undef() }); }
        else if doc_has_no_author_styles_or_media(es) {
            return v_obj(array_new(es)), true;
        } else {
            style_now(es);
            // First letters get their styles with their boxes.
            if es.any_letter { layout_update(es); }
        }
        return pending_images(es, es.doc), true;
    }
    if id == 1516 { // imageGot(number, image or -1, root of an svg, width, height, of another site?)
        let i = a0.n as! i64;
        let m = arg(es, ab, argc, 1);
        let n = node_of(es, arg(es, ab, argc, 2));
        es.raster_ver = -1;
        drawings_drop(es);
        if es.cssi[i].filter == IMG_USE { touch_shown(es); es.use_ver += 1; }
        // Markers and generated images can change intrinsic sizes
        // and even the kind of box used for a fallback marker.
        if es.cssi[i].affects_layout && (m.k == VK_NUM && m.n >= 0.0 || n >= 0) {
            es.layout_ver = -1;
            es.dl_ver = -1;
            view_forget(es);
        }
        es.cssi[i].how = 3;
        es.cssi[i].foreign = truthy(es, arg(es, ab, argc, 5));
        if m.k == VK_NUM && m.n >= 0.0 {
            let img = m.n as! i64;
            es.cssi[i].how = 2;
            es.cssi[i].img = img;
            let doc = es.cssi[i].doc;
            let bytes = es.imgs[img].room;
            es.css_decode_bytes.update(doc, 0) { it += bytes; };
        }
        else if n >= 0 {
            // Where what is in the file is relative to.
            let base = arg(es, ab, argc, 6);
            if base.k == VK_STR { es.use_base.insert(node_root(es, n), intern(es, base.r)); }
            let w = arg(es, ab, argc, 3); let h = arg(es, ab, argc, 4); es.cssi[i].how = 2; es.cssi[i].node = n; es.cssi[i].w = w.n; es.cssi[i].h = h.n; }
        return v_undef(), true;
    }
    if (id >= 1530 && id < 1565) || id == 1589 || id == 1610 || id == 1714 || id == 1715 { return cv_native(es, id, ab, argc); }
    if id >= 1507 && id < 1565 { return native_realm(es, id, a0, arg(es, ab, argc, 1), arg(es, ab, argc, 2)); }
    let a1 = arg(es, ab, argc, 1);
    let a2 = arg(es, ab, argc, 2);
    if id == 1460 { // touch(a node to paint again, or true for the fonts)
        if a0.k == VK_OBJ { touch_paint(es, node_of(es, a0)); }
        else if argc >= 1 && truthy(es, a0) && !es.font_unit_used && !es.sd_full && es.realms.len == 1 && es.style_ver == es.dom_ver {
            es.dom_ver += 1;
            es.render_all = es.dom_ver;
            es.style_ver = es.dom_ver;
            es.realms[es.shown].styled_ver = es.dom_ver;
            es.layout_struct_dirty = true;
            es.layout_ver = -1;
            es.raster_ver = -1;
        } else {
            dom_touch(es);
        }
        return v_undef(), true;
    }
    if id == 1506 { // checkpoint(): microtasks run when none of the page's code is on the stack
        for i in es.fp { if !is_prelude(es, es.frames[i].tmpl) { return v_undef(), true; } }
        // A listener dispatched by a promise reaction must finish before
        // the next queued reaction, even if only platform frames remain.
        run_microtasks(es);
        return v_undef(), true;
    }
    if id == 1642 || id == 1643 {
        // Session parameters are copied in both directions. The module
        // borrows the input only for this call and owns no script memory.
        var params: i64[12] = [0; 12];
        if id == 1643 && argc == 0 { return v_int(ks_audio(params[..0], es.bytes[..0], es.bytes[..0], es.itmp[..0])), true; }
        if argc == 0 { return v_int(ks_codec(params[..0], es.bytes[..0], es.itmp[..0])), true; }
        if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_ARRAY { return v_null(), true; }
        for i in min(12, es.objs[a0.r].el_len) { params[i] = el_get(es, a0.r, i).n as! i64; }
        if id == 1643 && a1.k == VK_NULL { return v_int(ks_audio(params[..], es.bytes[..0], es.bytes[..0], es.itmp[..0])), true; }
        if a1.k == VK_NULL { return v_int(ks_codec(params[..], es.bytes[..0], es.itmp[..0])), true; }
        if a1.k != VK_OBJ || es.objs[a1.r].cls != OC_BUFFER || a2.k != VK_OBJ { return v_null(), true; }
        let input = es.objs[a1.r];
        if input.b <= 0 || input.b > 16777216 { return v_null(), true; }
        let area = min(2048, max(0, params[2])) * min(2048, max(0, params[3]));
        let capacity = if id == 1643 { 262144 } else if params[0] == -4 && params[11] == 3 { max(64, area * 6) } else if params[0] < 0 { 6291456 } else { min(4194304, max(input.b, area) * 2 + 65536) };
        es.itmp.resize(capacity, 0);
        var got = 0;
        if id == 1643 {
            let desc = arg(es, ab, argc, 3);
            var start = 0;
            var size = 0;
            if desc.k == VK_OBJ && es.objs[desc.r].cls == OC_BUFFER {
                start = es.objs[desc.r].a;
                size = es.objs[desc.r].b;
                if size < 0 || size > 1048576 { es.itmp.clear(); return v_null(), true; }
            }
            got = ks_audio(params[..], es.bytes[input.a..input.a + input.b], es.bytes[start..start + size], es.itmp[..]);
        } else {
            got = ks_codec(params[..], es.bytes[input.a..input.a + input.b], es.itmp[..]);
        }
        // Audio decoders can consume a priming packet without producing PCM.
        if got < 0 || (got == 0 && id == 1642) || got > capacity { es.itmp.clear(); return v_null(), true; }
        let b = buffer_new(es, 0, a2.r);
        es.bytes.append(es.itmp[..got]);
        es.objs[b].b = got;
        es.itmp.clear();
        let reply = array_new(es);
        el_push(es, reply, v_obj(b));
        for i in 3 { el_push(es, reply, v_int(params[i + 1])); }
        el_push(es, reply, v_int(params[7]));
        return v_obj(reply), true;
    }
    if id == 1641 { // video(buffer, decoder, width, height, image to update, codec, picture, wanted)
        // Decodes a packet of a film. The packet holds one picture, and the
        // answer has the wanted one, a later one or, as the decoder alone, none.
        // [-1, decoder, width, height] says that the wanted one has that size.
        // Without a buffer, it asks for what the decoder still holds back.
        if argc == 0 { return v_bool(ks_video(-1, es.bytes[..0], es.itmp[..0], 0, 0) != 0), true; }
        let w = a2.n as! i64; let h = arg(es, ab, argc, 3).n as! i64;
        if w <= 0 || h <= 0 || w > 2048 || h > 2048 { return v_null(), true; }
        var start: i64 = 0; var len: i64 = 0;
        if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_BUFFER {
            start = es.objs[a0.r].a; len = es.objs[a0.r].b;
            if len <= 0 || len > 4194304 { return v_null(), true; }
        }
        let key = arg(es, ab, argc, 4);
        let size = w * h * 4;
        var params: i64[12] = [0; 12];
        params[0] = -(arg(es, ab, argc, 5).n as! i64); params[1] = a1.n as! i64;
        params[2] = w; params[3] = h; params[11] = 1;
        params[8] = if len > 0 { arg(es, ab, argc, 6).n as! i64 } else { -1 };
        let wanted = arg(es, ab, argc, 7).n as! i64;
        params[9] = wanted;
        // The decoders leave the pixels alone until the wanted picture.
        es.itmp.resize(if params[8] >= 0 && params[8] < wanted { 0 } else { size }, 0);
        let got = ks_codec(params[..], es.bytes[start..start + len], es.itmp[..]);
        if got <= 0 || params[7] < wanted { es.itmp.clear(); return v_int(if got > 0 { params[1] } else { got }), true; }
        if params[2] != w || params[3] != h { // the picture has another size
            es.itmp.clear();
            let l = array_new(es);
            el_push(es, l, v_int(-1)); el_push(es, l, v_int(params[1])); el_push(es, l, v_int(params[2])); el_push(es, l, v_int(params[3]));
            return v_obj(l), true;
        }
        let img = img_new(es, w, h, key.n as! i64);
        let at = es.imgs[img].at;
        es.ipix[at..at + size].copy_from(es.itmp[..size]);
        es.itmp.clear();
        let l = array_new(es);
        es.imgs[img].owner = l;
        el_push(es, l, v_int(img)); el_push(es, l, v_int(params[1]));
        return v_obj(l), true;
    }
    if id == 1645 { // frameDisplay(bitmap, buffer, layout)
        if a1.k != VK_OBJ || a2.k != VK_OBJ || es.objs[a2.r].cls != OC_ARRAY || es.objs[a2.r].el_len != 10 { return v_bool(false), true; }
        var layout: i64[10] = [0; 10];
        for i in 10 { layout[i] = el_get(es, a2.r, i).n as! i64; }
        return v_bool(frame_display(es, a0.n as! i64, a1.r, layout)), true;
    }
    if id == 1644 { // imageFrame(buffer, index, ArrayBuffer.prototype, desiredWidth, desiredHeight)
        if a0.k != VK_OBJ || es.objs[a0.r].cls != OC_BUFFER || a2.k != VK_OBJ { return v_null(), true; }
        let input = es.objs[a0.r];
        if input.b <= 0 || input.b > 67108864 { return v_null(), true; }
        es.isrc.clear();
        es.isrc.append(es.bytes[input.a..input.a + input.b]);
        let before = es.img_order.len;
        let pixels = es.ipix.len;
        let jpeg = es.isrc[0] == 0xFF;
        let planar = jpeg || src_is(es, 0, "RIFF");
        let img = image_decode_frame(es, -1, a1.n as! i64, true);
        let reply = array_new(es);
        if img >= 0 {
            let frame = es.imgs[img];
            let buf = buffer_new(es, 0, a2.r);
            var w = frame.w; var h = frame.h;
            if jpeg && argc >= 5 {
                // JPEG decoders support downsampling in eighths. Select
                // the largest output within the requested pixel budget.
                let dw = arg(es, ab, argc, 3).n as! i64;
                let dh = arg(es, ab, argc, 4).n as! i64;
                if dw > 0 && dh > 0 && dw < 100000000 && dh < 100000000 {
                    var scale = 8;
                    while scale > 1 && w * h > dw * dh {
                        scale -= 1;
                        w = (frame.w * scale + 7) / 8;
                        h = (frame.h * scale + 7) / 8;
                    }
                }
            }
            var format = 0;
            if planar && es.itmp.len > 0 && w == frame.w && h == frame.h {
                es.bytes.append(es.itmp[..]);
                es.objs[buf].b = es.itmp.len;
            } else {
                format = 1;
                let dest = es.bytes.len;
                es.bytes.resize(dest + w * h * 4, 0);
                es.objs[buf].b = w * h * 4;
                for y in h { for x in w {
                    let i = frame.at + ((2 * y + 1) * frame.h / (2 * h) * frame.w + (2 * x + 1) * frame.w / (2 * w)) * 4;
                    let j = dest + (y * w + x) * 4;
                    es.bytes[j] = es.ipix[i + 2]; es.bytes[j + 1] = es.ipix[i + 1];
                    es.bytes[j + 2] = es.ipix[i]; es.bytes[j + 3] = es.ipix[i + 3];
                    if es.ipix[i + 3] != 255 { format = 2; }
                } }
            }
            el_push(es, reply, v_obj(buf));
            el_push(es, reply, v_int(w)); el_push(es, reply, v_int(h));
            el_push(es, reply, v_int(format));
        }
        es.isrc.clear(); es.idat.clear(); es.itmp.clear();
        while es.img_order.len > before {
            let slot = es.img_order[es.img_order.len - 1];
            es.img_order.pop();
            es.imgs[slot] = Img { w: 0, h: 0, at: 0, room: 0 };
            es.img_free.push(slot);
        }
        es.ipix.resize(pixels);
        if img < 0 { return v_null(), true; }
        return v_obj(reply), true;
    }
    if id == 1649 {
        if es.remembered_sizes.len > 0 {
            let end = arg(es, ab, argc, 3);
            selection_overlap(es, node_of(es, a0), a1.n as! i64, node_of(es, a2), end.n as! i64);
        }
        return v_undef(), true;
    }
    if id == 1654 { // hide(o, k, v): non-enumerable writable configurable own property
        if a0.k == VK_OBJ && (a1.k == VK_STR || a1.k == VK_SYM) && es.objs[a0.r].cls != OC_PROXY {
            let key = if a1.k == VK_SYM { key_sym(a1.r) } else { intern(es, a1.r) };
            put_prop(es, a0.r, key, a2, PF_HIDDEN);
            return a2, true;
        }
        if a0.k != VK_OBJ { return v_undef(), throw_type(es, "hide requires object"); }
        let key, ok = to_key(es, a1);
        if !ok { return v_undef(), false; }
        if es.objs[a0.r].cls == OC_PROXY {
            // Define through the proxy so its target owns the property.
            // Reads go to the target and never see one on the proxy itself.
            let hidden: Val[6] = [v_bool(false), v_bool(true), a2, v_bool(true), v_hole(), v_hole()];
            let defined, called = apply_descriptor(es, a0.r, key, hidden);
            if !called { return v_undef(), false; }
            if !defined { return v_undef(), throw_type(es, "Cannot define hidden property"); }
            return a2, true;
        }
        put_prop(es, a0.r, key, a2, PF_HIDDEN);
        return a2, true;
    }
    if id == 1648 {
        let i = a0.n as! i64;
        if i < 0 || i >= es.imgs.len { return v_null(), true; }
        return v_int(raw_image(es, i)), true;
    }
    if id == 1474 { // decodeImage(bytes, reuse, base64, opaque): [id, width, height, orientation?]
        let t = web_str(es, a0);
        let s = es.strs[t];
        es.isrc.clear();
        if a2.k == VK_BOOL && a2.r != 0 {
            if !image_base64(es, t) { es.isrc.clear(); return v_null(), true; }
        } else {
            for i in s.len { es.isrc.push((es.units[s.start + i] & 255) as! u8); }
        }
        var reuse: i64 = -1;
        if a1.k == VK_NUM { reuse = a1.n as! i64; }
        let before = es.img_order.len;
        let pixels = es.ipix.len;
        let img = image_decode(es, reuse);
        if img >= 0 && reuse < 0 { jpeg_keep(es, img, es.imgs[img].orientation); }
        es.isrc.clear(); es.idat.clear(); es.itmp.clear();
        if img < 0 {
            // Decoders can fail after reserving a recycled descriptor.
            while es.img_order.len > before {
                let slot = es.img_order[es.img_order.len - 1];
                es.img_order.pop();
                es.imgs[slot] = Img { w: 0, h: 0, at: 0, room: 0 };
                es.img_free.push(slot);
            }
            es.ipix.resize(pixels);
            return v_null(), true;
        }
        let l = array_new(es);
        // Opaque images must always retain their embedded orientation.
        if argc >= 4 && truthy(es, arg(es, ab, argc, 3)) { es.imgs[img].orientation = 1; }
        es.imgs[img].owner = l;
        el_push(es, l, v_int(img)); el_push(es, l, v_int(es.imgs[img].w)); el_push(es, l, v_int(es.imgs[img].h));
        if es.imgs[img].orientation != 1 || es.img_moves { el_push(es, l, v_int(es.imgs[img].orientation)); }
        if es.img_moves { el_push(es, l, v_bool(true)); }
        return v_obj(l), true;
    }
    if id == 1475 { // showImage(element, image, frag?, of another site?)
        es.raster_ver = -1;
        let n = node_of(es, a0);
        let g = node_of(es, a1);
        if n >= 0 { foreign_set(es, n, argc >= 4 && truthy(es, arg(es, ab, argc, 3))); }
        if n >= 0 && g >= 0 {
            es.node_img.remove(n); es.node_svg.insert(n, g);
            if argc >= 3 && a2.k == VK_STR && es.strs[a2.r].len > 0 { es.node_svg_frag.insert(n, a2.r); }
            else { let _f = es.node_svg_frag.remove(n); }
        }
        else if n >= 0 && a1.n < 0.0 { let _a = es.node_img.remove(n); let _b = es.node_svg.remove(n); let _f = es.node_svg_frag.remove(n); es.layout_ver = -1; touch_shown(es); }
        else if n >= 0 { es.node_svg.remove(n); let _f = es.node_svg_frag.remove(n); es.node_img.insert(n, a1.n as! i64); }
        return v_undef(), true;
    }
    if id == 1473 {
        // module(source, url, line, notify, host): [function, requests, imports, exports, async], see
        // compile_module_source
        let sid = web_str(es, a0);
        let su = es.strs[sid];
        let orig_realm = realm_now(es);
        let world = world_make(orig_realm, 0);
        let line_arg = arg(es, ab, argc, 2);
        let line_num: i64 = if line_arg.k == VK_NUM { line_arg.n as! i64 } else { 1 };
        let url_sid: i64 = if a1.k == VK_STR { a1.r } else { -1 };
        let host_arg = arg(es, ab, argc, 4);
        let can_cache = es.hosted && orig_realm >= 0 && orig_realm < es.realms.len && (es.realms[orig_realm].debug_mask & 8) == 0 && su.len > 0;
        var src_hash: u64 = 0;
        var url_hash: u64 = 0;
        var set_idx: i64 = 0;
        var set_base: i64 = 0;
        if can_cache {
            let s0: i64 = su.start;
            let slen: i64 = su.len;
            let head_n = if slen < 64 { slen } else { 64 };
            src_hash = str_hash_units(es.units[s0..s0 + head_n]);
            if slen > 64 { src_hash = (src_hash * 1099511628211) ^ str_hash_units(es.units[s0 + slen - 64..s0 + slen]); }
            if url_sid >= 0 { url_hash = str_hash(es, url_sid); }
            let mix = (src_hash ^ url_hash ^ ((slen as u64) * 2654435761) ^ ((line_num as! u64) * 31)) as! i64;
            set_idx = (mix ^ (mix >> 9)) & 511;
            set_base = set_idx << 1;
            for way in 2 {
                let hit = mod_sid_cache[set_base + way];
                if hit.script_idx >= 0 && hit.src_len == su.len && hit.line == line_num &&
                   hit.src_hash == src_hash && hit.url_hash == url_hash &&
                   hit.script_idx < es.scripts.len {
                    let si: i64 = hit.script_idx;
                    let unit = es.scripts[si];
                    if unit.out >= 0 && unit.entry == hit.tmpl && unit.files == hit.files &&
                       unit.idle <= KEEP_COLLECTIONS && unit.files >= 0 && unit.files < es.srcs.len {
                        let f = es.srcs[unit.files];
                        let fu: i64 = f.url;
                        if f.line == line_num && f.end - f.start == slen &&
                           (fu == url_sid || (fu >= 0 && url_sid >= 0 && str_eq(es, fu, url_sid))) &&
                           jit_str_eq_ascii(es.units[s0..s0 + slen], es.src[f.start..f.end]) != 0 {
                            es.compile_world = world;
                            let ran_sites = sites_ran(es, unit.entry);
                            if !ran_sites {
                                if host_arg.k == VK_NUM { es.src_host = host_arg.n as! i64; }
                                let hval = script_host(es, world);
                                let key = (orig_realm << 32) | unit.files;
                                if hval != f.host { es.mod_realm_hosts.insert(key, hval); }
                                else { es.mod_realm_hosts.remove(key); }
                                es.mod_out.clear();
                                for at in unit.constants + unit.out..script_end(es, si).constants {
                                    es.mod_out.push(val_unpack(es.consts[at]).n as! i64);
                                }
                                use_script(es, si, es.src.len);
                                es.compile_world = 0;
                                let notify = arg(es, ab, argc, 3);
                                if is_callable(es, notify) {
                                    let serial, ok = call3(es, notify, v_undef(), a0, a1, line_arg);
                                    if !ok { return v_undef(), false; }
                                    if serial.k == VK_NUM { number_script(es, unit.entry, serial.n as! i64); }
                                }
                                return v_obj(module_value(es, unit.entry, world)), true;
                            }
                            es.compile_world = 0;
                        }
                    }
                }
            }
        }
        let start = es.src.len;
        fast_units_to_utf8(es.src, es.units[su.start..su.start + su.len]);
        let end = es.src.len;
        source_is(es, a1, line_arg);
        if host_arg.k == VK_NUM { es.src_host = host_arg.n as! i64; }
        let file = es.srcs.len;
        let sc_before = es.scripts.len;
        es.compile_world = world;
        let t = compile_module_source(es, start, end);
        es.compile_world = 0;
        if t < 0 {
            if (es.realms[orig_realm].debug_mask & 8) != 0 && es.srcs.len > file {
                host_script_event(es, file, world, true);
            }
            return v_undef(), false;
        }
        if can_cache && end - start == su.len && es.scripts.len > 0 {
            var sc_idx: i64 = -1;
            if es.scripts.len > sc_before {
                let last = es.scripts.len - 1;
                if es.scripts[last].entry == t && es.scripts[last].out >= 0 { sc_idx = last; }
            } else {
                var k = es.scripts.len - 1;
                while k >= 0 {
                    if es.scripts[k].entry == t && es.scripts[k].out >= 0 { sc_idx = k; break; }
                    k -= 1;
                }
            }
            if sc_idx >= 0 {
                let fi = es.scripts[sc_idx].files;
                let fu = if fi >= 0 && fi < es.srcs.len { es.srcs[fi].url } else { -2 };
                if fu == url_sid || (fu >= 0 && url_sid >= 0 && str_eq(es, fu, url_sid)) {
                    var dst: i64 = -1;
                    for way in 2 {
                        let cur = mod_sid_cache[set_base + way];
                        if cur.script_idx < 0 || (cur.src_hash == src_hash && cur.url_hash == url_hash && cur.src_len == su.len && cur.line == line_num) {
                            dst = set_base + way;
                            break;
                        }
                    }
                    if dst < 0 {
                        let rr = (mod_sid_rr[set_idx] as i64) & 1;
                        mod_sid_rr[set_idx] = (rr ^ 1) as u8;
                        dst = set_base + rr;
                    }
                    mod_sid_cache[dst] = ModSidHit {
                        src_hash: src_hash,
                        url_hash: url_hash,
                        src_len: su.len as i32,
                        line: line_num as i32,
                        script_idx: sc_idx as i32,
                        tmpl: t as i32,
                        files: fi as i32,
                    };
                }
            }
        }
        let notify = arg(es, ab, argc, 3);
        if is_callable(es, notify) {
            let serial, ok = call3(es, notify, v_undef(), a0, a1, line_arg);
            if !ok { return v_undef(), false; }
            if serial.k == VK_NUM { number_script(es, t, serial.n as! i64); }
        }
        return v_obj(module_value(es, t, world)), true;
    }
    if id == 1852 { // defineModuleNS(ns, namesMap): install sorted enumerable getters and prevent extensions
        if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_PLAIN && a1.k == VK_OBJ && es.objs[a1.r].cls == OC_MAP && es.objs[a1.r].a >= 0 {
            let ns = a0.r;
            if es.objs[ns].proto >= 0 || !es.objs[ns].extensible || es.objs[ns].count != 1 ||
               own_prop(es, ns, key_sym(SYM_TO_STRING_TAG)) < 0 {
                return v_undef(), throw_type(es, "Invalid module namespace");
            }
            let tab = es.objs[a1.r].a;
            let sz: i64 = es.maptabs[tab].size;
            if sz > 0 {
                var keys: i64[>..] = [];
                var gets: i64[>..] = [];
                keys.resize(sz, 0);
                gets.resize(sz, 0);
                var n: i64 = 0;
                var e: i64 = es.maptabs[tab].first;
                while e >= 0 && n < sz {
                    let ent = es.mapents[e];
                    if ent.live && pv_k(ent.key) == VK_STR {
                        keys[n] = intern(es, pv_r(ent.key));
                        if !is_callable(es, val_unpack(ent.v)) { return v_undef(), throw_type(es, "Invalid module binding"); }
                        gets[n] = pv_r(ent.v);
                        n += 1;
                    }
                    e = ent.next;
                }
                if n <= 16 {
                    for i in 1..n {
                        let kv = keys[i];
                        let gv = gets[i];
                        var j = i - 1;
                        while j >= 0 && str_cmp(es, keys[j], kv) > 0 {
                            keys[j + 1] = keys[j];
                            gets[j + 1] = gets[j];
                            j -= 1;
                        }
                        keys[j + 1] = kv;
                        gets[j + 1] = gv;
                    }
                } else {
                    var start = n / 2;
                    while start > 0 {
                        start -= 1;
                        var root = start;
                        while root * 2 + 1 < n {
                            var child = root * 2 + 1;
                            if child + 1 < n && str_cmp(es, keys[child], keys[child + 1]) < 0 { child += 1; }
                            if str_cmp(es, keys[root], keys[child]) >= 0 { break; }
                            let tk = keys[root]; keys[root] = keys[child]; keys[child] = tk;
                            let tg = gets[root]; gets[root] = gets[child]; gets[child] = tg;
                            root = child;
                        }
                    }
                    var end = n - 1;
                    while end > 0 {
                        let tk = keys[end]; keys[end] = keys[0]; keys[0] = tk;
                        let tg = gets[end]; gets[end] = gets[0]; gets[0] = tg;
                        var root: i64 = 0;
                        while root * 2 + 1 < end {
                            var child = root * 2 + 1;
                            if child + 1 < end && str_cmp(es, keys[child], keys[child + 1]) < 0 { child += 1; }
                            if str_cmp(es, keys[root], keys[child]) >= 0 { break; }
                            let sk = keys[root]; keys[root] = keys[child]; keys[child] = sk;
                            let sg = gets[root]; gets[root] = gets[child]; gets[child] = sg;
                            root = child;
                        }
                        end -= 1;
                    }
                }
                for i in n {
                    let p = add_prop(es, ns, keys[i], v_undef(), PF_ENUM | PF_ACCESSOR);
                    set_access(es, p, gets[i], -1);
                }
            }
            proto_touch(es, ns);
            es.objs[ns].cls = OC_MODULE as i8;
            es.objs[ns].extensible = false;
            return v_undef(), true;
        }
        return v_undef(), throw_type(es, "Invalid module namespace");
    }
    if id == 1445 {
        // document.open can replace an unfinished network parser.
        if truthy(es, arg(es, ab, argc, 1)) { h_close(es); }
        html_open(es, node_of(es, a0));
        es.h.srcdoc = truthy(es, a2);
        es.doc_quirks = false; es.doc_limited = false;
        return v_undef(), true;
    }
    if id == 1462 {
        let id8 = utf8_of(es, web_str(es, a0));
        if id8 < 0 { return v_undef(), throw_length(es); }
        return fresh_text_result(es, id8), true;
    }
    if id == 1463 {
        let t = web_str(es, a0);
        let text, ok = charset_decode(es, ENC_UTF8, t, false, false, 0);
        return text, ok;
    }
    if id == 1597 || id == 1598 {
        let dst = arg(es, ab, argc, 1);
        if a0.k != VK_STR || dst.k != VK_OBJ { return v_null(), true; }
        if id == 1598 {
            let buffer = buffer_new(es, 0, dst.r);
            let start = es.bytes.len;
            fast_units_to_utf8(es.bytes, str_units(es, a0.r));
            es.objs[buffer].b = es.bytes.len - start;
            return v_obj(buffer), true;
        }
        let v = es.objs[dst.r];
        if v.cls != OC_HOST || v.a != TK_U8 { return v_null(), true; }
        let n = typed_len(es, dst.r);
        let start = if n > 0 { es.objs[v.b].a + v.c } else { 0 };
        let read, written = utf8_into(str_units(es, a0.r), es.bytes[start..start + n]);
        if written > 0 { shared_access(es, v.b, start, written, true); }
        let result = plain_obj(es);
        let r = atom(es, "read");
        let w = atom(es, "written");
        put_prop(es, result, r, v_int(read), PF_DEFAULT);
        put_prop(es, result, w, v_int(written), PF_DEFAULT);
        return v_obj(result), true;
    }
    if id == 1595 { return charset_encode(es, a0, arg(es, ab, argc, 1)); }
    if id == 1594 {
        let bytes = arg(es, ab, argc, 1);
        if a0.k != VK_STR { return v_null(), true; }
        let kind = charset_kind(es, a0.r);
        let fatal = arg(es, ab, argc, 2).r != 0;
        let stream = arg(es, ab, argc, 3).r != 0;
        let state = arg(es, ab, argc, 4).n as! i64;
        if bytes.k == VK_STR {
            let text, ok = charset_decode(es, kind, bytes.r, fatal, stream, state);
            return text, ok;
        }
        if bytes.k != VK_OBJ { return v_null(), true; }
        let v = es.objs[bytes.r];
        var s = TextInput { start: 0, len: 0, state: state, buffer: true };
        var buf: i64 = -1;
        if v.cls == OC_BUFFER { buf = bytes.r; s.start = v.a; s.len = v.b; }
        else if v.cls == OC_HOST {
            buf = v.b;
            s.start = es.objs[v.b].a + v.c;
            s.len = typed_len(es, bytes.r) * typed_size(v.a);
        } else { return v_null(), true; }
        if s.len > 0 { shared_access(es, buf, s.start, s.len, false); }
        let text, ok = charset_read(es, kind, s, fatal, stream);
        return text, ok;
    }
    if id == 1446 { // feed(html, final, records, hasDefinitions, prepared, slots)
        let records = arg(es, ab, argc, 2);
        let slots = arg(es, ab, argc, 5);
        es.hp_slots = slots.k == VK_OBJ;
        es.hp_observe = records.k == VK_OBJ;
        es.hp_custom = truthy(es, arg(es, ab, argc, 3));
        es.hp_prebuilt = node_of(es, arg(es, ab, argc, 4));
        if es.h.pending >= 0 { h_shadow_made(es, es.hp_prebuilt); es.hp_prebuilt = -1; }
        es.hp_simple = truthy(es, arg(es, ab, argc, 6));
        let s = html_feed(es, web_str(es, a0), truthy(es, a1));
        es.hp_simple = false;
        if s == HP_SHADOW { es.hp_event[0] = es.h.pending; es.hp_event[1] = es.hp_stack[es.hp_stack.len - 2]; }
        else if s == HP_PATCH { h_patch_event(es); }
        else if s == HP_SHADOW_END { es.hp_event[0] = es.h.closed; es.h.closed = -1; }
        return feed_answer(es, s, records, slots), true;
    }
    if id == 1684 {
        // scrollParts(): the groups of scroll markers that show, and the
        // buttons. scrollParts(group): its markers. With an element and a
        // name: that part of it. With an element and true: does it scroll?
        let l = array_new(es);
        style_now(es);
        if a1.k == VK_BOOL {
            let n = node_of(es, a0);
            return v_bool(n >= 0 && es.nodes[n].style >= 0 && scrolls_itself(es, n, es.nodes[n].style)), true;
        }
        if a0.k != VK_OBJ {
            if es.any_parts {
                for n in es.nodes.len {
                    if es.nodes[n].kind != NK_ELEMENT || es.nodes[n].style < 0 || !part_shown(es, n) { continue; }
                    if es.nodes[n].ns != NS_MARKERS && es.nodes[n].ns != NS_BUTTON && es.nodes[n].ns != 0 { continue; }
                    let p = if es.nodes[n].ns == 0 { n } else { es.nodes[n].parent as i64 };
                    if es.nodes[p].style >= 0 && node_root_shown(es, p) { el_push(es, l, v_node(es, n)); }
                }
            }
            return v_obj(l), true;
        }
        let n = node_of(es, a0);
        if a1.k == VK_STR {
            let ns: i64 = if str_eq_ascii(es, a1.r, "scroll-marker-group") { NS_MARKERS } else { NS_MARKER };
            let p = part_of(es, n, ns, 0);
            return if p >= 0 && part_shown(es, p) { v_node(es, p) } else { v_null() }, true;
        }
        if n >= 0 && es.nodes[n].ns == NS_MARKERS {
            var list: i64[>..] = [];
            markers_in(es, es.nodes[n].parent, list);
            for m in list { if !part_empty(es, m) { el_push(es, l, v_node(es, m)); } }
        }
        return v_obj(l), true;
    }
    if id == 1685 {
        // partAt(which[, part or null]): the part that 0 was hit last, 1 has
        // the pointer on it, 2 is held down, 3 has the focus. Sets it if told.
        let which = a0.n as! i64;
        var now = if which == 0 { es.hit_part } else if which == 1 { es.hover_part } else if which == 2 { es.press_part } else { es.focus_part };
        if a1.k == VK_OBJ || a1.k == VK_NULL {
            let to = if a1.k == VK_OBJ { node_of(es, a1) } else { -1 };
            if to != now {
                if which == 1 { es.hover_part = to; } else if which == 2 { es.press_part = to; } else { es.focus_part = to; }
                now = to;
                touch_shown(es);
            }
        }
        if now >= 0 && (!is_part(es, now) || !part_shown(es, now)) { now = -1; }
        return if now >= 0 { v_node(es, now) } else { v_null() }, true;
    }
    if id == 1686 {
        // partMark(marker, link or button, MARK_CURRENT or the like): is that
        // news? Without a mark: the one it has.
        let n = node_of(es, a0);
        let mark = if a1.k == VK_NUM { a1.n as! i64 } else { 0 };
        if a1.k != VK_NUM { return v_num((if n < 0 { 0 } else { nd_mark(es, n) }) as f64), true; }
        if n < 0 || nd_mark(es, n) == mark { return v_bool(false), true; }
        let x = nd_ext_at(es, n);
        es.node_ext[x].mark = mark as! i8;
        touch_shown(es);
        return v_bool(true), true;
    }
    if id == 1703 { // lastJob(f): calls f when no other microtask is left
        enqueue(es, Job { kind: JOB_CALLBACK, trace: es.async_current, a: a0, b: v_undef(), c: v_undef(), d: 1, ctx: es.ctx });
        return v_undef(), true;
    }
    if id == 1730 { // taskState(o): what the code runs for, null for nothing and false once its window is gone. Sets it to `o`
        let was = es.ctx;
        if argc > 0 { es.ctx = if a0.k == VK_OBJ { a0.r as! i32 } else { -1 }; }
        if es.realms[realm_now(es)].gone { return v_bool(false), true; }
        return if was < 0 { v_null() } else { v_obj(was) }, true;
    }
    if id == 1851 { return v_num(((page_ticks(es) - es.input_ticks) as f64) / 10.0), true; } // inputAgo(): milliseconds since the last input
    if id == 1731 { // idleFor(): milliseconds until the next timer or task, 0 when one waits already
        if es.task_head < es.page_tasks.len { return v_int(0), true; }
        var due = es.now_ticks + 10000;
        for t in es.timers { if t.live { due = min(due, t.due); } }
        // A timer comes up to a tenth after its delay is over: don't count that.
        return v_num(max(0.0, ((due - 1 - page_ticks(es)) as f64) / 10.0)), true;
    }
    if id == 1705 { let r = realm_now(es); es.realms[r].eval_guard = truthy(es, a0); return v_undef(), true; }
    if id == 1706 { let r = realm_now(es); es.realms[r].attr_guard = truthy(es, a0); return v_undef(), true; }
    if id == 1707 { // guarded(root): the elements in it with attributes that a policy may hold back
        let l = array_new(es);
        let root = node_of(es, a0);
        if root < 0 { return v_obj(l), true; }
        var n = root;
        while true {
            if es.nodes[n].kind == NK_ELEMENT && attrs_guarded(es, n) { el_push(es, l, v_node(es, n)); }
            if es.nodes[n].first >= 0 { n = es.nodes[n].first as i64; continue; }
            while n != root && es.nodes[n].next < 0 { n = es.nodes[n].parent as i64; }
            if n == root { break; }
            n = es.nodes[n].next as i64;
        }
        return v_obj(l), true;
    }
    if id == 1708 { // muteStyle(element): is its style attribute held back? muteStyle(element, true) holds it back.
        let n = node_of(es, a0);
        let a = if n < 0 { -1 } else { attr_find(es, n, A_STYLE) };
        if a < 0 { return v_bool(false), true; }
        if a1.k == VK_BOOL { es.attrs[a].resolved = -2; dom_touch(es); }
        return v_bool(es.attrs[a].resolved == -2), true;
    }
    if id == 1704 { return v_bool(a0.k == VK_OBJ && es.objs[a0.r].cls == OC_PROXY), true; }
    if id == 1710 { // cssSeek(text, start, stops, open): fast CSS scanner matching DECLS.seek. With open, gives what closes the text instead of a place in it
        if a0.k != VK_STR || a1.k != VK_NUM || a2.k != VK_STR { return v_int(-1), true; }
        let s = es.strs[a0.r];
        let st = es.strs[a2.r];
        let n = s.len;
        var i = a1.n as! i64;
        if i < 0 { i = 0; }
        let base = s.start;
        let stop_len = st.len;
        let stop0: i64 = if stop_len > 0 { es.units[st.start] as i64 } else { -1 };
        let stop1: i64 = if stop_len > 1 { es.units[st.start + 1] as i64 } else { -1 };
        var stk: u8[256] = [0; 256];
        var depth: i64 = 0;
        let want_open = truthy(es, arg(es, ab, argc, 3));
        var inner: i64 = 0; // the quote or bracket of the unclosed string or address, or '*' for a comment
        while i < n {
            while i < n {
                let cc = es.units[base + i] as i64;
                if cc == 123 || cc == 125 || cc == 40 || cc == 41 || cc == 91 || cc == 93 || cc == 59 || cc == 34 || cc == 39 || cc == 92 || cc == 47 { break; }
                i += 1;
            }
            if i >= n { break; }
            let c = es.units[base + i] as i64;
            if depth == 0 && (c == stop0 || c == stop1) { return v_int(i), true; }
            if c == 92 { i += 2; continue; }
            if c == 34 || c == 39 {
                let q = c;
                i += 1;
                while i < n {
                    let ch = es.units[base + i] as i64;
                    if ch == q || ch == 10 || ch == 13 || ch == 12 { break; }
                    if ch == 92 {
                        i += 1;
                        if i < n {
                            let h0 = es.units[base + i] as i64;
                            if (h0 >= 48 && h0 <= 57) || (h0 >= 65 && h0 <= 70) || (h0 >= 97 && h0 <= 102) {
                                var cnt: i64 = 1;
                                i += 1;
                                while cnt < 6 && i < n {
                                    let hx = es.units[base + i] as i64;
                                    if !((hx >= 48 && hx <= 57) || (hx >= 65 && hx <= 70) || (hx >= 97 && hx <= 102)) { break; }
                                    i += 1; cnt += 1;
                                }
                                if i < n {
                                    let ws = es.units[base + i] as i64;
                                    if ws == 13 && i + 1 < n && es.units[base + i + 1] as i64 == 10 { i += 2; }
                                    else if ws == 32 || ws == 9 || ws == 10 || ws == 13 || ws == 12 { i += 1; }
                                }
                            } else if h0 == 13 && i + 1 < n && es.units[base + i + 1] as i64 == 10 {
                                i += 2;
                            } else {
                                i += 1;
                            }
                        }
                    } else {
                        i += 1;
                    }
                }
                if i >= n { inner = q; }
                i += 1;
                continue;
            }
            if c == 47 && i + 1 < n && es.units[base + i + 1] as i64 == 42 {
                i += 2;
                while i + 1 < n && !(es.units[base + i] as i64 == 42 && es.units[base + i + 1] as i64 == 47) { i += 1; }
                if i + 1 >= n { inner = 42; break; }
                i += 2;
                continue;
            }
            if c == 40 && i >= 3 {
                let u1 = es.units[base + i - 1] as i64;
                let u2 = es.units[base + i - 2] as i64;
                let u3 = es.units[base + i - 3] as i64;
                if (u3 == 117 || u3 == 85) && (u2 == 114 || u2 == 82) && (u1 == 108 || u1 == 76) {
                    var ok_url = i == 3;
                    if !ok_url {
                        let p = es.units[base + i - 4] as i64;
                        ok_url = !(p == 45 || p == 95 || p == 92 || (p >= 48 && p <= 57) || (p >= 65 && p <= 90) || (p >= 97 && p <= 122));
                    }
                    if ok_url {
                        var k = i + 1;
                        let klim = min(n, i + 40);
                        while k < klim {
                            let ws = es.units[base + k] as i64;
                            if !(ws == 32 || ws == 9 || ws == 10 || ws == 13 || ws == 12) { break; }
                            k += 1;
                        }
                        if k >= n || (es.units[base + k] as i64 != 34 && es.units[base + k] as i64 != 39) {
                            i += 1;
                            while i < n && es.units[base + i] as i64 != 41 {
                                if es.units[base + i] as i64 == 92 { i += 1; }
                                i += 1;
                            }
                            if i >= n { inner = 41; }
                            i += 1;
                            continue;
                        }
                    }
                }
            }
            if c == 40 || c == 91 || c == 123 {
                if depth >= 256 { return v_int(-1), true; }
                stk[depth] = (if c == 40 { 41 } else if c == 91 { 93 } else { 125 }) as! u8;
                depth += 1;
            } else if depth > 0 && c == (stk[depth - 1] as i64) {
                depth -= 1;
                if stop_len == 0 && depth == 0 { return v_int(i), true; }
            }
            i += 1;
        }
        if want_open {
            let start = es.units.len;
            if inner != 0 { es.units.push(inner as! u16); }
            if inner == 42 { es.units.push(47); }
            while depth > 0 { depth -= 1; es.units.push(stk[depth] as u16); }
            return v_str(js_tail(es, start)), true;
        }
        return v_int(n), true;
    }
    if id == 1702 {
        let n = node_of(es, a0);
        if n >= 0 { return anchor_px_last(es, n, a1), true; }
        return anchor_shift(es, a0.k != VK_UNDEF), true;
    }
    if id >= 1690 && id <= 1693 || id == 1700 || id == 1701 { return native_snap(es, id, a0, a1, arg(es, ab, argc, 2), arg(es, ab, argc, 3), arg(es, ab, argc, 4)), true; }
    if id == 1695 { // mediaLook(element, time, length, flags)
        let n = node_of(es, a0);
        if n >= 0 {
            es.media_looks.insert(n, MediaLook { time: a1.n, length: a2.n, flags: arg(es, ab, argc, 3).n as! i64 });
            es.raster_ver = -1;
        }
        return v_undef(), true;
    }
    if id == 1699 { return native_run_picture(es, a0, a1, a2.k == VK_BOOL && a2.r != 0, arg(es, ab, argc, 3).n as! i64, arg(es, ab, argc, 4)), true; }
    if id == 1720 { // drawsContent(without bitmaps, more): false, or a number that changes with what canvases could draw of the page
        if !es.cvd_on { return v_bool(false), true; }
        if a1.k == VK_NUM { es.cvd_writes += a1.n as! i64; } // of these, so many are its own pictures
        return v_num((max(es.render_tree, es.render_all) + es.scroll_seq + (if truthy(es, a0) { 0 } else { es.paint_serial - es.cvd_writes })) as f64), true;
    }
    if (id >= 1716 && id <= 1719 || id >= 1721 && id <= 1723) { return drawable_native(es, id, a0, a1, ab, argc), true; }
    if id == 1698 { return native_hit_list(es, a0.n, a1.n), true; }
    if id == 1697 { // setStates(element, names between spaces)
        let n = node_of(es, a0);
        if n < 0 || a1.k != VK_STR { return v_undef(), true; }
        let x = nd_ext_at(es, n);
        es.node_ext[x].states = if es.strs[a1.r].len > 0 { intern(es, a1.r) as i32 } else { -1 };
        if ever_parsed_state { touch_document(es, n); }
        return v_undef(), true;
    }
    if id == 1696 { // scanAhead(source, state, list): how much of it was read
        let src = web_str(es, a0);
        let out = arg(es, ab, argc, 2);
        if a1.k != VK_OBJ || out.k != VK_OBJ { return v_num(0.0), true; }
        return v_num(scan_ahead(es, src, a1.r, out.r) as f64), true;
    }
    if id == 1694 { return native_box_edges(es, node_of(es, a0), a1.n as! i64), true; }
    if id == 1688 {
        // targetPlaces([element or null...]): of each its rectangle in the
        // viewport, its scroll margins, and its scroll-snap-align if it has one
        layout_update(es);
        let l = array_new(es);
        if a0.k != VK_OBJ { return v_obj(l), true; }
        for i in es.objs[a0.r].el_len {
            let n = node_of(es, el_get(es, a0.r, i));
            let st = if n >= 0 { es.nodes[n].style as i64 } else { -1 };
            if st < 0 { for _k in 9 { el_push(es, l, v_num(0.0)); } continue; }
            peek_inside(es, n);
            let r = node_rect(es, n);
            el_push(es, l, v_num(r.x)); el_push(es, l, v_num(r.y)); el_push(es, l, v_num(r.w)); el_push(es, l, v_num(r.h));
            for p in SCROLL_SIDES { el_push(es, l, v_num(s_len(es, st, p, 0.0))); }
            let snap, _which = kept_of(es, st, "scroll-snap-align", "", "", false);
            el_push(es, l, if snap >= 0 { v_str(snap) } else { v_num(0.0) });
        }
        return v_obj(l), true;
    }
    if id == 1687 {
        // partInfo(part): [what it is, its side, tabs, its group]. partInfo():
        // may there be any?
        if a0.k != VK_OBJ { return v_bool(es.any_parts), true; }
        let n = node_of(es, a0);
        if n < 0 || !is_part(es, n) { return v_null(), true; }
        let l = array_new(es);
        let ns = es.nodes[n].ns;
        let side = nd_side(es, n);
        el_push(es, l, v_num((0 - ns) as f64));
        el_push(es, l, v_num((if ns == NS_BUTTON { way_there(es, side, es.nodes[n].parent) } else { side }) as f64));
        let g = if ns == NS_MARKERS { n } else if ns == NS_BUTTON { -1 } else { group_of(es, n) };
        el_push(es, l, v_bool(g >= 0 && es.node_ext[es.nodes[g].ext].tabs));
        el_push(es, l, if g >= 0 { v_node(es, g) } else { v_null() });
        return v_obj(l), true;
    }
    if id == 1683 {
        // piAttrs(pi): the names and values in its data. piAttrs(string, name):
        // can an attribute have that value, or that name?
        if a0.k == VK_STR { return v_bool(xml_fits(es, a0.r, truthy(es, a1))), true; }
        let n = node_of(es, a0);
        if n < 0 || es.nodes[n].kind != 7 { return v_undef(), true; }
        let l = array_new(es);
        var list: i64[>..] = [];
        pi_attributes(es, es.nodes[n].data, list);
        for x in list { el_push(es, l, v_str(x)); }
        return v_obj(l), true;
    }
    if id == 1681 {
        // streamOpen(target, before, context name or null, its namespace, quirks, scripting, runs scripts, form):
        // the state of a new stream's parser
        let ctx = a2;
        return v_obj(stream_open(es, node_of(es, a0), node_of(es, a1), if ctx.k == VK_STR { intern(es, ctx.r) } else { -1 }, arg(es, ab, argc, 3).n as! i64,
            truthy(es, arg(es, ab, argc, 4)), truthy(es, arg(es, ab, argc, 5)), truthy(es, arg(es, ab, argc, 6)), node_of(es, arg(es, ab, argc, 7)))), true;
    }
    if id == 1682 {
        // streamFeed(state, html or null for the end, final, records, hasDefinitions, prepared, slots, rules, keep, simple)
        let records = arg(es, ab, argc, 3);
        let slots = arg(es, ab, argc, 6);
        let rules = arg(es, ab, argc, 7);
        let keep = arg(es, ab, argc, 8);
        es.hp_slots = slots.k == VK_OBJ;
        es.hp_observe = records.k == VK_OBJ;
        es.hp_custom = truthy(es, arg(es, ab, argc, 4));
        es.hp_prebuilt = node_of(es, arg(es, ab, argc, 5));
        if rules.k == VK_OBJ { es.hp_rules = rules.r; }
        if keep.k == VK_OBJ {
            es.hp_judged = true;
            for i in es.objs[keep.r].el_len { es.hp_keep.push(if truthy(es, el_get(es, keep.r, i)) { 1 } else { 0 }); }
        }
        es.hp_simple = truthy(es, arg(es, ab, argc, 9));
        let ends = a1.k != VK_STR;
        let s = stream_feed(es, a0.r, if ends { A_EMPTY } else { a1.r }, truthy(es, a2), es.hp_prebuilt, ends);
        es.hp_rules = -1;
        es.hp_judged = false;
        es.hp_keep.clear();
        es.hp_simple = false;
        return feed_answer(es, s, records, slots), true;
    }
    if id == 1447 { // rest(): the source feed left
        if es.h.end == es.h.pos { return v_str(A_EMPTY), true; }
        let id2 = str_push(es, Str { start: es.h.pos, len: es.h.end - es.h.pos });
        return v_str(manage_result(es, id2)), true;
    }
    if id == 1448 {
        es.hp_slots = a1.k == VK_OBJ;
        es.hp_observe = a0.k == VK_OBJ;
        h_eof(es); h_close(es);
        while es.hp_options.len > 0 {
            es.hp_seen.push(es.hp_options[es.hp_options.len - 1]);
            es.hp_options.resize(es.hp_options.len - 1);
        }
        finish_parse_changes(es, a0, a1);
        return v_undef(), true;
    }
    if id == 1449 {
        let l = array_new(es);
        for i in es.hp_seen.len { el_push(es, l, v_node(es, es.hp_seen[i])); }
        es.hp_seen.clear();
        return v_obj(l), true;
    }
    if id == 1480 {
        if a0.k == VK_BOOL && a0.r != 0 { return v_int(es.element_ver), true; }
        return v_int(es.dom_ver), true;
    }
    if id == 1569 { // thrownAt(error, explicit): reportError has a caller but no throw.
        var pos = es.thrown_pos;
        let explicit = truthy(es, a1);
        if explicit {
            var i = es.fp - 1;
            pos = -1;
            while i >= 0 {
                let frame = es.frames[i];
                if !is_prelude(es, frame.tmpl) { pos = code_pos(es, frame.tmpl, frame.pc); break; }
                i -= 1;
            }
        } else if a0.k == VK_OBJ && a0.r != es.syntax_error { return v_null(), true; }
        let k, line, col = source_place(es, pos);
        if k < 0 && !explicit { return v_null(), true; }
        let l = array_new(es);
        if k >= 0 && es.srcs[k].url >= 0 { el_push(es, l, v_str(es.srcs[k].url)); } else { el_push(es, l, v_str(A_EMPTY)); }
        el_push(es, l, v_int(line)); el_push(es, l, v_int(col));
        // Reporting an arbitrary value must not call its getters or toString.
        if explicit && a0.k == VK_OBJ {
            var message = atom(es, "[object Object]");
            if es.objs[a0.r].cls == OC_ERROR {
                let name = own_text(es, a0.r, A_NAME);
                let detail = own_text(es, a0.r, A_MESSAGE);
                message = if name >= 0 { name } else { ctor_name(es, a0.r) };
                if detail >= 0 && es.strs[detail].len > 0 {
                    if es.strs[message].len > 0 { message = str_concat(es, message, atom(es, ": ")); }
                    message = if message < 0 { detail } else { str_concat(es, message, detail) };
                    if message < 0 { message = A_EMPTY; }
                }
            }
            el_push(es, l, v_str(message));
        }
        return v_obj(l), true;
    }
    if id == 1680 {
        // scriptHost(): the number of the running script. scriptHost(true):
        // of the one that threw last. scriptHost(n): the source compiled next
        // belongs to script n.
        if a0.k == VK_NUM { es.src_host = a0.n as! i64; return v_undef(), true; }
        return v_int(if truthy(es, a0) { host_at(es, es.thrown_pos) } else { running_host(es, world_make(realm_now(es), 0)) }), true;
    }
    if id == 1572 { // top(node, on, source): update the top layer and optional popover invoker
        let n = node_of(es, a0);
        // Query the previously rendered box without forcing a layout.
        if argc == 1 { return v_bool(n >= 0 && es.nodes[n].box >= 0), true; }
        var w: i64 = 0;
        for i in es.tops.len { let t = es.tops[i]; if t != n { es.tops[w] = t; w += 1; } }
        es.tops.resize(w);
        es.top_sources.remove(n);
        if truthy(es, a1) {
            es.tops.push(n);
            let source = node_of(es, a2);
            if source >= 0 { es.top_sources.insert(n, source); }
        }
        touch_top(es, n);
        return v_undef(), true;
    }
    if id == 1571 { es.no_timers = true; es.timer_seq = 0; for i in es.timers.len { es.timers[i].live = false; } return v_undef(), true; }
    if id == 1580 {
        if a0.k != VK_STR || a1.k != VK_STR { return v_undef(), true; }
        return stream_codec(es, a0.r, a1.r, a2.r != 0, arg(es, ab, argc, 3).r != 0), true;
    }
    if id == 1623 {
        if a0.k != VK_STR { return v_int(-1), true; }
        return v_int(codec_open(es, a0.r, truthy(es, a1))), true;
    }
    if id == 1624 {
        if a1.k != VK_STR { return v_undef(), true; }
        return codec_step(es, a0.n as! i64, a1.r, truthy(es, a2)), true;
    }
    if id == 1625 {
        codec_close(es, a0.n as! i64);
        return v_undef(), true;
    }
    if id == 1709 { // places(): node, line, column and 1 for a doubled attribute, of each script and style of the last feed
        let l = array_new(es);
        for i in es.hp_places.len { el_push(es, l, if i % 4 == 0 { v_node(es, es.hp_places[i]) } else { v_int(es.hp_places[i]) }); }
        es.hp_places.clear();
        return v_obj(l), true;
    }
    if id == 1570 { return v_int(es.hp_lines), true; } // feedLines(): the lines that the last feed went through
    if id == 1566 { let u = web_str(es, a0); return v_int(ns_index(es, u)), true; }
    if id == 1565 { // target(id before parsing, matched element, or null)
        let r = es.shown;
        if es.targets.contains(r) { let _o = es.targets.remove(r); }
        if a0.k == VK_STR { es.targets.insert(r, web_str(es, a0)); }
        else if a0.k == VK_OBJ {
            let n = node_of(es, a0);
            if n >= 0 { es.targets.insert(r, -2 - n); }
        }
        touch_shown(es);
        es.layout_struct_dirty = true;
        return v_undef(), true;
    }
    if id == 1485 { if a0.k == VK_BOOL { es.doc_quirks = truthy(es, a0); touch_shown(es); } return v_bool(es.doc_quirks), true; }
    if id == 1486 { // list(array, prototype, isNodeList): the array's elements in an object that is no array
        if a0.k != VK_OBJ || a1.k != VK_OBJ { return v_undef(), true; }
        let o = obj_new(es, a1.r, OC_ARGUMENTS);
        // Only static NodeLists may take the original NodeList length
        // getter fast path. DOMRectList and FileList use separate brands.
        if truthy(es, a2) { es.objs[o].d = 1; }
        let k = es.objs[a0.r].el_len;
        el_reserve(es, o, k);
        let s = es.objs[o].el_start;
        for i in k { es.els[s + i] = val_pack(el_get(es, a0.r, i)); }
        es.objs[o].el_len = k;
        return v_obj(o), true;
    }
    if id == 1487 { // count(list, requireStaticNodeList)
        if truthy(es, a1) && (a0.k != VK_OBJ || es.objs[a0.r].cls != OC_ARGUMENTS || es.objs[a0.r].d != 1) {
            throw_type(es, "Illegal invocation");
            return v_undef(), false;
        }
        if a0.k == VK_OBJ { return v_int(es.objs[a0.r].el_len), true; }
        return v_int(0), true;
    }
    if id == 1488 || id == 1489 {
        let n = node_of(es, a0);
        if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
        if id == 1488 { // putAttr(n, name, value, namespace, local name)
            let nm = intern(es, web_str(es, a1));
            let vl = web_str(es, a2);
            let nsv = arg(es, ab, argc, 3).n as! i64;
            let lo = intern(es, web_str(es, arg(es, ab, argc, 4)));
            attr_put(es, n, nm, vl, nsv, lo);
            return v_undef(), true;
        }
        // dropAttr(n, namespace, local name)
        attr_drop(es, n, a1.n as! i64, intern(es, web_str(es, a2)));
        return v_undef(), true;
    }
    if id >= 1481 && id <= 1484 {
        let n = node_of(es, a0);
        if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
        if id == 1481 { // attrs(n): name, local name, namespace and value of each
            let l = array_new(es);
            var a = es.nodes[n].attr;
            while a >= 0 {
                let d = es.attrs[a];
                el_push(es, l, v_str(d.name));
                if d.local >= 0 { el_push(es, l, v_str(d.local)); } else { el_push(es, l, v_str(d.name)); }
                el_push(es, l, v_int(d.ns));
                el_push(es, l, v_str(d.val));
                a = d.next;
            }
            return v_obj(l), true;
        }
        if id == 1482 { // attrNS(n, name, namespace, local name)
            let at = attr_find(es, n, intern(es, web_str(es, a1)));
            if at >= 0 {
                es.attrs[at].ns = a2.n as! i32;
                let lo = intern(es, web_str(es, arg(es, ab, argc, 3)));
                if lo != es.attrs[at].name {
                    es.attrs[at].local = lo as i32;
                    attr_note_bloom(es, lo);
                }
            }
            return v_undef(), true;
        }
        if id == 1483 { es.nodes[n].ns = a1.n as! i32; if es.nodes[n].ns == 2 { math_seen(es); } return v_undef(), true; }
        // doctype(n, public id, system id)
        if a1.k == VK_STR { es.nodes[n].data = a1.r as i32; nd_set_value(es, n, a2.r); }
        let l = array_new(es);
        if es.nodes[n].data >= 0 { el_push(es, l, v_str(es.nodes[n].data)); } else { el_push(es, l, v_str(A_EMPTY)); }
        let nv = nd_value(es, n);
        if nv >= 0 { el_push(es, l, v_str(nv)); } else { el_push(es, l, v_str(A_EMPTY)); }
        return v_obj(l), true;
    }
    if id == 1732 { return v_num(es.form_ver as f64), true; }
    if id == 2167 {
        if es.fp > 0 && is_prelude(es, es.frames[es.fp - 1].tmpl) &&
           a0.k == VK_OBJ && es.objs[a0.r].cls == OC_PROXY && es.objs[a0.r].callable {
            es.objs[a0.r].html_dda = true;
            es.has_html_dda = true;
        }
        return a0, true;
    }
    if id == 2165 { // tokenList(the proxy of a new one)
        if a0.k == VK_OBJ && es.objs[a0.r].cls == OC_PROXY { es.objs[a0.r].c = LIST_TOKENS; }
        return v_undef(), true;
    }
    if id == 2166 { // shadowTree(n): the elements in it and in the shadow trees there, each of these after its host
        let root = node_of(es, a0);
        if root < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
        let l = array_new(es);
        // Where to go on once a shadow tree is done.
        var tops: i64[>..] = [root];
        var hosts: i64[>..] = [];
        var c = root;
        while c >= 0 {
            var next: i64 = -1;
            var host: i64 = -1;
            if es.nodes[c].kind == NK_ELEMENT {
                el_push(es, l, v_node(es, c));
                host = c;
                next = nd_shadow(es, c);
            }
            if next >= 0 { hosts.push(host); tops.push(next); c = next; continue; }
            next = node_next(es, c, tops[tops.len - 1]);
            while next < 0 && hosts.len > 0 {
                host = hosts[hosts.len - 1];
                hosts.resize(hosts.len - 1); tops.resize(tops.len - 1);
                next = node_next(es, host, tops[tops.len - 1]);
            }
            c = next;
        }
        return v_obj(l), true;
    }
    if id >= 2161 && id <= 2164 {
        if id == 2164 { return data_name(es, a0.r), true; }
        let n = node_of(es, a0);
        if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
        if id == 2163 { return data_value(es, n, a1.r), true; }
        let val = attr_get(es, n, atom_of(es, a1.r));
        if id == 2161 { return v_bool(token_seen(es, val, 0, 0, a2.r)), true; }
        return edit_token(es, val, a2.r, truthy(es, arg(es, ab, argc, 3))), true;
    }
    if id == 2160 {
        // formNamed(form, name, whether images count)
        let f = node_of(es, a0);
        if f < 0 || a1.k != VK_STR { return v_null(), true; }
        return form_named(es, f, a1.r, truthy(es, arg(es, ab, argc, 2))), true;
    }
    if id == 1733 {
        // radioGroup(n, whether only the checked ones)
        let n = node_of(es, a0);
        let checked = truthy(es, a1);
        let l = array_new(es);
        var at = if n < 0 { -1 } else { radio_group(es, n) };
        while at >= 0 {
            let r = es.radios[at].node;
            if !checked || (es.nodes[r].state & (NS_CHECKED as u16)) != 0 { el_push(es, l, v_node(es, r)); }
            at = es.radios[at].next;
        }
        return v_obj(l), true;
    }
    if id == 1652 {
        let n = node_of(es, a0);
        if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
        return v_node(es, parsed_form_get(es, n)), true;
    }
    if id == 1667 { // press(what a pointer went down on, the same, or null, what else is active)
        let raw = node_of(es, a0);
        let h = if raw >= 0 && es.hit_copy >= 0 && es.nodes[raw].name == A_USE && use_around(es, es.hit_copy) == raw { es.hit_copy } else { raw };
        let also = node_of(es, arg(es, ab, argc, 2));
        let end = if raw < 0 { -1 } else if a1.k == VK_NUM { IN_DETAILS } else { pointer_end(es, raw, truthy(es, a1)) };
        if h != es.pressed || also != es.pressed_also || end != es.pressed_end {
            let old_h = es.pressed; let old_end = es.pressed_end; let old_also = es.pressed_also;
            es.pressed = h;
            es.pressed_also = also;
            es.pressed_end = end;
            if es.uses_active { mark_pointer_change(es, false, old_h, old_end, old_also, h, end, also); }
        }
        return v_undef(), true;
    }
    if id == 1668 { // picker(select): its ::picker(select) if that can show, or null
        let n = node_of(es, a0);
        if n < 0 { return v_null(), true; }
        style_now(es);
        if is_details(es, n) {
            let inside = nd_picker(es, n);
            return if inside >= 0 { v_node(es, inside) } else { v_null() }, true;
        }
        let pick = picker_of(es, n);
        if pick < 0 || !base_control(es, n) || es.nodes[pick].state & (SELECT_BASE as u16) == 0 { return v_null(), true; }
        return v_node(es, pick), true;
    }
    if id == 1679 {
        // openedDetails(): the details elements that the parser made open
        // since the last time, or null.
        if es.parser_opened.len == 0 { return v_null(), true; }
        let l = array_new(es);
        for i in es.parser_opened.len {
            let n = es.parser_opened[i];
            if n < es.nodes.len && is_details(es, n) { el_push(es, l, v_node(es, n)); }
        }
        es.parser_opened.clear();
        return v_obj(l), true;
    }
    if id == 1669 {
        // contents(select): its <selectedcontent> elements that show the option
        // selected in it, or null. With nothing given: is there any at all?
        if a0.k != VK_OBJ { return v_bool(es.any_content), true; }
        let n = node_of(es, a0);
        if n < 0 || !es.any_content { return v_null(), true; }
        let l = array_new(es);
        var c = node_next(es, n, n);
        while c >= 0 {
            if is_el(es, c, A_SELECTEDCONTENT) && content_select(es, c) == n { el_push(es, l, v_node(es, c)); }
            c = node_next(es, c, n);
        }
        return v_obj(l), true;
    }
    if id >= 1670 && id <= 1673 {
        let n = node_of(es, a0);
        if n < 0 { return v_null(), true; }
        if id == 1673 { // selectOf(option): the select it belongs to, or null
            let s, _group = option_owner(es, n);
            return if s >= 0 { v_node(es, s) } else { v_null() }, true;
        }
        if id == 1670 { // options(select)
            let l = array_new(es);
            var c = node_next(es, n, n);
            while c >= 0 {
                if is_option_of(es, c, n) { el_push(es, l, v_node(es, c)); }
                c = node_next(es, c, n);
            }
            return v_obj(l), true;
        }
        if id == 1671 {
            // choice(select, nobody chose, none by itself): the last option that
            // was chosen, or the first that can be.
            let unmarked = truthy(es, a1);
            let bare = truthy(es, a2);
            var first: i64 = -1;
            var last: i64 = -1;
            var c = node_next(es, n, n);
            while c >= 0 && !(unmarked && first >= 0) {
                if is_option_of(es, c, n) {
                    if (es.nodes[c].state & NS_SELECTED) != 0 { last = c; }
                    if first < 0 && !bare && !node_disabled(es, c) { first = c; }
                }
                c = node_next(es, c, n);
            }
            if last >= 0 && !unmarked { first = last; }
            return if first >= 0 { v_node(es, first) } else { v_null() }, true;
        }
        // choose(select, option or null, by hand or script): it and no other
        let one = node_of(es, a1);
        let dirty = if truthy(es, a2) { NS_SEL_DIRTY as u16 } else { 0 as u16 };
        var c = node_next(es, n, n);
        while c >= 0 {
            if is_option_of(es, c, n) {
                es.nodes[c].state = if c == one { es.nodes[c].state | (NS_SELECTED as u16) | dirty } else { es.nodes[c].state & ~(NS_SELECTED as u16) };
            }
            c = node_next(es, c, n);
        }
        touch_control(es, n, 0, false);
        return v_undef(), true;
    }
    if id >= 1450 { return native_layout(es, id, a0, a1, a2); }
    if id == 1400 {
        var key: i64 = 0;
        if a0.k == VK_STR { key = intern(es, a0.r); } else { key = a0.n as! i64; }
        // A prelude constructor may need the matching intrinsic in
        // the new target's realm when its prototype is a primitive.
        if a2.k == VK_OBJ && es.objs[a2.r].cls == OC_FUNC {
            let name = atom(es, "constructorDefault");
            let prior = es.hidden_syms.get(name);
            var sym: i64 = -1;
            if prior { sym = prior; } else {
                sym = sym_new(es, name);
                es.syms[sym].private_kind = 2;
                es.hidden_syms.insert(name, sym);
            }
            put_prop(es, a2.r, key_sym(sym), v_int(key), 0);
        }
        key += realm_now(es) << 40;
        es.gc_owned.push(RealmRoot { realm: realm_now(es), key: key, obj: a1.r });
        if es.protos.contains(key) { es.protos.update(key, a1.r) { it = a1.r; }; } else { es.protos.insert(key, a1.r); }
        proto_cache_gen += 1;
        return v_undef(), true;
    }
    if id == 1401 {
        let kind = a0.n as! i64;
        var name: i64 = -1;
        if a1.k == VK_STR { name = intern(es, a1.r); }
        else if kind == NK_TEXT { name = atom(es, "#text"); }
        else if kind == NK_COMMENT { name = atom(es, "#comment"); }
        else if kind == NK_DOCUMENT { name = atom(es, "#document"); }
        else { name = atom(es, "#document-fragment"); }
        let n = node_new(es, kind, name);
        if a2.k == VK_NUM { es.nodes[n].ns = a2.n as! i32; if es.nodes[n].ns == 2 { math_seen(es); } }
        if kind == NK_TEXT || kind == NK_COMMENT || kind == 4 || kind == 7 { es.nodes[n].data = A_EMPTY as i32; }
        return v_node(es, n), true;
    }
    if id == 1435 {
        let had = es.focus;
        let had_seen = es.focus_seen;
        let had_part = es.focus_part;
        if a1.k == VK_BOOL { es.focus_seen = truthy(es, a1); }
        if a0.k == VK_NULL { es.focus = -1; }
        else if a0.k == VK_OBJ { es.focus = node_of(es, a0); }
        if es.focus >= 0 && !node_connected(es, es.focus) { es.focus = -1; }
        if es.focus != had { es.focus_part = -1; }
        mark_focus_change(es, had, had_seen, had_part, es.focus, es.focus_seen);
        return v_node(es, es.focus), true;
    }
    if id == 1436 { // hover(what the pointer is on, whether it's on the select's picker, what else is hovered)
        var h = node_of(es, a0);
        let end = if h < 0 { -1 } else if a1.k == VK_NUM { IN_DETAILS } else { pointer_end(es, h, truthy(es, a1)) };
        let also = node_of(es, arg(es, ab, argc, 2));
        if h >= 0 && es.hit_copy >= 0 && es.nodes[h].name == A_USE && use_around(es, es.hit_copy) == h { h = es.hit_copy; }
        if h != es.hover || end != es.hover_end || also != es.hover_also {
            let old_h = es.hover; let old_end = es.hover_end; let old_also = es.hover_also;
            es.hover = h; es.hover_end = end; es.hover_also = also;
            mark_pointer_change(es, true, old_h, old_end, old_also, h, end, also);
        }
        return v_undef(), true;
    }
    if id == 1437 {
        let r = realm_now(es);
        if a0.k == VK_BOOL && a0.r != 0 {
            // The first same-origin navigation may reuse its initial
            // Window. Give it a new Document, leaving the old tree intact
            // for script that still holds a reference.
            show_realm(es, r);
            let d = node_new(es, NK_DOCUMENT, atom(es, "#document"));
            es.doc_realm.remove(es.doc);
            es.doc_realm.insert(d, r);
            es.realms[r].doc = d;
            es.doc = d;
            es.focus = -1; es.hover = -1; es.hover_also = -1; es.focus_part = -1;
            es.doc_sx = 0.0; es.doc_sy = 0.0;
            touch_shown(es);
        }
        let d = if es.realms.len > 1 { es.realms[r].doc } else { es.doc };
        return v_node(es, if d < 0 { es.doc } else { d }), true;
    }
    if id == 1438 { return v_bool(node_of(es, a0) >= 0), true; }
    if id == 1440 { host_post(es, web_str(es, a0), web_str(es, a1), a2, arg(es, ab, argc, 3), arg(es, ab, argc, 4)); return v_undef(), true; }
    if id == 1441 {
        // run(source, url, line, notify, host): evaluate as a global script
        let sid = web_str(es, a0);
        let start = es.src.len;
        let su = es.strs[sid];
        fast_units_to_utf8(es.src, es.units[su.start..su.start + su.len]);
        let end = es.src.len;
        source_is(es, a1, arg(es, ab, argc, 2));
        let host = arg(es, ab, argc, 4);
        if host.k == VK_NUM { es.src_host = host.n as! i64; }
        let file = es.srcs.len;
        let script, world = compile_global(es, start, end);
        if script < 0 {
            if (es.realms[world_realm(world)].debug_mask & 8) != 0 && es.srcs.len > file {
                host_script_event(es, file, world, true);
            }
            return v_undef(), false;
        }
        let whole = es.objs[script].a;
        es.tmpls[whole].flags = es.tmpls[whole].flags | (TF_SCRIPT as! u16);
        let notify = arg(es, ab, argc, 3);
        if is_callable(es, notify) {
            let serial, ok = call3(es, notify, v_undef(), a0, a1, arg(es, ab, argc, 2));
            if !ok { return v_undef(), false; }
            if serial.k == VK_NUM { number_script(es, whole, serial.n as! i64); }
        }
        return call0(es, v_obj(script), v_obj(realm_this(es, world)));
    }
    if id == 1443 { if a0.k == VK_OBJ { es.realms[realm_now(es)].hooks = a0.r; } return v_undef(), true; }

    // Everything below takes a node first.
    let n = node_of(es, a0);
    if n < 0 { throw_type(es, "Illegal invocation"); return v_undef(), false; }
    if id == 1432 {
        // A value replaces these. An array is the texts of a style sheet's rules.
        sheet_parts_drop(es, n);
        if a1.k == VK_OBJ && es.objs[a1.r].cls == OC_ARRAY {
            es.sheet_parts.push(SheetParts { owner: n, texts: a1.r });
            if es.sheet_base.contains(n) { clear_sheet_sources(es, n); }
            touch_sheets(es, n);
            return v_undef(), true;
        }
    }
    match id {
        1402 => { return v_int(es.nodes[n].kind), true; },
        1403 => { return v_str(es.nodes[n].name), true; },
        1404 => { return v_int(es.nodes[n].ns), true; },
        1405 => { return v_node(es, es.nodes[n].parent), true; },
        1406 => { return v_node(es, es.nodes[n].first), true; },
        1407 => { return v_node(es, es.nodes[n].last), true; },
        1408 => { return v_node(es, es.nodes[n].next), true; },
        1409 => { return v_node(es, es.nodes[n].prev), true; },
        1410 => { if es.nodes[n].kind == NK_DOCTYPE { return v_null(), true; } return v_str_or_null(es.nodes[n].data), true; },
        1411 => { let ds = web_str(es, a1); if !(es.nodes[n].kind == NK_ELEMENT || es.nodes[n].kind == NK_DOCUMENT || es.nodes[n].kind == NK_FRAGMENT) { change_text(es, n, ds); } return v_undef(), true; },
        1412 => {
            let c = node_of(es, a1);
            if c < 0 { return v_undef(), true; }
            node_detach(es, c);
            node_insert(es, n, c, node_of(es, a2));
            return v_undef(), true;
        },
        1413 => { // remove(n, whether it is only moved, and keeps the pointer)
            let at = es.hover;
            node_detach(es, n);
            if truthy(es, a1) { es.hover = at; }
            return v_undef(), true;
        },
        1414 => { // attr(element, name[, only one without a namespace])
            let nm = intern(es, web_str(es, a1));
            return v_str_or_null(if argc > 2 { attr_get_ns0(es, n, nm) } else { attr_get(es, n, nm) }), true;
        },
        1415 => {
            let nm = intern(es, web_str(es, a1));
            let vl = web_str(es, a2);
            attr_set(es, n, nm, vl);
            if nm == A_STYLE && argc > 3 {
                let resolved = arg(es, ab, argc, 3);
                if resolved.k == VK_STR {
                    let i = attr_find(es, n, nm);
                    es.attrs[i].resolved = resolved.r;
                }
            }
            return v_undef(), true;
        },
        1416 => { attr_del(es, n, intern(es, web_str(es, a1))); return v_undef(), true; },
        1417 => {
            let out = array_new(es);
            var a = es.nodes[n].attr;
            while a >= 0 { el_push(es, out, v_str(es.attrs[a].name)); a = es.attrs[a].next; }
            return v_obj(out), true;
        },
        1418 => { return node_text(es, text_content(es, n)); },
        1419 => { let c = node_clone(es, n, truthy(es, a1)); return v_node(es, c), true; },
        1420 => { let o = node_of(es, a1); return v_bool(o >= 0 && node_contains(es, n, o)), true; },
        1421 => { return v_int(node_order(es, n, node_of(es, a1))), true; },
        1422 => { let scripts = argc < 3 || truthy(es, a2); return node_text(es, html_of(es, n, truthy(es, a1), scripts)); },
        1423 => {
            // parse(target, contextName | null for a document, html, context namespace):
            // whether a document is in quirks mode
            var ctx: i64 = -1;
            if a1.k == VK_STR { ctx = intern(es, a1.r); }
            let ns = arg(es, ab, argc, 3);
            var nsi: i64 = 0;
            if ns.k == VK_NUM { nsi = ns.n as! i64; }
            // Detached documents have their own compatibility mode. Pass
            // it to this parse without changing the active page's mode.
            let mode = arg(es, ab, argc, 5);
            let quirks = if mode.k == VK_BOOL { truthy(es, mode) } else { es.doc_quirks };
            let scripts = argc < 5 || truthy(es, arg(es, ab, argc, 4));
            return v_bool(html_parse(es, web_str(es, a2), n, ctx, nsi, quirks, scripts)), true;
        },
        1424 => {
            let l = sel_compile(es, web_str(es, a1));
            if l < 0 { return v_undef(), true; }
            let all = truthy(es, a2);
            let saved_q = es.doc_quirks;
            if argc >= 4 { es.doc_quirks = truthy(es, arg(es, ab, argc, 3)); }
            let mark = es.sel_out.len;
            sel_query(es, n, l, all);
            es.doc_quirks = saved_q;
            if all { return node_list(es, mark), true; }
            var r: i64 = -1;
            if es.sel_out.len > mark { r = es.sel_out[mark]; }
            es.sel_out.resize(mark);
            return v_node(es, r), true;
        },
        1425 => {
            let l = sel_compile(es, web_str(es, a1));
            if l < 0 { return v_undef(), true; }
            let saved_q = es.doc_quirks;
            if argc >= 3 { es.doc_quirks = truthy(es, a2); }
            let hit = es.nodes[n].kind == NK_ELEMENT && sel_list_match(es, n, l, n);
            es.doc_quirks = saved_q;
            return v_bool(hit), true;
        },
        1444 => {
            let l = sel_compile(es, web_str(es, a1));
            if l < 0 { return v_undef(), true; }
            let saved_q = es.doc_quirks;
            if argc >= 3 { es.doc_quirks = truthy(es, a2); }
            var c = n;
            var hit: i64 = -1;
            while c >= 0 && es.nodes[c].kind == NK_ELEMENT {
                if sel_list_match(es, c, l, n) { hit = c; break; }
                c = es.nodes[c].parent;
            }
            es.doc_quirks = saved_q;
            if hit >= 0 { return v_node(es, hit), true; }
            return v_null(), true;
        },
        1426 => { return v_node(es, template_content(es, n)), true; },
        1427 => {
            if truthy(es, a1) && nd_shadow(es, n) < 0 {
                let fr = node_new(es, NK_FRAGMENT, atom(es, "#document-fragment"));
                nd_set_host(es, fr, n);
                nd_set_shadow(es, n, fr);
                if argc >= 3 && truthy(es, a2) { nd_set_shadow_closed(es, fr, true); }
                // What is in the element isn't shown from now on.
                if es.nodes[n].first >= 0 { touch_document(es, n); }
                else if touch_in(es, n, SHADOW_ALONE) { es.layout_struct_dirty = true; style_mark(es, n); }
                if es.any_dom_inspect {
                    let r = dom_mut_realm(es, n);
                    if r >= 0 { dom_mut_push(es, r, 6, n, fr, -1, -1, -1); }
                }
            }
            return v_node(es, nd_shadow(es, n)), true;
        },
        1428 => { return v_node(es, nd_host(es, n)), true; },
        1429 => { return v_bool(node_connected(es, n)), true; },
        1430 => { return v_node(es, node_root(es, n)), true; },
        1431 => {
            if es.sheet_parts.len > 0 { sheet_parts_join(es); }
            return v_str_or_null(nd_value(es, n)), true;
        },
        1432 => {
            if es.sheet_base.contains(n) { clear_sheet_sources(es, n); }
            if is_nullish(a1) { nd_set_value(es, n, -1); } else { let vs = web_str(es, a1); nd_set_value(es, n, vs); }
            if es.has_field_sizing && es.nodes[n].kind == NK_ELEMENT && touch_node(es, n) {
                // A control may be as big as its value.
                es.layout_struct_dirty = true;
                style_mark(es, n);
            }
            if argc >= 3 && a2.k == VK_STR && es.strs[a2.r].len > 0 {
                es.sheet_base.insert(n, a2.r);
                // Equal text can come from different URLs on a later load.
                let key = ((n + 1) << 32) | nd_value(es, n);
                es.sheet_by_str.remove(key);
                es.sheet_by_str.remove(key | (1 << 31));
                let ranges = arg(es, ab, argc, 3);
                if ranges.k == VK_OBJ && es.objs[ranges.r].cls == OC_ARRAY {
                    let count: i64 = es.objs[ranges.r].el_len;
                    var i: i64 = 0;
                    while i + 2 < count {
                        let lo = el_get(es, ranges.r, i);
                        let hi = el_get(es, ranges.r, i + 1);
                        let url = el_get(es, ranges.r, i + 2);
                        if url.k != VK_STR { break; }
                        es.sheet_sources.insert((n << 32) + i / 3, CssSourceRange { lo: lo.n as! i64, hi: hi.n as! i64, base: url.r });
                        i += 3;
                    }
                }
            }
            // Without a value it can be of another type.
            if es.nodes[n].name == A_STYLE || es.nodes[n].name == A_LINK { touch_sheets(es, n); }
            else if is_nullish(a1) { touch_document(es, n); } else { touch_control(es, n, 0, true); }
            return v_undef(), true;
        },
        1433 => { return v_int(es.nodes[n].state), true; },
        1434 => {
            let was = es.nodes[n].state;
            es.nodes[n].state = a1.n as! u16;
            if es.asks_defined && ((was ^ es.nodes[n].state) & (NS_CUSTOM as u16)) != 0 { es.sd_full = true; es.dom_ver += 1; }
            // A custom element that is set up can be a control from then on.
            if ((was ^ es.nodes[n].state) & ((NS_CUSTOM | NS_FORM_ASSOC) as u16)) != 0 { es.form_ver += 1; }
            if (es.nodes[n].state & (NS_XML_DOC as u16)) != 0 { es.has_xml_docs = true; }
            let changed = (was ^ es.nodes[n].state) as i64;
            if changed != 0 && (changed & ~768) == 0 { touch_top(es, n); } else { touch_control(es, n, changed, false); }
            return v_undef(), true;
        },
        1439 => {
            // kids(n, elementsOnly)
            let out = array_new(es);
            let only = truthy(es, a1);
            var c = es.nodes[n].first;
            while c >= 0 {
                if !only || es.nodes[c].kind == NK_ELEMENT { el_push(es, out, v_node(es, c)); }
                c = es.nodes[c].next;
            }
            return v_obj(out), true;
        },
        1442 => { return v_bool(node_disabled(es, n)), true; },
        _ => { return v_undef(), true; },
    }
}
