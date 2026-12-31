// Memory that nothing needs any more goes back to the system. A growable array
// keeps all pages it ever used, also those past its end.
import es_regex;
import es_gc;
import ks_linux;

// These take the address of one number: a struct that the host can see costs the engine 2 MB of code
// and scripts a fifth of their speed, even in a function that never runs.
extern fn ksl_forget(first: i32&, size: i64) -> i64;
extern fn ksl_forget_i64(first: i64&, size: i64) -> i64;
extern fn ksl_forget_u64(first: u64&, size: i64) -> i64;
extern fn ksl_forget_f64(first: f64&, size: i64) -> i64;
extern fn ksl_forget_u32(first: u32&, size: i64) -> i64;
extern fn ksl_forget_u16(first: u16&, size: i64) -> i64;
extern fn ksl_forget_u8(first: u8&, size: i64) -> i64;

fn host_discard_matches(es: Es&) {
    es.re_next.push(ReNext { op: 0, b: 0, c: 0, next: 0 });
    es.re_undo.push(ReUndo { op: 0, pos: 0, k: 0, nexts: 0 });
    let _next = ksl_forget(es.re_next[0].op, RE_STATE_LIMIT * 16);
    let _undo = ksl_forget(es.re_undo[0].op, RE_STATE_LIMIT * 16);
    es.re_next.clear();
    es.re_undo.clear();
}

// What one growable array of the engine can use, see --wasm-stack-reserve in build.sh.
const ARRAY_ROOM: i64 = 2147418112;
// The room behind `len` elements of at most `size` bytes.
fn room_past(len: i64, size: i64) -> i64 { return ARRAY_ROOM - (len + 1) * size; }

