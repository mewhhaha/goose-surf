// Leaving a loop or a pattern early must not end a built-in iterator, which has
// no return method, and must call return where there is one. Each case runs
// first in new code and then in compiled code, and the results are compared
// with Node's. KS_HOST names a native host; without it the Node host runs.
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

const results = String.raw`(() => {
let log = [];
const own = more => ({i: 0, next() { return {value: this.i++, done: this.i > 4}; }, [Symbol.iterator]() { return this; }, ...more});
const make = {
  array: () => [1, 2, 3, 4].values(), keys: () => [1, 2, 3].keys(), entries: () => [1, 2, 3].entries(),
  text: () => 'a\u{1F600}bc'[Symbol.iterator](), bytes: () => new Uint8Array([1, 2, 3]).values(),
  map: () => new Map([[1, 2], [3, 4], [5, 6]]).entries(), mapKeys: () => new Map([[1, 2], [3, 4], [5, 6]]).keys(),
  mapValues: () => new Map([[1, 2], [3, 4], [5, 6]]).values(), set: () => new Set([1, 2, 3]).values(),
  matches: () => 'a1b2c3'.matchAll(/\d/g), wholeArray: () => [1, 2, 3], wholeMap: () => new Map([[1, 2], [3, 4]]),
  generator: () => (function* () { try { yield 1; yield 2; yield 3; } finally { log.push('finally'); } })(),
  own: () => own({return() { log.push('return'); return {}; }}), without: () => own(), nullish: () => own({return: null}),
  notCallable: () => own({return: 5}), notObject: () => own({return() { log.push('return'); return 1; }}),
  throwing: () => own({return() { log.push('return'); throw new RangeError(); }}),
  added: () => Object.assign([1, 2, 3].values(), {return() { log.push('added'); return {}; }}),
  inherited: () => { const i = new Set([1, 2, 3]).values(); return Object.setPrototypeOf(i, Object.create(Object.getPrototypeOf(i), {return: {get() { log.push('get'); }}})); },
};
const use = {
  stop: i => { for (const k of i) break; }, second: i => { let n = 0; for (const k of i) if (n++) break; },
  leave: i => { for (const k of i) return k; }, outer: i => { a: for (const z of [1, 2]) for (const k of i) continue a; },
  fail: i => { try { for (const k of i) throw 7; } catch (e) { log.push(e === 7 ? 7 : e.name); } },
  nothing: i => { const [] = i; }, first: i => { const [a] = i; return a; }, skip: i => { const [, b] = i; return b; },
  rest: i => { const [a, ...b] = i; return [a, b]; }, past: i => { const [a, b, c, d, e = 9] = i; return [a, b, c, d, e]; },
  parameter: i => (([a]) => a)(i), each: i => { const r = []; for (const k of i) r.push(k); return r; },
  spread: i => [...i], from: i => Array.from(i), mapped: i => Array.from(i, () => { throw 4; }), newMap: i => [...new Map(i)],
  generator: i => { const g = (function* () { for (const k of i) yield k; })(); g.next(); return g.return(8); },
};
const lines = [], attempt = f => { try { return f(); } catch (e) { return 'threw ' + (e.name || e); } };
const show = v => JSON.stringify(v, (k, x) => x === undefined ? 'undefined' : x);
const run = name => {
  for (const u in use) for (const m in make) {
    log = [];
    let i;
    const got = attempt(() => { i = make[m](); return show(use[u](i)); }), rest = attempt(() => show([...i]));
    lines.push([name, u, m, got, rest, show(log)].join(' '));
  }
};
run('new');
const fresh = lines.splice(0);
for (let k = 0; k < 40; k++) run('');
lines.splice(0, lines.length, ...fresh);
run('compiled');
const arrays = Object.getPrototypeOf([].values()), all = Object.getPrototypeOf(arrays);
arrays.return = () => { log.push('arrays'); return {}; }; run('array iterators'); delete arrays.return; run('without again');
all.return = () => { log.push('all'); return {}; }; run('all iterators'); delete all.return;
Object.defineProperty(Object.prototype, 'return', {configurable: true, get() { log.push('object'); }}); run('objects');
delete Object.prototype.return; run('at the end');
return JSON.stringify(lines);
})()`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  assert.deepEqual(JSON.parse(await page.evaluate(results)), JSON.parse(runInNewContext(results)));
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
