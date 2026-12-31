// Closures, small arrays and simple members of nodes in compiled code. What scripts make is compared with
// Node's, also when much of it dies on the way. What nodes say is compared with the same functions before they
// are compiled, and in part with what is written here. KS_HOST names a native host; without it the Node host runs.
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

const scripts = String.raw`(() => {
const lines = [], none = () => 0;
const attempt = (f, ...a) => { try { return JSON.stringify(f(...a)) ?? 'undefined'; } catch (e) { return 'threw ' + e.name; } };
const both = (name, f, ...sets) => {
  for (const a of sets) lines.push(name + ' new ' + attempt(f, ...a));
  for (let i = 0; i < 300; i++) attempt(f, ...sets[0]);
  for (const a of sets) lines.push(name + ' compiled ' + attempt(f, ...a));
};

// Closures: what they capture, what they are, and that each is its own.
both('counter', n => { let c = 0; const up = () => ++c, down = () => --c, get = () => c; for (let i = 0; i < n; i++) up(); down(); return [get(), up === down, get()]; }, [5], [0], [50]);
both('loop variables', n => { const l = []; for (let i = 0; i < n; i++) l.push(() => i); return l.map(f => f()); }, [3], [9], [40]);
both('kinds', () => {
  const x = 1, arrow = () => x, plain = function () { return x; }, named = function own() { return typeof own; }, o = { method() { return x; }, get g() { return x; } }, gen = function* () { yield x; }, wait = async () => x;
  const made = f => { try { return typeof new f(); } catch (e) { return e.name; } };
  return [arrow, plain, named, o.method, gen, wait].map(f => [typeof f, f.name, f.length, made(f), 'prototype' in f, Object.getPrototypeOf(f) === Function.prototype, Object.isExtensible(f), Object.keys(f).length]).concat([[named(), o.g, [...gen()].length]]);
}, []);
both('prototypes', n => { const l = []; for (let i = 0; i < n; i++) { const F = function (v) { this.v = v + i; }; F.prototype.get = function () { return this.v; }; l.push(new F(1).get(), F.prototype.constructor === F); } return l; }, [3], [9]);
both('properties', n => { const f = () => n; f.own = n; f.name2 = 'x'; const g = () => n; return [f.own, f.name2, g.own, 'own' in g, f.call(null), g.apply(null, [])]; }, [3], ['t']);
both('this', function () { const f = () => this && this.k, g = function () { return this === undefined ? 'none' : typeof this; }; return [f(), g(), g.call({}), f.call({k: 2})]; }, []);

// Arrays: literals, growth past each capacity, holes, spread, frozen ones.
both('literals', x => [[], [x], [x, x], [x, x, x], [x, x, x, x], [x, x, x, x, x], [[x], [[x]], []], [, x, , ], [...[x, x], x, ...'ab', ...[]]], [1], ['t'], [null]);
both('push', n => { const l = []; let r = 0; for (let i = 0; i < n; i++) r += l.push(i); return [r, l.length, l]; }, [5], [0], [1], [4], [8], [9], [33], [70], [300]);
both('push two', n => { const l = [0]; for (let i = 0; i < n; i++) l.push(i, -i); return l; }, [3], [1], [2], [16], [40]);
both('several at once', n => { const a = [], b = [], c = []; for (let i = 0; i < n; i++) { a.push(i); b.push('b' + i); if (i % 3 === 0) c.push([i]); } a.length = n >> 1; a.push('end'); return [a, b, c]; }, [7], [3], [20], [66]);
both('refused', f => { const l = f([1, 2]); try { l.push(3); } catch (e) { return [l, e.name]; } return l; }, [x => x], [Object.freeze], [Object.seal], [Object.preventExtensions], [x => Object.defineProperty(x, 'length', {writable: false})], [x => Object.assign(x, {name: 1})]);
both('objects', n => { const l = []; for (let i = 0; i < n; i++) { const o = {}; if (i & 1) o.a = i; o.b = []; o.b.push(o.a); l.push(o); } return l; }, [4], [30]);
class Kept extends Array {}
both('subclass', n => { const l = new Kept(); for (let i = 0; i < n; i++) l.push(i); return [l.length, l instanceof Kept, l.map(x => x + 1) instanceof Kept, [...l]]; }, [3], [12]);

// A tree is copied and compared by closures of each call, again and again; most of it is garbage soon.
const tree = (d, w) => ({name: 'n' + d, kids: d ? Array.from({length: w}, () => tree(d - 1, w)) : []});
const copy = (root, seen) => {
  let count = 0;
  const visit = node => {
    const values = []; let same = seen.has(node); const old = seen.get(node);
    const expect = v => { same = same && old[values.length] === v; values.push(v); };
    const done = n => { seen.set(node, values); count++; return {same, n}; };
    const out = [node.name, {}], child = c => { const s = visit(c); out.push(s.n); expect(c); same = same && s.same; };
    expect(node.name);
    for (const c of node.kids) child(c);
    expect(node.kids.length);
    return done(same ? [[count]] : out);
  };
  return [visit(root), count];
};
const root = tree(5, 4), seen = new Map(), sums = [];
for (let i = 0; i < 24; i++) {
  if (i % 5 === 4) root.kids[i % 4].kids[1].name += '!';
  const [r, count] = copy(root, seen), text = JSON.stringify(r);
  let h = 0; for (let k = 0; k < text.length; k += 7) h = (h * 31 + text.charCodeAt(k)) | 0;
  sums.push([r.same, count, text.length, h]);
}
lines.push('tree ' + JSON.stringify(sums));

// Old arrays stay whole while callbacks of built-ins make many new ones.
const old = Array.from({length: 2000}, (_, i) => { const l = []; for (let k = 0; k <= i % 11; k++) l.push(i + k); return l; });
let bad = 0;
for (let turn = 0; turn < 12; turn++) {
  const made = old.map((l, i) => { const c = [], f = () => c; for (const x of l) c.push(x); f().push(turn); if (i % 7 === turn % 7) l.push(i); return c; });
  made.sort((a, b) => { const p = [a[0], b[0]], q = []; q.push(p[0] - p[1]); return q[0]; });
  for (const c of made) if (c.at(-1) !== turn || c.some((x, k) => k && k < c.length - 1 && x !== c[0] && x !== c[0] + k)) bad++;
}
lines.push('kept ' + bad + ' ' + old.reduce((n, l) => n + l.length + l.at(-1), 0));
return lines;
})()`;

