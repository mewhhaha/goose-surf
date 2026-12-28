// Wasm AOT runs the interpreter. Keep the VM's tier hooks inert.
import es_vm;
import binary;

const HAS_JIT = false;
const HAS_VECTORS = false;
fn jit_on_gc() {}
fn jit_free_strs() -> i64 { return 0; }
fn jit_take_strs() { }
fn jit_on_script_gc() {}
fn jit_on_script_cut(cut: i64) { let _c = cut; }
fn jit_precompile_prelude(es: Es&) { let _e = es.realm; }
fn jit_try_call(es: Es&, f: i64, argbase: i64, argc: i64) -> bool, bool {
    let _e = es.realm; let _f = f; let _a = argbase; let _n = argc;
    return false, true;
}
const JIT_DONE_OK: i64 = 0;
const JIT_DONE_EXC: i64 = 1;
const JIT_DONE_BAIL: i64 = 2;
const JIT_DONE_MID: i64 = 3;
fn jit_enter_loop(es: Es&, pc: i64, env: i64, can_pause: bool, limit: i64) -> i64 {
    let _e = es.realm; let _p = pc; let _n = env; let _c = can_pause; let _l = limit;
    return JIT_DONE_BAIL;
}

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
