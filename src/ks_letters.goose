// What letters look like past their font and size: the features of a font a
// style asks for, small capitals, and the first letter of a block.
import ks_shape;
import ks_columns;
import ks_fontrules;
import dictionary;

// ------------------------------------------------------------ features of fonts
// Match canvas textSetup for languages where a common Latin ligature
// can obscure the distinction between dotted and dotless i.
fn dotted_i_lang(es: Es&, lang: i64) -> bool {
    if lang < 0 { return false; }
    return lang_matches(es, lang, atom(es, "tr")) || lang_matches(es, lang, atom(es, "az")) ||
        lang_matches(es, lang, atom(es, "crh")) || lang_matches(es, lang, atom(es, "tt")) ||
        lang_matches(es, lang, atom(es, "ba"));
}
// Which region's shapes of ideographs a language is written with; 0 for no
// matter. Only some fonts have more than one.
fn lang_region(es: Es&, lang: i64) -> i64 {
    if !es.has_locl || lang < 0 { return 0; }
    if lang_matches(es, lang, atom(es, "ja")) { return 5; }
    if lang_matches(es, lang, atom(es, "ko")) { return 4; }
    if !lang_matches(es, lang, atom(es, "zh")) { return 0; }
    if str_holds(es, lang, "-hk") || str_holds(es, lang, "-mo") { return 3; }
    return if str_holds(es, lang, "-hant") || str_holds(es, lang, "-tw") { 2 } else { 1 };
}
const REGION_TAGS: i64[6] = [0, 0x5A485320, 0x5A485420, 0x5A484820, 0x4B4F5220, 0x4A414E20];    // ZHS ZHT ZHH KOR JAN
// What a font has for a region, or -1.
fn region_system(es: const Es&, gsub: i64, region: i64) -> i64 {
    let scripts = gsub + fu16(es, gsub + 4);
    // A damaged font may say it has thousands of each.
    var steps: i64 = 0;
    for i in min(fu16(es, scripts), 1024) {
        let script = scripts + fu16(es, scripts + 2 + i * 6 + 4);
        for j in fu16(es, script + 2) {
            steps += 1;
            if steps > 16384 { return -1; }
            let e = script + 4 + j * 6;
            if fu32(es, e) == REGION_TAGS[region] { return script + fu16(es, e + 4); }
        }
    }
    return -1;
}
fn has_regions(es: const Es&, gsub: i64) -> bool {
    for k in 1..REGION_TAGS.len { if region_system(es, gsub, k) >= 0 { return true; } }
    return false;
}
// Adds the lookups of a feature that a region has: `locl` gives it its own shapes.
fn region_lookups(es: Es&, gsub: i64, region: i64, tag: i64) {
    let sys = region_system(es, gsub, region);
    if sys < 0 { return; }
    let feats = gsub + fu16(es, gsub + 6);
    let list = gsub + fu16(es, gsub + 8);
    for i in fu16(es, sys + 4) {
        let e = feats + 2 + fu16(es, sys + 6 + i * 2) * 6;
        if fu32(es, e) != tag { continue; }
        let f = feats + fu16(es, e + 4);
        if es.looks.len > MANY_LOOKUPS * 64 { return; }
        for j in min(fu16(es, f + 2), MANY_LOOKUPS) {
            let look = list + fu16(es, list + 2 + fu16(es, f + 4 + j * 2) * 2);
            let kind = fu16(es, look);
            if kind == 1 || kind == 7 && fu16(es, look + 4) > 0 && fu16(es, look + fu16(es, look + 6) + 2) == 1 { es.looks.push(look); }
        }
    }
}
// Does a language change the letters of a font?
fn lang_letters(es: Es&, lang: i64) -> bool { return dotted_i_lang(es, lang) || lang_region(es, lang) > 0; }
// Does any style ask for a feature of its font?
fn feats_look(es: Es&) {
    // A reusable flow pass only changes dimensions or text. Avoid
    // walking attributes again on every size read during a resize.
    if !es.flow_reuse {
        es.feats_lang = lang_letters(es, es.doc_lang);
        let lang = atom(es, "lang");
        let xml_lang = atom(es, "xml:lang");
        for i in es.attrs.len {
            let a = es.attrs[i];
            if (a.name == lang || a.name == xml_lang) && lang_letters(es, a.val) {
                es.feats_lang = true;
                break;
            }
        }
    }
    es.feat_of.clear();
    es.font_axes.clear();
    es.caps_st.clear();
    let font = atom(es, "font");
    var was: i64 = -1;
    // Styles only add to these until all are made anew. A page with many custom
    // properties has far more of them than a change adds.
    let from = es.feats_seen;
    es.feats_seen = es.cvars.len;
    for i in from..es.cvars.len {
        if es.feats_at >= 0 { break; }
        let v = es.cvars[i];
        if v.val < 0 || dict_or(es.keep_bits, v.name, 0) != KEEP_FONT_FEATURE { continue; }
        if v.name == font {
            if v.val == was { continue; }
            was = v.val;
            if !font_says_more(es, v.val) { continue; }
        }
        es.feats_at = i;
    }
    es.feats_used = es.feats_lang || es.feats_at >= 0;
}
// Does a font shorthand ask for more than layout keeps in its rows?
fn font_says_more(es: const Es&, text: i64) -> bool {
    return str_holds(es, text, "small-caps") || str_holds(es, text, "condensed") || str_holds(es, text, "expanded");
}
fn str_holds(es: const Es&, id: i64, w: const u8[:]) -> bool {
    let s = es.strs[id];
    var i: i64 = 0;
    while i + w.len <= s.len {
        var ok = true;
        for c, k in w { var u = es.units[s.start + i + k] as i64; if u >= 'A' && u <= 'Z' { u += 32; } if u != (c as i64) { ok = false; break; } }
        if ok { return true; }
        i += 1;
    }
    return false;
}
// The same, but capitals count.
fn str_says(es: const Es&, id: i64, w: const u8[:]) -> bool {
    let s = es.strs[id];
    for i in max(0, s.len - w.len + 1) {
        var ok = true;
        for c, k in w { if es.units[s.start + i + k] != c as u16 { ok = false; break; } }
        if ok { return true; }
    }
    return false;
}
// The small capitals a style asks for: 1 for small letters, 2 for all, 3 for
// large letters only.
fn caps_said(es: Es&, st: i64) -> i64 {
    let v, _w = kept_of(es, st, "font-variant-caps", "font-variant", "font", true);
    if v < 0 { return 0; }
    if str_holds(es, v, "all-small-caps") || str_holds(es, v, "all-petite-caps") { return 2; }
    if str_holds(es, v, "small-caps") || str_holds(es, v, "petite-caps") { return 1; }
    if str_holds(es, v, "unicase") { return 3; }
    return 0;
}
// Those that have to be made, as the font has none.
fn caps_of(es: Es&, st: i64) -> i64 {
    if !es.feats_lang && (st < 0 || es.styles[st].feat_owner < 0) { return 0; }
    let c = caps_said(es, st);
    if c == 0 { return 0; }
    if face_has(es, style_face_plain(es, st), if c == 3 { "unic" } else { "smcp" }) { return 0; }
    if st >= 0 && s_kw(es, st, X_FONT_SYNTHESIS_SMALL_CAPS) == W_NONE { return 0; }
    return c;
}
// Has the font text is mostly in a feature?
fn first_face(es: const Es&, face: i64) -> i64 {
    let f = es.faces[face];
    if f.chain >= 0 { for k in f.chain_n { let x = es.links[f.chain + k]; if x.face >= 0 { return x.face as i64; } } }
    return face;
}
fn has_even_figures(es: Es&, face: i64) -> bool {
    let at = first_face(es, face);
    if es.faces[at].tnum < 0 { let has = face_has(es, at, "tnum"); es.faces[at].tnum = if has { 1 } else { 0 }; }
    return es.faces[at].tnum > 0;
}
fn face_has(es: Es&, face: i64, tag: const u8[:]) -> bool {
    let f = es.faces[first_face(es, face)];
    if f.gsub == 0 { return false; }
    let n = es.looks.len;
    find_lookups(es, f.gsub, tag, 1, 7);
    let any = es.looks.len > n;
    es.looks.resize(n, 0);
    return any;
}
// Asks for a feature, or for which of its glyphs when it has more than one.
fn feat_put(out: u8[>..]&, tag: const u8[:], on: bool) { feat_pick(out, tag, if on { 1 } else { 0 }); }
fn feat_pick(out: u8[>..]&, tag: const u8[:], n: i64) {
    let pick = ('0' + min(n, 70)) as! u8;
    // the last said is what counts
    var i: i64 = 0;
    while i + 5 <= out.len {
        var same = true;
        for k in 4 { if out[i + 1 + k] != tag[k] { same = false; } }
        if same { out[i] = pick; return; }
        i += 5;
    }
    out.push(pick);
    for k in 4 { out.push(tag[k]); }
}
// A shorthand or a reverted declaration can change any inherited feature.
// Stop at the first style that needs the full cascade.
fn local_features(es: const Es&, st: i64, parent: i64) -> bool {
    var v = es.styles[st].vars;
    let stop = es.styles[parent].vars;
    while v >= 0 && v != stop {
        if dict_or(es.keep_bits, es.cvars[v].name, 0) == KEEP_FONT_FEATURE { return true; }
        v = es.cvars[v].next;
    }
    return false;
}
// The features a style asks for, as a text like `-kern+smcp`; -1 for none.
fn feat_spec(es: Es&, st_in: i64, face: i64) -> i64 {
    // Petite caps depend on the face. Language can change the ligatures
    // without a declaration, so keep those documents keyed by element.
    var st = st_in;
    if !es.feats_lang {
        let fo = es.styles[st].feat_owner as i64;
        if fo < 0 { return -1; }
        st = fo;
    }
    let key = (st << 32) | face;
    let hit = es.feat_of.get(key);
    if hit { return hit; }
    var owner = st;
    var out: u8[>..] = [];
    var v, w = kept_of(es, st, "font-kerning", "font", "font", true);
    if v >= 0 && w == 0 && str_holds(es, v, "none") { feat_put(out, "kern", false); }
    v, w = kept_of(es, st, "font-language-override", "", "font", true);
    let named = v >= 0 && w == 0 && str_holds(es, v, "\"");
    let dotted = named && (str_says(es, v, "TRK") || str_says(es, v, "AZE") || str_says(es, v, "CRT") || str_says(es, v, "TAT"));
    if dotted || !named && es.feats_lang && dotted_i_lang(es, element_lang(es, es.styles[st].node)) {
        feat_put(out, "liga", false);
        feat_put(out, "clig", false);
    }
    if es.feats_lang && es.has_locl {
        let region = lang_region(es, element_lang(es, es.styles[st].node));
        if region > 0 { let tag = [REGION_TAG, 'l', 'o', 'c']; feat_pick(out, tag[..], region); }
    }
    v, w = kept_of(es, st, "font-variant-emoji", "font-variant", "font", true);
    if v >= 0 && w < 2 {
        let wish = if str_holds(es, v, "text") { 1 } else if str_holds(es, v, "emoji") { 2 } else if str_holds(es, v, "unicode") { 3 } else { 0 };
        if wish > 0 { let tag = [EMOJI_TAG, 'e', 'm', 'o']; feat_pick(out, tag[..], wish); }
    }
    v, w = kept_of(es, st, "font-variant-ligatures", "font-variant", "font", true);
    if v >= 0 && w < 2 {
        if str_eq_ascii(es, v, "none") || str_holds(es, v, "no-common") { feat_put(out, "liga", false); feat_put(out, "clig", false); }
        if str_eq_ascii(es, v, "none") || str_holds(es, v, "no-contextual") { feat_put(out, "calt", false); }
        if str_holds(es, v, "discretionary-") && !str_holds(es, v, "no-discretionary-") { feat_put(out, "dlig", true); }
        if str_holds(es, v, "historical-lig") && !str_holds(es, v, "no-historical-") { feat_put(out, "hlig", true); }
    }
    v, w = kept_of(es, st, "font-variant-numeric", "font-variant", "font", true);
    if v >= 0 && w < 2 {
        if str_holds(es, v, "oldstyle-nums") { feat_put(out, "onum", true); }
        if str_holds(es, v, "lining-nums") { feat_put(out, "lnum", true); }
        if str_holds(es, v, "proportional-nums") { feat_put(out, "pnum", true); }
        if str_holds(es, v, "tabular-nums") { feat_put(out, "tnum", true); }
        if str_holds(es, v, "diagonal-fractions") { feat_put(out, "frac", true); }
        if str_holds(es, v, "stacked-fractions") { feat_put(out, "afrc", true); }
        if str_holds(es, v, "ordinal") { feat_put(out, "ordn", true); }
        if str_holds(es, v, "slashed-zero") { feat_put(out, "zero", true); }
    }
    v, w = kept_of(es, st, "font-variant-position", "font-variant", "font", true);
    if v >= 0 && w < 2 {
        if str_holds(es, v, "super") { feat_put(out, "sups", true); }
        else if str_holds(es, v, "sub") { feat_put(out, "subs", true); }
    }
    v, w = kept_of(es, st, "font-variant-alternates", "font-variant", "font", true);
    if v >= 0 && w < 2 && str_holds(es, v, "historical-forms") { feat_put(out, "hist", true); }
    if v >= 0 && w < 2 && es.font_values.count > 0 { feats_named(es, v, face_family(es, face), out); }
    v, w = kept_of(es, st, "font-palette", "", "font", true);
    if v >= 0 && w == 0 && !str_eq_ascii(es, v, "normal") { palette_put(out, palette_id(es, FontPalette { base: -4, over: v })); }
    v, w = kept_of(es, st, "font-variant-east-asian", "font-variant", "font", true);
    if v >= 0 && w < 2 {
        if str_holds(es, v, "jis78") { feat_put(out, "jp78", true); }
        if str_holds(es, v, "jis83") { feat_put(out, "jp83", true); }
        if str_holds(es, v, "jis90") { feat_put(out, "jp90", true); }
        if str_holds(es, v, "jis04") { feat_put(out, "jp04", true); }
        if str_holds(es, v, "simplified") { feat_put(out, "smpl", true); }
        if str_holds(es, v, "traditional") { feat_put(out, "trad", true); }
        if str_holds(es, v, "full-width") { feat_put(out, "fwid", true); }
        if str_holds(es, v, "proportional-width") { feat_put(out, "pwid", true); }
        if str_holds(es, v, "ruby") { feat_put(out, "ruby", true); }
    }
    let t, tw = kept_of(es, st, "font-variant-caps", "font-variant", "font", true);
    if t >= 0 {
        let c = caps_said(es, st);
        let petite = str_holds(es, t, "petite-caps") && face_has(es, face, "pcap");
        if c == 1 || c == 2 { feat_put(out, if petite { "pcap" } else { "smcp" }, true); }
        if c == 2 { feat_put(out, if petite { "c2pc" } else { "c2sc" }, true); }
        if c == 3 { feat_put(out, "unic", true); }
        if tw < 2 && str_holds(es, t, "titling-caps") { feat_put(out, "titl", true); }
    }
    v, w = kept_of(es, st, "font-feature-settings", "-webkit-font-feature-settings", "font", true);
    if v >= 0 && w < 2 { feats_read(es, v, out); }
    var r: i64 = -1;
    if out.len > 0 { r = atom(es, out[..]); }
    es.feat_of.insert(key, r);
    if owner != st { es.feat_of.insert((owner << 32) | face, r); }
    return r;
}
// The palette goes along with the features, as a tag no font has.
const PALETTE_TAG: u8 = 1;
const REGION_TAG: u8 = 2;    // and so does the region of its language
const EMOJI_TAG: u8 = 3;     // and how it wants its emoji
fn palette_put(out: u8[>..]&, p: i64) {
    let tag = [PALETTE_TAG, ('0' + ((p >> 8) & 15)) as! u8, ('0' + ((p >> 4) & 15)) as! u8, ('0' + (p & 15)) as! u8];
    feat_pick(out, tag[..], min(p >> 12, 15));
}
// The family a page gave a face, or the first of a list; -1 when it's not its own.
fn face_family(es: const Es&, face: i64) -> i64 {
    var id = face;
    if es.faces[id].chain >= 0 && es.faces[id].chain_n > 0 { id = es.links[es.faces[id].chain].face; }
    if id < 0 { return -1; }
    if es.faces[id].base >= 0 { id = es.faces[id].base; }
    for w in es.web_fonts { if w.face == id && w.live && w.realm == es.shown { return w.family; } }
    return -1;
}
// Adds the features font-variant-alternates has by a font's own names.
fn feats_named(es: Es&, v: i64, family: i64, out: u8[>..]&) {
    let s = es.strs[v];
    let end = s.start + s.len;
    var i = s.start;
    while i < end {
        let lo = i;
        while i < end && es.units[i] != '(' as u16 && es.units[i] != ' ' as u16 { i += 1; }
        if i >= end || es.units[i] != '(' as u16 { i += 1; continue; }
        let kind = font_value_kind(es, lo, i);
        i += 1;
        while i < end && es.units[i] != ')' as u16 {
            while i < end && (es.units[i] == ' ' as u16 || es.units[i] == ',' as u16) { i += 1; }
            let from = i;
            while i < end && es.units[i] != ' ' as u16 && es.units[i] != ',' as u16 && es.units[i] != ')' as u16 {
                // The space after an escape is of it.
                if es.units[i] == '\\' as u16 { i += 2; while i < end && css_hex(es.units[i] as i64) >= 0 { i += 1; } if i < end && es.units[i] == ' ' as u16 { i += 1; } }
                else { i += 1; }
            }
            i = min(i, end);
            if i == from { continue; }
            let name = font_value_name(es, from, i);
            let found = dict_or(es.font_values, font_value_key(es, family, kind, name), -1);
            if found < 0 { continue; }
            let q = es.strs[found];
            for k in q.len {
                let n = (es.units[q.start + k] as i64) - 1;
                if kind == 's' { feat_pick(out, "salt", n); }
                else if kind == 'w' { feat_pick(out, "swsh", n); feat_pick(out, "cswh", n); }
                else if kind == 'o' { feat_pick(out, "ornm", n); }
                else if kind == 'a' { feat_pick(out, "nalt", n); }
                else if n > 0 && n < 100 {
                    var tag: u8[4] = ['s', 's', ('0' + n / 10) as! u8, ('0' + n % 10) as! u8];
                    if kind == 'c' {
                        tag[0] = 'c'; tag[1] = 'v';
                        // the second number says which of its glyphs
                        feat_pick(out, tag[..], if q.len > 1 { (es.units[q.start + 1] as i64) - 1 } else { 1 });
                        break;
                    }
                    if n <= 20 { feat_put(out, tag[..], true); }
                }
            }
        }
        i += 1;
    }
}
// Adds the features a font-feature-settings asks for.
fn feats_read(es: const Es&, v: i64, out: u8[>..]&) {
    let s = es.strs[v];
    var i: i64 = 0;
    while i + 5 < s.len {
        let q = es.units[s.start + i];
        if (q != '"' as u16 && q != '\'' as u16) || es.units[s.start + i + 5] != q { i += 1; continue; }
        var tag: u8[4] = [0; 4];
        for k in 4 { tag[k] = ((es.units[s.start + i + 1 + k] as i64) % 128) as! u8; }
        i += 6;
        while i < s.len && is_css_space(es.units[s.start + i] as i64) { i += 1; }
        let c: i64 = if i < s.len { es.units[s.start + i] as i64 } else { 0 };
        let c2: i64 = if i + 1 < s.len { es.units[s.start + i + 1] as i64 } else { 0 };
        var n: i64 = if (c | 32) == 'o' && (c2 | 32) == 'f' { 0 } else { 1 };
        if c >= '0' && c <= '9' { n = 0; while i < s.len && es.units[s.start + i] >= '0' as u16 && es.units[s.start + i] <= '9' as u16 { n = min(n * 10 + (es.units[s.start + i] as i64) - '0', 1000); i += 1; } }
        feat_pick(out, tag[..], n);
    }
}
fn tag_is(a: const u8[:], b: const u8[:]) -> bool { return a[0] == b[0] && a[1] == b[1] && a[2] == b[2] && a[3] == b[3]; }
// A face, or each of a list, with some features on or off. Those its
// @font-face asks for come first. With spec -1 there are only those.
recursive fn face_variant(es: Es&, face: i64, spec: i64) -> i64 {
    let key = (face << 32) | (spec + 1);
    let hit = es.feat_faces.get(key);
    if hit { return hit; }
    face_load(es, face);
    while es.faces.len < BUILTIN_FACES { es.faces.push(Face {}); }
    var f = es.faces[face];
    if f.chain >= 0 {
        let at = es.links.len;
        for k in f.chain_n { let x = es.links[f.chain + k]; es.links.push(x); }
        for k in f.chain_n { let x = es.links[at + k].face; if x >= 0 { let to = face_variant(es, x, spec); es.links[at + k].face = to; } }
        let back = face_variant(es, f.back, spec);
        f = es.faces[face];
        f.chain = at;
        f.back = back;
        f.emoji = max(es.faces[back].emoji, 0);
        f.no_rlig = es.faces[back].no_rlig;
    } else {
        if f.base < 0 { f.base = face; }
        var both: u8[>..] = [];
        if f.own_feats >= 0 { feats_read(es, f.own_feats, both); }
        if spec >= 0 {
            let s = es.strs[spec];
            for i in s.len / 5 {
                var tag: u8[4] = [0; 4];
                for k in 4 { tag[k] = (es.units[s.start + i * 5 + 1 + k] as i64) as! u8; }
                feat_pick(both, tag[..], (es.units[s.start + i * 5] as i64) - '0');
            }
        }
        var ligs: u8[>..] = [];
        var subs: u8[>..] = [];
        for t in "ligarligclig" { ligs.push(t); }
        var picks: u8[>..] = [];
        var region: i64 = 0;
        if f.whole { for t in USUAL_FEATURES { subs.push(t); } for _i in subs.len / 4 { picks.push(1); } }
        for i in both.len / 5 {
            var tag: u8[4] = [0; 4];
            for k in 4 { tag[k] = both[i * 5 + 1 + k]; }
            let pick = (both[i * 5] as i64) - '0';
            let on = pick > 0;
            if tag[0] == PALETTE_TAG { f.palette = pick * 4096 + ((tag[1] as i64) - '0') * 256 + ((tag[2] as i64) - '0') * 16 + (tag[3] as i64) - '0'; continue; }
            if tag[0] == REGION_TAG { region = pick; continue; }
            if tag[0] == EMOJI_TAG { f.emoji = pick; continue; }
            var known = false;
            for j in ligs.len / 4 {
                var same = true;
                for k in 4 { if ligs[j * 4 + k] != tag[k] { same = false; } }
                if same { known = true; if !on { ligs[j * 4] = 0; } }
            }
            if tag_is(tag[..], "rlig") { f.no_rlig = !on; }
            if tag[0] == 'k' && tag[1] == 'e' && tag[2] == 'r' && tag[3] == 'n' { f.nokern = !on; known = true; }
            // Asked for by the page, the widths of marks aren't changed further.
            if on && (tag_is(tag[..], "halt") || tag_is(tag[..], "palt") || tag_is(tag[..], "vhal") || tag_is(tag[..], "vpal") ||
                tag_is(tag[..], "hwid") || tag_is(tag[..], "pwid") || tag_is(tag[..], "fwid") || tag_is(tag[..], "qwid") || tag_is(tag[..], "twid")) { f.fixed_marks = true; }
            if on && f.gpos > 0 && (tag_is(tag[..], "vhal") || tag_is(tag[..], "vpal")) {
                f.vhal_at = es.looks.len;
                find_lookups(es, f.gpos, tag[..], 1, 9);
                f.vhal_n = es.looks.len - f.vhal_at;
            }
            if on && f.gpos > 0 && (tag_is(tag[..], "halt") || tag_is(tag[..], "palt")) {
                f.halt_at = es.looks.len;
                find_lookups(es, f.gpos, tag[..], 1, 9);
                f.halt_n = es.looks.len - f.halt_at;
            }
            var usual = false;
            for j in subs.len / 4 {
                var same = true;
                for k in 4 { if subs[j * 4 + k] != tag[k] { same = false; } }
                if same { usual = true; picks[j] = pick as! u8; }
            }
            if on { for k in 4 { if !usual { subs.push(tag[k]); } if !known { ligs.push(tag[k]); } } if !usual { picks.push(pick as! u8); } }
        }
        if f.gsub > 0 {
            f.ligs_at = es.looks.len;
            find_lookups(es, f.gsub, ligs[..], 4, 7, f.at_axes);
            f.ligs_n = es.looks.len - f.ligs_at;
            f.subs_at = es.looks.len;
            if region > 0 { region_lookups(es, f.gsub, region, 0x6C6F636C); }
            if f.at_axes >= 0 { for t in "rvrn" { subs.push(t); } picks.push(1); }
            if subs.len > 0 { find_lookups(es, f.gsub, subs[..], 1, 7, f.at_axes, picks[..]); }
            f.subs_n = es.looks.len - f.subs_at;
            let vert = es.looks.len;
            if region > 0 { region_lookups(es, f.gsub, region, 0x76657274); }
            if es.looks.len > vert { f.vert_at = vert; f.vert_n = es.looks.len - vert; }
        }
    }
    f.varied = true;
    es.faces.push(f);
    es.feat_faces.insert(key, es.faces.len - 1);
    return es.faces.len - 1;
}
// The glyph a face's features put in place of one.
fn glyph_swap(es: const Es&, face: i64, g0: i64) -> i64 {
    let f = es.faces[face];
    return glyph_substitute(es, f.subs_at, f.subs_n, g0);
}
fn glyph_substitute(es: const Es&, at: i64, n: i64, g0: i64) -> i64 {
    var g = g0;
    for q in n {
        let look = es.looks[at + q] & 0xFFFFFFFFFF;
        let pick = es.looks[at + q] >> 40;
        for k in fu16(es, look + 4) {
            let sub = sub_table(es, look, k);
            let c = coverage(es, sub + fu16(es, sub + 2), g);
            if c < 0 { continue; }
            if pick > 0 {
                let set = sub + fu16(es, sub + 6 + c * 2);
                if pick <= fu16(es, set) { g = fu16(es, set + pick * 2); }
            } else if fu16(es, sub) == 1 { g = (g + fu16(es, sub + 4)) & 0xFFFF; } else { g = fu16(es, sub + 6 + c * 2); }
            break;
        }
    }
    return g;
}