const nodes = String.raw`async () => {
const lines = [], sources = {
  members: 'const o = []; for (const n of l) { const v = []; v.push(n.nodeType, n.nodeName, n.localName, n.nodeValue, at(n.ownerDocument), at(n.parentNode), at(n.parentElement), at(n.firstChild), at(n.lastChild), at(n.nextSibling), at(n.previousSibling), n.shadowRoot === undefined ? "no" : at(n.shadowRoot), n.hasChildNodes(), n.scrollTop, n.scrollLeft, n.popover === undefined ? "no" : n.popover); o.push(v); } return o;',
  tests: 'let s = ""; for (const n of l) { if (n.scrollTop) s += "t"; if (n.scrollLeft) s += "l"; if (n.nodeType === 1) s += "e"; if (n.nodeName === "DIV") s += "d"; if (n.shadowRoot) s += "s"; if (n.firstChild) s += "f"; if (n.popover) s += "p"; s += ","; } return s;',
  getters: 'const o = []; for (const n of l) { const v = [at(first.call(n)), at(next.call(n)), type.call(n)]; for (let c = first.call(n); c; c = next.call(c)) v.push(at(c)); o.push(v); } return o;',
};
const get = name => Object.getOwnPropertyDescriptor(Node.prototype, name).get;
const make = () => Object.fromEntries(Object.entries(sources).map(([k, body]) => [k, new Function('at', 'first', 'next', 'type', 'return l => {' + body + '}')(at, get('firstChild'), get('nextSibling'), get('nodeType'))]));
const ids = new Map(), at = n => n === null || n === undefined ? String(n) : (ids.has(n) || ids.set(n, ids.size), ids.get(n));
const all = [];
const collect = n => { all.push(n); for (const c of n.childNodes) collect(c); };
collect(document);
const loose = document.createElement('section'); loose.append('text', document.createComment('c'), document.createElement('Div')); collect(loose);
collect(new DOMParser().parseFromString('<a><B x="1">t</B><p:c xmlns:p="urn:p"/></a>', 'text/xml'));
collect(document.implementation.createHTMLDocument('other'));
collect(document.querySelector('template').content);
collect(document.querySelector('#host').shadowRoot);
all.push(document.createElementNS('urn:x', 'x:Div'), document.createElementNS('http://www.w3.org/1999/xhtml', 'h:div'), document.createAttribute('title'));
const kept = make();
for (let i = 0; i < 40; i++) for (const f of Object.values(kept)) f(all);
const check = title => { const cold = make(); for (const k in kept) { const a = JSON.stringify(kept[k](all)), b = JSON.stringify(cold[k](all)); lines.push([title, k, a === b]); } };
check('start');
const box = document.querySelector('#box'), said = n => JSON.parse(JSON.stringify(kept.members([n])))[0];
const told = [];
told.push(said(box).slice(0, 4).concat(said(box).slice(13)));
box.scrollTop = 30; box.scrollLeft = 7; told.push(said(box).slice(13)); check('scrolled');
box.firstElementChild.style.height = '20px'; told.push(said(box).slice(13, 14)); check('shorter');
box.setAttribute('popover', ''); told.push(said(box).at(-1)); box.setAttribute('popover', 'hint'); told.push(said(box).at(-1)); box.setAttribute('popover', 'odd'); told.push(said(box).at(-1)); check('popover'); box.removeAttribute('popover'); told.push(said(box).at(-1));
Object.defineProperty(box, 'nodeName', {value: 'own', configurable: true}); box.scrollTop2 = 1; told.push(said(box)[1]); check('own'); delete box.nodeName; told.push(said(box)[1]);
Object.defineProperty(HTMLDivElement.prototype, 'nodeType', {get: () => 'changed', configurable: true}); told.push(said(box)[0], said(document.body)[0]); check('prototype'); delete HTMLDivElement.prototype.nodeType; told.push(said(box)[0]);
const p = document.createElement('p'); box.append(p); told.push(at(p) === said(box)[8]); check('added'); p.remove(); check('removed');
const text = document.createTextNode('one'); all.push(text); told.push(said(text)[3]); text.data = 'two'; told.push(said(text)[3]); check('text');
document.body.insertAdjacentHTML('beforeend', '<form name="nodeType"></form><img name="documentElement"><iframe srcdoc="<p>in"></iframe>');
await new Promise(yes => document.querySelector('iframe').onload = yes);
collect(document.querySelector('iframe').contentDocument); collect(document.body.lastChild); check('frame');
try { HTMLElement.prototype.popover; told.push('read'); } catch (e) { told.push(e.name); }
try { get('nodeType').call({}); told.push('read'); } catch (e) { told.push(e.name); }
return {lines, told};
}`;

