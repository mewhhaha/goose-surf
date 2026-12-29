// What locators and accessibility trees ask elements most is answered without
// running its JavaScript: matches, closest, contains, checkVisibility, how far
// something is scrolled. An argument that isn't plain still gets the JavaScript's
// answer, which must be the same. KS_HOST names a native host; without it the
// Node host runs.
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

const html = quirks => `${quirks ? '' : '<!doctype html>'}<style>.a{overflow:auto;height:40px;width:60px}.b{content-visibility:hidden}
.c{display:none}.d{display:contents}.e{visibility:hidden}.f{zoom:2}.g{height:3000px;width:900px}.h{display:inline}</style><body><main></main>`;
// Several documents, shadow trees and detached nodes that change at random.
const atRandom = seed => {
  const any = n => (seed = seed * 16807 % 2147483647) % n, one = l => l[any(l.length)], wrong = [];
  const xml = new DOMParser().parseFromString('<r class="A"><k id="a">t</k><![CDATA[c]]><!--x--></r>', 'text/xml');
  const other = document.implementation.createHTMLDocument(''), quirky = new DOMParser().parseFromString('<p class=A></p>', 'text/html');
  const main = document.querySelector('main'), docs = [document, other, quirky, xml], roots = [main, other.body, quirky.body, xml.documentElement];
  const nodes = [...roots, ...docs, ...xml.documentElement.childNodes, document.createDocumentFragment()];
  const tags = ['div', 'div', 'P', 'span', 'slot', 'template', 'details', 'select', 'option', 'input', 'svg'];
  const selectors = ['.a', '.A', '#a', '#A', 'DIV', 'div p, .b', 'main *', ':scope', ':first-child', '[id]', '[ID=A i]', ':not(.a)', ':has(p)', ':empty', ':host *', '[', '', 'x|p'];
  const say = f => { try { return f(); } catch (e) { return `${e.name}: ${e.message}`; } };
  const same = (what, a, b) => { a = say(a); b = say(b); if (a !== b) wrong.push(`${what}: ${a?.nodeName || a}, not ${b?.nodeName || b}`); };
  for (let step = 0; step < 700; step++) {
    const n = one(nodes), to = one(nodes), what = any(12);
    try {
      if (what < 4) { const d = one(docs); nodes.push(to.appendChild(any(5) ? d.createElement(one(tags)) : d.createTextNode(one(['', 'text'])))); }
      else if (what < 6) n.setAttribute(one(['class', 'id', 'slot']), one([...'abcdefghAB']));
      else if (what < 8 && !roots.includes(n) && !docs.includes(n)) any(2) ? n.remove() : to.appendChild(n);
      else if (what === 8 && n.localName === 'div') {
        const s = n.attachShadow({mode: one(['open', 'closed']), slotAssignment: one(['named', 'manual'])});
        s.innerHTML = '<div class=b><slot></slot></div><slot name=a></slot>';
        nodes.push(s, ...s.querySelectorAll('*'));
      } else if (what === 9) n.toggleAttribute?.('open');
      else if (what === 10 && n.content) nodes.push(n.content);
      else if (what === 11) { n.scrollTop = any(200); n.scrollLeft = any(50); }
    } catch {} // trees that can't be
    for (let i = 0; i < 4; i++) {
      const e = one(nodes), f = one(nodes), selector = one(selectors), at = `step ${step}, ${e.nodeName}`;
      let up = f, sibling = e.parentNode?.firstChild;
      while (up && up !== e) up = up.parentNode;
      same(`${at} contains ${f.nodeName}`, () => e.contains(f), () => up === e);
      if (e.nodeType === 1) {
        same(`${at} matches ${selector}`, () => e.matches(selector), () => e.matches(new String(selector)));
        same(`${at} closest ${selector}`, () => e.closest(selector), () => e.closest(new String(selector)));
        same(`${at} checkVisibility`, () => e.checkVisibility(), () => e.checkVisibility({}));
        const shadow = e.parentNode?.shadowRoot;
        same(`${at} assignedSlot`, () => e.assignedSlot, () => shadow && [...shadow.querySelectorAll('slot')].find(s => s.assignedNodes().includes(e)) || null);
      } else same(`${at} nodeValue`, () => e.nodeValue, () => e.data ?? null);
      if (e.nodeType < 9 || e.nodeType === 11) {
        const text = x => x.nodeType === 3 || x.nodeType === 4 ? x.data : x.nodeType === 8 ? '' : [...x.childNodes].map(text).join('');
        same(`${at} textContent`, () => e.textContent, () => e.nodeType === 8 ? e.data : text(e));
      }
    }
  }
  main.replaceWith(document.createElement('main'));
  return wrong.slice(0, 5);
};
const edges = () => {
  const say = f => { try { const v = f(); return v?.nodeName ?? v; } catch (e) { return `${e.name}: ${e.message}`; } }, out = {};
  const main = document.querySelector('main'), E = Element.prototype, N = Node.prototype, get = (o, k) => Object.getOwnPropertyDescriptor(o, k).get;
  const attribute = document.createAttribute('q');
  attribute.value = 'v';
  out.wrong = [() => E.closest.call({}, 'p'), () => N.contains.call({}, main), () => main.contains({}), () => main.contains(),
    () => get(N, 'nodeValue').call({}), () => E.checkVisibility.call({})].map(f => String(say(f)).split(':')[0]);
  out.given = [main.contains(null), main.contains(undefined), main.contains(main), attribute.nodeValue, attribute.textContent, document.nodeValue, document.textContent, document.doctype?.textContent ?? null];
  main.innerHTML = '<div class=a><p class=g>x</p></div><div class="a f"><p class=g>x</p></div><b class=a>x</b>';
  const [plain, zoomed, inline] = main.children;
  for (const e of main.children) { e.scrollTop = 41; e.scrollLeft = 7; }
  out.scrolled = [plain, zoomed, inline].map(e => [e.scrollTop, e.scrollLeft]);
  plain.style.display = 'none';
  out.hidden = [plain.scrollTop, plain.checkVisibility(), plain.firstChild.checkVisibility()];
  main.innerHTML = '<p class=g style="width:5000px">x</p>';
  scrollTo(5, 77);
  const root = document.scrollingElement, body = document.compatMode === 'BackCompat' ? document.documentElement : document.body;
  out.page = [root.scrollTop, root.scrollLeft, body.scrollTop];
  scrollTo(0, 0);
  const far = document.implementation.createHTMLDocument('');
  far.documentElement.prepend(far.createElementNS('http://www.w3.org/2000/svg', 'head'));
  out.head = [far.head === far.querySelectorAll('head')[1], say(() => new DOMParser().parseFromString('<r><head/></r>', 'text/xml').head)];
  far.head.remove();
  out.head.push(far.head);
  // What a page puts in place on one node counts.
  main.matches = () => 'mine';
  out.mine = [main.matches('p'), E.matches.call(main, 'main')];
  delete main.matches;
  main.textContent = '';
  return out;
};
const want = quirks => ({
  wrong: Array(6).fill('TypeError'), given: [false, false, true, 'v', 'v', null, null, null], scrolled: [[41, 7], [41, 7], [0, 0]],
  hidden: [0, false, false], page: [77, 5, 0], head: [true, null, null], mine: ['mine', true],
});
const loop = () => {
  document.querySelector('main').innerHTML = '<p><b>x</b></p>'.repeat(200);
  const all = [...document.querySelectorAll('main *')], best = {}, no = {}, div = new String('div');
  for (let i = 0; i < 9; i++) {
    for (const [name, ask] of Object.entries({plain: e => e.matches('div') || e.closest('div') || e.checkVisibility(), given: e => e.matches(div) || e.closest(div) || e.checkVisibility(no)})) {
      const from = performance.now();
      for (const e of all) ask(e);
      best[name] = Math.min(best[name] ?? Infinity, performance.now() - from);
    }
  }
  return best;
};

try {
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url), page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
  for (const quirks of [false, true]) {
    await page.setContent(html(quirks));
    const frameId = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
    const {executionContextId} = await cdp.send('Page.createIsolatedWorld', {frameId, worldName: 'tool'});
    const run = async (f, contextId, ...args) => {
      const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression: `(${f})(...${JSON.stringify(args)})`, contextId, returnByValue: true});
      assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
      return result.value;
    };
    if (!quirks) {
      const {plain, given} = await run(loop), times = `${plain.toFixed(1)} ms, ${given.toFixed(1)} from the JavaScript`;
      console.log(times);
      assert.ok(plain < 0.4 * given, times);
    }
    for (const id of [undefined, executionContextId]) {
      assert.deepEqual(await run(edges, id), want(quirks));
      assert.deepEqual(await run(atRandom, id, id ? 5 : 3), []);
    }
  }
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
