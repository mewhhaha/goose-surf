// ECMAScript lexer and parser producing a flat AST.
import es_core;
import binary;

// Token kinds.
const T_EOF: i64 = 0;
const T_IDENT: i64 = 1;
const T_NUM: i64 = 2;
const T_STR: i64 = 3;
const T_PUNCT: i64 = 4;
const T_TEMPLATE: i64 = 5;   // complete template chunk; flags: tail
const T_REGEX: i64 = 6;
const T_PRIVATE: i64 = 7;

// Keyword codes (1..36 = ECMAScript reserved words; 37..48 = contextual; 49..57 = strict).
const KW_NONE: u8 = 0;
const KW_BREAK: u8 = 1;
const KW_CASE: u8 = 2;
const KW_CATCH: u8 = 3;
const KW_CLASS: u8 = 4;
const KW_CONST: u8 = 5;
const KW_CONTINUE: u8 = 6;
const KW_DEBUGGER: u8 = 7;
const KW_DEFAULT: u8 = 8;
const KW_DELETE: u8 = 9;
const KW_DO: u8 = 10;
const KW_ELSE: u8 = 11;
const KW_ENUM: u8 = 12;
const KW_EXPORT: u8 = 13;
const KW_EXTENDS: u8 = 14;
const KW_FALSE: u8 = 15;
const KW_FINALLY: u8 = 16;
const KW_FOR: u8 = 17;
const KW_FUNCTION: u8 = 18;
const KW_IF: u8 = 19;
const KW_IMPORT: u8 = 20;
const KW_IN: u8 = 21;
const KW_INSTANCEOF: u8 = 22;
const KW_NEW: u8 = 23;
const KW_NULL: u8 = 24;
const KW_RETURN: u8 = 25;
const KW_SUPER: u8 = 26;
const KW_SWITCH: u8 = 27;
const KW_THIS: u8 = 28;
const KW_THROW: u8 = 29;
const KW_TRUE: u8 = 30;
const KW_TRY: u8 = 31;
const KW_TYPEOF: u8 = 32;
const KW_VAR: u8 = 33;
const KW_VOID: u8 = 34;
const KW_WHILE: u8 = 35;
const KW_WITH: u8 = 36;
const KW_RES_MAX: u8 = 36;
const KW_AS: u8 = 37;
const KW_OF: u8 = 38;
const KW_GET: u8 = 39;
const KW_SET: u8 = 40;
const KW_FROM: u8 = 41;
const KW_META: u8 = 42;
const KW_ASYNC: u8 = 43;
const KW_AWAIT: u8 = 44;
const KW_USING: u8 = 45;
const KW_ASSERT: u8 = 46;
const KW_SOURCE: u8 = 47;
const KW_TARGET: u8 = 48;
const KW_STRICT_MIN: u8 = 49;
const KW_LET: u8 = 49;
const KW_YIELD: u8 = 50;
const KW_STATIC: u8 = 51;
const KW_IMPLEMENTS: u8 = 52;
const KW_INTERFACE: u8 = 53;
const KW_PACKAGE: u8 = 54;
const KW_PRIVATE: u8 = 55;
const KW_PROTECTED: u8 = 56;
const KW_PUBLIC: u8 = 57;

struct Tok {
    n: f64 = 0.0,
    start: i32 = 0,
    end: i32 = 0,
    sv: i32 = -1,           // atom (ident name, string cooked value)
    raw: i32 = -1,          // template raw atom
    t: u8 = 0,
    p: u8 = 0,              // punctuator code
    kw: u8 = 0,             // keyword code (0 = not a keyword or escaped)
    nl: bool = false,       // newline before token
    big: bool = false,      // a BigInt literal, its text in sv
    tail: bool = false,     // template chunk ends with backtick
    escaped: bool = false,  // identifier contained escapes
    bad: bool = false,      // template with invalid escape (cooked undefined)
}

// Punctuator codes.
const P_LBRACE: i64 = 1;
const P_RBRACE: i64 = 2;
const P_LPAREN: i64 = 3;
const P_RPAREN: i64 = 4;
const P_LBRACK: i64 = 5;
const P_RBRACK: i64 = 6;
const P_DOT: i64 = 7;
const P_ELLIPSIS: i64 = 8;
const P_SEMI: i64 = 9;
const P_COMMA: i64 = 10;
const P_LT: i64 = 11;
const P_GT: i64 = 12;
const P_LE: i64 = 13;
const P_GE: i64 = 14;
const P_EQ: i64 = 15;
const P_NE: i64 = 16;
const P_SEQ: i64 = 17;
const P_SNE: i64 = 18;
const P_PLUS: i64 = 19;
const P_MINUS: i64 = 20;
const P_STAR: i64 = 21;
const P_SLASH: i64 = 22;
const P_PERCENT: i64 = 23;
const P_STARSTAR: i64 = 24;
const P_INC: i64 = 25;
const P_DEC: i64 = 26;
const P_SHL: i64 = 27;
const P_SAR: i64 = 28;
const P_SHR: i64 = 29;
const P_AMP: i64 = 30;
const P_PIPE: i64 = 31;
const P_CARET: i64 = 32;
const P_BANG: i64 = 33;
const P_TILDE: i64 = 34;
const P_ANDAND: i64 = 35;
const P_OROR: i64 = 36;
const P_QQ: i64 = 37;
const P_QUESTION: i64 = 38;
const P_QDOT: i64 = 39;
const P_COLON: i64 = 40;
const P_ASSIGN: i64 = 41;
const P_PLUS_ASSIGN: i64 = 42;
const P_MINUS_ASSIGN: i64 = 43;
const P_STAR_ASSIGN: i64 = 44;
const P_SLASH_ASSIGN: i64 = 45;
const P_PERCENT_ASSIGN: i64 = 46;
const P_STARSTAR_ASSIGN: i64 = 47;
const P_SHL_ASSIGN: i64 = 48;
const P_SAR_ASSIGN: i64 = 49;
const P_SHR_ASSIGN: i64 = 50;
const P_AMP_ASSIGN: i64 = 51;
const P_PIPE_ASSIGN: i64 = 52;
const P_CARET_ASSIGN: i64 = 53;
const P_AND_ASSIGN: i64 = 54;
const P_OR_ASSIGN: i64 = 55;
const P_QQ_ASSIGN: i64 = 56;
const P_ARROW: i64 = 57;
const P_AT: i64 = 58;
const P_HASH: i64 = 59;

// AST node kinds.
const N_NUM: i64 = 1;
const N_STR: i64 = 2;
const N_TEMPLATE: i64 = 3;
const N_TAGGED: i64 = 4;
const N_REGEX: i64 = 5;
const N_IDENT: i64 = 6;
const IDENT_PRIVATE: i64 = 16;
const N_THIS: i64 = 7;
const N_SUPER: i64 = 8;
const N_NEW_TARGET: i64 = 9;
const N_ARRAY: i64 = 10;
const N_OBJECT: i64 = 11;
const N_PROP: i64 = 12;
const N_FUNC: i64 = 13;
const N_CLASS: i64 = 14;
const N_CMEMBER: i64 = 15;
const N_UNARY: i64 = 16;
const N_UPDATE: i64 = 17;
const N_BINARY: i64 = 18;
const N_LOGICAL: i64 = 19;
const N_ASSIGN: i64 = 20;
const N_COND: i64 = 21;
const N_CALL: i64 = 22;
const N_NEW: i64 = 23;
const N_DOT: i64 = 24;
const N_INDEX: i64 = 25;
const N_CHAIN: i64 = 26;
const N_SEQ: i64 = 27;
const N_SPREAD: i64 = 28;
const N_AWAIT: i64 = 29;
const N_YIELD: i64 = 30;
const N_ARRAY_PAT: i64 = 31;
const N_OBJ_PAT: i64 = 32;
const N_ASSIGN_PAT: i64 = 33;
const N_REST: i64 = 34;
const N_NULL: i64 = 35;
const N_TRUE: i64 = 36;
const N_FALSE: i64 = 37;
const N_UNDEF_LIT: i64 = 38;
const N_IMPORT_META: i64 = 39;
const N_PAREN: i64 = 40;

const N_VAR: i64 = 50;
const N_DECL: i64 = 51;
const N_FUNC_DECL: i64 = 52;
const N_CLASS_DECL: i64 = 53;
const N_RETURN: i64 = 54;
const N_IF: i64 = 55;
const N_FOR: i64 = 56;
const N_FOR_IN: i64 = 57;
const N_FOR_OF: i64 = 58;
const N_WHILE: i64 = 59;
const N_DO: i64 = 60;
const N_BREAK: i64 = 61;
const N_CONTINUE: i64 = 62;
const N_THROW: i64 = 63;
const N_TRY: i64 = 64;
const N_SWITCH: i64 = 65;
const N_CASE: i64 = 66;
const N_BLOCK: i64 = 67;
const N_EXPR: i64 = 68;
const N_EMPTY: i64 = 69;
const N_LABELED: i64 = 70;
const N_DEBUGGER: i64 = 71;
const N_STATIC_BLOCK: i64 = 72;
const N_WITH: i64 = 73;

// Offsets are relative to the script. Identifiers, list entries and
// node references all fit the signed 32-bit indices used by the VM.
// Only N_NUM uses the separate double pool, indexed by b.
struct AN {
    k: i32,
    a: i32 = -1,
    b: i32 = -1,
    c: i32 = -1,
    d: i32 = -1,
    f: i32 = 0,
    pos: i32 = 0,
    end: i32 = 0,
}

// Function record flags.
const FN_ARROW: i64 = 1;
const FN_ASYNC: i64 = 2;
const FN_GEN: i64 = 4;
const FN_METHOD: i64 = 8;
const FN_GETTER: i64 = 16;
const FN_SETTER: i64 = 32;
const FN_CTOR: i64 = 64;
const FN_DERIVED: i64 = 128;
const FN_SCRIPT: i64 = 256;
const FN_EXPR_BODY: i64 = 512;
const FN_DECL: i64 = 1024;
const FN_STRICT: i64 = 2048;
const FN_FIELD_INIT: i64 = 4096; // class initializer, also inherited by arrows for arguments
const FN_EXPR: i64 = 8192;       // named function expression
const FN_MODULE: i64 = 16384;    // in_func_flags: the top level of a module
const FN_PARAMS: i64 = 131072; // parser only, forbids yield expressions in parameters
const FN_STATIC_BLOCK: i64 = 65536; // parser only, reserves await
const FN_MODULE_BODY: i64 = 32768; // runs a module's statements in the scope around it

struct FnRec {
    params: i64 = 0,
    nparams: i64 = 0,
    body: i64 = 0,
    nbody: i64 = 0,
    expr: i64 = -1,
    flags: i64 = 0,
    name: i64 = -1,
    src_start: i64 = 0,
    src_end: i64 = 0,
    fields: i64 = -1,   // class node for constructors needing field init
    length: i64 = 0,
    scan: u8 = 0,       // bit 0: may capture, bit 1: refs arguments, bit 2: var/func decl
}

// Member kinds within classes.
const CM_METHOD: i64 = 0;
const CM_GET: i64 = 1;
const CM_SET: i64 = 2;
const CM_FIELD: i64 = 3;
const CM_STATIC_BLOCK: i64 = 4;

// Property kinds within object literals.
const PK_INIT: i64 = 0;
const PK_GET: i64 = 1;
const PK_SET: i64 = 2;
const PK_SPREAD: i64 = 3;
const PK_SHORTHAND_INIT: i64 = 4; // {a = 1} cover grammar
const PK_METHOD: i64 = 5;
const PF_COMPUTED: i64 = 1;
const PF_SHORTHAND: i64 = 2;

// import {name as local} from request `dep`; name -1 is the namespace.
struct ImportRec { dep: i64, name: i64, local: i64 }
// What a module exports as `name`: a function reading a local binding
// (dep -1), or `imported` of request `dep` (-1: its namespace). name -1 is
// `export *`.
struct ExportRec { name: i64, get: i64 = -1, dep: i64 = -1, imported: i64 = -1 }

// Statement context flags on Ps.stmt_flags.
const SF_USING: u8 = 1;
const SF_TOP: u8 = 2;
const SF_LABEL_FN: u8 = 4;

root struct Ps {
    collect_literals: bool = false,
    module: bool = false,
    tla: bool = false,       // top-level await seen
    reqs: i64[>..] = [],     // requested specifier and type (string ids, type -1)
    imps: ImportRec[>..] = [],
    exps: ExportRec[>..] = [],
    s: u8[>..] = [],
    base: i64 = 0,          // offset of this source within es.src
    src_len: i64 = -1,      // length of source slice in es.src (>=0 avoids p.s copy)
    pos: i64 = 0,
    tok: Tok = Tok {},
    prev_end: i64 = 0,
    nodes: AN[>..] = [],
    numbers: f64[>..] = [],
    lists: i64[>..] = [],
    stk: i64[>..] = [],
    funcs: FnRec[>..] = [],
    err: bool = false,
    err_msg: u8[>..] = [],
    err_pos: i64 = 0,
    in_func_flags: i64 = 0,
    fn_scan: u8 = 0,
    strict: bool = false,   // inherited by nested code, including parameter expressions
    ub: u16[>..] = [],
    raw: u16[>..] = [],
    num_buf: u8[>..] = [],
    tdepths: i64[>..] = [],
    no_in: bool = false,
    stmt_flags: u8 = 0,
    has_using: bool = false,
    bad_lit_pos: i32 = -1,
}

struct PidSlot { w0: u64 = 0, w1: u64 = 0, w2: u64 = 0, atom: i32 = -1, gen: u32 = 0, len: u8 = 0, kw: u8 = 0 }
struct PstrSlot { w0: u64 = 0, w1: u64 = 0, w2: u64 = 0, atom: i32 = -1, gen: u32 = 0, len: u8 = 0 }
var pid_tab: PidSlot[8192] = [PidSlot {}; 8192];
var pstr_tab: PstrSlot[4096] = [PstrSlot {}; 4096];
var pid_gen: u32 = 0;
var last_es_id_gen: u32 = 0;
var p_atom_meta: i64 = -1;
var p_atom_import: i64 = -1;
var p_atom_import_src: i64 = -1;
var p_atom_ctor: i64 = -1;
var p_atom_priv_ctor: i64 = -1;
var p_atom_prototype: i64 = -1;

var shared_ps = Ps {};

fn ps_reset_common(p: Ps&, collect_literals: bool, base: i64, src_len: i64) {
    p.collect_literals = collect_literals;
    p.module = false;
    p.tla = false;
    p.reqs.clear();
    p.imps.clear();
    p.exps.clear();
    if p.s.len > 0 { p.s.clear(); }
    p.base = base;
    p.src_len = src_len;
    p.pos = 0;
    p.tok = Tok {};
    p.prev_end = 0;
    p.nodes.clear();
    p.numbers.clear();
    p.lists.clear();
    p.stk.clear();
    p.funcs.clear();
    p.err = false;
    p.err_msg.clear();
    p.err_pos = 0;
    p.in_func_flags = 0;
    p.fn_scan = 0;
    p.strict = false;
    p.ub.clear();
    p.raw.clear();
    p.num_buf.clear();
    p.tdepths.clear();
    p.no_in = false;
    p.stmt_flags = 0;
    p.has_using = false;
    p.bad_lit_pos = -1;
}
fn ps_reset(p: Ps&, collect_literals: bool, base: i64) {
    ps_reset_common(p, collect_literals, base, -1);
}
fn ps_reset_src(p: Ps&, collect_literals: bool, start: i64, end: i64) {
    ps_reset_common(p, collect_literals, start, end - start);
}

fn ps_release(p: Ps&) {
    if p.s.len > 1048576 || p.nodes.len > 262144 || p.funcs.len > 16384 {
        p.s = [];
        p.nodes = [];
        p.numbers = [];
        p.lists = [];
        p.stk = [];
        p.funcs = [];
        p.reqs = [];
        p.imps = [];
        p.exps = [];
        p.err_msg = [];
        p.ub = [];
        p.raw = [];
        p.num_buf = [];
        p.tdepths = [];
    } else {
        if p.s.len > 0 { p.s.clear(); }
        p.nodes.clear();
        p.lists.clear();
        p.funcs.clear();
    }
}

// Unified single-load lexer dispatch table:
// 0: space/tab, 1: '\n'/'\r', 2: ASCII id_start, 3: digit, 4: quote,
// 5: multi-char punct (never comment), 6: '.', 7: '/', 8: '<'/'-',
// 9: '`', 10: '#', 11: slow/escape/non-ASCII/VT/FF/invalid,
// >=32: single-char punctuator (code = val - 32).
const LEX_DISP: u8[256] = [
    11,11,11,11,11,11,11,11, 11,0,1,11,11,1,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    0,5,4,10,2,5,5,4,        35,36,5,5,42,8,6,7,
    3,3,3,3,3,3,3,3,         3,3,72,41,8,5,5,5,
    90,2,2,2,2,2,2,2,        2,2,2,2,2,2,2,2,
    2,2,2,2,2,2,2,2,         2,2,2,37,11,38,5,2,
    9,2,2,2,2,2,2,2,         2,2,2,2,2,2,2,2,
    2,2,2,2,2,2,2,2,         2,2,2,33,5,34,66,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
    11,11,11,11,11,11,11,11, 11,11,11,11,11,11,11,11,
];

// Binary operator precedence indexed by P_* punctuator code.
const BIN_PREC: u8[64] = [
    0,0,0,0,0,0,0,0, 0,0,0,10,10,10,10,7,
    7,7,7,12,12,13,13,13, 14,0,0,11,11,11,6,4,
    5,0,0,3,2,1,0,0, 0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,
];

// Assignment operator mapping indexed by P_* punctuator code (-1 = not assignment).
const ASSIGN_OP: i8[64] = [
    -1,-1,-1,-1,-1,-1,-1,-1, -1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1, -1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1, -1,0,19,20,21,22,23,24,
    27,28,29,30,31,32,35,36, 37,-1,-1,-1,-1,-1,-1,-1,
];

// Byte classification table for fast lexer dispatch:
// bit 0 (1): ASCII id_part (a-z A-Z 0-9 _ $)
// bit 1 (2): ASCII id_start (a-z A-Z _ $)
// bit 2 (4): escape or non-ASCII ('\\' or >= 0x80)
// bit 3 (8): horizontal whitespace (' ', '\t', 11, 12)
// bit 4 (16): ASCII digit ('0'..'9')
// bit 5 (32): newline ('\n', '\r')
const LEX_CLS: u8[256] = [
    0,0,0,0,0,0,0,0, 0,8,32,8,8,32,0,0,
    0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,
    8,0,0,0,3,0,0,0, 0,0,0,0,0,0,0,0,
    17,17,17,17,17,17,17,17, 17,17,0,0,0,0,0,0,
    0,3,3,3,3,3,3,3, 3,3,3,3,3,3,3,3,
    3,3,3,3,3,3,3,3, 3,3,3,0,4,0,0,3,
    0,3,3,3,3,3,3,3, 3,3,3,3,3,3,3,3,
    3,3,3,3,3,3,3,3, 3,3,3,0,0,0,0,0,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
    4,4,4,4,4,4,4,4, 4,4,4,4,4,4,4,4,
];

fn ps_error(p: Ps&, msg: const u8[:]) {
    if !p.err {
        p.err = true;
        p.err_msg.clear();
        p.err_msg.append(msg);
        p.err_pos = p.tok.start;
    }
    p.tok.t = T_EOF as! u8;
    p.pos = p.src_len;
}

inline fn id_start(c: i64) -> bool {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '$' || c == '_' || c >= 0x80 || c == '\\';
}
inline fn id_part(c: i64) -> bool { return id_start(c) || (c >= '0' && c <= '9'); }

// The length in bytes of the non-ASCII white space or line separator at pos,
// or 0. U+2028 and U+2029 are the ones that end a line.
fn odd_space(src: const u8[:], pos: i64) -> i64 {
    if pos + 1 >= src.len { return 0; }
    let a = src[pos];
    let b = src[pos + 1];
    if a == 0xC2 { return if b == 0xA0 { 2 } else { 0 }; }
    if pos + 2 >= src.len { return 0; }
    let c = src[pos + 2];
    if a == 0xE2 && b == 0x80 { return if c <= 0x8A || c == 0xA8 || c == 0xA9 || c == 0xAF { 3 } else { 0 }; }
    if (a == 0xE2 && b == 0x81 && c == 0x9F) || (a == 0xE1 && b == 0x9A && c == 0x80) ||
        (a == 0xE3 && b == 0x80 && c == 0x80) || (a == 0xEF && b == 0xBB && c == 0xBF) { return 3; }
    return 0;
}

inline fn ends_line(src: const u8[:], pos: i64) -> bool {
    let c = src[pos];
    if c > 13 && c != 0xE2 { return false; }
    return c == 10 || c == 13 || (c == 0xE2 && pos + 2 < src.len && src[pos + 1] == 0x80 && (src[pos + 2] == 0xA8 || src[pos + 2] == 0xA9));
}

// Where the line that holds pos ends, for comments.
fn line_end(src: const u8[:], start: i64) -> i64 {
    var pos = start;
    while pos < src.len && !ends_line(src, pos) { pos += 1; }
    return pos;
}

fn lex_skip_slow(p: Ps&, src: const u8[:], nl_in: bool, first: bool) -> bool {
    var nl = nl_in;
    let slen = src.len;
    var pos = p.pos;
    loop {
        while pos < slen {
            let cl = LEX_CLS[src[pos] as i64];
            if (cl & 8) != 0 { pos += 1; continue; }
            if (cl & 32) != 0 { nl = true; pos += 1; continue; }
            break;
        }
        if pos >= slen { p.pos = pos; return nl; }
        let c = src[pos];
        if c >= 0x80 {
            let n = odd_space(src, pos);
            if n > 0 {
                if ends_line(src, pos) { nl = true; }
                pos += n;
                continue;
            }
            p.pos = pos;
            return nl;
        }
        if c == '/' && pos + 1 < slen {
            let d = src[pos + 1];
            if d == '/' {
                pos += 2;
                pos = line_end(src, pos);
                continue;
            }
            if d == '*' {
                pos += 2;
                while pos + 1 < slen && !(src[pos] == '*' && src[pos + 1] == '/') {
                    if ends_line(src, pos) { nl = true; }
                    pos += 1;
                }
                if pos + 1 >= slen { p.pos = slen; ps_error(p, "Unterminated comment"); return nl; }
                pos += 2;
                continue;
            }
        }
        // HTML-like comments: <!-- anywhere, and --> where a line starts.
        if !p.module && ((c == '<' && pos + 3 < slen && src[pos + 1] == '!' && src[pos + 2] == '-' && src[pos + 3] == '-') ||
            (c == '-' && (nl || first) && pos + 2 < slen && src[pos + 1] == '-' && src[pos + 2] == '>')) {
            pos = line_end(src, pos);
            continue;
        }
        p.pos = pos;
        return nl;
    }
}

