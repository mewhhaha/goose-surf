// Native x86-64 JIT bridge for the JS engine.
// Zero global growing arrays or dictionaries so GLOBAL_REGIONS stays unchanged.
import es_vm;
import es_typed;

const HAS_JIT = true;
const HAS_VECTORS = true;  // Clang compiles this build
extern fn es_jit_set_arenas_a(
    objs: Obj[:], props: Prop[:], els: u64[:],
    envs: Env[:], env_vals: u64[:], accessors: Accessor[:]
);
extern fn es_jit_set_arenas_b(
    code: const u16[:], wide_code: const i32[:], wide_base: const i32[:],
    consts: const u64[:], tmpls: const Tmpl[:], reductions: const Reduction[:]
);
extern fn es_jit_set_arenas_c(
    strs: Str[:], units: u16[:], bytes: u8[:],
    maptabs: MapTab[:], mapents: MapEnt[:], map_buckets: i32[:]
);
extern fn es_jit_set_arenas_d(
    tmpl_tier: const i16[:], proto_bits: u64[:],
    pmap_slots: PMapSlot[:], base_pmap: const PMapSlot[:],
    nodes: DNode[:], attrs: DAttr[:]
);
extern fn es_jit_set_arenas_style(
    styles: const Style[:], cvals: const CVal[:], css_init: const CVal[:]
);
extern fn es_jit_set_arenas_re(
    re_progs: const i32[:], re_code: const i32[:]
);
extern fn es_jit_set_arenas_atoms(
    base_atoms: const i32[:], atom_buckets: const i32[:]
);
extern fn es_jit_give_strs(ids: i64[:]);
extern fn es_jit_free_strs() -> i64;
extern fn es_jit_sync_str(strs: Str[:], units: u16[:]);
extern fn es_jit_sync_dom(objs: Obj[:], strs: Str[:], units: u16[:], nodes: DNode[:], attrs: DAttr[:]);
extern fn es_jit_set_meta(meta: i64[:], lens: i64[:]);
extern fn es_jit_set_int_atoms(atoms: const i32[:]);
extern fn es_jit_run(cmd: i64, req: i64[:], args: u64[:], lens: i64[:]) -> i64;
extern fn es_jit_invalidate(kind: i64);
extern fn es_jit_drop_from(cut: i64);

// Yield request codes (shared with src/native/es_jit.c).
const JIT_DONE_OK: i64 = 0;
const JIT_DONE_EXC: i64 = 1;
const JIT_DONE_BAIL: i64 = 2;
const JIT_DONE_MID: i64 = 3;   // the frame goes back to the interpreter, see jit_enter_loop

const JIT_REQ_REFILL: i64 = 10;      // req[1]=kind (0=objs,1=props,2=els,3=envs,4=env_vals,5=strs,6=units), req[2]=need
const JIT_REQ_GET_PROP: i64 = 11;    // req[1]=base_pv, req[2]=key, req[3]=site_pc
const JIT_REQ_SET_PROP: i64 = 12;    // req[1]=base_pv, req[2]=key, req[3]=val_pv, req[4]=strict
const JIT_REQ_GET_ELEM: i64 = 13;    // req[1]=base_pv, req[2]=key_pv
const JIT_REQ_SET_ELEM: i64 = 14;    // req[1]=base_pv, req[2]=key_pv, req[3]=val_pv, req[4]=strict
const JIT_REQ_GET_GLOBAL: i64 = 15;  // req[1]=name, req[2]=world, req[3]=site_pc
const JIT_REQ_SET_GLOBAL: i64 = 16;  // req[1]=name, req[2]=val_pv, req[3]=mode, req[4]=world, req[5]=strict
const JIT_REQ_CALL: i64 = 17;        // req[1]=callee_pv, req[2]=this_pv, req[3]=argc; args in args[0..argc]
const JIT_REQ_NEW: i64 = 18;         // req[1]=callee_pv, req[2]=argc; args in args[0..argc]
const JIT_REQ_ADD: i64 = 19;         // req[1]=a_pv, req[2]=b_pv
const JIT_REQ_ARITH: i64 = 20;       // req[1]=op, req[2]=a_pv, req[3]=b_pv
const JIT_REQ_CMP: i64 = 21;         // req[1]=op, req[2]=a_pv, req[3]=b_pv
const JIT_REQ_LOOSE_EQ: i64 = 22;    // req[1]=a_pv, req[2]=b_pv
const JIT_REQ_TO_NUM: i64 = 23;      // req[1]=v_pv, req[2]=numeric_mode (0=to_number, 1=to_numeric)
const JIT_REQ_TO_STR: i64 = 24;      // req[1]=v_pv
const JIT_REQ_TO_OBJ: i64 = 25;      // req[1]=v_pv, req[2]=world
const JIT_REQ_HOST_LEAF: i64 = 26;   // req[1]=leaf_id, req[2]=this_pv, req[3]=argc; args in args[0..argc]
const JIT_REQ_NATIVE_CALL: i64 = 27; // req[1]=f_obj, req[2]=this_pv, req[3]=argc; args in args[0..argc]
const JIT_REQ_THROW_VAL: i64 = 28;   // req[1]=val_pv
const JIT_REQ_THROW_ERR: i64 = 29;   // req[1]=kind (0=RangeStack, 1=RefTDZ, 2=RefThisTDZ, 3=TypeConst, 4=RefNotDef), req[2]=arg
const JIT_REQ_DEFINE_FIELD: i64 = 30;// req[1]=obj_id, req[2]=key, req[3]=val_pv
const JIT_REQ_ARRAY_PUSH: i64 = 31;  // req[1]=arr_id, req[2]=val_pv
const JIT_REQ_EL_RESERVE: i64 = 32;  // req[1]=arr_id, req[2]=need
const JIT_REQ_GET_ITER: i64 = 33;    // req[1]=iterable_pv -> returns it_pv in req[0], nx_pv in req[1]
const JIT_REQ_ITER_STEP: i64 = 34;   // req[1]=it_pv, req[2]=nx_pv -> returns val_pv in req[0], done in req[1]
const JIT_REQ_ITER_CLOSE: i64 = 35;  // req[1]=it_pv
const JIT_REQ_FOR_IN: i64 = 36;      // req[1]=obj_pv -> returns enum_pv
const JIT_REQ_FOR_IN_NEXT: i64 = 37; // req[1]=enum_id -> returns key_pv or PV_HOLE if done
const JIT_REQ_CONCAT: i64 = 38;      // req[1]=count, args[0..count] -> returns str_pv
const JIT_REQ_CLOSURE: i64 = 39;     // req[1]=tmpl, req[2]=env, req[3]=world
const JIT_REQ_MAKE_ARGS: i64 = 40;   // req[1]=f_obj, req[2]=argc, args[0..argc]
const JIT_REQ_SEED_OBJ: i64 = 41;    // req[1]=world, req[2]=seed_ref, req[3]=env_val_slot
const JIT_REQ_SEED_ENV: i64 = 42;    // req[1]=f_obj
const JIT_REQ_DECL_GVAR: i64 = 43;   // req[1]=name, req[2]=world
const JIT_REQ_DECL_GLEX: i64 = 44;   // req[1]=name, req[2]=val_pv, req[3]=world
const JIT_REQ_INSTANCEOF: i64 = 45;  // req[1]=a_pv, req[2]=b_pv
const JIT_REQ_IN: i64 = 46;          // req[1]=k_pv, req[2]=b_pv
const JIT_REQ_DEL_PROP: i64 = 47;    // req[1]=base_pv, req[2]=key, req[3]=strict
const JIT_REQ_DEL_ELEM: i64 = 48;    // req[1]=base_pv, req[2]=key_pv, req[3]=strict
const JIT_REQ_FINISH: i64 = 66;      // req[1]=this_pv, req[2]=pc, req[3]=env, req[4]=entry_env or -1, req[5]=operands, req[6]=handlers
const JIT_REQ_BETWEEN_CALLS: i64 = 67; // req[1]=slot in es.paces, req[2]=first check?, req[3]=pv to keep; res=that pv, req[2]=calls until the next check
const JIT_REQ_TYPEOF_GLOBAL: i64 = 49;// req[1]=name, req[2]=world
const JIT_REQ_GET_GLOBAL_IC: i64 = 50;// req[1]=name, req[2]=world -> returns val_pv + ic_kind/ic_idx in req[1..2]
const JIT_REQ_PROTO_PROP: i64 = 51;  // req[1]=start_proto, req[2]=key -> returns holder in req[0], prop in req[1]
const JIT_REQ_REGEX: i64 = 52;       // req[1]=src, req[2]=flags
const JIT_REQ_PMAP_ADD: i64 = 53;    // req[1]=obj_id, req[2]=key, req[3]=val_pv, req[4]=flags
const JIT_REQ_MAP_SET: i64 = 54;     // req[1]=map_obj, req[2]=key_pv, req[3]=val_pv
const JIT_REQ_COPY_ENV: i64 = 55;    // req[1]=env_id
const JIT_REQ_TYPE_OP: i64 = 56;     // req[1]=subop (0=bnot,1=to_key,2=to_object,3=check_obj,4=rest_args,5=template_obj,6=define_elem,7=spread_obj,8=array_spread,9=array_hole,10=set_proto_lit,11=set_fn_name,12=set_home_obj,13=define_accessor)
const JIT_REQ_SP_OP: i64 = 57;       // general cold opcode fallback with small payload
const JIT_REQ_OBJECT_IS_STR: i64 = 58;// req[1]=a_pv, req[2]=b_pv (both VK_STR or VK_BIG)
const JIT_REQ_STR_EQ: i64 = 59;      // req[1]=a_id, req[2]=b_id
const JIT_REQ_STR_CMP: i64 = 60;     // req[1]=a_id, req[2]=b_id
const JIT_REQ_ARRAY_PUSH_SLOW: i64 = 61;// req[1]=arr_obj, req[2]=argc, args[0..argc]
const JIT_REQ_NEW_OBJ_PROP: i64 = 62;// reserve/slow define
const JIT_REQ_TYPED_GET: i64 = 63;   // req[1]=obj_id, req[2]=idx
const JIT_REQ_TYPED_PUT: i64 = 64;   // req[1]=obj_id, req[2]=idx, req[3]=val_pv
const JIT_REQ_CLASS_OP: i64 = 65;    // class ops

var jit_sync_gen: i64 = 1;
fn jit_free_strs() -> i64 { return es_jit_free_strs(); }
fn jit_take_strs() { let none: i64[1] = [0]; es_jit_give_strs(none[0..0]); }
fn jit_on_gc() { jit_sync_gen += 1; es_jit_invalidate(0); }
fn jit_on_script_gc() {
    jit_sync_gen += 1;
    for i in 65536 { tmpl_seen_mask[i] = 0; tmpl_alloc_mask[i] = 0; }
    es_jit_invalidate(1);
}

// Only templates at the end went away. The rest did not move.
fn jit_on_script_cut(cut: i64) {
    jit_sync_gen += 1;
    for i in min(cut, 65536)..65536 { tmpl_seen_mask[i] = 0; tmpl_alloc_mask[i] = 0; }
    es_jit_drop_from(cut);
}

var prejit_bits: u64[256] = [0; 256];
var pre_hits: u8[16384] = [0; 16384];
var tmpl_seen_mask: u8[65536] = [0; 65536];
var tmpl_alloc_mask: u8[65536] = [0; 65536];

// Pre-compile curated trusted web-prelude templates once before factory fork (strict W^X RX).
fn jit_precompile_prelude(es: Es&) {
    if es.gc_host || es.quiet_tmpls <= 0 || es.realms.len == 0 { return; }
    let hooks = es.realms[0].hooks;
    if hooks < 0 || hooks >= es.objs.len { return; }
    let key = atom(es, "_prejit");
    if key < 0 { return; }
    let p = own_prop(es, hooks, key);
    if p < 0 { return; }
    let av = val_unpack(es.props[p].v);
    if av.k != VK_OBJ || es.objs[av.r].cls != OC_ARRAY { return; }
    let arr = av.r;
    let n = es.objs[arr].el_len;
    if n <= 0 { return; }
    var req: i64[16] = [0; 16];
    var lens: i64[34] = [0; 34];
    var args_pv: u64[64] = [PV_UNDEF; 64];
    jit_sync_arenas(es, 0, lens[..]);
    let s0 = es.objs[arr].el_start;
    for i in n {
        let ev = val_unpack(es.els[s0 + i]);
        if ev.k == VK_OBJ && es.objs[ev.r].cls == OC_FUNC {
            let tmpl = es.objs[ev.r].a;
            if tmpl >= 0 && tmpl < es.quiet_tmpls {
                req[0] = tmpl;
                if es_jit_run(3, req[..], args_pv[..], lens[..]) == JIT_DONE_OK && tmpl < 16384 {
                    prejit_bits[tmpl >> 6] = prejit_bits[tmpl >> 6] | ((1 as u64) << ((tmpl & 63) as u64));
                }
            }
        }
    }
    req[0] = -1;
    let _seal = es_jit_run(3, req[..], args_pv[..], lens[..]);
}

fn realm_dom_watch(es: const Es&, r: i64) -> i64 {
    if r == 0 { return es.dom_watch; }
    if r < 0 || r >= es.realms.len { return -1; }
    return es.realms[r].dom_watch;
}
fn realm_doc(es: const Es&, r: i64) -> i64 {
    if r == es.shown { return es.doc; }
    if r >= 0 && r < es.realms.len { return es.realms[r].doc; }
    return -1;
}

fn jit_load_dom_lens(es: Es&, r: i64, lens: i64[:]) {
    lens[12] = es.dom_ver;
    lens[14] = es.nodes.len;
    lens[15] = es.attrs.len;
    lens[16] = es.free_node;
    lens[17] = es.free_attr;
    lens[18] = es.element_ver;
    lens[19] = es.doc_tags_bloom as! i64;
    lens[20] = es.doc_attrs_bloom as! i64;
    lens[21] = -1;
    let dw = realm_dom_watch(es, r);
    var df: i64 = 0;
    if r == es.shown && !es.any_dom_inspect && r >= 0 && r < es.realms.len && es.realms[r].trace_nodes == 0 &&
       !es.hp_observe && !es.hp_slots && es.parser_form_pairs.len == 0 &&
       dw >= 0 && dw < es.objs.len &&
       es.objs[dw].el_len >= 6 && es.objs[dw].el_cap >= 6 &&
       es.doc >= 0 {
        df = df | 1;
        if es.sd_full { df = df | 2; }
        if es.realms.len == 1 && r == 0 && es.dom_doc_ver == es.proto_ver && es.dom_doc_prop >= 0 && (es.dom_doc_prop as i64) < es.props.len { df = df | 4; }
        // A <selectedcontent> copies what goes into options, in the prelude.
        if es.dom_map_size_ver == es.proto_ver && !es.any_content { df = df | 8; }
        if es.ua_sheet >= 0 && (!es.cq_used || es.layout_ver == es.dom_ver) && (!es.css_discrete || es.layout_ver == es.dom_ver) && !es.sd_full &&
           es.sd_nodes.len == 0 && es.styles.len > 0 && es.css_init.len >= 238 {
            df = df | 16;
        }
        if es.css_motion { df = df | 32; }
        if es.has_zoom { df = df | 64; }
    }
    lens[22] = df;
    var mv = es.style_ver;
    if es.layout_ver > mv { mv = es.layout_ver; }
    if es.raster_ver > mv { mv = es.raster_ver; }
    if es.flow_ver > mv { mv = es.flow_ver; }
    if es.hi_measured > mv { mv = es.hi_measured; }
    lens[23] = mv;
    lens[26] = es.render_all;
    lens[27] = es.render_tree;
    lens[28] = if r >= 0 && r < es.realms.len { es.realms[r].render_ver } else { 0 };
    lens[29] = es.scroll_seq;
    lens[30] = es.style_ver;
    lens[31] = es.kept_fast_mask;
}

fn jit_flush_dom(es: Es&, lens: i64[:]) {
    if lens[14] < es.nodes.len { es.nodes.resize(lens[14]); }
    if lens[15] < es.attrs.len { es.attrs.resize(lens[15]); }
    es.dom_ver = lens[12];
    es.free_node = lens[16];
    es.free_attr = lens[17];
    es.element_ver = lens[18];
    es.doc_tags_bloom = lens[19] as! u64;
    es.doc_attrs_bloom = lens[20] as! u64;
    let cv = lens[21];
    if cv >= 0 {
        if cv > es.render_all { es.render_all = cv; }
        if cv > es.render_tree { es.render_tree = cv; }
        if es.shown >= 0 && es.shown < es.realms.len && cv > es.realms[es.shown].render_ver { es.realms[es.shown].render_ver = cv; }
        lens[21] = -1;
    }
}

fn jit_sync_int_atoms(es: Es&) {
    if es.jit_int_atoms_gen == jit_sync_gen || es.loading_prelude { return; }
    var ia: i32[288] = [-1; 288];
    var buf: u8[8] = [0; 8];
    for i in 288 {
        let v = i - 32;
        var n: i64 = 0;
        if v < 0 {
            buf[0] = '-';
            let av = -v;
            if av >= 10 { buf[1] = ('0' + av / 10) as! u8; buf[2] = ('0' + av % 10) as! u8; n = 3; }
            else { buf[1] = ('0' + av) as! u8; n = 2; }
        } else if v >= 100 {
            buf[0] = ('0' + v / 100) as! u8;
            buf[1] = ('0' + (v / 10) % 10) as! u8;
            buf[2] = ('0' + v % 10) as! u8;
            n = 3;
        } else if v >= 10 {
            buf[0] = ('0' + v / 10) as! u8;
            buf[1] = ('0' + v % 10) as! u8;
            n = 2;
        } else {
            buf[0] = ('0' + v) as! u8;
            n = 1;
        }
        ia[i] = atom(es, buf[0..n]) as! i32;
    }
    es_jit_set_int_atoms(ia[..]);
    es.jit_int_atoms_gen = jit_sync_gen;
}

