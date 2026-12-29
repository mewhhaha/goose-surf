// Functions that are called often, and loops on a page that has changed a
// built-in: they do what the same code does before it is compiled, whatever the
// page changes in the middle, and cost no more than before. KS_HOST names a
// native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// Only functions without closures and `try` have compiled loops, so the work is
// done by `loop`, and all that varies is outside.
const changes = () => {
  const log = [], results = {};
  const note = (...what) => { log.push(what.join(' ')); };
  class Point { constructor(x) { this.x = x; } get twice() { return this.x * 2; } add(n) { return this.x + n; } }
  const text = 'some text', list = [3, 1, 2];
  let point, change, last;
  function twice(n) { return n < 1 ? 0 : twice(n - 1) + 2; }
  function loop() {
    let sum = 0;
    for (let i = 0; i < 6000; i++) {
      if (i === 3000) change();
      sum += Math.max(i & 7, 3) + text.charCodeAt(i & 7) + point.twice + point.add(1) + list.indexOf(2) + shared;
      point.x = i & 3;
      list.push(i); list.pop();
      if ((i & 1023) === 0) sum += twice(20) + JSON.stringify(point).length + Object.keys(point).length;
    }
    return sum;
  }
  const run = (name, what, undo = () => {}) => {
    point = new Point(1); change = what; log.length = 0; last = 0;
    globalThis.shared = 1;
    let first, then;
    try { first = loop(); } catch (e) { first = e.name; } finally { undo(); }
    change = () => {}; point = new Point(1); globalThis.shared = 1;
    try { then = loop(); } catch (e) { then = e.name; }
    results[name] = [first, then, log.length, log.slice(0, 5), last];
  };
  const own = (target, key, descriptor) => Object.defineProperty(target, key, {configurable: true, ...descriptor});
  // Leaves the original in place for `undo` to put back.
  const patch = (target, key, descriptor) => {
    const was = Object.getOwnPropertyDescriptor(target, key);
    return [() => own(target, key, descriptor(was)), () => Object.defineProperty(target, key, was)];
  };
  const wrap = was => ({writable: true, value(...a) { last++; return was.value.apply(this, a); }});

  run('nothing', () => {});
  run('another prototype', () => Object.setPrototypeOf(point, {twice: 100, add: () => 200}));
  run('an own accessor', () => own(point, 'x', {get: () => 7, set(v) { if (v === 3) last++; }}));
  run('a frozen object', () => Object.freeze(point));
  run('a getter of the page', ...patch(Point.prototype, 'twice', () => ({get() { last++; return this.x * 3; }})));
  run('a global accessor', () => own(globalThis, 'shared', {get: () => ++last}), () => { delete globalThis.shared; });
  run('a global that is gone', () => { delete globalThis.shared; });
  // The first change to a built-in makes the engine keep a copy for its own scripts.
  run('console.log', () => { console.log = () => {}; });
  run('nothing after that', () => {});
  run('Math.max', ...patch(Math, 'max', wrap));
  run('Math.max by a value', ...patch(Math, 'max', () => ({value: 5, writable: true})));
  run('a getter for Math.max', ...patch(Math, 'max', was => ({get() { last++; return was.value; }})));
  run('charCodeAt', ...patch(String.prototype, 'charCodeAt', () => ({writable: true, value: i => i})));
  run('push', ...patch(Array.prototype, 'push', was => ({writable: true, value(v) { last++; return was.value.call(this, v, v); }})));
  run('indexOf that is gone', () => { delete Array.prototype.indexOf; }, patch(Array.prototype, 'indexOf', () => ({}))[1]);
  run('Object.keys', ...patch(Object, 'keys', () => ({writable: true, value: () => [1, 2, 3]})));
  run('a new property of all objects', () => own(Object.prototype, 'toJSON', {value: () => 'json'}), () => { delete Object.prototype.toJSON; });
  run('a setter of all objects', () => { point = {twice: 1, add: () => 2}; own(Object.prototype, 'x', {get: () => 4, set(v) { if (v === 3) last++; }}); }, () => { delete Object.prototype.x; });
  run('Math itself', () => { globalThis.Math = {max: () => 1}; }, (was => () => { globalThis.Math = was; })(Math));
  run('and back within the loop', () => { const [set, undo] = patch(Math, 'max', wrap); set(); undo(); });
  run('garbage', () => { for (let i = 0; i < 40000; i++) last = {i, list: [i]}; last = 0; });
  return results;
};

