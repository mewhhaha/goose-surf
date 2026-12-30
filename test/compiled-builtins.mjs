// Built-in methods that compiled code answers without leaving its loop: the
// results are compared with Node's, in new code and in compiled code, on odd
// receivers and after a method was replaced. KS_HOST names a native host;
// without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

process.env.TZ = 'UTC'; // the time zone of the engine
const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const results = String.raw`(() => {
const lines = [], none = () => 0;
const show = v => typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : typeof v === 'string' ? v : v === null ? 'null' : Array.isArray(v) ? '[' + v.map(show) + ']' : typeof v;
const attempt = (f, ...a) => { try { return show(f(...a)); } catch (e) { return 'threw ' + e.name; } };
// Each function runs a few times first, then often enough to be compiled.
const both = (name, f, ...sets) => {
  for (const a of sets) lines.push(name + ' new ' + attempt(f, ...a()));
  for (let i = 0; i < 200; i++) attempt(f, ...sets[0]());
  for (const a of sets) lines.push(name + ' compiled ' + attempt(f, ...a()));
};

const getters = ['getTime', 'valueOf', 'getYear', 'getFullYear', 'getMonth', 'getDate', 'getDay', 'getHours', 'getMinutes', 'getSeconds', 'getMilliseconds',
  'getTimezoneOffset', 'getUTCFullYear', 'getUTCMonth', 'getUTCDate', 'getUTCDay', 'getUTCHours', 'getUTCMinutes', 'getUTCSeconds', 'getUTCMilliseconds'];
const times = [5e11, 0, -1, -62198755200001, 951782400000, 8.64e15, -8.64e15, NaN, 1709251199999];
for (const name of getters) {
  const call = new Function('d', 'return d.' + name + '()'), loop = new Function('d', 'let s = []; for (let i = 0; i < 30; i++) s[i % 2] = d.' + name + '(); return s');
  for (const f of [call, loop]) both(name, f, ...times.map(t => () => [new Date(t)]), () => [Object.assign(new Date(7), {[name]: () => 'own'})],
    () => [Object.assign(new Date(7), {other: 1})], () => [{}], () => [Object.create(new Date(5))], () => [Object.setPrototypeOf(new Date(5), null)], () => [null],
    () => [new (class extends Date { [name]() { return 'class'; } })(3)], () => [new Proxy(new Date(5), {})]);
  const old = Date.prototype[name];
  Date.prototype[name] = () => 'replaced'; lines.push(attempt(call, new Date(5))); Date.prototype[name] = old; lines.push(attempt(call, new Date(5)));
}
both('time changes', d => { const r = []; for (let i = 0; i < 30; i++) { r.push(d.getTime()); d.setTime(d.getTime() * 2 + 1); } return r; }, () => [new Date(3)]);

const keys = [1, '1', 'a', 'a' + String(1), 0, -0, NaN, null, undefined, true, 2.5, none, Symbol.iterator, 7n, 'new'];
const filled = () => [new Set(keys.slice(0, -1)), 1];
both('Set add', (s, k) => { const same = s.add(k) === s; return [same, s.size, ...s]; }, filled, ...keys.map(k => () => [new Set(keys.slice(0, -1)), k]),
  () => [new Set(), 1], () => [new Set([-0]), 0], () => [new (class extends Set { add(v) { return super.add(v).size; } })([3]), 3], () => [Object.assign(new Set([1]), {add: () => 'own'}), 1],
  () => [new Map(), 1], () => [new WeakSet(), 1], () => [Object.create(new Set()), 1], () => [null, 1]);
{
  const add = new Function('s', 'k', 's.add(k); s.add(k); return s.size'), old = Set.prototype.add;
  both('Set add twice', add, filled);
  Set.prototype.add = function() { lines.push('replaced'); return this; }; lines.push(attempt(add, new Set([1]), 2)); Set.prototype.add = old; lines.push(attempt(add, new Set([1]), 2));
}

// The last digits of these differ from Node's, before this too.
const near = v => typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v.toPrecision(12) : v;
for (const name of ['log', 'exp']) {
  const f = new Function('near', 'return x => near(Math.' + name + '(x))')(near);
  both('Math ' + name, f, ...[1, 0, -0, -1, NaN, Infinity, -Infinity, 2.5, 1e-320, 1e308, 709.7, 710, -745, -746, '2', null, undefined, true, {}, Symbol.iterator, 3n].map(x => () => [x]));
  const old = Math[name]; Math[name] = () => 'replaced'; lines.push(attempt(f, 1)); Math[name] = old;
}

// Iterators of Maps and Sets, which may change while they are read.
const map = () => new Map([[1, 'one'], ['two', 2], [NaN, undefined], [-0, null], [5, none]]);
const changes = ['', 'if (n === 2) break;', 'if (n === 1) c.delete(k);', 'if (n === 1) c.delete("two");', 'if (n === 1) c.delete(5);', 'if (n < 9) c.set ? c.set("k" + n, n) : c.add("k" + n);',
  'if (n === 2) c.clear();', 'if (n === 2) { c.clear(); c.set ? c.set(8, 9) : c.add(8); }', 'c.delete(k); if (n < 9) c.set ? c.set(k, n) : c.add(k);'];
const sources = ['keys', 'values', 'entries', Symbol.iterator];
for (const call of ['', 'none();']) for (const change of changes) {
  const loop = new Function('none', 'show', 'return (c, i) => { let n = 0; const seen = []; for (const k of c[i]()) { n++; ' + call + ' seen.push(show(k)); ' + change + ' } return seen; }')(none, show);
  for (const i of sources) both('for of ' + String(i) + call + change, loop, () => [map(), i], () => [new Set(map().keys()), i], () => [new Map(), i], () => [new Set(), i], () => [new Set([1]), i]);
}
const rest = c => { const seen = []; for (const i of [c.keys(), c.values()]) { for (const k of i) { seen.push(k); break; } for (const k of i) seen.push(k); for (const k of i) seen.push('again'); c.set ? c.set('later', 1) : c.add('later'); for (const k of i) seen.push('again'); } return seen; };
both('rest', rest, () => [map()], () => [new Set([1, 2, 3])]);
both('destructuring', c => { const [a, , b = 'none', ...r] = c.values(), [x, y] = c.keys(); return [a, b, r, x, y]; }, () => [map()], () => [new Set([1])], () => [new Map()]);
for (const make of [map, () => new Set([1, 2])]) {
  const proto = Object.getPrototypeOf(make().values()), old = proto.next, loop = c => { const seen = []; for (const k of c.values()) { none(); seen.push(k); } return seen; };
  both('replaced next', loop, () => [make()]);
  proto.next = function() { const r = old.call(this); return {done: r.done, value: 'replaced'}; }; lines.push(attempt(loop, make())); proto.next = old; lines.push(attempt(loop, make()));
  const mixed = n => { const seen = []; for (const k of {[Symbol.iterator]: () => ({next: n})}) { seen.push(k); if (seen.length > 3) break; } return seen; };
  both('next of another', mixed, () => [make().values().next], () => [() => ({done: true})], () => [[1].values().next]);
}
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
