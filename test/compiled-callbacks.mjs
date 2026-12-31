// Small callbacks, closures, functions whose variables are captured, and built-ins of arrays, strings and
// maps in compiled code: the results are compared with Node's, in the page's own world and in an isolated
// one, also when a callback throws, changes the array, collects or replaces a built-in. KS_HOST names a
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
const lines = [];
const show = v => typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : typeof v === 'string' ? JSON.stringify(v) : v === null ? 'null' :
  Array.isArray(v) ? v.length + '[' + Array.from({length: v.length}, (_, i) => i in v ? show(v[i]) : 'hole') + ']' : typeof v === 'object' ? '{' + Object.keys(v).map(k => k + ':' + show(v[k])) + '}' : String(v);
const attempt = (f, ...a) => { try { return show(f(...a)); } catch (e) { return 'threw ' + (e && e.name || show(e)); } };
// Each function runs before it is compiled and after.
const both = (name, f, ...sets) => {
  for (const a of sets) lines.push(name + ' new ' + attempt(f, ...a()));
  for (let i = 0; i < 60; i++) attempt(f, ...sets[0]());
  for (const a of sets) lines.push(name + ' compiled ' + attempt(f, ...a()));
};
const known = ['button', 'cell', 'row', 'link', 'none'];
const texts = ['button', ' button  cell', '', ' ', 'x  row', '\u00a0link\u2003', 'none,row', 'a', 'BUTTON row', '\u00e9 \u20ac row', 'a b c d e f g h i j k l m n o p'];

// What a search by role does for every element.
both('words', t => (t || '').split(' ').map(r => r.trim()).find(r => known.includes(r)) || null, ...texts.map(t => () => [t]), () => [null], () => [undefined]);
both('split', (t, s) => t.split(s), ...texts.flatMap(t => [' ', '  ', '', 'row', 'zz', t, undefined, null, /\s+/, {toString: () => ' '}].map(s => () => [t, s])));
both('split limit', (t, s, n) => t.split(s, n), ...[0, 1, 2, -1, undefined, 1.5].map(n => () => ['a b c', ' ', n]));
both('split others', (t, s) => String.prototype.split.call(t, s), () => [12321, 2], () => [new String('a b'), ' '], () => [null, ' '], () => [{toString() { throw 1; }}, ' '],
  () => ['a b', {[Symbol.split]: (t, n) => ['own', t, n]}]);
both('members', t => [t.trim(), t.toUpperCase(), t.slice(1), t.replace('row', 'x'), t.replaceAll(' ', '-'), t.replace(/o/g, '0'), t.startsWith('b'), t.indexOf('w')], ...texts.map(t => () => [t]));

// Every method with a callback, with callbacks that need an environment, arguments or a receiver.
const sample = () => [3, 1, 4, 1, 5, 9, 2, 6];
const arrays = [sample, () => [], () => [1], () => [1, , 3], () => ['a', '', 'b'], () => [NaN, -0, null, undefined, true], () => Array.from({length: 200}, (_, i) => i),
  () => Object.setPrototypeOf([1, , 3], {1: 'inherited', map: Array.prototype.map, find: Array.prototype.find}), () => new (class More extends Array {})(1, 2, 3),
  () => Object.assign([1, 2], {name: 1}), () => Object.freeze([1, 2]), () => Object.defineProperty([1, 2, 3], '1', {get: () => 'getter'})];