// ------------------------------------------------------------ parts of a text
// What of its text a box has.
fn box_span(es: const Es&, b: i64) -> Str {
    let x = es.boxes[b];
    var s = es.strs[x.txt];
    let t0 = bx_t0(es, b);
    let t1 = bx_t1(es, b);
    if t1 >= 0 { s.len = t1; }
    s.start += t0;
    s.len -= t0;
    return s;
}
// A copy of a style, for its values to be changed.
fn style_like(es: Es&, st: i64) -> i64 {
    let to = es.styles.len;
    let like = es.styles[st];
    es.styles.push(like);
    es.styles[to].extra = -1;
    es.styles[to].values = es.cvals.len as i32;
    es.cvals.resize(es.cvals.len + NX, CVal {});
    for p in NX { let v = es.cvals[es.styles[st].values + p]; es.cvals[es.styles[to].values + p] = v; }
    let z = st_zoom(es, st);
    if z != 1.0 { st_set_zoom(es, to, z); }
    return to;
}
// A style like another but for its letters, which are small capitals.
fn caps_style(es: Es&, st: i64) -> i64 {
    let hit = es.caps_st.get(st);
    if hit { return hit; }
    es.styles[st].copied = true;
    let to = style_like(es, st);
    st_set_full(es, to, st);
    let size = floor(s_fs(es, st) * 0.7 + 0.5);
    es.cvals[es.styles[to].values + X_FONT_SIZE].a = size;
    es.cvals[es.styles[to].values + X_TEXT_TRANSFORM] = CVal { k: CV_KW as u8, s: W_UPPERCASE as i32 };
    es.caps_st.insert(st, to);
    return to;
}
// Is a character small as small capitals have it: not a capital already?
fn caps_small(es: const Es&, st: i64, u0: i64, starts: bool) -> bool {
    let tt = s_kw(es, st, X_TEXT_TRANSFORM);
    var u = u0;
    if tt == W_UPPERCASE || tt == W_CAPITALIZE && starts { u = upper_unit(u); } else if tt == W_LOWERCASE { u = lower_unit(u); }
    return upper_unit(u) != u || u == 0xDF;
}
// The boxes of a text with small capitals: one for each run of the same size.
fn caps_boxes(es: Es&, parent: i64, node: i64, st: i64, text: i64, caps: i64) {
    let s = es.strs[text];
    let small = caps_style(es, st);
    var i: i64 = 0;
    var was: i64 = -1;
    while i < s.len {
        let from = i;
        var kind = false;
        while i < s.len {
            let u = es.units[s.start + i] as i64;
            let starts = i == 0 || is_css_space(es.units[s.start + i - 1] as i64);
            // Marks go with the letter before them.
            let k = if i > from && u >= 0x300 && is_joined(u) { kind } else { caps_small(es, st, u, starts) };
            if i == from { kind = k; } else if k != kind { break; }
            i += 1;
        }
        let b = text_piece(es, parent, node, if caps == 2 || kind == (caps == 1) { small } else { st }, text);
        bx_set_t0(es, b, from);
        bx_set_t1(es, b, i);
        if was >= 0 { bx_set_part(es, was, b); }
        else if node >= 0 { es.nodes[node].box = b as i32; }
        was = b;
    }
}

