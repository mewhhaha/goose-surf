// Compiled code remembers where an object has a property, and that it has none.
// Those notes must end when the object changes, and when a collection gives its
// place to another one. Each step runs in the page and in Node, with a
// collection between steps, and the results are compared. KS_HOST names a
// native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createContext, runInContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const setup = String.raw`
var log = [], objects = [];
var make = (n, from = 0) => { const o = {}; for (let k = from; k < n; k++) { const between = {k}; o['p' + k] = between.k; } return o; };
var often = (f, ...a) => { let r; for (let i = 0; i < 300; i++) r = f(...a); return r; };
var readLate = o => o.late, readOld = o => o.p20, readLoop = o => { let r; for (let i = 0; i < 80; i++) r = o.late; return r; };
var readTwice = o => [o.late, o.p20], write = (o, v) => { o.p10 = v; }, has = o => { let n = 0; for (let i = 0; i < 80; i++) if (o.late) n++; return n; };
var all = o => [often(readLate, o), readOld(o), readLoop(o), readTwice(o), has(o)];
var A = class { method() { return "method"; } };
var callMethod = o => o.method(), show = v => JSON.stringify(v, (k, x) => x === undefined ? 'undefined' : x);
`;
const steps = {
  'made after it was absent': `const o = make(30); const r = [all(o)]; o.late = 5; r.push(all(o)); delete o.late; r.push(all(o));`,
  'last ones deleted and made again': `const o = make(30); const r = [all(o)]; delete o.p29; r.push(all(o)); o.late = 1; o.more = 2; r.push(all(o)); delete o.more; r.push(all(o)); delete o.late; r.push(all(o)); o.p29 = 0; r.push(all(o));`,
  'made on the prototype': `class B {} const o = Object.assign(new B, make(30)); const r = [all(o)]; B.prototype.late = 6; r.push(all(o)); delete B.prototype.late; Object.prototype.late = 7; r.push(all(o)); delete Object.prototype.late; r.push(all(o));`,
  'another prototype': `const o = make(30); const r = [all(o)]; Object.setPrototypeOf(o, {late: 'p'}); r.push(all(o)); Object.setPrototypeOf(o, null); r.push(all(o));`,
  'moved within the object': `const o = make(30); const r = [all(o)]; delete o.p20; r.push(all(o)); o.p20 = 'again'; r.push(all(o)); delete o.p3; r.push(all(o));`,
  'data property and getter': `const o = make(30); const r = [all(o)]; Object.defineProperty(o, 'p20', {get() { return 'getter'; }, configurable: true}); r.push(all(o)); Object.defineProperty(o, 'p20', {value: 'data'}); r.push(all(o));`,
  'writes': `const o = make(20), f = make(20), q = make(20); const r = []; for (const x of [o, f, q]) often(write, x, 1); Object.freeze(f); Object.defineProperty(q, 'p10', {writable: false}); for (const x of [o, f, q]) { often(write, x, 2); r.push(x.p10); } Object.defineProperty(o, 'p10', {set(v) { log.push(v); }}); write(o, 3); r.push(log.splice(0));`,
  'the same keys in another order': `const a = make(30), b = {}; for (let k = 29; k >= 0; k--) b['p' + k] = -k; const r = []; for (let i = 0; i < 50; i++) r.push(readOld(a), readOld(b)); b.late = 'b'; for (let i = 0; i < 50; i++) r.push(readLate(a), readLate(b));`,
  'methods and many properties': `const r = []; for (const n of [3, 30, 60]) { const o = Object.setPrototypeOf(make(n), A.prototype); r.push(often(callMethod, o), all(o)); o.method = () => 'own'; r.push(callMethod(o)); delete o.method; r.push(callMethod(o)); o.late = n; r.push(all(o)); }`,
  'other kinds of objects': `const r = []; for (const o of [Object.assign([1], make(30)), Object.assign(() => 1, make(20)), Object.assign(new Map, make(12)), Object.assign(new Date(5), make(12)), new Proxy(make(30), {get: (t, k) => k === 'late' ? 'proxy' : t[k]})]) { r.push(all(o)); o.late = 'l'; r.push(all(o)); delete o.late; r.push(all(o)); }`,
};
// The objects of one round die, and those of the next take their places.
const round = n => `objects = null; objects = Array.from({length: 400}, (_, i) => { const o = make(26 + (i + ${n}) % 3, 0); if ((i + ${n}) % 2) o.late = 'late' + i; return o; });
  show(objects.map(o => [readLate(o), readOld(o), readLoop(o)]))`;
const inRound = String.raw`(() => { const seen = []; for (let r = 0; r < 60; r++) {
  const o = make(26 + r % 4); if (r % 2) o.late = r; let junk = []; for (let i = 0; i < 20000; i++) junk = [junk.length, {i}, 'x' + i];
  seen.push(often(readLate, o), readOld(o), readLoop(o)); } return show(seen); })()`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage(), node = createContext({}), session = await page.context().newCDPSession(page);
  const both = async (name, code) => {
    await session.send('HeapProfiler.collectGarbage');
    assert.equal(await page.evaluate(code), runInContext(code, node), name);
  };
  await page.evaluate(`(0, eval)(${JSON.stringify(setup + '0')})`);
  runInContext(setup, node);
  for (const again of ['', ' again']) for (const [name, code] of Object.entries(steps)) {
    await both(name + again, `(() => { ${code} return show(r); })()`);
  }
  for (let n = 0; n < 6; n++) await both('round ' + n, round(n));
  await both('collected while it runs', inRound);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
