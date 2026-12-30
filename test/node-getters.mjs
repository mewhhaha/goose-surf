// Loops that read and test inherited getters of many kinds of nodes, in the
// page's own world and in an isolated one, before and after they are compiled:
// getters that call themselves deep down, throw, or are replaced in the middle,
// prototypes that change, properties in the way, names in XML and with prefixes.
// KS_HOST names a native host, without it the Node host runs. CHROMIUM names a
// Chromium to try the expectations on instead.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = !process.env.CHROMIUM && spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');

const html = `<!doctype html><body><main><form id=f><input name=tagName><input name=nodeName></form>
<div id=shadow></div><ul>${'<li><a href="#x">a</a> <b>b<i>c</i></b><br><svg><path/><linearGradient/></svg><p hidden><em></em></p></li>'.repeat(12)}</ul></main>`;

const run = own => {
  const results = {};
  const names = ['DIV', 'path', 'LI', 'linearGradient'];
  // One place each for a read, a truth test and a comparison, for all kinds of nodes.
  const walk = node => {
    let text = '', count = 0;
    for (let n = node; n;) {
      if (n.nodeType === 1) count += names.indexOf(n.tagName) + 2;
      if (n.nodeName === 'LI') count += 1000;
      if (n.nodeName !== '#text') text += n.nodeName[0];
      if (n.parentElement) count += 3;
      if (!n.nextSibling) count += 5;
      if (n.shadowRoot) count += 100000;
      if (n.missing) count += 1e9;
      if (n.missing === 'x') count += 1e9;
      if (n.hidden) count += 7;
      let next = n.firstChild;
      while (!next && n !== node) { next = n.nextSibling; n = n.parentNode; }
      if (n === node && !next) break;
      n = next;
    }
    return count + ' ' + text.length + ' ' + text.slice(0, 40);
  };
  const all = document.querySelector('main');
  if (own) document.querySelector('#shadow').attachShadow({mode: 'open'});
  const twice = (name, f) => { const first = f(); let last; for (let i = 0; i < 40; i++) last = f(); results[name] = first === last ? first : [first, last]; };
  twice('walk', () => walk(all));

  // Names.
  const xml = new DOMParser().parseFromString('<Root><li/><x:Li xmlns:x="u"/><h:div xmlns:h="http://www.w3.org/1999/xhtml"/></Root>', 'text/xml');
  const odd = [document.createElementNS('http://www.w3.org/1999/xhtml', 'p:Li'), document.createElementNS('u', 'li'), document.createElementNS('http://www.w3.org/1999/xhtml', 'LI'),
    document.createElement('LI'), document.createElement('x-é'), document.createTextNode('t'), document.createComment('c'), document, document.doctype, document.createDocumentFragment(),
    ...xml.querySelectorAll('*'), document.adoptNode(xml.querySelector('li')), document.importNode(xml.documentElement, true).lastChild, document.implementation.createHTMLDocument().body];
  twice('names', () => odd.map(n => n.nodeName + '/' + n.tagName).join());
  const tagName = Object.getOwnPropertyDescriptor(Element.prototype, 'tagName').get;
  for (const wrong of [{}, Element.prototype, null, 5]) { let threw = false; try { tagName.call(wrong); } catch (e) { threw = e instanceof TypeError; } results.wrong = (results.wrong ?? '') + threw; }

  // Getters of a class, called from tests that were fused before the first of them was seen.
  class A { constructor(n) { this.n = n; } get next() { return this.n ? new A(this.n - 1) : null; } get kind() { return this.n % 2 ? 'odd' : 'even'; } }
  class B extends A { get kind() { return this.n > 2 ? super.kind : 'odd'; } }
  const odds = list => { let r = 0; for (const o of list) { if (o.kind === 'odd') r++; if (o.next) r += 10; if (o.flag) r += 100; } return r; };
  const plain = Array.from({length: 50}, (_, i) => ({kind: i % 3 ? 'odd' : 'x', next: i % 2, flag: i === 7}));
  twice('plain', () => odds(plain));
  const mixed = plain.flatMap((o, i) => [o, new A(i), new B(i), Object.create(o)]);
  twice('mixed', () => odds(mixed));

  // Deep down, and without an end.
  class Deep { constructor(n) { this.n = n; }
    get end() { if (this.n === 0) return 'end'; this.n--; if (this.end === 'end') return 'end'; return 'lost'; }
    get some() { if (this.n === 0) return 1; this.n--; if (this.some) return 1; return 0; }
    get forever() { if (this.forever) return 1; return 0; }
    get always() { if (this.always === 'x') return 1; return 0; } }
  twice('deep', () => new Deep(250).end + new Deep(250).some);
  for (const key of ['forever', 'always']) twice(key, () => { try { return new Deep(0)[key]; } catch (e) { return e instanceof RangeError; } });
  twice('deep again', () => new Deep(250).end + new Deep(250).some);

  // A test that is still waiting for its answer when the same test, further in, meets its first getter.
  class Late { get z() { return 's'; } }
  class Falsy { get z() { return 0; } }
  let astray = 0;
  for (const what of ['o.z', 'o.z === "s"']) for (const at of [0, 10, 13, 100, 103, 1000, 1003]) for (const turns of [3, 300]) {
    const test = Function('o', 'turns', `let r = 0; for (let i = 0; i < turns; i++) if (${what}) r += 1; else r += 10; return r`);
    let reads = at;
    const proxy = answer => new Proxy({}, {get() { if (reads-- === 0) { test(new Late(), turns); test(new Falsy(), turns); } return answer; }});
    for (let i = 0; i < 30 || reads > -5; i++) {
      const answer = i & 1 ? 's' : 0, right = answer ? turns : 10 * turns;
      if (test({z: answer}, turns) !== right || test(proxy(answer), turns) !== right) astray++;
    }
  }
  results.astray = astray;

  // Getters that throw, from inside loops that catch.
  class Throws { constructor(n) { this.n = n; } get x() { if (this.n % 3 === 0) throw new Error('n' + this.n); return this.n % 3 === 1 ? 's' : ''; } }
  const catches = list => { let r = ''; for (const o of list) { try { if (o.x) r += 't'; if (o.x === 's') r += 's'; } catch (e) { r += e.message; } finally { r += '.'; } } return r; };
  twice('throws', () => catches(Array.from({length: 8}, (_, i) => new Throws(i))));

  // Replaced in the middle of a loop that is compiled, in every way there is.
  const items = [...document.querySelectorAll('li, a, b, path')], proto = own ? Node.prototype : null;
  const look = (list, at, change) => { let r = 0; for (let i = 0; i < list.length; i++) { if (i === at) change(list[i]); const n = list[i]; if (n.extra) r += 1; if (n.extra === 'yes') r += 100; r += n.extra === undefined ? 0 : 10000; } return r; };
  twice('no change', () => look(items, -1));
  const P = Node.prototype, changed = [];
  const define = d => () => Object.defineProperty(P, 'extra', {configurable: true, ...d});
  for (let again = 0; again < 3; again++) {
    changed.push(look(items, 5, define({get() { return this.nodeType; }})), look(items, 9, define({get() { return 'yes'; }})), look(items, 9, define({value: 'yes'})),
      look(items, 9, define({get() { return ''; }})), look(items, 20, () => Object.defineProperty(Element.prototype, 'extra', {configurable: true, get() { return 'yes'; }})),
      look(items, 11, () => delete Element.prototype.extra), look(items, 30, () => delete P.extra),
      look(items, 3, n => Object.defineProperty(n, 'extra', {configurable: true, value: 'yes'})), look(items, 3, n => delete n.extra));
  }
  results.changed = changed.join();
  let threw = 0;
  for (let i = 0; i < 60; i++) try { look(items, i % 50, define({get() { throw new RangeError(); }})); } catch (e) { threw += e instanceof RangeError; } finally { delete P.extra; }
  results.threw = threw;
  if (own) {
    // The page's own getters take the place of the browser's.
    const parent = Object.getOwnPropertyDescriptor(P, 'parentElement');
    let calls = 0;
    Object.defineProperty(P, 'parentElement', {configurable: true, get() { calls++; return this.nodeName === 'A' ? null : parent.get.call(this); }});
    twice('replaced', () => { const before = calls, r = walk(all); return r + ' ' + (calls - before); });
    Object.defineProperty(P, 'parentElement', parent);
    // An element with another prototype, and one with a property in the way.
    const b = document.querySelector('b');
    Object.setPrototypeOf(b, Object.create(HTMLElement.prototype, {nodeName: {get() { return 'LI'; }}, shadowRoot: {value: 1}}));
    twice('prototype', () => walk(all));
    Object.setPrototypeOf(b, HTMLElement.prototype);
    Object.defineProperty(b, 'nextSibling', {configurable: true, value: null});
    twice('in the way', () => { let r = 0; for (const n of document.querySelectorAll('b')) if (!n.nextSibling) r++; return r; });
    delete b.nextSibling;
  }
  // Far up through the getter of a page, and with much thrown away on the way.
  let tree = document.createElement('div'), leaf = tree;
  for (let i = 0; i < 200; i++) leaf = leaf.appendChild(document.createElement(i % 2 ? 'i' : 'b'));
  Object.defineProperty(P, 'depth', {configurable: true, get() { if (this.parentNode) return this.parentNode.depth + 1; return 0; }});
  Object.defineProperty(P, 'nested', {configurable: true, get() { const junk = Array.from({length: 40}, (_, i) => ({i})); if (this.firstChild) { if (this.firstChild.nested) return true; } return junk.length === 40; }});
  twice('depth', () => leaf.depth + ' ' + tree.nested);
  delete P.depth; delete P.nested;
  twice('walk again', () => walk(all));
  return JSON.stringify(results);
};

