// Selectors, offsetTop and appends that look only at what they need: the
// answers must be those of a look at everything, and must not grow with the
// rest of the page. KS_HOST names a native host; without it the Node host runs.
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
  await fresh();

  // Siblings that change at random, against the same questions asked in plain code.
  const wrong = await page.evaluate(() => {
    let seed = 7;
    const any = n => (seed = seed * 16807 % 2147483647) % n;
    const at = (list, i) => list[i], is = (e, c) => !!e && e.classList.contains(c);
    const place = (e, all) => all.indexOf(e) + 1;
    const rules = {
      ':has(+ .x)': (e, all) => is(at(all, place(e, all)), 'x'),
      ':has(+ .x b)': (e, all) => is(at(all, place(e, all)), 'x') && !!at(all, place(e, all)).firstChild,
      ':has(+ .x + .y)': (e, all) => is(at(all, place(e, all)), 'x') && is(at(all, place(e, all) + 1), 'y'),
      ':has(+ .x ~ .y)': (e, all) => is(at(all, place(e, all)), 'x') && all.slice(place(e, all) + 1).some(o => is(o, 'y')),
      ':not(:has(+ .y))': (e, all) => !is(at(all, place(e, all)), 'y'),
      ':nth-child(2n+1 of .x)': (e, all) => is(e, 'x') && place(e, all.filter(o => is(o, 'x'))) % 2 === 1,
      ':nth-child(-n+3 of .x, .y)': (e, all) => (is(e, 'x') || is(e, 'y')) && place(e, all.filter(o => is(o, 'x') || is(o, 'y'))) <= 3,
      ':nth-last-child(2 of .y)': (e, all) => is(e, 'y') && place(e, all.filter(o => is(o, 'y')).reverse()) === 2,
      ':nth-child(even of :has(+ .x))': (e, all) => is(at(all, place(e, all)), 'x') && place(e, all.filter(o => is(at(all, place(o, all)), 'x'))) % 2 === 0,
    };
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = Object.keys(rules).map((r, i) => `p${r} { --r${i}: yes }`).join('\n');
    const main = document.body.appendChild(document.createElement('main')), out = [];
    for (let i = 0; i < 12; i++) main.append(document.createElement('p'));
    for (let step = 0; step < 300; step++) {
      const e = at([...main.children], any(main.children.length)), what = any(6);
      if (what < 3) e.className = at(['x', 'y', 'x y', ''], any(4));
      else if (what === 3) main.insertBefore(e, at([...main.children], any(main.children.length)));
      else if (what === 4) e.replaceChildren(...any(2) ? [document.createElement('b')] : []);
      else if (main.children.length > 8 && any(2)) e.remove();
      else e.after(document.createElement('p'));
      const all = [...main.children], picked = Object.keys(rules).map(r => new Set(main.querySelectorAll(`p${r}`)));
      Object.entries(rules).forEach(([r, holds], i) => {
        for (const p of all) {
          const want = holds(p, all), got = [p.matches(r), picked[i].has(p), getComputedStyle(p).getPropertyValue(`--r${i}`).trim() === 'yes'];
          if (got.some(g => g !== want) && out.length < 5) out.push(`step ${step}: ${r} at ${place(p, all)}: ${got}, not ${want}`);
        }
      });
    }
    return out;
  });
  assert.deepEqual(wrong, []);

  // The rules of a tree reach what is in it, its host, what is in its slots, and
  // the parts of the hosts in it: no other tree, however alike.
  const colors = await page.evaluate(() => {
    const make = (parent, html, sheet) => {
      const h = parent.appendChild(document.createElement('div')), r = h.attachShadow({mode: 'open'});
      r.innerHTML = html;
      if (sheet) { const s = new CSSStyleSheet(); s.replaceSync(sheet); r.adoptedStyleSheets = [s]; }
      return r;
    };
    const color = e => getComputedStyle(e).color.match(/\d+/)[0];
    document.body.innerHTML = '<style>.a { color: rgb(1, 0, 0) } div::part(q) { color: rgb(2, 0, 0) }</style><p class="a">x</p>';
    const one = make(document.body, '<style>.a { color: rgb(3, 0, 0) } :host(.on) { color: rgb(4, 0, 0) } ::slotted(.a) { color: rgb(5, 0, 0) !important }</style><p class="a">x</p><p part="q">x</p><slot></slot><i>x</i>');
    const two = make(document.body, '<p class="a">x</p><i>x</i>', '.a { color: rgb(6, 0, 0) } * { --all: 1 }');
    const inner = make(one, '<p class="a">x</p><p part="r">x</p>');
    one.appendChild(document.createElement('style')).textContent = 'div::part(r) { color: rgb(7, 0, 0) }';
    const kid = one.host.appendChild(document.createElement('b'));
    kid.className = 'a';
    const read = () => [document.querySelector('p'), one.querySelector('.a'), one.querySelector('[part]'), one.querySelector('i'), two.querySelector('.a'),
      two.querySelector('i'), inner.querySelector('.a'), inner.querySelector('[part]'), kid].map(color).join(' ');
    const rows = [read()];
    one.host.className = 'on'; rows.push(read());
    two.append(kid); rows.push(read());
    two.adoptedStyleSheets = []; rows.push(read());
    one.querySelector('style').textContent = '.a { color: rgb(8, 0, 0) }'; rows.push(read());
    return rows;
  });
  assert.deepEqual(colors, [
    '1 3 2 0 6 0 0 7 5',
    '1 3 2 4 6 0 4 7 5',
    '1 3 2 4 6 0 4 7 6',
    '1 3 2 4 0 0 4 7 0',
    '1 8 2 0 0 0 0 7 0',
  ]);

  // What makes an element an offset parent, set on one of many that don't.
  const parents = await page.evaluate(() => {
    const at = {};
    for (const [style, tag = 'div'] of [['color: red'], ['position: relative'], ['position: sticky'], ['transform: scale(1)'], ['filter: blur(0px)'],
      ['backdrop-filter: blur(1px)'], ['perspective: 9px'], ['transform-style: preserve-3d'], ['contain: paint'], ['contain: size'],
      ['will-change: transform'], ['will-change: color'], ['position: fixed'], ['', 'td']]) {
      const box = `<${tag} id="box" style="${style}">`;
      document.body.innerHTML = '<div>'.repeat(4) + (tag === 'td' ? '<table><tr>' + box : box) + '<div>'.repeat(4) + '<b>x</b><u style="position: fixed">y</u>';
      at[style || tag] = [...document.querySelectorAll('b, u')].map(e => (e.offsetParent ? e.offsetParent.id || e.offsetParent.localName : '-')).join(' ');
    }
    // The offset parent is never in a shadow tree that the element is not in.
    document.body.innerHTML = '<section><b>x</b></section>';
    document.querySelector('section').attachShadow({mode: 'open'}).innerHTML = '<div style="padding: 9px; position: relative"><p><slot></slot></p></div>';
    at.slot = document.querySelector('b').offsetParent.localName;
    return at;
  });
  assert.deepEqual(parents, {
    'color: red': 'body -', 'position: relative': 'box -', 'position: sticky': 'box -', 'transform: scale(1)': 'box box', 'filter: blur(0px)': 'box box',
    'backdrop-filter: blur(1px)': 'box box', 'perspective: 9px': 'box box', 'transform-style: preserve-3d': 'box box', 'contain: paint': 'box box', 'contain: size': 'body -',
    'will-change: transform': 'box box', 'will-change: color': 'body -', 'position: fixed': 'box -', td: 'box -',
    slot: 'body',
  });

  // An observer hears of each append once, in order, and after it has happened.
  await fresh();
  const records = await page.evaluate(async () => {
    const out = [], name = n => (n ? n.id || n.nodeName : '-');
    const say = list => { for (const m of list) out.push(`${name(m.target)} +${[...m.addedNodes].map(name)} -${[...m.removedNodes].map(name)} ${name(m.previousSibling)} ${name(m.nextSibling)}`); };
    const make = id => Object.assign(document.createElement('p'), {id});
    const watch = new MutationObserver(list => { out.push(`called ${list.length}`); say(list); });
    watch.observe(document, {childList: true, subtree: true});
    const a = make('a'), b = make('b'), c = make('c');
    a.append(make('unseen'));
    document.body.append(a);
    document.body.appendChild(b);
    say(watch.takeRecords());
    Promise.resolve().then(() => out.push('microtask'));
    a.append(make('d'), make('e'), document.createTextNode('f'));
    b.textContent = 'text';
    c.textContent = '';
    b.append(c, a);
    const f = document.createDocumentFragment();
    f.append(make('g'), make('h'));
    document.body.append(f);
    document.body.append();
    out.push('end');
    await 0;
    await 0;
    const loose = make('loose'), near = new MutationObserver(say);
    near.observe(loose, {childList: true});
    loose.append(make('i'));
    loose.firstChild.append(make('unseen'));
    say(near.takeRecords());
    return out;
  });
  assert.deepEqual(records, [
    'BODY +a - - -', 'BODY +b - a -',
    'end', 'called 5',
    'a +d,e,#text - unseen -', 'b +#text - - -', 'BODY + -a - b', 'b +c,a - #text -', 'BODY +g,h - b -', 'microtask',
    'loose +i - - -',
  ]);

  // Appends in a frame, by its own code, and of nodes that come from elsewhere.
  await fresh();
  const framed = await page.evaluate(() => {
    const out = [], frame = document.body.appendChild(document.createElement('iframe')), w = frame.contentWindow, d = frame.contentDocument;
    customElements.define('x-told', class extends HTMLElement {
      connectedCallback() { out.push(`connected in ${this.ownerDocument === d ? 'frame' : 'page'}`); }
      disconnectedCallback() { out.push('disconnected'); }
      adoptedCallback() { out.push('adopted'); }
    });
    w.out = out;
    w.eval(`{
      const row = document.createElement('p');
      row.append(document.createElement('i'));
      document.body.appendChild(row);
      out.push(document.body.innerHTML, row.ownerDocument === document);
      const script = document.createElement('script');
      script.textContent = 'out.push("ran")';
      document.body.appendChild(script);
      script.remove();
    }`);
    const told = document.createElement('x-told'), wrap = d.createElement('div');
    wrap.append(told);
    d.body.append(wrap);
    told.remove();
    wrap.append(told);
    document.body.append(told);
    const box = document.createElement('div');
    box.append(d.createElement('b'));
    out.push(box.firstChild.ownerDocument === document);
    return out;
  });
  assert.deepEqual(framed, ['<p><i></i></p>', true, 'ran', 'adopted', 'connected in frame', 'disconnected', 'connected in frame',
    'disconnected', 'adopted', 'connected in page', true]);

  await fresh();
  // The native append leaves a checked radio button to the general way.
  const radios = await page.evaluate(() => {
    const form = document.createElement('form');
    for (let i = 0; i < 3; i++) form.appendChild(Object.assign(document.createElement('input'), {type: 'radio', name: 'n', checked: true}));
    return [...form.children].map(e => e.checked);
  });
  assert.deepEqual(radios, [false, false, true]);

  // Growth, each next to something of the same size that was always quick.
  // Looking at everything takes more than a hundred times as long, and several times for shadow trees.
  await fresh();
  const growth = await page.evaluate(() => {
    const time = f => Math.min(...[0, 1, 2].map(() => { const s = performance.now(); f(); return performance.now() - s; })), out = {};
    document.body.innerHTML = '<p></p>'.repeat(8000);
    const plain = time(() => document.querySelectorAll('p:has(.x)').length);
    for (const s of ['p:has(+ .x)', 'p:nth-child(5 of p)', 'p:nth-last-child(5 of p)']) out[s] = [time(() => document.querySelectorAll(s).length), plain, 40];
    document.body.innerHTML = '<div>'.repeat(150) + '<p>x</p>'.repeat(200);
    const deep = [...document.querySelectorAll('p')];
    out.offsetTop = [time(() => { for (const p of deep) p.offsetTop; }), time(() => { for (const p of deep) p.getBoundingClientRect(); }), 40];
    return out;
  });
  await fresh();
  growth['rules of other shadow trees'] = await page.evaluate(() => {
    const trees = name => {
      const sheet = new CSSStyleSheet(), all = [];
      sheet.replaceSync('.a[k] { top: 0 }'.repeat(40));
      document.body.replaceChildren();
      for (let i = 0; i < 250; i++) {
        const root = document.body.appendChild(document.createElement('div')).attachShadow({mode: 'open'});
        root.adoptedStyleSheets = [sheet];
        root.innerHTML = `<p class="${name}">x</p>`.repeat(4);
        all.push(...root.children);
      }
      const took = [0, 1, 2, 3].map(() => {
        getComputedStyle(all[0]).color;
        const s = performance.now();
        for (const p of all) p.classList.toggle('on');
        getComputedStyle(all[0]).color;
        return performance.now() - s;
      });
      return Math.min(...took);
    };
    return [trees('a'), trees('b'), 3];
  });
  console.log(growth);
  for (const [what, [took, control, times]] of Object.entries(growth)) {
    assert(took < Math.max(control, 2) * times, `${what}: ${took.toFixed(1)} ms, next to ${control.toFixed(1)} ms`);
  }
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
