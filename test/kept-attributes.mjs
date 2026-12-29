// The attribute values that a script sets are collected once nothing shows or
// reads them, and never before. Random changes to a page are checked against a
// model that has only a number for each value, so that the model itself keeps no
// text alive. KS_HOST names a native host, without it the Node host runs, and
// with KS_REAL Chromium does. KS_SEED and KS_ROUNDS change the random part.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const real = !!process.env.KS_REAL, native = process.env.KS_HOST;
const seed = +(process.env.KS_SEED || 1), rounds = +(process.env.KS_ROUNDS || 20);

const inPage = start => {
  let x = start;
  const random = n => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return (x >>> 7) % n; };
  // Text number n, always the same. Short text is shared, long text isn't.
  const text = n => {
    let x = n * 2654435761 >>> 0, s = 't' + n;
    const len = [3, 20, 127, 128, 129, 256, 300, 2000][x % 8];
    while (s.length < len) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; s += '-' + (x >>> 8).toString(36) + (x % 5 ? '' : '\u00e9\u4e2d'); }
    return s;
  };
  const same = (got, want, what) => { if (got !== want) throw Error(`${what}: ${JSON.stringify(String(got).slice(0, 90))} instead of ${JSON.stringify(String(want).slice(0, 90))}`); };
  const el = (tag, parent = document.body) => parent.appendChild(document.createElement(tag));
  const SVG = 'http://www.w3.org/2000/svg', LINK = 'http://www.w3.org/1999/xlink';
  document.head.appendChild(document.createElement('style')).textContent = Array.from({length: 40}, (_, i) =>
    `.w${i} { width: ${i + 1}px } [data-h="h${i}"] { height: ${i + 1}px } #p${i} { padding-left: ${i + 1}px }`).join('\n') +
    '.box { display: block; box-sizing: content-box } .told::before { content: attr(data-told) } .told, .plain, q { display: inline-block; font: 16px monospace; white-space: pre } q { font: 40px sans-serif }';
  // A few numbers come again and again, the others once.
  const number = () => random(3) ? next++ : random(40);
  let next = 40;
  // The quotation marks of the language around them, by the width they give.
  const langs = [['e', 'n'], ['j', 'a'], ['f', 'r'], ['z', 'h', '-', 't', 'w'], ['d', 'e']], said = el('p'), q = el('q', said);
  const marks = langs.map(l => { said.setAttribute('lang', l.join('')); return q.offsetWidth; });
  said.remove();
  if (marks[0] === marks[1]) throw Error('the marks have one width');
  customElements.define('x-told', class extends HTMLElement {
    static observedAttributes = ['title', 'id'];
    attributeChangedCallback(name, was, now) { this.told = [name, was, now]; }
  });
  const frame = el('iframe');

  // Each makes something, and answers how to change it, how to check it and what to remove.
  const kinds = {
    plain() {
      const e = el('div'), names = ['title', 'data-a', 'aria-label', 'slot', 'role', 'x'], has = {};
      const change = () => {
        const name = names[random(names.length)], n = number();
        switch (random(6)) {
          case 0: e.removeAttribute(name); delete has[name]; break;
          case 1: if (name in has) { e.setAttribute(name, text(has[name])); break; }
          case 2: e.setAttributeNS(null, name, text(n)); has[name] = n; break;
          case 3: if (name === 'title') e.title = text(n); else if (name === 'data-a') e.dataset.a = text(n); else e.setAttribute(name, text(n)); has[name] = n; break;
          default: e.setAttribute(name, text(n)); has[name] = n;
        }
      };
      return [e, change, () => {
        same(e.attributes.length, Object.keys(has).length, 'how many');
        for (const name of names) same(e.getAttribute(name), name in has ? text(has[name]) : null, name);
        const c = e.cloneNode();
        for (const name in has) same(c.getAttribute(name), text(has[name]), 'copied ' + name);
      }];
    },
    id() {
      const e = el(random(2) ? 'form' : 'img');
      let n = -1, name = -1;
      return [e, () => {
        if (random(4) === 0) { e.removeAttribute('id'); n = -1; } else { const to = next++; e.id = text(to); n = to; }
        if (random(2)) { const to = next++; if (random(2)) e.name = text(to); else e.setAttribute('name', text(to)); name = to; }
      }, () => {
        if (n >= 0) {
          same(document.getElementById(text(n)), e, 'by id');
          same(document.querySelector('#' + CSS.escape(text(n))), e, 'by the selector of an id');
          same(window[text(n)], e, 'by id on the window');
          same(document.getElementById(text(n) + '?'), null, 'by no id');
        }
        if (name >= 0) {
          same(document.getElementsByName(text(name))[0], e, 'by name');
          same(document[text(name)], e.localName === 'img' || e.localName === 'form' ? e : undefined, 'by name on the document');
        }
      }];
    },
    // Ids that others have or had too.
    shared() {
      const e = el('p');
      let n = -1;
      return [e, () => { if (random(3) === 0) { e.removeAttribute('id'); n = -1; } else { n = random(40); e.id = 'p' + n; } }, () => {
        same(getComputedStyle(e).paddingLeft, n < 0 ? '0px' : n + 1 + 'px', 'padding by id');
        if (n >= 0) { const f = document.getElementById('p' + n); same(f.id, 'p' + n, 'who has a shared id'); same(f, document.querySelectorAll('#p' + n)[0], 'the first with an id'); same([...document.querySelectorAll('p')].find(f => f.id === 'p' + n), f, 'the first in order'); }
      }];
    },
    class() {
      const e = el('div');
      let w = 0, h = 0, n = 0;
      const change = () => {
        w = random(40); h = random(40); n = number();
        const long = random(3) ? '' : ' ' + 'k'.repeat(260);
        const to = `box w${w} ${text(n)}${long}`;
        if (random(2)) e.className = to; else e.setAttribute('class', to);
        e.dataset.h = 'h' + h;
      };
      change();
      return [e, change, () => {
        if (e.isConnected) { same(e.offsetWidth, w + 1, 'width by class'); same(e.offsetHeight, h + 1, 'height by attribute'); }
        same(e.classList.contains(text(n)), true, 'class'); same(e.matches(`.w${w}[data-h="h${h}"]`), true, 'matches');
        same([...document.getElementsByClassName(text(n))].includes(e), true, 'by class');
      }];
    },
    tokens() {
      const e = el('div'); let n = number();
      e.className = 'a'; e.classList.add(text(n));
      return [e, () => { const m = number(); if (m === n) return; e.classList.replace(text(n), text(m)); n = m; e.classList.toggle('b'); }, () => { same(e.classList[1], text(n), 'token'); }];
    },
    shown() {
      const e = el('div'), p = el('div'); e.className = 'told'; p.className = 'plain';
      let n = 0;
      const change = () => { n = random(30); e.setAttribute('data-told', 'm'.repeat(n)); };
      change();
      return [[e, p], change, () => { p.textContent = 'm'.repeat(n); same(e.offsetWidth, p.offsetWidth, 'text from an attribute'); }];
    },
    lang() {
      const e = el('p'), q = el('q', e); let k = 0;
      const change = () => { k = random(langs.length); e.setAttribute('lang', langs[k].join('')); };
      change();
      return [e, change, () => { same(q.offsetWidth, marks[k], 'marks of ' + langs[k].join('')); same(q.matches(':lang(ja)'), k === 1, 'language'); }];
    },
    node() {
      const e = el('div'), a = document.createAttribute('data-n'); let n = number(), old, m;
      a.value = text(n); e.setAttributeNode(a);
      return [e, () => {
        m = n; n = number();
        if (random(2)) a.value = text(n); else e.setAttribute('data-n', text(n));
        const other = document.createAttribute('data-o'); other.value = text(m);
        old = e.setAttributeNode(other) || e.removeAttributeNode(other);
        const o = old, k = m; same(o.value.length > 0 && text(k).length > 0, true, 'old node');
      }, () => { same(a.value, text(n), 'attribute node'); same(e.getAttributeNode('data-n'), a, 'the node'); same(e.dataset.n, text(n), 'by its node'); }];
    },
    lost() {
      const e = el('div'), n = number(); e.setAttribute('title', text(n));
      const a = e.getAttributeNode('title'), v = e.getAttribute('title'); e.removeAttribute('title');
      return [e, () => {}, () => { same(a.value, text(n), 'removed node'); same(v, text(n), 'value that was read'); same(e.title, '', 'after it was removed'); }];
    },
    records() {
      let all = [], n = number(), was = [];
      const e = el('div'), o = new MutationObserver(l => { all.push(...l); });
      e.setAttribute('title', text(n));
      o.observe(e, {attributes: true, attributeOldValue: true});
      return [e, () => {
        const m = number();
        if (random(2)) e.title = text(m); else e.setAttributeNS(null, 'title', text(m));
        was.push(n); n = m;
      }, () => {
        all.push(...o.takeRecords());
        same(all.length, was.length, 'records');
        all.forEach((r, i) => same(r.oldValue, text(was[i]), 'old value'));
        was = []; all = [];
      }];
    },
    told() {
      const e = el('x-told'); let was = null, now = null, name = 'title';
      return [e, () => {
        const m = number(), k = random(2) ? 'title' : 'id', old = e.getAttribute(k) === null ? null : k === 'title' ? e.t : e.i;
        e.setAttribute(k, text(m)); if (k === 'title') e.t = m; else e.i = m;
        was = old; now = m; name = k;
      }, () => { if (now === null) return; same(e.told[0], name, 'name told'); same(e.told[1], was === null ? null : text(was), 'old value told'); same(e.told[2], text(now), 'new value told'); }];
    },
    drawing() {
      const s = document.body.appendChild(document.createElementNS(SVG, 'svg')), add = t => s.appendChild(document.createElementNS(SVG, t));
      const path = add('path'), line = add('polyline'), rect = add('rect'), use = add('use'); let n = 0;
      const change = () => {
        n = random(3) ? random(4000) : random(9);
        path.setAttribute('d', `M0 0H${n + 1}V2`); line.setAttribute('points', `0,0 ${n + 2},0 ${n + 2},3`);
        rect.setAttribute('width', n + 3); rect.setAttribute('height', '4'); rect.setAttribute('fill', `rgb(${n % 256}, 1, 2)`);
        use.setAttributeNS(LINK, 'xlink:href', '#' + text(n)); use.setAttribute('transform', `translate(${n} 0)`);
      };
      change();
      return [s, change, () => {
        // getBBox() alone doesn't lay this page out after the frame yet.
        s.style.order = s.style.order ? '' : '1'; s.getBoundingClientRect();
        same(path.getBBox().width, n + 1, 'path'); same(line.getBBox().width, n + 2, 'points'); same(rect.getBBox().width, n + 3, 'rectangle');
        same(getComputedStyle(rect).fill, s.isConnected ? `rgb(${n % 256}, 1, 2)` : '', 'fill');
        same(use.href.baseVal, '#' + text(n), 'link'); same(use.getAttributeNS(LINK, 'href'), '#' + text(n), 'attribute with a namespace');
        same(use.transform.baseVal[0].matrix.e, n, 'transform');
      }];
    },
    field() {
      const f = el('form'), l = el('label', f), i = el('input', f), a = el('input', f), b = el('input', f); let n = 0, v = 0;
      a.type = b.type = 'radio';
      const change = () => {
        n = next++; v = number();
        i.id = text(n); l.htmlFor = text(n); i.setAttribute('value', text(v)); i.placeholder = text(v);
        a.name = text(n); b.setAttribute('name', text(n));
      };
      change();
      return [f, change, () => {
        same(l.control, i, 'control of a label'); same(i.value, text(v), 'default value'); same(i.placeholder, text(v), 'placeholder');
        a.checked = true; b.checked = true; same(a.checked, false, 'group of radio buttons'); same(f.elements[text(n)].length, 3, 'fields by name');
      }];
    },
    link() {
      const a = el('a'); let n = 0;
      const change = () => { n = next++; a.href = '/' + n + '?' + 'q'.repeat(n % 200); };
      change();
      return [a, change, () => { same(a.pathname, '/' + n, 'path of a link'); same(a.getAttribute('href'), '/' + n + '?' + 'q'.repeat(n % 200), 'link'); }];
    },
    style() {
      const e = el('div'); let n = 0;
      const change = () => { n = random(3) ? random(4000) : random(9); if (random(2)) e.setAttribute('style', `width: ${n + 1}px; --t: ${text(n)}`); else { e.style.width = n + 1 + 'px'; e.style.setProperty('--t', text(n)); } };
      change();
      return [e, change, () => { if (e.isConnected) same(e.offsetWidth, n + 1, 'width of a style'); same(e.style.getPropertyValue('--t'), text(n), 'property of a style'); }];
    },
    frame() {
      const d = frame.contentDocument, e = d.body.appendChild(d.createElement('div')); let n = 0;
      const change = () => { n = next++; e.id = text(n); e.title = text(n); if (random(2)) { document.adoptNode(e); d.body.append(e); } };
      change();
      return [e, change, () => { same(d.getElementById(text(n)), e, 'by id in a frame'); same(e.title, text(n), 'in a frame'); same(document.getElementById(text(n)), null, 'not in this page'); }];
    },
  };
  const names = Object.keys(kinds), live = [];
  // Text that takes the numbers and the room of what was freed.
  let junk = [];
  const verify = ([, , f, name]) => { try { f(); } catch (e) { throw Error(name + ', ' + e.message); } };
  const drop = i => { for (const e of [live.splice(i, 1)[0][0]].flat()) e.remove(); };
  window.step = n => {
    for (let i = 0; i < n; i++) {
      if (live.length < 60 && random(4) === 0) { const k = names[random(names.length)]; live.push([...kinds[k](), k]); }
      const at = random(live.length || 1), one = live[at];
      if (!one) continue;
      one[1]();
      if (random(3) === 0) verify(live[random(live.length)]);
      if (random(12) === 0) drop(at);
      if (i % 10 === 0) junk = Array.from({length: 40}, (_, i) => ('junk ' + next + ' ' + i + ' ').repeat(1 + i));
    }
  };
  window.check = () => { live.forEach(verify); junk = Array.from({length: 40}, (_, i) => 'j' + next + i); };
  window.clear = () => { while (live.length) drop(0); junk = []; };

  // 200 values of 1,000 characters each time, no two alike, since equal text can share its place.
  let made = 0;
  const long = () => { let s = 'v', v = ++made; while (s.length < 1000) { v = Math.imul(v, 1103515245) + 12345 >>> 0; s += v.toString(36); } return s; };
  const times = f => () => { const e = el('p'); for (let i = 0; i < 200; i++) f(e, long()); e.offsetWidth; e.remove(); };
  window.grow = {
    attribute: times((e, v) => e.setAttribute('title', v)),
    property: times((e, v) => { e.title = v; }),
    id: times((e, v) => { e.id = v; document.getElementById(v).offsetWidth; }),
    name: times((e, v) => e.setAttribute('name', v)),
    // The names of a class are remembered up to 256 characters.
    class: times((e, v) => { for (let k = 0; k < 5; k++) { e.className = v.slice(k * 200, k * 200 + 200); e.offsetWidth; } }),
    namespace: times((e, v) => e.setAttributeNS('urn:x', 'x:y', v)),
    removed: times((e, v) => { e.setAttribute('data-x', v); e.removeAttribute('data-x'); e.setAttributeNS('urn:x', 'x:y', v + 1); e.removeAttributeNS('urn:x', 'y'); }),
    replaced: times((e, v) => { e.dataset.x = v; const c = e.cloneNode(); e.replaceChildren(c); c.dataset.x = v + 1; }),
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
  await page.route('http://values.test/', route => route.fulfill({contentType: 'text/html', body: '<!doctype html><body>'}));
  await page.goto('http://values.test/');
  await page.evaluate(inPage, seed);
  for (let i = 0; i < rounds; i++) {
    // Some tasks are long enough for a collection while they run.
    await page.evaluate(n => step(n), i % 10 === 9 ? 1500 : 60);
    if (i % 4) await collect();
    await page.evaluate(() => check());
    if (i % 8 === 0) await page.screenshot();
  }
  await page.evaluate(() => clear());
  console.log(`ok   values stay while they are used (seed ${seed})`);
  if (!real) {
    const targetId = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    const used = async () => { await collect(); await collect(); return (await cdp.send('Kitesurf.getMemoryStats', {targetId})).textBytes; };
    const left = [];
    for (const what of await page.evaluate(() => Object.keys(grow))) {
      await page.evaluate(w => grow[w](), what);
      const before = await used();
      for (let i = 0; i < 5; i++) await page.evaluate(w => grow[w](), what);
      const grown = await used() - before;
      // All of them would be 2 MB.
      if (grown > 300000) left.push(`${what}: ${grown} bytes`);
    }
    assert.deepEqual(left, [], 'values that nothing has any more are left');
    console.log('ok   values go when they are not');
  }
} finally {
  if (real) await browser?.close();
  else { host.kill(); await exited; }
}
process.exit();
