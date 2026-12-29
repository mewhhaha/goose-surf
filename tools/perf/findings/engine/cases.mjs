// Cases for repro.mjs. The functions run in the page and can't see this file.
export const cases = {
  'lazy-regex': { sizes: [1000, 2000, 4000], // comments of 10 characters
    setup: n => '/* a */ b;'.repeat(n),
    run: s => s.replace(/\/\*[\s\S]*?\*\//g, '') },
  'map-evict': { sizes: [12500, 25000, 50000], // a cache of 100 entries that drops its oldest
    run: (_, n) => { const m = new Map(); for (let i = 0; i < n; i++) { m.set(i, i); if (m.size > 100) m.delete(m.keys().next().value); } } },
  exits: { sizes: [100000, 200000, 400000],
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s += Math.sin(i); return s; } },
  'exits-none': { sizes: [100000, 200000, 400000], // a built-in that compiled code handles itself
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s += Math.floor(i / 3); return s; } },
  'intl-price': { sizes: [250, 500, 1000],
    run: async (_, n) => { globalThis.k = (globalThis.k ?? 0) + n; for (let i = 0; i < n; i++) (k + i + 0.25).toLocaleString('en-US', { style: 'currency', currency: 'USD' }); } },
  'intl-date': { sizes: [250, 500, 1000],
    run: async (_, n) => { globalThis.k = (globalThis.k ?? 0) + n; for (let i = 0; i < n; i++) new Date(1.6e12 + (k + i) * 864e5).toLocaleDateString('en-US'); } },
  'derived-class': { sizes: [10000, 20000, 40000],
    setup: () => { class A { constructor(x) { this.x = x; } } return class B extends A { constructor(x) { super(x); this.y = 1; } }; },
    run: (B, n) => { let s = 0; for (let i = 0; i < n; i++) s += new B(i).x; return s; } },
  'base-class': { sizes: [10000, 20000, 40000],
    setup: () => class B { constructor(x) { this.x = x; this.y = 1; } },
    run: (B, n) => { let s = 0; for (let i = 0; i < n; i++) s += new B(i).x; return s; } },
  'async-loop': { sizes: [250000, 500000, 1000000], // an ordinary loop in an async function
    run: async (_, n) => { let h = 0; for (let i = 0; i < n; i++) h = (h * 31 + i) | 0; return h; } },
  'plain-loop': { sizes: [250000, 500000, 1000000],
    run: (_, n) => { let h = 0; for (let i = 0; i < n; i++) h = (h * 31 + i) | 0; return h; } },
  'class-inside-loop': { sizes: [250000, 500000, 1000000], // the loop's function also makes a class
    run: (_, n) => { class A {} let h = 0; for (let i = 0; i < n; i++) h = (h * 31 + i) | 0; return [h, A]; } },
  generator: { sizes: [25000, 50000, 100000],
    run: (_, n) => { function* g() { for (let i = 0; i < n; i++) yield i; } let s = 0; for (const x of g()) s += x; return s; } },
  'template-number': { sizes: [50000, 100000, 200000],
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s += `a${i & 255}b`.length; return s; } },
  'concat-number': { sizes: [50000, 100000, 200000], // the same text, quick
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s += ('a' + (i & 255) + 'b').length; return s; } },
  'unary-plus': { sizes: [50000, 100000, 200000],
    run: (_, n) => { const t = ['12', '13']; let s = 0; for (let i = 0; i < n; i++) s += +t[i & 1]; return s; } },
  'from-char-code': { sizes: [50000, 100000, 200000],
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s += String.fromCharCode(97 + (i & 15)).length; return s; } },
  'delete-last': { sizes: [4000, 8000, 16000], // add and remove one key, 5,000 times, in an object of n keys
    setup: n => { const o = {}; for (let i = 0; i < n; i++) o['k' + i] = i; return o; },
    run: o => { for (let i = 0; i < 5000; i++) { o.last = 1; delete o.last; } } },
  splice: { sizes: [2000, 4000, 8000],
    setup: n => Array.from({ length: n }, (_, i) => i),
    run: (a, n) => { for (let i = 0; i < n; i++) { a.splice(i >> 1, 1); a.push(i); } } },
  shift: { sizes: [10000, 20000, 40000],
    setup: n => Array.from({ length: n }, (_, i) => i),
    run: a => { let s = 0; while (a.length) s += a.shift(); return s; } },
  bigint: { sizes: [5000, 10000, 20000], // 255 bit numbers, as in elliptic curves
    run: (_, n) => { const p = 2n ** 255n - 19n; let x = 12345678901234567890n; for (let i = 0; i < n; i++) x = (x * x + 3n) % p; return x; } },
  bigint64: { sizes: [12500, 25000, 50000], // FNV-1a with 64 bits
    run: (_, n) => { let h = 0xcbf29ce484222325n; for (let i = 0; i < n; i++) h = BigInt.asUintN(64, (h ^ BigInt(i & 255)) * 0x100000001b3n); return h; } },
  wasm: { sizes: [500000, 1000000, 2000000], // h = h * 31 + n in a loop
    setup: async () => (await WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 1, 127, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0,
      10, 30, 1, 28, 1, 1, 127, 3, 64, 32, 1, 65, 31, 108, 32, 0, 106, 33, 1, 32, 0, 65, 1, 107, 34, 0, 13, 0, 11, 32, 1, 11]))).instance.exports.f,
    run: (f, n) => f(n) },
  'gc-arrays': { sizes: [750000, 1500000, 3000000],
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) { const k = { a: i, b: [i] }; s += k.b[0]; } return s; } },
  'gc-objects': { sizes: [750000, 1500000, 3000000], // the same without the array
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) { const k = { a: i, b: i }; s += k.b; } return s; } },
  dataview: { sizes: [10000, 20000, 40000],
    run: (_, n) => { const d = new DataView(new ArrayBuffer(1000)); let s = 0; for (let i = 0; i < n; i++) { d.setUint32(i % 200 * 4, i, true); s += d.getUint32(i % 200 * 4, true); } return s; } },
  base64: { sizes: [50000, 100000, 200000], // characters
    setup: n => 'QUJD'.repeat(n / 4), run: s => Uint8Array.fromBase64(s) },
  random: { sizes: [16384, 32768, 65536], // bytes
    setup: n => new Uint8Array(n), run: a => crypto.getRandomValues(a) },
  // The interpreter, one kind of work each.
  'op-add': { sizes: [500000, 1000000, 2000000],
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + i) | 0; return s; } },
  'op-float': { sizes: [500000, 1000000, 2000000],
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s = s + 0.5; return s; } },
  'op-prop': { sizes: [500000, 1000000, 2000000],
    run: (_, n) => { const o = { a: 1, b: 2, c: 0 }; for (let i = 0; i < n; i++) o.c = o.c + o.b; return o.c; } },
  'op-call': { sizes: [250000, 500000, 1000000],
    run: (_, n) => { const f = (a, b) => { const c = a + b; return c; }; let s = 0; for (let i = 0; i < n; i++) s = f(s, 1); return s; } },
  'op-elem': { sizes: [500000, 1000000, 2000000],
    setup: () => Array.from({ length: 256 }, (_, i) => i),
    run: (a, n) => { let s = 0; for (let i = 0; i < n; i++) s += a[i & 255]; return s; } },
  'op-closure': { sizes: [500000, 1000000, 2000000], // the counter lives in an outer function
    run: (_, n) => { let s = 0; const f = () => { for (let i = 0; i < n; i++) s = s + 1; }; f(); return s; } },
};