const names = ['map', 'filter', 'find', 'findIndex', 'some', 'every', 'forEach', 'reduce', 'findLast', 'flatMap'];
for (const name of names) {
  const seen = [];
  const work = {
    plain: a => a[name](x => x > 2),
    trims: a => a[name](x => String(x).trim()),
    captures: (a, n = 2) => { let sum = n; const r = a[name](x => { const add = () => sum += x; add(); return sum > 9; }); return [r, sum]; },
    argumentsOf: a => a[name](function () { return arguments.length > 2 && arguments[1]; }),
    rest: a => a[name]((...all) => all.length + all[1]),
    receiver: a => a[name](function (x) { return this.at > x; }, {at: 3}),
    sloppy: a => a[name](function (x) { seen.push(typeof this); return x; }, 7),
    strict: a => a[name](function (x) { 'use strict'; seen.push(typeof this); return x; }, 7),
    nested: a => a[name](x => [x, 2].map(y => [y, x].filter(z => z === x).length).some(n => n > 1)),
    objects: a => a[name]((x, i) => ({x: typeof x, list: [i], text: 'n' + i, find: k => k})),
    throws: a => a[name]((x, i) => { if (i === 2) throw new RangeError('stop'); return !x; }),
    caught: a => { const r = []; try { a[name]((x, i) => { try { if (i & 1) throw i; } catch (e) { r.push(e); } if (i === 4) null.x; return false; }); } catch (e) { r.push(e.name); } finally { r.push('end'); } return r; },
    shrinks: a => { const r = []; a[name]((x, i, all) => { r.push(x); if (i === 1 && !Object.isFrozen(all)) all.length = 2; return i === 9; }); return r; },
    grows: a => { const r = []; a[name]((x, i, all) => { r.push(x); if (i < 2 && !Object.isFrozen(all)) all.push(i); return i === 99; }); return r; },
    symbol: a => a[name](Symbol),
    native: a => a[name](Boolean),
    nothing: a => a[name](undefined),
  };
  for (const kind in work) both(name + ' ' + kind, work[kind], ...arrays.map(a => () => [a()]));
  lines.push(name + ' receivers ' + [...new Set(seen)]);
}
both('call', (f, ...a) => f.call(...a), () => [Object.prototype.toString, []], () => [Object.prototype.toString, {[Symbol.toStringTag]: 'own'}], () => [Object.prototype.toString, {get [Symbol.toStringTag]() { throw new TypeError; }}],
  () => [Object.prototype.hasOwnProperty, {a: 1}, 'a'], () => [Array.prototype.map, [1, 2], x => x * 2], () => [Array.prototype.map, 'ab', x => x + x], () => [String.prototype.trim, ' a '], () => [String.prototype.trim, null], () => [x => x, 1, 2]);
both('maps', a => { const m = new Map, s = new Set; for (const x of a) { m.set(x, () => x); s.add(String(x) + x); } return [[...m].map(([k, f]) => k === f() || k !== k), [...s], m.has(NaN), m.size]; }, ...arrays.map(a => () => [a()]));
both('instanceof', v => [Array, Map, Object, Function, class { static [Symbol.hasInstance]() { return true; } }].map(C => v instanceof C), () => [[]], () => [new Map], () => [1], () => [Object.create(null)], () => [() => 1], () => [new Proxy([], {})]);
both('instanceof none', (v, C) => v instanceof C, () => [[], Array], () => [[], {}], () => [[], () => 1], () => [1, () => 1]);
both('templates', (a, b) => 'x' + a + '-' + b + a + b, () => ['a', 'b'], () => ['', ''], () => [1, null], () => [{toString() { throw 5; }}, 1], () => [Symbol(), 1]);
both('expressions', t => [/(\w)(\w)/.test(t), t.match(/o./g), /b/y.lastIndex, ['a', 'b'].map(x => new RegExp(x).test(t))], ...texts.map(t => () => [t]));
both('includes', (a, x) => [a.includes(x), a.indexOf(x)], ...['button', 'but' + 'ton'.slice(0), 'cel', 'none', '', NaN, undefined, 1n].map(x => () => [[...known, , NaN, 1n], x]), () => [[' none'.trim(), 'n'.concat('one')], 'none']);

// A closure keeps its own variables, and so does each call.
both('counters', n => { const made = []; for (let i = 0; i < n; i++) { let c = i; made.push({up: () => ++c, get: () => c, i: () => i}); } made.forEach((m, i) => { for (let k = 0; k < i; k++) m.up(); }); return made.map(m => m.get() * 100 + m.i()); }, () => [12]);
// Where an error was thrown, through functions that need environments.
both('stack', () => { const inner = x => { const f = () => x; if (f() === 2) throw new Error('at'); return f; }; const outer = a => a.map(x => inner(x)); try { outer([1, 2]); } catch (e) { return /inner/.test(e.stack) && /outer/.test(e.stack); } }, () => []);
both('deep', n => { let d = 0; const down = x => { d++; const f = () => x; return f() ? [x - 1].map(down)[0] : 0; }; down(n); return d; }, () => [20]);
lines.push(attempt(() => { const down = x => { const f = () => x; return [f()].map(down); }; down(1); }));
lines.push(attempt(() => { const down = (...x) => { const f = () => x; return down(f); }; down(1); }));
// Much is thrown away while the callbacks run.
both('garbage', n => { let keep = []; const made = Array.from({length: n}, (_, i) => i).map(i => { const o = {i, t: 'text ' + i, a: [i, String(i)]}; if (i % 500 === 0) keep.push(() => o); return o.a.map(x => x + '!').join().split(',').find(x => x.length > 2) || o.t; }); return [made.length, made[7], made[n - 1], keep.map(f => f().t + f().a)]; }, () => [40]);
lines.push(attempt(n => { let keep = []; for (let k = 0; k < 6; k++) keep.push(Array.from({length: n}, (_, i) => i).map(i => { const o = {i, t: 'text ' + i}; return () => o; })); return keep.map(a => a.reduce((s, f) => s + f().i + f().t.length, 0)); }, 20000));