fn hexv(c: i64) -> i64 {
    if c >= '0' && c <= '9' { return c - '0'; }
    if c >= 'a' && c <= 'f' { return c - 'a' + 10; }
    if c >= 'A' && c <= 'F' { return c - 'A' + 10; }
    return -1;
}

// Read an escape after backslash at p.pos (pointing at char after '\').
// Appends to out. Returns false for invalid escapes.
fn lex_escape(p: Ps&, src: const u8[:], out: u16[>..]&, template: bool) -> bool {
    let slen = src.len;
    if p.pos >= slen { return false; }
    let c = src[p.pos];
    p.pos += 1;
    if c == 'n' { out.push(10); return true; }
    if c == 't' { out.push(9); return true; }
    if c == 'r' { out.push(13); return true; }
    if c == 'b' { out.push(8); return true; }
    if c == 'f' { out.push(12); return true; }
    if c == 'v' { out.push(11); return true; }
    if c == '0' && !(p.pos < slen && src[p.pos] >= '0' && src[p.pos] <= '9') { out.push(0); return true; }
    if c >= '0' && c <= '7' {
        if template { return false; }
        p.bad_lit_pos = p.tok.start;
        var v: i64 = c - '0';
        var n = 1;
        while n < 3 && p.pos < slen && src[p.pos] >= '0' && src[p.pos] <= '7' && v * 8 + (src[p.pos] - '0') < 256 {
            v = v * 8 + (src[p.pos] - '0'); p.pos += 1; n += 1;
        }
        out.push(v as u16);
        return true;
    }
    if c == '8' || c == '9' { if template { return false; } p.bad_lit_pos = p.tok.start; out.push(c as u16); return true; }
    if c == 'x' {
        if p.pos + 1 < slen {
            let a = hexv(src[p.pos]);
            let b = hexv(src[p.pos + 1]);
            if a >= 0 && b >= 0 { p.pos += 2; out.push((a * 16 + b) as u16); return true; }
        }
        return false;
    }
    if c == 'u' {
        let cp = lex_unicode_escape(p, src);
        if cp < 0 { return false; }
        push_cp(out, cp);
        return true;
    }
    if c == '\r' { if p.pos < slen && src[p.pos] == '\n' { p.pos += 1; } return true; }
    if c == '\n' { return true; }
    if c == 0xE2 && p.pos + 1 < slen && src[p.pos] == 0x80 && (src[p.pos + 1] == 0xA8 || src[p.pos + 1] == 0xA9) { p.pos += 2; return true; }
    // Any other char (possibly multibyte UTF-8).
    p.pos -= 1;
    lex_utf8_char(p, src, out);
    return true;
}
// After '\u': returns code point or -1.
fn lex_unicode_escape(p: Ps&, src: const u8[:]) -> i64 {
    let slen = src.len;
    if p.pos < slen && src[p.pos] == '{' {
        p.pos += 1;
        var v: i64 = 0;
        var n = 0;
        while p.pos < slen && src[p.pos] != '}' {
            let h = hexv(src[p.pos]);
            if h < 0 { return -1; }
            v = v * 16 + h;
            if v > 0x10FFFF { return -1; }
            p.pos += 1; n += 1;
        }
        if p.pos >= slen || n == 0 { return -1; }
        p.pos += 1;
        return v;
    }
    if p.pos + 3 < slen {
        var v: i64 = 0;
        for i in 4 {
            let h = hexv(src[p.pos + i]);
            if h < 0 { return -1; }
            v = v * 16 + h;
        }
        p.pos += 4;
        return v;
    }
    return -1;
}
fn lex_utf8_char(p: Ps&, src: const u8[:], out: u16[>..]&) {
    let c: i64 = src[p.pos];
    var n = 1;
    if c >= 0xF0 { n = 4; } else if c >= 0xE0 { n = 3; } else if c >= 0xC0 { n = 2; }
    if p.pos + n > src.len { n = src.len - p.pos; }
    utf8_to_units(out, src[p.pos..p.pos + n]);
    p.pos += n;
}

// Both names and cooked string literals become bytecode operands.
fn script_atom(es: Es&, text: const u16[:]) -> i64 {
    let id = traced_atom(es, text);
    if es.strs[id].managed { es.script_literals.push(id); }
    return id;
}
fn script_atom_ascii(es: Es&, text: const u8[:]) -> i64 {
    let id = traced_atom_ascii(es, text);
    if es.strs[id].managed { es.script_literals.push(id); }
    return id;
}
fn ident_kw(b: const u8[:]) -> u8 {
    let n = b.len;
    if n < 2 || n > 10 { return 0; }
    let c0 = b[0];
    if c0 < 'a' || c0 > 'y' { return 0; }
    match n {
        2 => {
            if c0 == 'i' {
                if b[1] == 'f' { return KW_IF; }
                if b[1] == 'n' { return KW_IN; }
            } else if c0 == 'd' && b[1] == 'o' { return KW_DO; }
            else if c0 == 'o' && b[1] == 'f' { return KW_OF; }
            else if c0 == 'a' && b[1] == 's' { return KW_AS; }
            return 0;
        },
        3 => {
            match c0 {
                'v' => { if b[1] == 'a' && b[2] == 'r' { return KW_VAR; } },
                'l' => { if b[1] == 'e' && b[2] == 't' { return KW_LET; } },
                'f' => { if b[1] == 'o' && b[2] == 'r' { return KW_FOR; } },
                'n' => { if b[1] == 'e' && b[2] == 'w' { return KW_NEW; } },
                't' => { if b[1] == 'r' && b[2] == 'y' { return KW_TRY; } },
                'g' => { if b[1] == 'e' && b[2] == 't' { return KW_GET; } },
                's' => { if b[1] == 'e' && b[2] == 't' { return KW_SET; } },
                _ => {},
            }
            return 0;
        },
        4 => {
            match c0 {
                't' => {
                    if b[1] == 'h' && b[2] == 'i' && b[3] == 's' { return KW_THIS; }
                    if b[1] == 'r' && b[2] == 'u' && b[3] == 'e' { return KW_TRUE; }
                },
                'n' => { if b[1] == 'u' && b[2] == 'l' && b[3] == 'l' { return KW_NULL; } },
                'e' => {
                    if b[1] == 'l' && b[2] == 's' && b[3] == 'e' { return KW_ELSE; }
                    if b[1] == 'n' && b[2] == 'u' && b[3] == 'm' { return KW_ENUM; }
                },
                'c' => { if b[1] == 'a' && b[2] == 's' && b[3] == 'e' { return KW_CASE; } },
                'v' => { if b[1] == 'o' && b[2] == 'i' && b[3] == 'd' { return KW_VOID; } },
                'w' => { if b[1] == 'i' && b[2] == 't' && b[3] == 'h' { return KW_WITH; } },
                'f' => { if b[1] == 'r' && b[2] == 'o' && b[3] == 'm' { return KW_FROM; } },
                'm' => { if b[1] == 'e' && b[2] == 't' && b[3] == 'a' { return KW_META; } },
                _ => {},
            }
            return 0;
        },
        5 => {
            match c0 {
                'c' => {
                    if b[1] == 'o' && b[2] == 'n' && b[3] == 's' && b[4] == 't' { return KW_CONST; }
                    if b[1] == 'l' && b[2] == 'a' && b[3] == 's' && b[4] == 's' { return KW_CLASS; }
                    if b[1] == 'a' && b[2] == 't' && b[3] == 'c' && b[4] == 'h' { return KW_CATCH; }
                },
                'f' => { if b[1] == 'a' && b[2] == 'l' && b[3] == 's' && b[4] == 'e' { return KW_FALSE; } },
                'a' => {
                    if b[1] == 's' && b[2] == 'y' && b[3] == 'n' && b[4] == 'c' { return KW_ASYNC; }
                    if b[1] == 'w' && b[2] == 'a' && b[3] == 'i' && b[4] == 't' { return KW_AWAIT; }
                },
                'b' => { if b[1] == 'r' && b[2] == 'e' && b[3] == 'a' && b[4] == 'k' { return KW_BREAK; } },
                't' => { if b[1] == 'h' && b[2] == 'r' && b[3] == 'o' && b[4] == 'w' { return KW_THROW; } },
                'w' => { if b[1] == 'h' && b[2] == 'i' && b[3] == 'l' && b[4] == 'e' { return KW_WHILE; } },
                's' => { if b[1] == 'u' && b[2] == 'p' && b[3] == 'e' && b[4] == 'r' { return KW_SUPER; } },
                'y' => { if b[1] == 'i' && b[2] == 'e' && b[3] == 'l' && b[4] == 'd' { return KW_YIELD; } },
                'u' => { if b[1] == 's' && b[2] == 'i' && b[3] == 'n' && b[4] == 'g' { return KW_USING; } },
                _ => {},
            }
            return 0;
        },
        6 => {
            match c0 {
                'r' => { if b[1] == 'e' && b[2] == 't' && b[3] == 'u' && b[4] == 'r' && b[5] == 'n' { return KW_RETURN; } },
                't' => {
                    if b[1] == 'y' && b[2] == 'p' && b[3] == 'e' && b[4] == 'o' && b[5] == 'f' { return KW_TYPEOF; }
                    if b[1] == 'a' && b[2] == 'r' && b[3] == 'g' && b[4] == 'e' && b[5] == 't' { return KW_TARGET; }
                },
                's' => {
                    if b[1] == 'w' && b[2] == 'i' && b[3] == 't' && b[4] == 'c' && b[5] == 'h' { return KW_SWITCH; }
                    if b[1] == 't' && b[2] == 'a' && b[3] == 't' && b[4] == 'i' && b[5] == 'c' { return KW_STATIC; }
                    if b[1] == 'o' && b[2] == 'u' && b[3] == 'r' && b[4] == 'c' && b[5] == 'e' { return KW_SOURCE; }
                },
                'i' => { if b[1] == 'm' && b[2] == 'p' && b[3] == 'o' && b[4] == 'r' && b[5] == 't' { return KW_IMPORT; } },
                'e' => { if b[1] == 'x' && b[2] == 'p' && b[3] == 'o' && b[4] == 'r' && b[5] == 't' { return KW_EXPORT; } },
                'd' => { if b[1] == 'e' && b[2] == 'l' && b[3] == 'e' && b[4] == 't' && b[5] == 'e' { return KW_DELETE; } },
                'a' => { if b[1] == 's' && b[2] == 's' && b[3] == 'e' && b[4] == 'r' && b[5] == 't' { return KW_ASSERT; } },
                'p' => { if b[1] == 'u' && b[2] == 'b' && b[3] == 'l' && b[4] == 'i' && b[5] == 'c' { return KW_PUBLIC; } },
                _ => {},
            }
            return 0;
        },
        7 => {
            if c0 == 'd' && b[1] == 'e' && b[2] == 'f' && b[3] == 'a' && b[4] == 'u' && b[5] == 'l' && b[6] == 't' { return KW_DEFAULT; }
            if c0 == 'e' && b[1] == 'x' && b[2] == 't' && b[3] == 'e' && b[4] == 'n' && b[5] == 'd' && b[6] == 's' { return KW_EXTENDS; }
            if c0 == 'f' && b[1] == 'i' && b[2] == 'n' && b[3] == 'a' && b[4] == 'l' && b[5] == 'l' && b[6] == 'y' { return KW_FINALLY; }
            if c0 == 'p' {
                if b[1] == 'a' && b[2] == 'c' && b[3] == 'k' && b[4] == 'a' && b[5] == 'g' && b[6] == 'e' { return KW_PACKAGE; }
                if b[1] == 'r' && b[2] == 'i' && b[3] == 'v' && b[4] == 'a' && b[5] == 't' && b[6] == 'e' { return KW_PRIVATE; }
            }
            return 0;
        },
        8 => {
            if c0 == 'f' && b[1] == 'u' && b[2] == 'n' && b[3] == 'c' && b[4] == 't' && b[5] == 'i' && b[6] == 'o' && b[7] == 'n' { return KW_FUNCTION; }
            if c0 == 'c' && b[1] == 'o' && b[2] == 'n' && b[3] == 't' && b[4] == 'i' && b[5] == 'n' && b[6] == 'u' && b[7] == 'e' { return KW_CONTINUE; }
            if c0 == 'd' && b[1] == 'e' && b[2] == 'b' && b[3] == 'u' && b[4] == 'g' && b[5] == 'g' && b[6] == 'e' && b[7] == 'r' { return KW_DEBUGGER; }
            return 0;
        },
        9 => {
            if c0 == 'i' && b[1] == 'n' && b[2] == 't' && b[3] == 'e' && b[4] == 'r' && b[5] == 'f' && b[6] == 'a' && b[7] == 'c' && b[8] == 'e' { return KW_INTERFACE; }
            if c0 == 'p' && b[1] == 'r' && b[2] == 'o' && b[3] == 't' && b[4] == 'e' && b[5] == 'c' && b[6] == 't' && b[7] == 'e' && b[8] == 'd' { return KW_PROTECTED; }
            return 0;
        },
        10 => {
            if c0 == 'i' {
                if b[1] == 'n' && b[2] == 's' && b[3] == 't' && b[4] == 'a' && b[5] == 'n' && b[6] == 'c' && b[7] == 'e' && b[8] == 'o' && b[9] == 'f' { return KW_INSTANCEOF; }
                if b[1] == 'm' && b[2] == 'p' && b[3] == 'l' && b[4] == 'e' && b[5] == 'm' && b[6] == 'e' && b[7] == 'n' && b[8] == 't' && b[9] == 's' { return KW_IMPLEMENTS; }
            }
            return 0;
        },
        _ => { return 0; },
    }
}
fn init_lex_atoms(es: Es&) {
    var ch: u8[1] = [0];
    for c in 32..127 { ch[0] = c as! u8; es.ascii1_atom[c] = atom(es, ch[..]) as i32; }
    es.kw_atom[KW_BREAK as i64] = atom(es, "break") as i32;
    es.kw_atom[KW_CASE as i64] = atom(es, "case") as i32;
    es.kw_atom[KW_CATCH as i64] = atom(es, "catch") as i32;
    es.kw_atom[KW_CLASS as i64] = atom(es, "class") as i32;
    es.kw_atom[KW_CONST as i64] = atom(es, "const") as i32;
    es.kw_atom[KW_CONTINUE as i64] = atom(es, "continue") as i32;
    es.kw_atom[KW_DEBUGGER as i64] = atom(es, "debugger") as i32;
    es.kw_atom[KW_DEFAULT as i64] = atom(es, "default") as i32;
    es.kw_atom[KW_DELETE as i64] = atom(es, "delete") as i32;
    es.kw_atom[KW_DO as i64] = atom(es, "do") as i32;
    es.kw_atom[KW_ELSE as i64] = atom(es, "else") as i32;
    es.kw_atom[KW_ENUM as i64] = atom(es, "enum") as i32;
    es.kw_atom[KW_EXPORT as i64] = atom(es, "export") as i32;
    es.kw_atom[KW_EXTENDS as i64] = atom(es, "extends") as i32;
    es.kw_atom[KW_FALSE as i64] = atom(es, "false") as i32;
    es.kw_atom[KW_FINALLY as i64] = atom(es, "finally") as i32;
    es.kw_atom[KW_FOR as i64] = atom(es, "for") as i32;
    es.kw_atom[KW_FUNCTION as i64] = atom(es, "function") as i32;
    es.kw_atom[KW_IF as i64] = atom(es, "if") as i32;
    es.kw_atom[KW_IMPORT as i64] = atom(es, "import") as i32;
    es.kw_atom[KW_IN as i64] = atom(es, "in") as i32;
    es.kw_atom[KW_INSTANCEOF as i64] = atom(es, "instanceof") as i32;
    es.kw_atom[KW_NEW as i64] = atom(es, "new") as i32;
    es.kw_atom[KW_NULL as i64] = atom(es, "null") as i32;
    es.kw_atom[KW_RETURN as i64] = atom(es, "return") as i32;
    es.kw_atom[KW_SUPER as i64] = atom(es, "super") as i32;
    es.kw_atom[KW_SWITCH as i64] = atom(es, "switch") as i32;
    es.kw_atom[KW_THIS as i64] = atom(es, "this") as i32;
    es.kw_atom[KW_THROW as i64] = atom(es, "throw") as i32;
    es.kw_atom[KW_TRUE as i64] = atom(es, "true") as i32;
    es.kw_atom[KW_TRY as i64] = atom(es, "try") as i32;
    es.kw_atom[KW_TYPEOF as i64] = atom(es, "typeof") as i32;
    es.kw_atom[KW_VAR as i64] = atom(es, "var") as i32;
    es.kw_atom[KW_VOID as i64] = atom(es, "void") as i32;
    es.kw_atom[KW_WHILE as i64] = atom(es, "while") as i32;
    es.kw_atom[KW_WITH as i64] = atom(es, "with") as i32;
    es.kw_atom[KW_AS as i64] = atom(es, "as") as i32;
    es.kw_atom[KW_OF as i64] = atom(es, "of") as i32;
    es.kw_atom[KW_GET as i64] = atom(es, "get") as i32;
    es.kw_atom[KW_LET as i64] = atom(es, "let") as i32;
    es.kw_atom[KW_SET as i64] = atom(es, "set") as i32;
    es.kw_atom[KW_FROM as i64] = atom(es, "from") as i32;
    es.kw_atom[KW_META as i64] = atom(es, "meta") as i32;
    es.kw_atom[KW_ASYNC as i64] = atom(es, "async") as i32;
    es.kw_atom[KW_AWAIT as i64] = atom(es, "await") as i32;
    es.kw_atom[KW_USING as i64] = atom(es, "using") as i32;
    es.kw_atom[KW_YIELD as i64] = atom(es, "yield") as i32;
    es.kw_atom[KW_ASSERT as i64] = atom(es, "assert") as i32;
    es.kw_atom[KW_SOURCE as i64] = atom(es, "source") as i32;
    es.kw_atom[KW_STATIC as i64] = atom(es, "static") as i32;
    es.kw_atom[KW_TARGET as i64] = atom(es, "target") as i32;
    es.kw_atom[KW_IMPLEMENTS as i64] = atom(es, "implements") as i32;
    es.kw_atom[KW_INTERFACE as i64] = atom(es, "interface") as i32;
    es.kw_atom[KW_PACKAGE as i64] = atom(es, "package") as i32;
    es.kw_atom[KW_PRIVATE as i64] = atom(es, "private") as i32;
    es.kw_atom[KW_PROTECTED as i64] = atom(es, "protected") as i32;
    es.kw_atom[KW_PUBLIC as i64] = atom(es, "public") as i32;
}
inline fn pack_u64_8(src: const u8[:], start: i64, n: i64) -> u64 {
    if start + 8 <= src.len {
        let mask: u64 = (~(0 as u64)) >> ((8 - n) * 8);
        return binary::u64le(src, start) & mask;
    }
    var w: u64 = 0;
    for k in n { w = w | ((src[start + k] as u64) << (k * 8)); }
    return w;
}
fn decode_utf8_cp(src: const u8[:], pos: i64) -> i64, i64 {
    let c0 = src[pos] as i64;
    if c0 < 0x80 { return c0, 1; }
    if c0 >= 0xC2 && c0 <= 0xDF && pos + 1 < src.len {
        let c1 = src[pos + 1] as i64;
        if (c1 & 0xC0) == 0x80 { return ((c0 & 0x1F) << 6) | (c1 & 0x3F), 2; }
    } else if c0 >= 0xE0 && c0 <= 0xEF && pos + 2 < src.len {
        let c1 = src[pos + 1] as i64;
        let c2 = src[pos + 2] as i64;
        if (c1 & 0xC0) == 0x80 && (c2 & 0xC0) == 0x80 {
            return ((c0 & 0x0F) << 12) | ((c1 & 0x3F) << 6) | (c2 & 0x3F), 3;
        }
    } else if c0 >= 0xF0 && c0 <= 0xF4 && pos + 3 < src.len {
        let c1 = src[pos + 1] as i64;
        let c2 = src[pos + 2] as i64;
        let c3 = src[pos + 3] as i64;
        if (c1 & 0xC0) == 0x80 && (c2 & 0xC0) == 0x80 && (c3 & 0xC0) == 0x80 {
            return ((c0 & 0x07) << 18) | ((c1 & 0x3F) << 12) | ((c2 & 0x3F) << 6) | (c3 & 0x3F), 4;
        }
    }
    return -1, 1;
}
// Use the same Unicode tables as regular expression group names.
var identifier_starts: i64[>..] = [];
var identifier_parts: i64[>..] = [];
fn escaped_identifier_char(cp: i64, first: bool) -> bool {
    if cp < 128 { return cp != 92 && (id_start(cp) || (!first && id_part(cp))); }
    if first { return unicode_member(identifier_starts, "ID_Start", cp); }
    return cp == 0x200C || cp == 0x200D || unicode_member(identifier_parts, "ID_Continue", cp);
}
fn lex_ident_at(p: Ps&, es: Es&, start: i64, q_in: i64) {
    let base = p.base;
    let slen = p.src_len;
    var q = q_in;
    var simple = true;
    {
        let src = es.src[base..base + slen];
        while q < slen {
            let cl = LEX_CLS[src[q] as i64];
            if (cl & 1) != 0 {
                q += 1;
                continue;
            }
            // An unusual space ends the name as any other one does.
            if cl == 4 && odd_space(src, q) == 0 { simple = false; }
            break;
        }
        if simple {
            if q == start { ps_error(p, "Invalid identifier"); return; }
            p.pos = q;
            let n = q - start;
            p.tok.t = T_IDENT as! u8;
            p.tok.escaped = false;
            if n == 1 {
                p.tok.kw = 0;
                let a = es.ascii1_atom[src[start] as i64];
                if a >= 0 { p.tok.sv = a; return; }
            }
            if n <= 24 {
                var w0: u64 = 0;
                var w1: u64 = 0;
                var w2: u64 = 0;
                var bkt: i64 = 0;
                if n <= 8 {
                    w0 = pack_u64_8(src, start, n);
                    let h = (w0 ^ ((n as u64) << 56)) * 0x9E3779B185EBCA87;
                    bkt = (((h >> 52) & 4095) as i64) << 1;
                } else if n <= 16 {
                    w0 = binary::u64le(src, start);
                    w1 = pack_u64_8(src, start + 8, n - 8);
                    let h = (w0 * 0x9E3779B185EBCA87) ^ (w1 * 0xBF58476D1CE4E5B9);
                    bkt = ((((h ^ (h >> 28)) >> 20) & 4095) as i64) << 1;
                } else {
                    w0 = binary::u64le(src, start);
                    w1 = binary::u64le(src, start + 8);
                    w2 = pack_u64_8(src, start + 16, n - 16);
                    let h = (w0 * 0x9E3779B185EBCA87) ^ (w1 * 0xBF58476D1CE4E5B9) ^ (w2 * 0x94D049BB133111EB);
                    bkt = ((((h ^ (h >> 28)) >> 20) & 4095) as i64) << 1;
                }
                let g = pid_gen;
                if pid_tab[bkt].gen == g && pid_tab[bkt].w0 == w0 && pid_tab[bkt].w1 == w1 && pid_tab[bkt].w2 == w2 && (pid_tab[bkt].len as i64) == n {
                    p.tok.kw = pid_tab[bkt].kw;
                    p.tok.sv = pid_tab[bkt].atom;
                    return;
                }
                if pid_tab[bkt + 1].gen == g && pid_tab[bkt + 1].w0 == w0 && pid_tab[bkt + 1].w1 == w1 && pid_tab[bkt + 1].w2 == w2 && (pid_tab[bkt + 1].len as i64) == n {
                    p.tok.kw = pid_tab[bkt + 1].kw;
                    p.tok.sv = pid_tab[bkt + 1].atom;
                    return;
                }
                let kw = if n <= 10 { ident_kw(src[start..q]) } else { 0 };
                p.tok.kw = kw;
                var sv: i64 = -1;
                if kw > 0 { sv = es.kw_atom[kw as i64]; }
                if sv < 0 {
                    if p.collect_literals { sv = script_atom_ascii(es, es.src[base + start..base + q]); }
                    else { sv = atom(es, es.src[base + start..base + q]); }
                }
                p.tok.sv = sv as! i32;
                if !p.collect_literals || kw > 0 {
                    let dst_slot = if pid_tab[bkt].gen != g { bkt } else if pid_tab[bkt + 1].gen != g { bkt + 1 } else {
                        pid_tab[bkt + 1] = pid_tab[bkt];
                        bkt
                    };
                    pid_tab[dst_slot] = PidSlot { w0: w0, w1: w1, w2: w2, atom: sv as! i32, gen: g, len: n as! u8, kw: kw };
                }
                return;
            }
            // Longer ASCII identifier (> 24 bytes): per-script es.parse_id_* cache.
            var h: u64 = 2166136261;
            for k in start..q { h = (h ^ (src[k] as u64)) * 16777619; }
            let slot = ((h ^ (h >> 11)) & 1023) as i64;
            let gen = es.parse_id_gen;
            let sl = src[start..q];
            if es.parse_id_g[slot] == gen && (es.parse_id_len[slot] as i64) == n && es.parse_id_hash[slot] == h {
                let cs = es.parse_id_start[slot] as i64;
                if src[cs..cs + n] == sl {
                    p.tok.kw = 0;
                    p.tok.sv = es.parse_id_atom[slot];
                    return;
                }
            }
            p.tok.kw = 0;
            let sv = if p.collect_literals { script_atom_ascii(es, es.src[base + start..base + q]) } else { atom(es, es.src[base + start..base + q]) };
            p.tok.sv = sv as! i32;
            es.parse_id_g[slot] = gen;
            es.parse_id_hash[slot] = h;
            es.parse_id_start[slot] = start as! i32;
            es.parse_id_len[slot] = n as! i32;
            es.parse_id_atom[slot] = sv as! i32;
            es.parse_id_kw[slot] = 0;
            return;
        }
    }
    var escaped = false;
    p.ub.clear();
    for k in start..q { p.ub.push(es.src[base + k] as u16); }
    p.pos = q;
    {
        let src = es.src[base..base + slen];
        while p.pos < slen {
            let c = src[p.pos];
            if c == '\\' {
                if p.pos + 1 < slen && src[p.pos + 1] == 'u' {
                    p.pos += 2;
                    let cp = lex_unicode_escape(p, src);
                    if cp < 0 { ps_error(p, "Invalid Unicode escape sequence"); return; }
                    if !escaped_identifier_char(cp, p.ub.len == 0) {
                        ps_error(p, "Invalid Unicode escape sequence");
                        return;
                    }
                    push_cp(p.ub, cp);
                    escaped = true;
                    continue;
                }
                break;
            }
            if c >= 0x80 {
                let cp, n = decode_utf8_cp(src, p.pos);
                if cp < 0 || !escaped_identifier_char(cp, p.ub.len == 0) {
                    if p.ub.len == 0 { ps_error(p, "Invalid or unexpected token"); return; }
                    break;
                }
                push_cp(p.ub, cp);
                p.pos += n;
                continue;
            }
            if !id_part(c) { break; }
            p.ub.push(c as u16);
            p.pos += 1;
        }
    }
    if p.pos == start { ps_error(p, "Invalid identifier"); return; }
    p.tok.t = T_IDENT as! u8;
    p.tok.escaped = escaped;
    p.tok.kw = 0;
    if p.collect_literals { p.tok.sv = script_atom(es, p.ub[..]) as! i32; }
    else if escaped || p.ub.len != p.pos - start { p.tok.sv = atom_units(es, p.ub[..]) as! i32; }
    else { p.tok.sv = atom(es, es.src[base + start..base + p.pos]) as! i32; }
}
fn lex_ident(p: Ps&, es: Es&) { lex_ident_at(p, es, p.pos, p.pos); }

