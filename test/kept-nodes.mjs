// Shadow roots, document fragments, comments, the text of parsed HTML and
// compiled patterns are collected once nothing can reach them, and never before.
// Random changes to a page are checked against a model that has only a number
// for each text, so that the model itself keeps no text alive. KS_HOST names a
// native host, without it the Node host runs, and with KS_REAL Chromium does.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const real = !!process.env.KS_REAL, native = process.env.KS_HOST;
const seed = +(process.env.KS_SEED || 1), rounds = +(process.env.KS_ROUNDS || 12);

const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>kept nodes</title><body>'); });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

const inPage = () => {
  // Text number n, always the same. Short text is shared, long text isn't.
  const text = n => {
    let x = n * 2654435761 >>> 0, s = 't' + n;
    const len = [3, 40, 127, 129, 300, 2000][x % 6];
    while (s.length < len) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; s += ' ' + (x >>> 8).toString(36) + (x % 5 ? '' : '\u00e9\u4e2d'); }
    return s;
  };
  const el = (tag, parent = document.body) => parent.appendChild(document.createElement(tag));
  const same = (got, want, what) => { if (got !== want) throw Error(`${what}: ${JSON.stringify(String(got).slice(0, 90))} instead of ${JSON.stringify(String(want).slice(0, 90))}`); };
  const width = n => n % 700 + 1;
  customElements.define('x-card', class extends HTMLElement {
    static observedAttributes = ['title'];
    constructor() { super(); this.attachShadow({mode: 'open'}).innerHTML = '<style>:host { display: block } ::slotted(i) { display: block; width: 77px }</style><p><!--card--></p><slot></slot>'; }
    attributeChangedCallback(name, was, now) { this.shadowRoot.querySelector('p').append(now); }
  });
  const kinds = {
    card(n) {
      const e = el('div'); e.innerHTML = `<x-card title="${text(n)}"><i>${text(n + 1)}</i></x-card>`;
      const x = e.firstChild, r = x.shadowRoot;
      return [e, () => {
        same(r.querySelector('p').textContent, text(n), 'shadow text'); same(r.host, x, 'host'); same(x.firstChild.offsetWidth, 77, 'slotted width');
        same(r.querySelector('slot').assignedNodes()[0], x.firstChild, 'assigned'); same(r.querySelector('p').firstChild.data, 'card', 'comment in a shadow tree');
        same(x.firstChild.getRootNode({composed: true}), x.isConnected ? document : e, 'root');
      }];
    },
    // Only the root is held, not its host.
    root(n) { const r = document.createElement('div').attachShadow({mode: 'closed'}); r.innerHTML = `<b title="${text(n)}">${text(n + 1)}</b>`; return [[], () => { same(r.firstChild.title, text(n), 'attribute in a root'); same(r.textContent, text(n + 1), 'text in a root'); same(r.host.localName, 'div', 'host of a root'); }]; },
    styled(n) {
      const e = el('div'), r = e.attachShadow({mode: 'open'}); r.innerHTML = `<b style="display:block"></b>`;
      if (n % 3) { const s = new CSSStyleSheet(); s.replaceSync(`b { width: ${width(n)}px }`); r.adoptedStyleSheets = [s]; }
      return [e, () => same(r.firstChild.offsetWidth, e.isConnected ? n % 3 ? width(n) : document.body.clientWidth : 0, 'width in a shadow tree')];
    },
    named(n) {
      const e = el('div'), r = e.attachShadow({mode: 'open'});
      r.innerHTML = `<style>@layer a, b; @layer b { b { width: ${width(n)}px } } @layer a { b { width: 1px } } @keyframes k${n % 5} { from, to { height: ${width(n)}px } } b { display: block; animation: k${n % 5} 1000s infinite }</style><b></b>`;
      return [e, () => { const s = getComputedStyle(r.lastChild); same(s.width, width(n) + 'px', 'layers of a shadow tree'); same(s.height, width(n) + 'px', 'keyframes of a shadow tree'); }];
    },
    manual(n) {
      const e = el('div'), r = e.attachShadow({mode: 'open', slotAssignment: 'manual'}); r.innerHTML = '<slot></slot><slot></slot>';
      e.innerHTML = `<i>${text(n)}</i><i>${text(n + 1)}</i>`;
      const [a, b] = r.children, [i, j] = e.children; a.assign(j); b.assign(i);
      let left = true;
      return [e, () => {
        same(i.assignedSlot, b, 'slot'); same(b.assignedNodes()[0].textContent, text(n), 'given by hand');
        if (left) { same(a.assignedNodes()[0], j, 'given by hand'); a.remove(); left = false; }
        same(j.assignedSlot, null, 'slot that went');
      }];
    },
    declared(n) {
      const e = el('div'); e.setHTMLUnsafe(`<div><template shadowrootmode=open><style>b { display: block; width: ${width(n)}px }</style><b>${text(n)}</b><slot name=a></slot></template><i slot=a>${text(n + 1)}</i></div>`);
      const r = e.firstChild.shadowRoot;
      return [e, () => { same(r.querySelector('b').textContent, text(n), 'declared shadow tree'); same(r.querySelector('b').offsetWidth, width(n), 'its width'); same(r.lastChild.assignedElements()[0].textContent, text(n + 1), 'its slot'); }];
    },
    fragment(n) {
      const f = document.createDocumentFragment(); f.append(document.createComment(text(n)), text(n + 1)); f.appendChild(document.createElement('p')).title = text(n + 2);
      return [[], () => { same(f.childNodes.length, 3, 'children of a fragment'); same(f.firstChild.data, text(n), 'comment in a fragment'); same(f.textContent, text(n + 1), 'fragment'); same(f.lastChild.title, text(n + 2), 'attribute in a fragment'); same(f.lastChild.parentNode, f, 'parent'); }];
    },
    // Only something inside is held.
    inside(n) {
      const t = document.createElement('template'); t.innerHTML = `<p><!--${text(n)}--><b title="${text(n + 1)}">${text(n + 2)}</b></p>`;
      const c = t.content.firstChild.firstChild;
      return [[], () => { same(c.data, text(n), 'comment'); same(c.nextSibling.title, text(n + 1), 'attribute beside it'); same(c.getRootNode().nodeType, 11, 'root of a comment'); same(c.getRootNode().textContent, text(n + 2), 'text of its root'); }];
    },
    copied(n) {
      const t = el('template'); t.innerHTML = `<p title="${text(n)}"><!--${text(n + 1)}-->${text(n + 2)}</p><template><i>${text(n + 3)}</i></template>`;
      const e = el('div'); e.append(document.importNode(t.content, true)); t.remove();
      return [e, () => { same(e.firstChild.title, text(n), 'copied attribute'); same(e.firstChild.firstChild.data, text(n + 1), 'copied comment'); same(e.lastChild.content.textContent, text(n + 3), 'copied template'); }];
    },
    range(n) {
      const e = document.createElement('div'); e.innerHTML = `<p>${text(n)}</p><!--${text(n + 1)}--><p>${text(n + 2)}</p>`;
      const r = document.createRange(); r.setStart(e.firstChild.firstChild, 1); r.setEnd(e.childNodes[1], 2);
      const cut = r.cloneContents();
      return [[], () => { same(r.startContainer.data, text(n), 'start of a range'); same(r.endContainer.data, text(n + 1), 'end of a range'); same(r.commonAncestorContainer.textContent, text(n) + text(n + 2), 'around a range'); same(cut.lastChild.data, text(n + 1).slice(0, 2), 'copy of a range'); }];
    },
    taken(n) {
      const e = el('div'); e.innerHTML = `<p>${text(n)}</p><!--${text(n + 1)}-->`;
      const r = document.createRange(); r.selectNodeContents(e); const f = r.extractContents();
      return [e, () => { same(e.childNodes.length, 0, 'emptied'); same(f.firstChild.textContent, text(n), 'taken'); same(f.lastChild.data, text(n + 1), 'taken comment'); same(r.startContainer, e, 'range after'); }];
    },
    selected(n) {
      const e = el('div'); e.innerHTML = `<p>${text(n)}</p>`; const p = e.firstChild;
      getSelection().setBaseAndExtent(p.firstChild, 0, p.firstChild, 2);
      if (n % 8 < 4) p.remove();
      return [e, () => { const s = getSelection(); s.toString(); if (s.anchorNode && !s.anchorNode.isConnected) throw Error('selection outside of the page'); same(p.textContent, text(n), 'selected'); }];
    },
    records(n) {
      const e = el('div'), o = new MutationObserver(() => {});
      e.innerHTML = `<!--${text(n)}--><p title="${text(n + 1)}"></p>`; o.observe(e, {subtree: true, childList: true, characterData: true, characterDataOldValue: true, attributes: true, attributeOldValue: true});
      e.firstChild.data = ''; e.lastChild.title = ''; e.firstChild.remove(); e.innerHTML = `<!--${text(n + 2)}--><i></i>`;
      const all = o.takeRecords();
      return [e, () => {
        same(all.length, 4, 'records'); same(all[0].oldValue, text(n), 'old comment'); same(all[1].oldValue, text(n + 1), 'old attribute'); same(all[2].removedNodes[0].nodeType, 8, 'removed comment');
        same(all[2].nextSibling, all[3].removedNodes[0], 'beside it'); same(all[3].addedNodes[0].data, text(n + 2), 'added comment');
      }];
    },
    walkers(n) {
      const e = document.createElement('div'); e.innerHTML = `<a name="${'a' + n}">${text(n)}</a><!--${text(n + 1)}--><a>${text(n + 2)}</a>`;
      const it = document.createNodeIterator(e), w = document.createTreeWalker(e, NodeFilter.SHOW_COMMENT), live = e.getElementsByTagName('a'), kids = e.childNodes, attrs = e.firstChild.attributes;
      it.nextNode(); it.nextNode(); it.nextNode(); w.nextNode();
      return [[], () => { same(it.referenceNode.data, text(n), 'iterator'); same(w.currentNode.data, text(n + 1), 'walker'); same(live[1].textContent, text(n + 2), 'collection'); same(live['a' + n], live[0], 'named'); same(kids[1].data, text(n + 1), 'children'); same(attrs[0].value, 'a' + n, 'attributes'); }];
    },
    attr(n) {
      const e = document.createElement('div'); e.innerHTML = `<p title="${text(n)}" data-a="${text(n + 1)}" class="c${n} d${n}" id="i${n}" style="--t: '${'s' + n}'"></p>`;
      const p = e.firstChild, a = p.getAttributeNode('title'), list = p.classList, data = p.dataset; p.removeAttribute('title');
      return [[], () => { same(a.value, text(n), 'removed attribute'); same(a.ownerElement, null, 'its element'); same(data.a, text(n + 1), 'data'); same(list[1], 'd' + n, 'class'); same(e.querySelector('#i' + n), p, 'by id'); same(e.querySelector(`.d${n}[data-a]`), p, 'by class'); same(p.style.getPropertyValue('--t'), `'s${n}'`, 'inline style'); }];
    },
    // What is looked up by name must be found under the same name later.
    names(n) {
      const e = el('div'), k = n % 9;
      e.innerHTML = `<style>.n${k}:has(> .m${n}) { width: ${width(n)}px } [lang=l${k}] { height: 9px } #u${n} { color: rgb(1, 2, ${n % 200}) }</style><div class="n${k}"><i class="m${n}" id="u${n}" lang="l${k}" style="display:block">x</i></div><form id="f${n}"></form><input form="f${n}" name="q${n}"><label for="g${n}"></label><input id="g${n}">`;
      const [, d, f, i, l, g] = e.children;
      return [e, () => {
        same(d.offsetWidth, width(n), ':has()'); same(d.firstChild.offsetHeight, 9, 'attribute selector'); same(getComputedStyle(d.firstChild).color, `rgb(1, 2, ${n % 200})`, 'id selector');
        same(i.form, f, 'form by its id'); same(f.elements['q' + n], i, 'field by name'); same(l.control, g, 'label'); same(document.getElementById('u' + n), d.firstChild, 'by id'); same(document.querySelector('.m' + n), d.firstChild, 'by class');
      }];
    },
    generated(n) {
      const e = el('div'); e.innerHTML = `<style>.g::before { content: attr(data-t); display: block; width: attr(data-w px, 3px) }</style><p class="g" data-t="g${n}" data-w="${width(n)}">x</p>`;
      return [e, () => { const s = getComputedStyle(e.lastChild, '::before'); same(s.content, `"g${n}"`, 'attr()'); same(s.width, (globalThis.typedAttr ? width(n) : 3) + 'px', 'typed attr()'); }];
    },
    picture(n) {
      const e = el('div'); e.innerHTML = `<svg width="${width(n)}" height="9"><defs><linearGradient id="p${n}"><stop stop-color="red"/></linearGradient><g id="s${n}"><rect width="${width(n)}" height="5" fill="url(#p${n})"/></g></defs><use href="#s${n}"/><text>${text(n)}</text></svg>`;
      const s = e.firstChild;
      return [e, () => { same(s.getBoundingClientRect().width, width(n), 'width of a picture'); same(s.querySelector('use').getBBox().width, width(n), 'used shape'); same(s.lastChild.textContent, text(n), 'text of a picture'); }];
    },
    weak(n) {
      const e = document.createElement('div'); e.innerHTML = `<!--${text(n)}-->`; const c = new WeakRef(e.firstChild), r = new WeakRef(e.attachShadow({mode: 'open'})), m = new WeakMap([[e.firstChild, n]]);
      gone.register(e.firstChild, n);
      const mine = n % 8 < 4 ? e : null;
      return [[], () => {
        const x = c.deref(), y = r.deref();
        if (mine) { same(x, mine.firstChild, 'weak comment'); same(y, mine.shadowRoot, 'weak root'); }
        if (x) { same(x.data, text(n), 'weakly held comment'); same(m.get(x), n, 'in a weak map'); }
        if (y) same(y.host.firstChild.data, text(n), 'weakly held root');
      }];
    },
    edited(n) {
      const e = el('div'); e.contentEditable = true; e.innerHTML = `<!--x--><b>${'e' + n}</b>`; e.focus(); getSelection().selectAllChildren(e.lastChild);
      document.execCommand('insertText', false, 'new' + n); same(e.textContent, 'new' + n, 'typed'); let undone = false;
      return [e, () => { if (!undone && document.activeElement === e) { document.execCommand('undo'); undone = true; same(e.textContent, 'e' + n, 'undone'); } }];
    },
    parsed(n) {
      const d = new DOMParser().parseFromString(`<!doctype html><!--${text(n)}--><title>${text(n + 1)}</title><body lang="${'l' + n}"><p>${text(n + 2)}`, 'text/html'), x = new DOMParser().parseFromString(`<?a ${'b' + n}?><r><![CDATA[${text(n + 3)}]]></r>`, 'text/xml');
      return [[], () => { same(d.childNodes[1].data, text(n), 'comment of a document'); same(d.title, text(n + 1), 'title'); same(d.body.lang, 'l' + n, 'language'); same(d.body.textContent, text(n + 2), 'body'); same(x.firstChild.data, 'b' + n, 'instruction'); same(x.documentElement.textContent, text(n + 3), 'CDATA'); }];
    },
    pattern(n) {
      const re = new RegExp(`^(t)${n}(?<rest>[^]*)$|x{${n % 50}}`, 'd'), g = /t(\d+)/g, y = new RegExp('q' + n + '|(\\d)', 'y'); g.lastIndex = 0;
      const all = `t${n} t${n + 1}`.matchAll(g); y.lastIndex = 1;
      return [[], () => {
        const m = re.exec(text(n)); same(m.groups.rest, text(n).slice(('t' + n).length), 'group'); same(m.indices[1][1], 1, 'place of a group'); same(re.test('u'), n % 50 === 0, 'no match');
        const next = all.next(); if (!next.done) same(+next.value[1] - n <= 1, true, 'next match');
        same(String(re), `/^(t)${n}(?<rest>[^]*)$|x{${n % 50}}/d`, 'source'); y.lastIndex = 1; same(y.exec('a7')[1], '7', 'sticky');
        same('a1b2'.replace(/\d/g, d => { for (let i = 0; i < 9; i++) new RegExp(d + 'z' + n + i).test(''); return d * 2; }), 'a2b4', 'replaced by a function');
      }];
    },
  };
  const slow = {
    // The frame goes, and something in it is still held.
    async frame(n) {
      const e = el('iframe'), loaded = new Promise(r => { e.onload = r; });
      e.srcdoc = `<!--${text(n)}--><p title="${text(n + 1)}">${text(n + 2)}</p><div><template shadowrootmode=open><b>${text(n + 3)}</b></template></div>`; await loaded;
      const d = e.contentDocument, p = d.querySelector('p'), r = d.querySelector('div').shadowRoot, c = d.firstChild;
      if (n % 8 < 4) e.remove();
      return [e, () => { same(c.data, text(n), 'comment in a frame'); same(p.title, text(n + 1), 'attribute in a frame'); same(p.textContent, text(n + 2), 'text in a frame'); same(r.textContent, text(n + 3), 'shadow tree in a frame'); same(p.ownerDocument, d, 'document of a frame'); }];
    },
    // Written in parts, with scripts that remove what the parser has just put there.
    async written(n) {
      const e = el('iframe'), d = e.contentDocument; d.open();
      d.write(`<!--${text(n)}--><p title="${text(n + 1)}">`); await 0;
      const p = d.querySelector('p'); d.write(text(n + 2)); d.write(`<!--${text(n + 3)}--><script>document.querySelector('p').lastChild.previousSibling.remove()</` + 'script>'); await 0; d.write('<b>end</b>'); d.close();
      return [e, () => { same(p.title, text(n + 1), 'written attribute'); same(p.firstChild.data, text(n + 2), 'written text'); same(p.lastChild.textContent, 'end', 'written after'); same(p.querySelectorAll('script').length, 1, 'written script'); }];
    },
  };
  const gone = new FinalizationRegistry(n => { window.finalized = n; });
  const live = [];
  let x = 0, next = 1;
  const random = n => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return (x >>> 7) % n; };
  // Text and nodes that take the numbers of what was freed.
  let junk = [];
  const spoil = () => {
    junk = Array.from({length: 40}, (_, i) => ('junk ' + next + ' ' + i + ' ').repeat(1 + i));
    for (let i = 0; i < 20; i++) junk.push(document.createComment('junk'), document.createElement('b'), document.createDocumentFragment(), document.createElement('div').attachShadow({mode: 'open'}));
  };
  const drop = () => { const [what] = live.splice(random(live.length), 1); for (const e of [what[0]].flat()) e.remove(); };
  const check = () => { for (const [, f, name] of live) try { f(); } catch (e) { throw Error(name + ', ' + e.message); } };
  const pick = o => { const all = Object.keys(o); return all[random(all.length)]; };
  window.start = (n, typed) => { x = n; window.typedAttr = typed; };
  // One task, in which nodes and texts may be collected.
  window.quick = n => {
    for (let i = 0; i < n; i++) {
      const k = pick(kinds); try { live.push([...kinds[k](next), k]); } catch (e) { throw Error(k + ' at first, ' + e.message); } next += 4;
      if (live.length > 40) drop();
      if (i % 4 === 0) spoil();
      if (random(3) === 0) { const [, f, name] = live[random(live.length)]; try { f(); } catch (e) { throw Error(name + ' in a task, ' + e.message); } }
    }
    check();
  };
  window.wait = async () => { const k = pick(slow); live.push([...await slow[k](next), k]); next += 4; spoil(); check(); };
  window.check = () => { check(); spoil(); };
  window.clear = () => { while (live.length) drop(); junk = []; getSelection().removeAllRanges(); };
  // Each makes and drops 200 of something, with text that is different every time.
  const long = i => { let s = '', v = i; while (s.length < 600) { v = Math.imul(v, 1103515245) + 12345 >>> 0; s += v.toString(36); } return s; };
  window.grow = {
    roots: from => { const e = el('div'); for (let i = from; i < from + 200; i++) e.replaceChildren(Object.assign(document.createElement('x-card'), {textContent: 'x'})); e.remove(); },
    fragments: from => { for (let i = from; i < from + 200; i++) { const f = document.createDocumentFragment(); f.append('x', document.createComment('y')); } },
    comments: from => { const e = el('div'); for (let i = from; i < from + 200; i++) e.innerHTML = `<!--${i}--><b></b><template><i></i></template>`; e.remove(); },
    texts: from => { const e = el('div'); for (let i = from; i < from + 200; i++) e.innerHTML = `<p title="${long(i)}">${long(i + 1e6)}</p>`; e.remove(); },
    names: from => {
      const host = el('div'), root = host.attachShadow({mode: 'open'});
      let markup = '<style>#other { color: red }</style>';
      for (let i = from; i < from + 200; i++) markup += `<input type=radio id="i${long(i)}" name="n${long(i)}">`;
      root.innerHTML = markup;
      host.offsetWidth;
      root.querySelectorAll('input:invalid');
      host.remove();
    },
    patterns: from => { for (let i = from; i < from + 2000; i++) new RegExp('(a|b)+[c-f]*' + i).test('abc'); },
  };
};

