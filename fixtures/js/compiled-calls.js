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