fn lex_big(p: Ps&, es: Es&, start: i64) {
    let base = p.base;
    p.num_buf.clear();
    for k in start..p.pos { let ch = es.src[base + k]; if ch != '_' { p.num_buf.push(ch); } }
    p.tok.big = true;
    p.tok.sv = atom(es, p.num_buf[..]) as! i32;
}
fn lex_number(p: Ps&, es: Es&) {
    let base = p.base;
    let start = p.pos;
    let slen = p.src_len;
    p.tok.big = false;
    {
        let src = es.src[base..base + slen];
        let c = src[p.pos];
        // Fast inline path for common plain decimal integers (0 and 1..15 digits).
        if c >= '1' && c <= '9' {
            var q = start;
            var iv: i64 = 0;
            let lim = min(slen, start + 15);
            while q < lim {
                let ch = src[q];
                if ch < '0' || ch > '9' { break; }
                iv = iv * 10 + ((ch - '0') as i64);
                q += 1;
            }
            if q == slen || (src[q] != '.' && src[q] != 'e' && src[q] != 'E' && src[q] != '_' && src[q] != 'n' && !id_part(src[q])) {
                p.pos = q;
                p.tok.t = T_NUM as! u8;
                p.tok.n = iv as f64;
                return;
            }
        } else if c == '0' {
            let q = start + 1;
            if q == slen || (src[q] != '.' && src[q] != 'e' && src[q] != 'E' && src[q] != '_' && src[q] != 'n' && !id_part(src[q])) {
                p.pos = q;
                p.tok.t = T_NUM as! u8;
                p.tok.n = 0.0;
                return;
            }
        }
        if c == '0' && p.pos + 1 < slen {
            let d = src[p.pos + 1] | 32;
            var radix: i64 = 0;
            if d == 'x' { radix = 16; } else if d == 'o' { radix = 8; } else if d == 'b' { radix = 2; }
            if radix > 0 {
                var sum = DigitSum {};
                p.pos += 2;
                if p.pos < slen && src[p.pos] == '_' { ps_error(p, "Numeric separator cannot appear after prefix"); return; }
                var digits = 0;
                var prev_sep = false;
                while p.pos < slen {
                    let ch = src[p.pos];
                    if ch == '_' {
                        if prev_sep { ps_error(p, "Only one underscore is allowed as numeric separator"); return; }
                        prev_sep = true;
                        p.pos += 1;
                        continue;
                    }
                    let h = digit_val(ch);
                    if h < 0 || h >= radix { break; }
                    prev_sep = false;
                    digits += 1;
                    sum_digit(sum, radix, h);
                    p.pos += 1;
                }
                if digits == 0 || prev_sep { ps_error(p, "Invalid or unexpected token"); return; }
                if p.pos < slen && src[p.pos] == 'n' { lex_big(p, es, start); p.pos += 1; }
                if p.pos < slen && id_part(src[p.pos]) && odd_space(src, p.pos) == 0 { ps_error(p, "Invalid or unexpected token"); return; }
                p.tok.t = T_NUM as! u8;
                p.tok.n = sum_value(sum);
                return;
            }
            if src[p.pos + 1] == '_' {
                ps_error(p, "Numeric separator cannot follow leading zero");
                return;
            }
            // legacy octal (0777) or non-octal decimal (08, 09)
            if src[p.pos + 1] >= '0' && src[p.pos + 1] <= '9' {
                var octal = true;
                var q = p.pos + 1;
                while q < slen && src[q] >= '0' && src[q] <= '9' { if src[q] >= '8' { octal = false; } q += 1; }
                if q < slen && (src[q] == '_' || src[q] == 'n') {
                    ps_error(p, "Invalid or unexpected token");
                    return;
                }
                p.bad_lit_pos = p.tok.start;
                if p.strict { ps_error(p, "Octal literals are not allowed in strict mode"); return; }
                if octal {
                    if q < slen && id_start(src[q]) && odd_space(src, q) == 0 { ps_error(p, "Invalid or unexpected token"); return; }
                    var sum = DigitSum {};
                    q = p.pos + 1;
                    while q < slen && src[q] >= '0' && src[q] <= '7' { sum_digit(sum, 8, (src[q] - '0') as i64); q += 1; }
                    p.pos = q;
                    p.tok.t = T_NUM as! u8;
                    p.tok.n = sum_value(sum);
                    return;
                }
                // NonOctalDecimalIntegerLiteral (sloppy mode only): copy digits, then allow . or e.
                p.num_buf.clear();
                for k in start..q { p.num_buf.push(src[k]); }
                p.pos = q;
            } else {
                p.num_buf.clear();
                p.num_buf.push('0');
                p.pos += 1;
            }
        } else {
            p.num_buf.clear();
            var prev_sep = false;
            while p.pos < slen && ((src[p.pos] >= '0' && src[p.pos] <= '9') || src[p.pos] == '_') {
                if src[p.pos] == '_' {
                    if prev_sep { ps_error(p, "Only one underscore is allowed as numeric separator"); return; }
                    prev_sep = true;
                } else {
                    prev_sep = false;
                    p.num_buf.push(src[p.pos]);
                }
                p.pos += 1;
            }
            if prev_sep { ps_error(p, "Numeric separators are not allowed at the end of numeric literals"); return; }
        }
        if p.bad_lit_pos != p.tok.start && p.pos < slen && src[p.pos] == 'n' && p.pos > start {
            lex_big(p, es, start);
            p.pos += 1;
            if p.pos < slen && id_part(src[p.pos]) && odd_space(src, p.pos) == 0 { ps_error(p, "Invalid or unexpected token"); return; }
            p.tok.t = T_NUM as! u8;
            p.tok.n = parse_decimal(p.num_buf[..], false);
            return;
        }
        if p.pos < slen && src[p.pos] == '.' {
            p.num_buf.push('.');
            p.pos += 1;
            if p.pos < slen && src[p.pos] == '_' { ps_error(p, "Numeric separator cannot follow decimal point"); return; }
            var prev_sep = false;
            while p.pos < slen && ((src[p.pos] >= '0' && src[p.pos] <= '9') || src[p.pos] == '_') {
                if src[p.pos] == '_' {
                    if prev_sep { ps_error(p, "Only one underscore is allowed as numeric separator"); return; }
                    prev_sep = true;
                } else {
                    prev_sep = false;
                    p.num_buf.push(src[p.pos]);
                }
                p.pos += 1;
            }
            if prev_sep { ps_error(p, "Numeric separators are not allowed at the end of numeric literals"); return; }
        }
        if p.pos < slen && (src[p.pos] == 'e' || src[p.pos] == 'E') {
            var q = p.pos + 1;
            if q < slen && (src[q] == '+' || src[q] == '-') { q += 1; }
            if q < slen && src[q] >= '0' && src[q] <= '9' {
                p.num_buf.push('e');
                if src[p.pos + 1] == '-' { p.num_buf.push('-'); }
                p.pos = q;
                var prev_sep = false;
                while p.pos < slen && ((src[p.pos] >= '0' && src[p.pos] <= '9') || src[p.pos] == '_') {
                    if src[p.pos] == '_' {
                        if prev_sep { ps_error(p, "Only one underscore is allowed as numeric separator"); return; }
                        prev_sep = true;
                    } else {
                        prev_sep = false;
                        p.num_buf.push(src[p.pos]);
                    }
                    p.pos += 1;
                }
                if prev_sep { ps_error(p, "Numeric separators are not allowed at the end of numeric literals"); return; }
            } else {
                ps_error(p, "Invalid or unexpected token");
                return;
            }
        }
        if p.pos < slen && id_start(src[p.pos]) && odd_space(src, p.pos) == 0 { ps_error(p, "Invalid or unexpected token"); return; }
    }
    p.tok.t = T_NUM as! u8;
    p.tok.n = parse_decimal(p.num_buf[..], false);
    if start == p.pos { ps_error(p, "Invalid number"); }
}

fn lex_string(p: Ps&, es: Es&, q: u8) {
    let base = p.base;
    let slen = p.src_len;
    p.pos += 1;
    let start = p.pos;
    var i = start;
    var simple = true;
    {
        let src = es.src[base..base + slen];
        while i < slen {
            let c = src[i];
            if c == q { break; }
            if c == '\n' || c == '\r' { ps_error(p, "Invalid or unexpected token"); return; }
            if c == '\\' || c >= 0x80 { simple = false; break; }
            i += 1;
        }
        if simple {
            if i >= slen { ps_error(p, "Invalid or unexpected token"); return; }
            p.tok.t = T_STR as! u8;
            p.pos = i + 1;
            let n = i - start;
            if n == 0 {
                p.tok.sv = A_EMPTY as! i32;
                return;
            }
            if n == 1 {
                let a = es.ascii1_atom[src[start] as i64];
                if a >= 0 { p.tok.sv = a; return; }
            }
            if n <= 24 {
                var w0: u64 = 0;
                var w1: u64 = 0;
                var w2: u64 = 0;
                var bkt: i64 = 0;
                if n <= 8 {
                    w0 = pack_u64_8(src, start, n);
                    let h = (w0 ^ ((n as u64) << 56)) * 0x9E3779B185EBCA87;
                    bkt = (((h >> 53) & 2047) as i64) << 1;
                } else if n <= 16 {
                    w0 = binary::u64le(src, start);
                    w1 = pack_u64_8(src, start + 8, n - 8);
                    let h = (w0 * 0x9E3779B185EBCA87) ^ (w1 * 0xBF58476D1CE4E5B9);
                    bkt = ((((h ^ (h >> 28)) >> 21) & 2047) as i64) << 1;
                } else {
                    w0 = binary::u64le(src, start);
                    w1 = binary::u64le(src, start + 8);
                    w2 = pack_u64_8(src, start + 16, n - 16);
                    let h = (w0 * 0x9E3779B185EBCA87) ^ (w1 * 0xBF58476D1CE4E5B9) ^ (w2 * 0x94D049BB133111EB);
                    bkt = ((((h ^ (h >> 28)) >> 21) & 2047) as i64) << 1;
                }
                let g = pid_gen;
                if pstr_tab[bkt].gen == g && pstr_tab[bkt].w0 == w0 && pstr_tab[bkt].w1 == w1 && pstr_tab[bkt].w2 == w2 && (pstr_tab[bkt].len as i64) == n {
                    p.tok.sv = pstr_tab[bkt].atom;
                    return;
                }
                if pstr_tab[bkt + 1].gen == g && pstr_tab[bkt + 1].w0 == w0 && pstr_tab[bkt + 1].w1 == w1 && pstr_tab[bkt + 1].w2 == w2 && (pstr_tab[bkt + 1].len as i64) == n {
                    p.tok.sv = pstr_tab[bkt + 1].atom;
                    return;
                }
                let sv = if p.collect_literals { script_atom_ascii(es, es.src[base + start..base + i]) } else { atom(es, es.src[base + start..base + i]) };
                p.tok.sv = sv as! i32;
                if !p.collect_literals {
                    let dst_slot = if pstr_tab[bkt].gen != g { bkt } else if pstr_tab[bkt + 1].gen != g { bkt + 1 } else {
                        pstr_tab[bkt + 1] = pstr_tab[bkt];
                        bkt
                    };
                    pstr_tab[dst_slot] = PstrSlot { w0: w0, w1: w1, w2: w2, atom: sv as! i32, gen: g, len: n as! u8 };
                }
                return;
            }
            let sv = if p.collect_literals { script_atom_ascii(es, es.src[base + start..base + i]) } else { atom(es, es.src[base + start..base + i]) };
            p.tok.sv = sv as! i32;
            return;
        }
    }
    p.ub.clear();
    for k in start..i { p.ub.push(es.src[base + k] as u16); }
    p.pos = i;
    {
        let src = es.src[base..base + slen];
        while true {
            if p.pos >= slen { ps_error(p, "Invalid or unexpected token"); return; }
            let c = src[p.pos];
            if c == q { break; }
            if c == '\n' || c == '\r' { ps_error(p, "Invalid or unexpected token"); return; }
            if c == '\\' {
                p.pos += 1;
                if !lex_escape(p, src, p.ub, false) { ps_error(p, "Invalid escape sequence"); return; }
                continue;
            }
            if c >= 0x80 { lex_utf8_char(p, src, p.ub); continue; }
            p.ub.push(c as u16);
            p.pos += 1;
        }
    }
    if p.bad_lit_pos == p.tok.start && p.strict { ps_error(p, "Octal escape sequences are not allowed in strict mode"); return; }
    p.tok.t = T_STR as! u8;
    if p.collect_literals { p.tok.sv = script_atom(es, p.ub[..]) as! i32; }
    else { p.tok.sv = atom_units(es, p.ub[..]) as! i32; }
    p.pos += 1;
}

// Lex template characters starting at p.pos (after ` or }).
fn lex_template(p: Ps&, es: Es&) {
    let base = p.base;
    let slen = p.src_len;
    let start = p.pos;
    // Fast ASCII path without escapes or CR (cooked == raw).
    var i = start;
    var simple = true;
    var is_tail = false;
    {
        let src = es.src[base..base + slen];
        while i < slen {
            let c = src[i];
            if c == '`' { is_tail = true; break; }
            if c == '$' && i + 1 < slen && src[i + 1] == '{' { break; }
            if c == '\\' || c == '\r' || c >= 0x80 { simple = false; break; }
            i += 1;
        }
    }
    if simple {
        if i >= slen { ps_error(p, "Unterminated template literal"); return; }
        p.pos = if is_tail { i + 1 } else { i + 2 };
        p.tok.tail = is_tail;
        p.tok.t = T_TEMPLATE as! u8;
        p.tok.bad = false;
        let a = if i == start { A_EMPTY } else { atom(es, es.src[base + start..base + i]) };
        p.tok.sv = a as! i32;
        p.tok.raw = a as! i32;
        return;
    }
    p.ub.clear();
    p.raw.clear();
    for k in start..i { let u = es.src[base + k] as u16; p.ub.push(u); p.raw.push(u); }
    p.pos = i;
    var bad = false;
    {
        let src = es.src[base..base + slen];
        loop {
            if p.pos >= slen { ps_error(p, "Unterminated template literal"); return; }
            let c = src[p.pos];
            if c == '`' { p.pos += 1; p.tok.tail = true; break; }
            if c == '$' && p.pos + 1 < slen && src[p.pos + 1] == '{' { p.pos += 2; p.tok.tail = false; break; }
            if c == '\\' {
                let esc_start = p.pos;
                p.pos += 1;
                if !lex_escape(p, src, p.ub, true) {
                    bad = true;
                    // skip one char
                    if p.pos < slen && p.pos == esc_start + 1 { p.pos += 1; }
                }
                // raw: copy source chars, normalizing CRLF
                var j = esc_start;
                while j < p.pos {
                    if src[j] == '\r' { p.raw.push(10); if j + 1 < p.pos && src[j + 1] == '\n' { j += 1; } j += 1; continue; }
                    if src[j] >= 0x80 {
                        var n = 1;
                        let b = src[j];
                        if b >= 0xF0 { n = 4; } else if b >= 0xE0 { n = 3; } else if b >= 0xC0 { n = 2; }
                        utf8_to_units(p.raw, src[j..min(j + n, p.pos)]);
                        j += n;
                        continue;
                    }
                    p.raw.push(src[j] as u16);
                    j += 1;
                }
                continue;
            }
            if c == '\r' {
                p.pos += 1;
                if p.pos < slen && src[p.pos] == '\n' { p.pos += 1; }
                p.ub.push(10); p.raw.push(10);
                continue;
            }
            if c >= 0x80 {
                let m = p.ub.len;
                lex_utf8_char(p, src, p.ub);
                for j in m..p.ub.len { p.raw.push(p.ub[j]); }
                continue;
            }
            p.ub.push(c as u16);
            p.raw.push(c as u16);
            p.pos += 1;
        }
    }
    p.tok.t = T_TEMPLATE as! u8;
    p.tok.bad = bad;
    p.tok.sv = atom_units(es, p.ub[..]) as! i32;
    p.tok.raw = atom_units(es, p.raw[..]) as! i32;
}

inline fn punct(p: Ps&, code: i64, n: i64) { p.tok.t = T_PUNCT as! u8; p.tok.p = code as! u8; p.pos += n; }

