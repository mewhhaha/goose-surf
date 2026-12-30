// Reading and writing holes and places behind the end of an array, and characters
// of strings and what is named after them, in compiled code: the results are compared with Node's, for arrays that can't take a new
// element and for prototypes that have elements of their own. KS_HOST names a
// native host; without it the Node host runs.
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
const lines = [], none = () => 0;
const show = v => typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : typeof v === 'string' ? v : v === null ? 'null' :
  Array.isArray(v) ? v.length + '[' + Array.from({length: v.length}, (_, i) => i in v ? show(v[i]) : 'hole') + ']' : typeof v;
const attempt = (f, ...a) => { try { return show(f(...a)); } catch (e) { return 'threw ' + e.name; } };
// Each function runs a few times first, then often enough to be compiled.
const both = (name, f, ...sets) => {
  for (const a of sets) lines.push(name + ' new ' + attempt(f, ...a()));
  for (let i = 0; i < 200; i++) attempt(f, ...sets[0]());
  for (const a of sets) lines.push(name + ' compiled ' + attempt(f, ...a()));
};

const sample = () => [1, , 3, , 5];
const arrays = [sample, () => [], () => Array(9), () => Array(5000), () => [, ],
  () => Object.freeze(sample()), () => Object.seal(sample()), () => Object.preventExtensions(sample()), () => Object.freeze([]),
  () => Object.defineProperty(sample(), 'length', {writable: false}), () => Object.assign(sample(), {name: 1}),
  () => Object.setPrototypeOf(sample(), {1: 'inherited', 6: 'behind'}), () => Object.setPrototypeOf(sample(), [9, 8, 7, 6, 5, 4, 3, 2]), () => Object.setPrototypeOf(sample(), null),
  () => new (class extends Array {})(6), () => Object.defineProperty(sample(), '1', {get: () => 'getter', set() { lines.push('setter'); }}),
  () => { const a = sample(); a.length = 2; return a; }, () => { const a = sample(); a.length = 8; return a; }, () => { const a = [1, 2, 3]; delete a[1]; a.pop(); return a; }];
for (const strict of ['', '"use strict";']) for (const call of ['', 'none();']) {
  const f = (args, body) => new Function('none', strict + 'return (' + args + ') => {' + body + '}')(none);
  const work = {
    read: f('a', 'const s = []; for (let i = 0; i < 12; i++) { ' + call + ' s[i] = a[i]; } return s'),
    'read one': f('a, i', call + 'return a[i]'),
    test: f('a', 'let n = 0; for (let i = 0; i < 12; i++) { ' + call + ' if (a[i]) n++; else n += 100; } return n'),
    fill: f('a', 'for (let i = 0; i < 12; i++) { ' + call + ' a[i] = i; } return a.length > 99 ? a.slice(0, 20) : a'),
    append: f('a', 'for (let i = a.length, end = i + 5; i < end; i++) { ' + call + ' a[i] = i; } return a.length > 99 ? a.slice(4990) : a'),
    'write one': f('a, i', call + 'a[i] = "new"; return a.length > 99 ? a.length : a'),
  };
  const run = title => {
    for (const name in work) if (!name.endsWith('one')) both(title + strict + call + name, work[name], ...arrays.map(a => () => [a()]));
    for (const i of [1, 5, 6, -1, -0, 1.5, NaN, '1', 'x', 4294967295]) for (const name of ['read one', 'write one'])
      both(title + strict + call + name + i, work[name], ...arrays.slice(0, 12).map(a => () => [a(), i]));
  };
  run('');
  if (!strict) continue;
  // The functions are compiled now; prototypes get elements and lose them.
  const some = title => { for (const name in work) for (const a of arrays) lines.push(title + name + attempt(work[name], a(), 1)); };
  for (const [title, proto] of [['Array ', Array.prototype], ['Object ', Object.prototype]]) {
    Object.defineProperty(proto, '1', {value: 'on the prototype', writable: true, configurable: true}); some(title + 'value '); delete proto[1]; if (proto === Array.prototype) proto.length = 0; some(title + 'after ');
    let sets = 0; Object.defineProperty(proto, '1', {get: () => 'getter', set() { sets++; }, configurable: true}); some(title + 'accessor '); delete proto[1]; if (proto === Array.prototype) proto.length = 0; lines.push(sets); some(title + 'after ');
    Object.defineProperty(proto, '1', {value: 'fixed', configurable: true}); some(title + 'fixed '); delete proto[1]; if (proto === Array.prototype) proto.length = 0; some(title + 'after ');
  }
}

// Characters by index, objects read by a character or undefined, indexOf with a start.
const texts = ['', 'abcab', 'a b,c', 'undefined', '\u00e9a\u20ac', 'zzzzzzzzzzzzzzzz'];
const tables = [() => ({a: 1, b: 2, c: 0, ' ': 3}), () => ({undefined: 'own'}), () => Object.create({undefined: 'inherited', a: 5}), () => Object.create(null), () => Object.assign([1], {undefined: 'array'}),
  () => Object.defineProperty({a: 1}, 'undefined', {get: () => 'getter'}), () => new Proxy({a: 1}, {get: (o, k) => 'proxy ' + String(k)}), () => Object.freeze({a: 1, undefined: 2})];
for (const call of ['', 'none();']) {
  const f = (args, body) => new Function('none', 'return (' + args + ') => {' + body + '}')(none);
  const chars = f('t', 'const s = []; for (let i = -1; i < 9; i++) { ' + call + ' s.push(t[i]); } return s');
  const named = f('t, o', 'const s = []; for (let i = 0; i < 9; i++) { ' + call + ' s.push(o[t[i]]); if (o[t[i]]) s.push("yes"); } return s');
  const set = f('t, o', 'for (let i = 0; i < 9; i++) { ' + call + ' o[t[i]] = i; } return [o.a, o.b, o.undefined, Object.keys(o).length]');
  const find = f('t, n, d', 'const s = []; for (let i = 0; i < 9; i++) { ' + call + ' s.push(t.indexOf(n, i + d)); if (t.includes(n, i - d)) s.push("yes"); } return s');
  both('characters ' + call, chars, ...texts.map(t => () => [t]), () => [new String('ab')], () => [7]);
  both('named ' + call, named, ...texts.flatMap(t => tables.map(o => () => [t, o()])));
  both('set ' + call, set, ...texts.flatMap(t => tables.map(o => () => [t, o()])));
  both('indexOf ' + call, find, ...texts.flatMap(t => ['a', 'b', 'ab', '', 'undefined', undefined, 'zz'].flatMap(n => [0, 0.5, -2, 1e10, NaN, undefined, '1'].map(d => () => [t, n, d]))));
  for (const proto of [Object.prototype, String.prototype]) {
    proto.undefined = 'on the prototype'; proto.a = 'letter'; for (const t of texts) lines.push(attempt(named, t, {b: 1})); delete proto.undefined; delete proto.a;
    for (const t of texts) lines.push(attempt(named, t, {b: 1}));
  }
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
