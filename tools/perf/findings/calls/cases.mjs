// Cases for repro.mjs. The functions run in the page and can't see this file.
const text = n => 'let total = price * (count + 12) - "a b" ; // sum\n'.repeat(n);
const fields = k => Function('i', `return new (class { constructor(i) {${Array.from({ length: k }, (_, j) => `this.f${j}=i;`).join('')}} get() { return this.f0; } })(i)`);
const literal = k => Function('n', `let s = 0; for (let i = 0; i < n; i++) { const o = {${Array.from({ length: k }, (_, j) => `p${j}: i`).join()}}; s += o.p1; } return s;`);
const choose = k => Function('n', `function f(x) { switch (x) {${Array.from({ length: k }, (_, j) => `case ${j * 3}: return ${j};`).join('')} default: return -1; } } let s = 0; for (let i = 0; i < n; i++) s += f(i % ${k} * 3); return s;`);

// A small tokenizer and parser: functions that call each other, as most programs are made.
const parser = src => {
  const input = { src, at: 0, depth: 0 }, node = (type, a, b) => ({ type, a, b });
  function space(p) { while (p.at < p.src.length && (p.src[p.at] === ' ' || p.src[p.at] === '\n')) p.at++; }
  function digit(c) { return c >= '0' && c <= '9'; }
  function letter(c) { return c >= 'a' && c <= 'z'; }
  function atom(p) {
    space(p);
    const from = p.at, c = p.src[p.at];
    if (c === '(') { p.at++; p.depth++; const inner = sum(p); space(p); p.at++; p.depth--; return inner; }
    if (digit(c)) { while (digit(p.src[p.at])) p.at++; return node('number', from, p.at); }
    while (letter(p.src[p.at])) p.at++;
    return node('name', from, p.at);
  }
  function product(p) { let left = atom(p); for (space(p); p.src[p.at] === '*'; space(p)) { p.at++; left = node('*', left, atom(p)); } return left; }
  function sum(p) { let left = product(p); for (space(p); p.src[p.at] === '+'; space(p)) { p.at++; left = node('+', left, product(p)); } return left; }
  const tree = sum(input);
  function count(t) { return t.type === '+' || t.type === '*' ? count(t.a) + count(t.b) + 1 : 1; }
  return count(tree);
};
const formula = n => Array.from({ length: n }, (_, i) => `(ab${'c'.repeat(i % 5)} + ${i}) * x`).join(' + ');
const code = (f, args) => `(${f})(${args})`;

export const cases = {
  parser: { sizes: [1000, 2000, 4000], setup: `n => (${formula})(n)`, run: parser },
  recursion: { sizes: [500, 1000, 2000], // a list walked by recursion, 20 times; reads one property that isn't there
    setup: n => { let list = null; for (let i = 0; i < n; i++) list = { next: list, name: 'item' + i }; return list; },
    run: list => { const size = item => item === null ? 0 : size(item.next) + (item.hidden ? 0 : item.name.charCodeAt(0)); let s = 0; for (let i = 0; i < 20; i++) s += size(list); return s; } },
  'loop-builtins': { sizes: [50000, 100000, 200000], // one loop, each turn calls a method of a string
    setup: n => 'abcdefghij'.repeat(n / 10),
    run: t => { let s = 0; for (let i = 0; i < t.length; i++) s += t.charCodeAt(i); return s; } },
  'math-calls': { sizes: [25000, 50000, 100000],
    run: (_, n) => { let s = 0; for (let i = 0; i < n; i++) s += Math.max(i, 5) + Math.floor(i / 3) + Math.abs(-i); return s; } },
  'parser-changed-builtin': { sizes: [1000, 2000, 4000], // the same parser after `Math.random = ...`
    setup: `n => { const old = Math.random; Math.random = () => old(); return (${formula})(n); }`, run: parser },
  'char-codes': { sizes: [2000, 4000, 8000], // a scanner in functions, so not one hot loop
    setup: code(text => n => text(n), text),
    run: src => {
      const list = [];
      const word = (s, i) => { while (s.charCodeAt(i) > 96) i++; return i; };
      const next = (s, i) => { const c = s.charCodeAt(i); return c > 96 && c < 123 ? word(s, i) : i + 1; };
      let n = 0; for (let i = 0; i < src.length; i = next(src, i)) { n++; list[0] = i; } return n; } },
  closures: { sizes: [25000, 50000, 100000], // plain interpreted code: makes a closure, so never compiled
    run: (_, n) => {
      const mix = (a, b) => { const twice = () => a * 2; let x = a, y = b; if (x > y) { const t = x; x = y; y = t; } x = x * 3 + y; y = y - x / 2; if (y < 0) y = -y; return x > y ? x - y + b : y - x + a; };
      let s = 0; for (let i = 0; i < n; i++) s = mix(s % 1000, i); return s; } },
  'regex-words': { sizes: [1000, 2000, 4000], // patterns in the manner of syntax highlighters
    setup: code(text => n => text(n), text),
    run: src => { let n = 0;
      for (const re of [/(^|[^.]|\.\.\.\s*)\b(?:const|let|return|function|class)\b/g, /(?!\s)[a-z][a-z0-9]*(?=\s*\()/gi, /(?<!\w)"(?:\\.|[^"\\\n])*"/g, /\/\/.*$/gm, /(^|[^\w$])(?:0x[\da-f]+|\d+(?:\.\d+)?)/gi])
        for (const m of src.matchAll(re)) n += m[0].length;
      return n; } },
  ...Object.fromEntries([4, 12, 24].map(k => [`method-${k}-fields`, { sizes: [100000, 200000, 400000],
    setup: `() => { const make = (${fields})(${k}); return Array.from({ length: 64 }, (_, i) => make(i)); }`,
    run: (list, n) => { const get = i => list[i & 63].get(); let s = 0; for (let i = 0; i < n; i++) s += get(i); return s; } }])),
  ...Object.fromEntries([16, 32].map(k => [`literal-${k}`, { sizes: [5000, 10000, 20000], setup: `() => (${literal})(${k})`, run: (f, n) => f(n) }])),
  ...Object.fromEntries([8, 32, 128].map(k => [`switch-${k}`, { sizes: [12500, 25000, 50000], setup: `() => (${choose})(${k})`, run: (f, n) => f(n) }])),
  'typed-bytes': { sizes: [50000, 100000, 200000], setup: n => new Uint8Array(n),
    run: (a, n) => { let s = 0; for (let i = 0; i < n; i++) { a[i] = (a[i] + i * 7) & 255; s += a[i]; } return s; } },
  'typed-floats': { sizes: [50000, 100000, 200000], setup: n => new Float64Array(n),
    run: (a, n) => { for (let i = 1; i < n; i++) a[i] = a[i - 1] * 0.5 + i; return a[n - 1]; } },
};