fn lex_punct(p: Ps&, src: const u8[:]) {
    let pos = p.pos;
    let slen = src.len;
    let c = src[pos];
    let c1: u8 = if pos + 1 < slen { src[pos + 1] } else { 0 };
    match c {
        '.' => {
            if c1 == '.' && pos + 2 < slen && src[pos + 2] == '.' { punct(p, P_ELLIPSIS, 3); } else { punct(p, P_DOT, 1); }
        },
        '=' => {
            if c1 == '=' { if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_SEQ, 3); } else { punct(p, P_EQ, 2); } }
            else if c1 == '>' { punct(p, P_ARROW, 2); }
            else { punct(p, P_ASSIGN, 1); }
        },
        '!' => {
            if c1 == '=' { if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_SNE, 3); } else { punct(p, P_NE, 2); } }
            else { punct(p, P_BANG, 1); }
        },
        '+' => {
            if c1 == '+' { punct(p, P_INC, 2); } else if c1 == '=' { punct(p, P_PLUS_ASSIGN, 2); } else { punct(p, P_PLUS, 1); }
        },
        '-' => {
            if c1 == '-' { punct(p, P_DEC, 2); } else if c1 == '=' { punct(p, P_MINUS_ASSIGN, 2); } else { punct(p, P_MINUS, 1); }
        },
        '&' => {
            if c1 == '&' { if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_AND_ASSIGN, 3); } else { punct(p, P_ANDAND, 2); } }
            else if c1 == '=' { punct(p, P_AMP_ASSIGN, 2); }
            else { punct(p, P_AMP, 1); }
        },
        '|' => {
            if c1 == '|' { if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_OR_ASSIGN, 3); } else { punct(p, P_OROR, 2); } }
            else if c1 == '=' { punct(p, P_PIPE_ASSIGN, 2); }
            else { punct(p, P_PIPE, 1); }
        },
        '?' => {
            if c1 == '?' { if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_QQ_ASSIGN, 3); } else { punct(p, P_QQ, 2); } }
            else if c1 == '.' && !(pos + 2 < slen && src[pos + 2] >= '0' && src[pos + 2] <= '9') { punct(p, P_QDOT, 2); }
            else { punct(p, P_QUESTION, 1); }
        },
        '<' => {
            if c1 == '<' { if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_SHL_ASSIGN, 3); } else { punct(p, P_SHL, 2); } }
            else if c1 == '=' { punct(p, P_LE, 2); }
            else { punct(p, P_LT, 1); }
        },
        '>' => {
            if c1 == '>' {
                if pos + 2 < slen && src[pos + 2] == '>' { if pos + 3 < slen && src[pos + 3] == '=' { punct(p, P_SHR_ASSIGN, 4); } else { punct(p, P_SHR, 3); } }
                else if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_SAR_ASSIGN, 3); }
                else { punct(p, P_SAR, 2); }
            } else if c1 == '=' { punct(p, P_GE, 2); }
            else { punct(p, P_GT, 1); }
        },
        '*' => {
            if c1 == '*' { if pos + 2 < slen && src[pos + 2] == '=' { punct(p, P_STARSTAR_ASSIGN, 3); } else { punct(p, P_STARSTAR, 2); } }
            else if c1 == '=' { punct(p, P_STAR_ASSIGN, 2); }
            else { punct(p, P_STAR, 1); }
        },
        '/' => {
            if c1 == '=' { punct(p, P_SLASH_ASSIGN, 2); } else { punct(p, P_SLASH, 1); }
        },
        '%' => {
            if c1 == '=' { punct(p, P_PERCENT_ASSIGN, 2); } else { punct(p, P_PERCENT, 1); }
        },
        '^' => {
            if c1 == '=' { punct(p, P_CARET_ASSIGN, 2); } else { punct(p, P_CARET, 1); }
        },
        _ => { ps_error(p, "Invalid or unexpected token"); },
    }
}

recursive fn next(p: Ps&, es: Es&) {
    p.prev_end = p.tok.end;
    let base = p.base;
    let slen = p.src_len;
    let start_pos = p.pos;
    var pos = start_pos;
    var nl = false;
    var c: u8 = 0;
    var k: u8 = 0;
    var id_q: i64 = 0;
    {
        let src = es.src[base..base + slen];
        loop {
            if pos >= slen {
                p.pos = pos;
                p.tok.start = pos as! i32;
                p.tok.end = pos as! i32;
                p.tok.nl = nl;
                p.tok.t = T_EOF as! u8;
                p.tok.p = 0;
                p.tok.kw = 0;
                return;
            }
            c = src[pos];
            k = LEX_DISP[c as i64];
            if k == 0 {
                pos += 1;
                while pos < slen && src[pos] == ' ' { pos += 1; }
                continue;
            }
            if k == 1 { nl = true; pos += 1; continue; }
            if k >= 32 {
                p.tok.t = T_PUNCT as! u8;
                p.tok.p = (k - 32) as! u8;
                p.tok.start = pos as! i32;
                p.tok.nl = nl;
                p.pos = pos + 1;
                p.tok.end = (pos + 1) as! i32;
                return;
            }
            if k == 2 {
                p.tok.start = pos as! i32;
                p.tok.nl = nl;
                var q = pos + 1;
                while q < slen && (LEX_CLS[src[q] as i64] & 1) != 0 { q += 1; }
                if q == slen || LEX_CLS[src[q] as i64] != 4 {
                    let n = q - pos;
                    if n == 1 {
                        let a = es.ascii1_atom[c as i64];
                        if a >= 0 {
                            p.tok.t = T_IDENT as! u8;
                            p.tok.escaped = false;
                            p.tok.kw = 0;
                            p.tok.sv = a;
                            p.pos = q;
                            p.tok.end = q as! i32;
                            return;
                        }
                    } else if n <= 24 {
                        var w0: u64 = 0;
                        var w1: u64 = 0;
                        var w2: u64 = 0;
                        var bkt: i64 = 0;
                        if n <= 8 {
                            w0 = pack_u64_8(src, pos, n);
                            let h = (w0 ^ ((n as u64) << 56)) * 0x9E3779B185EBCA87;
                            bkt = (((h >> 52) & 4095) as i64) << 1;
                        } else if n <= 16 {
                            w0 = binary::u64le(src, pos);
                            w1 = pack_u64_8(src, pos + 8, n - 8);
                            let h = (w0 * 0x9E3779B185EBCA87) ^ (w1 * 0xBF58476D1CE4E5B9);
                            bkt = ((((h ^ (h >> 28)) >> 20) & 4095) as i64) << 1;
                        } else {
                            w0 = binary::u64le(src, pos);
                            w1 = binary::u64le(src, pos + 8);
                            w2 = pack_u64_8(src, pos + 16, n - 16);
                            let h = (w0 * 0x9E3779B185EBCA87) ^ (w1 * 0xBF58476D1CE4E5B9) ^ (w2 * 0x94D049BB133111EB);
                            bkt = ((((h ^ (h >> 28)) >> 20) & 4095) as i64) << 1;
                        }
                        let g = pid_gen;
                        if pid_tab[bkt].gen == g && pid_tab[bkt].w0 == w0 && pid_tab[bkt].w1 == w1 && pid_tab[bkt].w2 == w2 && (pid_tab[bkt].len as i64) == n {
                            p.tok.t = T_IDENT as! u8;
                            p.tok.escaped = false;
                            p.tok.kw = pid_tab[bkt].kw;
                            p.tok.sv = pid_tab[bkt].atom;
                            p.pos = q;
                            p.tok.end = q as! i32;
                            return;
                        }
                        if pid_tab[bkt + 1].gen == g && pid_tab[bkt + 1].w0 == w0 && pid_tab[bkt + 1].w1 == w1 && pid_tab[bkt + 1].w2 == w2 && (pid_tab[bkt + 1].len as i64) == n {
                            p.tok.t = T_IDENT as! u8;
                            p.tok.escaped = false;
                            p.tok.kw = pid_tab[bkt + 1].kw;
                            p.tok.sv = pid_tab[bkt + 1].atom;
                            p.pos = q;
                            p.tok.end = q as! i32;
                            return;
                        }
                    }
                }
                id_q = q;
                p.pos = pos;
                break;
            }
            if k == 5 {
                p.pos = pos;
                p.tok.start = pos as! i32;
                p.tok.nl = nl;
                lex_punct(p, src);
                p.tok.end = p.pos as! i32;
                return;
            }
            if k == 6 {
                p.pos = pos;
                p.tok.start = pos as! i32;
                p.tok.nl = nl;
                if pos + 1 < slen && (LEX_CLS[src[pos + 1] as i64] & 16) != 0 { break; }
                lex_punct(p, src);
                p.tok.end = p.pos as! i32;
                return;
            }
            if k == 7 {
                if pos + 1 < slen {
                    let d = src[pos + 1];
                    if d == '/' {
                        pos += 2;
                        pos = line_end(src, pos);
                        continue;
                    }
                    if d == '*' {
                        pos += 2;
                        while pos + 1 < slen && !(src[pos] == '*' && src[pos + 1] == '/') {
                            if ends_line(src, pos) { nl = true; }
                            pos += 1;
                        }
                        if pos + 1 >= slen { p.pos = slen; p.tok.start = pos as! i32; ps_error(p, "Unterminated comment"); return; }
                        pos += 2;
                        continue;
                    }
                }
                p.pos = pos;
                p.tok.start = pos as! i32;
                p.tok.nl = nl;
                lex_punct(p, src);
                p.tok.end = p.pos as! i32;
                return;
            }
            if k == 8 {
                if !p.module && ((c == '<' && pos + 3 < slen && src[pos + 1] == '!' && src[pos + 2] == '-' && src[pos + 3] == '-') ||
                    (c == '-' && (nl || start_pos == 0) && pos + 2 < slen && src[pos + 1] == '-' && src[pos + 2] == '>')) {
                    pos = line_end(src, pos);
                    continue;
                }
                p.pos = pos;
                p.tok.start = pos as! i32;
                p.tok.nl = nl;
                lex_punct(p, src);
                p.tok.end = p.pos as! i32;
                return;
            }
            if k == 11 {
                if c == 11 || c == 12 || c >= 0x80 {
                    p.pos = pos;
                    if lex_skip_slow(p, src, nl, start_pos == 0) { nl = true; }
                    // What follows a space is looked at from the start again.
                    if p.pos > pos { pos = p.pos; continue; }
                }
                p.pos = pos;
                p.tok.start = pos as! i32;
                p.tok.nl = nl;
                break;
            }
            p.pos = pos;
            p.tok.start = pos as! i32;
            p.tok.nl = nl;
            break;
        }
    }
    if k == 2 {
        lex_ident_at(p, es, pos, id_q);
    } else if k == 4 {
        lex_string(p, es, c);
    } else if k == 3 || k == 6 {
        lex_number(p, es);
    } else if k == 9 {
        p.pos += 1;
        lex_template(p, es);
    } else if k == 10 {
        p.pos += 1;
        if p.pos < slen && id_start(es.src[base + p.pos]) {
            lex_ident(p, es);
            if p.err { return; }
            // The spelling, including #, names a binding in the class scope.
            p.ub.clear();
            p.ub.push('#' as u16);
            for u in str_units(es, p.tok.sv) { p.ub.push(u); }
            p.tok.sv = atom_units(es, p.ub[..]) as! i32;
            p.tok.t = T_PRIVATE as! u8;
        } else if p.pos < slen && es.src[base + p.pos] == '!' && p.tok.start == 0 {
            p.pos = line_end(es.src[base..base + slen], p.pos);
            next(p, es);
            return;
        } else {
            ps_error(p, "Invalid or unexpected token");
        }
    } else if c >= 0x80 || (c == '\\' && pos + 1 < slen && es.src[base + pos + 1] == 'u') {
        lex_ident(p, es);
    } else {
        lex_punct(p, es.src[base..base + slen]);
    }
    p.tok.end = p.pos as! i32;
}

fn regex_line_end(src: const u8[:], pos: i64) -> bool { return pos >= src.len || ends_line(src, pos); }

// Re-lex current '/' or '/=' token as a regex literal.
fn lex_regex(p: Ps&, es: Es&) {
    let base = p.base;
    let slen = p.src_len;
    p.pos = (p.tok.start as i64) + 1;
    var in_class = false;
    let start = p.pos;
    var body_end: i64 = 0;
    var fstart: i64 = 0;
    {
        let src = es.src[base..base + slen];
        loop {
            if regex_line_end(src, p.pos) { ps_error(p, "Invalid regular expression: missing /"); return; }
            let c = src[p.pos];
            if c == 92 {
                p.pos += 1;
                if regex_line_end(src, p.pos) { ps_error(p, "Invalid regular expression: missing /"); return; }
                p.pos += 1;
                continue;
            }
            if c == '[' { in_class = true; }
            else if c == ']' { in_class = false; }
            else if c == '/' && !in_class { break; }
            p.pos += 1;
        }
        body_end = p.pos;
        p.pos += 1;
        fstart = p.pos;
        while p.pos < slen && id_part(src[p.pos]) { p.pos += 1; }
    }
    p.tok.t = T_REGEX as! u8;
    p.ub.clear();
    utf8_to_units(p.ub, es.src[base + start..base + body_end]);
    p.tok.sv = atom_units(es, p.ub[..]) as! i32;
    p.tok.raw = atom(es, es.src[base + fstart..base + p.pos]) as! i32;
    p.tok.end = p.pos as! i32;
}

// Continue a template after the closing '}' of a substitution.
fn lex_template_cont(p: Ps&, es: Es&) {
    // current token must be '}'
    p.pos = (p.tok.start as i64) + 1;
    p.tok.tail = false;
    lex_template(p, es);
    p.tok.end = p.pos as! i32;
}

// ---------------------------------------------------------------------------
// Parser helpers

inline fn is_p(p: const Ps&, code: i64) -> bool { return p.tok.t == T_PUNCT && p.tok.p == code; }
inline fn is_kw_code(p: const Ps&, k: u8) -> bool { return p.tok.t == T_IDENT && p.tok.kw == k; }
inline fn is_res_kw(k: u8) -> bool { return k >= 1 && k <= KW_RES_MAX; }
// Escapes never introduce syntax, but identifier restrictions use the decoded name.
fn atom_keyword(es: const Es&, a: i64) -> u8 {
    if a >= 0 {
        for k in 1..es.kw_atom.len {
            if a == es.kw_atom[k] { return k as! u8; }
        }
    }
    return KW_NONE;
}
inline fn ident_code(es: const Es&, tok: const Tok&) -> u8 {
    if tok.escaped { return atom_keyword(es, tok.sv); }
    return tok.kw;
}
inline fn no_await_ident(p: const Ps&) -> bool {
    return p.module || (p.in_func_flags & (FN_ASYNC | FN_STATIC_BLOCK)) != 0;
}
inline fn check_ident_ex(p: Ps&, kw: u8, gen: bool, aw: bool) {
    if is_res_kw(kw) || (gen && kw == KW_YIELD) || (aw && kw == KW_AWAIT) {
        ps_error(p, "Unexpected reserved word");
    } else if p.strict && kw >= KW_STRICT_MIN {
        ps_error(p, "Unexpected strict mode reserved word");
    }
}
inline fn check_ident(p: Ps&, kw: u8, gen: bool) {
    check_ident_ex(p, kw, gen, no_await_ident(p));
}
inline fn check_strict_name(p: Ps&, a: i64) {
    if a == A_EVAL || a == A_ARGUMENTS { ps_error(p, "Unexpected eval or arguments in strict mode"); }
}
fn check_binding_ex(p: Ps&, es: const Es&, gen: bool, aw: bool) {
    check_ident_ex(p, ident_code(es, p.tok), gen, aw);
    if p.strict { check_strict_name(p, p.tok.sv); }
}
fn check_binding(p: Ps&, es: const Es&, gen: bool) {
    check_binding_ex(p, es, gen, no_await_ident(p));
}
fn is_kw(p: const Ps&, es: const Es&, w: const u8[:]) -> bool {
    return p.tok.t == T_IDENT && !p.tok.escaped && p.tok.kw != 0 && str_eq_ascii(es, p.tok.sv, w);
}
inline fn eat(p: Ps&, es: Es&, code: i64) -> bool {
    if is_p(p, code) { next(p, es); return true; }
    return false;
}
fn expect(p: Ps&, es: Es&, code: i64) {
    if !eat(p, es, code) {
        if p.tok.t == T_EOF && !p.err { ps_error(p, "Unexpected end of input"); }
        else { ps_error(p, "Unexpected token"); }
    }
}
inline fn eat_kw_code(p: Ps&, es: Es&, k: u8) -> bool {
    if is_kw_code(p, k) { next(p, es); return true; }
    return false;
}
fn expect_kw_code(p: Ps&, es: Es&, k: u8) {
    if !eat_kw_code(p, es, k) { ps_error(p, "Unexpected token"); }
}
fn eat_kw(p: Ps&, es: Es&, w: const u8[:]) -> bool {
    if is_kw(p, es, w) { next(p, es); return true; }
    return false;
}
fn expect_kw(p: Ps&, es: Es&, w: const u8[:]) {
    if !eat_kw(p, es, w) { ps_error(p, "Unexpected token"); }
}
inline fn semicolon(p: Ps&, es: Es&) {
    if eat(p, es, P_SEMI) { return; }
    if is_p(p, P_RBRACE) || p.tok.t == T_EOF || p.tok.nl { return; }
    ps_error(p, "Unexpected token");
}

inline fn node(p: Ps&, k: i64, pos: i64) -> i64 {
    let id = p.nodes.len;
    p.nodes.push(AN { k: k as i32, pos: pos as i32, end: p.prev_end as i32 });
    return id;
}
inline fn node2(p: Ps&, k: i64, pos: i64, a: i64, b: i64) -> i64 {
    let id = p.nodes.len;
    p.nodes.push(AN { k: k as i32, a: a as i32, b: b as i32, pos: pos as i32, end: p.prev_end as i32 });
    return id;
}
inline fn node3(p: Ps&, k: i64, pos: i64, a: i64, b: i64, c: i64) -> i64 {
    let id = p.nodes.len;
    p.nodes.push(AN { k: k as i32, a: a as i32, b: b as i32, c: c as i32, pos: pos as i32, end: p.prev_end as i32 });
    return id;
}
inline fn finish(p: Ps&, id: i64) { p.nodes[id].end = p.prev_end as i32; }

// Move scratch entries from mark into the lists arena; returns start.
inline fn take_list(p: Ps&, mark: i64) -> i64, i64 {
    let start = p.lists.len;
    let n = p.stk.len - mark;
    if n > 0 {
        p.lists.append(p.stk[mark..p.stk.len]);
        p.stk.resize(mark, 0);
    }
    return start, n;
}

fn binding_ident(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    if p.tok.t != T_IDENT {
        ps_error(p, "Unexpected token");
        return node(p, N_IDENT, pos);
    }
    check_binding(p, es, in_gen(p));
    let a = p.tok.sv;
    next(p, es);
    let id = node(p, N_IDENT, pos);
    p.nodes[id].a = a as i32;
    note_name(p, a);
    return id;
}

// Snapshot of lexer state for lookahead.
struct LexState { pos: i64, tok: Tok, prev_end: i64, fn_scan: u8 }
inline fn save(p: const Ps&) -> LexState { return LexState { pos: p.pos, tok: p.tok, prev_end: p.prev_end, fn_scan: p.fn_scan }; }
inline fn restore(p: Ps&, s: LexState) { p.pos = s.pos; p.tok = s.tok; p.prev_end = s.prev_end; p.fn_scan = s.fn_scan; }

// Fast peek: can the next token after p.pos be '=>' without a newline?
// Returns 1 = yes, 0 = no, -1 = fallback to save/next/restore.
fn peek_arrow_same_line(p: const Ps&, es: const Es&) -> i64 {
    let src = es.src[p.base..p.base + p.src_len];
    var q = p.pos;
    let n = src.len;
    while q < n {
        let c = src[q];
        if c == ' ' || c == '\t' || c == 11 || c == 12 { q += 1; continue; }
        if c == '/' || c == '<' || c == '\r' || c >= 0x80 { return -1; }
        if c == '=' && q + 1 < n && src[q + 1] == '>' { return 1; }
        return 0;
    }
    return 0;
}
fn peek_maybe_colon(p: const Ps&, es: const Es&) -> bool {
    let src = es.src[p.base..p.base + p.src_len];
    var q = p.pos;
    let n = src.len;
    while q < n {
        let c = src[q];
        if c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == 11 || c == 12 { q += 1; continue; }
        return c == ':' || c == '/' || c == '<' || c >= 0x80;
    }
    return false;
}

