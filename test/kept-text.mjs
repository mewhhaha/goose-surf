// The HTML given to innerHTML and the values given to fields are collected once
// nothing shows them, and never before. Random changes to a page are checked
// against a model that has only a number for each text, so that the model itself
// keeps no text alive. KS_HOST names a native host, without it the Node host
// runs, and with KS_REAL Chromium does.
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

const server = createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (!u.pathname.endsWith('.css')) { r.setHeader('content-type', 'text/html'); return r.end('<!doctype html><title>kept text</title><body>'); }
  // Two folders have the same sheet, so its text alone doesn't say where its pictures are.
  const n = u.searchParams.get('n');
  r.setHeader('content-type', 'text/css');
  if (u.pathname.endsWith('/more.css')) return r.end(`#l${n} { --q${n}: url("q${n}.png"); border-image-source: var(--q${n}); }`);
  r.end(`@import "../i${n}/more.css?n=${n}"; @property --k${n} { syntax: "<url>"; inherits: true; initial-value: url(none.png); }
#l${n} { --p${n}: url("p${n}.png"); --k${n}: url("k${n}.png"); --t${n}: "${'x'.repeat(200)}${n}"; background-image: url("b${n}.png"); mask-image: var(--p${n}); }`);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

const inPage = () => {
  // Text number n, always the same. Every length matters: short text is shared, long text isn't.
  const text = n => {
    let x = n * 2654435761 >>> 0, s = 't' + n;
    const len = [3, 40, 127, 128, 129, 300, 700, 3000][x % 8];
    while (s.length < len) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; s += ' ' + (x >>> 8).toString(36) + (x % 5 ? '' : '\u00e9\u4e2d'); }
    return s;
  };
  const el = (tag, parent = document.body) => parent.appendChild(document.createElement(tag));
  const same = (got, want, what) => { if (got !== want) throw Error(`${what}: ${JSON.stringify(String(got).slice(0, 90))} instead of ${JSON.stringify(String(want).slice(0, 90))}`); };
  const field = (tag, n) => { const e = el(tag); e.value = text(n); return e; };
  let undo = null;
  customElements.define('x-told', class extends HTMLElement {
    static observedAttributes = ['title'];
    attributeChangedCallback(name, was, now) { this.told = [was, now]; }
  });
  // Each makes something out of the texts n to n + 3 and answers how to check it, and what to remove.
  const kinds = {
    html(n) {
      const e = el('div');
      e.innerHTML = `<p title="${text(n)}">${text(n + 1)}\r\n</p><!--${text(n + 2)}--><b class="${'c' + n}">${text(n + 3)}</b>`;
      const [p, c, b] = e.childNodes;
      return [e, () => {
        same(p.title, text(n), 'attribute'); same(p.textContent, text(n + 1) + '\n', 'text');
        same(c.data, text(n + 2), 'comment'); same(b.className, 'c' + n, 'class');
        same(e.innerHTML, `<p title="${text(n)}">${text(n + 1)}\n</p><!--${text(n + 2)}--><b class="c${n}">${text(n + 3)}</b>`, 'markup');
      }];
    },
    whole(n) { const e = el('div'); e.innerHTML = text(n); return [e, () => { same(e.firstChild.data, text(n), 'whole text'); same(e.innerHTML, text(n), 'whole markup'); }]; },
    beside(n) {
      const e = el('div'); e.textContent = text(n);
      e.insertAdjacentHTML('beforeend', `<i>${text(n + 1)}</i>`); e.insertAdjacentHTML('afterbegin', text(n + 2));
      return [e, () => same(e.textContent, text(n + 2) + text(n) + text(n + 1), 'inserted')];
    },
    input(n) { const e = field('input', n); return [e, () => { same(e.value, text(n), 'input'); same(e.getAttribute('value'), null, 'default of an input'); }]; },
    area(n) {
      const e = field('textarea', n); e.setSelectionRange(1, 3);
      return [e, () => { same(e.value, text(n), 'text area'); same(e.value.slice(e.selectionStart, e.selectionEnd), text(n).slice(1, 3), 'selection'); same(e.textLength, text(n).length, 'length'); }];
    },
    // Undo is for the last edit in a page, so only the last of these is still to be undone.
    typed(n) {
      undo?.();
      const e = field('textarea', n); e.focus(); e.setSelectionRange(0, 0);
      document.execCommand('insertText', false, text(n + 1)); document.execCommand('insertText', false, text(n + 2));
      const verify = () => same(e.value, undo === back ? text(n + 1) + text(n + 2) + text(n) : text(n), 'typed');
      const back = () => {
        if (e.isConnected) { verify(); e.focus(); document.execCommand('undo'); if (e.value !== text(n)) document.execCommand('undo'); }
        undo = null; if (e.isConnected) verify();
      };
      undo = back;
      return [e, () => { verify(); if (undo === back && random(4) === 0) back(); }];
    },
    reset(n) {
      const f = el('form'); f.innerHTML = `<textarea>${text(n)}</textarea><input value="${text(n + 1)}">`;
      const [a, i] = f.elements; a.value = text(n + 2); i.value = text(n + 3);
      let was = true;
      return [f, () => {
        same(a.value, was ? text(n + 2) : text(n), 'value of a text area'); same(i.value, was ? text(n + 3) : text(n + 1), 'value of an input');
        same(a.defaultValue, text(n), 'default of a text area'); same(i.defaultValue, text(n + 1), 'default');
        f.reset(); was = false;
      }];
    },
    clone(n) {
      const e = field('textarea', n), i = field('input', n + 1), c = document.body.appendChild(e.cloneNode(true)), d = document.body.appendChild(i.cloneNode());
      e.value = i.value = ''; e.remove(); i.remove();
      return [[c, d], () => { same(c.value, text(n), 'copied text area'); same(d.value, text(n + 1), 'copied input'); }];
    },
    type(n) { const e = field('input', n); e.type = 'hidden'; e.type = 'text'; return [e, () => same(e.value, text(n), 'value after its type changed')]; },
    select(n) {
      const e = el('select'); e.innerHTML = `<option value="${text(n)}">${text(n + 1)}</option><option selected>${text(n + 2)}</option>`;
      return [e, () => { same(e.value, text(n + 2), 'select'); same(e.options[0].value, text(n), 'option'); same(e.options[0].text, text(n + 1), 'option text'); }];
    },
    style(n) {
      const e = el('div'); e.innerHTML = `<style>#s${n} { --t${n}: "${text(n)}"; width: ${n % 900 + 1}px } @media all { #s${n} b { height: ${n % 700 + 1}px; content: "${text(n + 1)}" } }</style><p id=s${n}><b style="display:block">x</b></p>`;
      const p = e.lastChild, st = e.firstChild;
      return [e, () => {
        same(getComputedStyle(p).getPropertyValue('--t' + n), `"${text(n)}"`, 'custom property'); same(p.offsetWidth, n % 900 + 1, 'width');
        same(p.firstChild.offsetHeight, n % 700 + 1, 'height'); same(st.sheet.cssRules.length, 2, 'rules');
        same(st.sheet.cssRules[0].style.getPropertyValue('--t' + n), `"${text(n)}"`, 'property of a rule');
      }];
    },
    template(n) { const e = el('template'); e.innerHTML = `<p>${text(n)}</p>`; return [e, () => { same(e.content.textContent, text(n), 'template'); same(e.innerHTML, `<p>${text(n)}</p>`, 'markup of a template'); }]; },
    parsed(n) {
      const d = new DOMParser().parseFromString(`<title>${text(n)}</title><textarea>${text(n + 1)}</textarea>`, 'text/html'), a = d.querySelector('textarea');
      a.value = text(n + 2);
      return [[], () => { same(d.title, text(n), 'title'); same(a.defaultValue, text(n + 1), 'default in another document'); same(a.value, text(n + 2), 'value in another document'); }];
    },
    shadow(n) {
      const e = el('div'), s = e.attachShadow({mode: 'open'}); s.innerHTML = `<style>i { width: ${n % 800 + 1}px; display: block }</style><i>${text(n)}</i><input>`; s.lastChild.value = text(n + 1);
      return [e, () => { same(s.childNodes[1].textContent, text(n), 'shadow text'); same(s.lastChild.value, text(n + 1), 'shadow value'); same(s.childNodes[1].offsetWidth, n % 800 + 1, 'shadow width'); }];
    },
    records(n) {
      const e = el('div'), o = new MutationObserver(() => {});
      e.innerHTML = `<p title="${text(n)}">${text(n + 1)}</p>`;
      o.observe(e, {subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true});
      const p = e.firstChild, t = p.firstChild; p.title = ''; t.data = ''; e.innerHTML = text(n + 2);
      const all = o.takeRecords();
      return [e, () => { same(all[0].oldValue, text(n), 'old attribute'); same(all[1].oldValue, text(n + 1), 'old text'); same(all[2].addedNodes[0].data, text(n + 2), 'added text'); same(all[2].removedNodes[0], p, 'removed'); }];
    },
    told(n) { const e = el('div'); e.innerHTML = `<x-told title="${text(n)}"></x-told>`; const x = e.firstChild; x.title = text(n + 1); return [e, () => { same(x.told[0], text(n), 'old value told'); same(x.told[1], text(n + 1), 'new value told'); }]; },
    script(n) {
      const e = el('script'); e.text = `window.f${n} = () => ${JSON.stringify(text(n))}`;
      return [e, () => { const f = window['f' + n]; same(f(), text(n), 'result of a script'); same(String(f), `() => ${JSON.stringify(text(n))}`, 'its source'); same(e.text, `window.f${n} = () => ${JSON.stringify(text(n))}`, 'text of a script'); }];
    },
    passed(n) { const a = field('textarea', n), e = el('div'); e.title = a.value; e.dataset.x = a.value; e.textContent = a.value; a.value = ''; a.remove(); return [e, () => { same(e.title, text(n), 'title'); same(e.dataset.x, text(n), 'data attribute'); same(e.textContent, text(n), 'text'); }]; },
  };
  const slow = {
    async frame(n) {
      const e = el('iframe'), loaded = new Promise(r => { e.onload = r; });
      e.srcdoc = `<p>${text(n)}</p><textarea>${text(n + 1)}</textarea>`; await loaded;
      const d = e.contentDocument, a = d.querySelector('textarea'); a.value = text(n + 2); d.querySelector('p').innerHTML = text(n + 3);
      return [e, () => { same(e.srcdoc, `<p>${text(n)}</p><textarea>${text(n + 1)}</textarea>`, 'srcdoc'); same(a.value, text(n + 2), 'value in a frame'); same(a.defaultValue, text(n + 1), 'default in a frame'); same(d.querySelector('p').textContent, text(n + 3), 'text in a frame'); }];
    },
    // The second sheet comes in the place of the first, and has the same text but
    // another address. It is only for print at first, so it isn't read before it is checked.
    async sheet(n) {
      const p = el('p'), e = document.createElement('link'); p.id = 'l' + n; e.rel = 'stylesheet';
      for (const from of ['a', 'b']) { const loaded = new Promise(r => { e.onload = r; }); e.media = from === 'b' ? 'print' : 'all'; e.href = `/${from}${n}/s.css?n=${n}`; document.head.append(e); await loaded; }
      let late = 0;
      return [[e, p], () => {
        if (late++ < 1) { same(getComputedStyle(p).backgroundImage, 'none', 'picture for print'); return; }
        e.media = 'all';
        const s = getComputedStyle(p), at = `url("${location.origin}/b${n}/`;
        same(s.backgroundImage, at + `b${n}.png")`, 'picture'); same(s.maskImage, at + `p${n}.png")`, 'picture by a property');
        same(s.borderImageSource, `url("${location.origin}/i${n}/q${n}.png")`, 'picture of an imported sheet');
        same(s.getPropertyValue('--k' + n), at + `k${n}.png")`, 'registered property'); same(s.getPropertyValue('--t' + n), `"${'x'.repeat(200)}${n}"`, 'text of a sheet');
        p.style.color = p.style.color ? '' : 'red';
      }];
    },
  };
  const live = [];
  let x = 0, next = 1;
  const random = n => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return (x >>> 7) % n; };
  // Text that takes the numbers and the room of what was freed.
  let junk = [];
  const spoil = () => { junk = Array.from({length: 40}, (_, i) => ('junk ' + next + ' ' + i + ' ').repeat(1 + i)); };
  const drop = () => { const [what] = live.splice(random(live.length), 1); for (const e of [what[0]].flat()) e.remove(); };
  const check = () => { for (const [, f, name] of live) try { f(); } catch (e) { throw Error(name + ', ' + e.message); } };
  const pick = o => { const all = Object.keys(o); return all[random(all.length)]; };
  window.seed = n => { x = n; };
  // One task, whose texts are collected while it runs.
  window.quick = n => {
    for (let i = 0; i < n; i++) {
      const k = pick(kinds); live.push([...kinds[k](next), k]); next += 4;
      if (live.length > 30) drop();
      if (i % 4 === 0) spoil();
      if (random(3) === 0) { const [, f, name] = live[random(live.length)]; try { f(); } catch (e) { throw Error(name + ' in a task, ' + e.message); } }
    }
    check();
  };
  window.wait = async () => { const k = pick(slow); live.push([...await slow[k](next), k]); next += 4; spoil(); check(); };
  window.check = () => { check(); spoil(); };
  window.clear = () => { while (live.length) drop(); junk = []; };
  // Different all over, since equal text can share its place. In markup only
  // the spaces in the tags are, so that nothing of it is in the page's own text.
  const digit = (i, k) => (Math.imul(i * 7919 + k + 1, 2654435761) >>> 0) % 9;
  const rows = (n, f) => Array.from({length: n}, (_, k) => f(k)).join('');
  window.redraw = (from, to) => { const e = el('div'); for (let i = from; i < to; i++) e.innerHTML = rows(8000, k => '<b' + ' '.repeat(digit(i, k)) + '>x</b>'); e.remove(); };
  window.retype = (from, to) => { const e = el('textarea'); for (let i = from; i < to; i++) e.value = rows(60000, k => digit(i, k)); e.remove(); };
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
  await page.evaluate(n => seed(n), seed);
  for (let i = 0; i < rounds; i++) {
    await page.evaluate(n => quick(n), i % 10 === 9 ? 200 : 12);
    await collect();
    await page.evaluate(() => check());
    if (i % 3 === 0) { await page.evaluate(() => wait()); await collect(); }
    if (i % 8 === 0) await page.screenshot();
    await page.evaluate(() => check());
  }
  await page.evaluate(() => clear());
  console.log(`ok text stays while it is used (seed ${seed})`);
  if (!real) {
    const targetId = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    const used = async () => { await collect(); return (await cdp.send('Kitesurf.getMemoryStats', {targetId})).textBytes; };
    // 60,000 characters or more each time. All of them would be about 2.4 MB.
    for (const what of ['redraw', 'retype']) {
      await page.evaluate(w => window[w](0, 5), what);
      const before = await used();
      for (let i = 5; i < 25; i += 10) await page.evaluate(([w, i]) => window[w](i, i + 10), [what, i]);
      const grown = await used() - before;
      assert.ok(grown < 1e6, `${what}: ${grown} bytes of text are left`);
    }
    console.log('ok text goes when it is not');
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
