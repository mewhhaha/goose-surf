// How far the contents of a box reach (its scrollable overflow), counted the
// way Chromium does it. Every box in the box adds the rectangle of itself and
// of what sticks out of it, seen through its own transforms. A box with no
// width or no height adds nothing, nor does one that lies wholly before the
// place a scroller starts at.
import ks_place;

fn reach_join(a: Reach&, q: const Reach&) {
    if !(q.r > q.l && q.b > q.t) { return; }
    a.l = min(a.l, q.l); a.t = min(a.t, q.t); a.r = max(a.r, q.r); a.b = max(a.b, q.b);
}
// How high the lines and blocks of b are, if that is more than its height.
// Where b goes on in the next column they do too, so nothing is added.
fn flow_beyond(es: const Es&, b: i64) -> f64 {
    let x = es.boxes[b];
    return if x.ext >= 0 && lb_sl_n(es, x) <= 1 { es.b_ext[x.ext].flow_h } else { 0.0 };
}
// The lines of a box, and what stands in them with its margins.
fn reach_lines(es: const Es&, b: i64, into: Reach&) {
    let x = es.boxes[b];
    for i in x.f0..x.f0 + x.fn_ {
        let f = es.frags[i];
        if f.k != 1 { continue; }
        let q = es.boxes[f.box];
        let left = q.ax + f.x - min(0.0, f.hang as f64);
        let part = Reach { l: left, t: q.ay + f.y, r: q.ax + scroll_right(f), b: q.ay + f.y + f.h };
        reach_join(into, part);
    }
    if !x.ifc || x.vertical_stack || flow_beyond(es, b) <= 0.0 { return; }
    let top = x.ay + lb_bt(es, x) + lb_pt(es, x);
    let left = x.ax + lb_bl(es, x) + lb_pl(es, x);
    let lines = Reach { l: left, t: top, r: left + max(0.01, x.w - hedge(es, b)), b: top + flow_beyond(es, b) };
    reach_join(into, lines);
}
recursive fn reach_children(es: Es&, b: i64, tf: i64, into: Reach&) {
    let mark = es.loose_reach.len;
    let own = !es.boxes[b].anon && es.boxes[b].kind != BX_TEXT;
    let fixed = own && holds_fixed(es, b);
    let holds = fixed || own && positioned(es, b);
    let skip = legend_of(es, b);
    var c = es.boxes[b].first;
    while c >= 0 {
        let q = es.boxes[c];
        if q.kind != BX_TEXT && q.kind != BX_BR && c != skip && bx_top(es, c) == 0 {
            let part = reach_of(es, c, tf);
            if q.out >= 3 { es.loose_reach.push(LooseReach { k: q.out as i64, base: tf, at: part }); }
            else {
                reach_join(into, part);
                if q.inl && q.kind != BX_INLINE && part.r > part.l {
                    // A line is as long as what stands in it with its margins.
                    let line = Reach { l: q.ax - lb_ml(es, q), t: q.ay, r: q.ax + q.w + lb_mr(es, q), b: q.ay + q.h };
                    reach_join(into, line);
                }
            }
        }
        c = q.next;
    }
    var keep = mark;
    for i in mark..es.loose_reach.len {
        let v = es.loose_reach[i];
        if v.k == 3 && holds || v.k == 4 && fixed { reach_join(into, v.at); }
        else { es.loose_reach[keep] = v; keep += 1; }
    }
    es.loose_reach.resize(keep);
}
// Box b and what sticks out of it, in the coordinates of transform tf.
recursive fn reach_of(es: Es&, b: i64, tf: i64) -> Reach {
    let x = es.boxes[b];
    var out = Reach {};
    if x.kind == BX_TEXT || x.kind == BX_BR { return out; }
    let box = Reach { l: x.ax, t: x.ay, r: x.ax + x.w, b: x.ay + x.h };
    if x.kind != BX_INLINE { reach_join(out, box); }
    let ti = bx_tf(es, b);
    let mark = es.loose_reach.len;
    let clips = clips_content(es, b);
    let pass_x = !clips || visible_axis(es, b, X_OVERFLOW_X);
    let pass_y = !clips || visible_axis(es, b, X_OVERFLOW_Y);
    if (pass_x || pass_y) && x.kind != BX_REPL && !(!x.anon && x.st >= 0 && contained(es, x.st) & HOLD_LAYOUT != 0) {
        var inner = Reach {};
        reach_lines(es, b, inner);
        reach_children(es, b, ti, inner);
        let column = column_right(es, b, x.ax);
        if column > inner.r && inner.r > inner.l { inner.r = column; }
        if !pass_x { inner.l = max(inner.l, box.l); inner.r = min(inner.r, box.r); }
        if !pass_y { inner.t = max(inner.t, box.t); inner.b = min(inner.b, box.b); }
        reach_join(out, inner);
    } else if x.kind != BX_REPL && clips && s_kw(es, x.st, X_OVERFLOW_X) == W_CLIP {
        // A clip can leave more to see than the box.
        let m = clip_margins(es, b);
        var inner = Reach {};
        reach_lines(es, b, inner);
        reach_children(es, b, ti, inner);
        inner.l = max(inner.l, box.l + lb_bl(es, x) - m[3]); inner.r = min(inner.r, box.r - lb_br(es, x) + m[1]);
        inner.t = max(inner.t, box.t + lb_bt(es, x) - m[0]); inner.b = min(inner.b, box.b - lb_bb(es, x) + m[2]);
        reach_join(out, inner);
    }
    if ti >= 0 && ti != tf {
        let t = es.tforms[ti];
        if out.r > out.l {
            var seen = Reach {};
            for c in 4 {
                let px, py = tf_map(t, if (c & 1) == 1 { out.r } else { out.l }, if c >= 2 { out.b } else { out.t });
                seen.l = min(seen.l, px); seen.r = max(seen.r, px); seen.t = min(seen.t, py); seen.b = max(seen.b, py);
            }
            out = seen;
        }
        // In one space with a box around it, this goes to where that starts.
        if t.parent != tf {
            es.loose_reach.push(LooseReach { k: 5, base: t.parent, at: out });
            out = Reach {};
        }
        var keep = mark;
        for i in mark..es.loose_reach.len {
            let v = es.loose_reach[i];
            if v.k == 5 && v.base == tf { reach_join(out, v.at); }
            else { es.loose_reach[keep] = v; keep += 1; }
        }
        es.loose_reach.resize(keep);
    }
    return out;
}
// What the contents of box b reach. `start` gives where a scroller's
// contents start, and `back` which way they go from there.
fn reach_inside(es: Es&, b: i64, scroller: bool, start: Rect, back: i64) -> Reach {
    es.loose_reach.clear();
    var out = Reach {};
    let tf = bx_tf(es, b);
    if !scroller {
        reach_lines(es, b, out);
        reach_children(es, b, tf, out);
        es.loose_reach.clear();
        return out;
    }
    let holds = b == es.root_box || !es.boxes[b].anon && (positioned(es, b) || holds_fixed(es, b));
    let fixed = b != es.root_box && holds_fixed(es, b);
    let skip = legend_of(es, b);
    var c = if b == es.root_box { b } else { es.boxes[b].first as i64 };
    while c >= 0 {
        if c != skip && bx_top(es, c) == 0 {
            let part = reach_of(es, c, tf);
            let k = es.boxes[c].out as i64;
            if k < 3 || k == 3 && holds || k == 4 && fixed { reach_cut(out, part, start, back); }
        }
        if b == es.root_box { break; }
        c = es.boxes[c].next;
    }
    for v in es.loose_reach {
        if v.k == 3 && holds || v.k == 4 && fixed || v.k == 5 && v.base == tf { reach_cut(out, v.at, start, back); }
    }
    es.loose_reach.clear();
    return out;
}
fn reach_cut(into: Reach&, part: const Reach&, start: Rect, back: i64) {
    var q = part;
    if back & 1 != 0 { q.r = min(q.r, start.x + start.w); } else { q.l = max(q.l, start.x); }
    if back & 2 != 0 { q.b = min(q.b, start.y + start.h); } else { q.t = max(q.t, start.y); }
    reach_join(into, q);
}