// With current token '(', decide whether this is an arrow parameter list.
fn arrow_ahead(p: Ps&, es: Es&) -> bool {
    // Fast zero-intern byte scan for (), (a), (a, b), and instant reject for (expr).
    let base = p.base;
    let slen = p.src_len;
    {
        let src = es.src[base..base + slen];
        var q = p.pos;
        while q < slen && (src[q] == ' ' || src[q] == '\t' || src[q] == '\n' || src[q] == '\r') { q += 1; }
        if q < slen {
            let c0 = src[q];
            if c0 == ')' {
                var r = q + 1;
                while r < slen && (src[r] == ' ' || src[r] == '\t') { r += 1; }
                if r < slen && src[r] != '/' && src[r] != '<' && src[r] != '\r' && src[r] < 0x80 {
                    return r + 1 < slen && src[r] == '=' && src[r + 1] == '>';
                }
            } else if (LEX_CLS[c0 as i64] & 2) != 0 {
                // Scan zero or more comma-separated simple ASCII identifiers.
                var r = q;
                loop {
                    if r >= slen { break; }
                    let ch0 = src[r];
                    if (LEX_CLS[ch0 as i64] & 2) == 0 {
                        if ch0 == ')' {
                            var s = r + 1;
                            while s < slen && (src[s] == ' ' || src[s] == '\t') { s += 1; }
                            if s < slen && src[s] != '/' && src[s] != '<' && src[s] != '\r' && src[s] < 0x80 {
                                return s + 1 < slen && src[s] == '=' && src[s + 1] == '>';
                            }
                        } else if ch0 != '{' && ch0 != '[' && ch0 != '.' && ch0 != '/' && ch0 != '<' && ch0 != '\\' && ch0 < 0x80 {
                            return false;
                        }
                        break;
                    }
                    r += 1;
                    while r < slen && (LEX_CLS[src[r] as i64] & 1) != 0 { r += 1; }
                    if r >= slen || src[r] == '\\' || src[r] >= 0x80 { break; }
                    while r < slen && (src[r] == ' ' || src[r] == '\t' || src[r] == '\n' || src[r] == '\r') { r += 1; }
                    if r >= slen { break; }
                    let d = src[r];
                    if d == ')' {
                        var s = r + 1;
                        while s < slen && (src[s] == ' ' || src[s] == '\t') { s += 1; }
                        if s < slen && src[s] != '/' && src[s] != '<' && src[s] != '\r' && src[s] < 0x80 {
                            return s + 1 < slen && src[s] == '=' && src[s + 1] == '>';
                        }
                        break;
                    }
                    if d == ',' {
                        r += 1;
                        while r < slen && (src[r] == ' ' || src[r] == '\t' || src[r] == '\n' || src[r] == '\r') { r += 1; }
                        continue;
                    }
                    if d == '=' && r + 1 < slen && (src[r + 1] == '=' || src[r + 1] == '>') { return false; }
                    if d != '=' && d != '/' && d != '<' && d < 0x80 { return false; }
                    break;
                }
            } else if c0 != '{' && c0 != '[' && c0 != '.' && c0 != '/' && c0 != '<' && c0 != '\\' && c0 < 0x80 {
                return false;
            }
        }
    }
    let st = save(p);
    let err = p.err;
    var depth = 0;
    var result = false;
    let td_mark = p.tdepths.len;
    loop {
        if p.tok.t == T_EOF { break; }
        if p.tok.t == T_PUNCT {
            let c = p.tok.p;
            if c == P_LPAREN || c == P_LBRACK || c == P_LBRACE { depth += 1; }
            else if c == P_RPAREN || c == P_RBRACK || c == P_RBRACE {
                if c == P_RBRACE && p.tdepths.len > td_mark && p.tdepths[p.tdepths.len - 1] == depth {
                    // end of a template substitution
                    p.tdepths.pop();
                    lex_template_cont(p, es);
                    continue;
                }
                depth -= 1;
                if depth == 0 {
                    next(p, es);
                    result = is_p(p, P_ARROW) && !p.tok.nl;
                    break;
                }
            }
        }
        if p.tok.t == T_TEMPLATE && !p.tok.tail {
            p.tdepths.push(depth);
        }
        let prev_t = p.tok.t;
        let prev_p = p.tok.p;
        let prev_head = p.tok.t == T_TEMPLATE && !p.tok.tail;
        let pkw = p.tok.kw;
        let prev_ident = p.tok.t == T_IDENT && (pkw == KW_RETURN || pkw == KW_TYPEOF || pkw == KW_CASE || pkw == KW_IN || pkw == KW_OF || pkw == KW_VOID || pkw == KW_DELETE || pkw == KW_THROW || pkw == KW_NEW || pkw == KW_ELSE || pkw == KW_DO);
        next(p, es);
        // regex detection after operators/openers
        if is_p(p, P_SLASH) || is_p(p, P_SLASH_ASSIGN) {
            if (prev_t == T_PUNCT && prev_p != P_RPAREN && prev_p != P_RBRACK && prev_p != P_RBRACE) || prev_ident || prev_head { lex_regex(p, es); }
        }
    }
    p.tdepths.resize(td_mark, 0);
    restore(p, st);
    p.err = err;
    return result;
}

// ---------------------------------------------------------------------------
// Expressions

recursive fn parse_expression(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    let first = parse_assign(p, es);
    if !is_p(p, P_COMMA) { return first; }
    let mark = p.stk.len;
    p.stk.push(first);
    while eat(p, es, P_COMMA) {
        p.stk.push(parse_assign(p, es));
    }
    let s, n = take_list(p, mark);
    return node2(p, N_SEQ, pos, s, n);
}

inline fn assign_op(code: i64) -> i64 {
    return ASSIGN_OP[code];
}

inline fn in_async(p: const Ps&) -> bool { return (p.in_func_flags & FN_ASYNC) != 0; }
inline fn in_gen(p: const Ps&) -> bool { return (p.in_func_flags & FN_GEN) != 0; }

recursive fn parse_assign(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    if p.tok.t == T_IDENT {
        let kw = p.tok.kw;
        // yield
        if kw == KW_YIELD && in_gen(p) {
            if (p.in_func_flags & FN_PARAMS) != 0 {
                ps_error(p, "Yield expression not allowed in formal parameter");
                return node(p, N_UNDEF_LIT, pos);
            }
            p.fn_scan = p.fn_scan | 1;
            next(p, es);
            let id = node(p, N_YIELD, pos);
            if !p.tok.nl && eat(p, es, P_STAR) {
                p.nodes[id].f = 1;
                let tmp_1 = parse_assign(p, es);
                p.nodes[id].a = tmp_1 as i32;
            } else if !p.tok.nl && !is_p(p, P_RPAREN) && !is_p(p, P_RBRACK) && !is_p(p, P_RBRACE) && !is_p(p, P_COMMA)
                && !is_p(p, P_SEMI) && !is_p(p, P_COLON) && p.tok.t != T_EOF && !is_kw_code(p, KW_IN) {
                let tmp_2 = parse_assign(p, es);
                p.nodes[id].a = tmp_2 as i32;
            }
            finish(p, id);
            return id;
        }
        // async arrow: async x => ..., async (x) => ...
        if kw == KW_ASYNC {
            let st = save(p);
            next(p, es);
            if !p.tok.nl {
                if p.tok.t == T_IDENT && !is_kw_code(p, KW_FUNCTION) {
                    let st2 = save(p);
                    next(p, es);
                    if is_p(p, P_ARROW) {
                        restore(p, st2);
                        return parse_arrow(p, es, pos, FN_ASYNC);
                    }
                    restore(p, st2);
                } else if is_p(p, P_LPAREN) && arrow_ahead(p, es) {
                    return parse_arrow(p, es, pos, FN_ASYNC);
                }
            }
            restore(p, st);
        }
        if !is_res_kw(kw) && p.pos < p.src_len {
            let nb = es.src[p.base + p.pos];
            if nb == ' ' || nb == '=' || nb == '\t' || nb == '/' || nb == '<' || nb == '\r' || nb >= 0x80 || nb == 11 || nb == 12 {
                let pa = peek_arrow_same_line(p, es);
                if pa == 1 {
                    return parse_arrow(p, es, pos, 0);
                } else if pa < 0 {
                    let st = save(p);
                    next(p, es);
                    if is_p(p, P_ARROW) && !p.tok.nl {
                        restore(p, st);
                        return parse_arrow(p, es, pos, 0);
                    }
                    restore(p, st);
                }
            }
        }
    } else if p.tok.t == T_PUNCT && p.tok.p == P_LPAREN && arrow_ahead(p, es) {
        return parse_arrow(p, es, pos, 0);
    }
    var left = parse_binary(p, es, 0);
    if p.tok.t == T_PUNCT {
        let code = p.tok.p as i64;
        if code == P_QUESTION {
            next(p, es);
            let no_in = p.no_in;
            p.no_in = false;
            let cons = parse_assign(p, es);
            p.no_in = no_in;
            expect(p, es, P_COLON);
            let alt = parse_assign(p, es);
            left = node3(p, N_COND, pos, left, cons, alt);
        } else {
            let op = ASSIGN_OP[code] as i64;
            if op >= 0 {
                next(p, es);
                var target = left;
                if op == 0 { target = to_pattern(p, left, false); }
                else { check_write(p, left); }
                let right = parse_assign(p, es);
                return node3(p, N_ASSIGN, pos, op, target, right);
            }
        }
    }
    return left;
}

// Parentheses preserve a reference. A member write does not write its base.
fn check_write(p: Ps&, id: i64) {
    if !p.strict { return; }
    var x = id;
    while p.nodes[x].k == N_PAREN { x = p.nodes[x].a; }
    if p.nodes[x].k == N_IDENT { check_strict_name(p, p.nodes[x].a); }
}

// Convert an expression node to an assignment/binding pattern in place.
recursive fn to_pattern(p: Ps&, id: i64, binding: bool) -> i64 {
    if id < 0 { return id; }
    let k = p.nodes[id].k;
    if k == N_ARRAY {
        p.nodes[id].k = N_ARRAY_PAT as i32;
        let s = p.nodes[id].a;
        let n = p.nodes[id].b;
        let trailing = (p.nodes[id].f & 1) != 0;
        for i in n {
            let e = p.lists[s + i];
            if e < 0 { continue; }
            if p.nodes[e].k == N_SPREAD {
                if i != n - 1 || trailing { ps_error(p, "Rest element must be last element"); }
                let inner = p.nodes[e].a;
                if inner >= 0 && (p.nodes[inner].k == N_ASSIGN || p.nodes[inner].k == N_ASSIGN_PAT) {
                    ps_error(p, "Rest element may not have a default initializer");
                }
                p.nodes[e].k = N_REST as i32;
                let tmp_3 = to_pattern(p, inner, binding);
                p.nodes[e].a = tmp_3 as i32;
            } else {
                let tmp_4 = to_pattern(p, e, binding);
                p.lists[s + i] = tmp_4;
            }
        }
        return id;
    }
    if k == N_OBJECT {
        p.nodes[id].k = N_OBJ_PAT as i32;
        let s = p.nodes[id].a;
        let n = p.nodes[id].b;
        let trailing = (p.nodes[id].f & 1) != 0;
        for i in n {
            let pr = p.lists[s + i];
            let kind = p.nodes[pr].c;
            if kind == PK_SPREAD {
                if i != n - 1 || trailing { ps_error(p, "Rest element must be last element"); }
                let inner = p.nodes[pr].b;
                if binding {
                    if inner < 0 || p.nodes[inner].k != N_IDENT { ps_error(p, "Rest element must be an identifier"); }
                    else { check_write(p, inner); }
                } else {
                    var x = inner;
                    while x >= 0 && p.nodes[x].k == N_PAREN { x = p.nodes[x].a; }
                    if x < 0 || (p.nodes[x].k != N_IDENT && p.nodes[x].k != N_DOT && p.nodes[x].k != N_INDEX) {
                        ps_error(p, "Invalid destructuring assignment target");
                    } else if p.nodes[x].k == N_IDENT {
                        check_write(p, x);
                    }
                    p.nodes[pr].b = x as i32;
                }
                p.nodes[pr].c = PK_SPREAD as i32;
            } else if kind == PK_SHORTHAND_INIT {
                // value b is ident target, d is default
                let t = p.nodes[pr].b;
                check_write(p, t);
                let dflt = p.nodes[pr].d;
                let ap = node2(p, N_ASSIGN_PAT, p.nodes[t].pos, t, dflt);
                p.nodes[pr].b = ap as i32;
                p.nodes[pr].c = PK_INIT as i32;
            } else if kind == PK_INIT {
                let tmp_6 = to_pattern(p, p.nodes[pr].b, binding);
                p.nodes[pr].b = tmp_6 as i32;
            } else {
                ps_error(p, "Invalid destructuring assignment target");
            }
        }
        return id;
    }
    if k == N_ASSIGN && p.nodes[id].a == 0 {
        p.nodes[id].k = N_ASSIGN_PAT as i32;
        let tmp_7 = to_pattern(p, p.nodes[id].b, binding);
        p.nodes[id].a = tmp_7 as i32;
        p.nodes[id].b = p.nodes[id].c as i32;
        p.nodes[id].c = -1;
        return id;
    }
    if k == N_PAREN {
        if binding { ps_error(p, "Invalid destructuring target"); return id; }
        var x = p.nodes[id].a;
        while x >= 0 && p.nodes[x].k == N_PAREN { x = p.nodes[x].a; }
        if x >= 0 && p.nodes[x].k == N_IDENT { check_write(p, x); return x; }
        if x >= 0 && (p.nodes[x].k == N_DOT || p.nodes[x].k == N_INDEX) { return x; }
        ps_error(p, "Invalid left-hand side in assignment");
        return id;
    }
    if k == N_IDENT { check_write(p, id); return id; }
    if k == N_ASSIGN_PAT || k == N_ARRAY_PAT || k == N_OBJ_PAT { return id; }
    if !binding && (k == N_DOT || k == N_INDEX) { return id; }
    ps_error(p, "Invalid left-hand side in assignment");
    return id;
}

recursive fn parse_arrow(p: Ps&, es: Es&, pos: i64, flags: i64) -> i64 {

    let fi = p.funcs.len;
    p.funcs.push(FnRec { flags: flags | FN_ARROW, src_start: pos + p.base });
    let saved = p.in_func_flags;
    let saved_scan = p.fn_scan;
    p.fn_scan = 0;
    // Arrow parameters inherit Yield and Await. The body starts a new context.
    let arrow_flags = flags | (saved & FN_FIELD_INIT);
    p.in_func_flags = arrow_flags | (saved & (FN_GEN | FN_ASYNC | FN_STATIC_BLOCK));
    let mark = p.stk.len;
    if p.tok.t == T_IDENT {
        p.stk.push(binding_ident(p, es));
    } else {
        expect(p, es, P_LPAREN);
        parse_params_until(p, es, P_RPAREN);
    }
    let ps, pn = take_list(p, mark);
    p.funcs[fi].params = ps;
    p.funcs[fi].nparams = pn;
    let tmp_8 = param_length(p, ps, pn);
    p.funcs[fi].length = tmp_8;
    p.in_func_flags = arrow_flags;
    if !is_p(p, P_ARROW) || p.tok.nl { ps_error(p, "Unexpected token"); }
    next(p, es);
    if is_p(p, P_LBRACE) {
        parse_function_body(p, es, fi);
    } else {
        let no_in = p.no_in;
        let e = parse_assign(p, es);
        p.no_in = no_in;
        p.funcs[fi].expr = e;
        p.funcs[fi].flags = p.funcs[fi].flags | FN_EXPR_BODY;
    }
    let child_scan = p.fn_scan;
    p.funcs[fi].scan = child_scan;
    p.fn_scan = saved_scan | 1 | (child_scan & 2);
    p.in_func_flags = saved;
    p.funcs[fi].src_end = p.prev_end + p.base;
    let id = node(p, N_FUNC, pos);
    p.nodes[id].a = fi as i32;
    return id;
}

fn param_length(p: const Ps&, ps: i64, pn: i64) -> i64 {
    var n = 0;
    for i in pn {
        let k = p.nodes[p.lists[ps + i]].k;
        if k == N_ASSIGN_PAT || k == N_REST { break; }
        n += 1;
    }
    return n;
}

// Parses formal parameters into p.stk until closing code (consumed).
recursive fn parse_params_until(p: Ps&, es: Es&, close: i64) {
    p.in_func_flags = p.in_func_flags | FN_PARAMS;
    while !is_p(p, close) && p.tok.t != T_EOF {
        let pos = p.tok.start;
        if eat(p, es, P_ELLIPSIS) {
            let t = parse_binding_target(p, es);
            p.stk.push(node2(p, N_REST, pos, t, -1));
            break;
        } else {
            let t = parse_binding_target(p, es);
            if eat(p, es, P_ASSIGN) {
                let d = parse_assign(p, es);
                p.stk.push(node2(p, N_ASSIGN_PAT, pos, t, d));
            } else {
                p.stk.push(t);
            }
        }
        if !eat(p, es, P_COMMA) { break; }
    }
    expect(p, es, close);
    p.in_func_flags = p.in_func_flags & ~FN_PARAMS;
}

recursive fn parse_binding_target(p: Ps&, es: Es&) -> i64 {
    if is_p(p, P_LBRACK) || is_p(p, P_LBRACE) {
        let e = parse_primary(p, es);
        return to_pattern(p, e, true);
    }
    return binding_ident(p, es);
}

recursive fn parse_conditional(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    let test = parse_binary(p, es, 0);
    if !is_p(p, P_QUESTION) { return test; }
    next(p, es);
    let no_in = p.no_in;
    p.no_in = false;
    let cons = parse_assign(p, es);
    p.no_in = no_in;
    expect(p, es, P_COLON);
    let alt = parse_assign(p, es);
    return node3(p, N_COND, pos, test, cons, alt);
}

// Binary precedence (higher binds tighter); 0 = not a binary op.
inline fn bin_prec(p: const Ps&) -> i64 {
    if p.tok.t == T_PUNCT { return BIN_PREC[p.tok.p] as i64; }
    if p.tok.t == T_IDENT {
        let kw = p.tok.kw;
        if kw == KW_INSTANCEOF { return 10; }
        if kw == KW_IN && !p.no_in { return 10; }
    }
    return 0;
}
// Operator code for binary: punct code, or 100 instanceof, 101 in.
const BOP_INSTANCEOF: i64 = 100;
const BOP_IN: i64 = 101;

recursive fn parse_binary(p: Ps&, es: Es&, min_prec: i64) -> i64 {
    let pos = p.tok.start;
    var left: i64 = -1;
    if p.tok.t == T_PRIVATE {
        // PrivateIdentifier in ShiftExpression is a relational production.
        left = node(p, N_IDENT, pos);
        p.nodes[left].f = IDENT_PRIVATE as i32;
        p.nodes[left].a = p.tok.sv;
        next(p, es);
        if p.no_in || min_prec >= 10 || !is_kw_code(p, KW_IN) { ps_error(p, "Expected 'in' after private name"); }
    } else { left = parse_unary(p, es); }
    loop {
        let prec = bin_prec(p);
        if prec == 0 || prec <= min_prec { break; }
        let op: i64 = if p.tok.t == T_PUNCT { p.tok.p as i64 } else if p.tok.kw == KW_INSTANCEOF { BOP_INSTANCEOF } else { BOP_IN };
        next(p, es);
        var right: i64 = -1;
        if op == P_STARSTAR {
            if p.nodes[left].k == N_UNARY || p.nodes[left].k == N_AWAIT {
                ps_error(p, "Unary operator used immediately before exponentiation expression");
            }
            right = parse_binary(p, es, prec - 1);
        } else {
            right = parse_binary(p, es, prec);
        }
        if op == P_OROR || op == P_ANDAND || op == P_QQ {
            // Parentheses produce N_PAREN, so only adjacent logical nodes
            // can mix coalescing with && or || without grouping.
            if !p.err && ((p.nodes[left].k == N_LOGICAL && (p.nodes[left].a == P_QQ) != (op == P_QQ)) ||
                          (p.nodes[right].k == N_LOGICAL && (p.nodes[right].a == P_QQ) != (op == P_QQ))) {
                ps_error(p, "Cannot mix ?? with && or || without parentheses");
            }
            left = node3(p, N_LOGICAL, pos, op, left, right);
        } else {
            left = node3(p, N_BINARY, pos, op, left, right);
        }
    }
    return left;
}

recursive fn parse_unary(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    let tt = p.tok.t;
    var e: i64 = -1;
    if tt == T_IDENT {
        let kw = p.tok.kw;
        if kw == 0 {
            let a = p.tok.sv;
            if p.tok.escaped { check_ident(p, atom_keyword(es, a), in_gen(p)); }
            next(p, es);
            e = node(p, N_IDENT, pos);
            p.nodes[e].a = a;
            note_name(p, a);
        } else if kw == KW_TYPEOF || kw == KW_VOID || kw == KW_DELETE || (kw == KW_AWAIT && in_async(p)) {
            let op: i64 = if kw == KW_TYPEOF { 200 } else if kw == KW_VOID { 201 } else if kw == KW_DELETE { 202 } else { 203 };
            next(p, es);
            let x = parse_unary(p, es);
            if op == 202 {
                var target = x;
                while p.nodes[target].k == N_PAREN || p.nodes[target].k == N_CHAIN { target = p.nodes[target].a; }
                if p.strict && p.nodes[target].k == N_IDENT && p.nodes[target].a != p_atom_meta {
                    ps_error(p, "Delete of an unqualified identifier in strict mode");
                }
                if p.nodes[target].k == N_INDEX {
                    let k = p.nodes[p.nodes[target].b];
                    if k.k == N_IDENT && (k.f & IDENT_PRIVATE) != 0 { ps_error(p, "Private fields cannot be deleted"); }
                }
            }
            if op == 203 {
                if (p.in_func_flags & FN_PARAMS) != 0 {
                    ps_error(p, "Await expression not allowed in formal parameter");
                }
                if (p.in_func_flags & FN_MODULE) != 0 { p.tla = true; }
                p.fn_scan = p.fn_scan | 1;
                return node2(p, N_AWAIT, pos, x, -1);
            }
            return node2(p, N_UNARY, pos, op, x);
        } else if kw == KW_NEW {
            e = parse_lhs(p, es);
            if p.tok.t == T_PUNCT && (p.tok.p == P_INC || p.tok.p == P_DEC) && !p.tok.nl {
                let c = p.tok.p;
                next(p, es);
                return node2(p, N_UPDATE, pos, c, e);
            }
            return e;
        } else {
            e = parse_primary(p, es);
        }
    } else if tt == T_STR {
        let a = p.tok.sv;
        next(p, es);
        e = node(p, N_STR, pos);
        p.nodes[e].a = a;
        if p.bad_lit_pos == pos {
            if p.strict { ps_error(p, "Octal escape sequences are not allowed in strict mode"); }
            p.nodes[e].f = 1;
        }
    } else if tt == T_NUM && !p.tok.big {
        if p.bad_lit_pos == pos && p.strict { ps_error(p, "Octal literals are not allowed in strict mode"); }
        let nv = p.tok.n;
        next(p, es);
        e = node(p, N_NUM, pos);
        p.nodes[e].b = p.numbers.len as i32;
        p.numbers.push(nv);
    } else if tt == T_PUNCT {
        let c = p.tok.p;
        if c == P_BANG || c == P_TILDE || c == P_PLUS || c == P_MINUS {
            next(p, es);
            let x = parse_unary(p, es);
            return node2(p, N_UNARY, pos, c, x);
        }
        if c == P_INC || c == P_DEC {
            next(p, es);
            let x = parse_unary(p, es);
            check_write(p, x);
            let id = node2(p, N_UPDATE, pos, c, x);
            p.nodes[id].f = 1;
            return id;
        }
        e = parse_primary(p, es);
    } else {
        e = parse_primary(p, es);
    }
    if (p.tok.t == T_PUNCT && (p.tok.p == P_DOT || p.tok.p == P_LPAREN || p.tok.p == P_LBRACK || p.tok.p == P_QDOT)) || p.tok.t == T_TEMPLATE {
        e = parse_call_tail(p, es, e, pos, false);
    }
    if p.tok.t == T_PUNCT && (p.tok.p == P_INC || p.tok.p == P_DEC) && !p.tok.nl {
        let c = p.tok.p;
        check_write(p, e);
        next(p, es);
        return node2(p, N_UPDATE, pos, c, e);
    }
    return e;
}