let browser;
try {
  let said = '';
  const at = await new Promise(yes => host.stdout.on('data', x => { const m = /ws:\/\/\S+(?=\s)/.exec(said += x); if (m) yes(m[0]); }));
  browser = await chromium.connectOverCDP(at);
  const page = await (await browser.newContext()).newPage();
  const expected = JSON.parse(JSON.stringify(runInNewContext(scripts))), got = await page.evaluate(scripts);
  assert.equal(got.length, expected.length);
  for (let i = 0; i < expected.length; i++) assert.equal(got[i], expected[i]);

  await page.setContent(`<!doctype html><title>t</title><style>#box{width:50px;height:50px;overflow:scroll}#box div{width:300px;height:300px}</style>
<div id=box><div>a</div></div><div id=host><i>light</i></div><template><b>in</b></template><!-- note --><svg><linearGradient/><text>x</text></svg><p popover=manual>p</p><details open><summary>s</summary></details>
<script>host.attachShadow({mode: 'open'}).innerHTML = '<slot></slot>'</script>`);
  const {lines, told} = await page.evaluate(`(${nodes})()`);
  for (const [title, name, same] of lines) assert.ok(same, `${title}: ${name}`);
  assert.deepEqual(told, [[1, 'DIV', 'div', null, 0, 0, null], [30, 7, null], [0], 'auto', 'hint', 'manual', null, 'own', 'DIV', 'changed', 1, 1, true, 'one', 'two', 'TypeError', 'TypeError']);
  console.log(`closures, small arrays and members of nodes: ${expected.length + lines.length + told.length} results`);
} finally {
  await browser?.close().catch(() => {});
  host.kill();
  await exited;
}
