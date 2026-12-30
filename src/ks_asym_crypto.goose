namespace ks_asym_crypto;
import std;
import json;
import binary;
import ks_sha;

// Little-endian radix 2^32. Two spare words for RSA key construction.
// The active width is fixed by the modulus throughout a field operation.
struct Nat { w: u32[514] = [0; 514] }
// The same for curves, whose numbers have 521 bits at most.
struct Short { w: u32[18] = [0; 18] }
struct Field<T> { m: T, n: i64, inv: u32, one: T, rr: T }

fn small<T>(x: u32) -> T {
    var a = T {};
    a.w[0] = x;
    return a;
}
fn decode<T>(b: const u8[:], little: bool = false) -> T {
    var a = T {};
    for i in b.len {
        var j = b.len-1-i;
        if little { j = i; }
        a.w[i/4] |= (b[j] as u32) << (8*(i%4));
    }
    return a;
}
fn encode<T>(a: T, b: u8[:], little: bool = false) {
    for i in b.len {
        var j = b.len-1-i;
        if little { j = i; }
        b[j] = (a.w[i/4] >> (8*(i%4))) as! u8;
    }
}
fn hex(s: const u8[:]) -> Short {
    var a = Short {};
    for i in s.len {
        let c = s[s.len-1-i];
        var v: u32 = c - '0';
        if c >= 'a' { v = c - 'a' + 10; }
        a.w[i/8] |= v << (4*(i%8));
    }
    return a;
}
fn size<T>(a: T) -> i64 {
    var n = a.w.len;
    while n > 0 && a.w[n-1] == 0 { n -= 1; }
    return n;
}
fn bits<T>(a: T) -> i64 {
    let n = size(a);
    if n == 0 { return 0; }
    return 32*(n-1) + 64 - clz(a.w[n-1]);
}
fn bit<T>(a: const T&, i: i64) -> u32 { return (a.w[i/32] >> (i%32)) & 1; }
fn eq<T>(a: T, b: T, n: i64) -> bool {
    var diff: u32 = 0;
    for i in n { diff |= a.w[i] ^ b.w[i]; }
    return diff == 0;
}
fn lt<T>(a: T, b: T) -> bool {
    let n = max(size(a), size(b));
    for j in n {
        let i = n-1-j;
        if a.w[i] != b.w[i] { return a.w[i] < b.w[i]; }
    }
    return false;
}
fn choose<T>(a: T&, b: const T&, flag: u32, n: i64) {
    let mask: u32 = 0 - flag;
    for i in n { a.w[i] ^= (a.w[i] ^ b.w[i]) & mask; }
}
fn minus<T>(a: T&, b: T, n: i64) -> u32 {
    var borrow: u64 = 0;
    for i in n {
        let v = (a.w[i] as u64) - b.w[i] - borrow;
        a.w[i] = v as! u32;
        borrow = v >> 63;
    }
    return borrow as! u32;
}
fn plus<T>(a: T&, b: T, n: i64, mask: u32 = 0xffffffff) -> u32 {
    var carry: u64 = 0;
    for i in n {
        let v = carry + a.w[i] + (b.w[i] & mask);
        a.w[i] = v as! u32;
        carry = v >> 32;
    }
    return carry as! u32;
}
fn reduce_once<T>(a: T&, m: const T&, n: i64, hi: u32) {
    let borrow = minus(a,m,n);
    let _ = plus(a,m,n,hi-borrow);
}
fn add<T>(f: const Field<T>&, a: T, b: T) -> T {
    var r = a;
    let carry = plus(r,b,f.n);
    reduce_once(r,f.m,f.n,carry);
    return r;
}
fn sub<T>(f: const Field<T>&, a: T, b: T) -> T {
    var r = a;
    let borrow = minus(r,b,f.n);
    let _ = plus(r,f.m,f.n,0-borrow);
    return r;
}
fn shift_in<T>(a: T&, m: const T&, n: i64, low: u32) {
    var carry = low;
    for i in n {
        let word = a.w[i];
        a.w[i] = (word << 1) | carry;
        carry = word >> 31;
    }
    reduce_once(a,m,n,carry);
}
fn residue<T>(a: T, m: T, width: i64 = 0) -> T {
    var r = T {};
    let n = size(m);
    var len = width;
    if len == 0 { len = bits(a); }
    for j in len { shift_in(r,m,n,bit(a,len-1-j)); }
    return r;
}
fn right<T>(a: T&, n: i64) {
    var carry: u32 = 0;
    for j in n {
        let i = n-1-j;
        let v = a.w[i];
        a.w[i] = (v >> 1) | carry;
        carry = v << 31;
    }
}
fn field<T>(m: T) -> Field<T> {
    var inv: u32 = 1;
    for _ in 5 { inv *= 2 - m.w[0]*inv; }
    let n = size(m);
    var r = small<T>(1);
    for _ in n*32 { shift_in(r,m,n,0); }
    let one = r;
    for _ in n*32 { shift_in(r,m,n,0); }
    return Field<T> { m, n, 0-inv, one, r };
}

// Montgomery multiplication. Cancel one low word per pass, carrying
// the product and the multiple of the modulus independently.
fn mul<T>(f: const Field<T>&, a: T, b: T) -> T {
    var t = T {};
    var high: u64 = 0;
    let n = f.n;
    for i in n {
        let x: u64 = a.w[i];
        var c = x*b.w[0] + t.w[0];
        let q: u64 = (c as! u32) * f.inv;
        var d = q*f.m.w[0] + (c as! u32);
        for j in 1..n {
            c = x*b.w[j] + t.w[j] + (c >> 32);
            d = q*f.m.w[j] + (c as! u32) + (d >> 32);
            t.w[j-1] = d as! u32;
        }
        let top = high + (c >> 32) + (d >> 32);
        t.w[n-1] = top as! u32;
        high = top >> 32;
    }
    reduce_once(t,f.m,n,high as! u32);
    return t;
}
fn sq<T>(f: const Field<T>&, a: T) -> T { return mul(f,a,a); }
fn enter<T>(f: const Field<T>&, a: T) -> T { return mul(f,a,f.rr); }
fn leave<T>(f: const Field<T>&, a: T) -> T { return mul(f,a,small<T>(1)); }

