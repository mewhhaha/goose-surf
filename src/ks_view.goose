// The styles and boxes of a document that isn't shown.
//
// The engine has one set of styles, boxes and all that goes with them, for the
// document shown. Showing another one only notes whose they are (es.left_view): they
// are good again if that one is back before the other needed its own.
import ks_dom;

// The version of all that realm r's document looks like by itself.
fn own_ver(es: const Es&, r: i64) -> i64 { return max(es.render_all, es.realms[r].render_ver); }
fn view_asks(es: const Es&, r: i64) -> ViewAsks {
    let x = es.realms[r];
    return ViewAsks {
        doc: x.doc, focus: x.focus, hover: x.hover, focus_part: x.focus_part, adopted: x.adopted, quirks: x.quirks, limited: x.limited, doc_lang: x.doc_lang,
        vw: x.vw, vh: x.vh, dpr: x.dpr, zoom: x.frame_zoom, sx: x.sx, sy: x.sy, hidden: x.frame_hidden, layout_off: x.layout_off,
        mobile: x.mobile, print: x.print, dark: x.dark, reduced: x.reduced, media_type: x.media_type, contrast: x.contrast,
        forced_colors: x.forced_colors, reduced_transparency: x.reduced_transparency, inverted_colors: x.inverted_colors, dark_owner: x.dark_owner,
    };
}
// Is realm r's document what it was when it was left?
fn view_holds(es: const Es&, v: KeptView, r: i64) -> bool { return v.realm == r && v.own_ver == own_ver(es, r) && v.asks == view_asks(es, r); }
// Another document than realm r's, whose fields are in es.realms[r] by now, is
// about to be shown.
fn view_leave(es: Es&, r: i64) {
    if es.left_view.realm >= 0 || es.style_ver < 0 || es.hover_also >= 0 || es.hover_part >= 0 || es.press_part >= 0 { return; }
    es.left_view = KeptView {
        realm: r, dom_ver: es.dom_ver, own_ver: own_ver(es, r), style_ver: es.style_ver, layout_ver: es.layout_ver, flow_ver: es.flow_ver,
        sd_full: es.sd_full, struct_dirty: es.layout_struct_dirty, asks: view_asks(es, r),
    };
}
// The versions of what is there again. No other document's changes count.
fn view_versions(es: Es&, v: KeptView) {
    es.style_ver = if v.style_ver == v.dom_ver { es.dom_ver } else { v.style_ver };
    es.layout_ver = if v.layout_ver == v.dom_ver { es.dom_ver } else { v.layout_ver };
    es.flow_ver = if v.flow_ver == v.dom_ver { es.dom_ver } else { v.flow_ver };
    es.sd_full = v.sd_full;
    es.layout_struct_dirty = v.struct_dirty;
}
// Realm r's document is shown, and es.style_ver and the like are reset.
fn view_return(es: Es&, r: i64) {
    if es.left_view.realm != r { return; }
    if view_holds(es, es.left_view, r) { view_versions(es, es.left_view); }
    es.left_view.realm = -1;
}
// What styles or boxes are made of changed without a new version of a document.
fn view_forget(es: Es&) { es.left_view.realm = -1; }
