// What a serialiser asks of every value: instanceof with many constructors in one place, a value's tag, short
// templates, and the exits next to them: computed styles, members of documents and nodes, symbols of nodes,
// replace, keys, empty maps and sets, spreads. The results are compared with Node's, in the page's own world
// and in an isolated one, also after a constructor, a prototype or a tag changes. KS_HOST names a native host;
// without it the Node host runs.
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
  Array.isArray(v) ? v.length + '[' + Array.from({length: v.length}, (_, i) => i in v ? show(v[i]) : 'hole') + ']' : typeof v === 'object' ? '{' + Reflect.ownKeys(v).map(k => String(k) + ':' + show(v[k])) + '}' : String(v);
const attempt = (f, ...a) => { try { return show(f(...a)); } catch (e) { return 'threw ' + (e && e.name || show(e)); } };
// Each function runs before it is compiled and after.
const both = (name, f, ...sets) => {
  for (const a of sets) lines.push(name + ' new ' + attempt(f, ...a()));
  for (let i = 0; i < 60; i++) attempt(f, ...sets[i % sets.length]());
  for (const a of sets) lines.push(name + ' compiled ' + attempt(f, ...a()));
};

const kinds = {Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array,
  Date, RegExp, Error, TypeError, ArrayBuffer, Map, Set, Promise, Array, Object, Function};
const is = (v, C) => { try { return v instanceof C || Object.prototype.toString.call(v) === '[object ' + C.name + ']' || Object.prototype.toString.call(v) === ${'`[object ${C.name}]`'}; } catch { return 'threw'; } };
const which = v => Object.entries(kinds).filter(([, C]) => is(v, C)).map(([k]) => k).join();
const tag = v => Object.prototype.toString.call(v);
class Own { get [Symbol.toStringTag]() { return 'Date'; } }
class More extends Array {}
const args = function () { return arguments; };
const values = [() => ({}), () => ({a: 1, b: 2}), () => [], () => [1, , 2], () => new More(1, 2), () => Object.create(null), () => new Own, () => ({[Symbol.toStringTag]: 'RegExp'}),
  () => ({[Symbol.toStringTag]: 7}), () => ({get [Symbol.toStringTag]() { throw new RangeError; }}), () => Object.defineProperty([1], Symbol.toStringTag, {value: 'Set'}), () => new Date(0), () => /x/g,
  () => new Error('e'), () => new TypeError('t'), () => new Map, () => new Set, () => new Uint8Array(2), () => new BigInt64Array(1), () => new Float64Array(1), () => new ArrayBuffer(1),
  () => Promise.resolve(), () => 1, () => 'text', () => null, () => undefined, () => true, () => 1n, () => Symbol.iterator, () => () => 1, () => class {}, () => args(1),
  () => new Proxy({}, {}), () => new Proxy([], {}), () => new Proxy({}, {getPrototypeOf: () => Date.prototype}), () => Object.create(Date.prototype), () => Object.create([]),
  () => new String('s'), () => new Number(1), () => Object.create({[Symbol.toStringTag]: 'inherited'}), () => Math, () => JSON];
both('which', which, ...values.map(v => () => [v()]));
both('tag', tag, ...values.map(v => () => [v()]));
const round = () => values.map(v => which(v()) + tag.call(null, (() => { try { tag(v()); return v(); } catch { return 0; } })())).join(';');
const first = round();
for (let i = 0; i < 20; i++) if (round() !== first) lines.push('round ' + i + ' differs');

// A serialiser of the usual shape.
const serialize = (v, seen = new Map) => {
  if (Object.is(v, undefined)) return {v: 'undefined'};
  if (Object.is(v, -0)) return {v: '-0'};
  if (v === null || typeof v !== 'object') return typeof v === 'bigint' ? {bi: v.toString()} : v;
  if (is(v, Error) || Object.getPrototypeOf(v)?.name === 'Error') return {e: v.message};
  if (is(v, Date)) return {d: v.toJSON()};
  if (is(v, RegExp)) return {r: v.source, f: v.flags};
  for (const [k, C] of Object.entries(kinds).slice(0, 11)) if (is(v, C)) return {ta: k, n: v.length};
  if (seen.has(v)) return {ref: seen.get(v)};
  const id = seen.size + 1;
  seen.set(v, id);
  if (Array.isArray(v)) return {a: v.map(x => serialize(x, seen)), id};
  return {o: Object.keys(v).map(k => ({k, v: serialize(v[k], seen)})), id};
};
const tree = n => { const t = {role: 'row', name: 'Row ' + n, children: [], props: {}, box: {x: n / 2, y: -0}, when: new Date(n), re: /a/gi, bytes: new Uint8Array(n % 5), e: new Error('m' + n)}; t.self = t; if (n > 0) t.children.push(tree(n - 1), 'text', undefined, 5n); return t; };
both('serialize', n => JSON.stringify(serialize(tree(n))), () => [0], () => [3], () => [12]);