const host = !real && spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
let browser;
try {
  if (real) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else browser = await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
  page.setDefaultTimeout(30000);
  const collect = () => cdp.send('HeapProfiler.collectGarbage');
  await page.goto(origin + '/');
  await page.evaluate(inPage);
  await page.evaluate(n => start(n, CSS.supports('width', 'attr(x px, 3px)')), seed);
  const held = [];
  for (let i = 0; i < rounds; i++) {
    await page.evaluate(n => quick(n), i % 10 === 9 ? 200 : 15);
    // Nodes that only the client holds.
    held.push([i, await page.evaluateHandle(i => { const e = document.createElement('div'); e.innerHTML = `<!--held ${i}-->`; return e.firstChild; }, i)]);
    if (held.length > 3) await held.shift()[1].dispose();
    await collect();
    await page.evaluate(() => check());
    for (const [n, h] of held) assert.equal(await h.evaluate(c => c.data + ' in ' + c.parentNode.localName), `held ${n} in div`);
    if (i % 3 === 0) { await page.evaluate(() => wait()); await collect(); }
    if (i % 8 === 0) await page.screenshot();
    await page.evaluate(() => check());
  }
  for (const [, h] of held) await h.dispose();
  await page.evaluate(() => clear());
  console.log(`ok nodes, text and patterns stay while they are used (seed ${seed})`);
  if (!real) {
    const targetId = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    // The text of a node goes one collection after it.
    const used = async () => { await collect(); await collect(); return cdp.send('Kitesurf.getMemoryStats', {targetId}); };
    // Everything kept would be 200 or more nodes, 240,000 characters or 2,000 patterns each time.
    for (const [what, kind, limit] of [['roots', 'domNodes', 100], ['fragments', 'domNodes', 100], ['comments', 'domNodes', 100], ['texts', 'textBytes', 5e5], ['names', 'internedTextBytes', 5e5], ['patterns', 'regexProgBytes', 1.5e6]]) {
      await page.evaluate(w => grow[w](0), what);
      const before = (await used())[kind];
      for (let i = 1; i < 6; i++) { await page.evaluate(([w, i]) => grow[w](i * 2000), [what, i]); await collect(); }
      const grown = (await used())[kind] - before;
      assert.ok(grown < limit, `${what}: ${grown} more ${kind}`);
      console.log(`ok ${what} go when they are not`);
    }
  }
} finally {
  if (real) await browser?.close();
  else {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  }
}
process.exit();
