// Script only: numbers, strings, objects, closures, regular expressions, a class.
function sieve(n) { const s = new Uint8Array(n + 1); let c = 0; for (let i = 2; i <= n; i++) { if (s[i]) continue; c++; for (let j = i * i; j <= n; j += i) s[j] = 1; } return c; }
function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
class Vec { constructor(x, y) { this.x = x; this.y = y; } add(o) { return new Vec(this.x + o.x, this.y + o.y); } }
function vectors(n) { let v = new Vec(0, 0); const d = new Vec(1, 2); for (let i = 0; i < n; i++) v = v.add(d); return v.x + v.y; }
class Shape { area() { return 0; } }
class Square extends Shape { constructor(s) { super(); this.s = s; } area() { return this.s * this.s; } }
function shapes(n) { let a = 0; for (let i = 0; i < n; i++) a += new Square(i).area(); return a; }
function wordCounts(n) { const m = new Map(); const text = 'one two three two one two '.repeat(n); for (const w of text.match(/\w+/g)) m.set(w, (m.get(w) ?? 0) + 1); return m.get('two'); }
function sorted(n) { const a = Array.from({length: n}, (_, i) => ({k: (i * 7919) % n})); a.sort((x, y) => x.k - y.k); return a[5].k; }
function spread(n) { let o = {}; for (let i = 0; i < n; i++) o = {...o, ['k' + i % 20]: i}; return Object.keys(o).length; }
function template(n) { const parts = []; for (let i = 0; i < n; i++) parts.push(`<li class="${i % 2 ? 'odd' : 'even'}">${i}</li>`); return parts.join('').length; }
async function awaits(n) { let s = 0; for (let i = 0; i < n; i++) s += await i; return s; }
const results = [sieve(300000), fib(24), vectors(50000), shapes(20000), wordCounts(5000), sorted(20000), spread(5000), template(20000)];
window.ready = awaits(5000).then(s => results.concat(s));