// ------------------------------------------------------------ first letters
// The box of text a block's first letter is in: -1 if not here, -2 if nowhere.
recursive fn letter_text(es: const Es&, b: i64) -> i64 {
    var c = es.boxes[b].first;
    while c >= 0 {
        let x = es.boxes[c];
        if x.out == 0 && !(x.anon && (x.ctl == CT_MARK || lb_mst(es, x) >= 0 && x.kind == BX_INLINE)) {
            if x.kind == BX_TEXT { if !blank_text(es, c) { return c; } }
            else if x.lettered { return -2; }
            else if x.ruby == 1 {
                // A paired column is transparent to ::first-letter.
                // Only base characters can supply the initial letter.
                let r = letter_text(es, x.first);
                if r != -1 { return r; }
            }
            else if x.kind == BX_INLINE || x.kind == BX_BLOCK && !x.inl {
                let r = letter_text(es, c);
                if r != -1 { return r; }
                // What comes after a block isn't on the first line.
                if x.kind == BX_BLOCK && !x.anon { return -2; }
            }
            else { return -2; }
        }
        c = x.next;
    }
    return -1;
}
// Is a character punctuation, as goes before a first letter, or after it?
fn letter_mark(es: Es&, c: i64, after: bool) -> bool {
    let dash = if c < 128 { c == '-' } else { unicode_member(es.letter_dashes, "Dash_Punctuation", c) };
    if after && (dash || (if c < 128 { c == '(' || c == '[' || c == '{' } else { unicode_member(es.letter_opens, "Open_Punctuation", c) })) { return false; }
    if c < 128 { return c >= 33 && c <= 47 && c != '$' && c != '+' || c == ':' || c == ';' || c == '?' || c == '@' || c >= 91 && c <= 93 || c == '_' || c == '{' || c == '}'; }
    return dash || range_at(LETTER_FROM[..], LETTER_TO[..], c) >= 0 || unicode_member(es.letter_joints, "Connector_Punctuation", c);
}
fn is_joined(u: i64) -> bool { return u >= 0x300 && u <= 0x36F || u >= 0x1AB0 && u <= 0x1AFF || u >= 0x1DC0 && u <= 0x1DFF || u >= 0x20D0 && u <= 0x20FF || u >= 0xFE00 && u <= 0xFE0F || u == 0x200D; }
fn letter_joined(es: Es&, c: i64) -> bool { return c >= 0x300 && (c == 0x200D || unicode_member(es.letter_marks, "Mark", c)); }
// The end of the marks from i on.
fn letter_marks_end(es: Es&, i0: i64, end: i64) -> i64 {
    var i = i0;
    while i < end {
        let c, n = char_at(es.units[i..end], 0);
        if !letter_joined(es, c) { break; }
        i += n;
    }
    return i;
}
// A sign that joins two consonants of a syllable.
fn letter_virama(c: i64) -> bool { return c == 0x94D || c == 0x9CD || c == 0xACD || c == 0xB4D || c == 0xC4D || c == 0xD4D; }
// A space that can be between a first letter and its punctuation.
fn letter_space(c: i64, after: bool) -> bool {
    return !after && (c == 32 || c == 0xA0) || c == 0x1680 || c >= 0x2000 && c <= 0x200A || c == 0x202F || c == 0x205F;
}
// The end of the punctuation from i on, with the spaces in it. Before a letter
// also the spaces that come last.
fn letter_marks_around(es: Es&, i0: i64, end: i64, after: bool) -> i64 {
    var i = i0;
    var at = i0;
    while i < end {
        let c, n = char_at(es.units[i..end], 0);
        if letter_mark(es, c, after) { i = letter_marks_end(es, i + n, end); at = i; }
        else if letter_space(c, after) && (after || at > i0) { i += n; }
        else { break; }
    }
    return if after || i == end { at } else { i };
}
// The end of the letter at i: a whole syllable where signs join consonants.
fn letter_end(es: Es&, i0: i64, end: i64) -> i64 {
    var i = i0;
    while i < end {
        let c, n = char_at(es.units[i..end], 0);
        var from = i + n;
        // Two letters of a flag are one.
        if c >= 0x1F1E6 && c <= 0x1F1FF && from < end {
            let d, m = char_at(es.units[from..end], 0);
            if d >= 0x1F1E6 && d <= 0x1F1FF { from += m; }
        }
        i = letter_marks_end(es, from, end);
        if i >= end || i == from { break; }
        let last = if es.units[i - 1] as i64 == 0x200D && i - 1 > from { i - 2 } else { i - 1 };
        if !letter_virama(es.units[last] as i64) { break; }
        let next, _n = char_at(es.units[i..end], 0);
        if next < 0x900 || next >= 0xD80 || is_css_space(next) { break; }
    }
    return i;
}
// Puts the first letter of a block in a box of its own, as ::first-letter says.
fn first_letter(es: Es&, b: i64) {
    let y = es.boxes[b];
    if y.anon || y.node < 0 || y.st < 0 || es.nodes[y.node].style != y.st { return; }
    let d = s_kw(es, y.st, X_DISPLAY);
    if d == W_INLINE || d == W_CONTENTS || d == W_MATH || d == W_BLOCK_MATH || d == W_RUBY || d == W_RUBY_TEXT { return; }
    let t = letter_text(es, b);
    if t < 0 {
        // Later there can be one, in a box that stayed.
        if style_pseudo(es, y.st, y.node, atom(es, "first-letter"), false) >= 0 { keep_apart(es, b); }
        return;
    }
    let p = es.boxes[t].parent;
    var under = y.st;
    if es.boxes[p].st >= 0 && (es.boxes[p].kind == BX_INLINE && !es.boxes[p].anon ||
            es.boxes[p].ruby == 2) { under = es.boxes[p].st; }
    var st = style_pseudo(es, under, y.node, atom(es, "first-letter"), false);
    if st < 0 { return; }
    keep_apart(es, b);
    if under == y.st && st_first_line(es, under) >= 0 {
        // It inherits from the first line.
        let to = style_pseudo(es, st_first_line(es, under), y.node, atom(es, "first-letter"), false);
        if to >= 0 { st = to; }
    }
    es.boxes[b].lettered = true;
    es.letter_boxes = true;
    let x = es.boxes[t];
    let s = es.strs[x.txt];
    let xt0 = bx_t0(es, t);
    let xt1 = bx_t1(es, t);
    let end = if xt1 >= 0 { xt1 } else { s.len };
    var i = xt0;
    while i < end && is_css_space(es.units[s.start + i] as i64) { i += 1; }
    // A line break comes before it.
    if !ws_collapses(es, x.st) || s_kw(es, x.st, X_WHITE_SPACE) == W_PRE_LINE {
        for k in xt0..i { if es.units[s.start + k] as i64 == 10 { return; } }
    }
    i = letter_marks_around(es, s.start + i, s.start + end, false) - s.start;
    var letter: i64 = 0;
    if i < end && !is_css_space(es.units[s.start + i] as i64) {
        letter = es.units[s.start + i] as i64;
        i = letter_end(es, s.start + i, s.start + end);
        i = letter_marks_around(es, i, s.start + end, true) - s.start;
    }
    var own = st;
    let caps = caps_of(es, st);
    if caps > 0 {
        let k = caps == 2 || caps_small(es, st, letter, true);
        if k != (caps == 3) { own = caps_style(es, st); }
    }
    let l = box_new(es, -1, y.node, st, BX_INLINE);
    es.boxes[l].parent = p;
    var lines = 0.0;
    if es.has_initial {
        let size, sink = initial_said(es, st);
        lines = size;
        if size > 0.0 {
            var q = p;
            while q >= 0 && es.boxes[q].kind == BX_INLINE { q = es.boxes[q].parent; }
            var line: i64 = es.boxes[if q >= 0 { q } else { b }].st;
            if q == b && st_first_line(es, line) >= 0 { line = st_first_line(es, line); }
            own = initial_style(es, own, line, size);
            let ext = bx_ext_at(es, l);
            es.b_ext[ext].initial = size as f32;
            es.b_ext[ext].sink = sink as f32;
        }
    }
    box_kind(es, l, st, if s_kw(es, st, X_FLOAT) == W_NONE { W_INLINE } else { W_BLOCK });
    if es.boxes[l].out == 0 { es.boxes[l].inl = true; es.boxes[l].kind = if lines > 0.0 { BX_BLOCK as u8 } else { BX_INLINE as u8 }; es.boxes[l].ifc = lines > 0.0; } else { es.boxes[l].ifc = true; }
    if es.boxes[l].out >= 3 { es.boxes[l].out = 0; }
    es.boxes[l].next = t as i32;
    if es.boxes[p].first == t { es.boxes[p].first = l as i32; }
    else {
        var k: i64 = es.boxes[p].first;
        while k >= 0 && es.boxes[k].next != t { k = es.boxes[k].next; }
        if k >= 0 { es.boxes[k].next = l as i32; }
    }
    let n = text_piece(es, l, x.node, own, x.txt);
    bx_set_t0(es, n, xt0);
    bx_set_t1(es, n, i);
    bx_set_part(es, n, t);
    bx_set_t0(es, t, i);
    if x.node >= 0 {
        let first = es.nodes[x.node].box;
        if first == t { es.nodes[x.node].box = n as i32; }
        else {
            var k: i64 = first;
            while k >= 0 && bx_part(es, k) != t { k = bx_part(es, k); }
            if k >= 0 { bx_set_part(es, k, n); }
        }
    }
}
