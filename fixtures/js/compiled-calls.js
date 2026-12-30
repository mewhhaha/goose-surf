// Calls between compiled functions: where they start, where they return to, and
// what they leave behind when something throws.

// Functions that are compiled after a loop had calls copied into it.
T(() => {
  class Counter { constructor(x) { this.x = x; } add(n) { this.x += n; return this.x; } }
  const run = (c, n) => { let t = 0; for (let i = 0; i < n; i++) t += c.add(2); return t; };
  const after = list => { let n = 0; for (const x of list) n += x.length; return n; };
  const out = [];
  for (let i = 0; i < 20; i++) out.push(run(new Counter(1), 9000), after(['a', 'bc', [1, 2, 3]]));
  return [...new Set(out)];
});

// A function that waits for its own result calls another one that does the same.
function wrap(v) { return v < 3 ? v : wrap(v - 3); }
function walk(l) { if (l === null) return 0; const x = wrap(l.v); return x + walk(l.next) + wrap(l.v); }
function down(n) { if (n === 0) return 1; return down(n - 1) + 1; }
function sum(l) { if (l === null) return 0; const x = down(l.v % 7); const rest = sum(l.next); return x * 100 + down(l.v % 7) + rest; }
function Pair(a, b) { this.a = a; this.b = b; }
function copyAll(l) { return l === null ? null : new Pair(copy(l.a), copyAll(l.b)); }
function copy(v) { return v instanceof Pair ? new Pair(copy(v.a), copyAll(v.b)) : v; }
T(() => {
  let list = null, tree = null;
  for (let i = 0; i < 30; i++) list = {v: i, next: list};
  for (let i = 0; i < 9; i++) tree = new Pair(i % 2 ? i : new Pair(i, tree), tree);
  const out = [[], [], []];
  for (let i = 0; i < 100; i++) { out[0].push(walk(list)); out[1].push(sum(list)); out[2].push(JSON.stringify(copyAll(tree)).length); }
  return out.map(x => [...new Set(x)]);
});

// A `try` after a call to itself, and one that another function's error ends.
let flag, steps = 0;
function guarded(p) {
  if (p < 1 || p > 8) return 1;
  guarded(p - 1);
  try { if (flag) flag(); } catch { steps += 100; }
  steps++;
}
T(() => {
  const out = [];
  for (flag of [undefined, null, () => { throw Error('x'); }, () => {}]) { steps = 0; for (let i = 0; i < 400; i++) guarded(i & 7); out.push(steps); }
  return out;
});

// A constant on the left of `+`.
function before(x) { return 1 + x; }
function behind(x) { return x + 1; }
T(() => {
  let last;
  for (let i = 0; i < 60; i++) last = [i, -0, '7', 'b', null, undefined, true, {valueOf: () => 4}, {toString: () => 'o'}, []].map(x => [before(x), behind(x)]);
  return last;
});

// Recursion through built-ins: deep is fine, endless ends with a RangeError.
class Chain { constructor(n) { this.n = n; } get end() { return this.n === 0 ? 0 : new Chain(this.n - 1).end + 1; } }
class Nest { constructor(n) { this.depth = n === 0 ? 0 : new Nest(n - 1).depth + 1; } }
const recursions = {
  map: n => n === 0 ? 0 : [n - 1].map(recursions.map)[0] + 1,
  replace: n => { let r = 0; if (n !== 0) 'a'.replace(/a/, () => { r = recursions.replace(n - 1) + 1; return ''; }); return r; },
  sort: n => { let r = 0; if (n !== 0) [1, 2].sort(() => { r = recursions.sort(n - 1) + 1; return 0; }); return r; },
  apply: n => n === 0 ? 0 : Reflect.apply(recursions.apply, null, [n - 1]) + 1,
  getter: n => new Chain(n).end,
  constructor: n => new Nest(n).depth,
};
for (const f of Object.values(recursions)) T(() => {
  for (let i = 0; i < 40; i++) f(3);
  const deep = f(350);
  try { return [deep, f(-1)]; } catch (e) { return [deep, e.name, f(3)]; }
});

// Unwrapping a bound apply replaces materialized arguments with a short list.
T(() => {
  function pair(a, b) { return [this.x, a, b, arguments.length]; }
  const run = Function.prototype.apply.bind(pair, {x: 7}, [8, 9]);
  function invoke() { return run(); }
  let result;
  for (let i = 0; i < 50; i++) result = invoke();
  return result;
});

// Super property references require a base, and class writes are strict.
T(() => {
  class Bare extends null {
    getX() { return super.x; }
    setX() { super.x = 1; }
  }
  class Parent { get x() { return 1; } }
  class Child extends Parent { setX() { super.x = 2; } }
  const bare = Object.create(Bare.prototype), child = new Child();
  const caught = [];
  for (const f of [() => bare.getX(), () => bare.setX(), () => child.setX()]) {
    let n = 0;
    for (let i = 0; i < 32; i++) {
      try { f(); } catch (e) { if (e instanceof TypeError) n++; }
    }
    caught.push(n);
  }
  return caught;
});