recursive fn parse_args(p: Ps&, es: Es&) -> i64, i64 {
    // current token is '(' already consumed by caller
    let mark = p.stk.len;
    let no_in = p.no_in;
    p.no_in = false;
    while !is_p(p, P_RPAREN) && p.tok.t != T_EOF {
        let pos = p.tok.start;
        if eat(p, es, P_ELLIPSIS) {
            let x = parse_assign(p, es);
            p.stk.push(node2(p, N_SPREAD, pos, x, -1));
        } else {
            p.stk.push(parse_assign(p, es));
        }
        if !eat(p, es, P_COMMA) { break; }
    }
    p.no_in = no_in;
    expect(p, es, P_RPAREN);
    return take_list(p, mark);
}

recursive fn parse_template(p: Ps&, es: Es&, pos: i64) -> i64 {
    // current token is a T_TEMPLATE chunk
    let qmark = p.stk.len;
    var count = 0;
    loop {
        let q = node(p, N_STR, p.tok.start);
        p.nodes[q].a = p.tok.sv as i32;
        p.nodes[q].b = p.tok.raw as i32;
        if p.tok.bad { p.nodes[q].f = 1; }
        p.stk.push(q);
        count += 1;
        if p.tok.tail { next(p, es); break; }
        next(p, es);
        let no_in = p.no_in;
        p.no_in = false;
        let e = parse_expression(p, es);
        p.no_in = no_in;
        p.stk.push(e);
        if !is_p(p, P_RBRACE) { ps_error(p, "Unterminated template literal"); break; }
        lex_template_cont(p, es);
        if p.err { break; }
    }
    // stk holds q0 e0 q1 e1 ... qn ; split into two lists
    let total = p.stk.len - qmark;
    let qs = p.lists.len;
    var i = 0;
    while i < total { p.lists.push(p.stk[qmark + i]); i += 2; }
    let es_start = p.lists.len;
    i = 1;
    while i < total { p.lists.push(p.stk[qmark + i]); i += 2; }
    p.stk.resize(qmark, 0);
    let id = node(p, N_TEMPLATE, pos);
    p.nodes[id].a = qs as i32;
    p.nodes[id].b = count as i32;
    p.nodes[id].c = es_start as i32;
    p.nodes[id].d = (count - 1) as i32;
    return id;
}

recursive fn parse_lhs(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    var e: i64 = -1;
    if is_kw_code(p, KW_NEW) {
        next(p, es);
        if is_p(p, P_DOT) {
            next(p, es);
            if !is_kw_code(p, KW_TARGET) { ps_error(p, "Unexpected token"); }
            next(p, es);
            e = node(p, N_NEW_TARGET, pos);
        } else {
            // new callee: member expression without call
            let callee = parse_new_callee(p, es);
            var as_: i64 = 0;
            var an: i64 = 0;
            if eat(p, es, P_LPAREN) {
                let s, n = parse_args(p, es);
                as_ = s; an = n;
            } else {
                as_ = p.lists.len;
            }
            e = node3(p, N_NEW, pos, callee, as_, an);
        }
    } else {
        e = parse_primary(p, es);
    }
    if (p.tok.t == T_PUNCT && (p.tok.p == P_DOT || p.tok.p == P_LPAREN || p.tok.p == P_LBRACK || p.tok.p == P_QDOT)) || p.tok.t == T_TEMPLATE {
        return parse_call_tail(p, es, e, pos, false);
    }
    return e;
}

recursive fn parse_import_call(p: Ps&, es: Es&, pos: i64, is_source: bool) -> i64 {
    expect(p, es, P_LPAREN);
    let mark = p.stk.len;
    let no_in = p.no_in;
    p.no_in = false;
    if is_p(p, P_RPAREN) || is_p(p, P_ELLIPSIS) {
        ps_error(p, "Unexpected token");
    } else {
        p.stk.push(parse_assign(p, es));
        if !is_source && eat(p, es, P_COMMA) {
            if !is_p(p, P_RPAREN) {
                if is_p(p, P_ELLIPSIS) { ps_error(p, "Unexpected token"); }
                else {
                    p.stk.push(parse_assign(p, es));
                    eat(p, es, P_COMMA);
                }
            }
        }
    }
    p.no_in = no_in;
    expect(p, es, P_RPAREN);
    let s, n = take_list(p, mark);
    let callee = node(p, N_IDENT, pos);
    p.nodes[callee].a = (if is_source { p_atom_import_src } else { p_atom_import }) as i32;
    return node3(p, N_CALL, pos, callee, s, n);
}

recursive fn parse_new_callee(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    var e: i64 = -1;
    if is_kw_code(p, KW_NEW) {
        next(p, es);
        if is_p(p, P_DOT) {
            next(p, es);
            if !is_kw_code(p, KW_TARGET) { ps_error(p, "Unexpected token"); }
            next(p, es);
            e = node(p, N_NEW_TARGET, pos);
        } else {
            let callee = parse_new_callee(p, es);
            var as_: i64 = p.lists.len;
            var an: i64 = 0;
            if eat(p, es, P_LPAREN) {
                let s, n = parse_args(p, es);
                as_ = s; an = n;
            }
            e = node3(p, N_NEW, pos, callee, as_, an);
        }
    } else if is_kw_code(p, KW_IMPORT) {
        next(p, es);
        if eat(p, es, P_DOT) && is_kw_code(p, KW_META) {
            if !p.module { ps_error(p, "Cannot use 'import.meta' outside a module"); }
            next(p, es);
            e = node(p, N_IMPORT_META, pos);
        } else {
            ps_error(p, "Cannot use new with import()");
            e = node(p, N_UNDEF_LIT, pos);
        }
    } else {
        e = parse_primary(p, es);
    }
    loop {
        if eat(p, es, P_DOT) {
            e = parse_dot_name(p, es, e, pos, 0);
        } else if is_p(p, P_LBRACK) {
            next(p, es);
            let no_in = p.no_in;
            p.no_in = false;
            let x = parse_expression(p, es);
            p.no_in = no_in;
            expect(p, es, P_RBRACK);
            e = node2(p, N_INDEX, pos, e, x);
        } else if p.tok.t == T_TEMPLATE {
            let t = parse_template(p, es, p.tok.start);
            e = node2(p, N_TAGGED, pos, e, t);
        } else { break; }
    }
    return e;
}

fn parse_dot_name(p: Ps&, es: Es&, obj: i64, pos: i64, f: i64) -> i64 {
    if p.tok.t != T_IDENT && p.tok.t != T_PRIVATE { ps_error(p, "Unexpected token"); return obj; }
    let name = p.tok.sv;
    if p.tok.t == T_PRIVATE {
        if p.nodes[obj].k == N_SUPER { ps_error(p, "Unexpected private field"); return obj; }
        // obj.#x loads the hidden key from the lexically enclosing class.
        let key = node(p, N_IDENT, p.tok.start);
        p.nodes[key].a = name as i32;
        p.nodes[key].f = IDENT_PRIVATE as i32;
        next(p, es);
        let id = node2(p, N_INDEX, pos, obj, key);
        p.nodes[id].f = f as i32;
        return id;
    }
    next(p, es);
    let id = node2(p, N_DOT, pos, obj, name);
    p.nodes[id].f = f as i32;
    return id;
}

recursive fn parse_call_tail(p: Ps&, es: Es&, start: i64, pos: i64, no_call: bool) -> i64 {
    var e = start;
    var chain = false;
    loop {
        if p.tok.t == T_PUNCT {
            match p.tok.p as i64 {
                P_DOT => {
                    next(p, es);
                    e = parse_dot_name(p, es, e, pos, 0);
                },
                P_LPAREN => {
                    if no_call { break; }
                    next(p, es);
                    let s, n = parse_args(p, es);
                    e = node3(p, N_CALL, pos, e, s, n);
                    // Direct eval inherits lexical strictness, including in a
                    // class body but not automatically in an object method.
                    if p.strict { p.nodes[e].d = FN_STRICT as i32; }
                },
                P_LBRACK => {
                    next(p, es);
                    let no_in = p.no_in;
                    p.no_in = false;
                    let x = parse_expression(p, es);
                    p.no_in = no_in;
                    expect(p, es, P_RBRACK);
                    e = node2(p, N_INDEX, pos, e, x);
                },
                P_QDOT => {
                    if p.nodes[e].k == N_SUPER { ps_error(p, "Invalid optional chain from super property"); }
                    next(p, es);
                    chain = true;
                    if eat(p, es, P_LPAREN) {
                        let s, n = parse_args(p, es);
                        e = node3(p, N_CALL, pos, e, s, n);
                        p.nodes[e].f = 1;
                    } else if eat(p, es, P_LBRACK) {
                        let no_in = p.no_in;
                        p.no_in = false;
                        let x = parse_expression(p, es);
                        p.no_in = no_in;
                        expect(p, es, P_RBRACK);
                        e = node2(p, N_INDEX, pos, e, x);
                        p.nodes[e].f = 1;
                    } else {
                        e = parse_dot_name(p, es, e, pos, 1);
                    }
                },
                _ => { break; },
            }
        } else if p.tok.t == T_TEMPLATE {
            if chain { ps_error(p, "Invalid tagged template on optional chain"); }
            let t = parse_template(p, es, p.tok.start);
            e = node2(p, N_TAGGED, pos, e, t);
        } else {
            break;
        }
    }
    if chain { e = node2(p, N_CHAIN, pos, e, -1); }
    return e;
}

recursive fn parse_property_name(p: Ps&, es: Es&) -> i64, bool {
    let pos = p.tok.start;
    if is_p(p, P_LBRACK) {
        next(p, es);
        let e = parse_assign(p, es);
        expect(p, es, P_RBRACK);
        return e, true;
    }
    if p.tok.t == T_IDENT || p.tok.t == T_STR || p.tok.t == T_PRIVATE {
        if p.bad_lit_pos == pos && p.strict && p.tok.t == T_STR { ps_error(p, "Octal escape sequences are not allowed in strict mode"); }
        let a = p.tok.sv;
        next(p, es);
        let id = node(p, N_STR, pos);
        p.nodes[id].a = a as i32;
        return id, false;
    }
    if p.tok.t == T_NUM {
        if p.bad_lit_pos == pos && p.strict { ps_error(p, "Octal literals are not allowed in strict mode"); }
        let n = p.tok.n;
        var big: i64 = -1;
        if p.tok.big { big = p.tok.sv; }
        next(p, es);
        let id = node(p, N_NUM, pos);
        p.nodes[id].b = p.numbers.len as i32;
        p.numbers.push(n);
        p.nodes[id].a = big as i32;
        return id, false;
    }
    ps_error(p, "Unexpected token");
    return node(p, N_STR, pos), false;
}

recursive fn parse_method(p: Ps&, es: Es&, pos: i64, flags: i64, name: i64) -> i64 {
    let fi = p.funcs.len;
    // Only class methods are unconditionally strict. Object methods inherit it.
    var method_flags = flags | FN_METHOD;
    if p.strict { method_flags = method_flags | FN_STRICT; }
    p.funcs.push(FnRec { flags: method_flags, name: name, src_start: pos + p.base });
    let saved = p.in_func_flags;
    let saved_scan = p.fn_scan;
    p.fn_scan = 0;
    p.in_func_flags = flags;
    expect(p, es, P_LPAREN);
    let mark = p.stk.len;
    if (flags & FN_GETTER) != 0 {
        expect(p, es, P_RPAREN);
    } else if (flags & FN_SETTER) != 0 {
        p.in_func_flags = p.in_func_flags | FN_PARAMS;
        let ppos = p.tok.start;
        let t = parse_binding_target(p, es);
        if eat(p, es, P_ASSIGN) {
            let d = parse_assign(p, es);
            p.stk.push(node2(p, N_ASSIGN_PAT, ppos, t, d));
        } else {
            p.stk.push(t);
        }
        expect(p, es, P_RPAREN);
        p.in_func_flags = p.in_func_flags & ~FN_PARAMS;
    } else {
        parse_params_until(p, es, P_RPAREN);
    }
    let ps, pn = take_list(p, mark);
    p.funcs[fi].params = ps;
    p.funcs[fi].nparams = pn;
    let tmp_9 = param_length(p, ps, pn);
    p.funcs[fi].length = tmp_9;
    parse_function_body(p, es, fi);
    p.funcs[fi].scan = p.fn_scan;
    p.fn_scan = saved_scan | 1;
    p.in_func_flags = saved;
    p.funcs[fi].src_end = p.prev_end + p.base;
    let id = node(p, N_FUNC, pos);
    p.nodes[id].a = fi as i32;
    return id;
}

fn key_name_atom(p: const Ps&, key: i64, computed: bool) -> i64 {
    if computed { return -1; }
    if p.nodes[key].k == N_STR { return p.nodes[key].a; }
    return -1;
}

recursive fn parse_object(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    next(p, es); // {
    let mark = p.stk.len;
    let no_in = p.no_in;
    p.no_in = false;
    var spread_comma = false;
    while !is_p(p, P_RBRACE) && p.tok.t != T_EOF {
        let ppos = p.tok.start;
        let pr = node(p, N_PROP, ppos);
        p.nodes[pr].c = PK_INIT as i32;
        if eat(p, es, P_ELLIPSIS) {
            p.nodes[pr].c = PK_SPREAD as i32;
            let tmp_10 = parse_assign(p, es);
            p.nodes[pr].b = tmp_10 as i32;
            p.stk.push(pr);
            if !eat(p, es, P_COMMA) { break; }
            spread_comma = true;
            continue;
        }
        var flags: i64 = 0;
        var kind = PK_INIT;
        // modifiers: get/set/async/*
        if eat(p, es, P_STAR) { flags = FN_GEN; kind = PK_METHOD; }
        else if is_kw_code(p, KW_GET) || is_kw_code(p, KW_SET) || is_kw_code(p, KW_ASYNC) {
            let st = save(p);
            let wkw = p.tok.kw;
            next(p, es);
            if is_p(p, P_COLON) || is_p(p, P_LPAREN) || is_p(p, P_COMMA) || is_p(p, P_RBRACE) || is_p(p, P_ASSIGN) || (p.tok.nl && wkw == KW_ASYNC) {
                restore(p, st);
            } else {
                if wkw == KW_GET { kind = PK_GET; }
                else if wkw == KW_SET { kind = PK_SET; }
                else {
                    flags = FN_ASYNC; kind = PK_METHOD;
                    if eat(p, es, P_STAR) { flags = flags | FN_GEN; }
                }
            }
        }
        let key_tok_t = p.tok.t;
        let key_kw = p.tok.kw;
        let key_escaped = p.tok.escaped;
        let key_atom = p.tok.sv;
        let key_pos = p.tok.start;
        if p.tok.t == T_PRIVATE { ps_error(p, "Unexpected private field"); break; }
        let key, computed = parse_property_name(p, es);
        p.nodes[pr].a = key as i32;
        if computed { p.nodes[pr].f = PF_COMPUTED as i32; }
        if kind == PK_GET || kind == PK_SET {
            var fl = FN_GETTER;
            if kind == PK_SET { fl = FN_SETTER; }
            let tmp_11 = parse_method(p, es, ppos, fl, key_name_atom(p, key, computed));
            p.nodes[pr].b = tmp_11 as i32;
            p.nodes[pr].c = kind as i32;
        } else if kind == PK_METHOD || is_p(p, P_LPAREN) {
            let tmp_12 = parse_method(p, es, ppos, flags, key_name_atom(p, key, computed));
            p.nodes[pr].b = tmp_12 as i32;
            p.nodes[pr].c = PK_INIT as i32;
            p.nodes[pr].d = 1; // method
        } else if eat(p, es, P_COLON) {
            let tmp_13 = parse_assign(p, es);
            p.nodes[pr].b = tmp_13 as i32;
        } else if key_tok_t == T_IDENT && !computed {
            // shorthand
            var kw = key_kw;
            if key_escaped { kw = atom_keyword(es, key_atom); }
            check_ident(p, kw, in_gen(p));
            let ident = node(p, N_IDENT, key_pos);
            p.nodes[ident].a = key_atom as i32;
            note_name(p, key_atom);
            p.nodes[pr].b = ident as i32;
            p.nodes[pr].f = PF_SHORTHAND as i32;
            if is_p(p, P_ASSIGN) {
                next(p, es);
                p.nodes[pr].c = PK_SHORTHAND_INIT as i32;
                let tmp_14 = parse_assign(p, es);
                p.nodes[pr].d = tmp_14 as i32;
            }
        } else {
            ps_error(p, "Unexpected token");
        }
        finish(p, pr);
        p.stk.push(pr);
        if !eat(p, es, P_COMMA) { break; }
    }
    p.no_in = no_in;
    expect(p, es, P_RBRACE);
    let s, n = take_list(p, mark);
    let obj = node2(p, N_OBJECT, pos, s, n);
    if spread_comma { p.nodes[obj].f = 1; }
    return obj;
}

recursive fn parse_function_expr(p: Ps&, es: Es&, pos: i64, flags: i64, decl: bool) -> i64 {
    // current token after 'function'
    var fl = flags;
    if eat(p, es, P_STAR) { fl = fl | FN_GEN; }
    var name: i64 = -1;
    if p.tok.t == T_IDENT {
        // Declarations bind outside the function, named expressions inside it.
        var gen = (fl & FN_GEN) != 0;
        var aw = p.module || (fl & FN_ASYNC) != 0;
        if decl { gen = in_gen(p); aw = no_await_ident(p); }
        check_binding_ex(p, es, gen, aw);
        name = p.tok.sv;
        next(p, es);
    }
    let fi = p.funcs.len;
    if !decl && name >= 0 {
        // Handlers in attributes and what Function makes have a name that
        // their code can't use.
        if es.src_host < -1 { es.src_host = if es.src_host == HOST_HANDLER { 0 } else { -1 }; }
        else { fl = fl | FN_EXPR; }
    }
    if decl { fl = fl | FN_DECL; }
    p.funcs.push(FnRec { flags: fl, name: name, src_start: pos + p.base });
    let saved = p.in_func_flags;
    let saved_scan = p.fn_scan;
    p.fn_scan = 0;
    p.in_func_flags = fl;
    expect(p, es, P_LPAREN);
    let mark = p.stk.len;
    parse_params_until(p, es, P_RPAREN);
    let ps, pn = take_list(p, mark);
    p.funcs[fi].params = ps;
    p.funcs[fi].nparams = pn;
    let tmp_15 = param_length(p, ps, pn);
    p.funcs[fi].length = tmp_15;
    parse_function_body(p, es, fi);
    p.funcs[fi].scan = p.fn_scan;
    p.fn_scan = saved_scan | 1 | (if decl { 4 as u8 } else { 0 as u8 });
    p.in_func_flags = saved;
    p.funcs[fi].src_end = p.prev_end + p.base;
    let id = node(p, N_FUNC, pos);
    p.nodes[id].a = fi as i32;
    return id;
}

// Only a bare string expression continues the directive prologue. Compare
// source text so an escape that cooks to "use strict" is not a directive.
fn record_directive(p: Ps&, es: const Es&, fi: i64, stmt: i64, mark: i64) -> bool {
    if p.err || p.nodes[stmt].k != N_EXPR { return false; }
    let expr = p.nodes[p.nodes[stmt].a];
    if expr.k != N_STR { return false; }
    let sl = es.src[p.base + expr.pos..p.base + expr.end];
    if sl == "\"use strict\"" || sl == "'use strict'" {
        for k in mark..p.stk.len {
            let prev = p.stk[k];
            if p.nodes[prev].k == N_EXPR && p.nodes[p.nodes[prev].a].k == N_STR && p.nodes[p.nodes[prev].a].f != 0 {
                ps_error(p, "Octal escape sequences are not allowed in strict mode");
                return false;
            }
        }
        p.strict = true;
        if (p.funcs[fi].flags & FN_SCRIPT) == 0 { check_strict_fn_header(p, es, fi); }
        p.funcs[fi].flags = p.funcs[fi].flags | FN_STRICT;
    }
    return true;
}

// An explicit directive forbids every non-simple parameter list, even
// when strictness was already inherited from the enclosing scope.
fn check_strict_fn_header(p: Ps&, es: const Es&, fi: i64) {
    let fr = p.funcs[fi];
    if (fr.flags & (FN_METHOD | FN_ARROW)) == 0 && fr.name >= 0 {
        check_ident(p, atom_keyword(es, fr.name), false);
        check_strict_name(p, fr.name);
    }
    for i in fr.nparams {
        let n = p.nodes[p.lists[fr.params + i]];
        if n.k != N_IDENT {
            ps_error(p, "Illegal 'use strict' directive in function with non-simple parameter list");
            return;
        }
        check_ident(p, atom_keyword(es, n.a), false);
        check_strict_name(p, n.a);
    }
}

recursive fn parse_function_body(p: Ps&, es: Es&, fi: i64) {
    expect(p, es, P_LBRACE);
    let mark = p.stk.len;
    let no_in = p.no_in;
    p.no_in = false;
    var directive = true;
    let prev_strict = p.strict;
    let prev_sf = p.stmt_flags;
    var body_sf: u8 = SF_USING | (if !p.strict { SF_LABEL_FN } else { 0 });
    while !is_p(p, P_RBRACE) && p.tok.t != T_EOF {
        p.stmt_flags = body_sf;
        let stmt = parse_statement(p, es);
        if directive {
            directive = record_directive(p, es, fi, stmt, mark);
            if p.strict { body_sf = SF_USING; }
        }
        p.stk.push(stmt);
    }
    p.strict = prev_strict;
    p.stmt_flags = prev_sf;
    p.no_in = no_in;
    expect(p, es, P_RBRACE);
    let s, n = take_list(p, mark);
    p.funcs[fi].body = s;
    p.funcs[fi].nbody = n;
}

