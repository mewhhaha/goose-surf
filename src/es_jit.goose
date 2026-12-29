// 100% Pure-Goose Tier-2 Register-IR + Monomorphic-IC JIT for the JS engine.
// Compiles hot JS bytecode templates into packed 64-bit 3-address NaN-boxed
// register instructions executed by a tiny register-pinned inner loop with
// borrowed arena slices, per-site monomorphic ICs, fused loop back-edges,
// 1-word self-recursion fast calls, and OSR loop entry. Zero C, zero global growing arrays.
import es_vm;
import es_typed;
import es_lib3;
import binary;

const HAS_JIT = true;
const HAS_VECTORS = false;

const JIT_DONE_OK: i64 = 0;
const JIT_DONE_EXC: i64 = 1;
const JIT_DONE_BAIL: i64 = 2;
const JIT_DONE_MID: i64 = 3;
const JIT_DONE_REST: i64 = 4;    // not now, but do ask again soon

const JIT_WARM: i64 = 8;
const JIT_FN_BASE: i64 = 1000;
const JIT_MAX_BC: i64 = 4096;
const JIT_MAX_REGS: i64 = 240;
const JIT_MAX_CODE: i64 = 262144;
const JIT_LOOP_TURNS: i64 = 4096;
const JIT_FIRST_TURNS: i64 = 256; // the first look at how a loop does comes earlier
const JIT_REST: i16 = 64;
const JIT_LOOP_DEPTH: i64 = 64;   // nested VM loops below which no compiled loop starts another
const JIT_SELF_DEPTH: i64 = 380;
const JF_FAST_SELF: u16 = 0x8000;
const JF_CALLS: u16 = 0x4000;     // calls run compiled as well, see jit_stays_inside
const JIT_LOOPS_ONLY: i64 = -2;   // in jit_tmpl_state: only loops may be compiled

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

fn jit_on_gc() { jit_g_gc_gen += 1; }
fn jit_free_strs() -> i64 { return 0; }
fn jit_take_strs() {}
fn jit_on_script_gc() { jit_g_script_gen += 1; jit_g_cut_tmpl = -1; }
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
const JOP_SEQ_RI_JF: u16 = 45;     // if !(a === jit_consts[b]) goto aux
const JOP_SNE_RI_JF: u16 = 46;     // if !(a !== jit_consts[b]) goto aux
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
const JOP_GET_VAR: u16 = 70;       // a = env_chain(b)[c] (aux = -1 or atom)
const JOP_SET_VAR: u16 = 71;       // env_chain(b)[c] = a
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
        OP_NOP, OP_UNDEF, OP_NULL, OP_TRUE, OP_FALSE, OP_POP, OP_DUP, OP_DUP2, OP_SWAP, OP_ROT3,
        OP_GET_ELEM, OP_SET_ELEM, OP_SET_ELEM_POP, OP_GET_ELEM_KEEP,
        OP_NEW_OBJECT, OP_NEW_ARRAY, OP_ARRAY_PUSH,
        OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD,
        OP_LT, OP_GT, OP_LE, OP_GE, OP_SEQ, OP_SNE, OP_EQ, OP_NE,
        OP_SHL, OP_SAR, OP_SHR, OP_BAND, OP_BOR, OP_BXOR,
        OP_NEG, OP_TO_NUMERIC, OP_PLUS, OP_TYPEOF, OP_INC, OP_DEC,
        OP_TO_STRING, OP_NOT, OP_BNOT,
        OP_RETURN, OP_RET_UNDEF, OP_THROW, OP_COMPLETION => { return 0; },

        OP_CONST, OP_STR, OP_GET_LOCAL, OP_SET_LOCAL, OP_SET_LOCAL_POP,
        OP_INC_LOCAL, OP_DEC_LOCAL,
        OP_GET_GLOBAL, OP_GET_GLOBAL_CALL, OP_TYPEOF_GLOBAL,
        OP_GET_PROP, OP_GET_METHOD, OP_SET_PROP, OP_SET_PROP_POP, OP_GET_PROP_KEEP,
        OP_DEFINE_FIELD, OP_CONCAT, OP_CALL, OP_NEW,
        OP_JMP, OP_JF, OP_JT, OP_JF_KEEP, OP_JT_KEEP, OP_JNN_KEEP,
        OP_REDUCE, OP_REDUCE_RESULT => { return 1; },

        OP_GET_LOCAL_PROP, OP_GET_LOCAL_METHOD, OP_GET_LOCAL_ELEM, OP_SET_LOCAL_ELEM_POP,
        OP_ADD_LOCAL_LOCAL, OP_SUB_LOCAL_LOCAL, OP_ADD_PROP_POP,
        OP_GET_VAR, OP_SET_VAR, OP_SET_GLOBAL => { return 2; },

        OP_LT_LOCAL_JF, OP_LE_LOCAL_JF, OP_LT_LEN_JF, OP_LT_IMM_JF, OP_GT_IMM_JF,
        OP_STEP, OP_GET_VAR_CHK => { return 3; },

        OP_SCAN, OP_SCAN_RESULT => { return 4; },

        _ => { return -1; },
    }
}

