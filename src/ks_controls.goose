// The controls of audio and video elements, as Chromium draws them.
import es_core;
import ks_css;
import ks_font;
import ks_layout;
import ks_letters;
import ks_draw;
import ks_paint;

const MEDIA_READY: i64 = 1; const MEDIA_MUTED: i64 = 2; const MEDIA_PLAYING: i64 = 4;

fn has_media_controls(es: Es&, n: i64) -> bool {
    return n >= 0 && es.nodes[n].ns == 0 && (es.nodes[n].name == A_VIDEO || es.nodes[n].name == A_AUDIO) && attr_has(es, n, atom(es, "controls"));
}
// Text in the controls is in a font of theirs, whatever the page's is.
fn media_style(es: Es&, st: i64, z: f64) -> i64 {
    let key = -1 - (r0(z * 1024.0) as! i64);
    let hit = es.caps_st.get(key);
    if hit { return hit; }
    let to = style_like(es, st);
    let at = es.styles[to].values as i64;
    var size = es.cvals[at + X_FONT_SIZE];
    size.a = 14.0 * z;
    for p in NX { let v = es.css_init[p]; es.cvals[at + p] = v; }
    es.cvals[at + X_FONT_SIZE] = size;
    es.cvals[at + X_FONT_FAMILY] = CVal { k: CV_STR as u8, s: atom(es, "Arial") as i32 };
    es.caps_st.insert(key, to);
    return to;
}
fn two_digits(out: u8[>..]&, v: i64) { out.push(('0' + v / 10 % 10) as! u8); out.push(('0' + v % 10) as! u8); }
fn say_time(out: u8[>..]&, time: f64) {
    let t = floor(max(0.0, min(time, 359999.0))) as! i64;
    let minutes = t / 60 % 60;
    if t >= 3600 {
        if t >= 36000 { out.push(('0' + t / 36000) as! u8); }
        out.push(('0' + t / 3600 % 10) as! u8);
        out.push(':');
        two_digits(out, minutes);
    } else {
        if minutes >= 10 { out.push(('0' + minutes / 10) as! u8); }
        out.push(('0' + minutes % 10) as! u8);
    }
    out.push(':');
    two_digits(out, t % 60);
}
const MI_PLAY: i64 = 0; const MI_PAUSE: i64 = 1; const MI_SOUND: i64 = 2; const MI_SILENT: i64 = 3; const MI_FULL: i64 = 4; const MI_MORE: i64 = 5;
// An icon in the middle of a square button of 32 at x, y.
fn media_icon(es: Es&, kind: i64, left: f64, top: f64, z: f64, color: i64) {
    let u = 20.0 * z / 24.0;
    let x = left + 6.0 * z;
    let y = top + 6.0 * z;
    let start = path_start(es);
    if kind == MI_PLAY {
        path_move(es, x + 8.0*u, y + 5.0*u); path_line(es, x + 8.0*u, y + 19.0*u); path_line(es, x + 19.0*u, y + 12.0*u); path_close(es);
    } else if kind == MI_PAUSE {
        path_rect(es, x + 6.0*u, y + 5.0*u, 4.0*u, 14.0*u);
        path_rect(es, x + 14.0*u, y + 5.0*u, 4.0*u, 14.0*u);
    } else if kind == MI_FULL {
        for i in 4 {
            let sx = if i & 1 != 0 { -u } else { u };
            let sy = if i & 2 != 0 { -u } else { u };
            let cx = x + 12.0*u - 7.0*sx;
            let cy = y + 12.0*u - 7.0*sy;
            path_move(es, cx, cy);
            path_line(es, cx + 5.0*sx, cy); path_line(es, cx + 5.0*sx, cy + 2.0*sy); path_line(es, cx + 2.0*sx, cy + 2.0*sy);
            path_line(es, cx + 2.0*sx, cy + 5.0*sy); path_line(es, cx, cy + 5.0*sy);
            path_close(es);
        }
    } else if kind == MI_MORE {
        for i in 3 { path_ellipse(es, x + 12.0*u, y + (6.0 + 6.0 * i as f64)*u, 2.0*u, 2.0*u); }
    } else {
        path_move(es, x + 3.0*u, y + 9.0*u); path_line(es, x + 3.0*u, y + 15.0*u); path_line(es, x + 7.0*u, y + 15.0*u);
        path_line(es, x + 12.0*u, y + 20.0*u); path_line(es, x + 12.0*u, y + 4.0*u); path_line(es, x + 7.0*u, y + 9.0*u); path_close(es);
        if kind == MI_SOUND {
            path_move(es, x + 16.5*u, y + 12.0*u);
            path_cube(es, x + 16.5*u, y + 10.23*u, x + 15.48*u, y + 8.71*u, x + 14.0*u, y + 7.97*u);
            path_line(es, x + 14.0*u, y + 16.02*u);
            path_cube(es, x + 15.48*u, y + 15.29*u, x + 16.5*u, y + 13.77*u, x + 16.5*u, y + 12.0*u);
            path_close(es);
            path_move(es, x + 14.0*u, y + 3.23*u); path_line(es, x + 14.0*u, y + 5.29*u);
            path_cube(es, x + 16.89*u, y + 6.15*u, x + 19.0*u, y + 8.83*u, x + 19.0*u, y + 12.0*u);
            path_cube(es, x + 19.0*u, y + 15.17*u, x + 16.89*u, y + 17.85*u, x + 14.0*u, y + 18.71*u);
            path_line(es, x + 14.0*u, y + 20.77*u);
            path_cube(es, x + 18.01*u, y + 19.86*u, x + 21.0*u, y + 16.28*u, x + 21.0*u, y + 12.0*u);
            path_cube(es, x + 21.0*u, y + 7.72*u, x + 18.01*u, y + 4.14*u, x + 14.0*u, y + 3.23*u);
            path_close(es);
        } else {
            path_move(es, x + 14.6*u, y + 8.0*u); path_line(es, x + 22.0*u, y + 15.4*u); path_line(es, x + 20.6*u, y + 16.8*u); path_line(es, x + 13.2*u, y + 9.4*u); path_close(es);
            path_move(es, x + 20.6*u, y + 8.0*u); path_line(es, x + 13.2*u, y + 15.4*u); path_line(es, x + 14.6*u, y + 16.8*u); path_line(es, x + 22.0*u, y + 9.4*u); path_close(es);
        }
    }
    fill_path(es, start, color, dev_x(es, left), dev_y(es, top), 32.0 * z * es.p_s);
}
// A line from x0 to x1 whose middle is at y.
fn media_track(es: Es&, x0: f64, x1: f64, y: f64, z: f64, color: i64) {
    if x1 <= x0 { return; }
    let r = min(2.0 * z, (x1 - x0) / 2.0) * es.p_s;
    let shape = Shape { x0: dev_x(es, x0), y0: dev_y(es, y - 2.0 * z), x1: dev_x(es, x1), y1: dev_y(es, y + 2.0 * z), tl: r, tr: r, br: r, bl: r };
    fill_shape(es, shape, color, 1.0);
}
fn draw_media_controls(es: Es&, b: i64) {
    let q = es.boxes[b];
    let n = q.node;
    if !has_media_controls(es, n) { return; }
    if es.record_spans { es.span_failed = true; return; }
    let video = es.nodes[n].name == A_VIDEO;
    var look = MediaLook {};
    let kept = es.media_looks.get(n);
    if kept { look = kept; }
    let z = st_zoom(es, q.st);
    let left = q.ax + lb_bl(es, q) + lb_pl(es, q);
    let top = q.ay + lb_bt(es, q) + lb_pt(es, q);
    let w = q.w - hedge(es, b);
    let h = q.h - vedge(es, b);
    if w <= 0.0 || h <= 0.0 { return; }
    let ready = look.flags & MEDIA_READY != 0;
    let ink = if video { 0xFFFFFFFF } else { 0x000000FF };
    let pale = if ready { ink } else { ink - 179 };    // 30%
    var middle = top + h / 2.0;
    var gap = 0.0;      // around a button
    var play = left + 10.0 * z;
    if video {
        if !ready && !es.node_img.contains(n) && !es.node_svg.contains(n) { fill_rect(es, dev_x(es, left), dev_y(es, top), dev_x(es, left + w), dev_y(es, top + h), 0x333333FF, 1.0); }
        // it gets dark towards the end
        let y1 = r0(dev_y(es, top + h));
        let tall = 112.0 * z * es.p_s;
        let y0 = max(r0(dev_y(es, top)), y1 - r0(tall));
        for i in (y1 - y0) as! i64 {
            let y = y0 + i as f64;
            let t = max(0.0, min(1.0, 1.0 - (y1 - y - 0.5) / tall));
            fill_rect(es, dev_x(es, left), y, dev_x(es, left + w), y + 1.0, 0x000000FF, t * t * (3.0 - 2.0 * t));
        }
        middle = top + h - 48.0 * z;
        gap = 16.0 * z;
        play = left + 8.0 * z;
    } else {
        let r = min(w, h) / 2.0 * es.p_s;
        let pill = Shape { x0: dev_x(es, left), y0: dev_y(es, top), x1: dev_x(es, left + w), y1: dev_y(es, top + h), tl: r, tr: r, br: r, bl: r };
        fill_shape(es, pill, 0xF1F3F4FF, 1.0);
    }
    let button = 32.0 * z;
    let row = middle - button / 2.0;
    media_icon(es, if look.flags & MEDIA_PLAYING != 0 { MI_PAUSE } else { MI_PLAY }, play, row, z, pale);
    // from the end back, as far as there is room
    var end = left + w - (if video { 8.0 * z } else { 10.0 * z }) - button;
    let text = if video { left + 48.0 * z } else { play + button + 5.0 * z };
    let places = [MI_MORE, if video { MI_FULL } else { -1 }, if look.flags & MEDIA_MUTED != 0 { MI_SILENT } else { MI_SOUND }];
    for kind in places {
        if kind < 0 { continue; }
        if end < play + button { break; }
        media_icon(es, kind, end, row, z, if kind == MI_MORE && !video { ink } else { pale });
        end -= button + gap;
    }
    end += button + gap;
    let st = media_style(es, q.st, z);
    var said: u8[>..] = [];
    if ready || !video {
        say_time(said, look.time);
        if look.length > 0.0 && look.length < 1.0e9 {
            for c in " / " { said.push(c); }
            say_time(said, look.length);
        }
    }
    let label = str_new(es, said[..]);
    let wide = text_advance(es, st, label);
    var after = text;
    if said.len > 0 && text + wide <= end {
        let face = style_face(es, st);
        let fs = s_fs(es, st);
        let up = face_asc(es, face, fs);
        draw_string(es, st, label, text, middle + (up - face_desc(es, face, fs)) / 2.0, if video { ink } else { 0x202124FF }, 1.0);
        after = text + wide + 16.0 * z;
    }
    let from = if video { left + 16.0 * z } else { after };
    let to = if video { left + w - 16.0 * z } else { end - 16.0 * z };
    let y = if video { top + h - 22.0 * z } else { middle };
    if to - from < 4.0 * z { return; }
    media_track(es, from, to, y, z, if video { 0xFFFFFF4D } else { 0x00000033 });
    if !ready { return; }
    media_track(es, from, to, y, z, if video { 0xFFFFFF8A } else { 0x0000008A });
    if look.length > 0.0 { media_track(es, from, from + (to - from) * max(0.0, min(1.0, look.time / look.length)), y, z, ink); }
}
