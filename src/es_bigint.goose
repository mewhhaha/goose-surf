// BigInt. The low bit of a value's r tells how it is stored. If it is set, the
// number is r >> 1. If not, r >> 1 is a place in es.bigs. Every number of up to
// 31 bits is stored the first way, so equal small numbers have equal bits. Two
// places can hold the same number: compare with big_eq.
// Arithmetic on more than 64 bits unpacks into 32-bit limbs, least first:
// operands in es.ba and es.bb, results in es.bc (and remainders in es.bd).
import es_core;
import binary;

const MIX_ERROR = "Cannot mix BigInt and other types, use explicit conversions";
const BIG_SIZE_ERROR = "Maximum BigInt size exceeded";
const BIG_MAX_BITS: i64 = 1073741824;

fn v_big(a: i64) -> Val { return Val { k: VK_BIG, r: a as i32, n: 0.0 }; }
// n has to be small enough for the first way.
fn big_small(n: i64) -> i64 { return n * 2 + 1; }
const BIG_ZERO: i64 = 1;
const BIG_ONE: i64 = 3;
const BIG_MINUS_ONE: i64 = -1;
fn big_neg(es: const Es&, a: i64) -> bool { return if (a & 1) != 0 { a < 0 } else { es.bigs[a >> 1].len < 0 }; }
fn big_zero(es: const Es&, a: i64) -> bool { return a == BIG_ZERO; }
fn big_eq(es: const Es&, a: i64, b: i64) -> bool {
    if a == b { return true; }
    if ((a | b) & 1) != 0 { return false; }
    let x = es.bigs[a >> 1];
    let y = es.bigs[b >> 1];
    if x.len != y.len { return false; }
    let n = big_len(x);
    if n <= 2 { return x.mag == y.mag; }
    let i = x.mag as! i64;
    let j = y.mag as! i64;
    return es.big_limbs[i..i + n] == es.big_limbs[j..j + n];
}
// The magnitude, the sign, and whether the magnitude fits.
fn big_short(es: const Es&, a: i64) -> u64, bool, bool {
    if (a & 1) != 0 { let v = a >> 1; return abs(v) as! u64, v < 0, true; }
    let x = es.bigs[a >> 1];
    return x.mag, x.len < 0, big_len(x) <= 2;
}
fn big_trim(v: u32[>..]&) {
    var n = v.len;
    while n > 0 && v[n - 1] == 0 { n -= 1; }
    v.resize(n);
}
fn big_load(es: Es&, a: i64, second: bool) {
    let m, _, fits = big_short(es, a);
    if second { es.bb.clear(); } else { es.ba.clear(); }
    if fits {
        if second { big_push_u64(es.bb, m); } else { big_push_u64(es.ba, m); }
        return;
    }
    let at = m as! i64;
    let n = big_len(es.bigs[a >> 1]);
    if second { es.bb.append(es.big_limbs[at..at + n]); } else { es.ba.append(es.big_limbs[at..at + n]); }
}
fn big_push_u64(v: u32[>..]&, m: u64) {
    if m == 0 { return; }
    v.push(m as! u32);
    if (m >> 32) != 0 { v.push((m >> 32) as! u32); }
}
// A place for a number, a free one first.
fn big_place(es: Es&, mag: u64, len: i64) -> i64 {
    let big = Big { mag: mag, len: len as i32, epoch: es.gc_epoch };
    if es.big_free >= 0 {
        let id = es.big_free;
        es.big_free = (es.bigs[id].mag as! i64) - 1;
        es.big_holes -= 1;
        es.bigs[id] = big;
        return id;
    }
    es.bigs.push(big);
    return es.bigs.len - 1;
}
fn big_of_mag(es: Es&, m: u64, neg: bool) -> Val {
    if m < 1073741824 { let v = m as! i64; return v_big(big_small(if neg { -v } else { v })); }
    let n: i64 = if (m >> 32) != 0 { 2 } else { 1 };
    return v_big(big_place(es, m, if neg { -n } else { n }) * 2);
}
fn big_of_i64(es: Es&, v: i64) -> Val { return big_of_mag(es, if v < 0 { 0 - (v as! u64) } else { v as! u64 }, v < 0); }
// The value with magnitude es.bc.
fn big_store(es: Es&, neg: bool) -> Val {
    big_trim(es.bc);
    let n = es.bc.len;
    if n <= 2 {
        var m: u64 = 0;
        if n > 0 { m = es.bc[0]; }
        if n > 1 { m = m | ((es.bc[1] as u64) << 32); }
        return big_of_mag(es, m, neg);
    }
    let at = es.big_limbs.len + 1;
    let id = big_place(es, at as! u64, if neg { -n } else { n });
    // The collector finds the owner of these limbs in front of them.
    es.big_limbs.push(id as! u32);
    es.big_limbs.append(es.bc[..]);
    return v_big(id * 2);
}
fn big_cmp_mag(es: const Es&) -> i64 {
    if es.ba.len != es.bb.len { if es.ba.len < es.bb.len { return -1; } return 1; }
    var i = es.ba.len - 1;
    while i >= 0 {
        if es.ba[i] != es.bb[i] { if es.ba[i] < es.bb[i] { return -1; } return 1; }
        i -= 1;
    }
    return 0;
}
fn big_add_mag(es: Es&) {
    es.bc.clear();
    var carry: u64 = 0;
    for i in max(es.ba.len, es.bb.len) {
        if i < es.ba.len { carry += es.ba[i]; }
        if i < es.bb.len { carry += es.bb[i]; }
        es.bc.push(carry as! u32);
        carry = carry >> 32;
    }
    if carry > 0 { es.bc.push(carry as! u32); }
}
// es.ba - es.bb, or the other way round; the first must not be smaller.
fn big_sub_mag(es: Es&, swap: bool) {
    es.bc.clear();
    var borrow: i64 = 0;
    for i in max(es.ba.len, es.bb.len) {
        var x: i64 = 0;
        var y: i64 = 0;
        if i < es.ba.len { x = es.ba[i]; }
        if i < es.bb.len { y = es.bb[i]; }
        if swap { let t = x; x = y; y = t; }
        let d = x - y - borrow;
        borrow = if d < 0 { 1 } else { 0 };
        es.bc.push(d as! u32);
    }
}
fn big_compare(es: Es&, a: i64, b: i64) -> i64 {
    if a == b { return 0; }
    let x, na, ok = big_short(es, a);
    let y, nb, ok2 = big_short(es, b);
    if na != nb { if na { return -1; } return 1; }
    var c: i64 = 0;
    if ok && ok2 { c = if x < y { -1 } else if x > y { 1 } else { 0 }; }
    else {
        big_load(es, a, false);
        big_load(es, b, true);
        c = big_cmp_mag(es);
    }
    if na { return -c; }
    return c;
}
fn big_add(es: Es&, a: i64, b: i64, minus: bool) -> Val {
    if (a & b & 1) != 0 { return big_of_i64(es, if minus { (a >> 1) - (b >> 1) } else { (a >> 1) + (b >> 1) }); }
    let x, na, ok = big_short(es, a);
    let y, nb0, ok2 = big_short(es, b);
    let nb = nb0 != minus;
    if ok && ok2 {
        if na != nb { return if x >= y { big_of_mag(es, x - y, na) } else { big_of_mag(es, y - x, nb) }; }
        if y <= ~x { return big_of_mag(es, x + y, na); }
    }
    big_load(es, a, false);
    big_load(es, b, true);
    if na == nb { big_add_mag(es); return big_store(es, na); }
    let swap = big_cmp_mag(es) < 0;
    big_sub_mag(es, swap);
    if swap { return big_store(es, nb); }
    return big_store(es, na);
}
fn big_negate(es: Es&, a: i64) -> Val { return big_add(es, BIG_ZERO, a, true); }
fn big_not(es: Es&, a: i64) -> Val { return big_add(es, BIG_MINUS_ONE, a, true); }
fn big_mul_limbs(a: const u32[:], b: const u32[:], out: u32[:]) {
    for i in a.len {
        var carry: u64 = 0;
        let x: u64 = a[i];
        let row = out[i..i + b.len];
        for j in b.len {
            let t = x * (b[j] as u64) + row[j] + carry;
            row[j] = t as! u32;
            carry = t >> 32;
        }
        out[i + b.len] = carry as! u32;
    }
}
fn big_mul(es: Es&, a: i64, b: i64) -> Val {
    // up to 60 bits
    if (a & b & 1) != 0 { return big_of_i64(es, (a >> 1) * (b >> 1)); }
    let x, na, ok = big_short(es, a);
    let y, nb, ok2 = big_short(es, b);
    if ok && ok2 && clz(x) + clz(y) >= 64 { return big_of_mag(es, x * y, na != nb); }
    big_load(es, a, false);
    big_load(es, b, true);
    es.bc.clear();
    es.bc.resize(es.ba.len + es.bb.len, 0);
    big_mul_limbs(es.ba[..], es.bb[..], es.bc[..]);
    return big_store(es, na != nb);
}
// v / d in place; answers the remainder.
fn big_div_small(v: u32[:], d: u64) -> u64 {
    var r: u64 = 0;
    var i = v.len - 1;
    while i >= 0 {
        let t = (r << 32) | v[i];
        v[i] = (t / d) as! u32;
        r = t % d;
        i -= 1;
    }
    return r;
}
// Knuth's algorithm D. The divisor `by` has two limbs or more, and its top bit
// is set. The remainder stays in the lower limbs of `rest`.
fn big_div_long(rest: u32[:], by: const u32[:], out: u32[:]) {
    let n = by.len;
    let first: u64 = by[n - 1];
    let second: u64 = by[n - 2];
    var j = out.len - 1;
    while j >= 0 {
        let row = rest[j..j + n + 1];
        let top = ((row[n] as u64) << 32) | row[n - 1];
        var q = top / first;
        var r = top - q * first;
        while q > 0xFFFFFFFF || q * second > ((r << 32) | row[n - 2]) {
            q -= 1;
            r += first;
            if r > 0xFFFFFFFF { break; }
        }
        var carry: u64 = 0;
        for i in n {
            let p = q * (by[i] as u64) + carry;
            let t = (row[i] as u64) - (p & 0xFFFFFFFF);
            row[i] = t as! u32;
            carry = (p >> 32) + (t >> 63);
        }
        if carry > row[n] {
            // one too many: give a divisor back
            q -= 1;
            carry = 0;
            for i in n {
                carry += (row[i] as u64) + by[i];
                row[i] = carry as! u32;
                carry = carry >> 32;
            }
        }
        out[j] = q as! u32;
        j -= 1;
    }
}
// es.ba / es.bb: the quotient to es.bc, the remainder to es.bd.
fn big_div_mag(es: Es&) {
    es.bc.clear();
    es.bd.clear();
    let n = es.bb.len;
    es.bd.append(es.ba[..]);
    if es.ba.len < n { return; }
    if n == 1 {
        let r = big_div_small(es.bd[..], es.bb[0]);
        es.bc.append(es.bd[..]);
        es.bd.clear();
        big_push_u64(es.bd, r);
        return;
    }
    // shift so the divisor's top limb is large
    let shift = clz(es.bb[n - 1]) - 32;
    es.bd.push(0);
    if shift > 0 { big_up(es.bd[..], shift); big_up(es.bb[..], shift); }
    es.bc.resize(es.ba.len - n + 1, 0);
    big_div_long(es.bd[..], es.bb[..], es.bc[..]);
    es.bd.resize(n);
    if shift > 0 { big_down(es.bd[..], shift); }
}
// Shifts within the limbs, by 1 to 31 bits.
fn big_up(v: u32[:], bits: i64) {
    var c: u64 = 0;
    for i in v.len {
        let t = ((v[i] as u64) << (bits as! u64)) | c;
        v[i] = t as! u32;
        c = t >> 32;
    }
}
fn big_down(v: u32[:], bits: i64) {
    var c: u64 = 0;
    var i = v.len - 1;
    while i >= 0 {
        let t = (c << 32) | v[i];
        c = v[i];
        v[i] = ((t >> (bits as! u64)) & 0xFFFFFFFF) as! u32;
        i -= 1;
    }
}
// Truncating division; the divisor must not be zero.
fn big_div(es: Es&, a: i64, b: i64, rest: bool) -> Val {
    let x, na, ok = big_short(es, a);
    let y, nb, ok2 = big_short(es, b);
    if ok && ok2 {
        if rest { return big_of_mag(es, x % y, na); }
        return big_of_mag(es, x / y, na != nb);
    }
    big_load(es, a, false);
    big_load(es, b, true);
    if big_cmp_mag(es) < 0 { return v_big(if rest { a } else { BIG_ZERO }); }
    big_div_mag(es);
    if rest {
        es.bc.clear();
        es.bc.append(es.bd[..]);
        return big_store(es, na);
    }
    return big_store(es, na != nb);
}
fn big_bit_len(es: const Es&, a: i64) -> i64 {
    let m, _, fits = big_short(es, a);
    if fits { return 64 - clz(m); }
    let n = big_len(es.bigs[a >> 1]);
    return n * 32 + 32 - clz(es.big_limbs[(m as! i64) + n - 1]);
}
// a * 2^n, rounding down when n is negative.
fn big_shift(es: Es&, a: i64, n: i64) -> Val {
    if n == 0 || a == BIG_ZERO { return v_big(a); }
    let m, neg, fits = big_short(es, a);
    if n > 0 {
        if fits && n < clz(m) { return big_of_mag(es, m << (n as! u64), neg); }
        big_load(es, a, false);
        es.bc.clear();
        es.bc.resize(n / 32, 0);
        es.bc.append(es.ba[..]);
        es.bc.push(0);
        if n % 32 != 0 { big_up(es.bc[n / 32..], n % 32); }
        return big_store(es, neg);
    }
    let by = -n;
    if by >= big_bit_len(es, a) { return v_big(if neg { BIG_MINUS_ONE } else { BIG_ZERO }); }
    if fits {
        let q = m >> (by as! u64);
        return big_of_mag(es, if neg && (q << (by as! u64)) != m { q + 1 } else { q }, neg);
    }
    big_load(es, a, false);
    let skip = by / 32;
    var up = false;
    if neg {
        for i in skip { if es.ba[i] != 0 { up = true; break; } }
        if ((es.ba[skip] as u64) & (((1 as u64) << ((by % 32) as! u64)) - 1)) != 0 { up = true; }
    }
    es.bc.clear();
    es.bc.append(es.ba[skip..]);
    if by % 32 != 0 { big_down(es.bc[..], by % 32); }
    if up { big_increment(es.bc); }
    return big_store(es, neg);
}
fn big_increment(v: u32[>..]&) {
    for i in v.len {
        if v[i] != 0xFFFFFFFF { v[i] += 1; return; }
        v[i] = 0;
    }
    v.push(1);
}
// Two's complement in n limbs.
fn big_twos(v: u32[>..]&, n: i64, neg: bool) {
    v.resize(n, 0);
    if !neg { return; }
    var carry: u64 = 1;
    for i in n {
        carry += (v[i] ^ 0xFFFFFFFF) as u64;
        v[i] = carry as! u32;
        carry = carry >> 32;
    }
}
// op: 0 and, 1 or, 2 xor.
fn big_bits(es: Es&, op: i64, a: i64, b: i64) -> Val {
    let x, na, ok = big_short(es, a);
    let y, nb, ok2 = big_short(es, b);
    if ok && ok2 && (!na && !nb || ((x | y) >> 63) == 0) {
        let u = if na { 0 - x } else { x };
        let w = if nb { 0 - y } else { y };
        let r = if op == 0 { u & w } else if op == 1 { u | w } else { u ^ w };
        let neg = if op == 0 { na && nb } else if op == 1 { na || nb } else { na != nb };
        return big_of_mag(es, if neg { 0 - r } else { r }, neg);
    }
    big_load(es, a, false);
    big_load(es, b, true);
    let n = max(es.ba.len, es.bb.len) + 1;
    big_twos(es.ba, n, na);
    big_twos(es.bb, n, nb);
    es.bc.clear();
    for i in n {
        let p = es.ba[i];
        let q = es.bb[i];
        es.bc.push(if op == 0 { p & q } else if op == 1 { p | q } else { p ^ q });
    }
    let neg = es.bc[n - 1] >= 0x80000000;
    big_twos(es.bc, n, neg);
    return big_store(es, neg);
}
// a modulo 2^bits, as unsigned or signed. False when that is too large.
fn big_wrap(es: Es&, a: i64, bits: i64, signed: bool) -> Val, bool {
    if bits == 0 { return v_big(BIG_ZERO), true; }
    if bits <= 64 {
        let gone = (64 - bits) as! u64;
        let u = (big_to_u64(es, a) << gone) >> gone;
        if signed && (u >> ((bits - 1) as! u64)) != 0 { return big_of_mag(es, ((0 - u) << gone) >> gone, true), true; }
        return big_of_mag(es, u, false), true;
    }
    let neg = big_neg(es, a);
    if signed || !neg { if big_bit_len(es, a) <= (if signed { bits - 1 } else { bits }) { return v_big(a), true; } }
    if bits > BIG_MAX_BITS { return v_undef(), false; }
    big_load(es, a, false);
    es.bc.clear();
    es.bc.append(es.ba[..]);
    let n = (bits + 31) / 32;
    big_twos(es.bc, n, neg);
    let gone = n * 32 - bits;
    es.bc[n - 1] = ((((es.bc[n - 1] as u64) << (gone as! u64)) & 0xFFFFFFFF) >> (gone as! u64)) as! u32;
    if !signed || ((es.bc[n - 1] as u64) >> ((31 - gone) as! u64)) == 0 { return big_store(es, false), true; }
    big_twos(es.bc, n, true);
    es.bc[n - 1] = ((((es.bc[n - 1] as u64) << (gone as! u64)) & 0xFFFFFFFF) >> (gone as! u64)) as! u32;
    return big_store(es, true), true;
}
// The limbs of a whole number that is not negative.
fn big_num_limbs(v: f64, out: u32[>..]&) {
    out.clear();
    if v < 9007199254740992.0 { big_push_u64(out, (v as! i64) as! u64); return; }
    let u = binary::bits_of_f64(v);
    let up = ((u >> 52) as! i64) - 1075;
    out.resize(up / 32, 0);
    let m = (u & 0xFFFFFFFFFFFFF) | 0x10000000000000;
    out.push(m as! u32);
    out.push((m >> 32) as! u32);
    out.push(0);
    if up % 32 != 0 { big_up(out[up / 32..], up % 32); }
    big_trim(out);
}
fn big_of_num(es: Es&, x: f64) -> Val {
    let v = abs(x);
    if v < 9007199254740992.0 { return big_of_i64(es, x as! i64); }
    big_num_limbs(v, es.bc);
    return big_store(es, x < 0.0);
}
fn big_of_u64(es: Es&, u: u64, signed: bool) -> Val {
    let neg = signed && (u >> 63) != 0;
    return big_of_mag(es, if neg { 0 - u } else { u }, neg);
}
// The low 64 bits.
fn big_to_u64(es: const Es&, a: i64) -> u64 {
    var m, neg, fits = big_short(es, a);
    if !fits { let at = m as! i64; m = (es.big_limbs[at] as u64) | ((es.big_limbs[at + 1] as u64) << 32); }
    return if neg { 0 - m } else { m };
}
fn big_to_num(es: const Es&, a: i64) -> f64 {
    let m, neg, fits = big_short(es, a);
    var v = 0.0;
    if fits { v = m as f64; }
    else {
        let bits = big_bit_len(es, a);
        if bits > 1024 { v = 1.0 / 0.0; }
        else {
            // The top 64 bits. A last bit stands for all that are set below
            // them, so that the conversion rounds the right way.
            let at = m as! i64;
            let n = big_len(es.bigs[a >> 1]);
            let up = (n * 32 - bits) as! u64;
            let low = es.big_limbs[at + n - 3] as u64;
            var top = (((es.big_limbs[at + n - 1] as u64) << 32) | es.big_limbs[at + n - 2]) << up;
            top = top | ((low << up) >> 32);
            var rest = ((low << up) & 0xFFFFFFFF) != 0;
            for i in n - 3 { if es.big_limbs[at + i] != 0 { rest = true; break; } }
            if rest { top = top | 1; }
            v = (top as f64) * binary::f64_of_bits(((1023 + bits - 64) as! u64) << 52);
        }
    }
    return if neg { -v } else { v };
}
// Whether there is room for its digits, which take as much as two units each first.
fn big_text_fits(es: Es&, a: i64, radix: i64) -> bool {
    let bits = if a == BIG_ZERO { 0 } else { big_bit_len(es, a) };
    if bits < 1048576 { return true; }
    // twelve digits hold a little more than this many bits
    var twelve: u64 = 1;
    for _ in 0..12 { twelve = twelve * (radix as! u64); }
    return text_fits(es, bits * 12 / (63 - clz(twelve)) * 3);
}
fn big_text(es: Es&, a: i64, radix: i64) -> i64 {
    if a == BIG_ZERO { return atom(es, "0"); }
    let m0, neg, fits = big_short(es, a);
    let by = radix as! u64;
    let shift: i64 = if (radix & (radix - 1)) == 0 { ctz(by) } else { 0 };
    // digits, least first, several at a time
    es.bd.clear();
    if fits {
        var m = m0;
        while m > 0 { es.bd.push((m % by) as! u32); m = m / by; }
    } else if shift > 0 {
        let at = m0 as! i64;
        let n = big_len(es.bigs[a >> 1]);
        for i in (big_bit_len(es, a) + shift - 1) / shift {
            let bit = i * shift;
            var t = es.big_limbs[at + bit / 32] as u64;
            if bit / 32 + 1 < n { t = t | ((es.big_limbs[at + bit / 32 + 1] as u64) << 32); }
            es.bd.push(((t >> ((bit % 32) as! u64)) & (by - 1)) as! u32);
        }
    } else {
        big_load(es, a, false);
        var chunk = by;
        var per: i64 = 1;
        while chunk * by <= 0xFFFFFFFF { chunk = chunk * by; per += 1; }
        while es.ba.len > 0 {
            var r = big_div_small(es.ba[..], chunk);
            big_trim(es.ba);
            for _ in per {
                if es.ba.len == 0 && r == 0 { break; }
                es.bd.push((r % by) as! u32);
                r = r / by;
            }
        }
    }
    let u0 = es.units.len;
    if neg { es.units.push('-'); }
    var i = es.bd.len - 1;
    while i >= 0 {
        let d = es.bd[i] as i64;
        if d < 10 { es.units.push((48 + d) as! u16); } else { es.units.push((87 + d) as! u16); }
        i -= 1;
    }
    return js_tail(es, u0);
}
fn big_digit(c: i64) -> i64 {
    if c >= '0' && c <= '9' { return c - '0'; }
    if (c | 32) >= 'a' && (c | 32) <= 'f' { return (c | 32) - 'a' + 10; }
    return 99;
}
// StringToBigInt; false when the text is not one.
fn big_parse(es: Es&, s: i64) -> i64, bool {
    let st = es.strs[s];
    var i = st.start;
    var e = st.start + st.len;
    while i < e && big_space(es.units[i] as i64) { i += 1; }
    while e > i && big_space(es.units[e - 1] as i64) { e -= 1; }
    var neg = false;
    var radix: i64 = 10;
    if i < e && (es.units[i] as i64 == '-' || es.units[i] as i64 == '+') {
        neg = es.units[i] as i64 == '-';
        i += 1;
        if i >= e { return 0, false; }
    } else if e - i > 2 && es.units[i] as i64 == '0' {
        let c = (es.units[i + 1] as i64) | 32;
        if c == 'x' { radix = 16; } else if c == 'o' { radix = 8; } else if c == 'b' { radix = 2; }
        if radix != 10 { i += 2; }
    }
    for k in i..e { if big_digit(es.units[k] as i64) >= radix { return 0, false; } }
    es.bc.clear();
    if radix != 10 {
        // every digit has bits of its own, the last one the lowest
        let shift = ctz(radix as! u64);
        es.bc.resize(((e - i) * shift + 31) / 32, 0);
        var bit: i64 = 0;
        while e > i {
            e -= 1;
            let d = (big_digit(es.units[e] as i64) as! u64) << ((bit % 32) as! u64);
            let at = bit / 32;
            es.bc[at] = es.bc[at] | (d as! u32);
            if (d >> 32) != 0 { es.bc[at + 1] = es.bc[at + 1] | ((d >> 32) as! u32); }
            bit += shift;
        }
    }
    while i < e {
        var by: u64 = 1;
        var carry: u64 = 0;
        for _ in min(9, e - i) {
            carry = carry * 10 + (big_digit(es.units[i] as i64) as! u64);
            by = by * 10;
            i += 1;
        }
        for k in es.bc.len { let t = (es.bc[k] as u64) * by + carry; es.bc[k] = t as! u32; carry = t >> 32; }
        if carry > 0 { es.bc.push(carry as! u32); }
    }
    let v = big_store(es, neg);
    return v.r, true;
}
fn big_space(c: i64) -> bool { return c == 32 || (c >= 9 && c <= 13) || c == 160 || c == 0xFEFF || c == 0x2000 + 0x28 || c == 0x2000 + 0x29; }
// a against a number: -1, 0, 1, or 2 when they do not compare.
fn big_vs_num(es: Es&, a: i64, x: f64) -> i64 {
    if x != x { return 2; }
    if x - x != 0.0 { if x > 0.0 { return -1; } return 1; }
    let f = floor(x);
    let neg = big_neg(es, a);
    if neg != (f < 0.0) { if neg { return -1; } return 1; }
    big_load(es, a, false);
    big_num_limbs(abs(f), es.bb);
    var c = big_cmp_mag(es);
    if neg { c = -c; }
    if c == 0 && x > f { return -1; }
    return c;
}