fn jit_bc_pop_push(op: i64, a0: i64) -> i64, i64 {
    match op {
        OP_NOP, OP_INC_LOCAL, OP_DEC_LOCAL, OP_ADD_LOCAL_LOCAL, OP_SUB_LOCAL_LOCAL,
        OP_LT_LOCAL_JF, OP_LE_LOCAL_JF, OP_LT_LEN_JF, OP_LT_IMM_JF, OP_GT_IMM_JF,
        OP_JMP, OP_STEP, OP_REDUCE, OP_REDUCE_RESULT, OP_SCAN, OP_SCAN_RESULT,
        OP_RET_UNDEF => { return 0, 0; },

        OP_UNDEF, OP_NULL, OP_TRUE, OP_FALSE, OP_CONST, OP_STR,
        OP_GET_LOCAL, OP_GET_LOCAL_PROP, OP_GET_LOCAL_ELEM,
        OP_GET_VAR, OP_GET_VAR_CHK, OP_GET_GLOBAL, OP_TYPEOF_GLOBAL,
        OP_NEW_OBJECT, OP_NEW_ARRAY => { return 0, 1; },

        OP_GET_LOCAL_METHOD, OP_GET_GLOBAL_CALL => { return 0, 2; },

        OP_POP, OP_SET_LOCAL_POP, OP_SET_LOCAL_ELEM_POP, OP_ADD_PROP_POP,
        OP_JF, OP_JT, OP_RETURN, OP_THROW, OP_COMPLETION => { return 1, 0; },

        OP_SET_LOCAL, OP_SET_VAR, OP_SET_GLOBAL, OP_GET_PROP,
        OP_NEG, OP_TO_NUMERIC, OP_PLUS, OP_TYPEOF, OP_INC, OP_DEC,
        OP_TO_STRING, OP_NOT, OP_BNOT => { return 1, 1; },

        OP_DUP, OP_GET_METHOD, OP_GET_PROP_KEEP => { return 1, 2; },

        OP_DUP2 => { return 2, 4; },
        OP_SWAP => { return 2, 2; },
        OP_ROT3 => { return 3, 3; },

        OP_SET_PROP_POP => { return 2, 0; },
        OP_SET_PROP, OP_GET_ELEM, OP_DEFINE_FIELD, OP_ARRAY_PUSH,
        OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD,
        OP_LT, OP_GT, OP_LE, OP_GE, OP_SEQ, OP_SNE, OP_EQ, OP_NE,
        OP_SHL, OP_SAR, OP_SHR, OP_BAND, OP_BOR, OP_BXOR => { return 2, 1; },

        OP_GET_ELEM_KEEP => { return 2, 2; },
        OP_SET_ELEM_POP => { return 3, 0; },
        OP_SET_ELEM => { return 3, 1; },

        OP_CONCAT => { return a0, 1; },
        OP_CALL => { return a0 + 2, 1; },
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

// Compiled code pays at each edge: to enter it, and for each operation that needs
// the VM, since the frames of all functions that wait have to be written first.
// Most functions are faster interpreted. Worth it are those that do nothing but
// calculate, and call at most themselves by their global name.
fn jit_stays_inside(es: Es&, t: i64) -> bool {
    let tm = es.tmpls[t];
    if is_prelude(es, t) || (tm.code_len as i64) > JIT_MAX_BC { return false; }
    var pc: i64 = tm.code_start;
    let end = pc + (tm.code_len as i64);
    var calls: i64 = 0; // less those of itself
    while pc < end {
        let op = es.code[pc] as i64;
        match op {
            OP_NOP, OP_UNDEF, OP_NULL, OP_TRUE, OP_FALSE, OP_CONST, OP_POP, OP_DUP, OP_DUP2, OP_SWAP, OP_ROT3,
            OP_GET_LOCAL, OP_SET_LOCAL, OP_SET_LOCAL_POP, OP_INC_LOCAL, OP_DEC_LOCAL,
            OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD, OP_ADD_LOCAL_LOCAL, OP_SUB_LOCAL_LOCAL,
            OP_LT, OP_GT, OP_LE, OP_GE, OP_SEQ, OP_SNE, OP_SHL, OP_SAR, OP_SHR, OP_BAND, OP_BOR, OP_BXOR,
            OP_NEG, OP_TO_NUMERIC, OP_INC, OP_DEC, OP_NOT, OP_BNOT,
            OP_JMP, OP_JF, OP_JT, OP_JF_KEEP, OP_JT_KEEP, OP_STEP, OP_SWITCH,
            OP_LT_LOCAL_JF, OP_LE_LOCAL_JF, OP_LT_IMM_JF, OP_GT_IMM_JF,
            OP_RETURN, OP_RET_UNDEF => {},
            OP_CALL => { calls += 1; },
            OP_GET_GLOBAL_CALL => {
                if code_operand(es, pc + 1) != (tm.name as i64) { return false; }
                calls -= 1;
            },
            _ => { return false; },
        }
        pc += 1 + (if op == OP_SWITCH { code_operand(es, pc + 1) + 1 } else { jit_bc_arity(op) });
    }
    return calls == 0;
}

fn jit_compile(es: Es&, t: i64) -> i64 {
    if t < 0 || t >= es.tmpls.len { return -1; }
    let tmpl = es.tmpls[t];
    let flags: i64 = tmpl.flags;
    if (flags & (TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS | TF_CLOSED)) != TF_CLOSED { return -1; }
    if tmpl.args_slot >= 0 { return -1; }
    let clen: i64 = tmpl.code_len;
    let nslots: i64 = tmpl.nslots;
    if clen <= 0 || clen > JIT_MAX_BC || nslots < 0 || nslots > JIT_MAX_REGS - 32 { return -1; }
    if es.jit_ops.len > JIT_MAX_CODE { return -1; }

    let cstart: i64 = tmpl.code_start;
    var ins: BcIns[2048] = [BcIns {}; 2048];
    var nins: i64 = 0;
    var off_to_idx: i32[4097] = [-1; 4097];
    var uses_pseudo = tmpl.self_slot >= 0;
    let s_this: i32 = tmpl.this_slot as i32;
    let s_home: i32 = tmpl.home_slot as i32;
    let s_func: i32 = tmpl.func_slot as i32;

    // Pass 1a: Decode & validate.
    var p: i64 = 0;
    while p < clen {
        var op = es.code[cstart + p] as i64;
        var ar = jit_bc_arity(op);
        // Compiled code goes through the tests.
        if op == OP_SWITCH { op = OP_NOP; ar = 1 + code_operand(es, cstart + p + 1); }
        if ar < 0 || p + 1 + ar > clen || nins >= 2048 { return -1; }
        let idx = nins;
        off_to_idx[p] = idx as i32;
        var bi = BcIns { op: op as i16, off: p as i32 };
        if ar >= 1 { bi.a0 = code_operand(es, cstart + p + 1) as i32; }
        if ar >= 2 { bi.a1 = code_operand(es, cstart + p + 2) as i32; }
        if ar >= 3 { bi.a2 = code_operand(es, cstart + p + 3) as i32; }
        if ar >= 4 { bi.a3 = code_operand(es, cstart + p + 4) as i32; }
        if (op == OP_GET_LOCAL || op == OP_SET_LOCAL || op == OP_SET_LOCAL_POP ||
            op == OP_INC_LOCAL || op == OP_DEC_LOCAL || op == OP_GET_LOCAL_PROP ||
            op == OP_GET_LOCAL_METHOD || op == OP_ADD_PROP_POP) {
            if bi.a0 < 0 || bi.a0 >= nslots { return -1; }
            if bi.a0 == s_this || bi.a0 == s_home || bi.a0 == s_func { uses_pseudo = true; }
        }
        if (op == OP_GET_LOCAL_ELEM || op == OP_SET_LOCAL_ELEM_POP ||
            op == OP_ADD_LOCAL_LOCAL || op == OP_SUB_LOCAL_LOCAL ||
            op == OP_LT_LOCAL_JF || op == OP_LE_LOCAL_JF || op == OP_LT_LEN_JF) {
            if bi.a0 < 0 || bi.a0 >= nslots || bi.a1 < 0 || bi.a1 >= nslots { return -1; }
            if bi.a0 == s_this || bi.a0 == s_home || bi.a0 == s_func ||
               bi.a1 == s_this || bi.a1 == s_home || bi.a1 == s_func { uses_pseudo = true; }
        }
        if (op == OP_LT_IMM_JF || op == OP_GT_IMM_JF) {
            if bi.a0 < 0 || bi.a0 >= nslots { return -1; }
            if bi.a0 == s_this || bi.a0 == s_home || bi.a0 == s_func { uses_pseudo = true; }
        }
        if op == OP_STEP {
            if bi.a0 != 0 || bi.a1 < 0 || bi.a1 >= nslots { return -1; }
            if bi.a1 == s_this || bi.a1 == s_home || bi.a1 == s_func { uses_pseudo = true; }
        }
        if op == OP_CALL && (bi.a0 < 0 || bi.a0 > 32) { return -1; }
        if op == OP_NEW && (bi.a0 < 0 || bi.a0 > 16) { return -1; }
        if op == OP_CONCAT && (bi.a0 < 2 || bi.a0 > 32) { return -1; }
        if op == OP_GET_VAR_CHK && bi.a0 == 0 {
            if bi.a1 < 0 || bi.a1 >= nslots { return -1; }
            if bi.a1 == s_this || bi.a1 == s_home || bi.a1 == s_func { uses_pseudo = true; }
        }
        if (op == OP_GET_VAR || op == OP_SET_VAR) && bi.a0 == 0 {
            if bi.a1 < 0 || bi.a1 >= nslots { return -1; }
            if bi.a1 == s_this || bi.a1 == s_home || bi.a1 == s_func { uses_pseudo = true; }
        }
        if (op == OP_GET_VAR || op == OP_SET_VAR || op == OP_GET_VAR_CHK) && (bi.a0 > 255 || bi.a1 > 255) { return -1; }
        if op == OP_REDUCE || op == OP_REDUCE_RESULT || op == OP_SCAN || op == OP_SCAN_RESULT { uses_pseudo = true; }
        ins[nins] = bi;
        nins += 1;
        p += 1 + ar;
    }
    if nins == 0 { return -1; }

    // Pass 1b: Stack depth analysis & target discovery.
    var depth: i32[2048] = [-1; 2048];
    var is_target: bool[2048] = [false; 2048];
    var is_loop_head: bool[2048] = [false; 2048];
    var q: i32[2048] = [0; 2048];
    depth[0] = 0;
    is_target[0] = true;
    var qt: i64 = 1;
    var qh: i64 = 0;
    var max_depth: i64 = 0;
    while qh < qt {
        let i = q[qh] as i64;
        qh += 1;
        let d = depth[i] as i64;
        if d > max_depth { max_depth = d; }
        let bi = ins[i];
        let op: i64 = bi.op;
        var tgt_off: i64 = -1;
        var tgt_d: i64 = d;
        var fall: bool = true;
        var next_d: i64 = d;

        if op == OP_JF_KEEP || op == OP_JT_KEEP || op == OP_JNN_KEEP {
            if d < 1 { return -1; }
            tgt_off = bi.a0; tgt_d = d; next_d = d - 1;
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
            if bi.a0 < 0 || bi.a0 >= es.reductions.len { return -1; }
            tgt_off = es.reductions[bi.a0].top; tgt_d = d; fall = false;
        } else if op == OP_SCAN || op == OP_SCAN_RESULT {
            tgt_off = bi.a0; tgt_d = d;
            let ex_off: i64 = bi.a3;
            if ex_off < 0 || ex_off >= clen || off_to_idx[ex_off] < 0 { return -1; }
            let ex_i = off_to_idx[ex_off] as i64;
            is_target[ex_i] = true;
            if depth[ex_i] < 0 { depth[ex_i] = d as i32; q[qt] = ex_i as i32; qt += 1; }
            else if (depth[ex_i] as i64) != d { return -1; }
            if bi.a1 != SCAN_FILL {
                let bd_off: i64 = bi.a2;
                if bd_off < 0 || bd_off >= clen || off_to_idx[bd_off] < 0 { return -1; }
                let bd_i = off_to_idx[bd_off] as i64;
                is_target[bd_i] = true;
                if depth[bd_i] < 0 { depth[bd_i] = d as i32; q[qt] = bd_i as i32; qt += 1; }
                else if (depth[bd_i] as i64) != d { return -1; }
            }
            fall = false;
        } else if op == OP_RETURN || op == OP_RET_UNDEF || op == OP_THROW {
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
            is_target[ti] = true;
            if ti <= i { is_loop_head[ti] = true; }
            if depth[ti] < 0 { depth[ti] = tgt_d as i32; q[qt] = ti as i32; qt += 1; }
            else if (depth[ti] as i64) != tgt_d { return -1; }
        }
        if fall {
            if i + 1 >= nins { return -1; }
            if depth[i + 1] < 0 { depth[i + 1] = next_d as i32; q[qt] = (i + 1) as i32; qt += 1; }
            else if (depth[i + 1] as i64) != next_d { return -1; }
        }
    }
    let nregs = nslots + max_depth + 4;
    if nregs > JIT_MAX_REGS { return -1; }

    // Pass 2: Emit Register-IR into es.jit_code (packed into es.jit_ops at end of compile).
    let code_mark = es.jit_code.len;
    let const_mark = es.jit_consts.len;
    let f64_mark = es.jit_f64s.len;
    let ic_mark = es.jit_ic.len;
    let osr_mark = es.jit_osr.len;

    var inst_to_jpc: i32[2049] = [-1; 2049];
    var patch_jpc: i32[1024] = [0; 1024];
    var patch_tgt_idx: i32[1024] = [0; 1024];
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
    let scratch_reg = nslots + max_depth + 1;

    var i: i64 = 0;
    while i < nins {
        if depth[i] < 0 { prev_falls = false; i += 1; continue; }
        let bc: i64 = ins[i].off;
        if is_target[i] {
            if prev_falls { jit_flush_all(es, st[..], sp, nslots, bc); }
            sp = depth[i] as i64;
            for k in sp { st[k] = JSlot { kind: SK_REG, val: (nslots + k) as i32 }; }
        }
        prev_falls = true;
        let jpc_here = es.jit_code.len;
        inst_to_jpc[i] = jpc_here as i32;
        if is_loop_head[i] && sp <= 1 {
            es.jit_osr.push(JOsr { bc_off: bc as i32, jpc: jpc_here as i32, depth: sp as i16 });
        }

        let bi = ins[i];
        let op: i64 = bi.op;

        if op == OP_NOP { i += 1; continue; }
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
            if sp < 1 { break; }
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
        if op == OP_GET_LOCAL {
            st[sp] = JSlot { kind: SK_LOC, val: bi.a0 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_LOCAL_POP {
            sp -= 1;
            let loc: i64 = bi.a0;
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
            jit_flush_local(es, st[..], sp, loc, nslots, bc);
            jit_emit(es, if op == OP_INC_LOCAL { JOP_INC } else { JOP_DEC }, loc, loc, 0, 0, bc);
            i += 1; continue;
        }
        if op == OP_ADD_LOCAL_LOCAL || op == OP_SUB_LOCAL_LOCAL {
            let dst: i64 = bi.a0;
            let src: i64 = bi.a1;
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
            let chk_atom: i64 = if op == OP_GET_VAR_CHK { bi.a2 as i64 } else { -1 };
            jit_emit(es, JOP_GET_VAR, dst, hops, slot, chk_atom, bc);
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
                jit_emit(es, JOP_SET_VAR, r, hops, slot, 0, bc);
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
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], sp, dst, nslots, bc);
                jit_emit(es, JOP_GET_PROP_IC, dst, bi.a0, 0, ic, bc);
                i += 2; continue;
            }
            let dst = nslots + sp;
            jit_emit(es, JOP_GET_PROP_IC, dst, bi.a0, 0, ic, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_GET_LOCAL_METHOD {
            let ic = jit_add_ic(es, bi.a1);
            let dst = nslots + sp;
            jit_emit(es, JOP_GET_METHOD_IC, dst, dst + 1, bi.a0, ic, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            st[sp + 1] = JSlot { kind: SK_REG, val: (dst + 1) as i32 };
            sp += 2; i += 1; continue;
        }
        if op == OP_GET_PROP || op == OP_GET_PROP_KEEP {
            let ic = jit_add_ic(es, bi.a0);
            let obj_r = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            if op == OP_GET_PROP && i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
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
            jit_emit(es, JOP_GET_METHOD_IC, dst, dst + 1, obj_r, ic, bc);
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
            jit_emit(es, JOP_ADD_PROP_IC, bi.a0, vr, 0, ic, bc);
            i += 1; continue;
        }
        if op == OP_GET_LOCAL_ELEM {
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
                let dst: i64 = ins[i + 1].a0;
                jit_flush_local(es, st[..], sp, dst, nslots, bc);
                jit_emit(es, JOP_GET_ELEM_RR, dst, bi.a0, bi.a1, 0, bc);
                i += 2; continue;
            }
            let dst = nslots + sp;
            jit_emit(es, JOP_GET_ELEM_RR, dst, bi.a0, bi.a1, 0, bc);
            st[sp] = JSlot { kind: SK_REG, val: dst as i32 };
            sp += 1; i += 1; continue;
        }
        if op == OP_SET_LOCAL_ELEM_POP {
            sp -= 1;
            let vr = jit_read_slot(es, st[sp], nslots + sp, bc);
            jit_emit(es, JOP_SET_ELEM_RR, bi.a0, bi.a1, vr, 0, bc);
            i += 1; continue;
        }
        if op == OP_GET_ELEM || op == OP_GET_ELEM_KEEP {
            let kr = jit_read_slot(es, st[sp - 1], nslots + sp - 1, bc);
            let or = jit_read_slot(es, st[sp - 2], nslots + sp - 2, bc);
            if op == OP_GET_ELEM && i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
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
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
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
                jit_emit(es, ri_op, dst, rb, 0, aux, bc);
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
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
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
            if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_JF && op != OP_EQ && op != OP_NE {
                let tgt_i = off_to_idx[ins[i + 1].a0] as i64;
                let ra = jit_read_slot(es, sa, nslots + sp - 2, bc);
                var emitted_jpc: i64 = -1;
                if (op == OP_LT || op == OP_LE || op == OP_GT || op == OP_GE) && sb.kind == SK_F64 && (sb.val as i64) - f64_mark < 256 {
                    jit_flush_all(es, st[..], sp - 2, nslots, bc);
                    emitted_jpc = jit_emit(es, jit_cmp_ri_jf_op(op), ra, (sb.val as i64) - f64_mark, 0, 0, bc);
                } else if (op == OP_SEQ || op == OP_SNE) && (sb.kind == SK_U64 || sb.kind == SK_UNDEF || sb.kind == SK_F64) {
                    let ci = jit_slot_as_u64_const(es, sb) as i64;
                    if ci - const_mark < 256 {
                        jit_flush_all(es, st[..], sp - 2, nslots, bc);
                        emitted_jpc = jit_emit(es, if op == OP_SEQ { JOP_SEQ_RI_JF } else { JOP_SNE_RI_JF }, ra, ci - const_mark, 0, 0, bc);
                    }
                }
                if emitted_jpc < 0 {
                    let rb = jit_read_slot(es, sb, nslots + sp - 1, bc);
                    jit_flush_all(es, st[..], sp - 2, nslots, bc);
                    emitted_jpc = jit_emit(es, jit_cmp_rr_jf_op(op), ra, rb, 0, 0, bc);
                }
                if patch_n >= 1024 { break; }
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
            var jop = JOP_LT_RR_JF;
            var b_val: i64 = bi.a1;
            if op == OP_LE_LOCAL_JF { jop = JOP_LE_RR_JF; }
            else if op == OP_LT_LEN_JF { jop = JOP_LT_LEN_JF; }
            else if op == OP_LT_IMM_JF || op == OP_GT_IMM_JF {
                let fi = (jit_add_f64(es, (bi.a1 as i64) as f64) as i64) - f64_mark;
                if fi >= 256 { break; }
                jop = if op == OP_LT_IMM_JF { JOP_LT_RI_JF } else { JOP_GT_RI_JF };
                b_val = fi;
            }
            if patch_n >= 1024 { break; }
            let ej = jit_emit(es, jop, bi.a0, b_val, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = tgt_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_JMP {
            jit_flush_all(es, st[..], sp, nslots, bc);
            let tgt_i = off_to_idx[bi.a0] as i64;
            if patch_n >= 1024 { break; }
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
            if patch_n >= 1024 { break; }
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
            if patch_n >= 1024 { break; }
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
            if patch_n >= 1024 { break; }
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
            if patch_n >= 1024 { break; }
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
            if patch_n >= 1024 { break; }
            let ej = jit_emit(es, JOP_JMP, 0, 0, 0, 0, bc);
            patch_jpc[patch_n] = ej as i32;
            patch_tgt_idx[patch_n] = top_i as i32;
            patch_n += 1;
            i += 1; continue;
        }
        if op == OP_CALL {
            let argc: i64 = bi.a0;
            let base_slot = sp - argc - 2;
            // Fused 1-arg global call (e.g. fib(n-1), score(rows), sieve(15000)) -> JOP_CALL_GLOBAL1!
            if argc == 1 && st[base_slot].kind == SK_GLOB && st[base_slot + 1].kind == SK_UNDEF {
                let ic = st[base_slot].val as i64;
                let a0_r = jit_read_slot(es, st[base_slot + 2], nslots + base_slot + 2, bc);
                jit_flush_globals(es, st[..], base_slot, nslots, bc);
                if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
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
            if argc == 1 && st[base_slot + 1].kind == SK_UNDEF {
                let fn_r = jit_read_slot(es, st[base_slot], nslots + base_slot, bc);
                let a0_r = jit_read_slot(es, st[base_slot + 2], nslots + base_slot + 2, bc);
                jit_flush_globals(es, st[..], base_slot, nslots, bc);
                if i + 1 < nins && !is_target[i + 1] && ins[i + 1].op == OP_SET_LOCAL_POP {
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
    if flen > 4096 {
        es.jit_code.resize(code_mark);
        es.jit_consts.resize(const_mark);
        es.jit_f64s.resize(f64_mark);
        es.jit_ic.resize(ic_mark);
        es.jit_osr.resize(osr_mark);
        return -1;
    }
    var jtgt: bool[4096] = [false; 4096];
    for k in osr_mark..es.jit_osr.len {
        let rel = (es.jit_osr[k].jpc as i64) - code_mark;
        if rel >= 0 && rel < flen { jtgt[rel] = true; }
    }
    for j in code_mark..code_end {
        let jop = es.jit_code[j].op;
        if jop >= JOP_LT_RR_JF && jop <= JOP_STEP_DEC {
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
                } else if nxt.op == JOP_SEQ_RI_JF && nxt.a == cur.a {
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
        // Mark distinct fields on freshly created object literals for direct add_prop (skip put_prop scan)!
        if cur.op == JOP_NEW_OBJ {
            let obj_r = cur.a;
            var seen: i32[8] = [-1; 8];
            var nseen: i64 = 0;
            var k = j + 1;
            while k < code_end && !jtgt[k - code_mark] && nseen < 8 {
                let ins_k = es.jit_code[k];
                if ins_k.op == JOP_DEF_FIELD && ins_k.a == obj_r {
                    var dup = false;
                    for s in nseen { if seen[s] == ins_k.aux { dup = true; break; } }
                    if dup { break; }
                    seen[nseen] = ins_k.aux;
                    nseen += 1;
                    es.jit_code[k].c = 1;
                } else if ins_k.op <= JOP_DEC || ins_k.op == JOP_GET_PROP_IC || ins_k.op == JOP_GET_ELEM_RR {
                    if ins_k.a == obj_r { break; }
                } else {
                    break;
                }
                k += 1;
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
        } else if cur.op == JOP_SUB_RI && (cur.a as i64) >= nslots && !jtgt[j + 1 - code_mark] {
            let f_rel = (cur.aux as i64) - f64_mark;
            let nxt = es.jit_code[j + 1];
            if f_rel >= 0 && f_rel < 256 && nxt.op == JOP_CALL_GLOBAL1 && nxt.b == cur.a {
                es.jit_code[j] = JInst { op: JOP_CALL_GLOBAL1_SUB, a: nxt.a, b: cur.b, c: f_rel as i16, aux: nxt.aux, bc: nxt.bc };
                es.jit_code[j + 1].op = JOP_NOP;
            }
        } else if cur.op == JOP_ADD_RR && (cur.a as i64) >= nslots && !jtgt[j + 1 - code_mark] {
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
    es.jit_ic.push(JIC { key: -1, prop: f64_mark as i32, off: const_mark as i32 });

    var jflags: u16 = if !uses_pseudo { tmpl.flags | JF_FAST_SELF } else { tmpl.flags };
    if jit_stays_inside(es, t) { jflags = jflags | JF_CALLS; }
    es.jit_fns.push(JFn {
        tmpl: t as i32,
        code_start: code_mark as i32,
        code_len: (code_end - code_mark) as i32,
        nregs: nregs as i16,
        nslots: nslots as i16,
        nparams: tmpl.nparams as i16,
        param_start: tmpl.param_start,
        this_slot: tmpl.this_slot,
        self_slot: tmpl.self_slot,
        flags: jflags,
        osr_start: osr_mark as i32,
        osr_len: (es.jit_osr.len - osr_mark) as i32,
        ic_start: ic_mark as i32,
        ic_len: meta_ic as i32,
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
            12 => {
                let ua = regs[b];
                if ua < PV_TAG {
                    let fa = binary::f64_of_bits(ua);
                    let fb = f64s[aux];
                    if fa >= 0.0 && fa < 4503599627370496.0 && fb > 0.0 && fb < 4503599627370496.0 {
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
            48 => {
                if aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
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

// Tier-C: Object/property/array-loop fast kernel (uses regs sliced to [rbase..rbase+nregs], zero +rbase!).
fn jit_run_mem(
    ops: const u64[:],
    f64s: const f64[:],
    consts: const u64[:],
    regs: u64[:],
    objs: const Obj[:],
    props: Prop[:],
    els: u64[:],
    ics: const JIC[:],
    jpc_in: i64,
    turns_in: i64,
    f64_base: i64,
    const_base: i64,
    ic_base: i64,
    gc_gen: i32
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
            41 => {
                let ua = regs[a];
                if ua < PV_TAG { jpc = if binary::f64_of_bits(ua) > f64s[f64_base + b] { jpc + 1 } else { aux }; }
                else { return jpc, turns; }
            },
            47 => {
                let u1 = regs[a]; let u2 = regs[b];
                if u1 < PV_TAG && u2 >= PV_TAG && ((u2 >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((u2 as! u32) as! i32) as i64;
                    if objs[o].cls == OC_ARRAY {
                        jpc = if binary::f64_of_bits(u1) < ((objs[o].el_len as i64) as f64) { jpc + 1 } else { aux };
                        continue;
                    }
                }
                return jpc, turns;
            },
            48 => {
                if aux < jpc { turns -= 1; if turns <= 0 { return aux, turns; } }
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
                        if objs[o].cls == OC_ARRAY && ni < ((objs[o].el_len as i64) as f64) {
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
            59 => { // JOP_GET_PROP_IC (lean — zero spilled cache regs!)
                let ou = regs[b];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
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
                return jpc, turns;
            },
            60 => { // JOP_GET_PROP_IC_JF
                let ou = regs[a];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN {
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
                                    if ((v >> 32) & 0xFFFF) == VK_OBJ { jpc += 1; continue; }
                                }
                            }
                        }
                    }
                }
                return jpc, turns;
            },
            61 => { // JOP_PROP_SEQ_JF
                let ou = regs[a];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    if objs[o].cls == OC_PLAIN {
                        let ic = ics[ic_base + b];
                        if ic.gc_gen == gc_gen && ic.off >= 0 {
                            let first: i64 = objs[o].first;
                            let last: i64 = objs[o].last;
                            if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                let p = first + (ic.off as i64);
                                if p <= last && props[p].key == ic.key && (props[p].flags & (PF_DELETED | PF_ACCESSOR)) == 0 {
                                    let v = props[p].v;
                                    let cv = consts[const_base + c];
                                    if v == cv && (v >= PV_TAG || binary::f64_of_bits(v) == binary::f64_of_bits(v)) { jpc += 1; continue; }
                                    if v < PV_TAG || cv < PV_TAG {
                                        if v < PV_TAG && cv < PV_TAG && binary::f64_of_bits(v) == binary::f64_of_bits(cv) { jpc += 1; continue; }
                                        jpc = aux; continue;
                                    }
                                    let kv = (v >> 32) & 0xFFFF;
                                    if kv != ((cv >> 32) & 0xFFFF) || (kv != VK_STR && kv != VK_BIG) { jpc = aux; continue; }
                                }
                            }
                        }
                    }
                }
                return jpc, turns;
            },
            62 => { // JOP_SET_PROP_IC
                let ou = regs[a];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ {
                    let o = ((ou as! u32) as! i32) as i64;
                    let seed = objs[o].seed_idx;
                    if objs[o].cls == OC_PLAIN && (seed == -1 || seed == SEED_GLOBAL) {
                        let ic = ics[aux];
                        if ic.gc_gen == gc_gen && ic.off >= 0 {
                            let first: i64 = objs[o].first;
                            let last: i64 = objs[o].last;
                            if first >= 0 && last - first + 1 == (objs[o].count as i64) {
                                let p = first + (ic.off as i64);
                                // The same as plain_write.
                                if p <= last && props[p].key == ic.key && (props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE &&
                                   (seed == -1 || pv_k(props[p].v) != VK_OBJ) {
                                    props[p].v = regs[b]; jpc += 1; continue;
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
                    if objs[o].cls == OC_ARRAY {
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        if idx >= 0 && (idx as f64) == fn_idx {
                            let el_len: i64 = objs[o].el_len;
                            if idx < el_len && el_len <= (objs[o].el_cap as i64) {
                                let eu = els[(objs[o].el_start as i64) + idx];
                                if eu != PV_HOLE { regs[a] = eu; jpc += 1; continue; }
                            }
                        }
                    }
                }
                return jpc, turns;
            },
            66 => { // JOP_GET_ELEM_JF
                let au = regs[a]; let ku = regs[b];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let o = ((au as! u32) as! i32) as i64;
                    if objs[o].cls == OC_ARRAY {
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        if idx >= 0 && (idx as f64) == fn_idx {
                            let el_len: i64 = objs[o].el_len;
                            if idx < el_len && el_len <= (objs[o].el_cap as i64) {
                                let eu = els[(objs[o].el_start as i64) + idx];
                                if eu != PV_HOLE {
                                    if eu < PV_TAG { let n = binary::f64_of_bits(eu); jpc = if !(n == 0.0 || n != n) { jpc + 1 } else { aux }; continue; }
                                    if eu == PV_TRUE { jpc += 1; continue; }
                                    if eu == PV_FALSE || eu == PV_UNDEF || eu == PV_NULL { jpc = aux; continue; }
                                    if ((eu >> 32) & 0xFFFF) == VK_OBJ { jpc += 1; continue; }
                                }
                            }
                        }
                    }
                }
                return jpc, turns;
            },
            67 => { // JOP_SET_ELEM_RR
                let au = regs[a]; let ku = regs[b];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let o = ((au as! u32) as! i32) as i64;
                    if objs[o].cls == OC_ARRAY && objs[o].count == 0 && objs[o].seed_idx < 0 &&
                       (objs[o].pv < PV_TAG || ((objs[o].pv >> 32) & 0xFFFF) != VK_BOOL) {
                        let fn_idx = binary::f64_of_bits(ku);
                        let idx = fn_idx as! i64;
                        let el_len: i64 = objs[o].el_len;
                        if idx >= 0 && idx < el_len && (idx as f64) == fn_idx && el_len <= (objs[o].el_cap as i64) {
                            let eslot = (objs[o].el_start as i64) + idx;
                            if els[eslot] != PV_HOLE { els[eslot] = regs[c]; jpc += 1; continue; }
                        }
                    }
                }
                return jpc, turns;
            },
            _ => { return jpc, turns; },
        }
    }
    return jpc, turns;
}

// ---------------------------------------------------------------------------
// Runtime Helpers (Shadow Frame Sync, Property/Global/Elem/Call Slow Paths)

fn jit_sync_frames(es: Es&, cur_fn_id: i64, cur_jpc: i64, cur_fobj: i64, cur_world: i64,
                   cur_outer_env: i64, cur_this_u: u64, cur_argc: i64, cur_osr_env: i64,
                   cur_rbase: i64, cur_rfp: i64, base_jfp: i64) -> i64 {
    let saved_fp = es.fp;
    for i in base_jfp..es.jit_fp {
        let jf = es.jit_frames[i];
        if jf.osr_env >= 0 {
            if es.fp > 0 {
                let t = es.jit_fns[jf.fn_id].tmpl as i64;
                let bc = es.jit_bc[jf.jpc] as i64;
                es.frames[es.fp - 1].pc = (es.tmpls[t].code_start as i64) + bc;
            }
            continue;
        }
        let t = es.jit_fns[jf.fn_id].tmpl as i64;
        let bc = es.jit_bc[jf.jpc] as i64;
        let fr = Frame {
            world: jf.world as i64, fobj: jf.fobj as i64, tmpl: t,
            pc: (es.tmpls[t].code_start as i64) + bc,
            base: es.sp, env: -1, entry_env: -1, argc: jf.argc as i64, args: es.sp,
            hbase: es.hp, thisv: val_unpack(jf.this_u), stop: true,
        };
        if es.fp < es.frames.len { es.frames[es.fp] = fr; } else { es.frames.push(fr); }
        es.fp += 1;
    }
    // Also sync any pending self-recursion frames on es.jit_ret_stack[0..cur_rfp)!
    let cur_t = es.jit_fns[cur_fn_id].tmpl as i64;
    let cur_cstart = es.tmpls[cur_t].code_start as i64;
    for k in cur_rfp {
        let tag = es.jit_ret_stack[k];
        let rjpc = (tag & 0xFFFFFF) as! i64;
        let bc = if rjpc > 0 { es.jit_bc[rjpc - 1] as i64 } else { 0 };
        let fr = Frame {
            world: cur_world, fobj: cur_fobj, tmpl: cur_t,
            pc: cur_cstart + bc,
            base: es.sp, env: -1, entry_env: -1, argc: cur_argc, args: es.sp,
            hbase: es.hp, thisv: val_unpack(cur_this_u), stop: true,
        };
        if es.fp < es.frames.len { es.frames[es.fp] = fr; } else { es.frames.push(fr); }
        es.fp += 1;
    }
    let top_jf = JFrame {
        fn_id: cur_fn_id as i32, jpc: cur_jpc as i32, rbase: cur_rbase as i32,
        dst_reg: -1, argc: cur_argc as i16,
        fobj: cur_fobj as i32, world: cur_world as i32,
        outer_env: cur_outer_env as i32, osr_env: cur_osr_env as i32,
        osr_base: 0, outs: es.jit_outs as i32, this_u: cur_this_u,
    };
    if es.jit_fp < es.jit_frames.len { es.jit_frames[es.jit_fp] = top_jf; }
    else { es.jit_frames.push(top_jf); }
    es.jit_fp += 1;
    if cur_osr_env >= 0 && cur_rfp == 0 {
        if es.fp > 0 {
            let bc = es.jit_bc[cur_jpc] as i64;
            es.frames[es.fp - 1].pc = cur_cstart + bc;
        }
    } else {
        let bc = es.jit_bc[cur_jpc] as i64;
        let fr = Frame {
            world: cur_world, fobj: cur_fobj, tmpl: cur_t,
            pc: cur_cstart + bc,
            base: es.sp, env: -1, entry_env: -1, argc: cur_argc, args: es.sp,
            hbase: es.hp, thisv: val_unpack(cur_this_u), stop: true,
        };
        if es.fp < es.frames.len { es.frames[es.fp] = fr; } else { es.frames.push(fr); }
        es.fp += 1;
    }
    return saved_fp;
}

fn jit_unsync_frames(es: Es&, saved_fp: i64, cur_outer_env: i64&, cur_osr_env: i64&) {
    es.fp = saved_fp;
    es.jit_fp -= 1;
    let top_jf = es.jit_frames[es.jit_fp];
    cur_outer_env = top_jf.outer_env as i64;
    cur_osr_env = top_jf.osr_env as i64;
    es.jit_outs = top_jf.outs as i64 + 1;
    es.jit_gc_gen = jit_g_gc_gen;
}

// Once a page has changed a built-in, the engine's own scripts look properties up
// elsewhere than the page (es_kept.goose), and do without the caches here. The
// innermost frame tells who runs: functions without one are the page's, and
// only the page's code calls them (jit_get_fn_for_call).
fn jit_own_view(es: const Es&) -> bool { return es.kept_any && prelude_runs(es); }

fn jit_truthy_u(es: const Es&, u: u64) -> bool {
    if u < PV_TAG { let n = binary::f64_of_bits(u); return !(n == 0.0 || n != n); }
    let k = ((u >> 32) & 0xFFFF) as! i64;
    if k == VK_BOOL { return pv_r(u) != 0; }
    if k == VK_UNDEF || k == VK_NULL { return false; }
    if k == VK_OBJ || k == VK_SYM { return true; }
    if k == VK_STR { return es.strs[pv_r(u)].len > 0; }
    return !big_zero(es, pv_r(u));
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

fn jit_get_prop_fill(es: Es&, u: u64, ic_idx: i64, world: i64) -> u64, bool {
    if u < PV_TAG || jit_own_view(es) { return PV_UNDEF, false; }
    let key: i64 = es.jit_ic[ic_idx].key;
    if ((u >> 32) & 0xFFFF) == VK_STR {
        let p = cached_proto_prop(es, ic_idx, intrinsic_in(es, world_realm(world), P_STRING), key);
        return (if p >= 0 { es.props[p].v } else { PV_UNDEF }), p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0;
    }
    if ((u >> 32) & 0xFFFF) != VK_OBJ { return PV_UNDEF, false; }
    let o: i64 = pv_r(u);
    let cls = es.objs[o].cls;
    if cls == OC_PLAIN {
        let first: i64 = es.objs[o].first;
        if first >= 0 {
            let p = own_prop(es, o, key);
            if p >= 0 {
                if (es.props[p].flags & PF_ACCESSOR) == 0 {
                    es.jit_ic[ic_idx].obj = o as i32;
                    es.jit_ic[ic_idx].prop = p as i32;
                    es.jit_ic[ic_idx].off = (p - first) as i32;
                    es.jit_ic[ic_idx].gc_gen = es.jit_gc_gen as i32;
                    return es.props[p].v, true;
                }
                return PV_UNDEF, false;
            }
        }
        let proto: i64 = es.objs[o].proto;
        if proto >= 0 && es.objs[o].seed_idx < 0 {
            let lver = lookup_ver(es);
            if es.jit_ic[ic_idx].ver == lver && es.jit_ic[ic_idx].obj == proto && es.jit_ic[ic_idx].kind == 9 {
                return es.props[es.jit_ic[ic_idx].prop].v, true;
            }
            let pp = cached_proto_prop(es, ic_idx, proto, key);
            if pp >= 0 && (es.props[pp].flags & PF_ACCESSOR) == 0 {
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].obj = proto as i32;
                es.jit_ic[ic_idx].prop = pp as i32;
                es.jit_ic[ic_idx].kind = 9;
                return es.props[pp].v, true;
            }
        }
        return PV_UNDEF, false;
    }
    if cls == OC_ARRAY {
        if key == A_LENGTH { return val_pack_num((es.objs[o].el_len as i64) as f64), true; }
        if es.objs[o].count == 0 && es.objs[o].seed_idx < 0 && (key_is_sym(key) || str_index(es, key) < 0) {
            let proto: i64 = es.objs[o].proto;
            let lver = lookup_ver(es);
            if es.jit_ic[ic_idx].ver == lver && es.jit_ic[ic_idx].obj == proto && es.jit_ic[ic_idx].kind == 9 {
                return es.props[es.jit_ic[ic_idx].prop].v, true;
            }
            let pp = cached_proto_prop(es, ic_idx, proto, key);
            if pp >= 0 && (es.props[pp].flags & PF_ACCESSOR) == 0 {
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].obj = proto as i32;
                es.jit_ic[ic_idx].prop = pp as i32;
                es.jit_ic[ic_idx].kind = 9;
                return es.props[pp].v, true;
            }
        }
        return PV_UNDEF, false;
    }
    if (cls == OC_MAP || cls == OC_SET || cls == OC_DATAVIEW) && es.objs[o].count == 0 && es.objs[o].seed_idx < 0 {
        let proto: i64 = es.objs[o].proto;
        let lver = lookup_ver(es);
        if es.jit_ic[ic_idx].ver == lver && es.jit_ic[ic_idx].obj == proto && es.jit_ic[ic_idx].kind == 9 {
            return es.props[es.jit_ic[ic_idx].prop].v, true;
        }
        let pp = cached_proto_prop(es, ic_idx, proto, key);
        if pp >= 0 && (es.props[pp].flags & PF_ACCESSOR) == 0 {
            es.jit_ic[ic_idx].ver = lver;
            es.jit_ic[ic_idx].obj = proto as i32;
            es.jit_ic[ic_idx].prop = pp as i32;
            es.jit_ic[ic_idx].kind = 9;
            return es.props[pp].v, true;
        }
        return PV_UNDEF, false;
    }
    if cls == OC_NODE && world_off(world) == 0 &&
       (es.objs[o].b <= 0 || (es.objs[o].b == NODE_DOC && (es.names_used.count == 0 || !es.names_used.contains(key)))) {
        // A document always has a property of its own, `location`.
        if es.objs[o].seed_idx < 0 && (es.objs[o].count == 0 || own_prop(es, o, key) < 0) {
            let proto: i64 = es.objs[o].proto;
            let lver = lookup_ver(es);
            if es.jit_ic[ic_idx].ver == lver && es.jit_ic[ic_idx].obj == proto && es.jit_ic[ic_idx].kind == 9 {
                return es.props[es.jit_ic[ic_idx].prop].v, true;
            }
            let pp = cached_proto_prop(es, ic_idx, proto, key);
            if pp >= 0 && (es.props[pp].flags & PF_ACCESSOR) == 0 {
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].obj = proto as i32;
                es.jit_ic[ic_idx].prop = pp as i32;
                es.jit_ic[ic_idx].kind = 9;
                return es.props[pp].v, true;
            }
            if pp >= 0 {
                let getter: i64 = es.accessors[pv_r(es.props[pp].v)].getter;
                if getter >= 0 { return jit_host_leaf(es, getter, u, 0, 0); }
            }
        }
    }
    if cls == OC_HOST && key == A_LENGTH {
        let n = typed_plain_length(es, o, ic_idx);
        if n >= 0 { return val_pack_num(n as f64), true; }
    }
    return PV_UNDEF, false;
}

fn jit_set_prop_fill(es: Es&, obj_u: u64, val_u: u64, ic_idx: i64) -> bool {
    if obj_u < PV_TAG || ((obj_u >> 32) & 0xFFFF) != VK_OBJ || jit_own_view(es) { return false; }
    let o: i64 = pv_r(obj_u);
    if es.objs[o].cls != OC_PLAIN || es.objs[o].seed_idx >= 0 { return false; }
    let first: i64 = es.objs[o].first;
    if first < 0 { return false; }
    let key: i64 = es.jit_ic[ic_idx].key;
    let p = own_prop(es, o, key);
    if p >= 0 && plain_write(es, o, p) && (es.props[p].flags & (PF_WRITE | PF_ACCESSOR | PF_DELETED)) == PF_WRITE {
        es.jit_ic[ic_idx].obj = o as i32;
        es.jit_ic[ic_idx].prop = p as i32;
        es.jit_ic[ic_idx].off = (p - first) as i32;
        es.jit_ic[ic_idx].gc_gen = es.jit_gc_gen as i32;
        es.props[p].v = val_u;
        return true;
    }
    return false;
}

// Setters such as textContent and className, found on the prototype of a node.
fn jit_set_node_prop(es: Es&, obj_u: u64, val_at: i64, ic_idx: i64, world: i64) -> bool {
    if obj_u < PV_TAG || ((obj_u >> 32) & 0xFFFF) != VK_OBJ || jit_own_view(es) || world_off(world) != 0 { return false; }
    let o: i64 = pv_r(obj_u);
    if es.objs[o].cls != OC_NODE || es.objs[o].b > 0 || es.objs[o].count != 0 || es.objs[o].seed_idx >= 0 { return false; }
    let pp = cached_proto_prop(es, ic_idx, es.objs[o].proto, es.jit_ic[ic_idx].key as i64);
    if pp < 0 || (es.props[pp].flags & PF_ACCESSOR) == 0 { return false; }
    let setter: i64 = es.accessors[pv_r(es.props[pp].v)].setter;
    if setter < 0 { return false; }
    let _, done = jit_host_leaf(es, setter, obj_u, val_at, 1);
    return done;
}

// What the cache of a global answers. Runs no script and needs no frame.
fn jit_cached_global(es: const Es&, ic_idx: i64, world: i64) -> u64, bool {
    if world_off(world) != 0 || jit_own_view(es) { return PV_UNDEF, false; }
    let global = es.realms[world_realm(world)].global;
    let ic = es.jit_ic[ic_idx];
    if ic.ver != lookup_ver(es) || ic.obj != global { return PV_UNDEF, false; }
    let idx: i64 = ic.prop;
    if ic.kind == 1 {
        let u = es.env_vals[idx];
        if u != PV_TDZ { return u, true; }
    } else if ic.kind == 2 {
        if idx >= (es.objs[global].first as i64) && idx <= (es.objs[global].last as i64) &&
           es.props[idx].key == (ic.key as i64) && (es.props[idx].flags & (PF_ACCESSOR | PF_DELETED)) == 0 {
            return es.props[idx].v, true;
        }
    } else if ic.kind == 3 && es.realms.len == 1 && es.doc >= 0 && es.doc < es.nodes.len && es.nodes[es.doc].wrap >= 0 {
        return pv_tag(VK_OBJ, es.nodes[es.doc].wrap), true;
    }
    return PV_UNDEF, false;
}

recursive fn jit_get_global(es: Es&, ic_idx: i64, world: i64, tmpl: i64) -> u64, bool {
    let cached, hit = jit_cached_global(es, ic_idx, world);
    if hit { return cached, true; }
    let name: i64 = es.jit_ic[ic_idx].key;
    let global = es.realms[world_realm(world)].global;
    let lver = lookup_ver(es);
    if str_eq_ascii(es, name, "%import") || str_eq_ascii(es, name, "%import_source") {
        let hooks = es.realms[world_realm(world)].hooks;
        if hooks >= 0 {
            let slot = own_prop(es, hooks, name);
            if slot < 0 { return PV_UNDEF, throw_not_defined(es, name); }
            return es.props[slot].v, true;
        }
    }
    let wp = world_prop(es, world, name);
    if wp >= 0 {
        if (es.props[wp].flags & PF_ACCESSOR) != 0 {
            let v, read = get(es, v_obj(world_iso(es, world)), name);
            if !read { return PV_UNDEF, false; }
            return val_pack(v), true;
        }
        return es.props[wp].v, true;
    }
    let kept = kept_global(es, global, name);
    if kept >= 0 {
        let v, read = get_from(es, kept, name, v_obj(global));
        if !read { return PV_UNDEF, false; }
        return val_pack(v), true;
    }
    var gl_slot: i64 = -1;
    if es.global_lex.count > 0 && !is_prelude(es, tmpl) {
        let gl = es.global_lex.get(lex_key(world, name));
        if gl { gl_slot = gl; }
    }
    if gl_slot >= 0 {
        let u = es.env_vals[gl_slot];
        if u == PV_TDZ { return PV_UNDEF, throw_tdz(es, name); }
        if world_off(world) == 0 && !jit_own_view(es) {
            es.jit_ic[ic_idx].ver = lver;
            es.jit_ic[ic_idx].obj = global as i32;
            es.jit_ic[ic_idx].prop = gl_slot as i32;
            es.jit_ic[ic_idx].kind = 1;
        }
        return u, true;
    }
    let p = own_prop(es, global, name);
    if p >= 0 && (es.props[p].flags & PF_ACCESSOR) == 0 {
        if world_off(world) == 0 && !jit_own_view(es) {
            es.jit_ic[ic_idx].ver = lver;
            es.jit_ic[ic_idx].obj = global as i32;
            es.jit_ic[ic_idx].prop = p as i32;
            es.jit_ic[ic_idx].kind = 2;
        }
        return es.props[p].v, true;
    }
    if p >= 0 && (es.props[p].flags & PF_ACCESSOR) != 0 && name == es.dom_document &&
       es.realms.len == 1 && es.dom_doc_getter >= 0 && es.doc >= 0 && es.doc < es.nodes.len {
        let dw: i64 = es.nodes[es.doc].wrap;
        let g = es.accessors[prop_access(es.props[p])].getter;
        if dw >= 0 && g >= 0 && es.objs[g].cls == OC_FUNC && es.objs[g].a == es.dom_doc_getter as i64 {
            mark_proto(es, global);
            if world_off(world) == 0 && !jit_own_view(es) {
                es.jit_ic[ic_idx].ver = lver;
                es.jit_ic[ic_idx].obj = global as i32;
                es.jit_ic[ic_idx].prop = p as i32;
                es.jit_ic[ic_idx].kind = 3;
            }
            return pv_tag(VK_OBJ, dw as i32), true;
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
    if t >= es.jit_tmpl_state.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    let st = es.jit_tmpl_state[t] as i64;
    if st < 0 { return -1; }
    // It gets no frame, and the innermost one has to tell whose code runs.
    if es.fp > 0 && is_prelude(es, es.frames[es.fp - 1].tmpl) { return -1; }
    if st >= JIT_FN_BASE {
        let fn_id = st - JIT_FN_BASE;
        return if (es.jit_fns[fn_id].flags & JF_CALLS) != 0 { fn_id } else { -1 };
    }
    let tf: i64 = es.tmpls[t].flags;
    if (tf & (TF_CTOR | TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS | TF_CLOSED)) != TF_CLOSED || !jit_stays_inside(es, t) {
        es.jit_tmpl_state[t] = JIT_LOOPS_ONLY as i32;
        return -1;
    }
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

// The loop of `jf` that begins at `jpc`, or -1.
fn jit_loop_at(es: const Es&, jf: JFn, jpc: i64) -> i64 {
    for k in (jf.osr_start as i64)..(jf.osr_start as i64) + (jf.osr_len as i64) {
        if (es.jit_osr[k].jpc as i64) == jpc { return k; }
    }
    return -1;
}

fn jit_ensure_regs(es: Es&, need: i64) {
    if need > es.jit_regs.len {
        let cap = max(need + 512, es.jit_regs.len * 2);
        es.jit_regs.resize(cap, PV_UNDEF);
    }
    if es.jit_ret_stack.len < 512 { es.jit_ret_stack.resize(512, 0); }
}

fn jit_try_native_fast(es: Es&, nid: i64, recv_u: u64, arg_base: i64, argc: i64) -> u64, bool, bool {
    if nid == 310 && argc == 1 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let ao: i64 = pv_r(recv_u);
        if es.objs[ao].cls == OC_ARRAY {
            let el_len: i64 = es.objs[ao].el_len;
            if el_len < (es.objs[ao].el_cap as i64) && es.objs[ao].extensible && es.objs[ao].count == 0 &&
               es.objs[ao].seed_idx < 0 && pv_k(es.objs[ao].pv) != VK_BOOL && pv_r(es.objs[ao].pv) == 0 &&
               es.objs[ao].proto == P_ARRAY && plain_array_prototypes(es) {
                es.els[(es.objs[ao].el_start as i64) + el_len] = es.jit_regs[arg_base];
                es.objs[ao].el_len = (el_len + 1) as u32;
                return val_pack_num((el_len + 1) as f64), true, true;
            }
        }
        return PV_UNDEF, false, true;
    }
    if nid == 120 && argc == 2 {
        let eq = same_value(es, val_unpack(es.jit_regs[arg_base]), val_unpack(es.jit_regs[arg_base + 1]));
        return (if eq { PV_TRUE } else { PV_FALSE }), true, true;
    }
    if nid >= 801 && nid <= 804 && recv_u >= PV_TAG && ((recv_u >> 32) & 0xFFFF) == VK_OBJ {
        let mo: i64 = pv_r(recv_u);
        if es.objs[mo].cls == OC_MAP {
            let tab = es.objs[mo].a;
            let k = if argc >= 1 { val_unpack(es.jit_regs[arg_base]) } else { v_undef() };
            if nid == 801 {
                let e = map_find(es, tab, k);
                return (if e < 0 { PV_UNDEF } else { es.mapents[e].v }), true, true;
            }
            if nid == 802 {
                let v = if argc >= 2 { val_unpack(es.jit_regs[arg_base + 1]) } else { v_undef() };
                map_put(es, tab, k, v);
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
            let k = if argc >= 1 { val_unpack(es.jit_regs[arg_base]) } else { v_undef() };
            if nid == 821 { map_put(es, tab, k, k); return recv_u, true, true; }
            if nid == 822 { return (if map_find(es, tab, k) >= 0 { PV_TRUE } else { PV_FALSE }), true, true; }
            return (if map_remove(es, tab, k) { PV_TRUE } else { PV_FALSE }), true, true;
        }
        return PV_UNDEF, false, true;
    }
    if argc >= 1 && es.jit_regs[arg_base] < PV_TAG {
        let y = if argc > 1 { val_unpack(es.jit_regs[arg_base + 1]) } else { v_undef() };
        let n, done = native_number_now(es, nid, val_unpack(recv_u), binary::f64_of_bits(es.jit_regs[arg_base]), argc, y);
        if done { return val_pack_num(n), true, true; }
    }
    return PV_UNDEF, false, true;
}

// A DOM operation of the prelude that the host does itself, with its arguments
// in registers. False means that nothing happened and the usual call has to run.
// No frame is written, so whatever the host would read from one goes that way.
fn jit_host_leaf(es: Es&, f: i64, this_u: u64, arg_base: i64, argc: i64) -> u64, bool {
    if es.objs[f].cls != OC_FUNC { return PV_UNDEF, false; }
    let tier: i64 = es.tmpl_tier[es.objs[f].a];
    if tier >= -1 || es.realms.len != 1 || es.realms[0].trace_nodes > 0 ||
       es.debug_bps.count > 0 || es.debug_step != 0 { return PV_UNDEF, false; }
    let sp0 = es.sp;
    push(es, v_obj(f));
    push(es, val_unpack(this_u));
    for k in argc { push(es, val_unpack(es.jit_regs[arg_base + k])); }
    if !host_leaf(es, -tier - 2, sp0 + 2, argc) { es.sp = sp0; return PV_UNDEF, false; }
    return val_pack(pop(es)), true;
}

// ---------------------------------------------------------------------------
// Outer Executor: Calls jit_run_hot, handles slow ops, external calls, GC, OSR.

recursive fn jit_exec(
    es: Es&, init_fn_id: i64, init_jpc: i64, init_rbase: i64, init_fobj: i64,
    init_world: i64, init_outer_env: i64, init_this_u: u64, init_argc: i64,
    init_osr_env: i64, init_osr_base: i64, can_pause: bool, limit_in: i64
) -> i64, u64, i64 {
    let base_jfp = es.jit_fp;
    // CRITICAL: restore es.jit_sp back to init_rbase (not post-allocation es.jit_sp) so dead registers are never retained by GC!
    let base_jsp = init_rbase;
    let init_top = init_rbase + (es.jit_fns[init_fn_id].nregs as i64);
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
    var budget: i64 = JIT_FIRST_TURNS;
    var turns = budget;
    var turns_left: i64 = 0; // the rest of them, when memory has to be looked at before
    es.jit_outs = 0;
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

    loop {
        if fn_id != cached_fn_id || cur_world != cached_world {
            cached_fn_id = fn_id;
            cached_world = cur_world;
            jf = es.jit_fns[fn_id];
            meta_ic = jf.ic_len as i64;
            let meta = es.jit_ic[meta_ic];
            f64_base = meta.prop as i64;
            const_base = meta.off as i64;
            ic_base = jf.ic_start as i64;
            self_nregs = jf.nregs as i64;
            self_nslots = jf.nslots as i64;
            self_param0 = if jf.param_start >= 0 && jf.nparams >= 1 { jf.param_start as i64 } else { -1 };
            cur_global = es.realms[world_realm(cur_world)].global as i32;
        }
        let self_ok = cur_fobj >= 0 && world_off(cur_world) == 0 && (jf.flags & JF_FAST_SELF) != 0 &&
                      cur_osr_env < 0 && !jit_own_view(es);
        let start_jpc = jpc;

        // Pick the leanest register-pinned kernel for the next instruction!
        let peek_op = es.jit_ops[jpc] & 255;
        if rfp > 0 || ((peek_op == 77 || peek_op == 93) && self_ok) {
            if rbase + self_nregs * 8 > es.jit_regs.len { jit_ensure_regs(es, rbase + self_nregs * 64); }
            let cur_fobj_u = pv_tag(VK_OBJ, cur_fobj as i32);
            let lver = lookup_ver(es);
            var self_mask: u64 = 0;
            let nic = min(64, meta_ic - ic_base);
            for k in nic {
                let ic = es.jit_ic[ic_base + k];
                if ic.ver == lver && ic.obj == cur_global && ic.kind == 2 && es.props[ic.prop].v == cur_fobj_u {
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
            }
        } else if (peek_op <= 58 && peek_op != 47 && peek_op != 56 && peek_op != 50 && peek_op != 51 && peek_op != 53) || (peek_op >= 89 && peek_op <= 92) {
            // Ultra-lean 7-arg numeric/bitwise/branch kernel on direct local slice es.jit_regs[rbase..rbase+self_nregs]!
            let njpc, nturns = jit_run_num(
                es.jit_ops[..], es.jit_f64s[..], es.jit_consts[..],
                es.jit_regs[rbase..rbase + self_nregs],
                jpc, turns, f64_base
            );
            jpc = njpc; turns = nturns;
        }
        // If we stopped at a property/element/length op (or started at one) and the caches are on, run the lean object/array kernel!
        if turns > 0 && rfp == 0 && !jit_own_view(es) {
            let op2 = es.jit_ops[jpc] & 255;
            if op2 == 47 || op2 == 56 || (op2 >= 59 && op2 <= 62) || (op2 >= 65 && op2 <= 67) {
                let njpc, nturns = jit_run_mem(
                    es.jit_ops[..], es.jit_f64s[..], es.jit_consts[..],
                    es.jit_regs[rbase..rbase + self_nregs],
                    es.objs[..], es.props[..], es.els[..], es.jit_ic[..],
                    jpc, turns, f64_base, const_base, ic_base, es.jit_gc_gen as i32
                );
                jpc = njpc; turns = nturns;
            }
            // If we bounced onto a JOP_CALL_GLOBAL1 / JOP_CALL_GLOBAL1_SUB self-call right after jit_run_num, immediately run jit_run_self!
            let op2s = es.jit_ops[jpc] & 255;
            if turns > 0 && self_ok && (op2s == 77 || op2s == 93) {
                if rbase + self_nregs * 8 > es.jit_regs.len { jit_ensure_regs(es, rbase + self_nregs * 64); }
                let cur_fobj_u = pv_tag(VK_OBJ, cur_fobj as i32);
                let lver = lookup_ver(es);
                var self_mask: u64 = 0;
                let nic = min(64, meta_ic - ic_base);
                for k in nic {
                    let ic = es.jit_ic[ic_base + k];
                    if ic.ver == lver && ic.obj == cur_global && ic.kind == 2 && es.props[ic.prop].v == cur_fobj_u {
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
                }
            }
            // If jit_run_mem exited onto a numeric/bitwise op (e.g. bitwise, div, or i32 fusion), jump back into jit_run_num!
            if turns > 0 && rfp == 0 && jpc != start_jpc {
                let op3 = es.jit_ops[jpc] & 255;
                if (op3 >= 89 && op3 <= 92) || (op3 <= 42 && op3 != 11 && op3 != 19 && op3 != 21 && op3 != 23 && !(op3 >= 26 && op3 <= 31) && op3 != 34) {
                    continue;
                }
            }
        }

        // Check periodic loop GC / retired-frame pause when turns ran out.
        if turns <= 0 {
            let retired = es.gc_retired >= RETIRED_FRAME_LIMIT && can_pause;
            let outside = turns_left == 0 && es.jit_outs >= budget;
            if (retired || outside) && cur_osr_env >= 0 && es.jit_fp == base_jfp && rfp == 0 {
                let at = jit_loop_at(es, jf, jpc);
                if at >= 0 {
                    // The interpreter goes on with this loop. When each turn needed
                    // the VM, it also keeps it for some time.
                    if outside { es.jit_osr[at].rest = JIT_REST; }
                    let bc_out: i64 = es.jit_osr[at].bc_off; // jit_bc is where code first came out, perhaps later
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_MID, PV_UNDEF, bc_out;
                }
            }
            if turns_left > 0 { turns = turns_left; turns_left = 0; }
            else { budget = JIT_LOOP_TURNS; turns = budget; es.jit_outs = 0; }
            if !es.gc_host && !es.loading_prelude && es.gc_floor > 0 {
                if limit == 0 { limit = task_limit(es); }
                else if gc_weight(es) >= limit {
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
                let va = val_unpack(ua);
                let vb = val_unpack(ub);
                if va.k == VK_STR && vb.k == VK_STR {
                    es.jit_regs[rbase + a] = pv_tag(VK_STR, str_concat(es, va.r, vb.r) as i32);
                } else if va.k == VK_STR && vb.k == VK_NUM {
                    es.jit_regs[rbase + a] = pv_tag(VK_STR, str_concat_num(es, va.r, vb.n) as i32);
                } else if va.k == VK_NUM && vb.k == VK_STR {
                    let sa = number_text(es, va.n, es.gc_floor != 0);
                    es.jit_regs[rbase + a] = pv_tag(VK_STR, str_concat(es, sa, vb.r) as i32);
                } else if va.k == VK_BIG && vb.k == VK_BIG {
                    es.jit_regs[rbase + a] = val_pack(big_add(es, va.r, vb.r, false));
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let res, ok = op_add(es, va, vb);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(res);
                }
            },
            4 => { // JOP_ADD_RI slow
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_add(es, val_unpack(es.jit_regs[rbase + b]), v_num(es.jit_f64s[aux]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
            },
            25 => { // JOP_NEG slow
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let n, ok = to_numeric(es, val_unpack(es.jit_regs[rbase + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack_num(n);
                }
            },
            27 => { // JOP_NOT
                es.jit_regs[rbase + a] = if jit_truthy_u(es, es.jit_regs[rbase + b]) { PV_FALSE } else { PV_TRUE };
            },
            28 => { // JOP_BNOT
                let ua = es.jit_regs[rbase + b];
                if ua < PV_TAG {
                    es.jit_regs[rbase + a] = val_pack_num(((~to_int32(binary::f64_of_bits(ua))) as! i32) as f64);
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let n, ok = to_numeric(es, val_unpack(ua));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                } else if aux == OP_EQ || aux == OP_NE {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = loose_eq(es, val_unpack(ua), val_unpack(ub));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = if (if aux == OP_EQ { r } else { !r }) { PV_TRUE } else { PV_FALSE };
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = op_compare(es, aux, val_unpack(ua), val_unpack(ub));
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(r);
                }
            },
            35, 36, 37, 38 => { // JOP_LT/LE/GT/GE_RR_JF slow
                let cop = if op == 35 { OP_LT } else if op == 36 { OP_LE } else if op == 37 { OP_GT } else { OP_GE };
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let r, ok = op_compare(es, cop, val_unpack(es.jit_regs[rbase + a]), val_unpack(es.jit_regs[rbase + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if !truthy(es, r) { jpc = aux; }
            },
            39, 40, 41, 42 => { // JOP_LT/LE/GT/GE_RI_JF slow
                let cop = if op == 39 { OP_LT } else if op == 40 { OP_LE } else if op == 41 { OP_GT } else { OP_GE };
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let r, ok = op_compare(es, cop, val_unpack(es.jit_regs[rbase + a]), v_num(es.jit_f64s[f64_base + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if !truthy(es, r) { jpc = aux; }
            },
            43 => { if !jit_seq_u(es, es.jit_regs[rbase + a], es.jit_regs[rbase + b]) { jpc = aux; } },
            44 => { if jit_seq_u(es, es.jit_regs[rbase + a], es.jit_regs[rbase + b]) { jpc = aux; } },
            45 => { if !jit_seq_u(es, es.jit_regs[rbase + a], es.jit_consts[const_base + b]) { jpc = aux; } },
            46 => { if jit_seq_u(es, es.jit_regs[rbase + a], es.jit_consts[const_base + b]) { jpc = aux; } },
            47 => { // JOP_LT_LEN_JF slow
                let u1 = es.jit_regs[rbase + a];
                let u2 = es.jit_regs[rbase + b];
                if u1 < PV_TAG && u2 >= PV_TAG && ((u2 >> 32) & 0xFFFF) == VK_OBJ && es.objs[pv_r(u2)].cls == OC_HOST {
                    let tlen = typed_plain_length(es, pv_r(u2), cur_jpc);
                    if tlen >= 0 {
                        if !(binary::f64_of_bits(u1) < (tlen as f64)) { jpc = aux; }
                        continue;
                    }
                }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let lv, ok1 = get(es, val_unpack(u2), A_LENGTH);
                if !ok1 { jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env); jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                let r, ok2 = op_compare(es, OP_LT, val_unpack(u1), lv);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok2 { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                if !truthy(es, r) { jpc = aux; }
            },
            48 => {
                if aux < cur_jpc { turns -= 1; }
                jpc = aux;
            },
            49 => { if !jit_truthy_u(es, es.jit_regs[rbase + a]) { jpc = aux; } },
            50 => {
                if jit_truthy_u(es, es.jit_regs[rbase + a]) {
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
            54, 55, 56, 57 => { // Fused INC_LT/LE fallback (e.g. when the caches are off or rfp > 0)
                let ui = es.jit_regs[rbase + a];
                if ui < PV_TAG {
                    es.jit_regs[rbase + a] = val_pack_num(binary::f64_of_bits(ui) + 1.0);
                    turns -= 1;
                    jpc = aux;
                }
            },
            58 => { // JOP_ADD_LE_RR_JMP slow
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_add(es, val_unpack(es.jit_regs[rbase + a]), val_unpack(es.jit_regs[rbase + b]));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(res);
                jpc = aux;
            },
            59 => { // JOP_GET_PROP_IC miss
                let ou = es.jit_regs[rbase + b];
                let v, hit = jit_get_prop_fill(es, ou, aux, cur_world);
                if hit { es.jit_regs[rbase + a] = v; }
                else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[aux].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.jit_regs[rbase + a] = val_pack(r);
                }
            },
            60 => { // JOP_GET_PROP_IC_JF miss
                let ou = es.jit_regs[rbase + a];
                let ic_idx = ic_base + b;
                let v, hit = jit_get_prop_fill(es, ou, ic_idx, cur_world);
                if hit {
                    if !jit_truthy_u(es, v) { jpc = aux; }
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[ic_idx].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    if !truthy(es, r) { jpc = aux; }
                }
            },
            61 => { // JOP_PROP_SEQ_JF miss
                let ou = es.jit_regs[rbase + a];
                let ic_idx = ic_base + b;
                let cv = es.jit_consts[const_base + c];
                let v, hit = jit_get_prop_fill(es, ou, ic_idx, cur_world);
                if hit {
                    if !jit_seq_u(es, v, cv) { jpc = aux; }
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[ic_idx].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    if !jit_seq_u(es, val_pack(r), cv) { jpc = aux; }
                }
            },
            62 => { // JOP_SET_PROP_IC miss
                let ou = es.jit_regs[rbase + a];
                let vu = es.jit_regs[rbase + b];
                if !jit_set_prop_fill(es, ou, vu, aux) && !jit_set_node_prop(es, ou, rbase + b, aux, cur_world) {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    es.set_failed = false;
                    var ok = set(es, val_unpack(ou), es.jit_ic[aux].key as i64, val_unpack(vu));
                    if ok && es.set_failed { ok = set_failure(es, es.fp - 1); }
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                }
            },
            63 => { // JOP_ADD_PROP_IC
                let ou = es.jit_regs[rbase + a];
                let rhs_u = es.jit_regs[rbase + b];
                var done = false;
                if rhs_u < PV_TAG && ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ && !jit_own_view(es) {
                    let o: i64 = pv_r(ou);
                    if es.objs[o].cls == OC_PLAIN && es.objs[o].seed_idx < 0 {
                        let p = cached_field(es, aux, o, es.jit_ic[aux].key as i64);
                        if p >= 0 && plain_write(es, o, p) && (es.props[p].flags & (PF_WRITE | PF_ACCESSOR)) == PF_WRITE {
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
                    if !ok1 { jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env); jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    let sum, ok2 = op_add(es, cur, val_unpack(rhs_u));
                    if !ok2 { jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env); jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    es.set_failed = false;
                    var ok3 = set(es, val_unpack(ou), key, sum);
                    if ok3 && es.set_failed { ok3 = set_failure(es, es.fp - 1); }
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok3 { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                }
            },
            64 => { // JOP_GET_METHOD_IC (inline fast proto IC check for Map/Set/Array/Node methods!)
                let ou = es.jit_regs[rbase + c];
                if ou >= PV_TAG && ((ou >> 32) & 0xFFFF) == VK_OBJ && !jit_own_view(es) {
                    let o: i64 = pv_r(ou);
                    let cls = es.objs[o].cls;
                    if (cls == OC_MAP || cls == OC_SET || cls == OC_DATAVIEW || cls == OC_ARRAY) && es.objs[o].count == 0 && es.objs[o].seed_idx < 0 {
                        let ic = es.jit_ic[aux];
                        if ic.kind == 9 && ic.obj == es.objs[o].proto && ic.ver == lookup_ver(es) {
                            es.jit_regs[rbase + a] = es.props[ic.prop].v;
                            es.jit_regs[rbase + b] = ou;
                            continue;
                        }
                    }
                }
                let v, hit = jit_get_prop_fill(es, ou, aux, cur_world);
                if hit {
                    es.jit_regs[rbase + a] = v;
                    es.jit_regs[rbase + b] = ou;
                } else {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let r, ok = get(es, val_unpack(ou), es.jit_ic[aux].key as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                        if es.objs[o].cls == OC_ARRAY && idx < (es.objs[o].el_len as i64) {
                            let ev = el_get(es, o, idx);
                            if ev.k != VK_HOLE { got_u = val_pack(ev); fast = true; }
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
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    got_u = val_pack(r);
                }
                if op == 65 { es.jit_regs[rbase + a] = got_u; }
                else if !jit_truthy_u(es, got_u) { jpc = aux; }
            },
            67 => { // JOP_SET_ELEM_RR miss
                let au = es.jit_regs[rbase + a];
                let ku = es.jit_regs[rbase + b];
                let vu = es.jit_regs[rbase + c];
                if au >= PV_TAG && ((au >> 32) & 0xFFFF) == VK_OBJ && ku < PV_TAG {
                    let o: i64 = pv_r(au);
                    let idx = f64_to_index(binary::f64_of_bits(ku));
                    if idx >= 0 {
                        if es.objs[o].cls == OC_ARRAY && idx < (es.objs[o].el_len as i64) &&
                           es.objs[o].extensible && es.objs[o].count == 0 && es.objs[o].seed_idx < 0 &&
                           pv_k(es.objs[o].pv) != VK_BOOL && pv_r(es.objs[o].pv) == 0 &&
                           es.objs[o].proto == P_ARRAY && plain_array_prototypes(es) {
                            el_set(es, o, idx, val_unpack(vu));
                            continue;
                        }
                        if vu < PV_TAG && es.objs[o].cls == OC_HOST && es.objs[o].a != TK_I64 && es.objs[o].a != TK_U64 {
                            typed_put(es, o, idx, binary::f64_of_bits(vu)); continue;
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
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            68 => { // JOP_GET_GLOBAL_IC
                let cached, hit = jit_cached_global(es, aux, cur_world);
                if hit { es.jit_regs[rbase + a] = cached; continue; }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let u, ok = jit_get_global(es, aux, cur_world, jf.tmpl as i64);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                if world_off(cur_world) != 0 && (mode == 2 || own_prop(es, alone, name) >= 0 || (!es.global_lex.contains(lk) && own_prop(es, global, name) < 0)) {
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
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
            },
            70 => { // JOP_GET_VAR
                var u: u64 = PV_UNDEF;
                if b == 0 {
                    u = es.jit_regs[rbase + c];
                } else {
                    var e = cur_outer_env;
                    var h = b - 1;
                    while h > 0 { e = es.envs[e].parent; h -= 1; }
                    let eslot = (es.envs[e].start as i64) + c;
                    u = es.env_vals[eslot];
                    if pv_k(u) == VK_SEED {
                        let obj = seed_obj_for(es, world_realm(cur_world), pv_r(u));
                        u = pv_tag(VK_OBJ, obj as i32);
                        es.env_vals[eslot] = u;
                    }
                }
                if aux >= 0 && u == PV_TDZ {
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let _ = throw_tdz(es, aux);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    jit_unwind(es, base_jfp, base_jsp, init_top);
                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
                }
                es.jit_regs[rbase + a] = u;
            },
            71 => { // JOP_SET_VAR
                let u = es.jit_regs[rbase + a];
                if b == 0 { es.jit_regs[rbase + c] = u; }
                else {
                    var e = cur_outer_env;
                    var h = b - 1;
                    while h > 0 { e = es.envs[e].parent; h -= 1; }
                    es.env_vals[(es.envs[e].start as i64) + c] = u;
                }
            },
            72 => { // JOP_NEW_OBJ
                let o = obj_new(es, intrinsic_in(es, world_realm(cur_world), P_OBJECT), OC_PLAIN);
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, o as i32);
            },
            73 => { // JOP_NEW_ARR
                let o = obj_new(es, intrinsic_in(es, world_realm(cur_world), P_ARRAY), OC_ARRAY);
                es.jit_regs[rbase + a] = pv_tag(VK_OBJ, o as i32);
            },
            74 => { // JOP_DEF_FIELD (c == 1 guarantees distinct key on fresh plain object -> direct add_prop!)
                let o: i64 = pv_r(es.jit_regs[rbase + a]);
                let vu = es.jit_regs[rbase + b];
                if es.objs[o].cls == OC_PLAIN {
                    if (c == 1 || es.objs[o].count == 0) && es.objs[o].seed_idx < 0 { add_prop(es, o, aux, val_unpack(vu), PF_DEFAULT); }
                    else { put_prop(es, o, aux, val_unpack(vu), PF_DEFAULT); }
                } else { define_own(es, o, aux, val_unpack(vu), PF_DEFAULT); }
            },
            75 => { // JOP_ARR_PUSH
                let o: i64 = pv_r(es.jit_regs[rbase + a]);
                el_push(es, o, val_unpack(es.jit_regs[rbase + b]));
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
                            if !sok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            a0_u = val_pack(sv);
                        }
                    } else {
                        a0_u = es.jit_regs[rbase + b];
                    }
                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                    let gu, gok = jit_get_global(es, aux, cur_world, jf.tmpl as i64);
                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                    if !gok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                    fn_u = gu;
                } else {
                    fn_u = es.jit_regs[rbase + b];
                    a0_u = es.jit_regs[rbase + c];
                }
                if fn_u >= PV_TAG && ((fn_u >> 32) & 0xFFFF) == VK_OBJ {
                    let f: i64 = pv_r(fn_u);
                    let cls = es.objs[f].cls;
                    // Direct self-call onto fast 1-word ret_stack right after IC warmup!
                    if (op == 77 || op == 93) && f == cur_fobj && self_ok && rfp < JIT_SELF_DEPTH {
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
                        let cfn_id = jit_get_fn_for_call(es, f);
                        if cfn_id >= 0 && rfp == 0 {
                            let cfn = es.jit_fns[cfn_id];
                            let cflags: i64 = cfn.flags;
                            let fw = fn_world(es.objs[f].pv);
                            if (cflags & TF_ARROW) != 0 || cfn.this_slot < 0 || (cflags & TF_STRICT) != 0 || world_off(fw) == 0 {
                                if es.fp + (es.jit_fp - base_jfp) + 1 >= MAX_JS_FRAMES {
                                    let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                                    let _ = throw_range(es, "Maximum call stack size exceeded");
                                    jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                                    jit_unwind(es, base_jfp, base_jsp, init_top);
                                    return JIT_DONE_EXC, PV_UNDEF, cur_bc;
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
                                var c_this: u64 = PV_UNDEF;
                                if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                    if (cflags & TF_ARROW) == 0 && (cflags & TF_STRICT) == 0 {
                                        c_this = pv_tag(VK_OBJ, realm_this(es, fw) as i32);
                                    }
                                    if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                    let ctm = es.tmpls[cfn.tmpl];
                                    if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
                                    if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                }
                                if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                                if cfn.param_start >= 0 && cfn.nparams >= 1 { es.jit_regs[child_rbase + (cfn.param_start as i64)] = a0_u; }
                                fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                                cur_fobj = f; cur_world = fw; cur_outer_env = c_outer;
                                cur_this_u = c_this; cur_argc = 1; cur_osr_env = -1; cur_osr_base = 0;
                                continue;
                            }
                        }
                    } else if cls == OC_NATIVE && op != 93 {
                        let a_slot = rbase + (if op == 77 { b } else { c });
                        let res_u, handled, ok = jit_try_native_fast(es, es.objs[f].a, PV_UNDEF, a_slot, 1);
                        if handled {
                            if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            es.jit_regs[rbase + a] = res_u;
                            continue;
                        }
                    }
                }
                if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns_left += turns; turns = 0; }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                push(es, val_unpack(fn_u));
                push(es, v_undef());
                push(es, val_unpack(a0_u));
                let ok = invoke(es, sp0 + 2, 1, false, v_undef());
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { es.sp = sp0; jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(pop(es));
            },
            78 => { // JOP_CALL
                let cb = rbase + b;
                let argc = c;
                let fn_u = es.jit_regs[cb];
                let this_u = es.jit_regs[cb + 1];
                if fn_u >= PV_TAG && ((fn_u >> 32) & 0xFFFF) == VK_OBJ {
                    let f: i64 = pv_r(fn_u);
                    let cls = es.objs[f].cls;
                    if cls == OC_FUNC && es.tmpl_tier[es.objs[f].a] < -1 {
                        if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns_left += turns; turns = 0; }
                        let res_u, done = jit_host_leaf(es, f, this_u, cb + 2, argc);
                        if done { es.jit_regs[rbase + a] = res_u; continue; }
                    }
                    if cls == OC_NATIVE {
                        let res_u, handled, ok = jit_try_native_fast(es, es.objs[f].a, this_u, cb + 2, argc);
                        if handled {
                            if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            es.jit_regs[rbase + a] = res_u;
                            continue;
                        }
                    } else if cls == OC_FUNC && rfp == 0 {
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
                            if !this_ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                            if es.fp + (es.jit_fp - base_jfp) + 1 >= MAX_JS_FRAMES {
                                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                                let _ = throw_range(es, "Maximum call stack size exceeded");
                                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                                jit_unwind(es, base_jfp, base_jsp, init_top);
                                return JIT_DONE_EXC, PV_UNDEF, cur_bc;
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
                            if (cflags & (JF_FAST_SELF as i64)) == 0 {
                                if cfn.this_slot >= 0 { es.jit_regs[child_rbase + (cfn.this_slot as i64)] = c_this; }
                                let ctm = es.tmpls[cfn.tmpl];
                                if ctm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[child_rbase + (ctm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
                                if ctm.func_slot >= 0 { es.jit_regs[child_rbase + (ctm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                            }
                            if cfn.self_slot >= 0 { es.jit_regs[child_rbase + (cfn.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
                            if cfn.param_start >= 0 {
                                let ncopy = min(argc, cfn.nparams as i64);
                                let ps: i64 = cfn.param_start;
                                for k in ncopy { es.jit_regs[child_rbase + ps + k] = es.jit_regs[cb + 2 + k]; }
                            }
                            fn_id = cfn_id; jpc = cfn.code_start as i64; rbase = child_rbase;
                            cur_fobj = f; cur_world = fw; cur_outer_env = c_outer;
                            cur_this_u = c_this; cur_argc = argc; cur_osr_env = -1; cur_osr_base = 0;
                            continue;
                        }
                    }
                }
                if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns_left += turns; turns = 0; }
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                push(es, val_unpack(fn_u));
                push(es, val_unpack(this_u));
                for k in argc { push(es, val_unpack(es.jit_regs[cb + 2 + k])); }
                let ok = invoke(es, sp0 + 2, argc, false, v_undef());
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { es.sp = sp0; jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(pop(es));
            },
            79 => { // JOP_NEW
                if limit == 0 { limit = task_limit(es); } else if gc_weight(es) >= limit { turns_left += turns; turns = 0; }
                let cb = rbase + b;
                let argc = c;
                let fv = val_unpack(es.jit_regs[cb]);
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let sp0 = es.sp;
                push(es, fv);
                push(es, v_undef());
                for k in argc { push(es, val_unpack(es.jit_regs[cb + 1 + k])); }
                let ok = invoke(es, sp0 + 2, argc, true, fv);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { es.sp = sp0; jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(pop(es));
            },
            80, 81 => { // JOP_RET / JOP_RET_UNDEF
                let ret_u = if op == 80 { es.jit_regs[rbase + a] } else { PV_UNDEF };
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
                    es.jit_sp = base_jsp;
                    return JIT_DONE_OK, ret_u, 0;
                }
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
                let st = es.units.len;
                es.units.resize(st + total, 0);
                var at = st;
                for k in c {
                    let s = es.strs[pv_r(es.jit_regs[cb + k])];
                    if s.len > 0 {
                        es.units[at..at + s.len].copy_from(es.units[s.start..s.start + s.len]);
                        at += s.len;
                    }
                }
                es.jit_regs[rbase + a] = pv_tag(VK_STR, js_tail(es, st) as i32);
            },
            83 => { // JOP_THROW
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                es.exc = val_unpack(es.jit_regs[rbase + a]);
                let t = jf.tmpl as i64;
                es.thrown_pos = code_pos(es, t, (es.tmpls[t].code_start as i64) + cur_bc);
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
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
                    if gl && !is_prelude(es, jf.tmpl as i64) {
                        let u = es.env_vals[gl];
                        if u == PV_TDZ { ok = throw_tdz(es, name); } else { res = val_unpack(u); }
                    } else {
                        let found, okf = has_property(es, global, name);
                        if !okf { ok = false; }
                        else if found { res, ok = get_from(es, global, name, v_obj(global)); }
                    }
                }
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                    if start_i >= 0 && es.objs[o].cls == OC_ARRAY {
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
                                    else if jit_truthy_u(es, item) { found = true; break; }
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
                            if el_len <= (es.objs[o].el_cap as i64) && es.objs[o].count == 0 &&
                               es.objs[o].seed_idx < 0 && pv_k(es.objs[o].pv) != VK_BOOL {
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
                        } else if cls == OC_HOST && vu < PV_TAG && es.objs[o].a != TK_I64 && es.objs[o].a != TK_U64 {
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
            88 => { // JOP_REDUCE: native Goose reduce_loop / run_cond_reduce directly on JIT locals!
                let meta_i = aux;
                let top_jpc = es.jit_consts[meta_i] as! i64;
                let ex_jpc = es.jit_consts[meta_i + 1] as! i64;
                let plan_id = es.jit_consts[meta_i + 2] as! i64;
                let keep = es.jit_consts[meta_i + 3] != 0;
                if keep && cur_osr_env < 0 { jpc = top_jpc; continue; }
                let t = jf.tmpl as i64;
                let cstart: i64 = es.tmpls[t].code_start;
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
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
                es.jit_regs[rbase + a] = val_pack(fin);
            },
            92 => { // JOP_ADD_INC_LT_RI_JMP slow
                let ua = es.jit_regs[rbase + a];
                let ub = es.jit_regs[rbase + b];
                let sfp = jit_sync_frames(es, fn_id, cur_jpc, cur_fobj, cur_world, cur_outer_env, cur_this_u, cur_argc, cur_osr_env, rbase, rfp, base_jfp);
                let res, ok = op_add(es, val_unpack(ua), val_unpack(ub));
                jit_unsync_frames(es, sfp, cur_outer_env, cur_osr_env);
                if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                    if !ok { jit_unwind(es, base_jfp, base_jsp, init_top); return JIT_DONE_EXC, PV_UNDEF, cur_bc; }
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
                    es.jit_sp = base_jsp;
                    return JIT_DONE_OK, ret_u, 0;
                }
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
                    let items = if es.objs[ao].cls == OC_ARRAY { ao } else { scan_items(es, ao) };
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
            _ => {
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
        if t < 0 || t >= es.tmpls.len || es.jit_tmpl_state[t] != 0 { continue; }
        let fn_id = jit_compile(es, t);
        es.jit_tmpl_state[t] = if fn_id >= 0 { (JIT_FN_BASE + fn_id) as i32 } else { -1 };
    }
}

recursive fn jit_try_call(es: Es&, f: i64, argbase: i64, argc: i64) -> bool, bool {
    let t = es.objs[f].a;
    if t < es.jit_tmpl_state.len && es.jit_tmpl_state[t] < 0 { return false, true; }
    if es.loading_prelude || es.debug_step != 0 || es.debug_bps.count > 0 || es.in_pause_loop { return false, true; }
    let fw = fn_world(es.objs[f].pv);
    if es.realms[world_realm(fw)].debug_mask != 0 { return false, true; }
    jit_sync_state(es);
    let fn_id = jit_get_fn_for_call(es, f);
    if fn_id < 0 { return false, true; }
    if es.fp >= MAX_JS_FRAMES { return false, true; }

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
    for k in nslots { es.jit_regs[rbase + k] = PV_UNDEF; }
    let this_u = val_pack(thisv);
    if (flags & (JF_FAST_SELF as i64)) == 0 {
        if jf.this_slot >= 0 { es.jit_regs[rbase + (jf.this_slot as i64)] = this_u; }
        let tm = es.tmpls[jf.tmpl];
        if tm.home_slot >= 0 && es.objs[f].c >= 0 { es.jit_regs[rbase + (tm.home_slot as i64)] = pv_tag(VK_OBJ, es.objs[f].c as i32); }
        if tm.func_slot >= 0 { es.jit_regs[rbase + (tm.func_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
    }
    if jf.self_slot >= 0 { es.jit_regs[rbase + (jf.self_slot as i64)] = pv_tag(VK_OBJ, f as i32); }
    if jf.param_start >= 0 {
        let ncopy = min(argc, jf.nparams as i64);
        let ps: i64 = jf.param_start;
        for k in ncopy { es.jit_regs[rbase + ps + k] = val_pack(es.stack[argbase + k]); }
    }
    es.sp = argbase - 2;

    let status, ret_u, _ = jit_exec(
        es, fn_id, jf.code_start as i64, rbase, f, fw, outer_env, this_u, argc, -1, 0, false, 0
    );
    jit_clear_regs(es, rbase, rbase + nregs);
    if status == JIT_DONE_OK {
        push(es, val_unpack(ret_u));
        return true, true;
    }
    return true, false;
}

recursive fn jit_enter_loop(es: Es&, pc: i64, env: i64, can_pause: bool, limit: i64) -> i64 {
    if es.loading_prelude || es.debug_step != 0 || es.debug_bps.count > 0 || es.in_pause_loop { return JIT_DONE_BAIL; }
    let fi = es.fp - 1;
    if fi < 0 { return JIT_DONE_BAIL; }
    let fr = es.frames[fi];
    if fr.construct || fr.gen >= 0 || env != fr.entry_env || es.hp != fr.hbase { return JIT_DONE_BAIL; }
    if es.realms[world_realm(fr.world)].debug_mask != 0 { return JIT_DONE_BAIL; }
    let t = fr.tmpl;
    let tf: i64 = es.tmpls[t].flags;
    if (tf & (TF_GEN | TF_ASYNC | TF_DERIVED | TF_HAS_FIELDS | TF_CLOSED)) != TF_CLOSED { return JIT_DONE_BAIL; }
    let cur_depth = es.sp - fr.base;
    if cur_depth < 0 || cur_depth > 1 { return JIT_DONE_BAIL; }

    jit_sync_state(es);
    if t >= es.jit_tmpl_state.len { es.jit_tmpl_state.resize(es.tmpls.len, 0); }
    var st = es.jit_tmpl_state[t] as i64;
    if st < 0 && st != JIT_LOOPS_ONLY { return JIT_DONE_BAIL; }
    if es.depth > JIT_LOOP_DEPTH { return JIT_DONE_BAIL; }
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
            if es.jit_osr[k].rest > 0 { es.jit_osr[k].rest -= 1; return JIT_DONE_REST; }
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
    let estart: i64 = es.envs[env].start;
    for k in nslots { es.jit_regs[rbase + k] = es.env_vals[estart + k]; }
    if cur_depth == 1 {
        es.jit_regs[rbase + nslots] = val_pack(es.stack[fr.base]);
    }

    let outer_env: i64 = es.envs[env].parent;
    let status, ret_u, deopt_bc = jit_exec(
        es, fn_id, osr_jpc, rbase, fr.fobj, fr.world, outer_env,
        val_pack(fr.thisv), fr.argc, env, fr.base, can_pause, limit
    );
    let cur_env = es.frames[fi].env;
    let new_estart: i64 = es.envs[cur_env].start;
    if status == JIT_DONE_OK {
        jit_clear_regs(es, rbase, rbase + nregs);
        let rok, _ = exec_return_val(es, val_unpack(ret_u), fi, cur_env);
        if !rok { return JIT_DONE_EXC; }
        return JIT_DONE_OK;
    }
    for k in nslots { es.env_vals[new_estart + k] = es.jit_regs[rbase + k]; }
    var out_depth = cur_depth;
    if status == JIT_DONE_MID {
        for k in o0..o0 + on {
            if (es.jit_osr[k].bc_off as i64) == deopt_bc { out_depth = es.jit_osr[k].depth as i64; }
        }
        es.sp = fr.base + out_depth;
    }
    if out_depth == 1 {
        es.stack[fr.base] = val_unpack(es.jit_regs[rbase + nslots]);
    }
    jit_clear_regs(es, rbase, rbase + nregs);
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