fn jit_sync_arenas(es: Es&, world: i64, lens: i64[:], init_mask: i64 = 0) {
    jit_sync_int_atoms(es);
    let r = world_realm(world);
    if r > 0 && r < es.realms.len && es.realms[r].dom_watch < 0 && es.realms[r].hooks >= 0 && es.dom_watch_atom >= 0 && !es.loading_prelude {
        let p = own_prop(es, es.realms[r].hooks, es.dom_watch_atom);
        if p >= 0 && (es.props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
            let v = es.props[p].v;
            if v >= PV_TAG && pv_k(v) == VK_OBJ && es.objs[pv_r(v)].cls == OC_ARRAY {
                es.realms[r].dom_watch = pv_r(v);
            }
        }
    }
    lens[0] = objs_len(es);
    lens[1] = props_len(es);
    lens[2] = els_len(es);
    lens[3] = envs_len(es);
    lens[4] = env_vals_len(es);
    lens[5] = strs_len(es);
    lens[6] = es.units.len;
    lens[7] = es.proto_ver;
    lens[8] = es.gc_free;
    lens[9] = es.maptabs.len;
    lens[10] = mapents_len(es);
    lens[11] = es.map_live;
    lens[13] = 0;
    lens[24] = accessors_len(es);
    lens[25] = if es.hosted { es.start_ticks } else { -1 };
    lens[32] = es.pmap_count;
    lens[33] = es.gc_epoch as i64;
    if init_mask != 0 {
        let big_pg = es.gc_floor == 0 || lens[0] >= 4096;
        let q_o = if big_pg { 2048 } else { 256 };
        let q_p = if big_pg { 8192 } else { 1024 };
        let q_u = if big_pg { 4096 } else { 512 };
        if (init_mask & 1) != 0 && es.objs.len <= lens[0] { es.objs.resize(lens[0] + q_o, Obj { cls: -1 }); es.jit_live_objs = lens[0]; }
        if (init_mask & 2) != 0 && es.props.len <= lens[1] { es.props.resize(lens[1] + q_p, Prop { key: -1, v: PV_UNDEF }); es.jit_live_props = lens[1]; }
        if (init_mask & 4) != 0 && es.els.len <= lens[2] { es.els.resize(lens[2] + q_p, PV_HOLE); es.jit_live_els = lens[2]; }
        if (init_mask & 8) != 0 && es.envs.len <= lens[3] { es.envs.resize(lens[3] + q_o, Env { parent: -1, start: 0, len: 0 }); es.jit_live_envs = lens[3]; }
        if (init_mask & 16) != 0 && es.env_vals.len <= lens[4] { es.env_vals.resize(lens[4] + q_p, PV_UNDEF); es.jit_live_env_vals = lens[4]; }
        if (init_mask & 32) != 0 && es.strs.len <= lens[5] { es.strs.resize(lens[5] + q_o, Str { start: 0, len: 0 }); es.jit_live_strs = lens[5]; }
        if (init_mask & 64) != 0 { es.units.resize(lens[6] + q_u, 0); }
        if (init_mask & 128) != 0 && es.mapents.len <= lens[10] { es.mapents.resize(lens[10] + 256, MapEnt { key: PV_UNDEF, v: PV_UNDEF, tab: -1, next: -1, chain: -1, live: false }); es.jit_live_mapents = lens[10]; }
        lens[13] = init_mask & 64;
    }
    let need_pb = (lens[0] >> 6) + 16;
    if es.proto_bits.len < need_pb { es.proto_bits.resize(need_pb, 0); }
    jit_load_dom_lens(es, r, lens);
    es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
    es_jit_set_arenas_c(es.strs[..], es.units[..], es.bytes[..], es.maptabs[..], es.mapents[..], es.map_buckets[..]);
    es_jit_set_arenas_d(es.tmpl_tier[..], es.proto_bits[..], es.pmap_slots[..], es.base_pmap[..], es.nodes[..], es.attrs[..]);
    es_jit_set_arenas_style(es.styles[..], es.cvals[..], es.css_init[..]);
    es_jit_set_arenas_re(es.re_progs[..], es.re_code[..]);
    es_jit_set_arenas_atoms(es.base_atoms[..], es.atom_buckets[..]);
    let rdoc = realm_doc(es, r);
    let dw = realm_dom_watch(es, r);
    let doc_wrap = if es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len { es.nodes[es.doc].wrap as i64 } else { -1 };
    let dbg_on = es.debug_bps.count > 0 || es.debug_step != 0 || (es.realms[r].debug_mask & 7) != 0;
    if !dbg_on && !es.loading_prelude && !es.gc_host && es.jit_dom_atoms_done &&
       es.jit_meta_gen == jit_sync_gen && es.jit_meta_world == world &&
       es.jit_meta_pver == es.proto_ver && es.jit_meta_apver == es.array_proto_ver &&
       es.jit_meta_realms == es.realms.len && es.jit_meta_code == es.code.len &&
       es.jit_meta_tmpls == es.tmpls.len && es.jit_meta_names == es.names_used.count &&
       es.jit_meta_doc_wrap == doc_wrap && es.jit_meta_doc_prop == (es.dom_doc_prop as i64) &&
       es.jit_meta_doc_ver == es.dom_doc_ver && es.jit_meta_map_ver == es.dom_map_size_ver &&
       es.jit_meta_protos == es.protos.count && es.jit_meta_doc == rdoc &&
       es.jit_meta_watch == dw && es.jit_meta_quiet == es.quiet_tmpls &&
       es.jit_meta_floor == es.gc_floor && es.jit_meta_dmg == es.damage_samples.len &&
       es.jit_meta_auto == es.hp_autofocus && es.jit_meta_node_mut == es.node_proto_mutated {
        return;
    }
    es_jit_set_arenas_b(es.code[..], es.wide_code[..], es.wide_base[..], es.consts[..], es.tmpls[..], es.reductions[..]);
    var meta: i64[123] = [0; 123];
    meta[0] = es.proto_ver;
    meta[1] = world;
    meta[2] = realm_global(es, world);
    meta[3] = intrinsic_in(es, r, P_OBJECT);
    meta[4] = intrinsic_in(es, r, P_ARRAY);
    meta[5] = intrinsic_in(es, r, P_FUNCTION);
    meta[6] = intrinsic_in(es, r, P_STRING);
    meta[7] = intrinsic_in(es, r, P_NUMBER);
    meta[8] = intrinsic_in(es, r, P_BOOLEAN);
    meta[9] = intrinsic_in(es, r, P_SYMBOL);
    meta[10] = intrinsic_in(es, r, P_BIGINT);
    meta[11] = A_LENGTH;
    meta[12] = A_PROTOTYPE;
    meta[13] = A_UNDEFINED;
    meta[14] = A_NULL;
    meta[15] = A_TRUE;
    meta[16] = A_FALSE;
    meta[17] = A_OBJECT;
    meta[18] = A_FUNCTION;
    meta[19] = A_NUMBER;
    meta[20] = A_STRING;
    meta[21] = A_BOOLEAN;
    meta[22] = A_SYMBOL;
    meta[23] = A_BIGINT;
    meta[24] = A_EMPTY;
    meta[25] = NATIVE_ITER_NEXT_OBJ;
    meta[26] = es.array_proto_ver;
    meta[27] = es.realms.len;
    meta[28] = es.gc_floor;
    meta[29] = realm_this(es, world);
    meta[30] = doc_wrap;
    if es.jit_fl_pver != es.proto_ver || es.jit_fl_realms != es.realms.len {
        var pfl: i64 = 0;
        let pb_start = es.proto_bits.len;
        if plain_array_prototypes(es) {
            if P_OBJECT >= 0 { mark_proto(es, P_OBJECT); }
            if P_ARRAY >= 0 { mark_proto(es, P_ARRAY); }
            pfl = pfl | 4;
        }
        if es.realms.len == 1 && C_ARRAY >= 0 && P_ARRAY >= 0 {
            let cp = own(es, P_ARRAY, A_CONSTRUCTOR);
            if cp >= 0 && (es.props[cp].flags & PF_ACCESSOR) == 0 && es.props[cp].v == val_pack(v_obj(C_ARRAY)) {
                let ap = own(es, C_ARRAY, key_sym(SYM_SPECIES));
                if ap >= 0 && (es.props[ap].flags & PF_ACCESSOR) != 0 {
                    let g = es.accessors[prop_access(es.props[ap])].getter;
                    if g >= 0 && es.objs[g].cls == OC_NATIVE && es.objs[g].a == 870 {
                        mark_proto(es, P_ARRAY);
                        mark_proto(es, C_ARRAY);
                        pfl = pfl | 64;
                    }
                }
            }
        }
        if es.realms.len == 1 && (pfl & 4) != 0 && P_ARRAY >= 0 && P_ARRAY_ITER >= 0 && P_SET_ITER >= 0 && ARRAY_VALUES_FN >= 0 && NATIVE_ITER_NEXT_OBJ >= 0 {
            let ip = own_prop(es, P_ARRAY, key_sym(SYM_ITERATOR));
            let np = own_prop(es, P_ARRAY_ITER, A_NEXT);
            let snp = own_prop(es, P_SET_ITER, A_NEXT);
            if ip >= 0 && es.props[ip].v == pv_tag(VK_OBJ, ARRAY_VALUES_FN as i32) &&
               np >= 0 && es.props[np].v == pv_tag(VK_OBJ, NATIVE_ITER_NEXT_OBJ as i32) &&
               snp >= 0 && es.props[snp].v == pv_tag(VK_OBJ, NATIVE_ITER_NEXT_OBJ as i32) {
                mark_proto(es, P_ARRAY_ITER);
                mark_proto(es, P_SET_ITER);
                pfl = pfl | 256;
            }
        }
        if es.realms.len == 1 && P_FUNCTION >= 0 && SYM_HAS_INSTANCE >= 0 && FN_HAS_INSTANCE_OBJ >= 0 {
            let hp = own_prop(es, P_FUNCTION, key_sym(SYM_HAS_INSTANCE));
            if hp >= 0 && (es.props[hp].flags & PF_ACCESSOR) == 0 &&
               es.props[hp].v == pv_tag(VK_OBJ, FN_HAS_INSTANCE_OBJ as i32) {
                mark_proto(es, P_FUNCTION);
                pfl = pfl | 512;
            }
        }
        if es.realms.len == 1 && P_REGEXP >= 0 && C_REGEXP >= 0 && A_FLAGS >= 0 && A_GLOBAL >= 0 {
            let cp = own(es, P_REGEXP, A_CONSTRUCTOR);
            let ep = own(es, P_REGEXP, atom(es, "exec"));
            let mp = own(es, P_REGEXP, key_sym(SYM_MATCH));
            let rp = own(es, P_REGEXP, key_sym(SYM_REPLACE));
            let sp = own(es, P_REGEXP, key_sym(SYM_SEARCH));
            let spp = own(es, P_REGEXP, key_sym(SYM_SPLIT));
            let sc = own(es, C_REGEXP, key_sym(SYM_SPECIES));
            if cp >= 0 && ep >= 0 && mp >= 0 && rp >= 0 && sp >= 0 && spp >= 0 && sc >= 0 &&
               ((es.props[cp].flags | es.props[ep].flags | es.props[mp].flags | es.props[rp].flags | es.props[sp].flags | es.props[spp].flags) & PF_ACCESSOR) == 0 &&
               es.props[cp].v == val_pack(v_obj(C_REGEXP)) &&
               es.props[ep].v >= PV_TAG && pv_k(es.props[ep].v) == VK_OBJ && es.objs[pv_r(es.props[ep].v)].cls == OC_NATIVE && es.objs[pv_r(es.props[ep].v)].a == 951 &&
               es.props[mp].v >= PV_TAG && pv_k(es.props[mp].v) == VK_OBJ && es.objs[pv_r(es.props[mp].v)].cls == OC_NATIVE && es.objs[pv_r(es.props[mp].v)].a == 963 &&
               es.props[rp].v >= PV_TAG && pv_k(es.props[rp].v) == VK_OBJ && es.objs[pv_r(es.props[rp].v)].cls == OC_NATIVE && es.objs[pv_r(es.props[rp].v)].a == 964 &&
               es.props[sp].v >= PV_TAG && pv_k(es.props[sp].v) == VK_OBJ && es.objs[pv_r(es.props[sp].v)].cls == OC_NATIVE && es.objs[pv_r(es.props[sp].v)].a == 965 &&
               es.props[spp].v >= PV_TAG && pv_k(es.props[spp].v) == VK_OBJ && es.objs[pv_r(es.props[spp].v)].cls == OC_NATIVE && es.objs[pv_r(es.props[spp].v)].a == 966 &&
               (es.props[sc].flags & PF_ACCESSOR) != 0 && es.accessors[prop_access(es.props[sc])].getter >= 0 &&
               es.objs[es.accessors[prop_access(es.props[sc])].getter].cls == OC_NATIVE &&
               es.objs[es.accessors[prop_access(es.props[sc])].getter].a == 870 {
                let f1 = own(es, P_REGEXP, A_FLAGS);
                let f2 = own(es, P_REGEXP, A_GLOBAL);
                let f3 = own(es, P_REGEXP, atom(es, "ignoreCase"));
                let f4 = own(es, P_REGEXP, atom(es, "multiline"));
                let f5 = own(es, P_REGEXP, atom(es, "sticky"));
                let f6 = own(es, P_REGEXP, atom(es, "unicode"));
                let f7 = own(es, P_REGEXP, atom(es, "dotAll"));
                let f8 = own(es, P_REGEXP, atom(es, "hasIndices"));
                let f9 = own(es, P_REGEXP, atom(es, "unicodeSets"));
                if f1 >= 0 && f2 >= 0 && f3 >= 0 && f4 >= 0 && f5 >= 0 && f6 >= 0 && f7 >= 0 && f8 >= 0 && f9 >= 0 &&
                   ((es.props[f1].flags & es.props[f2].flags & es.props[f3].flags & es.props[f4].flags &
                     es.props[f5].flags & es.props[f6].flags & es.props[f7].flags & es.props[f8].flags &
                     es.props[f9].flags) & PF_ACCESSOR) != 0 {
                    let g1 = es.accessors[prop_access(es.props[f1])].getter;
                    let g2 = es.accessors[prop_access(es.props[f2])].getter;
                    let g3 = es.accessors[prop_access(es.props[f3])].getter;
                    let g4 = es.accessors[prop_access(es.props[f4])].getter;
                    let g5 = es.accessors[prop_access(es.props[f5])].getter;
                    let g6 = es.accessors[prop_access(es.props[f6])].getter;
                    let g7 = es.accessors[prop_access(es.props[f7])].getter;
                    let g8 = es.accessors[prop_access(es.props[f8])].getter;
                    let g9 = es.accessors[prop_access(es.props[f9])].getter;
                    if g1 >= 0 && es.objs[g1].cls == OC_NATIVE && es.objs[g1].a == 955 &&
                       g2 >= 0 && es.objs[g2].cls == OC_NATIVE && es.objs[g2].a == 956 &&
                       g3 >= 0 && es.objs[g3].cls == OC_NATIVE && es.objs[g3].a == 957 &&
                       g4 >= 0 && es.objs[g4].cls == OC_NATIVE && es.objs[g4].a == 958 &&
                       g5 >= 0 && es.objs[g5].cls == OC_NATIVE && es.objs[g5].a == 959 &&
                       g6 >= 0 && es.objs[g6].cls == OC_NATIVE && es.objs[g6].a == 960 &&
                       g7 >= 0 && es.objs[g7].cls == OC_NATIVE && es.objs[g7].a == 961 &&
                       g8 >= 0 && es.objs[g8].cls == OC_NATIVE && es.objs[g8].a == 962 &&
                       g9 >= 0 && es.objs[g9].cls == OC_NATIVE && es.objs[g9].a == 970 {
                        mark_proto(es, P_REGEXP);
                        mark_proto(es, C_REGEXP);
                        pfl = pfl | 4096;
                    }
                }
            }
        }
        if es.proto_bits.len != pb_start {
            es_jit_set_arenas_d(es.tmpl_tier[..], es.proto_bits[..], es.pmap_slots[..], es.base_pmap[..], es.nodes[..], es.attrs[..]);
        }
        es.jit_fl_pver = es.proto_ver;
        es.jit_fl_realms = es.realms.len;
        es.jit_fl_bits = pfl;
    }
    var fl: i64 = es.jit_fl_bits | 128; // 128 signals mapents kind=7 refill & lens[10] trim are enabled
    if es.objs[P_ARRAY].el_len != 0 { fl = fl & ~260; } // an element there bumps no version
    if dbg_on { fl = fl | 1; }
    if es.realms.len > 1 { fl = fl | 2; }
    if es.names_used.count > 0 { fl = fl | 8; }
    if es.gc_host { fl = fl | 16; }
    if es.loading_prelude { fl = fl | 32; }
    if es.realms.len == 1 && !es.node_proto_mutated { fl = fl | 1024; }
    if es.kept_any { fl = fl | 2048; }
    meta[31] = fl;
    meta[32] = es.quiet_tmpls;
    meta[33] = rdoc;
    meta[34] = dw;
    meta[61] = A_NAME;
    meta[62] = A_LAST_INDEX;
    meta[63] = intrinsic_in(es, r, P_ARRAY_ITER);
    meta[64] = if SYM_HAS_INSTANCE >= 0 { key_sym(SYM_HAS_INSTANCE) } else { 0 };
    meta[65] = FN_HAS_INSTANCE_OBJ;
    meta[66] = A_VALUE;
    meta[67] = A_WRITABLE;
    meta[68] = A_ENUMERABLE;
    meta[69] = A_CONFIGURABLE;
    meta[70] = A_GET;
    meta[71] = A_SET;
    meta[76] = key_sym(SYM_ITERATOR);
    meta[77] = A_CALLEE;
    meta[122] = atom(es, "argumentCount");
    meta[78] = intrinsic_in(es, r, P_ARRAY_VALUES);
    meta[79] = intrinsic_in(es, r, P_THROW_TYPE_ERROR);
    meta[80] = if SYM_TO_PRIMITIVE >= 0 { key_sym(SYM_TO_PRIMITIVE) } else { 0 };
    meta[81] = A_TO_STRING;
    meta[82] = A_VALUE_OF;
    meta[83] = if SYM_IS_CONCAT_SPREADABLE >= 0 { key_sym(SYM_IS_CONCAT_SPREADABLE) } else { 0 };
    meta[109] = A_DONE;
    meta[114] = intrinsic_in(es, r, P_REGEXP);
    meta[115] = A_INDEX;
    meta[116] = A_INPUT;
    meta[117] = A_GROUPS;
    meta[118] = A_NEXT;
    meta[119] = if SYM_TO_STRING_TAG >= 0 { key_sym(SYM_TO_STRING_TAG) } else { 0 };
    meta[120] = intrinsic_in(es, r, P_MAP);
    meta[121] = intrinsic_in(es, r, P_SET);
    for bi in 16 { meta[84 + bi] = es.names_bits[bi] as! i64; }
    if dw >= 0 {
        meta[35] = es.dom_doc_prop as i64;
        meta[36] = es.dom_doc_getter as i64;
        meta[37] = es.dom_document;
        meta[38] = es.hp_autofocus;
        meta[39] = es.damage_samples.len;
        meta[40] = es.protos.count;
        if !es.jit_dom_atoms_done {
            es.jit_dom_atoms_done = true;
            meta[41] = atom(es, "class");
            meta[42] = atom(es, "#text");
            meta[43] = atom(es, "form");
            meta[44] = atom(es, "select");
            meta[45] = atom(es, "video");
            meta[46] = atom(es, "audio");
            meta[47] = atom(es, "script");
            meta[48] = atom(es, "style");
            meta[49] = atom(es, "textarea");
            meta[50] = atom(es, "geolocation");
            meta[51] = atom(es, "usermedia");
            meta[52] = atom(es, "install");
            meta[53] = atom(es, "link");
            meta[54] = atom(es, "img");
            meta[55] = atom(es, "iframe");
            meta[56] = atom(es, "frame");
            meta[57] = atom(es, "object");
            meta[58] = atom(es, "meta");
            meta[72] = atom(es, "option");
            meta[73] = atom(es, "optgroup");
            meta[74] = atom(es, "details");
            meta[75] = atom(es, "summary");
            meta[100] = atom(es, "id");
            meta[101] = atom(es, "body");
            meta[102] = atom(es, "frameset");
            meta[103] = atom(es, "getPropertyValue");
            meta[104] = atom(es, "0");
            meta[105] = atom(es, "1");
            meta[106] = atom(es, "currentcolor");
            meta[107] = atom(es, "none");
            meta[108] = atom(es, "childNodes");
            meta[110] = atom(es, "all");
            meta[111] = atom(es, "display");
            meta[112] = atom(es, "clip");
            meta[113] = atom(es, "attributes");
        } else {
            meta[41] = -1;
        }
        meta[59] = es.dom_doc_ver;
        meta[60] = es.dom_map_size_ver;
    }
    es_jit_set_meta(meta[..], lens[..]);
    if !dbg_on && !es.loading_prelude && !es.gc_host && es.jit_dom_atoms_done {
        es.jit_meta_gen = jit_sync_gen;
        es.jit_meta_world = world;
        es.jit_meta_pver = es.proto_ver;
        es.jit_meta_apver = es.array_proto_ver;
        es.jit_meta_realms = es.realms.len;
        es.jit_meta_code = es.code.len;
        es.jit_meta_tmpls = es.tmpls.len;
        es.jit_meta_names = es.names_used.count;
        es.jit_meta_doc_wrap = doc_wrap;
        es.jit_meta_doc_prop = es.dom_doc_prop as i64;
        es.jit_meta_doc_ver = es.dom_doc_ver;
        es.jit_meta_map_ver = es.dom_map_size_ver;
        es.jit_meta_protos = es.protos.count;
        es.jit_meta_doc = rdoc;
        es.jit_meta_watch = dw;
        es.jit_meta_quiet = es.quiet_tmpls;
        es.jit_meta_floor = es.gc_floor;
        es.jit_meta_dmg = es.damage_samples.len;
        es.jit_meta_auto = es.hp_autofocus;
        es.jit_meta_node_mut = es.node_proto_mutated;
    } else {
        es.jit_meta_gen = -1;
    }
}