// Gives back what the work on text, or all of text, used past the ends of the arrays. This
// can be at any time, also while text or values are in use, so those arrays must
// not change here, and what follows their last element stays. See text_grows.
fn host_discard_text(es: Es&, all: bool) {
    if all && es.units.len > 0 { let _ = ks_linux::ksl_release_u16(es.units[es.units.len - 1..], room_past(es.units.len, 2)); }
    if es.strs.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.strs[es.strs.len - 1].chain, room_past(es.strs.len, 64)); }
    es.ktmp.push(0);
    let _ = ksl_forget_i64(es.ktmp[es.ktmp.len - 1], room_past(es.ktmp.len, 8));
    es.ktmp.pop();
    es.ubuf.push(0);
    let _ = ksl_forget_u16(es.ubuf[es.ubuf.len - 1], room_past(es.ubuf.len, 2));
    es.ubuf.pop();
    es.jout.push(0);
    let _ = ksl_forget_u16(es.jout[es.jout.len - 1], room_past(es.jout.len, 2));
    es.jout.pop();
    if es.objs.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.objs[es.objs.len - 1].proto, room_past(es.objs.len, 128)); }
    if es.props.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.props[es.props.len - 1].key, room_past(es.props.len, 32)); }
    if es.els.len > 0 { let _ = ks_linux::ksl_release_u64(es.els[es.els.len - 1..], room_past(es.els.len, 8)); }
    if es.env_vals.len > 0 { let _ = ks_linux::ksl_release_u64(es.env_vals[es.env_vals.len - 1..], room_past(es.env_vals.len, 8)); }
    if es.mapents.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.mapents[es.mapents.len - 1].tab, room_past(es.mapents.len, 64)); }
    if es.stack.len > 0 { let _ = ks_linux::ksl_release_past_i32(es.stack[es.stack.len - 1].k, room_past(es.stack.len, 32)); }
    if es.bytes.len > 0 { let _ = ks_linux::ksl_release_u8(es.bytes[es.bytes.len - 1..], room_past(es.bytes.len, 1)); }
    es.gc_index.push(0);
    let _ = ksl_forget_i64(es.gc_index[es.gc_index.len - 1], room_past(es.gc_index.len, 8));
    es.gc_index.pop();
    es.gc_places.push(0);
    let _ = ksl_forget(es.gc_places[es.gc_places.len - 1], room_past(es.gc_places.len, 4));
    es.gc_places.pop();
    es.gc_drop.push(0);
    let _ = ksl_forget_u64(es.gc_drop[es.gc_drop.len - 1], room_past(es.gc_drop.len, 8));
    es.gc_drop.pop();
}
// Gives back what the arrays used past their ends. Only between tasks: nothing
// may be on the interpreter's stack.
fn give_back(es: Es&) {
    if es.sp > 0 || es.fp > 0 || es.hp > 0 { return; }
    if es.stack.len > 65536 { es.stack.resize(4096); }
    gc_scratch(es);
    host_discard_text(es, true);
    es.strs.push(Str { start: 0, len: 0 });
    let _ = ksl_forget(es.strs[es.strs.len - 1].chain, room_past(es.strs.len, 64));
    es.strs.pop();
    es.out.push(0);
    let _ = ksl_forget_u8(es.out[es.out.len - 1], room_past(es.out.len, 1));
    es.out.pop();
    // Values
    es.objs.push(Obj {});
    let _ = ksl_forget(es.objs[es.objs.len - 1].proto, room_past(es.objs.len, 128));
    es.objs.pop();
    es.props.push(Prop { key: 0, v: 0 });
    let _ = ksl_forget(es.props[es.props.len - 1].key, room_past(es.props.len, 32));
    es.props.pop();
    es.els.push(0);
    let _ = ksl_forget_u64(es.els[es.els.len - 1], room_past(es.els.len, 8));
    es.els.pop();
    es.envs.push(Env { parent: 0, start: 0, len: 0 });
    let _ = ksl_forget(es.envs[es.envs.len - 1].parent, room_past(es.envs.len, 16));
    es.envs.pop();
    es.env_vals.push(0);
    let _ = ksl_forget_u64(es.env_vals[es.env_vals.len - 1], room_past(es.env_vals.len, 8));
    es.env_vals.pop();
    es.mapents.push(MapEnt { key: 0, v: 0 });
    let _ = ksl_forget(es.mapents[es.mapents.len - 1].tab, room_past(es.mapents.len, 64));
    es.mapents.pop();
    es.stack.push(v_undef());
    let _ = ksl_forget(es.stack[es.stack.len - 1].k, room_past(es.stack.len, 32));
    es.stack.pop();
    es.bytes.push(0);
    let _ = ksl_forget_u8(es.bytes[es.bytes.len - 1], room_past(es.bytes.len, 1));
    es.bytes.pop();
    es.ipix.push(0);
    let _ = ksl_forget_u8(es.ipix[es.ipix.len - 1], room_past(es.ipix.len, 1));
    es.ipix.pop();
    es.bigs.push(Big {});
    let _ = ksl_forget_u64(es.bigs[es.bigs.len - 1].mag, room_past(es.bigs.len, 16));
    es.bigs.pop();
    es.big_limbs.push(0);
    let _ = ksl_forget_u32(es.big_limbs[es.big_limbs.len - 1], room_past(es.big_limbs.len, 4));
    es.big_limbs.pop();
    es.jpegs.push(0);
    let _ = ksl_forget_u8(es.jpegs[es.jpegs.len - 1], room_past(es.jpegs.len, 1));
    es.jpegs.pop();
    es.shrunk_px.push(0);
    let _ = ksl_forget_u8(es.shrunk_px[es.shrunk_px.len - 1], room_past(es.shrunk_px.len, 1));
    es.shrunk_px.pop();
    es.drawn_rgba.push(0);
    let _ = ksl_forget_u8(es.drawn_rgba[es.drawn_rgba.len - 1], room_past(es.drawn_rgba.len, 1));
    es.drawn_rgba.pop();
    // Style and layout
    es.styles.push(Style { node: -1, parent: -1 });
    let _ = ksl_forget(es.styles[es.styles.len - 1].node, room_past(es.styles.len, 256));
    es.styles.pop();
    es.cvals.push(CVal {});
    let _ = ksl_forget(es.cvals[es.cvals.len - 1].s, room_past(es.cvals.len, 64));
    es.cvals.pop();
    es.boxes.push(LBox {});
    let _ = ksl_forget(es.boxes[es.boxes.len - 1].node, room_past(es.boxes.len, 256));
    es.boxes.pop();
    es.b_edges.push(BoxEdges {});
    let _ = ksl_forget_f64(es.b_edges[es.b_edges.len - 1].mt, room_past(es.b_edges.len, 128));
    es.b_edges.pop();
    es.b_lay.push(BoxLay {});
    let _ = ksl_forget_f64(es.b_lay[es.b_lay.len - 1].mbo, room_past(es.b_lay.len, 128));
    es.b_lay.pop();
    es.b_ext.push(BoxExt {});
    let _ = ksl_forget(es.b_ext[es.b_ext.len - 1].inline_layer, room_past(es.b_ext.len, 1024));
    es.b_ext.pop();
    es.lay_memos.push(LayMemo {});
    let _ = ksl_forget(es.lay_memos[es.lay_memos.len - 1].prev, room_past(es.lay_memos.len, 512));
    es.lay_memos.pop();
    es.frags.push(Frag { k: 0, box: 0, x: 0.0, y: 0.0, w: 0.0, h: 0.0 });
    let _ = ksl_forget(es.frags[es.frags.len - 1].box, room_past(es.frags.len, 256));
    es.frags.pop();
    es.ltext.push(0);
    let _ = ksl_forget_u16(es.ltext[es.ltext.len - 1], room_past(es.ltext.len, 2));
    es.ltext.pop();
    es.items.push(LItem { k: 0, box: 0 });
    let _ = ksl_forget_i64(es.items[es.items.len - 1].k, room_past(es.items.len, 512));
    es.items.pop();
    es.tcells.push(GItem { box: 0, c: 0, r: 0, cs: 0, rs: 0 });
    let _ = ksl_forget_i64(es.tcells[es.tcells.len - 1].box, room_past(es.tcells.len, 512));
    es.tcells.pop();
    es.gi.push(GItem { box: 0, c: 0, r: 0, cs: 0, rs: 0 });
    let _ = ksl_forget_i64(es.gi[es.gi.len - 1].box, room_past(es.gi.len, 512));
    es.gi.pop();
    es.gt.push(GTrack { mink: 0, minv: 0.0, maxk: 0, maxv: 0.0 });
    let _ = ksl_forget_i64(es.gt[es.gt.len - 1].mink, room_past(es.gt.len, 256));
    es.gt.pop();
    // Pictures
    es.fb.push(0);
    let _ = ksl_forget_u8(es.fb[es.fb.len - 1], room_past(es.fb.len, 1));
    es.fb.pop();
    es.zout.push(0);
    let _ = ksl_forget_u8(es.zout[es.zout.len - 1], room_past(es.zout.len, 1));
    es.zout.pop();
    // The lists that the collector works with
    es.gc_work.push(0);
    let _ = ksl_forget_i64(es.gc_work[es.gc_work.len - 1], room_past(es.gc_work.len, 8));
    es.gc_work.pop();
    es.gc_closures.push(0);
    let _ = ksl_forget(es.gc_closures[es.gc_closures.len - 1], room_past(es.gc_closures.len, 4));
    es.gc_closures.pop();
    es.gc_env.push(0);
    let _ = ksl_forget_i64(es.gc_env[es.gc_env.len - 1], room_past(es.gc_env.len, 8));
    es.gc_env.pop();
    es.gc_candidates.push(0);
    let _ = ksl_forget_i64(es.gc_candidates[es.gc_candidates.len - 1], room_past(es.gc_candidates.len, 8));
    es.gc_candidates.pop();
    es.gc_text_free.push(0);
    let _ = ksl_forget_i64(es.gc_text_free[es.gc_text_free.len - 1], room_past(es.gc_text_free.len, 8));
    es.gc_text_free.pop();
    es.gc_text_later.push(0);
    let _ = ksl_forget_i64(es.gc_text_later[es.gc_text_later.len - 1], room_past(es.gc_text_later.len, 8));
    es.gc_text_later.pop();
}
// Memory comes back page by page, and that takes time. So a document that has
// taken back most of what it gave keeps it longer each time.
const LITTER: i64 = 4194304;
const TIDY_FIRST: i64 = 2000;
const TIDY_LAST: i64 = 60000;
fn tidy_arrays(es: Es&) {
    note_held(es, 0);
    let held = arrays_held(es);
    let litter = es.held_peak - held;
    if litter < LITTER || litter < held / 8 || (es.now_ticks / 10) < es.tidy_at { return; }
    es.tidy_wait = if litter * 2 >= es.tidied { min(TIDY_LAST, max(TIDY_FIRST, es.tidy_wait * 2)) } else { TIDY_FIRST };
    es.tidied = litter;
    es.tidy_at = (es.now_ticks / 10) + es.tidy_wait;
    es.held_peak = held;
    give_back(es);
}