// Wraps built-ins the engine's own scripts use too, from within a compiled loop.
const seenByPage = () => {
  const seen = [];
  const wrap = (target, key) => {
    const was = target[key];
    Function('target', 'own', `for (let i = 0; i < 3000; i++) if (i > 2500) target.${key} = own;`)(target, function(...a) { seen.push(key); return was.apply(this, a); });
  };
  for (const [target, keys] of [[Math, ['max', 'floor']], [Reflect, ['apply', 'ownKeys']], [RegExp.prototype, ['exec']], [Map.prototype, ['get']], [String.prototype, ['toLowerCase']]])
    for (const key of keys) wrap(target, key);
  seen.length = 0;
  const p = document.createElement('P');
  p.dataset.a = 'b'; p.classList.add('c'); document.body.append(p);
  p.animate([{opacity: 0}, {opacity: 1}], 10);
  structuredClone({a: [new Map([[1, 2]])]});
  new Headers({A: 'b'}).get('A');
  Math.max(1, 2);
  return seen.join();
};

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const context = await browser.newContext();
  const open = async debug => {
    const page = await context.newPage(), client = await context.newCDPSession(page);
    await page.setContent('<!doctype html><body>');
    // Nothing is compiled while a debugger is attached.
    if (debug) await client.send('Debugger.enable');
    return page;
  };
  const [compiled, wanted] = await Promise.all([false, true].map(async debug => (await open(debug)).evaluate(changes)));
  for (const name of Object.keys(wanted)) assert.deepEqual(compiled[name], wanted[name], name);
  const same = wanted.nothing[0];
  assert.deepEqual(wanted['nothing after that'].slice(0, 2), [same, same]);
  for (const [name, [first, then]] of Object.entries(wanted)) {
    assert.equal(then, same, name + ', undone');
    if (!/^(nothing|console|and back|garbage|a getter for|Math\.max$|push$)/.test(name)) assert.notEqual(first, same, name);
  }
  assert.equal(wanted['Math.max'][4], 3000);
  assert.equal(wanted['a getter for Math.max'][4], 3000);

  assert.equal(await (await open()).evaluate(seenByPage), 'max');

  // Errors name the place where they are made, and a page survives endless recursion.
  const {thrown, endless} = await (await open()).evaluate(() => {
    function check(i) { if (i === 1800) throw new Error('at ' + i); return i; }
    function all() { let sum = 0; for (let i = 0; i < 3000; i++) sum += check(i); return sum; }
    const depth = f => { let error; try { f(); } catch (e) { error = e.name; } return error; };
    const nested = n => [n].map(nested), plain = n => plain(n + 1) + 1;
    class Loop { get next() { return this.next; } }
    const result = {thrown: '', endless: [depth(() => nested(1)), depth(() => plain(1)), depth(() => new Loop().next)]};
    try { all(); } catch (e) { result.thrown = e.stack; }
    return result;
  });
  assert.match(thrown, /^Error: at 1800\n +at check \(.*:2:47\)\n +at all \(.*:3:/);
  assert.deepEqual(endless, ['RangeError', 'RangeError', 'RangeError']);

  // Each operation that needed the VM used to write down all functions that wait.
  const best = await (await open()).evaluate(() => {
    let list = null;
    for (let i = 0; i < 2000; i++) list = {next: list, name: 'item' + i};
    const size = item => item === null ? 0 : size(item.next) + item.name.charCodeAt(0);
    const short = list.next.next;
    let end = short;
    for (let i = 0; i < 97; i++) end = end.next;
    const parts = [];
    for (let item = list; item; item = item.next) parts.push({next: null, name: item.name});
    for (let i = 0; i < parts.length; i++) if (i % 20) parts[i - 1].next = parts[i];
    const long = () => size(list), pieces = () => { let sum = 0; for (let i = 0; i < parts.length; i += 20) sum += size(parts[i]); return sum; };
    const source = '(ab + 12) * x + '.repeat(700);
    const scan = p => { let words = 0; while (p.at < p.source.length) { const c = p.source[p.at]; if (letter(c)) words++; p.at++; } return words; };
    const letter = c => c >= 'a' && c <= 'z';
    const words = n => n === 0 ? scan({source, at: 0}) : words(n - 1);
    const time = what => { let least = Infinity; for (let i = 0; i < 12; i++) { const t = performance.now(); what(); least = Math.min(least, performance.now() - t); } return least; };
    const result = {pieces: time(pieces), long: time(long), before: time(() => words(100))};
    const log = console.log;
    console.log = (...a) => log(...a);
    result.after = time(() => words(100));
    return result;
  });
  console.log(`A list of 2,000 takes ${best.long.toFixed(2)} ms at once and ${best.pieces.toFixed(2)} ms in parts;`,
    `a scanner under 100 functions ${best.before.toFixed(2)} ms, and ${best.after.toFixed(2)} ms once console.log is changed`);
  assert.ok(best.long < best.pieces * 6 + 1, 'what a call costs grows with the functions that wait');
  assert.ok(best.after < best.before * 4 + 1, 'a changed built-in slows compiled loops down');
  await browser.close();
  console.log('Compiled calls passed');
} finally {
  host.kill('SIGTERM');
  await exited;
}