// Constructors, prototypes and tags that change once all is compiled.
const {prototype: plain} = Object, hasInstance = Symbol.hasInstance, toStringTag = Symbol.toStringTag;
const changes = {
  'a tag for objects': [() => plain[toStringTag] = 'Map', () => delete plain[toStringTag]],
  'a tag for arrays': [() => Array.prototype[toStringTag] = 'Date', () => delete Array.prototype[toStringTag]],
  'a tag with a getter': [() => Object.defineProperty(plain, toStringTag, {configurable: true, get() { return Array.isArray(this) ? 'Set' : 'Error'; }}), () => delete plain[toStringTag]],
  'instanceof': [() => Object.defineProperty(Map, hasInstance, {configurable: true, value: v => v === 1}), () => delete Map[hasInstance]],
  'a name': [() => Object.defineProperty(Set, 'name', {configurable: true, value: 'Array'}), () => Object.defineProperty(Set, 'name', {configurable: true, value: 'Set'})],
  'a chain': [() => Object.setPrototypeOf(Array.prototype, Map.prototype), () => Object.setPrototypeOf(Array.prototype, plain)],
};
for (const [name, [change, back]] of Object.entries(changes)) {
  change(); const changed = round(); back();
  lines.push(name + ' ' + changed, name + ' back ' + (round() === first));
}
const old = plain.toString;
plain.toString = function () { return '[object Date]'; };
lines.push('own toString ' + round());
plain.toString = old;
lines.push('own toString back ' + (round() === first));
const F = function () {}, G = function () {};
const made = [new F, new G, Object.create(F.prototype), {}];
const pair = () => [F, G, Array].map(C => made.map(v => v instanceof C));
both('own constructors', pair, () => []);
const was = F.prototype;
F.prototype = G.prototype;
lines.push('another prototype ' + show(pair()));
F.prototype = 5;
lines.push('no prototype ' + attempt(pair));
F.prototype = was;
Object.setPrototypeOf(made[3], was);
lines.push('moved ' + show(pair()));
const bound = [Array, F, Date].map(C => C.bind(null));
both('bound', v => bound.map(C => v instanceof C), () => [[]], () => [made[0]], () => [1]);

// The same short texts again, and others with the same ends.
const join = (a, b) => [${'`${a}${b}`, `<${a}>`, `${a}-${b}`, `${a}:${b};`'}];
const parts = ['', 'a', 'ab', 'b', 'row', '\u20ac', 'x'.repeat(70), 'y'.repeat(40), '1', '12'];
both('templates', join, ...parts.flatMap(a => parts.map(b => () => [a, b])));
let texts = 0;
for (let i = 0; i < 20000; i++) { const [a, b, c, d] = join('k' + i % 700, String(i % 900)); if (a !== 'k' + i % 700 + i % 900 || b !== '<k' + i % 700 + '>' || c.length !== a.length + 1 || !d.endsWith(';')) texts++; }
lines.push('wrong texts ' + texts);