// Fast post-yield sync when world, prototypes, realms, and bytecode did not change.
// Keeps persistent headroom in the 6 main JS arenas and only tops up if exhausted.
fn jit_sync_light(es: Es&, r: i64, lens: i64[:], hot_mask: i64) {
    lens[0] = objs_len(es);
    lens[1] = props_len(es);
    lens[2] = els_len(es);
    lens[3] = envs_len(es);
    lens[4] = env_vals_len(es);
    lens[5] = strs_len(es);
    lens[6] = es.units.len;
    lens[7] = es.proto_ver;
    lens[8] = es.gc_free;
    lens[9] = es.maptabs.len;
    lens[10] = mapents_len(es);
    lens[11] = es.map_live;
    lens[13] = 0;
    lens[24] = accessors_len(es);
    lens[25] = if es.hosted { es.start_ticks } else { -1 };
    lens[32] = es.pmap_count;
    lens[33] = es.gc_epoch as i64;
    if hot_mask != 0 {
        let big_pg = es.gc_floor == 0 || lens[0] >= 4096;
        let q_o = if big_pg { 2048 } else { 256 };
        let q_p = if big_pg { 8192 } else { 1024 };
        let q_u = if big_pg { 4096 } else { 512 };
        if (hot_mask & 1) != 0 && es.objs.len <= lens[0] { es.objs.resize(lens[0] + q_o, Obj { cls: -1 }); es.jit_live_objs = lens[0]; }
        if (hot_mask & 2) != 0 && es.props.len <= lens[1] { es.props.resize(lens[1] + q_p, Prop { key: -1, v: PV_UNDEF }); es.jit_live_props = lens[1]; }
        if (hot_mask & 4) != 0 && es.els.len <= lens[2] { es.els.resize(lens[2] + q_p, PV_HOLE); es.jit_live_els = lens[2]; }
        if (hot_mask & 8) != 0 && es.envs.len <= lens[3] { es.envs.resize(lens[3] + q_o, Env { parent: -1, start: 0, len: 0 }); es.jit_live_envs = lens[3]; }
        if (hot_mask & 16) != 0 && es.env_vals.len <= lens[4] { es.env_vals.resize(lens[4] + q_p, PV_UNDEF); es.jit_live_env_vals = lens[4]; }
        if (hot_mask & 32) != 0 && es.strs.len <= lens[5] { es.strs.resize(lens[5] + q_o, Str { start: 0, len: 0 }); es.jit_live_strs = lens[5]; }
        if (hot_mask & 64) != 0 { es.units.resize(lens[6] + q_u, 0); }
        if (hot_mask & 128) != 0 && es.mapents.len <= lens[10] { es.mapents.resize(lens[10] + 256, MapEnt { key: PV_UNDEF, v: PV_UNDEF, tab: -1, next: -1, chain: -1, live: false }); es.jit_live_mapents = lens[10]; }
        lens[13] = hot_mask & 64;
    }
    let need_pb = (lens[0] >> 6) + 16;
    if es.proto_bits.len < need_pb { es.proto_bits.resize(need_pb, 0); }
    jit_load_dom_lens(es, r, lens);
    es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
    es_jit_set_arenas_c(es.strs[..], es.units[..], es.bytes[..], es.maptabs[..], es.mapents[..], es.map_buckets[..]);
    es_jit_set_arenas_d(es.tmpl_tier[..], es.proto_bits[..], es.pmap_slots[..], es.base_pmap[..], es.nodes[..], es.attrs[..]);
    es_jit_set_arenas_style(es.styles[..], es.cvals[..], es.css_init[..]);
    es_jit_set_arenas_re(es.re_progs[..], es.re_code[..]);
    es_jit_set_arenas_atoms(es.base_atoms[..], es.atom_buckets[..]);
}

// Record exact live lengths for the 6 persistent-headroom arenas without shrinking,
// and trim only temporary strs/units/nodes/attrs headroom before calling Goose runtime.
fn jit_trim_arenas(es: Es&, lens: i64[:]) {
    es.jit_live_objs = if lens[0] < es.objs.len { lens[0] } else { -1 };
    es.jit_live_props = if lens[1] < es.props.len { lens[1] } else { -1 };
    es.jit_live_els = if lens[2] < es.els.len { lens[2] } else { -1 };
    es.jit_live_envs = if lens[3] < es.envs.len { lens[3] } else { -1 };
    es.jit_live_env_vals = if lens[4] < es.env_vals.len { lens[4] } else { -1 };
    es.jit_live_mapents = if lens[10] < es.mapents.len { lens[10] } else { -1 };
    es.jit_live_accessors = if lens[24] < es.accessors.len { lens[24] } else { -1 };
    es.jit_live_strs = if lens[5] < es.strs.len { lens[5] } else { -1 };
    let m = lens[13];
    if m != 0 {
        if (m & 64) != 0 && lens[6] < es.units.len { es.units.resize(lens[6]); }
        lens[13] = 0;
    }
    es.proto_ver = lens[7];
    es.gc_free = lens[8];
    es.map_live = lens[11];
    es.pmap_count = lens[32];
    jit_flush_dom(es, lens);
}

// Refill requested arena with persistent headroom (pairing coupled arenas) so JIT bump allocation avoids double-trapping.
fn jit_refill_arena(es: Es&, kind: i64, need: i64, scale: i64, lens: i64[:]) -> i64 {
    let n = max(need, 1);
    let big_pg = es.gc_floor == 0 || lens[0] >= 4096;
    let q_obj = if big_pg { min(8192, 1024 * scale) } else { min(2048, 256 * scale) };
    let q_big = if big_pg { min(16384, 4096 * scale) } else { min(4096, 1024 * scale) };
    let q_small = if big_pg { min(4096, 1024 * scale) } else { min(1024, 256 * scale) };
    let q_large = if big_pg { min(32768, 8192 * scale) } else { min(4096, 256 * scale) };
    if kind == 10 {
        let cur = lens[24];
        let add = max(n, min(1024, 256 * scale));
        es.accessors.resize(cur + add, Accessor {});
        es.jit_live_accessors = cur;
        es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
        return 0;
    }
    if kind == 5 && n == 1 && es.gc_text_free.len >= 1024 && es_jit_free_strs() == 0 {
        // Reuse freed entries instead of growing the table.
        let from = es.gc_text_free.len - min(es.gc_text_free.len, 16384);
        let at = es.text_given.len;
        es.text_given.append(es.gc_text_free[from..]);
        es.gc_text_free.resize(from);
        es_jit_give_strs(es.text_given[at..]);
        return 0;
    }
    if kind == 8 {
        let cur = lens[14];
        let add = max(n, min(256, 16 * scale));
        es.nodes.resize(cur + add, DNode {});
        lens[13] = lens[13] | 256;
        es_jit_sync_dom(es.objs[..], es.strs[..], es.units[..], es.nodes[..], es.attrs[..]);
        return 256;
    } else if kind == 9 {
        let cur = lens[15];
        let add = max(n, min(256, 32 * scale));
        es.attrs.resize(cur + add, DAttr { name: -1, val: -1 });
        lens[13] = lens[13] | 512;
        es_jit_sync_dom(es.objs[..], es.strs[..], es.units[..], es.nodes[..], es.attrs[..]);
        return 512;
    }
    var bits: i64 = 0;
    var req_bit: i64 = 0;
    if kind == 0 {
        let add = max(n, q_obj);
        es.objs.resize(lens[0] + add, Obj { cls: -1 });
        es.jit_live_objs = lens[0];
        req_bit = 1;
        if es.props.len <= lens[1] {
            es.props.resize(lens[1] + q_big, Prop { key: -1, v: PV_UNDEF });
            es.jit_live_props = lens[1];
        }
    } else if kind == 1 {
        let add = max(n, q_big);
        es.props.resize(lens[1] + add, Prop { key: -1, v: PV_UNDEF });
        es.jit_live_props = lens[1];
        req_bit = 2;
        if es.objs.len <= lens[0] {
            es.objs.resize(lens[0] + q_obj, Obj { cls: -1 });
            es.jit_live_objs = lens[0];
        }
    } else if kind == 2 {
        let add = max(n, q_big);
        es.els.resize(lens[2] + add, PV_HOLE);
        es.jit_live_els = lens[2];
        req_bit = 4;
    } else if kind == 3 {
        let add = max(n, min(1024, 256 * scale));
        es.envs.resize(lens[3] + add, Env { parent: -1, start: 0, len: 0 });
        es.jit_live_envs = lens[3];
        req_bit = 8;
        if es.env_vals.len <= lens[4] {
            es.env_vals.resize(lens[4] + q_big, PV_UNDEF);
            es.jit_live_env_vals = lens[4];
        }
    } else if kind == 4 {
        let add = max(n, q_big);
        es.env_vals.resize(lens[4] + add, PV_UNDEF);
        es.jit_live_env_vals = lens[4];
        req_bit = 16;
        if es.envs.len <= lens[3] {
            es.envs.resize(lens[3] + min(1024, 256 * scale), Env { parent: -1, start: 0, len: 0 });
            es.jit_live_envs = lens[3];
        }
    } else if kind == 5 {
        let add = max(n, q_small);
        es.strs.resize(lens[5] + add, Str { start: 0, len: 0 });
        es.jit_live_strs = lens[5];
        req_bit = 32;
        if es.units.len <= lens[6] {
            es.units.resize(lens[6] + q_large, 0);
            bits = bits | 64;
        }
    } else if kind == 6 {
        let add = max(n, q_large);
        es.units.resize(lens[6] + add, 0);
        bits = 64; req_bit = 64;
        if es.strs.len <= lens[5] {
            es.strs.resize(lens[5] + q_small, Str { start: 0, len: 0 });
            es.jit_live_strs = lens[5];
        }
    } else if kind == 7 {
        let add = max(n, q_obj);
        es.mapents.resize(lens[10] + add, MapEnt { key: PV_UNDEF, v: PV_UNDEF, tab: -1, next: -1, chain: -1, live: false });
        es.jit_live_mapents = lens[10];
        req_bit = 128;
    }
    if bits != 0 { lens[13] = lens[13] | bits; }
    if kind <= 4 {
        es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
    } else {
        es_jit_set_arenas_c(es.strs[..], es.units[..], es.bytes[..], es.maptabs[..], es.mapents[..], es.map_buckets[..]);
    }
    return req_bit;
}

// Push a synthetic frame for the duration of a slow-path Goose yield so
// realm_now(), isolated_node_key(), set_failure(), and Error.stack see exact context.
fn jit_push_frame(es: Es&, fobj: i64, tmpl: i64, pc: i64, world: i64) {
    let fr = Frame {
        world: world, fobj: fobj, tmpl: tmpl, pc: pc,
        base: es.sp, env: -1, entry_env: -1, argc: 0, args: es.sp, hbase: es.hp, stop: true,
    };
    if es.fp >= es.frames.len { es.frames.push(fr); }
    else { es.frames[es.fp] = fr; }
    es.fp += 1;
}

// Attempt to run function `f` (OC_FUNC, non-construct, non-gen, non-async) via the x86-64 JIT.
// Returns (handled, ok):
//   (false, true) -> not JIT-eligible (or cold); caller should run interpreter.
//   (true, true)  -> executed via JIT and pushed return value at es.stack[argbase-2] (sp = argbase-1).
//   (true, false) -> executed via JIT and threw exception (es.exc set, sp = argbase-2).
recursive fn jit_try_call(es: Es&, f: i64, argbase: i64, argc: i64) -> bool, bool {
    if !jit_allowed(es, f, argc) { return false, true; }
    let tmpl_id = es.objs[f].a;
    if tmpl_id < es.quiet_tmpls {
        if tmpl_id >= 16384 { return false, true; }
        if (prejit_bits[tmpl_id >> 6] & ((1 as u64) << ((tmpl_id & 63) as u64))) == 0 {
            let h = pre_hits[tmpl_id];
            if h < 16 { pre_hits[tmpl_id] = h + 1; return false, true; }
        }
    }
    var req: i64[16] = [0; 16];
    var lens: i64[34] = [0; 34];
    var none: u64[1] = [0];

    // Zero-sync fast probe: reject unsupported or cold templates BEFORE jit_sync_arenas!
    // When memory is short, run a loop where the interpreter can get it back.
    req[0] = tmpl_id;
    req[1] = 0;
    req[2] = if es.gc_tight { 1 } else { 0 };
    if es_jit_run(2, req[..], none[..], lens[..]) == JIT_DONE_BAIL {
        return false, true;
    }
    let status = jit_run(es, f, argbase, argc, es.stack[argbase - 1], req[1], req[0..0], none[0..0], false, 0);
    return status != JIT_DONE_BAIL, status != JIT_DONE_EXC;
}

fn jit_allowed(es: const Es&, f: i64, argc: i64) -> bool {
    if es.loading_prelude || es.gc_host || es.debug_bps.count > 0 || es.debug_step != 0 || es.gc_retired > 0 {
        return false;
    }
    let r = world_realm(fn_world(es.objs[f].pv));
    return (es.realms[r].debug_mask & 7) == 0 && es.depth <= 380 && argc <= 64;
}

const MAX_LOOP_HANDLERS: i64 = 16;  // MAX_TRY_DEPTH and MAX_MID_STACK in es_jit.c
const MAX_LOOP_OPERANDS: i64 = 16;
// The interpreter's top frame is at a loop head, `pc`, and has gone round often.
// Let compiled code finish it. The frame leaves the interpreter's stack, so this
// is from then on like a call of its function, except where the code starts.
// With `can_pause`, a frame that has to let retired documents go comes back here.
// Each comes back once the heap has reached `limit`.
//   JIT_DONE_BAIL -> nothing happened, interpret on.
//   JIT_DONE_OK   -> the function returned, its result is on the stack as after any call.
//   JIT_DONE_EXC  -> it threw es.exc.
//   JIT_DONE_MID  -> the frame is back, further on. Its pc and env are in es.frames.
recursive fn jit_enter_loop(es: Es&, pc: i64, env: i64, can_pause: bool, limit: i64) -> i64 {
    let fi = es.fp - 1;
    var fr = es.frames[fi];
    let f = fr.fobj;
    let t = fr.tmpl;
    let base = fr.base;
    let hbase = fr.hbase;
    let nstack = es.sp - base;
    let ntry = es.hp - hbase;
    if fr.construct || fr.gen >= 0 ||
       (es.tmpls[t].flags & (TF_GEN | TF_ASYNC | TF_CTOR)) != 0 ||
       ntry > MAX_LOOP_HANDLERS || nstack > MAX_LOOP_OPERANDS || fr.args + fr.argc != base || !jit_allowed(es, f, fr.argc) {
        return JIT_DONE_BAIL;
    }
    let code_start: i64 = es.tmpls[t].code_start;
    var vals: u64[64] = [PV_UNDEF; 64];
    var n: i64 = 0;
    while n < nstack { vals[n] = val_pack(es.stack[base + n]); n += 1; }
    for i in ntry {
        let h = es.handlers[hbase + i];
        vals[n] = (h.pc - code_start) as! u64;
        vals[n + 1] = (h.sp - base) as! u64;
        vals[n + 2] = h.env as! u64;
        n += 3;
    }
    var at: i64[9] = [f, pc - code_start, env, es.envs[env].start as i64, fr.entry_env, es.envs[fr.entry_env].parent as i64, nstack, ntry, if es.gc_tight { 1 } else { 0 }];
    let sp = es.sp;
    es.fp = fi;
    es.sp = base;
    es.hp = hbase;
    let status = jit_run(es, f, fr.args, fr.argc, fr.thisv, 1, at[..], vals[..], can_pause, limit);
    if status == JIT_DONE_BAIL {
        es.fp = fi + 1;
        es.sp = sp;
        es.hp = hbase + ntry;
    } else if status == JIT_DONE_MID {
        fr.pc = code_start + at[0];
        fr.env = if at[1] >= 0 { at[1] } else { env };
        es.fp = fi + 1;
        es.frames[fi] = fr;
        es.sp = base;
        for i in at[2] { push(es, val_unpack(vals[i])); }
        n = at[2];
        for _i in at[3] {
            // Only a generator cares which handlers are of catch, and none gets here.
            let h = Handler { frame: fi, pc: code_start + (vals[n] as! i64), sp: base + (vals[n + 1] as! i64), env: if at[1] >= 0 { vals[n + 2] as! i64 } else { env } };
            if es.hp < es.handlers.len { es.handlers[es.hp] = h; } else { es.handlers.push(h); }
            es.hp += 1;
            n += 3;
        }
    } else if status == JIT_DONE_OK && (es.tmpls[t].flags & TF_CLOSED) != 0 {
        drop_envs(es, env, fr.entry_env);
    }
    return status;
}