try {
  let browser;
  if (host) {
    let said = '';
    while (!/ws:\S+/.test(said)) said += String((await once(host.stdout, 'data'))[0]);
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(said)[0]);
  } else browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  const page = await (await browser.newContext()).newPage();
  await page.setContent(html);
  const cdp = await page.context().newCDPSession(page);
  const {frameTree} = await cdp.send('Page.getFrameTree');
  const evaluate = async (own, contextId) => {
    const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression: `(${run})(${own})`, contextId, returnByValue: true});
    assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
    return JSON.parse(result.value);
  };
  const got = {own: await evaluate(true)};
  const {executionContextId} = await cdp.send('Page.createIsolatedWorld', {frameId: frameTree.frame.id, worldName: 'other'});
  got.isolated = await evaluate(false, executionContextId);
  got.isolatedAgain = await evaluate(false, executionContextId);
  // As in Chromium.
  const both = {
    "walk": "113224 134 MundefinedIIDULABIBsplPELABIBsplPELABIBs",
    "names": "P:LI/P:LI,li/li,LI/LI,LI/LI,X-é/X-é,#text/undefined,#comment/undefined,#document/undefined,html/undefined,#document-fragment/undefined,Root/Root,li/li,x:Li/x:Li,h:div/h:div,li/li,H:DIV/H:DIV,BODY/BODY",
    "wrong": "truetruetruetrue",
    "plain": 383,
    "mixed": 1798,
    "deep": "end1",
    "astray": 0,
    "forever": true,
    "always": true,
    "deep again": "end1",
    "throws": "n0.ts..n3.ts..n6.ts.",
    "no change": 0,
    "changed": "430043,483948,484848,480909,482828,481111,300000,10101,0,430043,483948,484848,480909,482828,481111,300000,10101,0,430043,483948,484848,480909,482828,481111,300000,10101,0",
    "threw": 58,
    "depth": "200 true",
    "walk again": "113224 134 MundefinedIIDULABIBsplPELABIBsplPELABIBs",
  };
  const own = {
    "replaced": "113188 134 MundefinedIIDULABIBsplPELABIBsplPELABIBs 175",
    "prototype": "214224 134 MundefinedIIDULALIBsplPELABIBsplPELABIBs",
    "in the way": 1,
  };
  assert.deepEqual(got, {own: {...both, ...own}, isolated: both, isolatedAgain: both});
  await browser.close();
  console.log('ok   nodeGetters');
} finally {
  if (host) {
    if (host.exitCode === null) host.kill();
    await exited;
  }
}