recursive fn parse_class(p: Ps&, es: Es&, decl: bool) -> i64 {
    let prev_strict = p.strict;
    p.strict = true;
    let pos = p.tok.start;
    next(p, es); // class
    var name: i64 = -1;
    if p.tok.t == T_IDENT && !is_kw_code(p, KW_EXTENDS) {
        check_binding(p, es, false);
        name = p.tok.sv;
        next(p, es);
    }
    var sup: i64 = -1;
    if eat_kw_code(p, es, KW_EXTENDS) {
        sup = parse_lhs(p, es);
    }
    expect(p, es, P_LBRACE);
    let mark = p.stk.len;
    let saved = p.in_func_flags;
    var has_ctor = false;
    while !is_p(p, P_RBRACE) && p.tok.t != T_EOF {
        if eat(p, es, P_SEMI) { continue; }
        let mpos = p.tok.start;
        let m = node(p, N_CMEMBER, mpos);
        var is_static = false;
        var kind = CM_METHOD;
        var flags: i64 = 0;
        if is_kw_code(p, KW_STATIC) {
            let st = save(p);
            next(p, es);
            if is_p(p, P_LPAREN) || is_p(p, P_ASSIGN) || is_p(p, P_SEMI) || is_p(p, P_RBRACE) { restore(p, st); }
            else if is_p(p, P_LBRACE) {
                // static block
                let fi = p.funcs.len;
                p.funcs.push(FnRec { flags: FN_METHOD | FN_STRICT | FN_STATIC_BLOCK | FN_FIELD_INIT, src_start: mpos + p.base });
                let saved_scan = p.fn_scan;
                p.fn_scan = 0;
                p.in_func_flags = FN_METHOD | FN_STATIC_BLOCK | FN_FIELD_INIT;
                parse_function_body(p, es, fi);
                p.funcs[fi].scan = p.fn_scan;
                p.fn_scan = saved_scan | 1;
                p.in_func_flags = saved;
                p.funcs[fi].src_end = p.prev_end + p.base;
                let fnode = node(p, N_FUNC, mpos);
                p.nodes[fnode].a = fi as i32;
                p.nodes[m].b = fnode as i32;
                p.nodes[m].c = CM_STATIC_BLOCK as i32;
                p.nodes[m].f = 1;
                p.stk.push(m);
                continue;
            } else { is_static = true; }
        }
        if eat(p, es, P_STAR) { flags = FN_GEN; }
        else if is_kw_code(p, KW_GET) || is_kw_code(p, KW_SET) || is_kw_code(p, KW_ASYNC) {
            let st = save(p);
            let wkw = p.tok.kw;
            next(p, es);
            if is_p(p, P_LPAREN) || is_p(p, P_ASSIGN) || is_p(p, P_SEMI) || is_p(p, P_RBRACE) || p.tok.nl {
                restore(p, st);
            } else if wkw == KW_GET { kind = CM_GET; }
            else if wkw == KW_SET { kind = CM_SET; }
            else {
                flags = FN_ASYNC;
                if eat(p, es, P_STAR) { flags = flags | FN_GEN; }
            }
        }
        let key_is_private = p.tok.t == T_PRIVATE;
        if key_is_private && p.tok.sv == p_atom_priv_ctor {
            ps_error(p, "Classes may not have a private field named '#constructor'");
            break;
        }
        let key, computed = parse_property_name(p, es);
        p.nodes[m].a = key as i32;
        var mf: i64 = 0;
        if is_static { mf = mf | 1; }
        if computed { mf = mf | 2; }
        if key_is_private { mf = mf | 4; }
        p.nodes[m].f = mf as i32;
        let kname = key_name_atom(p, key, computed);
        if is_p(p, P_LPAREN) {
            if is_static && !computed && kname == p_atom_prototype {
                ps_error(p, "Classes may not have a static property named 'prototype'");
            }
            var fl = flags;
            if kind == CM_GET { fl = fl | FN_GETTER; }
            if kind == CM_SET { fl = fl | FN_SETTER; }
            if !is_static && !computed && kname == p_atom_ctor && (kind != CM_METHOD || (flags & (FN_GEN | FN_ASYNC)) != 0) {
                ps_error(p, "Class constructor may not be an accessor, generator, or async method");
            }
            let is_ctor = !is_static && !computed && kind == CM_METHOD && (flags & (FN_GEN | FN_ASYNC)) == 0 && kname == p_atom_ctor;
            if is_ctor {
                if has_ctor { ps_error(p, "A class may only have one constructor"); }
                has_ctor = true;
                fl = fl | FN_CTOR;
                if sup >= 0 { fl = fl | FN_DERIVED; }
            }
            let tmp_16 = parse_method(p, es, mpos, fl, kname);
            p.nodes[m].b = tmp_16 as i32;
            p.nodes[m].c = kind as i32;
            if is_ctor { p.nodes[m].d = 1; }
        } else {
            // field
            if kind != CM_METHOD || flags != 0 { ps_error(p, "Unexpected token"); }
            if !computed && kname == p_atom_ctor { ps_error(p, "Classes may not have a field named 'constructor'"); }
            if is_static && !computed && kname == p_atom_prototype { ps_error(p, "Classes may not have a static property named 'prototype'"); }
            p.nodes[m].c = CM_FIELD as i32;
            if eat(p, es, P_ASSIGN) {
                let fi = p.funcs.len;
                p.funcs.push(FnRec { flags: FN_METHOD | FN_STRICT | FN_FIELD_INIT | FN_EXPR_BODY, src_start: p.tok.start + p.base });
                let saved_scan = p.fn_scan;
                p.fn_scan = 0;
                p.in_func_flags = FN_METHOD | FN_FIELD_INIT;
                let e = parse_assign(p, es);
                p.funcs[fi].scan = p.fn_scan;
                p.fn_scan = saved_scan | 1;
                p.in_func_flags = saved;
                p.funcs[fi].expr = e;
                p.funcs[fi].src_end = p.prev_end + p.base;
                let fnode = node(p, N_FUNC, mpos);
                p.nodes[fnode].a = fi as i32;
                p.nodes[m].b = fnode as i32;
            }
            semicolon(p, es);
        }
        if key_is_private {
            // The only legal pair shares a name and a receiver, and has
            // exactly one getter and one setter.
            for j in mark..p.stk.len {
                let prior = p.nodes[p.stk[j]];
                if (prior.f & 4) == 0 || p.nodes[prior.a].a != kname { continue; }
                let pair = (prior.c == CM_GET && p.nodes[m].c == CM_SET)
                    || (prior.c == CM_SET && p.nodes[m].c == CM_GET);
                if !pair || (prior.f & 1) != (mf & 1) { ps_error(p, "Duplicate private name"); break; }
            }
        }
        finish(p, m);
        p.stk.push(m);
    }
    expect(p, es, P_RBRACE);
    let s, n = take_list(p, mark);
    let id = node(p, N_CLASS, pos);
    p.fn_scan = p.fn_scan | 1;
    p.strict = prev_strict;
    p.nodes[id].a = name as i32;
    p.nodes[id].b = sup as i32;
    p.nodes[id].c = s as i32;
    p.nodes[id].d = n as i32;
    return id;
}

recursive fn parse_primary(p: Ps&, es: Es&) -> i64 {
    let pos = p.tok.start;
    let t = p.tok.t;
    if t == T_IDENT {
        let a = p.tok.sv;
        let kw = p.tok.kw;
        if kw != 0 {
            match kw {
                KW_THIS => { next(p, es); return node(p, N_THIS, pos); },
                KW_NULL => { next(p, es); return node(p, N_NULL, pos); },
                KW_TRUE => { next(p, es); return node(p, N_TRUE, pos); },
                KW_FALSE => { next(p, es); return node(p, N_FALSE, pos); },
                KW_FUNCTION => { next(p, es); return parse_function_expr(p, es, pos, 0, false); },
                KW_NEW => { return parse_lhs(p, es); },
                KW_SUPER => { next(p, es); return node(p, N_SUPER, pos); },
                KW_CLASS => { return parse_class(p, es, false); },
                KW_ASYNC => {
                    let st = save(p);
                    next(p, es);
                    if is_kw_code(p, KW_FUNCTION) && !p.tok.nl {
                        next(p, es);
                        return parse_function_expr(p, es, pos, FN_ASYNC, false);
                    }
                    restore(p, st);
                },
                KW_IMPORT => {
                    next(p, es);
                    if eat(p, es, P_DOT) {
                        if is_kw_code(p, KW_SOURCE) {
                            next(p, es);
                            if !is_p(p, P_LPAREN) { ps_error(p, "Unexpected token"); return node(p, N_UNDEF_LIT, pos); }
                            return parse_import_call(p, es, pos, true);
                        }
                        if !p.module { ps_error(p, "Cannot use 'import.meta' outside a module"); }
                        if !is_kw_code(p, KW_META) { ps_error(p, "Unexpected token"); }
                        next(p, es);
                        return node(p, N_IMPORT_META, pos);
                    }
                    if is_p(p, P_LPAREN) { return parse_import_call(p, es, pos, false); }
                    ps_error(p, "Unexpected token");
                    return node(p, N_UNDEF_LIT, pos);
                },
                _ => { check_ident(p, kw, in_gen(p)); },
            }
        } else if p.tok.escaped {
            check_ident(p, atom_keyword(es, a), in_gen(p));
        }
        next(p, es);
        let id = node(p, N_IDENT, pos);
        p.nodes[id].a = a;
        note_name(p, a);
        return id;
    }
    if t == T_PUNCT {
        let c = p.tok.p;
        if c == P_LPAREN {
            next(p, es);
            let no_in = p.no_in;
            p.no_in = false;
            let e = parse_expression(p, es);
            p.no_in = no_in;
            expect(p, es, P_RPAREN);
            return node2(p, N_PAREN, pos, e, -1);
        }
        if c == P_LBRACE { return parse_object(p, es); }
        if c == P_LBRACK {
            next(p, es);
            let mark = p.stk.len;
            let no_in = p.no_in;
            p.no_in = false;
            var spread_comma = false;
            while !is_p(p, P_RBRACK) && p.tok.t != T_EOF {
                if is_p(p, P_COMMA) { next(p, es); p.stk.push(-1); continue; }
                let epos = p.tok.start;
                if eat(p, es, P_ELLIPSIS) {
                    let x = parse_assign(p, es);
                    p.stk.push(node2(p, N_SPREAD, epos, x, -1));
                    if !is_p(p, P_RBRACK) { expect(p, es, P_COMMA); spread_comma = true; }
                } else {
                    p.stk.push(parse_assign(p, es));
                    if !is_p(p, P_RBRACK) { expect(p, es, P_COMMA); }
                }
            }
            p.no_in = no_in;
            expect(p, es, P_RBRACK);
            let s, n = take_list(p, mark);
            let arr = node2(p, N_ARRAY, pos, s, n);
            if spread_comma { p.nodes[arr].f = 1; }
            return arr;
        }
        if c == P_SLASH || c == P_SLASH_ASSIGN {
            lex_regex(p, es);
            let id = node(p, N_REGEX, pos);
            p.nodes[id].a = p.tok.sv;
            p.nodes[id].b = p.tok.raw;
            next(p, es);
            finish(p, id);
            return id;
        }
        ps_error(p, "Unexpected token");
        return node(p, N_UNDEF_LIT, pos);
    }
    if t == T_STR {
        let bad = p.bad_lit_pos == pos;
        if bad && p.strict { ps_error(p, "Octal escape sequences are not allowed in strict mode"); }
        let id = node(p, N_STR, pos);
        p.nodes[id].a = p.tok.sv;
        if bad { p.nodes[id].f = 1; }
        next(p, es);
        finish(p, id);
        return id;
    }
    if t == T_NUM {
        if p.bad_lit_pos == pos && p.strict { ps_error(p, "Octal literals are not allowed in strict mode"); }
        let id = node(p, N_NUM, pos);
        p.nodes[id].b = p.numbers.len as i32;
        p.numbers.push(p.tok.n);
        if p.tok.big { p.nodes[id].a = p.tok.sv; }
        next(p, es);
        finish(p, id);
        return id;
    }
    if t == T_TEMPLATE {
        return parse_template(p, es, pos);
    }
    if t == T_EOF { ps_error(p, "Unexpected end of input"); }
    else { ps_error(p, "Unexpected token"); }
    return node(p, N_UNDEF_LIT, pos);
}

// ---------------------------------------------------------------------------
// Statements

recursive fn parse_var_ex(p: Ps&, es: Es&, kind: i64, pos: i64, in_for: bool) -> i64 {
    // current token after var/let/const/using/await using
    let mark = p.stk.len;
    let is_using = kind == 3 || kind == 4;
    if is_using { p.has_using = true; }
    loop {
        let dpos = p.tok.start;
        let target = if is_using { binding_ident(p, es) } else { parse_binding_target(p, es) };
        if is_using && p.nodes[target].k == N_IDENT && p.nodes[target].a >= 0 {
            let nm = p.nodes[target].a;
            if str_eq_ascii(es, nm, "let") { ps_error(p, "let is disallowed as a lexically bound name"); }
            else if (p.in_func_flags & (FN_ASYNC | FN_MODULE | FN_STATIC_BLOCK)) != 0 && str_eq_ascii(es, nm, "await") { ps_error(p, "Unexpected reserved word"); }
        }
        var init: i64 = -1;
        if eat(p, es, P_ASSIGN) { init = parse_assign(p, es); }
        else if is_using && !in_for { ps_error(p, "Missing initializer in using declaration"); }
        p.stk.push(node2(p, N_DECL, dpos, target, init));
        if !eat(p, es, P_COMMA) { break; }
    }
    let s, n = take_list(p, mark);
    if kind == 0 { p.fn_scan = p.fn_scan | 4; }
    return node3(p, N_VAR, pos, kind, s, n);
}

recursive fn parse_var(p: Ps&, es: Es&, kind: i64, pos: i64) -> i64 {
    return parse_var_ex(p, es, kind, pos, false);
}

fn let_starts_decl(p: Ps&, es: Es&) -> bool {
    // current token is 'let'
    let st = save(p);
    next(p, es);
    let r = (p.tok.t == T_IDENT && !is_kw_code(p, KW_IN) && !is_kw_code(p, KW_INSTANCEOF)) || is_p(p, P_LBRACK) || is_p(p, P_LBRACE);
    restore(p, st);
    return r;
}

fn using_starts_decl(p: Ps&, es: Es&, in_for: bool) -> bool {
    // current token is unescaped 'using'
    let st = save(p);
    next(p, es);
    if p.tok.t != T_IDENT || p.tok.nl || is_res_kw(p.tok.kw) {
        restore(p, st);
        return false;
    }
    if in_for && !p.tok.escaped && str_eq_ascii(es, p.tok.sv, "of") {
        next(p, es);
        let ok = is_p(p, P_ASSIGN);
        restore(p, st);
        return ok;
    }
    restore(p, st);
    return true;
}

fn await_using_starts_decl(p: Ps&, es: Es&, in_for: bool) -> bool {
    // current token is unescaped 'await' in an async/module context
    let st = save(p);
    next(p, es);
    if p.tok.t != T_IDENT || p.tok.escaped || p.tok.nl || !str_eq_ascii(es, p.tok.sv, "using") {
        restore(p, st);
        return false;
    }
    next(p, es);
    let r = p.tok.t == T_IDENT && !p.tok.nl && !is_res_kw(p.tok.kw);
    let _f = in_for;
    restore(p, st);
    return r;
}

recursive fn parse_block_body(p: Ps&, es: Es&) -> i64, i64 {
    expect(p, es, P_LBRACE);
    let mark = p.stk.len;
    let prev_sf = p.stmt_flags;
    let body_sf: u8 = SF_USING | (if !p.strict { SF_LABEL_FN } else { 0 });
    while !is_p(p, P_RBRACE) && p.tok.t != T_EOF {
        p.stmt_flags = body_sf;
        p.stk.push(parse_statement(p, es));
    }
    p.stmt_flags = prev_sf;
    expect(p, es, P_RBRACE);
    return take_list(p, mark);
}

// The statement of an if, loop, with or label, which can't be a declaration.
recursive fn parse_substatement(p: Ps&, es: Es&, function: bool) -> i64 {
    if p.tok.t == T_IDENT && !p.tok.escaped {
        let kw = p.tok.kw;
        if kw == KW_LET && let_starts_decl(p, es) {
            let pos = p.tok.start;
            let st = save(p);
            next(p, es);
            let name = p.tok.nl && !is_p(p, P_LBRACK);
            restore(p, st);
            if name {
                let e = parse_expression(p, es);
                semicolon(p, es);
                return node2(p, N_EXPR, pos, e, -1);
            }
        }
        if kw == KW_CONST || kw == KW_CLASS || kw == KW_LET && let_starts_decl(p, es) || (kw == KW_FUNCTION && !function) {
            ps_error(p, "Lexical declaration cannot appear in a single-statement context");
        } else if kw == KW_FUNCTION && function {
            let st = save(p);
            next(p, es);
            if is_p(p, P_STAR) { ps_error(p, "Generators can only be declared at the top level or inside a block"); }
            restore(p, st);
        } else if kw == KW_ASYNC {
            let st = save(p);
            next(p, es);
            if is_kw_code(p, KW_FUNCTION) && !p.tok.nl { ps_error(p, "Async functions can only be declared at the top level or inside a block."); }
            else { restore(p, st); }
        }
    }
    let pos = p.tok.start;
    let s = parse_statement(p, es);
    if s < 0 || p.nodes[s].k != N_FUNC_DECL { return s; }
    // As if it was in a block.
    p.stk.push(s);
    let list, n = take_list(p, p.stk.len - 1);
    return node2(p, N_BLOCK, pos, list, n);
}
recursive fn parse_statement(p: Ps&, es: Es&) -> i64 {
    let sf = p.stmt_flags;
    p.stmt_flags = 0;
    let pos = p.tok.start;
    if p.tok.t == T_PUNCT {
        if p.tok.p == P_LBRACE {
            let s, n = parse_block_body(p, es);
            return node2(p, N_BLOCK, pos, s, n);
        }
        if p.tok.p == P_SEMI { next(p, es); return node(p, N_EMPTY, pos); }
    }
    if p.tok.t == T_IDENT {
        let a = p.tok.sv;
        let kw = p.tok.kw;
        if kw != 0 {
            match kw {
                KW_CONST => { next(p, es); let v = parse_var(p, es, 2, pos); semicolon(p, es); finish(p, v); return v; },
                KW_RETURN => {
                    next(p, es);
                    var x: i64 = -1;
                    if !is_p(p, P_SEMI) && !is_p(p, P_RBRACE) && p.tok.t != T_EOF && !p.tok.nl { x = parse_expression(p, es); }
                    semicolon(p, es);
                    return node2(p, N_RETURN, pos, x, -1);
                },
                KW_IF => {
                    next(p, es);
                    expect(p, es, P_LPAREN);
                    let test = parse_expression(p, es);
                    expect(p, es, P_RPAREN);
                    let cons = parse_substatement(p, es, !p.strict);
                    var alt: i64 = -1;
                    if is_kw_code(p, KW_ELSE) { next(p, es); alt = parse_substatement(p, es, !p.strict); }
                    return node3(p, N_IF, pos, test, cons, alt);
                },
                KW_LET => {
                    if let_starts_decl(p, es) { next(p, es); let v = parse_var(p, es, 1, pos); semicolon(p, es); finish(p, v); return v; }
                },
                KW_VAR => { next(p, es); let v = parse_var(p, es, 0, pos); semicolon(p, es); finish(p, v); return v; },
                KW_FUNCTION => {
                    next(p, es);
                    let f = parse_function_expr(p, es, pos, 0, true);
                    p.nodes[f].k = N_FUNC_DECL as i32;
                    return f;
                },
                KW_FOR => { return parse_for(p, es, pos); },
                KW_WHILE => {
                    next(p, es);
                    expect(p, es, P_LPAREN);
                    let test = parse_expression(p, es);
                    expect(p, es, P_RPAREN);
                    let body = parse_substatement(p, es, false);
                    return node2(p, N_WHILE, pos, test, body);
                },
                KW_BREAK, KW_CONTINUE => {
                    let is_break = kw == KW_BREAK;
                    next(p, es);
                    var label: i64 = -1;
                    if p.tok.t == T_IDENT && !p.tok.nl {
                        check_ident(p, ident_code(es, p.tok), in_gen(p));
                        label = p.tok.sv;
                        next(p, es);
                    }
                    semicolon(p, es);
                    if is_break { return node2(p, N_BREAK, pos, label, -1); }
                    return node2(p, N_CONTINUE, pos, label, -1);
                },
                KW_THROW => {
                    next(p, es);
                    if p.tok.nl { ps_error(p, "Illegal newline after throw"); }
                    let x = parse_expression(p, es);
                    semicolon(p, es);
                    return node2(p, N_THROW, pos, x, -1);
                },
                KW_TRY => {
                    next(p, es);
                    let bs, bn = parse_block_body(p, es);
                    let blk = node2(p, N_BLOCK, pos, bs, bn);
                    var param: i64 = -1;
                    var handler: i64 = -1;
                    var fin: i64 = -1;
                    if is_kw_code(p, KW_CATCH) {
                        next(p, es);
                        if eat(p, es, P_LPAREN) {
                            param = parse_binding_target(p, es);
                            expect(p, es, P_RPAREN);
                        }
                        let hpos = p.tok.start;
                        let hs, hn = parse_block_body(p, es);
                        handler = node2(p, N_BLOCK, hpos, hs, hn);
                    }
                    if is_kw_code(p, KW_FINALLY) {
                        next(p, es);
                        let fpos = p.tok.start;
                        let fs, fnn = parse_block_body(p, es);
                        fin = node2(p, N_BLOCK, fpos, fs, fnn);
                    }
                    if handler < 0 && fin < 0 { ps_error(p, "Missing catch or finally after try"); }
                    let id = node3(p, N_TRY, pos, blk, param, handler);
                    p.nodes[id].d = fin as i32;
                    return id;
                },
                KW_SWITCH => {
                    next(p, es);
                    expect(p, es, P_LPAREN);
                    let disc = parse_expression(p, es);
                    expect(p, es, P_RPAREN);
                    expect(p, es, P_LBRACE);
                    let mark = p.stk.len;
                    var has_default = false;
                    while !is_p(p, P_RBRACE) && p.tok.t != T_EOF {
                        let cpos = p.tok.start;
                        var test: i64 = -1;
                        if is_kw_code(p, KW_CASE) { next(p, es); test = parse_expression(p, es); }
                        else {
                            expect_kw_code(p, es, KW_DEFAULT);
                            if has_default { ps_error(p, "More than one default clause in switch statement"); }
                            has_default = true;
                        }
                        expect(p, es, P_COLON);
                        let smark = p.stk.len;
                        let prev_sf = p.stmt_flags;
                        let case_sf: u8 = if !p.strict { SF_LABEL_FN } else { 0 };
                        while !is_p(p, P_RBRACE) && !is_kw_code(p, KW_CASE) && !is_kw_code(p, KW_DEFAULT) && p.tok.t != T_EOF {
                            // A case clause cannot own a resource. A nested
                            // block has its own statement list and disposal scope.
                            p.stmt_flags = case_sf;
                            p.stk.push(parse_statement(p, es));
                        }
                        p.stmt_flags = prev_sf;
                        let ss, sn = take_list(p, smark);
                        p.stk.push(node3(p, N_CASE, cpos, test, ss, sn));
                    }
                    expect(p, es, P_RBRACE);
                    let s, n = take_list(p, mark);
                    return node3(p, N_SWITCH, pos, disc, s, n);
                },
                KW_IMPORT, KW_EXPORT => {
                    let st = save(p);
                    next(p, es);
                    if !(kw == KW_IMPORT && (is_p(p, P_LPAREN) || is_p(p, P_DOT))) {
                        if !p.module {
                            if kw == KW_IMPORT { ps_error(p, "Cannot use import statement outside a module"); }
                            else { ps_error(p, "Unexpected token 'export'"); }
                            return node(p, N_EMPTY, pos);
                        }
                        if (sf & SF_TOP) == 0 {
                            ps_error(p, "'import' and 'export' may only appear at the top level");
                            return node(p, N_EMPTY, pos);
                        }
                        if kw == KW_IMPORT { parse_import(p, es); return node(p, N_EMPTY, pos); }
                        return parse_export(p, es, pos);
                    }
                    restore(p, st);
                },
                KW_CLASS => {
                    let c = parse_class(p, es, true);
                    return node2(p, N_CLASS_DECL, pos, c, -1);
                },
                KW_ASYNC => {
                    let st = save(p);
                    next(p, es);
                    if is_kw_code(p, KW_FUNCTION) && !p.tok.nl {
                        next(p, es);
                        let f = parse_function_expr(p, es, pos, FN_ASYNC, true);
                        p.nodes[f].k = N_FUNC_DECL as i32;
                        return f;
                    }
                    restore(p, st);
                },
                KW_DO => {
                    next(p, es);
                    let body = parse_substatement(p, es, false);
                    expect_kw_code(p, es, KW_WHILE);
                    expect(p, es, P_LPAREN);
                    let test = parse_expression(p, es);
                    expect(p, es, P_RPAREN);
                    eat(p, es, P_SEMI);
                    return node2(p, N_DO, pos, body, test);
                },
                KW_USING => {
                    if (sf & SF_USING) != 0 && using_starts_decl(p, es, false) {
                        next(p, es); let v = parse_var_ex(p, es, 3, pos, false); semicolon(p, es); finish(p, v); return v;
                    }
                },
                KW_AWAIT => {
                    if (sf & SF_USING) != 0 && (p.in_func_flags & (FN_ASYNC | FN_MODULE)) != 0 && await_using_starts_decl(p, es, false) {
                        if (p.in_func_flags & FN_MODULE) != 0 { p.tla = true; }
                        next(p, es); next(p, es); let v = parse_var_ex(p, es, 4, pos, false); semicolon(p, es); finish(p, v); return v;
                    }
                },
                KW_DEBUGGER => { next(p, es); semicolon(p, es); return node(p, N_DEBUGGER, pos); },
                KW_WITH => {
                    if p.strict {
                        ps_error(p, "Strict mode code may not include a with statement");
                        return node(p, N_EMPTY, pos);
                    }
                    next(p, es);
                    expect(p, es, P_LPAREN);
                    let obj = parse_expression(p, es);
                    expect(p, es, P_RPAREN);
                    let body = parse_substatement(p, es, false);
                    p.fn_scan = p.fn_scan | 1;
                    return node2(p, N_WITH, pos, obj, body);
                },
                _ => {},
            }
        }
        // labeled statement
        if !is_res_kw(kw) && p.pos < p.src_len {
            let nb = es.src[p.base + p.pos];
            if (nb == ':' || nb == ' ' || nb == '\t' || nb == '\n' || nb == '\r' || nb == '/' || nb == '<' || nb >= 0x80 || nb == 11 || nb == 12) && peek_maybe_colon(p, es) {
                let st = save(p);
                next(p, es);
                if is_p(p, P_COLON) {
                    check_ident(p, ident_code(es, st.tok), in_gen(p));
                    next(p, es);
                    if (sf & SF_LABEL_FN) != 0 && is_kw_code(p, KW_FUNCTION) {
                        let st2 = save(p);
                        next(p, es);
                        if is_p(p, P_STAR) { ps_error(p, "Generators can only be declared at the top level or inside a block"); }
                        restore(p, st2);
                        let f = parse_statement(p, es);
                        return node2(p, N_LABELED, pos, a, f);
                    }
                    p.stmt_flags = sf & SF_LABEL_FN;
                    let body = parse_substatement(p, es, false);
                    return node2(p, N_LABELED, pos, a, body);
                }
                restore(p, st);
            }
        }
    }
    let e = parse_expression(p, es);
    semicolon(p, es);
    let id = node2(p, N_EXPR, pos, e, -1);
    return id;
}