// Built-ins and literals beside them.
both('replace', (t, p, r) => t.replace(p, r), ...['a  b', '', ' x ', 'aXbX', '$&'].flatMap(t => [/\s+/g, /X/, /(.)b/g, /x/y, 'X', '', {[Symbol.replace]: () => 'own'}, null].flatMap(p => ['-', '[$&$1]', undefined, m => m + m].map(r => () => [t, p, r]))));
both('replace others', (t, p, r) => String.prototype.replace.call(t, p, r), () => [12, 2, 'x'], () => [null, 'a', 'b'], () => ['aa', Object.assign(/a/g, {exec: () => null}), 'b']);
const squash = t => t.replace(/[\u200b\u00ad]/g, '').trim().replace(/\s+/g, ' ');
both('squash', squash, () => ['  a \n b\u200b '], () => ['ab']);
const exec = RegExp.prototype.exec;
RegExp.prototype.exec = function (t) { lines.push('own exec'); return exec.call(this, t); };
lines.push(attempt(squash, ' a  b'));
RegExp.prototype.exec = exec;
RegExp.prototype[Symbol.replace] = (old => { const own = function (...a) { lines.push('own replace'); return old.apply(this, a); }; own.old = old; return own; })(RegExp.prototype[Symbol.replace]);
lines.push(attempt(squash, ' a  b'));
RegExp.prototype[Symbol.replace] = RegExp.prototype[Symbol.replace].old;
lines.push(attempt(squash, ' a  b'));
both('last index', () => { const r = /a/g; r.lastIndex = 2; return ['aaa'.replace(r, 'b'), r.lastIndex, 'aaa'.replace(Object.freeze(/a/), 'b')]; }, () => []);
both('frozen', () => 'aaa'.replace(Object.freeze(/a/g), 'b'), () => []);
const order = [];
const odd = [() => ({b: 1, 2: 1, a: 1, 1: 1}), () => ({get a() { order.push('a'); return 1; }, b: 2}), () => [3, , 4], () => Object.assign([1], {x: 2}), () => 'ab', () => 5, () => null, () => undefined,
  () => new Proxy({a: 1}, {ownKeys: t => (order.push('keys'), Reflect.ownKeys(t))}), () => Object.defineProperty({a: 1}, 'h', {value: 1}), () => ({[Symbol.iterator]: 1, a: 1}), () => new Map([[1, 2]]), () => ({__proto__: {up: 1}, own: 1}),
  () => { const o = {a: 1, b: 2, c: 3}; delete o.b; return o; }];
for (const name of ['keys', 'values', 'entries']) both(name, v => Object[name](v), ...odd.map(v => () => [v()]));
both('spread', v => ({x: 0, ...v, a: 9, ...null, ...undefined}), ...odd.map(v => () => [v()]));
both('spread arrays', v => [0, ...v, 1], ...odd.map(v => () => [v()]), () => [new Set([1, 2])]);
lines.push('order ' + order.join(''));
both('create', (p, d) => { const o = Object.create(p); return [Object.getPrototypeOf(o) === p, Object.keys(o).length, Object.create(p, d)]; }, () => [null], () => [plain], () => [[1]], () => [1], () => [plain, {a: {value: 1, enumerable: true}}], () => [new Proxy({}, {})]);
both('empty', () => { const m = new Map, s = new Set; m.set(1, s); s.add(m); return [m.size, s.size, m.get(1) === s, new Map([[1, 2]]).size, new Set('aab').size, m instanceof Map, new Set(null).size]; }, () => []);
const Sym = Symbol('own'), Up = Symbol('up');
both('symbols', (o, s) => { o[s] = 1; o[s] = 2; return [o[s], o[Sym], Object.getOwnPropertySymbols(o).length]; }, () => [{}, Sym], () => [{}, Up], () => [Object.freeze({}), Sym], () => [{__proto__: {[Sym]: 5}}, Sym],
  () => [{__proto__: {set [Sym](v) { this.seen = v; }, get [Sym]() { return 'got ' + this.seen; }}}, Sym], () => [Object.create(Object.freeze({[Up]: 1})), Up], () => [[], Sym]);