// The functions are compiled now; built-ins are replaced and put back, also while a callback runs.
const words = t => t.split(' ').map(r => r.trim()).find(r => known.includes(r));
const mapped = a => a.map(x => x + 1);
for (let i = 0; i < 60; i++) { words('a row'); mapped([1, 2]); }
for (const [proto, name] of [[Array.prototype, 'map'], [Array.prototype, 'find'], [Array.prototype, 'includes'], [String.prototype, 'trim'], [String.prototype, 'split']]) {
  const old = proto[name];
  proto[name] = function (...a) { lines.push('own ' + name); return old.apply(this, a); };
  lines.push(attempt(words, 'a row'), attempt(mapped, [1, 2]));
  proto[name] = old;
  lines.push(attempt(words, 'a row'), attempt(mapped, [1, 2]));
  let left = 1;
  const change = t => t.split(' ').map(r => { if (left-- === 1) proto[name] = () => { throw new EvalError; }; return r.trim(); }).find(r => known.includes(r));
  for (let i = 0; i < 60; i++) { left = 0; change('a row'); }
  left = 1; lines.push(name + ' changed ' + attempt(change, 'a row'));
  proto[name] = old;
  left = 0; lines.push(attempt(change, 'a row'));
}
const holes = a => { const r = []; a.forEach((x, i) => { if (i === 0) Array.prototype[1] = 'on the prototype'; r.push(x); }); r.push([, , ].map(x => x)[1]); delete Array.prototype[1]; Array.prototype.length = 0; return r; };
for (let i = 0; i < 60; i++) holes([1, , 3]);
lines.push(attempt(holes, [1, , 3]));
Object.defineProperty(Array, Symbol.species, {get: () => function (n) { return {n}; }, configurable: true});
lines.push(attempt(mapped, [1, 2]));
return JSON.stringify(lines);
})()`;

// One place in the code reads and calls members of many kinds of nodes.
const nodes = () => {
  document.body.innerHTML = '<p role=" row  cell">a</p><a href=x role=link>b</a><b>c</b><svg><g role="none"/></svg><ul><li role>d</ul>';
  const known = ['row', 'cell', 'link'], out = [];
  const role = e => (e.getAttribute('role') || '').split(' ').map(r => r.trim()).find(r => known.includes(r)) || null;
  const all = [...document.body.querySelectorAll('*')];
  for (let i = 0; i < 80; i++) out.push(all.map(e => role(e) + e.tagName + e.hasAttribute('role') + (e.closest('ul') !== null)).join());
  all[0].getAttribute = () => 'cell';
  Object.defineProperty(all[1], 'tagName', {value: 'own'});
  out.push(all.map(e => role(e) + e.tagName).join());
  const old = Element.prototype.getAttribute;
  Element.prototype.getAttribute = () => 'link';
  out.push(all.map(e => role(e) + e.tagName).join());
  Element.prototype.getAttribute = old;
  delete all[0].getAttribute;
  out.push(all.map(role).join());
  return [new Set(out.slice(0, 80)).size, ...out.slice(79)];
};
const read = 'row' + 'Ptrue' + 'false,linkAtruefalse,nullBfalsefalse,nullsvgfalsefalse,nullgtruefalse,nullULfalsetrue,nullLItruetrue';
const wanted = [1, read, 'cellP,linkown,nullB,nullsvg,nullg,nullUL,nullLI', 'cellP,linkown,linkB,linksvg,linkg,linkUL,linkLI', 'row,link,,,,,'];

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const expected = JSON.parse(runInNewContext(results));
  const inWorld = async isolated => {
    const page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
    const {frameTree} = await cdp.send('Page.getFrameTree');
    const contextId = isolated ? (await cdp.send('Page.createIsolatedWorld', {frameId: frameTree.frame.id, worldName: 'test'})).executionContextId : undefined;
    const run = async expression => {
      const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression, contextId, returnByValue: true});
      assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
      return result.value;
    };
    assert.deepEqual(await run(`(${nodes})()`), wanted);
    assert.deepEqual(JSON.parse(await run(results)), expected);
    await page.close();
  };
  await inWorld(false);
  await inWorld(true);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
