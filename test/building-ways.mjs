// Creating, filling and appending elements has a short way and a long one. The
// short one asks about the nodes at hand, not about what else is in the page:
// both must give the same trees, records and reactions. KS_HOST names a native
// host; without it the Node host runs.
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
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const fresh = () => page.setContent('<!doctype html><body>');

  // Writes to an element of which script has read or kept something. Its twin
  // has an observer, with which every write goes the long way.
  await fresh();
  const attributes = await page.evaluate(() => {
    const out = [], told = [];
    let seed = 11;
    const any = n => (seed = seed * 16807 % 2147483647) % n;
    customElements.define('x-seen', class extends HTMLElement {
      static observedAttributes = ['class', 'data-a', 'title'];
      attributeChangedCallback(...a) { told.push([this.which, ...a].join()); }
    });
    const target = document.body.appendChild(document.createElement('p'));
    const touch = [e => e.classList, e => e.dataset, e => e.childNodes, e => e.style, e => e.attributes.length, e => e.attributes[0],
      e => e.getAttributeNode('title'), e => e.addEventListener('x', () => {}), e => { e.onclick = () => {}; }, e => { e.expando = 1; },
      e => { e.ariaLabelledByElements = [target]; }];
    const names = ['class', 'id', 'title', 'role', 'data-a', 'DATA-B', 'aria-label', 'aria-labelledby', 'lang'];
    const read = e => [e.outerHTML, [...e.classList], JSON.stringify(e.dataset), [...e.attributes].map(a => a.name + '=' + a.value), e.title,
      e.ariaLabel, (e.ariaLabelledByElements || []).length, e.className, e.kept?.map(a => a.value + !!a.ownerElement)].join('|');
    for (let round = 0; round < 60; round++) {
      const tag = ['p', 'x-seen', 'svg'][any(3)];
      const make = () => (tag === 'svg' ? document.createElementNS('http://www.w3.org/2000/svg', 'g') : document.createElement(tag));
      const pair = [make(), make()], watch = new MutationObserver(() => {});
      watch.observe(pair[1], {attributes: true});
      pair.forEach((e, i) => { e.which = i; });
      for (let step = 0; step < 12; step++) {
        const what = any(5), name = names[any(names.length)], value = ['', 'a', 'a b'][any(3)], t = touch[any(touch.length)];
        for (const e of pair) {
          if (what === 0) t(e);
          else if (what === 1) e.className = value;
          else if (what === 2) e.kept = [...e.attributes];
          else e.setAttribute(name, value);
        }
        const [a, b] = pair.map(read);
        if (a !== b && out.length < 5) out.push(`${tag}, step ${step}, ${name}: ${a} and not ${b}`);
      }
      watch.disconnect();
    }
    const by = i => told.filter(t => t[0] === String(i)).map(t => t.slice(1)).join(' ');
    if (!told.length || by(0) !== by(1)) out.push(`reactions ${by(0)} and not ${by(1)}`);
    return out;
  });
  assert.deepEqual(attributes, []);

  // An observer hears of what a frame does that is younger than itself.
  await fresh();
  assert.deepEqual(await page.evaluate(async () => {
    const out = [];
    for (const what of [{attributes: true}, {attributeFilter: ['title']}, {childList: true}, {characterData: true}]) {
      const box = document.body.appendChild(document.createElement('div')), seen = [];
      new MutationObserver(l => seen.push(...l.map(m => m.attributeName || m.type))).observe(box, {subtree: true, ...what});
      document.body.appendChild(document.createElement('iframe')).contentWindow.eval(`box => {
        document.body.append(box);
        const p = document.createElement('p');
        box.appendChild(p);
        p.textContent = 'a';
        p.firstChild.data = 'b';
        p.setAttribute('title', 'a');
        p.className = 'a';
      }`)(box);
      await 0;
      out.push(seen.join());
    }
    return out;
  }), ['title,class', 'title', 'childList,childList', 'characterData']);

  // Names and documents of nodes that aren't the page's own, once the page is
  // busy with its own ones.
  await fresh();
  assert.deepEqual(await page.evaluate(() => {
    const read = e => [e.getAttribute('ID'), e.hasAttribute('ID'), e.ownerDocument === document];
    const own = document.createElement('p');
    own.id = 'a';
    for (let i = 0; i < 3000; i++) read(own);
    const xml = new DOMParser().parseFromString('<p xmlns="http://www.w3.org/1999/xhtml" id="a"/>', 'text/xml');
    const kept = document.createElement('template');
    kept.innerHTML = '<p id="a"></p>';
    const frame = document.body.appendChild(document.createElement('iframe')).contentDocument.body;
    frame.id = 'a';
    return [own, xml.documentElement, kept.content.firstChild, frame].map(read);
  }), [['a', true, true], [null, false, false], ['a', true, false], ['a', true, false]]);

  // The same random operations on two pages. In the second one <selectedcontent>
  // makes every append go the long way, and replaceChildren stands for textContent.
  const play = async ([seed, long, frames]) => {
    const any = n => (seed = seed * 16807 % 2147483647) % n, pick = l => l[any(l.length)];
    if (long) document.createElement('selectedcontent');
    const log = [], pool = [], docs = [document], wins = [window], ranges = [], walks = [], lists = [];
    const id = n => { if (!n) return '-'; let i = pool.indexOf(n); if (i < 0) i = pool.push(n) - 1; return i + n.nodeName; };
    let depth = 0, late = false;
    const meddle = () => { if (depth < 2 && any(4) === 0) { depth++; step(); depth--; } };
    const make = (B, form) => class extends B {
      static formAssociated = form;
      static observedAttributes = ['id', 'class'];
      connectedCallback() { log.push('in ' + id(this)); meddle(); }
      disconnectedCallback() { log.push('out ' + id(this)); meddle(); }
      adoptedCallback(a, b) { log.push(`adopted ${id(this)} ${docs.indexOf(a)} ${docs.indexOf(b)}`); }
      attributeChangedCallback(...a) { log.push(`attribute ${id(this)} ${a}`); }
      formAssociatedCallback(f) { log.push(`form ${id(this)} ${id(f)}`); }
      formDisabledCallback(d) { log.push(`disabled ${id(this)} ${d}`); }
    };
    const kinds = [[], ['custom'], ['docs'], ['shadow'], ['ranges'], ['custom', 'form'], ['custom', 'docs', 'shadow', 'ranges', 'form']][any(7)];
    const has = k => kinds.includes(k);
    if (has('custom')) {
      customElements.define('x-one', make(HTMLElement, has('form')));
      customElements.define('x-is', make(HTMLButtonElement, false), {extends: 'button'});
    }
    if (has('docs')) docs.push(document.implementation.createHTMLDocument(''), document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'html'));
    const body = document.body;
    const iframes = frames ? [0, 1].map(() => body.appendChild(document.createElement('iframe'))) : [];
    for (const f of iframes) {
      wins.push(f.contentWindow); docs.push(f.contentDocument);
      f.contentWindow.customElements.define('x-one', make(f.contentWindow.HTMLElement, false));
    }
    const watch = has('ranges') ? null : new MutationObserver(() => {});
    const tell = () => { for (const m of watch?.takeRecords() || []) log.push(`${m.type} ${id(m.target)} +${[...m.addedNodes].map(id)} -${[...m.removedNodes].map(id)} ${id(m.previousSibling)} ${id(m.nextSibling)}`); };
    if (any(2)) watch?.observe(document, {childList: true, subtree: true});
    const tags = ['div', 'p', 'b', 'slot', 'template', 'form', 'fieldset', 'legend', 'select', 'optgroup', 'option', 'input', 'details', 'textarea', 'video', 'x-one', 'x-late'];
    const html = ['<p>a<b>b</b></p>', '<input type=radio name=r checked>', '<input type=email value=q>', '<option value="">e</option><option selected>f', '<select required><option value="">g<option>h</select>',
      '<x-late>k</x-late>', '<template><i>in</i></template>', '<legend id=a>l</legend>', '<x-one form=a></x-one><button is=x-is></button>'];
    const fresh = () => {
      const d = any(4) ? document : pick(docs), k = any(9);
      if (k === 0) return d.createTextNode('t');
      if (k === 1) { const f = d.createDocumentFragment(); if (any(2)) f.append(d.createElement('b'), 'f'); return f; }
      if (k === 2) return d.createElementNS('http://www.w3.org/2000/svg', 'g');
      if (k === 3) return d.createElement('button', {is: 'x-is'});
      if (k > 5) return d.createElement(pick(tags));
      const e = d.createElement('div');
      e.innerHTML = d.contentType === 'text/html' ? pick(html) : '';
      return any(2) && e.firstChild || e;
    };
    const node = () => { const n = pool.length < 6 || any(5) === 0 ? fresh() : pool[pool.length - 1 - any(Math.min(12, pool.length))]; id(n); return n; };
    const parent = () => { for (let i = 0; i < 8; i++) { const n = node(); if (n.nodeType === 1 || n.nodeType === 11) return n; } return body; };
    const element = () => { const n = parent(); return n.nodeType === 1 ? n : body; };
    const append = (p, c) => { const w = pick(wins); log.push(`append ${id(p)} ${id(c)}`); (any(3) ? p.appendChild : w.Node.prototype.appendChild).call(p, c); };
    const write = e => { const v = pick(['', 'one', 'two']); if (e === body) return; log.push(`text ${id(e)} ${v}`); if (long) e.replaceChildren(...v ? [e.ownerDocument.createTextNode(v)] : []); else e.textContent = v; };
    const ops = [
      () => append(parent(), node()), () => append(parent(), node()), () => append(body, node()),
      () => { const p = parent(), l = [node(), any(2) ? 'str' : node()]; log.push(`append ${id(p)} ${l.map(c => c.nodeType ? id(c) : c)}`); p.append(...l); },
      () => write(element()),
      () => {
        const [p, c] = pick([['select', 'option'], ['form', 'x-one'], ['fieldset', 'legend']]).map(t => document.createElement(t)), d = document.createElement('div');
        p.append(d);
        p.setAttribute('required', '');
        if (any(2)) append(body, p);
        append(pick([p, d]), c);
        write(c);
      },
      () => { const p = parent(), c = node(); log.push(`insert ${id(p)} ${id(c)}`); p.insertBefore(c, p.firstChild); },
      () => { const c = node(); log.push(`remove ${id(c)}`); c.remove?.(); },
      () => { const e = element(), a = pick(['id', 'class', 'slot', 'form', 'disabled', 'required', 'open', 'selected']); log.push(`set ${id(e)} ${a}`); e.setAttribute(a, 'a'); },
      () => { const e = element(); log.push(`clone ${id(e)}`); id(e.cloneNode(true)); },
      () => { const e = element(), d = pick(docs); log.push(`adopt ${id(e)} ${docs.indexOf(d)}`); if (e !== body) d.adoptNode(e); },
      () => { const e = element(); if (e.content) { log.push(`content ${id(e)}`); id(e.content); } lists.push(e.childNodes); },
      () => { if (!has('shadow')) return; const e = element(); log.push(`shadow ${id(e)}`); const r = e.attachShadow({mode: 'open'}); id(r); r.addEventListener('slotchange', ev => log.push(`slotchange ${id(ev.target)}`)); r.innerHTML = '<slot name=a></slot><p><slot>x</slot></p>'; r.querySelectorAll('*').forEach(id); },
      () => { if (!has('shadow')) return; const e = document.createElement('div'); e.setHTMLUnsafe('<p><template shadowrootmode=open><slot></slot></template>light</p>'); log.push(`declared ${id(e)} ${id(e.firstChild)} ${id(e.firstChild.shadowRoot)}`); },
      () => { if (!has('ranges')) return; const n = any(2) ? parent() : pool.findLast(n => n.nodeType === 11 && n.firstChild) || body, r = document.createRange(); log.push(`range ${id(n)}`); r.selectNodeContents(n); ranges.push(r); const w = document.createNodeIterator(n); w.nextNode(); w.nextNode(); walks.push(w); if (n.nodeType === 1 && any(2)) write(n); },
      () => { if (late || !has('custom') || any(3)) return; late = true; log.push('late'); customElements.define('x-late', make(HTMLElement, false)); },
      () => { if (!iframes.length || any(5)) return; log.push('frame goes'); iframes.pop().remove(); },
    ];
    function step() { try { pick(ops)(); } catch (e) { log.push('threw ' + e.name); } tell(); }
    const seen = n => [id(n), id(n.parentNode), [...n.childNodes].map(c => id(c) + (c.data ?? '')), docs.indexOf(n.ownerDocument), n.isConnected, id(n.getRootNode()), n.nodeType !== 3 && wins.findIndex(w => n instanceof w.Node), id(n.assignedSlot),
      n.nodeType === 1 && [n.outerHTML, n.matches(':defined'), n.matches(':invalid'), n.checked, n.selected, n.value, id(n.form)]].join(' ');
    for (let i = 0; i < 100; i++) {
      step();
      await 0;
      if (i % 10 === 9) log.push(...pool.slice(-60).map(seen), `ranges ${ranges.map(r => [id(r.startContainer), r.startOffset, id(r.endContainer), r.endOffset])}`,
        `walks ${walks.map(w => id(w.referenceNode))}`, `lists ${lists.map(l => l.length)}`);
    }
    return log;
  };
  for (let seed = 1; seed <= 90; seed++) {
    const logs = [];
    for (const long of [false, true]) {
      const other = await browser.newPage();
      await other.setContent('<!doctype html><body>');
      logs.push(await other.evaluate(play, [seed * 7919, long, seed % 3 === 0]));
      await other.close();
    }
    const at = logs[0].findIndex((l, i) => l !== logs[1][i]);
    assert(at < 0 && logs[0].length === logs[1].length, `seed ${seed}, line ${at}, after ${logs[0].slice(Math.max(0, at - 6), at).join('\n')}:\n${logs[0][at]}\nand not\n${logs[1][at]}`);
  }

  // Growth. The long way takes some twenty times as long as the short one.
  await fresh();
  const writes = await page.evaluate(() => {
    const time = f => Math.min(...Array.from({length: 7}, () => { const s = performance.now(); for (let i = 0; i < 4000; i++) f(); return performance.now() - s; }));
    const plain = document.createElement('p'), out = {}, base = time(() => plain.setAttribute('data-id', '1'));
    for (const what of ['classList', 'dataset', 'childNodes']) {
      const e = document.createElement('p');
      e[what];
      out[what] = [time(() => e.setAttribute('data-id', '1')), base];
    }
    return out;
  });
  console.log(writes);
  for (const [what, [took, base]] of Object.entries(writes)) assert(took < Math.max(base, 0.5) * 6, `setAttribute after ${what}: ${took} ms, next to ${base} ms`);

  // One harmless call must not make the page build everything the long way.
  const builds = {};
  for (const what of ['nothing', 'custom element', 'template', 'DOMParser', 'shadow', 'range', 'iframe']) {
    const other = await browser.newPage();
    await other.setContent('<!doctype html><body>');
    builds[what] = await other.evaluate(what => {
      ({
        nothing: () => {},
        'custom element': () => customElements.define('x-growth', class extends HTMLElement {}),
        template: () => document.createElement('template').content,
        DOMParser: () => new DOMParser().parseFromString('<p>', 'text/html'),
        shadow: () => document.createElement('div').attachShadow({mode: 'open'}),
        range: () => (globalThis.kept = document.createRange()),
        iframe: () => document.body.appendChild(document.createElement('iframe')),
      })[what]();
      const box = document.body.appendChild(document.createElement('div'));
      return Math.min(...Array.from({length: 7}, () => {
        const s = performance.now();
        for (let i = 0; i < 1500; i++) { const e = document.createElement('p'), c = document.createElement('b'); c.textContent = 'x'; e.appendChild(c); box.append(e); }
        const took = performance.now() - s;
        box.replaceChildren();
        return took;
      }));
    }, what);
    await other.close();
  }
  console.log(builds);
  for (const [what, took] of Object.entries(builds)) assert(took < Math.max(builds.nothing, 0.5) * 6, `building with ${what}: ${took} ms, next to ${builds.nothing} ms`);

  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
