// A page that changes built-ins: compiled code does what Node does, whenever the
// change comes, the engine's own scripts do not notice, and loops cost no more
// than before. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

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
const seenByPage = place => {
  const seen = [];
  const wrap = (target, key) => {
    const was = target[key];
    const own = function(...a) { seen.push(key); return was.apply(this, a); };
    Function('target', 'own', 'key', `for (let i = 0; i < 3000; i++) if (i > 2500) target${place === 'name' ? '.' + key : '[key]'} = own;`)(target, own, key);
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
// Attributes and lists of elements in a compiled loop, with a page's own getAttribute for a while.
const elements = () => {
  console.log = () => {};
  document.body.innerHTML = '<p id="a" class="x y" data-n="1"></p><p id="b"></p><p id="c"></p>';
  const all = document.querySelectorAll('p'), p = all[0], own = Element.prototype.getAttribute;
  const count = () => {
    let sum = 0;
    for (let i = 0; i < 2000; i++) {
      sum += p.getAttribute('data-n').length + all.length + p.classList.length + all[i % 3].id.length;
      p.dataset.n = i & 7;
    }
    return sum;
  };
  const before = count();
  Element.prototype.getAttribute = () => 'four';
  const changed = count();
  Element.prototype.getAttribute = own;
  return [before, changed, count()];
};


try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const context = await browser.newContext();
  const open = async () => {
    const page = await context.newPage();
    await page.setContent('<!doctype html><body>');
    return page;
  };
  const wanted = JSON.parse(runInNewContext(`JSON.stringify((${changes})())`, {console: {log() {}}}));
  const got = await (await open()).evaluate(changes);
  for (const name of Object.keys(wanted)) assert.deepEqual(got[name], wanted[name], name);
  for (const place of ['name', 'key']) assert.equal(await (await open()).evaluate(seenByPage, place), 'max', place);
  assert.deepEqual(await (await open()).evaluate(elements), [14000, 20000, 14000]);

  const {before, after} = await (await open()).evaluate(() => {
    const source = '(ab + 12) * x + '.repeat(700);
    const letter = c => c >= 'a' && c <= 'z';
    const scan = p => { let words = 0; while (p.at < p.source.length) { if (letter(p.source[p.at])) words++; p.at++; } return words; };
    const time = () => {
      let least = Infinity;
      for (let i = 0; i < 20; i++) { const t = performance.now(); scan({source, at: 0}); least = Math.min(least, performance.now() - t); }
      return least;
    };
    const before = time(), log = console.log;
    console.log = (...a) => log(...a);
    return {before, after: time()};
  });
  console.log(`A scanner takes ${before.toFixed(2)} ms, and ${after.toFixed(2)} ms once console.log is changed`);
  assert(after < before * 3 + 0.5, 'a changed built-in slows compiled loops down');
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