// Four-bit windows. Private exponents scan the whole table at each step.
fn power<T>(f: const Field<T>&, x: T, e: T, secret: bool = false) -> T {
    var table: T[16] = [T {}; 16];
    table[0] = f.one;
    table[1] = x;
    for i in 2..16 { table[i] = mul(f,table[i-1],x); }
    var r = f.one;
    var count = f.n*8;
    if !secret { count = (bits(e)+3)/4; }
    for j in count {
        let i = count-1-j;
        for _ in 4 { r = sq(f,r); }
        let k = (e.w[i/8] >> (4*(i%8))) & 15;
        if secret {
            var v = T {};
            for l in 16 {
                let diff = (l as u32) ^ k;
                choose(v,table[l],(diff-1) >> 31,f.n);
            }
            r = mul(f,r,v);
        } else if k != 0 { r = mul(f,r,table[k]); }
    }
    return r;
}
fn inverse<T>(f: const Field<T>&, a: T) -> T {
    var e = f.m;
    let _ = minus(e,small<T>(2),f.n);
    return power(f,a,e);
}
// Whether a secret is zero, and whether it is from 1 to m-1. Both look at every
// word: size and lt stop at the first one that decides, and even a few known
// bits of many nonces give away the key that signed with them.
fn none<T>(a: T) -> bool {
    var any: u32 = 0;
    for v in a.w { any |= v; }
    return any == 0;
}
fn scalar<T>(x: T, m: T) -> bool {
    var rest = x;
    let below = minus(rest,m,x.w.len);
    return !none(x) && below != 0;
}
fn random_scalar<T>(m: T) -> T {
    let k = bits(m);
    let n = (k+7)/8;
    var raw: u8[2048] = [0; 2048];
    loop {
        if !ks_sha::random_bytes(raw[..n]) { return T {}; }
        raw[0] &= 255 >> (8*n-k);
        let x = decode<T>(raw[..n]);
        if scalar(x,m) { return x; }
    }
}

// A secret b comes with the number of words to go through.
fn product(a: Nat, b: Nat, words: i64 = 0) -> Nat {
    var r = Nat {};
    let na = size(a);
    let nb = if words == 0 { size(b) } else { words };
    for i in na {
        var carry: u64 = 0;
        for j in nb {
            let v = (a.w[i] as u64)*b.w[j] + carry + r.w[i+j];
            r.w[i+j] = v as! u32;
            carry = v >> 32;
        }
        r.w[i+nb] = carry as! u32;
    }
    return r;
}
fn mod_word(a: const Nat&, n: i64, v: u32) -> u32 {
    var r: u64 = 0;
    for i in n { r = ((r << 32) | a.w[n-1-i]) % v; }
    return r as! u32;
}
fn predecessor<T>(a: T) -> T {
    var x = a;
    let _ = minus(x,small<T>(1),size(a));
    return x;
}

// For the two supported prime public exponents, choose k so that
// (k*phi + 1)/e is integral. No division by a large integer is needed.
fn private_exponent(phi: Nat, e: u32) -> Nat {
    let v = mod_word(phi,size(phi),e);
    var k: u32 = 1;
    while ((k as u64)*v + 1) % e != 0 { k += 1; }
    var d = product(phi,small<Nat>(k));
    let n = size(d);
    let _ = plus(d,small<Nat>(1),n+1);
    var r: u64 = 0;
    for i in n+1 {
        let w = (r << 32) | d.w[n-i];
        d.w[n-i] = (w / e) as! u32;
        r = w % e;
    }
    return d;
}

fn probable_prime(x: Nat) -> bool {
    let f = field(x);
    let neg = sub(f,Nat {},f.one);
    var odd = predecessor(x);
    var s = 0;
    while (odd.w[0] & 1) == 0 { right(odd,f.n); s += 1; }
    // Independent Miller-Rabin witnesses, excluding 0, 1 and -1.
    let bound = predecessor(x);
    for _ in 64 {
        var base = random_scalar<Nat>(bound);
        if size(base) == 0 { return false; }
        while eq(base,small<Nat>(1),f.n) {
            base = random_scalar<Nat>(bound);
            if size(base) == 0 { return false; }
        }
        var y = power(f,enter(f,base),odd);
        if eq(y,f.one,f.n) { continue; }
        for j in 1..s {
            if eq(y,neg,f.n) { break; }
            y = sq(f,y);
        }
        if !eq(y,neg,f.n) { return false; }
    }
    return true;
}

// Sieve a fresh random interval of odd candidates. Setting the two high
// bits guarantees the requested bit length of the product.
fn prime(len: i64, e: u32, sieve: const u8[:]) -> Nat {
    var buf: u8[1024] = [0; 1024];
    let bytes = (len+7)/8;
    let words = (len+31)/32;
    loop {
        if !ks_sha::random_bytes(buf[..bytes]) { return Nat {}; }
        buf[0] &= 255 >> (8*bytes-len);
        buf[0] |= 192 >> (8*bytes-len);
        buf[bytes-1] |= 1;
        let start = decode<Nat>(buf[..bytes]);
        var composite: u8[8192] = [0; 8192];
        for p in 3..sieve.len {
            if (p & 1) == 0 || sieve[p] != 0 { continue; }
            var i = p - mod_word(start,words,p as u32);
            if i == p { i = 0; }
            if (i & 1) != 0 { i += p; }
            i /= 2;
            while i < composite.len { composite[i] = 1; i += p; }
        }
        for i in composite.len {
            if composite[i] != 0 { continue; }
            var x = start;
            let _ = plus(x,small<Nat>((2*i) as u32),words+1);
            if bits(x) != len { break; }
            if mod_word(x,words,e) != 1 && probable_prime(x) { return x; }
        }
    }
}

struct Rsa { parts: Nat[8] = [Nat {}; 8] }

fn generate_rsa(len: i64, e: u32, key: Rsa&) -> bool {
    if len < 512 || len > 16384 || len%8 != 0 || (e != 3 && e != 65537) { return false; }
    var sieve: u8[262144] = [0; 262144];
    for i in 2..512 {
        if sieve[i] != 0 { continue; }
        var j = i*i;
        while j < sieve.len { sieve[j] = 1; j += i; }
    }
    let p = prime(len/2,e,sieve[..]);
    let q = prime(len/2,e,sieve[..]);
    if size(p) == 0 || size(q) == 0 || eq(p,q,size(p)) { return false; }
    let pm = predecessor(p);
    let qm = predecessor(q);
    let f = field(p);
    let qi = leave(f,power(f,enter(f,residue(q,p)),predecessor(pm),true));
    let d = private_exponent(product(pm,qm),e);
    key.parts = [product(p,q),small<Nat>(e),d,p,q,residue(d,pm),residue(d,qm),qi];
    return true;
}


// NIST curves use Jacobian (X/Z²,Y/Z³) coordinates, with Z=0 at infinity.
struct Point { x: Short, y: Short, z: Short }
struct Curve { f: Field<Short>, order: Field<Short>, b: Short, g: Point, width: i64 }