recursive fn parse_for(p: Ps&, es: Es&, pos: i64) -> i64 {
    next(p, es); // for
    var is_await = false;
    if is_kw_code(p, KW_AWAIT) {
        if (p.in_func_flags & (FN_ASYNC | FN_MODULE)) == 0 {
            ps_error(p, "for-await-of is only valid in async functions and the top level of modules");
        }
        next(p, es); is_await = true; if (p.in_func_flags & FN_MODULE) != 0 { p.tla = true; }
    }
    expect(p, es, P_LPAREN);
    var init: i64 = -1;
    var init_bare_async = false;
    let ipos = p.tok.start;
    p.no_in = true;
    if is_p(p, P_SEMI) {
    } else if is_kw_code(p, KW_VAR) {
        next(p, es); init = parse_var(p, es, 0, ipos);
    } else if is_kw_code(p, KW_CONST) {
        next(p, es); init = parse_var(p, es, 2, ipos);
    } else if is_kw_code(p, KW_LET) && let_starts_decl(p, es) {
        next(p, es); init = parse_var(p, es, 1, ipos);
    } else if is_kw_code(p, KW_USING) && using_starts_decl(p, es, true) {
        next(p, es); init = parse_var_ex(p, es, 3, ipos, true);
    } else if is_kw_code(p, KW_AWAIT) && (p.in_func_flags & (FN_ASYNC | FN_MODULE)) != 0 && await_using_starts_decl(p, es, true) {
        if (p.in_func_flags & FN_MODULE) != 0 { p.tla = true; }
        next(p, es); next(p, es); init = parse_var_ex(p, es, 4, ipos, true);
    } else {
        init_bare_async = is_kw_code(p, KW_ASYNC);
        init = parse_expression(p, es);
    }
    p.no_in = false;
    let init_is_using = init >= 0 && p.nodes[init].k == N_VAR && (p.nodes[init].a == 3 || p.nodes[init].a == 4);
    if is_kw_code(p, KW_OF) || is_kw_code(p, KW_IN) {
        let is_of = is_kw_code(p, KW_OF);
        if is_await && !is_of { ps_error(p, "Unexpected token"); }
        if init_is_using {
            if !is_of { ps_error(p, "Invalid 'using' in for-in loop"); }
            else if p.nodes[init].c != 1 { ps_error(p, "Invalid left-hand side in for-of loop: Must have a single binding."); }
            else if p.nodes[p.lists[p.nodes[init].b]].b >= 0 { ps_error(p, "for-of loop variable declaration may not have an initializer."); }
        }
        if init >= 0 && p.nodes[init].k == N_VAR && !init_is_using {
            let decl = p.nodes[init];
            let first = p.nodes[p.lists[decl.b]];
            if decl.c != 1 { ps_error(p, "Invalid left-hand side in for-loop: Must have a single binding."); }
            else if first.b >= 0 && (is_of || p.strict || decl.a != 0 || p.nodes[first.a].k != N_IDENT) { ps_error(p, "for-loop variable declaration may not have an initializer."); }
        }
        next(p, es);
        var left = init;
        if init < 0 { ps_error(p, "Invalid left-hand side in for-loop"); }
        else if p.nodes[init].k != N_VAR {
            if p.nodes[init].k == N_ASSIGN { ps_error(p, "Invalid left-hand side in for-loop"); }
            if is_of && !is_await && init_bare_async && p.nodes[init].k == N_IDENT && p.nodes[init].a == es.kw_atom[KW_ASYNC as i64] {
                ps_error(p, "The left-hand side of a for-of loop may not be 'async'");
            }
            left = to_pattern(p, init, false);
        }
        var right: i64 = -1;
        if is_of { right = parse_assign(p, es); } else { right = parse_expression(p, es); }
        expect(p, es, P_RPAREN);
        let body = parse_substatement(p, es, false);
        var k = N_FOR_IN;
        if is_of { k = N_FOR_OF; }
        let id = node3(p, k, pos, left, right, body);
        if is_await { p.nodes[id].f = 1; }
        return id;
    }
    if init_is_using {
        let un = p.nodes[init];
        for i in un.c {
            if p.nodes[p.lists[un.b + i]].b < 0 { ps_error(p, "Missing initializer in using declaration"); }
        }
    }
    expect(p, es, P_SEMI);
    var test: i64 = -1;
    if !is_p(p, P_SEMI) { test = parse_expression(p, es); }
    expect(p, es, P_SEMI);
    var update: i64 = -1;
    if !is_p(p, P_RPAREN) { update = parse_expression(p, es); }
    expect(p, es, P_RPAREN);
    let body = parse_substatement(p, es, false);
    let id = node3(p, N_FOR, pos, init, test, update);
    p.nodes[id].d = body as i32;
    return id;
}

// ---------------------------------------------------------------------------
// Modules

// The specifier string and perhaps `with {type: '...'}`. Returns its index in reqs / 2.
fn module_request_ex(p: Ps&, es: Es&, source_phase: bool) -> i64 {
    if p.tok.t != T_STR { ps_error(p, "Expected module specifier"); return 0; }
    let spec = p.tok.sv;
    next(p, es);
    var ty: i64 = if source_phase { atom(es, "%source") } else { -1 };
    if is_kw_code(p, KW_WITH) || (is_kw_code(p, KW_ASSERT) && !p.tok.nl) {
        next(p, es);
        expect(p, es, P_LBRACE);
        var saw_type = false;
        while !is_p(p, P_RBRACE) && p.tok.t != T_EOF && !p.err {
            if p.tok.t != T_IDENT && p.tok.t != T_STR { ps_error(p, "Unexpected token"); break; }
            let k = p.tok.sv;
            next(p, es);
            expect(p, es, P_COLON);
            if p.tok.t != T_STR { ps_error(p, "Import attribute value must be a string"); break; }
            let v = p.tok.sv;
            next(p, es);
            if !str_eq_ascii(es, k, "type") { ps_error(p, "Unsupported import attribute"); break; }
            if saw_type { ps_error(p, "Duplicate import attribute"); break; }
            saw_type = true;
            if !source_phase { ty = v; }
            if !eat(p, es, P_COMMA) { break; }
        }
        expect(p, es, P_RBRACE);
    }
    var i: i64 = 0;
    while i < p.reqs.len {
        if p.reqs[i] == spec && p.reqs[i + 1] == ty { return i / 2; }
        i += 2;
    }
    p.reqs.push(spec);
    p.reqs.push(ty);
    return i / 2;
}
fn module_request(p: Ps&, es: Es&) -> i64 { return module_request_ex(p, es, false); }
// An identifier or string naming an export.
fn is_well_formed_utf16(u: const u16[:]) -> bool {
    var i: i64 = 0;
    while i < u.len {
        let c = u[i] as i64;
        if c >= 0xD800 && c <= 0xDBFF {
            if i + 1 >= u.len { return false; }
            let lo = u[i + 1] as i64;
            if lo < 0xDC00 || lo > 0xDFFF { return false; }
            i += 2;
            continue;
        }
        if c >= 0xDC00 && c <= 0xDFFF { return false; }
        i += 1;
    }
    return true;
}
fn module_export_name(p: Ps&, es: Es&) -> i64 {
    if p.tok.t != T_IDENT && p.tok.t != T_STR { ps_error(p, "Unexpected token"); }
    let is_str = p.tok.t == T_STR;
    let a = p.tok.sv;
    if is_str && a >= 0 && !is_well_formed_utf16(str_units(es, a)) {
        ps_error(p, "Module export name contains lone surrogate");
    }
    next(p, es);
    return intern(es, a);
}
fn module_local_name(p: Ps&, es: Es&) -> i64 { let b = binding_ident(p, es); return p.nodes[b].a; }
// The rest of a declaration after `import`.
fn parse_import(p: Ps&, es: Es&) {
    let mark = p.imps.len;
    var source_phase = false;
    if p.tok.t != T_STR {
        var more = true;
        if is_kw_code(p, KW_SOURCE) {
            let st = save(p);
            next(p, es);
            if p.tok.t == T_IDENT && !is_kw_code(p, KW_FROM) && !p.tok.nl {
                let local = module_local_name(p, es);
                if is_kw_code(p, KW_FROM) {
                    source_phase = true;
                    more = false;
                    p.imps.push(ImportRec { dep: -1, name: -1, local: local });
                } else { restore(p, st); }
            } else { restore(p, st); }
        }
        if !source_phase && p.tok.t == T_IDENT {
            let local = module_local_name(p, es);
            p.imps.push(ImportRec { dep: -1, name: A_DEFAULT_NAME(es), local: local });
            more = eat(p, es, P_COMMA);
        }
        if more && eat(p, es, P_STAR) {
            expect_kw_code(p, es, KW_AS);
            let local = module_local_name(p, es);
            p.imps.push(ImportRec { dep: -1, name: -1, local: local });
        } else if more {
            expect(p, es, P_LBRACE);
            while !is_p(p, P_RBRACE) && p.tok.t != T_EOF && !p.err {
                let st = save(p);
                let name = module_export_name(p, es);
                var local = name;
                if eat_kw_code(p, es, KW_AS) { local = module_local_name(p, es); }
                else { restore(p, st); local = module_local_name(p, es); }
                p.imps.push(ImportRec { dep: -1, name: name, local: local });
                if !eat(p, es, P_COMMA) { break; }
            }
            expect(p, es, P_RBRACE);
        }
        expect_kw_code(p, es, KW_FROM);
    }
    let dep = module_request_ex(p, es, source_phase);
    for i in mark..p.imps.len { p.imps[i].dep = dep; }
    semicolon(p, es);
}
fn A_DEFAULT_NAME(es: Es&) -> i64 { return es.kw_atom[KW_DEFAULT as i64]; }
// Text given to eval can use the function's arguments object and make closures.
inline fn note_name(p: Ps&, a: i64) {
    if a == A_ARGUMENTS {
        if (p.in_func_flags & FN_FIELD_INIT) != 0 { ps_error(p, "Unexpected arguments in class initializer"); }
        p.fn_scan = p.fn_scan | 2;
    }
    if a == A_EVAL { p.fn_scan = p.fn_scan | 3; }
}
// Export the local binding `local` as `name`.
fn export_local(p: Ps&, name: i64, local: i64, pos: i64) {
    let x = node(p, N_IDENT, pos);
    p.nodes[x].a = local as i32;
    p.exps.push(ExportRec { name: name, get: p.funcs.len });
    p.funcs.push(FnRec { flags: FN_ARROW | FN_EXPR_BODY, expr: x, src_start: pos + p.base, src_end: pos + p.base, scan: if local == A_ARGUMENTS { 2 } else { 0 } });
}
fn export_pattern(p: Ps&, id: i64) {
    let n = p.nodes[id];
    match n.k {
        N_IDENT => { export_local(p, n.a, n.a, n.pos); },
        _ => { export_pattern_parts(p, id); },
    }
}
fn export_pattern_parts(p: Ps&, id: i64) {
    // every identifier bound by the pattern, through a worklist
    let mark = p.stk.len;
    p.stk.push(id);
    while p.stk.len > mark {
        let x = p.stk[p.stk.len - 1];
        p.stk.resize(p.stk.len - 1);
        if x < 0 { continue; }
        let n = p.nodes[x];
        match n.k {
            N_IDENT => { export_local(p, n.a, n.a, n.pos); },
            N_ASSIGN_PAT, N_REST => { p.stk.push(n.a); },
            N_ARRAY_PAT => { for i in n.b { p.stk.push(p.lists[n.a + n.b - 1 - i]); } },
            N_OBJ_PAT => { for i in n.b { let q = p.lists[n.a + n.b - 1 - i]; p.stk.push(p.nodes[q].b); } },
            _ => {},
        }
    }
}
// The rest of a declaration after `export`; returns the statement left to run.
recursive fn parse_export(p: Ps&, es: Es&, pos: i64) -> i64 {
    if eat(p, es, P_STAR) {
        var name: i64 = -1;
        if eat_kw_code(p, es, KW_AS) { name = module_export_name(p, es); }
        expect_kw_code(p, es, KW_FROM);
        let dep = module_request(p, es);
        p.exps.push(ExportRec { name: name, dep: dep });
        semicolon(p, es);
        return node(p, N_EMPTY, pos);
    }
    if eat(p, es, P_LBRACE) {
        let mark = p.exps.len;
        var has_string_local = false;
        while !is_p(p, P_RBRACE) && p.tok.t != T_EOF && !p.err {
            if p.tok.t == T_STR { has_string_local = true; }
            let local = module_export_name(p, es);
            var name = local;
            if eat_kw_code(p, es, KW_AS) { name = module_export_name(p, es); }
            p.exps.push(ExportRec { name: name, imported: local });
            if !eat(p, es, P_COMMA) { break; }
        }
        expect(p, es, P_RBRACE);
        if eat_kw_code(p, es, KW_FROM) {
            let dep = module_request(p, es);
            for i in mark..p.exps.len { p.exps[i].dep = dep; }
        } else {
            if has_string_local { ps_error(p, "Expected identifier for local export"); }
            let end = p.exps.len;
            for i in mark..end {
                let e = p.exps[i];
                check_ident(p, atom_keyword(es, e.imported), false);
                export_local(p, e.name, e.imported, pos);
            }
            // the records just added replace the provisional ones
            let n = end - mark;
            for i in n { p.exps[mark + i] = p.exps[end + i]; }
            p.exps.resize(end);
        }
        semicolon(p, es);
        return node(p, N_EMPTY, pos);
    }
    if eat_kw_code(p, es, KW_DEFAULT) {
        let dflt = A_DEFAULT_NAME(es);
        let start = p.tok.start;
        var async_fn = false;
        if is_kw_code(p, KW_ASYNC) {
            let st = save(p);
            next(p, es);
            async_fn = is_kw_code(p, KW_FUNCTION) && !p.tok.nl;
            restore(p, st);
        }
        if is_kw_code(p, KW_FUNCTION) || async_fn {
            var fl: i64 = 0;
            if async_fn { next(p, es); fl = FN_ASYNC; }
            next(p, es);
            let f = parse_function_expr(p, es, start, fl, true);
            p.nodes[f].k = N_FUNC_DECL as i32;
            let fi = p.nodes[f].a;
            if p.funcs[fi].name < 0 { p.funcs[fi].name = dflt; }
            export_local(p, dflt, p.funcs[fi].name, start);
            return f;
        }
        if is_kw_code(p, KW_CLASS) {
            let c = parse_class(p, es, true);
            if p.nodes[c].a < 0 { p.nodes[c].a = dflt as i32; }
            export_local(p, dflt, p.nodes[c].a, start);
            return node2(p, N_CLASS_DECL, start, c, -1);
        }
        let e = parse_assign(p, es);
        semicolon(p, es);
        let target = node(p, N_IDENT, start);
        p.nodes[target].a = dflt as i32;
        let mark = p.stk.len;
        p.stk.push(node2(p, N_DECL, start, target, e));
        let s, n = take_list(p, mark);
        export_local(p, dflt, dflt, start);
        return node3(p, N_VAR, start, 2, s, n);
    }
    let st = parse_statement(p, es);
    let n = p.nodes[st];
    if n.k == N_VAR { for i in n.c { export_pattern(p, p.nodes[p.lists[n.b + i]].a); } }
    else if n.k == N_FUNC_DECL { let nm = p.funcs[n.a].name; export_local(p, nm, nm, pos); }
    else if n.k == N_CLASS_DECL { let nm = p.nodes[n.a].a; export_local(p, nm, nm, pos); }
    else { ps_error(p, "Unexpected token 'export'"); }
    return st;
}

// Parse a whole script. Returns the function record index of the script.
fn parse_script(p: Ps&, es: Es&, flags: i64) -> i64 {
    if p.src_len < 0 { p.src_len = p.s.len; }
    if es.ascii1_atom[97] < 0 { init_lex_atoms(es); }
    if es.parse_id_gen == 0 || es.parse_id_gen != last_es_id_gen {
        if pid_gen >= 0x7FFFFFFF {
            for i in 8192 { pid_tab[i].gen = 0; }
            for i in 4096 { pstr_tab[i].gen = 0; }
            pid_gen = 1;
        } else {
            pid_gen += 1;
        }
        p_atom_meta = atom(es, "%meta");
        p_atom_import = atom(es, "%import");
        p_atom_import_src = atom(es, "%import_source");
        p_atom_ctor = atom(es, "constructor");
        p_atom_priv_ctor = atom(es, "#constructor");
        p_atom_prototype = atom(es, "prototype");
    }
    if es.parse_id_gen >= 0x7FFFFFFF {
        for i in 1024 { es.parse_id_g[i] = 0; }
        es.parse_id_gen = 1;
    } else {
        es.parse_id_gen += 1;
    }
    last_es_id_gen = es.parse_id_gen;
    let fi = p.funcs.len;
    p.funcs.push(FnRec { flags: FN_SCRIPT | flags, src_start: p.base, src_end: p.base + p.src_len });
    p.in_func_flags = flags & (FN_ASYNC | FN_MODULE);
    p.module = (flags & FN_MODULE) != 0;
    p.strict = (flags & FN_STRICT) != 0;
    next(p, es);
    let mark = p.stk.len;
    var directive = true;
    var top_sf: u8 = if p.module { SF_USING | SF_TOP } else if !p.strict { SF_LABEL_FN } else { 0 };
    while p.tok.t != T_EOF {
        p.stmt_flags = top_sf;
        let stmt = parse_statement(p, es);
        if directive {
            directive = record_directive(p, es, fi, stmt, mark);
            if p.strict { top_sf = top_sf & ~SF_LABEL_FN; }
        }
        p.stk.push(stmt);
    }
    let s, n = take_list(p, mark);
    p.funcs[fi].body = s;
    p.funcs[fi].nbody = n;
    p.funcs[fi].scan = p.fn_scan;
    return fi;
}