// gc_weight while compiled code runs, which keeps the lengths itself.
fn jit_weight(es: const Es&, lens: const i64[:]) -> i64 {
    return lens[0] * 85 + lens[1] * 17 + (lens[2] + lens[4]) * 8 + lens[3] * 12 + lens[10] * 29 + es.maptabs.len * 12 +
        lens[5] * 30 + lens[6] * 2 + es.bytes.len + es.ipix.len;
}
// Look at the heap where compiled code allocates. Past `limit` the frame of the
// interpreter should go back to it at its next loop head, past `finish_at` any frame.
fn jit_watch(es: const Es&, lens: i64[:], limit: i64, finish_at: i64, leave: bool) -> i64 {
    let weight = jit_weight(es, lens);
    if finish_at == 0 { return weight + task_slack(weight); }
    if leave || weight >= finish_at || (limit > 0 && weight >= limit) {
        var req: i64[1] = [if weight >= finish_at { 2 } else { 1 }];
        var none: u64[0] = [];
        let _s = es_jit_run(6, req[..], none[..], lens);
    }
    return finish_at;
}
// Run a frame of compiled code from a loop head to its end. Its result is on the stack.
recursive fn jit_finish(es: Es&, f: i64, world: i64, req: const i64[:], vals: const u64[:]) -> bool {
    let t = es.objs[f].a;
    var thisv = val_unpack(req[1] as! u64);
    if (es.tmpls[t].flags & (TF_ARROW | TF_STRICT)) == 0 && thisv.k != VK_OBJ {
        if is_nullish(thisv) { thisv = v_obj(realm_this(es, world)); }
        else {
            let boxed, ok = to_object_in(es, thisv, world_realm(world));
            if !ok { return false; }
            thisv = v_obj(boxed);
        }
    }
    var entry_env = req[4];
    if entry_env < 0 {
        // Its locals were in the frame. The environment for them is new.
        entry_env = req[3];
        if es.objs[f].b <= -2 { es.objs[f].b = seed_env_for(es, world_realm(world), -2 - es.objs[f].b); }
        es.envs[entry_env].parent = es.objs[f].b as i32;
    }
    if es.depth > 400 || es.fp >= MAX_JS_FRAMES { return throw_range(es, "Maximum call stack size exceeded"); }
    push(es, v_obj(f)); push(es, thisv);
    let args = es.sp;
    for i in 3 { push(es, val_unpack(vals[i])); }
    let base = es.sp;
    let code_start: i64 = es.tmpls[t].code_start;
    let fr = Frame { world: world, fobj: f, tmpl: t, pc: code_start + req[2], base: base, env: req[3], entry_env: entry_env,
        argc: 3, args: args, hbase: es.hp, thisv: thisv, stop: true };
    var n: i64 = 3;
    for _i in req[5] { push(es, val_unpack(vals[n])); n += 1; }
    for _i in req[6] {
        let h = Handler { frame: es.fp, pc: code_start + (vals[n] as! i64), sp: base + (vals[n + 1] as! i64), env: vals[n + 2] as! i64 };
        if es.hp < es.handlers.len { es.handlers[es.hp] = h; } else { es.handlers.push(h); }
        es.hp += 1;
        n += 3;
    }
    if es.fp >= es.frames.len { es.frames.push(fr); } else { es.frames[es.fp] = fr; }
    es.fp += 1;
    es.depth += 1;
    let st = run(es, es.fp - 1);
    es.depth -= 1;
    return st == 0;
}
// Run `f` from its start, or from the loop head that `at` and `vals` describe.
recursive fn jit_run(es: Es&, f: i64, argbase: i64, argc: i64, thisv: Val, already_counted: i64,
                     at: i64[:], vals: u64[:], can_pause: bool, limit: i64) -> i64 {
    let tmpl_id = es.objs[f].a;
    let world = fn_world(es.objs[f].pv);
    var req: i64[16] = [0; 16];
    var lens: i64[34] = [0; 34];
    var args_pv: u64[64] = [PV_UNDEF; 64];
    for i in argc { args_pv[i] = val_pack(es.stack[argbase + i]); }

    req[0] = f;
    req[1] = val_pack(thisv) as! i64;
    req[2] = argc;
    req[3] = world;
    req[4] = already_counted;

    es.depth += 1;
    let init_mask = if tmpl_id >= 0 && tmpl_id < 65536 { tmpl_alloc_mask[tmpl_id] as i64 } else { 0 };
    jit_sync_arenas(es, world, lens[..], init_mask);
    var synced_pver = es.proto_ver;
    var synced_realms = es.realms.len;
    var synced_code = es.code.len;
    var synced_tmpls = es.tmpls.len;
    var synced_world = world;
    var synced_names = es.names_used.count;
    var synced_doc_wrap = if es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len { es.nodes[es.doc].wrap as i64 } else { -1 };
    var synced_doc_prop = es.dom_doc_prop as i64;
    var synced_doc_ver = es.dom_doc_ver;
    var synced_map_ver = es.dom_map_size_ver;
    var synced_protos = es.protos.count;
    var prev0 = lens[0]; var prev1 = lens[1]; var prev2 = lens[2]; var prev3 = lens[3];
    var prev4 = lens[4]; var prev5 = lens[5]; var prev6 = lens[6]; var prev10 = lens[10];
    var status = JIT_DONE_OK;
    if at.len > 0 { status = es_jit_run(4, at, vals, lens[..]); }
    if status == JIT_DONE_OK { status = es_jit_run(if at.len > 0 { 5 } else { 0 }, req[..], args_pv[..], lens[..]); }
    if status == JIT_DONE_BAIL {
        jit_trim_arenas(es, lens[..]);
        es.depth -= 1;
        return JIT_DONE_BAIL;
    }

    var refill_scale: i64 = 1;
    var seen_mask: i64 = if tmpl_id >= 0 && tmpl_id < 65536 { tmpl_seen_mask[tmpl_id] as i64 } else { 0 };
    var hot_mask: i64 = init_mask;
    // From here on, frames that did not come from the interpreter finish there.
    var finished: i64 = 0;
    var finish_at: i64 = if limit > 0 { limit + TASK_SLACK / 4 } else { 0 };
    while status >= JIT_REQ_REFILL {
        if status == JIT_REQ_REFILL {
            let rbits = jit_refill_arena(es, req[1], req[2], refill_scale, lens[..]);
            let rlow = rbits & 255;
            let new_hot = hot_mask | (seen_mask & rlow);
            let new_seen = seen_mask | rlow;
            if new_hot != hot_mask {
                hot_mask = new_hot;
                if tmpl_id >= 0 && tmpl_id < 65536 { tmpl_alloc_mask[tmpl_id] = hot_mask as! u8; }
            }
            if new_seen != seen_mask {
                seen_mask = new_seen;
                if tmpl_id >= 0 && tmpl_id < 65536 { tmpl_seen_mask[tmpl_id] = seen_mask as! u8; }
            }
            if refill_scale < 64 { refill_scale = refill_scale * 2; }
            finish_at = jit_watch(es, lens[..], limit, finish_at, false);
            req[0] = 0;
            req[1] = 1;
            status = es_jit_run(1, req[..], args_pv[..], lens[..]);
            continue;
        }
        // Read-only data property read: keeps all pre-reserved JIT arena headroom intact!
        if status == JIT_REQ_GET_PROP {
            let base = val_unpack(req[1] as! u64);
            let key = req[2];
            if base.k == VK_STR && key == A_LENGTH {
                req[0] = val_pack(v_int(es.strs[base.r].len)) as! i64;
                req[1] = 1;
                status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                continue;
            }
            if base.k == VK_OBJ {
                let non_index = key_is_sym(key) || (key != A_LENGTH && str_index(es, key) < 0);
                var o = base.r;
                var depth: i64 = 0;
                var handled = false;
                var fast_pv: u64 = PV_UNDEF;
                let pb_len = es.proto_bits.len;
                while o >= 0 {
                    if es.objs[o].seed_idx >= 0 {
                        if es.objs[o].seed_idx != SEED_KEPT { break; }
                        if is_prelude(es, req[13]) { o = kept_copy(es, o) as i32; }
                    }
                    let cls = es.objs[o].cls;
                    if cls != OC_PLAIN && !(cls == OC_ARRAY && non_index) &&
                       !(cls == OC_NATIVE && non_index && key != A_NAME && key != A_PROTOTYPE) &&
                       !(cls == OC_FUNC && non_index && key != A_NAME && key != A_PROTOTYPE) &&
                       !(cls == OC_ARGUMENTS && (key == A_LENGTH || non_index)) &&
                       !(cls == OC_BOUND && non_index) &&
                       !(cls == OC_REGEXP && non_index) &&
                       !(cls == OC_MAP && non_index) &&
                       !(cls == OC_SET && non_index) &&
                       !(cls == OC_STRING && non_index) { break; }
                    if o != base.r { mark_proto(es, o); }
                    let p = own_prop(es, o, key);
                    if p >= 0 {
                        if (es.props[p].flags & PF_ACCESSOR) != 0 { break; }
                        fast_pv = es.props[p].v;
                        handled = true;
                        break;
                    }
                    o = es.objs[o].proto;
                    depth += 1;
                    if depth > 64 { break; }
                }
                if !handled && o < 0 { handled = true; fast_pv = PV_UNDEF; }
                if es.proto_bits.len != pb_len {
                    es_jit_set_arenas_d(es.tmpl_tier[..], es.proto_bits[..], es.pmap_slots[..], es.base_pmap[..], es.nodes[..], es.attrs[..]);
                }
                if handled {
                    req[0] = fast_pv as! i64;
                    req[1] = 1;
                    status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                    continue;
                }
            }
        }
        // Read-only global lookup: keep all JIT headroom intact when resolved without accessor!
        if status == JIT_REQ_GET_GLOBAL_IC {
            let w = req[2];
            if world_off(w) == 0 && !(es.kept_any && is_prelude(es, req[13])) {
                let name = req[1];
                let global = realm_global(es, w);
                let lk = lex_key(w, name);
                let gl_slot = dict_or(es.global_lex, lk, -1);
                if gl_slot >= 0 {
                    let u = es.env_vals[gl_slot];
                    if u != PV_TDZ {
                        req[0] = u as! i64;
                        req[1] = 1;
                        req[2] = 1;
                        req[3] = gl_slot;
                        status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                        continue;
                    }
                } else if es.objs[global].seed_idx < 0 {
                    var cur = global;
                    var prev: i64 = -1;
                    var depth: i64 = 0;
                    var fp: i64 = -1;
                    var chain: i64[18] = [-1; 18];
                    var clen: i64 = 0;
                    var wp_t: i64 = -1;
                    var wp_h: i64 = -1;
                    while cur >= 0 && depth < 16 {
                        if es.objs[cur].seed_idx >= 0 { fp = -2; break; }
                        if cur != global && es.objs[cur].cls != OC_PLAIN {
                            if depth == 2 && name >= 0 && es.objs[cur].cls == OC_PROXY &&
                               es.objs[global].immutable_proto && prev >= 0 && es.objs[prev].immutable_proto {
                                let wt = es.objs[cur].a;
                                let wh = es.objs[cur].b;
                                if wt >= 0 && wh >= 0 && es.objs[wt].cls == OC_PLAIN && es.objs[wt].seed_idx < 0 &&
                                   own_prop(es, wt, name) < 0 && es.objs[wt].proto >= 0 &&
                                   es.objs[es.objs[wt].proto].immutable_proto &&
                                   es.objs[wh].cls == OC_PLAIN && es.objs[wh].seed_idx < 0 && es.objs[wh].proto < 0 {
                                    let hg = own_prop(es, wh, A_GET);
                                    if hg >= 0 && (es.props[hg].flags & PF_ACCESSOR) == 0 &&
                                       es.props[hg].v >= PV_TAG && pv_k(es.props[hg].v) == VK_OBJ {
                                        let gf = pv_r(es.props[hg].v);
                                        if es.objs[gf].cls == OC_FUNC && es.objs[gf].a < es.quiet_tmpls {
                                            wp_t = wt;
                                            wp_h = wh;
                                            prev = wt;
                                            cur = es.objs[wt].proto;
                                            depth += 1;
                                            continue;
                                        }
                                    }
                                }
                            }
                            fp = -2;
                            break;
                        }
                        chain[clen] = cur;
                        clen += 1;
                        let p = own_prop(es, cur, name);
                        if p >= 0 { fp = p; break; }
                        prev = cur;
                        cur = es.objs[cur].proto;
                        depth += 1;
                    }
                    if fp >= 0 {
                        let pr = es.props[fp];
                        if (pr.flags & PF_ACCESSOR) == 0 {
                            let pb_len = es.proto_bits.len;
                            for ci in clen { mark_proto(es, chain[ci]); }
                            if wp_t >= 0 { mark_proto(es, wp_t); mark_proto(es, wp_h); }
                            if es.proto_bits.len != pb_len {
                                es_jit_set_arenas_d(es.tmpl_tier[..], es.proto_bits[..], es.pmap_slots[..], es.base_pmap[..], es.nodes[..], es.attrs[..]);
                            }
                            req[0] = pr.v as! i64;
                            req[1] = 1;
                            req[2] = 2;
                            req[3] = fp;
                            status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                            continue;
                        }
                    }
                }
            }
        }
        // Read-only prototype chain walk: never allocates into JS arenas,
        // so keep all pre-reserved JIT arena headroom intact!
        if status == JIT_REQ_PROTO_PROP {
            let start_proto = req[1];
            let key = req[2];
            var o = start_proto;
            var depth: i64 = 0;
            var holder: i64 = -1;
            var prop: i64 = -2;
            let non_index = key_is_sym(key) || (key != A_LENGTH && str_index(es, key) < 0);
            let pb_len = es.proto_bits.len;
            while o >= 0 {
                if es.objs[o].seed_idx >= 0 {
                    if es.objs[o].seed_idx != SEED_KEPT { prop = -2; break; }
                    if is_prelude(es, req[13]) { o = kept_copy(es, o); }
                }
                let cls = es.objs[o].cls;
                if cls != OC_PLAIN && !(cls == OC_ARRAY && non_index) &&
                   !(cls == OC_NATIVE && non_index && key != A_NAME && key != A_PROTOTYPE) &&
                   !(cls == OC_STRING && non_index) && cls != OC_NUMBER { prop = -2; break; }
                mark_proto(es, o);
                let p = own_prop(es, o, key);
                if p >= 0 { holder = o; prop = p; break; }
                o = es.objs[o].proto;
                depth += 1;
                if depth > 64 { prop = -2; break; }
            }
            if o < 0 { prop = -1; }
            if es.proto_bits.len != pb_len {
                es_jit_set_arenas_d(es.tmpl_tier[..], es.proto_bits[..], es.pmap_slots[..], es.base_pmap[..], es.nodes[..], es.attrs[..]);
            }
            req[0] = 0;
            req[1] = 1;
            req[2] = prop;
            req[3] = holder;
            status = es_jit_run(1, req[..], args_pv[..], lens[..]);
            continue;
        }
        if refill_scale > 1 { refill_scale = refill_scale / 2; }
        // Fast non-trimming paths for read-only clockTicks (1604) and unmodified RegExp.prototype.test (952):
        // never allocate into JS arenas, so keep all JIT headroom intact!
        if status == JIT_REQ_NATIVE_CALL {
            let fobj = req[1];
            let nid = es.objs[fobj].a;
            if nid == 1604 && !child_builtin(es.objs[fobj]) {
                let rv, rok = native_call(es, 1604, fobj, v_undef(), es.sp, 0, false, v_undef());
                if rok {
                    req[0] = val_pack(rv) as! i64;
                    req[1] = 1;
                    status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                    continue;
                }
            }
            if nid == 1452 && req[3] >= 2 && req[15] == 0 && !child_builtin(es.objs[fobj]) &&
               es.style_ver == es.dom_ver && !es.sd_full && es.sd_nodes.len == 0 && es.dom_ver == lens[12] && lens[21] < 0 {
                if args_pv[1] < PV_TAG {
                    let base = es.sp;
                    push(es, v_obj(fobj));
                    push(es, val_unpack(req[2] as! u64));
                    push(es, val_unpack(args_pv[0]));
                    push(es, val_unpack(args_pv[1]));
                    let rv, rok = native_call(es, 1452, fobj, val_unpack(req[2] as! u64), base + 2, 2, false, v_undef());
                    es.sp = base;
                    if rok {
                        req[0] = val_pack(rv) as! i64;
                        req[1] = 1;
                        status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                        continue;
                    }
                } else if req[3] <= 3 && pv_k(args_pv[1]) == VK_STR && !es.has_intrinsic_sizes &&
                          es.layout_ver >= es.render_tree && es.layout_ver >= es.render_all &&
                          (req[3] == 2 || args_pv[2] == PV_UNDEF ||
                           (args_pv[2] >= PV_TAG && pv_k(args_pv[2]) == VK_STR && es.strs[pv_r(args_pv[2])].len == 0)) {
                    let old_strs_cap = es.strs.len;
                    let old_ab_len = es.atom_buckets.len;
                    let str_trimmed = lens[6] < es.units.len;
                    es.jit_live_strs = if lens[5] < es.strs.len { lens[5] } else { -1 };
                    if lens[6] < es.units.len { es.units.resize(lens[6]); }
                    lens[13] = lens[13] & (~64);
                    let base = es.sp;
                    let n2 = req[3];
                    push(es, v_obj(fobj));
                    push(es, val_unpack(req[2] as! u64));
                    for i in n2 { push(es, val_unpack(args_pv[i])); }
                    let rv, rok = native_call(es, 1452, fobj, val_unpack(req[2] as! u64), base + 2, n2, false, v_undef());
                    es.sp = base;
                    lens[5] = strs_len(es);
                    if str_trimmed || es.strs.len != old_strs_cap || es.units.len != lens[6] {
                        lens[6] = es.units.len;
                        if str_trimmed && (es.gc_floor == 0 || lens[0] >= 4096) {
                            es.units.resize(lens[6] + 4096, 0);
                            lens[13] = lens[13] | 64;
                        }
                        es_jit_sync_str(es.strs[..], es.units[..]);
                    }
                    if es.atom_buckets.len != old_ab_len {
                        es_jit_set_arenas_atoms(es.base_atoms[..], es.atom_buckets[..]);
                    }
                    if rok {
                        req[0] = val_pack(rv) as! i64;
                        req[1] = 1;
                        status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                        continue;
                    }
                }
            }
            if nid == 1525 && req[3] >= 4 && req[3] <= 5 && req[15] == 0 && es.realms.len == 1 && !child_builtin(es.objs[fobj]) &&
               es.style_ver == es.dom_ver && !es.sd_full && es.sd_nodes.len == 0 && es.dom_ver == lens[12] &&
               !es.has_intrinsic_sizes && lens[21] < 0 &&
               (args_pv[3] == PV_UNDEF || (args_pv[3] >= PV_TAG && pv_k(args_pv[3]) == VK_STR && es.strs[pv_r(args_pv[3])].len == 0)) {
                let old_cap0 = es.objs.len;
                let old_cap2 = es.els.len;
                let old_strs_cap = es.strs.len;
                let old_ab_len = es.atom_buckets.len;
                let str_trimmed = lens[6] < es.units.len;
                es.jit_live_objs = if lens[0] < es.objs.len { lens[0] } else { -1 };
                es.jit_live_els = if lens[2] < es.els.len { lens[2] } else { -1 };
                es.jit_live_strs = if lens[5] < es.strs.len { lens[5] } else { -1 };
                if lens[6] < es.units.len { es.units.resize(lens[6]); }
                lens[13] = lens[13] & (~64);
                es.gc_free = lens[8];
                let base = es.sp;
                let n2 = req[3];
                push(es, v_obj(fobj));
                push(es, val_unpack(req[2] as! u64));
                for i in n2 { push(es, val_unpack(args_pv[i])); }
                let rv, rok = native_call(es, 1525, fobj, val_unpack(req[2] as! u64), base + 2, n2, false, v_undef());
                es.sp = base;
                lens[0] = objs_len(es);
                lens[2] = els_len(es);
                lens[5] = strs_len(es);
                lens[8] = es.gc_free;
                if es.objs.len != old_cap0 || es.els.len != old_cap2 {
                    es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
                }
                if str_trimmed || es.strs.len != old_strs_cap || es.units.len != lens[6] {
                    lens[6] = es.units.len;
                    if str_trimmed && (es.gc_floor == 0 || lens[0] >= 4096) {
                        es.units.resize(lens[6] + 4096, 0);
                        lens[13] = lens[13] | 64;
                    }
                    es_jit_sync_str(es.strs[..], es.units[..]);
                }
                if es.atom_buckets.len != old_ab_len {
                    es_jit_set_arenas_atoms(es.base_atoms[..], es.atom_buckets[..]);
                }
                if rok {
                    req[0] = val_pack(rv) as! i64;
                    req[1] = 1;
                    status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                    continue;
                }
            }
            if nid == 952 && req[3] >= 1 && req[15] == 0 && !child_builtin(es.objs[fobj]) {
                let tv = req[2] as! u64;
                let a0 = args_pv[0];
                if tv >= PV_TAG && pv_k(tv) == VK_OBJ && a0 >= PV_TAG && pv_k(a0) == VK_STR {
                    let re = pv_r(tv);
                    if es.objs[re].cls == OC_REGEXP && es.objs[re].c >= 0 &&
                       es.objs[re].proto == es.regexp_proto && es.regexp_proto_ver == lens[7] {
                        let fp = es.objs[re].first as i64;
                        if fp >= 0 && es.props[fp].key == A_LAST_INDEX &&
                           (es.props[fp].flags & (PF_ACCESSOR | PF_WRITE)) == PF_WRITE &&
                           es.props[fp].v < PV_TAG {
                            es.proto_ver = lens[7];
                            if regexp_intrinsics_intact(es, re) {
                                let rv, rok = regexp_builtin_test(es, re, pv_r(a0));
                                if rok {
                                    req[0] = val_pack(rv) as! i64;
                                    req[1] = 1;
                                    status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                                    continue;
                                }
                            }
                        }
                    }
                }
            }
            if nid == 951 && req[3] >= 1 && req[15] == 0 && !child_builtin(es.objs[fobj]) {
                let tv = req[2] as! u64;
                let a0 = args_pv[0];
                if tv >= PV_TAG && pv_k(tv) == VK_OBJ && a0 >= PV_TAG && pv_k(a0) == VK_STR {
                    let re = pv_r(tv);
                    if es.objs[re].cls == OC_REGEXP && es.objs[re].c >= 0 &&
                       (es.objs[re].b & RE_INDICES) == 0 &&
                       es.re_progs[es.objs[re].c * RP_STRIDE + 5] == 0 &&
                       es.objs[re].proto == es.regexp_proto && es.regexp_proto_ver == lens[7] {
                        let fp = es.objs[re].first as i64;
                        if fp >= 0 && es.props[fp].key == A_LAST_INDEX &&
                           (es.props[fp].flags & (PF_ACCESSOR | PF_WRITE)) == PF_WRITE &&
                           es.props[fp].v < PV_TAG {
                            es.proto_ver = lens[7];
                            if regexp_intrinsics_intact(es, re) {
                                let old_cap0 = es.objs.len;
                                let old_cap1 = es.props.len;
                                let old_cap2 = es.els.len;
                                let old_cap5 = es.strs.len;
                                let str_trimmed = lens[6] < es.units.len;
                                es.jit_live_objs = if lens[0] < es.objs.len { lens[0] } else { -1 };
                                es.jit_live_props = if lens[1] < es.props.len { lens[1] } else { -1 };
                                es.jit_live_els = if lens[2] < es.els.len { lens[2] } else { -1 };
                                es.jit_live_strs = if lens[5] < es.strs.len { lens[5] } else { -1 };
                                if lens[6] < es.units.len { es.units.resize(lens[6]); }
                                lens[13] = lens[13] & (~64);
                                es.gc_free = lens[8];
                                let rv, rok = regexp_builtin_exec(es, re, pv_r(a0));
                                lens[0] = objs_len(es);
                                lens[1] = props_len(es);
                                lens[2] = els_len(es);
                                lens[5] = strs_len(es);
                                lens[8] = es.gc_free;
                                if es.objs.len != old_cap0 || es.props.len != old_cap1 || es.els.len != old_cap2 {
                                    es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
                                }
                                if str_trimmed || es.strs.len != old_cap5 || es.units.len != lens[6] {
                                    lens[6] = es.units.len;
                                    if str_trimmed && (es.gc_floor == 0 || lens[0] >= 4096) {
                                        es.units.resize(lens[6] + 4096, 0);
                                        lens[13] = lens[13] | 64;
                                    }
                                    es_jit_sync_str(es.strs[..], es.units[..]);
                                }
                                if rok {
                                    req[0] = val_pack(rv) as! i64;
                                    req[1] = 1;
                                    finish_at = jit_watch(es, lens[..], limit, finish_at, false);
                                    status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                                    continue;
                                }
                            }
                        }
                    }
                }
            }
        }
        // Fast path for DOM host_leaf, string ADD, and TO_STR yields:
        // Only trim & sync the arenas each helper actually touches so JIT
        // headroom in objs/props/els/envs stays intact across mixed loops!
        if status == JIT_REQ_HOST_LEAF {
            // op == 1 (appendChild) and op == 2 (append) only mutate existing DOM nodes
            // and never allocate objs/nodes/attrs/strs/units — keep all JIT headroom intact!
            if req[1] == 1 || req[1] == 2 || ((req[1] == 6 || req[1] == 7 || req[1] == 8) && lens[15] == es.attrs.len && lens[5] == es.strs.len && lens[6] == es.units.len) {
                es.proto_ver = lens[7];
                es.dom_ver = lens[12];
                es.element_ver = lens[18];
                es.free_attr = lens[17];
                let old_attrs = es.attrs.len;
                let old_strs = es.strs.len;
                let old_units = es.units.len;
                let old_objs = es.objs.len;
                let cv = lens[21];
                if cv >= 0 {
                    if cv > es.render_all { es.render_all = cv; }
                    if cv > es.render_tree { es.render_tree = cv; }
                    if es.realms.len > 0 && cv > es.realms[0].render_ver { es.realms[0].render_ver = cv; }
                    lens[21] = -1;
                }
                let base = es.sp;
                let n = req[3];
                if base + 2 + n <= es.stack.len {
                    es.stack[base] = v_obj(req[4]);
                    es.stack[base + 1] = val_unpack(req[2] as! u64);
                    for i in n { es.stack[base + 2 + i] = val_unpack(args_pv[i]); }
                    es.sp = base + 2 + n;
                } else {
                    push(es, v_obj(req[4]));
                    push(es, val_unpack(req[2] as! u64));
                    for i in n { push(es, val_unpack(args_pv[i])); }
                }
                if host_leaf(es, req[1], base + 2, n) {
                    let rv = es.stack[base];
                    es.sp = base;
                    if es.proto_ver == synced_pver && es.realms.len == synced_realms &&
                       es.dom_map_size_ver == synced_map_ver &&
                       es.objs.len == old_objs && es.strs.len == old_strs && es.units.len == old_units {
                        lens[12] = es.dom_ver;
                        lens[18] = es.element_ver;
                        lens[17] = es.free_attr;
                        if es.attrs.len != old_attrs {
                            lens[15] = es.attrs.len;
                            es_jit_sync_dom(es.objs[..], es.strs[..], es.units[..], es.nodes[..], es.attrs[..]);
                        }
                        var df: i64 = lens[22] & (~(2 | 16 | 64));
                        if es.sd_full { df = df | 2; }
                        if es.ua_sheet >= 0 && (!es.cq_used || es.layout_ver == es.dom_ver) && (!es.css_discrete || es.layout_ver == es.dom_ver) && !es.sd_full &&
                           es.sd_nodes.len == 0 && es.styles.len > 0 && es.css_init.len >= 238 { df = df | 16; }
                        if es.has_zoom { df = df | 64; }
                        lens[22] = df;
                        var mv = es.style_ver;
                        if es.layout_ver > mv { mv = es.layout_ver; }
                        if es.raster_ver > mv { mv = es.raster_ver; }
                        if es.flow_ver > mv { mv = es.flow_ver; }
                        if es.hi_measured > mv { mv = es.hi_measured; }
                        lens[23] = mv;
                        lens[26] = es.render_all;
                        lens[27] = es.render_tree;
                        lens[28] = if es.realms.len > 0 { es.realms[0].render_ver } else { 0 };
                        lens[29] = es.scroll_seq;
                        lens[30] = es.style_ver;
                        lens[31] = es.kept_fast_mask;
                    } else {
                        // Trimming writes these back, so keep what appending changed.
                        lens[7] = es.proto_ver;
                        lens[12] = es.dom_ver;
                        lens[17] = es.free_attr;
                        lens[18] = es.element_ver;
                        jit_trim_arenas(es, lens[..]);
                        jit_sync_arenas(es, req[15], lens[..]);
                        synced_pver = es.proto_ver; synced_realms = es.realms.len;
                        synced_names = es.names_used.count;
                        synced_doc_wrap = if es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len { es.nodes[es.doc].wrap as i64 } else { -1 };
                        synced_doc_prop = es.dom_doc_prop as i64;
                        synced_doc_ver = es.dom_doc_ver;
                        synced_map_ver = es.dom_map_size_ver;
                        synced_protos = es.protos.count;
                    }
                    req[0] = val_pack(rv) as! i64;
                    req[1] = 1;
                    req[2] = 1;
                    status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                    continue;
                }
                es.sp = base;
            }
            let old_objs_cap = es.objs.len;
            let old_strs_cap = es.strs.len;
            let dom_trimmed = lens[6] < es.units.len ||
                              lens[14] < es.nodes.len || lens[15] < es.attrs.len;
            es.jit_live_objs = if lens[0] < es.objs.len { lens[0] } else { -1 };
            es.jit_live_strs = if lens[5] < es.strs.len { lens[5] } else { -1 };
            if lens[6] < es.units.len { es.units.resize(lens[6]); }
            lens[13] = lens[13] & (~(64 | 256 | 512));
            es.proto_ver = lens[7];
            es.gc_free = lens[8];
            jit_flush_dom(es, lens[..]);
            let base = es.sp;
            let n = req[3];
            if base + 2 + n <= es.stack.len {
                es.stack[base] = v_obj(req[4]);
                es.stack[base + 1] = val_unpack(req[2] as! u64);
                for i in n { es.stack[base + 2 + i] = val_unpack(args_pv[i]); }
                es.sp = base + 2 + n;
            } else {
                push(es, v_obj(req[4]));
                push(es, val_unpack(req[2] as! u64));
                for i in n { push(es, val_unpack(args_pv[i])); }
            }
            if host_leaf(es, req[1], base + 2, n) {
                let rv = es.stack[base];
                es.sp = base;
                if es.proto_ver == synced_pver && es.realms.len == synced_realms &&
                   es.names_used.count == synced_names && synced_doc_wrap >= 0 &&
                   (es.dom_doc_prop as i64) == synced_doc_prop &&
                   es.dom_doc_ver == synced_doc_ver &&
                   es.dom_map_size_ver == synced_map_ver &&
                   es.protos.count == synced_protos {
                    lens[0] = objs_len(es);
                    lens[5] = strs_len(es);
                    lens[8] = es.gc_free;
                    let nodes_chg = es.nodes.len != lens[14];
                    let attrs_chg = es.attrs.len != lens[15];
                    jit_load_dom_lens(es, world_realm(req[15]), lens[..]);
                    if dom_trimmed || es.objs.len != old_objs_cap || es.strs.len != old_strs_cap ||
                       es.units.len != lens[6] || nodes_chg || attrs_chg {
                        lens[6] = es.units.len;
                        es_jit_sync_dom(es.objs[..], es.strs[..], es.units[..], es.nodes[..], es.attrs[..]);
                    }
                } else {
                    es.jit_live_props = if lens[1] < es.props.len { lens[1] } else { -1 };
                    es.jit_live_els = if lens[2] < es.els.len { lens[2] } else { -1 };
                    es.jit_live_envs = if lens[3] < es.envs.len { lens[3] } else { -1 };
                    es.jit_live_env_vals = if lens[4] < es.env_vals.len { lens[4] } else { -1 };
                    es.jit_live_mapents = if lens[10] < es.mapents.len { lens[10] } else { -1 };
                    es.jit_live_accessors = if lens[24] < es.accessors.len { lens[24] } else { -1 };
                    es.map_live = lens[11];
                    lens[13] = 0;
                    jit_sync_arenas(es, req[15], lens[..]);
                    synced_pver = es.proto_ver; synced_realms = es.realms.len;
                    synced_names = es.names_used.count;
                    synced_doc_wrap = if es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len { es.nodes[es.doc].wrap as i64 } else { -1 };
                    synced_doc_prop = es.dom_doc_prop as i64;
                    synced_doc_ver = es.dom_doc_ver;
                    synced_map_ver = es.dom_map_size_ver;
                    synced_protos = es.protos.count;
                }
                req[0] = val_pack(rv) as! i64;
                req[1] = 1;
                req[2] = 1; // host_leaf succeeded (safe for C to learn HTML tag proto)
                status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                continue;
            }
            es.sp = base;
            lens[0] = objs_len(es);
            lens[5] = strs_len(es);
            lens[6] = es.units.len;
            lens[8] = es.gc_free;
            lens[14] = es.nodes.len;
            lens[15] = es.attrs.len;
        } else if status == JIT_REQ_ADD {
            let a = val_unpack(req[1] as! u64);
            let b = val_unpack(req[2] as! u64);
            if (a.k == VK_STR && (b.k == VK_NUM || b.k == VK_STR)) || (a.k == VK_NUM && b.k == VK_STR) {
                let old_strs_cap = es.strs.len;
                let str_trimmed = lens[6] < es.units.len;
                es.jit_live_strs = if lens[5] < es.strs.len { lens[5] } else { -1 };
                if lens[6] < es.units.len { es.units.resize(lens[6]); }
                lens[13] = lens[13] & (~64);
                var sid: i64 = 0;
                if a.k == VK_STR {
                    sid = if b.k == VK_NUM { str_concat_num(es, a.r, b.n) } else { str_concat(es, a.r, b.r) };
                } else {
                    let sa = number_text(es, a.n, es.gc_floor != 0);
                    sid = str_concat(es, sa, b.r);
                }
                lens[5] = strs_len(es);
                if str_trimmed || es.strs.len != old_strs_cap || es.units.len != lens[6] {
                    lens[6] = es.units.len;
                    if str_trimmed && (es.gc_floor == 0 || lens[0] >= 4096) {
                        es.units.resize(lens[6] + 4096, 0);
                        lens[13] = lens[13] | 64;
                    }
                    es_jit_sync_str(es.strs[..], es.units[..]);
                }
                req[0] = pv_tag(VK_STR, sid as i32) as! i64;
                req[1] = 1;
                finish_at = jit_watch(es, lens[..], limit, finish_at, false);
                status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                continue;
            }
        } else if status == JIT_REQ_CLOSURE {
            let old_cap0 = es.objs.len;
            es.jit_live_objs = if lens[0] < es.objs.len { lens[0] } else { -1 };
            es.gc_free = lens[8];
            let c = closure_in_world(es, req[1], req[2], req[3]);
            lens[0] = objs_len(es);
            lens[8] = es.gc_free;
            if es.objs.len != old_cap0 {
                es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
            }
            req[0] = pv_tag(VK_OBJ, c as i32) as! i64;
            req[1] = 1;
            finish_at = jit_watch(es, lens[..], limit, finish_at, false);
            status = es_jit_run(1, req[..], args_pv[..], lens[..]);
            continue;
        } else if status == JIT_REQ_NEW && req[15] == 0 &&
                  (req[2] == 0 || (req[2] == 1 && (args_pv[0] == PV_UNDEF || args_pv[0] == PV_NULL))) {
            let cv = req[1] as! u64;
            if cv >= PV_TAG && pv_k(cv) == VK_OBJ {
                let cf = pv_r(cv);
                if es.objs[cf].cls == OC_NATIVE && !child_builtin(es.objs[cf]) {
                    let nid = es.objs[cf].a;
                    if nid == 800 || nid == 820 || nid == 840 || nid == 850 {
                        let old_cap0 = es.objs.len;
                        let old_cap9 = es.maptabs.len;
                        es.jit_live_objs = if lens[0] < es.objs.len { lens[0] } else { -1 };
                        es.gc_free = lens[8];
                        let proto = if nid == 800 { P_MAP } else if nid == 820 { P_SET } else if nid == 840 { P_WEAKMAP } else { P_WEAKSET };
                        let cls = if nid == 800 { OC_MAP } else if nid == 820 { OC_SET } else if nid == 840 { OC_WEAKMAP } else { OC_WEAKSET };
                        let o = obj_new(es, proto, cls);
                        es.objs[o].a = map_new_tab(es);
                        lens[0] = objs_len(es);
                        lens[8] = es.gc_free;
                        lens[9] = es.maptabs.len;
                        if es.objs.len != old_cap0 {
                            es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
                        }
                        if es.maptabs.len != old_cap9 {
                            es_jit_set_arenas_c(es.strs[..], es.units[..], es.bytes[..], es.maptabs[..], es.mapents[..], es.map_buckets[..]);
                        }
                        req[0] = pv_tag(VK_OBJ, o as i32) as! i64;
                        req[1] = 1;
                        finish_at = jit_watch(es, lens[..], limit, finish_at, false);
                        status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                        continue;
                    }
                }
            }
        } else if status == JIT_REQ_TO_STR {
            let v = val_unpack(req[1] as! u64);
            if v.k == VK_NUM {
                let old_strs_cap = es.strs.len;
                let str_trimmed = lens[6] < es.units.len;
                es.jit_live_strs = if lens[5] < es.strs.len { lens[5] } else { -1 };
                if lens[6] < es.units.len { es.units.resize(lens[6]); }
                lens[13] = lens[13] & (~64);
                let sid = number_text(es, v.n, es.gc_floor != 0);
                lens[5] = strs_len(es);
                if str_trimmed || es.strs.len != old_strs_cap || es.units.len != lens[6] {
                    lens[6] = es.units.len;
                    if str_trimmed && (es.gc_floor == 0 || lens[0] >= 4096) {
                        es.units.resize(lens[6] + 4096, 0);
                        lens[13] = lens[13] | 64;
                    }
                    es_jit_sync_str(es.strs[..], es.units[..]);
                }
                req[0] = pv_tag(VK_STR, sid as i32) as! i64;
                req[1] = 1;
                finish_at = jit_watch(es, lens[..], limit, finish_at, false);
                status = es_jit_run(1, req[..], args_pv[..], lens[..]);
                continue;
            }
        } else if status == JIT_REQ_MAKE_ARGS {
            // Selective sync: MAKE_ARGS only allocates objs, props, els, accessors;
            // keep all persistent headroom intact without shrinking!
            let old_cap0 = es.objs.len;
            let old_cap1 = es.props.len;
            let old_cap2 = es.els.len;
            let old_acc = es.accessors.len;
            es.jit_live_objs = if lens[0] < es.objs.len { lens[0] } else { -1 };
            es.jit_live_props = if lens[1] < es.props.len { lens[1] } else { -1 };
            es.jit_live_els = if lens[2] < es.els.len { lens[2] } else { -1 };
            es.jit_live_accessors = if lens[24] < es.accessors.len { lens[24] } else { -1 };
            es.gc_free = lens[8];
            let fobj = req[1];
            let n = req[2];
            let t = es.objs[fobj].a;
            let flags: i64 = es.tmpls[t].flags;
            let rr = world_realm(fn_world(es.objs[fobj].pv));
            let a = obj_new(es, intrinsic_in(es, rr, P_OBJECT), OC_ARGUMENTS);
            el_reserve(es, a, n);
            let s: i64 = es.objs[a].el_start;
            for i in n { es.els[s + i] = args_pv[i]; }
            es.objs[a].el_len = n as u32;
            add_prop(es, a, A_LENGTH, v_int(n), PF_HIDDEN);
            add_prop(es, a, key_sym(SYM_ITERATOR), v_obj(intrinsic_in(es, rr, P_ARRAY_VALUES)), PF_HIDDEN);
            if (flags & (TF_STRICT | TF_SIMPLE_PARAMS)) == TF_SIMPLE_PARAMS {
                add_prop(es, a, A_CALLEE, v_obj(fobj), PF_HIDDEN);
            } else {
                let poison = intrinsic_in(es, rr, P_THROW_TYPE_ERROR);
                put_accessor(es, a, A_CALLEE, poison, poison, 0);
            }
            lens[0] = objs_len(es);
            lens[1] = props_len(es);
            lens[2] = els_len(es);
            lens[8] = es.gc_free;
            lens[24] = accessors_len(es);
            if es.objs.len != old_cap0 || es.props.len != old_cap1 || es.els.len != old_cap2 || es.accessors.len != old_acc {
                es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
            }
            req[0] = pv_tag(VK_OBJ, a as i32) as! i64;
            req[1] = 1;
            finish_at = jit_watch(es, lens[..], limit, finish_at, false);
            status = es_jit_run(1, req[..], args_pv[..], lens[..]);
            continue;
        } else if status == JIT_REQ_PMAP_ADD && es.objs[req[1]].seed_idx < 0 {
            let old_cap1 = es.props.len;
            let old_pm = es.pmap_slots.len;
            es.jit_live_props = if lens[1] < es.props.len { lens[1] } else { -1 };
            es.jit_live_accessors = if lens[24] < es.accessors.len { lens[24] } else { -1 };
            es.proto_ver = lens[7];
            es.pmap_count = lens[32];
            let p = add_prop(es, req[1], req[2], val_unpack(req[3] as! u64), req[4]);
            lens[1] = props_len(es);
            lens[7] = es.proto_ver;
            lens[32] = es.pmap_count;
            if es.props.len != old_cap1 {
                es_jit_set_arenas_a(es.objs[..], es.props[..], es.els[..], es.envs[..], es.env_vals[..], es.accessors[..]);
            }
            if es.pmap_slots.len != old_pm {
                es_jit_set_arenas_d(es.tmpl_tier[..], es.proto_bits[..], es.pmap_slots[..], es.base_pmap[..], es.nodes[..], es.attrs[..]);
            }
            req[0] = p;
            req[1] = 1;
            finish_at = jit_watch(es, lens[..], limit, finish_at, false);
            status = es_jit_run(1, req[..], args_pv[..], lens[..]);
            continue;
        }
        // Compute which arenas actually allocated in C since last sync so jit_sync_light only re-reserves active ones!
        var grew_mask: i64 = 0;
        if lens[0] > prev0 { grew_mask = grew_mask | 1; }
        if lens[1] > prev1 { grew_mask = grew_mask | 2; }
        if lens[2] > prev2 { grew_mask = grew_mask | 4; }
        if lens[3] > prev3 { grew_mask = grew_mask | 8; }
        if lens[4] > prev4 { grew_mask = grew_mask | 16; }
        if lens[5] > prev5 { grew_mask = grew_mask | 32; }
        if lens[6] > prev6 { grew_mask = grew_mask | 64; }
        if lens[10] > prev10 { grew_mask = grew_mask | 128; }
        // Trim reserved headroom before any general Goose runtime operation.
        jit_trim_arenas(es, lens[..]);
        let y_fobj = req[12];
        let y_tmpl = req[13];
        let y_pc = req[14];
        let y_world = req[15];
        jit_push_frame(es, y_fobj, y_tmpl, y_pc, y_world);

        var res_pv: u64 = PV_UNDEF;
        var ok = true;

        match status {
            JIT_REQ_GET_PROP => {
                let base = val_unpack(req[1] as! u64);
                let key = req[2];
                let v, ok2 = get(es, base, key);
                ok = ok2;
                if ok { res_pv = val_pack(v); }
            },
            JIT_REQ_SET_PROP => {
                let base = val_unpack(req[1] as! u64);
                let key = req[2];
                let v = val_unpack(req[3] as! u64);
                es.set_failed = false;
                ok = set(es, base, key, v);
                if ok && es.set_failed {
                    es.set_failed = false;
                    if req[4] != 0 { ok = throw_type(es, "Cannot assign to read only property"); }
                }
                res_pv = req[3] as! u64;
            },
            JIT_REQ_GET_ELEM => {
                let base = val_unpack(req[1] as! u64);
                let k = val_unpack(req[2] as! u64);
                if k.k == VK_NUM {
                    let v, ok2 = get_index(es, base, k.n);
                    ok = ok2;
                    if ok { res_pv = val_pack(v); }
                } else {
                    let key, ok2 = to_key(es, k);
                    if !ok2 { ok = false; }
                    else {
                        let v, ok3 = get(es, base, key);
                        ok = ok3;
                        if ok { res_pv = val_pack(v); }
                    }
                }
            },
            JIT_REQ_SET_ELEM => {
                let base = val_unpack(req[1] as! u64);
                let k = val_unpack(req[2] as! u64);
                let v = val_unpack(req[3] as! u64);
                es.set_failed = false;
                if k.k == VK_NUM { ok = set_index(es, base, k.n, v); }
                else {
                    let key, ok2 = to_key(es, k);
                    if !ok2 { ok = false; }
                    else { ok = set(es, base, key, v); }
                }
                if ok && es.set_failed {
                    es.set_failed = false;
                    if req[4] != 0 { ok = throw_type(es, "Cannot assign to read only property"); }
                }
                res_pv = req[3] as! u64;
            },
            JIT_REQ_GET_GLOBAL, JIT_REQ_GET_GLOBAL_IC => {
                let name = req[1];
                let w = req[2];
                let global = realm_global(es, w);
                let lk = lex_key(w, name);
                let gl_slot = if prelude_runs(es) { -1 } else { dict_or(es.global_lex, lk, -1) };
                let kept = kept_global(es, global, name);
                var ic_kind: i64 = 0;
                var ic_idx: i64 = -1;
                if kept >= 0 {
                    let v, ok2 = get_from(es, kept, name, v_obj(realm_this(es, w)));
                    ok = ok2;
                    if ok { res_pv = val_pack(v); }
                } else if world_off(w) != 0 {
                    let wp = world_prop(es, w, name);
                    if wp >= 0 {
                        let v, ok2 = get_from(es, world_iso(es, w), name, v_obj(world_iso(es, w)));
                        ok = ok2;
                        if ok { res_pv = val_pack(v); }
                    } else if gl_slot >= 0 {
                        let u = es.env_vals[gl_slot];
                        if u == PV_TDZ { ok = throw_tdz(es, name); }
                        else { res_pv = u; }
                    } else {
                        let found, ok2 = has_property(es, global, name);
                        if !ok2 { ok = false; }
                        else if !found { ok = throw_not_defined(es, name); }
                        else {
                            let v, ok3 = get_from(es, global, name, v_obj(realm_this(es, w)));
                            ok = ok3;
                            if ok { res_pv = val_pack(v); }
                        }
                    }
                } else if gl_slot >= 0 {
                    let u = es.env_vals[gl_slot];
                    if u == PV_TDZ { ok = throw_tdz(es, name); }
                    else {
                        res_pv = u;
                        ic_kind = 1;
                        ic_idx = gl_slot;
                    }
                } else {
                    let p = own_prop(es, global, name);
                    if p >= 0 {
                        let pr = es.props[p];
                        if (pr.flags & PF_ACCESSOR) == 0 {
                            res_pv = pr.v;
                            mark_proto(es, global);
                            ic_kind = 2;
                            ic_idx = p;
                        } else {
                            let v, ok2 = get_from(es, global, name, v_obj(realm_this(es, w)));
                            ok = ok2;
                            if ok {
                                res_pv = val_pack(v);
                                if es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len && es.nodes[es.doc].wrap >= 0 &&
                                   v.k == VK_OBJ && v.r == es.nodes[es.doc].wrap && str_eq_ascii(es, name, "document") {
                                    mark_proto(es, global);
                                    ic_kind = 3;
                                    ic_idx = p;
                                } else if es.realms.len == 1 && v.k == VK_OBJ && v.r == realm_this(es, w) &&
                                   (str_eq_ascii(es, name, "window") || str_eq_ascii(es, name, "self") || str_eq_ascii(es, name, "globalThis")) {
                                    mark_proto(es, global);
                                    ic_kind = 4;
                                    ic_idx = p;
                                } else {
                                    mark_proto(es, global);
                                    ic_kind = 5;
                                    ic_idx = p;
                                }
                            }
                        }
                    } else {
                        let found, ok2 = has_property(es, global, name);
                        if !ok2 { ok = false; }
                        else if !found { ok = throw_not_defined(es, name); }
                        else {
                            let v, ok3 = get_from(es, global, name, v_obj(realm_this(es, w)));
                            ok = ok3;
                            if ok {
                                res_pv = val_pack(v);
                                if es.objs[global].seed_idx < 0 && own_prop(es, global, name) < 0 {
                                    var cur = es.objs[global].proto;
                                    var prev = global;
                                    var depth: i64 = 1;
                                    var chain: i64[18] = [-1; 18];
                                    chain[0] = global;
                                    var clen: i64 = 1;
                                    var wp_t: i64 = -1;
                                    var wp_h: i64 = -1;
                                    while cur >= 0 && depth < 16 {
                                        if es.objs[cur].seed_idx >= 0 { break; }
                                        if es.objs[cur].cls != OC_PLAIN {
                                            if depth == 2 && name >= 0 && es.objs[cur].cls == OC_PROXY &&
                                               es.objs[global].immutable_proto && es.objs[prev].immutable_proto {
                                                let wt = es.objs[cur].a;
                                                let wh = es.objs[cur].b;
                                                if wt >= 0 && wh >= 0 && es.objs[wt].cls == OC_PLAIN && es.objs[wt].seed_idx < 0 &&
                                                   own_prop(es, wt, name) < 0 && es.objs[wt].proto >= 0 &&
                                                   es.objs[es.objs[wt].proto].immutable_proto &&
                                                   es.objs[wh].cls == OC_PLAIN && es.objs[wh].seed_idx < 0 && es.objs[wh].proto < 0 {
                                                    let hg = own_prop(es, wh, A_GET);
                                                    if hg >= 0 && (es.props[hg].flags & PF_ACCESSOR) == 0 &&
                                                       es.props[hg].v >= PV_TAG && pv_k(es.props[hg].v) == VK_OBJ {
                                                        let gf = pv_r(es.props[hg].v);
                                                        if es.objs[gf].cls == OC_FUNC && es.objs[gf].a < es.quiet_tmpls {
                                                            wp_t = wt;
                                                            wp_h = wh;
                                                            prev = wt;
                                                            cur = es.objs[wt].proto;
                                                            depth += 1;
                                                            continue;
                                                        }
                                                    }
                                                }
                                            }
                                            break;
                                        }
                                        chain[clen] = cur;
                                        clen += 1;
                                        let pp = own_prop(es, cur, name);
                                        if pp >= 0 {
                                            for ci in clen { mark_proto(es, chain[ci]); }
                                            if wp_t >= 0 { mark_proto(es, wp_t); mark_proto(es, wp_h); }
                                            if (es.props[pp].flags & PF_ACCESSOR) == 0 {
                                                ic_kind = 2;
                                                ic_idx = pp;
                                            } else if wp_t < 0 {
                                                ic_kind = 5;
                                                ic_idx = pp;
                                            }
                                            break;
                                        }
                                        prev = cur;
                                        cur = es.objs[cur].proto;
                                        depth += 1;
                                    }
                                }
                            }
                        }
                    }
                }
                req[2] = ic_kind;
                req[3] = ic_idx;
            },
            JIT_REQ_SET_GLOBAL => {
                let name = req[1];
                let v = val_unpack(req[2] as! u64);
                let mode = req[3];
                let w = req[4];
                let strict = req[5] != 0;
                let global = realm_global(es, w);
                let lk = lex_key(w, name);
                let gl_slot = dict_or(es.global_lex, lk, -1);
                let alone = world_iso(es, w);
                var ic_kind: i64 = 0;
                var ic_idx: i64 = -1;
                if world_off(w) != 0 && (mode == 2 || own_prop(es, alone, name) >= 0 || (gl_slot < 0 && own_prop(es, global, name) < 0)) {
                    let wp = own_prop(es, alone, name);
                    if wp >= 0 && (es.props[wp].flags & PF_ACCESSOR) != 0 {
                        ok = set_on(es, alone, name, v, v_obj(alone));
                    } else { put_prop(es, alone, name, v, PF_DEFAULT); }
                } else if gl_slot >= 0 {
                    if mode == 1 || lex_writable(es, lk, gl_slot, name) { es.env_vals[gl_slot] = val_pack(v); } else { ok = false; }
                    if ok && world_off(w) == 0 {
                        ic_kind = 1;
                        ic_idx = gl_slot;
                    }
                } else if mode == 2 {
                    put_prop(es, global, name, v, PF_ENUM | PF_WRITE);
                } else {
                    if strict && own(es, global, name) < 0 {
                        let found, ok2 = has_property(es, global, name);
                        if !ok2 { ok = false; }
                        else if !found { ok = throw_not_defined(es, name); }
                    }
                    if ok {
                        es.set_failed = false;
                        ok = set_on(es, global, name, v, v_obj(global));
                        if ok && es.set_failed {
                            es.set_failed = false;
                            if strict { ok = throw_type(es, "Cannot assign to read only property"); }
                        } else if ok && world_off(w) == 0 {
                            let p = own_prop(es, global, name);
                            if p >= 0 && (es.props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                mark_proto(es, global);
                                ic_kind = 2;
                                ic_idx = p;
                            }
                        }
                    }
                }
                res_pv = req[2] as! u64;
                req[2] = ic_kind;
                req[3] = ic_idx;
            },
            JIT_REQ_CALL => {
                let callee = val_unpack(req[1] as! u64);
                let thisv = val_unpack(req[2] as! u64);
                let n = req[3];
                let base = es.sp;
                push(es, callee);
                push(es, thisv);
                for i in n { push(es, val_unpack(args_pv[i])); }
                let rv, ok2 = call_at(es, base + 2, n);
                ok = ok2;
                if ok { res_pv = val_pack(rv); }
            },
            JIT_REQ_NEW => {
                let callee = val_unpack(req[1] as! u64);
                let n = req[2];
                let base = es.sp;
                push(es, callee);
                push(es, v_undef());
                for i in n { push(es, val_unpack(args_pv[i])); }
                let rv, ok2 = construct_at(es, base + 2, n, callee);
                ok = ok2;
                if ok { res_pv = val_pack(rv); }
            },
            JIT_REQ_HOST_LEAF => {
                let leaf_id = req[1];
                let thisv = val_unpack(req[2] as! u64);
                let n = req[3];
                let fobj = req[4];
                let base = es.sp;
                push(es, v_obj(fobj));
                push(es, thisv);
                for i in n { push(es, val_unpack(args_pv[i])); }
                if host_leaf(es, leaf_id, base + 2, n) {
                    res_pv = val_pack(pop(es));
                    es.sp = base;
                    req[2] = 1;
                } else {
                    let rv, ok2 = call_at(es, base + 2, n);
                    ok = ok2;
                    if ok { res_pv = val_pack(rv); }
                    req[2] = 0;
                }
            },
            JIT_REQ_NATIVE_CALL => {
                let fobj = req[1];
                let thisv = val_unpack(req[2] as! u64);
                let n = req[3];
                let base = es.sp;
                push(es, v_obj(fobj));
                push(es, thisv);
                for i in n { push(es, val_unpack(args_pv[i])); }
                let rv, ok2 = native_call(es, es.objs[fobj].a, fobj, thisv, base + 2, n, false, v_undef());
                es.sp = base;
                ok = ok2;
                if ok { res_pv = val_pack(rv); }
            },
            JIT_REQ_ADD => {
                let a = val_unpack(req[1] as! u64);
                let b = val_unpack(req[2] as! u64);
                if a.k == VK_STR && b.k == VK_STR { res_pv = pv_tag(VK_STR, str_concat(es, a.r, b.r) as i32); }
                else if a.k == VK_STR && b.k == VK_NUM { res_pv = pv_tag(VK_STR, str_concat_num(es, a.r, b.n) as i32); }
                else if a.k == VK_NUM && b.k == VK_STR {
                    let sa = number_text(es, a.n, es.gc_floor != 0);
                    res_pv = pv_tag(VK_STR, str_concat(es, sa, b.r) as i32);
                } else {
                    let r2, ok2 = op_add(es, a, b);
                    ok = ok2;
                    if ok { res_pv = val_pack(r2); }
                }
            },
            JIT_REQ_ARITH => {
                let r2, ok2 = op_arith(es, req[1], val_unpack(req[2] as! u64), val_unpack(req[3] as! u64));
                ok = ok2;
                if ok { res_pv = val_pack(r2); }
            },
            JIT_REQ_CMP => {
                let r2, ok2 = op_compare(es, req[1], val_unpack(req[2] as! u64), val_unpack(req[3] as! u64));
                ok = ok2;
                if ok { res_pv = val_pack(r2); }
            },
            JIT_REQ_LOOSE_EQ => {
                let eq, ok2 = loose_eq(es, val_unpack(req[1] as! u64), val_unpack(req[2] as! u64));
                ok = ok2;
                if ok { res_pv = if eq { PV_TRUE } else { PV_FALSE }; }
            },
            JIT_REQ_TO_NUM => {
                let v = val_unpack(req[1] as! u64);
                if req[2] == 0 {
                    let n, ok2 = to_number(es, v);
                    ok = ok2;
                    if ok { res_pv = val_pack_num(n); }
                } else {
                    let r2, ok2 = to_numeric(es, v);
                    ok = ok2;
                    if ok { res_pv = val_pack(r2); }
                }
            },
            JIT_REQ_TO_STR => {
                let v = val_unpack(req[1] as! u64);
                if v.k == VK_STR { res_pv = req[1] as! u64; }
                else if v.k == VK_NUM { res_pv = pv_tag(VK_STR, number_text(es, v.n, es.gc_floor != 0) as i32); }
                else {
                    let s, ok2 = js_conversion_text(es, v);
                    ok = ok2;
                    if ok { res_pv = pv_tag(VK_STR, s as i32); }
                }
            },
            JIT_REQ_TO_OBJ => {
                let v = val_unpack(req[1] as! u64);
                let o, ok2 = to_object_in(es, v, world_realm(req[2]));
                ok = ok2;
                if ok { res_pv = pv_tag(VK_OBJ, o as i32); }
            },
            JIT_REQ_THROW_VAL => {
                es.exc = val_unpack(req[1] as! u64);
                es.thrown_pos = code_pos(es, y_tmpl, y_pc);
                ok = false;
            },
            JIT_REQ_THROW_ERR => {
                let kind = req[1];
                if kind == 0 { ok = throw_range(es, "Maximum call stack size exceeded"); }
                else if kind == 1 {
                    ok = throw_tdz(es, req[2]);
                }
                else if kind == 2 { ok = throw_ref(es, "Must call super constructor in derived class before accessing 'this' or returning from derived constructor"); }
                else if kind == 3 { ok = throw_type(es, "Assignment to constant variable."); }
                else if kind == 5 { ok = throw_type(es, "Proxy returned an incompatible value for a non-configurable property"); }
                else { ok = throw_type(es, "TypeError"); }
            },
            JIT_REQ_DEFINE_FIELD => {
                define_own(es, req[1], req[2], val_unpack(req[3] as! u64), PF_DEFAULT);
                res_pv = pv_tag(VK_OBJ, req[1] as i32);
            },
            JIT_REQ_ARRAY_PUSH => {
                el_push(es, req[1], val_unpack(req[2] as! u64));
                res_pv = pv_tag(VK_OBJ, req[1] as i32);
            },
            JIT_REQ_EL_RESERVE => {
                el_reserve(es, req[1], req[2]);
            },
            JIT_REQ_GET_ITER => {
                let it, nx, ok2 = get_iterator(es, val_unpack(req[1] as! u64));
                ok = ok2;
                if ok { res_pv = val_pack(it); req[2] = val_pack(nx) as! i64; }
            },
            JIT_REQ_ITER_STEP => {
                let v, done, ok2 = iter_step(es, val_unpack(req[1] as! u64), val_unpack(req[2] as! u64));
                ok = ok2;
                if ok {
                    res_pv = val_pack(v);
                    req[2] = if done { 1 } else { 0 };
                }
            },
            JIT_REQ_ITER_CLOSE => {
                let it = val_unpack(req[1] as! u64);
                if it.k != VK_UNDEF { ok = iter_close(es, it); }
            },
            JIT_REQ_FOR_IN => {
                let v = val_unpack(req[1] as! u64);
                let keys, ready = for_in_keys(es, v);
                ok = ready;
                if ok {
                    let en = obj_new(es, -1, OC_ITER);
                    es.objs[en].a = ITK_ARRAY_VALUES;
                    es.objs[en].b = keys;
                    es.objs[en].c = 0;
                    es.objs[en].d = if v.k == VK_OBJ { v.r } else { -1 };
                    res_pv = pv_tag(VK_OBJ, en as i32);
                }
            },
            JIT_REQ_FOR_IN_NEXT => {
                let en = req[1];
                let keys = es.objs[en].b;
                let src = es.objs[en].d;
                res_pv = PV_HOLE;
                loop {
                    let i = es.objs[en].c;
                    if i >= es.objs[keys].el_len { break; }
                    es.objs[en].c = i + 1;
                    let k = val_unpack(es.els[(es.objs[keys].el_start as i64) + i]);
                    if src >= 0 {
                        var present = false;
                        if es.objs[src].cls == OC_PLAIN && es.strs[k.r].atom == k.r && own_prop(es, src, k.r) >= 0 {
                            present = true;
                        } else {
                            let p2, _okp = has_property(es, src, intern(es, k.r));
                            present = p2;
                        }
                        if !present { continue; }
                    }
                    res_pv = val_pack(k);
                    break;
                }
            },
            JIT_REQ_CONCAT => {
                let n = req[1];
                let base = es.sp;
                for i in n { push(es, val_unpack(args_pv[i])); }
                exec_concat(es, n);
                res_pv = val_pack(pop(es));
                es.sp = base;
            },
            JIT_REQ_CLOSURE => {
                let c = closure_in_world(es, req[1], req[2], req[3]);
                res_pv = pv_tag(VK_OBJ, c as i32);
            },
            JIT_REQ_MAKE_ARGS => {
                let fobj = req[1];
                let n = req[2];
                let t = es.objs[fobj].a;
                let flags: i64 = es.tmpls[t].flags;
                let rr = world_realm(fn_world(es.objs[fobj].pv));
                let a = obj_new(es, intrinsic_in(es, rr, P_OBJECT), OC_ARGUMENTS);
                el_reserve(es, a, n);
                let s: i64 = es.objs[a].el_start;
                for i in n { es.els[s + i] = args_pv[i]; }
                es.objs[a].el_len = n as u32;
                add_prop(es, a, A_LENGTH, v_int(n), PF_HIDDEN);
                add_prop(es, a, key_sym(SYM_ITERATOR), v_obj(intrinsic_in(es, rr, P_ARRAY_VALUES)), PF_HIDDEN);
                if (flags & (TF_STRICT | TF_SIMPLE_PARAMS)) == TF_SIMPLE_PARAMS {
                    add_prop(es, a, A_CALLEE, v_obj(fobj), PF_HIDDEN);
                } else {
                    let poison = intrinsic_in(es, rr, P_THROW_TYPE_ERROR);
                    put_accessor(es, a, A_CALLEE, poison, poison, 0);
                }
                res_pv = pv_tag(VK_OBJ, a as i32);
            },
            JIT_REQ_SEED_OBJ => {
                let obj = seed_obj_for(es, world_realm(req[1]), req[2]);
                res_pv = pv_tag(VK_OBJ, obj as i32);
                es.env_vals[req[3]] = res_pv;
            },
            JIT_REQ_SEED_ENV => {
                let fobj = req[1];
                var oe = es.objs[fobj].b;
                if oe <= -2 {
                    oe = seed_env_for(es, world_realm(fn_world(es.objs[fobj].pv)), -2 - oe);
                    es.objs[fobj].b = oe;
                }
                res_pv = oe as! u64;
            },
            JIT_REQ_DECL_GVAR => {
                let name = req[1];
                let w = req[2];
                let global = if world_off(w) != 0 { world_iso(es, w) } else { realm_global(es, w) };
                if own(es, global, name) < 0 { add_prop(es, global, name, v_undef(), PF_ENUM | PF_WRITE); }
            },
            JIT_REQ_DECL_GLEX => {
                let name = req[1] >> 1;
                let v = val_unpack(req[2] as! u64);
                let w = req[3];
                let lk = lex_key(w, name);
                es.global_const.remove(lk);
                if (req[1] & 1) != 0 { es.global_const.insert(lk, true); }
                if !es.global_lex.contains(lk) {
                    var slot: i64 = 0;
                    if es.jit_live_env_vals >= 0 && es.jit_live_env_vals < es.env_vals.len {
                        slot = es.jit_live_env_vals;
                        es.jit_live_env_vals = slot + 1;
                        es.env_vals[slot] = val_pack(v);
                    } else {
                        if es.jit_live_env_vals >= 0 { es.jit_live_env_vals = -1; }
                        slot = es.env_vals.len;
                        es.env_vals.push(val_pack(v));
                    }
                    es.global_lex.insert(lk, slot);
                    es.proto_ver += 1;
                    let gkey_idx = es.env_gkeys.len;
                    es.env_gkeys.push(lk);
                    if es.jit_live_envs >= 0 && es.jit_live_envs < es.envs.len {
                        let eid = es.jit_live_envs;
                        es.jit_live_envs = eid + 1;
                        es.envs[eid] = Env { parent: (-2 - gkey_idx) as i32, start: slot as i32, len: 1 };
                    } else {
                        if es.jit_live_envs >= 0 { es.jit_live_envs = -1; }
                        es.envs.push(Env { parent: (-2 - gkey_idx) as i32, start: slot as i32, len: 1 });
                    }
                }
            },
            JIT_REQ_INSTANCEOF => {
                let r2, ok2 = instance_of(es, val_unpack(req[1] as! u64), val_unpack(req[2] as! u64));
                ok = ok2;
                if ok { res_pv = if r2 { PV_TRUE } else { PV_FALSE }; }
            },
            JIT_REQ_IN => {
                let k = val_unpack(req[1] as! u64);
                let b = val_unpack(req[2] as! u64);
                if b.k != VK_OBJ { ok = throw_type(es, "Cannot use 'in' operator to search in non-object"); }
                else {
                    let key, ok2 = to_key(es, k);
                    if !ok2 { ok = false; }
                    else {
                        let was = page_view_on(es);
                        let r2, ok3 = has_property(es, b.r, key);
                        page_view_off(es, was);
                        ok = ok3;
                        if ok { res_pv = if r2 { PV_TRUE } else { PV_FALSE }; }
                    }
                }
            },
            JIT_REQ_DEL_PROP => {
                let b = val_unpack(req[1] as! u64);
                let key = req[2];
                let strict = req[3] != 0;
                if b.k == VK_OBJ {
                    let r2, del = delete_result(es, b.r, key);
                    if !del { ok = false; }
                    else if !r2 && strict { ok = throw_type(es, "Cannot delete property"); }
                    else { res_pv = if r2 { PV_TRUE } else { PV_FALSE }; }
                } else if is_nullish(b) { ok = throw_type(es, "Cannot convert undefined or null to object"); }
                else { res_pv = PV_TRUE; }
            },
            JIT_REQ_DEL_ELEM => {
                let b = val_unpack(req[1] as! u64);
                let k = val_unpack(req[2] as! u64);
                let strict = req[3] != 0;
                let key, ok2 = to_key(es, k);
                if !ok2 { ok = false; }
                else if b.k == VK_OBJ {
                    let r2, del = delete_result(es, b.r, key);
                    if !del { ok = false; }
                    else if !r2 && strict { ok = throw_type(es, "Cannot delete property"); }
                    else { res_pv = if r2 { PV_TRUE } else { PV_FALSE }; }
                } else if is_nullish(b) { ok = throw_type(es, "Cannot convert undefined or null to object"); }
                else { res_pv = PV_TRUE; }
            },
            JIT_REQ_TYPEOF_GLOBAL => {
                let name = req[1];
                let w = req[2];
                let global = realm_global(es, w);
                let lk = lex_key(w, name);
                let gl_slot = dict_or(es.global_lex, lk, -1);
                var v = v_undef();
                var found = false;
                var ic_kind: i64 = 0;
                var ic_idx: i64 = -1;
                if world_off(w) != 0 {
                    let wp = world_prop(es, w, name);
                    if wp >= 0 {
                        let v2, ok2 = get_from(es, world_iso(es, w), name, v_obj(world_iso(es, w)));
                        ok = ok2; v = v2; found = true;
                    }
                }
                if ok && !found {
                    if gl_slot >= 0 {
                        let u = es.env_vals[gl_slot];
                        if u == PV_TDZ { ok = throw_tdz(es, name); }
                        else {
                            v = val_unpack(u);
                            if world_off(w) == 0 { ic_kind = 1; ic_idx = gl_slot; }
                        }
                    } else if world_off(w) == 0 {
                        let p = own_prop(es, global, name);
                        if p >= 0 {
                            let pr = es.props[p];
                            if (pr.flags & PF_ACCESSOR) == 0 {
                                v = val_unpack(pr.v);
                                mark_proto(es, global);
                                ic_kind = 2;
                                ic_idx = p;
                            } else {
                                let v2, ok3 = get_from(es, global, name, v_obj(realm_this(es, w)));
                                ok = ok3; v = v2;
                                if ok {
                                    mark_proto(es, global);
                                    if es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len && es.nodes[es.doc].wrap >= 0 &&
                                       v.k == VK_OBJ && v.r == es.nodes[es.doc].wrap && str_eq_ascii(es, name, "document") {
                                        ic_kind = 3; ic_idx = p;
                                    } else if es.realms.len == 1 && v.k == VK_OBJ && v.r == realm_this(es, w) &&
                                       (str_eq_ascii(es, name, "window") || str_eq_ascii(es, name, "self") || str_eq_ascii(es, name, "globalThis")) {
                                        ic_kind = 4; ic_idx = p;
                                    } else {
                                        ic_kind = 5; ic_idx = p;
                                    }
                                }
                            }
                        } else {
                            let has, ok2 = has_property(es, global, name);
                            if !ok2 { ok = false; }
                            else if has {
                                let v2, ok3 = get_from(es, global, name, v_obj(realm_this(es, w)));
                                ok = ok3; v = v2;
                            } else if es.realms.len == 1 && es.objs[global].seed_idx < 0 && name >= 0 {
                                // Confirmed absent on global + proto chain; mark plain protos so proto_ver guards additions.
                                var cur = es.objs[global].proto;
                                var prev = global;
                                var depth: i64 = 1;
                                var can_cache = true;
                                var saw_wp = false;
                                var chain: i64[18] = [-1; 18];
                                chain[0] = global;
                                var clen: i64 = 1;
                                while cur >= 0 && depth < 16 {
                                    if es.objs[cur].seed_idx >= 0 { can_cache = false; break; }
                                    if es.objs[cur].cls != OC_PLAIN {
                                        if depth == 2 && !saw_wp && es.objs[cur].cls == OC_PROXY &&
                                           es.objs[global].immutable_proto && es.objs[prev].immutable_proto {
                                            let wt = es.objs[cur].a;
                                            let wh = es.objs[cur].b;
                                            if wt >= 0 && wh >= 0 && es.objs[wt].cls == OC_PLAIN && es.objs[wt].seed_idx < 0 &&
                                               own_prop(es, wt, name) < 0 && es.objs[wt].proto >= 0 &&
                                               es.objs[es.objs[wt].proto].immutable_proto &&
                                               es.objs[wh].cls == OC_PLAIN && es.objs[wh].seed_idx < 0 && es.objs[wh].proto < 0 {
                                                saw_wp = true;
                                                chain[clen] = wt; clen += 1;
                                                prev = wt;
                                                cur = es.objs[wt].proto;
                                                depth += 1;
                                                continue;
                                            }
                                        }
                                        can_cache = false; break;
                                    }
                                    if own_prop(es, cur, name) >= 0 { can_cache = false; break; }
                                    chain[clen] = cur; clen += 1;
                                    prev = cur;
                                    cur = es.objs[cur].proto;
                                    depth += 1;
                                }
                                if can_cache && cur < 0 {
                                    for ci in clen { mark_proto(es, chain[ci]); }
                                    ic_kind = if saw_wp { 7 } else { 6 };
                                    ic_idx = 0;
                                }
                            }
                        }
                    } else {
                        let has, ok2 = has_property(es, global, name);
                        if !ok2 { ok = false; }
                        else if has {
                            let v2, ok3 = get_from(es, global, name, v_obj(realm_this(es, w)));
                            ok = ok3; v = v2;
                        }
                    }
                }
                if ok {
                    res_pv = pv_tag(VK_STR, typeof_atom(es, v) as i32);
                    req[2] = ic_kind;
                    req[3] = ic_idx;
                }
            },
            JIT_REQ_PROTO_PROP => {
                let start_proto = req[1];
                let key = req[2];
                var o = start_proto;
                var depth: i64 = 0;
                var holder: i64 = -1;
                var prop: i64 = -2;
                let non_index = key_is_sym(key) || (key != A_LENGTH && str_index(es, key) < 0);
                while o >= 0 {
                    let cls = es.objs[o].cls;
                    if cls != OC_PLAIN && !(cls == OC_ARRAY && non_index) { prop = -2; break; }
                    mark_proto(es, o);
                    let p = own_prop(es, o, key);
                    if p >= 0 { holder = o; prop = p; break; }
                    o = es.objs[o].proto;
                    depth += 1;
                    if depth > 64 { prop = -2; break; }
                }
                if o < 0 { prop = -1; } // confirmed not found anywhere on prototype chain
                res_pv = 0;
                req[2] = prop;
                req[3] = holder;
            },
            JIT_REQ_REGEX => {
                let rr, ok2 = regexp_create(es, req[1], req[2]);
                ok = ok2;
                if ok { res_pv = pv_tag(VK_OBJ, rr as i32); }
            },
            JIT_REQ_PMAP_ADD => {
                let p = add_prop(es, req[1], req[2], val_unpack(req[3] as! u64), req[4]);
                res_pv = p as! u64;
            },
            JIT_REQ_MAP_SET => {
                let mo = req[1];
                let k = val_unpack(req[2] as! u64);
                let v = val_unpack(req[3] as! u64);
                let base = es.sp;
                push(es, v_undef());
                push(es, v_obj(mo));
                push(es, k);
                push(es, v);
                let rv, ok2 = native_call(es, 802, -1, v_obj(mo), base + 2, 2, false, v_undef());
                es.sp = base;
                ok = ok2;
                if ok { res_pv = val_pack(rv); }
            },
            JIT_REQ_COPY_ENV => {
                res_pv = env_copy(es, req[1]) as! u64;
            },
            JIT_REQ_OBJECT_IS_STR => {
                let a = val_unpack(req[1] as! u64);
                let b = val_unpack(req[2] as! u64);
                res_pv = if same_value(es, a, b) { PV_TRUE } else { PV_FALSE };
            },
            JIT_REQ_STR_EQ => {
                res_pv = if str_eq(es, req[1], req[2]) { 1 } else { 0 };
            },
            JIT_REQ_STR_CMP => {
                res_pv = (str_cmp(es, req[1], req[2]) + 1) as! u64;
            },
            JIT_REQ_TYPED_GET => {
                let v = typed_get(es, req[1], req[2]);
                res_pv = val_pack(v);
            },
            JIT_REQ_TYPED_PUT => {
                let v = val_unpack(req[3] as! u64);
                let x, ok2 = to_number(es, v);
                ok = ok2;
                if ok { typed_put(es, req[1], req[2], x); }
            },
            JIT_REQ_TYPE_OP => {
                let sub = req[1];
                if sub == 0 {
                    // OP_BNOT
                    let a = val_unpack(req[2] as! u64);
                    let n, ok2 = to_numeric(es, a);
                    ok = ok2;
                    if ok {
                        if n.k == VK_BIG { let one = atom(es, "-1"); res_pv = val_pack(big_add(es, one, n.r, true)); }
                        else { res_pv = val_pack_num((~to_int32(n.n)) as f64); }
                    }
                } else if sub == 1 {
                    // OP_TO_KEY
                    let k, ok2 = to_key(es, val_unpack(req[2] as! u64));
                    ok = ok2;
                    if ok { res_pv = val_pack(key_to_val(es, k)); }
                } else if sub == 2 {
                    // OP_CHECK_OBJ
                    let v = val_unpack(req[2] as! u64);
                    if is_nullish(v) { ok = throw_type(es, "Cannot destructure null or undefined"); }
                    else { res_pv = req[2] as! u64; }
                } else if sub == 3 {
                    // OP_REST_ARGS: args_pv[0..n], start = req[2], n = req[3]
                    let start_i = req[2];
                    let n = req[3];
                    let a = array_new(es);
                    if n > start_i {
                        el_reserve(es, a, n - start_i);
                        let s: i64 = es.objs[a].el_start;
                        for i in start_i..n { es.els[s + i - start_i] = args_pv[i]; }
                        es.objs[a].el_len = (n - start_i) as u32;
                    }
                    res_pv = pv_tag(VK_OBJ, a as i32);
                } else if sub == 4 {
                    // OP_DEFINE_ELEM: obj=req[2], key_pv=req[3], val_pv=req[4]
                    let key, ok2 = to_key(es, val_unpack(req[3] as! u64));
                    ok = ok2;
                    if ok { define_own(es, req[2], key, val_unpack(req[4] as! u64), PF_DEFAULT); }
                    res_pv = pv_tag(VK_OBJ, req[2] as i32);
                } else if sub == 5 {
                    // OP_SPREAD_OBJ: obj=req[2], src=req[3]
                    ok = copy_data_properties(es, req[2], val_unpack(req[3] as! u64), -1, 0);
                    res_pv = pv_tag(VK_OBJ, req[2] as i32);
                } else if sub == 6 {
                    // OP_ARRAY_SPREAD: arr=req[2], src=req[3]
                    let a = req[2];
                    let v = val_unpack(req[3] as! u64);
                    if v.k == VK_OBJ && es.objs[v.r].cls == OC_ARRAY && array_iter_pristine(es, v.r) {
                        let nn = es.objs[v.r].el_len;
                        for i in nn {
                            var x = el_get(es, v.r, i);
                            if x.k == VK_HOLE { x = v_undef(); }
                            el_push(es, a, x);
                        }
                    } else if v.k == VK_STR && string_iter_pristine(es) {
                        array_spread_string(es, a, v.r);
                    } else {
                        let it, nx, ok2 = get_iterator(es, v);
                        if !ok2 { ok = false; }
                        else {
                            loop {
                                let x, done, ok3 = iter_step(es, it, nx);
                                if !ok3 { ok = false; break; }
                                if done { break; }
                                el_push(es, a, x);
                            }
                        }
                    }
                    res_pv = pv_tag(VK_OBJ, a as i32);
                } else if sub == 7 {
                    // OP_ARRAY_HOLE: arr=req[2]
                    el_push(es, req[2], v_hole());
                    res_pv = pv_tag(VK_OBJ, req[2] as i32);
                } else if sub == 8 {
                    // OP_SET_PROTO_LIT: obj=req[2], pv=req[3]
                    let o = req[2];
                    let pv = val_unpack(req[3] as! u64);
                    proto_touch(es, o);
                    if pv.k == VK_OBJ { es.objs[o].proto = pv.r; }
                    else if pv.k == VK_NULL { es.objs[o].proto = -1; }
                    res_pv = pv_tag(VK_OBJ, o as i32);
                } else if sub == 9 {
                    // OP_SET_FN_NAME: fn=req[2], key=req[3]
                    let fv = val_unpack(req[2] as! u64);
                    if fv.k == VK_OBJ { set_fn_name_from_key(es, fv.r, val_unpack(req[3] as! u64), A_EMPTY); }
                } else if sub == 10 {
                    // OP_SET_HOME_OBJ: obj=req[2], fn=req[3]
                    es.objs[req[3]].c = req[2];
                } else if sub == 11 {
                    // OP_SET_HOME_OBJ_K: obj=req[2], key=req[3], fn=req[4]
                    let fo = req[4];
                    es.objs[fo].c = req[2];
                    if es.objs[fo].cls == OC_FUNC && es.tmpls[es.objs[fo].a].name < 0 {
                        set_fn_name_from_key(es, fo, val_unpack(req[3] as! u64), A_EMPTY);
                    }
                } else if sub == 12 {
                    // OP_DEFINE_ACCESSOR: obj=req[2], key=req[3], fn=req[4], kind=req[5], en=req[6]
                    let key, ok2 = to_key(es, val_unpack(req[3] as! u64));
                    ok = ok2;
                    if ok {
                        var fl = PF_CONF;
                        if req[6] != 0 { fl = fl | PF_ENUM; }
                        set_accessor_name(es, req[4], key, req[5]);
                        if req[5] == 1 { put_accessor(es, req[2], key, req[4], -1, fl); }
                        else { put_accessor(es, req[2], key, -1, req[4], fl); }
                    }
                    res_pv = pv_tag(VK_OBJ, req[2] as i32);
                } else if sub == 13 {
                    // OP_CALL_SPREAD / OP_NEW_SPREAD: is_new=req[2], fn=req[3], this=req[4], arr=req[5]
                    let is_new = req[2] != 0;
                    let fnv = val_unpack(req[3] as! u64);
                    let thisv = val_unpack(req[4] as! u64);
                    let arr = req[5];
                    let base = es.sp;
                    push(es, fnv);
                    push(es, if is_new { v_undef() } else { thisv });
                    let nn = es.objs[arr].el_len;
                    for i in nn { push(es, el_get(es, arr, i)); }
                    if is_new {
                        let rv, ok2 = construct_at(es, base + 2, nn, fnv);
                        ok = ok2;
                        if ok { res_pv = val_pack(rv); }
                    } else {
                        let rv, ok2 = call_at(es, base + 2, nn);
                        ok = ok2;
                        if ok { res_pv = val_pack(rv); }
                    }
                } else if sub == 14 {
                    // OP_TEMPLATE_OBJ: site_pc=req[2], cooked=req[3], raw=req[4]
                    let site = req[2];
                    let cooked = req[3];
                    let raw = req[4];
                    let cached = es.host_obj_cache.get(site + 7000000000000);
                    if cached { res_pv = pv_tag(VK_OBJ, cached as i32); }
                    else {
                        put_prop(es, cooked, A_RAW, v_obj(raw), 0);
                        es.objs[raw].extensible = false;
                        es.objs[raw].pv = pv_tag(VK_BOOL, 0);
                        es.objs[cooked].extensible = false;
                        es.objs[cooked].pv = pv_tag(VK_BOOL, 0);
                        es.gc_templates.push(TemplateSite { pc: site, obj: cooked });
                        es.host_obj_cache.insert(site + 7000000000000, cooked);
                        res_pv = pv_tag(VK_OBJ, cooked as i32);
                    }
                } else if sub == 15 {
                    // OP_ITER_VALUE: it=req[2], nx=req[3] -> res=val, req[2]=done
                    let it = val_unpack(req[2] as! u64);
                    let nx = val_unpack(req[3] as! u64);
                    if it.k == VK_UNDEF { res_pv = PV_UNDEF; req[2] = 1; }
                    else {
                        let v, done, ok2 = iter_step(es, it, nx);
                        ok = ok2;
                        if ok {
                            res_pv = if done { PV_UNDEF } else { val_pack(v) };
                            req[2] = if done { 1 } else { 0 };
                        }
                    }
                } else if sub == 16 {
                    // OP_ITER_REST: it=req[2], nx=req[3]
                    let it = val_unpack(req[2] as! u64);
                    let nx = val_unpack(req[3] as! u64);
                    let a = array_new(es);
                    if it.k != VK_UNDEF {
                        loop {
                            let v, done, ok2 = iter_step(es, it, nx);
                            if !ok2 { ok = false; break; }
                            if done { break; }
                            el_push(es, a, v);
                        }
                    }
                    res_pv = pv_tag(VK_OBJ, a as i32);
                } else if sub == 17 {
                    // OP_CLOSE_THROW: it=req[2], err=req[3]
                    let it = val_unpack(req[2] as! u64);
                    let err = val_unpack(req[3] as! u64);
                    let closed = it.k == VK_UNDEF || iter_close(es, it);
                    if closed || err.k != VK_RETSIG { es.exc = err; }
                    ok = false;
                } else if sub == 18 {
                    // OP_COPY_REST: src=req[2], n=req[3], excluded keys in args_pv[0..n]
                    let src = val_unpack(req[2] as! u64);
                    let n = req[3];
                    let base = es.sp;
                    for i in n { push(es, val_unpack(args_pv[i])); }
                    let o = plain_obj(es);
                    ok = copy_data_properties(es, o, src, base, n);
                    es.sp = base;
                    res_pv = pv_tag(VK_OBJ, o as i32);
                } else if sub == 19 {
                    // OP_ARRAY_PUSH_SLOW (Array.prototype.push with arbitrary argc)
                    let thisv = val_unpack(req[2] as! u64);
                    let n = req[3];
                    let base = es.sp;
                    push(es, v_undef());
                    push(es, thisv);
                    for i in n { push(es, val_unpack(args_pv[i])); }
                    let rv, ok2 = native_call(es, 310, -1, thisv, base + 2, n, false, v_undef());
                    es.sp = base;
                    ok = ok2;
                    if ok { res_pv = val_pack(rv); }
                } else if sub == 20 {
                    // OP_NEG slow (BigInt / object)
                    let a = val_unpack(req[2] as! u64);
                    let n, ok2 = to_numeric(es, a);
                    ok = ok2;
                    if ok {
                        if n.k == VK_BIG { let z = atom(es, "0"); res_pv = val_pack(big_add(es, z, n.r, true)); }
                        else { res_pv = val_pack_num(-n.n); }
                    }
                } else if sub == 21 {
                    // OP_INC / OP_DEC slow (BigInt)
                    let a = val_unpack(req[2] as! u64);
                    let is_dec = req[3] != 0;
                    if a.k == VK_BIG { res_pv = val_pack(big_add(es, a.r, big_one(es), is_dec)); }
                    else { res_pv = val_pack_num(if is_dec { a.n - 1.0 } else { a.n + 1.0 }); }
                } else if sub == 22 {
                    // OP_BIG_ZERO: check if BigInt is truthy
                    res_pv = if !big_zero(es, req[2]) { 1 } else { 0 };
                } else if sub == 23 {
                    // OP_GET_SUPER: home=req[2], this=req[3], key=req[4]
                    let home = val_unpack(req[2] as! u64);
                    let thisv = val_unpack(req[3] as! u64);
                    let key, ok2 = to_key(es, val_unpack(req[4] as! u64));
                    if !ok2 { ok = false; }
                    else if home.k != VK_OBJ || es.objs[home.r].proto < 0 { res_pv = PV_UNDEF; }
                    else {
                        let rv, ok3 = get_from(es, es.objs[home.r].proto, key, thisv);
                        ok = ok3;
                        if ok { res_pv = val_pack(rv); }
                    }
                } else if sub == 24 {
                    // OP_SET_SUPER: home=req[2], this=req[3], key=req[4], val=req[5], strict=req[6]
                    let home = val_unpack(req[2] as! u64);
                    let thisv = val_unpack(req[3] as! u64);
                    let v = val_unpack(req[5] as! u64);
                    let key, ok2 = to_key(es, val_unpack(req[4] as! u64));
                    if !ok2 { ok = false; }
                    else if home.k == VK_OBJ && es.objs[home.r].proto >= 0 {
                        es.set_failed = false;
                        ok = set_on(es, es.objs[home.r].proto, key, v, thisv);
                        if ok && es.set_failed {
                            es.set_failed = false;
                            if req[6] != 0 { ok = throw_type(es, "Cannot assign to read only property"); }
                        }
                    }
                    res_pv = req[5] as! u64;
                }
            },
            JIT_REQ_FINISH => {
                es.fp -= 1;
                es.gc_tight = true;
                ok = jit_finish(es, y_fobj, y_world, req[..], args_pv[..]);
                if ok { res_pv = val_pack(pop(es)); }
                es.fp += 1;
                // Stay due, so that the frames around it finish there as well.
                // The one that makes most garbage may not even have a loop.
                finished += 1;
                if finished == 64 { finished = 0; finish_at = 0; es.gc_tight = false; }
            },
            JIT_REQ_BETWEEN_CALLS => {
                push(es, val_unpack(req[3] as! u64));
                if req[2] != 0 {
                    es.paces.resize(req[1]);
                    es.paces.push(call_pace(es));
                }
                var pace = es.paces[req[1]];
                pace_check(es, pace);
                es.paces[req[1]] = pace;
                req[2] = pace.every;
                res_pv = val_pack(pop(es));
            },
            _ => {
                ok = throw_syntax(es, "internal: unknown jit request");
            },
        }

        es.fp -= 1;
        let re_mask = hot_mask & grew_mask;
        if es.proto_ver == synced_pver && es.realms.len == synced_realms &&
           es.code.len == synced_code && es.tmpls.len == synced_tmpls &&
           y_world == synced_world && es.names_used.count == synced_names && (es.gc_host || synced_doc_wrap >= 0) &&
           (es.dom_doc_prop as i64) == synced_doc_prop &&
           es.dom_doc_ver == synced_doc_ver &&
           es.dom_map_size_ver == synced_map_ver &&
           es.protos.count == synced_protos {
            jit_sync_light(es, world_realm(y_world), lens[..], re_mask);
        } else {
            jit_sync_arenas(es, y_world, lens[..], re_mask);
            synced_pver = es.proto_ver;
            synced_realms = es.realms.len;
            synced_code = es.code.len;
            synced_tmpls = es.tmpls.len;
            synced_world = y_world;
            synced_names = es.names_used.count;
            synced_doc_wrap = if es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len { es.nodes[es.doc].wrap as i64 } else { -1 };
            synced_doc_prop = es.dom_doc_prop as i64;
            synced_doc_ver = es.dom_doc_ver;
            synced_map_ver = es.dom_map_size_ver;
            synced_protos = es.protos.count;
        }
        prev0 = lens[0]; prev1 = lens[1]; prev2 = lens[2]; prev3 = lens[3];
        prev4 = lens[4]; prev5 = lens[5]; prev6 = lens[6]; prev10 = lens[10];
        finish_at = jit_watch(es, lens[..], limit, finish_at, can_pause && es.gc_retired >= RETIRED_FRAME_LIMIT);
        req[0] = res_pv as! i64;
        req[1] = if ok { 1 } else { 0 };
        if !ok { req[4] = val_pack(es.exc) as! i64; }
        lens[33] = es.gc_epoch as i64;
        status = es_jit_run(1, req[..], args_pv[..], lens[..]);
    }

    jit_trim_arenas(es, lens[..]);
    es.depth -= 1;
    if status == JIT_DONE_OK {
        es.stack[argbase - 2] = val_unpack(req[0] as! u64);
        es.sp = argbase - 1;
        return JIT_DONE_OK;
    }
    if status == JIT_DONE_MID {
        for i in 4 { at[i] = req[i]; }
        for i in req[2] + 3 * req[3] { vals[i] = args_pv[i]; }
        return JIT_DONE_MID;
    }
    // Exception thrown inside JIT; es.exc is already set.
    es.sp = argbase - 2;
    return JIT_DONE_EXC;
}