fn curve(id: i64) -> Curve {
    var p = Short {}; var b = Short {}; var n = Short {};
    var x = Short {}; var y = Short {};
    if id == 256 {
        p = hex("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
        b = hex("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
        n = hex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
        x = hex("6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296");
        y = hex("4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5");
    } else if id == 384 {
        p = hex("fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffeffffffff0000000000000000ffffffff");
        b = hex("b3312fa7e23ee7e4988e056be3f82d19181d9c6efe8141120314088f5013875ac656398d8a2ed19d2a85c8edd3ec2aef");
        n = hex("ffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973");
        x = hex("aa87ca22be8b05378eb1c71ef320ad746e1d3b628ba79b9859f741e082542a385502f25dbf55296c3a545e3872760ab7");
        y = hex("3617de4a96262c6f5d9e98bf9292dc29f8f41dbd289a147ce9da3113b5f0b8c00a60b1ce1d7e819d7a431d7c90ea0e5f");
    } else {
        p.w[..16].fill(0xffffffff); p.w[16] = 511;
        b = hex("51953eb9618e1c9a1f929a21a0b68540eea2da725b99b315f3b8b489918ef109e156193951ec7e937b1652c0bd3bb1bf073573df883d2c34f1ef451fd46b503f00");
        n = hex("1fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409");
        x = hex("c6858e06b70404e9cd9e3ecb662395b4429c648139053fb521f828af606b4d3dbaa14b5e77efe75928fe1dc127a2ffa8de3348b3c1856a429bf97e7e31c2e5bd66");
        y = hex("11839296a789a3bc0045c8a5fb42c7d1bd998f54449579b446817afbd17273e662c97ee72995ef42640c550b9013fad0761353c7086a272c24088be94769fd16650");
    }
    let f = field(p);
    let g = Point { enter(f,x), enter(f,y), f.one };
    return Curve { f,field(n),enter(f,b),g,(id+7)/8 };
}
fn twice(f: const Field<Short>&, x: Short) -> Short { return add(f,x,x); }
fn triple(f: const Field<Short>&, x: Short) -> Short { return add(f,twice(f,x),x); }
fn affine(f: const Field<Short>&, p: Point) -> Point {
    if eq(p.z,Short {},f.n) { return p; }
    let inv = inverse(f,p.z);
    let zz = sq(f,inv);
    return Point { mul(f,p.x,zz), mul(f,p.y,mul(f,zz,inv)), f.one };
}
fn dbl(f: const Field<Short>&, p: Point) -> Point {
    let zz = sq(f,p.z);
    let yy = sq(f,p.y);
    let m = triple(f,mul(f,sub(f,p.x,zz),add(f,p.x,zz)));
    let s = twice(f,twice(f,mul(f,p.x,yy)));
    let x = sub(f,sq(f,m),twice(f,s));
    let y = sub(f,mul(f,m,sub(f,s,x)),twice(f,twice(f,twice(f,sq(f,yy)))));
    return Point { x,y,twice(f,mul(f,p.y,p.z)) };
}
fn pick_point(p: Point&, q: const Point&, k: u32, n: i64) {
    choose(p.x,q.x,k,n); choose(p.y,q.y,k,n); choose(p.z,q.z,k,n);
}
fn sum(f: const Field<Short>&, p: Point, q: Point) -> Point {
    let pp = sq(f,p.z);
    let qq = sq(f,q.z);
    let u = mul(f,p.x,qq);
    let s = mul(f,p.y,mul(f,qq,q.z));
    let h = sub(f,mul(f,q.x,pp),u);
    let r = sub(f,mul(f,q.y,mul(f,pp,p.z)),s);
    let hh = sq(f,h);
    let hhh = mul(f,h,hh);
    let v = mul(f,u,hh);
    let x = sub(f,sub(f,sq(f,r),hhh),twice(f,v));
    let y = sub(f,mul(f,r,sub(f,v,x)),mul(f,s,hhh));
    var out = Point { x,y,mul(f,mul(f,p.z,q.z),h) };
    let same = (eq(h,Short {},f.n) as u32) & (eq(r,Short {},f.n) as u32);
    let doubled = dbl(f,p);
    pick_point(out,doubled,same,f.n);
    pick_point(out,q,eq(p.z,Short {},f.n) as u32,f.n);
    pick_point(out,p,eq(q.z,Short {},f.n) as u32,f.n);
    return out;
}
// Four-bit windows. Every step doubles, reads the whole table and adds.
fn ec_mul(f: const Field<Short>&, p: Point, k: Short) -> Point {
    let zero = Point { Short {},Short {},Short {} };
    var table: Point[16] = [zero; 16];
    for i in 1..16 { table[i] = sum(f,table[i-1],p); }
    var r = zero;
    for j in f.n*8 {
        let i = f.n*8-1-j;
        for _ in 4 { r = dbl(f,r); }
        let digit = (k.w[i/8] >> (4*(i%8))) & 15;
        var q = zero;
        for l in 16 {
            let diff = (l as u32) ^ digit;
            pick_point(q,table[l],(diff-1) >> 31,f.n);
        }
        r = sum(f,r,q);
    }
    return affine(f,r);
}

fn read_point(c: const Curve&, raw: const u8[:], out: Point&) -> bool {
    let w = c.width;
    if raw.len < w+1 { return false; }
    let f = c.f;
    let u = decode<Short>(raw[1..w+1]);
    if !lt(u,f.m) { return false; }
    let x = enter(f,u);
    let rhs = add(f,sub(f,mul(f,sq(f,x),x),triple(f,x)),c.b);
    var y = Short {};
    if raw[0] == 4 && raw.len == 2*w+1 {
        let v = decode<Short>(raw[w+1..]);
        if !lt(v,f.m) { return false; }
        y = enter(f,v);
    } else if (raw[0] == 2 || raw[0] == 3) && raw.len == w+1 {
        // p = 3 mod 4, so a square root is rhs^((p+1)/4).
        var e = f.m;
        right(e,f.n); right(e,f.n);
        let _ = plus(e,small<Short>(1),f.n);
        y = power(f,rhs,e);
        if (leave(f,y).w[0] & 1) != (raw[0] & 1) { y = sub(f,Short {},y); }
    } else { return false; }
    if !eq(sq(f,y),rhs,f.n) { return false; }
    out = Point { x,y,f.one };
    return true;
}
fn write_point(c: const Curve&, p: Point, dst: u8[:]) {
    dst[0] = 4;
    encode(leave(c.f,p.x),dst[1..1+c.width]);
    encode(leave(c.f,p.y),dst[1+c.width..]);
}
fn ecdsa(c: const Curve&, p: Point, d: Short, digest: const u8[:], verify: bool, sig: u8[>..]&) -> bool {
    let w = c.width;
    let f = c.order;
    let h = enter(f,residue(decode<Short>(digest[..min(digest.len,w)]),f.m));
    if verify {
        if sig.len != 2*w { return false; }
        let r = decode<Short>(sig[..w]); let s = decode<Short>(sig[w..]);
        if !scalar(r,f.m) || !scalar(s,f.m) { return false; }
        let inv = inverse(f,enter(f,s));
        let a = ec_mul(c.f,c.g,leave(f,mul(f,h,inv)));
        let b = ec_mul(c.f,p,leave(f,mul(f,enter(f,r),inv)));
        let q = affine(c.f,sum(c.f,a,b));
        return size(q.z) > 0 && eq(residue(leave(c.f,q.x),f.m),r,f.n);
    }
    loop {
        let k = random_scalar<Short>(f.m);
        if none(k) { return false; }
        let q = ec_mul(c.f,c.g,k);
        let r = residue(leave(c.f,q.x),f.m,w*8);
        let z = add(f,h,mul(f,enter(f,d),enter(f,r)));
        let s = leave(f,mul(f,z,inverse(f,enter(f,k))));
        if size(r) == 0 || size(s) == 0 { continue; }
        sig.resize(2*w,0);
        encode(r,sig[..w]); encode(s,sig[w..]);
        return true;
    }
}


// RFC 7748 and RFC 8032 use the same prime, but different point encodings.
fn field25519() -> Field<Short> {
    return field(hex("7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffed"));
}
fn clamp(a: Short&) {
    a.w[0] &= 0xfffffff8;
    a.w[7] = (a.w[7] & 0x7fffffff) | 0x40000000;
}
fn cswap(a: Short&, b: Short&, k: u32) {
    for i in 8 {
        let v = (a.w[i]^b.w[i]) & (0-k);
        a.w[i] ^= v; b.w[i] ^= v;
    }
}
fn x25519(d: const u8[:], peer: Short, out: u8[:]) -> bool {
    let f = field25519();
    let a24 = enter(f,small<Short>(121665));
    var k = decode<Short>(d,true);
    clamp(k);
    var u = peer;
    u.w[7] &= 0x7fffffff;
    reduce_once(u,f.m,8,0);
    let x1 = enter(f,u);
    var x2 = f.one; var z2 = Short {};
    var x3 = x1; var z3 = f.one;
    var prev: u32 = 0;
    for j in 255 {
        let b = bit(k,254-j);
        cswap(x2,x3,b^prev); cswap(z2,z3,b^prev);
        prev = b;
        let a = add(f,x2,z2); let aa = sq(f,a);
        let v = sub(f,x2,z2); let vv = sq(f,v);
        let e = sub(f,aa,vv);
        let da = mul(f,sub(f,x3,z3),a);
        let cb = mul(f,add(f,x3,z3),v);
        x3 = sq(f,add(f,da,cb));
        z3 = mul(f,x1,sq(f,sub(f,da,cb)));
        x2 = mul(f,aa,vv);
        z2 = mul(f,e,add(f,aa,mul(f,a24,e)));
    }
    cswap(x2,x3,prev); cswap(z2,z3,prev);
    let secret = leave(f,mul(f,x2,inverse(f,z2)));
    encode(secret,out,true);
    return !eq(secret,Short {},8);
}

struct Edwards { f: Field<Short>, d: Short, order: Field<Short> }
struct Extended { x: Short, y: Short, z: Short, t: Short }

fn edwards() -> Edwards {
    let f = field25519();
    let d = enter(f,hex("52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3"));
    let order = field(hex("1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed"));
    return Edwards { f,d,order };
}
fn ed_base(f: const Field<Short>&) -> Extended {
    let x = enter(f,hex("216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51a"));
    let y = enter(f,hex("6666666666666666666666666666666666666666666666666666666666666658"));
    return Extended { x,y,f.one,mul(f,x,y) };
}
fn ed_add(c: const Edwards&, p: Extended, q: Extended) -> Extended {
    let f = c.f;
    let a = mul(f,sub(f,p.y,p.x),sub(f,q.y,q.x));
    let b = mul(f,add(f,p.y,p.x),add(f,q.y,q.x));
    let v = twice(f,mul(f,c.d,mul(f,p.t,q.t)));
    let w = twice(f,mul(f,p.z,q.z));
    let e = sub(f,b,a); let h = add(f,b,a);
    let l = sub(f,w,v); let g = add(f,w,v);
    return Extended { mul(f,e,l),mul(f,g,h),mul(f,l,g),mul(f,e,h) };
}
fn ed_mul(c: const Edwards&, p: Extended, k: Short) -> Extended {
    var r = Extended { Short {},c.f.one,c.f.one,Short {} };
    for j in 255 {
        r = ed_add(c,r,r);
        let s = ed_add(c,r,p);
        let b = bit(k,254-j);
        choose(r.x,s.x,b,8); choose(r.y,s.y,b,8);
        choose(r.z,s.z,b,8); choose(r.t,s.t,b,8);
    }
    return r;
}
fn ed_pack(f: const Field<Short>&, p: Extended, dst: u8[:]) {
    let z = inverse(f,p.z);
    encode(leave(f,mul(f,p.y,z)),dst,true);
    dst[31] |= ((leave(f,mul(f,p.x,z)).w[0] & 1) << 7) as! u8;
}
fn ed_unpack(c: const Edwards&, raw: const u8[:], p: Extended&) -> bool {
    let f = c.f;
    var v = decode<Short>(raw,true);
    let sign = v.w[7] >> 31;
    v.w[7] &= 0x7fffffff;
    if !lt(v,f.m) { return false; }
    let y = enter(f,v); let yy = sq(f,y);
    let xx = mul(f,sub(f,yy,f.one),inverse(f,add(f,f.one,mul(f,c.d,yy))));
    let e = hex("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe");
    var x = power(f,xx,e);
    if !eq(sq(f,x),xx,8) {
        let root = hex("2b8324804fc1df0b2b4d00993dfbd7a72f431806ad2fe478c4ee1b274a0ea0b0");
        x = mul(f,x,enter(f,root));
        if !eq(sq(f,x),xx,8) { return false; }
    }
    if (leave(f,x).w[0] & 1) != sign { x = sub(f,Short {},x); }
    p = Extended { x,y,f.one,mul(f,x,y) };
    var check = p;
    for _ in 3 { check = ed_add(c,check,check); }
    return !eq(check.y,check.z,8);
}
fn ed_secret(d: const u8[:], h: u8[64]&) -> Short {
    ks_sha::sha512(d,h);
    var a = decode<Short>(h[..32],true);
    clamp(a);
    return a;
}
fn ed_hash(c: const Edwards&, prefix: const u8[:], msg: const u8[:]) -> Short {
    var buf: u8[>..] = [];
    buf.append(prefix); buf.append(msg);
    var h: u8[64] = [0;64];
    ks_sha::sha512(buf[..],h);
    return residue(decode<Short>(h[..],true),c.order.m,512);
}
fn okp_public(id: i64, d: const u8[:], x: u8[:]) -> bool {
    if id == X25519 { return x25519(d,small<Short>(9),x); }
    let c = edwards();
    var h: u8[64] = [0;64];
    ed_pack(c.f,ed_mul(c,ed_base(c.f),ed_secret(d,h)),x);
    return true;
}
fn ed_signature(d: const u8[:], x: const u8[:], msg: const u8[:], verify: bool, sig: u8[>..]&) -> bool {
    let c = edwards();
    let base = ed_base(c.f);
    let f = c.order;
    var prefix: u8[64] = [0;64];
    prefix[32..].copy_from(x);
    if verify {
        if sig.len != 64 { return false; }
        let s = decode<Short>(sig[32..],true);
        var a = base; var r = base;
        if !lt(s,f.m) || !ed_unpack(c,x,a) || !ed_unpack(c,sig[..32],r) { return false; }
        prefix[..32].copy_from(sig[..32]);
        let k = ed_hash(c,prefix[..],msg);
        var actual: u8[32] = [0;32];
        var expected: u8[32] = [0;32];
        ed_pack(c.f,ed_mul(c,base,s),actual[..]);
        ed_pack(c.f,ed_add(c,r,ed_mul(c,a,k)),expected[..]);
        return ks_sha::equal_tag(actual[..],expected[..]);
    }
    var h: u8[64] = [0;64];
    let a = ed_secret(d,h);
    let r = ed_hash(c,h[32..],msg);
    ed_pack(c.f,ed_mul(c,base,r),prefix[..32]);
    let k = ed_hash(c,prefix[..],msg);
    let s = add(f,r,mul(f,enter(f,k),residue(a,f.m,255)));
    sig.resize(64,0);
    sig[..32].copy_from(prefix[..32]);
    encode(s,sig[32..],true);
    return true;
}


// The host stores public keys as SPKI and private keys as PKCS #8.
// Internal ids use the EC field size or the last RFC 8410 OID component.
const RSA: i64 = 1;
const X25519: i64 = 110;
const ED25519: i64 = 112;
const RSA_ALG: u8[13] = [6,9,42,134,72,134,247,13,1,1,1,5,0];
const EC_ALG: u8[9] = [6,7,42,134,72,206,61,2,1];
const P256_OID: u8[10] = [6,8,42,134,72,206,61,3,1,7];
const P384_OID: u8[7] = [6,5,43,129,4,0,34];
const P521_OID: u8[7] = [6,5,43,129,4,0,35];
const OKP_ALG: u8[4] = [6,3,43,101];

struct Key {
    id: i64 = 0,
    rsa: Rsa = Rsa {},
    point: u8[133] = [0;133],
    len: i64 = 0,
    d: u8[66] = [0;66],
    width: i64 = 0
}

fn text(obj: json::Node?, name: const u8[:]) -> const u8[:] {
    let v,_ = json::as_string(json::member(obj,name));
    return v;
}
fn curve_name(id: i64) -> const u8[:] {
    if id == 256 { return "P-256"; }
    if id == 384 { return "P-384"; }
    if id == 521 { return "P-521"; }
    if id == ED25519 { return "Ed25519"; }
    if id == X25519 { return "X25519"; }
    return "";
}
fn curve_oid(id: i64) -> const u8[:] {
    if id == 256 { return P256_OID[..]; }
    if id == 384 { return P384_OID[..]; }
    return P521_OID[..];
}
fn algorithm(a: const u8[:]) -> i64 {
    if a == RSA_ALG[..] { return RSA; }
    if a.len == 5 && a[..4] == OKP_ALG[..] && (a[4] == ED25519 || a[4] == X25519) { return a[4]; }
    if a.len > 9 && a[..9] == EC_ALG[..] {
        if a[9..] == P256_OID[..] { return 256; }
        if a[9..] == P384_OID[..] { return 384; }
        if a[9..] == P521_OID[..] { return 521; }
    }
    return 0;
}
fn rsa_name(i: i64) -> const u8[:] {
    if i == 0 { return "n"; }
    if i == 1 { return "e"; }
    if i == 2 { return "d"; }
    if i == 3 { return "p"; }
    if i == 4 { return "q"; }
    if i == 5 { return "dp"; }
    if i == 6 { return "dq"; }
    return "qi";
}
fn part_count(secret: bool) -> i64 {
    if secret { return 8; }
    return 2;
}

fn der(out: u8[>..]&, tag: u8, data: const u8[:]) {
    out.push(tag);
    if data.len >= 256 { out.push(130); out.push((data.len >> 8) as! u8); }
    else if data.len >= 128 { out.push(129); }
    out.push(data.len as! u8);
    out.append(data);
}
fn version(out: u8[>..]&, v: u8) {
    out.push(2); out.push(1); out.push(v);
}
fn write_der(k: const Key&, secret: bool, out: u8[>..]&) {
    var alg: u8[>..] = [];
    var body: u8[>..] = [];
    var data: u8[>..] = [];
    if secret { version(body,0); }
    else { data.push(0); }
    if k.id == RSA {
        alg.append(RSA_ALG[..]);
        var numbers: u8[>..] = [];
        if secret { version(numbers,0); }
        var buf: u8[2049] = [0;2049];
        for i in part_count(secret) {
            let b = bits(k.rsa.parts[i]);
            let len = b/8+1;
            encode(k.rsa.parts[i],buf[..len]);
            der(numbers,2,buf[..len]);
        }
        der(data,48,numbers[..]);
    } else {
        if k.id >= 256 { alg.append(EC_ALG[..]); alg.append(curve_oid(k.id)); }
        else { alg.append(OKP_ALG[..]); alg.push(k.id as u8); }
        if !secret { data.append(k.point[..k.len]); }
        else if k.id >= 256 {
            var ec: u8[>..] = [];
            version(ec,1);
            der(ec,4,k.d[..k.width]);
            var point: u8[>..] = [];
            point.push(0); point.append(k.point[..k.len]);
            var pub: u8[>..] = [];
            der(pub,3,point[..]);
            der(ec,161,pub[..]);
            der(data,48,ec[..]);
        } else { der(data,4,k.d[..32]); }
    }
    der(body,48,alg[..]);
    if secret { der(body,4,data[..]); }
    else { der(body,3,data[..]); }
    der(out,48,body[..]);
}

// Read only definite, minimally encoded lengths. A failed read poisons
// the cursor, so a malformed final field cannot look like the end.
fn take(src: const u8[:], pos: i64&, tag: u8) -> const u8[:] {
    var i = pos;
    pos = -1;
    if i < 0 || i+2 > src.len || src[i] != tag { return ""; }
    var n: i64 = src[i+1];
    i += 2;
    if n >= 128 {
        if n == 129 && i < src.len {
            n = src[i]; i += 1;
            if n < 128 { return ""; }
        } else if n == 130 && i+2 <= src.len {
            n = (src[i] as i64)*256 + src[i+1]; i += 2;
            if n < 256 { return ""; }
        } else { return ""; }
    }
    if n > src.len-i { return ""; }
    pos = i+n;
    return src[i..i+n];
}
fn single(src: const u8[:], tag: u8) -> const u8[:] {
    var i = 0;
    let data = take(src,i,tag);
    if i != src.len { return ""; }
    return data;
}
fn read_version(src: const u8[:], i: i64&, v: u8) -> bool {
    let b = take(src,i,2);
    return b.len == 1 && b[0] == v;
}
fn copy_point(k: Key&, raw: const u8[:]) -> bool {
    if raw.len == 0 || raw.len > k.point.len { return false; }
    k.len = raw.len;
    k.point[..k.len].copy_from(raw);
    return true;
}
fn read_der(src: const u8[:], secret: bool, k: Key&) -> bool {
    let body = single(src,48);
    var pos = 0;
    if secret && !read_version(body,pos,0) { return false; }
    k.id = algorithm(take(body,pos,48));
    if k.id == 0 { return false; }
    var tag: u8 = 3;
    if secret { tag = 4; }
    let raw = take(body,pos,tag);
    if pos != body.len || raw.len < 2 { return false; }
    var start = 0;
    if !secret {
        if raw[0] != 0 { return false; }
        start = 1;
    }
    let data = raw[start..];
    if k.id == RSA {
        let seq = single(data,48);
        var i = 0;
        if secret && !read_version(seq,i,0) { return false; }
        for j in part_count(secret) {
            let b = take(seq,i,2);
            if b.len < 1 || b.len > 2049 || b[0] >= 128 { return false; }
            if b[0] == 0 && (b.len == 1 || b[1] < 128) { return false; }
            k.rsa.parts[j] = decode<Nat>(b);
        }
        return i == seq.len;
    }
    if !secret { return copy_point(k,data); }
    if k.id < 256 {
        let seed = single(data,4);
        if seed.len != 32 { return false; }
        k.width = 32; k.d[..32].copy_from(seed);
        return true;
    }
    let seq = single(data,48);
    var i = 0;
    if !read_version(seq,i,1) { return false; }
    let d = take(seq,i,4);
    if d.len != (k.id+7)/8 { return false; }
    k.width = d.len; k.d[..k.width].copy_from(d);
    if i < seq.len && seq[i] == 160 {
        if take(seq,i,160) != curve_oid(k.id) { return false; }
    }
    if i < seq.len {
        let pub = single(take(seq,i,161),3);
        if pub.len < 2 || pub[0] != 0 || !copy_point(k,pub[1..]) { return false; }
    }
    return i == seq.len;
}


// RSA private imports must agree on both factors, CRT exponents and q^-1.
// Avoid an oversized intermediate even for deliberately unbalanced inputs.
fn inverse_pair(a: Nat, b: Nat, m: Nat) -> bool {
    let n = size(m);
    let x = residue(a,m);
    var r = Nat {};
    let count = bits(b);
    for j in count {
        shift_in(r,m,n,0);
        if bit(b,count-1-j) != 0 {
            let carry = plus(r,x,n);
            reduce_once(r,m,n,carry);
        }
    }
    return eq(r,small<Nat>(1),n);
}
fn rsa_valid(k: const Rsa&, secret: bool) -> bool {
    for i in part_count(secret) {
        let v = bits(k.parts[i]);
        if v < 1 || v > 16384 { return false; }
    }
    let n = k.parts[0]; let e = k.parts[1];
    if (n.w[0] & e.w[0] & 1) == 0 || bits(e) < 2 || !lt(e,n) { return false; }
    if !secret { return true; }
    let p = k.parts[3]; let q = k.parts[4];
    if (p.w[0] & q.w[0] & 1) == 0 || bits(p) < 2 || bits(q) < 2 ||
        size(p)+size(q) > 513 || !eq(product(p,q),n,514) { return false; }
    if !inverse_pair(k.parts[7],q,p) { return false; }
    for i in 2 {
        let m = predecessor(k.parts[3+i]);
        let dp = k.parts[5+i];
        if !eq(residue(k.parts[2],m),dp,514) || !inverse_pair(dp,e,m) { return false; }
    }
    return true;
}
fn rsa_public(k: const Rsa&, v: Nat) -> Nat {
    let f = field(k.parts[0]);
    return leave(f,power(f,enter(f,v),k.parts[1]));
}
// Blind each CRT input with a fresh r^e, then undo the factor r after
// exponentiation. The inverse exponent p-2 is private here too.
fn crt_exp(p: Nat, dp: Nat, e: Nat, x: Nat) -> Nat, bool {
    let f = field(p);
    let r = random_scalar<Nat>(p);
    if none(r) { return Nat {},false; }
    let factor = enter(f,r);
    let blinded = mul(f,enter(f,residue(x,p)),power(f,factor,e));
    let y = power(f,blinded,dp,true);
    let inv = power(f,factor,predecessor(predecessor(p)),true);
    return leave(f,mul(f,y,inv)),true;
}
fn rsa_apply(k: const Rsa&, encoded: u8[:], secret: bool) -> bool {
    let v = decode<Nat>(encoded);
    if !lt(v,k.parts[0]) { return false; }
    if !secret { encode(rsa_public(k,v),encoded); return true; }
    let p = k.parts[3]; let q = k.parts[4];
    let a,ok = crt_exp(p,k.parts[5],k.parts[1],v);
    let b,ready = crt_exp(q,k.parts[6],k.parts[1],v);
    if !ok || !ready { return false; }
    let f = field(p);
    let delta = sub(f,a,residue(b,p,size(q)*32));
    let h = mul(f,delta,enter(f,residue(k.parts[7],p,max(size(k.parts[7]),f.n)*32)));
    var r = product(q,h,f.n);
    let _ = plus(r,b,size(k.parts[0]));
    // Release a private result only after checking the public operation.
    if !eq(rsa_public(k,r),v,514) { return false; }
    encode(r,encoded);
    return true;
}
fn digest(bits: i64, data: const u8[:], out: u8[:]) {
    ks_sha::finish(ks_sha::initial(bits),0,data,out);
}
fn mask(bits: i64, seed: const u8[:], dst: u8[:]) {
    var buf: u8[>..] = [];
    buf.append(seed);
    var h: u8[64] = [0;64];
    var i = 0;
    var counter: u32 = 0;
    while i < dst.len {
        buf.resize(seed.len);
        binary::write_u32be(buf,counter);
        digest(bits,buf[..],h[..]);
        let count = min(ks_sha::width(bits),dst.len-i);
        for j in count { dst[i+j] ^= h[j]; }
        i += count; counter += 1;
    }
}
fn oaep(k: const Rsa&, bits: i64, label: const u8[:], input: const u8[:], decrypt: bool, out: u8[>..]&) -> bool {
    let n = (ks_asym_crypto::bits(k.parts[0])+7)/8;
    let h = ks_sha::width(bits);
    if n < 2*h+2 { return false; }
    var buf: u8[2048] = [0;2048];
    let seed = buf[1..h+1];
    let db = buf[h+1..n];
    if !decrypt {
        if input.len > n-2*h-2 || !ks_sha::random_bytes(seed) { return false; }
        digest(bits,label,db[..h]);
        db[db.len-input.len-1] = 1;
        db[db.len-input.len..].copy_from(input);
        mask(bits,seed,db);
        mask(bits,db,seed);
        if !rsa_apply(k,buf[..n],false) { return false; }
        out.append(buf[..n]);
        return true;
    }
    if input.len != n { return false; }
    buf[..n].copy_from(input);
    if !rsa_apply(k,buf[..n],true) { return false; }
    mask(bits,db,seed);
    mask(bits,seed,db);
    var expected: u8[64] = [0;64];
    digest(bits,label,expected[..]);
    var bad: u32 = buf[0];
    for i in h { bad |= db[i]^expected[i]; }
    var looking: u32 = 1;
    var offset = h;
    for i in h..db.len {
        let v: u32 = db[i];
        let zero = (v-1) >> 31;
        let one = ((v^1)-1) >> 31;
        bad |= looking & (1^zero^one);
        offset += looking;
        looking &= zero;
    }
    if (bad | looking) != 0 { return false; }
    out.append(db[offset..]);
    return true;
}
fn pkcs1(h: const u8[:], em: u8[:]) -> bool {
    var prefix = hex("3021300906052b0e03021a05000414");
    if h.len == 32 { prefix = hex("3031300d060960864801650304020105000420"); }
    if h.len == 48 { prefix = hex("3041300d060960864801650304020205000430"); }
    if h.len == 64 { prefix = hex("3051300d060960864801650304020305000440"); }
    let len = (bits(prefix)+7)/8;
    let off = em.len-h.len-len;
    if off < 11 { return false; }
    em[0] = 0; em[1] = 1;
    em[2..off-1].fill(255); em[off-1] = 0;
    encode(prefix,em[off..off+len]);
    em[off+len..].copy_from(h);
    return true;
}
fn pss(hash: i64, h: const u8[:], salt: i64, width: i64, encoded: u8[:], verify: bool) -> bool {
    let n = (width+7)/8;
    let len = n-h.len-1;
    if salt < 0 || salt >= len { return false; }
    let off = encoded.len-n;
    if off > 0 && encoded[0] != 0 { return false; }
    let em = encoded[off..];
    let db = em[..len];
    let tag = em[len..n-1];
    let keep: u8 = 255 >> (8*n-width);
    let padding = len-1-salt;
    if verify {
        if em[n-1] != 188 || (db[0] & ~keep) != 0 { return false; }
        mask(hash,tag,db);
        db[0] &= keep;
        for i in padding { if db[i] != 0 { return false; } }
        if db[padding] != 1 { return false; }
    } else {
        db[padding] = 1;
        if !ks_sha::random_bytes(db[padding+1..]) { return false; }
    }
    var buf: u8[>..] = [];
    buf.resize(8,0); buf.append(h); buf.append(db[padding+1..]);
    var expected: u8[64] = [0;64];
    digest(hash,buf[..],expected[..]);
    if verify { return ks_sha::equal_tag(tag,expected[..h.len]); }
    tag.copy_from(expected[..h.len]);
    mask(hash,tag,db);
    db[0] &= keep;
    em[n-1] = 188;
    return true;
}
fn rsa_signature(k: const Rsa&, obj: json::Node?, hash: i64, h: const u8[:], verify: bool, sig: u8[>..]&) -> bool {
    let width = bits(k.parts[0]);
    let n = (width+7)/8;
    if verify {
        if sig.len != n || !rsa_apply(k,sig[..],false) { return false; }
    } else { sig.resize(n,0); }
    let param = json::member(obj,"salt");
    if param {
        let salt,ok = json::as_i64(param);
        if !ok || !pss(hash,h,salt,width-1,sig[..],verify) { return false; }
    } else {
        var em: u8[2048] = [0;2048];
        if !pkcs1(h,em[..n]) { return false; }
        if verify { return ks_sha::equal_tag(sig[..],em[..n]); }
        sig[..].copy_from(em[..n]);
    }
    return verify || rsa_apply(k,sig[..],true);
}


fn read_parts(obj: json::Node?, secret: bool, k: Key&) -> bool {
    var raw: u8[>..] = [];
    if k.id == RSA {
        for i in part_count(secret) {
            raw.clear();
            if !ks_sha::field(obj,rsa_name(i),raw) || raw.len == 0 || raw.len > 2048 { return false; }
            k.rsa.parts[i] = decode<Nat>(raw[..]);
        }
        return true;
    }
    if secret {
        if !ks_sha::field(obj,"d",raw) || raw.len != k.width { return false; }
        k.d[..k.width].copy_from(raw[..]);
        raw.clear();
    }
    if k.id >= 256 {
        if !ks_sha::field(obj,"point",raw) { return false; }
    } else if !ks_sha::field(obj,"x",raw) || raw.len != 32 { return false; }
    return copy_point(k,raw[..]);
}
fn generate(obj: json::Node?, k: Key&) -> bool {
    if k.id == RSA {
        let len,ok = json::as_i64(json::member(obj,"bits"));
        var e: u8[>..] = [];
        if !ok || !ks_sha::field(obj,"e",e) || e.len > 4 { return false; }
        return generate_rsa(len,decode<Nat>(e[..]).w[0],k.rsa);
    }
    if k.id < 256 { return ks_sha::random_bytes(k.d[..32]); }
    let c = curve(k.id);
    let d = random_scalar<Short>(c.order.m);
    if none(d) { return false; }
    encode(d,k.d[..k.width]);
    return true;
}
// Canonicalize compressed points and check that any supplied public
// half belongs to the private key. RFC 8410 encodes only the seed.
fn normalize(k: Key&, secret: bool, importing: bool) -> bool {
    if k.id == RSA { return !importing || rsa_valid(k.rsa,secret); }
    var raw: u8[133] = [0;133];
    if k.id < 256 {
        if !secret { return k.len == 32; }
        if !okp_public(k.id,k.d[..32],raw[..32]) { return false; }
        if k.len > 0 && !ks_sha::equal_tag(k.point[..k.len],raw[..32]) { return false; }
        return copy_point(k,raw[..32]);
    }
    let c = curve(k.id);
    let n = 2*c.width+1;
    k.width = c.width;
    if k.len != 0 {
        var p = c.g;
        if !read_point(c,k.point[..k.len],p) { return false; }
        write_point(c,p,k.point[..n]);
        k.len = n;
    }
    if !secret { return k.len == n; }
    let d = decode<Short>(k.d[..c.width]);
    if !scalar(d,c.order.m) { return false; }
    write_point(c,ec_mul(c.f,c.g,d),raw[..n]);
    if k.len != 0 && !ks_sha::equal_tag(k.point[..n],raw[..n]) { return false; }
    return copy_point(k,raw[..n]);
}
fn put(out: u8[>..]&, name: const u8[:], v: const u8[:]) {
    if out.len > 1 { out.push(','); }
    out.push('"'); out.append(name); out.append("\":\"");
    ks_sha::b64_encode(v,out);
    out.push('"');
}
fn number(out: u8[>..]&, name: const u8[:], a: Nat) {
    var b: u8[2048] = [0;2048];
    let len = (bits(a)+7)/8;
    encode(a,b[..len]); put(out,name,b[..len]);
}
fn exported(k: const Key&, secret: bool, out: u8[>..]&) {
    if k.id == RSA {
        for i in part_count(secret) { number(out,rsa_name(i),k.rsa.parts[i]); }
        return;
    }
    if k.id < 256 { put(out,"x",k.point[..32]); }
    else {
        let w = (k.id+7)/8;
        put(out,"x",k.point[1..w+1]); put(out,"y",k.point[w+1..k.len]);
    }
    if secret { put(out,"d",k.d[..k.width]); }
}
fn describe(k: const Key&, made: bool, secret: bool, out: u8[>..]&) {
    if k.id == RSA {
        out.append("\"bits\":"); format_int(out,bits(k.rsa.parts[0]));
        number(out,"e",k.rsa.parts[1]);
    } else if k.id >= 256 {
        out.append("\"curve\":\""); out.append(curve_name(k.id)); out.push('"');
    }
    var data: u8[>..] = [];
    if made {
        write_der(k,false,data); put(out,"public",data[..]);
        data.clear();
        write_der(k,true,data); put(out,"private",data[..]);
    } else {
        write_der(k,secret,data); put(out,"key",data[..]);
    }
}
fn agree(k: const Key&, obj: json::Node?, out: u8[>..]&) -> bool {
    var b: u8[>..] = [];
    var peer = Key {};
    if !ks_sha::field(obj,"peer",b) || !read_der(b[..],false,peer) || peer.id != k.id { return false; }
    if k.id == X25519 && peer.len == 32 {
        out.resize(32,0);
        return x25519(k.d[..32],decode<Short>(peer.point[..32],true),out[..]);
    }
    if k.id < 256 { return false; }
    let c = curve(k.id);
    var p = c.g;
    if !read_point(c,peer.point[..peer.len],p) { return false; }
    let shared = ec_mul(c.f,p,decode<Short>(k.d[..k.width]));
    if size(shared.z) == 0 { return false; }
    out.resize(c.width,0);
    encode(leave(c.f,shared.x),out[..]);
    return true;
}
fn signature(k: const Key&, obj: json::Node?, hash: i64, data: const u8[:], verify: bool, sig: u8[>..]&) -> bool {
    if k.id == ED25519 { return ed_signature(k.d[..32],k.point[..32],data,verify,sig); }
    let h = ks_sha::width(hash);
    if h == 0 || k.id == X25519 { return false; }
    var buf: u8[64] = [0;64];
    digest(hash,data,buf[..]);
    if k.id == RSA { return rsa_signature(k.rsa,obj,hash,buf[..h],verify,sig); }
    let c = curve(k.id);
    var p = c.g;
    if verify && !read_point(c,k.point[..k.len],p) { return false; }
    return ecdsa(c,p,decode<Short>(k.d[..k.width]),buf[..h],verify,sig);
}
fn run(obj: json::Node?, raw: const u8[:], out: u8[>..]&) -> bool {
    let op = text(obj,"op");
    let kind = text(obj,"type");
    let made = op == "generate";
    let importing = op == "import";
    let priv,_ = json::as_bool(json::member(obj,"private"));
    let secret = made || priv;
    var k = Key {};
    if made || (importing && text(obj,"format") == "parts") {
        if kind == "RSA" { k.id = RSA; }
        else {
            let ids: i64[5] = [256,384,521,ED25519,X25519];
            for id in ids { if curve_name(id) == text(obj,"curve") { k.id = id; } }
            if k.id == 0 { return false; }
            k.width = 32;
            if k.id >= 256 { k.width = (k.id+7)/8; }
        }
        if made {
            if !generate(obj,k) { return false; }
        } else if !read_parts(obj,secret,k) { return false; }
    } else {
        var der_key: u8[>..] = [];
        if !ks_sha::field(obj,"key",der_key) || !read_der(der_key[..],secret,k) { return false; }
        if importing && kind != "RSA" && text(obj,"curve") != curve_name(k.id) { return false; }
    }
    if (k.id == RSA && kind != "RSA") || (k.id >= 256 && kind != "EC") ||
        ((k.id == X25519 || k.id == ED25519) && kind != "OKP") { return false; }
    var result: u8[>..] = [];
    if made || importing || op == "export" {
        if !normalize(k,secret,importing) { return false; }
        result.push('{');
        if op == "export" { exported(k,secret,result); }
        else { describe(k,made,secret,result); }
        result.push('}');
    } else if op == "derive" {
        if !secret || !agree(k,obj,result) { return false; }
    } else {
        let hash,_ = json::as_i64(json::member(obj,"bits"));
        var input: u8[>..] = [];
        if !ks_sha::input_of(obj,raw,input) { return false; }
        if op == "verify" || op == "sign" {
            let verify = op == "verify";
            if verify == secret { return false; }
            if verify && !ks_sha::field(obj,"sig",result) { return false; }
            if secret && k.id == ED25519 && !normalize(k,true,false) { return false; }
            let valid = signature(k,obj,hash,input[..],verify,result);
            if verify {
                if valid { out.append("yes"); } else { out.append("no"); }
                return true;
            }
            if !valid { return false; }
        } else if k.id == RSA && (op == "encrypt" || op == "decrypt") {
            var label: u8[>..] = [];
            if secret != (op == "decrypt") || ks_sha::width(hash) == 0 ||
                !ks_sha::field(obj,"label",label) || !oaep(k.rsa,hash,label[..],input[..],secret,result) { return false; }
        } else { return false; }
    }
    out.push('+');
    ks_sha::b64_encode(result[..],out);
    result[..].fill(0);
    return true;
}
