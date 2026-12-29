// The repros of leads.md. Each prints nanoseconds per operation, the median
// of 7 runs, so that it can run in any build and in Chromium too.
const el = document.createElement('div'); document.body.append(el);
const other = document.createElement('div'); document.body.append(other);
const x = document.createElement('canvas').getContext('2d');
class Base { constructor(v) { this.v = v; } }
class Shape {}
class Derived extends Shape { constructor(v) { super(); this.v = v; } }
class Implicit extends Base {}
function* counter(n) { for (let i = 0; i < n; i++) yield i; }
const objects = Array.from({length: 5000}, (_, i) => ({k: (i * 7919) % 5000}));
const text = 'one two three four '.repeat(1250);
const cases = {
  'performance.now()': n => { let t = 0; for (let i = 0; i < n; i++) t += performance.now(); return t; },
  'Date.now()': n => { let t = 0; for (let i = 0; i < n; i++) t += Date.now(); return t; },
  'new Base (no extends)': n => { let t = 0; for (let i = 0; i < n; i++) t += new Base(i).v; return t; },
  'new Derived (super())': n => { let t = 0; for (let i = 0; i < n; i++) t += new Derived(i).v; return t; },
  'new Implicit (no constructor)': n => { let t = 0; for (let i = 0; i < n; i++) t += new Implicit(i).v; return t; },
  'for-of over an array': n => { let t = 0; for (const o of objects) t += o.k; return t; },
  'for-of over a generator': n => { let t = 0; for (const v of counter(n)) t += v; return t; },
  'sort 5000, (a, b) => a.k - b.k': n => [...objects].sort((a, b) => a.k - b.k),
  'sort 5000 numbers, (a, b) => a - b': n => objects.map(o => o.k).sort((a, b) => a - b),
  'array spread of 5000': n => [...objects],
  'Array.from({length}, i => i)': n => Array.from({length: n}, (_, i) => i),
  'fill by push': n => { const a = []; for (let i = 0; i < n; i++) a.push(i); return a; },
  'text.match(/\\w+/g)': n => text.match(/\w+/g),
  'style.setProperty, one property': n => { for (let i = 0; i < n; i++) el.style.setProperty('opacity', i & 1 ? '0.5' : '1'); },
  'style.opacity =, one property': n => { for (let i = 0; i < n; i++) other.style.opacity = i & 1 ? '0.5' : '1'; },
  'style.setProperty, same value': n => { for (let i = 0; i < n; i++) el.style.setProperty('opacity', '1'); },
  'setAttribute("class"), new element': n => { const e = document.createElement('p'); for (let i = 0; i < n; i++) e.setAttribute('class', i & 1 ? 'b' : 'c'); },
  'setAttribute("class"), .style was read': n => { const e = document.createElement('p'); e.style; for (let i = 0; i < n; i++) e.setAttribute('class', i & 1 ? 'b' : 'c'); },
  'classList.toggle': n => { for (let i = 0; i < n; i++) other.classList.toggle('a'); },
  'fillStyle = 2 hex colors': n => { for (let i = 0; i < n; i++) x.fillStyle = i & 1 ? '#123456' : '#654321'; },
  'fillStyle = hsl(), always new': n => { for (let i = 0; i < n; i++) x.fillStyle = `hsl(${i % 360} 80% ${20 + i / 100 % 60}%)`; },
  'fillStyle = hsl(), 2 colors': n => { for (let i = 0; i < n; i++) x.fillStyle = i & 1 ? 'hsl(10 80% 50%)' : 'hsl(20 80% 50%)'; },
};
// One case under the profiler: --only-after --eval "lead('Date.now()', 5000)"
window.lead = (name, n) => { cases[name](n); };
// With `observe`, a MutationObserver watches the attributes of the whole document,
// as frameworks and extensions often do. Only the DOM cases are measured then.
window.observe = () => new MutationObserver(() => {}).observe(document, {attributes: true, subtree: true});
window.leads = observed => {
  const out = {};
  if (observed) observe();
  for (const [name, f] of Object.entries(cases)) {
    if (observed && !/^style|^class|^setA/.test(name)) continue;
    const n = /^style|^class|^setA/.test(name) ? 1000 : 5000, times = [];
    for (let r = 0; r < 7; r++) { const t = performance.now(); f(n); times.push(performance.now() - t); }
    out[name] = Math.round(times.sort((a, b) => a - b)[3] / n * 1e6);
  }
  return out;
};
