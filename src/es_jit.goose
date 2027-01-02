// 100% Pure-Goose Tier-2 Register-IR + Monomorphic-IC JIT for the JS engine.
// Compiles hot JS bytecode templates into packed 64-bit 3-address NaN-boxed
// register instructions executed by a tiny register-pinned inner loop with
// borrowed arena slices, per-site monomorphic ICs, fused loop back-edges,
// 1-word self-recursion fast calls, and OSR loop entry. Zero C, zero global growing arrays.
import es_vm;
import es_typed;
import es_lib3;
import es_regex;
import es_math;
import binary;

const HAS_JIT = true;
const HAS_VECTORS = false;

const JIT_DONE_OK: i64 = 0;
const JIT_DONE_EXC: i64 = 1;
const JIT_DONE_BAIL: i64 = 2;
const JIT_DONE_MID: i64 = 3;

const JIT_WARM: i64 = 8;
const JIT_FN_BASE: i64 = 1000;
const JIT_MAX_BC: i64 = 8192;
const JIT_MAX_REGS: i64 = 240;
const JIT_MAX_CODE: i64 = 524288;
const JIT_LOOP_TURNS: i64 = 4096;
const JIT_SELF_DEPTH: i64 = 380;
const JIT_WRITTEN: u64 = 0x8000000000000000; // in jit_ret_stack: the call has a Frame, see jit_sync_frames
const JIT_CALL_DEPTH: i64 = 64;
const JF_FAST_SELF: u16 = 0x8000;
const JF_FAST_CALL: u16 = 0x4000;
const JF_INLINED_TRIED: u16 = 0x2000;
const JF_OWN_ENV: u16 = 0x1000;
const JF_PRELUDE: u16 = 0x0800;
const JF_HAS_REST: u16 = 0x0400;

fn jit_lver(es: const Es&, is_pre: bool) -> i32 {
    return ((es.proto_ver * 2) + (if es.kept_any && is_pre { 1 } else { 0 })) as! i32;
}

fn jit_kept_global(es: Es&, global: i64, name: i64, is_pre: bool) -> i64 {
    if !es.kept_any || !is_pre { return -1; }
    let c = kept_copy(es, global);
    return if c >= 0 && own_prop(es, c, name) >= 0 { c } else { -1 };
}

fn jit_clear_regs(es: Es&, from: i64, to: i64) {
    let hi = min(to, es.jit_regs.len);
    for k in from..hi { es.jit_regs[k] = PV_UNDEF; }
}

fn jit_unwind(es: Es&, base_jfp: i64, base_jsp: i64, keep_top: i64) {
    if es.jit_sp > keep_top { jit_clear_regs(es, keep_top, es.jit_sp); }
    es.jit_fp = base_jfp;
    es.jit_sp = base_jsp;
}

// Scalar generation counters only (zero global growing arrays -> GLOBAL_REGIONS stays 14).
var jit_g_gc_gen: i64 = 1;
var jit_g_script_gen: i64 = 1;
var jit_g_cut_tmpl: i64 = -1;

// A collection moves properties and gives the places of dead objects away, and
// nothing else does: until then new ones take new places. So what names an
// object or a property by its place counts only while this count is the same.
fn jit_on_gc(es: Es&) {
    jit_g_gc_gen += 1;
    es.jit_gc_gen = jit_g_gc_gen;
}
fn jit_free_strs() -> i64 { return 0; }
fn jit_take_strs() {}
fn jit_on_script_gc() {
    jit_g_script_gen += 1;
    jit_g_cut_tmpl = -1;
}
fn jit_on_script_cut(cut: i64) {
    if jit_g_cut_tmpl < 0 || cut < jit_g_cut_tmpl { jit_g_cut_tmpl = cut; }
}

// ---------------------------------------------------------------------------
// Packed 64-bit Register-IR Opcodes
// Word layout: op (0..7) | a (8..15) | b (16..23) | c (24..31) | aux:i32 (32..63)

const JOP_NOP: u16 = 0;
const JOP_MOV: u16 = 1;            // a = b
const JOP_CONST: u16 = 2;          // a = jit_consts[aux]
const JOP_ADD_RR: u16 = 3;         // a = b + c
const JOP_ADD_RI: u16 = 4;         // a = b + jit_f64s[aux]
const JOP_SUB_RR: u16 = 5;         // a = b - c
const JOP_SUB_RI: u16 = 6;         // a = b - jit_f64s[aux]
const JOP_MUL_RR: u16 = 7;         // a = b * c
const JOP_MUL_RI: u16 = 8;         // a = b * jit_f64s[aux]
const JOP_DIV_RR: u16 = 9;         // a = b / c
const JOP_DIV_RI: u16 = 10;        // a = b / jit_f64s[aux]
const JOP_MOD_RR: u16 = 11;        // a = b % c
const JOP_MOD_RI: u16 = 12;        // a = b % jit_f64s[aux]
const JOP_BAND_RR: u16 = 13;       // a = b & c
const JOP_BAND_RI: u16 = 14;       // a = b & aux
const JOP_BOR_RR: u16 = 15;        // a = b | c
const JOP_BOR_RI: u16 = 16;        // a = b | aux
const JOP_BXOR_RR: u16 = 17;       // a = b ^ c
const JOP_BXOR_RI: u16 = 18;       // a = b ^ aux
const JOP_SHL_RR: u16 = 19;        // a = b << c
const JOP_SHL_RI: u16 = 20;        // a = b << (aux & 31)
const JOP_SAR_RR: u16 = 21;        // a = b >> c
const JOP_SAR_RI: u16 = 22;        // a = b >> (aux & 31)
const JOP_SHR_RR: u16 = 23;        // a = b >>> c
const JOP_SHR_RI: u16 = 24;        // a = b >>> (aux & 31)
const JOP_NEG: u16 = 25;           // a = -b
const JOP_PLUS: u16 = 26;          // a = +b
const JOP_NOT: u16 = 27;           // a = !b
const JOP_BNOT: u16 = 28;          // a = ~b
const JOP_TYPEOF: u16 = 29;        // a = typeof b
const JOP_TO_STR: u16 = 30;        // a = ToString(b)
const JOP_TO_NUM: u16 = 31;        // a = ToNumeric(b)
const JOP_INC: u16 = 32;           // a = b + 1
const JOP_DEC: u16 = 33;           // a = b - 1
const JOP_CMP_RR: u16 = 34;        // a = cmp(aux, b, c)
const JOP_LT_RR_JF: u16 = 35;      // if !(a < b) goto aux
const JOP_LE_RR_JF: u16 = 36;      // if !(a <= b) goto aux
const JOP_GT_RR_JF: u16 = 37;      // if !(a > b) goto aux
const JOP_GE_RR_JF: u16 = 38;      // if !(a >= b) goto aux
const JOP_LT_RI_JF: u16 = 39;      // if !(a < jit_f64s[b]) goto aux  (NOTE: b=const_idx if < 256, else JOP_LT_RI_JF2)
const JOP_LE_RI_JF: u16 = 40;      // if !(a <= jit_f64s[b]) goto aux
const JOP_GT_RI_JF: u16 = 41;      // if !(a > jit_f64s[b]) goto aux
const JOP_GE_RI_JF: u16 = 42;      // if !(a >= jit_f64s[b]) goto aux
const JOP_SEQ_RR_JF: u16 = 43;     // if !(a === b) goto aux
const JOP_SNE_RR_JF: u16 = 44;     // if !(a !== b) goto aux
const JOP_SEQ_RI_JF: u16 = 45;     // if !(a === jit_consts[b]) goto aux  (c == 1: ==, and the constant is a number)
const JOP_SNE_RI_JF: u16 = 46;     // if !(a !== jit_consts[b]) goto aux  (c == 1: !=, and the constant is a number)
const JOP_LT_LEN_JF: u16 = 47;     // if !(a < b.length) goto aux
const JOP_JMP: u16 = 48;           // goto aux
const JOP_JF: u16 = 49;            // if !truthy(a) goto aux
const JOP_JT: u16 = 50;            // if truthy(a) goto aux
const JOP_JNN: u16 = 51;           // if !nullish(a) goto aux
const JOP_STEP_INC: u16 = 52;      // if num(a) { a += 1; goto aux }
const JOP_STEP_DEC: u16 = 53;      // if num(a) { a -= 1; goto aux }
const JOP_INC_LT_RR_JMP: u16 = 54; // fused: a += 1; if a < b goto aux+1 else goto aux
const JOP_INC_LE_RR_JMP: u16 = 55; // fused: a += 1; if a <= b goto aux+1 else goto aux
const JOP_INC_LT_LEN_JMP: u16 = 56;// fused: a += 1; if a < b.length goto aux+1 else goto aux
const JOP_INC_LT_RI_JMP: u16 = 57; // fused: a += 1; if a < jit_f64s[b] goto aux+1 else goto aux
const JOP_ADD_LE_RR_JMP: u16 = 58; // fused: a += b; if a <= c goto aux+1 else goto aux
const JOP_GET_PROP_IC: u16 = 59;   // a = b.(jit_ic[aux].key)
const JOP_GET_PROP_IC_JF: u16 = 60;// if !truthy(a.(jit_ic[b].key)) goto aux (ic_rel = b + fn.ic_start)
const JOP_PROP_SEQ_JF: u16 = 61;   // if !(a.(jit_ic[b].key) === jit_consts[c]) goto aux (rel indices!)
const JOP_SET_PROP_IC: u16 = 62;   // a.(jit_ic[aux].key) = b
const JOP_ADD_PROP_IC: u16 = 63;   // a.(jit_ic[aux].key) += b
const JOP_GET_METHOD_IC: u16 = 64; // a = c.(jit_ic[aux].key); b = c
const JOP_GET_ELEM_RR: u16 = 65;   // a = b[c]
const JOP_GET_ELEM_JF: u16 = 66;   // if !truthy(a[b]) goto aux
const JOP_SET_ELEM_RR: u16 = 67;   // a[b] = c
const JOP_GET_GLOBAL_IC: u16 = 68; // a = global.(jit_ic[aux].key)
const JOP_SET_GLOBAL: u16 = 69;    // global[aux] = a (mode in b)
const JOP_GET_VAR: u16 = 70;       // a = env_chain(b)[slot]; c==0: slot=aux, c==1: consts[aux]=(slot<<32)|chk_atom
const JOP_SET_VAR: u16 = 71;       // env_chain(b)[aux] = a
const JOP_NEW_OBJ: u16 = 72;       // a = {}
const JOP_NEW_ARR: u16 = 73;       // a = []
const JOP_DEF_FIELD: u16 = 74;     // a.aux = b
const JOP_ARR_PUSH: u16 = 75;      // a.push(b)
const JOP_CALL1_UNDEF: u16 = 76;   // a = b(c) with this=undefined
const JOP_CALL_GLOBAL1: u16 = 77;  // a = global[jit_ic[aux]](b) with this=undefined (fused self-call IC!)
const JOP_CALL: u16 = 78;          // regs[a] = call(fn=regs[b], this=regs[b+1], args=regs[b+2..b+2+c])
const JOP_NEW: u16 = 79;           // regs[a] = new(fn=regs[b], args=regs[b+1..b+1+c])
const JOP_RET: u16 = 80;           // return a
const JOP_RET_UNDEF: u16 = 81;     // return undefined
const JOP_CONCAT: u16 = 82;        // regs[a] = concat(regs[b..b+c])
const JOP_THROW: u16 = 83;         // throw a
const JOP_COMPLETION: u16 = 84;    // osr completion = a
const JOP_TYPEOF_GLOBAL: u16 = 85; // a = typeof global[aux]
const JOP_SCAN_TRUTHY: u16 = 86;
const JOP_SCAN_FILL: u16 = 87;
const JOP_REDUCE: u16 = 88;        // aux = meta_i in jit_consts (top_jpc, ex_jpc, plan_id, keep)
const JOP_ADD_I32_RR: u16 = 89;    // a = ToInt32(b + c)
const JOP_SUB_I32_RR: u16 = 90;    // a = ToInt32(b - c)
const JOP_MUL_I32_RI: u16 = 91;    // a = ToInt32(b * jit_f64s[aux])
const JOP_ADD_INC_LT_RI_JMP: u16 = 92; // a += b; b += 1; if b < jit_f64s[f64_base+c] goto aux+1 else goto aux
const JOP_CALL_GLOBAL1_SUB: u16 = 93;  // a = global[jit_ic[aux]](b - jit_f64s[f64_base+c])
const JOP_RET_ADD_RR: u16 = 94;        // return b + c
const JOP_SCAN_LOOP: u16 = 95;         // native slice scan: a=idx_reg, b=arr_reg, c=needle_reg(or 255=const), aux=meta
const JOP_EXP: u16 = 96;               // a = b ** c
const JOP_INSTANCEOF: u16 = 97;        // a = b instanceof c
const JOP_IN: u16 = 98;                // a = b in c
const JOP_DEL_PROP: u16 = 99;          // a = delete b.(aux)
const JOP_DEL_ELEM: u16 = 100;         // a = delete b[c]
const JOP_REGEX: u16 = 101;            // a = regexp(consts[aux])
const JOP_JNULLISH: u16 = 102;         // if nullish(a) { regs[b] = undefined; goto aux }
const JOP_CHECK_OBJ: u16 = 103;        // if nullish(a) throw TypeError
const JOP_TO_OBJ: u16 = 104;           // a = ToObject(b)
const JOP_TO_KEY: u16 = 105;           // a = ToPropertyKey(b)
const JOP_DEF_ELEM: u16 = 106;         // define_own(a, to_key(b), c)
const JOP_FOR_IN: u16 = 107;           // a = for_in_iter(b)
const JOP_FOR_IN_NEXT: u16 = 108;      // a = next(b) or goto aux
const JOP_ARR_HOLE: u16 = 109;         // el_set(a, a.el_len, hole)
const JOP_THIS_GLOBAL: u16 = 110;      // a = realm_this(world)
const JOP_CALL_GLOBAL2: u16 = 111;     // a = global[jit_ic[aux]](b, c) with this=undefined
const JOP_CALL_METHOD1: u16 = 112;     // a = b.(jit_ic[aux])(c) with this=b
const JOP_CALL_GLOBAL_N: u16 = 113;    // a = global[jit_ic[aux]](regs[b..b+c]) with this=undefined
const JOP_CALL_METHOD2: u16 = 114;     // a = b.(jit_ic[aux])(regs[c], regs[c+1]) with this=b
const JOP_GUARD_GLOBAL_FN: u16 = 115;  // guard global[meta] == expected_fobj -> body else fallback
const JOP_GUARD_METHOD_FN: u16 = 116;  // guard regs[a].(meta) == expected_fobj -> body else fallback
const JOP_GET_ITER: u16 = 117;         // a = it, b = nx from c
const JOP_ITER_STEP: u16 = 118;        // a = next(b, b+1) else goto aux
const JOP_ITER_CLOSE: u16 = 119;       // close(a, b)
const JOP_TRY_PUSH: u16 = 120;         // push handler (exc_dst=a, is_catch=b, tgt=aux)
const JOP_TRY_POP: u16 = 121;          // pop handler
const JOP_LOOP_CATCH: u16 = 122;       // marker: aux = body_bc
const JOP_CLOSE_THROW: u16 = 123;      // close(a, b) and throw c
const JOP_RETHROW: u16 = 124;          // throw a
const JOP_SAVE_COMPLETION: u16 = 125;  // a = completion, clear completion
const JOP_CLOSURE: u16 = 126;          // a = make_func(aux, non-capturing)
const JOP_ITER_VALUE: u16 = 127;       // a = iter_value(b, c); mutates b=undef if done
const JOP_ITER_REST: u16 = 128;        // a = iter_rest(b, c); mutates b=undef
const JOP_SPREAD_OBJ: u16 = 129;       // copy_data_properties(a, b, 0)
const JOP_COPY_REST: u16 = 130;        // a = copy_data_properties({}, b, b+1..b+1+c)
const JOP_ARR_SPREAD: u16 = 131;       // spread b into array a
const JOP_INIT_FIELDS: u16 = 132;      // init_fields(a, b)
const JOP_SET_FN_NAME: u16 = 133;      // set_fn_name_from_key(a, b)
const JOP_THROW_CONST: u16 = 134;      // throw TypeError("Assignment to constant variable.")
const JOP_THROW_TDZ: u16 = 135;        // throw_tdz(aux)
const JOP_NEW_OBJ_LIT: u16 = 136;      // a = {keys[0..N-1]: regs[b..b+N-2], c}; aux = meta_i in jit_consts
const JOP_SET_HOME_OBJ: u16 = 137;     // objs[a].c = b; if aux!=0 set_fn_name_from_key(a, c)
const JOP_SET_PROTO_LIT: u16 = 138;    // objs[a].proto = b (or -1 if null)
const JOP_CALL_SPREAD: u16 = 139;      // regs[a] = call(fn=regs[b], this=regs[b+1], args=elements of regs[b+2])
const JOP_DEF_ACCESSOR: u16 = 140;     // define accessor on regs[a], key=regs[b], fn=regs[c], aux=(kind|en<<2)
const JOP_GET_SUPER: u16 = 141;        // regs[a] = get_super(home=regs[b], this=regs[b+1], key=regs[b+2])
const JOP_SET_SUPER: u16 = 142;        // regs[a] = set_super(home=regs[b], this=regs[b+1], key=regs[b+2], val=regs[b+3])
const JOP_CLASS: u16 = 143;            // regs[a]=ctor, regs[a+1]=proto; b=super_r(255=none), c=env_mode, aux=meta_i
const JOP_CLASS_METHOD: u16 = 144;     // regs[a..a+3]=(ctor,proto,key,fn), b=kind, c=static
const JOP_CLASS_FIELD: u16 = 145;      // regs[a..a+3]=(ctor,proto,key,fn), b=static
const JOP_CLASS_STATIC_BLOCK: u16 = 146; // regs[a..a+2]=(ctor,proto,fn)
const JOP_ARG_MAP: u16 = 147;          // args_slot=a, keep_slot=b, own_env=c, mask=aux
const JOP_ARG_LOAD: u16 = 148;         // regs[a] = shared_arg(env(b)[aux], c)
const JOP_ARG_SYNC: u16 = 149;         // shared_arg(env(b)[aux], c) = regs[a]
const JOP_SUPER_CALL: u16 = 150;       // regs[a] = super(fn=regs[b], nt=regs[b+1], args=regs[b+2..b+2+c])
const JOP_SUPER_CALL_SPREAD: u16 = 151;// regs[a] = super(fn=regs[b], nt=regs[b+1], args=elements of regs[b+2])
const JOP_DEFAULT_SUPER: u16 = 152;    // derived default ctor: super(...args), init this_slot, init_fields
const JOP_INIT_THIS: u16 = 153;        // init this_slot (hops=b, slot=aux) = regs[a] (throw RefErr if != PV_TDZ)
// if !(a >= jit_f64s[b] && a <= jit_f64s[c]) goto aux, else go past the next instruction,
// which is the second test for when a is no number
const JOP_RANGE_JF: u16 = 154;

// Non-reentrant scratch work arrays for jit_compile (zero per-call stack zero-fill).
var jc_ins: BcIns[4096] = [BcIns {}; 4096];
var jc_off: i32[8193] = [-1; 8193];
var jc_depth: i32[4096] = [-1; 4096];
var jc_tgt: bool[4096] = [false; 4096];
var jc_lh: bool[4096] = [false; 4096];
var jc_q: i32[4096] = [0; 4096];
var jc_i2j: i32[4097] = [-1; 4097];
var jc_pj: i32[2048] = [0; 2048];
var jc_pt: i32[2048] = [0; 2048];
var jc_jtgt: bool[8192] = [false; 8192];
var jc_edepth: i8[4096] = [-1; 4096];
var jc_ebase: i16[32768] = [0; 32768]; // 4096 * 8 virtual block-env register bases
var jc_esize: i16[32768] = [0; 32768]; // 4096 * 8 virtual block-env slot counts

// GC-generation-validated cached atoms and per-realm scalar caches (zero growing globals).
var jit_tag_gen: i64 = -1;
var jit_tag_atoms: i32[10] = [-1; 10]; // 0=Undef,1=Null,2=Object,3=Array,4=Function,5=String,6=Number,7=Boolean,8=RegExp,9=Date
var jit_int_str_gen: i64 = -1;
var jit_int_strs: i32[512] = [-1; 512];
var jit_tag_pver: i64 = -1;
var jit_tag_pclean: bool = false;
var jit_rpa_ver: i64[64] = [-1; 64];
var jit_rpa_ok: bool[64] = [false; 64];
var jit_rpa_ap: i32[64] = [-1; 64];
var jit_rps_ver: i64[64] = [-1; 64];
var jit_rps_ok: bool[64] = [false; 64];
var jit_ascii_gen: i64 = -1;
var jit_ascii_str: i32[128] = [-1; 128];
var jit_re_pver: i64[64] = [-1; 64];
var jit_re_proto: i32[64] = [-1; 64];
var jit_re_exec: i32[64] = [-1; 64];
var jit_exec_gen: i64 = -1;
var jit_exec_atom: i32 = -1;
var jit_comma_atom: i32 = -1;
var jit_desc_pver: i64[64] = [-1; 64];
var jit_desc_proto: i32[64] = [-1; 64];
var jit_desc_ok: bool[64] = [false; 64];
// Short texts that were joined from the same two or three before. Text only moves in a collection.
// A text that is built one character at a time has an entry for each step.
const JOINS: i64 = 2048;
const JOIN_MAX: i64 = 64; // units
var jit_join_gen: i64 = -1;
var jit_join_ab: u64[2048] = [0; 2048];
var jit_join_c: i32[2048] = [-1; 2048];
var jit_join_text: i32[2048] = [-1; 2048];

fn jit_pack_op(op: u16, a: i64, b: i64, c: i64, aux: i64) -> u64 {
    return ((op as u64) & 255) |
           (((a as! u64) & 255) << 8) |
           (((b as! u64) & 255) << 16) |
           (((c as! u64) & 255) << 24) |
           ((((aux as! i32) as! u32) as u64) << 32);
}

// ---------------------------------------------------------------------------
// State Sync & Invalidation

fn jit_reset_all(es: Es&) {
    jit_tag_gen = -1;
    jit_int_str_gen = -1;
    jit_tag_pver = -1;
    jit_tag_pclean = false;
    jit_ascii_gen = -1;
    jit_exec_gen = -1;
    jit_exec_atom = -1;
    jit_comma_atom = -1;
    for k in 64 {
        jit_rpa_ver[k] = -1;
        jit_rpa_ok[k] = false;
        jit_rpa_ap[k] = -1;
        jit_rps_ver[k] = -1;
        jit_rps_ok[k] = false;
        jit_re_pver[k] = -1;
        jit_re_proto[k] = -1;
        jit_re_exec[k] = -1;
        jit_desc_pver[k] = -1;
        jit_desc_proto[k] = -1;
        jit_desc_ok[k] = false;
    }
    for k in 128 { jit_ascii_str[k] = -1; }
    if es.jit_pre_fns > 0 && es.jit_pre_tmpls > 0 && es.jit_pre_tmpls <= es.quiet_tmpls &&
       es.jit_fns.len >= es.jit_pre_fns && es.jit_code.len >= es.jit_pre_code &&
       es.jit_ops.len >= es.jit_pre_ops && es.jit_bc.len >= es.jit_pre_bc &&
       es.jit_consts.len >= es.jit_pre_consts && es.jit_f64s.len >= es.jit_pre_f64s &&
       es.jit_ic.len >= es.jit_pre_ic && es.jit_osr.len >= es.jit_pre_osr &&
       es.jit_tmpl_state.len >= es.jit_pre_tmpls {
        let node_lim = min(NODE_ICS, es.jit_ic.len);
        for k in node_lim { es.jit_ic[k] = JIC {}; }
        for i in es.jit_pre_fns {
            let jf = es.jit_fns[i];
            if (jf.flags & JF_INLINED_TRIED) != 0 {
                es.jit_fns[i].flags = jf.flags & (~JF_INLINED_TRIED);
                let orig_nregs: i64 = es.jit_ic[jf.ic_len].kind;
                if orig_nregs > 0 { es.jit_fns[i].nregs = orig_nregs as i16; }
                let c0: i64 = jf.code_start;
                let c1 = c0 + jf.code_len;
                for k in c0..c1 {
                    let w = es.jit_ops[k];
                    let op = w & 255;
                    if op == 115 || op == 116 {
                        let gmeta = ((w >> 32) as! i32) as i64;
                        let fb = (es.jit_consts[gmeta + 2] & 0xFFFFFFFF) as! i64;
                        es.jit_ops[k] = es.jit_ops[fb];
                    }
                }
            }
            let ic0: i64 = jf.ic_start;
            let ic1: i64 = jf.ic_len;
            for k in ic0..ic1 {
                es.jit_ic[k].obj = -1;
                es.jit_ic[k].prop = -1;
                es.jit_ic[k].off = -1;
                es.jit_ic[k].ver = -1;
                es.jit_ic[k].gc_gen = -1;
                es.jit_ic[k].kind = 0;
                es.jit_ic[k].none_obj = -1;
                es.jit_ic[k].none_last = -1;
                es.jit_ic[k].none_gen = -1;
            }
        }
        es.jit_fns.resize(es.jit_pre_fns);
        es.jit_code.resize(es.jit_pre_code);
        es.jit_ops.resize(es.jit_pre_ops);
        es.jit_bc.resize(es.jit_pre_bc);
        es.jit_consts.resize(es.jit_pre_consts);
        es.jit_f64s.resize(es.jit_pre_f64s);
        es.jit_ic.resize(es.jit_pre_ic);
        es.jit_osr.resize(es.jit_pre_osr);
        es.jit_tmpl_state.resize(es.jit_pre_tmpls);
        let pre_limit = (JIT_FN_BASE + es.jit_pre_fns) as i32;
        for t in es.jit_pre_tmpls {
            if es.jit_tmpl_state[t] >= pre_limit {
                es.jit_tmpl_state[t] = 0;
            }
        }
    } else {
        es.jit_tmpl_state.clear();
        es.jit_fns.clear();
        es.jit_code.clear();
        es.jit_ops.clear();
        es.jit_bc.clear();
        es.jit_consts.clear();
        es.jit_f64s.clear();
        es.jit_ic.clear();
        es.jit_osr.clear();
    }
}

fn jit_realm_arr_plain(es: Es&, r: i64) -> bool {
    if r == 0 {
        return es.objs[P_ARRAY].el_len == 0 && (es.array_proto_ver == es.proto_ver || plain_array_prototypes(es));
    }
    if r < 0 || r >= es.realms.len { return false; }
    let ap = intrinsic_in(es, r, P_ARRAY);
    if ap < 0 || es.objs[ap].el_len != 0 { return false; }
    if r < 64 && jit_rpa_ver[r] == es.proto_ver && (jit_rpa_ap[r] as i64) == ap {
        return jit_rpa_ok[r];
    }
    let op = intrinsic_in(es, r, P_OBJECT);
    let ok = op >= 0 && (es.objs[ap].proto as i64) == op && es.objs[op].proto < 0 &&
             !indexed_properties(es, ap) && !indexed_properties(es, op);
    if ok {
        mark_proto(es, ap);
        mark_proto(es, op);
    }
    if r < 64 {
        jit_rpa_ver[r] = es.proto_ver;
        jit_rpa_ok[r] = ok;
        jit_rpa_ap[r] = ap as i32;
    }
    return ok;
}

// Whether reading behind the end of a string gives undefined: String.prototype
// has no properties named as an index, nor has what it inherits from.
fn jit_realm_str_plain(es: Es&, r: i64, sp: i64, arr_plain: bool) -> bool {
    if r < 0 || r >= 64 { return false; }
    if jit_rps_ver[r] == es.proto_ver { return jit_rps_ok[r]; }
    var ok = arr_plain && sp >= 0 && (es.objs[sp].proto as i64) == intrinsic_in(es, r, P_OBJECT);
    if ok {
        // What is not taken from the stock yet has no such name.
        var p: i64 = es.objs[sp].first;
        while ok && p >= 0 {
            let key = es.props[p].key;
            if !key_is_sym(key) && str_index(es, key) >= 0 { ok = false; }
            p = es.props[p].next;
        }
        mark_proto(es, sp);
    }
    jit_rps_ver[r] = es.proto_ver;
    jit_rps_ok[r] = ok;
    return ok;
}

fn jit_ascii_char_atom(es: Es&, ch: i64) -> i32 {
    if jit_ascii_gen != jit_g_gc_gen {
        for k in 128 { jit_ascii_str[k] = -1; }
        jit_ascii_gen = jit_g_gc_gen;
    }
    let ca = jit_ascii_str[ch] as i64;
    if ca >= 0 && ca < es.strs.len && (es.strs[ca].atom as i64) == ca && es.strs[ca].len == 1 && (es.units[es.strs[ca].start] as i64) == ch {
        return ca as i32;
    }
    var u: u16[1] = [ch as! u16];
    let a = atom_units(es, u[..]) as i32;
    jit_ascii_str[ch] = a;
    return a;
}

fn jit_sync_state(es: Es&) {
    if es.jit_script_gen != jit_g_script_gen {
        if es.jit_fp == 0 { jit_reset_all(es); }
        es.jit_script_gen = jit_g_script_gen;
        jit_g_cut_tmpl = -1;
    } else if jit_g_cut_tmpl >= 0 {
        let cut = jit_g_cut_tmpl;
        if es.jit_tmpl_state.len > cut { es.jit_tmpl_state.resize(cut); }
        if es.jit_fp == 0 && es.jit_ops.len > JIT_MAX_CODE { jit_reset_all(es); }
        jit_g_cut_tmpl = -1;
    }
    es.jit_gc_gen = jit_g_gc_gen;
}

// ---------------------------------------------------------------------------
// Bytecode Decoder Helpers

fn jit_bc_arity(op: i64) -> i64 {
    match op {
        OP_NOP, OP_UNDEF, OP_NULL, OP_TRUE, OP_FALSE, OP_POP, OP_DUP, OP_DUP2, OP_DUP3, OP_SWAP, OP_ROT3, OP_ROT4, OP_ROT5,
        OP_GET_ELEM, OP_SET_ELEM, OP_SET_ELEM_POP, OP_GET_ELEM_KEEP, OP_DEL_ELEM, OP_DEFINE_ELEM,
        OP_NEW_OBJECT, OP_NEW_ARRAY, OP_ARRAY_PUSH, OP_ARRAY_HOLE, OP_ARRAY_SPREAD, OP_SPREAD_OBJ, OP_THIS_GLOBAL,
        OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD, OP_EXP, OP_INSTANCEOF, OP_IN,
        OP_LT, OP_GT, OP_LE, OP_GE, OP_SEQ, OP_SNE, OP_EQ, OP_NE,
        OP_SHL, OP_SAR, OP_SHR, OP_BAND, OP_BOR, OP_BXOR,
        OP_NEG, OP_TO_NUMERIC, OP_PLUS, OP_TYPEOF, OP_INC, OP_DEC,
        OP_TO_STRING, OP_NOT, OP_BNOT, OP_CHECK_OBJ, OP_TO_OBJECT, OP_TO_KEY, OP_FOR_IN,
        OP_GET_ITER, OP_ITER_VALUE, OP_ITER_REST, OP_ITER_CLOSE,
        OP_TRY_POP, OP_CLOSE_THROW, OP_RETHROW, OP_SAVE_COMPLETION, OP_SET_RET, OP_RETURN_RET,
        OP_POP_ENV, OP_DROP_ENV, OP_COPY_ENV, OP_INIT_FIELDS, OP_SET_FN_NAME,
        OP_SET_HOME_OBJ, OP_SET_HOME_OBJ_K, OP_SET_PROTO_LIT, OP_CALL_SPREAD,
        OP_GET_SUPER, OP_SET_SUPER, OP_CLASS_STATIC_BLOCK,
        OP_SUPER_CALL_SPREAD, OP_DEFAULT_SUPER,
        OP_RETURN, OP_RET_UNDEF, OP_THROW, OP_COMPLETION => { return 0; },

        OP_CONST, OP_STR, OP_GET_LOCAL, OP_SET_LOCAL, OP_SET_LOCAL_POP,
        OP_INC_LOCAL, OP_DEC_LOCAL, OP_PICK, OP_CLOSURE, OP_ARG, OP_REST_ARGS, OP_COPY_REST, OP_PUSH_ENV,
        OP_GET_GLOBAL, OP_GET_GLOBAL_CALL, OP_TYPEOF_GLOBAL,
        OP_GET_PROP, OP_GET_METHOD, OP_SET_PROP, OP_SET_PROP_POP, OP_GET_PROP_KEEP, OP_DEL_PROP,
        OP_DEFINE_FIELD, OP_CONCAT, OP_CALL, OP_NEW, OP_SUPER_CALL, OP_CLASS_FIELD,
        OP_JMP, OP_JF, OP_JT, OP_JF_KEEP, OP_JT_KEEP, OP_JNN_KEEP, OP_FOR_IN_NEXT,
        OP_ITER_STEP, OP_TRY_PUSH, OP_CATCH_PUSH, OP_LOOP_CATCH,
        OP_THROW_CONST, OP_THROW_TDZ,
        OP_REDUCE, OP_REDUCE_RESULT => { return 1; },

        OP_GET_LOCAL_PROP, OP_GET_LOCAL_METHOD, OP_GET_LOCAL_ELEM, OP_SET_LOCAL_ELEM_POP,
        OP_ADD_LOCAL_LOCAL, OP_SUB_LOCAL_LOCAL, OP_ADD_PROP_POP,
        OP_GET_VAR, OP_SET_VAR, OP_INIT_THIS, OP_SET_GLOBAL, OP_REGEX, OP_JNULLISH,
        OP_DEFINE_ACCESSOR, OP_CLASS_METHOD => { return 2; },

        OP_LT_LOCAL_JF, OP_LE_LOCAL_JF, OP_LT_LEN_JF, OP_LT_IMM_JF, OP_GT_IMM_JF,
        OP_STEP, OP_GET_VAR_CHK, OP_CLASS, OP_ARG_MAP, OP_ARG_LOAD, OP_ARG_SYNC => { return 3; },

        OP_SCAN, OP_SCAN_RESULT => { return 4; },

        _ => { return -1; },
    }
}

fn jit_bc_pop_push(op: i64, a0: i64) -> i64, i64 {
    match op {
        OP_NOP, OP_INC_LOCAL, OP_DEC_LOCAL, OP_ADD_LOCAL_LOCAL, OP_SUB_LOCAL_LOCAL,
        OP_LT_LOCAL_JF, OP_LE_LOCAL_JF, OP_LT_LEN_JF, OP_LT_IMM_JF, OP_GT_IMM_JF,
        OP_JMP, OP_STEP, OP_REDUCE, OP_REDUCE_RESULT, OP_SCAN, OP_SCAN_RESULT,
        OP_TRY_POP, OP_LOOP_CATCH, OP_RET_UNDEF, OP_RETURN_RET,
        OP_PUSH_ENV, OP_POP_ENV, OP_DROP_ENV, OP_COPY_ENV,
        OP_THROW_CONST, OP_THROW_TDZ, OP_ARG_MAP, OP_DEFAULT_SUPER => { return 0, 0; },

        OP_UNDEF, OP_NULL, OP_TRUE, OP_FALSE, OP_CONST, OP_STR, OP_REGEX, OP_THIS_GLOBAL,
        OP_CLOSURE, OP_SAVE_COMPLETION, OP_ARG, OP_REST_ARGS,
        OP_GET_LOCAL, OP_GET_LOCAL_PROP, OP_GET_LOCAL_ELEM,
        OP_GET_VAR, OP_GET_VAR_CHK, OP_GET_GLOBAL, OP_TYPEOF_GLOBAL,
        OP_NEW_OBJECT, OP_NEW_ARRAY => { return 0, 1; },

        OP_GET_LOCAL_METHOD, OP_GET_GLOBAL_CALL => { return 0, 2; },

        OP_POP, OP_SET_LOCAL_POP, OP_SET_LOCAL_ELEM_POP, OP_ADD_PROP_POP,
        OP_JF, OP_JT, OP_RETURN, OP_THROW, OP_RETHROW, OP_COMPLETION, OP_SET_RET => { return 1, 0; },

        OP_SET_LOCAL, OP_SET_VAR, OP_INIT_THIS, OP_SET_GLOBAL, OP_GET_PROP, OP_DEL_PROP,
        OP_NEG, OP_TO_NUMERIC, OP_PLUS, OP_TYPEOF, OP_INC, OP_DEC,
        OP_TO_STRING, OP_NOT, OP_BNOT, OP_CHECK_OBJ, OP_TO_OBJECT, OP_TO_KEY,
        OP_FOR_IN, OP_ARRAY_HOLE, OP_ARG_LOAD, OP_ARG_SYNC => { return 1, 1; },

        OP_DUP, OP_GET_METHOD, OP_GET_PROP_KEEP, OP_GET_ITER => { return 1, 2; },

        OP_DUP2 => { return 2, 4; },
        OP_SET_FN_NAME, OP_SET_HOME_OBJ => { return 2, 2; },
        OP_SET_HOME_OBJ_K => { return 3, 3; },
        OP_INIT_FIELDS => { return 2, 0; },
        OP_DUP3 => { return 3, 6; },
        OP_SWAP => { return 2, 2; },
        OP_ROT3 => { return 3, 3; },
        OP_ROT4 => { return 4, 4; },
        OP_ROT5 => { return 5, 5; },

        OP_SET_PROP_POP, OP_ITER_CLOSE => { return 2, 0; },
        OP_SET_PROP, OP_GET_ELEM, OP_DEL_ELEM, OP_DEFINE_FIELD, OP_ARRAY_PUSH, OP_ARRAY_SPREAD, OP_SPREAD_OBJ, OP_SET_PROTO_LIT,
        OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD, OP_EXP, OP_INSTANCEOF, OP_IN,
        OP_LT, OP_GT, OP_LE, OP_GE, OP_SEQ, OP_SNE, OP_EQ, OP_NE,
        OP_SHL, OP_SAR, OP_SHR, OP_BAND, OP_BOR, OP_BXOR => { return 2, 1; },

        OP_GET_ELEM_KEEP => { return 2, 2; },
        OP_SET_ELEM_POP, OP_CLOSE_THROW => { return 3, 0; },
        OP_SET_ELEM, OP_DEFINE_ELEM, OP_DEFINE_ACCESSOR, OP_CALL_SPREAD, OP_SUPER_CALL_SPREAD, OP_GET_SUPER => { return 3, 1; },
        OP_CLASS_STATIC_BLOCK => { return 3, 2; },
        OP_SET_SUPER => { return 4, 1; },
        OP_CLASS_METHOD, OP_CLASS_FIELD => { return 4, 2; },

        OP_CONCAT => { return a0, 1; },
        OP_COPY_REST => { return a0 + 1, 1; },
        OP_CALL, OP_SUPER_CALL => { return a0 + 2, 1; },
        OP_NEW => { return a0 + 1, 1; },

        OP_JF_KEEP, OP_JT_KEEP, OP_JNN_KEEP => { return 1, 0; },
        _ => { return 0, 0; },
    }
}

// ---------------------------------------------------------------------------
// Compiler: Bytecode -> Packed 64-bit Register-IR

const SK_REG: i8 = 0;    // materialized in canonical temp register `nslots + slot`
const SK_LOC: i8 = 1;    // alias of local register `val` (< nslots)
const SK_F64: i8 = 2;    // f64 constant at es.jit_f64s[val]
const SK_U64: i8 = 3;    // packed u64 constant at es.jit_consts[val]
const SK_UNDEF: i8 = 4;  // literal undefined (PV_UNDEF)
const SK_GLOB: i8 = 5;   // deferred global call target (ic_idx in val)

struct JSlot { kind: i8 = 0, val: i32 = 0 }
struct BcIns { op: i16 = 0, off: i32 = 0, a0: i32 = 0, a1: i32 = 0, a2: i32 = 0, a3: i32 = 0 }

fn jit_add_f64(es: Es&, v: f64) -> i32 {
    let idx = es.jit_f64s.len;
    es.jit_f64s.push(v);
    return idx as i32;
}
fn jit_add_u64(es: Es&, u: u64) -> i32 {
    let idx = es.jit_consts.len;
    es.jit_consts.push(u);
    return idx as i32;
}
fn jit_add_ic(es: Es&, key: i64) -> i32 {
    let idx = es.jit_ic.len;
    es.jit_ic.push(JIC { key: key as i32 });
    return idx as i32;
}

fn jit_emit(es: Es&, op: u16, a: i64, b: i64, c: i64, aux: i64, bc: i64) -> i64 {
    let idx = es.jit_code.len;
    es.jit_code.push(JInst {
        op: op, a: a as i16, b: b as i16, c: c as i16, aux: aux as i32, bc: bc as i32,
    });
    return idx;
}

fn jit_read_slot(es: Es&, s: JSlot, fallback_reg: i64, bc: i64) -> i64 {
    if s.kind == SK_REG || s.kind == SK_LOC { return s.val as i64; }
    if s.kind == SK_GLOB {
        jit_emit(es, JOP_GET_GLOBAL_IC, fallback_reg, 0, 0, s.val, bc);
        return fallback_reg;
    }
    if s.kind == SK_UNDEF {
        let ci = jit_add_u64(es, PV_UNDEF);
        jit_emit(es, JOP_CONST, fallback_reg, 0, 0, ci, bc);
        return fallback_reg;
    }
    if s.kind == SK_F64 {
        let ci = jit_add_u64(es, val_pack_num(es.jit_f64s[s.val]));
        jit_emit(es, JOP_CONST, fallback_reg, 0, 0, ci, bc);
        return fallback_reg;
    }
    jit_emit(es, JOP_CONST, fallback_reg, 0, 0, s.val, bc);
    return fallback_reg;
}

fn jit_flush_one(es: Es&, st: JSlot[:], si: i64, nslots: i64, bc: i64) {
    let dst = nslots + si;
    let s = st[si];
    if s.kind == SK_REG && (s.val as i64) == dst { return; }
    if s.kind == SK_REG || s.kind == SK_LOC {
        jit_emit(es, JOP_MOV, dst, s.val as i64, 0, 0, bc);
    } else if s.kind == SK_GLOB {
        jit_emit(es, JOP_GET_GLOBAL_IC, dst, 0, 0, s.val, bc);
    } else if s.kind == SK_UNDEF {
        let ci = jit_add_u64(es, PV_UNDEF);
        jit_emit(es, JOP_CONST, dst, 0, 0, ci, bc);
    } else if s.kind == SK_F64 {
        let ci = jit_add_u64(es, val_pack_num(es.jit_f64s[s.val]));
        jit_emit(es, JOP_CONST, dst, 0, 0, ci, bc);
    } else {
        jit_emit(es, JOP_CONST, dst, 0, 0, s.val, bc);
    }
    st[si] = JSlot { kind: SK_REG, val: dst as i32 };
}

fn jit_flush_local(es: Es&, st: JSlot[:], sp: i64, loc: i64, nslots: i64, bc: i64) {
    for i in sp {
        if st[i].kind == SK_LOC && (st[i].val as i64) == loc {
            jit_flush_one(es, st, i, nslots, bc);
        }
    }
}

fn jit_flush_globals(es: Es&, st: JSlot[:], sp: i64, nslots: i64, bc: i64) {
    for i in sp {
        if st[i].kind == SK_GLOB { jit_flush_one(es, st, i, nslots, bc); }
    }
}

fn jit_flush_all(es: Es&, st: JSlot[:], sp: i64, nslots: i64, bc: i64) {
    for i in sp { jit_flush_one(es, st, i, nslots, bc); }
}

fn jit_slot_as_u64_const(es: Es&, s: JSlot) -> i32 {
    if s.kind == SK_U64 { return s.val; }
    if s.kind == SK_UNDEF { return jit_add_u64(es, PV_UNDEF); }
    if s.kind == SK_F64 { return jit_add_u64(es, val_pack_num(es.jit_f64s[s.val])); }
    return -1;
}

fn jit_bin_rr_op(op: i64) -> u16 {
    match op {
        OP_ADD => { return JOP_ADD_RR; }, OP_SUB => { return JOP_SUB_RR; },
        OP_MUL => { return JOP_MUL_RR; }, OP_DIV => { return JOP_DIV_RR; },
        OP_MOD => { return JOP_MOD_RR; }, OP_BAND => { return JOP_BAND_RR; },
        OP_BOR => { return JOP_BOR_RR; }, OP_BXOR => { return JOP_BXOR_RR; },
        OP_SHL => { return JOP_SHL_RR; }, OP_SAR => { return JOP_SAR_RR; },
        OP_SHR => { return JOP_SHR_RR; }, _ => { return JOP_NOP; },
    }
}

fn jit_bin_ri_op(op: i64) -> u16 {
    match op {
        OP_ADD => { return JOP_ADD_RI; }, OP_SUB => { return JOP_SUB_RI; },
        OP_MUL => { return JOP_MUL_RI; }, OP_DIV => { return JOP_DIV_RI; },
        OP_MOD => { return JOP_MOD_RI; }, OP_BAND => { return JOP_BAND_RI; },
        OP_BOR => { return JOP_BOR_RI; }, OP_BXOR => { return JOP_BXOR_RI; },
        OP_SHL => { return JOP_SHL_RI; }, OP_SAR => { return JOP_SAR_RI; },
        OP_SHR => { return JOP_SHR_RI; }, _ => { return JOP_NOP; },
    }
}

fn jit_cmp_rr_jf_op(op: i64) -> u16 {
    match op {
        OP_LT => { return JOP_LT_RR_JF; }, OP_LE => { return JOP_LE_RR_JF; },
        OP_GT => { return JOP_GT_RR_JF; }, OP_GE => { return JOP_GE_RR_JF; },
        OP_SEQ => { return JOP_SEQ_RR_JF; }, OP_SNE => { return JOP_SNE_RR_JF; },
        _ => { return JOP_NOP; },
    }
}

fn jit_cmp_ri_jf_op(op: i64) -> u16 {
    match op {
        OP_LT => { return JOP_LT_RI_JF; }, OP_LE => { return JOP_LE_RI_JF; },
        OP_GT => { return JOP_GT_RI_JF; }, OP_GE => { return JOP_GE_RI_JF; },
        _ => { return JOP_NOP; },
    }
}

// 30-bit mask of external env hop distances accessed by child template `ct` (and nested closures).
// Bit (hops - 1) is set iff `ct` accesses external hop distance `hops` (1 <= hops <= 30).
// Returns 0 if strictly pure (zero outer captures), >0 for exact hop mask, or -1 if unknown/unsafe.
recursive fn jit_child_ext_mask(es: const Es&, ct: i64, depth: i64) -> i64 {
    if ct < 0 || ct >= es.tmpls.len { return -1; }
    let tm = es.tmpls[ct];
    let clen: i64 = tm.code_len;
    if clen <= 0 || clen > JIT_MAX_BC { return -1; }
    let cstart: i64 = tm.code_start;
    var p: i64 = 0;
    var mask: i64 = 0;
    var has_push_env = false;
    var any_sub = false;
    while p < clen {
        let op = es.code[cstart + p] as i64;
        var ar = jit_bc_arity(op);
        if ar < 0 {
            if op == OP_DEFAULT_SUPER || op == OP_SUPER_CALL_SPREAD || op == OP_NEW_SPREAD { ar = 0; }
            else if op == OP_SUPER_CALL { ar = 1; }
            else if op == OP_INIT_THIS { ar = 2; }
        }
        if ar < 0 || p + 1 + ar > clen { return -1; }
        if op == OP_PUSH_ENV {
            has_push_env = true;
        } else if op == OP_GET_VAR || op == OP_SET_VAR || op == OP_GET_VAR_CHK || op == OP_STEP ||
                  op == OP_ARG_LOAD || op == OP_ARG_SYNC || op == OP_INIT_THIS {
            let hops = code_operand(es, cstart + p + 1);
            if hops > 0 {
                if has_push_env || hops > 30 { return -1; }
                mask = mask | (1 << (hops - 1));
            }
        } else if op == OP_CLOSURE || op == OP_CLASS {
            if depth >= 3 { return -1; }
            let sub = jit_child_ext_mask(es, code_operand(es, cstart + p + 1), depth + 1);
            if sub < 0 { return -1; }
            if sub != 0 {
                any_sub = true;
                if has_push_env { return -1; }
                mask = mask | (sub >> 1);
            }
        }
        p += 1 + ar;
    }
    if has_push_env && (mask != 0 || any_sub) { return -1; }
    return mask;
}

fn jit_compile(es: Es&, t: i64) -> i64 {
    if t < 0 || t >= es.tmpls.len { return -1; }
    let tmpl = es.tmpls[t];
    let flags: i64 = tmpl.flags;
    if (flags & (TF_GEN | TF_ASYNC | TF_HAS_FIELDS)) != 0 { return -1; }
    let clen: i64 = tmpl.code_len;
    let orig_nslots: i64 = tmpl.nslots;
    if clen <= 0 || clen > JIT_MAX_BC || orig_nslots < 0 || orig_nslots > JIT_MAX_REGS - 32 { return -1; }
    if tmpl.args_slot >= orig_nslots { return -1; }
    if es.jit_ops.len > JIT_MAX_CODE { return -1; }

    let cstart: i64 = tmpl.code_start;
    let ins = jc_ins[..];
    var nins: i64 = 0;
    let off_to_idx = jc_off[..];
    for k in clen + 1 { off_to_idx[k] = -1; }
    var uses_this = false;
    var uses_other_pseudo = tmpl.args_slot >= 0;
    var has_self_slot = tmpl.self_slot >= 0;
    var has_scan_reduce = false;
    var has_try = false;
    var has_block_env = false;
    var has_own_env = false;
    var max_arg_idx: i64 = -1;
    var rest_idx: i64 = -1;
    let s_this: i32 = tmpl.this_slot as i32;
    let s_nt: i32 = tmpl.newtarget_slot as i32;
    let s_home: i32 = tmpl.home_slot as i32;
    let s_func: i32 = tmpl.func_slot as i32;

    // Pass 1a: Decode & validate arities / non-env operands.
    var p: i64 = 0;
    while p < clen {
        let op = es.code[cstart + p] as i64;
        let ar = jit_bc_arity(op);
        if ar < 0 || p + 1 + ar > clen || nins >= 4096 { return -1; }
        let idx = nins;
        off_to_idx[p] = idx as i32;
        var bi = BcIns { op: op as i16, off: p as i32 };
        if ar >= 1 { bi.a0 = code_operand(es, cstart + p + 1) as i32; }
        if ar >= 2 { bi.a1 = code_operand(es, cstart + p + 2) as i32; }
        if ar >= 3 { bi.a2 = code_operand(es, cstart + p + 3) as i32; }
        if ar >= 4 { bi.a3 = code_operand(es, cstart + p + 4) as i32; }
        if op == OP_CALL && (bi.a0 < 0 || bi.a0 > 32) { return -1; }
        if (op == OP_NEW || op == OP_SUPER_CALL) && (bi.a0 < 0 || bi.a0 > 16) { return -1; }
        if op == OP_CONCAT && (bi.a0 < 2 || bi.a0 > 32) { return -1; }
        if op == OP_COPY_REST && (bi.a0 < 0 || bi.a0 > 16) { return -1; }
        if op == OP_ARG {
            if bi.a0 < 0 || bi.a0 > 32 || tmpl.param_start >= 0 { return -1; }
            if (bi.a0 as i64) > max_arg_idx { max_arg_idx = bi.a0 as i64; }
        }
        if op == OP_REST_ARGS {
            if bi.a0 < 0 || bi.a0 > 32 || tmpl.param_start >= 0 || rest_idx >= 0 { return -1; }
            rest_idx = bi.a0 as i64;
            uses_other_pseudo = true;
        }
        if (op == OP_GET_VAR || op == OP_SET_VAR || op == OP_GET_VAR_CHK || op == OP_INIT_THIS || op == OP_ARG_LOAD || op == OP_ARG_SYNC) && bi.a0 > 250 { return -1; }
        if op == OP_CLOSURE {
            bi.a1 = jit_child_ext_mask(es, bi.a0 as i64, 0) as i32;
        }
        if op == OP_CLASS {
            bi.a3 = jit_child_ext_mask(es, bi.a0 as i64, 0) as i32;
        }
        if op == OP_REDUCE || op == OP_REDUCE_RESULT || op == OP_SCAN || op == OP_SCAN_RESULT { has_scan_reduce = true; }
        if op == OP_TRY_PUSH || op == OP_CATCH_PUSH { has_try = true; }
        if op == OP_PUSH_ENV { has_block_env = true; }
        ins[nins] = bi;
        nins += 1;
        p += 1 + ar;
    }
    if nins == 0 { return -1; }
    let arg_base_slot = orig_nslots;
    let arg_count = if max_arg_idx >= 0 { max_arg_idx + 1 } else { 0 };
    let rest_slot = if rest_idx >= 0 { orig_nslots + arg_count } else { -1 };
    let nslots_base = orig_nslots + arg_count + (if rest_idx >= 0 { 1 } else { 0 });
    if nslots_base > JIT_MAX_REGS - 32 { return -1; }

    // Pass 1b: Stack depth analysis, target discovery, and virtual block-env flattening!
    let depth = jc_depth[..];
    let is_target = jc_tgt[..];
    let is_loop_head = jc_lh[..];
    let q = jc_q[..];
    let edepth = jc_edepth[..];
    let ebase = jc_ebase[..];
    let esize = jc_esize[..];
    for k in nins { depth[k] = -1; edepth[k] = -1; is_target[k] = false; is_loop_head[k] = false; }
    depth[0] = 0;
    edepth[0] = 0;
    is_target[0] = true;
    var qt: i64 = 1;
    var qh: i64 = 0;
    var max_depth: i64 = 0;
    var max_vslot: i64 = nslots_base;
    while qh < qt {
        let i = q[qh] as i64;
        qh += 1;
        let d = depth[i] as i64;
        if d > max_depth { max_depth = d; }
        let ed = edepth[i] as i64;
        let eb_off = i * 8;
        let cur_top = if ed > 0 { (ebase[eb_off + ed - 1] as i64) + (esize[eb_off + ed - 1] as i64) } else { nslots_base };
        var bi = ins[i];
        let op: i64 = bi.op;

        // Validate & flatten local/var operands relative to virtual block env stack!
        if op == OP_GET_LOCAL || op == OP_SET_LOCAL || op == OP_SET_LOCAL_POP ||
           op == OP_INC_LOCAL || op == OP_DEC_LOCAL || op == OP_GET_LOCAL_PROP ||
           op == OP_GET_LOCAL_METHOD || op == OP_ADD_PROP_POP || op == OP_LT_IMM_JF || op == OP_GT_IMM_JF {
            let s0: i64 = bi.a0;
            if ed == 0 {
                if s0 < 0 || s0 >= orig_nslots { return -1; }
                if bi.a0 == s_this { uses_this = true; }
                if bi.a0 == s_nt || bi.a0 == s_home || bi.a0 == s_func { uses_other_pseudo = true; }
            } else {
                if s0 < 0 || s0 >= (esize[eb_off + ed - 1] as i64) { return -1; }
                bi.a0 = ((ebase[eb_off + ed - 1] as i64) + s0) as i32;
                ins[i] = bi;
            }
        } else if op == OP_GET_LOCAL_ELEM || op == OP_SET_LOCAL_ELEM_POP ||
                  op == OP_ADD_LOCAL_LOCAL || op == OP_SUB_LOCAL_LOCAL ||
                  op == OP_LT_LOCAL_JF || op == OP_LE_LOCAL_JF || op == OP_LT_LEN_JF {
            let s0: i64 = bi.a0;
            let s1: i64 = bi.a1;
            if ed == 0 {
                if s0 < 0 || s0 >= orig_nslots || s1 < 0 || s1 >= orig_nslots { return -1; }
                if bi.a0 == s_this || bi.a1 == s_this { uses_this = true; }
                if bi.a0 == s_nt || bi.a0 == s_home || bi.a0 == s_func ||
                   bi.a1 == s_nt || bi.a1 == s_home || bi.a1 == s_func { uses_other_pseudo = true; }
            } else {
                let bsz = esize[eb_off + ed - 1] as i64;
                let bb = ebase[eb_off + ed - 1] as i64;
                if s0 < 0 || s0 >= bsz || s1 < 0 || s1 >= bsz { return -1; }
                bi.a0 = (bb + s0) as i32;
                bi.a1 = (bb + s1) as i32;
                ins[i] = bi;
            }
        } else if op == OP_STEP {
            let hops: i64 = bi.a0;
            let s1: i64 = bi.a1;
            if hops < ed {
                let blk = ed - 1 - hops;
                if s1 < 0 || s1 >= (esize[eb_off + blk] as i64) { return -1; }
                bi.a0 = 0;
                bi.a1 = ((ebase[eb_off + blk] as i64) + s1) as i32;
                ins[i] = bi;
            } else if hops == ed {
                if s1 < 0 || s1 >= orig_nslots { return -1; }
                if bi.a1 == s_this { uses_this = true; }
                if bi.a1 == s_nt || bi.a1 == s_home || bi.a1 == s_func { uses_other_pseudo = true; }
                if ed > 0 { bi.a0 = 0; ins[i] = bi; }
            } else {
                return -1;
            }
        } else if op == OP_GET_VAR || op == OP_SET_VAR || op == OP_GET_VAR_CHK || op == OP_INIT_THIS || op == OP_ARG_LOAD || op == OP_ARG_SYNC {
            let hops: i64 = bi.a0;
            let slot: i64 = bi.a1;
            if (op == OP_ARG_LOAD || op == OP_ARG_SYNC) && (bi.a2 < 0 || bi.a2 >= 32) { return -1; }
            if hops < ed {
                let blk = ed - 1 - hops;
                if slot < 0 || slot >= (esize[eb_off + blk] as i64) { return -1; }
                bi.a0 = 0;
                bi.a1 = ((ebase[eb_off + blk] as i64) + slot) as i32;
                ins[i] = bi;
            } else if hops == ed {
                if slot < 0 || slot >= orig_nslots { return -1; }
                if bi.a1 == s_this { uses_this = true; }
                if bi.a1 == s_nt || bi.a1 == s_home || bi.a1 == s_func { uses_other_pseudo = true; }
                bi.a0 = 0;
                ins[i] = bi;
            } else {
                let nh = hops - ed;
                if nh > 255 { return -1; }
                bi.a0 = nh as i32;
                ins[i] = bi;
            }
        } else if op == OP_DEFAULT_SUPER {
            uses_this = true;
            uses_other_pseudo = true;
        } else if op == OP_SUPER_CALL || op == OP_SUPER_CALL_SPREAD {
            uses_other_pseudo = true;
        } else if op == OP_ARG_MAP {
            if ed != 0 || bi.a0 < 0 || bi.a0 >= orig_nslots || bi.a1 < 0 || bi.a1 >= orig_nslots { return -1; }
            uses_other_pseudo = true;
        } else if op == OP_REST_ARGS {
            if ed > 0 { return -1; }
        } else if op == OP_CLOSURE {
            let m: i64 = bi.a1;
            if m < 0 {
                if ed > 0 { return -1; }
                has_own_env = true;
            } else if m > 0 {
                let block_bits = (1 << ed) - 1;
                if (m & block_bits) != 0 { return -1; }
                if (m & (1 << ed)) != 0 { has_own_env = true; }
            }
        } else if op == OP_CLASS {
            let m: i64 = bi.a3;
            if m < 0 {
                if ed > 0 { return -1; }
                has_own_env = true;
            } else if m > 0 {
                let block_bits = (1 << ed) - 1;
                if (m & block_bits) != 0 { return -1; }
                if (m & (1 << ed)) != 0 { has_own_env = true; }
            }
        }

        var tgt_off: i64 = -1;
        var tgt_d: i64 = d;
        var fall: bool = true;
        var next_d: i64 = d;
        var next_ed: i64 = ed;
        var push_base: i64 = 0;
        var push_n: i64 = 0;
        var is_push_env = false;

        if op == OP_PUSH_ENV {
            let n: i64 = bi.a0;
            if n < 0 || ed >= 8 || cur_top + n > JIT_MAX_REGS - 32 { return -1; }
            bi.a1 = cur_top as i32;
            ins[i] = bi;
            push_base = cur_top;
            push_n = n;
            is_push_env = true;
            next_ed = ed + 1;
            if cur_top + n > max_vslot { max_vslot = cur_top + n; }
        } else if op == OP_POP_ENV || op == OP_DROP_ENV {
            if ed <= 0 { return -1; }
            next_ed = ed - 1;
        } else if op == OP_JF_KEEP || op == OP_JT_KEEP || op == OP_JNN_KEEP {
            if d < 1 { return -1; }
            tgt_off = bi.a0; tgt_d = d; next_d = d - 1;
        } else if op == OP_JNULLISH {
            let extra: i64 = bi.a0;
            if extra < 0 || d < extra + 1 { return -1; }
            tgt_off = bi.a1; tgt_d = d - extra; next_d = d;
        } else if op == OP_CLASS {
            let npop: i64 = if bi.a1 != 0 { 1 } else { 0 };
            if d < npop { return -1; }
            next_d = d - npop + 2;
            if next_d > max_depth { max_depth = next_d; }
        } else if op == OP_FOR_IN_NEXT {
            if d < 1 { return -1; }
            tgt_off = bi.a0; tgt_d = d; next_d = d + 1;
            if next_d > max_depth { max_depth = next_d; }
        } else if op == OP_ITER_STEP {
            if d < 2 { return -1; }
            tgt_off = bi.a0; tgt_d = d; next_d = d + 1;
            if next_d > max_depth { max_depth = next_d; }
        } else if op == OP_ITER_VALUE || op == OP_ITER_REST {
            if d < 2 { return -1; }
            next_d = d + 1;
            if next_d > max_depth { max_depth = next_d; }
        } else if op == OP_TRY_PUSH || op == OP_CATCH_PUSH {
            tgt_off = bi.a0; tgt_d = d + 1; next_d = d;
            if tgt_d > max_depth { max_depth = tgt_d; }
        } else if op == OP_PICK {
            let n: i64 = bi.a0;
            if n < 0 || d < n + 1 { return -1; }
            next_d = d + 1;
            if next_d > max_depth { max_depth = next_d; }
        } else if op == OP_JMP {
            tgt_off = bi.a0; tgt_d = d; fall = false;
        } else if op == OP_JF || op == OP_JT {
            if d < 1 { return -1; }
            tgt_off = bi.a0; tgt_d = d - 1; next_d = d - 1;
        } else if op == OP_LT_LOCAL_JF || op == OP_LE_LOCAL_JF || op == OP_LT_LEN_JF ||
                  op == OP_LT_IMM_JF || op == OP_GT_IMM_JF {
            tgt_off = bi.a2; tgt_d = d; next_d = d;
        } else if op == OP_STEP {
            let skip: i64 = bi.a2;
            let abs_skip = if skip >= 0 { skip } else { -skip };
            tgt_off = (bi.off as i64) + 4 + abs_skip;
            tgt_d = d; next_d = d;
        } else if op == OP_REDUCE || op == OP_REDUCE_RESULT {
            if ed > 0 || has_own_env || bi.a0 < 0 || bi.a0 >= es.reductions.len { return -1; }
            tgt_off = es.reductions[bi.a0].top; tgt_d = d; fall = false;
        } else if op == OP_SCAN || op == OP_SCAN_RESULT {
            if ed > 0 || has_own_env { return -1; }
            tgt_off = bi.a0; tgt_d = d;
            let ex_off: i64 = bi.a3;
            if ex_off < 0 || ex_off >= clen || off_to_idx[ex_off] < 0 { return -1; }
            let ex_i = off_to_idx[ex_off] as i64;
            is_target[ex_i] = true;
            if depth[ex_i] < 0 { depth[ex_i] = d as i32; edepth[ex_i] = 0; q[qt] = ex_i as i32; qt += 1; }
            else if (depth[ex_i] as i64) != d || edepth[ex_i] != 0 { return -1; }
            if bi.a1 != SCAN_FILL {
                let bd_off: i64 = bi.a2;
                if bd_off < 0 || bd_off >= clen || off_to_idx[bd_off] < 0 { return -1; }
                let bd_i = off_to_idx[bd_off] as i64;
                is_target[bd_i] = true;
                if depth[bd_i] < 0 { depth[bd_i] = d as i32; edepth[bd_i] = 0; q[qt] = bd_i as i32; qt += 1; }
                else if (depth[bd_i] as i64) != d || edepth[bd_i] != 0 { return -1; }
            }
            fall = false;
        } else if op == OP_RETURN || op == OP_RET_UNDEF || op == OP_RETURN_RET || op == OP_THROW || op == OP_CLOSE_THROW || op == OP_RETHROW || op == OP_THROW_CONST || op == OP_THROW_TDZ {
            let npop, _ = jit_bc_pop_push(op, bi.a0);
            if d < npop { return -1; }
            fall = false;
        } else {
            let npop, npush = jit_bc_pop_push(op, bi.a0);
            if d < npop { return -1; }
            next_d = d - npop + npush;
            if next_d > max_depth { max_depth = next_d; }
        }

        if tgt_off >= 0 {
            if tgt_off >= clen || off_to_idx[tgt_off] < 0 { return -1; }
            let ti = off_to_idx[tgt_off] as i64;
            let tb = ti * 8;
            is_target[ti] = true;
            if ti <= i { is_loop_head[ti] = true; }
            if depth[ti] < 0 {
                depth[ti] = tgt_d as i32;
                edepth[ti] = ed as i8;
                for k in ed { ebase[tb + k] = ebase[eb_off + k]; esize[tb + k] = esize[eb_off + k]; }
                q[qt] = ti as i32; qt += 1;
            } else {
                if (depth[ti] as i64) != tgt_d || (edepth[ti] as i64) != ed { return -1; }
                for k in ed {
                    if ebase[tb + k] != ebase[eb_off + k] || esize[tb + k] != esize[eb_off + k] { return -1; }
                }
            }
        }
        if fall {
            if i + 1 >= nins { return -1; }
            let ni = i + 1;
            let nb = ni * 8;
            if depth[ni] < 0 {
                depth[ni] = next_d as i32;
                edepth[ni] = next_ed as i8;
                let copy_n = if is_push_env { ed } else { next_ed };
                for k in copy_n { ebase[nb + k] = ebase[eb_off + k]; esize[nb + k] = esize[eb_off + k]; }
                if is_push_env { ebase[nb + ed] = push_base as i16; esize[nb + ed] = push_n as i16; }
                q[qt] = ni as i32; qt += 1;
            } else {
                if (depth[ni] as i64) != next_d || (edepth[ni] as i64) != next_ed { return -1; }
                let cmp_n = if is_push_env { ed } else { next_ed };
                for k in cmp_n {
                    if ebase[nb + k] != ebase[eb_off + k] || esize[nb + k] != esize[eb_off + k] { return -1; }
                }
                if is_push_env && ((ebase[nb + ed] as i64) != push_base || (esize[nb + ed] as i64) != push_n) { return -1; }
            }
        }
    }
    let nslots = max_vslot;
    var nregs = nslots + max_depth + 5;
    if nregs > JIT_MAX_REGS { return -1; }
    if has_own_env && has_scan_reduce { return -1; }
    for k in nins {
        if depth[k] < 0 { continue; }
        var bi = ins[k];
        let op: i64 = bi.op;
        if has_own_env && (op == OP_GET_VAR || op == OP_SET_VAR || op == OP_GET_VAR_CHK || op == OP_INIT_THIS || op == OP_ARG_LOAD || op == OP_ARG_SYNC) {
            if bi.a0 > 0 || (bi.a1 as i64) < orig_nslots {
                let nh = (bi.a0 as i64) + 1;
                if nh > 255 { return -1; }
                bi.a0 = nh as i32;
                ins[k] = bi;
            }
        } else if op == OP_CLOSURE {
            let ed = edepth[k] as i64;
            if bi.a1 == 0 {
                bi.a1 = 0;
            } else if has_own_env {
                bi.a1 = (ed + 1) as i32;
            } else {
                bi.a1 = (ed + 2) as i32;
            }
            ins[k] = bi;
        } else if op == OP_CLASS {
            let ed = edepth[k] as i64;
            if bi.a3 == 0 {
                bi.a3 = 0;
            } else if has_own_env {
                bi.a3 = (ed + 1) as i32;
            } else {
                bi.a3 = (ed + 2) as i32;
            }
            ins[k] = bi;
        }
    }

    // Pass 2: Emit Register-IR into es.jit_code (packed into es.jit_ops at end of compile).
    let code_mark = es.jit_code.len;
    let const_mark = es.jit_consts.len;
    let f64_mark = es.jit_f64s.len;
    if es.jit_ic.len < NODE_ICS { es.jit_ic.resize(NODE_ICS, JIC {}); }
    let ic_mark = es.jit_ic.len;
    let osr_mark = es.jit_osr.len;

    let inst_to_jpc = jc_i2j[..];
    for k in nins + 1 { inst_to_jpc[k] = -1; }
    let patch_jpc = jc_pj[..];
    let patch_tgt_idx = jc_pt[..];
    var patch_n: i64 = 0;
    var scan_jpc: i32[64] = [0; 64];
    var scan_ins: i32[64] = [0; 64];
    var scan_n: i64 = 0;
    var red_jpc: i32[64] = [0; 64];
    var red_ins: i32[64] = [0; 64];
    var red_n: i64 = 0;

    var st: JSlot[256] = [JSlot {}; 256];
    var sp: i64 = 0;
    var prev_falls = false;
    var compile_fail = false;
    let scratch_reg = nslots + max_depth + 1;
    let ret_slot = nslots + max_depth + 2;
    let scratch_reg2 = nslots + max_depth + 3;
    var last_meth_jpc: i64 = -1;
    var last_meth_slot: i64 = -1;

    var i: i64 = 0;
    while i < nins {
        if depth[i] < 0 { prev_falls = false; last_meth_jpc = -1; i += 1; continue; }
        let bc: i64 = ins[i].off;
        if is_target[i] {
            last_meth_jpc = -1;
            if prev_falls { jit_flush_all(es, st[..], sp, nslots, bc); }
            sp = depth[i] as i64;
            for k in sp { st[k] = JSlot { kind: SK_REG, val: (nslots + k) as i32 }; }
        }
        prev_falls = true;
        let jpc_here = es.jit_code.len;
        inst_to_jpc[i] = jpc_here as i32;
        if is_loop_head[i] && sp <= 1 && !has_block_env && !has_own_env {
            es.jit_osr.push(JOsr { bc_off: bc as i32, jpc: jpc_here as i32, depth: sp as i16 });
        }

        let bi = ins[i];
        let op: i64 = bi.op;

        if op == OP_NOP || op == OP_POP_ENV || op == OP_DROP_ENV || op == OP_COPY_ENV { i += 1; continue; }
        if op == OP_PUSH_ENV {
            let bn: i64 = bi.a0;
            let bbase: i64 = bi.a1;
            if bn > 0 {
                let undef_ci = jit_add_u64(es, PV_UNDEF);
                for k in bn {
                    jit_flush_local(es, st[..], sp, bbase + k, nslots, bc);
                    jit_emit(es, JOP_CONST, bbase + k, 0, 0, undef_ci, bc);
                }
            }
            i += 1; continue;
        }
        if op == OP_UNDEF { st[sp] = JSlot { kind: SK_UNDEF, val: 0 }; sp += 1; i += 1; continue; }
        if op == OP_NULL { st[sp] = JSlot { kind: SK_U64, val: jit_add_u64(es, PV_NULL) }; sp += 1; i += 1; continue; }
        if op == OP_TRUE { st[sp] = JSlot { kind: SK_U64, val: jit_add_u64(es, PV_TRUE) }; sp += 1; i += 1; continue; }
        if op == OP_FALSE { st[sp] = JSlot { kind: SK_U64, val: jit_add_u64(es, PV_FALSE) }; sp += 1; i += 1; continue; }
        if op == OP_STR {
            st[sp] = JSlot { kind: SK_U64, val: jit_add_u64(es, pv_tag(VK_STR, bi.a0)) };
            sp += 1; i += 1; continue;
        }
        if op == OP_CONST {
            let u = es.consts[bi.a0];
            if u < PV_TAG {
                st[sp] = JSlot { kind: SK_F64, val: jit_add_f64(es, f64_from(u)) };
            } else {
                st[sp] = JSlot { kind: SK_U64, val: jit_add_u64(es, u) };
            }
            sp += 1; i += 1; continue;
        }
        if op == OP_POP { sp -= 1; i += 1; continue; }
        if op == OP_DUP {
            if sp < 1 { compile_fail = true; break; }
            let top = st[sp - 1];
            if top.kind == SK_REG {
                let dst = nslots + sp;
                jit_emit(es, JOP_MOV, dst, top.val as i64, 0, 0, bc);
                st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            } else if top.kind == SK_GLOB {
                jit_flush_one(es, st[..], sp - 1, nslots, bc);
                let dst = nslots + sp;
                jit_emit(es, JOP_MOV, dst, (nslots + sp - 1), 0, 0, bc);
                st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            } else { st[sp] = top; }
            sp += 1; i += 1; continue;
        }
        if op == OP_DUP2 {
            jit_flush_one(es, st[..], sp - 2, nslots, bc);
            jit_flush_one(es, st[..], sp - 1, nslots, bc);
            jit_emit(es, JOP_MOV, nslots + sp, nslots + sp - 2, 0, 0, bc);
            jit_emit(es, JOP_MOV, nslots + sp + 1, nslots + sp - 1, 0, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: (nslots + sp) as i32 };
            st[sp + 1] = JSlot { kind: SK_REG, val: (nslots + sp + 1) as i32 };
            sp += 2; i += 1; continue;
        }
        if op == OP_DUP3 {
            jit_flush_one(es, st[..], sp - 3, nslots, bc);
            jit_flush_one(es, st[..], sp - 2, nslots, bc);
            jit_flush_one(es, st[..], sp - 1, nslots, bc);
            jit_emit(es, JOP_MOV, nslots + sp, nslots + sp - 3, 0, 0, bc);
            jit_emit(es, JOP_MOV, nslots + sp + 1, nslots + sp - 2, 0, 0, bc);
            jit_emit(es, JOP_MOV, nslots + sp + 2, nslots + sp - 1, 0, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: (nslots + sp) as i32 };
            st[sp + 1] = JSlot { kind: SK_REG, val: (nslots + sp + 1) as i32 };
            st[sp + 2] = JSlot { kind: SK_REG, val: (nslots + sp + 2) as i32 };
            sp += 3; i += 1; continue;
        }
        if op == OP_PICK {
            let src_i = sp - 1 - (bi.a0 as i64);
            let src = st[src_i];
            if src.kind == SK_REG {
                let dst = nslots + sp;
                jit_emit(es, JOP_MOV, dst, src.val as i64, 0, 0, bc);
                st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            } else if src.kind == SK_GLOB {
                jit_flush_one(es, st[..], src_i, nslots, bc);
                let dst = nslots + sp;
                jit_emit(es, JOP_MOV, dst, nslots + src_i, 0, 0, bc);
                st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            } else {
                st[sp] = src;
            }
            sp += 1; i += 1; continue;
        }
        if op == OP_SWAP {
            let s0 = st[sp - 2];
            let s1 = st[sp - 1];
            if s0.kind == SK_REG || s1.kind == SK_REG || s0.kind == SK_GLOB || s1.kind == SK_GLOB {
                jit_flush_one(es, st[..], sp - 2, nslots, bc);
                jit_flush_one(es, st[..], sp - 1, nslots, bc);
                let r0 = nslots + sp - 2;
                let r1 = nslots + sp - 1;
                jit_emit(es, JOP_MOV, scratch_reg, r0, 0, 0, bc);
                jit_emit(es, JOP_MOV, r0, r1, 0, 0, bc);
                jit_emit(es, JOP_MOV, r1, scratch_reg, 0, 0, bc);
            } else {
                st[sp - 2] = s1;
                st[sp - 1] = s0;
            }
            i += 1; continue;
        }
        if op == OP_ROT3 {
            jit_flush_one(es, st[..], sp - 3, nslots, bc);
            jit_flush_one(es, st[..], sp - 2, nslots, bc);
            jit_flush_one(es, st[..], sp - 1, nslots, bc);
            let r0 = nslots + sp - 3;
            let r1 = nslots + sp - 2;
            let r2 = nslots + sp - 1;
            jit_emit(es, JOP_MOV, scratch_reg, r2, 0, 0, bc);
            jit_emit(es, JOP_MOV, r2, r1, 0, 0, bc);
            jit_emit(es, JOP_MOV, r1, r0, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0, scratch_reg, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_ROT4 {
            for k in 4 { jit_flush_one(es, st[..], sp - 4 + k, nslots, bc); }
            let r0 = nslots + sp - 4;
            jit_emit(es, JOP_MOV, scratch_reg, r0 + 3, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0 + 3, r0 + 2, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0 + 2, r0 + 1, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0 + 1, r0, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0, scratch_reg, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_ROT5 {
            for k in 5 { jit_flush_one(es, st[..], sp - 5 + k, nslots, bc); }
            let r0 = nslots + sp - 5;
            jit_emit(es, JOP_MOV, scratch_reg, r0 + 4, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0 + 4, r0 + 3, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0 + 3, r0 + 2, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0 + 2, r0 + 1, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0 + 1, r0, 0, 0, bc);
            jit_emit(es, JOP_MOV, r0, scratch_reg, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_GET_LOCAL {
            let loc: i64 = bi.a0;
            if has_own_env && loc < orig_nslots {
                let dst = nslots + sp;
                jit_emit(es, JOP_GET_VAR, dst, 1, 0, loc, bc);
                st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            } else {
                st[sp] = JSlot { kind: SK_LOC, val: bi.a0 };
            }
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_LOCAL_POP {
            sp -= 1;
            let loc: i64 = bi.a0;
            if has_own_env && loc < orig_nslots {
                let r = jit_read_slot(es, st[sp], nslots + sp, bc);
                jit_emit(es, JOP_SET_VAR, r, 1, 0, loc, bc);
                i += 1; continue;
            }
            jit_flush_local(es, st[..], sp, loc, nslots, bc);
            let sv = st[sp];
            if sv.kind == SK_LOC && (sv.val as i64) == loc {
            } else if sv.kind == SK_REG || sv.kind == SK_LOC {
                jit_emit(es, JOP_MOV, loc, sv.val as i64, 0, 0, bc);
            } else if sv.kind == SK_GLOB {
                jit_emit(es, JOP_GET_GLOBAL_IC, loc, 0, 0, sv.val, bc);
            } else {
                let ci = jit_slot_as_u64_const(es, sv);
                jit_emit(es, JOP_CONST, loc, 0, 0, ci, bc);
            }
            i += 1; continue;
        }
        if op == OP_SET_LOCAL {
            let loc: i64 = bi.a0;
            if has_own_env && loc < orig_nslots {
                let r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
                jit_emit(es, JOP_SET_VAR, r, 1, 0, loc, bc);
                if st[sp - 1].kind != SK_LOC { st[sp - 1] = JSlot { kind: SK_REG, val: (nslots + sp - 1) as i32 }; }
                i += 1; continue;
            }
            jit_flush_local(es, st[..], sp - 1, loc, nslots, bc);
            let sv = st[sp - 1];
            if !(sv.kind == SK_LOC && (sv.val as i64) == loc) {
                if sv.kind == SK_REG || sv.kind == SK_LOC {
                    jit_emit(es, JOP_MOV, loc, sv.val as i64, 0, 0, bc);
                } else if sv.kind == SK_GLOB {
                    jit_emit(es, JOP_GET_GLOBAL_IC, loc, 0, 0, sv.val, bc);
                } else {
                    let ci = jit_slot_as_u64_const(es, sv);
                    jit_emit(es, JOP_CONST, loc, 0, 0, ci, bc);
                }
            }
            st[sp - 1] = JSlot { kind: SK_LOC, val: loc as i32 };
            i += 1; continue;
        }
        if op == OP_INC_LOCAL || op == OP_DEC_LOCAL {
            let loc: i64 = bi.a0;
            if has_own_env && loc < orig_nslots {
                jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, loc, bc);
                jit_emit(es, if op == OP_INC_LOCAL { JOP_INC } else { JOP_DEC }, scratch_reg, scratch_reg, 0, 0, bc);
                jit_emit(es, JOP_SET_VAR, scratch_reg, 1, 0, loc, bc);
                i += 1; continue;
            }
            jit_flush_local(es, st[..], sp, loc, nslots, bc);
            jit_emit(es, if op == OP_INC_LOCAL { JOP_INC } else { JOP_DEC }, loc, loc, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_ADD_LOCAL_LOCAL || op == OP_SUB_LOCAL_LOCAL {
            let dst: i64 = bi.a0;
            let src: i64 = bi.a1;
            if has_own_env && (dst < orig_nslots || src < orig_nslots) {
                var rd = dst;
                var rs = src;
                if dst < orig_nslots { jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, dst, bc); rd = scratch_reg; }
                else { jit_flush_local(es, st[..], sp, dst, nslots, bc); }
                if src < orig_nslots { jit_emit(es, JOP_GET_VAR, scratch_reg2, 1, 0, src, bc); rs = scratch_reg2; }
                jit_emit(es, if op == OP_ADD_LOCAL_LOCAL { JOP_ADD_RR } else { JOP_SUB_RR }, rd, rd, rs, 0, bc);
                if dst < orig_nslots { jit_emit(es, JOP_SET_VAR, rd, 1, 0, dst, bc); }
                i += 1; continue;
            }
            jit_flush_local(es, st[..], sp, dst, nslots, bc);
            jit_emit(es, if op == OP_ADD_LOCAL_LOCAL { JOP_ADD_RR } else { JOP_SUB_RR }, dst, dst, src, 0, bc);
            i += 1; continue;
        }
        if op == OP_GET_VAR || op == OP_GET_VAR_CHK {
            let hops: i64 = bi.a0;
            let slot: i64 = bi.a1;
            if hops == 0 && op == OP_GET_VAR {
                st[sp] = JSlot { kind: SK_LOC, val: slot as i32 };
                sp += 1; i += 1; continue;
            }
            let dst = nslots + sp;
            if op == OP_GET_VAR_CHK {
                let meta = ((slot as! u64) << 32) | (((bi.a2 as i64) as! u32) as u64);
                let mi = jit_add_u64(es, meta);
                jit_emit(es, JOP_GET_VAR, dst, hops, 1, mi, bc);
            } else {
                jit_emit(es, JOP_GET_VAR, dst, hops, 0, slot, bc);
            }
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_VAR {
            let hops: i64 = bi.a0;
            let slot: i64 = bi.a1;
            if hops == 0 {
                jit_flush_local(es, st[..], sp - 1, slot, nslots, bc);
                let r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
                if r != slot { jit_emit(es, JOP_MOV, slot, r, 0, 0, bc); }
                st[sp - 1] = JSlot { kind: SK_LOC, val: slot as i32 };
            } else {
                jit_flush_globals(es, st[..], sp - 1, nslots, bc);
                let r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
                jit_emit(es, JOP_SET_VAR, r, hops, 0, slot, bc);
                if st[sp - 1].kind != SK_LOC { st[sp - 1] = JSlot { kind: SK_REG, val: (nslots + sp - 1) as i32 }; }
            }
            i += 1; continue;
        }
        if op == OP_GET_GLOBAL || op == OP_GET_GLOBAL_CALL {
            let ic = jit_add_ic(es, bi.a0);
            if op == OP_GET_GLOBAL_CALL {
                // Defer global load so 1-arg calls fuse into JOP_CALL_GLOBAL1 (zero GET_GLOBAL_IC!).
                st[sp] = JSlot { kind: SK_GLOB, val: ic };
                st[sp + 1] = JSlot { kind: SK_UNDEF, val: 0 };
                sp += 2;
            } else {
                let dst = nslots + sp;
                jit_emit(es, JOP_GET_GLOBAL_IC, dst, 0, 0, ic, bc);
                st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
                sp += 1;
            }
            i += 1; continue;
        }
        if op == OP_TYPEOF_GLOBAL {
            let dst = nslots + sp;
            jit_emit(es, JOP_TYPEOF_GLOBAL, dst, 0, 0, bi.a0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_GLOBAL {
            jit_flush_globals(es, st[..], sp - 1, nslots, bc);
            let r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_SET_GLOBAL, r, bi.a1, 0, bi.a0, bc);
            if st[sp - 1].kind != SK_LOC { st[sp - 1] = JSlot { kind: SK_REG, val: (nslots + sp - 1) as i32 }; }
            i += 1; continue;
        }
        if op == OP_GET_LOCAL_PROP {
            let ic = jit_add_ic(es, bi.a1);
            var obj_r: i64 = bi.a0;
            if has_own_env && obj_r < orig_nslots {
                jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, obj_r, bc);
                obj_r = scratch_reg;
            }
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], sp, dst, nslots, bc);
                jit_emit(es, JOP_GET_PROP_IC, dst, obj_r, 0, ic, bc);
                i += 2; continue;
            }
            let dst = nslots + sp;
            jit_emit(es, JOP_GET_PROP_IC, dst, obj_r, 0, ic, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_GET_LOCAL_METHOD {
            let ic = jit_add_ic(es, bi.a1);
            let dst = nslots + sp;
            var obj_r: i64 = bi.a0;
            let own_obj = has_own_env && obj_r < orig_nslots;
            if own_obj {
                jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, obj_r, bc);
                obj_r = scratch_reg;
            }
            let ej = jit_emit(es, JOP_GET_METHOD_IC, dst, dst + 1, obj_r, ic, bc);
            if !own_obj {
                last_meth_jpc = ej;
                last_meth_slot = sp;
            }
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            st[sp + 1] = JSlot { kind: SK_REG, val: (dst + 1) as i32 };
            sp += 2; i += 1; continue;
        }
        if op == OP_GET_PROP || op == OP_GET_PROP_KEEP {
            let ic = jit_add_ic(es, bi.a0);
            let obj_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if op == OP_GET_PROP && i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                sp -= 1;
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], sp, dst, nslots, bc);
                jit_emit(es, JOP_GET_PROP_IC, dst, obj_r, 0, ic, bc);
                i += 2; continue;
            }
            if op == OP_GET_PROP_KEEP {
                let dst = nslots + sp;
                jit_emit(es, JOP_GET_PROP_IC, dst, obj_r, 0, ic, bc);
                st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
                sp += 1;
            } else {
                let dst = nslots + sp - 1;
                jit_emit(es, JOP_GET_PROP_IC, dst, obj_r, 0, ic, bc);
                st[sp - 1] = JSlot { kind: SK_REG, val: dst as i32 };
            }
            i += 1; continue;
        }
        if op == OP_GET_METHOD {
            let ic = jit_add_ic(es, bi.a0);
            let obj_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let dst = nslots + sp - 1;
            let ej = jit_emit(es, JOP_GET_METHOD_IC, dst, dst + 1, obj_r, ic, bc);
            last_meth_jpc = ej;
            last_meth_slot = sp - 1;
            st[sp - 1] = JSlot { kind: SK_REG, val: dst as i32 };
            st[sp] = JSlot { kind: SK_REG, val: (dst + 1) as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_PROP || op == OP_SET_PROP_POP {
            jit_flush_globals(es, st[..], sp - 2, nslots, bc);
            let ic = jit_add_ic(es, bi.a0);
            let vr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let or = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            jit_emit(es, JOP_SET_PROP_IC, or, vr, 0, ic, bc);
            if op == OP_SET_PROP_POP {
                sp -= 2;
            } else {
                let dst = nslots + sp - 2;
                if vr != dst { jit_emit(es, JOP_MOV, dst, vr, 0, 0, bc); }
                st[sp - 2] = JSlot { kind: SK_REG, val: dst as i32 };
                sp -= 1;
            }
            i += 1; continue;
        }
        if op == OP_ADD_PROP_POP {
            jit_flush_globals(es, st[..], sp - 1, nslots, bc);
            let ic = jit_add_ic(es, bi.a1);
            sp -= 1;
            let vr = jit_read_slot(es, st[sp], nslots + sp, bc);
            var obj_r: i64 = bi.a0;
            if has_own_env && obj_r < orig_nslots {
                jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, obj_r, bc);
                obj_r = scratch_reg;
            }
            jit_emit(es, JOP_ADD_PROP_IC, obj_r, vr, 0, ic, bc);
            i += 1; continue;
        }
        if op == OP_GET_LOCAL_ELEM {
            var r0: i64 = bi.a0;
            var r1: i64 = bi.a1;
            if has_own_env && r0 < orig_nslots { jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, r0, bc); r0 = scratch_reg; }
            if has_own_env && r1 < orig_nslots { jit_emit(es, JOP_GET_VAR, scratch_reg2, 1, 0, r1, bc); r1 = scratch_reg2; }
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], sp, dst, nslots, bc);
                jit_emit(es, JOP_GET_ELEM_RR, dst, r0, r1, 0, bc);
                i += 2; continue;
            }
            let dst = nslots + sp;
            jit_emit(es, JOP_GET_ELEM_RR, dst, r0, r1, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_LOCAL_ELEM_POP {
            sp -= 1;
            let vr = jit_read_slot(es, st[sp], nslots + sp, bc);
            var r0: i64 = bi.a0;
            var r1: i64 = bi.a1;
            if has_own_env && r0 < orig_nslots { jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, r0, bc); r0 = scratch_reg; }
            if has_own_env && r1 < orig_nslots { jit_emit(es, JOP_GET_VAR, scratch_reg2, 1, 0, r1, bc); r1 = scratch_reg2; }
            jit_emit(es, JOP_SET_ELEM_RR, r0, r1, vr, 0, bc);
            i += 1; continue;
        }
        if op == OP_GET_ELEM || op == OP_GET_ELEM_KEEP {
            let kr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let or = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            if op == OP_GET_ELEM && i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                sp -= 2;
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], sp, dst, nslots, bc);
                jit_emit(es, JOP_GET_ELEM_RR, dst, or, kr, 0, bc);
                i += 2; continue;
            }
            if op == OP_GET_ELEM_KEEP {
                let dst = nslots + sp - 1;
                jit_emit(es, JOP_GET_ELEM_RR, dst, or, kr, 0, bc);
                st[sp - 1] = JSlot { kind: SK_REG, val: dst as i32 };
            } else {
                let dst = nslots + sp - 2;
                jit_emit(es, JOP_GET_ELEM_RR, dst, or, kr, 0, bc);
                st[sp - 2] = JSlot { kind: SK_REG, val: dst as i32 };
                sp -= 1;
            }
            i += 1; continue;
        }
        if op == OP_SET_ELEM || op == OP_SET_ELEM_POP {
            let vr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let kr = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let or = jit_read_slot(es, st[sp - 3], nslots + sp - 3, bc);
            jit_emit(es, JOP_SET_ELEM_RR, or, kr, vr, 0, bc);
            if op == OP_SET_ELEM_POP {
                sp -= 3;
            } else {
                let dst = nslots + sp - 3;
                if vr != dst { jit_emit(es, JOP_MOV, dst, vr, 0, 0, bc); }
                st[sp - 3] = JSlot { kind: SK_REG, val: dst as i32 };
                sp -= 2;
            }
            i += 1; continue;
        }
        if op == OP_NEW_OBJECT {
            let dst = nslots + sp;
            jit_emit(es, JOP_NEW_OBJ, dst, 0, 0, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_NEW_ARRAY {
            let dst = nslots + sp;
            jit_emit(es, JOP_NEW_ARR, dst, 0, 0, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_DEFINE_FIELD {
            let vr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let or = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            jit_emit(es, JOP_DEF_FIELD, or, vr, 0, bi.a0, bc);
            sp -= 1; i += 1; continue;
        }
        if op == OP_ARRAY_PUSH {
            let vr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let or = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            jit_emit(es, JOP_ARR_PUSH, or, vr, 0, 0, bc);
            sp -= 1; i += 1; continue;
        }
        if op == OP_ADD || op == OP_SUB || op == OP_MUL || op == OP_DIV || op == OP_MOD ||
           op == OP_BAND || op == OP_BOR || op == OP_BXOR || op == OP_SHL || op == OP_SAR || op == OP_SHR {
            let sb = st[sp - 1];
            let sa = st[sp - 2];
            var fuse_loc: i64 = -1;
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                fuse_loc = ins[i + 1].a0;
            }
            let dst = if fuse_loc >= 0 { fuse_loc } else { nslots + sp - 2 };
            if fuse_loc >= 0 { jit_flush_local(es, st[..], sp - 2, fuse_loc, nslots, bc); }
            let is_bit = op == OP_BAND || op == OP_BOR || op == OP_BXOR || op == OP_SHL || op == OP_SAR || op == OP_SHR;
            if sb.kind == SK_F64 {
                let ra = jit_read_slot(es, sa, nslots + sp - 2, bc);
                let ri_op = jit_bin_ri_op(op);
                let aux = if is_bit { to_int32(es.jit_f64s[sb.val]) } else { sb.val as i64 };
                jit_emit(es, ri_op, dst, ra, 0, aux, bc);
            } else if (op == OP_ADD || op == OP_MUL || op == OP_BAND || op == OP_BOR || op == OP_BXOR) && sa.kind == SK_F64 {
                let rb = jit_read_slot(es, sb, nslots + sp - 1, bc);
                let ri_op = jit_bin_ri_op(op);
                let aux = if is_bit { to_int32(es.jit_f64s[sa.val]) } else { sa.val as i64 };
                jit_emit(es, ri_op, dst, rb, 1, aux, bc); // 1: the constant comes first
            } else {
                let ra = jit_read_slot(es, sa, nslots + sp - 2, bc);
                let rb = jit_read_slot(es, sb, nslots + sp - 1, bc);
                jit_emit(es, jit_bin_rr_op(op), dst, ra, rb, 0, bc);
            }
            if fuse_loc >= 0 { sp -= 2; i += 2; }
            else { st[sp - 2] = JSlot { kind: SK_REG, val: dst as i32 }; sp -= 1; i += 1; }
            continue;
        }
        if op == OP_NEG || op == OP_PLUS || op == OP_NOT || op == OP_BNOT ||
           op == OP_TYPEOF || op == OP_TO_STRING || op == OP_TO_NUMERIC ||
           op == OP_INC || op == OP_DEC {
            // Adding one makes a number of it anyway.
            if op == OP_TO_NUMERIC && i + 1 < nins && !is_target[i + 1] && (ins[i + 1].op == OP_INC || ins[i + 1].op == OP_DEC) { i += 1; continue; }
            let ra = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            var jop = JOP_NEG;
            if op == OP_PLUS { jop = JOP_PLUS; }
            else if op == OP_NOT { jop = JOP_NOT; }
            else if op == OP_BNOT { jop = JOP_BNOT; }
            else if op == OP_TYPEOF { jop = JOP_TYPEOF; }
            else if op == OP_TO_STRING { jop = JOP_TO_STR; }
            else if op == OP_TO_NUMERIC { jop = JOP_TO_NUM; }
            else if op == OP_INC { jop = JOP_INC; }
            else if op == OP_DEC { jop = JOP_DEC; }
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], sp - 1, dst, nslots, bc);
                jit_emit(es, jop, dst, ra, 0, 0, bc);
                sp -= 1; i += 2; continue;
            }
            let dst = nslots + sp - 1;
            jit_emit(es, jop, dst, ra, 0, 0, bc);
            st[sp - 1] = JSlot { kind: SK_REG, val: dst as i32 };
            i += 1; continue;
        }
        if op == OP_LT || op == OP_GT || op == OP_LE || op == OP_GE ||
           op == OP_SEQ || op == OP_SNE || op == OP_EQ || op == OP_NE {
            let sb = st[sp - 1];
            let sa = st[sp - 2];
            let jump = if i + 1 < nins && !is_target[i + 1] { ins[i + 1].op as i64 } else { -1 };
            // `==` with a number is `===` if the other side is one too. For
            // anything else c = 1 makes the jump compare as `==` does.
            var number_i: i64 = -1;
            if (jump == OP_JF || jump == OP_JT) && (op == OP_EQ || op == OP_NE) && sb.kind == SK_F64 {
                number_i = (jit_slot_as_u64_const(es, sb) as i64) - const_mark;
            }
            let loose = number_i >= 0 && number_i < 256;
            if (jump == OP_JF || jump == OP_JT) && ((op != OP_EQ && op != OP_NE) || loose) {
                let tgt_i = off_to_idx[ins[i + 1].a0] as i64;
                let ra = jit_read_slot(es, sa, nslots + sp - 2, bc);
                var emitted_jpc: i64 = -1;
                let same = op == OP_SEQ || op == OP_EQ;
                let equality = same || op == OP_SNE || op == OP_NE;
                // To jump if two things are the same is not to jump unless they differ.
                let want_same = same == (jump == OP_JF);
                if !equality && sb.kind == SK_F64 && (sb.val as i64) - f64_mark < 256 {
                    jit_flush_all(es, st[..], sp - 2, nslots, bc);
                    emitted_jpc = jit_emit(es, jit_cmp_ri_jf_op(op), ra, (sb.val as i64) - f64_mark, 0, 0, bc);
                } else if equality && (sb.kind == SK_U64 || sb.kind == SK_UNDEF || sb.kind == SK_F64) {
                    let ci = if loose { number_i + const_mark } else { jit_slot_as_u64_const(es, sb) as i64 };
                    if ci - const_mark < 256 {
                        jit_flush_all(es, st[..], sp - 2, nslots, bc);
                        emitted_jpc = jit_emit(es, if want_same { JOP_SEQ_RI_JF } else { JOP_SNE_RI_JF }, ra, ci - const_mark, if loose { 1 } else { 0 }, 0, bc);
                    }
                }
                if emitted_jpc < 0 {
                    let rb = jit_read_slot(es, sb, nslots + sp - 1, bc);
                    jit_flush_all(es, st[..], sp - 2, nslots, bc);
                    emitted_jpc = jit_emit(es, if equality { if want_same { JOP_SEQ_RR_JF } else { JOP_SNE_RR_JF } } else { jit_cmp_rr_jf_op(op) }, ra, rb, 0, 0, bc);
                }
                if !equality && jump == OP_JT {
                    // With NaN no comparison is the opposite of another, so this
                    // one goes past the jump if it fails. In a || b it mostly does.
                    es.jit_code[emitted_jpc].aux = (emitted_jpc + 2) as i32;
                    emitted_jpc = jit_emit(es, JOP_JMP, 0, 0, 0, 0, bc);
                }
                if patch_n >= 2048 { compile_fail = true; break; }
                patch_jpc[patch_n] = emitted_jpc as i32;
                patch_tgt_idx[patch_n] = tgt_i as i32;
                patch_n += 1;
                sp -= 2; i += 2; continue;
            }
            let ra = jit_read_slot(es, sa, nslots + sp - 2, bc);
            let rb = jit_read_slot(es, sb, nslots + sp - 1, bc);
            let dst = nslots + sp - 2;
            jit_emit(es, JOP_CMP_RR, dst, ra, rb, op, bc);
            st[sp - 2] = JSlot { kind: SK_REG, val: dst as i32 };
            sp -= 1; i += 1; continue;
        }
        if op == OP_LT_LOCAL_JF || op == OP_LE_LOCAL_JF || op == OP_LT_LEN_JF ||
           op == OP_LT_IMM_JF || op == OP_GT_IMM_JF {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let tgt_i = off_to_idx[bi.a2] as i64;
            var a_val: i64 = bi.a0;
            if has_own_env && a_val < orig_nslots {
                jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, a_val, bc);
                a_val = scratch_reg;
            }
            var jop = JOP_LT_RR_JF;
            var b_val: i64 = bi.a1;
            if op == OP_LE_LOCAL_JF { jop = JOP_LE_RR_JF; }
            else if op == OP_LT_LEN_JF { jop = JOP_LT_LEN_JF; }
            else if op == OP_LT_IMM_JF || op == OP_GT_IMM_JF {
                let fi = (jit_add_f64(es, (bi.a1 as i64) as f64) as i64) - f64_mark;
                if fi >= 256 { compile_fail = true; break; }
                jop = if op == OP_LT_IMM_JF { JOP_LT_RI_JF } else { JOP_GT_RI_JF };
                b_val = fi;
            }
            if (op == OP_LT_LOCAL_JF || op == OP_LE_LOCAL_JF || op == OP_LT_LEN_JF) && has_own_env && b_val < orig_nslots {
                jit_emit(es, JOP_GET_VAR, scratch_reg2, 1, 0, b_val, bc);
                b_val = scratch_reg2;
            }
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, jop, a_val, b_val, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_JMP {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let tgt_i = off_to_idx[bi.a0] as i64;
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, JOP_JMP, 0, 0, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            prev_falls = false;
            i += 1; continue;
        }
        if op == OP_JF || op == OP_JT {
            let cond_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            sp -= 1;
            jit_flush_all(es, st[..], sp, nslots, bc);
            let tgt_i = off_to_idx[bi.a0] as i64;
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, if op == OP_JF { JOP_JF } else { JOP_JT }, cond_r, 0, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_JF_KEEP || op == OP_JT_KEEP || op == OP_JNN_KEEP {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let cond_r = nslots + sp - 1;
            let tgt_i = off_to_idx[bi.a0] as i64;
            let jop = if op == OP_JF_KEEP { JOP_JF } else if op == OP_JT_KEEP { JOP_JT } else { JOP_JNN };
            if patch_n >= 2048 { compile_fail = true; break; }
            // Mark c=1 on JOP_JF from OP_JF_KEEP so Pass 3 never fuses away the write to cond_r!
            let ej = jit_emit(es, jop, cond_r, 0, if op == OP_JF_KEEP { 1 } else { 0 }, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            sp -= 1;
            i += 1; continue;
        }
        if op == OP_STEP {
            let loc: i64 = bi.a1;
            let skip: i64 = bi.a2;
            let abs_skip = if skip >= 0 { skip } else { -skip };
            let after_off = bc + 4 + abs_skip;
            jit_flush_all(es, st[..], sp, nslots, bc);
            var tgt_i = off_to_idx[after_off] as i64;
            if tgt_i < nins && ins[tgt_i].op == OP_JMP {
                tgt_i = off_to_idx[ins[tgt_i].a0] as i64;
            }
            if patch_n >= 2048 { compile_fail = true; break; }
            if has_own_env && loc < orig_nslots {
                jit_emit(es, JOP_GET_VAR, scratch_reg, 1, 0, loc, bc);
                jit_emit(es, if skip >= 0 { JOP_INC } else { JOP_DEC }, scratch_reg, scratch_reg, 0, 0, bc);
                jit_emit(es, JOP_SET_VAR, scratch_reg, 1, 0, loc, bc);
                let ej = jit_emit(es, JOP_JMP, 0, 0, 0, 0, bc);
                patch_jpc[patch_n] = ej as i32;
                patch_tgt_idx[patch_n] = tgt_i as i32;
                patch_n += 1;
                i += 1; continue;
            }
            let ej = jit_emit(es, if skip >= 0 { JOP_STEP_INC } else { JOP_STEP_DEC }, loc, 0, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_REDUCE || op == OP_REDUCE_RESULT {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let plan = es.reductions[bi.a0];
            let top_i = off_to_idx[plan.top] as i64;
            let ex_off = code_operand(es, cstart + plan.exit);
            let ex_i = if ex_off >= 0 && ex_off < clen { off_to_idx[ex_off] as i64 } else { -1 };
            prev_falls = false;
            if top_i >= 0 && ex_i >= 0 && depth[ex_i] >= 0 && red_n < 64 {
                let ej = jit_emit(es, JOP_REDUCE, if op == OP_REDUCE_RESULT { 1 } else { 0 }, 0, 0, 0, bc);
                red_jpc[red_n] = ej as i32;
                red_ins[red_n] = i as i32;
                red_n += 1;
                i += 1; continue;
            }
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, JOP_JMP, 0, 0, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = top_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_SCAN || op == OP_SCAN_RESULT {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let top_i = off_to_idx[bi.a0] as i64;
            prev_falls = false;
            if scan_n < 64 && (bi.a1 == SCAN_TRUTHY || bi.a1 == SCAN_FILL) {
                let top_bc = ins[top_i];
                let top_op: i64 = top_bc.op;
                if top_op == OP_LT_LOCAL_JF || top_op == OP_LE_LOCAL_JF || top_op == OP_LT_LEN_JF || top_op == OP_LT_IMM_JF {
                    if bi.a1 == SCAN_TRUTHY && top_i + 1 < nins && ins[top_i + 1].op == OP_GET_LOCAL_ELEM && top_bc.a1 < 256 {
                        let arr_reg: i64 = ins[top_i + 1].a0;
                        let ej = jit_emit(es, JOP_SCAN_TRUTHY, top_bc.a0, top_bc.a1, arr_reg, 0, bc);
                        scan_jpc[scan_n] = ej as i32;
                        scan_ins[scan_n] = i as i32;
                        scan_n += 1;
                        i += 1; continue;
                    }
                    if bi.a1 == SCAN_FILL {
                        let upd_i = off_to_idx[bi.a2] as i64;
                        if upd_i >= 0 && top_i + 2 < nins {
                            let v_ins = ins[top_i + 1];
                            let s_ins = ins[top_i + 2];
                            let u_ins = ins[upd_i];
                            if s_ins.op == OP_SET_LOCAL_ELEM_POP && s_ins.a1 == top_bc.a0 &&
                               (u_ins.op == OP_ADD_LOCAL_LOCAL || u_ins.op == OP_STEP) &&
                               (v_ins.op == OP_CONST || v_ins.op == OP_UNDEF || v_ins.op == OP_NULL ||
                                v_ins.op == OP_TRUE || v_ins.op == OP_FALSE || v_ins.op == OP_STR) {
                                let step_reg: i64 = if u_ins.op == OP_ADD_LOCAL_LOCAL { u_ins.a1 as i64 } else { 255 };
                                let ej = jit_emit(es, JOP_SCAN_FILL, top_bc.a0, step_reg, s_ins.a0, 0, bc);
                                scan_jpc[scan_n] = ej as i32;
                                scan_ins[scan_n] = i as i32;
                                scan_n += 1;
                                i += 1; continue;
                            }
                        }
                    }
                }
            } else if scan_n < 64 && bi.a1 >= 0 && bi.a1 < clen && off_to_idx[bi.a1] >= 0 {
                // Native scan_loop (array + live NodeList proxy equality scan!)
                let top_bc = ins[top_i];
                var idx_reg: i64 = -1;
                var arr_reg: i64 = -1;
                if top_bc.op == OP_LT_LEN_JF {
                    idx_reg = top_bc.a0 as i64;
                    arr_reg = top_bc.a1 as i64;
                } else if top_bc.op == OP_GET_LOCAL && top_i + 1 < nins &&
                          (ins[top_i + 1].op == OP_GET_LOCAL || ins[top_i + 1].op == OP_GET_LOCAL_PROP) {
                    idx_reg = top_bc.a0 as i64;
                    arr_reg = ins[top_i + 1].a0 as i64;
                }
                let op_ins = ins[off_to_idx[bi.a1] as i64];
                var needle_reg: i64 = -1;
                if op_ins.op == OP_GET_LOCAL && op_ins.a0 < 255 { needle_reg = op_ins.a0 as i64; }
                else if op_ins.op == OP_CONST { needle_reg = 255; }
                if idx_reg >= 0 && arr_reg >= 0 && needle_reg >= 0 {
                    let ej = jit_emit(es, JOP_SCAN_LOOP, idx_reg, arr_reg, needle_reg, 0, bc);
                    scan_jpc[scan_n] = ej as i32;
                    scan_ins[scan_n] = i as i32;
                    scan_n += 1;
                    i += 1; continue;
                }
            }
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, JOP_JMP, 0, 0, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = top_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_CALL {
            let argc: i64 = bi.a0;
            let base_slot = sp - argc - 2;
            // Fused 1-arg / 2-arg / N-arg global call (zero GET_GLOBAL_IC, zero CONST undef!).
            if st[base_slot].kind == SK_GLOB && st[base_slot + 1].kind == SK_UNDEF {
                let ic = st[base_slot].val as i64;
                if argc == 1 {
                    let a0_r = jit_read_slot(es, st[base_slot + 2], nslots + base_slot + 2, bc);
                    jit_flush_globals(es, st[..], base_slot, nslots, bc);
                    if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                        let dst: i64 = ins[i + 1].a0;
                        jit_flush_local(es, st[..], base_slot, dst, nslots, bc);
                        jit_emit(es, JOP_CALL_GLOBAL1, dst, a0_r, 0, ic, bc);
                        sp = base_slot; i += 2; continue;
                    }
                    let dst = nslots + base_slot;
                    jit_emit(es, JOP_CALL_GLOBAL1, dst, a0_r, 0, ic, bc);
                    st[base_slot] = JSlot { kind: SK_REG, val: dst as i32 };
                    sp = base_slot + 1; i += 1; continue;
                }
                if argc == 2 {
                    let a0_r = jit_read_slot(es, st[base_slot + 2], nslots + base_slot + 2, bc);
                    let a1_r = jit_read_slot(es, st[base_slot + 3], nslots + base_slot + 3, bc);
                    jit_flush_globals(es, st[..], base_slot, nslots, bc);
                    if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                        let dst: i64 = ins[i + 1].a0;
                        jit_flush_local(es, st[..], base_slot, dst, nslots, bc);
                        jit_emit(es, JOP_CALL_GLOBAL2, dst, a0_r, a1_r, ic, bc);
                        sp = base_slot; i += 2; continue;
                    }
                    let dst = nslots + base_slot;
                    jit_emit(es, JOP_CALL_GLOBAL2, dst, a0_r, a1_r, ic, bc);
                    st[base_slot] = JSlot { kind: SK_REG, val: dst as i32 };
                    sp = base_slot + 1; i += 1; continue;
                }
                jit_flush_globals(es, st[..], base_slot, nslots, bc);
                for k in base_slot + 2..sp { jit_flush_one(es, st[..], k, nslots, bc); }
                let args_r = nslots + base_slot + 2;
                if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                    let dst: i64 = ins[i + 1].a0;
                    jit_flush_local(es, st[..], base_slot, dst, nslots, bc);
                    jit_emit(es, JOP_CALL_GLOBAL_N, dst, args_r, argc, ic, bc);
                    sp = base_slot; i += 2; continue;
                }
                let dst = nslots + base_slot;
                jit_emit(es, JOP_CALL_GLOBAL_N, dst, args_r, argc, ic, bc);
                st[base_slot] = JSlot { kind: SK_REG, val: dst as i32 };
                sp = base_slot + 1; i += 1; continue;
            }
            // Fused 1-arg / 2-arg method call when zero instructions intervened since JOP_GET_METHOD_IC!
            if (argc == 1 || argc == 2) && last_meth_jpc >= 0 && last_meth_jpc == es.jit_code.len - 1 && last_meth_slot == base_slot {
                var can_fuse_m = true;
                for g in base_slot { if st[g].kind == SK_GLOB { can_fuse_m = false; break; } }
                if can_fuse_m {
                    for g in base_slot + 2..sp { if st[g].kind == SK_GLOB { can_fuse_m = false; break; } }
                }
                if can_fuse_m {
                    let mi = es.jit_code[last_meth_jpc];
                    let obj_r: i64 = mi.c;
                    let ic: i64 = mi.aux;
                    es.jit_code.pop();
                    last_meth_jpc = -1;
                    if argc == 1 {
                        let a0_r = jit_read_slot(es, st[base_slot + 2], nslots + base_slot + 2, bc);
                        if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                            let dst: i64 = ins[i + 1].a0;
                            jit_flush_local(es, st[..], base_slot, dst, nslots, bc);
                            jit_emit(es, JOP_CALL_METHOD1, dst, obj_r, a0_r, ic, bc);
                            sp = base_slot; i += 2; continue;
                        }
                        let dst = nslots + base_slot;
                        jit_emit(es, JOP_CALL_METHOD1, dst, obj_r, a0_r, ic, bc);
                        st[base_slot] = JSlot { kind: SK_REG, val: dst as i32 };
                        sp = base_slot + 1; i += 1; continue;
                    }
                    jit_flush_one(es, st[..], base_slot + 2, nslots, bc);
                    jit_flush_one(es, st[..], base_slot + 3, nslots, bc);
                    let args_r = nslots + base_slot + 2;
                    if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                        let dst: i64 = ins[i + 1].a0;
                        jit_flush_local(es, st[..], base_slot, dst, nslots, bc);
                        jit_emit(es, JOP_CALL_METHOD2, dst, obj_r, args_r, ic, bc);
                        sp = base_slot; i += 2; continue;
                    }
                    let dst = nslots + base_slot;
                    jit_emit(es, JOP_CALL_METHOD2, dst, obj_r, args_r, ic, bc);
                    st[base_slot] = JSlot { kind: SK_REG, val: dst as i32 };
                    sp = base_slot + 1; i += 1; continue;
                }
            }
            if argc == 1 && st[base_slot + 1].kind == SK_UNDEF {
                let fn_r = jit_read_slot(es, st[base_slot], nslots + base_slot, bc);
                let a0_r = jit_read_slot(es, st[base_slot + 2], nslots + base_slot + 2, bc);
                jit_flush_globals(es, st[..], base_slot, nslots, bc);
                if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                    let dst: i64 = ins[i + 1].a0;
                    jit_flush_local(es, st[..], base_slot, dst, nslots, bc);
                    jit_emit(es, JOP_CALL1_UNDEF, dst, fn_r, a0_r, 0, bc);
                    sp = base_slot; i += 2; continue;
                }
                let dst = nslots + base_slot;
                jit_emit(es, JOP_CALL1_UNDEF, dst, fn_r, a0_r, 0, bc);
                st[base_slot] = JSlot { kind: SK_REG, val: dst as i32 };
                sp = base_slot + 1; i += 1; continue;
            }
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP && (!has_own_env || (ins[i + 1].a0 as i64) >= orig_nslots) {
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], base_slot, dst, nslots, bc);
                jit_emit(es, JOP_CALL, dst, r_base, argc, 0, bc);
                sp = base_slot; i += 2; continue;
            }
            jit_emit(es, JOP_CALL, r_base, r_base, argc, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_NEW {
            let argc: i64 = bi.a0;
            let base_slot = sp - argc - 1;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_NEW, r_base, r_base, argc, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_CONCAT {
            let cnt: i64 = bi.a0;
            let base_slot = sp - cnt;
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_CONCAT, r_base, r_base, cnt, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_RETURN {
            sp -= 1;
            let r = jit_read_slot(es, st[sp], nslots + sp, bc);
            jit_emit(es, JOP_RET, r, 0, 0, 0, bc);
            prev_falls = false; i += 1; continue;
        }
        if op == OP_RET_UNDEF {
            jit_emit(es, JOP_RET_UNDEF, 0, 0, 0, 0, bc);
            prev_falls = false; i += 1; continue;
        }
        if op == OP_THROW {
            sp -= 1;
            let r = jit_read_slot(es, st[sp], nslots + sp, bc);
            jit_emit(es, JOP_THROW, r, 0, 0, 0, bc);
            prev_falls = false; i += 1; continue;
        }
        if op == OP_COMPLETION {
            sp -= 1;
            let r = jit_read_slot(es, st[sp], nslots + sp, bc);
            jit_emit(es, JOP_COMPLETION, r, 0, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_EXP || op == OP_INSTANCEOF || op == OP_IN || op == OP_DEL_ELEM {
            jit_flush_globals(es, st[..], sp - 2, nslots, bc);
            let ra = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let rb = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let dst = nslots + sp - 2;
            let jop = if op == OP_EXP { JOP_EXP }
                      else if op == OP_INSTANCEOF { JOP_INSTANCEOF }
                      else if op == OP_IN { JOP_IN }
                      else { JOP_DEL_ELEM };
            let aux_v: i64 = if op == OP_INSTANCEOF { jit_add_ic(es, A_PROTOTYPE) as i64 } else { 0 };
            jit_emit(es, jop, dst, ra, rb, aux_v, bc);
            st[sp - 2] = JSlot { kind: SK_REG, val: dst as i32 };
            sp -= 1; i += 1; continue;
        }
        if op == OP_DEL_PROP {
            jit_flush_globals(es, st[..], sp - 1, nslots, bc);
            let ra = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let dst = nslots + sp - 1;
            jit_emit(es, JOP_DEL_PROP, dst, ra, 0, bi.a0, bc);
            st[sp - 1] = JSlot { kind: SK_REG, val: dst as i32 };
            i += 1; continue;
        }
        if op == OP_REGEX {
            let dst = nslots + sp;
            let meta = jit_add_u64(es, (((bi.a0 as i64) as! u32) as u64) | ((((bi.a1 as i64) as! u32) as u64) << 32));
            jit_emit(es, JOP_REGEX, dst, 0, 0, meta, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_JNULLISH {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let cond_r = nslots + sp - 1;
            let dst_r = nslots + sp - 1 - (bi.a0 as i64);
            let tgt_i = off_to_idx[bi.a1] as i64;
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, JOP_JNULLISH, cond_r, dst_r, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_CHECK_OBJ {
            let ra = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 1].kind == SK_GLOB { st[sp - 1] = JSlot { kind: SK_REG, val: ra as i32 }; }
            jit_emit(es, JOP_CHECK_OBJ, ra, 0, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_TO_OBJECT || op == OP_TO_KEY || op == OP_FOR_IN {
            jit_flush_globals(es, st[..], sp - 1, nslots, bc);
            let ra = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let dst = nslots + sp - 1;
            let jop = if op == OP_TO_OBJECT { JOP_TO_OBJ } else if op == OP_TO_KEY { JOP_TO_KEY } else { JOP_FOR_IN };
            jit_emit(es, jop, dst, ra, 0, 0, bc);
            st[sp - 1] = JSlot { kind: SK_REG, val: dst as i32 };
            i += 1; continue;
        }
        if op == OP_DEFINE_ELEM {
            jit_flush_globals(es, st[..], sp - 3, nslots, bc);
            let or = jit_read_slot(es, st[sp - 3], nslots + sp - 3, bc);
            let kr = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let vr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 3].kind == SK_GLOB { st[sp - 3] = JSlot { kind: SK_REG, val: or as i32 }; }
            jit_emit(es, JOP_DEF_ELEM, or, kr, vr, 0, bc);
            sp -= 2; i += 1; continue;
        }
        if op == OP_FOR_IN_NEXT {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let en_r = nslots + sp - 1;
            let dst_r = nslots + sp;
            let tgt_i = off_to_idx[bi.a0] as i64;
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, JOP_FOR_IN_NEXT, dst_r, en_r, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            st[sp] = JSlot { kind: SK_REG, val: dst_r as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_ARRAY_HOLE {
            let ar = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 1].kind == SK_GLOB { st[sp - 1] = JSlot { kind: SK_REG, val: ar as i32 }; }
            jit_emit(es, JOP_ARR_HOLE, ar, 0, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_THIS_GLOBAL {
            let dst = nslots + sp;
            jit_emit(es, JOP_THIS_GLOBAL, dst, 0, 0, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_GET_ITER {
            jit_flush_globals(es, st[..], sp - 1, nslots, bc);
            let sr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let it_r = nslots + sp - 1;
            let nx_r = nslots + sp;
            jit_emit(es, JOP_GET_ITER, it_r, nx_r, sr, 0, bc);
            st[sp - 1] = JSlot { kind: SK_REG, val: it_r as i32 };
            st[sp] = JSlot { kind: SK_REG, val: nx_r as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_ITER_STEP {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let it_r = nslots + sp - 2;
            let dst_r = nslots + sp;
            let tgt_i = off_to_idx[bi.a0] as i64;
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, JOP_ITER_STEP, dst_r, it_r, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            st[sp] = JSlot { kind: SK_REG, val: dst_r as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_ITER_CLOSE {
            jit_flush_globals(es, st[..], sp - 2, nslots, bc);
            let it_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let nx_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_ITER_CLOSE, it_r, nx_r, 0, 0, bc);
            sp -= 2; i += 1; continue;
        }
        if op == OP_TRY_PUSH || op == OP_CATCH_PUSH {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let exc_r = nslots + sp;
            let tgt_i = off_to_idx[bi.a0] as i64;
            if patch_n >= 2048 { compile_fail = true; break; }
            let ej = jit_emit(es, JOP_TRY_PUSH, exc_r, if op == OP_CATCH_PUSH { 1 } else { 0 }, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_TRY_POP {
            jit_emit(es, JOP_TRY_POP, 0, 0, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_LOOP_CATCH {
            jit_emit(es, JOP_LOOP_CATCH, 0, 0, 0, bi.a0, bc);
            i += 1; continue;
        }
        if op == OP_CLOSE_THROW {
            let it_r = jit_read_slot(es, st[sp - 3], nslots + sp - 3, bc);
            let nx_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let e_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_CLOSE_THROW, it_r, nx_r, e_r, 0, bc);
            sp -= 3; prev_falls = false; i += 1; continue;
        }
        if op == OP_RETHROW {
            let e_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_RETHROW, e_r, 0, 0, 0, bc);
            sp -= 1; prev_falls = false; i += 1; continue;
        }
        if op == OP_SAVE_COMPLETION {
            let dst = nslots + sp;
            jit_emit(es, JOP_SAVE_COMPLETION, dst, 0, 0, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_CLOSURE {
            let dst = nslots + sp;
            let cf = es.tmpls[bi.a0].flags;
            let how = if (cf & ((TF_GEN | TF_ASYNC) as u16)) != 0 { 0 } else if (cf & ((TF_ARROW | TF_METHOD) as u16)) == 0 { 1 } else { 2 };
            jit_emit(es, JOP_CLOSURE, dst, bi.a1, how, bi.a0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_ARG {
            st[sp] = JSlot { kind: SK_LOC, val: (arg_base_slot + (bi.a0 as i64)) as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_REST_ARGS {
            st[sp] = JSlot { kind: SK_LOC, val: rest_slot as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_RET {
            let rv = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_MOV, ret_slot, rv, 0, 0, bc);
            sp -= 1; i += 1; continue;
        }
        if op == OP_RETURN_RET {
            jit_emit(es, JOP_RET, ret_slot, 0, 0, 0, bc);
            prev_falls = false; i += 1; continue;
        }
        if op == OP_ITER_VALUE || op == OP_ITER_REST {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let it_r = nslots + sp - 2;
            let nx_r = nslots + sp - 1;
            let dst_r = nslots + sp;
            jit_emit(es, if op == OP_ITER_VALUE { JOP_ITER_VALUE } else { JOP_ITER_REST }, dst_r, it_r, nx_r, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst_r as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SPREAD_OBJ || op == OP_ARRAY_SPREAD {
            jit_flush_globals(es, st[..], sp - 2, nslots, bc);
            let dst_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let src_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 2].kind == SK_GLOB { st[sp - 2] = JSlot { kind: SK_REG, val: dst_r as i32 }; }
            jit_emit(es, if op == OP_SPREAD_OBJ { JOP_SPREAD_OBJ } else { JOP_ARR_SPREAD }, dst_r, src_r, 0, 0, bc);
            sp -= 1; i += 1; continue;
        }
        if op == OP_COPY_REST {
            let n: i64 = bi.a0;
            jit_flush_all(es, st[..], sp, nslots, bc);
            let src_r = nslots + sp - n - 1;
            jit_emit(es, JOP_COPY_REST, src_r, src_r, n, 0, bc);
            sp -= n;
            st[sp - 1] = JSlot { kind: SK_REG, val: src_r as i32 };
            i += 1; continue;
        }
        if op == OP_INIT_FIELDS {
            let f_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let t_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_INIT_FIELDS, f_r, t_r, 0, 0, bc);
            sp -= 2; i += 1; continue;
        }
        if op == OP_SET_FN_NAME {
            let k_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let f_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_SET_FN_NAME, f_r, k_r, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_SET_HOME_OBJ {
            let o_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let f_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 2].kind == SK_GLOB { st[sp - 2] = JSlot { kind: SK_REG, val: o_r as i32 }; }
            if st[sp - 1].kind == SK_GLOB { st[sp - 1] = JSlot { kind: SK_REG, val: f_r as i32 }; }
            jit_emit(es, JOP_SET_HOME_OBJ, f_r, o_r, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_SET_HOME_OBJ_K {
            let o_r = jit_read_slot(es, st[sp - 3], nslots + sp - 3, bc);
            let k_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let f_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 3].kind == SK_GLOB { st[sp - 3] = JSlot { kind: SK_REG, val: o_r as i32 }; }
            if st[sp - 2].kind == SK_GLOB { st[sp - 2] = JSlot { kind: SK_REG, val: k_r as i32 }; }
            if st[sp - 1].kind == SK_GLOB { st[sp - 1] = JSlot { kind: SK_REG, val: f_r as i32 }; }
            jit_emit(es, JOP_SET_HOME_OBJ, f_r, o_r, k_r, 1, bc);
            i += 1; continue;
        }
        if op == OP_SET_PROTO_LIT {
            let o_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let p_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 2].kind == SK_GLOB { st[sp - 2] = JSlot { kind: SK_REG, val: o_r as i32 }; }
            jit_emit(es, JOP_SET_PROTO_LIT, o_r, p_r, 0, 0, bc);
            sp -= 1; i += 1; continue;
        }
        if op == OP_CALL_SPREAD {
            let base_slot = sp - 3;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_CALL_SPREAD, r_base, r_base, 0, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_THROW_CONST {
            jit_emit(es, JOP_THROW_CONST, 0, 0, 0, bi.a0, bc);
            prev_falls = false; i += 1; continue;
        }
        if op == OP_THROW_TDZ {
            jit_emit(es, JOP_THROW_TDZ, 0, 0, 0, bi.a0, bc);
            prev_falls = false; i += 1; continue;
        }
        if op == OP_DEFINE_ACCESSOR {
            jit_flush_globals(es, st[..], sp - 3, nslots, bc);
            let o_r = jit_read_slot(es, st[sp - 3], nslots + sp - 3, bc);
            let k_r = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            let f_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 3].kind == SK_GLOB { st[sp - 3] = JSlot { kind: SK_REG, val: o_r as i32 }; }
            jit_emit(es, JOP_DEF_ACCESSOR, o_r, k_r, f_r, ((bi.a0 as i64) & 3) | (((bi.a1 as i64) & 1) << 2), bc);
            sp -= 2; i += 1; continue;
        }
        if op == OP_GET_SUPER {
            let base_slot = sp - 3;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_GET_SUPER, r_base, r_base, 0, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_SET_SUPER {
            let base_slot = sp - 4;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_SET_SUPER, r_base, r_base, 0, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_CLASS {
            var super_r: i64 = 255;
            if bi.a1 != 0 {
                super_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
                sp -= 1;
            }
            jit_flush_globals(es, st[..], sp, nslots, bc);
            let dst = nslots + sp;
            let meta = es.jit_consts.len;
            es.jit_consts.push((((bi.a0 as! u32) as u64) << 32) | ((bi.a2 as! u32) as u64));
            jit_emit(es, JOP_CLASS, dst, super_r, bi.a3 as i64, meta, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            st[sp + 1] = JSlot { kind: SK_REG, val: (dst + 1) as i32 };
            sp += 2; i += 1; continue;
        }
        if op == OP_CLASS_METHOD {
            let base_slot = sp - 4;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_CLASS_METHOD, r_base, bi.a0 as i64, bi.a1 as i64, 0, bc);
            sp = base_slot + 2; i += 1; continue;
        }
        if op == OP_CLASS_FIELD {
            let base_slot = sp - 4;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_CLASS_FIELD, r_base, bi.a0 as i64, 0, 0, bc);
            sp = base_slot + 2; i += 1; continue;
        }
        if op == OP_CLASS_STATIC_BLOCK {
            let base_slot = sp - 3;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_CLASS_STATIC_BLOCK, r_base, 0, 0, 0, bc);
            sp = base_slot + 2; i += 1; continue;
        }
        if op == OP_ARG_MAP {
            jit_flush_local(es, st[..], sp, bi.a1 as i64, nslots, bc);
            jit_emit(es, JOP_ARG_MAP, bi.a0 as i64, bi.a1 as i64, if has_own_env { 1 } else { 0 }, bi.a2 as i64, bc);
            i += 1; continue;
        }
        if op == OP_ARG_LOAD {
            jit_flush_one(es, st[..], sp - 1, nslots, bc);
            let v_r = nslots + sp - 1;
            jit_emit(es, JOP_ARG_LOAD, v_r, bi.a0 as i64, bi.a2 as i64, bi.a1 as i64, bc);
            i += 1; continue;
        }
        if op == OP_ARG_SYNC {
            let v_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            jit_emit(es, JOP_ARG_SYNC, v_r, bi.a0 as i64, bi.a2 as i64, bi.a1 as i64, bc);
            i += 1; continue;
        }
        if op == OP_SUPER_CALL {
            let argc: i64 = bi.a0;
            let base_slot = sp - argc - 2;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_SUPER_CALL, r_base, r_base, argc, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_SUPER_CALL_SPREAD {
            let base_slot = sp - 3;
            jit_flush_globals(es, st[..], base_slot, nslots, bc);
            for k in base_slot..sp { jit_flush_one(es, st[..], k, nslots, bc); }
            let r_base = nslots + base_slot;
            jit_emit(es, JOP_SUPER_CALL_SPREAD, r_base, r_base, 0, 0, bc);
            st[base_slot] = JSlot { kind: SK_REG, val: r_base as i32 };
            sp = base_slot + 1; i += 1; continue;
        }
        if op == OP_DEFAULT_SUPER {
            jit_flush_all(es, st[..], sp, nslots, bc);
            jit_emit(es, JOP_DEFAULT_SUPER, 0, 0, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_INIT_THIS {
            let hops: i64 = bi.a0;
            let slot: i64 = bi.a1;
            if hops == 0 {
                jit_flush_local(es, st[..], sp, slot, nslots, bc);
            } else {
                jit_flush_globals(es, st[..], sp - 1, nslots, bc);
            }
            let r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if st[sp - 1].kind != SK_LOC { st[sp - 1] = JSlot { kind: SK_REG, val: r as i32 }; }
            jit_emit(es, JOP_INIT_THIS, r, hops, 0, slot, bc);
            i += 1; continue;
        }
        compile_fail = true;
        break;
    }
    if compile_fail {
        es.jit_code.resize(code_mark);
        es.jit_consts.resize(const_mark);
        es.jit_f64s.resize(f64_mark);
        es.jit_ic.resize(ic_mark);
        es.jit_osr.resize(osr_mark);
        return -1;
    }

    for k in patch_n {
        let j = patch_jpc[k] as i64;
        let ti = patch_tgt_idx[k] as i64;
        let target_jpc = inst_to_jpc[ti];
        if target_jpc < 0 {
            es.jit_code.resize(code_mark);
            es.jit_consts.resize(const_mark);
            es.jit_f64s.resize(f64_mark);
            es.jit_ic.resize(ic_mark);
            es.jit_osr.resize(osr_mark);
            return -1;
        }
        es.jit_code[j].aux = target_jpc;
    }

    for k in scan_n {
        let j = scan_jpc[k] as i64;
        let si = scan_ins[k] as i64;
        let bi = ins[si];
        let top_i = off_to_idx[bi.a0] as i64;
        let ex_i = off_to_idx[bi.a3] as i64;
        let top_jpc = inst_to_jpc[top_i] as i64;
        let ex_jpc = inst_to_jpc[ex_i] as i64;
        let top_bc = ins[top_i];
        let meta = es.jit_consts.len;
        if bi.a1 == SCAN_TRUTHY {
            let bd_i = off_to_idx[bi.a2] as i64;
            let bd_jpc = inst_to_jpc[bd_i] as i64;
            es.jit_consts.push(top_jpc as! u64);
            es.jit_consts.push(bd_jpc as! u64);
            es.jit_consts.push(ex_jpc as! u64);
            es.jit_consts.push((top_bc.op as i64) as! u64);
        } else if bi.a1 == SCAN_FILL {
            let v_ins = ins[top_i + 1];
            var vu: u64 = PV_UNDEF;
            if v_ins.op == OP_CONST { vu = es.consts[v_ins.a0]; }
            else if v_ins.op == OP_STR { vu = pv_tag(VK_STR, v_ins.a0); }
            else if v_ins.op == OP_NULL { vu = PV_NULL; }
            else if v_ins.op == OP_TRUE { vu = PV_TRUE; }
            else if v_ins.op == OP_FALSE { vu = PV_FALSE; }
            es.jit_consts.push(top_jpc as! u64);
            es.jit_consts.push(ex_jpc as! u64);
            es.jit_consts.push(vu);
            let hdr = (((top_bc.op as i64) as! u64) << 32) | (((top_bc.a1 as i64) as! u32) as u64);
            es.jit_consts.push(hdr);
        } else {
            let bd_i = off_to_idx[bi.a2] as i64;
            let bd_jpc = inst_to_jpc[bd_i] as i64;
            let op_ins = ins[off_to_idx[bi.a1] as i64];
            let nu = if op_ins.op == OP_CONST { es.consts[op_ins.a0] } else { PV_UNDEF };
            es.jit_consts.push(top_jpc as! u64);
            es.jit_consts.push(bd_jpc as! u64);
            es.jit_consts.push(ex_jpc as! u64);
            es.jit_consts.push((if bi.op == OP_SCAN_RESULT { 1 } else { 0 }) as! u64);
            es.jit_consts.push(nu);
        }
        es.jit_code[j].aux = meta as i32;
    }

    for k in red_n {
        let j = red_jpc[k] as i64;
        let ri = red_ins[k] as i64;
        let bi = ins[ri];
        let plan_id: i64 = bi.a0;
        let plan = es.reductions[plan_id];
        let top_jpc = inst_to_jpc[off_to_idx[plan.top] as i64] as i64;
        let ex_jpc = inst_to_jpc[off_to_idx[code_operand(es, cstart + plan.exit)] as i64] as i64;
        let meta = es.jit_consts.len;
        es.jit_consts.push(top_jpc as! u64);
        es.jit_consts.push(ex_jpc as! u64);
        es.jit_consts.push(plan_id as! u64);
        es.jit_consts.push((if bi.op == OP_REDUCE_RESULT { 1 } else { 0 }) as! u64);
        es.jit_code[j].aux = meta as i32;
    }

    // Pass 3: Post-emit peephole fusion on JInst, then pack into es.jit_ops (8 bytes per op)!
    let code_end = es.jit_code.len;
    let flen = code_end - code_mark;
    if flen > 8192 {
        es.jit_code.resize(code_mark);
        es.jit_consts.resize(const_mark);
        es.jit_f64s.resize(f64_mark);
        es.jit_ic.resize(ic_mark);
        es.jit_osr.resize(osr_mark);
        return -1;
    }
    let jtgt = jc_jtgt[..];
    for k in flen { jtgt[k] = false; }
    for k in osr_mark..es.jit_osr.len {
        let rel = (es.jit_osr[k].jpc as i64) - code_mark;
        if rel >= 0 && rel < flen { jtgt[rel] = true; }
    }
    for j in code_mark..code_end {
        let jop = es.jit_code[j].op;
        if (jop >= JOP_LT_RR_JF && jop <= JOP_STEP_DEC) || jop == JOP_JNULLISH || jop == JOP_FOR_IN_NEXT ||
           jop == JOP_ITER_STEP || jop == JOP_TRY_PUSH {
            let rel = (es.jit_code[j].aux as i64) - code_mark;
            if rel >= 0 && rel < flen { jtgt[rel] = true; }
        } else if jop == JOP_SCAN_TRUTHY || jop == JOP_SCAN_FILL || jop == JOP_REDUCE || jop == JOP_SCAN_LOOP {
            let mi = es.jit_code[j].aux as i64;
            let r0 = (es.jit_consts[mi] as! i64) - code_mark;
            let r1 = (es.jit_consts[mi + 1] as! i64) - code_mark;
            if r0 >= 0 && r0 < flen { jtgt[r0] = true; }
            if r1 >= 0 && r1 < flen { jtgt[r1] = true; }
            if jop == JOP_SCAN_TRUTHY || jop == JOP_SCAN_LOOP {
                let r2 = (es.jit_consts[mi + 2] as! i64) - code_mark;
                if r2 >= 0 && r2 < flen { jtgt[r2] = true; }
            }
        }
    }
    for j in code_mark..code_end {
        let cur = es.jit_code[j];
        if cur.op == JOP_STEP_INC {
            let tgt = cur.aux as i64;
            if tgt >= code_mark && tgt + 1 < code_end {
                let hdr = es.jit_code[tgt];
                if hdr.a == cur.a {
                    if hdr.op == JOP_LT_RR_JF {
                        es.jit_code[j] = JInst { op: JOP_INC_LT_RR_JMP, a: cur.a, b: hdr.b, c: 0, aux: tgt as i32, bc: cur.bc };
                    } else if hdr.op == JOP_LE_RR_JF {
                        es.jit_code[j] = JInst { op: JOP_INC_LE_RR_JMP, a: cur.a, b: hdr.b, c: 0, aux: tgt as i32, bc: cur.bc };
                    } else if hdr.op == JOP_LT_LEN_JF {
                        es.jit_code[j] = JInst { op: JOP_INC_LT_LEN_JMP, a: cur.a, b: hdr.b, c: 0, aux: tgt as i32, bc: cur.bc };
                    } else if hdr.op == JOP_LT_RI_JF {
                        es.jit_code[j] = JInst { op: JOP_INC_LT_RI_JMP, a: cur.a, b: hdr.b, c: 0, aux: tgt as i32, bc: cur.bc };
                    }
                }
            }
        }
        // Generalized ToInt32 fusion: (a + b) | 0, (a - b) | 0, (a * k) | 0!
        if (cur.op == JOP_ADD_RR || cur.op == JOP_SUB_RR || cur.op == JOP_MUL_RI) &&
           (cur.a as i64) >= nslots && j + 1 < code_end && !jtgt[j + 1 - code_mark] {
            let nxt = es.jit_code[j + 1];
            if nxt.op == JOP_BOR_RI && nxt.b == cur.a && nxt.aux == 0 {
                let fop = if cur.op == JOP_ADD_RR { JOP_ADD_I32_RR }
                          else if cur.op == JOP_SUB_RR { JOP_SUB_I32_RR }
                          else { JOP_MUL_I32_RI };
                es.jit_code[j] = JInst { op: fop, a: nxt.a, b: cur.b, c: cur.c, aux: cur.aux, bc: cur.bc };
                es.jit_code[j + 1].op = JOP_NOP;
            }
        }
        if cur.op == JOP_ADD_RR && cur.a == cur.b && j + 1 < code_end && !jtgt[j + 1 - code_mark] && es.jit_code[j + 1].op == JOP_JMP {
            let tgt = es.jit_code[j + 1].aux as i64;
            if tgt >= code_mark && tgt + 1 < code_end {
                let hdr = es.jit_code[tgt];
                if hdr.op == JOP_LE_RR_JF && hdr.a == cur.a {
                    es.jit_code[j] = JInst { op: JOP_ADD_LE_RR_JMP, a: cur.a, b: cur.c, c: hdr.b, aux: tgt as i32, bc: cur.bc };
                    es.jit_code[j + 1].op = JOP_NOP;
                }
            }
        }
        if cur.op == JOP_GET_PROP_IC && (cur.a as i64) >= nslots && j + 1 < code_end && !jtgt[j + 1 - code_mark] {
            let ic_rel = (cur.aux as i64) - ic_mark;
            if ic_rel >= 0 && ic_rel < 256 {
                let nxt = es.jit_code[j + 1];
                if nxt.op == JOP_JF && nxt.c == 0 && nxt.a == cur.a {
                    es.jit_code[j] = JInst { op: JOP_GET_PROP_IC_JF, a: cur.b, b: ic_rel as i16, c: 0, aux: nxt.aux, bc: cur.bc };
                    es.jit_code[j + 1].op = JOP_NOP;
                } else if nxt.op == JOP_SEQ_RI_JF && nxt.c == 0 && nxt.a == cur.a {
                    es.jit_code[j] = JInst { op: JOP_PROP_SEQ_JF, a: cur.b, b: ic_rel as i16, c: nxt.b, aux: nxt.aux, bc: cur.bc };
                    es.jit_code[j + 1].op = JOP_NOP;
                }
            }
        }
        if cur.op == JOP_GET_ELEM_RR && (cur.a as i64) >= nslots && j + 1 < code_end && !jtgt[j + 1 - code_mark] {
            let nxt = es.jit_code[j + 1];
            if nxt.op == JOP_JF && nxt.c == 0 && nxt.a == cur.a {
                es.jit_code[j] = JInst { op: JOP_GET_ELEM_JF, a: cur.b, b: cur.c, c: 0, aux: nxt.aux, bc: cur.bc };
                es.jit_code[j + 1].op = JOP_NOP;
            }
        }
        // Fuse plain object literals {k0: v0, ..., k_{N-1}: v_{N-1}} into JOP_NEW_OBJ_LIT (op 136),
        // or mark distinct fields on freshly created object literals for direct add_prop!
        if cur.op == JOP_NEW_OBJ {
            let obj_r = cur.a;
            var def_pos: i64[8] = [0; 8];
            var def_key: i32[8] = [-1; 8];
            var ndef: i64 = 0;
            var can_fuse = true;
            var max_jmp: i64 = -1;
            var max_jmp_at_last: i64 = -1;
            let win_end = min(code_end, j + 48);
            var k = j + 1;
            while k < win_end && ndef < 8 {
                let ins_k = es.jit_code[k];
                let kop = ins_k.op;
                if kop == JOP_DEF_FIELD && ins_k.a == obj_r {
                    var dup = false;
                    for s in ndef { if def_key[s] == ins_k.aux { dup = true; break; } }
                    if dup { break; }
                    if ins_k.b == obj_r || max_jmp > k { can_fuse = false; }
                    def_pos[ndef] = k;
                    def_key[ndef] = ins_k.aux;
                    ndef += 1;
                    max_jmp_at_last = max_jmp;
                } else if kop == JOP_NOP {
                } else if kop == JOP_MOV {
                    if ins_k.a == obj_r || ins_k.b == obj_r { break; }
                } else if kop == JOP_CONST || kop == JOP_GET_GLOBAL_IC || kop == JOP_GET_VAR {
                    if ins_k.a == obj_r { break; }
                } else if (kop >= JOP_ADD_RR && kop <= JOP_DEC) || (kop >= JOP_ADD_I32_RR && kop <= JOP_MUL_I32_RI) {
                    if ins_k.a == obj_r || ins_k.b == obj_r { break; }
                    if (kop == JOP_ADD_RR || kop == JOP_SUB_RR || kop == JOP_MUL_RR || kop == JOP_DIV_RR ||
                        kop == JOP_MOD_RR || kop == JOP_BAND_RR || kop == JOP_BOR_RR || kop == JOP_BXOR_RR ||
                        kop == JOP_SHL_RR || kop == JOP_SAR_RR || kop == JOP_SHR_RR ||
                        kop == JOP_ADD_I32_RR || kop == JOP_SUB_I32_RR) && ins_k.c == obj_r { break; }
                } else if kop == JOP_CMP_RR || kop == JOP_GET_ELEM_RR {
                    if ins_k.a == obj_r || ins_k.b == obj_r || ins_k.c == obj_r { break; }
                } else if kop == JOP_GET_PROP_IC {
                    if ins_k.a == obj_r || ins_k.b == obj_r { break; }
                } else if (kop >= JOP_LT_RR_JF && kop <= JOP_JNN) || kop == JOP_GET_PROP_IC_JF ||
                          kop == JOP_PROP_SEQ_JF || kop == JOP_GET_ELEM_JF || kop == JOP_JNULLISH {
                    let tgt = ins_k.aux as i64;
                    if tgt <= k || tgt >= win_end { break; }
                    if kop != JOP_JMP && ins_k.a == obj_r { break; }
                    if (kop == JOP_LT_RR_JF || kop == JOP_LE_RR_JF || kop == JOP_GT_RR_JF || kop == JOP_GE_RR_JF ||
                        kop == JOP_SEQ_RR_JF || kop == JOP_SNE_RR_JF || kop == JOP_LT_LEN_JF ||
                        kop == JOP_GET_ELEM_JF || kop == JOP_JNULLISH) && ins_k.b == obj_r { break; }
                    if tgt > max_jmp { max_jmp = tgt; }
                } else {
                    break;
                }
                k += 1;
            }
            var fused = false;
            if can_fuse && ndef >= 2 && nregs + (ndef - 1) <= JIT_MAX_REGS {
                let last_k = def_pos[ndef - 1];
                if max_jmp_at_last <= last_k {
                    var ext_in = false;
                    for p in code_mark..code_end {
                        if p > j && p <= last_k { continue; }
                        let ip = es.jit_code[p];
                        let pop = ip.op;
                        if (pop >= JOP_LT_RR_JF && pop <= JOP_ADD_LE_RR_JMP) ||
                           pop == JOP_GET_PROP_IC_JF || pop == JOP_PROP_SEQ_JF || pop == JOP_GET_ELEM_JF ||
                           pop == JOP_ADD_INC_LT_RI_JMP || pop == JOP_JNULLISH ||
                           pop == JOP_FOR_IN_NEXT || pop == JOP_ITER_STEP || pop == JOP_TRY_PUSH {
                            let pt = ip.aux as i64;
                            if pt > j && pt <= last_k { ext_in = true; break; }
                        }
                    }
                    if !ext_in {
                        for oi in osr_mark..es.jit_osr.len {
                            let oj = es.jit_osr[oi].jpc as i64;
                            if oj > j && oj <= last_k { ext_in = true; break; }
                        }
                    }
                    if !ext_in {
                        let base_r = nregs;
                        nregs += ndef - 1;
                        let meta_i = es.jit_consts.len;
                        es.jit_consts.push(ndef as! u64);
                        for m in ndef { es.jit_consts.push((def_key[m] as i64) as! u64); }
                        es.jit_code[j] = JInst { op: JOP_NOP, bc: cur.bc };
                        for m in ndef - 1 {
                            let dk = def_pos[m];
                            es.jit_code[dk] = JInst { op: JOP_MOV, a: (base_r + m) as i16, b: es.jit_code[dk].b, c: 0, aux: 0, bc: es.jit_code[dk].bc };
                        }
                        es.jit_code[last_k] = JInst { op: JOP_NEW_OBJ_LIT, a: obj_r, b: base_r as i16, c: es.jit_code[last_k].b, aux: meta_i as i32, bc: es.jit_code[last_k].bc };
                        fused = true;
                    }
                }
            }
            if !fused {
                for m in ndef {
                    let dk = def_pos[m];
                    if jtgt[dk - code_mark] { break; }
                    es.jit_code[dk].c = 1;
                }
            }
        }
    }
    // Second tiny pass: fuse JOP_ADD_RR + JOP_INC_LT_RI_JMP, JOP_SUB_RI + JOP_CALL_GLOBAL1, JOP_ADD_RR + JOP_RET,
    // and tag pure unboxed numeric/i32 inner loops (c=1 for i32, c=2 for f64) on JOP_INC_LT/LE backedges!
    for j in code_mark..code_end - 1 {
        let cur = es.jit_code[j];
        if cur.op == JOP_ADD_RR && cur.a == cur.b && cur.a != cur.c && !jtgt[j + 1 - code_mark] {
            let nxt = es.jit_code[j + 1];
            if nxt.op == JOP_INC_LT_RI_JMP && nxt.a == cur.c {
                es.jit_code[j] = JInst { op: JOP_ADD_INC_LT_RI_JMP, a: cur.a, b: nxt.a, c: nxt.b, aux: nxt.aux, bc: cur.bc };
                es.jit_code[j + 1].op = JOP_NOP;
            }
        } else if cur.op == JOP_GE_RI_JF && !jtgt[j + 1 - code_mark] {
            let nxt = es.jit_code[j + 1];
            if nxt.op == JOP_LE_RI_JF && nxt.a == cur.a && nxt.aux == cur.aux {
                es.jit_code[j] = JInst { op: JOP_RANGE_JF, a: cur.a, b: cur.b, c: nxt.b, aux: cur.aux, bc: cur.bc };
            }
        } else if cur.op == JOP_SUB_RI && (cur.a as i64) >= nslots && !jtgt[j + 1 - code_mark] {
            let f_rel = (cur.aux as i64) - f64_mark;
            let nxt = es.jit_code[j + 1];
            if f_rel >= 0 && f_rel < 256 && nxt.op == JOP_CALL_GLOBAL1 && nxt.b == cur.a {
                es.jit_code[j] = JInst { op: JOP_CALL_GLOBAL1_SUB, a: nxt.a, b: cur.b, c: f_rel as i16, aux: nxt.aux, bc: nxt.bc };
                es.jit_code[j + 1].op = JOP_NOP;
            }
        } else if cur.op == JOP_ADD_RR && cur.a >= nslots && !jtgt[j + 1 - code_mark] && (flags & TF_DERIVED) == 0 {
            let nxt = es.jit_code[j + 1];
            if nxt.op == JOP_RET && nxt.a == cur.a {
                es.jit_code[j] = JInst { op: JOP_RET_ADD_RR, a: 0, b: cur.b, c: cur.c, aux: 0, bc: nxt.bc };
                es.jit_code[j + 1].op = JOP_NOP;
            }
        }
    }
    for j in code_mark..code_end {
        let cur = es.jit_code[j];
        if cur.op == JOP_INC_LT_RI_JMP || cur.op == JOP_INC_LT_RR_JMP || cur.op == JOP_INC_LE_RR_JMP {
            let hdr = cur.aux as i64;
            let b0 = hdr + 1;
            if b0 < j && j - b0 <= 12 && (cur.a as i64) < 16 && (cur.op == JOP_INC_LT_RI_JMP || (cur.b as i64) < 16) {
                var all_i32 = true;
                var all_f64 = true;
                var nops: i64 = 0;
                for k in b0..j {
                    if jtgt[k - code_mark] { all_i32 = false; all_f64 = false; break; }
                    let ik = es.jit_code[k];
                    let kop = ik.op;
                    if kop == JOP_NOP { continue; }
                    nops += 1;
                    if (ik.a as i64) >= 16 || ik.a == cur.a || (cur.op != JOP_INC_LT_RI_JMP && ik.a == cur.b) {
                        all_i32 = false; all_f64 = false; break;
                    }
                    if kop == JOP_ADD_I32_RR || kop == JOP_SUB_I32_RR || kop == JOP_BAND_RR || kop == JOP_BOR_RR || kop == JOP_BXOR_RR {
                        all_f64 = false;
                        if (ik.b as i64) >= 16 || (ik.c as i64) >= 16 { all_i32 = false; break; }
                    } else if kop == JOP_MUL_I32_RI {
                        all_f64 = false;
                        if (ik.b as i64) >= 16 { all_i32 = false; break; }
                        let kv = es.jit_f64s[ik.aux];
                        if !(kv >= -1048576.0 && kv <= 1048576.0 && ((kv as! i32) as f64) == kv) { all_i32 = false; break; }
                    } else if kop == JOP_BAND_RI || kop == JOP_BOR_RI || kop == JOP_BXOR_RI || kop == JOP_SHL_RI || kop == JOP_SAR_RI {
                        all_f64 = false;
                        if (ik.b as i64) >= 16 { all_i32 = false; break; }
                    } else if kop == JOP_MOV {
                        if (ik.b as i64) >= 16 { all_i32 = false; all_f64 = false; break; }
                    } else if kop == JOP_ADD_RR || kop == JOP_SUB_RR || kop == JOP_MUL_RR || kop == JOP_DIV_RR {
                        all_i32 = false;
                        if (ik.b as i64) >= 16 || (ik.c as i64) >= 16 { all_f64 = false; break; }
                    } else if kop == JOP_ADD_RI || kop == JOP_SUB_RI || kop == JOP_MUL_RI || kop == JOP_DIV_RI || kop == JOP_NEG || kop == JOP_INC || kop == JOP_DEC {
                        all_i32 = false;
                        if (ik.b as i64) >= 16 { all_f64 = false; break; }
                    } else {
                        all_i32 = false; all_f64 = false; break;
                    }
                }
                if nops > 0 && all_i32 { es.jit_code[j].c = 1; }
                else if nops > 0 && all_f64 { es.jit_code[j].c = 2; }
            }
        }
    }

    // Pack into compact 8-byte es.jit_ops + cold es.jit_bc arrays!
    for j in code_mark..code_end {
        let inst = es.jit_code[j];
        es.jit_ops.push(jit_pack_op(inst.op, inst.a as i64, inst.b as i64, inst.c as i64, inst.aux as i64));
        es.jit_bc.push(inst.bc);
    }

    let fn_id = es.jit_fns.len;
    // Pack f64_mark and const_mark cleanly: store f64_mark in ic_len? Better: we have ic_start/ic_len on JFn;
    // store f64_base/const_base in a 2-u64 header? Wait: JOP_*_RI_JF uses relative index from f64_mark/const_mark,
    // so let's store f64_mark in osr_len high bits or simply store a 2-slot entry in jit_osr? No — even cleaner:
    // keep JOP_LT_RI_JF using relative offset from f64_mark only if we know f64_mark! Store f64_mark & const_mark
    // in es.jit_consts? Even simpler: store them in JFn — let's put f64_mark in ic_len (not used anywhere else)
    // and const_mark? Wait: we only ever need f64_mark and const_mark per fn! Let's pack them in es.jit_osr? No:
    // just keep f64_mark in es.jit_consts at `const_mark`! Wait: check below — we pass `f64_base` and `const_base`!
    // Actually we can store `(f64_mark, const_mark)` right in `es.jit_consts`? No, easiest of all:
    // store `es.jit_f64s` slice starting at `f64_mark` and `es.jit_consts` starting at `const_mark`!
    // Wait: where do we save `f64_mark` and `const_mark` on JFn? Look at JFn:
    // `ic_len` is unused at runtime! Let's save `f64_mark` in `ic_len` and for `JOP_SEQ_RI_JF` / `JOP_PROP_SEQ_JF`,
    // `const_mark` is saved at `es.jit_bc`? No — just reserve 1 slot in `es.jit_ic` at `ic_start`?
    // Even cleaner: `ic_start` is the first IC; reserve 1 metadata JIC at `ic_start` where `.prop = f64_mark`, `.off = const_mark`!
    // Wait: `jit_add_ic` already appended at `ic_mark..es.jit_ic.len`, so let's put the metadata JIC at `es.jit_ic.len`
    // and store its index in `ic_len`! Then `es.jit_ic[jf.ic_len].prop` == `f64_mark` and `.off` == `const_mark`!
    let meta_ic = es.jit_ic.len;
    es.jit_ic.push(JIC { key: -1, obj: rest_slot as i32, prop: f64_mark as i32, off: const_mark as i32, ver: rest_idx as i32, kind: nregs as i32 });

    var jflags: u16 = tmpl.flags & 0x03FF;
    if clean_side(es, t) { jflags = jflags | JF_PRELUDE; }
    if max_arg_idx >= 0 || rest_idx >= 0 { jflags = jflags & (~(TF_SIMPLE_PARAMS as u16)); }
    if rest_idx >= 0 { jflags = jflags | JF_HAS_REST; }
    // For a function this short, entering compiled code takes longer than interpreting it.
    var short = nins <= 64;
    for k in nins {
        let op: i64 = ins[k].op;
        if is_loop_head[k] || op == OP_CALL || op == OP_CALL_SPREAD || op == OP_NEW ||
           op == OP_SUPER_CALL || op == OP_SUPER_CALL_SPREAD || op == OP_DEFAULT_SUPER { short = false; break; }
    }
    let is_host_leaf = t < es.tmpl_tier.len && es.tmpl_tier[t] < -1;
    if has_own_env {
        jflags = jflags | JF_OWN_ENV;
    } else {
        // A handler does not know the frames of a direct self-call.
        if !uses_this && !uses_other_pseudo && !has_self_slot && !has_scan_reduce && !has_try && max_arg_idx < 0 && rest_idx < 0 && !is_host_leaf && (flags & TF_DERIVED) == 0 { jflags = jflags | JF_FAST_SELF; }
        if !uses_other_pseudo && !is_host_leaf && (flags & TF_DERIVED) == 0 { jflags = jflags | JF_FAST_CALL; }
    }
    es.jit_fns.push(JFn {
        tmpl: t as i32,
        code_start: code_mark as i32,
        code_len: (code_end - code_mark) as i32,
        nregs: nregs as i16,
        nslots: nslots as i16,
        nparams: if max_arg_idx >= 0 { (max_arg_idx + 1) as i16 } else { tmpl.nparams as i16 },
        param_start: if max_arg_idx >= 0 { arg_base_slot as i16 } else { tmpl.param_start },
        this_slot: tmpl.this_slot,
        self_slot: tmpl.self_slot,
        flags: jflags,
        osr_start: osr_mark as i32,
        osr_len: (es.jit_osr.len - osr_mark) as i32,
        ic_start: ic_mark as i32,
        ic_len: meta_ic as i32,
        leaf: is_host_leaf && !has_own_env && !uses_other_pseudo,
        short: short,
    });
    return fn_id;
}

// ---------------------------------------------------------------------------
// Ultra-Lean Register-Pinned Inner Loops (zero Es& derefs, minimal register pressure!)

// General Unboxed i32 / f64 Inner-Loop Executors (stack-local registers, zero NaN-boxing per iter!)

fn jit_run_i32_loop(
    ops: const u64[:],
    f64s: const f64[:],
    regs: u64[:],
    hdr: i64,
    back_jpc: i64,
    idx_r: i64,
    start_i: i64,
    end_excl: i64,
    turns_in: i64
) -> i64, i64 {
    let rem = min(turns_in, end_excl - start_i);
    if rem <= 4 { return 0, turns_in; }
    var iv: i32[16] = [0; 16];
    var valid: u32 = 0;
    let nr = min(16, regs.len);
    for r in nr {
        let u = regs[r];
        if u < PV_TAG {
            let fv = binary::f64_of_bits(u);
            if fv >= -2147483648.0 && fv <= 2147483647.0 {
                let x = fv as! i32;
                if (x as f64) == fv { iv[r] = x; valid = valid | (1 << (r as! u32)); }
            }
        }
    }
    var bop: u8[12] = [0; 12];
    var ba: u8[12] = [0; 12];
    var bb: u8[12] = [0; 12];
    var bc: u8[12] = [0; 12];
    var bk: i32[12] = [0; 12];
    var nbody: i64 = 0;
    var read_mask: u32 = 0;
    var write_mask: u32 = 0;
    for k in hdr + 1..back_jpc {
        let w = ops[k];
        let op = (w & 255) as! u8;
        if op == 0 { continue; }
        let a = ((w >> 8) & 255) as! u8;
        let b = ((w >> 16) & 255) as! u8;
        let c = ((w >> 24) & 255) as! u8;
        let aux = (w >> 32) as! i32;
        if (write_mask & (1 << (b as u32))) == 0 { read_mask = read_mask | (1 << (b as u32)); }
        if op == 89 || op == 90 || op == 13 || op == 15 || op == 17 {
            if (write_mask & (1 << (c as u32))) == 0 { read_mask = read_mask | (1 << (c as u32)); }
        }
        write_mask = write_mask | (1 << (a as u32));
        bop[nbody] = op; ba[nbody] = a; bb[nbody] = b; bc[nbody] = c;
        bk[nbody] = if op == 91 { f64s[aux as i64] as! i32 } else { aux };
        nbody += 1;
    }
    if (read_mask & (~valid)) != 0 { return 0, turns_in; }
    var idx: i32 = start_i as! i32;
    let end_i: i32 = (start_i + rem) as! i32;
    // Fast unrolled path for 2-op i32 loop bodies (e.g. s = (s + (i * k | 0)) | 0, hash/PRNG step).
    if nbody == 2 {
        let op0 = bop[0]; let a0 = ba[0] as i64; let b0 = bb[0] as i64; let c0 = bc[0] as i64; let k0 = bk[0];
        let op1 = bop[1]; let a1 = ba[1] as i64; let b1 = bb[1] as i64; let c1 = bc[1] as i64; let k1 = bk[1];
        if op0 == 91 && op1 == 89 {
            while idx < end_i {
                iv[idx_r] = idx;
                iv[a0] = iv[b0] * k0;
                iv[a1] = iv[b1] + iv[c1];
                idx += 1;
            }
        } else {
            while idx < end_i {
                iv[idx_r] = idx;
                match op0 {
                    89 => { iv[a0] = iv[b0] + iv[c0]; }, 90 => { iv[a0] = iv[b0] - iv[c0]; },
                    91 => { iv[a0] = iv[b0] * k0; }, 13 => { iv[a0] = iv[b0] & iv[c0]; },
                    14 => { iv[a0] = iv[b0] & k0; }, 15 => { iv[a0] = iv[b0] | iv[c0]; },
                    16 => { iv[a0] = iv[b0] | k0; }, 17 => { iv[a0] = iv[b0] ^ iv[c0]; },
                    18 => { iv[a0] = iv[b0] ^ k0; }, 20 => { iv[a0] = iv[b0] << (k0 & 31); },
                    22 => { iv[a0] = iv[b0] >> (k0 & 31); }, 1 => { iv[a0] = iv[b0]; },
                    _ => {},
                }
                match op1 {
                    89 => { iv[a1] = iv[b1] + iv[c1]; }, 90 => { iv[a1] = iv[b1] - iv[c1]; },
                    91 => { iv[a1] = iv[b1] * k1; }, 13 => { iv[a1] = iv[b1] & iv[c1]; },
                    14 => { iv[a1] = iv[b1] & k1; }, 15 => { iv[a1] = iv[b1] | iv[c1]; },
                    16 => { iv[a1] = iv[b1] | k1; }, 17 => { iv[a1] = iv[b1] ^ iv[c1]; },
                    18 => { iv[a1] = iv[b1] ^ k1; }, 20 => { iv[a1] = iv[b1] << (k1 & 31); },
                    22 => { iv[a1] = iv[b1] >> (k1 & 31); }, 1 => { iv[a1] = iv[b1]; },
                    _ => {},
                }
                idx += 1;
            }
        }
    } else {
        while idx < end_i {
            iv[idx_r] = idx;
            for p in nbody {
                let a = ba[p] as i64; let b = bb[p] as i64;
                match bop[p] {
                    89 => { iv[a] = iv[b] + iv[bc[p] as i64]; },
                    90 => { iv[a] = iv[b] - iv[bc[p] as i64]; },
                    91 => { iv[a] = iv[b] * bk[p]; },
                    13 => { iv[a] = iv[b] & iv[bc[p] as i64]; },
                    14 => { iv[a] = iv[b] & bk[p]; },
                    15 => { iv[a] = iv[b] | iv[bc[p] as i64]; },
                    16 => { iv[a] = iv[b] | bk[p]; },
                    17 => { iv[a] = iv[b] ^ iv[bc[p] as i64]; },
                    18 => { iv[a] = iv[b] ^ bk[p]; },
                    20 => { iv[a] = iv[b] << (bk[p] & 31); },
                    22 => { iv[a] = iv[b] >> (bk[p] & 31); },
                    1 => { iv[a] = iv[b]; },
                    _ => {},
                }
            }
            idx += 1;
        }
    }
    iv[idx_r] = idx;
    write_mask = write_mask | (1 << (idx_r as! u32));
    for r in nr {
        if (write_mask & (1 << (r as! u32))) != 0 {
            regs[r] = binary::bits_of_f64((iv[r] as i64) as f64);
        }
    }
    return rem, turns_in - rem;
}

fn jit_run_f64_loop(
    ops: const u64[:],
    f64s: const f64[:],
    regs: u64[:],
    hdr: i64,
    back_jpc: i64,
    idx_r: i64,
    start_i: i64,
    end_excl: i64,
    turns_in: i64
) -> i64, i64 {
    let rem = min(turns_in, end_excl - start_i);
    if rem <= 4 { return 0, turns_in; }
    var fv: f64[16] = [0.0; 16];
    var valid: u32 = 0;
    let nr = min(16, regs.len);
    for r in nr {
        let u = regs[r];
        if u < PV_TAG { fv[r] = binary::f64_of_bits(u); valid = valid | (1 << (r as! u32)); }
    }
    var bop: u8[12] = [0; 12];
    var ba: u8[12] = [0; 12];
    var bb: u8[12] = [0; 12];
    var bc: u8[12] = [0; 12];
    var bfk: f64[12] = [0.0; 12];
    var bik: i32[12] = [0; 12];
    var nbody: i64 = 0;
    var read_mask: u32 = 0;
    var write_mask: u32 = 0;
    for k in hdr + 1..back_jpc {
        let w = ops[k];
        let op = (w & 255) as! u8;
        if op == 0 { continue; }
        let a = ((w >> 8) & 255) as! u8;
        let b = ((w >> 16) & 255) as! u8;
        let c = ((w >> 24) & 255) as! u8;
        let aux = (w >> 32) as! i32;
        if (write_mask & (1 << (b as u32))) == 0 { read_mask = read_mask | (1 << (b as u32)); }
        if op == 3 || op == 5 || op == 7 || op == 9 || op == 13 || op == 15 || op == 17 || op == 89 || op == 90 {
            if (write_mask & (1 << (c as u32))) == 0 { read_mask = read_mask | (1 << (c as u32)); }
        }
        write_mask = write_mask | (1 << (a as u32));
        bop[nbody] = op; ba[nbody] = a; bb[nbody] = b; bc[nbody] = c;
        if op == 4 || op == 6 || op == 8 || op == 10 || op == 91 { bfk[nbody] = f64s[aux as i64]; }
        else { bik[nbody] = aux; }
        nbody += 1;
    }
    if (read_mask & (~valid)) != 0 { return 0, turns_in; }
    var idx = start_i;
    let end_i = start_i + rem;
    while idx < end_i {
        fv[idx_r] = idx as f64;
        for p in nbody {
            let a = ba[p] as i64; let b = bb[p] as i64;
            match bop[p] {
                1 => { fv[a] = fv[b]; },
                3 => { fv[a] = fv[b] + fv[bc[p] as i64]; },
                4 => { fv[a] = fv[b] + bfk[p]; },
                5 => { fv[a] = fv[b] - fv[bc[p] as i64]; },
                6 => { fv[a] = fv[b] - bfk[p]; },
                7 => { fv[a] = fv[b] * fv[bc[p] as i64]; },
                8 => { fv[a] = fv[b] * bfk[p]; },
                9 => { fv[a] = fv[b] / fv[bc[p] as i64]; },
                10 => { fv[a] = fv[b] / bfk[p]; },
                25 => { fv[a] = -fv[b]; },
                32 => { fv[a] = fv[b] + 1.0; },
                33 => { fv[a] = fv[b] - 1.0; },
                _ => {},
            }
        }
        idx += 1;
    }
    fv[idx_r] = idx as f64;
    write_mask = write_mask | (1 << (idx_r as! u32));
    for r in nr {
        if (write_mask & (1 << (r as! u32))) != 0 {
            let v = fv[r];
            regs[r] = if v == v { binary::bits_of_f64(v) } else { PV_NAN };
        }
    }
    return rem, turns_in - rem;
}

// A bit operation on whatever is not two ordinary numbers: undefined, null,
// booleans, NaN and very large numbers have fixed values too.
fn jit_bits_value(u: u64) -> f64, bool {
    if u < PV_TAG { return binary::f64_of_bits(u), true; }
    if u == PV_TRUE { return 1.0, true; }
    return 0.0, u == PV_UNDEF || u == PV_NULL || u == PV_FALSE;
}
fn jit_bits_rare(op: u64, ua: u64, ub: u64) -> u64, bool {
    let fa, a_ok = jit_bits_value(ua);
    let fb, b_ok = jit_bits_value(ub);
    if !a_ok || !b_ok { return PV_UNDEF, false; }
    let r = match op {
        13, 14 => to_int32(fa) & to_int32(fb),
        15, 16 => to_int32(fa) | to_int32(fb),
        17, 18 => to_int32(fa) ^ to_int32(fb),
        19, 20 => ((to_int32(fa) << (to_uint32(fb) & 31)) as! i32) as i64,
        21, 22 => to_int32(fa) >> (to_uint32(fb) & 31),
        _ => to_uint32(fa) >> (to_uint32(fb) & 31),
    };
    return binary::bits_of_f64(r as f64), true;
}

// Tier-A: Pure numeric/bitwise/branch/fused-loop kernel (only 7 args -> all in x86-64 regs!).
fn jit_run_num(
    ops: const u64[:],
    f64s: const f64[:],
    consts: const u64[:],
    regs: u64[:],
    jpc_in: i64,
    turns_in: i64,
    f64_base: i64
) -> i64, i64 {
    var jpc = jpc_in;
    var turns = turns_in;
    loop {
        let w = ops[jpc];
        let op = w & 255;
        let a = ((w >> 8) & 255) as! i64;
        let b = ((w >> 16) & 255) as! i64;
        let c = ((w >> 24) & 255) as! i64;
        let aux = ((w >> 32) as! i32) as i64;
        match op {
            0 => { jpc += 1; },
            1 => { regs[a] = regs[b]; jpc += 1; },
            2 => { regs[a] = consts[aux]; jpc += 1; },
            3 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            4 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) + f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            5 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) - binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            6 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) - f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            7 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) * binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            8 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) * f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            9 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) / binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            10 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) / f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            11 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    let fb = binary::f64_of_bits(ub);
                    // The remainder of -0 is -0.
                    if (ua >> 63) == 0 && fa < 4503599627370496.0 && fb > 0.0 && fb < 4503599627370496.0 {
                        let ia = fa as! i64;
                        let ib = fb as! i64;
                        if (ia as f64) == fa && (ib as f64) == fb {
                            regs[a] = binary::bits_of_f64((ia % ib) as f64);
                            jpc += 1; continue;
                        }
                    }
                }
                return jpc, turns;
            },
            12 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    let fb = f64s[aux];
                    if (ua >> 63) == 0 && fa < 4503599627370496.0 && fb > 0.0 && fb < 4503599627370496.0 {
                        let ia = fa as! i64;
                        let ib = fb as! i64;
                        if (ia as f64) == fa && (ib as f64) == fb {
                            regs[a] = binary::bits_of_f64((ia % ib) as f64);
                            jpc += 1; continue;
                        }
                    }
                }
                return jpc, turns;
            },
            13 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua); let fb = binary::f64_of_bits(ub);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 && fb >= -4503599627370496.0 && fb <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) & ((fb as! i64) as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, ub);
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            14 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) & (aux as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            15 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua); let fb = binary::f64_of_bits(ub);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 && fb >= -4503599627370496.0 && fb <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) | ((fb as! i64) as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, ub);
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            16 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) | (aux as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            17 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua); let fb = binary::f64_of_bits(ub);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 && fb >= -4503599627370496.0 && fb <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) ^ ((fb as! i64) as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, ub);
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            18 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) ^ (aux as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            19, 21, 23 => {
                let r, hit = jit_bits_rare(op, regs[b], regs[c]);
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            20 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) << ((aux as! i32) & 31)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            22 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((((fa as! i64) as! i32) >> ((aux as! i32) & 31)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            24 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= 0.0 && fa < 4294967296.0 {
                        regs[a] = binary::bits_of_f64((((fa as! u32) >> ((aux as! u32) & 31)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            25 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = -binary::f64_of_bits(ua);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            32 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) + 1.0;
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            33 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) - 1.0;
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            35 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG {
                    jpc = if binary::f64_of_bits(ua) < binary::f64_of_bits(ub) { jpc + 1 } else { aux };
                } else { return jpc, turns; }
            },
            36 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG {
                    jpc = if binary::f64_of_bits(ua) <= binary::f64_of_bits(ub) { jpc + 1 } else { aux };
                } else { return jpc, turns; }
            },
            37 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG {
                    jpc = if binary::f64_of_bits(ua) > binary::f64_of_bits(ub) { jpc + 1 } else { aux };
                } else { return jpc, turns; }
            },
            38 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG {
                    jpc = if binary::f64_of_bits(ua) >= binary::f64_of_bits(ub) { jpc + 1 } else { aux };
                } else { return jpc, turns; }
            },
            39 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) < f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            40 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) <= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            41 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) > f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            42 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) >= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            154 => {
                let ua = regs[a];
                if ua >= PV_TAG { return jpc, turns; }
                let x = binary::f64_of_bits(ua);
                jpc = if x >= f64s[f64_base + b] && x <= f64s[f64_base + c] { jpc + 2 } else { aux };
            },
            48 => {
                if a == 0 && aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
                jpc = aux;
            },
            49 => {
                let u = regs[a];
                if u < PV_TAG { let n = binary::f64_of_bits(u); jpc = if !(n == 0.0 || n != n) { jpc + 1 } else { aux }; }
                else if u == PV_TRUE { jpc += 1; }
                else if u == PV_FALSE || u == PV_UNDEF || u == PV_NULL { jpc = aux; }
                else if ((u >> 32) & 0xFFFF) == VK_OBJ { jpc += 1; }
                else { return jpc, turns; }
            },
            52 => {
                let u = regs[a];
                if u < PV_TAG {
                    let r = binary::f64_of_bits(u) + 1.0;
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    if aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
                    jpc = aux;
                } else { jpc += 1; }
            },
            54 => {
                let ui = regs[a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let un = regs[b];
                    if un < PV_TAG {
                        let lim = binary::f64_of_bits(un);
                        if ni < lim {
                            if c != 0 && turns > 8 && ni >= 0.0 && ni < 2147483647.0 && lim <= 2147483647.0 {
                                let si = ni as! i64;
                                if (si as f64) == ni {
                                    let ei = if ((lim as! i64) as f64) == lim { lim as! i64 } else { ceil(lim) as! i64 };
                                    let ran, nt = if c == 1 { jit_run_i32_loop(ops, f64s, regs, aux, jpc, a, si, ei, turns) }
                                                  else { jit_run_f64_loop(ops, f64s, regs, aux, jpc, a, si, ei, turns) };
                                    if ran > 0 {
                                        turns = nt;
                                        if turns <= 0 { return aux, 0; }
                                        jpc = aux; continue;
                                    }
                                }
                            }
                            turns -= 1;
                            if turns > 0 { jpc = aux + 1; continue; }
                            return aux, turns;
                        }
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            55 => {
                let ui = regs[a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let un = regs[b];
                    if un < PV_TAG {
                        let lim = binary::f64_of_bits(un);
                        if ni <= lim {
                            if c != 0 && turns > 8 && ni >= 0.0 && ni < 2147483647.0 && lim < 2147483647.0 {
                                let si = ni as! i64;
                                if (si as f64) == ni {
                                    let ei = (floor(lim) as! i64) + 1;
                                    let ran, nt = if c == 1 { jit_run_i32_loop(ops, f64s, regs, aux, jpc, a, si, ei, turns) }
                                                  else { jit_run_f64_loop(ops, f64s, regs, aux, jpc, a, si, ei, turns) };
                                    if ran > 0 {
                                        turns = nt;
                                        if turns <= 0 { return aux, 0; }
                                        jpc = aux; continue;
                                    }
                                }
                            }
                            turns -= 1;
                            if turns > 0 { jpc = aux + 1; continue; }
                            return aux, turns;
                        }
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            57 => {
                let ui = regs[a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let lim = f64s[f64_base + b];
                    if ni < lim {
                        if c != 0 && turns > 8 && ni >= 0.0 && ni < 2147483647.0 && lim <= 2147483647.0 {
                            let si = ni as! i64;
                            if (si as f64) == ni {
                                let ei = if ((lim as! i64) as f64) == lim { lim as! i64 } else { ceil(lim) as! i64 };
                                let ran, nt = if c == 1 { jit_run_i32_loop(ops, f64s, regs, aux, jpc, a, si, ei, turns) }
                                              else { jit_run_f64_loop(ops, f64s, regs, aux, jpc, a, si, ei, turns) };
                                if ran > 0 {
                                    turns = nt;
                                    if turns <= 0 { return aux, 0; }
                                    jpc = aux; continue;
                                }
                            }
                        }
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            58 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG {
                    let na = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    regs[a] = if na == na { binary::bits_of_f64(na) } else { PV_NAN };
                    let uc = regs[c];
                    if uc < PV_TAG && na <= binary::f64_of_bits(uc) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { return jpc, turns; }
            },
            89 => { // JOP_ADD_I32_RR: a = ToInt32(b + c)
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                return jpc, turns;
            },
            90 => { // JOP_SUB_I32_RR: a = ToInt32(b - c)
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) - binary::f64_of_bits(ub);
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                return jpc, turns;
            },
            91 => { // JOP_MUL_I32_RI: a = ToInt32(b * f64s[aux])
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) * f64s[aux];
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                return jpc, turns;
            },
            92 => { // JOP_ADD_INC_LT_RI_JMP: a += b; b += 1; if b < lim goto aux+1 else goto aux
                let us = regs[a]; let ui = regs[b];
                if us < PV_TAG && ui < PV_TAG {
                    var sv = binary::f64_of_bits(us);
                    var iv = binary::f64_of_bits(ui);
                    let lim = f64s[f64_base + c];
                    if aux + 1 == jpc && turns > 1 && iv == iv && lim == lim {
                        var n = turns;
                        var done = false;
                        while n > 0 {
                            sv += iv;
                            iv += 1.0;
                            if !(iv < lim) { done = true; break; }
                            n -= 1;
                        }
                        regs[a] = if sv == sv { binary::bits_of_f64(sv) } else { PV_NAN };
                        regs[b] = binary::bits_of_f64(iv);
                        if done { turns = n; jpc = aux; continue; }
                        return aux, 0;
                    }
                    sv += iv;
                    iv += 1.0;
                    regs[a] = if sv == sv { binary::bits_of_f64(sv) } else { PV_NAN };
                    regs[b] = if iv == iv { binary::bits_of_f64(iv) } else { PV_NAN };
                    if iv < lim {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { return jpc, turns; }
            },
            _ => { return jpc, turns; },
        }
    }
    return jpc, turns;
}

// Tier-B: Ultra-lean self-recursion kernel (only 4 slices! Zero props/ics loads — uses pre-verified self_mask!).
fn jit_run_self(
    ops: const u64[:],
    f64s: const f64[:],
    regs: u64[:],
    ret_stack: u64[:],
    jpc_in: i64,
    rbase_in: i64,
    rfp_in: i64,
    f64_base: i64,
    ic_base: i64,
    self_mask: u64,
    self_start: i64,
    self_nregs: i64,
    self_nslots: i64,
    self_param0: i64
) -> i64, i64, i64, i64 {
    var jpc = jpc_in;
    var rbase = rbase_in;
    var rfp = rfp_in;
    var peak_rbase = rbase_in;
    let max_rbase = regs.len - self_nregs * 2;
    let clear_from = if self_param0 >= 0 { self_param0 + 1 } else { 0 };
    loop {
        let w = ops[jpc];
        let op = w & 255;
        let a = ((w >> 8) & 255) as! i64;
        let b = ((w >> 16) & 255) as! i64;
        let c = ((w >> 24) & 255) as! i64;
        let aux = ((w >> 32) as! i32) as i64;
        match op {
            0 => { jpc += 1; },
            1 => { regs[rbase + a] = regs[rbase + b]; jpc += 1; },
            3 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, rbase, rfp, peak_rbase; }
            },
            4 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) + f64s[aux];
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, rbase, rfp, peak_rbase; }
            },
            5 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) - binary::f64_of_bits(ub);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, rbase, rfp, peak_rbase; }
            },
            6 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) - f64s[aux];
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, rbase, rfp, peak_rbase; }
            },
            7 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) * binary::f64_of_bits(ub);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, rbase, rfp, peak_rbase; }
            },
            8 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) * f64s[aux];
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, rbase, rfp, peak_rbase; }
            },
            35 => {
                let ua = regs[rbase + a]; let ub = regs[rbase + b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) < binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { return jpc, rbase, rfp, peak_rbase; }
            },
            36 => {
                let ua = regs[rbase + a]; let ub = regs[rbase + b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) <= binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { return jpc, rbase, rfp, peak_rbase; }
            },
            39 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) < f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, rbase, rfp, peak_rbase; }
            },
            40 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) <= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, rbase, rfp, peak_rbase; }
            },
            41 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) > f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, rbase, rfp, peak_rbase; }
            },
            42 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) >= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, rbase, rfp, peak_rbase; }
            },
            48 => { jpc = aux; },
            77 => { // JOP_CALL_GLOBAL1 direct self-call (zero props/ics load!)
                let rel = aux - ic_base;
                if rfp < JIT_SELF_DEPTH && rbase <= max_rbase && rel >= 0 && rel < 64 && ((self_mask >> (rel as! u64)) & 1) != 0 {
                    let arg0 = regs[rbase + b];
                    ret_stack[rfp] = (((jpc + 1) as! u64) & 0xFFFFFF) |
                                     (((rbase as! u64) & 0xFFFFFF) << 24) |
                                     (((a as! u64) & 255) << 48);
                    rfp += 1;
                    rbase += self_nregs;
                    if rbase > peak_rbase { peak_rbase = rbase; }
                    if clear_from < self_nslots {
                        for k in clear_from..self_nslots { regs[rbase + k] = PV_UNDEF; }
                    }
                    if self_param0 >= 0 { regs[rbase + self_param0] = arg0; }
                    jpc = self_start;
                    continue;
                }
                return jpc, rbase, rfp, peak_rbase;
            },
            80 => { // JOP_RET
                if rfp > 0 {
                    let rv = regs[rbase + a];
                    rfp -= 1;
                    let tag = ret_stack[rfp];
                    jpc = (tag & 0xFFFFFF) as! i64;
                    rbase -= self_nregs;
                    regs[rbase + (((tag >> 48) & 255) as! i64)] = rv;
                    continue;
                }
                return jpc, rbase, rfp, peak_rbase;
            },
            81 => { // JOP_RET_UNDEF
                if rfp > 0 {
                    rfp -= 1;
                    let tag = ret_stack[rfp];
                    jpc = (tag & 0xFFFFFF) as! i64;
                    rbase -= self_nregs;
                    regs[rbase + (((tag >> 48) & 255) as! i64)] = PV_UNDEF;
                    continue;
                }
                return jpc, rbase, rfp, peak_rbase;
            },
            93 => { // JOP_CALL_GLOBAL1_SUB: a = self(regs[b] - f64s[f64_base + c])
                let rel = aux - ic_base;
                let ub = regs[rbase + b];
                if ub < PV_TAG && rfp < JIT_SELF_DEPTH && rbase <= max_rbase && rel >= 0 && rel < 64 && ((self_mask >> (rel as! u64)) & 1) != 0 {
                    let rv = binary::f64_of_bits(ub) - f64s[f64_base + c];
                    let arg0 = if rv == rv { binary::bits_of_f64(rv) } else { PV_NAN };
                    ret_stack[rfp] = (((jpc + 2) as! u64) & 0xFFFFFF) |
                                     (((rbase as! u64) & 0xFFFFFF) << 24) |
                                     (((a as! u64) & 255) << 48);
                    rfp += 1;
                    rbase += self_nregs;
                    if rbase > peak_rbase { peak_rbase = rbase; }
                    if clear_from < self_nslots {
                        for k in clear_from..self_nslots { regs[rbase + k] = PV_UNDEF; }
                    }
                    if self_param0 >= 0 { regs[rbase + self_param0] = arg0; }
                    jpc = self_start;
                    continue;
                }
                return jpc, rbase, rfp, peak_rbase;
            },
            94 => { // JOP_RET_ADD_RR: return regs[b] + regs[c]
                if rfp > 0 {
                    let ua = regs[rbase + b]; let ub = regs[rbase + c];
                    if ua < PV_TAG && ub < PV_TAG {
                        let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                        let rv = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                        rfp -= 1;
                        let tag = ret_stack[rfp];
                        jpc = (tag & 0xFFFFFF) as! i64;
                        rbase -= self_nregs;
                        regs[rbase + (((tag >> 48) & 255) as! i64)] = rv;
                        continue;
                    }
                }
                return jpc, rbase, rfp, peak_rbase;
            },
            _ => { return jpc, rbase, rfp, peak_rbase; },
        }
    }
    return jpc, rbase, rfp, peak_rbase;
}

// Leaf helpers shared by Tier-C (jit_run_mem) and Tier-D (jit_run_call).

fn jit_str_eq_fast(strs: const Str[:], r1: i64, r2: i64) -> i64 {
    if r1 == r2 { return 1; }
    let sa = strs[r1];
    let sb = strs[r2];
    if sa.len != sb.len { return 0; }
    if sa.atom >= 0 && sb.atom >= 0 { return if sa.atom == sb.atom { 1 } else { 0 }; }
    if sa.hashed && sb.hashed && sa.hash != sb.hash { return 0; }
    return -1;
}

fn jit_str_eq_units(strs: const Str[:], units: const u16[:], r1: i64, r2: i64) -> bool {
    let eq = jit_str_eq_fast(strs, r1, r2);
    if eq >= 0 { return eq != 0; }
    let len1: i64 = strs[r1].len;
    let u1: i64 = strs[r1].start;
    let u2: i64 = strs[r2].start;
    for j in len1 { if units[u1 + j] != units[u2 + j] { return false; } }
    return true;
}

fn jit_u64_seq_fast(strs: const Str[:], u1: u64, u2: u64) -> i64 {
    if u1 < PV_TAG {
        if u2 < PV_TAG { return if binary::f64_of_bits(u1) == binary::f64_of_bits(u2) { 1 } else { 0 }; }
        return 0;
    }
    if u2 < PV_TAG { return 0; }
    if u1 == u2 { return 1; }
    let k1 = (u1 >> 32) & 0xFFFF;
    if k1 != ((u2 >> 32) & 0xFFFF) { return 0; }
    if k1 == VK_STR { return jit_str_eq_fast(strs, ((u1 as! u32) as! i32) as i64, ((u2 as! u32) as! i32) as i64); }
    if k1 == VK_BIG { return -1; }
    return 0;
}

fn jit_truthy_fast(strs: const Str[:], u: u64) -> i64 {
    if u < PV_TAG { let n = binary::f64_of_bits(u); return if !(n == 0.0 || n != n) { 1 } else { 0 }; }
    if u == PV_TRUE { return 1; }
    if u == PV_FALSE || u == PV_UNDEF || u == PV_NULL { return 0; }
    let k = (u >> 32) & 0xFFFF;
    if k == VK_OBJ || k == VK_SYM { return 1; }
    if k == VK_STR { return if strs[((u as! u32) as! i32) as i64].len > 0 { 1 } else { 0 }; }
    return -1;
}

// Remembers where a walk along the properties found the key.
fn jit_note_prop(objs: const Obj[:], ics: JIC[:], ic_idx: i64, o: i64, p: i64, gc_gen: i32) {
    let first: i64 = objs[o].first;
    ics[ic_idx].obj = o as i32;
    ics[ic_idx].prop = p as i32;
    ics[ic_idx].off = if (objs[o].last as i64) - first + 1 == (objs[o].count as i64) { (p - first) as i32 } else { -1 };
    ics[ic_idx].gc_gen = gc_gen;
    if ics[ic_idx].kind == 0 { ics[ic_idx].kind = 8; }
}
// Remembers that the object has no property with the key. A new one becomes the
// last, and when the present last one is last again, the new one is gone.
fn jit_note_none(objs: const Obj[:], ics: JIC[:], ic_idx: i64, o: i64, gc_gen: i32) {
    ics[ic_idx].none_obj = o as i32;
    ics[ic_idx].none_last = objs[o].last;
    ics[ic_idx].none_gen = gc_gen;
}

fn jit_get_prop_poly(
    objs: const Obj[:], props: const Prop[:], strs: const Str[:], ics: JIC[:],
    ou: u64, ic_idx: i64, gc_gen: i32, lver_iso: i64, cur_str_proto: i32
) -> u64, bool {
    if ou < PV_TAG { return PV_UNDEF, false; }
    let lver = (lver_iso as! u32) as! i32;
    let iso_realm = (lver_iso >> 32) as! i32;
    let kept_pre = (lver & 1) != 0;
    let k = (ou >> 32) & 0xFFFF;
    let ic = ics[ic_idx];
    if k == VK_STR {
        if (ic.key as i64) == A_LENGTH {
            return binary::bits_of_f64((strs[((ou as! u32) as! i32) as i64].len as i64) as f64), true;
        }
        if ic.kind == 12 && ic.ver == lver && ic.obj == cur_str_proto {
            return props[ic.prop].v, true;
        }
        return PV_UNDEF, false;
    }
    if k != VK_OBJ { return PV_UNDEF, false; }
    let o = ((ou as! u32) as! i32) as i64;
    if kept_pre && objs[o].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false; }
    let cls = objs[o].cls;
    let key_i64: i64 = ic.key as i64;
    let is_absent = (objs[o].absent & key_bit(key_i64)) != 0;
    if cls == OC_ARRAY {
        if key_i64 == A_LENGTH {
            return binary::bits_of_f64((objs[o].el_len as i64) as f64), true;
        }
        if ic.ver == lver && ic.obj == objs[o].proto &&
           (is_absent || (objs[o].count == 0 && objs[o].seed_idx < 0)) && ic.off != 0 {
            if ic.kind == 9 { return props[ic.prop].v, true; }
            if ic.kind == 10 { return PV_UNDEF, true; }
        }
        return PV_UNDEF, false;
    }
    var max_cnt: i64 = 0;
    var allow_proto = true;
    var can_use_absent = true;
    if cls == OC_PLAIN {
        max_cnt = 40;
    } else if cls == OC_NODE {
        if objs[o].b > 0 { return PV_UNDEF, false; }
        if iso_realm != -2 {
            if iso_realm < 0 || ic.key < 0 { return PV_UNDEF, false; }
            if objs[o].pv >= PV_TAG && ((objs[o].pv >> 32) & 0xFFFF) == VK_OBJ { return PV_UNDEF, false; }
            let proto = objs[o].proto;
            if proto >= 0 {
                let pr = objs[proto].owner_realm;
                if ((pr < 0 && iso_realm == 0) || pr == iso_realm) && ic.ver == lver && ic.obj == proto {
                    if ic.kind == 9 { return props[ic.prop].v, true; }
                    if ic.kind == 10 { return PV_UNDEF, true; }
                }
            }
            return PV_UNDEF, false;
        }
        max_cnt = 24;
    } else if cls == OC_MAP || cls == OC_SET || cls == OC_WEAKMAP || cls == OC_WEAKSET || cls == OC_REGEXP || cls == OC_DATAVIEW || cls == OC_DATE {
        max_cnt = 24;
    } else if cls == OC_ARGUMENTS {
        max_cnt = 8;
        allow_proto = ic.off != 0;
        can_use_absent = false;
    } else if cls == OC_NATIVE || cls == OC_FUNC {
        let is_sp = key_i64 == A_LENGTH || key_i64 == A_NAME || key_i64 == A_PROTOTYPE;
        if is_sp && cls == OC_FUNC && !fn_mat(objs[o].pv) { return PV_UNDEF, false; }
        max_cnt = 24;
        allow_proto = !is_sp;
        if is_sp { can_use_absent = false; }
    } else {
        return PV_UNDEF, false;
    }
    var found_none = can_use_absent && (is_absent || (ic.none_obj == (o as i32) && ic.none_gen == gc_gen && ic.none_last == objs[o].last));
    if !found_none {
        if objs[o].seed_idx >= 0 && objs[o].seed_idx != (SEED_KEPT as i32) { return PV_UNDEF, false; }
        let cnt: i64 = objs[o].count;
        if cnt > max_cnt { return PV_UNDEF, false; }
        var p: i64 = objs[o].first;
        var steps: i64 = 0;
        while p >= 0 && steps < max_cnt + 4 {
            if props[p].key == ic.key && (props[p].flags & PF_DELETED) == 0 {
                if (props[p].flags & PF_ACCESSOR) == 0 {
                    if cls == OC_PLAIN && (ic.kind == 0 || ic.kind == 8 || ic.kind == 13) { jit_note_prop(objs, ics, ic_idx, o, p, gc_gen); }
                    return props[p].v, true;
                }
                return PV_UNDEF, false;
            }
            p = props[p].next as i64;
            steps += 1;
        }
        if p < 0 {
            found_none = true;
            if can_use_absent && cnt > 4 { jit_note_none(objs, ics, ic_idx, o, gc_gen); }
        }
    }
    if found_none && allow_proto {
        let proto = objs[o].proto;
        if proto < 0 && cls != OC_ARGUMENTS { return PV_UNDEF, true; }
        if ic.ver == lver {
            if ic.obj == proto {
                if ic.kind == 9 || ic.kind == 17 { return props[ic.prop].v, true; }
                if ic.kind == 10 { return PV_UNDEF, true; }
            }
            if ic.kind == 13 && proto == (P_OBJECT as i32) && cls != OC_ARGUMENTS {
                return PV_UNDEF, true;
            }
        }
        if proto >= 0 && cls != OC_ARGUMENTS && objs[proto].proto < 0 && objs[proto].cls == OC_PLAIN &&
           !(kept_pre && objs[proto].seed_idx == (SEED_KEPT as i32)) {
            if (objs[proto].absent & key_bit(key_i64)) != 0 { return PV_UNDEF, true; }
            if (objs[proto].seed_idx < 0 || objs[proto].seed_idx == (SEED_KEPT as i32)) && (objs[proto].count as i64) <= 32 {
                var pp: i64 = objs[proto].first;
                var psteps: i64 = 0;
                while pp >= 0 && psteps < 36 {
                    if props[pp].key == ic.key && (props[pp].flags & PF_DELETED) == 0 {
                        if (props[pp].flags & PF_ACCESSOR) == 0 { return props[pp].v, true; }
                        return PV_UNDEF, false;
                    }
                    pp = props[pp].next as i64;
                    psteps += 1;
                }
                if pp < 0 { return PV_UNDEF, true; }
            }
        }
    }
    return PV_UNDEF, false;
}

fn jit_get_prop_fast(
    objs: const Obj[:], props: const Prop[:], strs: const Str[:], ics: JIC[:],
    ou: u64, ic_idx: i64, gc_gen: i32, lver_iso: i64, cur_str_proto: i32
) -> u64, bool {
    if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
        let o = ((ou as! u32) as! i32) as i64;
        if (lver_iso & 1) != 0 && objs[o].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false; }
        let cls = objs[o].cls;
        let ic = ics[ic_idx];
        if ic.gc_gen == gc_gen {
            if cls == OC_PLAIN && ic.off >= 0 {
                let first: i64 = objs[o].first;
                let last: i64 = objs[o].last;
                if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                    let p = first + (ic.off as i64);
                    if p <= last && props[p].key == ic.key && (props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                        return props[p].v, true;
                    }
                }
            }
            if ic.obj == (o as i32) && ic.prop >= 0 && (cls == OC_PLAIN || cls == OC_NATIVE || cls == OC_FUNC) {
                let p: i64 = ic.prop;
                if p >= (objs[o].first as i64) && p <= (objs[o].last as i64) &&
                   props[p].key == ic.key && (props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                    return props[p].v, true;
                }
            }
        } else if ic.kind == 16 && ic.obj == (o as i32) {
            return PV_UNDEF, false;
        }
        if cls == OC_ARRAY && (ic.key as i64) == A_LENGTH {
            return binary::bits_of_f64((objs[o].el_len as i64) as f64), true;
        }
    }
    return jit_get_prop_poly(objs, props, strs, ics, ou, ic_idx, gc_gen, lver_iso, cur_str_proto);
}

// The rest of reading and writing elements where there is none: in a hole or
// behind the end. Without properties of its own, the array then depends on its
// prototype alone, which must be the ordinary one of a realm where no
// prototype has elements (`plain_a` and `plain_b`, or -2).
fn jit_elem_plain(objs: const Obj[:], o: i64, plain_a: i32, plain_b: i32) -> bool {
    return objs[o].count == 0 && (objs[o].proto == plain_a || objs[o].proto == plain_b);
}
fn jit_elem_none(objs: const Obj[:], els: const u64[:], o: i64, ku: u64, plain_a: i32, plain_b: i32) -> bool {
    if ku >= PV_TAG || objs[o].cls != OC_ARRAY || objs[o].seed_idx >= 0 || !jit_elem_plain(objs, o, plain_a, plain_b) { return false; }
    let idx = f64_to_index(binary::f64_of_bits(ku));
    if idx < 0 || idx >= (objs[o].el_len as i64) { return idx >= 0; }
    return objs[o].el_len <= objs[o].el_cap && els[(objs[o].el_start as i64) + idx] == PV_HOLE;
}
// For arrays that are not frozen. Only where there is room already.
fn jit_set_elem_new(objs: Obj[:], els: u64[:], o: i64, idx: i64, vu: u64, plain_a: i32, plain_b: i32) -> bool {
    let len: i64 = objs[o].el_len;
    let cap: i64 = objs[o].el_cap;
    if idx > len || len > cap || !objs[o].extensible || !jit_elem_plain(objs, o, plain_a, plain_b) { return false; }
    if idx == len {
        // A length that can't change is noted in the value.
        if len >= cap || objs[o].pv != PV_UNDEF { return false; }
        objs[o].el_len = (idx + 1) as u32;
    }
    els[(objs[o].el_start as i64) + idx] = vu;
    return true;
}

// A character of a string by its index, or undefined behind the end if
// str_plain says so. Only characters that have their string already.
fn jit_get_char(strs: const Str[:], units: const u16[:], sid: i64, ku: u64, str_plain: bool) -> u64, bool {
    let idx = f64_to_index(binary::f64_of_bits(ku));
    if idx < 0 { return PV_UNDEF, false; }
    if idx >= (strs[sid].len as i64) { return PV_UNDEF, str_plain; }
    let ch = units[(strs[sid].start as i64) + idx] as i64;
    if ch < 128 {
        let ca = jit_ascii_str[ch] as i64;
        if ca >= 0 && ca < strs.len && (strs[ca].atom as i64) == ca && strs[ca].len == 1 && (units[strs[ca].start] as i64) == ch {
            return pv_tag(VK_STR, ca as i32), true;
        }
    }
    return PV_UNDEF, false;
}

// What typed_size says, as powers of two, four bits for each kind.
const TK_SHIFTS: i64 = 0x133032221100;
// Where the number at the index ku starts in a typed array, or -1.
fn jit_typed_at(objs: const Obj[:], o: i64, ku: u64) -> i64 {
    let kind = objs[o].a;
    if ku >= PV_TAG || kind == TK_I64 || kind == TK_U64 { return -1; }
    let idx = f64_to_index(binary::f64_of_bits(ku));
    if idx < 0 { return -1; }
    let buffer = objs[o].b;
    let flags = objs[buffer].d;
    if flags >= 0 && (flags & (BF_DETACHED | BF_SHARED)) != 0 { return -1; }
    let size = typed_size(kind);
    let count = objs[o].d;
    let end = if count < 0 { objs[buffer].b } else { objs[o].c + count * size };
    let at = objs[o].c + idx * size;
    if at + size > end || end > objs[buffer].b { return -1; }
    return objs[buffer].a + at;
}
fn jit_get_elem_typed(objs: const Obj[:], bytes: const u8[:], o: i64, ku: u64) -> u64, bool {
    let at = jit_typed_at(objs, o, ku);
    if at < 0 { return PV_UNDEF, false; }
    return val_pack_num(typed_load(bytes, at, objs[o].a)), true;
}
fn jit_set_elem_typed(objs: const Obj[:], bytes: u8[:], o: i64, ku: u64, vu: u64) -> bool {
    if vu >= PV_TAG { return false; }
    let at = jit_typed_at(objs, o, ku);
    if at < 0 { return false; }
    typed_store(bytes, at, objs[o].a, binary::f64_of_bits(vu));
    return true;
}

// The next key or value of a Map or a Set for their own iterators, as
// builtin_iter_step does it: 1 with a value, 0 at the end, -1 for the rest.
fn jit_map_iter_step(objs: Obj[:], mapents: const MapEnt[:], maptabs: const MapTab[:], it_u: u64, nx_u: u64) -> i64, u64 {
    if nx_u < PV_TAG || ((nx_u >> 32) & 0xFFFF) != VK_OBJ || it_u < PV_TAG || ((it_u >> 32) & 0xFFFF) != VK_OBJ { return -1, PV_UNDEF; }
    let ito = ((it_u as! u32) as! i32) as i64;
    let nxo = ((nx_u as! u32) as! i32) as i64;
    let kind = objs[ito].a;
    if objs[ito].cls != OC_ITER || (kind != ITK_MAP_KEYS && kind != ITK_MAP_VALUES && kind != ITK_SET_VALUES) ||
       objs[nxo].cls != OC_NATIVE || objs[nxo].a != 872 { return -1, PV_UNDEF; }
    var e = objs[ito].c;
    if e == -2 { e = maptabs[objs[ito].b].first; }
    else if e >= 0 { e = mapents[e].next; }
    while e >= 0 && !mapents[e].live { e = mapents[e].next; }
    if e < 0 {
        objs[ito].a = ITK_DONE; objs[ito].c = -1;
        return 0, PV_UNDEF;
    }
    objs[ito].c = e;
    return 1, if kind == ITK_MAP_VALUES { mapents[e].v } else { mapents[e].key };
}

// Tier-C: Object/property/array-loop fast kernel (uses regs sliced to [rbase..rbase+nregs], zero +rbase!).
// Always called in main world (world_off == 0); isolated-world property ops run in jit_run_call.
fn jit_run_mem(
    ops: const u64[:],
    f64s: const f64[:],
    consts: const u64[:],
    regs: u64[:],
    objs: Obj[:],
    props: Prop[:],
    els: u64[:],
    strs: const Str[:],
    bytes: u8[:],
    ics: JIC[:],
    jpc_in: i64,
    turns_in: i64,
    f64_base: i64,
    const_base: i64,
    ic_base: i64,
    gc_gen: i32,
    lver: i32,
    cur_global: i32,
    cur_str_proto: i32,
    plain_a: i32,
    plain_b: i32,
    mapents: const MapEnt[:],
    maptabs: const MapTab[:],
    units: const u16[:],
    str_plain: bool
) -> i64, i64 {
    let lver_main = ((-2 as i64) << 32) | ((lver as! u32) as i64);
    let kept_pre = (lver & 1) != 0;
    var jpc = jpc_in;
    var turns = turns_in;
    loop {
        let w = ops[jpc];
        let op = w & 255;
        let a = ((w >> 8) & 255) as! i64;
        let b = ((w >> 16) & 255) as! i64;
        let c = ((w >> 24) & 255) as! i64;
        let aux = ((w >> 32) as! i32) as i64;
        match op {
            0 => { jpc += 1; },
            1 => { regs[a] = regs[b]; jpc += 1; },
            2 => { regs[a] = consts[aux]; jpc += 1; },
            3 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            4 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) + f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            5 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) - binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            6 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) - f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            7 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) * binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            8 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) * f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            9 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) / binary::f64_of_bits(ub);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            10 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) / f64s[aux];
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            11 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    let fb = binary::f64_of_bits(ub);
                    if (ua >> 63) == 0 && fa < 4503599627370496.0 && fb > 0.0 && fb < 4503599627370496.0 {
                        let ia = fa as! i64;
                        let ib = fb as! i64;
                        if (ia as f64) == fa && (ib as f64) == fb {
                            regs[a] = binary::bits_of_f64((ia % ib) as f64);
                            jpc += 1; continue;
                        }
                    }
                }
                return jpc, turns;
            },
            12 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    let fb = f64s[aux];
                    if (ua >> 63) == 0 && fa < 4503599627370496.0 && fb > 0.0 && fb < 4503599627370496.0 {
                        let ia = fa as! i64;
                        let ib = fb as! i64;
                        if (ia as f64) == fa && (ib as f64) == fb {
                            regs[a] = binary::bits_of_f64((ia % ib) as f64);
                            jpc += 1; continue;
                        }
                    }
                }
                return jpc, turns;
            },
            13, 15, 17, 19, 21, 23 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua); let fb = binary::f64_of_bits(ub);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 && fb >= -4503599627370496.0 && fb <= 4503599627370496.0 {
                        let ia = (fa as! i64) as! i32;
                        let ib = (fb as! i64) as! i32;
                        if op == 13 { regs[a] = binary::bits_of_f64(((ia & ib) as i64) as f64); }
                        else if op == 15 { regs[a] = binary::bits_of_f64(((ia | ib) as i64) as f64); }
                        else if op == 17 { regs[a] = binary::bits_of_f64(((ia ^ ib) as i64) as f64); }
                        else if op == 19 { regs[a] = binary::bits_of_f64(((ia << (ib & 31)) as i64) as f64); }
                        else if op == 21 { regs[a] = binary::bits_of_f64(((ia >> (ib & 31)) as i64) as f64); }
                        else { regs[a] = binary::bits_of_f64((((ia as! u32) >> ((ib as! u32) & 31)) as i64) as f64); }
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, ub);
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            14, 16, 18, 20, 22, 24 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        let ia = (fa as! i64) as! i32;
                        let ib = aux as! i32;
                        if op == 14 { regs[a] = binary::bits_of_f64(((ia & ib) as i64) as f64); }
                        else if op == 16 { regs[a] = binary::bits_of_f64(((ia | ib) as i64) as f64); }
                        else if op == 18 { regs[a] = binary::bits_of_f64(((ia ^ ib) as i64) as f64); }
                        else if op == 20 { regs[a] = binary::bits_of_f64(((ia << (ib & 31)) as i64) as f64); }
                        else if op == 22 { regs[a] = binary::bits_of_f64(((ia >> (ib & 31)) as i64) as f64); }
                        else { regs[a] = binary::bits_of_f64((((ia as! u32) >> ((ib as! u32) & 31)) as i64) as f64); }
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[a] = r; jpc += 1; continue; }
                return jpc, turns;
            },
            25 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = -binary::f64_of_bits(ua);
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            26 => {
                let ua = regs[b];
                if ua < PV_TAG { regs[a] = ua; jpc += 1; } else { return jpc, turns; }
            },
            27 => {
                let tr = jit_truthy_fast(strs, regs[b]);
                if tr >= 0 { regs[a] = if tr != 0 { PV_FALSE } else { PV_TRUE }; jpc += 1; }
                else { return jpc, turns; }
            },
            28 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64(((~((fa as! i64) as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                return jpc, turns;
            },
            32 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) + 1.0;
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            33 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) - 1.0;
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { return jpc, turns; }
            },
            34 => {
                let ua = regs[b]; let ub = regs[c];
                if aux == OP_SEQ {
                    let eq = jit_u64_seq_fast(strs, ua, ub);
                    if eq >= 0 { regs[a] = if eq != 0 { PV_TRUE } else { PV_FALSE }; jpc += 1; continue; }
                } else if aux == OP_SNE {
                    let eq = jit_u64_seq_fast(strs, ua, ub);
                    if eq >= 0 { regs[a] = if eq == 0 { PV_TRUE } else { PV_FALSE }; jpc += 1; continue; }
                } else if ua < PV_TAG && ub < PV_TAG && aux >= OP_LT && aux <= OP_GE {
                    let x = binary::f64_of_bits(ua); let y = binary::f64_of_bits(ub);
                    let res = if aux == OP_LT { x < y } else if aux == OP_LE { x <= y } else if aux == OP_GT { x > y } else { x >= y };
                    regs[a] = if res { PV_TRUE } else { PV_FALSE };
                    jpc += 1; continue;
                }
                return jpc, turns;
            },
            35 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) < binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            36 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) <= binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            37 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) > binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            38 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) >= binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            39 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) < f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            40 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) <= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            41 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) > f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            42 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) >= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            154 => {
                let ua = regs[a];
                if ua >= PV_TAG { return jpc, turns; }
                let x = binary::f64_of_bits(ua);
                jpc = if x >= f64s[f64_base + b] && x <= f64s[f64_base + c] { jpc + 2 } else { aux };
            },
            43 => {
                let eq = jit_u64_seq_fast(strs, regs[a], regs[b]);
                if eq >= 0 { jpc = if eq != 0 { jpc + 1 } else { aux }; } else { return jpc, turns; }
            },
            44 => {
                let eq = jit_u64_seq_fast(strs, regs[a], regs[b]);
                if eq >= 0 { jpc = if eq == 0 { jpc + 1 } else { aux }; } else { return jpc, turns; }
            },
            45 => {
                let ua = regs[a]; let uk = consts[const_base + b];
                // Read as a number, any other constant is NaN.
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) == binary::f64_of_bits(uk) { jpc + 1 } else { aux }; continue; }
                if c != 0 { return jpc, turns; }
                let eq = jit_u64_seq_fast(strs, ua, uk);
                if eq >= 0 { jpc = if eq != 0 { jpc + 1 } else { aux }; } else { return jpc, turns; }
            },
            46 => {
                let ua = regs[a]; let uk = consts[const_base + b];
                // Read as a number, any other constant is NaN.
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) != binary::f64_of_bits(uk) { jpc + 1 } else { aux }; continue; }
                if c != 0 { return jpc, turns; }
                let eq = jit_u64_seq_fast(strs, ua, uk);
                if eq >= 0 { jpc = if eq == 0 { jpc + 1 } else { aux }; } else { return jpc, turns; }
            },
            47 => {
                let u1 = regs[a]; let u2 = regs[b];
                if u1 < PV_TAG && u2 >= PV_TAG && ((u2 >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((u2 as! u32) as! i32) as i64;
                    if objs[o].cls == OC_ARRAY && (!kept_pre || objs[o].seed_idx != (SEED_KEPT as i32)) {
                        jpc = if binary::f64_of_bits(u1) < ((objs[o].el_len as i64) as f64) { jpc + 1 } else { aux };
                        continue;
                    }
                    let n = jit_typed_length(objs, ics, o, lver);
                    if n >= 0 { jpc = if binary::f64_of_bits(u1) < (n as f64) { jpc + 1 } else { aux }; continue; }
                } else if u1 < PV_TAG && u2 >= PV_TAG && ((u2 >> 32) & 0xFFFF) == VK_STR {
                    jpc = if binary::f64_of_bits(u1) < (strs[((u2 as! u32) as! i32) as i64].len as f64) { jpc + 1 } else { aux };
                    continue;
                }
                return jpc, turns;
            },
            48 => {
                if a == 0 && aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
                jpc = aux;
            },
            49 => {
                let tr = jit_truthy_fast(strs, regs[a]);
                if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; } else { return jpc, turns; }
            },
            50 => {
                let tr = jit_truthy_fast(strs, regs[a]);
                if tr >= 0 {
                    if tr != 0 {
                        if aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
                        jpc = aux;
                    } else { jpc += 1; }
                } else { return jpc, turns; }
            },
            51 => {
                let u = regs[a];
                jpc = if u != PV_UNDEF && u != PV_NULL { aux } else { jpc + 1 };
            },
            52 => {
                let u = regs[a];
                if u < PV_TAG {
                    let r = binary::f64_of_bits(u) + 1.0;
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    if aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
                    jpc = aux;
                } else { jpc += 1; }
            },
            53 => {
                let u = regs[a];
                if u < PV_TAG {
                    let r = binary::f64_of_bits(u) - 1.0;
                    regs[a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    if aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
                    jpc = aux;
                } else { jpc += 1; }
            },
            54 => {
                let ui = regs[a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let un = regs[b];
                    if un < PV_TAG && ni < binary::f64_of_bits(un) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            55 => {
                let ui = regs[a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let un = regs[b];
                    if un < PV_TAG && ni <= binary::f64_of_bits(un) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            56 => { // JOP_INC_LT_LEN_JMP
                let ui = regs[a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let ua = regs[b];
                    if ua >= PV_TAG && ((ua >> 32) & 0xFFFF) == VK_OBJ {
                        let o = ((ua as! u32) as! i32) as i64;
                        if objs[o].cls == OC_ARRAY && (!kept_pre || objs[o].seed_idx != (SEED_KEPT as i32)) && ni < ((objs[o].el_len as i64) as f64) {
                            turns -= 1;
                            if turns > 0 { jpc = aux + 1; continue; }
                            return aux, turns;
                        }
                        if ni < (jit_typed_length(objs, ics, o, lver) as f64) {
                            turns -= 1;
                            if turns > 0 { jpc = aux + 1; continue; }
                            return aux, turns;
                        }
                    } else if ua >= PV_TAG && ((ua >> 32) & 0xFFFF) == VK_STR && ni < (strs[((ua as! u32) as! i32) as i64].len as f64) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            57 => {
                let ui = regs[a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    if ni < f64s[f64_base + b] {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            58 => {
                let ua = regs[a]; let ub = regs[b];
                if ua < PV_TAG && ub < PV_TAG {
                    let na = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    regs[a] = if na == na { binary::bits_of_f64(na) } else { PV_NAN };
                    let uc = regs[c];
                    if uc < PV_TAG && na <= binary::f64_of_bits(uc) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        return aux, turns;
                    }
                    jpc = aux;
                } else { return jpc, turns; }
            },
            59 => { // JOP_GET_PROP_IC (inline OC_PLAIN contiguous fast path first!)
                let ou = regs[b];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if !kept_pre || objs[o].seed_idx != (SEED_KEPT as i32) {
                        if objs[o].cls == OC_PLAIN {
                            let ic = ics[aux];
                            if ic.gc_gen == gc_gen && ic.off >= 0 {
                                let first: i64 = objs[o].first;
                                let last: i64 = objs[o].last;
                                if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                    let p = first + (ic.off as i64);
                                    if p <= last && props[p].key == ic.key && (props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                                        regs[a] = props[p].v; jpc += 1; continue;
                                    }
                                }
                            }
                        } else if objs[o].cls == OC_ARRAY && (ics[aux].key as i64) == A_LENGTH {
                            regs[a] = binary::bits_of_f64((objs[o].el_len as i64) as f64);
                            jpc += 1; continue;
                        }
                    }
                }
                let v, hit = jit_get_prop_poly(objs, props, strs, ics, ou, aux, gc_gen, lver_main, cur_str_proto);
                if hit { regs[a] = v; jpc += 1; continue; }
                return jpc, turns;
            },
            60 => { // JOP_GET_PROP_IC_JF
                let ou = regs[a];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN && (!kept_pre || objs[o].seed_idx != (SEED_KEPT as i32)) {
                        let ic = ics[ic_base + b];
                        if ic.gc_gen == gc_gen && ic.off >= 0 {
                            let first: i64 = objs[o].first;
                            let last: i64 = objs[o].last;
                            if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                let p = first + (ic.off as i64);
                                if p <= last && props[p].key == ic.key && (props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                                    let v = props[p].v;
                                    if v == PV_TRUE { jpc += 1; continue; }
                                    if v == PV_FALSE || v == PV_UNDEF || v == PV_NULL { jpc = aux; continue; }
                                    if v < PV_TAG { let n = binary::f64_of_bits(v); jpc = if !(n == 0.0 || n != n) { jpc + 1 } else { aux }; continue; }
                                    let tr = jit_truthy_fast(strs, v);
                                    if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; continue; }
                                    return jpc, turns;
                                }
                            }
                        }
                    }
                }
                let v, hit = jit_get_prop_poly(objs, props, strs, ics, ou, ic_base + b, gc_gen, lver_main, cur_str_proto);
                if hit {
                    let tr = jit_truthy_fast(strs, v);
                    if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; continue; }
                }
                return jpc, turns;
            },
            61 => { // JOP_PROP_SEQ_JF
                let ou = regs[a];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN && (!kept_pre || objs[o].seed_idx != (SEED_KEPT as i32)) {
                        let ic = ics[ic_base + b];
                        if ic.gc_gen == gc_gen && ic.off >= 0 {
                            let first: i64 = objs[o].first;
                            let last: i64 = objs[o].last;
                            if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                let p = first + (ic.off as i64);
                                if p <= last && props[p].key == ic.key && (props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                                    let eq = jit_u64_seq_fast(strs, props[p].v, consts[const_base + c]);
                                    if eq >= 0 { jpc = if eq != 0 { jpc + 1 } else { aux }; continue; }
                                    return jpc, turns;
                                }
                            }
                        }
                    }
                }
                let v, hit = jit_get_prop_poly(objs, props, strs, ics, ou, ic_base + b, gc_gen, lver_main, cur_str_proto);
                if hit {
                    let eq = jit_u64_seq_fast(strs, v, consts[const_base + c]);
                    if eq >= 0 { jpc = if eq != 0 { jpc + 1 } else { aux }; continue; }
                }
                return jpc, turns;
            },
            62 => { // JOP_SET_PROP_IC
                let ou = regs[a];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN && objs[o].seed_idx == -1 {
                        let ic = ics[aux];
                        if ic.gc_gen == gc_gen {
                            if ic.off >= 0 {
                                let first: i64 = objs[o].first;
                                let last: i64 = objs[o].last;
                                if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                    let p = first + (ic.off as i64);
                                    if p <= last && props[p].key == ic.key && (props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                        props[p].v = regs[b]; jpc += 1; continue;
                                    }
                                }
                            }
                            if ic.obj == (o as i32) && ic.prop >= 0 {
                                let p: i64 = ic.prop;
                                if p >= (objs[o].first as i64) && p <= (objs[o].last as i64) &&
                                   props[p].key == ic.key && (props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                    props[p].v = regs[b]; jpc += 1; continue;
                                }
                            }
                        }
                    }
                }
                return jpc, turns;
            },
            63 => { // JOP_ADD_PROP_IC
                let ou = regs[a]; let rhs_u = regs[b];
                if rhs_u < PV_TAG && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN && objs[o].seed_idx == -1 {
                        let ic = ics[aux];
                        if ic.gc_gen == gc_gen {
                            var p: i64 = -1;
                            if ic.off >= 0 {
                                let first: i64 = objs[o].first;
                                let last: i64 = objs[o].last;
                                if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                    let cand = first + (ic.off as i64);
                                    if cand <= last && props[cand].key == ic.key { p = cand; }
                                }
                            }
                            if p < 0 && ic.obj == (o as i32) && ic.prop >= 0 {
                                let cand: i64 = ic.prop;
                                if cand >= (objs[o].first as i64) && cand <= (objs[o].last as i64) && props[cand].key == ic.key { p = cand; }
                            }
                            if p >= 0 && (props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                let cur = props[p].v;
                                if cur < PV_TAG {
                                    let r = binary::f64_of_bits(cur) + binary::f64_of_bits(rhs_u);
                                    props[p].v = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                                    jpc += 1; continue;
                                }
                            }
                        }
                    }
                }
                return jpc, turns;
            },
            65 => { // JOP_GET_ELEM_RR
                let au = regs[b]; let ku = regs[c];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let o = ((au as! u32) as! i32) as i64;
                    if objs[o].cls == OC_ARRAY && (!kept_pre || objs[o].seed_idx != (SEED_KEPT as i32)) {
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        if idx >= 0 && (idx as f64) == fn_idx {
                            let el_len: i64 = objs[o].el_len;
                            if idx < el_len && el_len <= (objs[o].el_cap as i64) {
                                let eu = els[(objs[o].el_start as i64) + idx];
                                if eu != PV_HOLE { regs[a] = eu; jpc += 1; continue; }
                            }
                        }
                        if jit_elem_none(objs, els, o, ku, plain_a, plain_b) { regs[a] = PV_UNDEF; jpc += 1; continue; }
                    } else if objs[o].cls == OC_HOST {
                        let nu, hit = jit_get_elem_typed(objs, bytes, o, ku);
                        if hit { regs[a] = nu; jpc += 1; continue; }
                    }
                } else if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && objs[((au as! u32) as! i32) as i64].cls == OC_PLAIN {
                    let pv, hit = jit_get_elem_plain_str(objs, props, strs, units, ((au as! u32) as! i32) as i64, ku, kept_pre, -2);
                    if hit { regs[a] = pv; jpc += 1; continue; }
                } else if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_STR && ku < PV_TAG {
                    let cu, hit = jit_get_char(strs, units, ((au as! u32) as! i32) as i64, ku, str_plain);
                    if hit { regs[a] = cu; jpc += 1; continue; }
                }
                return jpc, turns;
            },
            66 => { // JOP_GET_ELEM_JF
                let au = regs[a]; let ku = regs[b];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let o = ((au as! u32) as! i32) as i64;
                    if objs[o].cls == OC_ARRAY && (!kept_pre || objs[o].seed_idx != (SEED_KEPT as i32)) {
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        if idx >= 0 && (idx as f64) == fn_idx {
                            let el_len: i64 = objs[o].el_len;
                            if idx < el_len && el_len <= (objs[o].el_cap as i64) {
                                let eu = els[(objs[o].el_start as i64) + idx];
                                if eu != PV_HOLE {
                                    let tr = jit_truthy_fast(strs, eu);
                                    if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; continue; }
                                }
                            }
                        }
                        if jit_elem_none(objs, els, o, ku, plain_a, plain_b) { jpc = aux; continue; }
                    }
                } else if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && objs[((au as! u32) as! i32) as i64].cls == OC_PLAIN {
                    let pv, hit = jit_get_elem_plain_str(objs, props, strs, units, ((au as! u32) as! i32) as i64, ku, kept_pre, -2);
                    if hit {
                        let tr = jit_truthy_fast(strs, pv);
                        if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; continue; }
                    }
                }
                return jpc, turns;
            },
            67 => { // JOP_SET_ELEM_RR
                let au = regs[a]; let ku = regs[b];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let o = ((au as! u32) as! i32) as i64;
                    if objs[o].cls == OC_ARRAY && objs[o].count == 0 && objs[o].seed_idx == -1 &&
                       (objs[o].pv < PV_TAG || ((objs[o].pv >> 32) & 0xFFFF) != VK_BOOL) {
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        let el_len: i64 = objs[o].el_len;
                        if idx >= 0 && idx < el_len && (idx as f64) == fn_idx && el_len <= (objs[o].el_cap as i64) {
                            let eslot = (objs[o].el_start as i64) + idx;
                            if els[eslot] != PV_HOLE { els[eslot] = regs[c]; jpc += 1; continue; }
                        }
                        if idx >= 0 && (idx as f64) == fn_idx && jit_set_elem_new(objs, els, o, idx, regs[c], plain_a, plain_b) { jpc += 1; continue; }
                    } else if objs[o].cls == OC_HOST {
                        if jit_set_elem_typed(objs, bytes, o, ku, regs[c]) { jpc += 1; continue; }
                    }
                } else if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && objs[((au as! u32) as! i32) as i64].cls == OC_PLAIN {
                    if jit_set_elem_plain(objs, props, strs, ((au as! u32) as! i32) as i64, ku, regs[c]) { jpc += 1; continue; }
                }
                return jpc, turns;
            },
            89 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                return jpc, turns;
            },
            90 => {
                let ua = regs[b]; let ub = regs[c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) - binary::f64_of_bits(ub);
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                return jpc, turns;
            },
            91 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) * f64s[aux];
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                return jpc, turns;
            },
            102 => { // JOP_JNULLISH
                let u = regs[a];
                if u == PV_UNDEF || u == PV_NULL { regs[b] = PV_UNDEF; jpc = aux; }
                else { jpc += 1; }
            },
            103 => { // JOP_CHECK_OBJ
                let u = regs[a];
                if u != PV_UNDEF && u != PV_NULL { jpc += 1; } else { return jpc, turns; }
            },
            115 => { // JOP_GUARD_GLOBAL_FN
                let m0 = consts[aux];
                let m1 = consts[aux + 1];
                let m2 = consts[aux + 2];
                let m3 = consts[aux + 3];
                let exp_lver = ((m1 >> 32) as! u32) as! i32;
                let p_idx = ((m1 as! u32) as! i32) as i64;
                let exp_glob = (m3 as! u32) as! i32;
                if exp_lver == lver && exp_glob == cur_global && props[p_idx].v == m0 {
                    jpc = ((m2 >> 32) as! u32) as i64;
                } else {
                    jpc = ((m2 as! u32) as! i32) as i64;
                }
            },
            116 => { // JOP_GUARD_METHOD_FN
                let m0 = consts[aux];
                let m1 = consts[aux + 1];
                let m2 = consts[aux + 2];
                let m3 = consts[aux + 3];
                let exp_lver = ((m1 >> 32) as! u32) as! i32;
                let p_idx = ((m1 as! u32) as! i32) as i64;
                let ou = regs[a];
                if exp_lver == lver && props[p_idx].v == m0 && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    let exp_proto = ((m3 >> 32) as! u32) as! i32;
                    if objs[o].cls == OC_PLAIN && objs[o].proto == exp_proto && objs[o].seed_idx < 0 {
                        let cnt: i64 = objs[o].count;
                        if cnt == 0 {
                            jpc = ((m2 >> 32) as! u32) as i64;
                            continue;
                        }
                        if cnt <= 8 && !objs[o].indexed {
                            let first: i64 = objs[o].first;
                            let last: i64 = objs[o].last;
                            if first >= 0 && last - first + 1 == cnt {
                                let key = (m3 as! u32) as! i32;
                                var shadowed = false;
                                for p in first..last + 1 {
                                    if props[p].key == key && (props[p].flags & PF_DELETED) == 0 { shadowed = true; break; }
                                }
                                if !shadowed {
                                    jpc = ((m2 >> 32) as! u32) as i64;
                                    continue;
                                }
                            }
                        }
                    }
                }
                jpc = ((m2 as! u32) as! i32) as i64;
            },
            118 => { // JOP_ITER_STEP (dense array fast path!)
                let it_u = regs[b];
                let nx_u = regs[b + 1];
                if nx_u >= PV_TAG && ((nx_u >> 32) & 0xFFFF) == VK_OBJ &&
                   ((nx_u as! u32) as! i32) == (NATIVE_ITER_NEXT_OBJ as i32) &&
                   it_u >= PV_TAG && ((it_u >> 32) & 0xFFFF) == VK_OBJ {
                    let ito = ((it_u as! u32) as! i32) as i64;
                    if objs[ito].cls == OC_ITER && objs[ito].a == ITK_ARRAY_VALUES {
                        let target_obj = objs[ito].b;
                        if objs[target_obj].cls == OC_ARRAY && (!kept_pre || objs[target_obj].seed_idx != (SEED_KEPT as i32)) {
                            let idx = objs[ito].c;
                            let el_len: i64 = objs[target_obj].el_len;
                            if idx >= el_len {
                                objs[ito].a = ITK_DONE;
                                jpc = aux; continue;
                            }
                            if el_len <= (objs[target_obj].el_cap as i64) {
                                let eu = els[(objs[target_obj].el_start as i64) + idx];
                                if eu != PV_HOLE {
                                    objs[ito].c = idx + 1;
                                    regs[a] = eu;
                                    jpc += 1; continue;
                                }
                            }
                        }
                    }
                }
                let at, mu = jit_map_iter_step(objs, mapents, maptabs, it_u, nx_u);
                if at > 0 { regs[a] = mu; jpc += 1; continue; }
                if at == 0 { jpc = aux; continue; }
                return jpc, turns;
            },
            127 => { // JOP_ITER_VALUE (dense array fast path!)
                let it_u = regs[b];
                if it_u == PV_UNDEF { regs[a] = PV_UNDEF; jpc += 1; continue; }
                let nx_u = regs[c];
                if nx_u >= PV_TAG && ((nx_u >> 32) & 0xFFFF) == VK_OBJ &&
                   ((nx_u as! u32) as! i32) == (NATIVE_ITER_NEXT_OBJ as i32) &&
                   it_u >= PV_TAG && ((it_u >> 32) & 0xFFFF) == VK_OBJ {
                    let ito = ((it_u as! u32) as! i32) as i64;
                    if objs[ito].cls == OC_ITER && objs[ito].a == ITK_ARRAY_VALUES {
                        let target_obj = objs[ito].b;
                        if objs[target_obj].cls == OC_ARRAY && (!kept_pre || objs[target_obj].seed_idx != (SEED_KEPT as i32)) {
                            let idx = objs[ito].c;
                            let el_len: i64 = objs[target_obj].el_len;
                            if idx >= el_len {
                                objs[ito].a = ITK_DONE;
                                regs[b] = PV_UNDEF;
                                regs[a] = PV_UNDEF;
                                jpc += 1; continue;
                            }
                            if el_len <= (objs[target_obj].el_cap as i64) {
                                let eu = els[(objs[target_obj].el_start as i64) + idx];
                                if eu != PV_HOLE {
                                    objs[ito].c = idx + 1;
                                    regs[a] = eu;
                                    jpc += 1; continue;
                                }
                            }
                        }
                    }
                }
                let at, mu = jit_map_iter_step(objs, mapents, maptabs, it_u, nx_u);
                if at > 0 { regs[a] = mu; jpc += 1; continue; }
                if at == 0 { regs[b] = PV_UNDEF; regs[a] = PV_UNDEF; jpc += 1; continue; }
                return jpc, turns;
            },
            _ => { return jpc, turns; },
        }
    }
    return jpc, turns;
}

struct JCallCtx {
    fn_id: i64 = 0,
    jpc: i64 = 0,
    rbase: i64 = 0,
    fobj: i64 = -1,
    outer_env: i64 = -1,
    this_u: u64 = PV_UNDEF,
    argc: i64 = 0,
    turns: i64 = 0,
    world: i64 = 0,
    init_world: i64 = 0,
    global: i32 = 0,
    world_key: i32 = 0,
    iso1: i32 = -1,
    iso_realm: i32 = -2,
    global_this: u64 = PV_UNDEF,
    realm_this_0: u64 = PV_UNDEF,
    doc_u: u64 = PV_UNDEF,
    osr_env: i64 = -1,
    osr_base: i64 = 0,
    gc_gen: i32 = 0,
    base_lver: i32 = 0,
    kept_any: bool = false,
    init_cfp: i64 = 0,
    max_cfp: i64 = 0,
    base_jfp: i64 = 0,
    base_jhp: i64 = 0,
    jhp: i64 = 0,
    can_fast_ret: bool = false,
    plain_arr_ok: bool = false,
    iso_node_ok: bool = false,
    cur_obj_proto: i32 = P_OBJECT as i32,
    cur_arr_proto: i32 = P_ARRAY as i32,
    cur_str_proto: i32 = P_STRING as i32,
    cur_arr_plain: bool = false,
    str_plain: bool = false,
    trap_cfp: i64 = -1,
    iter_plain_proto: i32 = -1,
    iter_plain_ver: i32 = -1,
    // For jit_leaf_value, see jit_note_page.
    doc: i64 = -1,
    watch: i64 = -1,
    folds: bool = false,
    unnamed: bool = false,
    laid: bool = false, // the layout is up to date
    // Places for new objects and elements of arrays, see jit_make and jit_grow.
    free: i64 = -1,
    epoch: u32 = 0,
    owner: i32 = -1,
    fn_proto: i32 = P_FUNCTION as i32,
    els_from: i64 = 0, els_at: i64 = 0, els_end: i64 = 0,
}

// Out-of-line cold helpers for jit_run_call (keeps jit_run_call compact and register-light).
fn jit_get_prop_ns(
    ics: const JIC[:], env_vals: const u64[:], ou: u64, ic_idx: i64, gc_gen: i32, lver: i32
) -> u64, bool {
    let ic = ics[ic_idx];
    if ic.kind == 16 && ic.gc_gen == -gc_gen && ic.ver == lver && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ && ((ou as! u32) as! i32) == ic.obj {
        let ns_u = env_vals[ic.prop];
        if (ic.off != -2 || ns_u != PV_TDZ) && (ns_u < PV_TAG || ((ns_u >> 32) & 0xFFFF) != VK_SEED) {
            return ns_u, true;
        }
    }
    return PV_UNDEF, false;
}

// Names of elements in HTML and what nodeName says for them, by the place of the name.
const UPPER_NAMES: i64 = 256;
var jit_upper_of: i32[256] = [-1; 256];
var jit_upper_to: i32[256] = [-1; 256];
var jit_upper_gen: i64 = -1;
fn jit_note_upper(es: const Es&, o: i64, v: u64) {
    let n = es.nodes[es.objs[o].a];
    if n.kind != NK_ELEMENT || n.ns != 0 || es.has_xml_docs || v < PV_TAG || ((v >> 32) & 0xFFFF) != VK_STR { return; }
    if jit_upper_gen != jit_g_gc_gen {
        for k in UPPER_NAMES { jit_upper_of[k] = -1; }
        jit_upper_gen = jit_g_gc_gen;
    }
    let at = (n.name as i64) & (UPPER_NAMES - 1);
    jit_upper_of[at] = n.name as i32;
    jit_upper_to[at] = pv_r(v) as i32;
}

// A new object as obj_new makes it, in a place that is free. The caller has checked that there is one.
fn jit_make(objs: Obj[:], ctx: JCallCtx&, proto: i32, cls: i64, owner: i32) -> i64 {
    let id = ctx.free;
    ctx.free = objs[id].a;
    objs[id] = Obj { proto: proto, cls: cls as! i8, owner_realm: owner, gc_epoch: ctx.epoch, absent: NO_KEYS };
    return id;
}
// Room for n more elements in a small dense array, as el_reserve makes it.
fn jit_grow(objs: Obj[:], els: u64[:], ctx: JCallCtx&, o: i64, n: i64) -> bool {
    let len: i64 = objs[o].el_len;
    let old: i64 = objs[o].el_cap;
    if len + n <= old { return true; }
    if len > old || old > 32 || n > 4 { return false; }
    let cap = max(old * 2, 4);
    let start: i64 = objs[o].el_start;
    if old > 0 && start >= ctx.els_from && start + old == ctx.els_at {
        if start + cap > ctx.els_end { return false; }
        ctx.els_at = start + cap;
    } else {
        let to = ctx.els_at;
        if to + cap > ctx.els_end { return false; }
        for k in len { els[to + k] = els[start + k]; }
        objs[o].el_start = to as u32;
        ctx.els_at = to + cap;
    }
    objs[o].el_cap = cap as u32;
    return true;
}

fn jit_wrap_of(nodes: const Node[:], n: i64) -> u64, bool {
    if n < 0 { return PV_NULL, true; }
    if nodes[n].wrap < 0 { return PV_UNDEF, false; }
    return pv_tag(VK_OBJ, nodes[n].wrap), true;
}
// What host_leaf in ks_web.goose answers for a node, where the tree alone says it.
fn jit_leaf_value(objs: const Obj[:], els: const u64[:], nodes: const Node[:], ctx: const JCallCtx&, leaf: i64, o: i64) -> u64, bool {
    let n = objs[o].a;
    if n < 0 || n >= nodes.len { return PV_UNDEF, false; }
    let kind: i64 = nodes[n].kind;
    var to: i64 = -1;
    match leaf {
        10 => { to = nodes[n].first; },
        11 => { return binary::bits_of_f64(kind as f64), true; },
        12 => { to = nodes[n].next; },
        13 => { to = nodes[n].parent; },
        14 => { to = nodes[n].last; },
        15 => { to = nodes[n].prev; },
        16 => { return PV_NULL, kind == NK_ELEMENT && nodes[n].ext < 0; },
        17 => { // nodeName
            if kind == NK_ELEMENT {
                if !ctx.folds || nodes[n].ns != 0 || ctx.watch < 0 || jit_upper_gen != jit_g_gc_gen ||
                   els[(objs[ctx.watch].el_start as i64) + 6] != PV_FALSE { return PV_UNDEF, false; }
                let at = (nodes[n].name as i64) & (UPPER_NAMES - 1);
                return pv_tag(VK_STR, jit_upper_to[at]), jit_upper_of[at] == nodes[n].name as i32;
            }
            return pv_tag(VK_STR, nodes[n].name as i32), kind == NK_TEXT || kind == NK_COMMENT || kind == NK_DOCUMENT || kind == NK_DOCTYPE || kind == NK_FRAGMENT;
        },
        21 => { // parentElement
            to = nodes[n].parent;
            if to >= 0 && nodes[to].kind != NK_ELEMENT { to = -1; }
        },
        22 => { return pv_tag(VK_STR, nodes[n].name as i32), kind == NK_ELEMENT; }, // localName
        24 => { return (if nodes[n].first >= 0 { PV_TRUE } else { PV_FALSE }), true; }, // hasChildNodes
        32 => { // documentElement
            if kind != NK_DOCUMENT { return PV_UNDEF, false; }
            to = nodes[n].first;
            while to >= 0 && nodes[to].kind != NK_ELEMENT { to = nodes[to].next; }
        },
        37 => { // ownerDocument
            if ctx.doc < 0 || kind == NK_DOCUMENT || kind == 2 || ctx.watch < 0 ||
               els[(objs[ctx.watch].el_start as i64) + 4] != PV_FALSE || (nodes[ctx.doc].state & (NS_XML_DOC as u16)) != 0 { return PV_UNDEF, false; }
            to = n;
            var hops: i64 = 0;
            while nodes[to].parent >= 0 && hops < 256 { to = nodes[to].parent; hops += 1; }
            if to != ctx.doc { return PV_UNDEF, false; }
        },
        46 => { // nodeValue
            if kind == NK_TEXT || kind == NK_COMMENT { return pv_tag(VK_STR, nodes[n].data as i32), nodes[n].data >= 0; }
            return PV_NULL, kind == NK_ELEMENT;
        },
        51, 52 => { // scrollTop, scrollLeft of what never scrolled. The root and the body can speak for the page.
            let up: i64 = nodes[n].parent;
            return 0, ctx.laid && ctx.doc >= 0 && kind == NK_ELEMENT && nodes[n].ext < 0 && up >= 0 && nodes[up].parent >= 0 && nodes[nodes[up].parent].kind != NK_DOCUMENT;
        },
        _ => { return PV_UNDEF, false; },
    }
    return jit_wrap_of(nodes, to);
}
// The entry for a member that the host answers for this node, of the instruction or shared, or -1. As in jit_node_leaf.
fn jit_leaf_ic(objs: const Obj[:], props: const Prop[:], ics: const JIC[:], ctx: const JCallCtx&, o: i64, ic_idx: i64, lver: i32) -> i64 {
    let proto = objs[o].proto;
    var at = ic_idx;
    if ics[at].kind != 19 || ics[at].obj != proto || ics[at].ver != lver {
        let key = ics[ic_idx].key;
        if key < 0 || proto < 0 { return -1; }
        at = jit_node_ic(proto as i64, key as i64);
        if ics[at].kind != 19 || ics[at].obj != proto || ics[at].ver != lver || ics[at].key != key || ics[at].gc_gen != -4 { return -1; }
    }
    if !(objs[o].b <= 0 || (objs[o].b == NODE_DOC && ctx.unnamed)) || ((lver & 1) != 0 && objs[o].seed_idx == (SEED_KEPT as i32)) { return -1; }
    if (objs[o].absent & key_bit(ics[at].key)) == 0 &&
       !((objs[o].seed_idx < 0 || objs[o].seed_idx == (SEED_KEPT as i32)) &&
         (objs[o].count == 0 || (objs[o].count <= 24 && jit_not_shadowed(props, objs[o].first, ics[at].key)))) { return -1; }
    return at;
}
fn jit_node_member(
    objs: const Obj[:], props: const Prop[:], els: const u64[:], nodes: const Node[:], ics: const JIC[:],
    ctx: const JCallCtx&, ou: u64, ic_idx: i64, lver: i32
) -> u64, bool {
    let o = ((ou as! u32) as! i32) as i64;
    let at = jit_leaf_ic(objs, props, ics, ctx, o, ic_idx, lver);
    if at < 0 { return PV_UNDEF, false; }
    return jit_leaf_value(objs, els, nodes, ctx, ics[at].off as i64, o);
}

fn jit_switch_world(ctx: const JCallCtx&, target_w: i64) -> i32, i32, u64, bool {
    let r = world_realm(ctx.init_world);
    if world_realm(target_w) != r { return -1, -1, PV_UNDEF, false; }
    let off = world_off(target_w);
    if off == 0 {
        return ctx.global, -2, ctx.realm_this_0, true;
    }
    let iso_r: i32 = if ctx.iso_node_ok { r as i32 } else { -1 };
    if off == 1 && ctx.iso1 >= 0 {
        return ctx.iso1, iso_r, pv_tag(VK_OBJ, ctx.iso1), true;
    }
    if target_w == ctx.init_world && ctx.world_key >= 0 {
        return ctx.world_key, iso_r, pv_tag(VK_OBJ, ctx.world_key), true;
    }
    return -1, -1, PV_UNDEF, false;
}

// The first entries of jit_ic belong to no instruction. They hold what the nodes
// of a prototype inherit for a key, for instructions that see many kinds of nodes.
const NODE_ICS: i64 = 1024;
fn jit_node_ic(proto: i64, key: i64) -> i64 { return (proto * 37 + key * 101 + (key >> 7)) & (NODE_ICS - 1); }
// The length of a typed array, or -1 when jit_note_typed_length hasn't noted that the original getter answers it.
fn jit_typed_length(objs: const Obj[:], ics: const JIC[:], o: i64, lver: i32) -> i64 {
    let proto = objs[o].proto;
    if objs[o].cls != OC_HOST || proto < 0 || objs[o].count != 0 || objs[o].seed_idx >= 0 { return -1; }
    let at = jit_node_ic(proto as i64, A_LENGTH);
    if ics[at].kind != 21 || ics[at].obj != proto || ics[at].ver != lver || ics[at].key != A_LENGTH as i32 { return -1; }
    // As typed_len says it.
    let buffer = objs[o].b;
    let flags = objs[buffer].d;
    if flags >= 0 && (flags & BF_DETACHED) != 0 { return 0; }
    let shift = (TK_SHIFTS >> (objs[o].a * 4)) & 15;
    let from = objs[o].c;
    let count = objs[o].d;
    let limit = objs[buffer].b;
    if count < 0 { return if from > limit { 0 } else { (limit - from) >> shift }; }
    return if from + (count << shift) > limit { 0 } else { count };
}
fn jit_share_node_ic(es: Es&, ic_idx: i64, proto: i64, isolated: bool) {
    let ic = es.jit_ic[ic_idx];
    if ic.key < 0 || ic.obj != proto || ic.gc_gen != -1 || (ic.kind != 9 && ic.kind != 10 && ic.kind != 11) { return; }
    let at = jit_node_ic(proto, ic.key as i64);
    es.jit_ic[at] = ic;
    es.jit_ic[at].gc_gen = if isolated { -2 } else { -3 };
}
// The shared entry that answers for a node, or -1.
fn jit_find_node_ic(objs: const Obj[:], props: const Prop[:], ics: const JIC[:], ou: u64, key: i32, iso_realm: i32, lver: i32) -> i64 {
    if ou < PV_TAG || ((ou >> 32) & 0xFFFF) != VK_OBJ || key < 0 { return -1; }
    let o = ((ou as! u32) as! i32) as i64;
    let proto: i64 = objs[o].proto;
    if objs[o].cls != OC_NODE || proto < 0 { return -1; }
    let at = jit_node_ic(proto, key as i64);
    let ic = ics[at];
    if ic.key != key || ic.obj != proto || ic.ver != lver || ic.gc_gen != (if iso_realm == -2 { -3 } else { -2 }) ||
       !jit_getter_cls_ok(objs, props, o, ic, iso_realm, lver) { return -1; }
    return at;
}
fn jit_get_node_prop(objs: const Obj[:], props: const Prop[:], ics: const JIC[:], ou: u64, ic_idx: i64, iso_realm: i32, lver: i32) -> u64, bool {
    let at = jit_find_node_ic(objs, props, ics, ou, ics[ic_idx].key, iso_realm, lver);
    if at < 0 || ics[at].kind == 11 { return PV_UNDEF, false; }
    return (if ics[at].kind == 9 { props[ics[at].prop].v } else { PV_UNDEF }), true;
}
// What a node inherits for a symbol, in the page's own world. jit_note_node_symbol notes it.
fn jit_get_node_symbol(objs: const Obj[:], props: const Prop[:], ics: const JIC[:], o: i64, ku: u64, lver: i32) -> u64, bool {
    if ku < PV_TAG || ((ku >> 32) & 0xFFFF) != VK_SYM { return PV_UNDEF, false; }
    let key = key_sym(((ku as! u32) as! i32) as i64);
    let ic = ics[jit_node_ic(objs[o].proto as i64, key)];
    if ic.key != key || ic.obj != objs[o].proto || ic.ver != lver || ic.gc_gen != -3 || (ic.kind != 9 && ic.kind != 10) ||
       ((lver & 1) != 0 && objs[o].seed_idx == (SEED_KEPT as i32)) { return PV_UNDEF, false; }
    if (objs[o].absent & key_bit(key)) == 0 {
        if objs[o].seed_idx >= 0 && objs[o].seed_idx != (SEED_KEPT as i32) { return PV_UNDEF, false; }
        if objs[o].count != 0 && !jit_not_shadowed(props, objs[o].first as i64, key as i32) { return PV_UNDEF, false; }
    }
    return (if ic.kind == 9 { props[ic.prop].v } else { PV_UNDEF }), true;
}
fn jit_note_node_symbol(es: Es&, o: i64, ku: u64, is_pre: bool) -> bool {
    let proto: i64 = es.objs[o].proto;
    if proto < 0 { return false; }
    let key = key_sym(pv_r(ku));
    let p, sure = jit_proto_find(es, proto, key, is_pre);
    if !sure || (p >= 0 && (es.props[p].flags & PF_ACCESSOR) != 0) { return false; }
    es.jit_ic[jit_node_ic(proto, key)] = JIC { key: key as i32, obj: proto as i32, prop: p as i32, off: 1, ver: jit_lver(es, is_pre), gc_gen: -3, kind: if p >= 0 { 9 } else { 10 } };
    return true;
}
// A property that is read and tested in one instruction can turn out to have a
// getter. Only a separate read can call it without leaving compiled code, so
// give both back what they were. The second left all but its name behind.
fn jit_split_test(es: Es&, jpc: i64, ic_idx: i64, ou: u64, lver: i32) -> bool {
    if ou < PV_TAG || ((ou >> 32) & 0xFFFF) != VK_OBJ { return false; }
    let ic = es.jit_ic[ic_idx];
    if ic.kind != 11 || ic.ver != lver || ic.obj != es.objs[pv_r(ou)].proto || es.objs[ic.prop].cls != OC_FUNC { return false; }
    let test = es.jit_ops[jpc];
    let rest = es.jit_ops[jpc + 1];
    // Copies of a function in its callers have other places to jump to.
    if (rest & 255) != (JOP_NOP as u64) || (rest >> 32) != (test >> 32) { return false; }
    es.jit_ops[jpc] = jit_pack_op(JOP_GET_PROP_IC, ((rest >> 8) & 255) as! i64, ((test >> 8) & 255) as! i64, 0, ic_idx);
    es.jit_ops[jpc + 1] = (rest & ~(255 as u64)) | ((if (test & 255) == (JOP_GET_PROP_IC_JF as u64) { JOP_JF } else { JOP_SEQ_RI_JF }) as u64);
    return true;
}
fn jit_getter_cls_ok(objs: const Obj[:], props: const Prop[:], o: i64, ic: JIC, iso_realm: i32, lver: i32) -> bool {
    let kept_pre = (lver & 1) != 0;
    if kept_pre && objs[o].seed_idx == (SEED_KEPT as i32) { return false; }
    let is_abs = (objs[o].absent & key_bit(ic.key as i64)) != 0;
    let cls = objs[o].cls;
    if cls == OC_NODE {
        if objs[o].b > 0 { return false; }
        if iso_realm == -2 {
            if is_abs { return true; }
            if objs[o].seed_idx >= 0 && objs[o].seed_idx != (SEED_KEPT as i32) { return false; }
            return objs[o].count == 0 || ((objs[o].count as i64) <= 24 && jit_not_shadowed(props, objs[o].first as i64, ic.key));
        }
        if iso_realm >= 0 && ic.key >= 0 && (objs[o].pv < PV_TAG || ((objs[o].pv >> 32) & 0xFFFF) != VK_OBJ) {
            let pr = objs[ic.obj].owner_realm;
            return (pr < 0 && iso_realm == 0) || pr == iso_realm;
        }
        return false;
    }
    if cls == OC_PLAIN || cls == OC_ARRAY || cls == OC_MAP || cls == OC_SET || cls == OC_WEAKMAP || cls == OC_WEAKSET || cls == OC_REGEXP {
        if is_abs { return true; }
        if objs[o].seed_idx >= 0 && objs[o].seed_idx != (SEED_KEPT as i32) { return false; }
        return objs[o].count == 0 || ((objs[o].count as i64) <= 24 && jit_not_shadowed(props, objs[o].first as i64, ic.key));
    }
    return false;
}
fn jit_not_shadowed(props: const Prop[:], first: i64, key: i32) -> bool {
    var p = first;
    var steps: i64 = 0;
    while p >= 0 && steps < 28 {
        if props[p].key == key && (props[p].flags & PF_DELETED) == 0 { return false; }
        p = props[p].next as i64;
        steps += 1;
    }
    return p < 0;
}

// Writes a property that is there and gives its place, or -1.
fn jit_set_prop_poly(objs: const Obj[:], props: Prop[:], o: i64, key: i32, val: u64) -> i64 {
    if (objs[o].count as i64) > 24 { return -1; }
    var p: i64 = objs[o].first;
    var steps: i64 = 0;
    while p >= 0 && steps < 28 {
        if props[p].key == key && (props[p].flags & PF_DELETED) == 0 {
            if (props[p].flags & (PF_WRITE | PF_ACCESSOR)) == PF_WRITE {
                props[p].v = val;
                return p;
            }
            return -1;
        }
        p = props[p].next as i64;
        steps += 1;
    }
    return -1;
}

fn jit_get_elem_plain_str(objs: const Obj[:], props: const Prop[:], strs: const Str[:], units: const u16[:], o: i64, ku: u64, kept_pre: bool, iso_realm: i32) -> u64, bool {
    if (kept_pre && objs[o].seed_idx == (SEED_KEPT as i32)) || ku < PV_TAG { return PV_UNDEF, false; }
    let kk = (ku >> 32) & 0xFFFF;
    var kat: i32 = -1;
    var ksid: i64 = -1;
    if kk == VK_STR {
        ksid = ((ku as! u32) as! i32) as i64;
        kat = strs[ksid].atom;
        if kat < 0 { return PV_UNDEF, false; }
    } else if ku == PV_UNDEF {
        ksid = A_UNDEFINED;
        kat = A_UNDEFINED as i32;
    } else if kk == VK_SYM {
        kat = (-1 - (((ku as! u32) as! i32) as i64)) as! i32;
    } else {
        return PV_UNDEF, false;
    }
    let cls = objs[o].cls;
    let kat64: i64 = kat as i64;
    if cls == OC_NODE {
        if (objs[o].b > 0 && kk != VK_SYM) || iso_realm != -2 { return PV_UNDEF, false; } // no name in a document is a symbol
    } else if cls == OC_ARRAY {
        if kat64 == A_LENGTH { return binary::bits_of_f64((objs[o].el_len as i64) as f64), true; }
        if kk == VK_STR && strs[ksid].len > 0 {
            let c0 = units[strs[ksid].start];
            if c0 >= 48 && c0 <= 57 { return PV_UNDEF, false; }
        }
    } else if cls != OC_PLAIN {
        return PV_UNDEF, false;
    }
    let kbit = key_bit(kat64);
    var found_none = (objs[o].absent & kbit) != 0;
    if !found_none {
        if objs[o].seed_idx >= 0 && objs[o].seed_idx != (SEED_KEPT as i32) { return PV_UNDEF, false; }
        if (objs[o].count as i64) > 192 { return PV_UNDEF, false; }
        var p: i64 = objs[o].first;
        var steps: i64 = 0;
        while p >= 0 && steps < 200 {
            if props[p].key == kat && (props[p].flags & PF_DELETED) == 0 {
                if (props[p].flags & PF_ACCESSOR) == 0 { return props[p].v, true; }
                return PV_UNDEF, false;
            }
            p = props[p].next as i64;
            steps += 1;
        }
        if p < 0 { found_none = true; }
    }
    if found_none {
        let non_idx = kk == VK_SYM || (kat64 != A_LENGTH && (strs[ksid].len == 0 || units[strs[ksid].start] < 48 || units[strs[ksid].start] > 57));
        var po: i64 = objs[o].proto;
        var hops: i64 = 0;
        while po >= 0 && hops < 10 {
            if kept_pre && objs[po].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false; }
            let pcls = objs[po].cls;
            if pcls != OC_PLAIN && !(pcls == OC_ARRAY && non_idx) { return PV_UNDEF, false; }
            if (objs[po].absent & kbit) != 0 {
                po = objs[po].proto as i64;
                hops += 1;
                continue;
            }
            if (objs[po].seed_idx < 0 || objs[po].seed_idx == (SEED_KEPT as i32)) && (objs[po].count as i64) <= 48 {
                var pp: i64 = objs[po].first;
                var psteps: i64 = 0;
                while pp >= 0 && psteps < 52 {
                    if props[pp].key == kat && (props[pp].flags & PF_DELETED) == 0 {
                        if (props[pp].flags & PF_ACCESSOR) == 0 { return props[pp].v, true; }
                        return PV_UNDEF, false;
                    }
                    pp = props[pp].next as i64;
                    psteps += 1;
                }
                if pp < 0 {
                    po = objs[po].proto as i64;
                    hops += 1;
                    continue;
                }
            }
            return PV_UNDEF, false;
        }
        if po < 0 { return PV_UNDEF, true; }
    }
    return PV_UNDEF, false;
}

fn jit_set_elem_plain(objs: const Obj[:], props: Prop[:], strs: const Str[:], o: i64, ku: u64, val: u64) -> bool {
    if objs[o].seed_idx != -1 || ku < PV_TAG { return false; }
    let kk = (ku >> 32) & 0xFFFF;
    var kat: i32 = -1;
    if kk == VK_STR {
        kat = strs[((ku as! u32) as! i32) as i64].atom;
        if kat < 0 { return false; }
    } else if kk == VK_SYM {
        kat = (-1 - (((ku as! u32) as! i32) as i64)) as! i32;
    } else {
        return false;
    }
    if (objs[o].count as i64) > 192 { return false; }
    var p: i64 = objs[o].first;
    var steps: i64 = 0;
    while p >= 0 && steps < 200 {
        if props[p].key == kat && (props[p].flags & PF_DELETED) == 0 {
            if (props[p].flags & (PF_WRITE | PF_ACCESSOR)) == PF_WRITE {
                props[p].v = val;
                return true;
            }
            return false;
        }
        p = props[p].next as i64;
        steps += 1;
    }
    return false;
}

fn jit_env_hop(envs: const Env[:], e_in: i64, hops_in: i64) -> i64 {
    var e = e_in;
    var h = hops_in;
    while h > 0 && e >= 0 { e = envs[e].parent; h -= 1; }
    return e;
}

fn jit_instanceof_fast(objs: const Obj[:], props: const Prop[:], ics: const JIC[:], lu: u64, cu: u64, aux: i64, gc_gen: i32, lver: i32) -> i64 {
    if cu < PV_TAG || ((cu >> 32) & 0xFFFF) != VK_OBJ { return -1; }
    let co = (cu as! u32) as! i32;
    var ic = ics[aux];
    // One place in the code can test against many constructors.
    if ic.kind != 15 || ic.obj != co { ic = ics[jit_node_ic(co as i64, A_PROTOTYPE)]; }
    if ic.kind != 15 || ic.obj != co || ic.ver != lver || ic.gc_gen != gc_gen { return -1; }
    if lu < PV_TAG || ((lu >> 32) & 0xFFFF) != VK_OBJ { return 0; }
    let pp: i64 = ic.prop;
    if pp < 0 || props[pp].key != (A_PROTOTYPE as i32) || (props[pp].flags & (PF_ACCESSOR | PF_DELETED)) != 0 { return -1; }
    let pv = props[pp].v;
    if pv < PV_TAG || ((pv >> 32) & 0xFFFF) != VK_OBJ { return -1; }
    let tp = ((pv as! u32) as! i32) as i64;
    let lo = ((lu as! u32) as! i32) as i64;
    if objs[lo].cls == OC_PROXY { return -1; }
    var cur: i64 = objs[lo].proto;
    var hops: i64 = 0;
    while cur >= 0 && hops < 16 {
        if cur == tp { return 1; }
        if objs[cur].cls == OC_PROXY { return -1; }
        cur = objs[cur].proto as i64;
        hops += 1;
    }
    return if cur < 0 { 0 } else { -1 };
}

fn jit_in_fast(objs: const Obj[:], props: const Prop[:], strs: const Str[:], ku: u64, ou: u64, kept_pre: bool) -> i64 {
    if ou < PV_TAG || ((ou >> 32) & 0xFFFF) != VK_OBJ || ku < PV_TAG { return -1; }
    let kk = (ku >> 32) & 0xFFFF;
    var kat: i32 = -1;
    if kk == VK_STR {
        kat = strs[((ku as! u32) as! i32) as i64].atom;
        if kat < 0 { return -1; }
    } else if kk == VK_SYM {
        kat = (-1 - (((ku as! u32) as! i32) as i64)) as! i32;
    } else {
        return -1;
    }
    let kat64 = kat as i64;
    let kbit = key_bit(kat64);
    var cur = ((ou as! u32) as! i32) as i64;
    var hops: i64 = 0;
    while cur >= 0 && hops < 10 {
        if kept_pre && objs[cur].seed_idx == (SEED_KEPT as i32) { return -1; }
        if objs[cur].cls != OC_PLAIN { return -1; }
        if (objs[cur].absent & kbit) != 0 {
            cur = objs[cur].proto as i64;
            hops += 1;
            continue;
        }
        if (objs[cur].seed_idx >= 0 && objs[cur].seed_idx != (SEED_KEPT as i32)) || (objs[cur].count as i64) > 32 { return -1; }
        var p: i64 = objs[cur].first;
        var steps: i64 = 0;
        while p >= 0 && steps < 36 {
            if props[p].key == kat && (props[p].flags & PF_DELETED) == 0 { return 1; }
            p = props[p].next as i64;
            steps += 1;
        }
        if p >= 0 { return -1; }
        cur = objs[cur].proto as i64;
        hops += 1;
    }
    return if cur < 0 { 0 } else { -1 };
}

fn jit_guard_method_ok(objs: const Obj[:], props: const Prop[:], ou: u64, m3: u64) -> bool {
    if ou < PV_TAG || ((ou >> 32) & 0xFFFF) != VK_OBJ { return false; }
    let o = ((ou as! u32) as! i32) as i64;
    let exp_proto = ((m3 >> 32) as! u32) as! i32;
    if objs[o].cls != OC_PLAIN || objs[o].proto != exp_proto || objs[o].seed_idx >= 0 { return false; }
    let cnt: i64 = objs[o].count;
    if cnt == 0 { return true; }
    if cnt <= 8 && !objs[o].indexed {
        let first: i64 = objs[o].first;
        let last: i64 = objs[o].last;
        if first >= 0 && last - first + 1 == cnt {
            let key = (m3 as! u32) as! i32;
            for p in first..last + 1 {
                if props[p].key == key && (props[p].flags & PF_DELETED) == 0 { return false; }
            }
            return true;
        }
    }
    return false;
}

fn jit_pop_ret_handlers(ret_stack: const u64[:], ctx: JCallCtx&, cfp: i64) {
    let lim = ctx.base_jfp + cfp;
    while ctx.jhp > ctx.base_jhp && ((ret_stack[384 + ctx.jhp - 1] & 0xFFFF) as! i64) >= lim {
        ctx.jhp -= 1;
    }
}

// s.charAt(n), or s.charCodeAt(n), for a text and a number. False if charAt needs a new text.
fn jit_char_method(strs: const Str[:], units: const u16[:], su: u64, nu: u64, as_text: bool) -> u64, bool {
    let s = strs[((su as! u32) as! i32) as i64];
    let x = binary::f64_of_bits(nu);
    // NaN is the first character, and so is anything between -1 and 1.
    if x <= -1.0 || x >= (s.len as f64) || s.len == 0 { return (if as_text { pv_tag(VK_STR, A_EMPTY as i32) } else { PV_NAN }), true; }
    let ch = units[s.start + (if x != x { 0 } else { x as! i64 })] as i64;
    if !as_text { return binary::bits_of_f64(ch as f64), true; }
    if ch >= 128 || jit_ascii_gen != jit_g_gc_gen { return PV_UNDEF, false; }
    let known = jit_ascii_str[ch];
    return pv_tag(VK_STR, known), known >= 0;
}

fn jit_run_call_native(
    objs: Obj[:], props: const Prop[:], els: u64[:], strs: const Str[:], units: const u16[:],
    nodes: const Node[:], map_buckets: const i32[:], mapents: MapEnt[:], ctx: JCallCtx&,
    nid: i64, this_u: u64, a0_u: u64, a1_u: u64, argc: i64,
    plain_arr_ok: bool, cur_arr_proto: i32, cur_arr_plain: bool, lver: i32
) -> u64, bool {
    if nid == 133 { // Object.prototype.toString, once jit_try_native_fast knows that no prototype has a tag
        if !jit_tag_pclean || ((jit_tag_pver * 2) as! i32) != lver || jit_tag_gen != jit_g_gc_gen ||
           this_u < PV_TAG || ((this_u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false; }
        let o = ((this_u as! u32) as! i32) as i64;
        let tag = if objs[o].cls == OC_PLAIN && objs[o].proto == P_OBJECT { jit_tag_atoms[2] }
                  else if objs[o].cls == OC_ARRAY && objs[o].proto == P_ARRAY { jit_tag_atoms[3] } else { -1 };
        let key = key_sym(SYM_TO_STRING_TAG);
        if tag < 0 || objs[o].seed_idx >= 0 ||
           !(objs[o].count == 0 || (objs[o].absent & key_bit(key)) != 0 || jit_not_shadowed(props, objs[o].first, key as i32)) { return PV_UNDEF, false; }
        return pv_tag(VK_STR, tag), true;
    }
    if nid >= 1400 {
        if nid == 1438 { // $.isNode
            if argc == 0 { return PV_FALSE, true; }
            let is_n = a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ && objs[((a0_u as! u32) as! i32) as i64].cls == OC_NODE;
            return (if is_n { PV_TRUE } else { PV_FALSE }), true;
        }
        if nid == 1585 && argc >= 1 && a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR { // $.asciiLower
            let sid = ((a0_u as! u32) as! i32) as i64;
            let s = strs[sid];
            let s0: i64 = s.start;
            let slen: i64 = s.len;
            for i in slen {
                let c = units[s0 + i];
                if c >= 65 && c <= 90 { return PV_UNDEF, false; }
            }
            return a0_u, true;
        }
        if nid == 1414 && argc >= 2 && a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ && a1_u >= PV_TAG && ((a1_u >> 32) & 0xFFFF) == VK_STR { // $.attr, of a node without any
            let o = ((a0_u as! u32) as! i32) as i64;
            return PV_NULL, objs[o].cls == OC_NODE && objs[o].a >= 0 && objs[o].a < nodes.len && nodes[objs[o].a].attr < 0;
        }
        if ((nid >= 1402 && nid <= 1410) || nid == 1420 || nid == 1429 || nid == 1430) && argc >= 1 &&
           a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ {
            let o = ((a0_u as! u32) as! i32) as i64;
            if objs[o].cls == OC_NODE {
                let n = objs[o].a;
                if n >= 0 && n < nodes.len {
                    if nid == 1402 { return binary::bits_of_f64((nodes[n].kind as i64) as f64), true; }
                    if nid == 1403 {
                        let nm: i64 = nodes[n].name;
                        if nm >= 0 { return pv_tag(VK_STR, nm as i32), true; }
                        return PV_UNDEF, false;
                    }
                    if nid == 1404 { return binary::bits_of_f64((nodes[n].ns as i64) as f64), true; }
                    if nid == 1405 {
                        let t: i64 = nodes[n].parent;
                        if t < 0 { return PV_NULL, true; }
                        if nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, nodes[t].wrap), true; }
                        return PV_UNDEF, false;
                    }
                    if nid == 1406 {
                        let t: i64 = nodes[n].first;
                        if t < 0 { return PV_NULL, true; }
                        if nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, nodes[t].wrap), true; }
                        return PV_UNDEF, false;
                    }
                    if nid == 1407 {
                        let t: i64 = nodes[n].last;
                        if t < 0 { return PV_NULL, true; }
                        if nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, nodes[t].wrap), true; }
                        return PV_UNDEF, false;
                    }
                    if nid == 1408 {
                        let t: i64 = nodes[n].next;
                        if t < 0 { return PV_NULL, true; }
                        if nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, nodes[t].wrap), true; }
                        return PV_UNDEF, false;
                    }
                    if nid == 1409 {
                        let t: i64 = nodes[n].prev;
                        if t < 0 { return PV_NULL, true; }
                        if nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, nodes[t].wrap), true; }
                        return PV_UNDEF, false;
                    }
                    if nid == 1410 {
                        if (nodes[n].kind as i64) == NK_DOCTYPE { return PV_NULL, true; }
                        let d: i64 = nodes[n].data;
                        return (if d < 0 { PV_NULL } else { pv_tag(VK_STR, d as i32) }), true;
                    }
                    if nid == 1420 {
                        if argc < 2 || a1_u < PV_TAG || ((a1_u >> 32) & 0xFFFF) != VK_OBJ { return PV_FALSE, true; }
                        let o2 = ((a1_u as! u32) as! i32) as i64;
                        if objs[o2].cls != OC_NODE { return PV_FALSE, true; }
                        var c = objs[o2].a;
                        var hops: i64 = 0;
                        while c >= 0 && hops < 1024 {
                            if c == n { return PV_TRUE, true; }
                            c = nodes[c].parent as i64;
                            hops += 1;
                        }
                        if c < 0 { return PV_FALSE, true; }
                        return PV_UNDEF, false;
                    }
                    if nid == 1429 {
                        var r = n;
                        var hops: i64 = 0;
                        while nodes[r].parent >= 0 && hops < 1024 { r = nodes[r].parent as i64; hops += 1; }
                        if nodes[r].parent < 0 {
                            let rk: i64 = nodes[r].kind;
                            if rk == NK_DOCUMENT { return PV_TRUE, true; }
                            if rk != NK_FRAGMENT { return PV_FALSE, true; }
                        }
                        return PV_UNDEF, false;
                    }
                    if nid == 1430 {
                        var r = n;
                        var hops: i64 = 0;
                        while nodes[r].parent >= 0 && hops < 1024 { r = nodes[r].parent as i64; hops += 1; }
                        if nodes[r].parent < 0 && nodes[r].wrap >= 0 { return pv_tag(VK_OBJ, nodes[r].wrap), true; }
                    }
                }
            }
        }
        return PV_UNDEF, false;
    }
    if (nid == 801 || nid == 802 || nid == 803 || nid == 821 || nid == 822 || nid == 841 || nid == 843 || nid == 852) &&
       this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
        let mo = ((this_u as! u32) as! i32) as i64;
        let cls = objs[mo].cls;
        if (nid <= 803 && cls == OC_MAP) || ((nid == 821 || nid == 822) && cls == OC_SET) || ((nid == 841 || nid == 843) && cls == OC_WEAKMAP) || (nid == 852 && cls == OC_WEAKSET) {
            let nb = map_buckets.len;
            if nb == 0 {
                if nid == 802 || nid == 821 { return PV_UNDEF, false; }
                return (if nid == 801 || nid == 841 { PV_UNDEF } else { PV_FALSE }), true;
            }
            var pk = if argc >= 1 { a0_u } else { PV_UNDEF };
            var h: u64 = 0;
            var is_str = false;
            var pk_sid: i64 = -1;
            if pk < PV_TAG {
                let x = binary::f64_of_bits(pk);
                if x != x { pk = PV_NAN; h = 0x7FF8000000000001; }
                else if x == 0.0 { pk = 0; h = 0x51; }
                else { h = pmap_hash(pk); }
            } else {
                let kk = ((pk >> 32) & 0xFFFF) as! i64;
                let kr = ((pk as! u32) as! i32) as i64;
                if kk == VK_BIG { return PV_UNDEF, false; }
                if kk == VK_STR {
                    is_str = true;
                    pk_sid = kr;
                    let s = strs[kr];
                    let sh: u64 = if s.hashed { s.hash as u64 } else { str_hash32(jit_fnv_u16(units[s.start..s.start + s.len])) as u64 };
                    h = sh ^ 0x5BD1E9955BD1E995;
                } else {
                    h = ((kk as u64) << 48) ^ ((kr as u64) * 0x9E3779B97F4A7C15) ^ 0xABCDEF;
                }
            }
            let tab = objs[mo].a;
            let slot = (map_slot(tab, h) & ((nb - 1) as u64)) as! i64;
            var e: i64 = map_buckets[slot];
            while e >= 0 {
                let ent = mapents[e];
                if ent.live && (ent.tab as i64) == tab {
                    let ek = ent.key;
                    var matched = ek == pk;
                    if !matched && is_str && ek >= PV_TAG && ((ek >> 32) & 0xFFFF) == VK_STR {
                        matched = jit_str_eq_units(strs, units, pk_sid, ((ek as! u32) as! i32) as i64);
                    }
                    if matched {
                        if nid == 801 || nid == 841 { return ent.v, true; }
                        if nid == 802 { mapents[e].v = if argc >= 2 { a1_u } else { PV_UNDEF }; return this_u, true; }
                        if nid == 821 { return this_u, true; }
                        return PV_TRUE, true;
                    }
                }
                e = ent.chain as i64;
            }
            if nid == 802 || nid == 821 { return PV_UNDEF, false; }
            return (if nid == 801 || nid == 841 { PV_UNDEF } else { PV_FALSE }), true;
        }
        return PV_UNDEF, false;
    }
    if ((nid >= 956 && nid <= 962) || nid == 970) &&
       this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
        let ro = ((this_u as! u32) as! i32) as i64;
        if objs[ro].cls == OC_REGEXP {
            let bits = objs[ro].b;
            var bit: i64 = 0;
            if nid == 956 { bit = RE_GLOBAL; }
            else if nid == 957 { bit = RE_ICASE; }
            else if nid == 958 { bit = RE_MULTI; }
            else if nid == 959 { bit = RE_STICKY; }
            else if nid == 960 { bit = RE_UNICODE; }
            else if nid == 961 { bit = RE_DOTALL; }
            else if nid == 962 { bit = RE_INDICES; }
            else { bit = RE_VSETS; }
            return (if (bits & bit) != 0 { PV_TRUE } else { PV_FALSE }), true;
        }
        return PV_UNDEF, false;
    }
    if nid == 1001 { // Date.now
        let t = host_now_ms_fast();
        if t >= 0.0 { return binary::bits_of_f64(t), true; }
        return PV_UNDEF, false;
    }
    if (nid == 410 || nid == 411) && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_STR { // charAt / charCodeAt
        if argc >= 1 && a0_u >= PV_TAG && a0_u != PV_UNDEF { return PV_UNDEF, false; }
        return jit_char_method(strs, units, this_u, if argc >= 1 && a0_u < PV_TAG { a0_u } else { 0 }, nid == 410);
    }
    if nid == 421 && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_STR { // String.prototype.toLowerCase (already-lowercase ASCII)
        let sid = ((this_u as! u32) as! i32) as i64;
        let s = strs[sid];
        let s0: i64 = s.start;
        let slen: i64 = s.len;
        for i in slen {
            let c = units[s0 + i];
            if c >= 128 || (c >= 65 && c <= 90) { return PV_UNDEF, false; }
        }
        return this_u, true;
    }
    if (nid == 416 || nid == 417) && argc == 1 &&
       this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_STR &&
       a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR { // startsWith / endsWith
        let sid = ((this_u as! u32) as! i32) as i64;
        let nid_s = ((a0_u as! u32) as! i32) as i64;
        let slen: i64 = strs[sid].len;
        let nlen: i64 = strs[nid_s].len;
        if nlen > slen { return PV_FALSE, true; }
        let s0: i64 = (strs[sid].start as i64) + (if nid == 416 { 0 } else { slen - nlen });
        let n0: i64 = strs[nid_s].start;
        for j in nlen {
            if units[s0 + j] != units[n0 + j] { return PV_FALSE, true; }
        }
        return PV_TRUE, true;
    }
    if (nid == 413 || nid == 415) && (argc == 1 || (argc == 2 && (a1_u < PV_TAG || a1_u == PV_UNDEF))) &&
       this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_STR &&
       a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR { // indexOf / includes (with a start)
        let sid = ((this_u as! u32) as! i32) as i64;
        let nid_s = ((a0_u as! u32) as! i32) as i64;
        let slen: i64 = strs[sid].len;
        let nlen: i64 = strs[nid_s].len;
        var from: i64 = 0;
        if argc == 2 && a1_u < PV_TAG {
            let at = binary::f64_of_bits(a1_u);
            if at >= (slen as f64) { from = slen; } else if at > 0.0 { from = at as! i64; }
        }
        if nlen == 0 { return (if nid == 415 { PV_TRUE } else { binary::bits_of_f64(from as f64) }), true; }
        if nlen > slen { return (if nid == 415 { PV_FALSE } else { binary::bits_of_f64(-1.0) }), true; }
        let s0: i64 = strs[sid].start;
        let n0: i64 = strs[nid_s].start;
        let first = units[n0];
        let lim = slen - nlen + 1;
        if nlen == 1 {
            for i in from..slen {
                if units[s0 + i] == first {
                    return (if nid == 415 { PV_TRUE } else { binary::bits_of_f64(i as f64) }), true;
                }
            }
            return (if nid == 415 { PV_FALSE } else { binary::bits_of_f64(-1.0) }), true;
        }
        for i in from..lim {
            if units[s0 + i] == first {
                var j: i64 = 1;
                while j < nlen && units[s0 + i + j] == units[n0 + j] { j += 1; }
                if j == nlen {
                    return (if nid == 415 { PV_TRUE } else { binary::bits_of_f64(i as f64) }), true;
                }
            }
        }
        return (if nid == 415 { PV_FALSE } else { binary::bits_of_f64(-1.0) }), true;
    }
    if nid == 310 { // Array.prototype.push (0/1/2-arg dense multi-realm fast path)
        if argc <= 2 && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
            let ao = ((this_u as! u32) as! i32) as i64;
            let ap = objs[ao].proto;
            if objs[ao].cls == OC_ARRAY && objs[ao].extensible && objs[ao].count == 0 &&
               objs[ao].seed_idx == -1 &&
               ((ap == cur_arr_proto && cur_arr_plain) || (ap == (P_ARRAY as i32) && plain_arr_ok)) &&
               (objs[ao].pv < PV_TAG || ((objs[ao].pv >> 32) & 0xFFFF) != VK_BOOL) &&
               ((objs[ao].pv as! u32) as! i32) == 0 {
                let el_len: i64 = objs[ao].el_len;
                if argc == 0 { return binary::bits_of_f64(el_len as f64), true; }
                let new_len = el_len + argc;
                if new_len <= 4294967295 && jit_grow(objs, els, ctx, ao, argc) {
                    let s0: i64 = (objs[ao].el_start as i64) + el_len;
                    els[s0] = a0_u;
                    if argc == 2 { els[s0 + 1] = a1_u; }
                    objs[ao].el_len = new_len as u32;
                    return binary::bits_of_f64(new_len as f64), true;
                }
            }
        }
        return PV_UNDEF, false;
    }
    if nid == 311 { // Array.prototype.pop (dense multi-realm fast path)
        if this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
            let ao = ((this_u as! u32) as! i32) as i64;
            let ap = objs[ao].proto;
            if objs[ao].cls == OC_ARRAY && objs[ao].extensible && objs[ao].count == 0 &&
               objs[ao].seed_idx == -1 &&
               ((ap == cur_arr_proto && cur_arr_plain) || (ap == (P_ARRAY as i32) && plain_arr_ok)) &&
               (objs[ao].pv < PV_TAG || ((objs[ao].pv >> 32) & 0xFFFF) != VK_BOOL) &&
               ((objs[ao].pv as! u32) as! i32) == 0 {
                let el_len: i64 = objs[ao].el_len;
                if el_len == 0 { return PV_UNDEF, true; }
                if el_len <= (objs[ao].el_cap as i64) {
                    let v = els[(objs[ao].el_start as i64) + el_len - 1];
                    if v != PV_HOLE {
                        objs[ao].el_len = (el_len - 1) as u32;
                        return v, true;
                    }
                }
            }
        }
        return PV_UNDEF, false;
    }
    if nid == 110 && argc >= 1 { // Object.getPrototypeOf
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ {
            let go = ((a0_u as! u32) as! i32) as i64;
            if objs[go].cls != OC_PROXY {
                let gp = objs[go].proto;
                return (if gp < 0 { PV_NULL } else { pv_tag(VK_OBJ, gp) }), true;
            }
        }
        return PV_UNDEF, false;
    }
    if nid == 400 { // String(str)
        if argc == 0 { return pv_tag(VK_STR, A_EMPTY as i32), true; }
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR { return a0_u, true; }
        return PV_UNDEF, false;
    }
    if nid == 500 { // Number(x) non-construct fast path
        if argc == 0 { return binary::bits_of_f64(0.0), true; }
        if a0_u < PV_TAG { return a0_u, true; }
        if a0_u == PV_UNDEF { return PV_NAN, true; }
        if a0_u == PV_NULL || a0_u == PV_FALSE { return binary::bits_of_f64(0.0), true; }
        if a0_u == PV_TRUE { return binary::bits_of_f64(1.0), true; }
        if ((a0_u >> 32) & 0xFFFF) == VK_STR && strs[((a0_u as! u32) as! i32) as i64].len == 0 {
            return binary::bits_of_f64(0.0), true;
        }
        return PV_UNDEF, false;
    }
    if nid == 301 { // Array.isArray
        let u0 = if argc >= 1 { a0_u } else { PV_UNDEF };
        if u0 < PV_TAG || ((u0 >> 32) & 0xFFFF) != VK_OBJ { return PV_FALSE, true; }
        let ocls = objs[((u0 as! u32) as! i32) as i64].cls;
        if ocls == OC_ARRAY { return PV_TRUE, true; }
        if ocls != OC_PROXY { return PV_FALSE, true; }
        return PV_UNDEF, false;
    }
    if nid == 130 || nid == 123 { // Object.prototype.hasOwnProperty / Object.hasOwn
        let obj_u = if nid == 130 { this_u } else if argc >= 1 { a0_u } else { PV_UNDEF };
        let key_u = if nid == 130 { if argc >= 1 { a0_u } else { PV_UNDEF } } else if argc >= 2 { a1_u } else { PV_UNDEF };
        if obj_u >= PV_TAG && ((obj_u >> 32) & 0xFFFF) == VK_OBJ {
            let ho = ((obj_u as! u32) as! i32) as i64;
            let kept_pre = (lver & 1) != 0;
            if kept_pre && objs[ho].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false; }
            let hcls = objs[ho].cls;
            let mat_ok = objs[ho].seed_idx < 0 || objs[ho].seed_idx == (SEED_KEPT as i32);
            let plain_cls = hcls == OC_PLAIN || hcls == OC_MAP || hcls == OC_SET ||
                            hcls == OC_WEAKMAP || hcls == OC_WEAKSET || hcls == OC_REGEXP || hcls == OC_DATE ||
                            (hcls == OC_NODE && objs[ho].b <= 0);
            if key_u < PV_TAG {
                if hcls == OC_ARRAY && objs[ho].el_len <= objs[ho].el_cap {
                    let fn_idx = binary::f64_of_bits(key_u);
                    let idx = fn_idx as! i64;
                    if idx >= 0 && idx < 4294967295 && (idx as f64) == fn_idx {
                        if idx < (objs[ho].el_len as i64) && els[(objs[ho].el_start as i64) + idx] != PV_HOLE {
                            return PV_TRUE, true;
                        }
                        if objs[ho].count == 0 && mat_ok { return PV_FALSE, true; }
                    }
                } else if plain_cls && objs[ho].count == 0 && mat_ok {
                    return PV_FALSE, true;
                }
                return PV_UNDEF, false;
            }
            let kk = (key_u >> 32) & 0xFFFF;
            var kat: i32 = -1;
            var is_sym = false;
            var ksid: i64 = -1;
            if kk == VK_STR {
                ksid = ((key_u as! u32) as! i32) as i64;
                kat = strs[ksid].atom;
                if kat < 0 {
                    if plain_cls && mat_ok {
                        let cnt: i64 = objs[ho].count;
                        if cnt == 0 { return PV_FALSE, true; }
                        if cnt <= 32 {
                            var hp: i64 = objs[ho].first;
                            var steps: i64 = 0;
                            while hp >= 0 && steps < 40 {
                                let pk: i64 = props[hp].key;
                                if pk >= 0 && (props[hp].flags & PF_DELETED) == 0 && jit_str_eq_units(strs, units, ksid, pk) {
                                    return PV_TRUE, true;
                                }
                                hp = props[hp].next;
                                steps += 1;
                            }
                            if hp < 0 { return PV_FALSE, true; }
                        }
                    } else if hcls == OC_ARRAY {
                        let slen: i64 = strs[ksid].len;
                        var is_arr_idx = false;
                        if slen > 0 && slen <= 10 {
                            let s0: i64 = strs[ksid].start;
                            let c0 = units[s0];
                            if c0 >= 48 && c0 <= 57 && (slen == 1 || c0 != 48) {
                                var idx: i64 = (c0 as i64) - 48;
                                var all_d = true;
                                for j in 1..slen {
                                    let cj = units[s0 + j];
                                    if cj < 48 || cj > 57 { all_d = false; break; }
                                    idx = idx * 10 + ((cj as i64) - 48);
                                }
                                if all_d && idx < 4294967295 {
                                    is_arr_idx = true;
                                    if objs[ho].el_len <= objs[ho].el_cap {
                                        if idx < (objs[ho].el_len as i64) && els[(objs[ho].el_start as i64) + idx] != PV_HOLE {
                                            return PV_TRUE, true;
                                        }
                                        if objs[ho].count == 0 && mat_ok { return PV_FALSE, true; }
                                    }
                                }
                            }
                        }
                        if !is_arr_idx {
                            if jit_str_eq_units(strs, units, ksid, A_LENGTH) { return PV_TRUE, true; }
                            if mat_ok {
                                let cnt: i64 = objs[ho].count;
                                if cnt == 0 { return PV_FALSE, true; }
                                if cnt <= 32 {
                                    var hp: i64 = objs[ho].first;
                                    var steps: i64 = 0;
                                    while hp >= 0 && steps < 40 {
                                        let pk: i64 = props[hp].key;
                                        if pk >= 0 && (props[hp].flags & PF_DELETED) == 0 && jit_str_eq_units(strs, units, ksid, pk) {
                                            return PV_TRUE, true;
                                        }
                                        hp = props[hp].next;
                                        steps += 1;
                                    }
                                    if hp < 0 { return PV_FALSE, true; }
                                }
                            }
                        }
                    }
                    return PV_UNDEF, false;
                }
            } else if kk == VK_SYM {
                kat = (-1 - (((key_u as! u32) as! i32) as i64)) as! i32;
                is_sym = true;
            } else {
                return PV_UNDEF, false;
            }
            let kat64: i64 = kat as i64;
            var cls_ok = plain_cls;
            if hcls == OC_ARRAY {
                if kat64 == A_LENGTH { return PV_TRUE, true; }
                if is_sym || strs[ksid].len == 0 || units[strs[ksid].start] < 48 || units[strs[ksid].start] > 57 {
                    cls_ok = true;
                } else if objs[ho].el_len <= objs[ho].el_cap {
                    let slen: i64 = strs[ksid].len;
                    let s0: i64 = strs[ksid].start;
                    let c0 = units[s0];
                    if slen <= 10 && (slen == 1 || c0 != 48) {
                        var idx: i64 = (c0 as i64) - 48;
                        var all_d = true;
                        for j in 1..slen {
                            let cj = units[s0 + j];
                            if cj < 48 || cj > 57 { all_d = false; break; }
                            idx = idx * 10 + ((cj as i64) - 48);
                        }
                        if all_d && idx < 4294967295 {
                            if idx < (objs[ho].el_len as i64) && els[(objs[ho].el_start as i64) + idx] != PV_HOLE {
                                return PV_TRUE, true;
                            }
                            if objs[ho].count == 0 && mat_ok { return PV_FALSE, true; }
                            return PV_UNDEF, false;
                        }
                    }
                    cls_ok = true;
                }
            } else if hcls == OC_FUNC || hcls == OC_NATIVE {
                if (kat64 != A_LENGTH && kat64 != A_NAME && kat64 != A_PROTOTYPE) || (hcls == OC_FUNC && fn_mat(objs[ho].pv)) {
                    cls_ok = true;
                }
            }
            if cls_ok {
                if (objs[ho].absent & key_bit(kat64)) != 0 { return PV_FALSE, true; }
                if mat_ok {
                    let cnt: i64 = objs[ho].count;
                    if cnt == 0 { return PV_FALSE, true; }
                    if cnt <= 192 {
                        var hp: i64 = objs[ho].first;
                        var steps: i64 = 0;
                        while hp >= 0 && steps < 200 {
                            if props[hp].key == kat && (props[hp].flags & PF_DELETED) == 0 { return PV_TRUE, true; }
                            hp = props[hp].next as i64;
                            steps += 1;
                        }
                        if hp < 0 { return PV_FALSE, true; }
                    }
                }
            }
        }
        return PV_UNDEF, false;
    }
    if (nid == 319 || nid == 321) && argc == 1 { // Array.prototype.indexOf / includes (1-arg dense fast path)
        if this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
            let ao = ((this_u as! u32) as! i32) as i64;
            let ap = objs[ao].proto;
            let ap_ok = (ap == cur_arr_proto && cur_arr_plain) || (ap == (P_ARRAY as i32) && plain_arr_ok);
            if objs[ao].cls == OC_ARRAY && objs[ao].count == 0 && objs[ao].seed_idx < 0 && objs[ao].el_len <= objs[ao].el_cap {
                let el_len: i64 = objs[ao].el_len;
                let es0: i64 = objs[ao].el_start;
                let needle = a0_u;
                // Equal BigInts can have different places.
                if pv_k(needle) == VK_BIG { return PV_UNDEF, false; }
                let n_num = needle < PV_TAG;
                let n_f = if n_num { binary::f64_of_bits(needle) } else { 0.0 };
                let n_nan = n_num && n_f != n_f;
                if nid == 319 && n_nan { return binary::bits_of_f64(-1.0), true; }
                let n_str = needle >= PV_TAG && ((needle >> 32) & 0xFFFF) == VK_STR;
                let n_sid = if n_str { ((needle as! u32) as! i32) as i64 } else { -1 };
                if needle >= PV_TAG && ((needle >> 32) & 0xFFFF) == VK_BIG { return PV_UNDEF, false; }
                let n_len = if n_str { strs[n_sid].len } else { 0 };
                let n_atom = if n_str { strs[n_sid].atom } else { -1 };
                for k in el_len {
                    var eu = els[es0 + k];
                    if eu == PV_HOLE {
                        if !ap_ok { return PV_UNDEF, false; }
                        if nid == 319 { continue; }
                        eu = PV_UNDEF;
                    }
                    if eu == needle {
                        return (if nid == 321 { PV_TRUE } else { binary::bits_of_f64(k as f64) }), true;
                    }
                    if n_num && eu < PV_TAG {
                        let ef = binary::f64_of_bits(eu);
                        if ef == n_f || (nid == 321 && n_nan && ef != ef) {
                            return (if nid == 321 { PV_TRUE } else { binary::bits_of_f64(k as f64) }), true;
                        }
                    } else if n_str && eu >= PV_TAG && ((eu >> 32) & 0xFFFF) == VK_STR {
                        let e_sid = ((eu as! u32) as! i32) as i64;
                        // Most texts differ in length, or are both names.
                        if strs[e_sid].len != n_len || (n_atom >= 0 && strs[e_sid].atom >= 0 && strs[e_sid].atom != n_atom) { continue; }
                        if jit_str_eq_units(strs, units, n_sid, e_sid) {
                            return (if nid == 321 { PV_TRUE } else { binary::bits_of_f64(k as f64) }), true;
                        }
                    }
                }
                return (if nid == 321 { PV_FALSE } else { binary::bits_of_f64(-1.0) }), true;
            }
        }
        return PV_UNDEF, false;
    }
    if nid == 501 { // Number.isNaN
        let u0 = if argc >= 1 { a0_u } else { PV_UNDEF };
        let is_n = u0 < PV_TAG && binary::f64_of_bits(u0) != binary::f64_of_bits(u0);
        return (if is_n { PV_TRUE } else { PV_FALSE }), true;
    }
    if date_getter(nid) {
        if this_u < PV_TAG || ((this_u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false; }
        let date = ((this_u as! u32) as! i32) as i64;
        if objs[date].cls != OC_DATE || objs[date].pv >= PV_TAG { return PV_UNDEF, false; }
        let r = date_get(nid, binary::f64_of_bits(objs[date].pv));
        return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true;
    }
    if nid == 502 { // Number.isFinite
        let u0 = if argc >= 1 { a0_u } else { PV_UNDEF };
        var fin = false;
        if u0 < PV_TAG { let x = binary::f64_of_bits(u0); fin = (x - x) == 0.0; }
        return (if fin { PV_TRUE } else { PV_FALSE }), true;
    }
    if argc >= 1 && a0_u < PV_TAG {
        let x = binary::f64_of_bits(a0_u);
        if nid == 600 { let r = abs(x); return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 601 { let r = floor(x); return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 602 { let r = ceil(x); return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 603 { let r = js_round(x); return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 604 { let r = if x != x { x } else { trunc_f(x) }; return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 609 { let r = m_exp(x); return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 611 { let r = m_log(x); return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 606 { let r = sqrt(x); return (if r == r { binary::bits_of_f64(r) } else { PV_NAN }), true; }
        if nid == 702 { return (if x != x { PV_TRUE } else { PV_FALSE }), true; }
        if nid == 703 { return (if (x - x) == 0.0 { PV_TRUE } else { PV_FALSE }), true; }
        if argc == 2 && a1_u < PV_TAG {
            let y = binary::f64_of_bits(a1_u);
            if nid == 633 {
                let ia = to_int32(x); let ib = to_int32(y);
                return binary::bits_of_f64((((ia * ib) as! i32) as i64) as f64), true;
            }
            if nid == 628 { // Math.min
                if x != x || y != y { return PV_NAN, true; }
                if x < y { return a0_u, true; }
                if y < x { return a1_u, true; }
                if x == 0.0 { return (if a0_u == 0x8000000000000000 { a0_u } else { a1_u }), true; }
                return a0_u, true;
            }
            if nid == 629 { // Math.max
                if x != x || y != y { return PV_NAN, true; }
                if x > y { return a0_u, true; }
                if y > x { return a1_u, true; }
                if x == 0.0 { return (if a0_u == 0 { a0_u } else { a1_u }), true; }
                return a0_u, true;
            }
        }
    }
    return PV_UNDEF, false;
}

// Tier-D: Multi-function fast JS call/return + method/prototype/global/closure/native-fast-op kernel!
// Never allocates JS objects/strings/arrays, so GC cannot run inside; writes caller frames directly
// into frames_out[cfp] (zero stack memset on entry, zero flush loop on exit!).
fn jit_run_call(
    ops: const u64[:],
    f64s: const f64[:],
    consts: const u64[:],
    regs: u64[:],
    objs: Obj[:],
    props: Prop[:],
    els: u64[:],
    strs: const Str[:],
    units: const u16[:],
    nodes: const Node[:],
    bytes: u8[:],
    map_buckets: const i32[:],
    mapents: MapEnt[:],
    maptabs: const MapTab[:],
    ics: JIC[:],
    fns: const JFn[:],
    tmpl_state: const i32[:],
    tiers: const i16[:],
    envs: const Env[:],
    env_vals: u64[:],
    frames_out: JFrame[:],
    ret_stack: u64[:],
    ctx: JCallCtx&
) -> i64, i64, u64, bool {
    var fn_id = ctx.fn_id;
    var jpc = ctx.jpc;
    var rbase = ctx.rbase;
    var cur_fobj = ctx.fobj;
    var cur_outer_env = ctx.outer_env;
    var cur_this_u = ctx.this_u;
    var cur_argc = ctx.argc;
    var turns = ctx.turns;
    var cur_world = ctx.world;
    var cur_world_key = ctx.world_key;
    var cur_global_this = ctx.global_this;
    var cur_osr_env = ctx.osr_env;
    var cur_osr_base = ctx.osr_base;
    let gc_gen = ctx.gc_gen;
    let base_lver = ctx.base_lver;
    let kept_any = ctx.kept_any;
    let max_cfp = ctx.max_cfp;
    let can_fast_ret = ctx.can_fast_ret;
    let plain_arr_ok = ctx.plain_arr_ok;
    let cur_arr_proto = ctx.cur_arr_proto;
    let cur_str_proto = ctx.cur_str_proto;
    let cur_arr_plain = ctx.cur_arr_plain;
    let plain_a = if cur_arr_plain { cur_arr_proto } else { -2 as i32 };
    let plain_b = if plain_arr_ok { P_ARRAY as i32 } else { -2 as i32 };
    let str_plain = ctx.str_plain;

    var cfp: i64 = ctx.init_cfp;
    var ret_u: u64 = PV_UNDEF;
    var done_ok = false;

    var cur_jf = fns[fn_id];
    var lver: i32 = base_lver + (if kept_any && (cur_jf.flags & JF_PRELUDE) != 0 { 1 } else { 0 });
    var lver_iso: i64 = (((ctx.iso_realm as i64) << 32) | ((lver as! u32) as i64));
    var cur_nregs: i64 = cur_jf.nregs;
    var cur_ic_base: i64 = cur_jf.ic_start;
    var cur_meta = ics[cur_jf.ic_len];
    var f64_base: i64 = cur_meta.prop;
    var const_base: i64 = cur_meta.off;
    var peak_top = rbase + cur_nregs;
    var glob_first: i64 = objs[cur_world_key].first;
    var glob_last: i64 = objs[cur_world_key].last;
    let ts_len = tmpl_state.len;

    loop {
        let w = ops[jpc];
        let op = w & 255;
        let a = ((w >> 8) & 255) as! i64;
        let b = ((w >> 16) & 255) as! i64;
        let c = ((w >> 24) & 255) as! i64;
        let aux = ((w >> 32) as! i32) as i64;
        match op {
            0 => { jpc += 1; },
            1 => { regs[rbase + a] = regs[rbase + b]; jpc += 1; },
            2 => { regs[rbase + a] = consts[aux]; jpc += 1; },
            3 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else {
                    let known = jit_joined_pair(ua, ub);
                    if known < 0 { break; }
                    regs[rbase + a] = pv_tag(VK_STR, known);
                    jpc += 1;
                }
            },
            4 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) + f64s[aux];
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            5 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) - binary::f64_of_bits(ub);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            6 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) - f64s[aux];
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            7 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) * binary::f64_of_bits(ub);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            8 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) * f64s[aux];
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            9 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) / binary::f64_of_bits(ub);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            10 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) / f64s[aux];
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            11 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua); let fb = binary::f64_of_bits(ub);
                    if (ua >> 63) == 0 && fa < 4503599627370496.0 && fb > 0.0 && fb < 4503599627370496.0 {
                        let ia = fa as! i64; let ib = fb as! i64;
                        if (ia as f64) == fa && (ib as f64) == fb {
                            regs[rbase + a] = binary::bits_of_f64((ia % ib) as f64);
                            jpc += 1; continue;
                        }
                    }
                }
                break;
            },
            12 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua); let fb = f64s[aux];
                    if (ua >> 63) == 0 && fa < 4503599627370496.0 && fb > 0.0 && fb < 4503599627370496.0 {
                        let ia = fa as! i64; let ib = fb as! i64;
                        if (ia as f64) == fa && (ib as f64) == fb {
                            regs[rbase + a] = binary::bits_of_f64((ia % ib) as f64);
                            jpc += 1; continue;
                        }
                    }
                }
                break;
            },
            13, 15, 17, 19, 21, 23 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let fa = binary::f64_of_bits(ua); let fb = binary::f64_of_bits(ub);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 && fb >= -4503599627370496.0 && fb <= 4503599627370496.0 {
                        let ia = (fa as! i64) as! i32; let ib = (fb as! i64) as! i32;
                        if op == 13 { regs[rbase + a] = binary::bits_of_f64(((ia & ib) as i64) as f64); }
                        else if op == 15 { regs[rbase + a] = binary::bits_of_f64(((ia | ib) as i64) as f64); }
                        else if op == 17 { regs[rbase + a] = binary::bits_of_f64(((ia ^ ib) as i64) as f64); }
                        else if op == 19 { regs[rbase + a] = binary::bits_of_f64(((ia << (ib & 31)) as i64) as f64); }
                        else if op == 21 { regs[rbase + a] = binary::bits_of_f64(((ia >> (ib & 31)) as i64) as f64); }
                        else { regs[rbase + a] = binary::bits_of_f64((((ia as! u32) >> ((ib as! u32) & 31)) as i64) as f64); }
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, ub);
                if hit { regs[rbase + a] = r; jpc += 1; continue; }
                break;
            },
            14, 16, 18, 20, 22, 24 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        let ia = (fa as! i64) as! i32; let ib = aux as! i32;
                        if op == 14 { regs[rbase + a] = binary::bits_of_f64(((ia & ib) as i64) as f64); }
                        else if op == 16 { regs[rbase + a] = binary::bits_of_f64(((ia | ib) as i64) as f64); }
                        else if op == 18 { regs[rbase + a] = binary::bits_of_f64(((ia ^ ib) as i64) as f64); }
                        else if op == 20 { regs[rbase + a] = binary::bits_of_f64(((ia << (ib & 31)) as i64) as f64); }
                        else if op == 22 { regs[rbase + a] = binary::bits_of_f64(((ia >> (ib & 31)) as i64) as f64); }
                        else { regs[rbase + a] = binary::bits_of_f64((((ia as! u32) >> ((ib as! u32) & 31)) as i64) as f64); }
                        jpc += 1; continue;
                    }
                }
                let r, hit = jit_bits_rare(op, ua, binary::bits_of_f64(aux as f64));
                if hit { regs[rbase + a] = r; jpc += 1; continue; }
                break;
            },
            25 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = -binary::f64_of_bits(ua);
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            26 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG { regs[rbase + a] = ua; jpc += 1; } else { break; }
            },
            27 => {
                let tr = jit_truthy_fast(strs, regs[rbase + b]);
                if tr >= 0 { regs[rbase + a] = if tr != 0 { PV_FALSE } else { PV_TRUE }; jpc += 1; } else { break; }
            },
            28 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    if fa >= -4503599627370496.0 && fa <= 4503599627370496.0 {
                        regs[rbase + a] = binary::bits_of_f64(((~((fa as! i64) as! i32)) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                break;
            },
            29 => { // JOP_TYPEOF
                let u = regs[rbase + b];
                var at: i64 = A_UNDEFINED;
                if u < PV_TAG {
                    at = A_NUMBER;
                } else {
                    let k = (u >> 32) & 0xFFFF;
                    if k == VK_STR { at = A_STRING; }
                    else if k == VK_OBJ { at = if objs[((u as! u32) as! i32) as i64].callable { A_FUNCTION } else { A_OBJECT }; }
                    else if k == VK_BOOL { at = A_BOOLEAN; }
                    else if k == VK_NULL { at = A_OBJECT; }
                    else if k == VK_SYM { at = A_SYMBOL; }
                    else if k == VK_BIG { at = A_BIGINT; }
                }
                regs[rbase + a] = pv_tag(VK_STR, at as i32);
                jpc += 1;
            },
            30 => { // JOP_TO_STR
                let u = regs[rbase + b];
                if u >= PV_TAG && ((u >> 32) & 0xFFFF) == VK_STR {
                    regs[rbase + a] = u; jpc += 1;
                } else { break; }
            },
            31 => { // JOP_TO_NUM
                let u = regs[rbase + b];
                if u < PV_TAG {
                    regs[rbase + a] = u; jpc += 1;
                } else { break; }
            },
            32 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) + 1.0;
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            33 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) - 1.0;
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    jpc += 1;
                } else { break; }
            },
            34 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if aux == OP_SEQ {
                    let eq = jit_u64_seq_fast(strs, ua, ub);
                    if eq >= 0 { regs[rbase + a] = if eq != 0 { PV_TRUE } else { PV_FALSE }; jpc += 1; continue; }
                } else if aux == OP_SNE {
                    let eq = jit_u64_seq_fast(strs, ua, ub);
                    if eq >= 0 { regs[rbase + a] = if eq == 0 { PV_TRUE } else { PV_FALSE }; jpc += 1; continue; }
                } else if aux == OP_EQ || aux == OP_NE {
                    var res: i64 = -1;
                    if ua == PV_NULL || ua == PV_UNDEF {
                        res = if ub == PV_NULL || ub == PV_UNDEF { 1 } else { 0 };
                    } else if ub == PV_NULL || ub == PV_UNDEF {
                        res = 0;
                    } else if ua < PV_TAG && ub < PV_TAG {
                        res = if binary::f64_of_bits(ua) == binary::f64_of_bits(ub) { 1 } else { 0 };
                    } else if ua >= PV_TAG && ub >= PV_TAG && ((ua >> 32) & 0xFFFF) == ((ub >> 32) & 0xFFFF) {
                        res = jit_u64_seq_fast(strs, ua, ub);
                    }
                    if res >= 0 {
                        let out = if aux == OP_EQ { res != 0 } else { res == 0 };
                        regs[rbase + a] = if out { PV_TRUE } else { PV_FALSE };
                        jpc += 1; continue;
                    }
                } else if ua < PV_TAG && ub < PV_TAG && aux >= OP_LT && aux <= OP_GE {
                    let x = binary::f64_of_bits(ua); let y = binary::f64_of_bits(ub);
                    let res = if aux == OP_LT { x < y } else if aux == OP_LE { x <= y } else if aux == OP_GT { x > y } else { x >= y };
                    regs[rbase + a] = if res { PV_TRUE } else { PV_FALSE };
                    jpc += 1; continue;
                }
                break;
            },
            35 => {
                let ua = regs[rbase + a]; let ub = regs[rbase + b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) < binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { break; }
            },
            36 => {
                let ua = regs[rbase + a]; let ub = regs[rbase + b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) <= binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { break; }
            },
            37 => {
                let ua = regs[rbase + a]; let ub = regs[rbase + b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) > binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { break; }
            },
            38 => {
                let ua = regs[rbase + a]; let ub = regs[rbase + b];
                if ua < PV_TAG && ub < PV_TAG { jpc = if binary::f64_of_bits(ua) >= binary::f64_of_bits(ub) { jpc + 1 } else { aux }; }
                else { break; }
            },
            39 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) < f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { break; }
            },
            40 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) <= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { break; }
            },
            41 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) > f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { break; }
            },
            42 => {
                let ua = regs[rbase + a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) >= f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { break; }
            },
            154 => {
                let ua = regs[rbase + a];
                if ua >= PV_TAG { break; }
                let x = binary::f64_of_bits(ua);
                jpc = if x >= f64s[f64_base + b] && x <= f64s[f64_base + c] { jpc + 2 } else { aux };
            },
            43 => {
                let eq = jit_u64_seq_fast(strs, regs[rbase + a], regs[rbase + b]);
                if eq >= 0 { jpc = if eq != 0 { jpc + 1 } else { aux }; } else { break; }
            },
            44 => {
                let eq = jit_u64_seq_fast(strs, regs[rbase + a], regs[rbase + b]);
                if eq >= 0 { jpc = if eq == 0 { jpc + 1 } else { aux }; } else { break; }
            },
            45 => {
                let ua = regs[rbase + a]; let uk = consts[const_base + b];
                // Read as a number, any other constant is NaN.
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) == binary::f64_of_bits(uk) { jpc + 1 } else { aux }; continue; }
                if c != 0 { break; }
                let eq = jit_u64_seq_fast(strs, ua, uk);
                if eq >= 0 { jpc = if eq != 0 { jpc + 1 } else { aux }; } else { break; }
            },
            46 => {
                let ua = regs[rbase + a]; let uk = consts[const_base + b];
                // Read as a number, any other constant is NaN.
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) != binary::f64_of_bits(uk) { jpc + 1 } else { aux }; continue; }
                if c != 0 { break; }
                let eq = jit_u64_seq_fast(strs, ua, uk);
                if eq >= 0 { jpc = if eq == 0 { jpc + 1 } else { aux }; } else { break; }
            },
            47 => {
                let u1 = regs[rbase + a]; let u2 = regs[rbase + b];
                if u1 < PV_TAG && u2 >= PV_TAG {
                    let k2 = (u2 >> 32) & 0xFFFF;
                    if k2 == VK_OBJ {
                        let o = ((u2 as! u32) as! i32) as i64;
                        if objs[o].cls == OC_ARRAY && ((lver & 1) == 0 || objs[o].seed_idx != (SEED_KEPT as i32)) {
                            jpc = if binary::f64_of_bits(u1) < ((objs[o].el_len as i64) as f64) { jpc + 1 } else { aux };
                            continue;
                        }
                        let n = jit_typed_length(objs, ics, o, lver);
                        if n >= 0 { jpc = if binary::f64_of_bits(u1) < (n as f64) { jpc + 1 } else { aux }; continue; }
                    } else if k2 == VK_STR {
                        let sid = ((u2 as! u32) as! i32) as i64;
                        jpc = if binary::f64_of_bits(u1) < ((strs[sid].len as i64) as f64) { jpc + 1 } else { aux };
                        continue;
                    }
                }
                break;
            },
            48 => {
                if a == 0 && aux < jpc { turns -= 1; if turns <= 0 { jpc = aux; break; } }
                jpc = aux;
            },
            49 => {
                let tr = jit_truthy_fast(strs, regs[rbase + a]);
                if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; } else { break; }
            },
            50 => {
                let tr = jit_truthy_fast(strs, regs[rbase + a]);
                if tr >= 0 {
                    if tr != 0 {
                        if aux < jpc { turns -= 1; if turns <= 0 { jpc = aux; break; } }
                        jpc = aux;
                    } else { jpc += 1; }
                } else { break; }
            },
            51 => {
                let u = regs[rbase + a];
                jpc = if u != PV_UNDEF && u != PV_NULL { aux } else { jpc + 1 };
            },
            52 => {
                let u = regs[rbase + a];
                if u < PV_TAG {
                    let r = binary::f64_of_bits(u) + 1.0;
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    if aux < jpc { turns -= 1; if turns <= 0 { jpc = aux; break; } }
                    jpc = aux;
                } else { jpc += 1; }
            },
            53 => {
                let u = regs[rbase + a];
                if u < PV_TAG {
                    let r = binary::f64_of_bits(u) - 1.0;
                    regs[rbase + a] = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    if aux < jpc { turns -= 1; if turns <= 0 { jpc = aux; break; } }
                    jpc = aux;
                } else { jpc += 1; }
            },
            54 => {
                let ui = regs[rbase + a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[rbase + a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let un = regs[rbase + b];
                    if un < PV_TAG && ni < binary::f64_of_bits(un) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        jpc = aux; break;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            55 => {
                let ui = regs[rbase + a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[rbase + a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let un = regs[rbase + b];
                    if un < PV_TAG && ni <= binary::f64_of_bits(un) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        jpc = aux; break;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            56 => {
                let ui = regs[rbase + a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[rbase + a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    let ua = regs[rbase + b];
                    if ua >= PV_TAG {
                        let ka = (ua >> 32) & 0xFFFF;
                        if ka == VK_OBJ {
                            let o = ((ua as! u32) as! i32) as i64;
                            if objs[o].cls == OC_ARRAY && ((lver & 1) == 0 || objs[o].seed_idx != (SEED_KEPT as i32)) && ni < ((objs[o].el_len as i64) as f64) {
                                turns -= 1;
                                if turns > 0 { jpc = aux + 1; continue; }
                                jpc = aux; break;
                            }
                            if ni < (jit_typed_length(objs, ics, o, lver) as f64) {
                                turns -= 1;
                                if turns > 0 { jpc = aux + 1; continue; }
                                jpc = aux; break;
                            }
                        } else if ka == VK_STR {
                            let sid = ((ua as! u32) as! i32) as i64;
                            if ni < ((strs[sid].len as i64) as f64) {
                                turns -= 1;
                                if turns > 0 { jpc = aux + 1; continue; }
                                jpc = aux; break;
                            }
                        }
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            57 => {
                let ui = regs[rbase + a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    regs[rbase + a] = if ni == ni { binary::bits_of_f64(ni) } else { PV_NAN };
                    if ni < f64s[f64_base + b] {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        jpc = aux; break;
                    }
                    jpc = aux;
                } else { jpc += 1; }
            },
            58 => {
                let ua = regs[rbase + a]; let ub = regs[rbase + b];
                if ua < PV_TAG && ub < PV_TAG {
                    let na = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    regs[rbase + a] = if na == na { binary::bits_of_f64(na) } else { PV_NAN };
                    let uc = regs[rbase + c];
                    if uc < PV_TAG && na <= binary::f64_of_bits(uc) {
                        turns -= 1;
                        if turns > 0 { jpc = aux + 1; continue; }
                        jpc = aux; break;
                    }
                    jpc = aux;
                } else { break; }
            },
            59 => { // JOP_GET_PROP_IC (fast IC + module namespace IC + in-kernel prototype getter)
                let ou = regs[rbase + b];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ && ctx.iso_realm == -2 && objs[((ou as! u32) as! i32) as i64].cls == OC_NODE {
                    let nv, nhit = jit_node_member(objs, props, els, nodes, ics, ctx, ou, aux, lver);
                    if nhit { regs[rbase + a] = nv; jpc += 1; continue; }
                }
                var v, hit = jit_get_prop_fast(objs, props, strs, ics, ou, aux, gc_gen, lver_iso, cur_str_proto);
                if !hit && ics[aux].kind == 16 {
                    v, hit = jit_get_prop_ns(ics, env_vals, ou, aux, gc_gen, lver);
                }
                if hit { regs[rbase + a] = v; jpc += 1; continue; }
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    let cls = objs[o].cls;
                    var ic = ics[aux];
                    if cls == OC_HOST && ic.key == A_LENGTH as i32 {
                        let n = jit_typed_length(objs, ics, o, lver);
                        if n < 0 { break; }
                        regs[rbase + a] = binary::bits_of_f64(n as f64);
                        jpc += 1; continue;
                    }
                    if cls == OC_NODE && (ic.obj != objs[o].proto || ic.ver != lver) {
                        let at = jit_find_node_ic(objs, props, ics, ou, ic.key, ctx.iso_realm, lver);
                        if at >= 0 {
                            ic = ics[at];
                            if ic.kind != 11 { regs[rbase + a] = if ic.kind == 9 { props[ic.prop].v } else { PV_UNDEF }; jpc += 1; continue; }
                        }
                    }
                    if ic.kind == 11 && ic.ver == lver && ic.obj >= 0 && ic.obj == objs[o].proto &&
                       jit_getter_cls_ok(objs, props, o, ic, ctx.iso_realm, lver) {
                        let gf: i64 = ic.prop;
                        if objs[gf].cls == OC_NATIVE &&
                           ((cls == OC_MAP && objs[gf].a == 806) || (cls == OC_SET && objs[gf].a == 825)) {
                            regs[rbase + a] = binary::bits_of_f64((maptabs[objs[o].a].size as i64) as f64);
                            jpc += 1; continue;
                        }
                        if objs[gf].cls == OC_FUNC {
                            let gfw = fn_world(objs[gf].pv);
                            var gw_ok = gfw == cur_world;
                            var gw_key = cur_world_key;
                            var gw_iso = ctx.iso_realm;
                            var gw_this = cur_global_this;
                            if !gw_ok { gw_key, gw_iso, gw_this, gw_ok = jit_switch_world(ctx, gfw); }
                            if gw_ok {
                                let gt = objs[gf].a;
                                if gt >= 0 && gt < ts_len {
                                    let gst = tmpl_state[gt] as i64;
                                    if gst >= JIT_FN_BASE {
                                        let gfn_id = gst - JIT_FN_BASE;
                                        let gfn = fns[gfn_id];
                                        let gflags = gfn.flags;
                                        let g_outer = objs[gf].b;
                                        let child_rbase = rbase + cur_nregs;
                                        let gnregs: i64 = gfn.nregs;
                                        if ((gflags & (JF_FAST_CALL | (TF_CTOR as u16))) == JF_FAST_CALL || gfn.leaf && ctx.iso_realm != -2) &&
                                           g_outer >= -1 && cfp < max_cfp && child_rbase + gnregs <= regs.len {
                                            frames_out[cfp] = JFrame {
                                                fn_id: fn_id as i32, jpc: (jpc + 1) as i32, rbase: rbase as i32,
                                                dst_reg: a as i16, argc: cur_argc as i16,
                                                fobj: cur_fobj as i32, world: cur_world as i32,
                                                outer_env: cur_outer_env as i32,
                                                osr_env: cur_osr_env as i32, osr_base: cur_osr_base as i32,
                                                this_u: cur_this_u,
                                            };
                                            cfp += 1;
                                            let gnslots: i64 = gfn.nslots;
                                            for k in gnslots { regs[child_rbase + k] = PV_UNDEF; }
                                            if (gflags & JF_FAST_SELF) == 0 && gfn.this_slot >= 0 {
                                                regs[child_rbase + (gfn.this_slot as i64)] = ou;
                                            }
                                            if gfn.self_slot >= 0 {
                                                regs[child_rbase + (gfn.self_slot as i64)] = pv_tag(VK_OBJ, gf as i32);
                                            }
                                            fn_id = gfn_id; jpc = gfn.code_start as i64; rbase = child_rbase;
                                            cur_fobj = gf; cur_outer_env = g_outer; cur_this_u = ou; cur_argc = 0;
                                            cur_osr_env = -1; cur_osr_base = 0;
                                            if gfw != cur_world {
                                                cur_world = gfw; cur_world_key = gw_key; ctx.iso_realm = gw_iso; cur_global_this = gw_this;
                                                glob_first = objs[cur_world_key].first as i64; glob_last = objs[cur_world_key].last as i64;
                                            }
                                            lver = base_lver + (if kept_any && (gflags & JF_PRELUDE) != 0 { 1 } else { 0 });
                                            lver_iso = (((ctx.iso_realm as i64) << 32) | ((lver as! u32) as i64));
                                            cur_nregs = gnregs; cur_ic_base = gfn.ic_start as i64;
                                            let gmeta = ics[gfn.ic_len];
                                            f64_base = gmeta.prop as i64; const_base = gmeta.off as i64;
                                            if rbase + cur_nregs > peak_top { peak_top = rbase + cur_nregs; }
                                            continue;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                break;
            },
            60 => { // JOP_GET_PROP_IC_JF
                let ou = regs[rbase + a];
                let ic_idx = cur_ic_base + b;
                var v: u64 = PV_UNDEF;
                var hit = false;
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ && ctx.iso_realm == -2 && objs[((ou as! u32) as! i32) as i64].cls == OC_NODE { v, hit = jit_node_member(objs, props, els, nodes, ics, ctx, ou, ic_idx, lver); }
                if !hit { v, hit = jit_get_prop_fast(objs, props, strs, ics, ou, ic_idx, gc_gen, lver_iso, cur_str_proto); }
                if !hit && ics[ic_idx].kind == 16 {
                    v, hit = jit_get_prop_ns(ics, env_vals, ou, ic_idx, gc_gen, lver);
                }
                if !hit { v, hit = jit_get_node_prop(objs, props, ics, ou, ic_idx, ctx.iso_realm, lver); }
                if hit {
                    let tr = jit_truthy_fast(strs, v);
                    if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; continue; }
                }
                let ic60 = ics[ic_idx];
                if ic60.kind == 11 && ic60.ver == lver && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    let cls = objs[o].cls;
                    if (cls == OC_MAP || cls == OC_SET) && ic60.obj == objs[o].proto &&
                       jit_getter_cls_ok(objs, props, o, ic60, ctx.iso_realm, lver) {
                        let gf: i64 = ic60.prop;
                        if objs[gf].cls == OC_NATIVE &&
                           ((cls == OC_MAP && objs[gf].a == 806) || (cls == OC_SET && objs[gf].a == 825)) {
                            jpc = if maptabs[objs[o].a].size != 0 { jpc + 1 } else { aux };
                            continue;
                        }
                    }
                }
                break;
            },
            61 => { // JOP_PROP_SEQ_JF
                let ou = regs[rbase + a];
                let ic_idx = cur_ic_base + b;
                var v: u64 = PV_UNDEF;
                var hit = false;
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ && ctx.iso_realm == -2 && objs[((ou as! u32) as! i32) as i64].cls == OC_NODE { v, hit = jit_node_member(objs, props, els, nodes, ics, ctx, ou, ic_idx, lver); }
                if !hit { v, hit = jit_get_prop_fast(objs, props, strs, ics, ou, ic_idx, gc_gen, lver_iso, cur_str_proto); }
                if !hit && ics[ic_idx].kind == 16 {
                    v, hit = jit_get_prop_ns(ics, env_vals, ou, ic_idx, gc_gen, lver);
                }
                if !hit { v, hit = jit_get_node_prop(objs, props, ics, ou, ic_idx, ctx.iso_realm, lver); }
                if hit {
                    let eq = jit_u64_seq_fast(strs, v, consts[const_base + c]);
                    if eq >= 0 { jpc = if eq != 0 { jpc + 1 } else { aux }; continue; }
                }
                break;
            },
            62 => { // JOP_SET_PROP_IC
                let ou = regs[rbase + a];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN && objs[o].seed_idx == -1 {
                        let ic = ics[aux];
                        if ic.gc_gen == gc_gen {
                            if ic.off >= 0 {
                                let first: i64 = objs[o].first;
                                let last: i64 = objs[o].last;
                                if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                    let p = first + (ic.off as i64);
                                    if p <= last && props[p].key == ic.key && (props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                        props[p].v = regs[rbase + b]; jpc += 1; continue;
                                    }
                                }
                            }
                            if ic.obj == (o as i32) && ic.prop >= 0 {
                                let p: i64 = ic.prop;
                                if p >= (objs[o].first as i64) && p <= (objs[o].last as i64) &&
                                   props[p].key == ic.key && (props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                    props[p].v = regs[rbase + b]; jpc += 1; continue;
                                }
                            }
                        }
                        let sp_at = jit_set_prop_poly(objs, props, o, ic.key, regs[rbase + b]);
                        if sp_at >= 0 {
                            if ic.kind == 0 || ic.kind == 8 { jit_note_prop(objs, ics, aux, o, sp_at, gc_gen); }
                            jpc += 1; continue;
                        }
                    }
                }
                break;
            },
            63 => { // JOP_ADD_PROP_IC
                let ou = regs[rbase + a]; let rhs_u = regs[rbase + b];
                if rhs_u < PV_TAG && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN && objs[o].seed_idx == -1 {
                        let ic = ics[aux];
                        if ic.gc_gen == gc_gen {
                            var p: i64 = -1;
                            if ic.off >= 0 {
                                let first: i64 = objs[o].first;
                                let last: i64 = objs[o].last;
                                if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                    let cand = first + (ic.off as i64);
                                    if cand <= last && props[cand].key == ic.key { p = cand; }
                                }
                            }
                            if p < 0 && ic.obj == (o as i32) && ic.prop >= 0 {
                                let cand: i64 = ic.prop;
                                if cand >= (objs[o].first as i64) && cand <= (objs[o].last as i64) && props[cand].key == ic.key { p = cand; }
                            }
                            if p >= 0 && (props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                let cur = props[p].v;
                                if cur < PV_TAG {
                                    let r = binary::f64_of_bits(cur) + binary::f64_of_bits(rhs_u);
                                    props[p].v = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                                    jpc += 1; continue;
                                }
                            }
                        }
                    }
                }
                break;
            },
            64 => { // JOP_GET_METHOD_IC
                let ou = regs[rbase + c];
                var v, hit = jit_get_prop_fast(objs, props, strs, ics, ou, aux, gc_gen, lver_iso, cur_str_proto);
                if !hit && ics[aux].kind == 16 {
                    v, hit = jit_get_prop_ns(ics, env_vals, ou, aux, gc_gen, lver);
                }
                if !hit { v, hit = jit_get_node_prop(objs, props, ics, ou, aux, ctx.iso_realm, lver); }
                if hit {
                    regs[rbase + a] = v;
                    regs[rbase + b] = ou;
                    jpc += 1; continue;
                }
                break;
            },
            65 => { // JOP_GET_ELEM_RR (OC_ARRAY[int] + VK_STR[int] + OC_PLAIN[atom_str] fast paths!)
                let au = regs[rbase + b]; let ku = regs[rbase + c];
                if au >= PV_TAG {
                    let ak = (au >> 32) & 0xFFFF;
                    if ak == VK_OBJ {
                        let o = ((au as! u32) as! i32) as i64;
                        let cls = objs[o].cls;
                        if (cls == OC_ARRAY || cls == OC_ARGUMENTS) && ku < PV_TAG && ((lver & 1) == 0 || objs[o].seed_idx != (SEED_KEPT as i32)) {
                            let fn_idx = binary::f64_of_bits(ku);
                            let idx = fn_idx as! i64;
                            if idx >= 0 && (idx as f64) == fn_idx {
                                let el_len: i64 = objs[o].el_len;
                                if idx < el_len && el_len <= (objs[o].el_cap as i64) {
                                    let eu = els[(objs[o].el_start as i64) + idx];
                                    if eu != PV_HOLE { regs[rbase + a] = eu; jpc += 1; continue; }
                                }
                            }
                            if jit_elem_none(objs, els, o, ku, plain_a, plain_b) { regs[rbase + a] = PV_UNDEF; jpc += 1; continue; }
                        } else if cls == OC_PLAIN || (cls == OC_NODE && (objs[o].b <= 0 || ku >= PV_TAG)) || (cls == OC_ARRAY && ku >= PV_TAG) {
                            var pv, phit = jit_get_elem_plain_str(objs, props, strs, units, o, ku, (lver & 1) != 0, ctx.iso_realm);
                            if !phit && cls == OC_NODE && ctx.iso_realm == -2 { pv, phit = jit_get_node_symbol(objs, props, ics, o, ku, lver); }
                            if phit { regs[rbase + a] = pv; jpc += 1; continue; }
                        } else if cls == OC_HOST {
                            let nu, hit = jit_get_elem_typed(objs, bytes, o, ku);
                            if hit { regs[rbase + a] = nu; jpc += 1; continue; }
                        }
                    } else if ak == VK_STR && ku < PV_TAG {
                        let cu, hit = jit_get_char(strs, units, ((au as! u32) as! i32) as i64, ku, str_plain);
                        if hit { regs[rbase + a] = cu; jpc += 1; continue; }
                    }
                }
                break;
            },
            66 => { // JOP_GET_ELEM_JF
                let au = regs[rbase + a]; let ku = regs[rbase + b];
                if au >= PV_TAG {
                    let ak = (au >> 32) & 0xFFFF;
                    if ak == VK_OBJ {
                        let o = ((au as! u32) as! i32) as i64;
                        let cls = objs[o].cls;
                        if cls == OC_ARRAY && ku < PV_TAG && ((lver & 1) == 0 || objs[o].seed_idx != (SEED_KEPT as i32)) {
                            let fn_idx = binary::f64_of_bits(ku);
                            let idx = fn_idx as! i64;
                            if idx >= 0 && (idx as f64) == fn_idx {
                                let el_len: i64 = objs[o].el_len;
                                if idx < el_len && el_len <= (objs[o].el_cap as i64) {
                                    let eu = els[(objs[o].el_start as i64) + idx];
                                    if eu != PV_HOLE {
                                        let tr = jit_truthy_fast(strs, eu);
                                        if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; continue; }
                                    }
                                }
                            }
                            if jit_elem_none(objs, els, o, ku, plain_a, plain_b) { jpc = aux; continue; }
                        } else if cls == OC_PLAIN || (cls == OC_NODE && (objs[o].b <= 0 || ku >= PV_TAG)) || (cls == OC_ARRAY && ku >= PV_TAG) {
                            let pv, phit = jit_get_elem_plain_str(objs, props, strs, units, o, ku, (lver & 1) != 0, ctx.iso_realm);
                            if phit {
                                let tr = jit_truthy_fast(strs, pv);
                                if tr >= 0 { jpc = if tr != 0 { jpc + 1 } else { aux }; continue; }
                            }
                        }
                    } else if ak == VK_STR && ku < PV_TAG {
                        let sid = ((au as! u32) as! i32) as i64;
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        if idx >= 0 && (idx as f64) == fn_idx && idx < (strs[sid].len as i64) {
                            jpc += 1; continue;
                        }
                    }
                }
                break;
            },
            67 => { // JOP_SET_ELEM_RR
                let au = regs[rbase + a]; let ku = regs[rbase + b];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((au as! u32) as! i32) as i64;
                    let cls = objs[o].cls;
                    if cls == OC_ARRAY && ku < PV_TAG && objs[o].count == 0 && objs[o].seed_idx == -1 &&
                       (objs[o].pv < PV_TAG || ((objs[o].pv >> 32) & 0xFFFF) != VK_BOOL) {
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        let el_len: i64 = objs[o].el_len;
                        if idx >= 0 && idx < el_len && (idx as f64) == fn_idx && el_len <= (objs[o].el_cap as i64) {
                            let eslot = (objs[o].el_start as i64) + idx;
                            if els[eslot] != PV_HOLE { els[eslot] = regs[rbase + c]; jpc += 1; continue; }
                        }
                        if idx >= 0 && (idx as f64) == fn_idx && jit_set_elem_new(objs, els, o, idx, regs[rbase + c], plain_a, plain_b) { jpc += 1; continue; }
                    } else if cls == OC_PLAIN {
                        if jit_set_elem_plain(objs, props, strs, o, ku, regs[rbase + c]) { jpc += 1; continue; }
                    } else if cls == OC_HOST {
                        if jit_set_elem_typed(objs, bytes, o, ku, regs[rbase + c]) { jpc += 1; continue; }
                    }
                }
                break;
            },
            68 => { // JOP_GET_GLOBAL_IC
                let ic = ics[aux];
                if ic.ver == lver && ic.obj == cur_world_key {
                    let idx: i64 = ic.prop;
                    if ic.kind == 2 {
                        if idx >= glob_first && idx <= glob_last &&
                           props[idx].key == ic.key && (props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                            regs[rbase + a] = props[idx].v; jpc += 1; continue;
                        }
                    } else if ic.kind == 1 {
                        let u = env_vals[idx];
                        if u != PV_TDZ { regs[rbase + a] = u; jpc += 1; continue; }
                    } else if ic.kind == 4 {
                        let cg = ctx.global;
                        if idx >= (objs[cg].first as i64) && idx <= (objs[cg].last as i64) &&
                           props[idx].key == ic.key && (props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                            regs[rbase + a] = props[idx].v; jpc += 1; continue;
                        }
                    } else if ic.kind == 3 && ctx.doc_u != PV_UNDEF {
                        regs[rbase + a] = ctx.doc_u; jpc += 1; continue;
                    }
                }
                break;
            },
            70 => { // JOP_GET_VAR (c==0: slot=aux; c==1: consts[aux]=(slot<<32)|chk_atom)
                let slot = if c == 0 { aux } else { (consts[aux] >> 32) as! i64 };
                var u: u64 = PV_UNDEF;
                if b == 0 {
                    u = regs[rbase + slot];
                } else {
                    let e = if b == 1 { cur_outer_env } else { jit_env_hop(envs, cur_outer_env, b - 1) };
                    if e < 0 { break; }
                    u = env_vals[(envs[e].start as i64) + slot];
                    if u >= PV_TAG && ((u >> 32) & 0xFFFF) == VK_SEED { break; }
                }
                if c != 0 && u == PV_TDZ { break; }
                regs[rbase + a] = u;
                jpc += 1;
            },
            71 => { // JOP_SET_VAR (slot=aux)
                let u = regs[rbase + a];
                if b == 0 {
                    regs[rbase + aux] = u;
                } else {
                    let e = if b == 1 { cur_outer_env } else { jit_env_hop(envs, cur_outer_env, b - 1) };
                    if e < 0 { break; }
                    env_vals[(envs[e].start as i64) + aux] = u;
                }
                jpc += 1;
            },
            72, 73 => { // JOP_NEW_OBJ, JOP_NEW_ARR
                if ctx.free < 0 { break; }
                let o = if op == 72 { jit_make(objs, ctx, ctx.cur_obj_proto, OC_PLAIN, ctx.owner) } else { jit_make(objs, ctx, cur_arr_proto, OC_ARRAY, ctx.owner) };
                regs[rbase + a] = pv_tag(VK_OBJ, o as i32);
                jpc += 1;
            },
            75 => { // JOP_ARR_PUSH
                let o = ((regs[rbase + a] as! u32) as! i32) as i64;
                if !jit_grow(objs, els, ctx, o, 1) { break; }
                let len: i64 = objs[o].el_len;
                els[(objs[o].el_start as i64) + len] = regs[rbase + b];
                objs[o].el_len = (len + 1) as u32;
                jpc += 1;
            },
            126 => { // JOP_CLOSURE of an ordinary function. c: 1, or 2 when it can't be constructed.
                if ctx.free < 0 || c == 0 || b > 1 { break; }
                let o = jit_make(objs, ctx, ctx.fn_proto, OC_FUNC, -1);
                objs[o].a = aux;
                objs[o].b = if b == 0 { -1 } else { cur_outer_env };
                objs[o].pv = fn_pv(cur_world, false, 0);
                objs[o].callable = true;
                objs[o].ctor = c == 1;
                regs[rbase + a] = pv_tag(VK_OBJ, o as i32);
                jpc += 1;
            },
            76, 77, 78, 93, 111, 112, 113, 114 => { // Unified fast JS & native call handler!
                var fn_u: u64 = PV_UNDEF;
                var this_u: u64 = PV_UNDEF;
                var argc: i64 = 1;
                var a0_u: u64 = PV_UNDEF;
                var a1_u: u64 = PV_UNDEF;
                var arg_ptr: i64 = -1;
                var ret_jpc = jpc + 1;
                if op == 112 || op == 114 { // JOP_CALL_METHOD1 / JOP_CALL_METHOD2
                    this_u = regs[rbase + b];
                    var mv, hit = jit_get_prop_fast(objs, props, strs, ics, this_u, aux, gc_gen, lver_iso, cur_str_proto);
                    if !hit && ics[aux].kind == 16 {
                        mv, hit = jit_get_prop_ns(ics, env_vals, this_u, aux, gc_gen, lver);
                    }
                    if !hit { mv, hit = jit_get_node_prop(objs, props, ics, this_u, aux, ctx.iso_realm, lver); }
                    if !hit { break; }
                    fn_u = mv;
                    if op == 112 {
                        argc = 1; a0_u = regs[rbase + c];
                        if a0_u < PV_TAG && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_STR && mv >= PV_TAG && ((mv >> 32) & 0xFFFF) == VK_OBJ {
                            let m = ((mv as! u32) as! i32) as i64;
                            if objs[m].cls == OC_NATIVE && (objs[m].a == 410 || objs[m].a == 411) {
                                let ch, known = jit_char_method(strs, units, this_u, a0_u, objs[m].a == 410);
                                if known { regs[rbase + a] = ch; jpc += 1; continue; }
                            }
                        }
                    } else {
                        argc = 2; arg_ptr = rbase + c; a0_u = regs[arg_ptr]; a1_u = regs[arg_ptr + 1];
                    }
                } else if op == 78 { // JOP_CALL
                    let cb = rbase + b;
                    fn_u = regs[cb];
                    this_u = regs[cb + 1];
                    argc = c;
                    arg_ptr = cb + 2;
                    if argc >= 1 { a0_u = regs[arg_ptr]; }
                    if argc >= 2 { a1_u = regs[arg_ptr + 1]; }
                } else if op == 76 { // JOP_CALL1_UNDEF
                    fn_u = regs[rbase + b];
                    a0_u = regs[rbase + c];
                } else { // 77, 93, 111, 113: Global IC calls
                    let ic = ics[aux];
                    if ic.ver != lver || ic.obj != cur_world_key { break; }
                    let idx: i64 = ic.prop;
                    if ic.kind == 2 {
                        if idx >= glob_first && idx <= glob_last &&
                           props[idx].key == ic.key && (props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                            fn_u = props[idx].v;
                        } else { break; }
                    } else if ic.kind == 1 {
                        let u = env_vals[idx];
                        if u == PV_TDZ { break; }
                        fn_u = u;
                    } else if ic.kind == 4 {
                        let cg = ctx.global;
                        if idx >= (objs[cg].first as i64) && idx <= (objs[cg].last as i64) &&
                           props[idx].key == ic.key && (props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                            fn_u = props[idx].v;
                        } else { break; }
                    } else { break; }
                    if op == 111 {
                        argc = 2; a0_u = regs[rbase + b]; a1_u = regs[rbase + c];
                    } else if op == 113 {
                        argc = c; arg_ptr = rbase + b;
                        if argc >= 1 { a0_u = regs[arg_ptr]; }
                        if argc >= 2 { a1_u = regs[arg_ptr + 1]; }
                    } else if op == 77 {
                        a0_u = regs[rbase + b];
                    } else {
                        let ub = regs[rbase + b];
                        if ub >= PV_TAG { break; }
                        let dv = binary::f64_of_bits(ub) - f64s[f64_base + c];
                        a0_u = if dv == dv { binary::bits_of_f64(dv) } else { PV_NAN };
                        ret_jpc = jpc + 2;
                    }
                }
                if fn_u < PV_TAG || ((fn_u >> 32) & 0xFFFF) != VK_OBJ { break; }
                var f = ((fn_u as! u32) as! i32) as i64;
                var cls = objs[f].cls;
                // Unwrap up to 4 layers of OC_BOUND, Function.prototype.call (201), and Function.prototype.apply (202) in-kernel!
                if op != 93 {
                    var unwrap_i: i64 = 0;
                    while unwrap_i < 4 {
                        if cls == OC_BOUND {
                            let bn: i64 = objs[f].el_len;
                            let bs: i64 = objs[f].el_start;
                            if bn == 1 {
                                f = objs[f].a;
                                cls = objs[f].cls;
                                this_u = els[bs];
                                unwrap_i += 1;
                                continue;
                            }
                            if bn == 2 && argc <= 1 {
                                let ba0 = els[bs + 1];
                                f = objs[f].a;
                                cls = objs[f].cls;
                                this_u = els[bs];
                                if argc == 0 {
                                    a0_u = ba0; argc = 1; arg_ptr = -1;
                                } else {
                                    a1_u = a0_u; a0_u = ba0; argc = 2; arg_ptr = -1;
                                }
                                unwrap_i += 1;
                                continue;
                            }
                            break;
                        }
                        if cls == OC_NATIVE && objs[f].a == 201 {
                            if this_u < PV_TAG || ((this_u >> 32) & 0xFFFF) != VK_OBJ { break; }
                            let f2 = ((this_u as! u32) as! i32) as i64;
                            let cls2 = objs[f2].cls;
                            if cls2 != OC_FUNC && cls2 != OC_NATIVE && cls2 != OC_BOUND { break; }
                            if argc == 0 {
                                f = f2; cls = cls2; this_u = PV_UNDEF; a0_u = PV_UNDEF; a1_u = PV_UNDEF; arg_ptr = -1;
                            } else if argc == 1 {
                                f = f2; cls = cls2; this_u = a0_u; argc = 0; a0_u = PV_UNDEF; a1_u = PV_UNDEF; arg_ptr = -1;
                            } else if argc == 2 {
                                f = f2; cls = cls2; this_u = a0_u; a0_u = a1_u; a1_u = PV_UNDEF; argc = 1;
                                arg_ptr = if arg_ptr >= 0 { arg_ptr + 1 } else { -1 };
                            } else if arg_ptr >= 0 {
                                f = f2; cls = cls2;
                                this_u = regs[arg_ptr];
                                argc -= 1; arg_ptr += 1;
                                a0_u = regs[arg_ptr];
                                a1_u = regs[arg_ptr + 1];
                            } else {
                                break;
                            }
                            unwrap_i += 1;
                            continue;
                        }
                        if cls == OC_NATIVE && objs[f].a == 202 && argc <= 2 {
                            if this_u < PV_TAG || ((this_u >> 32) & 0xFFFF) != VK_OBJ { break; }
                            let f2 = ((this_u as! u32) as! i32) as i64;
                            let cls2 = objs[f2].cls;
                            if cls2 != OC_FUNC && cls2 != OC_NATIVE && cls2 != OC_BOUND { break; }
                            if argc < 2 || a1_u == PV_UNDEF || a1_u == PV_NULL {
                                f = f2; cls = cls2;
                                this_u = if argc >= 1 { a0_u } else { PV_UNDEF };
                                argc = 0; a0_u = PV_UNDEF; a1_u = PV_UNDEF; arg_ptr = -1;
                                unwrap_i += 1;
                                continue;
                            }
                            if cur_world == ctx.init_world && ctx.cur_arr_plain &&
                               a1_u >= PV_TAG && ((a1_u >> 32) & 0xFFFF) == VK_OBJ {
                                let ao = ((a1_u as! u32) as! i32) as i64;
                                if objs[ao].cls == OC_ARRAY && objs[ao].count == 0 && objs[ao].seed_idx < 0 &&
                                   objs[ao].el_len <= objs[ao].el_cap && (objs[ao].el_len as i64) <= 2 &&
                                   objs[ao].proto == ctx.cur_arr_proto {
                                    let alen: i64 = objs[ao].el_len;
                                    let as_: i64 = objs[ao].el_start;
                                    f = f2; cls = cls2;
                                    this_u = a0_u;
                                    argc = alen;
                                    arg_ptr = -1;
                                    if alen == 0 {
                                        a0_u = PV_UNDEF; a1_u = PV_UNDEF;
                                    } else if alen == 1 {
                                        let u0 = els[as_];
                                        a0_u = if u0 == PV_HOLE { PV_UNDEF } else { u0 };
                                        a1_u = PV_UNDEF;
                                    } else {
                                        let u0 = els[as_];
                                        let u1 = els[as_ + 1];
                                        a0_u = if u0 == PV_HOLE { PV_UNDEF } else { u0 };
                                        a1_u = if u1 == PV_HOLE { PV_UNDEF } else { u1 };
                                    }
                                    unwrap_i += 1;
                                    continue;
                                }
                            }
                            break;
                        }
                        break;
                    }
                }
                if cls == OC_FUNC {
                    let t = objs[f].a;
                    if t < 0 || t >= ts_len { break; }
                    let st = tmpl_state[t] as i64;
                    if argc == 0 && op != 93 && t < tiers.len && tiers[t] < -1 && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
                        let no = ((this_u as! u32) as! i32) as i64;
                        if objs[no].cls == OC_NODE {
                            let nv, nhit = jit_leaf_value(objs, els, nodes, ctx, (-tiers[t] as i64) - 2, no);
                            if nhit { regs[rbase + a] = nv; jpc += 1; continue; }
                        }
                        break;
                    }
                    if st < JIT_FN_BASE { break; }
                    let cfn_id = st - JIT_FN_BASE;
                    let cfn = fns[cfn_id];
                    let cflags = cfn.flags;
                    if (cflags & (JF_FAST_CALL | (TF_CTOR as u16))) != JF_FAST_CALL { break; }
                    let fw = fn_world(objs[f].pv);
                    var next_world_key = cur_world_key;
                    var next_iso_realm = ctx.iso_realm;
                    var next_global_this = cur_global_this;
                    if fw != cur_world {
                        var fw_ok = false;
                        next_world_key, next_iso_realm, next_global_this, fw_ok = jit_switch_world(ctx, fw);
                        if !fw_ok { break; }
                    }
                    let c_outer = objs[f].b;
                    if c_outer <= -2 { break; }
                    let child_rbase = rbase + cur_nregs;
                    let cnregs: i64 = cfn.nregs;
                    if cfp >= max_cfp || child_rbase + cnregs > regs.len { break; }
                    let fast_self = (cflags & JF_FAST_SELF) != 0;
                    let ts: i64 = cfn.this_slot;
                    var c_this = this_u;
                    if !fast_self && ts >= 0 && (cflags & ((TF_STRICT | TF_ARROW) as u16)) == 0 {
                        if c_this == PV_UNDEF || c_this == PV_NULL {
                            c_this = next_global_this;
                        } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
                            break;
                        }
                    }
                    frames_out[cfp] = JFrame {
                        fn_id: fn_id as i32, jpc: ret_jpc as i32, rbase: rbase as i32,
                        dst_reg: a as i16, argc: cur_argc as i16,
                        fobj: cur_fobj as i32, world: cur_world as i32,
                        outer_env: cur_outer_env as i32,
                        osr_env: cur_osr_env as i32,
                        osr_base: cur_osr_base as i32,
                        this_u: cur_this_u,
                    };
                    cfp += 1;
                    cur_osr_env = -1;
                    cur_osr_base = 0;

                    let cnslots: i64 = cfn.nslots;
                    let ps: i64 = cfn.param_start;
                    let np: i64 = cfn.nparams;
                    if ps >= 0 && (cflags & (TF_SIMPLE_PARAMS as u16)) != 0 && (fast_self || ts < ps) && cfn.self_slot < 0 {
                        if !fast_self && ts >= 0 { regs[child_rbase + ts] = c_this; }
                        let nc = min(argc, np);
                        if arg_ptr >= 0 {
                            for k in nc { regs[child_rbase + ps + k] = regs[arg_ptr + k]; }
                        } else {
                            if nc >= 1 { regs[child_rbase + ps] = a0_u; }
                            if nc >= 2 { regs[child_rbase + ps + 1] = a1_u; }
                        }
                        if ps + nc < cnslots { for k in ps + nc..cnslots { regs[child_rbase + k] = PV_UNDEF; } }
                    } else {
                        for k in cnslots { regs[child_rbase + k] = PV_UNDEF; }
                        if !fast_self && ts >= 0 { regs[child_rbase + ts] = c_this; }
                        if cfn.self_slot >= 0 { regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                        if ps >= 0 {
                            let nc = min(argc, np);
                            if arg_ptr >= 0 {
                                for k in nc { regs[child_rbase + ps + k] = regs[arg_ptr + k]; }
                            } else {
                                if nc >= 1 { regs[child_rbase + ps] = a0_u; }
                                if nc >= 2 { regs[child_rbase + ps + 1] = a1_u; }
                            }
                        }
                    }
                    fn_id = cfn_id;
                    jpc = cfn.code_start as i64;
                    rbase = child_rbase;
                    cur_fobj = f;
                    cur_outer_env = c_outer;
                    cur_this_u = c_this;
                    cur_argc = argc;
                    if fw != cur_world {
                        cur_world = fw;
                        cur_world_key = next_world_key;
                        ctx.iso_realm = next_iso_realm;
                        cur_global_this = next_global_this;
                        glob_first = objs[cur_world_key].first as i64;
                        glob_last = objs[cur_world_key].last as i64;
                    }
                    lver = base_lver + (if kept_any && (cflags & JF_PRELUDE) != 0 { 1 } else { 0 });
                    lver_iso = (((ctx.iso_realm as i64) << 32) | ((lver as! u32) as i64));
                    cur_nregs = cnregs;
                    cur_ic_base = cfn.ic_start as i64;
                    let cmeta = ics[cfn.ic_len];
                    f64_base = cmeta.prop as i64;
                    const_base = cmeta.off as i64;
                    if rbase + cur_nregs > peak_top { peak_top = rbase + cur_nregs; }
                    continue;
                } else if cls == OC_NATIVE && op != 93 {
                    let nid = objs[f].a;
                    if nid == 120 { // Object.is (inline hot path)
                        let u0 = if argc >= 1 { a0_u } else { PV_UNDEF };
                        let u1 = if argc >= 2 { a1_u } else { PV_UNDEF };
                        if u0 == u1 { regs[rbase + a] = PV_TRUE; jpc += 1; continue; }
                        if u0 < PV_TAG && u1 < PV_TAG {
                            let x0 = binary::f64_of_bits(u0); let x1 = binary::f64_of_bits(u1);
                            regs[rbase + a] = if x0 != x0 && x1 != x1 { PV_TRUE } else { PV_FALSE };
                            jpc += 1; continue;
                        }
                        if u0 < PV_TAG || u1 < PV_TAG { regs[rbase + a] = PV_FALSE; jpc += 1; continue; }
                        let k0 = (u0 >> 32) & 0xFFFF;
                        if k0 != ((u1 >> 32) & 0xFFFF) || (k0 != VK_STR && k0 != VK_BIG) {
                            regs[rbase + a] = PV_FALSE; jpc += 1; continue;
                        }
                        if k0 == VK_STR {
                            let eq = jit_str_eq_fast(strs, ((u0 as! u32) as! i32) as i64, ((u1 as! u32) as! i32) as i64);
                            if eq >= 0 { regs[rbase + a] = if eq != 0 { PV_TRUE } else { PV_FALSE }; jpc += 1; continue; }
                        }
                    } else {
                        let nv, nhit = jit_run_call_native(
                            objs, props, els, strs, units, nodes, map_buckets, mapents, ctx,
                            nid, this_u, a0_u, a1_u, argc, plain_arr_ok, cur_arr_proto, cur_arr_plain, lver
                        );
                        if nhit { regs[rbase + a] = nv; jpc += 1; continue; }
                    }
                }
                break;
            },
            80, 81, 94 => { // JOP_RET / JOP_RET_UNDEF / JOP_RET_ADD_RR
                var rv: u64 = PV_UNDEF;
                if op == 80 {
                    rv = regs[rbase + a];
                } else if op == 94 {
                    let ua = regs[rbase + b]; let ub = regs[rbase + c];
                    if ua < PV_TAG && ub < PV_TAG {
                        let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                        rv = if r == r { binary::bits_of_f64(r) } else { PV_NAN };
                    } else { break; }
                }
                if cfp > 0 {
                    let fr = frames_out[cfp - 1];
                    let pw = fr.world as i64;
                    if pw != cur_world {
                        let pwk, piso, pthis, pok = jit_switch_world(ctx, pw);
                        if !pok { break; }
                        cur_world = pw;
                        cur_world_key = pwk;
                        ctx.iso_realm = piso;
                        cur_global_this = pthis;
                        glob_first = objs[cur_world_key].first as i64;
                        glob_last = objs[cur_world_key].last as i64;
                    }
                    if ctx.jhp > ctx.base_jhp { jit_pop_ret_handlers(ret_stack, ctx, cfp); }
                    cfp -= 1;
                    fn_id = fr.fn_id as i64;
                    jpc = fr.jpc as i64;
                    rbase = fr.rbase as i64;
                    cur_fobj = fr.fobj as i64;
                    cur_outer_env = fr.outer_env as i64;
                    cur_this_u = fr.this_u;
                    cur_argc = fr.argc as i64;
                    cur_osr_env = fr.osr_env as i64;
                    cur_osr_base = fr.osr_base as i64;
                    let pjf = fns[fn_id];
                    lver = base_lver + (if kept_any && (pjf.flags & JF_PRELUDE) != 0 { 1 } else { 0 });
                    lver_iso = (((ctx.iso_realm as i64) << 32) | ((lver as! u32) as i64));
                    cur_nregs = pjf.nregs as i64;
                    cur_ic_base = pjf.ic_start as i64;
                    let pmeta = ics[pjf.ic_len];
                    f64_base = pmeta.prop as i64;
                    const_base = pmeta.off as i64;
                    regs[rbase + (fr.dst_reg as i64)] = rv;
                    continue;
                }
                if can_fast_ret {
                    ctx.jhp = ctx.base_jhp;
                    ret_u = rv;
                    done_ok = true;
                    break;
                }
                break;
            },
            89 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) + binary::f64_of_bits(ub);
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[rbase + a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                break;
            },
            90 => {
                let ua = regs[rbase + b]; let ub = regs[rbase + c];
                if ua < PV_TAG && ub < PV_TAG {
                    let r = binary::f64_of_bits(ua) - binary::f64_of_bits(ub);
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[rbase + a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                break;
            },
            91 => {
                let ua = regs[rbase + b];
                if ua < PV_TAG {
                    let r = binary::f64_of_bits(ua) * f64s[aux];
                    if r >= -4503599627370496.0 && r <= 4503599627370496.0 {
                        regs[rbase + a] = binary::bits_of_f64((((r as! i64) as! i32) as i64) as f64);
                        jpc += 1; continue;
                    }
                }
                break;
            },
            82 => { // JOP_CONCAT
                let known = jit_joined(regs, rbase + b, c);
                if known < 0 { break; }
                regs[rbase + a] = pv_tag(VK_STR, known); jpc += 1;
            },
            97 => { // JOP_INSTANCEOF
                let res = jit_instanceof_fast(objs, props, ics, regs[rbase + b], regs[rbase + c], aux, gc_gen, lver);
                if res >= 0 { regs[rbase + a] = if res != 0 { PV_TRUE } else { PV_FALSE }; jpc += 1; continue; }
                break;
            },
            98 => { // JOP_IN
                let in_kept_pre = if cfp == ctx.trap_cfp { false } else { (lver & 1) != 0 };
                let res = jit_in_fast(objs, props, strs, regs[rbase + b], regs[rbase + c], in_kept_pre);
                if res >= 0 { regs[rbase + a] = if res != 0 { PV_TRUE } else { PV_FALSE }; jpc += 1; continue; }
                break;
            },
            102 => { // JOP_JNULLISH
                let u = regs[rbase + a];
                if u == PV_UNDEF || u == PV_NULL { regs[rbase + b] = PV_UNDEF; jpc = aux; }
                else { jpc += 1; }
            },
            103 => { // JOP_CHECK_OBJ
                let u = regs[rbase + a];
                if u != PV_UNDEF && u != PV_NULL { jpc += 1; } else { break; }
            },
            105 => { // JOP_TO_KEY
                let u = regs[rbase + b];
                if u < PV_TAG || ((u >> 32) & 0xFFFF) == VK_STR || ((u >> 32) & 0xFFFF) == VK_SYM {
                    regs[rbase + a] = u; jpc += 1;
                } else { break; }
            },
            108 => { // JOP_FOR_IN_NEXT (in-kernel fast path!)
                let eu = regs[rbase + b];
                let en = ((eu as! u32) as! i32) as i64;
                let keys = objs[en].b;
                let src = objs[en].d;
                let klen: i64 = objs[keys].el_len;
                let idx = objs[en].c;
                if idx >= klen { jpc = aux; continue; }
                if klen <= (objs[keys].el_cap as i64) {
                    let ku = els[(objs[keys].el_start as i64) + idx];
                    if src < 0 {
                        objs[en].c = idx + 1;
                        regs[rbase + a] = ku;
                        jpc += 1; continue;
                    }
                    if objs[src].cls == OC_PLAIN && (objs[src].seed_idx < 0 || ((lver & 1) == 0 && objs[src].seed_idx == (SEED_KEPT as i32))) &&
                       (objs[src].count as i64) <= 64 {
                        let kr = ((ku as! u32) as! i32) as i64;
                        if (strs[kr].atom as i64) == kr {
                            let kat32 = kr as! i32;
                            var p: i64 = objs[src].first;
                            var steps: i64 = 0;
                            var hit = false;
                            while p >= 0 && steps < 68 {
                                if props[p].key == kat32 && (props[p].flags & PF_DELETED) == 0 { hit = true; break; }
                                p = props[p].next as i64;
                                steps += 1;
                            }
                            if hit {
                                objs[en].c = idx + 1;
                                regs[rbase + a] = ku;
                                jpc += 1; continue;
                            }
                        }
                    }
                }
                break;
            },
            115 => { // JOP_GUARD_GLOBAL_FN
                let m0 = consts[aux];
                let m1 = consts[aux + 1];
                let m2 = consts[aux + 2];
                let m3 = consts[aux + 3];
                let exp_lver = ((m1 >> 32) as! u32) as! i32;
                let p_idx = ((m1 as! u32) as! i32) as i64;
                let exp_glob = (m3 as! u32) as! i32;
                if exp_lver == lver && exp_glob == cur_world_key && props[p_idx].v == m0 {
                    jpc = ((m2 >> 32) as! u32) as i64;
                } else {
                    jpc = ((m2 as! u32) as! i32) as i64;
                }
            },
            116 => { // JOP_GUARD_METHOD_FN
                let m0 = consts[aux];
                let m1 = consts[aux + 1];
                let m2 = consts[aux + 2];
                let m3 = consts[aux + 3];
                let exp_lver = ((m1 >> 32) as! u32) as! i32;
                let p_idx = ((m1 as! u32) as! i32) as i64;
                if exp_lver == lver && props[p_idx].v == m0 && jit_guard_method_ok(objs, props, regs[rbase + a], m3) {
                    jpc = ((m2 >> 32) as! u32) as i64;
                } else {
                    jpc = ((m2 as! u32) as! i32) as i64;
                }
            },
            118 => { // JOP_ITER_STEP (dense array fast path!)
                let it_u = regs[rbase + b];
                let nx_u = regs[rbase + b + 1];
                if nx_u >= PV_TAG && ((nx_u >> 32) & 0xFFFF) == VK_OBJ &&
                   ((nx_u as! u32) as! i32) == (NATIVE_ITER_NEXT_OBJ as i32) &&
                   it_u >= PV_TAG && ((it_u >> 32) & 0xFFFF) == VK_OBJ {
                    let ito = ((it_u as! u32) as! i32) as i64;
                    if objs[ito].cls == OC_ITER && objs[ito].a == ITK_ARRAY_VALUES {
                        let target_obj = objs[ito].b;
                        if objs[target_obj].cls == OC_ARRAY && ((lver & 1) == 0 || objs[target_obj].seed_idx != (SEED_KEPT as i32)) {
                            let idx = objs[ito].c;
                            let el_len: i64 = objs[target_obj].el_len;
                            if idx >= el_len {
                                objs[ito].a = ITK_DONE;
                                jpc = aux; continue;
                            }
                            if el_len <= (objs[target_obj].el_cap as i64) {
                                let eu = els[(objs[target_obj].el_start as i64) + idx];
                                if eu != PV_HOLE {
                                    objs[ito].c = idx + 1;
                                    regs[rbase + a] = eu;
                                    jpc += 1; continue;
                                }
                            }
                        }
                    }
                }
                let at, mu = jit_map_iter_step(objs, mapents, maptabs, it_u, nx_u);
                if at > 0 { regs[rbase + a] = mu; jpc += 1; continue; }
                if at == 0 { jpc = aux; continue; }
                break;
            },
            119 => { // JOP_ITER_CLOSE (OC_ITER fast path!)
                let it_u = regs[rbase + a];
                if it_u < PV_TAG || ((it_u >> 32) & 0xFFFF) != VK_OBJ { jpc += 1; continue; }
                let ito = ((it_u as! u32) as! i32) as i64;
                // Without a return method the rest stays for the next reader.
                if objs[ito].cls == OC_ITER && objs[ito].count == 0 && ctx.iter_plain_ver == lver && ctx.iter_plain_proto == objs[ito].proto { jpc += 1; continue; }
                break;
            },
            120 => { // JOP_TRY_PUSH
                if 384 + ctx.jhp < ret_stack.len {
                    let h = (((ctx.base_jfp + cfp) as! u64) & 0xFFFF) |
                            (((aux as! u64) & 0xFFFFFF) << 16) |
                            (((a as! u64) & 255) << 40) |
                            (((b as! u64) & 1) << 48);
                    ret_stack[384 + ctx.jhp] = h;
                    ctx.jhp += 1;
                    jpc += 1; continue;
                }
                break;
            },
            121 => { // JOP_TRY_POP
                if ctx.jhp > ctx.base_jhp { ctx.jhp -= 1; }
                jpc += 1;
            },
            122 => { jpc += 1; }, // JOP_LOOP_CATCH marker
            127 => { // JOP_ITER_VALUE (dense array fast path!)
                let it_u = regs[rbase + b];
                if it_u == PV_UNDEF { regs[rbase + a] = PV_UNDEF; jpc += 1; continue; }
                let nx_u = regs[rbase + c];
                if nx_u >= PV_TAG && ((nx_u >> 32) & 0xFFFF) == VK_OBJ &&
                   ((nx_u as! u32) as! i32) == (NATIVE_ITER_NEXT_OBJ as i32) &&
                   it_u >= PV_TAG && ((it_u >> 32) & 0xFFFF) == VK_OBJ {
                    let ito = ((it_u as! u32) as! i32) as i64;
                    if objs[ito].cls == OC_ITER && objs[ito].a == ITK_ARRAY_VALUES {
                        let target_obj = objs[ito].b;
                        if objs[target_obj].cls == OC_ARRAY && ((lver & 1) == 0 || objs[target_obj].seed_idx != (SEED_KEPT as i32)) {
                            let idx = objs[ito].c;
                            let el_len: i64 = objs[target_obj].el_len;
                            if idx >= el_len {
                                objs[ito].a = ITK_DONE;
                                regs[rbase + b] = PV_UNDEF;
                                regs[rbase + a] = PV_UNDEF;
                                jpc += 1; continue;
                            }
                            if el_len <= (objs[target_obj].el_cap as i64) {
                                let eu = els[(objs[target_obj].el_start as i64) + idx];
                                if eu != PV_HOLE {
                                    objs[ito].c = idx + 1;
                                    regs[rbase + a] = eu;
                                    jpc += 1; continue;
                                }
                            }
                        }
                    }
                }
                let at, mu = jit_map_iter_step(objs, mapents, maptabs, it_u, nx_u);
                if at > 0 { regs[rbase + a] = mu; jpc += 1; continue; }
                if at == 0 { regs[rbase + b] = PV_UNDEF; regs[rbase + a] = PV_UNDEF; jpc += 1; continue; }
                break;
            },
            132 => { // JOP_INIT_FIELDS (fast NOP when class has no fields or private methods!)
                let fu = regs[rbase + a];
                if fu >= PV_TAG && ((fu >> 32) & 0xFFFF) == VK_OBJ && objs[((fu as! u32) as! i32) as i64].d < 0 {
                    jpc += 1; continue;
                }
                break;
            },
            _ => { break; },
        }
    }

    ctx.fn_id = fn_id;
    ctx.jpc = jpc;
    ctx.rbase = rbase;
    ctx.fobj = cur_fobj;
    ctx.world = cur_world;
    ctx.outer_env = cur_outer_env;
    ctx.this_u = cur_this_u;
    ctx.argc = cur_argc;
    ctx.turns = turns;
    ctx.osr_env = cur_osr_env;
    ctx.osr_base = cur_osr_base;
    return cfp, peak_top, ret_u, done_ok;
}

// ---------------------------------------------------------------------------
// Runtime Helpers (Shadow Frame Sync, Property/Global/Elem/Call Slow Paths)

// The first of the calls that wait for a jit_exec: its own begin at base_jfp,
// but for a constructor those of the code with the `new` wait too.
fn jit_first_frame(es: const Es&, base_jfp: i64) -> i64 {
    if base_jfp > 0 {
        let first: i64 = es.jit_frames[base_jfp - 1].first;
        if first >= 0 { return first; }
    }
    return base_jfp;
}

var jit_new_at: u64[64] = [0; 64];

// Whether a call was made by `new`: tracked explicitly via jit_new_at bitmask.
fn jit_constructs(es: const Es&, jfp: i64) -> bool {
    return jfp >= 0 && jfp < 4096 && ((jit_new_at[jfp >> 6] >> ((jfp & 63) as u64)) & 1) != 0;
}

fn jit_sync_frames(es: Es&, cur_fn_id: i64, cur_jpc: i64, cur_fobj: i64, cur_world: i64,
                   cur_outer_env: i64, cur_this_u: u64, cur_argc: i64, cur_osr_env: i64,
                   cur_rbase: i64, cur_rfp: i64, base_jfp: i64) -> i64 {
    // As in the interpreter, `pc` is behind the call.
    let saved_fp = es.fp;
    es.jit_self_waits = cur_rfp;
    var first = jit_first_frame(es, base_jfp);
    if first < es.jit_fp && es.jit_frames[first].osr_env >= 0 {
        if es.fp > 0 {
            let jf = es.jit_frames[first];
            es.frames[es.fp - 1].pc = (es.tmpls[es.jit_fns[jf.fn_id].tmpl].code_start as i64) + (es.jit_bc[jf.jpc - 1] as i64) + 1;
        }
        first += 1;
    }
    // Calls that wait do not change, so only those that are new since the last
    // time are written, unless something else has used their places.
    var from = es.jit_fp;
    var from_self = cur_rfp;
    if from > first || from_self > 0 {
        var same = false;
        if es.fp < es.frames.len {
            let fr = es.frames[es.fp];
            same = fr.waits == first && fr.base == es.sp && fr.hbase == es.hp;
        }
        while from_self > 0 && !(same && (es.jit_ret_stack[from_self - 1] & JIT_WRITTEN) != 0) { from_self -= 1; }
        if from_self == 0 { while from > first && !(same && es.jit_frames[from - 1].written) { from -= 1; } }
    }
    es.fp += from - first + from_self;
    for i in from..es.jit_fp {
        let jf = es.jit_frames[i];
        let t = es.jit_fns[jf.fn_id].tmpl as i64;
        let bc = es.jit_bc[jf.jpc - 1] as i64;
        let fr = Frame {
            world: jf.world as i64, fobj: jf.fobj as i64, tmpl: t,
            pc: (es.tmpls[t].code_start as i64) + bc + 1,
            base: es.sp, env: -1, entry_env: -1, argc: jf.argc as i64, args: es.sp,
            hbase: es.hp, construct: jit_constructs(es, i), thisv: val_unpack(jf.this_u), stop: true, waits: first as i32,
        };
        if es.fp < es.frames.len { es.frames[es.fp] = fr; } else { es.frames.push(fr); }
        es.jit_frames[i].written = true;
        es.fp += 1;
    }
    // Also sync any pending self-recursion frames on es.jit_ret_stack[0..cur_rfp)!
    let cur_t = es.jit_fns[cur_fn_id].tmpl as i64;
    let cur_cstart = es.tmpls[cur_t].code_start as i64;
    for k in from_self..cur_rfp {
        let tag = es.jit_ret_stack[k];
        let rjpc = (tag & 0xFFFFFF) as! i64;
        let bc = if rjpc > 0 { es.jit_bc[rjpc - 1] as i64 } else { 0 };
        let fr = Frame {
            world: cur_world, fobj: cur_fobj, tmpl: cur_t,
            pc: cur_cstart + bc + 1,
            base: es.sp, env: -1, entry_env: -1, argc: cur_argc, args: es.sp,
            hbase: es.hp, construct: k == 0 && jit_constructs(es, es.jit_fp), thisv: val_unpack(cur_this_u), stop: true, waits: first as i32,
        };
        if es.fp < es.frames.len { es.frames[es.fp] = fr; } else { es.frames.push(fr); }
        es.jit_ret_stack[k] = tag | JIT_WRITTEN;
        es.fp += 1;
    }
    let top_jf = JFrame {
        fn_id: cur_fn_id as i32, jpc: cur_jpc as i32, rbase: cur_rbase as i32,
        dst_reg: -1, argc: cur_argc as i16,
        fobj: cur_fobj as i32, world: cur_world as i32,
        outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
        osr_base: 0, this_u: cur_this_u,
    };
    if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = top_jf; }
    else { es.jit_frames.push(top_jf); }
    es.jit_fp += 1;
    if cur_osr_env >= 0 && cur_rfp == 0 {
        if es.fp > 0 {
            let bc = es.jit_bc[cur_jpc] as i64;
            es.frames[es.fp - 1].pc = cur_cstart + bc + 1;
        }
    } else {
        let bc = es.jit_bc[cur_jpc] as i64;
        let fr = Frame {
            world: cur_world, fobj: cur_fobj, tmpl: cur_t,
            pc: cur_cstart + bc + 1,
            base: es.sp, env: -1, entry_env: -1, argc: cur_argc, args: es.sp,
            hbase: es.hp, construct: cur_rfp == 0 && jit_constructs(es, es.jit_fp - 1), thisv: val_unpack(cur_this_u), stop: true,
        };
        if es.fp < es.frames.len { es.frames[es.fp] = fr; } else { es.frames.push(fr); }
        es.fp += 1;
    }
    return saved_fp;
}

fn jit_unsync_frames(es: Es&, saved_fp: i64, cur_outer_env: i64&, cur_osr_env: i64&) {
    es.fp = saved_fp;
    es.jit_self_waits = 0;
    es.jit_fp -= 1;
    let top_jf = es.jit_frames[es.jit_fp];
    cur_outer_env = top_jf.outer_env as i64;
    cur_osr_env = top_jf.osr_env as i64;
    es.jit_gc_gen = jit_g_gc_gen;
}

fn jit_seq_u(es: const Es&, a: u64, b: u64) -> bool {
    if a < PV_TAG {
        if b < PV_TAG { return binary::f64_of_bits(a) == binary::f64_of_bits(b); }
        return false;
    }
    if b < PV_TAG { return false; }
    if a == b { return true; }
    let ka = ((a >> 32) & 0xFFFF) as! i64;
    if ka != (((b >> 32) & 0xFFFF) as! i64) { return false; }
    if ka == VK_STR { return str_eq(es, pv_r(a), pv_r(b)); }
    if ka == VK_BIG { return big_eq(es, pv_r(a), pv_r(b)); }
    return false;
}

// Walk prototype chain for JIT IC fill.
// Returns (prop_idx >= 0, true) when found; (-1, true) when definitively absent; (-2, false) when uncacheable.
fn jit_proto_find(es: Es&, start_proto: i64, key: i64, is_pre: bool) -> i64, bool {
    var o = start_proto;
    var depth = 0;
    let non_index = key_is_sym(key) || (key != A_LENGTH && str_index(es, key) < 0);
    let non_fn_lazy = key != A_LENGTH && key != A_NAME && key != A_PROTOTYPE;
    let kept_pre = es.kept_any && is_pre;
    while o >= 0 {
        if kept_pre && es.objs[o].seed_idx == (SEED_KEPT as i32) {
            mark_proto(es, o);
            o = kept_copy(es, o);
            if o < 0 { return -2, false; }
        }
        let cls = es.objs[o].cls;
        if cls != OC_PLAIN && !(cls == OC_ARRAY && non_index) &&
           !((cls == OC_NATIVE || cls == OC_FUNC) && non_fn_lazy) &&
           !(cls == OC_STRING && non_index) && cls != OC_REGEXP {
            return -2, false;
        }
        mark_proto(es, o);
        let p = own_prop(es, o, key);
        // A page's own global is only there for some.
        if p >= 0 && (es.props[p].flags & PF_PAGE) != 0 { return -2, false; }
        if p >= 0 { return p, true; }
        o = es.objs[o].proto;
        depth += 1;
        if depth > 64 { return -2, false; }
    }
    return -1, true;
}

fn jit_ic_cache_proto(es: Es&, ic_idx: i64, proto: i64, key: i64, lver: i32, allow_getter: bool, node_kind: i64, is_pre: bool) -> u64, bool {
    let pp, sure = jit_proto_find(es, proto, key, is_pre);
    if !sure { return PV_UNDEF, false; }
    if pp < 0 {
        es.jit_ic[ic_idx].ver = lver;
        es.jit_ic[ic_idx].obj = proto as i32;
        es.jit_ic[ic_idx].prop = -1;
        es.jit_ic[ic_idx].off = 1;
        es.jit_ic[ic_idx].gc_gen = -1;
        es.jit_ic[ic_idx].kind = 10;
        return PV_UNDEF, true;
    }
    if (es.props[pp].flags & PF_ACCESSOR) == 0 {
        let pv = es.props[pp].v;
        var kind: u8 = 9;
        var off: i32 = 1;
        if node_kind > 0 && pv >= PV_TAG && ((pv >> 32) & 0xFFFF) == VK_OBJ {
            let fo: i64 = pv_r(pv);
            if es.objs[fo].cls == OC_FUNC {
                let ft = es.objs[fo].a;
                if ft >= 0 && ft < es.tmpl_tier.len && es.tmpl_tier[ft] < -1 {
                    kind = if node_kind == 1 { 17 } else { 18 };
                    off = ((-es.tmpl_tier[ft] as i64) - 2) as i32;
                }
            }
        }
        es.jit_ic[ic_idx].ver = lver;
        es.jit_ic[ic_idx].obj = proto as i32;
        es.jit_ic[ic_idx].prop = pp as i32;
        es.jit_ic[ic_idx].off = off;
        es.jit_ic[ic_idx].gc_gen = -1;
        es.jit_ic[ic_idx].kind = kind;
        return pv, true;
    }
    if allow_getter {
        let acc_id: i64 = pv_r(es.props[pp].v);
        if acc_id >= 0 && acc_id < es.accessors.len {
            let getter: i64 = es.accessors[acc_id].getter;
            if getter >= 0 && es.objs[getter].cls == OC_FUNC {
                let gt = es.objs[getter].a;
                if node_kind > 0 && gt >= 0 && gt < es.tmpl_tier.len && es.tmpl_tier[gt] < -1 {
                    es.jit_ic[ic_idx].ver = lver;
                    es.jit_ic[ic_idx].obj = proto as i32;
                    es.jit_ic[ic_idx].prop = getter as i32;
                    es.jit_ic[ic_idx].off = ((-es.tmpl_tier[gt] as i64) - 2) as i32;
                    es.jit_ic[ic_idx].gc_gen = -1;
                    es.jit_ic[ic_idx].kind = 19;
                    if key >= 0 {
                        let at = jit_node_ic(proto, key);
                        es.jit_ic[at] = es.jit_ic[ic_idx];
                        es.jit_ic[at].key = key as i32;
                        es.jit_ic[at].gc_gen = -4;
                    }
                } else if node_kind != 2 {
                    es.jit_ic[ic_idx].ver = lver;
                    es.jit_ic[ic_idx].obj = proto as i32;
                    es.jit_ic[ic_idx].prop = getter as i32;
                    es.jit_ic[ic_idx].off = 1;
                    es.jit_ic[ic_idx].gc_gen = -1;
                    es.jit_ic[ic_idx].kind = 11;
                }
            } else if getter >= 0 && es.objs[getter].cls == OC_NATIVE &&
                      (es.objs[getter].a == 806 || es.objs[getter].a == 825 ||
                       (es.objs[getter].a >= 954 && es.objs[getter].a <= 962) || es.objs[getter].a == 970) {
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].obj = proto as i32;
                es.jit_ic[ic_idx].prop = getter as i32;
                es.jit_ic[ic_idx].off = 1;
                es.jit_ic[ic_idx].gc_gen = -1;
                es.jit_ic[ic_idx].kind = 11;
            }
        }
    }
    return PV_UNDEF, false;
}

fn jit_get_prop_fill(es: Es&, u: u64, ic_idx: i64, world: i64, is_pre: bool) -> u64, bool {
    if u < PV_TAG { return PV_UNDEF, false; }
    let uk = (u >> 32) & 0xFFFF;
    let key: i64 = es.jit_ic[ic_idx].key;
    if uk == VK_STR {
        if key == A_LENGTH { return val_pack_num((es.strs[pv_r(u)].len as i64) as f64), true; }
        if key_is_sym(key) || str_index(es, key) < 0 {
            let proto = intrinsic_in(es, world_realm(world), P_STRING);
            let lver = jit_lver(es, is_pre);
            let pp, sure = jit_proto_find(es, proto, key, is_pre);
            if sure && pp >= 0 && (es.props[pp].flags & PF_ACCESSOR) == 0 {
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].obj = proto as i32;
                es.jit_ic[ic_idx].prop = pp as i32;
                es.jit_ic[ic_idx].off = 1;
                es.jit_ic[ic_idx].gc_gen = -1;
                es.jit_ic[ic_idx].kind = 12;
                return es.props[pp].v, true;
            }
        }
        return PV_UNDEF, false;
    }
    if uk != VK_OBJ { return PV_UNDEF, false; }
    let o: i64 = pv_r(u);
    if es.kept_any && is_pre && es.objs[o].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false; }
    let cls = es.objs[o].cls;
    let mat_ok = es.objs[o].seed_idx < 0 || es.objs[o].seed_idx == (SEED_KEPT as i32);
    if cls == OC_PLAIN {
        let ic0 = es.jit_ic[ic_idx];
        let lver0 = jit_lver(es, is_pre);
        if ic0.kind == 16 && ic0.gc_gen == -(es.jit_gc_gen as i32) && ic0.ver == lver0 && ic0.obj == (o as i32) {
            let ns_u = es.env_vals[ic0.prop];
            if (ic0.off != -2 || ns_u != PV_TDZ) && pv_k(ns_u) != VK_SEED {
                return ns_u, true;
            }
            return PV_UNDEF, false;
        }
        if es.objs[o].first >= 0 || (es.objs[o].seed_idx >= 0 && es.objs[o].seed_idx != SEED_KEPT) {
            let p = own_prop(es, o, key);
            if p >= 0 {
                if (es.props[p].flags & PF_ACCESSOR) == 0 {
                    let first: i64 = es.objs[o].first;
                    let last: i64 = es.objs[o].last;
                    let off = if first >= 0 && last - first + 1 == (es.objs[o].count as i64) { (p - first) as i32 } else { -1 };
                    es.jit_ic[ic_idx].obj = o as i32;
                    es.jit_ic[ic_idx].prop = p as i32;
                    es.jit_ic[ic_idx].off = off;
                    es.jit_ic[ic_idx].gc_gen = es.jit_gc_gen as i32;
                    let po_view = if es.kept_any && is_pre && es.objs[P_OBJECT].seed_idx == (SEED_KEPT as i32) { kept_copy(es, P_OBJECT) } else { P_OBJECT };
                    if po_view >= 0 && es.objs[po_view].proto < 0 && (es.objs[po_view].seed_idx < 0 || es.objs[po_view].seed_idx == (SEED_KEPT as i32)) && own_prop(es, po_view, key) < 0 {
                        mark_proto(es, P_OBJECT);
                        if po_view != P_OBJECT { mark_proto(es, po_view); }
                        es.jit_ic[ic_idx].ver = lver0;
                        es.jit_ic[ic_idx].kind = 13;
                    } else {
                        es.jit_ic[ic_idx].kind = 8;
                    }
                    return es.props[p].v, true;
                }
                if (es.props[p].flags & (PF_ACCESSOR | PF_DELETED)) == PF_ACCESSOR && es.objs[o].seed_idx < 0 {
                    let acc_id: i64 = pv_r(es.props[p].v);
                    if acc_id >= 0 && acc_id < es.accessors.len {
                        let getter: i64 = es.accessors[acc_id].getter;
                        if getter >= 0 && es.objs[getter].cls == OC_FUNC && es.objs[getter].b >= 0 {
                            let gt = es.objs[getter].a;
                            let gtm = es.tmpls[gt];
                            if (gtm.flags & ((TF_GEN | TF_ASYNC | TF_CTOR | TF_DERIVED | TF_HAS_FIELDS) as u16)) == 0 &&
                               gtm.nparams == 0 && (gtm.flags & (TF_SIMPLE_PARAMS as u16)) != 0 && gtm.args_slot < 0 {
                                let cs: i64 = gtm.code_start;
                                let cl: i64 = gtm.code_len;
                                let op0 = if cl > 0 { es.code[cs] as i64 } else { -1 };
                                var hops: i64 = -1;
                                var slot: i64 = -1;
                                var is_chk = false;
                                if cl == 4 && op0 == OP_GET_VAR && (es.code[cs + 3] as i64) == OP_RETURN {
                                    hops = code_operand(es, cs + 1);
                                    slot = code_operand(es, cs + 2);
                                } else if cl == 5 && op0 == OP_GET_VAR_CHK && (es.code[cs + 4] as i64) == OP_RETURN {
                                    hops = code_operand(es, cs + 1);
                                    slot = code_operand(es, cs + 2);
                                    is_chk = true;
                                }
                                if hops >= 1 && slot >= 0 {
                                    var e: i64 = es.objs[getter].b;
                                    var h = hops - 1;
                                    while h > 0 && e >= 0 { e = es.envs[e].parent; h -= 1; }
                                    if e >= 0 && slot < (es.envs[e].len as i64) {
                                        let env_slot = (es.envs[e].start as i64) + slot;
                                        if env_slot >= 0 && env_slot < es.env_vals.len {
                                            mark_proto(es, o);
                                            es.jit_ic[ic_idx].obj = o as i32;
                                            es.jit_ic[ic_idx].prop = env_slot as i32;
                                            es.jit_ic[ic_idx].off = if is_chk { -2 } else { -1 };
                                            es.jit_ic[ic_idx].gc_gen = -(es.jit_gc_gen as i32);
                                            es.jit_ic[ic_idx].ver = jit_lver(es, is_pre);
                                            es.jit_ic[ic_idx].kind = 16;
                                            let ns_u = es.env_vals[env_slot];
                                            if (!is_chk || ns_u != PV_TDZ) && pv_k(ns_u) != VK_SEED {
                                                return ns_u, true;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                return PV_UNDEF, false;
            }
            if mat_ok && (es.objs[o].count as i64) > 4 { jit_note_none(es.objs[..], es.jit_ic[..], ic_idx, o, es.jit_gc_gen as i32); }
        }
        let proto: i64 = es.objs[o].proto;
        if proto < 0 {
            if mat_ok && es.jit_ic[ic_idx].kind != 8 && es.jit_ic[ic_idx].kind != 13 {
                let lver = jit_lver(es, is_pre);
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].obj = -1;
                es.jit_ic[ic_idx].prop = -1;
                es.jit_ic[ic_idx].off = 1;
                es.jit_ic[ic_idx].gc_gen = -1;
                es.jit_ic[ic_idx].kind = 10;
            }
            return PV_UNDEF, true;
        }
        if proto >= 0 {
            let lver = jit_lver(es, is_pre);
            let ic = es.jit_ic[ic_idx];
            if ic.ver == lver {
                if ic.obj == proto {
                    if ic.kind == 9 { return es.props[ic.prop].v, true; }
                    if ic.kind == 10 { return PV_UNDEF, true; }
                }
                if ic.kind == 13 && proto == P_OBJECT { return PV_UNDEF, true; }
            }
            if es.objs[proto].proto < 0 && es.objs[proto].cls == OC_PLAIN && (ic.kind == 8 || ic.kind == 13) {
                let po_view = if es.kept_any && is_pre && es.objs[proto].seed_idx == (SEED_KEPT as i32) { kept_copy(es, proto) } else { proto };
                if po_view >= 0 && es.objs[po_view].proto < 0 && ((es.objs[po_view].absent & key_bit(key)) != 0 || own_prop(es, po_view, key) < 0) {
                    if proto == P_OBJECT {
                        mark_proto(es, P_OBJECT);
                        if po_view != P_OBJECT { mark_proto(es, po_view); }
                        es.jit_ic[ic_idx].ver = lver;
                        es.jit_ic[ic_idx].kind = 13;
                    }
                    return PV_UNDEF, true;
                }
            }
            return jit_ic_cache_proto(es, ic_idx, proto, key, lver, true, 0, is_pre);
        }
        return PV_UNDEF, false;
    }
    if cls == OC_NATIVE || cls == OC_FUNC {
        if cls == OC_FUNC && !fn_mat(es.objs[o].pv) && (key == A_LENGTH || key == A_NAME || key == A_PROTOTYPE) {
            materialize(es, o);
        }
        let p = own_prop(es, o, key);
        if p >= 0 {
            if (es.props[p].flags & PF_ACCESSOR) == 0 {
                es.jit_ic[ic_idx].obj = o as i32;
                es.jit_ic[ic_idx].prop = p as i32;
                es.jit_ic[ic_idx].off = -1;
                es.jit_ic[ic_idx].gc_gen = es.jit_gc_gen as i32;
                es.jit_ic[ic_idx].kind = 8;
                return es.props[p].v, true;
            }
            return PV_UNDEF, false;
        }
        let proto: i64 = es.objs[o].proto;
        if proto >= 0 && key != A_LENGTH && key != A_NAME && key != A_PROTOTYPE {
            let lver = jit_lver(es, is_pre);
            return jit_ic_cache_proto(es, ic_idx, proto, key, lver, false, 0, is_pre);
        }
        return PV_UNDEF, false;
    }
    if cls == OC_ARRAY {
        if key == A_LENGTH { return val_pack_num((es.objs[o].el_len as i64) as f64), true; }
        if key_is_sym(key) || str_index(es, key) < 0 {
            let p = own_prop(es, o, key);
            if p >= 0 {
                if (es.props[p].flags & PF_ACCESSOR) == 0 { return es.props[p].v, true; }
                return PV_UNDEF, false;
            }
            let proto: i64 = es.objs[o].proto;
            if proto >= 0 {
                let lver = jit_lver(es, is_pre);
                return jit_ic_cache_proto(es, ic_idx, proto, key, lver, true, 0, is_pre);
            }
            return PV_UNDEF, true;
        }
        return PV_UNDEF, false;
    }
    if cls == OC_MAP || cls == OC_SET || cls == OC_WEAKMAP || cls == OC_WEAKSET || cls == OC_REGEXP || cls == OC_DATAVIEW || cls == OC_DATE {
        let p = own_prop(es, o, key);
        if p >= 0 {
            if (es.props[p].flags & PF_ACCESSOR) == 0 { return es.props[p].v, true; }
            return PV_UNDEF, false;
        }
        let proto: i64 = es.objs[o].proto;
        if proto >= 0 {
            let lver = jit_lver(es, is_pre);
            return jit_ic_cache_proto(es, ic_idx, proto, key, lver, true, 0, is_pre);
        }
        return PV_UNDEF, true;
    }
    if cls == OC_NODE &&
       (es.objs[o].b <= 0 || (es.objs[o].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(key)))) {
        if es.objs[o].seed_idx >= 0 && es.objs[o].seed_idx != SEED_KEPT {
            seed_materialize_all_props(es, o);
        }
        if es.objs[o].seed_idx < 0 {
            if world_off(world) == 0 {
                let p = own_prop(es, o, key);
                if p >= 0 {
                    if (es.props[p].flags & PF_ACCESSOR) == 0 { return es.props[p].v, true; }
                    return PV_UNDEF, false;
                }
                let proto: i64 = es.objs[o].proto;
                if proto >= 0 {
                    let lver = jit_lver(es, is_pre);
                    let nkind = if es.objs[o].b <= 0 { 1 } else { 2 };
                    let v, hit = jit_ic_cache_proto(es, ic_idx, proto, key, lver, true, nkind, is_pre);
                    if nkind == 1 { jit_share_node_ic(es, ic_idx, proto, false); }
                    return v, hit;
                }
            } else if !key_is_sym(key) && !(es.objs[o].b == NODE_DOC && str_eq_ascii(es, key, "location")) &&
                      pv_k(es.objs[o].pv) != VK_OBJ {
                let wr = world_realm(world);
                let proto = node_interface(es, es.objs[o].a, wr);
                if proto >= 0 {
                    let lver = jit_lver(es, is_pre);
                    let pr = es.objs[proto].owner_realm;
                    let can_ic = !es.node_proto_mutated && proto == (es.objs[o].proto as i64) &&
                                 ((pr < 0 && wr == 0) || pr == (wr as i32));
                    if can_ic {
                        let v, hit = jit_ic_cache_proto(es, ic_idx, proto, key, lver, es.objs[o].b <= 0, 0, is_pre);
                        jit_share_node_ic(es, ic_idx, proto, true);
                        return v, hit;
                    }
                    let pp, sure = jit_proto_find(es, proto, key, is_pre);
                    if sure {
                        if pp < 0 { return PV_UNDEF, true; }
                        if (es.props[pp].flags & PF_ACCESSOR) == 0 { return es.props[pp].v, true; }
                    }
                }
            }
        }
    }
    if cls == OC_HOST && key == A_LENGTH {
        let n = typed_plain_length(es, o, ic_idx);
        if n >= 0 { jit_note_typed_length(es, o, is_pre); return val_pack_num(n as f64), true; }
    }
    return PV_UNDEF, false;
}
// Notes that typed arrays with o's prototype inherit the original getter of length, for jit_typed_length.
fn jit_note_typed_length(es: Es&, o: i64, is_pre: bool) {
    let proto: i64 = es.objs[o].proto;
    let p, sure = jit_proto_find(es, proto, A_LENGTH, is_pre);
    if !sure || p < 0 || (es.props[p].flags & PF_ACCESSOR) == 0 { return; }
    let g: i64 = es.accessors[pv_r(es.props[p].v)].getter;
    if g < 0 || es.objs[g].cls != OC_FUNC || es.tmpl_tier[es.objs[g].a] != -11 { return; }
    es.jit_ic[jit_node_ic(proto, A_LENGTH)] = JIC { key: A_LENGTH as i32, obj: proto as i32, prop: g as i32, off: 1, ver: jit_lver(es, is_pre), gc_gen: -1, kind: 21 };
}

fn jit_set_prop_fill(es: Es&, obj_u: u64, val_u: u64, ic_idx: i64, is_pre: bool, main_world: bool) -> bool {
    if obj_u < PV_TAG || ((obj_u >> 32) & 0xFFFF) != VK_OBJ { return false; }
    let o: i64 = pv_r(obj_u);
    let sidx = es.objs[o].seed_idx;
    if sidx != -1 && !(is_pre && sidx == (SEED_STOCK as i32)) { return false; }
    let cls = es.objs[o].cls;
    let key: i64 = es.jit_ic[ic_idx].key;
    if cls == OC_PLAIN {
        let first: i64 = es.objs[o].first;
        if first >= 0 {
            let p = own_prop(es, o, key);
            if p >= 0 {
                if (es.props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                    if sidx == -1 {
                        let last: i64 = es.objs[o].last;
                        let off = if last - first + 1 == (es.objs[o].count as i64) { (p - first) as i32 } else { -1 };
                        es.jit_ic[ic_idx].obj = o as i32;
                        es.jit_ic[ic_idx].prop = p as i32;
                        es.jit_ic[ic_idx].off = off;
                        es.jit_ic[ic_idx].gc_gen = es.jit_gc_gen as i32;
                        es.jit_ic[ic_idx].kind = 8;
                    }
                    es.props[p].v = val_u;
                    return true;
                }
                return false;
            }
        }
        if !es.objs[o].extensible || private_key(es, key) { return false; }
        let gc_gen = es.jit_gc_gen as i32;
        let proto: i64 = es.objs[o].proto;
        if proto >= 0 {
            let lver = jit_lver(es, is_pre);
            let ic = es.jit_ic[ic_idx];
            if !(ic.kind == 14 && ic.ver == lver && ic.gc_gen == gc_gen && ic.prop == (proto as i32)) {
                let kept_pre = es.kept_any && is_pre;
                var po = proto;
                var depth = 0;
                while po >= 0 {
                    if kept_pre && es.objs[po].seed_idx == (SEED_KEPT as i32) {
                        mark_proto(es, po);
                        po = kept_copy(es, po);
                        if po < 0 { return false; }
                    }
                    if es.objs[po].cls != OC_PLAIN { return false; }
                    if (es.objs[po].absent & key_bit(key)) == 0 && own_prop(es, po, key) >= 0 { return false; }
                    mark_proto(es, po);
                    po = es.objs[po].proto;
                    depth += 1;
                    if depth > 16 { return false; }
                }
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].prop = proto as i32;
                es.jit_ic[ic_idx].kind = 14;
            }
        }
        let p = add_prop(es, o, key, val_unpack(val_u), PF_DEFAULT);
        if sidx == -1 {
            let f2: i64 = es.objs[o].first;
            let l2: i64 = es.objs[o].last;
            let off = if f2 >= 0 && l2 - f2 + 1 == (es.objs[o].count as i64) { (p - f2) as i32 } else { -1 };
            es.jit_ic[ic_idx].off = off;
            es.jit_ic[ic_idx].gc_gen = gc_gen;
            if es.jit_ic[ic_idx].kind == 14 {
                es.jit_ic[ic_idx].obj = -1;
            } else {
                es.jit_ic[ic_idx].obj = o as i32;
                es.jit_ic[ic_idx].prop = p as i32;
                es.jit_ic[ic_idx].kind = 8;
            }
        }
        return true;
    }
    if cls == OC_FUNC || (cls == OC_ARRAY && (key_is_sym(key) || (key != A_LENGTH && str_index(es, key) < 0))) ||
       (cls == OC_NODE && main_world && es.objs[o].b <= 0 && sidx == -1) {
        if cls == OC_FUNC && !fn_mat(es.objs[o].pv) && (key == A_LENGTH || key == A_NAME || key == A_PROTOTYPE) {
            materialize(es, o);
        }
        let p = own_prop(es, o, key);
        if p >= 0 {
            if (es.props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                es.props[p].v = val_u;
                return true;
            }
            return false;
        }
        if !es.objs[o].extensible || private_key(es, key) { return false; }
        let kept_pre = es.kept_any && is_pre;
        let non_idx = key_is_sym(key) || (key != A_LENGTH && str_index(es, key) < 0);
        let non_fn_lazy = key != A_LENGTH && key != A_NAME && key != A_PROTOTYPE;
        var po: i64 = es.objs[o].proto;
        var depth = 0;
        while po >= 0 {
            if kept_pre && es.objs[po].seed_idx == (SEED_KEPT as i32) {
                po = kept_copy(es, po);
                if po < 0 { return false; }
            }
            let pcls = es.objs[po].cls;
            if pcls != OC_PLAIN && !(pcls == OC_ARRAY && non_idx) && !((pcls == OC_NATIVE || pcls == OC_FUNC) && non_fn_lazy) {
                return false;
            }
            if (es.objs[po].absent & key_bit(key)) == 0 && own_prop(es, po, key) >= 0 { return false; }
            po = es.objs[po].proto;
            depth += 1;
            if depth > 16 { return false; }
        }
        let _ = add_prop(es, o, key, val_unpack(val_u), PF_DEFAULT);
        return true;
    }
    return false;
}

recursive fn jit_get_global(es: Es&, ic_idx: i64, world: i64, tmpl: i64) -> u64, bool {
    let name: i64 = es.jit_ic[ic_idx].key;
    let r = world_realm(world);
    let global = es.realms[r].global;
    let is_iso = world_off(world) != 0;
    let iso = if is_iso { world_iso(es, world) } else { -1 };
    let world_key = if is_iso { iso } else { global };
    let no_trap = true;
    let is_pre = clean_side(es, tmpl);
    let lver = jit_lver(es, is_pre);
    if world_key >= 0 && no_trap {
        let ic = es.jit_ic[ic_idx];
        if ic.ver == lver && ic.obj == (world_key as i32) {
            let idx: i64 = ic.prop;
            if ic.kind == 1 {
                let u = es.env_vals[idx];
                if u != PV_TDZ { return u, true; }
            } else if ic.kind == 2 {
                if idx >= (es.objs[world_key].first as i64) && idx <= (es.objs[world_key].last as i64) &&
                   es.props[idx].key == name && (es.props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                    return es.props[idx].v, true;
                }
            } else if ic.kind == 4 {
                if idx >= (es.objs[global].first as i64) && idx <= (es.objs[global].last as i64) &&
                   es.props[idx].key == name && (es.props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                    return es.props[idx].v, true;
                }
            } else if ic.kind == 3 {
                let doc = if r == es.shown { es.doc } else { es.realms[r].doc };
                if doc >= 0 && doc < es.nodes.len && es.nodes[doc].wrap >= 0 {
                    return pv_tag(VK_OBJ, es.nodes[doc].wrap), true;
                }
            }
        }
    }
    if str_eq_ascii(es, name, "%import") || str_eq_ascii(es, name, "%import_source") {
        let hooks = es.realms[r].hooks;
        if hooks >= 0 {
            let slot = own_prop(es, hooks, name);
            if slot < 0 { return PV_UNDEF, throw_not_defined(es, name); }
            return es.props[slot].v, true;
        }
    }
    let declared = world_declares(es, world, name);
    let wp = if iso >= 0 && !declared { own_prop(es, iso, name) } else { -1 };
    if wp >= 0 {
        if (es.props[wp].flags & PF_ACCESSOR) != 0 {
            let v, read = get(es, v_obj(iso), name);
            if !read { return PV_UNDEF, false; }
            return val_pack(v), true;
        }
        if no_trap {
            mark_proto(es, iso);
            es.jit_ic[ic_idx].ver = lver;
            es.jit_ic[ic_idx].obj = iso as i32;
            es.jit_ic[ic_idx].prop = wp as i32;
            es.jit_ic[ic_idx].kind = 2;
        }
        return es.props[wp].v, true;
    }
    let kept = if declared { -1 } else if no_trap { jit_kept_global(es, global, name, is_pre) } else { kept_global(es, global, name) };
    if kept >= 0 {
        let v, read = get_from(es, kept, name, v_obj(global));
        if !read { return PV_UNDEF, false; }
        return val_pack(v), true;
    }
    var gl_slot: i64 = -1;
    if es.global_lex.count > 0 && (is_iso || !is_pre) {
        let gl = es.global_lex.get(lex_key(world, name));
        if gl { gl_slot = gl; }
    }
    if gl_slot >= 0 {
        let u = es.env_vals[gl_slot];
        if u == PV_TDZ { return PV_UNDEF, throw_tdz(es, name); }
        if world_key >= 0 && no_trap {
            if is_iso { mark_proto(es, iso); }
            es.jit_ic[ic_idx].ver = lver;
            es.jit_ic[ic_idx].obj = world_key as i32;
            es.jit_ic[ic_idx].prop = gl_slot as i32;
            es.jit_ic[ic_idx].kind = 1;
        }
        return u, true;
    }
    var p = own_prop(es, global, name);
    if is_iso && p >= 0 && (es.props[p].flags & PF_PAGE) != 0 { p = -1; }
    if p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0 {
        if world_key >= 0 && no_trap {
            mark_proto(es, global);
            if is_iso { mark_proto(es, iso); }
            es.jit_ic[ic_idx].ver = lver;
            es.jit_ic[ic_idx].obj = world_key as i32;
            es.jit_ic[ic_idx].prop = p as i32;
            es.jit_ic[ic_idx].kind = if is_iso { 4 } else { 2 };
        }
        return es.props[p].v, true;
    }
    if p >= 0 && (es.props[p].flags & PF_ACCESSOR) != 0 && name == es.dom_document && es.dom_doc_getter >= 0 {
        let doc = if r == es.shown { es.doc } else { es.realms[r].doc };
        if doc >= 0 && doc < es.nodes.len {
            let dw: i64 = es.nodes[doc].wrap;
            let g = es.accessors[prop_access(es.props[p])].getter;
            if dw >= 0 && g >= 0 && es.objs[g].cls == OC_FUNC && es.objs[g].a == es.dom_doc_getter as i64 && world_realm(fn_world(es.objs[g].pv)) == r {
                mark_proto(es, global);
                if world_key >= 0 && no_trap {
                    if is_iso { mark_proto(es, iso); }
                    es.jit_ic[ic_idx].ver = lver;
                    es.jit_ic[ic_idx].obj = world_key as i32;
                    es.jit_ic[ic_idx].prop = p as i32;
                    es.jit_ic[ic_idx].kind = 3;
                }
                return pv_tag(VK_OBJ, dw as i32), true;
            }
        }
    }
    let found, ok2 = has_property(es, global, name);
    if !ok2 { return PV_UNDEF, false; }
    if !found { return PV_UNDEF, throw_not_defined(es, name); }
    let v, ok3 = get_from(es, global, name, v_obj(global));
    if !ok3 { return PV_UNDEF, false; }
    return val_pack(v), true;
}

fn jit_get_fn_for_call(es: Es&, f: i64) -> i64 {
    let t = es.objs[f].a;
    let tf: i64 = es.tmpls[t].flags;
    if (tf & (TF_CTOR | TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS)) != 0 { return -1; }
    if t >= es.jit_tmpl_state.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    let st = es.jit_tmpl_state[t] as i64;
    if st >= JIT_FN_BASE { return st - JIT_FN_BASE; }
    if st < 0 { return -1; }
    let next = st + 1;
    if next < JIT_WARM {
        es.jit_tmpl_state[t] = next as i32;
        return -1;
    }
    let fn_id = jit_compile(es, t);
    if fn_id < 0 { es.jit_tmpl_state[t] = -1; return -1; }
    es.jit_tmpl_state[t] = (JIT_FN_BASE + fn_id) as i32;
    return fn_id;
}

fn jit_get_fn_for_new_inner(es: Es&, f: i64) -> i64 {
    let t = es.objs[f].a;
    let tf: i64 = es.tmpls[t].flags;
    if (tf & (TF_GEN | TF_ASYNC | TF_HAS_FIELDS)) != 0 { return -1; }
    if t >= es.jit_tmpl_state.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    let st = es.jit_tmpl_state[t] as i64;
    if st >= JIT_FN_BASE { return st - JIT_FN_BASE; }
    if st < 0 { return -1; }
    let next = st + 1;
    if next < JIT_WARM {
        es.jit_tmpl_state[t] = next as i32;
        return -1;
    }
    let fn_id = jit_compile(es, t);
    if fn_id < 0 { es.jit_tmpl_state[t] = -1; return -1; }
    es.jit_tmpl_state[t] = (JIT_FN_BASE + fn_id) as i32;
    return fn_id;
}

fn jit_get_fn_for_new(es: Es&, f: i64) -> i64 {
    let fn_id = jit_get_fn_for_new_inner(es, f);
    if fn_id >= 0 && ((es.jit_fns[fn_id].flags & (TF_DERIVED as u16)) != 0 ||
                      (es.jit_fns[fn_id].flags & (JF_HAS_REST | JF_OWN_ENV)) == JF_HAS_REST) { return -1; }
    return fn_id;
}

fn jit_make_arguments(es: Es&, f: i64, fw: i64, t: i64, argc: i64, arg_base_stack: i64, arg_ptr_regs: i64, a0_u: u64, a1_u: u64) -> u64 {
    let r = world_realm(fw);
    let a = obj_new(es, intrinsic_in(es, r, P_OBJECT), OC_ARGUMENTS);
    el_reserve(es, a, argc);
    let s: i64 = es.objs[a].el_start;
    if arg_base_stack >= 0 {
        for i in argc { es.els[s + i] = val_pack(es.stack[arg_base_stack + i]); }
    } else if arg_ptr_regs >= 0 {
        for i in argc { es.els[s + i] = es.jit_regs[arg_ptr_regs + i]; }
    } else {
        if argc >= 1 { es.els[s] = a0_u; }
        if argc >= 2 { es.els[s + 1] = a1_u; }
    }
    es.objs[a].el_len = argc as u32;
    add_prop(es, a, A_LENGTH, v_int(argc), PF_HIDDEN);
    add_prop(es, a, key_sym(SYM_ITERATOR), v_obj(intrinsic_in(es, r, P_ARRAY_VALUES)), PF_HIDDEN);
    let tflags: i64 = es.tmpls[t].flags;
    if (tflags & (TF_STRICT | TF_SIMPLE_PARAMS)) == TF_SIMPLE_PARAMS {
        add_prop(es, a, A_CALLEE, v_obj(f), PF_HIDDEN);
    } else {
        let poison = intrinsic_in(es, r, P_THROW_TYPE_ERROR);
        put_accessor(es, a, A_CALLEE, poison, poison, 0);
    }
    return pv_tag(VK_OBJ, a as i32);
}

fn jit_make_rest_array(es: Es&, fw: i64, rest_idx: i64, argc: i64, arg_stack: i64, arg_regs: i64, a0_u: u64, a1_u: u64) -> u64 {
    let a = obj_new_in(es, world_realm(fw), intrinsic_in(es, world_realm(fw), P_ARRAY), OC_ARRAY);
    if argc > rest_idx {
        let cnt = argc - rest_idx;
        el_reserve(es, a, cnt);
        let s: i64 = es.objs[a].el_start;
        if arg_stack >= 0 {
            for k in cnt { es.els[s + k] = val_pack(es.stack[arg_stack + rest_idx + k]); }
        } else if arg_regs >= 0 {
            for k in cnt { es.els[s + k] = es.jit_regs[arg_regs + rest_idx + k]; }
        } else {
            for k in cnt {
                let ai = rest_idx + k;
                es.els[s + k] = if ai == 0 { a0_u } else { a1_u };
            }
        }
        es.objs[a].el_len = cnt as u32;
    }
    return pv_tag(VK_OBJ, a as i32);
}

fn jit_init_own_env(
    es: Es&, f: i64, fw: i64, cfn: JFn, c_outer: i64, c_this: u64, nt_u: u64,
    argc: i64, child_rbase: i64, arg_stack: i64, arg_regs: i64, a0_u: u64, a1_u: u64
) -> i64 {
    let ctm = es.tmpls[cfn.tmpl];
    let orig_nslots: i64 = ctm.nslots;
    let args_u = if ctm.args_slot >= 0 { jit_make_arguments(es, f, fw, cfn.tmpl as i64, argc, arg_stack, arg_regs, a0_u, a1_u) } else { PV_UNDEF };
    let fn_env = env_new(es, c_outer, orig_nslots);
    let estart: i64 = es.envs[fn_env].start;
    if cfn.this_slot >= 0 { es.env_vals[estart + (cfn.this_slot as i64)] = c_this; }
    if nt_u != PV_UNDEF && ctm.newtarget_slot >= 0 { es.env_vals[estart + (ctm.newtarget_slot as i64)] = nt_u; }
    if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.env_vals[estart + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
    if ctm.func_slot >= 0 { es.env_vals[estart + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
    if ctm.args_slot >= 0 { es.env_vals[estart + (ctm.args_slot as i64)] = args_u; }
    if cfn.self_slot >= 0 { es.env_vals[estart + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
    if cfn.param_start >= 0 {
        let ps: i64 = cfn.param_start;
        let nc = min(argc, cfn.nparams as i64);
        if ps < orig_nslots {
            if arg_stack >= 0 { for k in nc { es.env_vals[estart + ps + k] = val_pack(es.stack[arg_stack + k]); } }
            else if arg_regs >= 0 { for k in nc { es.env_vals[estart + ps + k] = es.jit_regs[arg_regs + k]; } }
            else { if nc >= 1 { es.env_vals[estart + ps] = a0_u; } if nc >= 2 { es.env_vals[estart + ps + 1] = a1_u; } }
        } else {
            if arg_stack >= 0 { for k in nc { es.jit_regs[child_rbase + ps + k] = val_pack(es.stack[arg_stack + k]); } }
            else if arg_regs >= 0 { for k in nc { es.jit_regs[child_rbase + ps + k] = es.jit_regs[arg_regs + k]; } }
            else { if nc >= 1 { es.jit_regs[child_rbase + ps] = a0_u; } if nc >= 2 { es.jit_regs[child_rbase + ps + 1] = a1_u; } }
        }
    }
    if (cfn.flags & JF_HAS_REST) != 0 {
        let rm = es.jit_ic[cfn.ic_len];
        es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, argc, arg_stack, arg_regs, a0_u, a1_u);
    }
    return fn_env;
}

fn jit_tag_atom(es: Es&, idx: i64) -> i64 {
    if jit_tag_gen != jit_g_gc_gen {
        for k in 10 { jit_tag_atoms[k] = -1; }
        jit_tag_gen = jit_g_gc_gen;
    }
    if jit_tag_atoms[idx] >= 0 { return jit_tag_atoms[idx] as i64; }
    var a: i64 = -1;
    match idx {
        0 => { a = atom(es, "[object Undefined]"); },
        1 => { a = atom(es, "[object Null]"); },
        2 => { a = atom(es, "[object Object]"); },
        3 => { a = atom(es, "[object Array]"); },
        4 => { a = atom(es, "[object Function]"); },
        5 => { a = atom(es, "[object String]"); },
        6 => { a = atom(es, "[object Number]"); },
        7 => { a = atom(es, "[object Boolean]"); },
        8 => { a = atom(es, "[object RegExp]"); },
        _ => { a = atom(es, "[object Date]"); },
    }
    jit_tag_atoms[idx] = a as i32;
    return a;
}

fn jit_ensure_regs(es: Es&, need: i64) {
    if need > es.jit_regs.len {
        let cap = max(need + 512, es.jit_regs.len * 2);
        es.jit_regs.resize(cap, PV_UNDEF);
    }
    if es.jit_ret_stack.len < 512 { es.jit_ret_stack.resize(512, 0); }
}

fn jit_arr_species_ok(es: Es&, ap: i64, f_realm: i64, cur_is_pre: bool) -> bool {
    if es.kept_any && cur_is_pre && es.objs[ap].seed_idx == (SEED_KEPT as i32) { return false; }
    let ctor_p = own_prop(es, ap, A_CONSTRUCTOR);
    if ctor_p < 0 || (es.props[ctor_p].flags & PF_ACCESSOR) != 0 { return false; }
    let cv = es.props[ctor_p].v;
    if cv < PV_TAG || ((cv >> 32) & 0xFFFF) != VK_OBJ { return false; }
    let c_o: i64 = pv_r(cv);
    if es.kept_any && cur_is_pre && es.objs[c_o].seed_idx == (SEED_KEPT as i32) { return false; }
    if es.objs[c_o].cls != OC_NATIVE || es.objs[c_o].a != 300 { return false; }
    if c_o != intrinsic_in(es, f_realm, C_ARRAY) { return true; }
    let sp_p = own_prop(es, c_o, key_sym(SYM_SPECIES));
    if sp_p < 0 || (es.props[sp_p].flags & PF_ACCESSOR) == 0 { return false; }
    let sg: i64 = es.accessors[prop_access(es.props[sp_p])].getter;
    return sg >= 0 && es.objs[sg].cls == OC_NATIVE && es.objs[sg].a == 870;
}

// A built-in works in its own realm, also when compiled code of another one calls it: what it makes
// has that realm's prototypes. native_call() says so for the interpreter.
recursive fn jit_try_native_fast(
    es: Es&, f: i64, nid: i64, recv_u: u64, a0_in: u64, a1_in: u64, arg_base: i64, argc: i64, cur_world: i64, is_pre: bool, in_trap: bool
) -> u64, bool, bool {
    if es.realms.len < 2 || nid >= 1400 { return jit_native_fast(es, f, nid, recv_u, a0_in, a1_in, arg_base, argc, cur_world, is_pre, in_trap); }
    let old_r = es.builtin_realm;
    let old_fp = es.builtin_fp;
    es.builtin_realm = if child_builtin(es.objs[f]) { world_realm(pv_r(es.objs[f].pv)) } else { 0 };
    es.builtin_fp = es.fp;
    let u, handled, ok = jit_native_fast(es, f, nid, recv_u, a0_in, a1_in, arg_base, argc, cur_world, is_pre, in_trap);
    es.builtin_fp = old_fp;
    es.builtin_realm = old_r;
    return u, handled, ok;
}
recursive fn jit_native_fast(
    es: Es&, f: i64, nid: i64, recv_u: u64, a0_in: u64, a1_in: u64, arg_base: i64, argc: i64, cur_world: i64, is_pre: bool, in_trap: bool
) -> u64, bool, bool {
    let a0_u = if argc >= 1 { if arg_base >= 0 { es.jit_regs[arg_base] } else { a0_in } } else { PV_UNDEF };
    let a1_u = if argc >= 2 { if arg_base >= 0 { es.jit_regs[arg_base + 1] } else { a1_in } } else { PV_UNDEF };
    if nid >= 1400 {
        if nid == 1604 { // $.clockTicks()
            let rv, ok = native_host(es, 1604, f, v_undef(), 0, 0, false, v_undef());
            return val_pack(rv), true, ok;
        }
        if nid <= 1410 && argc >= 1 {
            if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ {
                let o: i64 = pv_r(a0_u);
                if es.objs[o].cls == OC_NODE {
                    let n = es.objs[o].a;
                    if n >= 0 && n < es.nodes.len {
                        match nid {
                            1402 => { return val_pack_num((es.nodes[n].kind as i64) as f64), true, true; },
                            1403 => {
                                let nm: i64 = es.nodes[n].name;
                                if nm >= 0 { return pv_tag(VK_STR, nm as i32), true, true; }
                            },
                            1404 => { return val_pack_num((es.nodes[n].ns as i64) as f64), true, true; },
                            1405 => {
                                let t: i64 = es.nodes[n].parent;
                                if t < 0 { return PV_NULL, true, true; }
                                if es.nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, es.nodes[t].wrap), true, true; }
                            },
                            1406 => {
                                let t: i64 = es.nodes[n].first;
                                if t < 0 { return PV_NULL, true, true; }
                                if es.nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, es.nodes[t].wrap), true, true; }
                            },
                            1407 => {
                                let t: i64 = es.nodes[n].last;
                                if t < 0 { return PV_NULL, true, true; }
                                if es.nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, es.nodes[t].wrap), true, true; }
                            },
                            1408 => {
                                let t: i64 = es.nodes[n].next;
                                if t < 0 { return PV_NULL, true, true; }
                                if es.nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, es.nodes[t].wrap), true, true; }
                            },
                            1409 => {
                                let t: i64 = es.nodes[n].prev;
                                if t < 0 { return PV_NULL, true, true; }
                                if es.nodes[t].wrap >= 0 { return pv_tag(VK_OBJ, es.nodes[t].wrap), true, true; }
                            },
                            1410 => {
                                if (es.nodes[n].kind as i64) == NK_DOCTYPE { return PV_NULL, true, true; }
                                let d: i64 = es.nodes[n].data;
                                return (if d < 0 { PV_NULL } else { pv_tag(VK_STR, d as i32) }), true, true;
                            },
                            _ => {},
                        }
                    }
                }
            }
            return PV_UNDEF, false, true;
        }
        if nid == 1414 && argc >= 2 {
            if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ &&
               a1_u >= PV_TAG && ((a1_u >> 32) & 0xFFFF) == VK_STR {
                let o: i64 = pv_r(a0_u);
                if es.objs[o].cls == OC_NODE {
                    let n = es.objs[o].a;
                    if n >= 0 && n < es.nodes.len {
                        var at: i64 = es.nodes[n].attr;
                        if at < 0 { return PV_NULL, true, true; }
                        let sid: i64 = pv_r(a1_u);
                        var nm: i64 = es.strs[sid].atom;
                        if nm < 0 { nm = intern(es, sid); }
                        if argc > 2 {
                            while at >= 0 {
                                if es.attrs[at].ns == 0 && (es.attrs[at].name as i64) == nm {
                                    let v: i64 = es.attrs[at].val;
                                    return (if v < 0 { PV_NULL } else { pv_tag(VK_STR, v as i32) }), true, true;
                                }
                                at = es.attrs[at].next as i64;
                            }
                        } else {
                            while at >= 0 {
                                if (es.attrs[at].name as i64) == nm {
                                    let v: i64 = es.attrs[at].val;
                                    return (if v < 0 { PV_NULL } else { pv_tag(VK_STR, v as i32) }), true, true;
                                }
                                at = es.attrs[at].next as i64;
                            }
                        }
                        return PV_NULL, true, true;
                    }
                }
            }
            return PV_UNDEF, false, true;
        }
        if nid == 1420 && argc >= 2 {
            if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ {
                let o1: i64 = pv_r(a0_u);
                if es.objs[o1].cls == OC_NODE {
                    let n1 = es.objs[o1].a;
                    if n1 >= 0 && n1 < es.nodes.len {
                        if a1_u < PV_TAG || ((a1_u >> 32) & 0xFFFF) != VK_OBJ { return PV_FALSE, true, true; }
                        let o2: i64 = pv_r(a1_u);
                        if es.objs[o2].cls != OC_NODE { return PV_FALSE, true, true; }
                        var c = es.objs[o2].a;
                        while c >= 0 {
                            if c == n1 { return PV_TRUE, true, true; }
                            c = es.nodes[c].parent as i64;
                        }
                        return PV_FALSE, true, true;
                    }
                }
            }
            return PV_UNDEF, false, true;
        }
        if nid == 1429 && argc >= 1 {
            if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ {
                let o: i64 = pv_r(a0_u);
                if es.objs[o].cls == OC_NODE {
                    var r = es.objs[o].a;
                    if r >= 0 && r < es.nodes.len {
                        loop {
                            while es.nodes[r].parent >= 0 { r = es.nodes[r].parent as i64; }
                            let h = nd_host(es, r);
                            if h < 0 { break; }
                            r = h;
                        }
                        return (if (es.nodes[r].kind as i64) == NK_DOCUMENT { PV_TRUE } else { PV_FALSE }), true, true;
                    }
                }
            }
            return PV_UNDEF, false, true;
        }
        if nid == 1430 && argc >= 1 {
            if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ {
                let o: i64 = pv_r(a0_u);
                if es.objs[o].cls == OC_NODE {
                    var r = es.objs[o].a;
                    if r >= 0 && r < es.nodes.len {
                        while es.nodes[r].parent >= 0 { r = es.nodes[r].parent as i64; }
                        if es.nodes[r].wrap >= 0 { return pv_tag(VK_OBJ, es.nodes[r].wrap), true, true; }
                    }
                }
            }
            return PV_UNDEF, false, true;
        }
        if nid == 1438 {
            if argc == 0 { return PV_FALSE, true, true; }
            let is_n = a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(a0_u)].cls == OC_NODE;
            return (if is_n { PV_TRUE } else { PV_FALSE }), true, true;
        }
        if nid == 1480 {
            let v = if a0_u == PV_TRUE { es.element_ver } else { es.dom_ver };
            return val_pack_num(v as f64), true, true;
        }
        if nid == 1577 {
            let r = world_realm(cur_world);
            if a0_u < PV_TAG {
                let x = binary::f64_of_bits(a0_u);
                if x == 3.0 { return (if es.cq_used { PV_TRUE } else { PV_FALSE }), true, true; }
                if x == 4.0 { return val_pack_num(laid_version(es) as f64), true, true; }
                if x == 1.0 || x == 2.0 {
                    let moved = if x == 2.0 { es.scroll_seq } else { 0 };
                    return val_pack_num((max(es.render_all, es.render_tree) + moved) as f64), true, true;
                }
                if x == 0.0 && r >= 0 && r < es.realms.len {
                    return val_pack_num(max(es.render_all, es.realms[r].render_ver) as f64), true, true;
                }
            } else if (a0_u == PV_UNDEF || a0_u == PV_FALSE || a0_u == PV_NULL) && r >= 0 && r < es.realms.len {
                return val_pack_num(max(es.render_all, es.realms[r].render_ver) as f64), true, true;
            }
            return PV_UNDEF, false, true;
        }
        if nid == 1585 && argc >= 1 {
            if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR {
                let sid: i64 = pv_r(a0_u);
                let s = es.strs[sid];
                var first_up: i64 = -1;
                for i in s.len {
                    let c = es.units[s.start + i];
                    if c >= 65 && c <= 90 { first_up = i; break; }
                }
                if first_up < 0 { return a0_u, true, true; }
                if !text_fits(es, s.len) { return PV_UNDEF, false, true; }
                let st = es.units.len;
                es.units.resize(st + s.len, 0);
                for i in s.len {
                    let c = es.units[s.start + i];
                    es.units[st + i] = if c >= 65 && c <= 90 { (c + 32) as! u16 } else { c };
                }
                return pv_tag(VK_STR, js_tail(es, st) as i32), true, true;
            }
            return PV_UNDEF, false, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid == 952 && argc >= 1 &&
       recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ &&
       a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR { // RegExp.prototype.test (multi-realm zero-sync!)
        let re: i64 = pv_r(recv_u);
        if es.objs[re].cls == OC_REGEXP && es.objs[re].count == 1 {
            let bits = es.objs[re].b;
            let gy = (bits & (RE_GLOBAL | RE_STICKY)) != 0;
            let re_seed_ok = es.objs[re].seed_idx < 0 ||
                             (!gy && es.objs[re].seed_idx == (SEED_KEPT as i32) && !(es.kept_any && is_pre));
            let p: i64 = es.objs[re].first;
            let rp: i64 = es.objs[re].proto;
            if re_seed_ok && p >= 0 && rp >= 0 && es.objs[rp].cls == OC_PLAIN &&
               es.props[p].key == (A_LAST_INDEX as i32) &&
               (es.props[p].flags & (PF_ACCESSOR | PF_DELETED)) == 0 && es.props[p].v < PV_TAG &&
               !(es.kept_any && is_pre && es.objs[rp].seed_idx == (SEED_KEPT as i32)) {
                if jit_exec_gen != jit_g_gc_gen {
                    jit_exec_atom = -1;
                    jit_comma_atom = -1;
                    jit_exec_gen = jit_g_gc_gen;
                }
                if jit_exec_atom < 0 || (jit_exec_atom as i64) >= es.strs.len || !str_eq_ascii(es, jit_exec_atom as i64, "exec") {
                    jit_exec_atom = atom(es, "exec") as i32;
                }
                let exec_at: i64 = jit_exec_atom as i64;
                let rslot = rp & 63;
                var ep: i64 = -1;
                if jit_re_pver[rslot] == es.proto_ver && (jit_re_proto[rslot] as i64) == rp {
                    ep = jit_re_exec[rslot] as i64;
                } else {
                    let e0 = own_prop(es, rp, exec_at);
                    if e0 >= 0 && (es.props[e0].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                        mark_proto(es, rp);
                        jit_re_pver[rslot] = es.proto_ver;
                        jit_re_proto[rslot] = rp as i32;
                        jit_re_exec[rslot] = e0 as i32;
                        ep = e0;
                    }
                }
                if ep >= 0 && ep < es.props.len && es.props[ep].key == (exec_at as i32) &&
                   (es.props[ep].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                    let ev = es.props[ep].v;
                    if ev >= PV_TAG && ((ev >> 32) & 0xFFFF) == VK_OBJ &&
                       es.objs[pv_r(ev)].cls == OC_NATIVE && es.objs[pv_r(ev)].a == 951 {
                        if !gy || (es.props[p].flags & PF_WRITE) != 0 {
                            var li: i64 = 0;
                            if gy {
                                let lf = binary::f64_of_bits(es.props[p].v);
                                if lf == lf && lf > 0.0 {
                                    li = if lf >= 9007199254740991.0 { 9007199254740991 } else { trunc_f(lf) as! i64 };
                                }
                            }
                            let sid: i64 = pv_r(a0_u);
                            if li > es.strs[sid].len {
                                if gy { es.props[p].v = binary::bits_of_f64(0.0); }
                                return PV_FALSE, true, true;
                            }
                            let m = re_exec_at(es, re_prog(es, re), sid, li, (bits & RE_STICKY) != 0);
                            if m != RE_NO_ROOM {
                                if m < 0 {
                                    if gy { es.props[p].v = binary::bits_of_f64(0.0); }
                                    return PV_FALSE, true, true;
                                }
                                if gy { es.props[p].v = val_pack_num(es.re_caps[1] as f64); }
                                return PV_TRUE, true, true;
                            }
                        }
                    }
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if ((nid >= 954 && nid <= 962) || nid == 970) &&
       recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ { // RegExp.prototype.{source, flags, global, ...}
        let re: i64 = pv_r(recv_u);
        if nid == 955 {
            if regexp_flags_getters_intact(es, re) {
                return pv_tag(VK_STR, re_flags_string(es, es.objs[re].b) as i32), true, true;
            }
            return PV_UNDEF, false, true;
        }
        if es.objs[re].cls == OC_REGEXP && !(es.kept_any && is_pre && es.objs[re].seed_idx == (SEED_KEPT as i32)) {
            if nid == 954 {
                let id = regexp_source_escaped(es, es.objs[re].a);
                if id < 0 { return PV_UNDEF, false, true; }
                return pv_tag(VK_STR, id as i32), true, true;
            }
            let bits = es.objs[re].b;
            var bit: i64 = 0;
            if nid == 956 { bit = RE_GLOBAL; }
            else if nid == 957 { bit = RE_ICASE; }
            else if nid == 958 { bit = RE_MULTI; }
            else if nid == 959 { bit = RE_STICKY; }
            else if nid == 960 { bit = RE_UNICODE; }
            else if nid == 961 { bit = RE_DOTALL; }
            else if nid == 962 { bit = RE_INDICES; }
            else { bit = RE_VSETS; }
            return (if (bits & bit) != 0 { PV_TRUE } else { PV_FALSE }), true, true;
        }
        let f_realm = if child_builtin(es.objs[f]) { world_realm(pv_r(es.objs[f].pv)) } else { 0 };
        if nid != 954 && re == intrinsic_in(es, f_realm, P_REGEXP) {
            return PV_UNDEF, true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid == 101 && argc >= 1 && a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ { // Object.keys (plain fast path)
        let o: i64 = pv_r(a0_u);
        if es.objs[o].cls == OC_PLAIN && es.objs[o].seed_idx < 0 && !es.objs[o].indexed && es.objs[o].el_len == 0 &&
           !(es.kept_any && is_pre && es.objs[o].seed_idx == (SEED_KEPT as i32)) {
            let cnt: i64 = es.objs[o].count;
            var ok_order = true;
            var n_enum: i64 = 0;
            var p: i64 = es.objs[o].first;
            while p >= 0 {
                let fl = es.props[p].flags;
                if (fl & (PF_ENUM | PF_DELETED)) == PF_ENUM {
                    let k: i64 = es.props[p].key as i64;
                    if !key_is_sym(k) {
                        let ks = es.strs[k];
                        if ks.len > 0 {
                            let c0 = es.units[ks.start];
                            if c0 >= '0' && c0 <= '9' && str_index(es, k) >= 0 { ok_order = false; break; }
                        }
                        n_enum += 1;
                    }
                }
                p = es.props[p].next as i64;
            }
            if ok_order {
                let realm = if child_builtin(es.objs[f]) { world_realm(pv_r(es.objs[f].pv)) } else { 0 };
                let out = obj_new_in(es, realm, intrinsic_in(es, realm, P_ARRAY), OC_ARRAY);
                if n_enum > 0 {
                    el_reserve(es, out, n_enum);
                    let out_s: i64 = es.objs[out].el_start;
                    var wi: i64 = 0;
                    p = es.objs[o].first;
                    while p >= 0 {
                        let fl = es.props[p].flags;
                        if (fl & (PF_ENUM | PF_DELETED)) == PF_ENUM {
                            let k: i64 = es.props[p].key as i64;
                            if !key_is_sym(k) {
                                es.els[out_s + wi] = pv_tag(VK_STR, k as i32);
                                wi += 1;
                            }
                        }
                        p = es.props[p].next as i64;
                    }
                    es.objs[out].el_len = wi as u32;
                }
                return pv_tag(VK_OBJ, out as i32), true, true;
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 104 && argc >= 1 && a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ { // Object.assign (plain fast path, works in child realms & when kept_any!)
        let t: i64 = pv_r(a0_u);
        if es.objs[t].cls == OC_PLAIN && es.objs[t].seed_idx == -1 && es.objs[t].extensible {
            let tpo: i64 = es.objs[t].proto;
            let tpo_view = if tpo >= 0 && es.kept_any && is_pre && es.objs[tpo].seed_idx == (SEED_KEPT as i32) { kept_copy(es, tpo) } else { tpo };
            let tproto_ok = tpo < 0 || (tpo_view >= 0 && es.objs[tpo_view].cls == OC_PLAIN && es.objs[tpo_view].proto < 0);
            if tproto_ok && (argc <= 2 || arg_base >= 0) {
                var all_ok = true;
                for i in 1..argc {
                    let su = if arg_base >= 0 { es.jit_regs[arg_base + i] } else { a1_u };
                    if su == PV_UNDEF || su == PV_NULL { continue; }
                    if su < PV_TAG || ((su >> 32) & 0xFFFF) != VK_OBJ { all_ok = false; break; }
                    let so: i64 = pv_r(su);
                    if es.objs[so].cls != OC_PLAIN || es.objs[so].seed_idx >= 0 || es.objs[so].indexed || es.objs[so].el_len != 0 || (es.objs[so].count as i64) > 64 {
                        all_ok = false; break;
                    }
                    var sp: i64 = es.objs[so].first;
                    while sp >= 0 {
                        let sfl = es.props[sp].flags;
                        if (sfl & (PF_ENUM | PF_DELETED)) == PF_ENUM {
                            if (sfl & PF_ACCESSOR) != 0 { all_ok = false; break; }
                            let sk: i64 = es.props[sp].key as i64;
                            if private_key(es, sk) { sp = es.props[sp].next as i64; continue; }
                            if key_is_sym(sk) { all_ok = false; break; }
                            let ks = es.strs[sk];
                            if ks.len > 0 {
                                let c0 = es.units[ks.start];
                                if c0 >= '0' && c0 <= '9' && str_index(es, sk) >= 0 { all_ok = false; break; }
                            }
                            let kbit = key_bit(sk);
                            var has_own = false;
                            if es.objs[t].count > 0 && (es.objs[t].absent & kbit) == 0 {
                                let tp = own_prop(es, t, sk);
                                if tp >= 0 {
                                    has_own = true;
                                    if (es.props[tp].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) != PF_WRITE {
                                        all_ok = false; break;
                                    }
                                }
                            }
                            if !has_own && tpo_view >= 0 && (es.objs[tpo_view].absent & kbit) == 0 {
                                let pp = own_prop(es, tpo_view, sk);
                                if pp >= 0 && (es.props[pp].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) != PF_WRITE {
                                    all_ok = false; break;
                                }
                            }
                        }
                        sp = es.props[sp].next as i64;
                    }
                    if !all_ok { break; }
                }
                if all_ok {
                    var wrote = false;
                    for i in 1..argc {
                        let su = if arg_base >= 0 { es.jit_regs[arg_base + i] } else { a1_u };
                        if su == PV_UNDEF || su == PV_NULL { continue; }
                        let so: i64 = pv_r(su);
                        let t_empty = es.objs[t].count == 0;
                        var sp: i64 = es.objs[so].first;
                        while sp >= 0 {
                            let sfl = es.props[sp].flags;
                            if (sfl & (PF_ENUM | PF_DELETED)) == PF_ENUM {
                                let sk: i64 = es.props[sp].key as i64;
                                if !private_key(es, sk) {
                                    let sv = es.props[sp].v;
                                    if t_empty {
                                        let _ = add_prop(es, t, sk, val_unpack(sv), PF_DEFAULT);
                                    } else {
                                        let tp = if (es.objs[t].absent & key_bit(sk)) != 0 { -1 } else { own_prop(es, t, sk) };
                                        if tp >= 0 { es.props[tp].v = sv; }
                                        else { let _ = add_prop(es, t, sk, val_unpack(sv), PF_DEFAULT); }
                                    }
                                    wrote = true;
                                }
                            }
                            sp = es.props[sp].next as i64;
                        }
                    }
                    if wrote { proto_touch(es, t); }
                    return a0_u, true, true;
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 106 && argc >= 3 && arg_base >= 0 &&
       a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ && a1_u >= PV_TAG { // Object.defineProperty (plain/func/node extensible + data/accessor desc)
        let o: i64 = pv_r(a0_u);
        let a2_u = es.jit_regs[arg_base + 2];
        let ocls106 = es.objs[o].cls;
        if (ocls106 == OC_PLAIN || ocls106 == OC_FUNC || (ocls106 == OC_NODE && es.objs[o].b <= 0 && world_off(cur_world) == 0)) &&
           es.objs[o].seed_idx == -1 && es.objs[o].extensible &&
           a2_u >= PV_TAG && ((a2_u >> 32) & 0xFFFF) == VK_OBJ {
            let desc_o: i64 = pv_r(a2_u);
            if es.objs[desc_o].cls == OC_PLAIN &&
               (es.objs[desc_o].seed_idx < 0 || (es.objs[desc_o].seed_idx == (SEED_KEPT as i32) && !(es.kept_any && is_pre))) &&
               (es.objs[desc_o].count as i64) <= 6 {
                let dpo: i64 = es.objs[desc_o].proto;
                var dproto_ok = dpo < 0;
                if !dproto_ok && es.objs[dpo].cls == OC_PLAIN && es.objs[dpo].proto < 0 &&
                   !(es.kept_any && is_pre && es.objs[dpo].seed_idx == (SEED_KEPT as i32)) {
                    let dmask = key_bit(A_ENUMERABLE) | key_bit(A_CONFIGURABLE) | key_bit(A_VALUE) |
                                key_bit(A_WRITABLE) | key_bit(A_GET) | key_bit(A_SET);
                    if (es.objs[dpo].absent & dmask) == dmask {
                        dproto_ok = true;
                    } else {
                        let dslot = dpo & 63;
                        if jit_desc_pver[dslot] == es.proto_ver && (jit_desc_proto[dslot] as i64) == dpo {
                            dproto_ok = jit_desc_ok[dslot];
                        } else {
                            let ok6 = own_prop(es, dpo, A_ENUMERABLE) < 0 && own_prop(es, dpo, A_CONFIGURABLE) < 0 &&
                                      own_prop(es, dpo, A_VALUE) < 0 && own_prop(es, dpo, A_WRITABLE) < 0 &&
                                      own_prop(es, dpo, A_GET) < 0 && own_prop(es, dpo, A_SET) < 0;
                            if ok6 { mark_proto(es, dpo); }
                            jit_desc_pver[dslot] = es.proto_ver;
                            jit_desc_proto[dslot] = dpo as i32;
                            jit_desc_ok[dslot] = ok6;
                            dproto_ok = ok6;
                        }
                    }
                }
                if dproto_ok {
                    var has_e = false; var has_c = false; var has_v = false; var has_w = false;
                    var has_g = false; var has_s = false;
                    var e_b = false; var c_b = false; var w_b = false;
                    var val_u: u64 = PV_UNDEF;
                    var g_obj: i64 = -1;
                    var s_obj: i64 = -1;
                    var desc_ok = true;
                    var dp: i64 = es.objs[desc_o].first;
                    while dp >= 0 {
                        let dpr = es.props[dp];
                        if (dpr.flags & PF_DELETED) == 0 {
                            let dk: i64 = dpr.key as i64;
                            if dk == A_VALUE || dk == A_WRITABLE || dk == A_ENUMERABLE || dk == A_CONFIGURABLE || dk == A_GET || dk == A_SET {
                                if (dpr.flags & PF_ACCESSOR) != 0 { desc_ok = false; break; }
                                if dk == A_VALUE { has_v = true; val_u = dpr.v; }
                                else if dk == A_WRITABLE { has_w = true; w_b = leaf_truthy_u(es, dpr.v); }
                                else if dk == A_ENUMERABLE { has_e = true; e_b = leaf_truthy_u(es, dpr.v); }
                                else if dk == A_CONFIGURABLE { has_c = true; c_b = leaf_truthy_u(es, dpr.v); }
                                else if dk == A_GET {
                                    has_g = true;
                                    if dpr.v != PV_UNDEF {
                                        if dpr.v >= PV_TAG && ((dpr.v >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(dpr.v)].callable {
                                            g_obj = pv_r(dpr.v);
                                        } else { desc_ok = false; break; }
                                    }
                                } else {
                                    has_s = true;
                                    if dpr.v != PV_UNDEF {
                                        if dpr.v >= PV_TAG && ((dpr.v >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(dpr.v)].callable {
                                            s_obj = pv_r(dpr.v);
                                        } else { desc_ok = false; break; }
                                    }
                                }
                            }
                        }
                        dp = dpr.next as i64;
                    }
                    if desc_ok && !((has_g || has_s) && (has_v || has_w)) {
                        let kk = (a1_u >> 32) & 0xFFFF;
                        var kat: i64 = -1;
                        var key_ok = false;
                        if kk == VK_STR {
                            let sid: i64 = pv_r(a1_u);
                            kat = es.strs[sid].atom;
                            if kat < 0 { kat = intern(es, sid); }
                            key_ok = true;
                        } else if kk == VK_SYM {
                            kat = key_sym(pv_r(a1_u));
                            key_ok = !private_key(es, kat);
                        }
                        if key_ok && (ocls106 != OC_FUNC || fn_mat(es.objs[o].pv) || (kat != A_LENGTH && kat != A_NAME && kat != A_PROTOTYPE)) {
                            let p = own_prop(es, o, kat);
                            if has_g || has_s {
                                if p < 0 {
                                    let fl = (if e_b { PF_ENUM } else { 0 }) | (if c_b { PF_CONF } else { 0 });
                                    proto_touch(es, o);
                                    let at = add_prop(es, o, kat, v_undef(), fl);
                                    set_access(es, at, g_obj, s_obj);
                                    es.props[at].flags = (fl | PF_ACCESSOR) as u8;
                                    return a0_u, true, true;
                                }
                                if (es.props[p].flags & PF_CONF) != 0 {
                                    var fl: i64 = (es.props[p].flags as i64) & ~PF_WRITE;
                                    if has_e { fl = if e_b { fl | PF_ENUM } else { fl & ~PF_ENUM }; }
                                    if has_c { fl = if c_b { fl | PF_CONF } else { fl & ~PF_CONF }; }
                                    var ng = g_obj;
                                    var ns = s_obj;
                                    if (es.props[p].flags & PF_ACCESSOR) != 0 {
                                        let pair = es.accessors[prop_access(es.props[p])];
                                        if !has_g { ng = pair.getter; }
                                        if !has_s { ns = pair.setter; }
                                    }
                                    proto_touch(es, o);
                                    set_access(es, p, ng, ns);
                                    es.props[p].flags = (fl | PF_ACCESSOR) as u8;
                                    return a0_u, true, true;
                                }
                            } else if p < 0 {
                                let fl = (if e_b { PF_ENUM } else { 0 }) | (if w_b { PF_WRITE } else { 0 }) | (if c_b { PF_CONF } else { 0 });
                                let _ = add_prop(es, o, kat, val_unpack(if has_v { val_u } else { PV_UNDEF }), fl);
                                return a0_u, true, true;
                            } else if (es.props[p].flags & (PF_CONF | PF_ACCESSOR)) == PF_CONF {
                                var fl: i64 = es.props[p].flags as i64;
                                if has_e { fl = if e_b { fl | PF_ENUM } else { fl & ~PF_ENUM }; }
                                if has_w { fl = if w_b { fl | PF_WRITE } else { fl & ~PF_WRITE }; }
                                if has_c { fl = if c_b { fl | PF_CONF } else { fl & ~PF_CONF }; }
                                proto_touch(es, o);
                                if has_v { es.props[p].v = val_u; }
                                es.props[p].flags = fl as u8;
                                return a0_u, true, true;
                            }
                        }
                    }
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 112 || nid == 114 { // Object.freeze / Object.seal
        if argc == 0 { return PV_UNDEF, true, true; }
        if a0_u < PV_TAG || ((a0_u >> 32) & 0xFFFF) != VK_OBJ { return a0_u, true, true; }
        let o: i64 = pv_r(a0_u);
        let ocls = es.objs[o].cls;
        if (ocls == OC_PLAIN || ocls == OC_ARRAY) && es.objs[o].seed_idx == -1 {
            proto_touch(es, o);
            es.objs[o].extensible = false;
            var p: i64 = es.objs[o].first;
            while p >= 0 {
                if !unseen_key(es, es.props[p].key as i64) {
                    var fl = es.props[p].flags & (~(PF_CONF as u8));
                    if nid == 112 && (fl & (PF_ACCESSOR as u8)) == 0 { fl = fl & (~(PF_WRITE as u8)); }
                    es.props[p].flags = fl;
                }
                p = es.props[p].next as i64;
            }
            if nid == 112 && ocls == OC_ARRAY { es.objs[o].pv = pv_tag(VK_BOOL, 0); }
            return a0_u, true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid == 203 && (argc <= 2 || arg_base >= 0) && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ { // Function.prototype.bind (OC_FUNC / OC_NATIVE / OC_BOUND)
        let fo: i64 = pv_r(recv_u);
        let fcls = es.objs[fo].cls;
        if (fcls == OC_FUNC || fcls == OC_NATIVE || fcls == OC_BOUND) && es.objs[fo].callable &&
           !(es.kept_any && is_pre && es.objs[fo].seed_idx == (SEED_KEPT as i32)) {
            var got_meta = false;
            var len = 0.0;
            var nm: i64 = A_EMPTY;
            if fcls == OC_FUNC && !fn_mat(es.objs[fo].pv) &&
               (es.objs[fo].seed_idx < 0 || es.objs[fo].seed_idx == (SEED_KEPT as i32)) &&
               (es.objs[fo].count == 0 || (own_prop(es, fo, A_LENGTH) < 0 && own_prop(es, fo, A_NAME) < 0)) {
                if fn_pending(es.objs[fo].pv) == 0 {
                    let tm = es.tmpls[es.objs[fo].a];
                    len = (tm.nparams as f64) - ((max(argc - 1, 0)) as f64);
                    if len < 0.0 { len = 0.0; }
                    nm = if tm.name >= 0 { tm.name as i64 } else { A_EMPTY };
                    got_meta = true;
                }
            } else if fcls != OC_FUNC || fn_mat(es.objs[fo].pv) {
                let lp = own_prop(es, fo, A_LENGTH);
                let np = own_prop(es, fo, A_NAME);
                if lp >= 0 && np >= 0 && ((es.props[lp].flags | es.props[np].flags) & PF_ACCESSOR) == 0 {
                    let lvu = es.props[lp].v;
                    if lvu < PV_TAG {
                        len = bound_length(binary::f64_of_bits(lvu), max(argc - 1, 0));
                    }
                    let nvu = es.props[np].v;
                    nm = if nvu >= PV_TAG && ((nvu >> 32) & 0xFFFF) == VK_STR { pv_r(nvu) as i64 } else { A_EMPTY };
                    got_meta = true;
                }
            }
            if got_meta {
                let bind_realm = if child_builtin(es.objs[f]) { world_realm(pv_r(es.objs[f].pv)) } else { 0 };
                let bo = obj_new_in(es, bind_realm, es.objs[fo].proto, OC_BOUND);
                es.objs[bo].a = fo;
                es.objs[bo].callable = true;
                es.objs[bo].ctor = es.objs[fo].ctor;
                let n_el = max(1, argc);
                el_reserve(es, bo, n_el);
                let bs: i64 = es.objs[bo].el_start;
                es.els[bs] = if argc >= 1 { a0_u } else { PV_UNDEF };
                if arg_base >= 0 {
                    for i in 1..argc { es.els[bs + i] = es.jit_regs[arg_base + i]; }
                } else if argc >= 2 {
                    es.els[bs + 1] = a1_u;
                }
                es.objs[bo].el_len = n_el as u32;
                es.objs[bo].pv = pv_tag(1, 0);
                add_prop(es, bo, A_LENGTH, v_num(len), PF_CONF);
                var bname: i64 = 0;
                if nm == A_EMPTY || es.strs[nm].len == 0 {
                    if es.bound_empty_atom < 0 { es.bound_empty_atom = atom(es, "bound ") as i32; }
                    bname = es.bound_empty_atom;
                } else {
                    es.ubuf.clear();
                    push_ascii(es.ubuf, "bound ");
                    for u in str_units(es, nm) { es.ubuf.push(u); }
                    bname = atom_units(es, es.ubuf[..]);
                }
                add_prop(es, bo, A_NAME, v_str(bname), PF_CONF);
                return pv_tag(VK_OBJ, bo as i32), true, true;
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 1104 && argc >= 2 && (argc < 3 || arg_base >= 0) &&
       a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ { // Reflect.get (proxy style, NODE_DOC, dense array index, plain own/proto + host_leaf!)
        let o0: i64 = pv_r(a0_u);
        let kept_pre = !in_trap && es.kept_any && is_pre;
        if a1_u < PV_TAG {
            if es.objs[o0].cls == OC_ARRAY && !(kept_pre && es.objs[o0].seed_idx == (SEED_KEPT as i32)) {
                let idx = f64_to_index(binary::f64_of_bits(a1_u));
                if idx >= 0 {
                    if idx < es.objs[o0].el_len {
                        let ev = el_get(es, o0, idx);
                        if ev.k != VK_HOLE { return val_pack(ev), true, true; }
                    }
                    if es.objs[o0].count == 0 && es.objs[o0].seed_idx < 0 {
                        let ap: i64 = es.objs[o0].proto;
                        let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm } else { -1 };
                        if ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) &&
                           jit_realm_arr_plain(es, r_ao) {
                            return PV_UNDEF, true, true;
                        }
                    }
                }
            }
            return PV_UNDEF, false, true;
        }
        let kk = (a1_u >> 32) & 0xFFFF;
        var kat: i64 = -1;
        var key_ok = false;
        if kk == VK_STR {
            let sid: i64 = pv_r(a1_u);
            kat = es.strs[sid].atom;
            if kat < 0 { kat = intern(es, sid); }
            key_ok = true;
        } else if kk == VK_SYM {
            kat = key_sym(pv_r(a1_u));
            key_ok = true;
        }
        if key_ok {
            let o0_cls = es.objs[o0].cls;
            if o0_cls == OC_PROXY {
                if es.dom_watch >= 0 && world_off(cur_world) == 0 && !es.kept_any && !key_is_sym(kat) &&
                   (argc < 3 || es.jit_regs[arg_base + 2] == a0_u) {
                    let sv, known = host_style_get(es, o0, kat);
                    if known { return val_pack(sv), true, true; }
                }
                return PV_UNDEF, false, true;
            }
            if o0_cls == OC_PLAIN && !(kept_pre && es.objs[o0].seed_idx == (SEED_KEPT as i32)) {
                let p0 = if (es.objs[o0].absent & key_bit(kat)) != 0 { -1 } else { own_prop(es, o0, kat) };
                if p0 >= 0 && (es.props[p0].flags & PF_ACCESSOR) == 0 { return es.props[p0].v, true, true; }
            }
            if o0_cls == OC_ARRAY && !key_is_sym(kat) && !(kept_pre && es.objs[o0].seed_idx == (SEED_KEPT as i32)) {
                if kat == A_LENGTH { return val_pack_num(es.objs[o0].el_len), true, true; }
                let idx = str_index(es, kat);
                if idx >= 0 {
                    if idx < es.objs[o0].el_len {
                        let ev = el_get(es, o0, idx);
                        if ev.k != VK_HOLE { return val_pack(ev), true, true; }
                    }
                    if es.objs[o0].count == 0 && es.objs[o0].seed_idx < 0 {
                        let ap: i64 = es.objs[o0].proto;
                        let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm } else { -1 };
                        if ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) &&
                           jit_realm_arr_plain(es, r_ao) {
                            return PV_UNDEF, true, true;
                        }
                    }
                    return PV_UNDEF, false, true;
                }
            }
            let non_idx = key_is_sym(kat) || (kat != A_LENGTH && str_index(es, kat) < 0);
            let non_fn_lazy = kat != A_LENGTH && kat != A_NAME && kat != A_PROTOTYPE;
            var cur = o0;
            var depth = 0;
            var ok_walk = true;
            while cur >= 0 && depth < 16 {
                if kept_pre && es.objs[cur].seed_idx == (SEED_KEPT as i32) {
                    cur = kept_copy(es, cur);
                    if cur < 0 { ok_walk = false; break; }
                }
                let ccls = es.objs[cur].cls;
                if ccls == OC_ARRAY && kat == A_LENGTH { return val_pack_num((es.objs[cur].el_len as i64) as f64), true, true; }
                if ccls == OC_PLAIN ||
                   (ccls == OC_ARRAY && non_idx) ||
                   (ccls == OC_NODE && world_off(cur_world) == 0 &&
                    (es.objs[cur].b <= 0 || (es.objs[cur].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(kat))))) ||
                   (ccls == OC_FUNC && (non_fn_lazy || fn_mat(es.objs[cur].pv))) ||
                   (ccls == OC_NATIVE && non_fn_lazy) ||
                   ccls == OC_MAP || ccls == OC_SET || ccls == OC_WEAKMAP || ccls == OC_WEAKSET || ccls == OC_REGEXP {
                    let p = if (es.objs[cur].absent & key_bit(kat)) != 0 { -1 } else { own_prop(es, cur, kat) };
                    if p >= 0 && (es.props[p].flags & PF_PAGE) != 0 { ok_walk = false; break; }
                    if p >= 0 {
                        if (es.props[p].flags & PF_ACCESSOR) == 0 { return es.props[p].v, true, true; }
                        let acc_id: i64 = pv_r(es.props[p].v);
                        if acc_id >= 0 && acc_id < es.accessors.len {
                            let getter: i64 = es.accessors[acc_id].getter;
                            if getter < 0 { return PV_UNDEF, true, true; }
                            if es.objs[getter].cls == OC_FUNC {
                                let gt = es.objs[getter].a;
                                if gt >= 0 && gt < es.tmpl_tier.len && es.tmpl_tier[gt] < -1 {
                                    let rec_u = if argc >= 3 { es.jit_regs[arg_base + 2] } else { a0_u };
                                    let hres, hok = jit_call_host_leaf(es, (-es.tmpl_tier[gt] as i64) - 2, rec_u, PV_UNDEF, PV_UNDEF, -1, 0, cur_world, getter);
                                    if hok { return hres, true, true; }
                                }
                            }
                        }
                        ok_walk = false; break;
                    }
                    cur = es.objs[cur].proto;
                    depth += 1;
                } else {
                    ok_walk = false; break;
                }
            }
            if ok_walk && cur < 0 { return PV_UNDEF, true, true; }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 872 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ { // Builtin Iterator.prototype.next
        let it: i64 = pv_r(recv_u);
        if es.objs[it].cls == OC_ITER {
            let kind = es.objs[it].a;
            let src = es.objs[it].b;
            let safe_it = kind == ITK_STRING || kind == ITK_MAP_KEYS || kind == ITK_MAP_VALUES || kind == ITK_MAP_ENTRIES ||
                          kind == ITK_SET_VALUES || kind == ITK_SET_ENTRIES ||
                          ((kind == ITK_ARRAY_VALUES || kind == ITK_ARRAY_KEYS || kind == ITK_ARRAY_ENTRIES) &&
                           (src < 0 || (es.objs[src].cls == OC_ARRAY && es.objs[src].el_len <= es.objs[src].el_cap && es.objs[src].seed_idx < 0)));
            if safe_it {
                let v, done, ok = builtin_iter_step(es, it);
                if ok { return val_pack(iter_result(es, v, done)), true, true; }
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 1001 { return val_pack_num(host_now_ms(es)), true, true; }
    if nid == 651 && argc >= 1 &&
       (argc < 2 || a1_u == PV_UNDEF || a1_u == PV_NULL) &&
       (argc < 3 || (arg_base >= 0 && (es.jit_regs[arg_base + 2] == PV_UNDEF || es.jit_regs[arg_base + 2] == PV_NULL ||
                                       (es.jit_regs[arg_base + 2] < PV_TAG && !(binary::f64_of_bits(es.jit_regs[arg_base + 2]) >= 1.0)) ||
                                       (es.jit_regs[arg_base + 2] >= PV_TAG && ((es.jit_regs[arg_base + 2] >> 32) & 0xFFFF) == VK_STR && es.strs[pv_r(es.jit_regs[arg_base + 2])].len == 0)))) {
        if !(es.kept_any && is_pre) {
            let su, ok = json_stringify_fast_view(es, a0_u, false, is_pre);
            if ok { return su, true, true; }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 650 && argc == 1 {
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR {
            let rv, ok = json_parse(es, pv_r(a0_u), v_undef());
            if ok { return val_pack(rv), true, true; }
            es.exc = v_undef();
        }
        return PV_UNDEF, false, true;
    }
    if (nid == 418 || nid == 419 || nid == 420) && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR { // slice / substring / substr
        let sid: i64 = pv_r(recv_u);
        let slen: i64 = es.strs[sid].len;
        let a0_ok = argc == 0 || a0_u == PV_UNDEF || a0_u < PV_TAG;
        let a1_ok = argc < 2 || a1_u == PV_UNDEF || a1_u < PV_TAG;
        if a0_ok && a1_ok {
            if nid == 418 {
                var st_i: i64 = 0;
                var en_i: i64 = slen;
                if argc >= 1 && a0_u != PV_UNDEF { st_i = rel_index(binary::f64_of_bits(a0_u), slen); }
                if argc >= 2 && a1_u != PV_UNDEF { en_i = rel_index(binary::f64_of_bits(a1_u), slen); }
                if st_i >= en_i { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
                return pv_tag(VK_STR, str_slice(es, sid, st_i, en_i) as i32), true, true;
            }
            if nid == 419 {
                var st_i: i64 = 0;
                var en_i: i64 = slen;
                if argc >= 1 && a0_u != PV_UNDEF {
                    let x = to_integer_f(binary::f64_of_bits(a0_u));
                    st_i = if x < 0.0 { 0 } else if x > (slen as f64) { slen } else { x as! i64 };
                }
                if argc >= 2 && a1_u != PV_UNDEF {
                    let x = to_integer_f(binary::f64_of_bits(a1_u));
                    en_i = if x < 0.0 { 0 } else if x > (slen as f64) { slen } else { x as! i64 };
                }
                if st_i > en_i { let tmp = st_i; st_i = en_i; en_i = tmp; }
                if st_i >= en_i { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
                return pv_tag(VK_STR, str_slice(es, sid, st_i, en_i) as i32), true, true;
            }
            var st_i: i64 = 0;
            if argc >= 1 && a0_u != PV_UNDEF { st_i = rel_index(binary::f64_of_bits(a0_u), slen); }
            var cnt = slen - st_i;
            if argc >= 2 && a1_u != PV_UNDEF {
                let mi = to_integer_f(binary::f64_of_bits(a1_u));
                if mi < (cnt as f64) { cnt = if mi < 0.0 { 0 } else { mi as! i64 }; }
            }
            if cnt <= 0 { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
            return pv_tag(VK_STR, str_slice(es, sid, st_i, st_i + cnt) as i32), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if (nid == 421 || nid == 422) && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR { // toLowerCase / toUpperCase (ASCII fast path)
        let sid: i64 = pv_r(recv_u);
        let s = es.strs[sid];
        let to_low = nid == 421;
        var ascii = true;
        var changed = false;
        for i in s.len {
            let c = es.units[s.start + i];
            if c >= 128 { ascii = false; break; }
            if to_low { if c >= 65 && c <= 90 { changed = true; } }
            else { if c >= 97 && c <= 122 { changed = true; } }
        }
        if ascii {
            if !changed { return recv_u, true, true; }
            if !text_fits(es, s.len) { return PV_UNDEF, false, true; }
            let st = es.units.len;
            es.units.resize(st + s.len, 0);
            for i in s.len {
                let c = es.units[s.start + i];
                if to_low { es.units[st + i] = if c >= 65 && c <= 90 { (c + 32) as! u16 } else { c }; }
                else { es.units[st + i] = if c >= 97 && c <= 122 { (c - 32) as! u16 } else { c }; }
            }
            return pv_tag(VK_STR, js_tail(es, st) as i32), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid == 423 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR { // trim (ASCII fast path)
        let sid: i64 = pv_r(recv_u);
        let s = es.strs[sid];
        let slen: i64 = s.len;
        if slen == 0 { return recv_u, true, true; }
        let s0: i64 = s.start;
        var lo: i64 = 0;
        var hi: i64 = slen;
        var ascii_ok = true;
        while lo < hi {
            let c = es.units[s0 + lo];
            if c >= 128 { ascii_ok = false; break; }
            if c == 32 || (c >= 9 && c <= 13) { lo += 1; } else { break; }
        }
        while ascii_ok && hi > lo {
            let c = es.units[s0 + hi - 1];
            if c >= 128 { ascii_ok = false; break; }
            if c == 32 || (c >= 9 && c <= 13) { hi -= 1; } else { break; }
        }
        if ascii_ok {
            if lo == 0 && hi == slen { return recv_u, true, true; }
            if lo >= hi { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
            return pv_tag(VK_STR, str_slice(es, sid, lo, hi) as i32), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid == 426 && argc == 1 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR &&
       a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR { // split at a text
        let sid: i64 = pv_r(recv_u);
        let sep: i64 = pv_r(a0_u);
        let step: i64 = es.strs[sep].len;
        if step == 0 { return PV_UNDEF, false, true; }
        let f_realm = if child_builtin(es.objs[f]) { world_realm(pv_r(es.objs[f].pv)) } else { 0 };
        let out = obj_new_in(es, f_realm, intrinsic_in(es, f_realm, P_ARRAY), OC_ARRAY);
        var last: i64 = 0;
        loop {
            let p = str_find(es, sid, sep, last);
            if p < 0 { break; }
            el_push(es, out, v_str(str_slice(es, sid, last, p)));
            last = p + step;
        }
        el_push(es, out, v_str(str_slice(es, sid, last, es.strs[sid].len)));
        return pv_tag(VK_OBJ, out as i32), true, true;
    }
    if (nid == 427 || nid == 428) && argc >= 2 &&
       recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR &&
       a1_u >= PV_TAG && ((a1_u >> 32) & 0xFFFF) == VK_STR { // String.prototype.replace / replaceAll (string & intact RegExp fast paths!)
        let s: i64 = pv_r(recv_u);
        let rs: i64 = pv_r(a1_u);
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR {
            let ps: i64 = pv_r(a0_u);
            let p0 = str_find(es, s, ps, 0);
            if p0 < 0 { return recv_u, true, true; }
            let rs_st = es.strs[rs];
            var has_dollar = false;
            for ri in rs_st.len { if es.units[rs_st.start + ri] == 36 { has_dollar = true; break; } }
            if !has_dollar {
                let ss = es.strs[s];
                let plen: i64 = es.strs[ps].len;
                if nid == 427 {
                    let total = ss.len - plen + rs_st.len;
                    if total == 0 { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
                    if total <= 200000000 && text_fits(es, total) {
                        let st = es.units.len;
                        es.units.resize(st + total, 0);
                        if p0 > 0 { es.units[st..st + p0].copy_from(es.units[ss.start..ss.start + p0]); }
                        if rs_st.len > 0 { es.units[st + p0..st + p0 + rs_st.len].copy_from(es.units[rs_st.start..rs_st.start + rs_st.len]); }
                        let tail = p0 + plen;
                        let tlen = ss.len - tail;
                        if tlen > 0 { es.units[st + p0 + rs_st.len..st + total].copy_from(es.units[ss.start + tail..ss.start + ss.len]); }
                        return pv_tag(VK_STR, js_tail(es, st) as i32), true, true;
                    }
                } else {
                    let st = es.units.len;
                    var last: i64 = 0;
                    var p = p0;
                    let step = max(plen, 1);
                    var ok_len = true;
                    es.ubuf.clear();
                    loop {
                        ok_len = text_put(es, ss.start + last, ss.start + p) && text_put(es, rs_st.start, rs_st.start + rs_st.len);
                        if !ok_len { break; }
                        last = p + plen;
                        let from = p + step;
                        if from > ss.len { break; }
                        p = str_find(es, s, ps, from);
                        if p < 0 { break; }
                    }
                    ok_len = ok_len && text_put(es, ss.start + last, ss.start + ss.len);
                    let id = text_put_done(es, st, ok_len);
                    if id >= 0 { return pv_tag(VK_STR, id as i32), true, true; }
                }
            } else {
                let rv, ok = string_replace(es, val_unpack(recv_u), val_unpack(a0_u), val_unpack(a1_u), nid == 428);
                if ok { return val_pack(rv), true, true; }
                es.exc = v_undef();
                return PV_UNDEF, false, true;
            }
        } else if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ &&
                  !es.kept_any && world_off(cur_world) == 0 && world_realm(cur_world) == 0 &&
                  builtin_world(es) == 0 && !child_builtin(es.objs[f]) {
            let ro: i64 = pv_r(a0_u);
            if es.objs[ro].cls == OC_REGEXP {
                let li: i64 = es.objs[ro].first;
                if li >= 0 && es.props[li].key == A_LAST_INDEX &&
                   (es.props[li].flags & (PF_ACCESSOR | PF_DELETED | PF_WRITE)) == PF_WRITE &&
                   es.props[li].v < PV_TAG && regexp_replace_fast_ok(es, ro, nid == 428) {
                    let prog0 = re_prog(es, ro);
                    var can_fast = prog0 >= 0 && (es.re_progs[prog0 * RP_STRIDE + 5] & RP_HAS_NAMES) == 0;
                    if prog0 >= 0 && !can_fast {
                        can_fast = true;
                        let rs_st = es.strs[rs];
                        for ri in rs_st.len { if es.units[rs_st.start + ri] == 36 { can_fast = false; break; } }
                    }
                    if can_fast {
                        let rv, ok = regexp_replace(es, ro, s, val_unpack(a1_u));
                        if ok { return val_pack(rv), true, true; }
                        es.exc = v_undef();
                        return PV_UNDEF, false, true;
                    }
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 310 && argc <= 4 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let ao: i64 = pv_r(recv_u);
        if es.objs[ao].cls == OC_ARRAY {
            let el_len: i64 = es.objs[ao].el_len;
            let ap: i64 = es.objs[ao].proto;
            let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm as i64 } else { -1 };
            if el_len + argc <= 4294967295 && es.objs[ao].extensible && es.objs[ao].count == 0 &&
               es.objs[ao].seed_idx == -1 && pv_k(es.objs[ao].pv) != VK_BOOL && pv_r(es.objs[ao].pv) == 0 &&
               ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) &&
               jit_realm_arr_plain(es, r_ao) {
                if (argc == 1 || argc == 2) && el_len + argc <= es.objs[ao].el_cap {
                    proto_touch(es, ao);
                    let s0: i64 = es.objs[ao].el_start + el_len;
                    es.els[s0] = a0_u;
                    if argc == 2 { es.els[s0 + 1] = a1_u; }
                    es.objs[ao].el_len = (el_len + argc) as u32;
                } else if arg_base >= 0 {
                    for k in argc { el_push(es, ao, val_unpack(es.jit_regs[arg_base + k])); }
                } else {
                    if argc >= 1 { el_push(es, ao, val_unpack(a0_u)); }
                    if argc >= 2 { el_push(es, ao, val_unpack(a1_u)); }
                }
                return val_pack_num((el_len + argc) as f64), true, true;
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 311 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let ao: i64 = pv_r(recv_u);
        let ap: i64 = es.objs[ao].proto;
        let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm as i64 } else { -1 };
        if es.objs[ao].cls == OC_ARRAY && es.objs[ao].extensible && es.objs[ao].count == 0 &&
           es.objs[ao].seed_idx == -1 &&
           pv_k(es.objs[ao].pv) != VK_BOOL && pv_r(es.objs[ao].pv) == 0 &&
           ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) &&
           jit_realm_arr_plain(es, r_ao) {
            let el_len: i64 = es.objs[ao].el_len;
            if el_len == 0 { return PV_UNDEF, true, true; }
            if el_len <= (es.objs[ao].el_cap as i64) {
                let idx = (es.objs[ao].el_start as i64) + el_len - 1;
                let v = es.els[idx];
                if v != PV_HOLE {
                    proto_touch(es, ao);
                    es.objs[ao].el_len = (el_len - 1) as u32;
                    return v, true, true;
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 314 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ { // Array.prototype.slice (dense multi-realm fast path!)
        let ao: i64 = pv_r(recv_u);
        let ap: i64 = es.objs[ao].proto;
        let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm as i64 } else { -1 };
        let a0_ok = argc == 0 || a0_u == PV_UNDEF || a0_u < PV_TAG;
        let a1_ok = argc < 2 || a1_u == PV_UNDEF || a1_u < PV_TAG;
        if a0_ok && a1_ok && es.objs[ao].cls == OC_ARRAY && es.objs[ao].count == 0 && es.objs[ao].seed_idx < 0 &&
           es.objs[ao].el_len <= es.objs[ao].el_cap &&
           ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) &&
           jit_realm_arr_plain(es, r_ao) {
            let f_realm = if child_builtin(es.objs[f]) { world_realm(pv_r(es.objs[f].pv)) } else { 0 };
            if jit_arr_species_ok(es, ap, f_realm, is_pre) {
                let len: i64 = es.objs[ao].el_len;
                let st_i = if argc >= 1 && a0_u != PV_UNDEF { rel_index(binary::f64_of_bits(a0_u), len) } else { 0 };
                let en_i = if argc >= 2 && a1_u != PV_UNDEF { rel_index(binary::f64_of_bits(a1_u), len) } else { len };
                let out = obj_new_in(es, f_realm, intrinsic_in(es, f_realm, P_ARRAY), OC_ARRAY);
                if en_i > st_i {
                    let cnt = en_i - st_i;
                    el_reserve(es, out, cnt);
                    let src_s: i64 = es.objs[ao].el_start + st_i;
                    let dst_s: i64 = es.objs[out].el_start;
                    for k in cnt { es.els[dst_s + k] = es.els[src_s + k]; }
                    es.objs[out].el_len = cnt as u32;
                }
                return pv_tag(VK_OBJ, out as i32), true, true;
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 317 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ { // Array.prototype.join (dense strings/nullish fast path!)
        let ao: i64 = pv_r(recv_u);
        let ap: i64 = es.objs[ao].proto;
        let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm as i64 } else { -1 };
        if es.objs[ao].cls == OC_ARRAY && es.objs[ao].count == 0 && es.objs[ao].seed_idx < 0 &&
           es.objs[ao].el_len <= es.objs[ao].el_cap &&
           ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) &&
           jit_realm_arr_plain(es, r_ao) {
            var sep: i64 = -1;
            if argc == 0 || a0_u == PV_UNDEF {
                if jit_exec_gen != jit_g_gc_gen { jit_exec_atom = -1; jit_comma_atom = -1; jit_exec_gen = jit_g_gc_gen; }
                if jit_comma_atom < 0 || (jit_comma_atom as i64) >= es.strs.len || !str_eq_ascii(es, jit_comma_atom as i64, ",") {
                    jit_comma_atom = atom(es, ",") as i32;
                }
                sep = jit_comma_atom as i64;
            } else if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR {
                sep = pv_r(a0_u) as i64;
            }
            if sep >= 0 {
                let len: i64 = es.objs[ao].el_len;
                if len == 0 { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
                let s0: i64 = es.objs[ao].el_start;
                if len == 1 {
                    let u0 = es.els[s0];
                    if u0 == PV_UNDEF || u0 == PV_NULL || u0 == PV_HOLE { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
                    if u0 >= PV_TAG && ((u0 >> 32) & 0xFFFF) == VK_STR { return u0, true, true; }
                    if u0 < PV_TAG { return pv_tag(VK_STR, number_text(es, binary::f64_of_bits(u0), es.gc_floor != 0) as i32), true, true; }
                    return PV_UNDEF, false, true;
                }
                let sep_len: i64 = es.strs[sep].len;
                var total_len: i64 = sep_len * (len - 1);
                var all_str = true;
                var all_prim = len <= 100000;
                for k in len {
                    let uk = es.els[s0 + k];
                    if uk == PV_UNDEF || uk == PV_NULL || uk == PV_HOLE { continue; }
                    if uk >= PV_TAG && ((uk >> 32) & 0xFFFF) == VK_STR {
                        total_len += es.strs[pv_r(uk)].len;
                    } else if uk < PV_TAG || uk == PV_TRUE || uk == PV_FALSE {
                        all_str = false;
                    } else { all_str = false; all_prim = false; break; }
                }
                if all_str && total_len <= 200000000 && text_fits(es, total_len) {
                    let sep_start: i64 = es.strs[sep].start;
                    let st = es.units.len;
                    es.units.resize(st + total_len, 0);
                    var pos = st;
                    for k in len {
                        if k > 0 && sep_len > 0 {
                            jit_memmove_u16(es.units[pos..pos + sep_len], es.units[sep_start..sep_start + sep_len]);
                            pos += sep_len;
                        }
                        let uk = es.els[s0 + k];
                        if uk >= PV_TAG && ((uk >> 32) & 0xFFFF) == VK_STR {
                            let sr = es.strs[pv_r(uk)];
                            if sr.len > 0 {
                                jit_memmove_u16(es.units[pos..pos + sr.len], es.units[sr.start..sr.start + sr.len]);
                                pos += sr.len;
                            }
                        }
                    }
                    return pv_tag(VK_STR, js_tail(es, st) as i32), true, true;
                }
                if all_prim && total_len <= 200000000 && text_fits(es, total_len * 2) {
                    es.ubuf.clear();
                    var ok_len = true;
                    for k in len {
                        if k > 0 && sep_len > 0 {
                            let sep_sr = es.strs[sep];
                            es.ubuf.append(es.units[sep_sr.start..sep_sr.start + sep_sr.len]);
                        }
                        let uk = es.els[s0 + k];
                        if uk == PV_UNDEF || uk == PV_NULL || uk == PV_HOLE { continue; }
                        if uk >= PV_TAG && ((uk >> 32) & 0xFFFF) == VK_STR {
                            let sr = es.strs[pv_r(uk)];
                            if sr.len > 0 { es.ubuf.append(es.units[sr.start..sr.start + sr.len]); }
                        } else if uk == PV_TRUE {
                            push_ascii(es.ubuf, "true");
                        } else if uk == PV_FALSE {
                            push_ascii(es.ubuf, "false");
                        } else {
                            let ns = number_text(es, binary::f64_of_bits(uk), es.gc_floor != 0);
                            let nsr = es.strs[ns];
                            if nsr.len > 0 { es.ubuf.append(es.units[nsr.start..nsr.start + nsr.len]); }
                        }
                        if es.ubuf.len > 200000000 { ok_len = false; break; }
                    }
                    if ok_len {
                        if es.ubuf.len == 0 { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
                        return pv_tag(VK_STR, js_units(es, es.ubuf[..]) as i32), true, true;
                    }
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 400 {
        if argc == 0 { return pv_tag(VK_STR, A_EMPTY as i32), true, true; }
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR { return a0_u, true, true; }
        if a0_u < PV_TAG {
            let x = binary::f64_of_bits(a0_u);
            let iv = x as! i64;
            if iv >= 0 && iv < 512 && (iv as f64) == x {
                if jit_int_str_gen != jit_g_gc_gen {
                    for k in 512 { jit_int_strs[k] = -1; }
                    jit_int_str_gen = jit_g_gc_gen;
                }
                let cached = jit_int_strs[iv] as i64;
                if cached >= 0 && cached < es.strs.len && es.strs[cached].atom == cached {
                    let cs = es.strs[cached];
                    let match_ok = if iv < 10 { cs.len == 1 && (es.units[cs.start] as i64) == 48 + iv }
                        else if iv < 100 { cs.len == 2 && (es.units[cs.start] as i64) == 48 + iv / 10 && (es.units[cs.start + 1] as i64) == 48 + iv % 10 }
                        else { cs.len == 3 && (es.units[cs.start] as i64) == 48 + iv / 100 && (es.units[cs.start + 1] as i64) == 48 + (iv / 10) % 10 && (es.units[cs.start + 2] as i64) == 48 + iv % 10 };
                    if match_ok { return pv_tag(VK_STR, cached as i32), true, true; }
                }
                let s = number_text(es, x, false);
                if s >= 0 && s < es.strs.len && es.strs[s].atom == s { jit_int_strs[iv] = s as i32; }
                return pv_tag(VK_STR, s as i32), true, true;
            }
            return pv_tag(VK_STR, number_text(es, x, es.gc_floor != 0) as i32), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid == 500 {
        if argc == 0 { return binary::bits_of_f64(0.0), true, true; }
        if a0_u < PV_TAG { return a0_u, true, true; }
        if a0_u == PV_UNDEF { return PV_NAN, true, true; }
        if a0_u == PV_NULL || a0_u == PV_FALSE { return binary::bits_of_f64(0.0), true, true; }
        if a0_u == PV_TRUE { return binary::bits_of_f64(1.0), true, true; }
        return PV_UNDEF, false, true;
    }
    if (nid == 410 || nid == 411) && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR {
        if argc >= 1 && a0_u >= PV_TAG && a0_u != PV_UNDEF { return PV_UNDEF, false, true; }
        let nu = if argc >= 1 && a0_u < PV_TAG { a0_u } else { 0 };
        let v, known = jit_char_method(es.strs[..], es.units[..], recv_u, nu, nid == 410);
        if known { return v, true, true; }
        // A character that has no text of its own yet.
        let x = binary::f64_of_bits(nu);
        let idx = if x != x { 0 } else { x as! i64 };
        let ch = unit_at(es, pv_r(recv_u), idx);
        if ch < 128 { return pv_tag(VK_STR, jit_ascii_char_atom(es, ch)), true, true; }
        return pv_tag(VK_STR, str_slice(es, pv_r(recv_u), idx, idx + 1) as i32), true, true;
    }
    if (nid == 413 || nid == 415) && argc == 1 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR {
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR {
            let p = str_find(es, pv_r(recv_u), pv_r(a0_u), 0);
            if nid == 415 { return (if p >= 0 { PV_TRUE } else { PV_FALSE }), true, true; }
            return val_pack_num(p as f64), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if (nid == 416 || nid == 417) && argc == 1 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_STR {
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR {
            let sid: i64 = pv_r(recv_u);
            let nid_s: i64 = pv_r(a0_u);
            let slen: i64 = es.strs[sid].len;
            let nlen: i64 = es.strs[nid_s].len;
            if nlen > slen { return PV_FALSE, true, true; }
            let pos = if nid == 416 { 0 } else { slen - nlen };
            let s0: i64 = es.strs[sid].start + pos;
            let n0: i64 = es.strs[nid_s].start;
            for j in nlen {
                if es.units[s0 + j] != es.units[n0 + j] { return PV_FALSE, true, true; }
            }
            return PV_TRUE, true, true;
        }
        return PV_UNDEF, false, true;
    }
    if (nid == 841 || nid == 842 || nid == 843) && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let wo: i64 = pv_r(recv_u);
        if es.objs[wo].cls == OC_WEAKMAP {
            let tab = es.objs[wo].a;
            let k = val_unpack(a0_u);
            if nid == 842 {
                if weak_target(es, k) {
                    map_put(es, tab, k, val_unpack(a1_u));
                    return recv_u, true, true;
                }
                return PV_UNDEF, false, true;
            }
            let e = map_find(es, tab, k);
            if nid == 841 { return (if e < 0 { PV_UNDEF } else { es.mapents[e].v }), true, true; }
            return (if e >= 0 { PV_TRUE } else { PV_FALSE }), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if (nid == 851 || nid == 852) && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let wo: i64 = pv_r(recv_u);
        if es.objs[wo].cls == OC_WEAKSET {
            let tab = es.objs[wo].a;
            let k = val_unpack(a0_u);
            if nid == 851 {
                if weak_target(es, k) {
                    map_put(es, tab, k, k);
                    return recv_u, true, true;
                }
                return PV_UNDEF, false, true;
            }
            return (if map_find(es, tab, k) >= 0 { PV_TRUE } else { PV_FALSE }), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid == 110 && argc >= 1 { // Object.getPrototypeOf
        if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ {
            let go: i64 = pv_r(a0_u);
            if es.objs[go].cls != OC_PROXY {
                let gp = es.objs[go].proto;
                return (if gp < 0 { PV_NULL } else { pv_tag(VK_OBJ, gp) }), true, true;
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 120 && argc == 2 {
        let eq = same_value(es, val_unpack(a0_u), val_unpack(a1_u));
        return (if eq { PV_TRUE } else { PV_FALSE }), true, true;
    }
    if nid == 130 || nid == 123 { // Object.prototype.hasOwnProperty / Object.hasOwn
        let obj_u = if nid == 130 { recv_u } else { a0_u };
        let key_u = if nid == 130 { a0_u } else { a1_u };
        if obj_u >= PV_TAG && ((obj_u >> 32) & 0xFFFF) == VK_OBJ && key_u >= PV_TAG {
            let ho: i64 = pv_r(obj_u);
            if !(es.kept_any && is_pre && es.objs[ho].seed_idx == (SEED_KEPT as i32)) {
                let kk = (key_u >> 32) & 0xFFFF;
                var key: i64 = -1;
                var key_ok = false;
                if kk == VK_STR {
                    let sid: i64 = pv_r(key_u);
                    key = es.strs[sid].atom;
                    if key < 0 { key = intern(es, sid); }
                    key_ok = true;
                } else if kk == VK_SYM {
                    key = key_sym(pv_r(key_u));
                    key_ok = true;
                }
                if key_ok {
                    let hcls = es.objs[ho].cls;
                    if hcls == OC_PLAIN || hcls == OC_MAP || hcls == OC_SET || hcls == OC_WEAKMAP || hcls == OC_WEAKSET || hcls == OC_REGEXP || hcls == OC_DATE ||
                       (hcls == OC_NODE && es.objs[ho].b <= 0) {
                        return (if (es.objs[ho].absent & key_bit(key)) == 0 && own_prop(es, ho, key) >= 0 { PV_TRUE } else { PV_FALSE }), true, true;
                    }
                    if hcls == OC_ARRAY {
                        if key == A_LENGTH { return PV_TRUE, true, true; }
                        if key_is_sym(key) || str_index(es, key) < 0 {
                            return (if own_prop(es, ho, key) >= 0 { PV_TRUE } else { PV_FALSE }), true, true;
                        }
                    }
                    if hcls == OC_FUNC || hcls == OC_NATIVE {
                        if hcls == OC_FUNC && !fn_mat(es.objs[ho].pv) && (key == A_LENGTH || key == A_NAME || key == A_PROTOTYPE) {
                            materialize(es, ho);
                        }
                        return (if own_prop(es, ho, key) >= 0 { PV_TRUE } else { PV_FALSE }), true, true;
                    }
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 133 { // Object.prototype.toString
        if recv_u == PV_UNDEF { return pv_tag(VK_STR, jit_tag_atom(es, 0) as i32), true, true; }
        if recv_u == PV_NULL { return pv_tag(VK_STR, jit_tag_atom(es, 1) as i32), true, true; }
        if es.kept_any && is_pre { return PV_UNDEF, false, true; }
        let sym_tag = key_sym(SYM_TO_STRING_TAG);
        if jit_tag_pver != es.proto_ver {
            jit_tag_pver = es.proto_ver;
            let clean = es.objs[P_OBJECT].proto < 0 &&
                        es.objs[P_ARRAY].proto == (P_OBJECT as i32) &&
                        es.objs[P_FUNCTION].proto == (P_OBJECT as i32) &&
                        es.objs[P_STRING].proto == (P_OBJECT as i32) &&
                        es.objs[P_NUMBER].proto == (P_OBJECT as i32) &&
                        es.objs[P_BOOLEAN].proto == (P_OBJECT as i32) &&
                        es.objs[P_REGEXP].proto == (P_OBJECT as i32) &&
                        es.objs[P_DATE].proto == (P_OBJECT as i32) &&
                        own_prop(es, P_OBJECT, sym_tag) < 0 && own_prop(es, P_ARRAY, sym_tag) < 0 &&
                        own_prop(es, P_FUNCTION, sym_tag) < 0 && own_prop(es, P_STRING, sym_tag) < 0 &&
                        own_prop(es, P_NUMBER, sym_tag) < 0 && own_prop(es, P_BOOLEAN, sym_tag) < 0 &&
                        own_prop(es, P_REGEXP, sym_tag) < 0 && own_prop(es, P_DATE, sym_tag) < 0;
            if clean {
                mark_proto(es, P_OBJECT); mark_proto(es, P_ARRAY); mark_proto(es, P_FUNCTION);
                mark_proto(es, P_STRING); mark_proto(es, P_NUMBER); mark_proto(es, P_BOOLEAN);
                mark_proto(es, P_REGEXP); mark_proto(es, P_DATE);
            }
            jit_tag_pclean = clean;
        }
        if !jit_tag_pclean { return PV_UNDEF, false, true; }
        if recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
            let o: i64 = pv_r(recv_u);
            if es.objs[o].seed_idx < 0 {
                let cls = es.objs[o].cls;
                let proto: i64 = es.objs[o].proto;
                var tidx: i64 = -1;
                if cls == OC_PLAIN && proto == P_OBJECT { tidx = 2; }
                else if cls == OC_ARRAY && proto == P_ARRAY { tidx = 3; }
                else if (cls == OC_FUNC || cls == OC_NATIVE) && proto == P_FUNCTION { tidx = 4; }
                else if cls == OC_REGEXP && proto == P_REGEXP { tidx = 8; }
                else if cls == OC_DATE && proto == P_DATE { tidx = 9; }
                if tidx >= 0 && (es.objs[o].count == 0 || own_prop(es, o, sym_tag) < 0) {
                    return pv_tag(VK_STR, jit_tag_atom(es, tidx) as i32), true, true;
                }
                if tidx < 0 && es.realms.len > 1 && proto >= 0 {
                    let rr: i64 = es.objs[proto].owner_realm;
                    if rr > 0 && rr < es.realms.len {
                        let r_obj = intrinsic_in(es, rr, P_OBJECT);
                        var rtidx: i64 = -1;
                        if cls == OC_PLAIN && proto == r_obj { rtidx = 2; }
                        else if cls == OC_ARRAY && proto == intrinsic_in(es, rr, P_ARRAY) { rtidx = 3; }
                        else if (cls == OC_FUNC || cls == OC_NATIVE) && proto == intrinsic_in(es, rr, P_FUNCTION) { rtidx = 4; }
                        else if cls == OC_REGEXP && proto == intrinsic_in(es, rr, P_REGEXP) { rtidx = 8; }
                        else if cls == OC_DATE && proto == intrinsic_in(es, rr, P_DATE) { rtidx = 9; }
                        if rtidx >= 0 && r_obj >= 0 && es.objs[r_obj].proto < 0 &&
                           (proto == r_obj || es.objs[proto].proto == (r_obj as i32)) &&
                           own_prop(es, proto, sym_tag) < 0 && (proto == r_obj || own_prop(es, r_obj, sym_tag) < 0) &&
                           (es.objs[o].count == 0 || own_prop(es, o, sym_tag) < 0) {
                            return pv_tag(VK_STR, jit_tag_atom(es, rtidx) as i32), true, true;
                        }
                    }
                }
            }
        } else {
            var ptidx: i64 = -1;
            var pbase: i64 = -1;
            if recv_u < PV_TAG { ptidx = 6; pbase = P_NUMBER; }
            else {
                let rk = (recv_u >> 32) & 0xFFFF;
                if rk == VK_STR { ptidx = 5; pbase = P_STRING; }
                else if rk == VK_BOOL { ptidx = 7; pbase = P_BOOLEAN; }
            }
            if ptidx >= 0 {
                let fr = if es.realms.len < 2 { 0 } else if f >= 0 && pv_k(es.objs[f].pv) == VK_NULL { world_realm(pv_r(es.objs[f].pv)) } else { world_realm(cur_world) };
                if fr == 0 {
                    return pv_tag(VK_STR, jit_tag_atom(es, ptidx) as i32), true, true;
                }
                if fr > 0 && fr < es.realms.len {
                    let p_obj = intrinsic_in(es, fr, P_OBJECT);
                    let p_prim = intrinsic_in(es, fr, pbase);
                    if p_obj >= 0 && p_prim >= 0 && es.objs[p_obj].proto < 0 &&
                       es.objs[p_prim].proto == (p_obj as i32) &&
                       own_prop(es, p_prim, sym_tag) < 0 && own_prop(es, p_obj, sym_tag) < 0 {
                        return pv_tag(VK_STR, jit_tag_atom(es, ptidx) as i32), true, true;
                    }
                }
            }
        }
        return PV_UNDEF, false, true;
    }
    if (nid == 319 || nid == 321) && argc == 1 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let ao: i64 = pv_r(recv_u);
        let ap: i64 = es.objs[ao].proto;
        let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm as i64 } else { -1 };
        let ap_ok = ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) && jit_realm_arr_plain(es, r_ao);
        if es.objs[ao].cls == OC_ARRAY && es.objs[ao].count == 0 && es.objs[ao].seed_idx < 0 && es.objs[ao].el_len <= es.objs[ao].el_cap {
            let el_len: i64 = es.objs[ao].el_len;
            let es0: i64 = es.objs[ao].el_start;
            let needle = a0_u;
            let nv = val_unpack(needle);
            for k in el_len {
                var eu = es.els[es0 + k];
                if eu == PV_HOLE {
                    if !ap_ok { return PV_UNDEF, false, true; }
                    if nid == 319 { continue; }
                    eu = PV_UNDEF;
                }
                if nid == 321 {
                    if eu == needle || same_value_zero(es, val_unpack(eu), nv) { return PV_TRUE, true, true; }
                } else {
                    if strict_eq(es, val_unpack(eu), nv) { return val_pack_num(k as f64), true, true; }
                }
            }
            return (if nid == 321 { PV_FALSE } else { val_pack_num(-1.0) }), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid >= 801 && nid <= 804 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let mo: i64 = pv_r(recv_u);
        if es.objs[mo].cls == OC_MAP {
            let tab = es.objs[mo].a;
            let k = val_unpack(a0_u);
            if nid == 801 {
                let e = map_find(es, tab, k);
                return (if e < 0 { PV_UNDEF } else { es.mapents[e].v }), true, true;
            }
            if nid == 802 {
                map_put(es, tab, k, val_unpack(a1_u));
                return recv_u, true, true;
            }
            if nid == 803 { return (if map_find(es, tab, k) >= 0 { PV_TRUE } else { PV_FALSE }), true, true; }
            return (if map_remove(es, tab, k) { PV_TRUE } else { PV_FALSE }), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if nid >= 821 && nid <= 823 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let so: i64 = pv_r(recv_u);
        if es.objs[so].cls == OC_SET {
            let tab = es.objs[so].a;
            let k = val_unpack(a0_u);
            if nid == 821 { map_put(es, tab, k, k); return recv_u, true, true; }
            if nid == 822 { return (if map_find(es, tab, k) >= 0 { PV_TRUE } else { PV_FALSE }), true, true; }
            return (if map_remove(es, tab, k) { PV_TRUE } else { PV_FALSE }), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if argc >= 1 && a0_u < PV_TAG {
        let x = binary::f64_of_bits(a0_u);
        if nid == 600 { return val_pack_num(abs(x)), true, true; }
        if nid == 601 { return val_pack_num(floor(x)), true, true; }
        if nid == 602 { return val_pack_num(ceil(x)), true, true; }
        if nid == 603 { return val_pack_num(js_round(x)), true, true; }
        if nid == 604 { let r = if x != x { x } else { trunc_f(x) }; return val_pack_num(r), true, true; }
        if nid == 606 { return val_pack_num(sqrt(x)), true, true; }
        if nid == 633 && argc >= 2 && a1_u < PV_TAG {
            let a = to_int32(x);
            let b = to_int32(binary::f64_of_bits(a1_u));
            return val_pack_num((((a * b) as! i32) as i64) as f64), true, true;
        }
    }
    return PV_UNDEF, false, true;
}

// Speculative monomorphic call-site inliner (runs once per hot caller when turns expire).
// Patches eligible global/method call sites in-place with JOP_GUARD_GLOBAL_FN / JOP_GUARD_METHOD_FN
// jumping to a register-remapped inline body (with zero-MOV parameter/this substitution) or an
// out-of-line copy of the original call instruction on guard failure.
fn jit_try_inline_fn(es: Es&, fn_id: i64, cur_world: i64, cur_global: i32, is_pre: bool) -> i64 {
    let jf = es.jit_fns[fn_id];
    let cstart: i64 = jf.code_start;
    let clen: i64 = jf.code_len;
    var cur_nregs: i64 = jf.nregs;
    let meta = es.jit_ic[jf.ic_len];
    let caller_f64: i64 = meta.prop;
    let caller_const: i64 = meta.off;
    let caller_ic: i64 = jf.ic_start;
    let lver = jit_lver(es, is_pre);
    let glob_first: i64 = es.objs[cur_global].first;
    let glob_last: i64 = es.objs[cur_global].last;
    var inlined: i64 = 0;
    var undef_ci: i64 = -1;

    for k in cstart..cstart + clen {
        if es.jit_ops.len + 128 >= JIT_MAX_CODE * 2 { break; }
        let orig_w = es.jit_ops[k];
        let op = orig_w & 255;
        if op != 77 && op != 111 && op != 112 && op != 113 && op != 114 { continue; }
        let dst = ((orig_w >> 8) & 255) as! i64;
        let b = ((orig_w >> 16) & 255) as! i64;
        let c = ((orig_w >> 24) & 255) as! i64;
        let ic_idx = ((orig_w >> 32) as! i32) as i64;
        if ic_idx < 0 || ic_idx >= es.jit_ic.len { continue; }
        let ic = es.jit_ic[ic_idx];

        let is_method = op == 112 || op == 114;
        var fobj_u: u64 = PV_UNDEF;
        var guard_prop: i64 = -1;
        var guard_proto: i32 = -1;
        var guard_key: i32 = -1;
        var argc: i64 = 0;
        var obj_r: i64 = -1;
        var arg_regs: i64[4] = [0; 4];

        if !is_method {
            if ic.kind != 2 || ic.ver != lver || ic.obj != cur_global { continue; }
            let idx: i64 = ic.prop;
            if idx < glob_first || idx > glob_last || es.props[idx].key != ic.key ||
               (es.props[idx].flags & (PF_ACCESSOR | PF_DELETED)) != 0 { continue; }
            fobj_u = es.props[idx].v;
            guard_prop = idx;
            if op == 77 { argc = 1; arg_regs[0] = b; }
            else if op == 111 { argc = 2; arg_regs[0] = b; arg_regs[1] = c; }
            else {
                if c < 0 || c > 4 { continue; }
                argc = c;
                for m in argc { arg_regs[m] = b + m; }
            }
        } else {
            if ic.kind != 9 || ic.ver != lver || ic.prop < 0 { continue; }
            fobj_u = es.props[ic.prop].v;
            guard_prop = ic.prop as i64;
            guard_proto = ic.obj;
            guard_key = ic.key;
            obj_r = b;
            if op == 112 { argc = 1; arg_regs[0] = c; }
            else { argc = 2; arg_regs[0] = c; arg_regs[1] = c + 1; }
        }

        if fobj_u < PV_TAG || ((fobj_u >> 32) & 0xFFFF) != VK_OBJ { continue; }
        let f: i64 = pv_r(fobj_u);
        if es.objs[f].cls != OC_FUNC || fn_world(es.objs[f].pv) != cur_world || es.objs[f].b <= -2 { continue; }
        let t = es.objs[f].a;
        if t < 0 || t >= es.jit_tmpl_state.len || (t < es.tmpl_tier.len && es.tmpl_tier[t] < -1) { continue; }
        let st = es.jit_tmpl_state[t] as i64;
        if st < JIT_FN_BASE { continue; }
        let cfn_id = st - JIT_FN_BASE;
        if cfn_id == fn_id { continue; }
        let cfn = es.jit_fns[cfn_id];
        let cflags = cfn.flags;
        if ((jf.flags ^ cflags) & JF_PRELUDE) != 0 { continue; }
        if cfn.self_slot >= 0 || (cflags & (JF_FAST_CALL | (TF_SIMPLE_PARAMS as u16) | (TF_CTOR as u16))) != (JF_FAST_CALL | (TF_SIMPLE_PARAMS as u16)) { continue; }
        let fast_self = (cflags & JF_FAST_SELF) != 0;
        if !is_method && !fast_self { continue; }
        let c_clen: i64 = cfn.code_len;
        let c_nregs: i64 = cfn.nregs;
        if c_clen <= 0 || c_clen > 32 || cur_nregs + c_nregs > JIT_MAX_REGS { continue; }
        let ps: i64 = cfn.param_start;
        let np: i64 = cfn.nparams;
        let ts: i64 = cfn.this_slot;
        let cnslots: i64 = cfn.nslots;
        if ps < 0 || (!fast_self && (ts < 0 || ts >= ps)) { continue; }

        let c_cstart: i64 = cfn.code_start;
        let cmeta = es.jit_ic[cfn.ic_len];
        let c_f64: i64 = cmeta.prop;
        let c_const: i64 = cmeta.off;
        let c_ic: i64 = cfn.ic_start;

        // Validate every callee instruction is a pure leaf op with remappable relative tables & jumps.
        var written: bool[256] = [false; 256];
        var ok_body = true;
        for rel in c_clen {
            let cw = es.jit_ops[c_cstart + rel];
            let cop = cw & 255;
            let ca = ((cw >> 8) & 255) as! i64;
            let cb = ((cw >> 16) & 255) as! i64;
            let cc = ((cw >> 24) & 255) as! i64;
            let caux = ((cw >> 32) as! i32) as i64;
            if !(cop <= 53 || (cop >= 59 && cop <= 67 && cop != 64) || cop == 80 || cop == 81 ||
                 (cop >= 89 && cop <= 91) || cop == 94 || cop == 102 || cop == 103 || cop == 154) {
                ok_body = false; break;
            }
            if (cop >= 1 && cop <= 34) || (cop >= 52 && cop <= 59) || cop == 65 || (cop >= 89 && cop <= 91) {
                written[ca] = true;
            }
            if cop == 102 { written[cb] = true; }
            if (cop >= 35 && cop <= 53) || cop == 60 || cop == 61 || cop == 66 || cop == 102 || cop == 154 {
                if caux < c_cstart || caux >= c_cstart + c_clen { ok_body = false; break; }
            }
            if (cop >= 39 && cop <= 42) || cop == 154 {
                let nb = (c_f64 + cb) - caller_f64;
                let nc2 = (c_f64 + cc) - caller_f64;
                if nb < 0 || nb > 255 || cop == 154 && (nc2 < 0 || nc2 > 255) { ok_body = false; break; }
            } else if cop == 45 || cop == 46 {
                let nb = (c_const + cb) - caller_const;
                if nb < 0 || nb > 255 { ok_body = false; break; }
            } else if cop == 60 {
                let nb = (c_ic + cb) - caller_ic;
                if nb < 0 || nb > 255 { ok_body = false; break; }
            } else if cop == 61 {
                let nb = (c_ic + cb) - caller_ic;
                let nc2 = (c_const + cc) - caller_const;
                if nb < 0 || nb > 255 || nc2 < 0 || nc2 > 255 { ok_body = false; break; }
            }
        }
        if !ok_body { continue; }

        // Build register map with zero-MOV substitution for read-only parameters & `this`!
        let reg_off = cur_nregs;
        var reg_map: i16[256] = [0; 256];
        for r in c_nregs { reg_map[r] = (reg_off + r) as i16; }

        let orig_bc = es.jit_bc[k];
        let stub_body_start = es.jit_ops.len;
        let nc = min(argc, np);
        if is_method && !fast_self {
            if !written[ts] { reg_map[ts] = obj_r as i16; }
            else {
                es.jit_ops.push(jit_pack_op(JOP_MOV, reg_off + ts, obj_r, 0, 0));
                es.jit_bc.push(orig_bc);
            }
        }
        for m in nc {
            if !written[ps + m] { reg_map[ps + m] = arg_regs[m] as i16; }
            else {
                es.jit_ops.push(jit_pack_op(JOP_MOV, reg_off + ps + m, arg_regs[m], 0, 0));
                es.jit_bc.push(orig_bc);
            }
        }
        if ps + nc < cnslots {
            if undef_ci < 0 { undef_ci = jit_add_u64(es, PV_UNDEF) as i64; }
            for s in ps + nc..cnslots {
                es.jit_ops.push(jit_pack_op(JOP_CONST, reg_off + s, 0, 0, undef_ci));
                es.jit_bc.push(orig_bc);
            }
        }

        // Emit rewritten callee instructions.
        var pc_map: i32[33] = [0; 33];
        var jp_at: i32[32] = [0; 32];
        var jp_rel: i32[32] = [0; 32];
        var jp_n: i64 = 0;

        for rel in c_clen {
            pc_map[rel] = es.jit_ops.len as i32;
            let cw = es.jit_ops[c_cstart + rel];
            let cop = (cw & 255) as u16;
            let ca = ((cw >> 8) & 255) as! i64;
            let cb = ((cw >> 16) & 255) as! i64;
            let cc = ((cw >> 24) & 255) as! i64;
            let caux = ((cw >> 32) as! i32) as i64;
            if cop == JOP_NOP { continue; }
            if cop == JOP_RET {
                let sr = reg_map[ca] as i64;
                if sr != dst {
                    es.jit_ops.push(jit_pack_op(JOP_MOV, dst, sr, 0, 0));
                    es.jit_bc.push(orig_bc);
                }
                es.jit_ops.push(jit_pack_op(JOP_JMP, 1, 0, 0, k + 1));
                es.jit_bc.push(orig_bc);
                continue;
            }
            if cop == JOP_RET_UNDEF {
                if undef_ci < 0 { undef_ci = jit_add_u64(es, PV_UNDEF) as i64; }
                es.jit_ops.push(jit_pack_op(JOP_CONST, dst, 0, 0, undef_ci));
                es.jit_bc.push(orig_bc);
                es.jit_ops.push(jit_pack_op(JOP_JMP, 1, 0, 0, k + 1));
                es.jit_bc.push(orig_bc);
                continue;
            }
            if cop == JOP_RET_ADD_RR {
                es.jit_ops.push(jit_pack_op(JOP_ADD_RR, dst, reg_map[cb] as i64, reg_map[cc] as i64, 0));
                es.jit_bc.push(orig_bc);
                es.jit_ops.push(jit_pack_op(JOP_JMP, 1, 0, 0, k + 1));
                es.jit_bc.push(orig_bc);
                continue;
            }
            var na = ca;
            var nb = cb;
            var nc2 = cc;
            var naux = caux;
            var is_jmp = false;

            if cop == 1 || (cop >= 25 && cop <= 33) || cop == 59 || cop == 62 || cop == 63 || cop == 102 {
                na = reg_map[ca] as i64; nb = reg_map[cb] as i64;
                if cop == 102 { is_jmp = true; }
            } else if cop == 2 || cop == 49 || cop == 50 || cop == 51 || cop == 52 || cop == 53 || cop == 103 {
                na = reg_map[ca] as i64;
                if cop >= 49 && cop <= 53 { is_jmp = true; }
            } else if cop == 3 || cop == 5 || cop == 7 || cop == 9 || cop == 11 || cop == 13 || cop == 15 ||
                      cop == 17 || cop == 19 || cop == 21 || cop == 23 || cop == 34 || cop == 65 || cop == 67 ||
                      cop == 89 || cop == 90 {
                na = reg_map[ca] as i64; nb = reg_map[cb] as i64; nc2 = reg_map[cc] as i64;
            } else if cop == 4 || cop == 6 || cop == 8 || cop == 10 || cop == 12 || cop == 14 || cop == 16 ||
                      cop == 18 || cop == 20 || cop == 22 || cop == 24 || cop == 91 {
                na = reg_map[ca] as i64; nb = reg_map[cb] as i64;
            } else if (cop >= 35 && cop <= 38) || cop == 43 || cop == 44 || cop == 47 || cop == 66 {
                na = reg_map[ca] as i64; nb = reg_map[cb] as i64; is_jmp = true;
            } else if (cop >= 39 && cop <= 42) || cop == 154 {
                na = reg_map[ca] as i64; nb = (c_f64 + cb) - caller_f64; is_jmp = true;
                if cop == 154 { nc2 = (c_f64 + cc) - caller_f64; }
            } else if cop == 45 || cop == 46 {
                na = reg_map[ca] as i64; nb = (c_const + cb) - caller_const; is_jmp = true;
            } else if cop == 48 {
                is_jmp = true;
            } else if cop == 60 {
                na = reg_map[ca] as i64; nb = (c_ic + cb) - caller_ic; is_jmp = true;
            } else if cop == 61 {
                na = reg_map[ca] as i64; nb = (c_ic + cb) - caller_ic; nc2 = (c_const + cc) - caller_const; is_jmp = true;
            }
            let emit_pc = es.jit_ops.len;
            if is_jmp {
                jp_at[jp_n] = emit_pc as i32;
                jp_rel[jp_n] = (caux - c_cstart) as i32;
                jp_n += 1;
            }
            es.jit_ops.push(jit_pack_op(cop, na, nb, nc2, naux));
            es.jit_bc.push(orig_bc);
        }
        pc_map[c_clen] = es.jit_ops.len as i32;

        for p in jp_n {
            let at = jp_at[p] as i64;
            let tgt_pc = pc_map[jp_rel[p] as i64] as i64;
            let w0 = es.jit_ops[at];
            es.jit_ops[at] = (w0 & 0xFFFFFFFF) | ((((tgt_pc as! i32) as! u32) as u64) << 32);
        }

        // Emit cold fallback stub (exact original call instruction + jump back to k + 1).
        let stub_fallback = es.jit_ops.len;
        es.jit_ops.push(orig_w);
        es.jit_bc.push(orig_bc);
        es.jit_ops.push(jit_pack_op(JOP_JMP, 1, 0, 0, k + 1));
        es.jit_bc.push(orig_bc);

        // Emit 4-u64 guard metadata and patch call site k in-place!
        let gmeta = es.jit_consts.len;
        es.jit_consts.push(fobj_u);
        es.jit_consts.push((((lver as! u32) as u64) << 32) | ((guard_prop as! u32) as u64));
        es.jit_consts.push((((stub_body_start as! u32) as u64) << 32) | ((stub_fallback as! u32) as u64));
        if !is_method {
            es.jit_consts.push((cur_global as! u32) as u64);
            es.jit_ops[k] = jit_pack_op(JOP_GUARD_GLOBAL_FN, 0, 0, 0, gmeta);
        } else {
            es.jit_consts.push((((guard_proto as! u32) as u64) << 32) | ((guard_key as! u32) as u64));
            es.jit_ops[k] = jit_pack_op(JOP_GUARD_METHOD_FN, obj_r, 0, 0, gmeta);
        }
        cur_nregs = reg_off + c_nregs;
        inlined += 1;
    }
    // The next function gets its addresses from here.
    es.jit_code.resize(es.jit_ops.len, JInst {});
    if inlined > 0 { return cur_nregs; }
    return -1;
}

// Unwind JIT exception handlers (`try`/`catch`/`finally` and `for..of` iterator close).
// Handlers live in es.jit_ret_stack[384 + base_jhp .. 384 + jhp] (zero transient regions, unbounded).
fn jit_catch_exc(
    es: Es&, base_jhp: i64, jhp: i64&, cur_bc: i64,
    fn_id: i64&, jpc: i64&, rbase: i64&, rfp: i64&,
    cur_fobj: i64&, cur_world: i64&, cur_outer_env: i64&,
    cur_this_u: u64&, cur_argc: i64&, cur_osr_env: i64&, cur_osr_base: i64&,
    cached_fn_id: i64&
) -> bool {
    while jhp > base_jhp {
        jhp -= 1;
        es.jit_ret_stack[382] = jhp as! u64;
        let h = es.jit_ret_stack[384 + jhp];
        let h_jfp = (h & 0xFFFF) as! i64;
        let h_jpc = ((h >> 16) & 0xFFFFFF) as! i64;
        let h_dst = ((h >> 40) & 255) as! i64;
        let h_catch = ((h >> 48) & 1) != 0;
        if h_catch && es.exc.k == VK_RETSIG { continue; }
        var throw_bc = cur_bc;
        if h_jfp == es.jit_fp {
            if rfp > 0 {
                let rjpc = (es.jit_ret_stack[0] & 0xFFFFFF) as! i64;
                throw_bc = if rjpc > 0 { es.jit_bc[rjpc - 1] as i64 } else { 0 };
            }
        } else if h_jfp < es.jit_fp {
            let fjpc = es.jit_frames[h_jfp].jpc as i64;
            throw_bc = if fjpc > 0 { es.jit_bc[fjpc - 1] as i64 } else { 0 };
        } else {
            continue;
        }
        if (es.jit_ops[h_jpc] & 255) == (JOP_LOOP_CATCH as u64) {
            let body_bc = ((es.jit_ops[h_jpc] >> 32) as! i32) as i64;
            if throw_bc < body_bc { continue; }
        }
        rfp = 0;
        if h_jfp < es.jit_fp {
            let fr = es.jit_frames[h_jfp];
            fn_id = fr.fn_id as i64;
            rbase = fr.rbase as i64;
            cur_fobj = fr.fobj as i64;
            cur_world = fr.world as i64;
            cur_outer_env = fr.outer_env as i64;
            cur_this_u = fr.this_u;
            cur_argc = fr.argc as i64;
            cur_osr_env = fr.osr_env as i64;
            cur_osr_base = fr.osr_base as i64;
            es.jit_fp = h_jfp;
        }
        let new_top = rbase + (es.jit_fns[fn_id].nregs as i64);
        if es.jit_sp > new_top { jit_clear_regs(es, new_top, es.jit_sp); }
        es.jit_sp = new_top;
        es.jit_regs[rbase + h_dst] = val_pack(es.exc);
        jpc = h_jpc;
        cached_fn_id = -1;
        return true;
    }
    return false;
}

// Register-pinned borrowed-slice conditional reduction loop for JOP_REDUCE (zero Env copy, zero per-row calls!).
fn jit_cond_find_off(objs: const Obj[:], props: const Prop[:], o: i64, key: i32) -> i64 {
    if key < 0 { return -1; }
    let first: i64 = objs[o].first;
    let last: i64 = objs[o].last;
    if first < 0 || last - first + 1 != (objs[o].count as i64) { return -2; }
    for p in first..last + 1 {
        if props[p].key == key && (props[p].flags & PF_DELETED) == 0 {
            if (props[p].flags & PF_ACCESSOR) != 0 { return -2; }
            return p - first;
        }
    }
    return -2;
}

fn jit_cond_reduce_fast(
    objs: const Obj[:], props: const Prop[:], els: const u64[:], strs: const Str[:],
    cp: CondPlan, el_start: i64, start_i: i64, lim: i64, sum_in: f64,
    p1_val: u64, p2_val: u64, tc1: f64, tc2: f64, ec1: f64, ec2: f64
) -> f64, i64 {
    if start_i >= lim { return sum_in, start_i; }
    let u0 = els[el_start + start_i];
    if u0 < PV_TAG || ((u0 >> 32) & 0xFFFF) != VK_OBJ { return sum_in, start_i; }
    let o0 = ((u0 as! u32) as! i32) as i64;
    if objs[o0].cls != OC_PLAIN || objs[o0].seed_idx >= 0 { return sum_in, start_i; }
    let combine: i64 = cp.combine;
    let p1k = cp.p1.key; let p1kind: i64 = cp.p1.kind; let p1cmp: i64 = cp.p1.cmp_op;
    let p2k = cp.p2.key; let p2kind: i64 = cp.p2.kind; let p2cmp: i64 = cp.p2.cmp_op;
    let t_op: i64 = cp.then_e.op; let t_top: i64 = cp.then_e.term_op;
    let tk1 = cp.then_e.k1; let tk2 = cp.then_e.k2;
    let e_op: i64 = cp.else_e.op; let e_top: i64 = cp.else_e.term_op;
    let ek1 = cp.else_e.k1; let ek2 = cp.else_e.k2;

    let off_p1 = if combine >= 1 { jit_cond_find_off(objs, props, o0, p1k) } else { -1 };
    let off_p2 = if combine >= 2 { jit_cond_find_off(objs, props, o0, p2k) } else { -1 };
    let off_t1 = if t_op != 0 && tk1 >= 0 { jit_cond_find_off(objs, props, o0, tk1) } else { -1 };
    let off_t2 = if t_op != 0 && t_top != 0 && tk2 >= 0 { jit_cond_find_off(objs, props, o0, tk2) } else { -1 };
    let off_e1 = if e_op != 0 && ek1 >= 0 { jit_cond_find_off(objs, props, o0, ek1) } else { -1 };
    let off_e2 = if e_op != 0 && e_top != 0 && ek2 >= 0 { jit_cond_find_off(objs, props, o0, ek2) } else { -1 };
    if off_p1 == -2 || off_p2 == -2 || off_t1 == -2 || off_t2 == -2 || off_e1 == -2 || off_e2 == -2 {
        return sum_in, start_i;
    }

    let p1_is_num = p1_val < PV_TAG;
    let p1_f = if p1_is_num { binary::f64_of_bits(p1_val) } else { 0.0 };
    let p1_str_atom: i32 = if p1_val >= PV_TAG && ((p1_val >> 32) & 0xFFFF) == VK_STR { strs[((p1_val as! u32) as! i32) as i64].atom } else { -1 };
    let p2_is_num = p2_val < PV_TAG;
    let p2_f = if p2_is_num { binary::f64_of_bits(p2_val) } else { 0.0 };
    let p2_str_atom: i32 = if p2_val >= PV_TAG && ((p2_val >> 32) & 0xFFFF) == VK_STR { strs[((p2_val as! u32) as! i32) as i64].atom } else { -1 };

    var max_off = off_p1;
    if off_p2 > max_off { max_off = off_p2; }
    if off_t1 > max_off { max_off = off_t1; }
    if off_t2 > max_off { max_off = off_t2; }
    if off_e1 > max_off { max_off = off_e1; }
    if off_e2 > max_off { max_off = off_e2; }

    var sum = sum_in;
    var i = start_i;
    let slice = els[el_start + start_i..el_start + lim];
    // Fast-track common 2-predicate (truthy && strict-eq-atom) record reduction without per-row opcode switches.
    if combine == 2 && p1kind == 1 && p2kind == 3 && !p2_is_num && p2_val >= PV_TAG && p2_str_atom >= 0 &&
       t_op == OP_ADD && (t_top == OP_MUL || t_top == 0) && tk1 >= 0 && (t_top == 0 || tk2 >= 0) &&
       (e_op == 0 || (e_op == OP_SUB && e_top == 0 && ek1 >= 0)) {
        for item in slice {
            if item < PV_TAG || ((item >> 32) & 0xFFFF) != VK_OBJ { break; }
            let o = ((item as! u32) as! i32) as i64;
            if objs[o].cls != OC_PLAIN || objs[o].seed_idx >= 0 { break; }
            let first: i64 = objs[o].first;
            let last: i64 = objs[o].last;
            if first < 0 || last - first + 1 != (objs[o].count as i64) || first + max_off > last { break; }
            let pp1 = first + off_p1;
            if props[pp1].key != p1k || (props[pp1].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
            let u1 = props[pp1].v;
            var take = false;
            if u1 == PV_TRUE {
                let pp2 = first + off_p2;
                if props[pp2].key != p2k || (props[pp2].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                let u2 = props[pp2].v;
                if u2 == p2_val {
                    take = true;
                } else if u2 >= PV_TAG && ((u2 >> 32) & 0xFFFF) == VK_STR && p2_str_atom >= 0 {
                    let a2 = strs[((u2 as! u32) as! i32) as i64].atom;
                    if a2 >= 0 { take = a2 == p2_str_atom; } else { break; }
                } else if u2 >= PV_TAG && ((u2 >> 32) & 0xFFFF) == VK_BIG {
                    break;
                }
            } else if u1 != PV_FALSE && u1 != PV_UNDEF && u1 != PV_NULL {
                break;
            }
            if take {
                let pt1 = first + off_t1;
                if props[pt1].key != tk1 || (props[pt1].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                let uv1 = props[pt1].v;
                if uv1 >= PV_TAG { break; }
                let v1 = binary::f64_of_bits(uv1);
                if t_top == OP_MUL {
                    let pt2 = first + off_t2;
                    if props[pt2].key != tk2 || (props[pt2].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                    let uv2 = props[pt2].v;
                    if uv2 >= PV_TAG { break; }
                    sum += v1 * binary::f64_of_bits(uv2);
                } else {
                    sum += v1;
                }
            } else if e_op == OP_SUB {
                let pe1 = first + off_e1;
                if props[pe1].key != ek1 || (props[pe1].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                let uv1 = props[pe1].v;
                if uv1 >= PV_TAG { break; }
                sum -= binary::f64_of_bits(uv1);
            }
            i += 1;
        }
        return sum, i;
    }
    for item in slice {
        if item < PV_TAG || ((item >> 32) & 0xFFFF) != VK_OBJ { break; }
        let o = ((item as! u32) as! i32) as i64;
        if objs[o].cls != OC_PLAIN || objs[o].seed_idx >= 0 { break; }
        let first: i64 = objs[o].first;
        let last: i64 = objs[o].last;
        if first < 0 || last - first + 1 != (objs[o].count as i64) || first + max_off > last { break; }
        var take = true;
        if combine >= 1 {
            let pp1 = first + off_p1;
            if pp1 > last || props[pp1].key != p1k || (props[pp1].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
            let u1 = props[pp1].v;
            if p1kind == 1 || p1kind == 2 {
                var tr = false;
                if u1 == PV_TRUE { tr = true; }
                else if u1 == PV_FALSE || u1 == PV_UNDEF || u1 == PV_NULL { tr = false; }
                else if u1 < PV_TAG { let n = binary::f64_of_bits(u1); tr = !(n == 0.0 || n != n); }
                else {
                    let k = (u1 >> 32) & 0xFFFF;
                    if k == VK_OBJ { tr = !objs[pv_r(u1)].html_dda; }
                    else if k == VK_SYM { tr = true; }
                    else if k == VK_STR { tr = strs[((u1 as! u32) as! i32) as i64].len > 0; }
                    else { break; }
                }
                take = if p1kind == 1 { tr } else { !tr };
            } else if p1kind == 3 || p1kind == 4 {
                var eq = false;
                if u1 < PV_TAG {
                    eq = p1_is_num && binary::f64_of_bits(u1) == p1_f;
                } else if p1_is_num {
                    eq = false;
                } else if u1 == p1_val {
                    eq = true;
                } else {
                    let k = (u1 >> 32) & 0xFFFF;
                    if k == ((p1_val >> 32) & 0xFFFF) {
                        if k == VK_STR {
                            let a1 = strs[((u1 as! u32) as! i32) as i64].atom;
                            if a1 >= 0 && p1_str_atom >= 0 { eq = a1 == p1_str_atom; } else { break; }
                        } else if k == VK_BIG { break; }
                    }
                }
                take = if p1kind == 3 { eq } else { !eq };
            } else {
                if u1 >= PV_TAG || !p1_is_num { break; }
                let x = binary::f64_of_bits(u1);
                take = if p1cmp == OP_LT { x < p1_f } else if p1cmp == OP_GT { x > p1_f } else if p1cmp == OP_LE { x <= p1_f } else { x >= p1_f };
            }
            if (combine == 2 && take) || (combine == 3 && !take) {
                let pp2 = first + off_p2;
                if pp2 > last || props[pp2].key != p2k || (props[pp2].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                let u2 = props[pp2].v;
                if p2kind == 1 || p2kind == 2 {
                    var tr = false;
                    if u2 == PV_TRUE { tr = true; }
                    else if u2 == PV_FALSE || u2 == PV_UNDEF || u2 == PV_NULL { tr = false; }
                    else if u2 < PV_TAG { let n = binary::f64_of_bits(u2); tr = !(n == 0.0 || n != n); }
                    else {
                        let k = (u2 >> 32) & 0xFFFF;
                        if k == VK_OBJ { tr = !objs[pv_r(u2)].html_dda; }
                        else if k == VK_SYM { tr = true; }
                        else if k == VK_STR { tr = strs[((u2 as! u32) as! i32) as i64].len > 0; }
                        else { break; }
                    }
                    take = if p2kind == 1 { tr } else { !tr };
                } else if p2kind == 3 || p2kind == 4 {
                    var eq = false;
                    if u2 < PV_TAG {
                        eq = p2_is_num && binary::f64_of_bits(u2) == p2_f;
                    } else if p2_is_num {
                        eq = false;
                    } else if u2 == p2_val {
                        eq = true;
                    } else {
                        let k = (u2 >> 32) & 0xFFFF;
                        if k == ((p2_val >> 32) & 0xFFFF) {
                            if k == VK_STR {
                                let a2 = strs[((u2 as! u32) as! i32) as i64].atom;
                                if a2 >= 0 && p2_str_atom >= 0 { eq = a2 == p2_str_atom; } else { break; }
                            } else if k == VK_BIG { break; }
                        }
                    }
                    take = if p2kind == 3 { eq } else { !eq };
                } else {
                    if u2 >= PV_TAG || !p2_is_num { break; }
                    let x = binary::f64_of_bits(u2);
                    take = if p2cmp == OP_LT { x < p2_f } else if p2cmp == OP_GT { x > p2_f } else if p2cmp == OP_LE { x <= p2_f } else { x >= p2_f };
                }
            }
        }
        if take {
            if t_op != 0 {
                var v1 = tc1;
                if tk1 >= 0 {
                    let pt1 = first + off_t1;
                    if pt1 > last || props[pt1].key != tk1 || (props[pt1].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                    let uv1 = props[pt1].v;
                    if uv1 >= PV_TAG { break; }
                    v1 = binary::f64_of_bits(uv1);
                } else if tk1 == -2 { v1 = i as f64; }
                var term = v1;
                if t_top != 0 {
                    var v2 = tc2;
                    if tk2 >= 0 {
                        let pt2 = first + off_t2;
                        if pt2 > last || props[pt2].key != tk2 || (props[pt2].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                        let uv2 = props[pt2].v;
                        if uv2 >= PV_TAG { break; }
                        v2 = binary::f64_of_bits(uv2);
                    } else if tk2 == -2 { v2 = i as f64; }
                    if t_top == OP_MUL { term = v1 * v2; }
                    else if t_top == OP_ADD { term = v1 + v2; }
                    else if t_top == OP_SUB { term = v1 - v2; }
                    else if t_top == OP_DIV { term = v1 / v2; }
                    else { term = leaf_math(t_top, v1, v2); }
                }
                if t_op == OP_ADD { sum += term; }
                else if t_op == OP_SUB { sum -= term; }
                else if t_op == OP_MUL { sum *= term; }
                else if t_op == OP_DIV { sum /= term; }
                else { sum = leaf_math(t_op, sum, term); }
            }
        } else if e_op != 0 {
            var v1 = ec1;
            if ek1 >= 0 {
                let pe1 = first + off_e1;
                if pe1 > last || props[pe1].key != ek1 || (props[pe1].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                let uv1 = props[pe1].v;
                if uv1 >= PV_TAG { break; }
                v1 = binary::f64_of_bits(uv1);
            } else if ek1 == -2 { v1 = i as f64; }
            var term = v1;
            if e_top != 0 {
                var v2 = ec2;
                if ek2 >= 0 {
                    let pe2 = first + off_e2;
                    if pe2 > last || props[pe2].key != ek2 || (props[pe2].flags & (PF_DELETED | PF_ACCESSOR)) != 0 { break; }
                    let uv2 = props[pe2].v;
                    if uv2 >= PV_TAG { break; }
                    v2 = binary::f64_of_bits(uv2);
                } else if ek2 == -2 { v2 = i as f64; }
                if e_top == OP_MUL { term = v1 * v2; }
                else if e_top == OP_ADD { term = v1 + v2; }
                else if e_top == OP_SUB { term = v1 - v2; }
                else if e_top == OP_DIV { term = v1 / v2; }
                else { term = leaf_math(e_top, v1, v2); }
            }
            if e_op == OP_ADD { sum += term; }
            else if e_op == OP_SUB { sum -= term; }
            else if e_op == OP_MUL { sum *= term; }
            else if e_op == OP_DIV { sum /= term; }
            else { sum = leaf_math(e_op, sum, term); }
        }
        i += 1;
    }
    return sum, i;
}

// Zero-sync native DOM host_leaf trampoline for JIT calls/getters/setters.
fn jit_call_host_leaf(es: Es&, hl_op: i64, recv_u: u64, a0_u: u64, a1_u: u64, arg_ptr: i64, argc: i64, cur_world: i64, callee_f: i64) -> u64, bool {
    let wr = world_realm(cur_world);
    if hl_op == 0 && wr >= 0 && wr < es.realms.len && es.realms[wr].trace_nodes > 0 { return PV_UNDEF, false; }
    let sp0 = es.sp;
    let need = sp0 + 2 + argc;
    if need > es.stack.len { es.stack.resize(need + 64, v_undef()); }
    es.stack[sp0] = if callee_f >= 0 { v_obj(callee_f) } else { v_undef() };
    es.stack[sp0 + 1] = val_unpack(recv_u);
    if arg_ptr >= 0 {
        for k in argc { es.stack[sp0 + 2 + k] = val_unpack(es.jit_regs[arg_ptr + k]); }
    } else {
        if argc >= 1 { es.stack[sp0 + 2] = val_unpack(a0_u); }
        if argc >= 2 { es.stack[sp0 + 3] = val_unpack(a1_u); }
    }
    es.sp = need;
    let prev_bfp = es.builtin_fp;
    let prev_br = es.builtin_realm;
    es.builtin_fp = es.fp;
    es.builtin_realm = wr;
    let ok = host_leaf(es, hl_op, sp0 + 2, argc);
    es.builtin_fp = prev_bfp;
    es.builtin_realm = prev_br;
    if ok {
        let rv = es.stack[sp0];
        es.sp = sp0;
        return val_pack(rv), true;
    }
    es.sp = sp0;
    return PV_UNDEF, false;
}

// Unwrap up to 4 layers of OC_BOUND, Function.prototype.call (201), and Function.prototype.apply (202).
// May materialize unpacked args into es.jit_regs[tmp_sp_saved .. es.jit_sp]; caller must restore es.jit_sp.
fn jit_unwrap_call(
    es: Es&,
    fn_u: u64&, this_u: u64&, a0_u: u64&, a1_u: u64&, arg_ptr: i64&, argc: i64&,
    f: i64&, cls: i8&, tmp_sp_saved: i64&
) {
    var iter: i64 = 0;
    while iter < 4 {
        if cls == OC_BOUND {
            let bn: i64 = es.objs[f].el_len;
            if bn < 1 { break; }
            let bs: i64 = es.objs[f].el_start;
            let ba_cnt = bn - 1;
            if ba_cnt == 0 {
                this_u = es.els[bs];
                f = es.objs[f].a;
                fn_u = pv_tag(VK_OBJ, f as i32);
                cls = es.objs[f].cls;
                iter += 1;
                continue;
            }
            if ba_cnt == 1 && argc <= 1 {
                let ba0 = es.els[bs + 1];
                this_u = es.els[bs];
                f = es.objs[f].a;
                fn_u = pv_tag(VK_OBJ, f as i32);
                cls = es.objs[f].cls;
                if argc == 0 { a0_u = ba0; argc = 1; arg_ptr = -1; }
                else { a1_u = a0_u; a0_u = ba0; argc = 2; arg_ptr = -1; }
                iter += 1;
                continue;
            }
            let tot = ba_cnt + argc;
            if tot <= 32 {
                if tmp_sp_saved < 0 { tmp_sp_saved = es.jit_sp; }
                let dst = es.jit_sp;
                jit_ensure_regs(es, dst + tot);
                for k in ba_cnt { es.jit_regs[dst + k] = es.els[bs + 1 + k]; }
                if arg_ptr >= 0 {
                    for k in argc { es.jit_regs[dst + ba_cnt + k] = es.jit_regs[arg_ptr + k]; }
                } else {
                    if argc >= 1 { es.jit_regs[dst + ba_cnt] = a0_u; }
                    if argc >= 2 { es.jit_regs[dst + ba_cnt + 1] = a1_u; }
                }
                es.jit_sp = dst + tot;
                this_u = es.els[bs];
                f = es.objs[f].a;
                fn_u = pv_tag(VK_OBJ, f as i32);
                cls = es.objs[f].cls;
                argc = tot;
                arg_ptr = dst;
                a0_u = if tot >= 1 { es.jit_regs[dst] } else { PV_UNDEF };
                a1_u = if tot >= 2 { es.jit_regs[dst + 1] } else { PV_UNDEF };
                iter += 1;
                continue;
            }
            break;
        }
        if cls == OC_NATIVE && es.objs[f].a == 201 {
            if this_u < PV_TAG || ((this_u >> 32) & 0xFFFF) != VK_OBJ { break; }
            let f2: i64 = pv_r(this_u);
            let cls2 = es.objs[f2].cls;
            if cls2 != OC_NATIVE && cls2 != OC_FUNC && cls2 != OC_BOUND { break; }
            if argc == 0 {
                fn_u = this_u; f = f2; cls = cls2;
                this_u = PV_UNDEF; a0_u = PV_UNDEF; a1_u = PV_UNDEF; arg_ptr = -1;
            } else if argc == 1 {
                fn_u = this_u; f = f2; cls = cls2;
                this_u = a0_u; argc = 0; a0_u = PV_UNDEF; a1_u = PV_UNDEF; arg_ptr = -1;
            } else if argc == 2 {
                fn_u = this_u; f = f2; cls = cls2;
                this_u = a0_u; a0_u = a1_u; a1_u = PV_UNDEF; argc = 1;
                arg_ptr = if arg_ptr >= 0 { arg_ptr + 1 } else { -1 };
            } else if arg_ptr >= 0 {
                fn_u = this_u; f = f2; cls = cls2;
                this_u = es.jit_regs[arg_ptr];
                argc -= 1; arg_ptr += 1;
                a0_u = es.jit_regs[arg_ptr];
                a1_u = es.jit_regs[arg_ptr + 1];
            } else {
                break;
            }
            iter += 1;
            continue;
        }
        if cls == OC_NATIVE && es.objs[f].a == 202 && argc <= 2 {
            if this_u < PV_TAG || ((this_u >> 32) & 0xFFFF) != VK_OBJ { break; }
            let f2: i64 = pv_r(this_u);
            let cls2 = es.objs[f2].cls;
            if cls2 != OC_NATIVE && cls2 != OC_FUNC && cls2 != OC_BOUND { break; }
            if argc < 2 || a1_u == PV_UNDEF || a1_u == PV_NULL {
                fn_u = this_u; f = f2; cls = cls2;
                this_u = if argc >= 1 { a0_u } else { PV_UNDEF };
                argc = 0; a0_u = PV_UNDEF; a1_u = PV_UNDEF; arg_ptr = -1;
                iter += 1;
                continue;
            }
            if a1_u >= PV_TAG && ((a1_u >> 32) & 0xFFFF) == VK_OBJ {
                let ao: i64 = pv_r(a1_u);
                let acls = es.objs[ao].cls;
                var unwrap_ok = false;
                if acls == OC_ARRAY && es.objs[ao].count == 0 && es.objs[ao].seed_idx < 0 &&
                   es.objs[ao].el_len <= es.objs[ao].el_cap && (es.objs[ao].el_len as i64) <= 16 {
                    let ap: i64 = es.objs[ao].proto;
                    let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm as i64 } else { -1 };
                    if ap >= 0 && r_ao >= 0 && (ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) &&
                       jit_realm_arr_plain(es, r_ao) {
                        unwrap_ok = true;
                    }
                } else if acls == OC_ARGUMENTS && es.objs[ao].seed_idx < 0 &&
                          es.objs[ao].el_len <= es.objs[ao].el_cap && (es.objs[ao].el_len as i64) <= 16 {
                    if es.objs[ao].d == 1 {
                        if es.objs[ao].count == 0 && scan_items(es, ao) == ao {
                            let alen0: i64 = es.objs[ao].el_len;
                            let as0: i64 = es.objs[ao].el_start;
                            var no_holes = true;
                            for k in alen0 { if es.els[as0 + k] == PV_HOLE { no_holes = false; break; } }
                            unwrap_ok = no_holes;
                        }
                    } else if es.objs[ao].count == 3 {
                        let ap: i64 = es.objs[ao].proto;
                        if plain_object_proto_for(es, ap) {
                            let el_f = (es.objs[ao].el_len as i64) as f64;
                            let sym_it = key_sym(SYM_ITERATOR);
                            var seen_len = false;
                            var seen_it = false;
                            var seen_cal = false;
                            var props_ok = true;
                            var ap_i: i64 = es.objs[ao].first;
                            var steps: i64 = 0;
                            while ap_i >= 0 && steps < 8 {
                                let pr = es.props[ap_i];
                                if (pr.flags & PF_DELETED) == 0 {
                                    let pk: i64 = pr.key;
                                    if pk == A_LENGTH {
                                        if (pr.flags & PF_ACCESSOR) != 0 || pr.v >= PV_TAG || binary::f64_of_bits(pr.v) != el_f {
                                            props_ok = false; break;
                                        }
                                        seen_len = true;
                                    } else if pk == sym_it {
                                        seen_it = true;
                                    } else if pk == A_CALLEE {
                                        seen_cal = true;
                                    } else {
                                        props_ok = false; break;
                                    }
                                }
                                ap_i = pr.next;
                                steps += 1;
                            }
                            if props_ok && ap_i < 0 && seen_len && seen_it && seen_cal {
                                unwrap_ok = true;
                            }
                        }
                    }
                }
                if unwrap_ok {
                    let alen: i64 = es.objs[ao].el_len;
                    let as_: i64 = es.objs[ao].el_start;
                    fn_u = this_u; f = f2; cls = cls2;
                    this_u = a0_u;
                    argc = alen;
                    if alen == 0 {
                        a0_u = PV_UNDEF; a1_u = PV_UNDEF; arg_ptr = -1;
                    } else if alen == 1 {
                        let u0 = es.els[as_];
                        a0_u = if u0 == PV_HOLE { PV_UNDEF } else { u0 };
                        a1_u = PV_UNDEF; arg_ptr = -1;
                    } else if alen == 2 {
                        let u0 = es.els[as_];
                        let u1 = es.els[as_ + 1];
                        a0_u = if u0 == PV_HOLE { PV_UNDEF } else { u0 };
                        a1_u = if u1 == PV_HOLE { PV_UNDEF } else { u1 };
                        arg_ptr = -1;
                    } else {
                        if tmp_sp_saved < 0 { tmp_sp_saved = es.jit_sp; }
                        let dst = es.jit_sp;
                        jit_ensure_regs(es, dst + alen);
                        for k in alen {
                            let ek = es.els[as_ + k];
                            es.jit_regs[dst + k] = if ek == PV_HOLE { PV_UNDEF } else { ek };
                        }
                        es.jit_sp = dst + alen;
                        arg_ptr = dst;
                        a0_u = es.jit_regs[dst];
                        a1_u = es.jit_regs[dst + 1];
                    }
                    iter += 1;
                    continue;
                }
            }
            break;
        }
        break;
    }
    // A later apply or bind can replace a materialized argument list
    // with values held entirely in a0_u and a1_u.
    if tmp_sp_saved >= 0 && arg_ptr < 0 {
        jit_clear_regs(es, tmp_sp_saved, es.jit_sp);
        es.jit_sp = tmp_sp_saved;
        tmp_sp_saved = -1;
    }
}

// Run a JIT-compiled callback with contiguous args at es.jit_regs[cb_arg_ptr .. cb_arg_ptr + cb_argc].
recursive fn jit_run_cb_u64(
    es: Es&, cb: i64, cfn_id: i64, fw: i64, c_this: u64,
    cb_arg_ptr: i64, cb_argc: i64, limit: i64
) -> i64, u64 {
    let cfn = es.jit_fns[cfn_id];
    let cflags: i64 = cfn.flags;
    var c_outer = es.objs[cb].b;
    if c_outer <= -2 {
        c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
        es.objs[cb].b = c_outer;
    }
    let child_rbase = es.jit_sp;
    let cnregs: i64 = cfn.nregs;
    jit_ensure_regs(es, child_rbase + cnregs);
    es.jit_sp = child_rbase + cnregs;
    let cnslots: i64 = cfn.nslots;
    if (cflags & (JF_OWN_ENV as i64)) != 0 {
        for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
        c_outer = jit_init_own_env(es, cb, fw, cfn, c_outer, c_this, PV_UNDEF, cb_argc, child_rbase, -1, cb_arg_ptr, PV_UNDEF, PV_UNDEF);
    } else if (cflags & (JF_FAST_SELF as i64)) != 0 && (cflags & TF_SIMPLE_PARAMS) != 0 && cfn.param_start >= 0 {
        let ps: i64 = cfn.param_start;
        if ps > 0 { for k in ps { es.jit_regs[child_rbase + k] = PV_UNDEF; } }
        let nc = min(cb_argc, cfn.nparams as i64);
        for k in nc { es.jit_regs[child_rbase + ps + k] = es.jit_regs[cb_arg_ptr + k]; }
        if ps + nc < cnslots { for k in ps + nc..cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; } }
    } else {
        for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
        if (cflags & (JF_FAST_SELF as i64)) == 0 {
            if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
            let ctm = es.tmpls[cfn.tmpl];
            if ctm.home_slot >= 0 && es.objs[cb].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[cb].c as i32); }
            if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, cb as i32); }
            if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, cb, fw, cfn.tmpl as i64, cb_argc, -1, cb_arg_ptr, PV_UNDEF, PV_UNDEF); }
        }
        if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, cb as i32); }
        if cfn.param_start >= 0 {
            let nc = min(cb_argc, cfn.nparams as i64);
            let ps: i64 = cfn.param_start;
            for k in nc { es.jit_regs[child_rbase + ps + k] = es.jit_regs[cb_arg_ptr + k]; }
        }
        if (cflags & (JF_HAS_REST as i64)) != 0 {
            let rm = es.jit_ic[cfn.ic_len];
            es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, cb_argc, -1, cb_arg_ptr, PV_UNDEF, PV_UNDEF);
        }
    }
    es.jit_depth += 1;
    let nst, nret, _ = jit_exec(
        es, cfn_id, cfn.code_start as i64, child_rbase, cb, fw, c_outer, c_this, cb_argc, -1, 0, false, limit, false
    );
    es.jit_depth -= 1;
    jit_clear_regs(es, child_rbase, child_rbase + (es.jit_fns[cfn_id].nregs as i64));
    es.jit_sp = child_rbase;
    return nst, nret;
}

fn jit_init_cb_ctx(es: Es&, fw: i64, cb_base_jfp: i64, cb_base_jhp: i64) -> JCallCtx, bool {
    if es.has_html_dda { return JCallCtx {}, false; }
    let cr = world_realm(fw);
    let glob = es.realms[cr].global as i32;
    let wkey: i32 = if world_off(fw) == 0 { glob } else { world_iso(es, fw) as i32 };
    if wkey < 0 { return JCallCtx {}, false; }
    let obj_p = intrinsic_in(es, cr, P_OBJECT) as i32;
    let arr_p = intrinsic_in(es, cr, P_ARRAY) as i32;
    let str_p = intrinsic_in(es, cr, P_STRING) as i32;
    let rthis = realm_this(es, fw);
    let gthis = if rthis >= 0 { pv_tag(VK_OBJ, rthis as i32) } else { PV_UNDEF };
    let rt0 = realm_this(es, world_make(cr, 0));
    let rt0_u = if rt0 >= 0 { pv_tag(VK_OBJ, rt0 as i32) } else { PV_UNDEF };
    let cdoc = if cr == es.shown { es.doc } else { es.realms[cr].doc };
    let doc_u = if cdoc >= 0 && cdoc < es.nodes.len && es.nodes[cdoc].wrap >= 0 { pv_tag(VK_OBJ, es.nodes[cdoc].wrap) } else { PV_UNDEF };
    let cur_arr_plain = if cr < 64 && jit_rpa_ver[cr] == es.proto_ver && jit_rpa_ap[cr] == arr_p { jit_rpa_ok[cr] } else { jit_realm_arr_plain(es, cr) };
    let cur_pa_ok = if cr == 0 { cur_arr_plain } else if jit_rpa_ver[0] == es.proto_ver && jit_rpa_ap[0] == (P_ARRAY as i32) { jit_rpa_ok[0] } else { jit_realm_arr_plain(es, 0) };
    let iso_r: i32 = if world_off(fw) == 0 { -2 } else if !es.node_proto_mutated { cr as i32 } else { -1 };
    let rem_frames = MAX_JS_FRAMES - (es.fp + (cb_base_jfp - jit_first_frame(es, cb_base_jfp)) + 1);
    let cap_cfp = if rem_frames > 0 { min(JIT_CALL_DEPTH, rem_frames) } else { 0 };
    return JCallCtx {
        world: fw, init_world: fw, global: glob, world_key: wkey,
        iso1: es.realms[cr].alone as i32,
        iso_realm: iso_r,
        global_this: gthis,
        realm_this_0: rt0_u,
        doc_u: doc_u,
        gc_gen: es.jit_gc_gen as i32,
        base_lver: (es.proto_ver * 2) as! i32,
        kept_any: es.kept_any,
        init_cfp: 0, max_cfp: cap_cfp,
        base_jfp: cb_base_jfp, base_jhp: cb_base_jhp, jhp: cb_base_jhp,
        can_fast_ret: true, plain_arr_ok: cur_pa_ok,
        iso_node_ok: !es.node_proto_mutated,
        cur_obj_proto: obj_p, cur_arr_proto: arr_p, cur_str_proto: str_p,
        cur_arr_plain: cur_arr_plain,
        str_plain: jit_realm_str_plain(es, cr, str_p, cur_arr_plain),
        trap_cfp: -1,
        iter_plain_proto: es.iter_plain_proto, iter_plain_ver: es.iter_plain_ver,
    }, true;
}

// Run a JF_FAST_CALL callback directly through jit_run_call (zero jit_exec overhead);
// if jit_run_call bails early (allocation/slow-op/throw/turn-limit), seamlessly resume
// THAT exact invocation in jit_exec without re-calling the callback!
recursive fn jit_run_cb_fast(
    es: Es&, cb: i64, cfn_id: i64, fw: i64, c_this: u64,
    cb_arg_ptr: i64, cb_argc: i64, limit: i64,
    ctx: JCallCtx&, coll_co: i64, coll_e: i64, coll_iter_slot: i64, coll_kind: i64
) -> i64, u64, bool {
    let cb_base_jfp = es.jit_fp;
    if es.jit_ret_stack.len < 512 { es.jit_ret_stack.resize(512, 0); }
    let cb_base_jhp = es.jit_ret_stack[382] as! i64;
    // A previous callback or getter can materialize document.all mid-iteration.
    if es.has_html_dda || ctx.gc_gen != (es.jit_gc_gen as i32) || ctx.base_lver != ((es.proto_ver * 2) as! i32) ||
       ctx.kept_any != es.kept_any || ctx.base_jfp != cb_base_jfp || ctx.base_jhp != cb_base_jhp {
        let nctx, okc = jit_init_cb_ctx(es, fw, cb_base_jfp, cb_base_jhp);
        if !okc {
            if coll_co >= 0 {
                var io = if es.jit_regs[coll_iter_slot] >= PV_TAG && ((es.jit_regs[coll_iter_slot] >> 32) & 0xFFFF) == VK_OBJ { pv_r(es.jit_regs[coll_iter_slot]) as i64 } else { -1 };
                if io < 0 { io = obj_new(es, -1, OC_ITER); es.objs[io].a = coll_kind; es.jit_regs[coll_iter_slot] = pv_tag(VK_OBJ, io as i32); }
                es.objs[io].b = es.objs[coll_co].a; es.objs[io].c = coll_e;
            }
            let nst, nret = jit_run_cb_u64(es, cb, cfn_id, fw, c_this, cb_arg_ptr, cb_argc, limit);
            return nst, nret, true;
        }
        ctx = nctx;
    }
    var cb_outer = es.objs[cb].b;
    if cb_outer <= -2 {
        cb_outer = seed_env_for(es, world_realm(fw), -2 - cb_outer);
        es.objs[cb].b = cb_outer;
    }
    let cfn = es.jit_fns[cfn_id];
    let cflags = cfn.flags;
    let child_rbase = es.jit_sp;
    let cnregs: i64 = cfn.nregs;
    if child_rbase + max(cnregs, 2048) > es.jit_regs.len { jit_ensure_regs(es, child_rbase + max(cnregs, 4096)); }
    if ctx.max_cfp > 0 && cb_base_jfp + ctx.max_cfp > es.jit_frames.len {
        es.jit_frames.resize(cb_base_jfp + ctx.max_cfp, JFrame {});
    }
    if 384 + cb_base_jhp + 64 > es.jit_ret_stack.len { es.jit_ret_stack.resize(384 + cb_base_jhp + 128, 0); }
    if jit_ascii_gen != jit_g_gc_gen {
        for k in 128 { jit_ascii_str[k] = -1; }
        jit_ascii_gen = jit_g_gc_gen;
    }
    let cnslots: i64 = cfn.nslots;
    let ps: i64 = cfn.param_start;
    let np: i64 = cfn.nparams;
    let fast_self = (cflags & JF_FAST_SELF) != 0;
    let ts: i64 = cfn.this_slot;
    if ps >= 0 && (cflags & (TF_SIMPLE_PARAMS as u16)) != 0 && (fast_self || ts < ps) && cfn.self_slot < 0 {
        if !fast_self && ts >= 0 { es.jit_regs[child_rbase + ts] = c_this; }
        let nc = min(cb_argc, np);
        for k in nc { es.jit_regs[child_rbase + ps + k] = es.jit_regs[cb_arg_ptr + k]; }
        if ps + nc < cnslots { for k in ps + nc..cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; } }
    } else {
        for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
        if !fast_self && ts >= 0 { es.jit_regs[child_rbase + ts] = c_this; }
        if cfn.self_slot >= 0 { es.jit_regs[child_rbase + cfn.self_slot] = pv_tag(VK_OBJ, cb as i32); }
        if ps >= 0 {
            let nc = min(cb_argc, np);
            for k in nc { es.jit_regs[child_rbase + ps + k] = es.jit_regs[cb_arg_ptr + k]; }
        }
    }
    es.jit_sp = child_rbase + cnregs;
    let init_wkey = ctx.world_key;
    let init_iso_r = ctx.iso_realm;
    let init_this = ctx.global_this;
    ctx.fn_id = cfn_id; ctx.jpc = cfn.code_start; ctx.rbase = child_rbase;
    ctx.fobj = cb; ctx.outer_env = cb_outer; ctx.this_u = c_this; ctx.argc = cb_argc;
    ctx.turns = JIT_LOOP_TURNS; ctx.world = fw; ctx.osr_env = -1; ctx.osr_base = 0;
    ctx.init_cfp = 0; ctx.jhp = cb_base_jhp;
    ctx.iter_plain_proto = es.iter_plain_proto; ctx.iter_plain_ver = es.iter_plain_ver;
    var no_limit = limit;
    let new_cfp, peak_top, fast_ret_u, how = jit_run_served(es, ctx, no_limit, HeapMark {}, false);
    ctx.init_world = fw;
    ctx.world_key = init_wkey;
    ctx.iso_realm = init_iso_r;
    ctx.global_this = init_this;
    if how == JIT_SERVED_DONE {
        if peak_top > child_rbase { jit_clear_regs(es, child_rbase, peak_top); }
        es.jit_sp = child_rbase;
        es.jit_fp = cb_base_jfp;
        es.jit_ret_stack[382] = cb_base_jhp as! u64;
        return JIT_DONE_OK, fast_ret_u, false;
    }
    es.jit_fp = cb_base_jfp + new_cfp;
    let cur_top = ctx.rbase + es.jit_fns[ctx.fn_id].nregs;
    if peak_top > cur_top { jit_clear_regs(es, cur_top, peak_top); }
    es.jit_sp = cur_top;
    es.jit_ret_stack[382] = ctx.jhp as! u64;
    if coll_co >= 0 {
        var io = if es.jit_regs[coll_iter_slot] >= PV_TAG && ((es.jit_regs[coll_iter_slot] >> 32) & 0xFFFF) == VK_OBJ { pv_r(es.jit_regs[coll_iter_slot]) as i64 } else { -1 };
        if io < 0 {
            io = obj_new(es, -1, OC_ITER);
            es.objs[io].a = coll_kind;
            es.jit_regs[coll_iter_slot] = pv_tag(VK_OBJ, io as i32);
        }
        es.objs[io].b = es.objs[coll_co].a;
        es.objs[io].c = coll_e;
    }
    es.jit_depth += 1;
    let nst, nret, _ = jit_exec(
        es, ctx.fn_id, ctx.jpc, ctx.rbase, ctx.fobj, ctx.world, ctx.outer_env,
        ctx.this_u, ctx.argc, ctx.osr_env, ctx.osr_base, false, limit, false,
        cb_base_jfp, cb_base_jhp, -1, how == JIT_SERVED_THREW
    );
    es.jit_depth -= 1;
    es.jit_ret_stack[382] = cb_base_jhp as! u64;
    es.jit_fp = cb_base_jfp;
    let clr_hi = max(es.jit_sp, child_rbase + es.jit_fns[cfn_id].nregs);
    jit_clear_regs(es, child_rbase, clr_hi);
    es.jit_sp = child_rbase;
    return nst, nret, true;
}

// Zero-sync JIT fast path for Map.prototype.forEach(807) and Set.prototype.forEach(826)
// with GC-compaction-safe OC_ITER cursor tracking on fallback/GC.
recursive fn jit_try_coll_foreach(
    es: Es&, f: i64, nid: i64, recv_u: u64, a0_u: u64, a1_u: u64, argc: i64,
    fn_id: i64, jpc: i64, rbase: i64, a: i64, cur_argc: i64,
    cur_fobj: i64, cur_world: i64, cur_outer_env: i64&, cur_osr_env: i64&,
    cur_osr_base: i64, cur_this_u: u64, cur_is_pre: bool,
    base_jfp: i64, limit: i64&, before: HeapMark, cached_fn_id: i64&
) -> u64, bool, bool {
    if es.debug_bps.count != 0 || es.debug_step != 0 || es.page_trap >= 0 { return PV_UNDEF, false, true; }
    if es.depth + es.jit_depth >= MAX_RUNS || es.fp + (es.jit_fp - base_jfp) + 2 >= MAX_JS_FRAMES { return PV_UNDEF, false, true; }
    if es.realms[world_realm(cur_world)].debug_mask != 0 { return PV_UNDEF, false, true; }
    if es.kept_any && cur_is_pre && es.objs[f].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false, true; }
    if recv_u < PV_TAG || ((recv_u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false, true; }
    if argc < 1 || a0_u < PV_TAG || ((a0_u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false, true; }
    let co: i64 = pv_r(recv_u);
    let want_cls: i8 = if nid == 826 { OC_SET as i8 } else { OC_MAP as i8 };
    if es.objs[co].cls != want_cls { return PV_UNDEF, false, true; }
    if es.kept_any && cur_is_pre && es.objs[co].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false, true; }
    let cb: i64 = pv_r(a0_u);
    if es.kept_any && cur_is_pre && es.objs[cb].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false, true; }
    let tab0: i64 = es.objs[co].a;
    let sz0: i64 = es.maptabs[tab0].size;
    if sz0 == 0 {
        let cb_cls = es.objs[cb].cls;
        if cb_cls != OC_FUNC && cb_cls != OC_NATIVE && cb_cls != OC_BOUND { return PV_UNDEF, false, true; }
        return PV_UNDEF, true, true;
    }
    if es.objs[cb].cls != OC_FUNC { return PV_UNDEF, false, true; }
    let fw = fn_world(es.objs[cb].pv);
    if es.realms[world_realm(fw)].debug_mask != 0 { return PV_UNDEF, false, true; }
    let cbt = es.objs[cb].a;
    let cbtf: i64 = es.tmpls[cbt].flags;
    if (cbtf & (TF_CTOR | TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS)) != 0 { return PV_UNDEF, false, true; }
    if cbt >= es.jit_tmpl_state.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    var cfn_id: i64 = -1;
    let st = es.jit_tmpl_state[cbt] as i64;
    if st >= JIT_FN_BASE {
        cfn_id = st - JIT_FN_BASE;
    } else if st < 0 {
        return PV_UNDEF, false, true;
    } else if st + sz0 >= JIT_WARM {
        cfn_id = jit_compile(es, cbt);
        if cfn_id < 0 { es.jit_tmpl_state[cbt] = -1; return PV_UNDEF, false, true; }
        es.jit_tmpl_state[cbt] = (JIT_FN_BASE + cfn_id) as i32;
    } else {
        cfn_id = jit_get_fn_for_call(es, cb);
        if cfn_id < 0 { return PV_UNDEF, false, true; }
    }
    let thisArg_u: u64 = if argc >= 2 { a1_u } else { PV_UNDEF };
    let cfn0 = es.jit_fns[cfn_id];
    let cflags0: i64 = cfn0.flags;
    let need_sloppy_this = (cflags0 & JF_FAST_SELF) == 0 && (cflags0 & TF_ARROW) == 0 && cfn0.this_slot >= 0 && (cflags0 & TF_STRICT) == 0;
    var c_this: u64 = thisArg_u;
    var box_prim_each = false;
    if need_sloppy_this {
        if c_this == PV_UNDEF || c_this == PV_NULL {
            let rt = realm_this(es, fw);
            if rt < 0 { return PV_UNDEF, false, true; }
            c_this = pv_tag(VK_OBJ, rt as i32);
        } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
            box_prim_each = true;
        }
    }

    let root_base = es.jit_sp;
    jit_ensure_regs(es, root_base + 9);
    es.jit_regs[root_base + 0] = recv_u;
    es.jit_regs[root_base + 1] = a0_u;
    es.jit_regs[root_base + 2] = c_this;
    es.jit_regs[root_base + 3] = PV_UNDEF;
    es.jit_regs[root_base + 4] = PV_UNDEF;
    es.jit_regs[root_base + 5] = PV_UNDEF;
    es.jit_regs[root_base + 6] = PV_UNDEF;
    es.jit_regs[root_base + 7] = PV_UNDEF;
    es.jit_regs[root_base + 8] = PV_UNDEF;
    es.jit_sp = root_base + 9;

    let caller_jfp = es.jit_fp;
    let fr = JFrame {
        fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
        dst_reg: a as i16, argc: cur_argc as i16,
        fobj: cur_fobj as i32, world: cur_world as i32,
        outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
        osr_base: cur_osr_base as i32, first: jit_first_frame(es, base_jfp) as i32,
        this_u: cur_this_u,
    };
    if caller_jfp < es.jit_frames.len { es.jit_frames[caller_jfp] = fr; }
    else { es.jit_frames.push(fr); }
    es.jit_fp = caller_jfp + 1;

    let coll_kind = if nid == 826 { ITK_SET_VALUES } else { ITK_MAP_ENTRIES };
    if es.jit_ret_stack.len < 512 { es.jit_ret_stack.resize(512, 0); }
    let cb_base_jhp = es.jit_ret_stack[382] as! i64;
    var cb_ctx = JCallCtx {};
    var fast_cb = !box_prim_each && (cfn0.flags & (JF_FAST_CALL | (TF_CTOR as u16))) == JF_FAST_CALL;
    if fast_cb {
        let ic, iok = jit_init_cb_ctx(es, fw, caller_jfp + 1, cb_base_jhp);
        if iok { cb_ctx = ic; } else { fast_cb = false; }
    }
    var bail_cnt: i64 = 0;
    var e: i64 = es.maptabs[es.objs[co].a].first;
    var step_cnt: i64 = 0;
    while e >= 0 {
        if !es.mapents[e].live {
            e = es.mapents[e].next;
            continue;
        }
        if (step_cnt & 63) == 63 {
            if !es.gc_host && !es.loading_prelude && es.gc_floor > 0 {
                if limit == 0 { limit = task_limit(es); }
                else if gc_weight(es) >= limit || limbs_due(es) {
                    var io = if es.jit_regs[root_base + 3] >= PV_TAG && ((es.jit_regs[root_base + 3] >> 32) & 0xFFFF) == VK_OBJ { pv_r(es.jit_regs[root_base + 3]) as i64 } else { -1 };
                    if io < 0 {
                        io = obj_new(es, -1, OC_ITER);
                        es.objs[io].a = coll_kind;
                        es.jit_regs[root_base + 3] = pv_tag(VK_OBJ, io as i32);
                    }
                    es.objs[io].b = es.objs[co].a;
                    es.objs[io].c = e;
                    limit = gc_task(es, before);
                    es.jit_gc_gen = jit_g_gc_gen;
                    e = es.objs[io].c;
                    if e < 0 { break; }
                }
            } else if limbs_due(es) { limbs_seen(es); }
        }
        step_cnt += 1;

        var call_this = c_this;
        if box_prim_each {
            let boxed, okb = to_object_in(es, val_unpack(thisArg_u), world_realm(fw));
            if !okb {
                cur_outer_env = es.jit_frames[caller_jfp].outer_env;
                cur_osr_env = es.jit_frames[caller_jfp].osr_env;
                es.jit_fp = caller_jfp;
                es.jit_gc_gen = jit_g_gc_gen;
                jit_clear_regs(es, root_base, root_base + 9);
                es.jit_sp = root_base;
                cached_fn_id = -1;
                return PV_UNDEF, true, false;
            }
            call_this = pv_tag(VK_OBJ, boxed as i32);
            es.jit_regs[root_base + 2] = call_this;
        }

        let ent = es.mapents[e];
        es.jit_regs[root_base + 6] = if nid == 826 { ent.key } else { ent.v };
        es.jit_regs[root_base + 7] = ent.key;
        es.jit_regs[root_base + 8] = recv_u;

        var nst: i64 = JIT_DONE_OK;
        var did_bail = false;
        if fast_cb {
            let st1, _, b1 = jit_run_cb_fast(es, cb, cfn_id, fw, call_this, root_base + 6, 3, limit, cb_ctx, co, e, root_base + 3, coll_kind);
            nst = st1;
            did_bail = b1;
            if did_bail {
                es.jit_gc_gen = jit_g_gc_gen;
                bail_cnt += 1;
                if bail_cnt >= 2 { fast_cb = false; }
            }
        } else {
            var io = if es.jit_regs[root_base + 3] >= PV_TAG && ((es.jit_regs[root_base + 3] >> 32) & 0xFFFF) == VK_OBJ { pv_r(es.jit_regs[root_base + 3]) as i64 } else { -1 };
            if io < 0 {
                io = obj_new(es, -1, OC_ITER);
                es.objs[io].a = coll_kind;
                es.jit_regs[root_base + 3] = pv_tag(VK_OBJ, io as i32);
            }
            es.objs[io].b = es.objs[co].a;
            es.objs[io].c = e;
            let st1, _ = jit_run_cb_u64(es, cb, cfn_id, fw, call_this, root_base + 6, 3, limit);
            nst = st1;
            did_bail = true;
            es.jit_gc_gen = jit_g_gc_gen;
        }
        if nst != JIT_DONE_OK {
            cur_outer_env = es.jit_frames[caller_jfp].outer_env;
            cur_osr_env = es.jit_frames[caller_jfp].osr_env;
            es.jit_fp = caller_jfp;
            es.jit_gc_gen = jit_g_gc_gen;
            jit_clear_regs(es, root_base, root_base + 9);
            es.jit_sp = root_base;
            cached_fn_id = -1;
            return PV_UNDEF, true, false;
        }
        if did_bail {
            let io: i64 = pv_r(es.jit_regs[root_base + 3]);
            let cur_c = es.objs[io].c;
            let cur_tab = es.objs[io].b;
            e = if cur_c == -2 { es.maptabs[cur_tab].first } else if cur_c >= 0 { es.mapents[cur_c].next } else { -1 };
        } else {
            e = es.mapents[e].next;
        }
    }

    cur_outer_env = es.jit_frames[caller_jfp].outer_env;
    cur_osr_env = es.jit_frames[caller_jfp].osr_env;
    es.jit_fp = caller_jfp;
    es.jit_gc_gen = jit_g_gc_gen;
    jit_clear_regs(es, root_base, root_base + 9);
    es.jit_sp = root_base;
    cached_fn_id = -1;
    return PV_UNDEF, true, true;
}

// Zero-sync JIT fast path for Array.prototype.{find(322), findIndex(323), filter(326), map(327),
// forEach(328), reduce(329), some(331), every(332)} and Map/Set.prototype.forEach(807, 826).
recursive fn jit_try_arr_hof(
    es: Es&, f: i64, nid: i64, recv_u: u64, a0_u: u64, a1_u: u64, argc: i64,
    fn_id: i64, jpc: i64, cur_jpc: i64, rbase: i64, a: i64, cur_argc: i64,
    cur_fobj: i64, cur_world: i64, cur_outer_env: i64&, cur_osr_env: i64&,
    cur_osr_base: i64, cur_this_u: u64, cur_is_pre: bool,
    base_jfp: i64, limit: i64&, before: HeapMark, cached_fn_id: i64&
) -> u64, bool, bool {
    if nid == 807 || nid == 826 {
        return jit_try_coll_foreach(
            es, f, nid, recv_u, a0_u, a1_u, argc,
            fn_id, jpc, rbase, a, cur_argc,
            cur_fobj, cur_world, cur_outer_env, cur_osr_env,
            cur_osr_base, cur_this_u, cur_is_pre,
            base_jfp, limit, before, cached_fn_id
        );
    }
    if es.debug_bps.count != 0 || es.debug_step != 0 || es.page_trap >= 0 { return PV_UNDEF, false, true; }
    if es.depth + es.jit_depth >= MAX_RUNS || es.fp + (es.jit_fp - base_jfp) + 2 >= MAX_JS_FRAMES { return PV_UNDEF, false, true; }
    if es.realms[world_realm(cur_world)].debug_mask != 0 { return PV_UNDEF, false, true; }
    if es.kept_any && cur_is_pre && es.objs[f].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false, true; }
    if recv_u < PV_TAG || ((recv_u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false, true; }
    if argc < 1 || a0_u < PV_TAG || ((a0_u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false, true; }
    let ao: i64 = pv_r(recv_u);
    let ap: i64 = es.objs[ao].proto;
    let r_ao: i64 = if ap == P_ARRAY { 0 } else if ap >= 0 { es.objs[ap].owner_realm as i64 } else { -1 };
    if es.objs[ao].cls != OC_ARRAY || es.objs[ao].count != 0 || es.objs[ao].seed_idx >= 0 ||
       es.objs[ao].el_len > es.objs[ao].el_cap ||
       ap < 0 || r_ao < 0 || !(ap == P_ARRAY || ap == intrinsic_in(es, r_ao, P_ARRAY)) ||
       !jit_realm_arr_plain(es, r_ao) {
        return PV_UNDEF, false, true;
    }
    let cb: i64 = pv_r(a0_u);
    if es.kept_any && cur_is_pre && es.objs[cb].seed_idx == (SEED_KEPT as i32) { return PV_UNDEF, false, true; }
    let orig_len: i64 = es.objs[ao].el_len;
    let f_realm = if child_builtin(es.objs[f]) { world_realm(pv_r(es.objs[f].pv)) } else { 0 };
    if orig_len == 0 {
        let cb_cls = es.objs[cb].cls;
        if cb_cls != OC_FUNC && cb_cls != OC_NATIVE && cb_cls != OC_BOUND { return PV_UNDEF, false, true; }
        if nid == 329 {
            if argc < 2 { return PV_UNDEF, false, true; }
            return a1_u, true, true;
        }
        if nid == 328 || nid == 322 { return PV_UNDEF, true, true; }
        if nid == 323 { return val_pack_num(-1.0), true, true; }
        if nid == 331 { return PV_FALSE, true, true; }
        if nid == 332 { return PV_TRUE, true, true; }
        if !jit_arr_species_ok(es, ap, f_realm, cur_is_pre) { return PV_UNDEF, false, true; }
        let out = obj_new_in(es, f_realm, intrinsic_in(es, f_realm, P_ARRAY), OC_ARRAY);
        return pv_tag(VK_OBJ, out as i32), true, true;
    }
    if es.objs[cb].cls != OC_FUNC { return PV_UNDEF, false, true; }
    let fw = fn_world(es.objs[cb].pv);
    if es.realms[world_realm(fw)].debug_mask != 0 { return PV_UNDEF, false, true; }
    let cbt = es.objs[cb].a;
    let cbtf: i64 = es.tmpls[cbt].flags;
    if (cbtf & (TF_CTOR | TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS)) != 0 { return PV_UNDEF, false, true; }
    if cbt >= es.jit_tmpl_state.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    var cfn_id: i64 = -1;
    let st = es.jit_tmpl_state[cbt] as i64;
    if st >= JIT_FN_BASE {
        cfn_id = st - JIT_FN_BASE;
    } else if st < 0 {
        return PV_UNDEF, false, true;
    } else if st + orig_len >= JIT_WARM {
        cfn_id = jit_compile(es, cbt);
        if cfn_id < 0 { es.jit_tmpl_state[cbt] = -1; return PV_UNDEF, false, true; }
        es.jit_tmpl_state[cbt] = (JIT_FN_BASE + cfn_id) as i32;
    } else {
        cfn_id = jit_get_fn_for_call(es, cb);
        if cfn_id < 0 { return PV_UNDEF, false, true; }
    }
    if nid == 326 || nid == 327 {
        if nid == 327 && orig_len > 10000000 { return PV_UNDEF, false, true; }
        if !jit_arr_species_ok(es, ap, f_realm, cur_is_pre) { return PV_UNDEF, false, true; }
    }
    var start_i: i64 = 0;
    var acc_u: u64 = PV_UNDEF;
    if nid == 329 {
        if argc >= 2 {
            acc_u = a1_u;
        } else {
            let s0: i64 = es.objs[ao].el_start;
            var found_init = false;
            while start_i < orig_len {
                let eu = es.els[s0 + start_i];
                if eu != PV_HOLE {
                    acc_u = eu;
                    start_i += 1;
                    found_init = true;
                    break;
                }
                start_i += 1;
            }
            if !found_init { return PV_UNDEF, false, true; }
            if start_i >= orig_len { return acc_u, true, true; }
        }
    }
    let thisArg_u: u64 = if nid != 329 && argc >= 2 { a1_u } else { PV_UNDEF };
    let cfn0 = es.jit_fns[cfn_id];
    let cflags0: i64 = cfn0.flags;
    let need_sloppy_this = (cflags0 & (JF_FAST_SELF as i64)) == 0 && (cflags0 & TF_ARROW) == 0 && cfn0.this_slot >= 0 && (cflags0 & TF_STRICT) == 0;
    var c_this: u64 = thisArg_u;
    var box_prim_each = false;
    if need_sloppy_this {
        if c_this == PV_UNDEF || c_this == PV_NULL {
            let rt = realm_this(es, fw);
            if rt < 0 { return PV_UNDEF, false, true; }
            c_this = pv_tag(VK_OBJ, rt as i32);
        } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
            box_prim_each = true;
        }
    }

    // GC-root all live values in es.jit_regs[root_base .. root_base + 10] BEFORE any allocation or jit_exec call.
    let root_base = es.jit_sp;
    jit_ensure_regs(es, root_base + 10);
    es.jit_regs[root_base + 0] = recv_u;
    es.jit_regs[root_base + 1] = a0_u;
    es.jit_regs[root_base + 2] = c_this;
    es.jit_regs[root_base + 3] = PV_UNDEF;
    es.jit_regs[root_base + 4] = acc_u;
    es.jit_regs[root_base + 5] = PV_UNDEF;
    es.jit_regs[root_base + 6] = PV_UNDEF;
    es.jit_regs[root_base + 7] = PV_UNDEF;
    es.jit_regs[root_base + 8] = PV_UNDEF;
    es.jit_regs[root_base + 9] = PV_UNDEF;
    es.jit_sp = root_base + 10;

    var out_o: i64 = -1;
    var kept: i64 = 0;
    if nid == 326 || nid == 327 {
        out_o = obj_new_in(es, f_realm, intrinsic_in(es, f_realm, P_ARRAY), OC_ARRAY);
        es.jit_regs[root_base + 3] = pv_tag(VK_OBJ, out_o as i32);
        if nid == 327 {
            el_reserve(es, out_o, orig_len);
            let os_: i64 = es.objs[out_o].el_start;
            for k in orig_len { es.els[os_ + k] = PV_HOLE; }
            es.objs[out_o].el_len = orig_len as u32;
        }
    }

    var res_u: u64 = PV_UNDEF;
    if nid == 323 { res_u = val_pack_num(-1.0); }
    else if nid == 331 { res_u = PV_FALSE; }
    else if nid == 332 { res_u = PV_TRUE; }

    var i: i64 = start_i;
    // Ultra-fast zero-sync pure-leaf path (matches es_lib run_leaf speed with zero jit_sync_frames or per-element jit_exec!).
    if nid != 328 && !es.kept_any && !box_prim_each && i < orig_len {
        var tier: i64 = if cbt < es.tmpl_tier.len { es.tmpl_tier[cbt] as i64 } else { -1 };
        if tier >= 0 && tier < HOT_CALLS && orig_len >= 4 {
            tier = lower_leaf(es, cbt);
            es.tmpl_tier[cbt] = tier as i16;
        }
        if tier >= HOT_CALLS && leaf_is_pure(es, tier - HOT_CALLS) {
            if es.objs[cb].b <= -2 {
                es.objs[cb].b = seed_env_for(es, world_realm(fw), -2 - es.objs[cb].b);
            }
            let leaf_id = tier - HOT_CALLS;
            let ao_s: i64 = es.objs[ao].el_start;
            let bound = min(orig_len, es.objs[ao].el_len as i64);
            let sp0 = es.sp;
            if sp0 + 6 > es.stack.len { es.stack.resize(sp0 + 32, v_undef()); }
            let cb_v = v_obj(cb);
            let this_v = val_unpack(c_this);
            let arr_v = v_obj(ao);
            var leaf_done = false;
            var leaf_ok = true;
            if nid == 329 {
                es.stack[sp0 + 1] = v_undef();
                es.stack[sp0 + 5] = arr_v;
                while i < bound {
                    let item = es.els[ao_s + i];
                    if item == PV_HOLE { i += 1; continue; }
                    es.stack[sp0] = cb_v;
                    es.stack[sp0 + 2] = val_unpack(acc_u);
                    es.stack[sp0 + 3] = val_unpack(item);
                    es.stack[sp0 + 4] = v_int(i);
                    es.sp = sp0 + 6;
                    if !run_leaf(es, leaf_id, sp0 + 2, 4) { leaf_ok = false; break; }
                    acc_u = val_pack(es.stack[sp0]);
                    i += 1;
                }
                es.jit_regs[root_base + 4] = acc_u;
                if leaf_ok && i >= bound { leaf_done = true; }
            } else {
                es.stack[sp0 + 1] = this_v;
                es.stack[sp0 + 4] = arr_v;
                var out_s: i64 = if out_o >= 0 { es.objs[out_o].el_start } else { 0 };
                var out_cap: i64 = if out_o >= 0 { es.objs[out_o].el_cap } else { 0 };
                while i < orig_len {
                    var item: u64 = PV_HOLE;
                    if i < bound { item = es.els[ao_s + i]; }
                    if item == PV_HOLE {
                        if nid != 322 && nid != 323 {
                            if i >= bound { break; }
                            i += 1; continue;
                        }
                        item = PV_UNDEF;
                    }
                    es.stack[sp0] = cb_v;
                    es.stack[sp0 + 2] = val_unpack(item);
                    es.stack[sp0 + 3] = v_int(i);
                    es.sp = sp0 + 5;
                    if !run_leaf(es, leaf_id, sp0 + 2, 3) { leaf_ok = false; break; }
                    let r = es.stack[sp0];
                    if nid == 327 {
                        es.els[out_s + i] = val_pack(r);
                    } else if nid == 326 {
                        if truthy(es, r) {
                            if kept >= out_cap {
                                es.objs[out_o].el_len = kept as u32;
                                el_reserve(es, out_o, min(orig_len, max(kept * 2, 16)));
                                out_s = es.objs[out_o].el_start;
                                out_cap = es.objs[out_o].el_cap;
                            }
                            es.els[out_s + kept] = item;
                            kept += 1;
                        }
                    } else if nid == 331 {
                        if truthy(es, r) { res_u = PV_TRUE; leaf_done = true; break; }
                    } else if nid == 332 {
                        if !truthy(es, r) { res_u = PV_FALSE; leaf_done = true; break; }
                    } else if nid == 322 {
                        if truthy(es, r) { res_u = item; leaf_done = true; break; }
                    } else if nid == 323 {
                        if truthy(es, r) { res_u = val_pack_num(i as f64); leaf_done = true; break; }
                    }
                    i += 1;
                }
                if nid == 326 { es.objs[out_o].el_len = kept as u32; }
                if leaf_ok && (leaf_done || i >= orig_len || (nid != 322 && nid != 323 && i >= bound)) { leaf_done = true; }
            }
            es.sp = sp0;
            if leaf_done {
                jit_clear_regs(es, root_base, root_base + 10);
                es.jit_sp = root_base;
                if nid == 326 || nid == 327 { return pv_tag(VK_OBJ, out_o as i32), true, true; }
                if nid == 329 { return acc_u, true, true; }
                return res_u, true, true;
            }
        }
    }

    let caller_jfp = es.jit_fp;
    let fr = JFrame {
        fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
        dst_reg: a as i16, argc: cur_argc as i16,
        fobj: cur_fobj as i32, world: cur_world as i32,
        outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
        osr_base: cur_osr_base as i32, first: jit_first_frame(es, base_jfp) as i32,
        this_u: cur_this_u,
    };
    if caller_jfp < es.jit_frames.len { es.jit_frames[caller_jfp] = fr; }
    else { es.jit_frames.push(fr); }
    es.jit_fp = caller_jfp + 1;

    if es.jit_ret_stack.len < 512 { es.jit_ret_stack.resize(512, 0); }
    let cb_base_jhp = es.jit_ret_stack[382] as! i64;
    var cb_ctx = JCallCtx {};
    var fast_cb = !box_prim_each && (cfn0.flags & (JF_FAST_CALL | (TF_CTOR as u16))) == JF_FAST_CALL;
    if fast_cb {
        let ic, iok = jit_init_cb_ctx(es, fw, caller_jfp + 1, cb_base_jhp);
        if iok { cb_ctx = ic; } else { fast_cb = false; }
    }
    var bail_cnt: i64 = 0;

    while i < orig_len {
        if (i & 63) == 63 {
            if !es.gc_host && !es.loading_prelude && es.gc_floor > 0 {
                if limit == 0 { limit = task_limit(es); }
                else if gc_weight(es) >= limit || limbs_due(es) {
                    limit = gc_task(es, before);
                    es.jit_gc_gen = jit_g_gc_gen;
                }
            } else if limbs_due(es) { limbs_seen(es); }
        }
        var item_u: u64 = PV_UNDEF;
        let still_dense = es.objs[ao].cls == OC_ARRAY && es.objs[ao].count == 0 && es.objs[ao].seed_idx < 0 &&
                          es.objs[ao].el_len <= es.objs[ao].el_cap &&
                          (es.objs[ao].proto as i64) == ap && jit_realm_arr_plain(es, r_ao);
        if still_dense {
            if i >= (es.objs[ao].el_len as i64) {
                if nid != 322 && nid != 323 { break; }
                item_u = PV_UNDEF;
            } else {
                let eu = es.els[(es.objs[ao].el_start as i64) + i];
                if eu == PV_HOLE {
                    if nid != 322 && nid != 323 { i += 1; continue; }
                    item_u = PV_UNDEF;
                } else {
                    item_u = eu;
                }
            }
        } else {
            cur_outer_env = es.jit_frames[caller_jfp].outer_env as i64;
            cur_osr_env = es.jit_frames[caller_jfp].osr_env as i64;
            es.jit_fp = caller_jfp;
            let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, 0, base_jfp);
            var read_ok = true;
            var skip_elem = false;
            if nid == 322 || nid == 323 {
                let gv, gok = get_index(es, v_obj(ao), i as f64);
                if !gok { read_ok = false; }
                else { item_u = val_pack(gv); }
            } else {
                let gv, gok = splice_read(es, ao, i);
                if !gok { read_ok = false; }
                else if gv.k == VK_HOLE { skip_elem = true; }
                else { item_u = val_pack(gv); }
            }
            jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
            if !read_ok {
                jit_clear_regs(es, root_base, root_base + 10);
                es.jit_sp = root_base;
                cached_fn_id = -1;
                return PV_UNDEF, true, false;
            }
            es.jit_frames[caller_jfp] = JFrame {
                fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                dst_reg: a as i16, argc: cur_argc as i16,
                fobj: cur_fobj as i32, world: cur_world as i32,
                outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                osr_base: cur_osr_base as i32, first: jit_first_frame(es, base_jfp) as i32,
                this_u: cur_this_u,
            };
            es.jit_fp = caller_jfp + 1;
            if skip_elem { i += 1; continue; }
        }

        var call_this = c_this;
        if box_prim_each {
            let boxed, okb = to_object_in(es, val_unpack(thisArg_u), world_realm(fw));
            if !okb {
                cur_outer_env = es.jit_frames[caller_jfp].outer_env as i64;
                cur_osr_env = es.jit_frames[caller_jfp].osr_env as i64;
                es.jit_fp = caller_jfp;
                es.jit_gc_gen = jit_g_gc_gen;
                jit_clear_regs(es, root_base, root_base + 10);
                es.jit_sp = root_base;
                cached_fn_id = -1;
                return PV_UNDEF, true, false;
            }
            call_this = pv_tag(VK_OBJ, boxed as i32);
            es.jit_regs[root_base + 2] = call_this;
        }

        es.jit_regs[root_base + 5] = item_u;
        var cb_argc: i64 = 3;
        if nid == 329 {
            es.jit_regs[root_base + 6] = acc_u;
            es.jit_regs[root_base + 7] = item_u;
            es.jit_regs[root_base + 8] = val_pack_num(i as f64);
            es.jit_regs[root_base + 9] = recv_u;
            cb_argc = 4;
        } else {
            es.jit_regs[root_base + 6] = item_u;
            es.jit_regs[root_base + 7] = val_pack_num(i as f64);
            es.jit_regs[root_base + 8] = recv_u;
        }
        var nst: i64 = JIT_DONE_OK;
        var nret: u64 = PV_UNDEF;
        if fast_cb {
            let st1, r1, b1 = jit_run_cb_fast(es, cb, cfn_id, fw, call_this, root_base + 6, cb_argc, limit, cb_ctx, -1, -1, -1, 0);
            nst = st1;
            nret = r1;
            if b1 {
                es.jit_gc_gen = jit_g_gc_gen;
                bail_cnt += 1;
                if bail_cnt >= 2 { fast_cb = false; }
            }
        } else {
            let st1, r1 = jit_run_cb_u64(es, cb, cfn_id, fw, call_this, root_base + 6, cb_argc, limit);
            nst = st1;
            nret = r1;
        }
        if nst != JIT_DONE_OK {
            cur_outer_env = es.jit_frames[caller_jfp].outer_env as i64;
            cur_osr_env = es.jit_frames[caller_jfp].osr_env as i64;
            es.jit_fp = caller_jfp;
            es.jit_gc_gen = jit_g_gc_gen;
            jit_clear_regs(es, root_base, root_base + 10);
            es.jit_sp = root_base;
            cached_fn_id = -1;
            return PV_UNDEF, true, false;
        }
        if nid == 327 {
            es.els[(es.objs[out_o].el_start as i64) + i] = nret;
        } else if nid == 326 {
            if leaf_truthy_u(es, nret) {
                if kept >= (es.objs[out_o].el_cap as i64) {
                    es.objs[out_o].el_len = kept as u32;
                    el_reserve(es, out_o, min(orig_len, max(kept * 2, 16)));
                }
                es.els[(es.objs[out_o].el_start as i64) + kept] = item_u;
                kept += 1;
                es.objs[out_o].el_len = kept as u32;
            }
        } else if nid == 331 {
            if leaf_truthy_u(es, nret) { res_u = PV_TRUE; break; }
        } else if nid == 332 {
            if !leaf_truthy_u(es, nret) { res_u = PV_FALSE; break; }
        } else if nid == 322 {
            if leaf_truthy_u(es, nret) { res_u = item_u; break; }
        } else if nid == 323 {
            if leaf_truthy_u(es, nret) { res_u = val_pack_num(i as f64); break; }
        } else if nid == 329 {
            acc_u = nret;
            es.jit_regs[root_base + 4] = acc_u;
        }
        i += 1;
    }

    cur_outer_env = es.jit_frames[caller_jfp].outer_env as i64;
    cur_osr_env = es.jit_frames[caller_jfp].osr_env as i64;
    es.jit_fp = caller_jfp;
    es.jit_gc_gen = jit_g_gc_gen;
    jit_clear_regs(es, root_base, root_base + 10);
    es.jit_sp = root_base;
    cached_fn_id = -1;
    if nid == 326 || nid == 327 { return pv_tag(VK_OBJ, out_o as i32), true, true; }
    if nid == 329 { return acc_u, true, true; }
    return res_u, true, true;
}

// ---------------------------------------------------------------------------
// Outer Executor: Calls jit_run_hot, handles slow ops, external calls, GC, OSR.

// Every jit_exec has its direct self-calls at the start of jit_ret_stack. These put
// those of an outer one aside while a nested one runs.
fn jit_keep_ret(es: Es&) -> i64 {
    let n = es.jit_self_waits;
    for i in n { es.jit_ret_kept.push(es.jit_ret_stack[i]); }
    es.jit_self_waits = 0;
    es.jit_depth += 1;
    return n;
}
fn jit_restore_ret(es: Es&, n: i64) {
    let from = es.jit_ret_kept.len - n;
    for i in n { es.jit_ret_stack[i] = es.jit_ret_kept[from + i]; }
    es.jit_ret_kept.resize(from, 0);
    es.jit_self_waits = n;
    es.jit_depth -= 1;
}
fn jit_regexp_getter_u(es: Es&, o: i64, gnid: i64) -> u64, bool {
    if gnid == 955 {
        if regexp_flags_getters_intact(es, o) {
            return pv_tag(VK_STR, re_flags_string(es, es.objs[o].b) as i32), true;
        }
        return PV_UNDEF, false;
    }
    if gnid == 954 {
        let id = regexp_source_escaped(es, es.objs[o].a);
        if id < 0 { return PV_UNDEF, false; }
        return pv_tag(VK_STR, id as i32), true;
    }
    if (gnid >= 956 && gnid <= 962) || gnid == 970 {
        let bits = es.objs[o].b;
        var bit: i64 = 0;
        if gnid == 956 { bit = RE_GLOBAL; }
        else if gnid == 957 { bit = RE_ICASE; }
        else if gnid == 958 { bit = RE_MULTI; }
        else if gnid == 959 { bit = RE_STICKY; }
        else if gnid == 960 { bit = RE_UNICODE; }
        else if gnid == 961 { bit = RE_DOTALL; }
        else if gnid == 962 { bit = RE_INDICES; }
        else { bit = RE_VSETS; }
        return (if (bits & bit) != 0 { PV_TRUE } else { PV_FALSE }), true;
    }
    return PV_UNDEF, false;
}

recursive fn jit_try_fast_construct(
    es: Es&, f: i64, nt_u: u64, arg_ptr: i64, argc: i64,
    fn_id: i64, jpc: i64, rbase: i64, dst_reg: i64, cur_argc: i64,
    cur_fobj: i64, cur_world: i64, cur_outer_env: i64&, cur_osr_env: i64&,
    cur_osr_base: i64, cur_this_u: u64, base_jfp: i64, cur_is_pre: bool, limit: i64
) -> u64, bool, bool {
    if es.objs[f].cls != OC_FUNC || !es.objs[f].ctor ||
       (es.kept_any && cur_is_pre && es.objs[f].seed_idx == (SEED_KEPT as i32)) {
        return PV_UNDEF, false, true;
    }
    let cfn_id = jit_get_fn_for_new_inner(es, f);
    if cfn_id < 0 || es.fp + (es.jit_fp - base_jfp) + 1 >= MAX_JS_FRAMES || es.depth + es.jit_depth >= MAX_RUNS {
        return PV_UNDEF, false, true;
    }
    let cfn = es.jit_fns[cfn_id];
    let is_derived = (cfn.flags & (TF_DERIVED as u16)) != 0;
    let fw = fn_world(es.objs[f].pv);
    var inst_u: u64 = PV_TDZ;
    if !is_derived {
        if nt_u < PV_TAG || ((nt_u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false, true; }
        let nto: i64 = pv_r(nt_u);
        if es.objs[nto].cls != OC_FUNC || (es.kept_any && es.objs[nto].seed_idx == (SEED_KEPT as i32)) {
            return PV_UNDEF, false, true;
        }
        var pp = own_prop(es, nto, A_PROTOTYPE);
        if pp < 0 && !fn_mat(es.objs[nto].pv) {
            materialize(es, nto);
            pp = own_prop(es, nto, A_PROTOTYPE);
        }
        if pp < 0 || (es.props[pp].flags & (PF_ACCESSOR | PF_DELETED)) != 0 {
            return PV_UNDEF, false, true;
        }
        let pv = es.props[pp].v;
        let proto: i64 = if pv >= PV_TAG && ((pv >> 32) & 0xFFFF) == VK_OBJ {
            pv_r(pv)
        } else {
            intrinsic_in(es, world_realm(fn_world(es.objs[nto].pv)), P_OBJECT)
        };
        let inst = obj_new_in(es, world_realm(fw), proto, OC_PLAIN);
        inst_u = pv_tag(VK_OBJ, inst as i32);
    }
    var c_outer = es.objs[f].b;
    if c_outer <= -2 {
        c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
        es.objs[f].b = c_outer;
    }
    let fr = JFrame {
        fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
        dst_reg: dst_reg as i16, argc: cur_argc as i16,
        fobj: cur_fobj as i32, world: cur_world as i32,
        outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
        osr_base: cur_osr_base as i32, first: jit_first_frame(es, base_jfp) as i32,
        this_u: cur_this_u,
    };
    if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
    else { es.jit_frames.push(fr); }
    es.jit_fp += 1;

    let child_rbase = es.jit_sp;
    let cnregs: i64 = cfn.nregs;
    jit_ensure_regs(es, child_rbase + cnregs);
    es.jit_sp = child_rbase + cnregs;
    let cnslots: i64 = cfn.nslots;
    for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
    let f_u = pv_tag(VK_OBJ, f as i32);
    if (cfn.flags & JF_OWN_ENV) != 0 {
        c_outer = jit_init_own_env(es, f, fw, cfn, c_outer, inst_u, nt_u, argc, child_rbase, -1, arg_ptr, PV_UNDEF, PV_UNDEF);
    } else {
        let ctm = es.tmpls[cfn.tmpl];
        if cfn.this_slot >= 0 { es.jit_regs[child_rbase + cfn.this_slot] = inst_u; }
        if ctm.newtarget_slot >= 0 { es.jit_regs[child_rbase + ctm.newtarget_slot] = nt_u; }
        if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child_rbase + ctm.home_slot] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
        if ctm.func_slot >= 0 { es.jit_regs[child_rbase + ctm.func_slot] = f_u; }
        if ctm.args_slot >= 0 { es.jit_regs[child_rbase + ctm.args_slot] = jit_make_arguments(es, f, fw, cfn.tmpl, argc, -1, arg_ptr, PV_UNDEF, PV_UNDEF); }
        if cfn.self_slot >= 0 { es.jit_regs[child_rbase + cfn.self_slot] = f_u; }
        if cfn.param_start >= 0 {
            let ncopy = min(argc, cfn.nparams as i64);
            let ps: i64 = cfn.param_start;
            for k in ncopy { es.jit_regs[child_rbase + ps + k] = es.jit_regs[arg_ptr + k]; }
        }
        if (cfn.flags & JF_HAS_REST) != 0 {
            let rm = es.jit_ic[cfn.ic_len];
            es.jit_regs[child_rbase + rm.obj] = jit_make_rest_array(es, fw, rm.ver, argc, -1, arg_ptr, PV_UNDEF, PV_UNDEF);
        }
    }
    es.jit_depth += 1;
    let nst, nret, _ = jit_exec(
        es, cfn_id, cfn.code_start, child_rbase, f, fw, c_outer, inst_u, argc, -1, 0, false, limit, true, -1, -1, arg_ptr
    );
    es.jit_depth -= 1;
    jit_clear_regs(es, child_rbase, child_rbase + es.jit_fns[cfn_id].nregs);
    es.jit_fp -= 1;
    cur_outer_env = es.jit_frames[es.jit_fp].outer_env;
    cur_osr_env = es.jit_frames[es.jit_fp].osr_env;
    es.jit_gc_gen = jit_g_gc_gen;
    if nst != JIT_DONE_OK { return PV_UNDEF, true, false; }
    if is_derived { return nret, true, true; }
    return (if nret >= PV_TAG && ((nret >> 32) & 0xFFFF) == VK_OBJ { nret } else { inst_u }), true, true;
}

// Runs the allocation at jpc and those right behind it. Nothing here collects or runs script.
// Returns the place of the next instruction.
fn jit_alloc_burst(
    es: Es&, at: i64, rbase: i64, cur_world: i64, cur_outer_env: i64, cur_is_pre: bool,
    cur_obj_proto: i32, cur_arr_proto: i32, cur_str_proto: i32, cur_fn_proto: i32
) -> i64 {
    let w = es.jit_ops[at];
    var jpc = at + 1;
    let obj_proto = cur_obj_proto as i64;
    let arr_proto = cur_arr_proto as i64;
    let realm = world_realm(cur_world);
    let burst_gc = es.jit_gc_gen as i32;
    let burst_lv = jit_lver(es, cur_is_pre);
    let burst_iso_realm: i32 = if world_off(cur_world) == 0 { -2 } else if !es.node_proto_mutated { world_realm(cur_world) as i32 } else { -1 };
    let burst_lver_iso: i64 = (((burst_iso_realm as i64) << 32) | ((burst_lv as! u32) as i64));
    var bop = w & 255;
    var ba = ((w >> 8) & 255) as! i64; var bb = ((w >> 16) & 255) as! i64; var bc = ((w >> 24) & 255) as! i64;
    var baux = ((w >> 32) as! i32) as i64;
    loop {
        if bop == 72 {
            let o = obj_new_in(es, realm, obj_proto, OC_PLAIN);
            es.jit_regs[rbase + ba] = pv_tag(VK_OBJ, o as i32);
        } else if bop == 73 {
            let o = obj_new_in(es, realm, arr_proto, OC_ARRAY);
            es.jit_regs[rbase + ba] = pv_tag(VK_OBJ, o as i32);
        } else if bop == 74 {
            let o: i64 = pv_r(es.jit_regs[rbase + ba]);
            let vu = es.jit_regs[rbase + bb];
            if es.objs[o].cls == OC_PLAIN {
                if (bc == 1 || es.objs[o].count == 0) && es.objs[o].seed_idx == -1 {
                    if !es.objs[o].indexed && es.objs[o].shape < 0 && es.jit_live_props < 0 && es.prop_before.len == 0 {
                        proto_touch(es, o);
                        let id = es.props.len as i32;
                        es.props.push(Prop { key: baux as i32, v: vu, flags: PF_DEFAULT as u8, next: -1 });
                        let last = es.objs[o].last;
                        if last >= 0 { es.props[last].next = id; } else { es.objs[o].first = id; }
                        es.objs[o].last = id;
                        es.objs[o].count += 1;
                        es.objs[o].absent = es.objs[o].absent & ~key_bit(baux);
                    } else {
                        add_prop(es, o, baux, val_unpack(vu), PF_DEFAULT);
                    }
                } else { put_prop(es, o, baux, val_unpack(vu), PF_DEFAULT); }
            } else { define_own(es, o, baux, val_unpack(vu), PF_DEFAULT); }
        } else if bop == 75 {
            let o: i64 = pv_r(es.jit_regs[rbase + ba]);
            let vu = es.jit_regs[rbase + bb];
            if es.objs[o].el_len < es.objs[o].el_cap {
                proto_touch(es, o);
                let el_len: i64 = es.objs[o].el_len;
                es.els[es.objs[o].el_start + el_len] = vu;
                es.objs[o].el_len = (el_len + 1) as u32;
            } else {
                el_push(es, o, val_unpack(vu));
            }
        } else if bop == 126 {
            var env_for_c: i64 = -1;
            if bb != 0 {
                env_for_c = cur_outer_env;
                var npad = bb - 1;
                while npad > 0 {
                    env_for_c = env_new(es, env_for_c, 0);
                    npad -= 1;
                }
            }
            let tf = es.tmpls[baux].flags;
            var f: i64 = 0;
            if (tf & ((TF_GEN | TF_ASYNC) as u16)) == 0 {
                f = obj_new(es, cur_fn_proto, OC_FUNC);
                es.objs[f].a = baux;
                es.objs[f].pv = fn_pv(cur_world, false, 0);
                es.objs[f].b = env_for_c;
                es.objs[f].callable = true;
                es.objs[f].ctor = (tf & ((TF_ARROW | TF_METHOD) as u16)) == 0;
            } else {
                f = closure_in_world(es, baux, env_for_c, cur_world);
            }
            es.jit_regs[rbase + ba] = pv_tag(VK_OBJ, f as i32);
        } else if bop == 136 {
            let n = es.jit_consts[baux] as! i64;
            let o = obj_new_in(es, realm, obj_proto, OC_PLAIN);
            if es.jit_live_props < 0 && es.prop_before.len == 0 {
                let p0 = es.props.len;
                es.props.resize(p0 + n, Prop { key: 0, v: PV_UNDEF, flags: 0, next: -1 });
                var absent = NO_KEYS;
                for k in n {
                    let key = es.jit_consts[baux + 1 + k] as! i32;
                    let vu = if k < n - 1 { es.jit_regs[rbase + bb + k] } else { es.jit_regs[rbase + bc] };
                    let nxt: i32 = if k + 1 < n { (p0 + k + 1) as i32 } else { -1 };
                    es.props[p0 + k] = Prop { key: key, v: vu, flags: PF_DEFAULT as u8, next: nxt };
                    absent = absent & ~key_bit(key as i64);
                }
                es.objs[o].absent = absent;
                es.objs[o].first = p0 as i32;
                es.objs[o].last = (p0 + n - 1) as i32;
                es.objs[o].count = n as i32;
            } else {
                for k in n {
                    let key = es.jit_consts[baux + 1 + k] as! i64;
                    let vu = if k < n - 1 { es.jit_regs[rbase + bb + k] } else { es.jit_regs[rbase + bc] };
                    add_prop(es, o, key, val_unpack(vu), PF_DEFAULT);
                }
            }
            es.jit_regs[rbase + ba] = pv_tag(VK_OBJ, o as i32);
        } else if bop == 1 {
            es.jit_regs[rbase + ba] = es.jit_regs[rbase + bb];
        } else if bop == 2 {
            es.jit_regs[rbase + ba] = es.jit_consts[baux];
        } else if bop == 70 {
            es.jit_regs[rbase + ba] = es.jit_regs[rbase + baux];
        } else if bop == 71 {
            es.jit_regs[rbase + baux] = es.jit_regs[rbase + ba];
        } else { // bop == 59 (JOP_GET_PROP_IC)
            let pv, phit = jit_get_prop_fast(es.objs[..], es.props[..], es.strs[..], es.jit_ic[..], es.jit_regs[rbase + bb], baux, burst_gc, burst_lver_iso, cur_str_proto);
            if !phit { jpc -= 1; break; }
            es.jit_regs[rbase + ba] = pv;
        }
        if jpc >= es.jit_ops.len { break; }
        let nw = es.jit_ops[jpc];
        let nop = nw & 255;
        if (nop >= 72 && nop <= 75) || nop == 126 || nop == 136 {
            bop = nop;
            ba = ((nw >> 8) & 255) as! i64;
            bb = ((nw >> 16) & 255) as! i64;
            bc = ((nw >> 24) & 255) as! i64;
            baux = ((nw >> 32) as! i32) as i64;
            jpc += 1;
            continue;
        }
        if jpc + 1 < es.jit_ops.len {
            let nop2 = es.jit_ops[jpc + 1] & 255;
            if (nop2 >= 72 && nop2 <= 75) || nop2 == 126 || nop2 == 136 {
                if nop == 1 || nop == 2 ||
                   (nop == 70 && ((nw >> 16) & 255) == 0 && ((nw >> 24) & 255) == 0) ||
                   (nop == 71 && ((nw >> 16) & 255) == 0) ||
                   nop == 59 {
                    bop = nop;
                    ba = ((nw >> 8) & 255) as! i64;
                    bb = ((nw >> 16) & 255) as! i64;
                    bc = ((nw >> 24) & 255) as! i64;
                    baux = ((nw >> 32) as! i32) as i64;
                    jpc += 1;
                    continue;
                }
            }
        }
        break;
    }
    return jpc;
}

// What lu instanceof cu is when no script has to run for it, else -1. Notes cu's prototype for the next time.
fn jit_instanceof_fill(es: Es&, lu: u64, cu: u64, aux: i64, is_pre: bool) -> i64 {
    var fast_hi = false;
    var r_hi = false;
            if SYM_HAS_INSTANCE >= 0 && cu >= PV_TAG && ((cu >> 32) & 0xFFFF) == VK_OBJ {
        let co: i64 = pv_r(cu);
        let ccls = es.objs[co].cls;
        if (ccls == OC_FUNC || ccls == OC_NATIVE) && es.objs[co].callable &&
           (!(es.kept_any && is_pre) || es.objs[co].seed_idx != (SEED_KEPT as i32)) {
            let sym_hi = key_sym(SYM_HAS_INSTANCE);
            var chain_ok = false;
            if (es.objs[co].absent & key_bit(sym_hi)) != 0 || own_prop(es, co, sym_hi) < 0 {
                var cp: i64 = es.objs[co].proto;
                var ch: i64 = 0;
                while cp >= 0 && ch < 12 {
                    if (es.kept_any && is_pre && es.objs[cp].seed_idx == (SEED_KEPT as i32)) ||
                       es.objs[cp].cls == OC_PROXY { break; }
                    let hp = if (es.objs[cp].absent & key_bit(sym_hi)) != 0 { -1 } else { own_prop(es, cp, sym_hi) };
                    if hp >= 0 {
                        if (es.props[hp].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                            let hv = es.props[hp].v;
                            if hv >= PV_TAG && ((hv >> 32) & 0xFFFF) == VK_OBJ {
                                let ho: i64 = pv_r(hv);
                                if es.objs[ho].cls == OC_NATIVE && es.objs[ho].a == 205 {
                                    mark_proto(es, cp);
                                    chain_ok = true;
                                }
                            }
                        }
                        break;
                    }
                    mark_proto(es, cp);
                    cp = es.objs[cp].proto as i64;
                    ch += 1;
                }
                if !chain_ok && cp < 0 { chain_ok = true; }
            }
            if chain_ok {
                if ccls == OC_FUNC && !fn_mat(es.objs[co].pv) { materialize(es, co); }
                let pp = own_prop(es, co, A_PROTOTYPE);
                if pp >= 0 && (es.props[pp].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                    let pv = es.props[pp].v;
                    if pv >= PV_TAG && ((pv >> 32) & 0xFFFF) == VK_OBJ {
                        let tp: i64 = pv_r(pv);
                        mark_proto(es, co);
                        es.jit_ic[aux].key = A_PROTOTYPE as i32;
                        es.jit_ic[aux].obj = co as i32;
                        es.jit_ic[aux].prop = pp as i32;
                        es.jit_ic[aux].gc_gen = es.jit_gc_gen as i32;
                        es.jit_ic[aux].ver = jit_lver(es, is_pre);
                        es.jit_ic[aux].kind = 15;
                        es.jit_ic[jit_node_ic(co, A_PROTOTYPE)] = es.jit_ic[aux];
                        if lu < PV_TAG || ((lu >> 32) & 0xFFFF) != VK_OBJ {
                            fast_hi = true; r_hi = false;
                        } else {
                            let lo: i64 = pv_r(lu);
                            if es.objs[lo].cls != OC_PROXY {
                                var cur: i64 = es.objs[lo].proto;
                                var hops: i64 = 0;
                                while cur >= 0 && hops < 32 {
                                    if cur == tp { fast_hi = true; r_hi = true; break; }
                                    if es.objs[cur].cls == OC_PROXY { hops = 32; break; }
                                    cur = es.objs[cur].proto as i64;
                                    hops += 1;
                                }
                                if !fast_hi && cur < 0 { fast_hi = true; r_hi = false; }
                            }
                        }
                    }
                } else if lu < PV_TAG || ((lu >> 32) & 0xFFFF) != VK_OBJ {
                    fast_hi = true; r_hi = false;
                }
            }
        }
    }
    if !fast_hi { return -1; }
    return if r_hi { 1 } else { 0 };
}

fn jit_join_at(ab: u64, c: i32) -> i64 { return ((ab ^ (ab >> 29) ^ ((c as! u32) as u64) * 7) & ((JOINS - 1) as! u64)) as! i64; }
// What the texts in n registers were joined to before, or -1.
fn jit_joined(regs: const u64[:], from: i64, n: i64) -> i32 {
    if (n != 2 && n != 3) || jit_join_gen != jit_g_gc_gen { return -1; }
    let ab = (regs[from] << 32) | (regs[from + 1] & 0xFFFFFFFF);
    let c: i32 = if n == 3 { (regs[from + 2] as! u32) as! i32 } else { -1 };
    let at = jit_join_at(ab, c);
    return if jit_join_ab[at] == ab && jit_join_c[at] == c { jit_join_text[at] } else { -1 };
}
// The same for two values, if both are texts.
fn jit_joined_pair(ua: u64, ub: u64) -> i32 {
    if ua < PV_TAG || ub < PV_TAG || ((ua >> 32) & 0xFFFF) != VK_STR || ((ub >> 32) & 0xFFFF) != VK_STR || jit_join_gen != jit_g_gc_gen { return -1; }
    let ab = (ua << 32) | (ub & 0xFFFFFFFF);
    let at = jit_join_at(ab, -1);
    return if jit_join_ab[at] == ab && jit_join_c[at] == -1 { jit_join_text[at] } else { -1 };
}
fn jit_join_note(ab: u64, c: i32, id: i64) {
    if jit_join_gen != jit_g_gc_gen {
        for k in JOINS { jit_join_text[k] = -1; }
        jit_join_gen = jit_g_gc_gen;
    }
    let at = jit_join_at(ab, c);
    jit_join_ab[at] = ab; jit_join_c[at] = c; jit_join_text[at] = id as i32;
}
// The texts in n registers as one text of total units.
fn jit_join_regs(es: Es&, from: i64, n: i64, total: i64) -> i64 {
    let id = jit_join_new(es, from, n, total);
    if (n == 2 || n == 3) && total <= JOIN_MAX {
        let ab = (es.jit_regs[from] << 32) | (es.jit_regs[from + 1] & 0xFFFFFFFF);
        jit_join_note(ab, if n == 3 { (es.jit_regs[from + 2] as! u32) as! i32 } else { -1 }, id);
    }
    return id;
}
fn jit_join_new(es: Es&, from: i64, n: i64, total: i64) -> i64 {
    let st = es.units.len;
    es.units.resize(st + total, 0);
    var at = st;
    for k in n {
        let s = es.strs[pv_r(es.jit_regs[from + k])];
        if s.len > 0 {
            es.units[at..at + s.len].copy_from(es.units[s.start..s.start + s.len]);
            at += s.len;
        }
    }
    return js_tail(es, st);
}

// What the host does for an entry of a kind that jit_ic_cache_proto notes for simple members of nodes in the
// page's own world, or -1.
fn jit_node_leaf(es: Es&, u: u64, ic_idx: i64, world: i64, is_pre: bool, kind: i64, doc_kind: i64) -> i64 {
    let ic = es.jit_ic[ic_idx];
    if (ic.kind != kind && ic.kind != doc_kind) || world_off(world) != 0 || ic.ver != jit_lver(es, is_pre) ||
       u < PV_TAG || ((u >> 32) & 0xFFFF) != VK_OBJ { return -1; }
    let o = es.objs[pv_r(u)];
    if o.cls != OC_NODE || o.proto != ic.obj || (es.kept_any && is_pre && o.seed_idx == (SEED_KEPT as i32)) { return -1; }
    let doc = o.b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(ic.key));
    if !(if kind == doc_kind { o.b <= 0 || doc } else if ic.kind == kind { o.b <= 0 } else { doc }) { return -1; }
    if (o.absent & key_bit(ic.key)) == 0 &&
       !((o.seed_idx < 0 || o.seed_idx == (SEED_KEPT as i32)) &&
         (o.count == 0 || (o.count <= 24 && jit_not_shadowed(es.props[..], o.first, ic.key)))) { return -1; }
    return ic.off;
}

// Adds a property that nothing on the way has, named by a symbol.
fn jit_add_symbol(es: Es&, o: i64, ku: u64, vu: u64, is_pre: bool) -> bool {
    if ku < PV_TAG || ((ku >> 32) & 0xFFFF) != VK_SYM || es.objs[o].cls != OC_PLAIN || es.objs[o].seed_idx != -1 || !es.objs[o].extensible { return false; }
    let key = key_sym(pv_r(ku));
    if own_prop(es, o, key) >= 0 { return false; }
    var at: i64 = es.objs[o].proto;
    var hops: i64 = 0;
    while at >= 0 {
        if hops >= 12 || (es.kept_any && is_pre && es.objs[at].seed_idx == (SEED_KEPT as i32)) ||
           es.objs[at].cls != OC_PLAIN || own_prop(es, at, key) >= 0 { return false; }
        at = es.objs[at].proto;
        hops += 1;
    }
    let _ = add_prop(es, o, key, val_unpack(vu), PF_DEFAULT);
    return true;
}

// A value of a computed style that needs no script.
fn jit_style_value(es: Es&, u: u64, key: i64) -> u64, bool {
    if u < PV_TAG || ((u >> 32) & 0xFFFF) != VK_OBJ || es.kept_any || es.dom_watch < 0 || key_is_sym(key) { return PV_UNDEF, false; }
    let o: i64 = pv_r(u);
    if es.objs[o].cls != OC_PROXY { return PV_UNDEF, false; }
    let v, known = host_style_get(es, o, key);
    return val_pack(v), known;
}
// The getter that a document inherits for key, for scripts of isolated worlds, or -1.
fn jit_document_getter(es: Es&, u: u64, key: i64, world: i64, is_pre: bool) -> i64 {
    if world_off(world) == 0 || u < PV_TAG || ((u >> 32) & 0xFFFF) != VK_OBJ || key_is_sym(key) || es.node_proto_mutated { return -1; }
    let o = es.objs[pv_r(u)];
    if o.cls != OC_NODE || o.b != NODE_DOC || o.seed_idx >= 0 || pv_k(o.pv) == VK_OBJ || es.names_used.contains(key) ||
       str_eq_ascii(es, key, "location") { return -1; }
    let r = world_realm(world);
    let proto = node_interface(es, o.a, r);
    if proto < 0 || proto != o.proto { return -1; }
    let owner = es.objs[proto].owner_realm;
    if owner != r && !(owner < 0 && r == 0) { return -1; }
    let p, sure = jit_proto_find(es, proto, key, is_pre);
    if !sure || p < 0 || (es.props[p].flags & PF_ACCESSOR) == 0 { return -1; }
    let getter = es.accessors[pv_r(es.props[p].v)].getter;
    return if getter >= 0 && es.objs[getter].cls == OC_FUNC { getter } else { -1 };
}

// One instruction for jit_run_served that calls nothing and changes only a register and the place in the code.
fn jit_serve_op(es: Es&, ctx: JCallCtx&, w: u64) -> bool {
    let op = w & 255;
    let ra = ctx.rbase + (((w >> 8) & 255) as! i64);
    let ub = es.jit_regs[ctx.rbase + (((w >> 16) & 255) as! i64)];
    let c = ((w >> 24) & 255) as! i64;
    let aux = ((w >> 32) as! i32) as i64;
    let is_pre = (es.jit_fns[ctx.fn_id].flags & JF_PRELUDE) != 0;
    if op >= 59 && op <= 61 { // a property
        let ic_idx = if op == 59 { aux } else { es.jit_fns[ctx.fn_id].ic_start + (((w >> 16) & 255) as! i64) };
        let ou = if op == 59 { ub } else { es.jit_regs[ra] };
        var v: u64 = PV_UNDEF;
        var hit = false;
        var op_leaf = jit_node_leaf(es, ou, ic_idx, ctx.world, is_pre, 19, 19);
        if op_leaf < 0 {
            v, hit = jit_get_prop_fill(es, ou, ic_idx, ctx.world, is_pre);
            if !hit { op_leaf = jit_node_leaf(es, ou, ic_idx, ctx.world, is_pre, 19, 19); }
        }
        if op_leaf >= 0 {
            v, hit = jit_call_host_leaf(es, op_leaf, ou, PV_UNDEF, PV_UNDEF, -1, 0, ctx.world, es.jit_ic[ic_idx].prop);
            if hit && op_leaf == 17 { jit_note_upper(es, pv_r(ou), v); }
            else if hit && (op_leaf == 51 || op_leaf == 52) && !ctx.laid && es.realms.len == 1 {
                var root = es.objs[pv_r(ou)].a;
                while es.nodes[root].parent >= 0 { root = es.nodes[root].parent; }
                ctx.laid = root == es.doc; // else the answer needed no layout
            }
        }
        if !hit { v, hit = jit_style_value(es, ou, es.jit_ic[ic_idx].key); }
        if !hit {
            if op != 59 { return false; }
            let getter = jit_document_getter(es, ou, es.jit_ic[ic_idx].key, ctx.world, is_pre);
            return getter >= 0 && jit_serve_func(es, ctx, getter, ou, 0, 0, ((w >> 8) & 255) as! i64) == JIT_SERVED_DONE;
        }
        if op == 59 { es.jit_regs[ra] = v; ctx.jpc += 1; }
        else if op == 60 { ctx.jpc = if leaf_truthy_u(es, v) { ctx.jpc + 1 } else { aux }; }
        else {
            let want = es.jit_consts[es.jit_ic[es.jit_fns[ctx.fn_id].ic_len].off + c];
            ctx.jpc = if jit_seq_u(es, v, want) { ctx.jpc + 1 } else { aux };
        }
        return true;
    }
    if op == 65 { // a symbol of a node
        let ku = es.jit_regs[ctx.rbase + c];
        if world_off(ctx.world) != 0 || ub < PV_TAG || ((ub >> 32) & 0xFFFF) != VK_OBJ || ku < PV_TAG || ((ku >> 32) & 0xFFFF) != VK_SYM { return false; }
        let o: i64 = pv_r(ub);
        if es.objs[o].cls != OC_NODE || !jit_note_node_symbol(es, o, ku, is_pre) { return false; }
        let v, hit = jit_get_node_symbol(es.objs[..], es.props[..], es.jit_ic[..], o, ku, jit_lver(es, is_pre));
        if !hit { return false; }
        es.jit_regs[ra] = v;
    } else if op == 62 || op == 67 { // a new property of an object that isn't a node
        let ou = es.jit_regs[ra];
        if ou < PV_TAG || ((ou >> 32) & 0xFFFF) != VK_OBJ { return false; }
        let o: i64 = pv_r(ou);
        if op == 62 {
            if es.objs[o].cls == OC_NODE || !jit_set_prop_fill(es, ou, ub, aux, is_pre, world_off(ctx.world) == 0) { return false; }
        } else if !jit_add_symbol(es, o, ub, es.jit_regs[ctx.rbase + c], is_pre) { return false; }
    } else if op == 3 { // text + text
        let uc = es.jit_regs[ctx.rbase + c];
        if ub < PV_TAG || uc < PV_TAG || ((ub >> 32) & 0xFFFF) != VK_STR || ((uc >> 32) & 0xFFFF) != VK_STR { return false; }
        let id = str_concat(es, pv_r(ub), pv_r(uc));
        if id < 0 { return false; }
        if es.strs[id].len <= JOIN_MAX { jit_join_note((ub << 32) | (uc & 0xFFFFFFFF), -1, id); }
        es.jit_regs[ra] = pv_tag(VK_STR, id as i32);
    } else if op == 82 { // a template
        let from = ctx.rbase + (((w >> 16) & 255) as! i64);
        var total: i64 = 0;
        for k in c { total += es.strs[pv_r(es.jit_regs[from + k])].len; }
        if !text_fits(es, total) { return false; }
        es.jit_regs[ra] = pv_tag(VK_STR, jit_join_regs(es, from, c, total) as i32);
    } else if op == 97 {
        let is_a = jit_instanceof_fill(es, ub, es.jit_regs[ctx.rbase + c], aux, is_pre);
        if is_a < 0 { return false; }
        es.jit_regs[ra] = if is_a != 0 { PV_TRUE } else { PV_FALSE };
    } else if op == 79 { // an empty map or set
        let f = if ub >= PV_TAG && ((ub >> 32) & 0xFFFF) == VK_OBJ { pv_r(ub) as i64 } else { -1 };
        if c != 0 || f < 0 || es.objs[f].cls != OC_NATIVE ||
           (es.kept_any && is_pre && es.objs[f].seed_idx == (SEED_KEPT as i32)) { return false; }
        let nid = es.objs[f].a;
        if nid != 800 && nid != 820 { return false; }
        let p = own_prop(es, f, A_PROTOTYPE);
        if p < 0 || (es.props[p].flags & PF_ACCESSOR) != 0 || pv_k(es.props[p].v) != VK_OBJ { return false; }
        let o = obj_new(es, pv_r(es.props[p].v), if nid == 800 { OC_MAP } else { OC_SET });
        es.objs[o].a = map_new_tab(es);
        es.jit_regs[ra] = pv_tag(VK_OBJ, o as i32);
    } else if op == 129 { // {...nothing}, {...plain}
        if ub != PV_UNDEF && ub != PV_NULL {
            if ub < PV_TAG || ((ub >> 32) & 0xFFFF) != VK_OBJ || es.kept_any || is_pre { return false; }
            let from: i64 = pv_r(ub);
            if es.objs[from].cls != OC_PLAIN || es.objs[from].seed_idx >= 0 || es.objs[from].count > 64 { return false; }
            var p: i64 = es.objs[from].first;
            while p >= 0 {
                if (es.props[p].flags & PF_ACCESSOR) != 0 { return false; }
                p = es.props[p].next;
            }
            // Whether it copies hidden symbols depends on whose code runs.
            var env = ctx.outer_env;
            var osr_env = ctx.osr_env;
            let sfp = jit_sync_frames(es, ctx.fn_id, ctx.jpc, ctx.fobj, ctx.world, env, ctx.this_u, ctx.argc, osr_env, ctx.rbase, 0, ctx.base_jfp);
            let _ = copy_data_properties(es, pv_r(es.jit_regs[ra]), val_unpack(ub), -1, 0);
            jit_unsync_frames(es, sfp, env, osr_env);
        }
    } else if op == 131 { // [...array]
        if ub < PV_TAG || ((ub >> 32) & 0xFFFF) != VK_OBJ { return false; }
        let from: i64 = pv_r(ub);
        if es.objs[from].cls != OC_ARRAY || !array_iter_pristine(es, from) { return false; }
        let to: i64 = pv_r(es.jit_regs[ra]);
        for k in es.objs[from].el_len {
            let x = el_get(es, from, k);
            el_push(es, to, if x.k == VK_HOLE { v_undef() } else { x });
        }
    } else if op == 101 { // a regular expression
        let meta = es.jit_consts[aux];
        let ro, ok = regexp_create_as(es, intrinsic_in(es, world_realm(ctx.world), P_REGEXP), ((meta as! u32) as! i32) as i64, (((meta >> 32) as! u32) as! i32) as i64);
        if !ok { return false; }
        es.jit_regs[ra] = pv_tag(VK_OBJ, ro as i32);
    } else if op == 117 { // the start of a loop over an array
        let vu = es.jit_regs[ctx.rbase + c];
        if vu < PV_TAG || ((vu >> 32) & 0xFFFF) != VK_OBJ ||
           (es.kept_any && is_pre && es.objs[P_ARRAY].seed_idx == (SEED_KEPT as i32)) { return false; }
        let vo: i64 = pv_r(vu);
        if es.objs[vo].cls != OC_ARRAY || !array_iter_pristine(es, vo) { return false; }
        let it = obj_new(es, intrinsic_in(es, world_realm(ctx.world), P_ARRAY_ITER), OC_ITER);
        es.objs[it].a = ITK_ARRAY_VALUES;
        es.objs[it].b = vo;
        es.objs[it].c = 0;
        es.jit_regs[ra] = pv_tag(VK_OBJ, it as i32);
        es.jit_regs[ctx.rbase + (((w >> 16) & 255) as! i64)] = pv_tag(VK_OBJ, NATIVE_ITER_NEXT_OBJ as i32);
    } else { return false; }
    ctx.jpc += 1;
    return true;
}

// Elements at the end of es.els that belong to no array yet. jit_run_call gives them to small arrays.
var jit_els_from: i64 = 0;
var jit_els_at: i64 = 0;
var jit_els_end: i64 = 0;
var jit_els_gen: i64 = -1;
// Each running task starts anew, and most need little. What they leave brings the next collection closer.
const JIT_ELS_FEW: i64 = 16;
const JIT_ELS_MANY: i64 = 512;
const JIT_OBJS_ROOM: i64 = 64;
// Makes room for objects and elements. New ones may not be older than the mark of the running task.
fn jit_make_room(es: Es&, elements: bool) {
    if es.loading_prelude || es.jit_live_objs >= 0 || es.jit_live_els >= 0 { return; }
    if !elements {
        if es.gc_free >= 0 { return; }
        let from = es.objs.len;
        for k in JIT_OBJS_ROOM { es.objs.push(Obj { cls: -1, a: if k + 1 < JIT_OBJS_ROOM { from + k + 1 } else { -1 } }); }
        es.gc_free = from;
        return;
    }
    var room = JIT_ELS_FEW;
    if jit_els_ok(es) {
        if jit_els_at + 8 <= jit_els_end { return; }
        room = min((jit_els_end - jit_els_from) * 2, JIT_ELS_MANY);
    }
    jit_els_from = es.els.len;
    jit_els_at = jit_els_from;
    jit_els_end = jit_els_from + room;
    jit_els_gen = jit_g_gc_gen;
    es.els.resize(jit_els_end, PV_HOLE);
}
fn jit_els_ok(es: const Es&) -> bool {
    return jit_els_gen == jit_g_gc_gen && jit_els_end <= es.els.len && es.jit_live_els < 0 &&
           jit_els_from >= es.gc_active_mark.els && jit_els_from >= es.gc_base_els;
}

// What jit_run_call has to know about the page and the heap that isn't in its arguments.
fn jit_note_page(es: const Es&, ctx: JCallCtx&) {
    ctx.free = es.gc_free;
    ctx.epoch = es.gc_epoch;
    if jit_els_ok(es) { ctx.els_from = jit_els_from; ctx.els_at = jit_els_at; ctx.els_end = jit_els_end; }
    else { ctx.els_from = 0; ctx.els_at = 0; ctx.els_end = 0; }
    let one = es.realms.len == 1;
    ctx.doc = if one { es.doc } else { -1 };
    ctx.watch = if one && es.dom_watch >= 0 && es.objs[es.dom_watch].el_len > 6 && es.objs[es.dom_watch].el_cap > 6 { es.dom_watch } else { -1 };
    ctx.folds = !es.has_xml_docs;
    ctx.unnamed = es.names_used.count == 0;
}

const JIT_SERVED_LEFT: i64 = 0;  // stopped at an instruction that jit_exec has to run
const JIT_SERVED_DONE: i64 = 1;  // the first call returned
const JIT_SERVED_STALE: i64 = 2; // stopped before an instruction; what ctx says about the heap has changed
const JIT_SERVED_THREW: i64 = 3; // the instruction at ctx.jpc threw

// Runs jit_run_call, and between its runs what that can't do itself but what needs no jit_exec: it
// allocates, or calls a function that needs an environment, or a built-in. Leaving for jit_exec costs much
// more than most of these. Collections, exceptions and calls that wait are as if jit_exec had done it.
recursive fn jit_run_served(es: Es&, ctx: JCallCtx&, limit: i64&, before: HeapMark, outer: bool) -> i64, i64, u64, i64 {
    let base_jfp = ctx.base_jfp;
    let calm = es.page_trap < 0 && es.debug_bps.count == 0 && es.debug_step == 0 && !es.has_html_dda;
    ctx.fn_proto = intrinsic_in(es, world_realm(ctx.world), P_FUNCTION) as i32;
    ctx.owner = if es.realms.len > 1 { world_realm(ctx.world) as i32 } else { -1 };
    loop {
        jit_note_page(es, ctx);
        let cfp, peak_top, ret_u, done_ok = jit_run_call(
            es.jit_ops[..], es.jit_f64s[..], es.jit_consts[..], es.jit_regs[..],
            es.objs[..], es.props[..], es.els[..], es.strs[..], es.units[..], es.nodes[..], es.bytes[..],
            es.map_buckets[..], es.mapents[..], es.maptabs[..], es.jit_ic[..],
            es.jit_fns[..], es.jit_tmpl_state[..], es.tmpl_tier[..], es.envs[..], es.env_vals[..],
            es.jit_frames[base_jfp..base_jfp + ctx.max_cfp], es.jit_ret_stack[..], ctx
        );
        es.gc_free = ctx.free;
        if ctx.els_end > 0 { jit_els_at = ctx.els_at; }
        if done_ok { return cfp, peak_top, ret_u, JIT_SERVED_DONE; }
        es.jit_steps += 1;
        if !calm || ctx.turns <= 0 || limbs_due(es) { return cfp, peak_top, ret_u, JIT_SERVED_LEFT; }
        let w = es.jit_ops[ctx.jpc];
        let op = w & 255;
        let top = ctx.rbase + es.jit_fns[ctx.fn_id].nregs;
        if peak_top > top { jit_clear_regs(es, top, peak_top); }
        es.jit_sp = top;
        es.jit_fp = base_jfp + cfp;
        ctx.init_cfp = cfp;
        let allocates = (op >= 72 && op <= 75) || op == 126 || op == 136;
        let calls = op == 76 || op == 78 || op == 112 || op == 114;
        if !allocates && !calls {
            if !jit_serve_op(es, ctx, w) { return cfp, top, PV_UNDEF, JIT_SERVED_LEFT; }
            if ctx.base_lver != ((es.proto_ver * 2) as! i32) { return es.jit_fp - base_jfp, ctx.rbase + es.jit_fns[ctx.fn_id].nregs, PV_UNDEF, JIT_SERVED_STALE; }
        } else if allocates {
            let fn_proto = intrinsic_in(es, world_realm(ctx.world), P_FUNCTION) as i32;
            if op == 75 { jit_make_room(es, true); } else if op != 74 { jit_make_room(es, false); }
            ctx.jpc = jit_alloc_burst(
                es, ctx.jpc, ctx.rbase, ctx.world, ctx.outer_env, (es.jit_fns[ctx.fn_id].flags & JF_PRELUDE) != 0,
                ctx.cur_obj_proto, ctx.cur_arr_proto, ctx.cur_str_proto, fn_proto
            );
        } else {
            let how = jit_serve_call(es, ctx, w, limit, before, outer);
            if how != JIT_SERVED_DONE { return es.jit_fp - base_jfp, top, PV_UNDEF, how; }
        }
        // What was served can have made document.all, which jit_run_call takes for an ordinary object.
        if es.has_html_dda { return es.jit_fp - base_jfp, ctx.rbase + es.jit_fns[ctx.fn_id].nregs, PV_UNDEF, JIT_SERVED_STALE; }
        if ctx.world != ctx.init_world {
            let key, iso, this_u, ok = jit_switch_world(ctx, ctx.world);
            if !ok { return ctx.init_cfp, ctx.rbase + es.jit_fns[ctx.fn_id].nregs, PV_UNDEF, JIT_SERVED_STALE; }
            ctx.init_world = ctx.world;
            ctx.world_key = key; ctx.iso_realm = iso; ctx.global_this = this_u;
        }
    }
}

// Before something that takes room: when there is little left, jit_exec collects next.
fn jit_serve_room(es: Es&, ctx: JCallCtx&, limit: i64&) {
    if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { ctx.turns = 0; }
}

// Built-ins that jit_try_native_fast doesn't know, with arguments for which they surely run no script.
fn jit_runs_no_script(es: Es&, nid: i64, this_u: u64, a0_u: u64, a1_u: u64, argc: i64) -> bool {
    if nid == 1427 || nid == 1435 || nid == 1450 { return true; } // a node's shadow root, the focus, a node's rectangle
    let a0 = if a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_OBJ { pv_r(a0_u) as i64 } else { -1 };
    if nid == 427 { // replace
        if argc != 2 || this_u < PV_TAG || ((this_u >> 32) & 0xFFFF) != VK_STR || a1_u < PV_TAG || ((a1_u >> 32) & 0xFFFF) != VK_STR { return false; }
        if a0 < 0 { return a0_u >= PV_TAG && ((a0_u >> 32) & 0xFFFF) == VK_STR; }
        if es.kept_any || es.objs[a0].cls != OC_REGEXP || !regexp_intrinsics_intact(es, a0) || es.regexp_replace_slot < 0 { return false; }
        let own = es.props[es.regexp_replace_slot].v;
        return own >= PV_TAG && ((own >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(own)].cls == OC_NATIVE && es.objs[pv_r(own)].a == 964;
    }
    if a0 < 0 { return false; }
    let cls = es.objs[a0].cls;
    if nid == 105 { return argc == 1 && cls != OC_PROXY; } // Object.create
    if nid == 1654 { return cls != OC_PROXY && argc == 3 && a1_u >= PV_TAG && (((a1_u >> 32) & 0xFFFF) == VK_STR || ((a1_u >> 32) & 0xFFFF) == VK_SYM); } // $.hide
    if nid == 101 { return cls == OC_PLAIN || cls == OC_ARRAY; } // Object.keys
    if nid == 102 || nid == 103 { // Object.values and Object.entries, without a getter
        if cls != OC_PLAIN || es.kept_any || es.objs[a0].seed_idx >= 0 { return false; }
        var p: i64 = es.objs[a0].first;
        while p >= 0 {
            if (es.props[p].flags & PF_ACCESSOR) != 0 { return false; }
            p = es.props[p].next;
        }
        return true;
    }
    return false;
}

// A built-in that runs no script for these arguments, as jit_exec would call it.
recursive fn jit_serve_native(es: Es&, ctx: JCallCtx&, f: i64, this_u: u64, arg_ptr: i64, argc: i64, dst: i64, limit: i64&) -> i64 {
    jit_serve_room(es, ctx, limit);
    ctx.laid = false;
    var env = ctx.outer_env;
    var osr_env = ctx.osr_env;
    let sfp = jit_sync_frames(es, ctx.fn_id, ctx.jpc, ctx.fobj, ctx.world, env, ctx.this_u, ctx.argc, osr_env, ctx.rbase, 0, ctx.base_jfp);
    let sp0 = es.sp;
    push(es, v_obj(f));
    push(es, val_unpack(this_u));
    for k in argc { push(es, val_unpack(es.jit_regs[arg_ptr + k])); }
    let v, ok = native_call(es, es.objs[f].a, f, val_unpack(this_u), sp0 + 2, argc, false, v_undef());
    es.sp = sp0;
    jit_unsync_frames(es, sfp, env, osr_env);
    if !ok { return JIT_SERVED_THREW; }
    es.jit_regs[ctx.rbase + dst] = val_pack(v);
    ctx.jpc += 1;
    return if ctx.gc_gen != (es.jit_gc_gen as i32) || ctx.base_lver != ((es.proto_ver * 2) as! i32) { JIT_SERVED_STALE } else { JIT_SERVED_DONE };
}

// One call for jit_run_served. DONE: go on at ctx.
recursive fn jit_serve_call(es: Es&, ctx: JCallCtx&, w: u64, limit: i64&, before: HeapMark, outer: bool) -> i64 {
    let op = w & 255;
    let a = ((w >> 8) & 255) as! i64;
    let rbase = ctx.rbase;
    let rb = rbase + (((w >> 16) & 255) as! i64);
    let c = ((w >> 24) & 255) as! i64;
    let is_pre = (es.jit_fns[ctx.fn_id].flags & JF_PRELUDE) != 0;
    var fn_u: u64 = PV_UNDEF;
    var this_u: u64 = PV_UNDEF;
    var arg_ptr = rbase + c;
    var argc: i64 = 1;
    if op == 78 {
        fn_u = es.jit_regs[rb];
        this_u = es.jit_regs[rb + 1];
        arg_ptr = rb + 2;
        argc = c;
    } else if op == 76 {
        fn_u = es.jit_regs[rb];
    } else {
        this_u = es.jit_regs[rb];
        if op == 114 { argc = 2; }
        let lver: i32 = ctx.base_lver + (if ctx.kept_any && is_pre { 1 } else { 0 });
        let v, hit = jit_get_prop_fast(
            es.objs[..], es.props[..], es.strs[..], es.jit_ic[..], this_u, ((w >> 32) as! i32) as i64, ctx.gc_gen,
            ((ctx.iso_realm as i64) << 32) | ((lver as! u32) as i64), ctx.cur_str_proto
        );
        fn_u = v;
        if !hit {
            let aux = ((w >> 32) as! i32) as i64;
            var fhit = false;
            var op_leaf = jit_node_leaf(es, this_u, aux, ctx.world, is_pre, 17, 18);
            if op_leaf < 0 {
                fn_u, fhit = jit_get_prop_fill(es, this_u, aux, ctx.world, is_pre);
                op_leaf = jit_node_leaf(es, this_u, aux, ctx.world, is_pre, 17, 18);
                if !fhit { return JIT_SERVED_LEFT; }
            }
            if op_leaf >= 0 {
                let hf = es.props[es.jit_ic[aux].prop].v;
                let hv, hok = jit_call_host_leaf(es, op_leaf, this_u, PV_UNDEF, PV_UNDEF, arg_ptr, argc, ctx.world, pv_r(hf));
                if !hok { return JIT_SERVED_LEFT; }
                if op_leaf == 0 { jit_serve_room(es, ctx, limit); }
                if op_leaf != 19 && op_leaf != 20 { ctx.laid = false; }
                es.jit_regs[rbase + a] = hv;
                ctx.jpc += 1;
                return JIT_SERVED_DONE;
            }
        }
    }
    if fn_u < PV_TAG || ((fn_u >> 32) & 0xFFFF) != VK_OBJ { return JIT_SERVED_LEFT; }
    var f: i64 = pv_r(fn_u);
    if es.objs[f].cls == OC_NATIVE && es.objs[f].a == 201 && argc >= 1 && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
        f = pv_r(this_u); // f.call(this, ...)
        this_u = es.jit_regs[arg_ptr];
        arg_ptr += 1;
        argc -= 1;
    }
    let a0_u: u64 = if argc >= 1 { es.jit_regs[arg_ptr] } else { PV_UNDEF };
    let a1_u: u64 = if argc >= 2 { es.jit_regs[arg_ptr + 1] } else { PV_UNDEF };
    if es.objs[f].cls == OC_FUNC {
        let t = es.objs[f].a;
        if t < es.tmpl_tier.len && es.tmpl_tier[t] < -1 { // the host may answer for it
            let leaf = (-es.tmpl_tier[t] as i64) - 2;
            let hv, hok = jit_call_host_leaf(es, leaf, this_u, PV_UNDEF, PV_UNDEF, arg_ptr, argc, ctx.world, f);
            if !hok { return JIT_SERVED_LEFT; }
            if leaf == 0 { jit_serve_room(es, ctx, limit); }
            if leaf < 10 || leaf > 24 { ctx.laid = false; }
            es.jit_regs[rbase + a] = hv;
            ctx.jpc += 1;
            return JIT_SERVED_DONE;
        }
        return jit_serve_func(es, ctx, f, this_u, arg_ptr, argc, a);
    }
    if es.objs[f].cls != OC_NATIVE { return JIT_SERVED_LEFT; }
    let nid = es.objs[f].a;
    if nid == 310 { jit_make_room(es, true); }
    if (nid >= 322 && nid <= 332 && nid != 324 && nid != 325 && nid != 330) || nid == 807 || nid == 826 {
        if !outer { return JIT_SERVED_LEFT; }
        es.jit_ret_stack[382] = ctx.jhp as! u64;
        ctx.laid = false;
        var cached_fn_id: i64 = 0;
        let res_u, handled, ok = jit_try_arr_hof(
            es, f, nid, this_u, a0_u, a1_u, argc,
            ctx.fn_id, ctx.jpc + 1, ctx.jpc, rbase, a, ctx.argc,
            ctx.fobj, ctx.world, ctx.outer_env, ctx.osr_env,
            ctx.osr_base, ctx.this_u, is_pre,
            ctx.base_jfp, limit, before, cached_fn_id
        );
        if !handled { return JIT_SERVED_LEFT; }
        if !ok { return JIT_SERVED_THREW; }
        es.jit_regs[rbase + a] = res_u;
        ctx.jpc += 1;
        // The callback may have changed anything.
        let r = world_realm(ctx.world);
        let arr_plain = jit_realm_arr_plain(es, r);
        if ctx.gc_gen != (es.jit_gc_gen as i32) || es.jit_gc_gen != jit_g_gc_gen || ctx.base_lver != ((es.proto_ver * 2) as! i32) ||
           ctx.kept_any != es.kept_any || es.has_html_dda || es.page_trap >= 0 || es.debug_bps.count != 0 || es.debug_step != 0 ||
           ctx.iso_node_ok == es.node_proto_mutated || ctx.cur_arr_plain != arr_plain ||
           ctx.plain_arr_ok != (if r == 0 { arr_plain } else { jit_realm_arr_plain(es, 0) }) ||
           ctx.iter_plain_proto != es.iter_plain_proto || ctx.iter_plain_ver != es.iter_plain_ver ||
           ctx.base_jfp + ctx.max_cfp > es.jit_frames.len {
            return JIT_SERVED_STALE;
        }
        return JIT_SERVED_DONE;
    }
    if jit_runs_no_script(es, nid, this_u, a0_u, a1_u, argc) { return jit_serve_native(es, ctx, f, this_u, arg_ptr, argc, a, limit); }
    // Strings, arrays, maps and sets, an attribute and the versions of the document. Of these none runs script.
    if !((nid >= 310 && nid <= 321) || (nid >= 413 && nid <= 428) || (nid >= 801 && nid <= 852) || nid == 130 || nid == 133 || nid == 1414 || nid == 1480 || nid == 1577) { return JIT_SERVED_LEFT; }
    let res_u, handled, ok = jit_try_native_fast(es, f, nid, this_u, a0_u, a1_u, arg_ptr, argc, ctx.world, is_pre, false);
    if !handled { return JIT_SERVED_LEFT; }
    if !ok { return JIT_SERVED_THREW; }
    es.jit_regs[rbase + a] = res_u;
    ctx.jpc += 1;
    return JIT_SERVED_DONE;
}

// Enters a function whose call has to allocate: its variables are captured, or it has a rest parameter or `arguments`.
fn jit_serve_func(es: Es&, ctx: JCallCtx&, f: i64, this_u: u64, arg_ptr: i64, argc: i64, dst: i64) -> i64 {
    let t = es.objs[f].a;
    if (es.tmpls[t].flags & (TF_CTOR | TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS)) != 0 || t >= es.jit_tmpl_state.len ||
       (t < es.tmpl_tier.len && es.tmpl_tier[t] < -1) { return JIT_SERVED_LEFT; }
    let st = es.jit_tmpl_state[t] as i64;
    if st < JIT_FN_BASE || ctx.init_cfp >= ctx.max_cfp { return JIT_SERVED_LEFT; }
    let cfn = es.jit_fns[st - JIT_FN_BASE];
    let cflags: i64 = cfn.flags;
    let fw = fn_world(es.objs[f].pv);
    if world_realm(fw) != world_realm(ctx.world) { return JIT_SERVED_LEFT; }
    var c_this = this_u;
    if (cflags & (JF_FAST_SELF as i64)) == 0 && (cflags & (TF_ARROW | TF_STRICT)) == 0 && cfn.this_slot >= 0 {
        if c_this == PV_UNDEF || c_this == PV_NULL {
            let rt = realm_this(es, fw);
            if rt < 0 { return JIT_SERVED_LEFT; }
            c_this = pv_tag(VK_OBJ, rt as i32);
        } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ { return JIT_SERVED_LEFT; }
    }
    var c_outer = es.objs[f].b;
    if c_outer <= -2 {
        c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
        es.objs[f].b = c_outer;
    }
    es.jit_frames[es.jit_fp] = JFrame {
        fn_id: ctx.fn_id as i32, jpc: (ctx.jpc + 1) as i32, rbase: ctx.rbase as i32,
        dst_reg: dst as i16, argc: ctx.argc as i16,
        fobj: ctx.fobj as i32, world: ctx.world as i32,
        outer_env: ctx.outer_env as i32, osr_env: ctx.osr_env as i32,
        osr_base: ctx.osr_base as i32, this_u: ctx.this_u,
    };
    es.jit_fp += 1;
    let child = es.jit_sp;
    let nregs: i64 = cfn.nregs;
    if child + nregs + 2048 > es.jit_regs.len { jit_ensure_regs(es, child + nregs + 4096); }
    es.jit_sp = child + nregs;
    for k in cfn.nslots { es.jit_regs[child + k] = PV_UNDEF; }
    if (cflags & (JF_OWN_ENV as i64)) != 0 {
        c_outer = jit_init_own_env(es, f, fw, cfn, c_outer, c_this, PV_UNDEF, argc, child, -1, arg_ptr, PV_UNDEF, PV_UNDEF);
    } else {
        let ctm = es.tmpls[cfn.tmpl];
        if (cflags & (JF_FAST_SELF as i64)) == 0 {
            if cfn.this_slot >= 0 { es.jit_regs[child + cfn.this_slot] = c_this; }
            if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child + ctm.home_slot] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
            if ctm.func_slot >= 0 { es.jit_regs[child + ctm.func_slot] = pv_tag(VK_OBJ, f as i32); }
            if ctm.args_slot >= 0 { es.jit_regs[child + ctm.args_slot] = jit_make_arguments(es, f, fw, cfn.tmpl, argc, -1, arg_ptr, PV_UNDEF, PV_UNDEF); }
        }
        if cfn.self_slot >= 0 { es.jit_regs[child + cfn.self_slot] = pv_tag(VK_OBJ, f as i32); }
        if cfn.param_start >= 0 {
            for k in min(argc, cfn.nparams as i64) { es.jit_regs[child + cfn.param_start + k] = es.jit_regs[arg_ptr + k]; }
        }
        if (cflags & (JF_HAS_REST as i64)) != 0 {
            let rm = es.jit_ic[cfn.ic_len];
            es.jit_regs[child + rm.obj] = jit_make_rest_array(es, fw, rm.ver, argc, -1, arg_ptr, PV_UNDEF, PV_UNDEF);
        }
    }
    ctx.init_cfp += 1;
    ctx.fn_id = st - JIT_FN_BASE; ctx.jpc = cfn.code_start; ctx.rbase = child;
    ctx.fobj = f; ctx.outer_env = c_outer; ctx.this_u = c_this; ctx.argc = argc;
    ctx.world = fw; ctx.osr_env = -1; ctx.osr_base = 0;
    return JIT_SERVED_DONE;
}

recursive fn jit_exec(
    es: Es&, init_fn_id: i64, init_jpc: i64, init_rbase: i64, init_fobj: i64,
    init_world: i64, init_outer_env: i64, init_this_u: u64, init_argc: i64,
    init_osr_env: i64, init_osr_base: i64, can_pause: bool, limit_in: i64,
    init_construct: bool = false, init_base_jfp: i64 = -1, init_base_jhp: i64 = -1,
    init_arg_ptr: i64 = -1, init_threw: bool = false
) -> i64, u64, i64 {
    let base_jfp = if init_base_jfp >= 0 { init_base_jfp } else { es.jit_fp };
    let prev_nc: u64 = if base_jfp >= 0 && base_jfp < 4096 { (jit_new_at[base_jfp >> 6] >> ((base_jfp & 63) as u64)) & 1 } else { 0 };
    if base_jfp >= 0 && base_jfp < 4096 {
        let mask: u64 = (1 as u64) << ((base_jfp & 63) as u64);
        if init_construct { jit_new_at[base_jfp >> 6] |= mask; }
        else { jit_new_at[base_jfp >> 6] &= ~mask; }
    }
    defer {
        if base_jfp >= 0 && base_jfp < 4096 {
            let mask: u64 = (1 as u64) << ((base_jfp & 63) as u64);
            if prev_nc != 0 { jit_new_at[base_jfp >> 6] |= mask; }
            else { jit_new_at[base_jfp >> 6] &= ~mask; }
        }
    }
    // CRITICAL: restore es.jit_sp back to base_jsp (not post-allocation es.jit_sp) so dead registers are never retained by GC!
    let base_jsp = if init_base_jfp >= 0 && es.jit_fp > base_jfp { es.jit_frames[base_jfp].rbase as i64 } else { init_rbase };
    var init_top = if init_base_jfp >= 0 && es.jit_fp > base_jfp { base_jsp + es.jit_fns[es.jit_frames[base_jfp].fn_id].nregs } else { init_rbase + es.jit_fns[init_fn_id].nregs };
    var fn_id = init_fn_id;
    var jpc = init_jpc;
    var rbase = init_rbase;
    var rfp: i64 = 0; // Active fast self-recursion depth in es.jit_ret_stack[0..rfp).
    var cur_fobj = init_fobj;
    var cur_world = init_world;
    var cur_outer_env = init_outer_env;
    var cur_this_u = init_this_u;
    var cur_argc = init_argc;
    var cur_osr_env = init_osr_env;
    var cur_osr_base = init_osr_base;
    var limit = limit_in;
    let before = heap_mark(es);
    let prev_gc_mark = es.gc_active_mark;
    es.gc_active_mark = before;
    defer { es.gc_active_mark = prev_gc_mark; }
    var turns: i64 = JIT_LOOP_TURNS;
    var cached_fn_id: i64 = -1;
    var cached_world: i64 = -1;
    var jf = es.jit_fns[fn_id];
    var f64_base: i64 = 0;
    var const_base: i64 = 0;
    var ic_base: i64 = 0;
    var meta_ic: i64 = 0;
    var self_nregs: i64 = 0;
    var self_nslots: i64 = 0;
    var self_param0: i64 = -1;
    var cur_global: i32 = 0;
    var cur_world_key: i32 = -1;
    var cur_obj_proto: i32 = P_OBJECT as i32;
    var cur_arr_proto: i32 = P_ARRAY as i32;
    var cur_str_proto: i32 = P_STRING as i32;
    var cur_fn_proto: i32 = P_FUNCTION as i32;
    var cur_rt0_u: u64 = PV_UNDEF;
    var cur_global_this: u64 = PV_UNDEF;
    var cur_is_pre = false;
    var prefer_call = false;
    if es.jit_ret_stack.len < 512 { es.jit_ret_stack.resize(512, 0); }
    let cur_jhp = es.jit_ret_stack[382] as! i64;
    let base_jhp = if init_base_jhp >= 0 { init_base_jhp } else { cur_jhp };
    var jhp = cur_jhp;
    if init_threw { // the instruction at init_jpc threw before this began
        let threw_bc = es.jit_bc[init_jpc] as i64;
        if !(jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, threw_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id)) {
            jit_unwind(es, base_jfp, base_jsp, init_top);
            return JIT_DONE_EXC, PV_UNDEF, threw_bc;
        }
    }

    loop {
        es.jit_steps += 1;
        if fn_id != cached_fn_id || cur_world != cached_world {
            cached_fn_id = fn_id;
            cached_world = cur_world;
            jf = es.jit_fns[fn_id];
            cur_is_pre = (jf.flags & JF_PRELUDE) != 0;
            meta_ic = jf.ic_len as i64;
            let meta = es.jit_ic[meta_ic];
            f64_base = meta.prop as i64;
            const_base = meta.off as i64;
            ic_base = jf.ic_start as i64;
            self_nregs = jf.nregs as i64;
            self_nslots = jf.nslots as i64;
            self_param0 = if jf.param_start >= 0 && jf.nparams >= 1 { jf.param_start as i64 } else { -1 };
            let cr_hdr = world_realm(cur_world);
            cur_global = es.realms[cr_hdr].global as i32;
            cur_world_key = if world_off(cur_world) == 0 { cur_global } else { world_iso(es, cur_world) as i32 };
            cur_obj_proto = intrinsic_in(es, cr_hdr, P_OBJECT) as i32;
            cur_arr_proto = intrinsic_in(es, cr_hdr, P_ARRAY) as i32;
            cur_str_proto = intrinsic_in(es, cr_hdr, P_STRING) as i32;
            cur_fn_proto = intrinsic_in(es, cr_hdr, P_FUNCTION) as i32;
            let rthis = realm_this(es, cur_world);
            cur_global_this = if rthis >= 0 { pv_tag(VK_OBJ, rthis as i32) } else { PV_UNDEF };
            let rt0_h = realm_this(es, world_make(cr_hdr, 0));
            cur_rt0_u = if rt0_h >= 0 { pv_tag(VK_OBJ, rt0_h as i32) } else { PV_UNDEF };
        }
        let no_trap = true;
        let self_ok = cur_fobj >= 0 && cur_world_key >= 0 && (jf.flags & JF_FAST_SELF) != 0 &&
                      cur_osr_env < 0 && no_trap && jhp == base_jhp;
        let call_ok = rfp == 0 && no_trap && cur_world_key >= 0 && cur_outer_env >= -1;
        if rfp == 0 {
            loop {
                let pw0 = es.jit_ops[jpc];
                let po0 = pw0 & 255;
                if po0 == 0 { jpc += 1; }
                else if po0 == 1 { es.jit_regs[rbase + (((pw0 >> 8) & 255) as! i64)] = es.jit_regs[rbase + (((pw0 >> 16) & 255) as! i64)]; jpc += 1; }
                else if po0 == 2 { es.jit_regs[rbase + (((pw0 >> 8) & 255) as! i64)] = es.jit_consts[((pw0 >> 32) as! i32) as i64]; jpc += 1; }
                else { break; }
            }
        }
        let start_jpc = jpc;
        var want_call = false;

        // Pick the leanest register-pinned kernel for the next instruction!
        let peek_w = es.jit_ops[jpc];
        let peek_op = peek_w & 255;
        let peek_aux = ((peek_w >> 32) as! i32) as i64;
        // The narrow kernels assume all objects are truthy and all callable
        // objects have typeof "function". Keep running the general JIT ops.
        var skip_kernel = es.has_html_dda;
        if rfp == 0 && no_trap {
            if peek_op == 62 {
                if peek_aux >= 0 && peek_aux < es.jit_ic.len && es.jit_ic[peek_aux].kind == 20 { skip_kernel = true; }
            } else if peek_op == 112 || peek_op == 114 {
                if peek_aux >= 0 && peek_aux < es.jit_ic.len {
                    let pk = es.jit_ic[peek_aux].kind;
                    if pk == 17 || pk == 18 { skip_kernel = true; }
                }
            } else if peek_op == 59 {
                if peek_aux >= 0 && peek_aux < es.jit_ic.len && es.jit_ic[peek_aux].kind == 19 { skip_kernel = true; }
            } else if peek_op == 60 {
                let ic60 = ic_base + (((peek_w >> 16) & 255) as! i64);
                if ic60 >= 0 && ic60 < es.jit_ic.len && es.jit_ic[ic60].kind == 19 { skip_kernel = true; }
            } else if peek_op == 77 {
                if peek_aux >= 0 && peek_aux < es.jit_ic.len {
                    let ic77 = es.jit_ic[peek_aux];
                    if ic77.kind == 2 && ic77.obj == cur_global && ic77.prop >= 0 && ic77.prop < es.props.len {
                        let fv77 = es.props[ic77.prop].v;
                        if fv77 >= PV_TAG && ((fv77 >> 32) & 0xFFFF) == VK_OBJ &&
                           es.objs[pv_r(fv77)].cls == OC_NATIVE && es.objs[pv_r(fv77)].a == 400 {
                            skip_kernel = true;
                        }
                    }
                }
            } else if peek_op == 3 {
                let pb = ((peek_w >> 16) & 255) as! i64;
                let pc = ((peek_w >> 24) & 255) as! i64;
                let ub = es.jit_regs[rbase + pb]; let uc = es.jit_regs[rbase + pc];
                if ub >= PV_TAG && uc >= PV_TAG && ((ub >> 32) & 0xFFFF) == VK_STR && ((uc >> 32) & 0xFFFF) == VK_STR { prefer_call = true; }
                else if ub >= PV_TAG || uc >= PV_TAG { skip_kernel = true; }
            } else if peek_op == 47 || peek_op == 56 || peek_op == 65 {
                let pb = ((peek_w >> 16) & 255) as! i64;
                let lu = es.jit_regs[rbase + pb];
                if lu >= PV_TAG && ((lu >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(lu)].cls == OC_PROXY { skip_kernel = true; }
            } else if (peek_op == 80 || peek_op == 81 || peek_op == 94) && init_construct && es.jit_fp == base_jfp && (jf.flags & (TF_DERIVED as u16)) != 0 {
                skip_kernel = true;
            }
        }
        let rc_handles = !skip_kernel && (peek_op <= 68 || peek_op == 70 || peek_op == 71 ||
                         (peek_op >= 76 && peek_op <= 78) || peek_op == 80 || peek_op == 81 ||
                         (peek_op >= 89 && peek_op <= 94) || peek_op == 97 || peek_op == 98 ||
                         peek_op == 102 || peek_op == 103 || peek_op == 105 || peek_op == 108 ||
                         (peek_op >= 111 && peek_op <= 116) || (peek_op >= 118 && peek_op <= 122) || peek_op == 127 || peek_op == 132 || peek_op == 154);
        if rfp > 0 || (!skip_kernel && (peek_op == 77 || peek_op == 93) && self_ok) {
            prefer_call = false;
            if rbase + self_nregs * 8 > es.jit_regs.len { jit_ensure_regs(es, rbase + self_nregs * 64); }
            let cur_fobj_u = pv_tag(VK_OBJ, cur_fobj as i32);
            let lver = jit_lver(es, cur_is_pre);
            var self_mask: u64 = 0;
            let nic = min(64, meta_ic - ic_base);
            for k in nic {
                let ic = es.jit_ic[ic_base + k];
                if ic.ver == lver && ic.obj == cur_world_key && ic.kind == 2 && ic.prop >= 0 &&
                   (es.props[ic.prop].flags & (PF_ACCESSOR | PF_DELETED)) == 0 && es.props[ic.prop].v == cur_fobj_u {
                    self_mask = self_mask | (1 << (k as! u64));
                }
            }
            if rfp > 0 || self_mask != 0 {
                let njpc, nrbase, nrfp, peak_rb = jit_run_self(
                    es.jit_ops[..], es.jit_f64s[..], es.jit_regs[..], es.jit_ret_stack[..],
                    jpc, rbase, rfp, f64_base, ic_base, self_mask,
                    jf.code_start as i64, self_nregs, self_nslots, self_param0
                );
                jpc = njpc; rbase = nrbase; rfp = nrfp;
                let cur_top = rbase + self_nregs;
                let peak_top = peak_rb + self_nregs;
                if peak_top > cur_top { jit_clear_regs(es, cur_top, peak_top); }
                es.jit_sp = cur_top;
            } else if call_ok {
                want_call = true;
            }
        } else if call_ok && rc_handles && (prefer_call || es.jit_fp > base_jfp || world_off(cur_world) != 0 ||
                              peek_op == 29 || peek_op == 30 || peek_op == 31 || peek_op == 97 || peek_op == 98 || peek_op == 105 || peek_op == 108 ||
                              (peek_op == 64 && jpc + 1 < es.jit_ops.len && (es.jit_ops[jpc + 1] & 255) != 72 && (es.jit_ops[jpc + 1] & 255) != 73) ||
                              peek_op == 68 || peek_op == 70 || peek_op == 71 ||
                              peek_op == 76 || peek_op == 77 || peek_op == 78 || peek_op == 93 ||
                              (peek_op >= 111 && peek_op <= 114) ||
                              (peek_op >= 119 && peek_op <= 122)) {
            want_call = true;
        } else if !skip_kernel && ((peek_op <= 58 && peek_op != 47 && peek_op != 56 && peek_op != 50 && peek_op != 51 &&
                   peek_op != 53 && peek_op != 34 && !(peek_op >= 43 && peek_op <= 46) &&
                   !(peek_op >= 26 && peek_op <= 31)) || (peek_op >= 89 && peek_op <= 92) || peek_op == 154) {
            // Ultra-lean 7-arg numeric/bitwise/branch kernel on direct local slice es.jit_regs[rbase..rbase+self_nregs]!
            let njpc, nturns = jit_run_num(
                es.jit_ops[..], es.jit_f64s[..], es.jit_consts[..],
                es.jit_regs[rbase..rbase + self_nregs],
                jpc, turns, f64_base
            );
            jpc = njpc; turns = nturns;
        }
        // If we stopped at a property/element/length/cmp/str/guard op and no active page_trap, run the lean object/array kernel!
        if !skip_kernel && !want_call && turns > 0 && rfp == 0 && no_trap {
            let op2_w = es.jit_ops[jpc];
            let op2 = op2_w & 255;
            let op2_aux = ((op2_w >> 32) as! i32) as i64;
            let op2_dom = (op2 == 62 && op2_aux >= 0 && op2_aux < es.jit_ic.len && es.jit_ic[op2_aux].kind == 20) ||
                          (op2 == 59 && op2_aux >= 0 && op2_aux < es.jit_ic.len && es.jit_ic[op2_aux].kind == 19) ||
                          (op2 == 60 && ic_base + (((op2_w >> 16) & 255) as! i64) < es.jit_ic.len && es.jit_ic[ic_base + (((op2_w >> 16) & 255) as! i64)].kind == 19) ||
                          ((op2 == 112 || op2 == 114) && op2_aux >= 0 && op2_aux < es.jit_ic.len && (es.jit_ic[op2_aux].kind == 17 || es.jit_ic[op2_aux].kind == 18)) ||
                          ((op2 == 47 || op2 == 56 || op2 == 65) && es.jit_regs[rbase + (((op2_w >> 16) & 255) as! i64)] >= PV_TAG && ((es.jit_regs[rbase + (((op2_w >> 16) & 255) as! i64)] >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(es.jit_regs[rbase + (((op2_w >> 16) & 255) as! i64)])].cls == OC_PROXY);
            if world_off(cur_world) == 0 && !op2_dom &&
               (op2 == 47 || op2 == 56 || (op2 >= 59 && op2 <= 63) || (op2 >= 65 && op2 <= 67) ||
                op2 == 34 || (op2 >= 43 && op2 <= 46) || op2 == 50 || op2 == 51 || op2 == 53 ||
                (op2 >= 26 && op2 <= 28) || op2 == 102 || op2 == 103 || op2 == 115 || op2 == 116 || op2 == 118 || op2 == 127) {
                let cr = world_realm(cur_world);
                let cur_arr_plain = if cr < 64 && jit_rpa_ver[cr] == es.proto_ver && jit_rpa_ap[cr] == cur_arr_proto { jit_rpa_ok[cr] } else { jit_realm_arr_plain(es, cr) };
                let cur_pa_ok = if cr == 0 { cur_arr_plain } else if jit_rpa_ver[0] == es.proto_ver && jit_rpa_ap[0] == (P_ARRAY as i32) { jit_rpa_ok[0] } else { jit_realm_arr_plain(es, 0) };
                let njpc, nturns = jit_run_mem(
                    es.jit_ops[..], es.jit_f64s[..], es.jit_consts[..],
                    es.jit_regs[rbase..rbase + self_nregs],
                    es.objs[..], es.props[..], es.els[..], es.strs[..], es.bytes[..], es.jit_ic[..],
                    jpc, turns, f64_base, const_base, ic_base, es.jit_gc_gen as i32, jit_lver(es, cur_is_pre), cur_global, cur_str_proto,
                    if cur_arr_plain { cur_arr_proto } else { -2 as i32 }, if cur_pa_ok { P_ARRAY as i32 } else { -2 as i32 },
                    es.mapents[..], es.maptabs[..], es.units[..],
                    jit_realm_str_plain(es, cr, cur_str_proto, cur_arr_plain)
                );
                jpc = njpc; turns = nturns;
            }
            // If we bounced onto a JOP_CALL_GLOBAL1 / JOP_CALL_GLOBAL1_SUB self-call right after jit_run_num/mem, immediately run jit_run_self!
            let op2s_w = es.jit_ops[jpc];
            let op2s = op2s_w & 255;
            let op2s_aux = ((op2s_w >> 32) as! i32) as i64;
            var op2s_dom = ((op2s == 112 || op2s == 114) && op2s_aux >= 0 && op2s_aux < es.jit_ic.len && (es.jit_ic[op2s_aux].kind == 17 || es.jit_ic[op2s_aux].kind == 18));
            if !op2s_dom && op2s == 77 && op2s_aux >= 0 && op2s_aux < es.jit_ic.len {
                let ic77 = es.jit_ic[op2s_aux];
                if ic77.kind == 2 && ic77.obj == cur_global && ic77.prop >= 0 && ic77.prop < es.props.len {
                    let fv77 = es.props[ic77.prop].v;
                    if fv77 >= PV_TAG && ((fv77 >> 32) & 0xFFFF) == VK_OBJ &&
                       es.objs[pv_r(fv77)].cls == OC_NATIVE && es.objs[pv_r(fv77)].a == 400 {
                        op2s_dom = true;
                    }
                }
            }
            if turns > 0 && !op2s_dom && self_ok && (op2s == 77 || op2s == 93) {
                if rbase + self_nregs * 8 > es.jit_regs.len { jit_ensure_regs(es, rbase + self_nregs * 64); }
                let cur_fobj_u = pv_tag(VK_OBJ, cur_fobj as i32);
                let lver = jit_lver(es, cur_is_pre);
                var self_mask: u64 = 0;
                let nic = min(64, meta_ic - ic_base);
                for k in nic {
                    let ic = es.jit_ic[ic_base + k];
                    if ic.ver == lver && ic.obj == cur_world_key && ic.kind == 2 && ic.prop >= 0 &&
                       (es.props[ic.prop].flags & (PF_ACCESSOR | PF_DELETED)) == 0 && es.props[ic.prop].v == cur_fobj_u {
                        self_mask = self_mask | (1 << (k as! u64));
                    }
                }
                if self_mask != 0 {
                    let njpc, nrbase, nrfp, peak_rb = jit_run_self(
                        es.jit_ops[..], es.jit_f64s[..], es.jit_regs[..], es.jit_ret_stack[..],
                        jpc, rbase, rfp, f64_base, ic_base, self_mask,
                        jf.code_start as i64, self_nregs, self_nslots, self_param0
                    );
                    jpc = njpc; rbase = nrbase; rfp = nrfp;
                    let cur_top = rbase + self_nregs;
                    let peak_top = peak_rb + self_nregs;
                    if peak_top > cur_top { jit_clear_regs(es, cur_top, peak_top); }
                    es.jit_sp = cur_top;
                } else if call_ok {
                    want_call = true;
                }
            } else if turns > 0 && call_ok && !op2s_dom && (op2s == 29 || op2s == 30 || op2s == 31 || op2s == 97 || op2s == 98 || op2s == 105 || op2s == 108 ||
                                               (op2s == 64 && jpc + 1 < es.jit_ops.len && (es.jit_ops[jpc + 1] & 255) != 72 && (es.jit_ops[jpc + 1] & 255) != 73) ||
                                               op2s == 68 || op2s == 70 || op2s == 71 ||
                                               op2s == 76 || op2s == 77 || op2s == 78 || op2s == 93 ||
                                               (op2s >= 111 && op2s <= 114) ||
                                               (op2s >= 119 && op2s <= 122)) {
                want_call = true;
            }
        }
        if want_call && turns > 0 && call_ok {
            let init_cfp = es.jit_fp - base_jfp;
            let rem_frames = MAX_JS_FRAMES - (es.fp + init_cfp + 1);
            let add_cfp = if rem_frames > 0 { min(JIT_CALL_DEPTH, rem_frames) } else { 0 };
            let cap_cfp = init_cfp + add_cfp;
            if base_jfp + cap_cfp > es.jit_frames.len {
                es.jit_frames.resize(base_jfp + cap_cfp, JFrame {});
            }
            if rbase + 2048 > es.jit_regs.len { jit_ensure_regs(es, rbase + 4096); }
            if 384 + jhp + 64 > es.jit_ret_stack.len { es.jit_ret_stack.resize(384 + jhp + 128, 0); }
            if jit_ascii_gen != jit_g_gc_gen {
                for k in 128 { jit_ascii_str[k] = -1; }
                jit_ascii_gen = jit_g_gc_gen;
            }
            let cr = world_realm(cur_world);
            let cur_arr_plain = if cr < 64 && jit_rpa_ver[cr] == es.proto_ver && jit_rpa_ap[cr] == cur_arr_proto { jit_rpa_ok[cr] } else { jit_realm_arr_plain(es, cr) };
            let cur_pa_ok = if cr == 0 { cur_arr_plain } else if jit_rpa_ver[0] == es.proto_ver && jit_rpa_ap[0] == (P_ARRAY as i32) { jit_rpa_ok[0] } else { jit_realm_arr_plain(es, 0) };
            let cdoc = if cr == es.shown { es.doc } else { es.realms[cr].doc };
            let cur_doc_u = if cdoc >= 0 && cdoc < es.nodes.len && es.nodes[cdoc].wrap >= 0 { pv_tag(VK_OBJ, es.nodes[cdoc].wrap) } else { PV_UNDEF };
            let cur_iso_r: i32 = if world_off(cur_world) == 0 { -2 } else if !es.node_proto_mutated { cr as i32 } else { -1 };
            var ctx = JCallCtx {
                fn_id: fn_id, jpc: jpc, rbase: rbase, fobj: cur_fobj,
                outer_env: cur_outer_env, this_u: cur_this_u, argc: cur_argc, turns: turns,
                world: cur_world, init_world: cur_world, global: cur_global, world_key: cur_world_key,
                iso1: es.realms[cr].alone as i32,
                iso_realm: cur_iso_r,
                global_this: cur_global_this,
                realm_this_0: cur_rt0_u,
                doc_u: cur_doc_u,
                osr_env: cur_osr_env, osr_base: cur_osr_base,
                gc_gen: es.jit_gc_gen as i32, base_lver: (es.proto_ver * 2) as! i32, kept_any: es.kept_any, init_cfp: init_cfp, max_cfp: cap_cfp,
                base_jfp: base_jfp, base_jhp: base_jhp, jhp: jhp,
                can_fast_ret: !(init_construct && (es.jit_fns[init_fn_id].flags & (TF_DERIVED as u16)) != 0),
                plain_arr_ok: cur_pa_ok,
                iso_node_ok: !es.node_proto_mutated,
                cur_obj_proto: cur_obj_proto,
                cur_arr_proto: cur_arr_proto,
                cur_str_proto: cur_str_proto,
                cur_arr_plain: cur_arr_plain,
                str_plain: jit_realm_str_plain(es, cr, cur_str_proto, cur_arr_plain),
                trap_cfp: if es.page_trap >= 0 { es.page_trap - es.fp - 1 } else { -1 },
                iter_plain_proto: es.iter_plain_proto, iter_plain_ver: es.iter_plain_ver,
            };
            let new_cfp, peak_top, fast_ret_u, how = jit_run_served(es, ctx, limit, before, true);
            let done_ok = how == JIT_SERVED_DONE;
            fn_id = ctx.fn_id; jpc = ctx.jpc; rbase = ctx.rbase; cur_fobj = ctx.fobj;
            cur_world = ctx.world;
            cur_outer_env = ctx.outer_env; cur_this_u = ctx.this_u; cur_argc = ctx.argc; turns = ctx.turns;
            cur_osr_env = ctx.osr_env; cur_osr_base = ctx.osr_base; jhp = ctx.jhp;
            es.jit_ret_stack[382] = jhp as! u64;
            if done_ok {
                if peak_top > init_top { jit_clear_regs(es, init_top, peak_top); }
                es.jit_ret_stack[382] = base_jhp as! u64;
                es.jit_fp = base_jfp;
                es.jit_sp = base_jsp;
                return JIT_DONE_OK, fast_ret_u, 0;
            }
            es.jit_fp = base_jfp + new_cfp;
            prefer_call = turns <= 0;
            if fn_id != cached_fn_id || cur_world != cached_world {
                cached_fn_id = fn_id;
                cached_world = cur_world;
                jf = es.jit_fns[fn_id];
                cur_is_pre = (jf.flags & JF_PRELUDE) != 0;
                meta_ic = jf.ic_len as i64;
                let meta = es.jit_ic[meta_ic];
                f64_base = meta.prop as i64;
                const_base = meta.off as i64;
                ic_base = jf.ic_start as i64;
                self_nregs = jf.nregs as i64;
                self_nslots = jf.nslots as i64;
                self_param0 = if jf.param_start >= 0 && jf.nparams >= 1 { jf.param_start as i64 } else { -1 };
                let cr_post = world_realm(cur_world);
                cur_global = es.realms[cr_post].global as i32;
                cur_world_key = if world_off(cur_world) == 0 { cur_global } else { world_iso(es, cur_world) as i32 };
                cur_obj_proto = intrinsic_in(es, cr_post, P_OBJECT) as i32;
                cur_arr_proto = intrinsic_in(es, cr_post, P_ARRAY) as i32;
                cur_str_proto = intrinsic_in(es, cr_post, P_STRING) as i32;
                cur_fn_proto = intrinsic_in(es, cr_post, P_FUNCTION) as i32;
                let rthis = realm_this(es, cur_world);
                cur_global_this = if rthis >= 0 { pv_tag(VK_OBJ, rthis as i32) } else { PV_UNDEF };
                let rt0_p = realm_this(es, world_make(cr_post, 0));
                cur_rt0_u = if rt0_p >= 0 { pv_tag(VK_OBJ, rt0_p as i32) } else { PV_UNDEF };
            }
            let cur_top = rbase + self_nregs;
            if peak_top > cur_top { jit_clear_regs(es, cur_top, peak_top); }
            es.jit_sp = cur_top;
            if how == JIT_SERVED_THREW {
                let threw_bc = es.jit_bc[jpc] as i64;
                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, threw_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_EXC, PV_UNDEF, threw_bc;
            }
            if how == JIT_SERVED_STALE { continue; }
        }
        if !want_call && turns > 0 && rfp == 0 && jpc != start_jpc {
            let op3 = es.jit_ops[jpc] & 255;
            if (op3 >= 89 && op3 <= 92) || op3 == 154 || (op3 <= 42 && op3 != 19 && op3 != 21 && op3 != 23 && !(op3 >= 26 && op3 <= 31) && op3 != 34) {
                continue;
            }
        }

        // Check periodic loop GC / speculative call inlining / retired-frame pause when turns ran out.
        if turns <= 0 {
            turns = JIT_LOOP_TURNS;
            if (jf.flags & JF_INLINED_TRIED) == 0 && rfp == 0 && es.page_trap < 0 && cur_world_key >= 0 &&
               rbase + self_nregs == es.jit_sp {
                var active_below = false;
                for fi2 in es.jit_fp {
                    if (es.jit_frames[fi2].fn_id as i64) == fn_id { active_below = true; break; }
                }
                if !active_below {
                    es.jit_fns[fn_id].flags = es.jit_fns[fn_id].flags | JF_INLINED_TRIED;
                    jf.flags = es.jit_fns[fn_id].flags;
                    let new_nregs = jit_try_inline_fn(es, fn_id, cur_world, cur_world_key, cur_is_pre);
                    if new_nregs > self_nregs {
                        jit_ensure_regs(es, rbase + new_nregs);
                        for rk in self_nregs..new_nregs { es.jit_regs[rbase + rk] = PV_UNDEF; }
                        es.jit_fns[fn_id].nregs = new_nregs as i16;
                        jf = es.jit_fns[fn_id];
                        self_nregs = new_nregs;
                        es.jit_sp = rbase + new_nregs;
                        if fn_id == init_fn_id && es.jit_fp == base_jfp { init_top = init_rbase + new_nregs; }
                        prefer_call = false;
                    }
                }
            }
            if es.gc_retired >= RETIRED_FRAME_LIMIT && can_pause && cur_osr_env >= 0 && es.jit_fp == base_jfp && rfp == 0 && jhp == base_jhp {
                let bc_out = es.jit_bc[jpc] as i64;
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_MID, PV_UNDEF, bc_out;
            }
            if !es.gc_host && !es.loading_prelude && es.gc_floor > 0 {
                if limit == 0 { limit = task_limit(es); }
                else if gc_weight(es) >= limit || limbs_due(es) {
                    let sfp = jit_sync_frames(es, fn_id, jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    limit = gc_task(es, before);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                }
            }
            continue;
        }

        if limbs_due(es) {
            if !es.gc_host && !es.loading_prelude && es.gc_floor > 0 {
                let sfp = jit_sync_frames(es, fn_id, jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                limit = gc_task(es, before);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
            } else { limbs_seen(es); }
        }

        // Dispatch the single slow/external instruction that exited jit_run_hot!
        let w = es.jit_ops[jpc];
        let cur_jpc = jpc;
        let cur_bc = es.jit_bc[cur_jpc] as i64;
        jpc += 1;
        let op = w & 255;
        let a = ((w >> 8) & 255) as! i64;
        let b = ((w >> 16) & 255) as! i64;
        let c = ((w >> 24) & 255) as! i64;
        let aux = ((w >> 32) as! i32) as i64;

        match op {
            0 => {},
            1 => { es.jit_regs[rbase + a] = es.jit_regs[rbase + b]; },
            2 => { es.jit_regs[rbase + a] = es.jit_consts[aux]; },
            3 => { // JOP_ADD_RR slow
                let ua = es.jit_regs[rbase + b];
                let ub = es.jit_regs[rbase + c];
                if ua >= PV_TAG && ub >= PV_TAG {
                    let ka = (ua >> 32) & 0xFFFF;
                    let kb = (ub >> 32) & 0xFFFF;
                    if ka == VK_STR && kb == VK_STR {
                        let sa: i64 = pv_r(ua);
                        let sb: i64 = pv_r(ub);
                        if es.strs[sa].len == 0 { es.jit_regs[rbase + a] = ub; continue; }
                        if es.strs[sb].len == 0 { es.jit_regs[rbase + a] = ua; continue; }
                        // Text that is too long is for op_add, which throws.
                        let id = str_concat(es, sa, sb);
                        if id >= 0 { es.jit_regs[rbase + a] = pv_tag(VK_STR, id as i32); continue; }
                    }
                    if ka == VK_BIG && kb == VK_BIG {
                        es.jit_regs[rbase + a] = val_pack(big_add(es, pv_r(ua), pv_r(ub), false));
                        continue;
                    }
                } else if ua >= PV_TAG && ((ua >> 32) & 0xFFFF) == VK_STR && ub < PV_TAG {
                    let id = str_concat_num(es, pv_r(ua), binary::f64_of_bits(ub));
                    if id >= 0 { es.jit_regs[rbase + a] = pv_tag(VK_STR, id as i32); continue; }
                } else if ua < PV_TAG && ub >= PV_TAG && ((ub >> 32) & 0xFFFF) == VK_STR {
                    let sa = number_text(es, binary::f64_of_bits(ua), es.gc_floor != 0);
                    let id = str_concat(es, sa, pv_r(ub));
                    if id >= 0 { es.jit_regs[rbase + a] = pv_tag(VK_STR, id as i32); continue; }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_add(es, val_unpack(ua), val_unpack(ub));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
            },
            4 => { // JOP_ADD_RI slow
                let ux = es.jit_regs[rbase + b];
                if ux >= PV_TAG && ((ux >> 32) & 0xFFFF) == VK_STR {
                    let kf = es.jit_f64s[aux];
                    var id: i64 = -1;
                    if c == 1 {
                        let sk = number_text(es, kf, es.gc_floor != 0);
                        id = str_concat(es, sk, pv_r(ux));
                    } else { id = str_concat_num(es, pv_r(ux), kf); }
                    if id >= 0 { es.jit_regs[rbase + a] = pv_tag(VK_STR, id as i32); continue; }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let x = val_unpack(ux);
                let k = v_num(es.jit_f64s[aux]);
                let res, ok = op_add(es, if c == 1 { k } else { x }, if c == 1 { x } else { k });
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
            },
            5, 7, 9, 11, 13, 15, 17, 19, 21, 23 => { // Binary RR slow
                let ua = es.jit_regs[rbase + b];
                let ub = es.jit_regs[rbase + c];
                if op == 11 && ua < PV_TAG && ub < PV_TAG {
                    let ia = f64_to_pos_uint52(binary::f64_of_bits(ua));
                    let ib = f64_to_pos_uint52(binary::f64_of_bits(ub));
                    if ia >= 0 && ib > 0 { es.jit_regs[rbase + a] = val_pack_num((ia % ib) as f64); continue; }
                    es.jit_regs[rbase + a] = val_pack_num(fmod(binary::f64_of_bits(ua), binary::f64_of_bits(ub)));
                    continue;
                }
                if ua < PV_TAG && ub < PV_TAG && op >= 13 {
                    let fa = binary::f64_of_bits(ua); let fb = binary::f64_of_bits(ub);
                    var r: i64 = 0;
                    if op == 13 { r = to_int32(fa) & to_int32(fb); }
                    else if op == 15 { r = to_int32(fa) | to_int32(fb); }
                    else if op == 17 { r = to_int32(fa) ^ to_int32(fb); }
                    else if op == 19 { r = ((to_int32(fa) << (to_uint32(fb) & 31)) as! i32) as i64; }
                    else if op == 21 { r = to_int32(fa) >> (to_uint32(fb) & 31); }
                    else { es.jit_regs[rbase + a] = val_pack_num((to_uint32(fa) >> (to_uint32(fb) & 31)) as f64); continue; }
                    es.jit_regs[rbase + a] = val_pack_num(r as f64);
                    continue;
                }
                var bop = OP_SUB;
                if op == 7 { bop = OP_MUL; } else if op == 9 { bop = OP_DIV; }
                else if op == 11 { bop = OP_MOD; } else if op == 13 { bop = OP_BAND; }
                else if op == 15 { bop = OP_BOR; } else if op == 17 { bop = OP_BXOR; }
                else if op == 19 { bop = OP_SHL; } else if op == 21 { bop = OP_SAR; }
                else if op == 23 { bop = OP_SHR; }
                if pv_k(ua) == VK_BIG && pv_k(ub) == VK_BIG {
                    let res, ok = big_try(es, bop, pv_r(ua), pv_r(ub));
                    if ok { es.jit_regs[rbase + a] = val_pack(res); continue; }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_arith(es, bop, val_unpack(ua), val_unpack(ub));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
            },
            6, 8, 10, 12, 14, 16, 18, 20, 22, 24 => { // Binary RI slow
                let ua = es.jit_regs[rbase + b];
                if op == 12 && ua < PV_TAG {
                    let k = es.jit_f64s[aux];
                    let ia = f64_to_pos_uint52(binary::f64_of_bits(ua));
                    let ib = f64_to_pos_uint52(k);
                    if ia >= 0 && ib > 0 { es.jit_regs[rbase + a] = val_pack_num((ia % ib) as f64); continue; }
                    es.jit_regs[rbase + a] = val_pack_num(fmod(binary::f64_of_bits(ua), k));
                    continue;
                }
                let is_bit = op >= 14;
                let rhs = if is_bit { v_int(aux) } else { v_num(es.jit_f64s[aux]) };
                var bop = OP_SUB;
                if op == 8 { bop = OP_MUL; } else if op == 10 { bop = OP_DIV; }
                else if op == 12 { bop = OP_MOD; } else if op == 14 { bop = OP_BAND; }
                else if op == 16 { bop = OP_BOR; } else if op == 18 { bop = OP_BXOR; }
                else if op == 20 { bop = OP_SHL; } else if op == 22 { bop = OP_SAR; }
                else if op == 24 { bop = OP_SHR; }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_arith(es, bop, val_unpack(ua), rhs);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
            },
            25 => { // JOP_NEG slow
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let n, ok = to_numeric(es, val_unpack(es.jit_regs[rbase + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if n.k == VK_BIG { es.jit_regs[rbase + a] = val_pack(big_negate(es, n.r)); }
                else { es.jit_regs[rbase + a] = val_pack_num(-n.n); }
            },
            26 => { // JOP_PLUS
                let ua = es.jit_regs[rbase + b];
                if ua < PV_TAG { es.jit_regs[rbase + a] = ua; }
                else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let n, ok = to_number(es, val_unpack(ua));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack_num(n);
                }
            },
            27 => { // JOP_NOT
                es.jit_regs[rbase + a] = if leaf_truthy_u(es, es.jit_regs[rbase + b]) { PV_FALSE } else { PV_TRUE };
            },
            28 => { // JOP_BNOT
                let ua = es.jit_regs[rbase + b];
                if ua < PV_TAG {
                    es.jit_regs[rbase + a] = val_pack_num(((~to_int32(binary::f64_of_bits(ua))) as! i32) as f64);
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let n, ok = to_numeric(es, val_unpack(ua));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    if n.k == VK_BIG { es.jit_regs[rbase + a] = val_pack(big_not(es, n.r)); }
                    else { es.jit_regs[rbase + a] = val_pack_num(((~to_int32(n.n)) as! i32) as f64); }
                }
            },
            29 => { // JOP_TYPEOF
                es.jit_regs[rbase + a] = pv_tag(VK_STR, typeof_atom(es, val_unpack(es.jit_regs[rbase + b])) as i32);
            },
            30 => { // JOP_TO_STR
                let ua = es.jit_regs[rbase + b];
                if ua >= PV_TAG && ((ua >> 32) & 0xFFFF) == VK_STR { es.jit_regs[rbase + a] = ua; }
                else if ua < PV_TAG { es.jit_regs[rbase + a] = pv_tag(VK_STR, number_text(es, binary::f64_of_bits(ua), es.gc_floor != 0) as i32); }
                else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let s, ok = js_conversion_text(es, val_unpack(ua));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = pv_tag(VK_STR, s as i32);
                }
            },
            31 => { // JOP_TO_NUM
                let ua = es.jit_regs[rbase + b];
                if ua < PV_TAG || ((ua >> 32) & 0xFFFF) == VK_BIG { es.jit_regs[rbase + a] = ua; }
                else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let n, ok = to_numeric(es, val_unpack(ua));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(n);
                }
            },
            32, 33 => { // JOP_INC / JOP_DEC slow
                let ua = es.jit_regs[rbase + b];
                let sub = op == 33;
                if ((ua >> 32) & 0xFFFF) == VK_BIG {
                    es.jit_regs[rbase + a] = val_pack(big_add(es, pv_r(ua), BIG_ONE, sub));
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let n, ok = to_numeric(es, val_unpack(ua));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    if n.k == VK_BIG { es.jit_regs[rbase + a] = val_pack(big_add(es, n.r, BIG_ONE, sub)); }
                    else { es.jit_regs[rbase + a] = val_pack_num(if sub { n.n - 1.0 } else { n.n + 1.0 }); }
                }
            },
            34 => { // JOP_CMP_RR
                let ua = es.jit_regs[rbase + b];
                let ub = es.jit_regs[rbase + c];
                if aux == OP_SEQ { es.jit_regs[rbase + a] = if jit_seq_u(es, ua, ub) { PV_TRUE } else { PV_FALSE }; }
                else if aux == OP_SNE { es.jit_regs[rbase + a] = if jit_seq_u(es, ua, ub) { PV_FALSE } else { PV_TRUE }; }
                else if ua < PV_TAG && ub < PV_TAG && aux >= OP_LT && aux <= OP_GE {
                    let x = binary::f64_of_bits(ua); let y = binary::f64_of_bits(ub);
                    let res = if aux == OP_LT { x < y } else if aux == OP_LE { x <= y } else if aux == OP_GT { x > y } else { x >= y };
                    es.jit_regs[rbase + a] = if res { PV_TRUE } else { PV_FALSE };
                } else if ua >= PV_TAG && ub >= PV_TAG && ((ua >> 32) & 0xFFFF) == VK_STR && ((ub >> 32) & 0xFFFF) == VK_STR && aux >= OP_LT && aux <= OP_GE {
                    let sa = es.strs[pv_r(ua)];
                    let sb = es.strs[pv_r(ub)];
                    let m = min(sa.len, sb.len);
                    var cmp: i64 = 0;
                    for k in m {
                        let ca = es.units[sa.start + k];
                        let cb = es.units[sb.start + k];
                        if ca != cb { cmp = if ca < cb { -1 } else { 1 }; break; }
                    }
                    if cmp == 0 { cmp = if sa.len < sb.len { -1 } else if sa.len > sb.len { 1 } else { 0 }; }
                    let res = if aux == OP_LT { cmp < 0 } else if aux == OP_LE { cmp <= 0 } else if aux == OP_GT { cmp > 0 } else { cmp >= 0 };
                    es.jit_regs[rbase + a] = if res { PV_TRUE } else { PV_FALSE };
                } else if aux == OP_EQ || aux == OP_NE {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = loose_eq(es, val_unpack(ua), val_unpack(ub));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = if (if aux == OP_EQ { r } else { !r }) { PV_TRUE } else { PV_FALSE };
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = op_compare(es, aux, val_unpack(ua), val_unpack(ub));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(r);
                }
            },
            35, 36, 37, 38 => { // JOP_LT/LE/GT/GE_RR_JF slow
                let cop = if op == 35 { OP_LT } else if op == 36 { OP_LE } else if op == 37 { OP_GT } else { OP_GE };
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let r, ok = op_compare(es, cop, val_unpack(es.jit_regs[rbase + a]), val_unpack(es.jit_regs[rbase + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if !truthy(es, r) { jpc = aux; }
            },
            39, 40, 41, 42, 154 => { // JOP_LT/LE/GT/GE_RI_JF slow, and the first half of JOP_RANGE_JF
                let cop = if op == 39 { OP_LT } else if op == 40 { OP_LE } else if op == 41 { OP_GT } else { OP_GE };
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let r, ok = op_compare(es, cop, val_unpack(es.jit_regs[rbase + a]), v_num(es.jit_f64s[f64_base + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if !truthy(es, r) { jpc = aux; }
            },
            43 => { if !jit_seq_u(es, es.jit_regs[rbase + a], es.jit_regs[rbase + b]) { jpc = aux; } },
            44 => { if jit_seq_u(es, es.jit_regs[rbase + a], es.jit_regs[rbase + b]) { jpc = aux; } },
            45, 46 => {
                let ua = es.jit_regs[rbase + a]; let uk = es.jit_consts[const_base + b];
                var same = false;
                if c == 0 { same = jit_seq_u(es, ua, uk); }
                else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = loose_eq(es, val_unpack(ua), val_unpack(uk));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    same = r;
                }
                if same != (op == 45) { jpc = aux; }
            },
            47 => { // JOP_LT_LEN_JF slow
                let u1 = es.jit_regs[rbase + a];
                let u2 = es.jit_regs[rbase + b];
                if u1 < PV_TAG && u2 >= PV_TAG && ((u2 >> 32) & 0xFFFF) == VK_OBJ {
                    let o2: i64 = pv_r(u2);
                    let cls2 = es.objs[o2].cls;
                    if cls2 == OC_HOST {
                        let tlen = typed_plain_length(es, o2, cur_jpc);
                        if tlen >= 0 {
                            jit_note_typed_length(es, o2, cur_is_pre);
                            if !(binary::f64_of_bits(u1) < (tlen as f64)) { jpc = aux; }
                            continue;
                        }
                    } else if world_off(cur_world) == 0 && (cls2 == OC_PROXY || (cls2 == OC_ARGUMENTS && es.objs[o2].d == 1)) {
                        let items = scan_items(es, o2);
                        if items >= 0 {
                            if !(binary::f64_of_bits(u1) < ((es.objs[items].el_len as i64) as f64)) { jpc = aux; }
                            continue;
                        }
                    }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let lv, ok1 = get(es, val_unpack(u2), A_LENGTH);
                if !ok1 { jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env); if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                let r, ok2 = op_compare(es, OP_LT, val_unpack(u1), lv);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok2 { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if !truthy(es, r) { jpc = aux; }
            },
            48 => {
                if a == 0 && aux < cur_jpc { turns -= 1; }
                jpc = aux;
            },
            49 => { if !leaf_truthy_u(es, es.jit_regs[rbase + a]) { jpc = aux; } },
            50 => {
                if leaf_truthy_u(es, es.jit_regs[rbase + a]) {
                    if aux < cur_jpc { turns -= 1; }
                    jpc = aux;
                }
            },
            51 => {
                let u = es.jit_regs[rbase + a];
                if u != PV_UNDEF && u != PV_NULL { jpc = aux; }
            },
            52 => { // JOP_STEP_INC fallback
                let u = es.jit_regs[rbase + a];
                if u < PV_TAG {
                    es.jit_regs[rbase + a] = val_pack_num(binary::f64_of_bits(u) + 1.0);
                    if aux < cur_jpc { turns -= 1; }
                    jpc = aux;
                }
            },
            53 => { // JOP_STEP_DEC
                let u = es.jit_regs[rbase + a];
                if u < PV_TAG {
                    es.jit_regs[rbase + a] = val_pack_num(binary::f64_of_bits(u) - 1.0);
                    if aux < cur_jpc { turns -= 1; }
                    jpc = aux;
                }
            },
            54, 55, 56, 57 => { // Fused INC_LT/LE fallback (e.g. when kept_any, rfp > 0, or live NodeList proxy)
                let ui = es.jit_regs[rbase + a];
                if ui < PV_TAG {
                    let ni = binary::f64_of_bits(ui) + 1.0;
                    es.jit_regs[rbase + a] = val_pack_num(ni);
                    turns -= 1;
                    if op == 56 && world_off(cur_world) == 0 {
                        let ua = es.jit_regs[rbase + b];
                        if ua >= PV_TAG && ((ua >> 32) & 0xFFFF) == VK_OBJ {
                            let ao: i64 = pv_r(ua);
                            let acls = es.objs[ao].cls;
                            if acls == OC_PROXY || (acls == OC_ARGUMENTS && es.objs[ao].d == 1) {
                                let items = scan_items(es, ao);
                                if items >= 0 && ni < ((es.objs[items].el_len as i64) as f64) {
                                    jpc = aux + 1;
                                    continue;
                                }
                            }
                        }
                    }
                    jpc = aux;
                }
            },
            58 => { // JOP_ADD_LE_RR_JMP slow
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_add(es, val_unpack(es.jit_regs[rbase + a]), val_unpack(es.jit_regs[rbase + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
                jpc = aux;
            },
            59 => { // JOP_GET_PROP_IC miss
                let ou = es.jit_regs[rbase + b];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o: i64 = pv_r(ou);
                    let cls = es.objs[o].cls;
                    let ic = es.jit_ic[aux];
                    let lv59 = jit_lver(es, cur_is_pre);
                    if cls == OC_NODE && world_off(cur_world) == 0 &&
                       (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) &&
                       ic.kind == 19 && ic.ver == lv59 && ic.obj == es.objs[o].proto &&
                       (es.objs[o].b <= 0 || (es.objs[o].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(ic.key as i64)))) &&
                       ((es.objs[o].absent & key_bit(ic.key as i64)) != 0 || ((es.objs[o].seed_idx < 0 || es.objs[o].seed_idx == (SEED_KEPT as i32)) && (es.objs[o].count == 0 || (es.objs[o].count <= 24 && jit_not_shadowed(es.props[..], es.objs[o].first as i64, ic.key))))) {
                        let hres, hok = jit_call_host_leaf(es, ic.off as i64, ou, PV_UNDEF, PV_UNDEF, -1, 0, cur_world, ic.prop as i64);
                        if hok { es.jit_regs[rbase + a] = hres; continue; }
                    } else if (cls == OC_PROXY || (cls == OC_ARGUMENTS && es.objs[o].d == 1)) &&
                              (ic.key as i64) == A_LENGTH && world_off(cur_world) == 0 {
                        let items = scan_items(es, o);
                        if items >= 0 { es.jit_regs[rbase + a] = val_pack_num((es.objs[items].el_len as i64) as f64); continue; }
                        if cls == OC_PROXY && !es.kept_any {
                            let sv, known = host_style_get(es, o, ic.key as i64);
                            if known { es.jit_regs[rbase + a] = val_pack(sv); continue; }
                        }
                    } else if cls == OC_PROXY && world_off(cur_world) == 0 && !es.kept_any && !key_is_sym(ic.key as i64) {
                        let sv, known = host_style_get(es, o, ic.key as i64);
                        if known { es.jit_regs[rbase + a] = val_pack(sv); continue; }
                    } else if (cls == OC_MAP || cls == OC_SET) &&
                              (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) &&
                              ((es.objs[o].absent & key_bit(ic.key as i64)) != 0 || (es.objs[o].count == 0 && es.objs[o].seed_idx < 0)) {
                        if ic.kind == 11 && ic.ver == lv59 && ic.obj == es.objs[o].proto &&
                           es.objs[ic.prop].cls == OC_NATIVE &&
                           ((cls == OC_MAP && es.objs[ic.prop].a == 806) || (cls == OC_SET && es.objs[ic.prop].a == 825)) {
                            es.jit_regs[rbase + a] = val_pack_num(es.maptabs[es.objs[o].a].size as f64);
                            continue;
                        }
                    } else if cls == OC_REGEXP && ic.kind == 11 && ic.ver == lv59 && ic.obj == es.objs[o].proto &&
                              jit_getter_cls_ok(es.objs[..], es.props[..], o, ic, -2, lv59) &&
                              es.objs[ic.prop].cls == OC_NATIVE {
                        let rg_u, rg_ok = jit_regexp_getter_u(es, o, es.objs[ic.prop].a);
                        if rg_ok { es.jit_regs[rbase + a] = rg_u; continue; }
                    }
                }
                let v, hit = jit_get_prop_fill(es, ou, aux, cur_world, cur_is_pre);
                if hit { es.jit_regs[rbase + a] = v; }
                else {
                    if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                        let o: i64 = pv_r(ou);
                        let ic2 = es.jit_ic[aux];
                        let lv2 = jit_lver(es, cur_is_pre);
                        if es.objs[o].cls == OC_REGEXP && ic2.kind == 11 && ic2.ver == lv2 && ic2.obj == es.objs[o].proto &&
                           jit_getter_cls_ok(es.objs[..], es.props[..], o, ic2, -2, lv2) &&
                           es.objs[ic2.prop].cls == OC_NATIVE {
                            let rg_u, rg_ok = jit_regexp_getter_u(es, o, es.objs[ic2.prop].a);
                            if rg_ok { es.jit_regs[rbase + a] = rg_u; continue; }
                        }
                        if world_off(cur_world) == 0 && es.objs[o].cls == OC_NODE && ic2.kind == 19 && ic2.ver == lv2 && ic2.obj == es.objs[o].proto &&
                           (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) &&
                           (es.objs[o].b <= 0 || (es.objs[o].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(ic2.key as i64)))) &&
                           ((es.objs[o].absent & key_bit(ic2.key as i64)) != 0 || ((es.objs[o].seed_idx < 0 || es.objs[o].seed_idx == (SEED_KEPT as i32)) && (es.objs[o].count == 0 || (es.objs[o].count <= 24 && jit_not_shadowed(es.props[..], es.objs[o].first as i64, ic2.key))))) {
                            let hres, hok = jit_call_host_leaf(es, ic2.off as i64, ou, PV_UNDEF, PV_UNDEF, -1, 0, cur_world, ic2.prop as i64);
                            if hok { es.jit_regs[rbase + a] = hres; continue; }
                        }
                        if rfp == 0 {
                            var gf: i64 = -1;
                            let iso_r59: i32 = if world_off(cur_world) == 0 { -2 } else if !es.node_proto_mutated { world_realm(cur_world) as i32 } else { -1 };
                            if ic2.kind == 11 && ic2.ver == lv2 && ic2.obj >= 0 && ic2.obj == es.objs[o].proto &&
                               jit_getter_cls_ok(es.objs[..], es.props[..], o, ic2, iso_r59, lv2) {
                                gf = ic2.prop as i64;
                            } else if es.objs[o].cls == OC_PLAIN && (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) {
                                let op_p = own_prop(es, o, ic2.key as i64);
                                if op_p >= 0 && (es.props[op_p].flags & PF_ACCESSOR) != 0 {
                                    let acc_i: i64 = pv_r(es.props[op_p].v);
                                    if acc_i >= 0 && acc_i < es.accessors.len {
                                        gf = es.accessors[acc_i].getter as i64;
                                        if gf < 0 { es.jit_regs[rbase + a] = PV_UNDEF; continue; }
                                    }
                                }
                            }
                            if gf >= 0 && es.objs[gf].cls == OC_FUNC {
                                let cfn_id = jit_get_fn_for_call(es, gf);
                                if cfn_id >= 0 && es.fp + (es.jit_fp - base_jfp) + 1 < MAX_JS_FRAMES {
                                    let cfn = es.jit_fns[cfn_id];
                                    let cflags: i64 = cfn.flags;
                                    let fw = fn_world(es.objs[gf].pv);
                                    var c_outer = es.objs[gf].b;
                                    if c_outer <= -2 {
                                        c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                        es.objs[gf].b = c_outer;
                                    }
                                    let fr = JFrame {
                                        fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                        dst_reg: a as i16, argc: cur_argc as i16,
                                        fobj: cur_fobj as i32, world: cur_world as i32,
                                        outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                        osr_base: cur_osr_base as i32, this_u: cur_this_u,
                                    };
                                    if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                                    else { es.jit_frames.push(fr); }
                                    es.jit_fp += 1;
                                    let child_rbase = es.jit_sp;
                                    let cnregs: i64 = cfn.nregs;
                                    jit_ensure_regs(es, child_rbase + cnregs);
                                    es.jit_sp = child_rbase + cnregs;
                                    let cnslots: i64 = cfn.nslots;
                                    for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                                    if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                        c_outer = jit_init_own_env(es, gf, fw, cfn, c_outer, ou, PV_UNDEF, 0, child_rbase, -1, -1, PV_UNDEF, PV_UNDEF);
                                    } else {
                                        if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                            if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = ou; }
                                            let ctm = es.tmpls[cfn.tmpl];
                                            if ctm.home_slot >= 0 && es.objs[gf].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[gf].c as i32); }
                                            if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, gf as i32); }
                                            if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, gf, fw, cfn.tmpl as i64, 0, -1, -1, PV_UNDEF, PV_UNDEF); }
                                        }
                                        if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, gf as i32); }
                                        if (cflags & (JF_HAS_REST as i64)) != 0 {
                                            let rm = es.jit_ic[cfn.ic_len];
                                            es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, 0, -1, -1, PV_UNDEF, PV_UNDEF);
                                        }
                                    }
                                    fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                                    cur_fobj = gf; cur_world = fw; cur_outer_env = c_outer;
                                    cur_this_u = ou; cur_argc = 0; cur_osr_env = -1; cur_osr_base = 0;
                                    continue;
                                }
                            }
                        }
                    }
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[aux].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(r);
                }
            },
            60 => { // JOP_GET_PROP_IC_JF miss
                let ou = es.jit_regs[rbase + a];
                let ic_idx = ic_base + b;
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o: i64 = pv_r(ou);
                    let cls = es.objs[o].cls;
                    let ic = es.jit_ic[ic_idx];
                    let lv60 = jit_lver(es, cur_is_pre);
                    if cls == OC_NODE && world_off(cur_world) == 0 && ic.kind == 19 && ic.ver == lv60 &&
                       ic.obj == es.objs[o].proto &&
                       (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) &&
                       (es.objs[o].b <= 0 || (es.objs[o].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(ic.key as i64)))) &&
                       ((es.objs[o].absent & key_bit(ic.key as i64)) != 0 || ((es.objs[o].seed_idx < 0 || es.objs[o].seed_idx == (SEED_KEPT as i32)) && (es.objs[o].count == 0 || (es.objs[o].count <= 24 && jit_not_shadowed(es.props[..], es.objs[o].first as i64, ic.key))))) {
                        let hres, hok = jit_call_host_leaf(es, ic.off as i64, ou, PV_UNDEF, PV_UNDEF, -1, 0, cur_world, ic.prop as i64);
                        if hok { if !leaf_truthy_u(es, hres) { jpc = aux; } continue; }
                    } else if cls == OC_PROXY && world_off(cur_world) == 0 && !es.kept_any && !key_is_sym(ic.key as i64) {
                        let sv, known = host_style_get(es, o, ic.key as i64);
                        if known { if !leaf_truthy_u(es, val_pack(sv)) { jpc = aux; } continue; }
                    } else if (cls == OC_MAP || cls == OC_SET) &&
                              (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) &&
                              ((es.objs[o].absent & key_bit(ic.key as i64)) != 0 || (es.objs[o].count == 0 && es.objs[o].seed_idx < 0)) {
                        if ic.kind == 11 && ic.ver == lv60 && ic.obj == es.objs[o].proto &&
                           es.objs[ic.prop].cls == OC_NATIVE &&
                           ((cls == OC_MAP && es.objs[ic.prop].a == 806) || (cls == OC_SET && es.objs[ic.prop].a == 825)) {
                            if es.maptabs[es.objs[o].a].size == 0 { jpc = aux; }
                            continue;
                        }
                    } else if cls == OC_REGEXP && ic.kind == 11 && ic.ver == lv60 && ic.obj == es.objs[o].proto &&
                              jit_getter_cls_ok(es.objs[..], es.props[..], o, ic, -2, lv60) &&
                              es.objs[ic.prop].cls == OC_NATIVE {
                        let rg_u, rg_ok = jit_regexp_getter_u(es, o, es.objs[ic.prop].a);
                        if rg_ok { if !leaf_truthy_u(es, rg_u) { jpc = aux; } continue; }
                    }
                }
                let v, hit = jit_get_prop_fill(es, ou, ic_idx, cur_world, cur_is_pre);
                if hit {
                    if !leaf_truthy_u(es, v) { jpc = aux; }
                } else {
                    if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                        let o: i64 = pv_r(ou);
                        let ic2 = es.jit_ic[ic_idx];
                        let lv60b = jit_lver(es, cur_is_pre);
                        if es.objs[o].cls == OC_REGEXP && ic2.kind == 11 && ic2.ver == lv60b && ic2.obj == es.objs[o].proto &&
                           jit_getter_cls_ok(es.objs[..], es.props[..], o, ic2, -2, lv60b) &&
                           es.objs[ic2.prop].cls == OC_NATIVE {
                            let rg_u, rg_ok = jit_regexp_getter_u(es, o, es.objs[ic2.prop].a);
                            if rg_ok { if !leaf_truthy_u(es, rg_u) { jpc = aux; } continue; }
                        }
                    }
                    if world_off(cur_world) == 0 && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                        let o: i64 = pv_r(ou);
                        let ic2 = es.jit_ic[ic_idx];
                        if es.objs[o].cls == OC_NODE && ic2.kind == 19 && ic2.ver == jit_lver(es, cur_is_pre) && ic2.obj == es.objs[o].proto &&
                           (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) &&
                           (es.objs[o].b <= 0 || (es.objs[o].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(ic2.key as i64)))) &&
                           ((es.objs[o].absent & key_bit(ic2.key as i64)) != 0 || ((es.objs[o].seed_idx < 0 || es.objs[o].seed_idx == (SEED_KEPT as i32)) && (es.objs[o].count == 0 || (es.objs[o].count <= 24 && jit_not_shadowed(es.props[..], es.objs[o].first as i64, ic2.key))))) {
                            let hres, hok = jit_call_host_leaf(es, ic2.off as i64, ou, PV_UNDEF, PV_UNDEF, -1, 0, cur_world, ic2.prop as i64);
                            if hok { if !leaf_truthy_u(es, hres) { jpc = aux; } continue; }
                        }
                    }
                    if jit_split_test(es, cur_jpc, ic_idx, ou, jit_lver(es, cur_is_pre)) { jpc = cur_jpc; continue; }
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[ic_idx].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    // The getter can have run this code too, and split the test.
                    jpc = if truthy(es, r) { cur_jpc + 2 } else { aux };
                }
            },
            61 => { // JOP_PROP_SEQ_JF miss
                let ou = es.jit_regs[rbase + a];
                let ic_idx = ic_base + b;
                let cv = es.jit_consts[const_base + c];
                let v, hit = jit_get_prop_fill(es, ou, ic_idx, cur_world, cur_is_pre);
                if hit {
                    if !jit_seq_u(es, v, cv) { jpc = aux; }
                } else {
                    if jit_split_test(es, cur_jpc, ic_idx, ou, jit_lver(es, cur_is_pre)) { jpc = cur_jpc; continue; }
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[ic_idx].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    jpc = if jit_seq_u(es, val_pack(r), cv) { cur_jpc + 2 } else { aux };
                }
            },
            62 => { // JOP_SET_PROP_IC miss (+ constructor/field-init burst!)
                let ou = es.jit_regs[rbase + a];
                let vu = es.jit_regs[rbase + b];
                if world_off(cur_world) == 0 && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o: i64 = pv_r(ou);
                    if es.objs[o].cls == OC_NODE && es.objs[o].b <= 0 &&
                       (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) &&
                       ((es.objs[o].absent & key_bit(es.jit_ic[aux].key as i64)) != 0 || ((es.objs[o].seed_idx < 0 || es.objs[o].seed_idx == (SEED_KEPT as i32)) && (es.objs[o].count == 0 || (es.objs[o].count <= 24 && jit_not_shadowed(es.props[..], es.objs[o].first as i64, es.jit_ic[aux].key))))) {
                        let ic = es.jit_ic[aux];
                        let lver = jit_lver(es, cur_is_pre);
                        var hl_op: i64 = -1;
                        var hl_f: i64 = -1;
                        if ic.kind == 20 && ic.ver == lver && ic.obj == es.objs[o].proto {
                            hl_op = ic.off as i64;
                            hl_f = ic.prop as i64;
                        } else {
                            let proto: i64 = es.objs[o].proto;
                            if proto >= 0 {
                                let pp, sure = jit_proto_find(es, proto, ic.key as i64, cur_is_pre);
                                if sure && pp >= 0 && (es.props[pp].flags & PF_ACCESSOR) != 0 {
                                    let setter: i64 = es.accessors[pv_r(es.props[pp].v)].setter;
                                    if setter >= 0 && es.objs[setter].cls == OC_FUNC {
                                        let st = es.objs[setter].a;
                                        if st >= 0 && st < es.tmpl_tier.len && es.tmpl_tier[st] < -1 {
                                            hl_op = (-es.tmpl_tier[st] as i64) - 2;
                                            hl_f = setter;
                                            es.jit_ic[aux].ver = lver;
                                            es.jit_ic[aux].obj = proto as i32;
                                            es.jit_ic[aux].prop = setter as i32;
                                            es.jit_ic[aux].off = hl_op as i32;
                                            es.jit_ic[aux].gc_gen = -1;
                                            es.jit_ic[aux].kind = 20;
                                        }
                                    }
                                }
                            }
                        }
                        if hl_op >= 0 {
                            let _, hok = jit_call_host_leaf(es, hl_op, ou, vu, PV_UNDEF, -1, 1, cur_world, hl_f);
                            if hok { continue; }
                        }
                    }
                }
                if !jit_set_prop_fill(es, ou, vu, aux, cur_is_pre, world_off(cur_world) == 0) {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    es.set_failed = false;
                    var ok = set(es, val_unpack(ou), es.jit_ic[aux].key as i64, val_unpack(vu));
                    if ok && es.set_failed { ok = set_failure(es, es.fp - 1); }
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                } else {
                    let obj_proto = intrinsic_in(es, world_realm(cur_world), P_OBJECT);
                    let arr_proto = intrinsic_in(es, world_realm(cur_world), P_ARRAY);
                    let burst_gc = es.jit_gc_gen as i32;
                    let burst_no_trap = true;
                    let burst_iso_realm: i32 = if world_off(cur_world) == 0 { -2 } else if !es.node_proto_mutated { world_realm(cur_world) as i32 } else { -1 };
                    loop {
                        if jpc >= es.jit_ops.len { break; }
                        let nw = es.jit_ops[jpc];
                        let nop = nw & 255;
                        if nop == 62 {
                            let na = ((nw >> 8) & 255) as! i64;
                            let nb = ((nw >> 16) & 255) as! i64;
                            let naux = ((nw >> 32) as! i32) as i64;
                            if !jit_set_prop_fill(es, es.jit_regs[rbase + na], es.jit_regs[rbase + nb], naux, cur_is_pre, world_off(cur_world) == 0) { break; }
                            jpc += 1;
                            continue;
                        }
                        if nop >= 72 && nop <= 75 {
                            let na = ((nw >> 8) & 255) as! i64;
                            let nb = ((nw >> 16) & 255) as! i64;
                            let nc = ((nw >> 24) & 255) as! i64;
                            let naux = ((nw >> 32) as! i32) as i64;
                            if nop == 72 { es.jit_regs[rbase + na] = pv_tag(VK_OBJ, obj_new_in(es, world_realm(cur_world), obj_proto, OC_PLAIN) as i32); }
                            else if nop == 73 { es.jit_regs[rbase + na] = pv_tag(VK_OBJ, obj_new_in(es, world_realm(cur_world), arr_proto, OC_ARRAY) as i32); }
                            else if nop == 74 {
                                let o: i64 = pv_r(es.jit_regs[rbase + na]);
                                let bvu = es.jit_regs[rbase + nb];
                                if es.objs[o].cls == OC_PLAIN {
                                    if (nc == 1 || es.objs[o].count == 0) && es.objs[o].seed_idx == -1 { add_prop(es, o, naux, val_unpack(bvu), PF_DEFAULT); }
                                    else { put_prop(es, o, naux, val_unpack(bvu), PF_DEFAULT); }
                                } else { define_own(es, o, naux, val_unpack(bvu), PF_DEFAULT); }
                            } else {
                                el_push(es, pv_r(es.jit_regs[rbase + na]), val_unpack(es.jit_regs[rbase + nb]));
                            }
                            jpc += 1;
                            continue;
                        }
                        if jpc + 1 < es.jit_ops.len {
                            let nop2 = es.jit_ops[jpc + 1] & 255;
                            if nop2 == 62 || (nop2 >= 72 && nop2 <= 75) {
                                if nop == 1 {
                                    es.jit_regs[rbase + (((nw >> 8) & 255) as! i64)] = es.jit_regs[rbase + (((nw >> 16) & 255) as! i64)];
                                    jpc += 1; continue;
                                }
                                if nop == 2 {
                                    es.jit_regs[rbase + (((nw >> 8) & 255) as! i64)] = es.jit_consts[((nw >> 32) as! i32) as i64];
                                    jpc += 1; continue;
                                }
                                if nop == 70 && ((nw >> 16) & 255) == 0 && ((nw >> 24) & 255) == 0 {
                                    es.jit_regs[rbase + (((nw >> 8) & 255) as! i64)] = es.jit_regs[rbase + (((nw >> 32) as! i32) as i64)];
                                    jpc += 1; continue;
                                }
                                if nop == 59 && burst_no_trap {
                                    let na = ((nw >> 8) & 255) as! i64;
                                    let nb = ((nw >> 16) & 255) as! i64;
                                    let naux = ((nw >> 32) as! i32) as i64;
                                    let blv = (((burst_iso_realm as i64) << 32) | ((jit_lver(es, cur_is_pre) as! u32) as i64));
                                    let pv, phit = jit_get_prop_fast(es.objs[..], es.props[..], es.strs[..], es.jit_ic[..], es.jit_regs[rbase + nb], naux, burst_gc, blv, cur_str_proto);
                                    if !phit { break; }
                                    es.jit_regs[rbase + na] = pv;
                                    jpc += 1; continue;
                                }
                            }
                        }
                        break;
                    }
                }
            },
            63 => { // JOP_ADD_PROP_IC
                let ou = es.jit_regs[rbase + a];
                let rhs_u = es.jit_regs[rbase + b];
                var done = false;
                if rhs_u < PV_TAG && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o: i64 = pv_r(ou);
                    if es.objs[o].cls == OC_PLAIN && es.objs[o].seed_idx == -1 && es.objs[o].first >= 0 {
                        let p = own_prop(es, o, es.jit_ic[aux].key as i64);
                        if p >= 0 && (es.props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                            let first: i64 = es.objs[o].first;
                            let last: i64 = es.objs[o].last;
                            let off = if last - first + 1 == (es.objs[o].count as i64) { (p - first) as i32 } else { -1 };
                            es.jit_ic[aux].obj = o as i32;
                            es.jit_ic[aux].prop = p as i32;
                            es.jit_ic[aux].off = off;
                            es.jit_ic[aux].gc_gen = es.jit_gc_gen as i32;
                            es.jit_ic[aux].kind = 8;
                            let cur = es.props[p].v;
                            if cur < PV_TAG {
                                es.props[p].v = val_pack_num(binary::f64_of_bits(cur) + binary::f64_of_bits(rhs_u));
                                done = true;
                            }
                        }
                    }
                }
                if !done {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let key: i64 = es.jit_ic[aux].key;
                    let cur, ok1 = get(es, val_unpack(ou), key);
                    if !ok1 { jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env); if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    let sum, ok2 = op_add(es, cur, val_unpack(rhs_u));
                    if !ok2 { jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env); if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.set_failed = false;
                    var ok3 = set(es, val_unpack(ou), key, sum);
                    if ok3 && es.set_failed { ok3 = set_failure(es, es.fp - 1); }
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok3 { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                }
            },
            64 => { // JOP_GET_METHOD_IC (inline fast proto IC check + zero-sync getter dispatch!)
                let ou = es.jit_regs[rbase + c];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o: i64 = pv_r(ou);
                    let cls = es.objs[o].cls;
                    if (cls == OC_MAP || cls == OC_SET || cls == OC_ARRAY) && es.objs[o].count == 0 && es.objs[o].seed_idx < 0 {
                        let ic = es.jit_ic[aux];
                        if ic.kind == 9 && ic.obj == es.objs[o].proto && ic.ver == jit_lver(es, cur_is_pre) {
                            es.jit_regs[rbase + a] = es.props[ic.prop].v;
                            es.jit_regs[rbase + b] = ou;
                            continue;
                        }
                    }
                }
                let v, hit = jit_get_prop_fill(es, ou, aux, cur_world, cur_is_pre);
                if hit {
                    es.jit_regs[rbase + a] = v;
                    es.jit_regs[rbase + b] = ou;
                } else {
                    if rfp == 0 && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                        let o: i64 = pv_r(ou);
                        let ic2 = es.jit_ic[aux];
                        let lv2 = jit_lver(es, cur_is_pre);
                        var gf: i64 = -1;
                        let iso_r64: i32 = if world_off(cur_world) == 0 { -2 } else if !es.node_proto_mutated { world_realm(cur_world) as i32 } else { -1 };
                        if ic2.kind == 11 && ic2.ver == lv2 && ic2.obj >= 0 && ic2.obj == es.objs[o].proto &&
                           jit_getter_cls_ok(es.objs[..], es.props[..], o, ic2, iso_r64, lv2) {
                            gf = ic2.prop as i64;
                        } else if es.objs[o].cls == OC_PLAIN && (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) {
                            let op_p = own_prop(es, o, ic2.key as i64);
                            if op_p >= 0 && (es.props[op_p].flags & PF_ACCESSOR) != 0 {
                                let acc_i: i64 = pv_r(es.props[op_p].v);
                                if acc_i >= 0 && acc_i < es.accessors.len {
                                    gf = es.accessors[acc_i].getter as i64;
                                    if gf < 0 { es.jit_regs[rbase + a] = PV_UNDEF; es.jit_regs[rbase + b] = ou; continue; }
                                }
                            }
                        }
                        if gf >= 0 && es.objs[gf].cls == OC_FUNC {
                            let cfn_id = jit_get_fn_for_call(es, gf);
                            if cfn_id >= 0 && es.fp + (es.jit_fp - base_jfp) + 1 < MAX_JS_FRAMES {
                                es.jit_regs[rbase + b] = ou;
                                let cfn = es.jit_fns[cfn_id];
                                let cflags: i64 = cfn.flags;
                                let fw = fn_world(es.objs[gf].pv);
                                var c_outer = es.objs[gf].b;
                                if c_outer <= -2 {
                                    c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                    es.objs[gf].b = c_outer;
                                }
                                let fr = JFrame {
                                    fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                    dst_reg: a as i16, argc: cur_argc as i16,
                                    fobj: cur_fobj as i32, world: cur_world as i32,
                                    outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                    osr_base: cur_osr_base as i32, this_u: cur_this_u,
                                };
                                if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                                else { es.jit_frames.push(fr); }
                                es.jit_fp += 1;
                                let child_rbase = es.jit_sp;
                                let cnregs: i64 = cfn.nregs;
                                jit_ensure_regs(es, child_rbase + cnregs);
                                es.jit_sp = child_rbase + cnregs;
                                let cnslots: i64 = cfn.nslots;
                                for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                                if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                    c_outer = jit_init_own_env(es, gf, fw, cfn, c_outer, ou, PV_UNDEF, 0, child_rbase, -1, -1, PV_UNDEF, PV_UNDEF);
                                } else {
                                    if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                        if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = ou; }
                                        let ctm = es.tmpls[cfn.tmpl];
                                        if ctm.home_slot >= 0 && es.objs[gf].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[gf].c as i32); }
                                        if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, gf as i32); }
                                        if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, gf, fw, cfn.tmpl as i64, 0, -1, -1, PV_UNDEF, PV_UNDEF); }
                                    }
                                    if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, gf as i32); }
                                    if (cflags & (JF_HAS_REST as i64)) != 0 {
                                        let rm = es.jit_ic[cfn.ic_len];
                                        es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, 0, -1, -1, PV_UNDEF, PV_UNDEF);
                                    }
                                }
                                fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                                cur_fobj = gf; cur_world = fw; cur_outer_env = c_outer;
                                cur_this_u = ou; cur_argc = 0; cur_osr_env = -1; cur_osr_base = 0;
                                continue;
                            }
                        }
                    }
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[aux].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(r);
                    es.jit_regs[rbase + b] = ou;
                }
            },
            65, 66 => { // JOP_GET_ELEM_RR / JOP_GET_ELEM_JF miss
                let au = es.jit_regs[rbase + (if op == 65 { b } else { a })];
                let ku = es.jit_regs[rbase + (if op == 65 { c } else { b })];
                var got_u: u64 = PV_UNDEF;
                var fast = false;
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let idx = f64_to_index(binary::f64_of_bits(ku));
                    if idx >= 0 {
                        let o: i64 = pv_r(au);
                        if es.objs[o].cls == OC_ARRAY &&
                           (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) {
                            if idx < (es.objs[o].el_len as i64) {
                                let ev = el_get(es, o, idx);
                                if ev.k != VK_HOLE { got_u = val_pack(ev); fast = true; }
                            } else if es.objs[o].count == 0 && es.objs[o].seed_idx < 0 {
                                let apo: i64 = es.objs[o].proto;
                                let ap_ok = if apo == P_ARRAY { jit_realm_arr_plain(es, 0) }
                                            else if apo >= 0 {
                                                let r_o = es.objs[apo].owner_realm as i64;
                                                r_o >= 0 && apo == intrinsic_in(es, r_o, P_ARRAY) && jit_realm_arr_plain(es, r_o)
                                            } else { false };
                                if ap_ok { got_u = PV_UNDEF; fast = true; }
                            }
                        } else if es.objs[o].cls == OC_HOST {
                            got_u = val_pack(typed_get(es, o, idx)); fast = true;
                        } else if es.objs[o].cls == OC_PROXY {
                            let snap = live_snapshot(es, o);
                            if snap >= 0 && idx < (es.objs[snap].el_len as i64) && es.objs[snap].el_len <= es.objs[snap].el_cap {
                                let eu = es.els[(es.objs[snap].el_start as i64) + idx];
                                if eu != PV_HOLE { got_u = eu; fast = true; }
                            }
                        }
                    }
                } else if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_STR && ku < PV_TAG {
                    let idx = f64_to_index(binary::f64_of_bits(ku));
                    let sid: i64 = pv_r(au);
                    if idx >= 0 && idx < (es.strs[sid].len as i64) {
                        let ch = es.units[(es.strs[sid].start as i64) + idx] as i64;
                        let cs = if ch < 128 { jit_ascii_char_atom(es, ch) } else { str_slice(es, sid, idx, idx + 1) as i32 };
                        got_u = pv_tag(VK_STR, cs as i32); fast = true;
                    }
                } else if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku >= PV_TAG {
                    let kk = (ku >> 32) & 0xFFFF;
                    let o: i64 = pv_r(au);
                    let ocls = es.objs[o].cls;
                    if (ocls == OC_PLAIN || (ocls == OC_NODE && es.objs[o].b <= 0 && world_off(cur_world) == 0) ||
                        (ocls == OC_ARRAY && (kk == VK_SYM || kk == VK_STR))) &&
                       (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) {
                        var kat: i64 = -1;
                        var key_ok = false;
                        if kk == VK_STR {
                            let sid: i64 = pv_r(ku);
                            kat = es.strs[sid].atom;
                            if kat < 0 { kat = intern(es, sid); }
                            key_ok = true;
                        } else if kk == VK_SYM {
                            kat = key_sym(pv_r(ku));
                            key_ok = true;
                        }
                        if key_ok && ocls == OC_ARRAY {
                            if kat == A_LENGTH { got_u = val_pack_num((es.objs[o].el_len as i64) as f64); fast = true; key_ok = false; }
                            else if !key_is_sym(kat) && str_index(es, kat) >= 0 { key_ok = false; }
                        }
                        if key_ok {
                            let non_idx = key_is_sym(kat) || (kat != A_LENGTH && str_index(es, kat) < 0);
                            let kbit = key_bit(kat);
                            let p = if (es.objs[o].absent & kbit) != 0 { -1 } else { own_prop(es, o, kat) };
                            if p >= 0 {
                                if (es.props[p].flags & PF_ACCESSOR) == 0 { got_u = es.props[p].v; fast = true; }
                            } else {
                                var cur_p: i64 = es.objs[o].proto;
                                var hops: i64 = 0;
                                var walk_ok = true;
                                while cur_p >= 0 && hops < 12 {
                                    let pv = if es.kept_any && cur_is_pre && es.objs[cur_p].seed_idx == (SEED_KEPT as i32) { kept_copy(es, cur_p) } else { cur_p };
                                    if pv < 0 { walk_ok = false; break; }
                                    let pcls = es.objs[pv].cls;
                                    if pcls != OC_PLAIN && !(pcls == OC_ARRAY && non_idx) { walk_ok = false; break; }
                                    if (es.objs[pv].absent & kbit) == 0 {
                                        let pp = own_prop(es, pv, kat);
                                        if pp >= 0 {
                                            if (es.props[pp].flags & (PF_ACCESSOR | PF_PAGE)) == 0 { got_u = es.props[pp].v; fast = true; }
                                            walk_ok = false; break;
                                        }
                                    }
                                    cur_p = es.objs[pv].proto as i64;
                                    hops += 1;
                                }
                                if walk_ok && cur_p < 0 { got_u = PV_UNDEF; fast = true; }
                            }
                        }
                    }
                }
                if !fast {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    var r = v_undef();
                    var ok = true;
                    if ku < PV_TAG { r, ok = get_index(es, val_unpack(au), binary::f64_of_bits(ku)); }
                    else {
                        let key, okk = to_key(es, val_unpack(ku));
                        if !okk { ok = false; } else { r, ok = get(es, val_unpack(au), key); }
                    }
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    got_u = val_pack(r);
                }
                if op == 65 { es.jit_regs[rbase + a] = got_u; }
                else if !leaf_truthy_u(es, got_u) { jpc = aux; }
            },
            67 => { // JOP_SET_ELEM_RR miss
                let au = es.jit_regs[rbase + a];
                let ku = es.jit_regs[rbase + b];
                let vu = es.jit_regs[rbase + c];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let o: i64 = pv_r(au);
                    let idx = f64_to_index(binary::f64_of_bits(ku));
                    if idx >= 0 {
                        if es.objs[o].cls == OC_ARRAY && idx <= (es.objs[o].el_len as i64) + 1024 && idx < 4294967295 &&
                           es.objs[o].extensible && es.objs[o].count == 0 && es.objs[o].seed_idx == -1 &&
                           pv_k(es.objs[o].pv) != VK_BOOL && pv_r(es.objs[o].pv) == 0 {
                            let apo: i64 = es.objs[o].proto;
                            let ap_ok = if apo == P_ARRAY { jit_realm_arr_plain(es, 0) }
                                        else if apo >= 0 {
                                            let r_o = es.objs[apo].owner_realm as i64;
                                            r_o >= 0 && apo == intrinsic_in(es, r_o, P_ARRAY) && jit_realm_arr_plain(es, r_o)
                                        } else { false };
                            if ap_ok {
                                el_set(es, o, idx, val_unpack(vu));
                                continue;
                            }
                        }
                        if vu < PV_TAG && es.objs[o].cls == OC_HOST && es.objs[o].a != TK_I64 && es.objs[o].a != TK_U64 {
                            typed_put(es, o, idx, binary::f64_of_bits(vu)); continue;
                        }
                    }
                } else if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku >= PV_TAG {
                    let o: i64 = pv_r(au);
                    let kk = (ku >> 32) & 0xFFFF;
                    let ocls = es.objs[o].cls;
                    if (ocls == OC_PLAIN || (ocls == OC_NODE && es.objs[o].b <= 0 && world_off(cur_world) == 0)) &&
                       es.objs[o].seed_idx == -1 && (kk == VK_STR || kk == VK_SYM) {
                        var kat: i64 = -1;
                        if kk == VK_STR {
                            let sid: i64 = pv_r(ku);
                            kat = es.strs[sid].atom;
                            if kat < 0 { kat = intern(es, sid); }
                        } else {
                            kat = key_sym(pv_r(ku));
                        }
                        let kbit = key_bit(kat);
                        let p = if (es.objs[o].absent & kbit) != 0 { -1 } else { own_prop(es, o, kat) };
                        if p >= 0 {
                            if (es.props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
                                es.props[p].v = vu; continue;
                            }
                        } else if es.objs[o].extensible {
                            var cur_p: i64 = es.objs[o].proto;
                            var hops: i64 = 0;
                            var proto_ok = true;
                            while cur_p >= 0 && hops < 12 {
                                let pv = if es.kept_any && cur_is_pre && es.objs[cur_p].seed_idx == (SEED_KEPT as i32) { kept_copy(es, cur_p) } else { cur_p };
                                if pv < 0 || es.objs[pv].cls != OC_PLAIN { proto_ok = false; break; }
                                if (es.objs[pv].absent & kbit) == 0 && own_prop(es, pv, kat) >= 0 { proto_ok = false; break; }
                                cur_p = es.objs[pv].proto as i64;
                                hops += 1;
                            }
                            if proto_ok && cur_p < 0 {
                                let _ = add_prop(es, o, kat, val_unpack(vu), PF_DEFAULT);
                                continue;
                            }
                        }
                    }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                es.set_failed = false;
                var ok = true;
                if ku < PV_TAG { ok = set_index(es, val_unpack(au), binary::f64_of_bits(ku), val_unpack(vu)); }
                else {
                    let key, okk = to_key(es, val_unpack(ku));
                    if !okk { ok = false; } else { ok = set(es, val_unpack(au), key, val_unpack(vu)); }
                }
                if ok && es.set_failed { ok = set_failure(es, es.fp - 1); }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            68 => { // JOP_GET_GLOBAL_IC
                if world_off(cur_world) == 0 {
                    let ic = es.jit_ic[aux];
                    if ic.ver == jit_lver(es, cur_is_pre) && ic.obj == cur_global {
                        if ic.kind == 3 {
                            let cr68 = world_realm(cur_world);
                            let d68 = if cr68 == es.shown { es.doc } else { es.realms[cr68].doc };
                            if d68 >= 0 && d68 < es.nodes.len && es.nodes[d68].wrap >= 0 {
                                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, es.nodes[d68].wrap);
                                continue;
                            }
                        }
                        let idx: i64 = ic.prop;
                        if ic.kind == 1 {
                            let u = es.env_vals[idx];
                            if u != PV_TDZ { es.jit_regs[rbase + a] = u; continue; }
                        } else if ic.kind == 2 && idx >= (es.objs[cur_global].first as i64) && idx <= (es.objs[cur_global].last as i64) &&
                                  es.props[idx].key == ic.key && (es.props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                            es.jit_regs[rbase + a] = es.props[idx].v; continue;
                        }
                    }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let u, ok = jit_get_global(es, aux, cur_world, jf.tmpl as i64);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = u;
            },
            69 => { // JOP_SET_GLOBAL
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let name = aux;
                let mode = b;
                let v = val_unpack(es.jit_regs[rbase + a]);
                let global = realm_global(es, cur_world);
                let lk = lex_key(cur_world, name);
                let gl = es.global_lex.get(lk);
                let alone = world_iso(es, cur_world);
                var ok = true;
                if world_off(cur_world) != 0 && !es.global_lex.contains(lk) && (mode == 2 || own_prop(es, alone, name) >= 0 || !world_shares(es, global, name)) {
                    let wp = own_prop(es, alone, name);
                    if wp >= 0 && (es.props[wp].flags & PF_ACCESSOR) != 0 { ok = set_on(es, alone, name, v, v_obj(alone)); }
                    else { put_prop(es, alone, name, v, PF_DEFAULT); }
                } else if gl {
                    let slot: i64 = gl;
                    if mode == 1 || lex_writable(es, lk, slot, name) { es.env_vals[slot] = val_pack(v); } else { ok = false; }
                } else if mode == 2 {
                    put_prop(es, global, name, v, PF_ENUM | PF_WRITE);
                } else {
                    let strict = (jf.flags & (TF_STRICT as u16)) != 0;
                    if strict && own(es, global, name) < 0 {
                        let found, ok2 = has_property(es, global, name);
                        if !ok2 { ok = false; } else if !found { ok = throw_not_defined(es, name); }
                    }
                    if ok {
                        es.set_failed = false;
                        ok = set_on(es, global, name, v, v_obj(global));
                        if ok && es.set_failed { ok = set_failure(es, es.fp - 1); }
                    }
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            70 => { // JOP_GET_VAR (c==0: slot=aux; c==1: consts[aux]=(slot<<32)|chk_atom)
                var slot = aux;
                var chk_atom: i64 = -1;
                if c != 0 {
                    let meta = es.jit_consts[aux];
                    slot = (meta >> 32) as! i64;
                    chk_atom = ((meta as! u32) as! i32) as i64;
                }
                var u: u64 = PV_UNDEF;
                if b == 0 {
                    u = es.jit_regs[rbase + slot];
                } else {
                    var e = cur_outer_env;
                    var h = b - 1;
                    while h > 0 { e = es.envs[e].parent; h -= 1; }
                    let eslot = (es.envs[e].start as i64) + slot;
                    u = es.env_vals[eslot];
                    if pv_k(u) == VK_SEED {
                        let obj = seed_obj_for(es, world_realm(cur_world), pv_r(u));
                        u = pv_tag(VK_OBJ, obj as i32);
                        es.env_vals[eslot] = u;
                    }
                }
                if chk_atom >= 0 && u == PV_TDZ {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _ = throw_tdz(es, chk_atom);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                es.jit_regs[rbase + a] = u;
            },
            71 => { // JOP_SET_VAR (slot=aux)
                let u = es.jit_regs[rbase + a];
                if b == 0 { es.jit_regs[rbase + aux] = u; }
                else {
                    var e = cur_outer_env;
                    var h = b - 1;
                    while h > 0 { e = es.envs[e].parent; h -= 1; }
                    es.env_vals[(es.envs[e].start as i64) + aux] = u;
                }
            },
            72, 73, 74, 75, 126, 136 => { // Literals and closures
                jpc = jit_alloc_burst(es, cur_jpc, rbase, cur_world, cur_outer_env, cur_is_pre, cur_obj_proto, cur_arr_proto, cur_str_proto, cur_fn_proto);
            },
            76, 77, 93 => { // JOP_CALL1_UNDEF / JOP_CALL_GLOBAL1 / JOP_CALL_GLOBAL1_SUB miss
                var fn_u: u64 = PV_UNDEF;
                var a0_u: u64 = PV_UNDEF;
                if op == 77 || op == 93 {
                    if op == 93 {
                        jpc = cur_jpc + 2;
                        let ub = es.jit_regs[rbase + b];
                        if ub < PV_TAG {
                            a0_u = val_pack_num(binary::f64_of_bits(ub) - es.jit_f64s[f64_base + c]);
                        } else {
                            let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                            let sv, sok = op_arith(es, OP_SUB, val_unpack(ub), v_num(es.jit_f64s[f64_base + c]));
                            jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                            if !sok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            a0_u = val_pack(sv);
                        }
                    } else {
                        a0_u = es.jit_regs[rbase + b];
                    }
                    var got_g = false;
                    if world_off(cur_world) == 0 {
                        let ic = es.jit_ic[aux];
                        if ic.ver == jit_lver(es, cur_is_pre) && ic.obj == cur_global {
                            let idx: i64 = ic.prop;
                            if ic.kind == 2 && idx >= (es.objs[cur_global].first as i64) && idx <= (es.objs[cur_global].last as i64) &&
                               es.props[idx].key == ic.key && (es.props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                                fn_u = es.props[idx].v; got_g = true;
                            } else if ic.kind == 1 && es.env_vals[idx] != PV_TDZ {
                                fn_u = es.env_vals[idx]; got_g = true;
                            }
                        }
                    }
                    if !got_g {
                        let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                        let gu, gok = jit_get_global(es, aux, cur_world, jf.tmpl as i64);
                        jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                        if !gok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                        fn_u = gu;
                    }
                } else {
                    fn_u = es.jit_regs[rbase + b];
                    a0_u = es.jit_regs[rbase + c];
                }
                var this_u: u64 = PV_UNDEF;
                var argc: i64 = 1;
                var a1_u: u64 = PV_UNDEF;
                var arg_ptr: i64 = -1;
                var tmp_sp_saved: i64 = -1;
                if fn_u >= PV_TAG && ((fn_u >> 32) & 0xFFFF) == VK_OBJ {
                    var f: i64 = pv_r(fn_u);
                    var cls = es.objs[f].cls;
                    if op != 93 {
                        jit_unwrap_call(es, fn_u, this_u, a0_u, a1_u, arg_ptr, argc, f, cls, tmp_sp_saved);
                    }
                    // Direct self-call onto fast 1-word ret_stack right after IC warmup!
                    if (op == 77 || op == 93) && f == cur_fobj && self_ok && rfp < JIT_SELF_DEPTH && this_u == PV_UNDEF && argc == 1 && tmp_sp_saved < 0 {
                        jit_ensure_regs(es, rbase + self_nregs * 8);
                        es.jit_ret_stack[rfp] = ((jpc as! u64) & 0xFFFFFF) |
                                                (((rbase as! u64) & 0xFFFFFF) << 24) |
                                                (((a as! u64) & 255) << 48);
                        rfp += 1;
                        rbase += self_nregs;
                        if rbase + self_nregs > es.jit_sp { es.jit_sp = rbase + self_nregs; }
                        let clear_from = if self_param0 >= 0 { self_param0 + 1 } else { 0 };
                        if clear_from < self_nslots {
                            for k in clear_from..self_nslots { es.jit_regs[rbase + k] = PV_UNDEF; }
                        }
                        if self_param0 >= 0 { es.jit_regs[rbase + self_param0] = a0_u; }
                        jpc = jf.code_start as i64;
                        continue;
                    }
                    if cls == OC_FUNC {
                        let ft = es.objs[f].a;
                        if op != 93 && world_off(cur_world) == 0 && ft >= 0 && ft < es.tmpl_tier.len && es.tmpl_tier[ft] < -1 {
                            let hl_op = (-es.tmpl_tier[ft] as i64) - 2;
                            let hres, hok = jit_call_host_leaf(es, hl_op, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, f);
                            if hok {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; tmp_sp_saved = -1; }
                                if hl_op == 0 { if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; } }
                                es.jit_regs[rbase + a] = hres;
                                continue;
                            }
                        }
                        let cfn_id = jit_get_fn_for_call(es, f);
                        if cfn_id >= 0 && rfp == 0 {
                            let cfn = es.jit_fns[cfn_id];
                            let cflags: i64 = cfn.flags;
                            let fw = fn_world(es.objs[f].pv);
                            var c_this = this_u;
                            var this_ok = true;
                            if (cflags & (JF_FAST_SELF as i64)) == 0 && (cflags & TF_ARROW) == 0 && cfn.this_slot >= 0 && (cflags & TF_STRICT) == 0 {
                                if c_this == PV_UNDEF || c_this == PV_NULL {
                                    let rt = realm_this(es, fw);
                                    if rt >= 0 { c_this = pv_tag(VK_OBJ, rt as i32); } else { this_ok = false; }
                                } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
                                    let boxed, okb = to_object_in(es, val_unpack(c_this), world_realm(fw));
                                    if !okb { this_ok = false; } else { c_this = pv_tag(VK_OBJ, boxed as i32); }
                                }
                            }
                            if !this_ok {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            if es.fp + (es.jit_fp - base_jfp) + 1 >= MAX_JS_FRAMES {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                                let _ = throw_range(es, "Maximum call stack size exceeded");
                                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top);
                                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            var sp_tmp: i64 = -1;
                            if tmp_sp_saved >= 0 {
                                sp_tmp = es.sp;
                                if sp_tmp + argc > es.stack.len { es.stack.resize(sp_tmp + argc + 64, v_undef()); }
                                for k in argc { es.stack[sp_tmp + k] = val_unpack(es.jit_regs[arg_ptr + k]); }
                                jit_clear_regs(es, tmp_sp_saved, es.jit_sp);
                                es.jit_sp = tmp_sp_saved;
                                tmp_sp_saved = -1;
                                arg_ptr = -1;
                            }
                            var c_outer = es.objs[f].b;
                            if c_outer <= -2 {
                                c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                es.objs[f].b = c_outer;
                            }
                            let fr = JFrame {
                                fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                dst_reg: a as i16, argc: cur_argc as i16,
                                fobj: cur_fobj as i32, world: cur_world as i32,
                                outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                osr_base: cur_osr_base as i32, this_u: cur_this_u,
                            };
                            if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                            else { es.jit_frames.push(fr); }
                            es.jit_fp += 1;

                            let child_rbase = es.jit_sp;
                            let cnregs: i64 = cfn.nregs;
                            jit_ensure_regs(es, child_rbase + cnregs);
                            es.jit_sp = child_rbase + cnregs;
                            let cnslots: i64 = cfn.nslots;
                            for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                            if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                c_outer = jit_init_own_env(es, f, fw, cfn, c_outer, c_this, PV_UNDEF, argc, child_rbase, sp_tmp, arg_ptr, a0_u, a1_u);
                            } else {
                                if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                    if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                    let ctm = es.tmpls[cfn.tmpl];
                                    if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
                                    if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                    if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, f, fw, cfn.tmpl as i64, argc, sp_tmp, arg_ptr, a0_u, a1_u); }
                                }
                                if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                if cfn.param_start >= 0 {
                                    let ncopy = min(argc, cfn.nparams as i64);
                                    let ps: i64 = cfn.param_start;
                                    if sp_tmp >= 0 {
                                        for k in ncopy { es.jit_regs[child_rbase + ps + k] = val_pack(es.stack[sp_tmp + k]); }
                                    } else if arg_ptr >= 0 {
                                        for k in ncopy { es.jit_regs[child_rbase + ps + k] = es.jit_regs[arg_ptr + k]; }
                                    } else {
                                        if ncopy >= 1 { es.jit_regs[child_rbase + ps] = a0_u; }
                                        if ncopy >= 2 { es.jit_regs[child_rbase + ps + 1] = a1_u; }
                                    }
                                }
                                if (cflags & (JF_HAS_REST as i64)) != 0 {
                                    let rm = es.jit_ic[cfn.ic_len];
                                    es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, argc, sp_tmp, arg_ptr, a0_u, a1_u);
                                }
                            }
                            fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                            cur_fobj = f; cur_world = fw; cur_outer_env = c_outer;
                            cur_this_u = c_this; cur_argc = argc; cur_osr_env = -1; cur_osr_base = 0;
                            continue;
                        }
                    } else if cls == OC_NATIVE && op != 93 {
                        let nid = es.objs[f].a;
                        let cur_in_trap = es.page_trap >= 0 && es.page_trap == es.fp + (es.jit_fp - base_jfp) + 1;
                        let res_u, handled, ok = jit_try_native_fast(es, f, nid, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, cur_is_pre, cur_in_trap);
                        if handled {
                            if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                            if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            es.jit_regs[rbase + a] = res_u;
                            continue;
                        }
                        if rfp == 0 && (nid == 328 || nid == 326 || nid == 327 || nid == 331 || nid == 332 || nid == 322 || nid == 323 || nid == 329 || nid == 807 || nid == 826) {
                            let hres, hhandled, hok = jit_try_arr_hof(
                                es, f, nid, this_u, a0_u, a1_u, argc,
                                fn_id, jpc, cur_jpc, rbase, a, cur_argc,
                                cur_fobj, cur_world, cur_outer_env, cur_osr_env,
                                cur_osr_base, cur_this_u, cur_is_pre,
                                base_jfp, limit, before, cached_fn_id
                            );
                            if hhandled {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if !hok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                                es.jit_regs[rbase + a] = hres;
                                continue;
                            }
                        }
                    }
                }
                if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                push(es, val_unpack(fn_u));
                push(es, val_unpack(this_u));
                if arg_ptr >= 0 {
                    for k in argc { push(es, val_unpack(es.jit_regs[arg_ptr + k])); }
                } else {
                    if argc >= 1 { push(es, val_unpack(a0_u)); }
                    if argc >= 2 { push(es, val_unpack(a1_u)); }
                }
                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                let ok = invoke(es, sp0 + 2, argc, false, v_undef());
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { es.sp = sp0; if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(pop(es));
            },
            78 => { // JOP_CALL
                let cb = rbase + b;
                var argc = c;
                var fn_u = es.jit_regs[cb];
                var this_u = es.jit_regs[cb + 1];
                var arg_ptr = cb + 2;
                var a0_u: u64 = if argc >= 1 { es.jit_regs[arg_ptr] } else { PV_UNDEF };
                var a1_u: u64 = if argc >= 2 { es.jit_regs[arg_ptr + 1] } else { PV_UNDEF };
                var tmp_sp_saved: i64 = -1;
                if fn_u >= PV_TAG && ((fn_u >> 32) & 0xFFFF) == VK_OBJ {
                    var f: i64 = pv_r(fn_u);
                    var cls = es.objs[f].cls;
                    jit_unwrap_call(es, fn_u, this_u, a0_u, a1_u, arg_ptr, argc, f, cls, tmp_sp_saved);
                    if cls == OC_NATIVE {
                        let nid = es.objs[f].a;
                        let cur_in_trap = es.page_trap >= 0 && es.page_trap == es.fp + (es.jit_fp - base_jfp) + 1;
                        let res_u, handled, ok = jit_try_native_fast(es, f, nid, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, cur_is_pre, cur_in_trap);
                        if handled {
                            if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                            if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            es.jit_regs[rbase + a] = res_u;
                            continue;
                        }
                        if rfp == 0 && (nid == 328 || nid == 326 || nid == 327 || nid == 331 || nid == 332 || nid == 322 || nid == 323 || nid == 329 || nid == 807 || nid == 826) {
                            let hres, hhandled, hok = jit_try_arr_hof(
                                es, f, nid, this_u, a0_u, a1_u, argc,
                                fn_id, jpc, cur_jpc, rbase, a, cur_argc,
                                cur_fobj, cur_world, cur_outer_env, cur_osr_env,
                                cur_osr_base, cur_this_u, cur_is_pre,
                                base_jfp, limit, before, cached_fn_id
                            );
                            if hhandled {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if !hok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                                es.jit_regs[rbase + a] = hres;
                                continue;
                            }
                        }
                    } else if cls == OC_BOUND && rfp == 0 {
                        var bchain: i64[8] = [0; 8];
                        var bn_c: i64 = 0;
                        var bf = f;
                        var tot_ba: i64 = 0;
                        while es.objs[bf].cls == OC_BOUND && bn_c < 8 {
                            bchain[bn_c] = bf;
                            bn_c += 1;
                            tot_ba += (es.objs[bf].el_len as i64) - 1;
                            bf = es.objs[bf].a;
                        }
                        if es.objs[bf].cls == OC_FUNC && es.fp + (es.jit_fp - base_jfp) + 1 < MAX_JS_FRAMES {
                            let cfn_id = jit_get_fn_for_call(es, bf);
                            if cfn_id >= 0 {
                                let b_this_u = es.els[es.objs[bchain[bn_c - 1]].el_start as i64];
                                let cfn = es.jit_fns[cfn_id];
                                let cflags: i64 = cfn.flags;
                                let fw = fn_world(es.objs[bf].pv);
                                var c_this = b_this_u;
                                var this_ok = true;
                                if (cflags & (JF_FAST_SELF as i64)) == 0 && (cflags & TF_ARROW) == 0 && cfn.this_slot >= 0 && (cflags & TF_STRICT) == 0 {
                                    if c_this == PV_UNDEF || c_this == PV_NULL {
                                        c_this = pv_tag(VK_OBJ, realm_this(es, fw) as i32);
                                    } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
                                        let boxed, okb = to_object_in(es, val_unpack(c_this), world_realm(fw));
                                        if !okb { this_ok = false; } else { c_this = pv_tag(VK_OBJ, boxed as i32); }
                                    }
                                }
                                if !this_ok {
                                    if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                    jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                                }
                                var c_outer = es.objs[bf].b;
                                if c_outer <= -2 {
                                    c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                    es.objs[bf].b = c_outer;
                                }
                                let fr = JFrame {
                                    fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                    dst_reg: a as i16, argc: cur_argc as i16,
                                    fobj: cur_fobj as i32, world: cur_world as i32,
                                    outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                    osr_base: cur_osr_base as i32, this_u: cur_this_u,
                                };
                                if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                                else { es.jit_frames.push(fr); }
                                es.jit_fp += 1;

                                let tot_argc = tot_ba + argc;
                                let sp_tmp = es.sp;
                                if sp_tmp + tot_argc > es.stack.len { es.stack.resize(sp_tmp + tot_argc + 64, v_undef()); }
                                var wi = sp_tmp;
                                var ci = bn_c - 1;
                                while ci >= 0 {
                                    let bo = bchain[ci];
                                    let bl: i64 = es.objs[bo].el_len;
                                    let bs: i64 = es.objs[bo].el_start;
                                    for k in 1..bl { es.stack[wi] = val_unpack(es.els[bs + k]); wi += 1; }
                                    ci -= 1;
                                }
                                if arg_ptr >= 0 {
                                    for k in argc { es.stack[wi] = val_unpack(es.jit_regs[arg_ptr + k]); wi += 1; }
                                } else {
                                    if argc >= 1 { es.stack[wi] = val_unpack(a0_u); wi += 1; }
                                    if argc >= 2 { es.stack[wi] = val_unpack(a1_u); wi += 1; }
                                }
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; tmp_sp_saved = -1; }
                                let child_rbase = es.jit_sp;
                                let cnregs: i64 = cfn.nregs;
                                jit_ensure_regs(es, child_rbase + cnregs);
                                es.jit_sp = child_rbase + cnregs;
                                let cnslots: i64 = cfn.nslots;
                                for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                                if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                    c_outer = jit_init_own_env(es, bf, fw, cfn, c_outer, c_this, PV_UNDEF, tot_argc, child_rbase, sp_tmp, -1, PV_UNDEF, PV_UNDEF);
                                } else {
                                    if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                        if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                        let ctm = es.tmpls[cfn.tmpl];
                                        if ctm.home_slot >= 0 && es.objs[bf].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[bf].c as i32); }
                                        if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, bf as i32); }
                                        if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, bf, fw, cfn.tmpl as i64, tot_argc, sp_tmp, -1, PV_UNDEF, PV_UNDEF); }
                                    }
                                    if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, bf as i32); }
                                    if cfn.param_start >= 0 {
                                        let ncopy = min(tot_argc, cfn.nparams as i64);
                                        let ps: i64 = cfn.param_start;
                                        for k in ncopy { es.jit_regs[child_rbase + ps + k] = val_pack(es.stack[sp_tmp + k]); }
                                    }
                                    if (cflags & (JF_HAS_REST as i64)) != 0 {
                                        let rm = es.jit_ic[cfn.ic_len];
                                        es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, tot_argc, sp_tmp, -1, PV_UNDEF, PV_UNDEF);
                                    }
                                }
                                es.sp = sp_tmp;
                                fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                                cur_fobj = bf; cur_world = fw; cur_outer_env = c_outer;
                                cur_this_u = c_this; cur_argc = tot_argc; cur_osr_env = -1; cur_osr_base = 0;
                                continue;
                            }
                        }
                    } else if cls == OC_FUNC && rfp == 0 {
                        let ft = es.objs[f].a;
                        // The lookup is done, so a changed built-in or another world makes no difference here.
                        if ft >= 0 && ft < es.tmpl_tier.len && es.tmpl_tier[ft] < -1 {
                            let hl_op = (-es.tmpl_tier[ft] as i64) - 2;
                            let hres, hok = jit_call_host_leaf(es, hl_op, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, f);
                            if hok {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if hl_op == 0 { if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; } }
                                es.jit_regs[rbase + a] = hres;
                                continue;
                            }
                        }
                        let cfn_id = jit_get_fn_for_call(es, f);
                        if cfn_id >= 0 {
                            let cfn = es.jit_fns[cfn_id];
                            let cflags: i64 = cfn.flags;
                            let fw = fn_world(es.objs[f].pv);
                            var c_this = this_u;
                            var this_ok = true;
                            if (cflags & (JF_FAST_SELF as i64)) == 0 && (cflags & TF_ARROW) == 0 && cfn.this_slot >= 0 && (cflags & TF_STRICT) == 0 {
                                if c_this == PV_UNDEF || c_this == PV_NULL {
                                    c_this = pv_tag(VK_OBJ, realm_this(es, fw) as i32);
                                } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
                                    let boxed, okb = to_object_in(es, val_unpack(c_this), world_realm(fw));
                                    if !okb { this_ok = false; } else { c_this = pv_tag(VK_OBJ, boxed as i32); }
                                }
                            }
                            if !this_ok {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            if es.fp + (es.jit_fp - base_jfp) + 1 >= MAX_JS_FRAMES {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                                let _ = throw_range(es, "Maximum call stack size exceeded");
                                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top);
                                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            var sp_tmp: i64 = -1;
                            if tmp_sp_saved >= 0 {
                                sp_tmp = es.sp;
                                if sp_tmp + argc > es.stack.len { es.stack.resize(sp_tmp + argc + 64, v_undef()); }
                                for k in argc { es.stack[sp_tmp + k] = val_unpack(es.jit_regs[arg_ptr + k]); }
                                jit_clear_regs(es, tmp_sp_saved, es.jit_sp);
                                es.jit_sp = tmp_sp_saved;
                                tmp_sp_saved = -1;
                                arg_ptr = -1;
                            }
                            var c_outer = es.objs[f].b;
                            if c_outer <= -2 {
                                c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                es.objs[f].b = c_outer;
                            }
                            let fr = JFrame {
                                fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                dst_reg: a as i16, argc: cur_argc as i16,
                                fobj: cur_fobj as i32, world: cur_world as i32,
                                outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                osr_base: cur_osr_base as i32, this_u: cur_this_u,
                            };
                            if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                            else { es.jit_frames.push(fr); }
                            es.jit_fp += 1;

                            let child_rbase = es.jit_sp;
                            let cnregs: i64 = cfn.nregs;
                            jit_ensure_regs(es, child_rbase + cnregs);
                            es.jit_sp = child_rbase + cnregs;
                            let cnslots: i64 = cfn.nslots;
                            for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                            if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                c_outer = jit_init_own_env(es, f, fw, cfn, c_outer, c_this, PV_UNDEF, argc, child_rbase, sp_tmp, arg_ptr, a0_u, a1_u);
                            } else {
                                if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                    if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                    let ctm = es.tmpls[cfn.tmpl];
                                    if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
                                    if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                    if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, f, fw, cfn.tmpl as i64, argc, sp_tmp, arg_ptr, a0_u, a1_u); }
                                }
                                if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                if cfn.param_start >= 0 {
                                    let ncopy = min(argc, cfn.nparams as i64);
                                    let ps: i64 = cfn.param_start;
                                    if sp_tmp >= 0 {
                                        for k in ncopy { es.jit_regs[child_rbase + ps + k] = val_pack(es.stack[sp_tmp + k]); }
                                    } else if arg_ptr >= 0 {
                                        for k in ncopy { es.jit_regs[child_rbase + ps + k] = es.jit_regs[arg_ptr + k]; }
                                    } else {
                                        if ncopy >= 1 { es.jit_regs[child_rbase + ps] = a0_u; }
                                        if ncopy >= 2 { es.jit_regs[child_rbase + ps + 1] = a1_u; }
                                    }
                                }
                                if (cflags & (JF_HAS_REST as i64)) != 0 {
                                    let rm = es.jit_ic[cfn.ic_len];
                                    es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, argc, sp_tmp, arg_ptr, a0_u, a1_u);
                                }
                            }
                            fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                            cur_fobj = f; cur_world = fw; cur_outer_env = c_outer;
                            cur_this_u = c_this; cur_argc = argc; cur_osr_env = -1; cur_osr_base = 0;
                            continue;
                        }
                    }
                }
                if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                push(es, val_unpack(fn_u));
                push(es, val_unpack(this_u));
                if arg_ptr >= 0 {
                    for k in argc { push(es, val_unpack(es.jit_regs[arg_ptr + k])); }
                } else {
                    if argc >= 1 { push(es, val_unpack(a0_u)); }
                    if argc >= 2 { push(es, val_unpack(a1_u)); }
                }
                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                let ok = invoke(es, sp0 + 2, argc, false, v_undef());
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { es.sp = sp0; if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(pop(es));
            },
            79 => { // JOP_NEW
                if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; }
                let cb = rbase + b;
                let argc = c;
                let fv_u = es.jit_regs[cb];
                var fast_new = false;
                if fv_u >= PV_TAG && ((fv_u >> 32) & 0xFFFF) == VK_OBJ && rfp == 0 {
                    let f: i64 = pv_r(fv_u);
                    if es.objs[f].cls == OC_NATIVE &&
                       (!(es.kept_any && cur_is_pre) || es.objs[f].seed_idx != (SEED_KEPT as i32)) &&
                       (argc == 0 || es.jit_regs[cb + 1] == PV_UNDEF || es.jit_regs[cb + 1] == PV_NULL) {
                        let nid = es.objs[f].a;
                        if nid == 800 || nid == 820 || nid == 840 || nid == 850 {
                            let pp = own_prop(es, f, A_PROTOTYPE);
                            if pp >= 0 && (es.props[pp].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                                let pv = es.props[pp].v;
                                if pv >= PV_TAG && ((pv >> 32) & 0xFFFF) == VK_OBJ {
                                    let mcls = if nid == 800 { OC_MAP } else if nid == 820 { OC_SET } else if nid == 840 { OC_WEAKMAP } else { OC_WEAKSET };
                                    let mo = obj_new(es, pv_r(pv), mcls);
                                    es.objs[mo].a = map_new_tab(es);
                                    es.jit_regs[rbase + a] = pv_tag(VK_OBJ, mo as i32);
                                    fast_new = true;
                                }
                            }
                        }
                    } else if es.objs[f].cls == OC_FUNC && es.objs[f].ctor {
                        let nret, ran, ok = jit_try_fast_construct(
                            es, f, fv_u, cb + 1, argc,
                            fn_id, jpc, rbase, a, cur_argc,
                            cur_fobj, cur_world, cur_outer_env, cur_osr_env,
                            cur_osr_base, cur_this_u, base_jfp, cur_is_pre, limit
                        );
                        if ran {
                            cached_fn_id = -1;
                            fast_new = true;
                            if !ok {
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top);
                                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            es.jit_regs[rbase + a] = nret;
                        }
                    }
                }
                if !fast_new {
                    let fv = val_unpack(fv_u);
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let sp0 = es.sp;
                    push(es, fv);
                    push(es, v_undef());
                    for k in argc { push(es, val_unpack(es.jit_regs[cb + 1 + k])); }
                    let ok = invoke(es, sp0 + 2, argc, true, fv);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { es.sp = sp0; if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(pop(es));
                }
            },
            80, 81 => { // JOP_RET / JOP_RET_UNDEF
                var ret_u = if op == 80 { es.jit_regs[rbase + a] } else { PV_UNDEF };
                if rfp > 0 {
                    let old_top = rbase + self_nregs;
                    rfp -= 1;
                    let tag = es.jit_ret_stack[rfp];
                    jpc = (tag & 0xFFFFFF) as! i64;
                    rbase = ((tag >> 24) & 0xFFFFFF) as! i64;
                    jit_clear_regs(es, rbase + self_nregs, old_top);
                    es.jit_sp = rbase + self_nregs;
                    es.jit_regs[rbase + (((tag >> 48) & 255) as! i64)] = ret_u;
                    continue;
                }
                if es.jit_fp == base_jfp {
                    if init_construct && (jf.flags & (TF_DERIVED as u16)) != 0 {
                        if ret_u < PV_TAG || ((ret_u >> 32) & 0xFFFF) != VK_OBJ {
                            let caller_r = if base_jfp > 0 { world_realm(es.jit_frames[base_jfp - 1].world) }
                                           else if es.fp > 0 { world_realm(es.frames[es.fp - 1].world) }
                                           else { es.realm };
                            if ret_u != PV_UNDEF {
                                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                                es.exc = make_realm_error(es, caller_r, P_TYPE_ERROR, "Derived constructors may only return object or undefined");
                                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                                es.jit_ret_stack[382] = base_jhp as! u64;
                                jit_unwind(es, base_jfp, base_jsp, init_top);
                                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            let ts: i64 = jf.this_slot;
                            let tv = if ts < 0 { PV_TDZ }
                                     else if (jf.flags & JF_OWN_ENV) != 0 { es.env_vals[es.envs[cur_outer_env].start + ts] }
                                     else { es.jit_regs[rbase + ts] };
                            if tv == PV_TDZ {
                                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                                es.exc = make_realm_error(es, caller_r, P_REFERENCE_ERROR, "Must call super constructor in derived class before accessing 'this' or returning from derived constructor");
                                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                                es.jit_ret_stack[382] = base_jhp as! u64;
                                jit_unwind(es, base_jfp, base_jsp, init_top);
                                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            ret_u = tv;
                        }
                    }
                    es.jit_ret_stack[382] = base_jhp as! u64;
                    es.jit_sp = base_jsp;
                    return JIT_DONE_OK, ret_u, 0;
                }
                while jhp > base_jhp && ((es.jit_ret_stack[384 + jhp - 1] & 0xFFFF) as! i64) >= es.jit_fp { jhp -= 1; }
                es.jit_ret_stack[382] = jhp as! u64;
                jit_clear_regs(es, rbase, es.jit_sp);
                es.jit_sp = rbase;
                es.jit_fp -= 1;
                let fr = es.jit_frames[es.jit_fp];
                fn_id = fr.fn_id as i64; jpc = fr.jpc as i64; rbase = fr.rbase as i64;
                cur_fobj = fr.fobj as i64; cur_world = fr.world as i64; cur_outer_env = fr.outer_env as i64;
                cur_this_u = fr.this_u; cur_argc = fr.argc as i64;
                cur_osr_env = fr.osr_env as i64; cur_osr_base = fr.osr_base as i64;
                es.jit_regs[rbase + (fr.dst_reg as i64)] = ret_u;
            },
            82 => { // JOP_CONCAT
                let cb = rbase + b;
                var total: i64 = 0;
                for k in c { total += es.strs[pv_r(es.jit_regs[cb + k])].len; }
                if !text_fits(es, total) {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    throw_length(es);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                es.jit_regs[rbase + a] = pv_tag(VK_STR, jit_join_regs(es, cb, c, total) as i32);
            },
            83 => { // JOP_THROW
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                es.exc = val_unpack(es.jit_regs[rbase + a]);
                let t = jf.tmpl as i64;
                es.thrown_pos = code_pos(es, t, (es.tmpls[t].code_start as i64) + cur_bc);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
            },
            84 => { // JOP_COMPLETION
                if cur_osr_env >= 0 && cur_osr_base < es.stack.len {
                    es.stack[cur_osr_base] = val_unpack(es.jit_regs[rbase + a]);
                }
            },
            85 => { // JOP_TYPEOF_GLOBAL
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let name = aux;
                let global = realm_global(es, cur_world);
                var ok = true;
                var res = v_undef();
                let wp = world_prop(es, cur_world, name);
                if wp >= 0 {
                    if (es.props[wp].flags & PF_ACCESSOR) != 0 { res, ok = get(es, v_obj(world_iso(es, cur_world)), name); }
                    else { res = val_unpack(es.props[wp].v); }
                } else {
                    let gl = es.global_lex.get(lex_key(cur_world, name));
                    if gl && sees_lex(es, cur_world) {
                        let u = es.env_vals[gl];
                        if u == PV_TDZ { ok = throw_tdz(es, name); } else { res = val_unpack(u); }
                    } else {
                        let kept = kept_global(es, global, name);
                        if kept >= 0 {
                            res, ok = get_from(es, kept, name, v_obj(global));
                        } else {
                            let found, okf = has_property(es, global, name);
                            if !okf { ok = false; }
                            else if found { res, ok = get_from(es, global, name, v_obj(global)); }
                        }
                    }
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = pv_tag(VK_STR, typeof_atom(es, res) as i32);
            },
            86 => { // JOP_SCAN_TRUTHY
                let meta_i = aux;
                let top_jpc = es.jit_consts[meta_i] as! i64;
                let bd_jpc = es.jit_consts[meta_i + 1] as! i64;
                let ex_jpc = es.jit_consts[meta_i + 2] as! i64;
                let top_op = es.jit_consts[meta_i + 3] as! i64;
                let iu = es.jit_regs[rbase + a];
                let arr_u = es.jit_regs[rbase + c];
                if iu < PV_TAG && arr_u >= PV_TAG && ((arr_u >> 32) & 0xFFFF) == VK_OBJ {
                    let start_i = f64_to_index(binary::f64_of_bits(iu));
                    let o: i64 = pv_r(arr_u);
                    if start_i >= 0 && es.objs[o].cls == OC_ARRAY &&
                       (!(es.kept_any && cur_is_pre) || es.objs[o].seed_idx != (SEED_KEPT as i32)) {
                        var end_excl: i64 = -1;
                        if top_op == OP_LT_LEN_JF {
                            let lu = es.jit_regs[rbase + b];
                            if lu >= PV_TAG && ((lu >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(lu)].cls == OC_ARRAY {
                                end_excl = es.objs[pv_r(lu)].el_len as i64;
                            }
                        } else if top_op == OP_LT_IMM_JF {
                            end_excl = b;
                        } else if top_op == OP_LT_LOCAL_JF || top_op == OP_LE_LOCAL_JF {
                            let lu = es.jit_regs[rbase + b];
                            if lu < PV_TAG {
                                let lim = binary::f64_of_bits(lu);
                                if lim >= 0.0 && lim < 4294967295.0 {
                                    let n = f64_to_pos_uint52(lim);
                                    if top_op == OP_LT_LOCAL_JF { end_excl = if n >= 0 { n } else { ceil(lim) as! i64 }; }
                                    else { end_excl = if n >= 0 { n + 1 } else { (floor(lim) as! i64) + 1 }; }
                                }
                            }
                        }
                        if end_excl >= 0 {
                            if start_i >= end_excl { jpc = ex_jpc; continue; }
                            let len: i64 = es.objs[o].el_len;
                            if len <= (es.objs[o].el_cap as i64) && start_i < len {
                                let lim = min(end_excl, min(len, start_i + 16384));
                                let el_base: i64 = es.objs[o].el_start;
                                var i = start_i;
                                var found = false;
                                var hole = false;
                                let slice = es.els[el_base + start_i..el_base + lim];
                                for item in slice {
                                    if item < PV_TAG {
                                        let v = binary::f64_of_bits(item);
                                        if !(v == 0.0 || v != v) { found = true; break; }
                                    } else if item == PV_HOLE { hole = true; break; }
                                    else if leaf_truthy_u(es, item) { found = true; break; }
                                    i += 1;
                                }
                                if i != start_i { es.jit_regs[rbase + a] = val_pack_num(i as f64); }
                                if found { jpc = bd_jpc; continue; }
                                if hole { jpc = top_jpc; continue; }
                                if i >= end_excl { jpc = ex_jpc; continue; }
                            }
                        }
                    }
                }
                jpc = top_jpc;
            },
            87 => { // JOP_SCAN_FILL
                let meta_i = aux;
                let top_jpc = es.jit_consts[meta_i] as! i64;
                let ex_jpc = es.jit_consts[meta_i + 1] as! i64;
                let vu = es.jit_consts[meta_i + 2];
                let hdr = es.jit_consts[meta_i + 3];
                let top_op = (hdr >> 32) as! i64;
                let lim_op = ((hdr as! u32) as! i32) as i64;
                let iu = es.jit_regs[rbase + a];
                let arr_u = es.jit_regs[rbase + c];
                if iu < PV_TAG && arr_u >= PV_TAG && ((arr_u >> 32) & 0xFFFF) == VK_OBJ {
                    let start_i = f64_to_index(binary::f64_of_bits(iu));
                    var step_i: i64 = 1;
                    if b < 255 {
                        let su = es.jit_regs[rbase + b];
                        step_i = if su < PV_TAG { f64_to_index(binary::f64_of_bits(su)) } else { 0 };
                    }
                    var end_excl: i64 = -1;
                    if top_op == OP_LT_LEN_JF {
                        let lu = es.jit_regs[rbase + lim_op];
                        if lu >= PV_TAG && ((lu >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(lu)].cls == OC_ARRAY {
                            end_excl = es.objs[pv_r(lu)].el_len as i64;
                        }
                    } else if top_op == OP_LT_IMM_JF {
                        end_excl = lim_op;
                    } else if top_op == OP_LT_LOCAL_JF || top_op == OP_LE_LOCAL_JF {
                        let lu = es.jit_regs[rbase + lim_op];
                        if lu < PV_TAG {
                            let lim = binary::f64_of_bits(lu);
                            if lim >= 0.0 && lim < 4294967295.0 {
                                let n = f64_to_pos_uint52(lim);
                                if top_op == OP_LT_LOCAL_JF { end_excl = if n >= 0 { n } else { ceil(lim) as! i64 }; }
                                else { end_excl = if n >= 0 { n + 1 } else { (floor(lim) as! i64) + 1 }; }
                            }
                        }
                    }
                    let o: i64 = pv_r(arr_u);
                    if start_i >= 0 && step_i > 0 && end_excl >= 0 {
                        if start_i >= end_excl { jpc = ex_jpc; continue; }
                        let cls = es.objs[o].cls;
                        if cls == OC_ARRAY {
                            let el_len: i64 = es.objs[o].el_len;
                            if el_len > (es.objs[o].el_cap as i64) && el_len <= 262144 && es.objs[o].el_cap >= 1 &&
                               es.els[es.objs[o].el_start] != PV_HOLE && es.objs[o].count == 0 &&
                               es.objs[o].seed_idx < 0 && pv_k(es.objs[o].pv) != VK_BOOL {
                                let hi0 = min(end_excl, el_len);
                                if hi0 > start_i && (hi0 - start_i) / step_i > el_len / 16 {
                                    el_reserve(es, o, el_len);
                                }
                            }
                            if el_len <= (es.objs[o].el_cap as i64) && es.objs[o].count == 0 &&
                               es.objs[o].seed_idx == -1 && pv_k(es.objs[o].pv) != VK_BOOL {
                                let hi = min(end_excl, el_len);
                                if start_i < hi {
                                    let el_base: i64 = es.objs[o].el_start;
                                    let max_hi = if step_i <= 65536 { min(hi, start_i + step_i * 65536) } else { hi };
                                    var idx = start_i;
                                    while idx < max_hi {
                                        let eslot = el_base + idx;
                                        if es.els[eslot] == PV_HOLE { break; }
                                        es.els[eslot] = vu;
                                        idx += step_i;
                                    }
                                    if idx > start_i {
                                        es.jit_regs[rbase + a] = val_pack_num(idx as f64);
                                        if idx >= end_excl { jpc = ex_jpc; continue; }
                                    }
                                }
                            }
                        } else if cls == OC_HOST && (buffer_flags(es, es.objs[o].b) & BF_SHARED) == 0 && vu < PV_TAG && es.objs[o].a != TK_I64 && es.objs[o].a != TK_U64 {
                            let vbase, vlen, vkind, vsize = typed_span(es, o);
                            let hi = min(end_excl, vlen);
                            if start_i < hi {
                                let vn = binary::f64_of_bits(vu);
                                var idx = start_i;
                                var iters: i64 = 0;
                                while idx < hi && iters < 65536 {
                                    typed_write_num(es, vbase + idx * vsize, vkind, vn);
                                    idx += step_i;
                                    iters += 1;
                                }
                                es.jit_regs[rbase + a] = val_pack_num(idx as f64);
                                if idx >= end_excl { jpc = ex_jpc; continue; }
                            }
                        }
                    }
                }
                jpc = top_jpc;
            },
            88 => { // JOP_REDUCE: native Goose reduce_loop / fast zero-copy cond_reduce directly on JIT locals!
                let meta_i = aux;
                let top_jpc = es.jit_consts[meta_i] as! i64;
                let ex_jpc = es.jit_consts[meta_i + 1] as! i64;
                let plan_id = es.jit_consts[meta_i + 2] as! i64;
                let keep = es.jit_consts[meta_i + 3] != 0;
                if keep && cur_osr_env < 0 { jpc = top_jpc; continue; }
                let t = jf.tmpl as i64;
                let cstart: i64 = es.tmpls[t].code_start;
                if !keep && es.debug_bps.count == 0 && es.debug_step == 0 && es.gc_retired < 524288 {
                    let plan = es.reductions[plan_id];
                    if plan.term_op < 0 && plan.warmup == 0 {
                        if es.cond_plans.len <= plan_id { es.cond_plans.resize(es.reductions.len, CondPlan {}); }
                        if es.cond_plans[plan_id].state == 0 { es.cond_plans[plan_id] = parse_cond_plan(es, plan, cstart); }
                        let cp = es.cond_plans[plan_id];
                        if cp.state == 1 {
                            let idx_u = es.jit_regs[rbase + (cp.idx_slot as i64)];
                            let acc_u = es.jit_regs[rbase + (cp.acc_slot as i64)];
                            let arr_u = es.jit_regs[rbase + (cp.arr_slot as i64)];
                            if idx_u < PV_TAG && acc_u < PV_TAG && arr_u >= PV_TAG && ((arr_u >> 32) & 0xFFFF) == VK_OBJ {
                                let start_i = f64_to_pos_uint52(binary::f64_of_bits(idx_u));
                                let ao: i64 = pv_r(arr_u);
                                if start_i >= 0 && es.objs[ao].cls == OC_ARRAY && !el_compact(es, ao) {
                                    let top_pc = cstart + plan.top;
                                    let top_op = es.code[top_pc];
                                    var end_excl: i64 = -1;
                                    if top_op == OP_LT_LEN_JF {
                                        let lu = es.jit_regs[rbase + code_operand(es, top_pc + 2)];
                                        if lu >= PV_TAG && ((lu >> 32) & 0xFFFF) == VK_OBJ {
                                            let lo: i64 = pv_r(lu);
                                            if es.objs[lo].cls == OC_ARRAY { end_excl = es.objs[lo].el_len as i64; }
                                            else if es.objs[lo].cls == OC_HOST { end_excl = typed_plain_length(es, lo, top_pc); }
                                        }
                                    } else if top_op == OP_LT_IMM_JF {
                                        end_excl = code_operand(es, top_pc + 2);
                                    } else if top_op == OP_LT_LOCAL_JF || top_op == OP_LE_LOCAL_JF {
                                        let lu = es.jit_regs[rbase + code_operand(es, top_pc + 2)];
                                        if lu < PV_TAG {
                                            let lim_f = binary::f64_of_bits(lu);
                                            if lim_f >= 0.0 && lim_f < 4294967295.0 {
                                                let n = f64_to_pos_uint52(lim_f);
                                                if top_op == OP_LT_LOCAL_JF { end_excl = if n >= 0 { n } else { ceil(lim_f) as! i64 }; }
                                                else { end_excl = if n >= 0 { n + 1 } else { (floor(lim_f) as! i64) + 1 }; }
                                            }
                                        }
                                    }
                                    if end_excl >= 0 {
                                        if start_i >= end_excl { jpc = ex_jpc; continue; }
                                        let el_len: i64 = es.objs[ao].el_len;
                                        let lim = min(end_excl, min(el_len, start_i + 16384));
                                        var p1_val = cp.p1.val_u;
                                        var p2_val = cp.p2.val_u;
                                        var ok_h = lim > start_i;
                                        if ok_h && cp.combine >= 1 && cp.p1.val_is_local {
                                            p1_val = es.jit_regs[rbase + (cp.p1.val_u as i64)];
                                            if p1_val == PV_TDZ || p1_val == PV_HOLE || pv_k(p1_val) == VK_SEED { ok_h = false; }
                                        }
                                        if ok_h && cp.combine >= 2 && cp.p2.val_is_local {
                                            p2_val = es.jit_regs[rbase + (cp.p2.val_u as i64)];
                                            if p2_val == PV_TDZ || p2_val == PV_HOLE || pv_k(p2_val) == VK_SEED { ok_h = false; }
                                        }
                                        var tc1 = cp.then_e.c1; var tc2 = cp.then_e.c2;
                                        var ec1 = cp.else_e.c1; var ec2 = cp.else_e.c2;
                                        if ok_h && cp.then_e.k1 <= -4 {
                                            let u = es.jit_regs[rbase + (-4 - (cp.then_e.k1 as i64))];
                                            if u < PV_TAG { tc1 = binary::f64_of_bits(u); } else { ok_h = false; }
                                        }
                                        if ok_h && cp.then_e.k2 <= -4 {
                                            let u = es.jit_regs[rbase + (-4 - (cp.then_e.k2 as i64))];
                                            if u < PV_TAG { tc2 = binary::f64_of_bits(u); } else { ok_h = false; }
                                        }
                                        if ok_h && cp.else_e.k1 <= -4 {
                                            let u = es.jit_regs[rbase + (-4 - (cp.else_e.k1 as i64))];
                                            if u < PV_TAG { ec1 = binary::f64_of_bits(u); } else { ok_h = false; }
                                        }
                                        if ok_h && cp.else_e.k2 <= -4 {
                                            let u = es.jit_regs[rbase + (-4 - (cp.else_e.k2 as i64))];
                                            if u < PV_TAG { ec2 = binary::f64_of_bits(u); } else { ok_h = false; }
                                        }
                                        if ok_h {
                                            let el_base: i64 = es.objs[ao].el_start;
                                            let sum, new_i = jit_cond_reduce_fast(
                                                es.objs[..], es.props[..], es.els[..], es.strs[..],
                                                cp, el_base, start_i, lim, binary::f64_of_bits(acc_u),
                                                p1_val, p2_val, tc1, tc2, ec1, ec2
                                            );
                                            if new_i > start_i {
                                                es.jit_regs[rbase + (cp.acc_slot as i64)] = val_pack_num(sum);
                                                es.jit_regs[rbase + (cp.idx_slot as i64)] = val_pack_num(new_i as f64);
                                                if cp.elem_slot >= 0 { es.jit_regs[rbase + (cp.elem_slot as i64)] = es.els[el_base + new_i - 1]; }
                                                jpc = if new_i < end_excl { top_jpc } else { ex_jpc };
                                                continue;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                let env_mark = es.envs.len;
                let ev_mark = es.env_vals.len;
                es.env_vals.resize(ev_mark + self_nslots, PV_UNDEF);
                for k in self_nslots { es.env_vals[ev_mark + k] = es.jit_regs[rbase + k]; }
                es.envs.push(Env { parent: cur_outer_env as i32, start: ev_mark as i32, len: self_nslots as i32 });
                let next_pc = reduce_loop(es, plan_id, cstart, env_mark, keep);
                for k in self_nslots { es.jit_regs[rbase + k] = es.env_vals[ev_mark + k]; }
                es.envs.resize(env_mark);
                es.env_vals.resize(ev_mark);
                if next_pc == cstart + es.reductions[plan_id].top { jpc = top_jpc; } else { jpc = ex_jpc; }
            },
            89, 90 => { // JOP_ADD_I32_RR / JOP_SUB_I32_RR slow
                let ua = es.jit_regs[rbase + b];
                let ub = es.jit_regs[rbase + c];
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok1 = if op == 89 { op_add(es, val_unpack(ua), val_unpack(ub)) } else { op_arith(es, OP_SUB, val_unpack(ua), val_unpack(ub)) };
                var fin = v_undef();
                var ok = ok1;
                if ok { fin, ok = op_arith(es, OP_BOR, res, v_int(0)); }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(fin);
            },
            91 => { // JOP_MUL_I32_RI slow
                let ua = es.jit_regs[rbase + b];
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok1 = op_arith(es, OP_MUL, val_unpack(ua), v_num(es.jit_f64s[aux]));
                var fin = v_undef();
                var ok = ok1;
                if ok { fin, ok = op_arith(es, OP_BOR, res, v_int(0)); }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(fin);
            },
            92 => { // JOP_ADD_INC_LT_RI_JMP slow
                let ua = es.jit_regs[rbase + a];
                let ub = es.jit_regs[rbase + b];
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_add(es, val_unpack(ua), val_unpack(ub));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
                let ui = es.jit_regs[rbase + b];
                if ui < PV_TAG {
                    es.jit_regs[rbase + b] = val_pack_num(binary::f64_of_bits(ui) + 1.0);
                    turns -= 1;
                    jpc = aux;
                } else {
                    jpc = cur_jpc + 2;
                }
            },
            94 => { // JOP_RET_ADD_RR slow / top-level return
                let ua = es.jit_regs[rbase + b];
                let ub = es.jit_regs[rbase + c];
                var ret_u: u64 = PV_UNDEF;
                if ua < PV_TAG && ub < PV_TAG {
                    ret_u = val_pack_num(binary::f64_of_bits(ua) + binary::f64_of_bits(ub));
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let res, ok = op_add(es, val_unpack(ua), val_unpack(ub));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    ret_u = val_pack(res);
                }
                if rfp > 0 {
                    let old_top = rbase + self_nregs;
                    rfp -= 1;
                    let tag = es.jit_ret_stack[rfp];
                    jpc = (tag & 0xFFFFFF) as! i64;
                    rbase = ((tag >> 24) & 0xFFFFFF) as! i64;
                    jit_clear_regs(es, rbase + self_nregs, old_top);
                    es.jit_sp = rbase + self_nregs;
                    es.jit_regs[rbase + (((tag >> 48) & 255) as! i64)] = ret_u;
                    continue;
                }
                if es.jit_fp == base_jfp {
                    es.jit_ret_stack[382] = base_jhp as! u64;
                    es.jit_sp = base_jsp;
                    return JIT_DONE_OK, ret_u, 0;
                }
                while jhp > base_jhp && ((es.jit_ret_stack[384 + jhp - 1] & 0xFFFF) as! i64) >= es.jit_fp { jhp -= 1; }
                es.jit_ret_stack[382] = jhp as! u64;
                jit_clear_regs(es, rbase, es.jit_sp);
                es.jit_sp = rbase;
                es.jit_fp -= 1;
                let fr = es.jit_frames[es.jit_fp];
                fn_id = fr.fn_id as i64; jpc = fr.jpc as i64; rbase = fr.rbase as i64;
                cur_fobj = fr.fobj as i64; cur_world = fr.world as i64; cur_outer_env = fr.outer_env as i64;
                cur_this_u = fr.this_u; cur_argc = fr.argc as i64;
                cur_osr_env = fr.osr_env as i64; cur_osr_base = fr.osr_base as i64;
                es.jit_regs[rbase + (fr.dst_reg as i64)] = ret_u;
            },
            95 => { // JOP_SCAN_LOOP: native slice scan for OC_ARRAY and OC_PROXY (live NodeList)!
                let meta_i = aux;
                let top_jpc = es.jit_consts[meta_i] as! i64;
                let bd_jpc = es.jit_consts[meta_i + 1] as! i64;
                let ex_jpc = es.jit_consts[meta_i + 2] as! i64;
                let keep = es.jit_consts[meta_i + 3] != 0;
                let arr_u = es.jit_regs[rbase + b];
                let iu = es.jit_regs[rbase + a];
                if (!keep || cur_osr_env >= 0) && iu < PV_TAG && arr_u >= PV_TAG && ((arr_u >> 32) & 0xFFFF) == VK_OBJ {
                    let ao: i64 = pv_r(arr_u);
                    let items = if es.objs[ao].cls == OC_ARRAY && (!(es.kept_any && cur_is_pre) || es.objs[ao].seed_idx != (SEED_KEPT as i32)) { ao } else if es.objs[ao].cls != OC_ARRAY { scan_items(es, ao) } else { -1 };
                    if items >= 0 {
                        let start_i = f64_to_index(binary::f64_of_bits(iu));
                        let len: i64 = es.objs[items].el_len;
                        if start_i >= 0 {
                            if start_i >= len { jpc = ex_jpc; continue; }
                            if keep { es.stack[cur_osr_base] = v_undef(); }
                            let needle_u = if c < 255 { es.jit_regs[rbase + c] } else { es.jit_consts[meta_i + 4] };
                            let nk = pv_k(needle_u);
                            if nk != VK_SEED {
                                let lim = min(len, start_i + 4096);
                                var i = start_i;
                                if nk == VK_OBJ && len <= (es.objs[items].el_cap as i64) {
                                    let base: i64 = es.objs[items].el_start;
                                    let slice = es.els[base + i..base + lim];
                                    var hit = false; var hole = false;
                                    for item in slice {
                                        if item == needle_u { hit = true; break; }
                                        if item == PV_HOLE { hole = true; break; }
                                        i += 1;
                                    }
                                    if i != start_i { es.jit_regs[rbase + a] = val_pack_num(i as f64); }
                                    if hit { jpc = bd_jpc; continue; }
                                    if hole { jpc = top_jpc; continue; }
                                    if i == len { jpc = ex_jpc; continue; }
                                    turns -= 1; jpc = top_jpc; continue;
                                }
                                if needle_u < PV_TAG && len <= (es.objs[items].el_cap as i64) {
                                    let target = binary::f64_of_bits(needle_u);
                                    if target == target {
                                        let base: i64 = es.objs[items].el_start;
                                        let slice = es.els[base + i..base + lim];
                                        var hit = false; var hole = false;
                                        for item in slice {
                                            if item < PV_TAG && binary::f64_of_bits(item) == target { hit = true; break; }
                                            if item == PV_HOLE { hole = true; break; }
                                            i += 1;
                                        }
                                        if i != start_i { es.jit_regs[rbase + a] = val_pack_num(i as f64); }
                                        if hit { jpc = bd_jpc; continue; }
                                        if hole { jpc = top_jpc; continue; }
                                        if i == len { jpc = ex_jpc; continue; }
                                        turns -= 1; jpc = top_jpc; continue;
                                    }
                                }
                                let needle = val_unpack(needle_u);
                                var hit = false; var hole = false;
                                while i < lim {
                                    let v = el_get(es, items, i);
                                    if v.k == VK_HOLE { hole = true; break; }
                                    if strict_eq(es, v, needle) { hit = true; break; }
                                    i += 1;
                                }
                                if i != start_i { es.jit_regs[rbase + a] = val_pack_num(i as f64); }
                                if hit { jpc = bd_jpc; continue; }
                                if hole { jpc = top_jpc; continue; }
                                if i == len { jpc = ex_jpc; continue; }
                                turns -= 1; jpc = top_jpc; continue;
                            }
                        }
                    }
                }
                jpc = top_jpc;
            },
            96 => { // JOP_EXP
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_arith(es, OP_EXP, val_unpack(es.jit_regs[rbase + b]), val_unpack(es.jit_regs[rbase + c]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
            },
            97 => { // JOP_INSTANCEOF (multi-realm IC fill!)
                let lu = es.jit_regs[rbase + b];
                let cu = es.jit_regs[rbase + c];
                let is_a = jit_instanceof_fill(es, lu, cu, aux, cur_is_pre);
                if is_a >= 0 {
                    es.jit_regs[rbase + a] = if is_a != 0 { PV_TRUE } else { PV_FALSE };
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = instance_of(es, val_unpack(lu), val_unpack(cu));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = if r { PV_TRUE } else { PV_FALSE };
                }
            },
            98 => { // JOP_IN (zero-sync fast path, page_trap-aware!)
                let ku98 = es.jit_regs[rbase + b];
                let ou98 = es.jit_regs[rbase + c];
                var in_fast_done = false;
                var in_fast_res = false;
                if ou98 >= PV_TAG && ((ou98 >> 32) & 0xFFFF) == VK_OBJ && ku98 >= PV_TAG {
                    let kk98 = (ku98 >> 32) & 0xFFFF;
                    var kat98: i64 = -1;
                    var key_ok98 = false;
                    if kk98 == VK_STR {
                        let sid: i64 = pv_r(ku98);
                        kat98 = es.strs[sid].atom;
                        if kat98 < 0 { kat98 = intern(es, sid); }
                        key_ok98 = true;
                    } else if kk98 == VK_SYM {
                        kat98 = key_sym(pv_r(ku98));
                        key_ok98 = true;
                    }
                    if key_ok98 {
                        let in_kept_pre = if es.page_trap >= 0 && es.page_trap == es.fp + (es.jit_fp - base_jfp) + 1 { false } else { es.kept_any && cur_is_pre };
                        let kbit98 = key_bit(kat98);
                        let non_idx98 = key_is_sym(kat98) || (kat98 != A_LENGTH && str_index(es, kat98) < 0);
                        let non_fn98 = kat98 != A_LENGTH && kat98 != A_NAME && kat98 != A_PROTOTYPE;
                        var cur98: i64 = pv_r(ou98);
                        var hops98: i64 = 0;
                        var ok_w98 = true;
                        while cur98 >= 0 && hops98 < 16 {
                            let view98 = if in_kept_pre && es.objs[cur98].seed_idx == (SEED_KEPT as i32) { kept_copy(es, cur98) } else { cur98 };
                            if view98 < 0 { ok_w98 = false; break; }
                            let c98 = es.objs[view98].cls;
                            if c98 == OC_ARRAY && kat98 == A_LENGTH { in_fast_done = true; in_fast_res = true; break; }
                            if c98 == OC_PLAIN || (c98 == OC_ARRAY && non_idx98) ||
                               (c98 == OC_NODE && es.objs[view98].b <= 0 && world_off(cur_world) == 0) ||
                               (c98 == OC_FUNC && (non_fn98 || fn_mat(es.objs[view98].pv))) ||
                               (c98 == OC_NATIVE && non_fn98) ||
                               c98 == OC_MAP || c98 == OC_SET || c98 == OC_WEAKMAP || c98 == OC_WEAKSET || c98 == OC_REGEXP {
                                let p98 = if (es.objs[view98].absent & kbit98) == 0 { own_prop(es, view98, kat98) } else { -1 };
                                if p98 >= 0 && (es.props[p98].flags & PF_PAGE) != 0 { ok_w98 = false; break; }
                                if p98 >= 0 { in_fast_done = true; in_fast_res = true; break; }
                                cur98 = es.objs[view98].proto as i64;
                                hops98 += 1;
                            } else {
                                ok_w98 = false; break;
                            }
                        }
                        if !in_fast_done && ok_w98 && cur98 < 0 { in_fast_done = true; in_fast_res = false; }
                    }
                }
                if in_fast_done {
                    es.jit_regs[rbase + a] = if in_fast_res { PV_TRUE } else { PV_FALSE };
                    continue;
                }
                let va = val_unpack(ku98);
                let vb = val_unpack(ou98);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                var ok = true;
                var r = false;
                if vb.k != VK_OBJ {
                    ok = throw_type(es, "Cannot use 'in' operator to search for a key in a non-object");
                } else {
                    let key, okk = to_key(es, va);
                    if !okk { ok = false; }
                    else {
                        let was = page_view_on(es);
                        let found, okh = has_property(es, vb.r, key);
                        page_view_off(es, was);
                        r = found; ok = okh;
                    }
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = if r { PV_TRUE } else { PV_FALSE };
            },
            99 => { // JOP_DEL_PROP
                let vb = val_unpack(es.jit_regs[rbase + b]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                var ok = true;
                var r = true;
                if vb.k == VK_OBJ {
                    let dr, deleted = delete_result(es, vb.r, aux);
                    if !deleted { ok = false; }
                    else if !dr && (jf.flags & (TF_STRICT as u16)) != 0 { ok = throw_type(es, "Cannot delete property"); }
                    else { r = dr; }
                } else if is_nullish(vb) {
                    ok = throw_type(es, "Cannot convert undefined or null to object");
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = if r { PV_TRUE } else { PV_FALSE };
            },
            100 => { // JOP_DEL_ELEM
                let vb = val_unpack(es.jit_regs[rbase + b]);
                let vk = val_unpack(es.jit_regs[rbase + c]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                var ok = true;
                var r = true;
                let key, okk = to_key(es, vk);
                if !okk { ok = false; }
                else if vb.k == VK_OBJ {
                    let dr, deleted = delete_result(es, vb.r, key);
                    if !deleted { ok = false; }
                    else if !dr && (jf.flags & (TF_STRICT as u16)) != 0 { ok = throw_type(es, "Cannot delete property"); }
                    else { r = dr; }
                } else if is_nullish(vb) {
                    ok = throw_type(es, "Cannot convert undefined or null to object");
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = if r { PV_TRUE } else { PV_FALSE };
            },
            101 => { // JOP_REGEX (zero-sync fast path!)
                let meta = es.jit_consts[aux];
                let rsrc = ((meta as! u32) as! i32) as i64;
                let rflags = (((meta >> 32) as! u32) as! i32) as i64;
                let ro, ok = regexp_create_as(es, intrinsic_in(es, world_realm(cur_world), P_REGEXP), rsrc, rflags);
                if !ok {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _, _ = regexp_create(es, rsrc, rflags);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, ro as i32);
            },
            102 => { // JOP_JNULLISH
                let u = es.jit_regs[rbase + a];
                if u == PV_UNDEF || u == PV_NULL {
                    es.jit_regs[rbase + b] = PV_UNDEF;
                    jpc = aux;
                }
            },
            103 => { // JOP_CHECK_OBJ
                let u = es.jit_regs[rbase + a];
                if u == PV_UNDEF || u == PV_NULL {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _ = throw_type(es, "Cannot destructure value as it is undefined or null.");
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
            },
            104 => { // JOP_TO_OBJ
                let u = es.jit_regs[rbase + b];
                if u >= PV_TAG && ((u >> 32) & 0xFFFF) == VK_OBJ {
                    es.jit_regs[rbase + a] = u;
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let o, ok = to_object(es, val_unpack(u));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = pv_tag(VK_OBJ, o as i32);
                }
            },
            105 => { // JOP_TO_KEY
                let u = es.jit_regs[rbase + b];
                if u < PV_TAG || ((u >> 32) & 0xFFFF) == VK_STR || ((u >> 32) & 0xFFFF) == VK_SYM {
                    es.jit_regs[rbase + a] = u;
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let k, ok = to_key(es, val_unpack(u));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(key_to_val(es, k));
                }
            },
            106 => { // JOP_DEF_ELEM
                let o: i64 = pv_r(es.jit_regs[rbase + a]);
                let vk = val_unpack(es.jit_regs[rbase + b]);
                let vv = val_unpack(es.jit_regs[rbase + c]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let key, ok = to_key(es, vk);
                if ok { define_own(es, o, key, vv, PF_DEFAULT); }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            107 => { // JOP_FOR_IN
                let v = val_unpack(es.jit_regs[rbase + b]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let keys, ready = for_in_keys(es, v);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ready { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                let en = obj_new(es, -1, OC_ITER);
                es.objs[en].a = ITK_ARRAY_VALUES;
                es.objs[en].b = keys;
                es.objs[en].c = 0;
                es.objs[en].d = if v.k == VK_OBJ { v.r } else { -1 };
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, en as i32);
            },
            108 => { // JOP_FOR_IN_NEXT
                let en: i64 = pv_r(es.jit_regs[rbase + b]);
                let keys = es.objs[en].b;
                let src = es.objs[en].d;
                var ok = true;
                loop {
                    let idx = es.objs[en].c;
                    if idx >= (es.objs[keys].el_len as i64) { jpc = aux; break; }
                    es.objs[en].c = idx + 1;
                    let ku = es.els[(es.objs[keys].el_start as i64) + idx];
                    if src >= 0 {
                        let kr: i64 = pv_r(ku);
                        var present = false;
                        if es.objs[src].cls == OC_PLAIN && es.strs[kr].atom == kr && own_prop(es, src, kr) >= 0 {
                            present = true;
                        } else {
                            let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                            let p2, okp = has_property(es, src, intern(es, kr));
                            jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                            if !okp { ok = false; break; }
                            present = p2;
                        }
                        if !present { continue; }
                    }
                    es.jit_regs[rbase + a] = ku;
                    break;
                }
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            109 => { // JOP_ARR_HOLE
                let ao: i64 = pv_r(es.jit_regs[rbase + a]);
                el_set(es, ao, es.objs[ao].el_len as i64, v_hole());
            },
            110 => { // JOP_THIS_GLOBAL
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, realm_this(es, cur_world) as i32);
            },
            111, 112, 113, 114 => { // JOP_CALL_GLOBAL2 / METHOD1 / GLOBAL_N / METHOD2 miss
                var fn_u: u64 = PV_UNDEF;
                var this_u: u64 = PV_UNDEF;
                var argc: i64 = 1;
                var a0_u: u64 = PV_UNDEF;
                var a1_u: u64 = PV_UNDEF;
                var arg_ptr: i64 = -1;
                var got_m = false;
                if op == 111 || op == 113 {
                    var got_g = false;
                    if world_off(cur_world) == 0 {
                        let ic = es.jit_ic[aux];
                        if ic.ver == jit_lver(es, cur_is_pre) && ic.obj == cur_global {
                            let idx: i64 = ic.prop;
                            if ic.kind == 2 && idx >= (es.objs[cur_global].first as i64) && idx <= (es.objs[cur_global].last as i64) &&
                               es.props[idx].key == ic.key && (es.props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
                                fn_u = es.props[idx].v; got_g = true;
                            } else if ic.kind == 1 && es.env_vals[idx] != PV_TDZ {
                                fn_u = es.env_vals[idx]; got_g = true;
                            }
                        }
                    }
                    if !got_g {
                        let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                        let gu, gok = jit_get_global(es, aux, cur_world, jf.tmpl as i64);
                        jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                        if !gok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                        fn_u = gu;
                    }
                    if op == 111 {
                        argc = 2; a0_u = es.jit_regs[rbase + b]; a1_u = es.jit_regs[rbase + c];
                    } else {
                        argc = c; arg_ptr = rbase + b;
                        if argc >= 1 { a0_u = es.jit_regs[arg_ptr]; }
                        if argc >= 2 { a1_u = es.jit_regs[arg_ptr + 1]; }
                    }
                } else {
                    this_u = es.jit_regs[rbase + b];
                    if op == 112 {
                        argc = 1; a0_u = es.jit_regs[rbase + c];
                    } else {
                        argc = 2; arg_ptr = rbase + c; a0_u = es.jit_regs[arg_ptr]; a1_u = es.jit_regs[arg_ptr + 1];
                    }
                    if world_off(cur_world) == 0 && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
                        let ic = es.jit_ic[aux];
                        if (ic.kind == 17 || ic.kind == 18) && ic.ver == jit_lver(es, cur_is_pre) {
                            let to: i64 = pv_r(this_u);
                            if es.objs[to].cls == OC_NODE && es.objs[to].proto == ic.obj &&
                               (!(es.kept_any && cur_is_pre) || es.objs[to].seed_idx != (SEED_KEPT as i32)) &&
                               (if ic.kind == 17 { es.objs[to].b <= 0 } else { es.objs[to].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(ic.key as i64)) }) &&
                               ((es.objs[to].absent & key_bit(ic.key as i64)) != 0 || ((es.objs[to].seed_idx < 0 || es.objs[to].seed_idx == (SEED_KEPT as i32)) && (es.objs[to].count == 0 || (es.objs[to].count <= 24 && jit_not_shadowed(es.props[..], es.objs[to].first as i64, ic.key))))) {
                                let hl_op = ic.off as i64;
                                let hl_fv = es.props[ic.prop].v;
                                let hl_f: i64 = if hl_fv >= PV_TAG && ((hl_fv >> 32) & 0xFFFF) == VK_OBJ { pv_r(hl_fv) } else { -1 };
                                let hres, hok = jit_call_host_leaf(es, hl_op, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, hl_f);
                                if hok {
                                    if hl_op == 0 { if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; } }
                                    es.jit_regs[rbase + a] = hres;
                                    continue;
                                }
                                fn_u = hl_fv;
                                got_m = true;
                            }
                        }
                    }
                    if !got_m {
                        let v, hit = jit_get_prop_fill(es, this_u, aux, cur_world, cur_is_pre);
                        if hit {
                            fn_u = v;
                        } else {
                            let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                            let r, ok = get(es, val_unpack(this_u), es.jit_ic[aux].key as i64);
                            jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                            if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            fn_u = val_pack(r);
                        }
                    }
                }
                var tmp_sp_saved: i64 = -1;
                if fn_u >= PV_TAG && ((fn_u >> 32) & 0xFFFF) == VK_OBJ {
                    var f: i64 = pv_r(fn_u);
                    var cls = es.objs[f].cls;
                    jit_unwrap_call(es, fn_u, this_u, a0_u, a1_u, arg_ptr, argc, f, cls, tmp_sp_saved);
                    if cls == OC_NATIVE {
                        let nid = es.objs[f].a;
                        let cur_in_trap = es.page_trap >= 0 && es.page_trap == es.fp + (es.jit_fp - base_jfp) + 1;
                        let res_u, handled, ok = jit_try_native_fast(es, f, nid, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, cur_is_pre, cur_in_trap);
                        if handled {
                            if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                            if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            es.jit_regs[rbase + a] = res_u;
                            continue;
                        }
                        if rfp == 0 && (nid == 328 || nid == 326 || nid == 327 || nid == 331 || nid == 332 || nid == 322 || nid == 323 || nid == 329 || nid == 807 || nid == 826) {
                            let hres, hhandled, hok = jit_try_arr_hof(
                                es, f, nid, this_u, a0_u, a1_u, argc,
                                fn_id, jpc, cur_jpc, rbase, a, cur_argc,
                                cur_fobj, cur_world, cur_outer_env, cur_osr_env,
                                cur_osr_base, cur_this_u, cur_is_pre,
                                base_jfp, limit, before, cached_fn_id
                            );
                            if hhandled {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if !hok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                                es.jit_regs[rbase + a] = hres;
                                continue;
                            }
                        }
                    } else if cls == OC_BOUND && rfp == 0 {
                        var bchain: i64[8] = [0; 8];
                        var bn_c: i64 = 0;
                        var bf = f;
                        var tot_ba: i64 = 0;
                        while es.objs[bf].cls == OC_BOUND && bn_c < 8 {
                            bchain[bn_c] = bf;
                            bn_c += 1;
                            tot_ba += (es.objs[bf].el_len as i64) - 1;
                            bf = es.objs[bf].a;
                        }
                        if es.objs[bf].cls == OC_FUNC && es.fp + (es.jit_fp - base_jfp) + 1 < MAX_JS_FRAMES {
                            let cfn_id = jit_get_fn_for_call(es, bf);
                            if cfn_id >= 0 {
                                let b_this_u = es.els[es.objs[bchain[bn_c - 1]].el_start as i64];
                                let cfn = es.jit_fns[cfn_id];
                                let cflags: i64 = cfn.flags;
                                let fw = fn_world(es.objs[bf].pv);
                                var c_this = b_this_u;
                                var this_ok = true;
                                if (cflags & (JF_FAST_SELF as i64)) == 0 && (cflags & TF_ARROW) == 0 && cfn.this_slot >= 0 && (cflags & TF_STRICT) == 0 {
                                    if c_this == PV_UNDEF || c_this == PV_NULL {
                                        c_this = pv_tag(VK_OBJ, realm_this(es, fw) as i32);
                                    } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
                                        let boxed, okb = to_object_in(es, val_unpack(c_this), world_realm(fw));
                                        if !okb { this_ok = false; } else { c_this = pv_tag(VK_OBJ, boxed as i32); }
                                    }
                                }
                                if !this_ok {
                                    if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                    jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                                }
                                var c_outer = es.objs[bf].b;
                                if c_outer <= -2 {
                                    c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                    es.objs[bf].b = c_outer;
                                }
                                let fr = JFrame {
                                    fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                    dst_reg: a as i16, argc: cur_argc as i16,
                                    fobj: cur_fobj as i32, world: cur_world as i32,
                                    outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                    osr_base: cur_osr_base as i32, this_u: cur_this_u,
                                };
                                if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                                else { es.jit_frames.push(fr); }
                                es.jit_fp += 1;

                                let tot_argc = tot_ba + argc;
                                let sp_tmp = es.sp;
                                if sp_tmp + tot_argc > es.stack.len { es.stack.resize(sp_tmp + tot_argc + 64, v_undef()); }
                                var wi = sp_tmp;
                                var ci = bn_c - 1;
                                while ci >= 0 {
                                    let bo = bchain[ci];
                                    let bl: i64 = es.objs[bo].el_len;
                                    let bs: i64 = es.objs[bo].el_start;
                                    for k in 1..bl { es.stack[wi] = val_unpack(es.els[bs + k]); wi += 1; }
                                    ci -= 1;
                                }
                                if arg_ptr >= 0 {
                                    for k in argc { es.stack[wi] = val_unpack(es.jit_regs[arg_ptr + k]); wi += 1; }
                                } else {
                                    if argc >= 1 { es.stack[wi] = val_unpack(a0_u); wi += 1; }
                                    if argc >= 2 { es.stack[wi] = val_unpack(a1_u); wi += 1; }
                                }
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; tmp_sp_saved = -1; }
                                let child_rbase = es.jit_sp;
                                let cnregs: i64 = cfn.nregs;
                                jit_ensure_regs(es, child_rbase + cnregs);
                                es.jit_sp = child_rbase + cnregs;
                                let cnslots: i64 = cfn.nslots;
                                for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                                if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                    c_outer = jit_init_own_env(es, bf, fw, cfn, c_outer, c_this, PV_UNDEF, tot_argc, child_rbase, sp_tmp, -1, PV_UNDEF, PV_UNDEF);
                                } else {
                                    if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                        if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                        let ctm = es.tmpls[cfn.tmpl];
                                        if ctm.home_slot >= 0 && es.objs[bf].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[bf].c as i32); }
                                        if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, bf as i32); }
                                        if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, bf, fw, cfn.tmpl as i64, tot_argc, sp_tmp, -1, PV_UNDEF, PV_UNDEF); }
                                    }
                                    if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, bf as i32); }
                                    if cfn.param_start >= 0 {
                                        let ncopy = min(tot_argc, cfn.nparams as i64);
                                        let ps: i64 = cfn.param_start;
                                        for k in ncopy { es.jit_regs[child_rbase + ps + k] = val_pack(es.stack[sp_tmp + k]); }
                                    }
                                    if (cflags & (JF_HAS_REST as i64)) != 0 {
                                        let rm = es.jit_ic[cfn.ic_len];
                                        es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, tot_argc, sp_tmp, -1, PV_UNDEF, PV_UNDEF);
                                    }
                                }
                                es.sp = sp_tmp;
                                fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                                cur_fobj = bf; cur_world = fw; cur_outer_env = c_outer;
                                cur_this_u = c_this; cur_argc = tot_argc; cur_osr_env = -1; cur_osr_base = 0;
                                continue;
                            }
                        }
                    } else if cls == OC_FUNC && rfp == 0 {
                        if !got_m {
                            let ft = es.objs[f].a;
                            if ft >= 0 && ft < es.tmpl_tier.len && es.tmpl_tier[ft] < -1 {
                                let hl_op = (-es.tmpl_tier[ft] as i64) - 2;
                                let hres, hok = jit_call_host_leaf(es, hl_op, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, f);
                                if hok {
                                    if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                    if hl_op == 0 { if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; } }
                                    es.jit_regs[rbase + a] = hres;
                                    continue;
                                }
                            }
                        }
                        let cfn_id = jit_get_fn_for_call(es, f);
                        if cfn_id >= 0 {
                            let cfn = es.jit_fns[cfn_id];
                            let cflags: i64 = cfn.flags;
                            let fw = fn_world(es.objs[f].pv);
                            var c_this = this_u;
                            var this_ok = true;
                            if (cflags & (JF_FAST_SELF as i64)) == 0 && (cflags & TF_ARROW) == 0 && cfn.this_slot >= 0 && (cflags & TF_STRICT) == 0 {
                                if c_this == PV_UNDEF || c_this == PV_NULL {
                                    c_this = pv_tag(VK_OBJ, realm_this(es, fw) as i32);
                                } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
                                    let boxed, okb = to_object_in(es, val_unpack(c_this), world_realm(fw));
                                    if !okb { this_ok = false; } else { c_this = pv_tag(VK_OBJ, boxed as i32); }
                                }
                            }
                            if !this_ok {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            if es.fp + (es.jit_fp - base_jfp) + 1 >= MAX_JS_FRAMES {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                                let _ = throw_range(es, "Maximum call stack size exceeded");
                                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top);
                                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            var sp_tmp: i64 = -1;
                            if tmp_sp_saved >= 0 {
                                sp_tmp = es.sp;
                                if sp_tmp + argc > es.stack.len { es.stack.resize(sp_tmp + argc + 64, v_undef()); }
                                for k in argc { es.stack[sp_tmp + k] = val_unpack(es.jit_regs[arg_ptr + k]); }
                                jit_clear_regs(es, tmp_sp_saved, es.jit_sp);
                                es.jit_sp = tmp_sp_saved;
                                tmp_sp_saved = -1;
                                arg_ptr = -1;
                            }
                            var c_outer = es.objs[f].b;
                            if c_outer <= -2 {
                                c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                es.objs[f].b = c_outer;
                            }
                            let fr = JFrame {
                                fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                dst_reg: a as i16, argc: cur_argc as i16,
                                fobj: cur_fobj as i32, world: cur_world as i32,
                                outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                osr_base: cur_osr_base as i32, this_u: cur_this_u,
                            };
                            if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                            else { es.jit_frames.push(fr); }
                            es.jit_fp += 1;

                            let child_rbase = es.jit_sp;
                            let cnregs: i64 = cfn.nregs;
                            jit_ensure_regs(es, child_rbase + cnregs);
                            es.jit_sp = child_rbase + cnregs;
                            let cnslots: i64 = cfn.nslots;
                            for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                            if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                c_outer = jit_init_own_env(es, f, fw, cfn, c_outer, c_this, PV_UNDEF, argc, child_rbase, sp_tmp, arg_ptr, a0_u, a1_u);
                            } else {
                                if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                    if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                    let ctm = es.tmpls[cfn.tmpl];
                                    if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
                                    if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                    if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, f, fw, cfn.tmpl as i64, argc, sp_tmp, arg_ptr, a0_u, a1_u); }
                                }
                                if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                if cfn.param_start >= 0 {
                                    let nc = min(argc, cfn.nparams as i64);
                                    let ps: i64 = cfn.param_start;
                                    if sp_tmp >= 0 {
                                        for k in nc { es.jit_regs[child_rbase + ps + k] = val_pack(es.stack[sp_tmp + k]); }
                                    } else if arg_ptr >= 0 {
                                        for k in nc { es.jit_regs[child_rbase + ps + k] = es.jit_regs[arg_ptr + k]; }
                                    } else {
                                        if nc >= 1 { es.jit_regs[child_rbase + ps] = a0_u; }
                                        if nc >= 2 { es.jit_regs[child_rbase + ps + 1] = a1_u; }
                                    }
                                }
                                if (cflags & (JF_HAS_REST as i64)) != 0 {
                                    let rm = es.jit_ic[cfn.ic_len];
                                    es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, argc, sp_tmp, arg_ptr, a0_u, a1_u);
                                }
                            }
                            fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                            cur_fobj = f; cur_world = fw; cur_outer_env = c_outer;
                            cur_this_u = c_this; cur_argc = argc; cur_osr_env = -1; cur_osr_base = 0;
                            continue;
                        }
                    }
                }
                if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                push(es, val_unpack(fn_u));
                push(es, val_unpack(this_u));
                if arg_ptr >= 0 {
                    for k in argc { push(es, val_unpack(es.jit_regs[arg_ptr + k])); }
                } else {
                    if argc >= 1 { push(es, val_unpack(a0_u)); }
                    if argc >= 2 { push(es, val_unpack(a1_u)); }
                }
                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                let ok = invoke(es, sp0 + 2, argc, false, v_undef());
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { es.sp = sp0; if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(pop(es));
            },
            115, 116 => { // JOP_GUARD_GLOBAL_FN / JOP_GUARD_METHOD_FN fallback when kept_any or world_off != 0
                let m2 = es.jit_consts[aux + 2];
                jpc = ((m2 as! u32) as! i32) as i64;
            },
            117 => { // JOP_GET_ITER
                let vu = es.jit_regs[rbase + c];
                if vu >= PV_TAG && ((vu >> 32) & 0xFFFF) == VK_OBJ &&
                   (!(es.kept_any && cur_is_pre) || es.objs[P_ARRAY].seed_idx != (SEED_KEPT as i32)) {
                    let vo: i64 = pv_r(vu);
                    if es.objs[vo].cls == OC_ARRAY && array_iter_pristine(es, vo) {
                        let it = obj_new(es, intrinsic_in(es, world_realm(cur_world), P_ARRAY_ITER), OC_ITER);
                        es.objs[it].a = ITK_ARRAY_VALUES;
                        es.objs[it].b = vo;
                        es.objs[it].c = 0;
                        es.jit_regs[rbase + a] = pv_tag(VK_OBJ, it as i32);
                        es.jit_regs[rbase + b] = pv_tag(VK_OBJ, NATIVE_ITER_NEXT_OBJ as i32);
                        continue;
                    }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let it, nx, ok = get_iterator(es, val_unpack(vu));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(it);
                es.jit_regs[rbase + b] = val_pack(nx);
            },
            118 => { // JOP_ITER_STEP slow
                let it = val_unpack(es.jit_regs[rbase + b]);
                let nx = val_unpack(es.jit_regs[rbase + b + 1]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let v, done, ok = iter_step(es, it, nx);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if done { jpc = aux; } else { es.jit_regs[rbase + a] = val_pack(v); }
            },
            119 => { // JOP_ITER_CLOSE
                let it = val_unpack(es.jit_regs[rbase + a]);
                if it.k != VK_UNDEF {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let ok = iter_close(es, it);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                }
            },
            120 => { // JOP_TRY_PUSH
                let h = ((es.jit_fp as! u64) & 0xFFFF) |
                        (((aux as! u64) & 0xFFFFFF) << 16) |
                        (((a as! u64) & 255) << 40) |
                        (((b as! u64) & 1) << 48);
                if 384 + jhp >= es.jit_ret_stack.len { es.jit_ret_stack.resize(384 + jhp + 64, 0); }
                es.jit_ret_stack[384 + jhp] = h;
                jhp += 1;
                es.jit_ret_stack[382] = jhp as! u64;
            },
            121 => { // JOP_TRY_POP
                if jhp > base_jhp { jhp -= 1; es.jit_ret_stack[382] = jhp as! u64; }
            },
            122 => {}, // JOP_LOOP_CATCH marker
            123 => { // JOP_CLOSE_THROW
                let it = val_unpack(es.jit_regs[rbase + a]);
                let e = val_unpack(es.jit_regs[rbase + c]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let closed = it.k == VK_UNDEF || iter_close(es, it);
                if closed || e.k != VK_RETSIG { es.exc = e; }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
            },
            124 => { // JOP_RETHROW
                es.exc = val_unpack(es.jit_regs[rbase + a]);
                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
            },
            125 => { // JOP_SAVE_COMPLETION
                if cur_osr_env >= 0 && cur_osr_base < es.stack.len {
                    es.jit_regs[rbase + a] = val_pack(es.stack[cur_osr_base]);
                    es.stack[cur_osr_base] = v_undef();
                } else {
                    es.jit_regs[rbase + a] = PV_UNDEF;
                }
            },
            127 => { // JOP_ITER_VALUE
                let it_u = es.jit_regs[rbase + b];
                if it_u == PV_UNDEF {
                    es.jit_regs[rbase + a] = PV_UNDEF;
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let v, done, ok = iter_step(es, val_unpack(it_u), val_unpack(es.jit_regs[rbase + c]));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    if done { es.jit_regs[rbase + b] = PV_UNDEF; es.jit_regs[rbase + a] = PV_UNDEF; }
                    else { es.jit_regs[rbase + a] = val_pack(v); }
                }
            },
            128 => { // JOP_ITER_REST
                let it_u = es.jit_regs[rbase + b];
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let arr = array_new(es);
                var ok = true;
                if it_u != PV_UNDEF {
                    let it = val_unpack(it_u);
                    let nx = val_unpack(es.jit_regs[rbase + c]);
                    loop {
                        let v, done, ok2 = iter_step(es, it, nx);
                        if !ok2 { ok = false; break; }
                        if done { break; }
                        el_push(es, arr, v);
                    }
                    es.jit_regs[rbase + b] = PV_UNDEF;
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, arr as i32);
            },
            129 => { // JOP_SPREAD_OBJ
                let o: i64 = pv_r(es.jit_regs[rbase + a]);
                let src = val_unpack(es.jit_regs[rbase + b]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let ok = copy_data_properties(es, o, src, -1, 0);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            130 => { // JOP_COPY_REST
                let src = val_unpack(es.jit_regs[rbase + b]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                for k in c { push(es, val_unpack(es.jit_regs[rbase + b + 1 + k])); }
                let o = plain_obj(es);
                let ok = copy_data_properties(es, o, src, sp0, c);
                es.sp = sp0;
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, o as i32);
            },
            131 => { // JOP_ARR_SPREAD
                let arr: i64 = pv_r(es.jit_regs[rbase + a]);
                let v = val_unpack(es.jit_regs[rbase + b]);
                var ok = true;
                if v.k == VK_OBJ && es.objs[v.r].cls == OC_ARRAY && array_iter_pristine(es, v.r) {
                    let n = es.objs[v.r].el_len;
                    for k in n {
                        var x = el_get(es, v.r, k);
                        if x.k == VK_HOLE { x = v_undef(); }
                        el_push(es, arr, x);
                    }
                } else if v.k == VK_STR && string_iter_pristine(es) {
                    array_spread_string(es, arr, v.r);
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let it, nx, ok2 = get_iterator(es, v);
                    if !ok2 { ok = false; }
                    else {
                        loop {
                            let x, done, ok3 = iter_step(es, it, nx);
                            if !ok3 { ok = false; break; }
                            if done { break; }
                            el_push(es, arr, x);
                        }
                    }
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                }
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            132 => { // JOP_INIT_FIELDS
                let fu = es.jit_regs[rbase + a];
                if fu >= PV_TAG && ((fu >> 32) & 0xFFFF) == VK_OBJ {
                    let fo: i64 = pv_r(fu);
                    if es.objs[fo].d >= 0 {
                        let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                        let ok = init_fields(es, fo, val_unpack(es.jit_regs[rbase + b]));
                        jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                        if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    }
                }
            },
            133 => { // JOP_SET_FN_NAME
                let fu = es.jit_regs[rbase + a];
                if fu >= PV_TAG && ((fu >> 32) & 0xFFFF) == VK_OBJ {
                    set_fn_name_from_key(es, pv_r(fu), val_unpack(es.jit_regs[rbase + b]), A_EMPTY);
                }
            },
            134 => { // JOP_THROW_CONST
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let _ = throw_type(es, "Assignment to constant variable.");
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
            },
            135 => { // JOP_THROW_TDZ
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let _ = throw_tdz(es, aux);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
            },
            137 => { // JOP_SET_HOME_OBJ
                let fu = es.jit_regs[rbase + a];
                let ou = es.jit_regs[rbase + b];
                if fu >= PV_TAG && ((fu >> 32) & 0xFFFF) == VK_OBJ && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let fo: i64 = pv_r(fu);
                    es.objs[fo].c = pv_r(ou);
                    if aux != 0 && es.objs[fo].cls == OC_FUNC && es.tmpls[es.objs[fo].a].name < 0 {
                        set_fn_name_from_key(es, fo, val_unpack(es.jit_regs[rbase + c]), A_EMPTY);
                    }
                }
            },
            138 => { // JOP_SET_PROTO_LIT
                let ou = es.jit_regs[rbase + a];
                let pu = es.jit_regs[rbase + b];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o: i64 = pv_r(ou);
                    proto_touch(es, o);
                    if pu >= PV_TAG && ((pu >> 32) & 0xFFFF) == VK_OBJ { es.objs[o].proto = pv_r(pu); }
                    else if pu == PV_NULL { es.objs[o].proto = -1; }
                }
            },
            139 => { // JOP_CALL_SPREAD
                let cb = rbase + b;
                var fn_u = es.jit_regs[cb];
                var this_u = es.jit_regs[cb + 1];
                let arr_o: i64 = pv_r(es.jit_regs[cb + 2]);
                var argc: i64 = es.objs[arr_o].el_len;
                var sp_off: i64 = 0;
                var a0_u: u64 = PV_UNDEF;
                var a1_u: u64 = PV_UNDEF;
                var arg_ptr: i64 = -1;
                var tmp_sp_saved: i64 = -1;
                var mat_args = false;
                var done_sp = false;
                if fn_u >= PV_TAG && ((fn_u >> 32) & 0xFFFF) == VK_OBJ {
                    var f: i64 = pv_r(fn_u);
                    var cls = es.objs[f].cls;
                    let arr_dense = es.objs[arr_o].el_len <= es.objs[arr_o].el_cap;
                    let arr_s: i64 = es.objs[arr_o].el_start;
                    if argc <= 64 {
                        if argc == 0 {
                            mat_args = true;
                        } else if argc == 1 {
                            let e0 = if arr_dense { es.els[arr_s] } else { val_pack(el_get(es, arr_o, 0)) };
                            a0_u = if e0 == PV_HOLE { PV_UNDEF } else { e0 };
                            mat_args = true;
                        } else if argc == 2 {
                            let e0 = if arr_dense { es.els[arr_s] } else { val_pack(el_get(es, arr_o, 0)) };
                            let e1 = if arr_dense { es.els[arr_s + 1] } else { val_pack(el_get(es, arr_o, 1)) };
                            a0_u = if e0 == PV_HOLE { PV_UNDEF } else { e0 };
                            a1_u = if e1 == PV_HOLE { PV_UNDEF } else { e1 };
                            mat_args = true;
                        } else {
                            tmp_sp_saved = es.jit_sp;
                            let dst = es.jit_sp;
                            jit_ensure_regs(es, dst + argc);
                            if arr_dense {
                                for k in argc {
                                    let ek = es.els[arr_s + k];
                                    es.jit_regs[dst + k] = if ek == PV_HOLE { PV_UNDEF } else { ek };
                                }
                            } else {
                                for k in argc {
                                    let ek = val_pack(el_get(es, arr_o, k));
                                    es.jit_regs[dst + k] = if ek == PV_HOLE { PV_UNDEF } else { ek };
                                }
                            }
                            es.jit_sp = dst + argc;
                            arg_ptr = dst;
                            a0_u = es.jit_regs[dst];
                            a1_u = es.jit_regs[dst + 1];
                            mat_args = true;
                        }
                        jit_unwrap_call(es, fn_u, this_u, a0_u, a1_u, arg_ptr, argc, f, cls, tmp_sp_saved);
                    } else {
                        var u_i: i64 = 0;
                        while u_i < 4 {
                            if cls == OC_BOUND && es.objs[f].el_len == 1 {
                                this_u = es.els[es.objs[f].el_start as i64];
                                f = es.objs[f].a;
                                fn_u = pv_tag(VK_OBJ, f as i32);
                                cls = es.objs[f].cls;
                                u_i += 1;
                                continue;
                            }
                            if cls == OC_NATIVE && es.objs[f].a == 201 &&
                               this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
                                let f2: i64 = pv_r(this_u);
                                let cls2 = es.objs[f2].cls;
                                if cls2 == OC_NATIVE || cls2 == OC_FUNC || cls2 == OC_BOUND {
                                    fn_u = this_u; f = f2; cls = cls2;
                                    if argc == 0 {
                                        this_u = PV_UNDEF;
                                    } else {
                                        let e0 = if arr_dense { es.els[arr_s + sp_off] } else { val_pack(el_get(es, arr_o, sp_off)) };
                                        this_u = if e0 == PV_HOLE { PV_UNDEF } else { e0 };
                                        sp_off += 1; argc -= 1;
                                    }
                                    u_i += 1;
                                    continue;
                                }
                            }
                            break;
                        }
                    }
                    if cls == OC_NATIVE {
                        let nid = es.objs[f].a;
                        if nid == 310 && this_u >= PV_TAG && ((this_u >> 32) & 0xFFFF) == VK_OBJ {
                            let ao: i64 = pv_r(this_u);
                            if es.objs[ao].cls == OC_ARRAY && es.objs[ao].extensible && es.objs[ao].count == 0 &&
                               es.objs[ao].seed_idx == -1 && pv_k(es.objs[ao].pv) != VK_BOOL && pv_r(es.objs[ao].pv) == 0 {
                                let apo: i64 = es.objs[ao].proto;
                                let ap_ok = if apo == P_ARRAY { jit_realm_arr_plain(es, 0) }
                                            else if apo >= 0 {
                                                let r_o = es.objs[apo].owner_realm as i64;
                                                r_o >= 0 && apo == intrinsic_in(es, r_o, P_ARRAY) && jit_realm_arr_plain(es, r_o)
                                            } else { false };
                                if ap_ok {
                                    let cur_len: i64 = es.objs[ao].el_len;
                                    if cur_len + argc <= 4294967295 {
                                        if mat_args {
                                            if arg_ptr >= 0 {
                                                for k in argc { el_push(es, ao, val_unpack(es.jit_regs[arg_ptr + k])); }
                                            } else {
                                                if argc >= 1 { el_push(es, ao, val_unpack(a0_u)); }
                                                if argc >= 2 { el_push(es, ao, val_unpack(a1_u)); }
                                            }
                                        } else {
                                            for k in argc { el_push(es, ao, el_get(es, arr_o, sp_off + k)); }
                                        }
                                        es.jit_regs[rbase + a] = val_pack_num((es.objs[ao].el_len as i64) as f64);
                                        if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; tmp_sp_saved = -1; }
                                        done_sp = true;
                                    }
                                }
                            }
                        } else if mat_args {
                            let cur_in_trap = es.page_trap >= 0 && es.page_trap == es.fp + (es.jit_fp - base_jfp) + 1;
                            let res_u, handled, ok = jit_try_native_fast(es, f, nid, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, cur_is_pre, cur_in_trap);
                            if handled {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                                es.jit_regs[rbase + a] = res_u;
                                continue;
                            }
                            if rfp == 0 && (nid == 328 || nid == 326 || nid == 327 || nid == 331 || nid == 332 || nid == 322 || nid == 323 || nid == 329 || nid == 807 || nid == 826) {
                                let hres, hhandled, hok = jit_try_arr_hof(
                                    es, f, nid, this_u, a0_u, a1_u, argc,
                                    fn_id, jpc, cur_jpc, rbase, a, cur_argc,
                                    cur_fobj, cur_world, cur_outer_env, cur_osr_env,
                                    cur_osr_base, cur_this_u, cur_is_pre,
                                    base_jfp, limit, before, cached_fn_id
                                );
                                if hhandled {
                                    if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                    if !hok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                                    es.jit_regs[rbase + a] = hres;
                                    continue;
                                }
                            }
                        }
                    } else if cls == OC_FUNC && rfp == 0 {
                        let ft = es.objs[f].a;
                        if mat_args && ft >= 0 && ft < es.tmpl_tier.len && es.tmpl_tier[ft] < -1 {
                            let hl_op = (-es.tmpl_tier[ft] as i64) - 2;
                            let hres, hok = jit_call_host_leaf(es, hl_op, this_u, a0_u, a1_u, arg_ptr, argc, cur_world, f);
                            if hok {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if hl_op == 0 { if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; } }
                                es.jit_regs[rbase + a] = hres;
                                continue;
                            }
                        }
                        let cfn_id = jit_get_fn_for_call(es, f);
                        if cfn_id >= 0 && es.fp + (es.jit_fp - base_jfp) + 1 < MAX_JS_FRAMES {
                            let cfn = es.jit_fns[cfn_id];
                            let cflags: i64 = cfn.flags;
                            let fw = fn_world(es.objs[f].pv);
                            var c_this = this_u;
                            var this_ok = true;
                            if (cflags & (JF_FAST_SELF as i64)) == 0 && (cflags & TF_ARROW) == 0 && cfn.this_slot >= 0 && (cflags & TF_STRICT) == 0 {
                                if c_this == PV_UNDEF || c_this == PV_NULL {
                                    c_this = pv_tag(VK_OBJ, realm_this(es, fw) as i32);
                                } else if c_this < PV_TAG || ((c_this >> 32) & 0xFFFF) != VK_OBJ {
                                    let boxed, okb = to_object_in(es, val_unpack(c_this), world_realm(fw));
                                    if !okb { this_ok = false; } else { c_this = pv_tag(VK_OBJ, boxed as i32); }
                                }
                            }
                            if !this_ok {
                                if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                                jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                            }
                            var c_outer = es.objs[f].b;
                            if c_outer <= -2 {
                                c_outer = seed_env_for(es, world_realm(fw), -2 - c_outer);
                                es.objs[f].b = c_outer;
                            }
                            let fr = JFrame {
                                fn_id: fn_id as i32, jpc: jpc as i32, rbase: rbase as i32,
                                dst_reg: a as i16, argc: cur_argc as i16,
                                fobj: cur_fobj as i32, world: cur_world as i32,
                                outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
                                osr_base: cur_osr_base as i32, this_u: cur_this_u,
                            };
                            if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = fr; }
                            else { es.jit_frames.push(fr); }
                            es.jit_fp += 1;

                            let sp_tmp = es.sp;
                            if sp_tmp + argc > es.stack.len { es.stack.resize(sp_tmp + argc + 64, v_undef()); }
                            if mat_args {
                                if arg_ptr >= 0 {
                                    for k in argc { es.stack[sp_tmp + k] = val_unpack(es.jit_regs[arg_ptr + k]); }
                                } else {
                                    if argc >= 1 { es.stack[sp_tmp] = val_unpack(a0_u); }
                                    if argc >= 2 { es.stack[sp_tmp + 1] = val_unpack(a1_u); }
                                }
                            } else {
                                for k in argc { es.stack[sp_tmp + k] = el_get(es, arr_o, sp_off + k); }
                            }
                            if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; tmp_sp_saved = -1; }
                            let child_rbase = es.jit_sp;
                            let cnregs: i64 = cfn.nregs;
                            jit_ensure_regs(es, child_rbase + cnregs);
                            es.jit_sp = child_rbase + cnregs;
                            let cnslots: i64 = cfn.nslots;
                            for k in cnslots { es.jit_regs[child_rbase + k] = PV_UNDEF; }
                            if (cflags & (JF_OWN_ENV as i64)) != 0 {
                                c_outer = jit_init_own_env(es, f, fw, cfn, c_outer, c_this, PV_UNDEF, argc, child_rbase, sp_tmp, -1, PV_UNDEF, PV_UNDEF);
                            } else {
                                if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                    if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                    let ctm = es.tmpls[cfn.tmpl];
                                    if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
                                    if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                    if ctm.args_slot >= 0 { es.jit_regs[child_rbase + (ctm.args_slot as i64)] = jit_make_arguments(es, f, fw, cfn.tmpl as i64, argc, sp_tmp, -1, PV_UNDEF, PV_UNDEF); }
                                }
                                if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                if cfn.param_start >= 0 {
                                    let ncopy = min(argc, cfn.nparams as i64);
                                    let ps: i64 = cfn.param_start;
                                    for k in ncopy { es.jit_regs[child_rbase + ps + k] = val_pack(es.stack[sp_tmp + k]); }
                                }
                                if (cflags & (JF_HAS_REST as i64)) != 0 {
                                    let rm = es.jit_ic[cfn.ic_len];
                                    es.jit_regs[child_rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, argc, sp_tmp, -1, PV_UNDEF, PV_UNDEF);
                                }
                            }
                            es.sp = sp_tmp;
                            fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                            cur_fobj = f; cur_world = fw; cur_outer_env = c_outer;
                            cur_this_u = c_this; cur_argc = argc; cur_osr_env = -1; cur_osr_base = 0;
                            continue;
                        }
                    }
                }
                if !done_sp {
                    if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns = 0; }
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let sp0 = es.sp;
                    push(es, val_unpack(fn_u));
                    push(es, val_unpack(this_u));
                    if mat_args {
                        if arg_ptr >= 0 {
                            for k in argc { push(es, val_unpack(es.jit_regs[arg_ptr + k])); }
                        } else {
                            if argc >= 1 { push(es, val_unpack(a0_u)); }
                            if argc >= 2 { push(es, val_unpack(a1_u)); }
                        }
                    } else {
                        for k in argc { push(es, el_get(es, arr_o, sp_off + k)); }
                    }
                    if tmp_sp_saved >= 0 { jit_clear_regs(es, tmp_sp_saved, es.jit_sp); es.jit_sp = tmp_sp_saved; }
                    let ok = invoke(es, sp0 + 2, argc, false, v_undef());
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { es.sp = sp0; if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(pop(es));
                }
            },
            140 => { // JOP_DEF_ACCESSOR
                let o: i64 = pv_r(es.jit_regs[rbase + a]);
                let ku = es.jit_regs[rbase + b];
                let fo: i64 = pv_r(es.jit_regs[rbase + c]);
                let kind = aux & 3;
                let en = (aux >> 2) & 1;
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let key, ok = to_key(es, val_unpack(ku));
                if ok {
                    var fl = PF_CONF;
                    if en != 0 { fl = fl | PF_ENUM; }
                    set_accessor_name(es, fo, key, kind);
                    if kind == 1 { put_accessor(es, o, key, fo, -1, fl); }
                    else { put_accessor(es, o, key, -1, fo, fl); }
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            141 => { // JOP_GET_SUPER
                let home = val_unpack(es.jit_regs[rbase + b]);
                let thisv = val_unpack(es.jit_regs[rbase + b + 1]);
                let k = val_unpack(es.jit_regs[rbase + b + 2]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                var ok = true;
                var rv = v_undef();
                let key, ok2 = to_key(es, k);
                if !ok2 { ok = false; }
                else if home.k != VK_OBJ { ok = throw_syntax(es, "'super' keyword unexpected here"); }
                else {
                    let proto = es.objs[home.r].proto;
                    if proto < 0 { ok = throw_type(es, "Cannot read super property of null"); }
                    else {
                        let v, ok3 = get_from(es, proto, key, thisv);
                        if ok3 { rv = v; } else { ok = false; }
                    }
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                cached_fn_id = -1;
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(rv);
            },
            142 => { // JOP_SET_SUPER
                let home = val_unpack(es.jit_regs[rbase + b]);
                let thisv = val_unpack(es.jit_regs[rbase + b + 1]);
                let k = val_unpack(es.jit_regs[rbase + b + 2]);
                let v = val_unpack(es.jit_regs[rbase + b + 3]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                var ok = true;
                let key, ok2 = to_key(es, k);
                if !ok2 { ok = false; }
                else { ok = set_super(es, home, key, v, thisv); }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                cached_fn_id = -1;
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(v);
            },
            143 => { // JOP_CLASS
                let meta_w = es.jit_consts[aux];
                let ct: i64 = ((meta_w >> 32) as! i32) as i64;
                let nm: i64 = ((meta_w as! u32) as! i32) as i64;
                let wr = world_realm(cur_world);
                var proto_parent = intrinsic_in(es, wr, P_OBJECT);
                var ctor_parent = intrinsic_in(es, wr, P_FUNCTION);
                var ok = true;
                if b != 255 {
                    let sv = val_unpack(es.jit_regs[rbase + b]);
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    if sv.k == VK_NULL { proto_parent = -1; }
                    else if !is_ctor(es, sv) { ok = throw_type(es, "Class extends value is not a constructor or null"); }
                    else {
                        let pp, ok2 = get(es, sv, A_PROTOTYPE);
                        if !ok2 { ok = false; }
                        else if pp.k == VK_OBJ { proto_parent = pp.r; }
                        else if pp.k == VK_NULL { proto_parent = -1; }
                        else { ok = throw_type(es, "Class extends value does not have valid prototype property"); }
                        ctor_parent = sv.r;
                    }
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    cached_fn_id = -1;
                }
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                var env_for_c: i64 = -1;
                if c != 0 {
                    env_for_c = cur_outer_env;
                    var npad = c - 1;
                    while npad > 0 {
                        env_for_c = env_new(es, env_for_c, 0);
                        npad -= 1;
                    }
                }
                let proto = obj_new_in(es, world_realm(cur_world), proto_parent, OC_PLAIN);
                let ctor = closure_in_world(es, ct, env_for_c, cur_world);
                es.objs[ctor].proto = ctor_parent as i32;
                es.objs[ctor].ctor = true;
                es.objs[ctor].c = proto;
                add_prop(es, ctor, A_LENGTH, v_int(es.tmpls[ct].nparams), PF_CONF);
                add_prop(es, ctor, A_NAME, v_str(if nm >= 0 { nm } else { A_EMPTY }), PF_CONF);
                add_prop(es, ctor, A_PROTOTYPE, v_obj(proto), 0);
                add_prop(es, proto, A_CONSTRUCTOR, v_obj(ctor), PF_HIDDEN);
                es.tmpls[ct].name = nm as i32;
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, ctor as i32);
                es.jit_regs[rbase + a + 1] = pv_tag(VK_OBJ, proto as i32);
            },
            144 => { // JOP_CLASS_METHOD
                let ctor: i64 = pv_r(es.jit_regs[rbase + a]);
                let proto: i64 = pv_r(es.jit_regs[rbase + a + 1]);
                let k = val_unpack(es.jit_regs[rbase + a + 2]);
                let f = val_unpack(es.jit_regs[rbase + a + 3]);
                let target = if c != 0 { ctor } else { proto };
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let key, ok = to_key(es, k);
                if ok {
                    es.objs[f.r].c = target;
                    if c == 0 && private_key(es, key) {
                        if b == CM_METHOD { set_fn_name_from_key(es, f.r, k, A_EMPTY); }
                        else { set_accessor_name(es, f.r, key, if b == CM_GET { 1 } else { 2 }); }
                        add_class_field(es, ctor, k, f);
                    } else if b == CM_METHOD {
                        set_fn_name_from_key(es, f.r, key_to_val(es, key), A_EMPTY);
                        put_prop(es, target, key, f, if private_key(es, key) { 0 } else { PF_HIDDEN });
                    } else if b == CM_GET {
                        set_accessor_name(es, f.r, key, 1);
                        put_accessor(es, target, key, f.r, -1, PF_CONF);
                    } else {
                        set_accessor_name(es, f.r, key, 2);
                        put_accessor(es, target, key, -1, f.r, PF_CONF);
                    }
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                cached_fn_id = -1;
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            145 => { // JOP_CLASS_FIELD
                let ctor: i64 = pv_r(es.jit_regs[rbase + a]);
                let proto: i64 = pv_r(es.jit_regs[rbase + a + 1]);
                let k = val_unpack(es.jit_regs[rbase + a + 2]);
                let f = val_unpack(es.jit_regs[rbase + a + 3]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                var ok = true;
                let key, ok2 = to_key(es, k);
                if !ok2 { ok = false; }
                else if b != 0 {
                    var v = v_undef();
                    if f.k == VK_OBJ {
                        es.objs[f.r].c = ctor;
                        let r, ok3 = call0(es, f, v_obj(ctor));
                        if !ok3 { ok = false; }
                        v = r;
                        if ok && v.k == VK_OBJ && es.objs[v.r].cls == OC_FUNC { set_fn_name_from_key(es, v.r, key_to_val(es, key), A_EMPTY); }
                    }
                    if ok { define_own(es, ctor, key, v, if private_key(es, key) { PF_WRITE } else { PF_DEFAULT }); }
                } else {
                    if f.k == VK_OBJ { es.objs[f.r].c = proto; }
                    add_class_field(es, ctor, key_to_val(es, key), f);
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                cached_fn_id = -1;
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            146 => { // JOP_CLASS_STATIC_BLOCK
                let ctor: i64 = pv_r(es.jit_regs[rbase + a]);
                let f = val_unpack(es.jit_regs[rbase + a + 2]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                es.objs[f.r].c = ctor;
                let _, ok = call0(es, f, v_obj(ctor));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                cached_fn_id = -1;
                if !ok { if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; } jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            147 => { // JOP_ARG_MAP
                let o_u = if c != 0 { es.env_vals[(es.envs[cur_outer_env].start as i64) + a] } else { es.jit_regs[rbase + a] };
                if o_u >= PV_TAG && ((o_u >> 32) & 0xFFFF) == VK_OBJ {
                    let o: i64 = pv_r(o_u);
                    if es.objs[o].cls == OC_ARGUMENTS {
                        let alen = min(es.objs[o].el_len as i64, 31);
                        es.objs[o].a = aux & (((1 as i64) << alen) - 1);
                        es.objs[o].b = es.objs[o].a;
                    }
                }
                if c != 0 { es.env_vals[(es.envs[cur_outer_env].start as i64) + b] = o_u; }
                else { es.jit_regs[rbase + b] = o_u; }
            },
            148, 149 => { // JOP_ARG_LOAD / JOP_ARG_SYNC
                var o_u: u64 = PV_UNDEF;
                if b == 0 {
                    o_u = es.jit_regs[rbase + aux];
                } else {
                    var e = cur_outer_env;
                    var h = b - 1;
                    while h > 0 && e >= 0 { e = es.envs[e].parent as i64; h -= 1; }
                    if e >= 0 { o_u = es.env_vals[(es.envs[e].start as i64) + aux]; }
                }
                if o_u >= PV_TAG && ((o_u >> 32) & 0xFFFF) == VK_OBJ {
                    let at = shared_arg(es, pv_r(o_u), c);
                    if at >= 0 {
                        if op == 148 { es.jit_regs[rbase + a] = es.els[at]; }
                        else { es.els[at] = es.jit_regs[rbase + a]; }
                    }
                }
            },
            150 => { // JOP_SUPER_CALL
                let cb = rbase + b;
                let self_u = es.jit_regs[cb];
                let nt_u = es.jit_regs[cb + 1];
                let argc = c;
                let parent: i64 = if self_u >= PV_TAG && ((self_u >> 32) & 0xFFFF) == VK_OBJ { es.objs[pv_r(self_u)].proto } else { -1 };
                if parent < 0 || !es.objs[parent].ctor {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _ = throw_type(es, "Super constructor is not a constructor");
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                var fast_sup = false;
                if rfp == 0 {
                    let nret, ran, ok = jit_try_fast_construct(
                        es, parent, nt_u, cb + 2, argc,
                        fn_id, jpc, rbase, a, cur_argc,
                        cur_fobj, cur_world, cur_outer_env, cur_osr_env,
                        cur_osr_base, cur_this_u, base_jfp, cur_is_pre, limit
                    );
                    if ran {
                        cached_fn_id = -1;
                        fast_sup = true;
                        if !ok {
                            if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                            jit_unwind(es, base_jfp, base_jsp, init_top);
                            return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                        }
                        es.jit_regs[rbase + a] = nret;
                    }
                }
                if !fast_sup {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let sp0 = es.sp;
                    push(es, v_obj(parent));
                    push(es, v_undef());
                    for k in argc { push(es, val_unpack(es.jit_regs[cb + 2 + k])); }
                    let ok = invoke(es, sp0 + 2, argc, true, val_unpack(nt_u));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    cached_fn_id = -1;
                    if !ok {
                        es.sp = sp0;
                        if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                        jit_unwind(es, base_jfp, base_jsp, init_top);
                        return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                    }
                    es.jit_regs[rbase + a] = val_pack(pop(es));
                }
            },
            151 => { // JOP_SUPER_CALL_SPREAD
                let cb = rbase + b;
                let self_u = es.jit_regs[cb];
                let nt_u = es.jit_regs[cb + 1];
                let arr_u = es.jit_regs[cb + 2];
                let parent: i64 = if self_u >= PV_TAG && ((self_u >> 32) & 0xFFFF) == VK_OBJ { es.objs[pv_r(self_u)].proto } else { -1 };
                if parent < 0 || !es.objs[parent].ctor {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _ = throw_type(es, "Super constructor is not a constructor");
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                push(es, v_obj(parent));
                push(es, v_undef());
                let arr: i64 = pv_r(arr_u);
                let argc: i64 = es.objs[arr].el_len;
                for k in argc { push(es, el_get(es, arr, k)); }
                let ok = invoke(es, sp0 + 2, argc, true, val_unpack(nt_u));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                cached_fn_id = -1;
                if !ok {
                    es.sp = sp0;
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                es.jit_regs[rbase + a] = val_pack(pop(es));
            },
            152 => { // JOP_DEFAULT_SUPER
                let parent: i64 = es.objs[cur_fobj].proto;
                if parent < 0 || !es.objs[parent].ctor {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _ = throw_type(es, "Super constructor is not a constructor");
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                let nt_slot: i64 = es.tmpls[jf.tmpl].newtarget_slot;
                let nt_u = if nt_slot >= 0 {
                    if (jf.flags & JF_OWN_ENV) != 0 { es.env_vals[es.envs[cur_outer_env].start + nt_slot] }
                    else { es.jit_regs[rbase + nt_slot] }
                } else { PV_UNDEF };
                var res_u: u64 = PV_UNDEF;
                var fast_sup = false;
                if init_arg_ptr >= 0 && rfp == 0 {
                    let nret, ran, ok = jit_try_fast_construct(
                        es, parent, nt_u, init_arg_ptr, cur_argc,
                        fn_id, jpc, rbase, -1, cur_argc,
                        cur_fobj, cur_world, cur_outer_env, cur_osr_env,
                        cur_osr_base, cur_this_u, base_jfp, cur_is_pre, limit
                    );
                    if ran {
                        cached_fn_id = -1;
                        fast_sup = true;
                        if !ok {
                            if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                            jit_unwind(es, base_jfp, base_jsp, init_top);
                            return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                        }
                        res_u = nret;
                    }
                }
                if !fast_sup {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let sp0 = es.sp;
                    push(es, v_obj(parent));
                    push(es, v_undef());
                    let eff_argc = if init_arg_ptr >= 0 { cur_argc } else { 0 };
                    for k in eff_argc { push(es, val_unpack(es.jit_regs[init_arg_ptr + k])); }
                    let ok = invoke(es, sp0 + 2, eff_argc, true, val_unpack(nt_u));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    cached_fn_id = -1;
                    if !ok {
                        es.sp = sp0;
                        if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                        jit_unwind(es, base_jfp, base_jsp, init_top);
                        return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                    }
                    res_u = val_pack(pop(es));
                }
                let ts: i64 = jf.this_slot;
                if ts >= 0 {
                    if (jf.flags & JF_OWN_ENV) != 0 { es.env_vals[es.envs[cur_outer_env].start + ts] = res_u; }
                    else { es.jit_regs[rbase + ts] = res_u; }
                }
                cur_this_u = res_u;
                if es.objs[cur_fobj].d >= 0 {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let ok = init_fields(es, cur_fobj, val_unpack(res_u));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    cached_fn_id = -1;
                    if !ok {
                        if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                        jit_unwind(es, base_jfp, base_jsp, init_top);
                        return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                    }
                }
            },
            153 => { // JOP_INIT_THIS
                let vu = es.jit_regs[rbase + a];
                var already = false;
                if b == 0 {
                    if es.jit_regs[rbase + aux] != PV_TDZ { already = true; }
                    else {
                        es.jit_regs[rbase + aux] = vu;
                        if aux == jf.this_slot { cur_this_u = vu; }
                    }
                } else {
                    var e = cur_outer_env;
                    var h = b - 1;
                    while h > 0 { e = es.envs[e].parent; h -= 1; }
                    let eslot = es.envs[e].start + aux;
                    if es.env_vals[eslot] != PV_TDZ { already = true; }
                    else {
                        es.env_vals[eslot] = vu;
                        if b == 1 && (jf.flags & JF_OWN_ENV) != 0 && aux == jf.this_slot { cur_this_u = vu; }
                    }
                }
                if already {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _ = throw_ref(es, "Super constructor may only be called once");
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
            },
            _ => {
                if jhp > base_jhp && jit_catch_exc(es, base_jhp, jhp, cur_bc, fn_id, jpc, rbase, rfp, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, cur_osr_base, cached_fn_id) { prefer_call = false; continue; }
                jit_unwind(es, base_jfp, base_jsp, init_top);
                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
            },
        }
    }
    return JIT_DONE_OK, PV_UNDEF, 0;
}

// ---------------------------------------------------------------------------
// VM Tier Entry Points

fn jit_precompile_prelude(es: Es&) {
    if es.gc_host || es.quiet_tmpls <= 0 || es.realms.len == 0 { return; }
    jit_sync_state(es);
    let hooks = es.realms[0].hooks;
    if hooks < 0 || hooks >= es.objs.len { return; }
    let key = atom(es, "_prejit");
    if key < 0 { return; }
    let p = own_prop(es, hooks, key);
    if p < 0 { return; }
    let av = val_unpack(es.props[p].v);
    if av.k != VK_OBJ || es.objs[av.r].cls != OC_ARRAY { return; }
    let arr = av.r;
    let n: i64 = es.objs[arr].el_len;
    if n <= 0 { return; }
    if es.jit_tmpl_state.len < es.tmpls.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    let s0: i64 = es.objs[arr].el_start;
    for i in n {
        let u = es.els[s0 + i];
        if u < PV_TAG || ((u >> 32) & 0xFFFF) != VK_OBJ { continue; }
        let fo: i64 = pv_r(u);
        if es.objs[fo].cls != OC_FUNC { continue; }
        let t = es.objs[fo].a;
        if t < 0 || t >= es.quiet_tmpls || t >= es.tmpls.len || es.jit_tmpl_state[t] != 0 { continue; }
        let fn_id = jit_compile(es, t);
        es.jit_tmpl_state[t] = if fn_id >= 0 { (JIT_FN_BASE + fn_id) as i32 } else { -1 };
    }
    if es.jit_fns.len > 0 {
        es.jit_pre_tmpls = min(es.quiet_tmpls, es.jit_tmpl_state.len);
        es.jit_pre_fns = es.jit_fns.len;
        es.jit_pre_code = es.jit_code.len;
        es.jit_pre_ops = es.jit_ops.len;
        es.jit_pre_bc = es.jit_bc.len;
        es.jit_pre_f64s = es.jit_f64s.len;
        es.jit_pre_consts = es.jit_consts.len;
        es.jit_pre_ic = es.jit_ic.len;
        es.jit_pre_osr = es.jit_osr.len;
    }
}

recursive fn jit_try_call(es: Es&, f: i64, argbase: i64, argc: i64) -> bool, bool {
    if es.loading_prelude || es.debug_step != 0 || es.debug_bps.count > 0 || es.in_pause_loop { return false, true; }
    let fw = fn_world(es.objs[f].pv);
    if es.realms[world_realm(fw)].debug_mask != 0 { return false, true; }
    jit_sync_state(es);
    let fn_id = jit_get_fn_for_call(es, f);
    if fn_id < 0 { return false, true; }
    if es.jit_fns[fn_id].short { return false, true; }
    if es.fp >= MAX_JS_FRAMES || es.depth + es.jit_depth >= MAX_RUNS { return false, true; }

    let jf = es.jit_fns[fn_id];
    let flags: i64 = jf.flags;
    var thisv = es.stack[argbase - 1];
    if (flags & (JF_FAST_SELF as i64)) == 0 && (flags & TF_ARROW) == 0 && jf.this_slot >= 0 && (flags & TF_STRICT) == 0 {
        if is_nullish(thisv) {
            thisv = v_obj(realm_this(es, fw));
        } else if thisv.k != VK_OBJ {
            let boxed, okb = to_object_in(es, thisv, world_realm(fw));
            if !okb { es.sp = argbase - 2; return true, false; }
            thisv = v_obj(boxed);
        }
    }
    var outer_env = es.objs[f].b;
    if outer_env <= -2 {
        outer_env = seed_env_for(es, world_realm(fw), -2 - outer_env);
        es.objs[f].b = outer_env;
    }

    let rbase = es.jit_sp;
    let nregs: i64 = jf.nregs;
    jit_ensure_regs(es, rbase + nregs * 8);
    es.jit_sp = rbase + nregs;
    let nslots: i64 = jf.nslots;
    let this_u = val_pack(thisv);
    if (flags & (JF_OWN_ENV as i64)) != 0 {
        for k in nslots { es.jit_regs[rbase + k] = PV_UNDEF; }
        outer_env = jit_init_own_env(es, f, fw, jf, outer_env, this_u, PV_UNDEF, argc, rbase, argbase, -1, PV_UNDEF, PV_UNDEF);
    } else if (flags & (JF_FAST_SELF as i64)) != 0 && (flags & TF_SIMPLE_PARAMS) != 0 && jf.param_start >= 0 {
        let ps: i64 = jf.param_start;
        let nc = min(argc, jf.nparams as i64);
        for k in nc { es.jit_regs[rbase + ps + k] = val_pack(es.stack[argbase + k]); }
        if ps + nc < nslots { for k in ps + nc..nslots { es.jit_regs[rbase + k] = PV_UNDEF; } }
    } else {
        for k in nslots { es.jit_regs[rbase + k] = PV_UNDEF; }
        if (flags & (JF_FAST_SELF as i64)) == 0 {
            if jf.this_slot >= 0 { es.jit_regs[rbase + (jf.this_slot as i64)] = this_u; }
            let tm = es.tmpls[jf.tmpl];
            if tm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[rbase + (tm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
            if tm.func_slot >= 0 { es.jit_regs[rbase + (tm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
            if tm.args_slot >= 0 { es.jit_regs[rbase + (tm.args_slot as i64)] = jit_make_arguments(es, f, fw, jf.tmpl as i64, argc, argbase, -1, PV_UNDEF, PV_UNDEF); }
        }
        if jf.self_slot >= 0 { es.jit_regs[rbase + (jf.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
        if jf.param_start >= 0 {
            let ncopy = min(argc, jf.nparams as i64);
            let ps: i64 = jf.param_start;
            for k in ncopy { es.jit_regs[rbase + ps + k] = val_pack(es.stack[argbase + k]); }
        }
        if (flags & (JF_HAS_REST as i64)) != 0 {
            let rm = es.jit_ic[jf.ic_len];
            es.jit_regs[rbase + (rm.obj as i64)] = jit_make_rest_array(es, fw, rm.ver as i64, argc, argbase, -1, PV_UNDEF, PV_UNDEF);
        }
    }
    es.sp = argbase - 2;

    let kept = jit_keep_ret(es);
    let status, ret_u, _ = jit_exec(
        es, fn_id, jf.code_start as i64, rbase, f, fw, outer_env, this_u, argc, -1, 0, false, 0
    );
    jit_restore_ret(es, kept);
    jit_clear_regs(es, rbase, rbase + (es.jit_fns[fn_id].nregs as i64));
    if status == JIT_DONE_OK {
        push(es, val_unpack(ret_u));
        return true, true;
    }
    return true, false;
}

recursive fn jit_enter_loop(es: Es&, pc: i64, env: i64, can_pause: bool, limit: i64) -> i64 {
    if es.depth + es.jit_depth >= MAX_RUNS { return JIT_DONE_BAIL; }
    if es.loading_prelude || es.debug_step != 0 || es.debug_bps.count > 0 || es.in_pause_loop { return JIT_DONE_BAIL; }
    let fi = es.fp - 1;
    if fi < 0 { return JIT_DONE_BAIL; }
    let fr = es.frames[fi];
    if fr.construct || fr.gen >= 0 || env != fr.entry_env || es.hp != fr.hbase { return JIT_DONE_BAIL; }
    if es.realms[world_realm(fr.world)].debug_mask != 0 { return JIT_DONE_BAIL; }
    let t = fr.tmpl;
    let tf: i64 = es.tmpls[t].flags;
    if (tf & (TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS)) != 0 { return JIT_DONE_BAIL; }
    let cur_depth = es.sp - fr.base;
    if cur_depth < 0 || cur_depth > 1 { return JIT_DONE_BAIL; }

    jit_sync_state(es);
    if t >= es.jit_tmpl_state.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    var st = es.jit_tmpl_state[t] as i64;
    if st < 0 { return JIT_DONE_BAIL; }
    var fn_id: i64 = -1;
    if st >= JIT_FN_BASE {
        fn_id = st - JIT_FN_BASE;
    } else {
        fn_id = jit_compile(es, t);
        if fn_id < 0 { es.jit_tmpl_state[t] = -1; return JIT_DONE_BAIL; }
        es.jit_tmpl_state[t] = (JIT_FN_BASE + fn_id) as i32;
    }

    let jf = es.jit_fns[fn_id];
    let bc_off = pc - (es.tmpls[t].code_start as i64);
    var osr_jpc: i64 = -1;
    let o0: i64 = jf.osr_start;
    let on: i64 = jf.osr_len;
    for k in o0..o0 + on {
        if (es.jit_osr[k].bc_off as i64) == bc_off && (es.jit_osr[k].depth as i64) == cur_depth {
            osr_jpc = es.jit_osr[k].jpc as i64;
            break;
        }
    }
    if osr_jpc < 0 { return JIT_DONE_BAIL; }

    let rbase = es.jit_sp;
    let nregs: i64 = jf.nregs;
    jit_ensure_regs(es, rbase + nregs);
    es.jit_sp = rbase + nregs;
    let nslots: i64 = jf.nslots;
    let env_slots: i64 = es.tmpls[t].nslots;
    let estart: i64 = es.envs[env].start;
    for k in env_slots { es.jit_regs[rbase + k] = es.env_vals[estart + k]; }
    if env_slots < nslots {
        for k in env_slots..nslots { es.jit_regs[rbase + k] = PV_UNDEF; }
        if (jf.flags & (TF_SIMPLE_PARAMS as u16)) == 0 && (jf.param_start as i64) >= env_slots {
            let nc = min(fr.argc, jf.nparams as i64);
            let ps: i64 = jf.param_start;
            for k in nc { es.jit_regs[rbase + ps + k] = val_pack(es.stack[fr.args + k]); }
        }
        if (jf.flags & JF_HAS_REST) != 0 {
            let rm = es.jit_ic[jf.ic_len];
            es.jit_regs[rbase + (rm.obj as i64)] = jit_make_rest_array(es, fr.world, rm.ver as i64, fr.argc, fr.args, -1, PV_UNDEF, PV_UNDEF);
        }
    }
    if cur_depth == 1 {
        es.jit_regs[rbase + nslots] = val_pack(es.stack[fr.base]);
    }

    let outer_env: i64 = es.envs[env].parent;
    let kept = jit_keep_ret(es);
    let status, ret_u, deopt_bc = jit_exec(
        es, fn_id, osr_jpc, rbase, fr.fobj, fr.world, outer_env,
        val_pack(fr.thisv), fr.argc, env, fr.base, can_pause, limit
    );
    jit_restore_ret(es, kept);
    let cur_env = es.frames[fi].env;
    let new_estart: i64 = es.envs[cur_env].start;
    let fin_nregs: i64 = es.jit_fns[fn_id].nregs;
    if status == JIT_DONE_OK {
        jit_clear_regs(es, rbase, rbase + fin_nregs);
        let rok, _ = exec_return_val(es, val_unpack(ret_u), fi, cur_env);
        if !rok { return JIT_DONE_EXC; }
        return JIT_DONE_OK;
    }
    for k in env_slots { es.env_vals[new_estart + k] = es.jit_regs[rbase + k]; }
    if cur_depth == 1 {
        es.stack[fr.base] = val_unpack(es.jit_regs[rbase + nslots]);
    }
    jit_clear_regs(es, rbase, rbase + fin_nregs);
    es.frames[fi].pc = (es.tmpls[t].code_start as i64) + deopt_bc;
    if status == JIT_DONE_MID { return JIT_DONE_MID; }
    return JIT_DONE_EXC;
}

// ---------------------------------------------------------------------------
// Pure-Goose String / UTF-8 / JSON / Lexer Helpers

// Both slices can point into the same string arena during compaction.
fn jit_memmove_u16(dst: u16[:], src: const u16[:]) {
    let n = min(dst.len, src.len);
    dst[..n].move_from(src[..n]);
}

fn jit_fnv_u16(u: const u16[:]) -> u64 {
    var h: u64 = 14695981039346656037;
    for c in u { h = (h ^ c) * 1099511628211; }
    return h;
}

// Script cache keys mix whole little-endian words, then FNV for the tail.
fn jit_hash_u8_fast(b: const u8[:], init: u64) -> u64 {
    var h = init;
    var i: i64 = 0;
    while i + 8 <= b.len {
        h = (h ^ binary::u64le(b, i)) * 0x9E3779B185EBCA87;
        h = h ^ (h >> 31);
        i += 8;
    }
    for c in b[i..] { h = (h ^ c) * 1099511628211; }
    return h;
}

fn jit_fnv_u8_ascii(src: const u8[:], st: i64[:]) -> u64 {
    var h: u64 = 14695981039346656037;
    var bits: u8 = 0;
    for c in src {
        bits = bits | c;
        h = (h ^ c) * 1099511628211;
    }
    st[0] = 1 - (bits >> 7);
    return h;
}

fn jit_str_eq_ascii(u: const u16[:], b: const u8[:]) -> i64 {
    if u.len != b.len { return 0; }
    for c, i in b { if u[i] != c { return 0; } }
    return 1;
}

fn ascii_atom_chain(head: i64, h: u32, b: const u8[:], strs: const Str[:], units: const u16[:]) -> i64 {
    var cur = head;
    while cur >= 0 {
        let s = strs[cur];
        if s.hash == h && s.len == b.len && jit_str_eq_ascii(units[s.start..s.start + s.len], b) != 0 {
            return cur;
        }
        cur = s.chain;
    }
    return -1;
}

fn jit_find_atom_ascii(b: const u8[:], strs: Str[:], units: u16[:], base_atoms: const i32[:], atom_buckets: const i32[:], out_h: i64[:]) -> i64 {
    let hash = jit_fnv_u8_ascii(b, out_h);
    if out_h[0] == 0 { return -2; }
    let h = str_hash32(hash);
    out_h[1] = h;
    if base_atoms.len > 0 {
        let slot = atom_base_slot(h, base_atoms.len);
        let hit = ascii_atom_chain(base_atoms[slot], h, b, strs, units);
        if hit >= 0 { return hit; }
    }
    if atom_buckets.len == 0 { return -1; }
    let slot = h & (atom_buckets.len - 1);
    return ascii_atom_chain(atom_buckets[slot], h, b, strs, units);
}

// The parser already scanned [start, pos). On error only st[0] changes.
fn jit_json_str_measure(src: const u16[:], start: i64, pos: i64, st: i64[:]) -> i64 {
    var i = pos;
    var n = pos - start;
    while i < src.len {
        let c = src[i];
        if c == '"' {
            st[0] = i + 1;
            st[1] = n;
            return 1;
        }
        if c < 32 { break; }
        i += 1;
        if c == '\\' {
            if i == src.len { break; }
            let e = src[i];
            if e == 'u' {
                i += 1;
                for _ in 4 {
                    if i == src.len || hexv(src[i]) < 0 { st[0] = i; return 0; }
                    i += 1;
                }
            } else {
                if e != '"' && e != '\\' && e != '/' && e != 'b' && e != 'f' && e != 'n' && e != 'r' && e != 't' { break; }
                i += 1;
            }
        }
        n += 1;
    }
    st[0] = i;
    return 0;
}

// Only called after validation, with end pointing at the closing quote.
fn jit_json_str_decode(src: const u16[:], start: i64, end: i64, dst: u16[:]) {
    var i = start;
    var w: i64 = 0;
    while i < end {
        let run = i;
        while i < end && src[i] != '\\' { i += 1; }
        if i > run {
            let n = i - run;
            dst[w..w + n].copy_from(src[run..i]);
            w += n;
        }
        if i == end { break; }
        let e = src[i + 1];
        i += 2;
        if e == 'u' {
            var v: i64 = 0;
            for _ in 4 {
                v = (v << 4) | hexv(src[i]);
                i += 1;
            }
            dst[w] = v as! u16;
        } else if e == 'n' { dst[w] = 10; }
        else if e == 't' { dst[w] = 9; }
        else if e == 'r' { dst[w] = 13; }
        else if e == 'b' { dst[w] = 8; }
        else if e == 'f' { dst[w] = 12; }
        else { dst[w] = e; }
        w += 1;
    }
}

// Preserve encoded surrogate units. A broken continuation consumes just
// the lead byte, but an overlong three- or four-byte sequence consumes all.
fn jit_utf8_to_u16(dst: u16[:], src: const u8[:]) -> i64 {
    var i: i64 = 0;
    var w: i64 = 0;
    while i < src.len {
        if i + 8 <= src.len && (binary::u64le(src, i) & 0x8080808080808080) == 0 {
            for k in 8 { dst[w + k] = src[i + k]; }
            i += 8;
            w += 8;
            continue;
        }
        let c: i64 = src[i];
        i += 1;
        var cp: i64 = 0xFFFD;
        if c < 0x80 {
            cp = c;
        } else if c >= 0xC2 && c < 0xF5 && i < src.len && (src[i] & 0xC0) == 0x80 {
            let b: i64 = src[i] & 0x3F;
            if c < 0xE0 {
                cp = ((c & 31) << 6) | b;
                i += 1;
            } else if i + 1 < src.len && (src[i + 1] & 0xC0) == 0x80 {
                let pair = (b << 6) | (src[i + 1] & 0x3F);
                if c < 0xF0 {
                    cp = ((c & 15) << 12) | pair;
                    if cp < 0x800 { cp = 0xFFFD; }
                    i += 2;
                } else if i + 2 < src.len && (src[i + 2] & 0xC0) == 0x80 {
                    cp = ((c & 7) << 18) | (pair << 6) | (src[i + 2] & 0x3F);
                    if cp < 0x10000 || cp > 0x10FFFF { cp = 0xFFFD; }
                    i += 3;
                }
            }
        }
        if cp >= 0x10000 {
            cp -= 0x10000;
            dst[w] = (0xD800 + (cp >> 10)) as! u16;
            w += 1;
            cp = 0xDC00 + (cp & 0x3FF);
        }
        dst[w] = cp as! u16;
        w += 1;
    }
    return w;
}

fn jit_u16_to_utf8_ascii(dst: u8[:], src: const u16[:]) -> i64 {
    for c, i in src {
        if c >= 0x80 { return i; }
        dst[i] = c as! u8;
    }
    return src.len;
}

fn jit_u16_to_utf8_tail(dst: u8[:], src: const u16[:], start_i: i64) -> i64 {
    var i = start_i;
    var w = start_i;
    while i < src.len {
        let cp, width = utf16_scalar(src, i);
        i += width;
        if cp < 0x80 {
            dst[w] = cp as! u8;
            w += 1;
            continue;
        }
        if cp < 0x800 {
            dst[w] = (0xC0 | (cp >> 6)) as! u8;
            w += 1;
        } else {
            if cp < 0x10000 {
                dst[w] = (0xE0 | (cp >> 12)) as! u8;
                w += 1;
            } else {
                dst[w] = (0xF0 | (cp >> 18)) as! u8;
                dst[w + 1] = (0x80 | ((cp >> 12) & 63)) as! u8;
                w += 2;
            }
            dst[w] = (0x80 | ((cp >> 6) & 63)) as! u8;
            w += 1;
        }
        dst[w] = (0x80 | (cp & 63)) as! u8;
        w += 1;
    }
    return w;
}

fn jit_lex_skip(src: const u8[:], pos: i64, is_module: i64, st: i64[:]) -> i64 {
    var i = pos;
    var nl: i64 = 0;
    while i < src.len {
        let c = src[i];
        if c == ' ' || c == '\t' || c == '\r' || c == 11 || c == 12 { i += 1; continue; }
        if c == '\n' { nl = 1; i += 1; continue; }
        if c >= 0x80 {
            if c == 0xC2 && i + 1 < src.len && src[i + 1] == 0xA0 { i += 2; continue; }
            if i + 2 >= src.len { break; }
            let b = src[i + 1];
            let d = src[i + 2];
            if c == 0xEF && b == 0xBB && d == 0xBF { i += 3; continue; }
            if c == 0xE3 && b == 0x80 && d == 0x80 { i += 3; continue; }
            if c == 0xE2 && b == 0x80 {
                if d == 0xA8 || d == 0xA9 { nl = 1; i += 3; continue; }
                if d >= 0x80 && d <= 0x8A { i += 3; continue; }
            }
            break;
        }
        if c == '/' && i + 1 < src.len && src[i + 1] == '*' {
            i += 2;
            while i + 1 < src.len && !(src[i] == '*' && src[i + 1] == '/') {
                if src[i] == '\n' { nl = 1; }
                i += 1;
            }
            i = min(i + 2, src.len);
            continue;
        }
        // HTML comments are script-only. A closing marker starts a
        // comment only at the beginning of input or after a newline.
        if (c == '/' && i + 1 < src.len && src[i + 1] == '/') ||
           (is_module == 0 && c == '<' && i + 4 <= src.len && src[i..i + 4] == "<!--") ||
           (is_module == 0 && c == '-' && (pos == 0 || nl != 0) && i + 3 <= src.len && src[i..i + 3] == "-->") {
            while i < src.len && src[i] != '\n' { i += 1; }
            continue;
        }
        break;
    }
    st[0] = i;
    return nl;
}