both('new properties', (a, n) => { const o = {}; o.first = a; if (a) o.second = n; o.third = 3; const l = [1, 2, 3]; l.length = n; return [o, l]; }, () => [0, 0], () => [1, 2], () => [1, 5]);
Object.defineProperty(plain, 'third', {configurable: true, set(v) { this.caught = v; }});
lines.push(attempt((a, n) => { const o = {}; o.first = a; o.third = 3; return Object.keys(o); }, 1, 2));
delete plain.third;
// Collections in between.
let kept = [];
for (let i = 0; i < 30000; i++) { const v = tree(0); if (!is(v.when, Date) || is(v, Date) || tag(v) !== '[object Object]' || tag(v.children) !== ${'`[object ${Array.name}]`'}) kept.push(i); }
lines.push('after collections ' + kept);
return JSON.stringify(lines);
})()`;

// What scripts read of documents, nodes and computed styles, as Chromium answers it.
const nodes = () => {
  document.body.innerHTML = '<p id=a style="color:red;visibility:hidden" role=note>a</p><input id=b hidden><ul id=c><li>x</ul><div id=d></div>';
  const all = [...document.querySelectorAll('p,input,ul,li,div')], S = Symbol('s'), out = [];
  const root = document.querySelector('#d').attachShadow({mode: 'open'});
  root.innerHTML = '<b>in</b>';
  const read = e => {
    const doc = e.ownerDocument, style = doc.defaultView.getComputedStyle(e);
    const rect = e.getBoundingClientRect();
    return [doc.defaultView !== null, doc.activeElement === doc.body, style.display, style.visibility, style.visibility !== 'visible' ? 1 : 0, style.color, style.nothing,
      style.display === 'none', style.getPropertyValue('display'), e[S], doc[S], e.getAttribute('role'), e.hasAttribute('hidden'), e.closest('ul')?.id, e.shadowRoot === null, rect.width > 0,
      doc.compatMode, doc.characterSet, doc.nodeType, doc.documentElement.tagName, doc.body.id].join();
  };
  const round = () => all.map(read).join('|');
  for (let i = 0; i < 70; i++) out.push(round());
  const count = new Set(out).size, first = out[0], after = [];
  all[0].style.display = 'none';
  after.push(read(all[0]));
  document.body.focus(); all[1].hidden = false; all[1].focus();
  after.push(read(all[2]).split(',')[1]);
  all[0][S] = 'own'; document[S] = 'doc';
  after.push(read(all[0]).split('rgb(255, 0, 0)')[1]);
  Node.prototype[S] = 'up';
  after.push(read(all[1]).split('rgb(')[1].split(')')[1]);
  delete all[0][S]; delete document[S];
  after.push(read(all[0]).split('rgb(255, 0, 0)')[1]);
  delete Node.prototype[S];
  after.push(round() === first);
  Object.defineProperty(document, 'activeElement', {configurable: true, value: document.body});
  after.push(read(all[2]).split(',')[1]);
  delete document.activeElement;
  after.push(read(all[2]).split(',')[1]);
  const parsed = new DOMParser().parseFromString('<p>', 'text/html');
  const view = d => [d.defaultView === null, d.activeElement === d.body, d.compatMode, d.URL === document.URL].join();
  for (let i = 0; i < 70; i++) view(i & 1 ? parsed : document);
  after.push(view(parsed), view(document));
  const old = CSSStyleDeclaration.prototype.getPropertyValue;
  CSSStyleDeclaration.prototype.getPropertyValue = () => 'changed';
  after.push(read(all[3]).includes('changed'));
  CSSStyleDeclaration.prototype.getPropertyValue = old;
  after.push(root.activeElement === null, [...root.children].map(e => getComputedStyle(e).display).join());
  return JSON.stringify([count, first, after]);
};

const run = async (page, isolated) => {
  const cdp = await page.context().newCDPSession(page);
  const {frameTree} = await cdp.send('Page.getFrameTree');
  const contextId = isolated ? (await cdp.send('Page.createIsolatedWorld', {frameId: frameTree.frame.id, worldName: 'test'})).executionContextId : undefined;
  return async expression => {
    const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression, contextId, returnByValue: true});
    assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
    return JSON.parse(result.value);
  };
};
const wanted = [1, 'true,true,block,hidden,1,rgb(255, 0, 0),,false,block,,,note,false,,true,true,BackCompat,UTF-8,9,HTML,' + '|' +
  'true,true,none,visible,0,rgb(0, 0, 0),,true,none,,,,true,,true,false,BackCompat,UTF-8,9,HTML,' + '|' +
  'true,true,block,visible,0,rgb(0, 0, 0),,false,block,,,,false,c,true,true,BackCompat,UTF-8,9,HTML,' + '|' +
  'true,true,list-item,visible,0,rgb(0, 0, 0),,false,list-item,,,,false,c,true,true,BackCompat,UTF-8,9,HTML,' + '|' +
  'true,true,block,visible,0,rgb(0, 0, 0),,false,block,,,,false,,false,true,BackCompat,UTF-8,9,HTML,',
  ['true,true,none,hidden,1,rgb(255, 0, 0),,true,none,,,note,false,,true,false,BackCompat,UTF-8,9,HTML,',
   'false',
   ',,true,none,own,doc,note,false,,true,false,BackCompat,UTF-8,9,HTML,',
   ',,false,inline-block,up,doc,,false,,true,true,BackCompat,UTF-8,9,HTML,',
   ',,true,none,up,up,note,false,,true,false,BackCompat,UTF-8,9,HTML,',
   false,
   'true',
   'false',
   'true,true,BackCompat,true',
   'false,false,BackCompat,true',
   true,
   true,
   'inline']];

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const expected = JSON.parse(runInNewContext(results));
  for (const isolated of [false, true]) {
    const page = await browser.newPage(), evaluate = await run(page, isolated);
    assert.deepEqual(await evaluate(`(${nodes})()`), wanted);
    assert.deepEqual(await evaluate(results), expected);
    await page.close();
  }
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