// Enumeration snapshots keys, then checks each descriptor just before Get.
T(() => {
  const traces = [];
  for (const collect of [Object.values, Object.entries, o => Object.assign({}, o)]) {
    const trace = [];
    const o = {get a() {
      delete this.b;
      Object.defineProperty(this, 'c', {enumerable: true});
      return 1;
    }, b: 2};
    Object.defineProperty(o, 'c', {value: 3, configurable: true});
    traces.push([collect(new Proxy(o, {
      getOwnPropertyDescriptor(t, k) { trace.push('desc ' + k); return Reflect.getOwnPropertyDescriptor(t, k); },
      get(t, k) { trace.push('get ' + k); return t[k]; }
    })), trace]);
  }
  try { Object.assign(Object.freeze({x: 1}), {x: 2}); } catch (e) { traces.push(e.name); }
  return traces;
});

// Callbacks can shrink an array, change an inherited hole, or throw while
// reading one. A later call must still see the right closure and arguments.
T(() => {
  function run(n) {
    const a = [1, 2, 3, 4], seen = [];
    let caught;
    const mapped = a.map(function (v, i, arr) {
      seen.push(this.valueOf(), v, i, arguments.length);
      if (!i) {
        arr.length = 1;
        Object.setPrototypeOf(arr, {2: n});
      }
      return v + n;
    }, 7);
    try {
      [1, 2].forEach((v, i, arr) => {
        Object.defineProperty(arr, 1, {get() { throw n; }});
      });
    } catch (e) { caught = e; }
    let empty;
    try { Array(8).reduce((a, b) => a + b); } catch (e) { empty = e.name; }
    return [seen, mapped, caught, empty, [1,,3].reduceRight((a,b) => a - b)];
  }
  let result;
  for (let i = 0; i < 40; i++) result = run(i);
  return result;
});

// Derived constructors in compiled code: super(), super(...args), default super,
// fields, new.target, double super(), and returning without super().
T(() => {
  class Base {
    baseField = 10;
    constructor(a, b) {
      this.sum = (a || 0) + (b || 0);
      this.nt = new.target.name;
    }
  }
  class Mid extends Base {}
  class Leaf extends Mid {
    leafField = this.sum + 1;
    constructor(a, b, mode) {
      if (mode === 1) return { custom: a + b };
      if (mode === 2) return 42;
      if (mode === 3) { super(...[a, b]); }
      else { super(a, b); }
      if (mode === 4) super(a, b);
      this.done = this.baseField + this.leafField;
    }
  }
  let out = [];
  for (let i = 0; i < 40; i++) {
    const x = new Leaf(i, 2, 0);
    const y = new Leaf(i, 3, 3);
    const z = new Mid(i, 4);
    if (i === 39) out.push([x.sum, x.nt, x.done, y.sum, y.done, z.sum, z.nt]);
  }
  out.push(new Leaf(5, 6, 1));
  try { new Leaf(1, 2, 2); } catch (e) { out.push(e.name); }
  try { new Leaf(1, 2, 4); } catch (e) { out.push(e.name); }
  try { Leaf(1, 2, 0); } catch (e) { out.push(e.name); }
  return out;
});

// Fast RegExp literal/anchored/replace paths, Unicode case-folding edge cases,
// and non-atom Object.hasOwn / hasOwnProperty in compiled loops.
T(() => {
  function run(i) {
    const k1 = 'prop_' + i;
    const obj = { [k1]: i, a: 1 };
    delete obj.a;
    const arr = [10, , 30];
    const has = [
      Object.hasOwn(obj, k1),
      Object.hasOwn(obj, 'a'),
      Object.hasOwn(arr, '0'),
      Object.hasOwn(arr, '1'),
      Object.prototype.hasOwnProperty.call(obj, k1),
    ];
    const s = 'foo_' + i + '_BAR_\u017f_\u212a';
    const re = [
      /s/iu.test('\u017f'),
      /k/iu.test('\u212a'),
      /s/i.test('\u017f'),
      /^bar/m.test('foo\nbar'),
      /foo$/m.test('foo\nbar'),
      s.replace(/foo/g, '[$&]'),
      s.replaceAll(/bar/gi, 'Z'),
      'a-b-c'.replace(/(?<w>[a-z])/g, '$<w>$<w>'),
    ];
    return [has, re];
  }
  let res;
  for (let i = 0; i < 40; i++) res = run(i);
  const rx = /abc/;
  let gets = 0;
  Object.defineProperty(rx, 'lastIndex', { get() { gets++; return 0; } });
  rx.test('abc');
  return [res, gets];
});

// Fast JSON.stringify prototype cache invalidation, dense numbers, surrogates,
// and multi-arg space handling in compiled code.
T(() => {
  function ser(v, r, sp) { return JSON.stringify(v, r, sp); }
  let res = [];
  for (let i = 0; i < 40; i++) {
    const s1 = ser([0, -0, 1, 99, 100, 999, 1000, -42, NaN, Infinity], null, 0);
    const s2 = ser({ a: 1, b: 'hi\uD800\uDC00\uD800' }, null, '');
    const s3 = ser({ a: i }, null, 2);
    if (i === 39) res.push([s1, s2, s3]);
  }
  Object.prototype.toJSON = function () { return 'O'; };
  try { res.push(ser({ a: 1 })); } finally { delete Object.prototype.toJSON; }
  Array.prototype.toJSON = function () { return 'A'; };
  try { res.push(ser([1, 2])); } finally { delete Array.prototype.toJSON; }
  res.push(ser({ a: 1 }, null, -5));
  res.push(ser({ a: 1 }, null, '  '));
  return res;
});
