// Elements with shadow trees that come and go: in which order the custom ones in
// them react, and who hears of a slot. KS_HOST names a native host;
// COMPARE_CHROMIUM a browser to compare with; without either the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST, reference = process.env.COMPARE_CHROMIUM;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
try {
  const browser = reference ? await chromium.launch({executablePath: reference}) : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><div id=h></div>');

  // A random tree with shadow trees in it, whose elements react in the order of a plain walk.
  assert.equal(await page.evaluate(() => {
    let seed = 9, log = [];
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
    customElements.define('x-n', class extends HTMLElement { connectedCallback() { log.push('+' + this.id); } disconnectedCallback() { log.push('-' + this.id); } });
    const walk = n => [...(n.localName === 'x-n' ? [n.id] : []), ...(n.shadowRoot ? walk(n.shadowRoot) : []), ...[...n.children].flatMap(walk)];
    const h = document.getElementById('h');
    let id = 0;
    for (let round = 0; round < 300; round++) {
      const make = d => {
        const e = document.createElement(rnd(3) ? 'x-n' : 'div'); e.id = ++id;
        if (!rnd(3)) { const s = e.attachShadow({mode: 'open'}); s.append('t'); for (let i = rnd(4); i > 0 && d < 5; i--) s.append(make(d + 1)); }
        for (let i = rnd(4); i > 0 && d < 5; i--) e.append(make(d + 1), 'u');
        return e;
      };
      const before = [...h.children].flatMap(walk).map(x => '-' + x), next = [make(0), make(0)], after = next.flatMap(walk).map(x => '+' + x);
      log = [];
      h.replaceChildren(...next);
      if (log.join() !== [...before, ...after].join()) return `round ${round}: ${log}, not ${[...before, ...after]}`;
    }
    h.replaceChildren();
    return 'ok';
  }), 'ok');

  assert.deepEqual(await page.evaluate(async () => {
    const out = [], h = document.getElementById('h'), turn = () => new Promise(r => setTimeout(r));
    const make = (id, html = '<p><slot></slot></p>') => { const e = document.createElement('div'); e.id = id; e.attachShadow({mode: 'open'}).innerHTML = html; return e; };
    const hears = id => ev => out.push(`${id}:${ev.target.localName}:${ev.eventPhase}`);
    const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map(i => make(i));
    a.shadowRoot.querySelector('slot').addEventListener('slotchange', hears('slot'));
    b.shadowRoot.addEventListener('slotchange', hears('root'), true);
    c.shadowRoot.querySelector('p').onslotchange = hears('hand');
    d.shadowRoot.querySelector('p').setAttribute('onslotchange', 'window.attr = (window.attr || 0) + 1');
    // It isn't composed, so nobody around the host hears it.
    h.addEventListener('slotchange', hears('outside')); addEventListener('slotchange', hears('window'));
    h.replaceChildren(a, b, c, d, e);
    for (const x of [a, b, c, d, e]) x.append('1');
    await turn(); out.push(window.attr);
    // One that listens from an earlier event on, and one that stops.
    a.shadowRoot.querySelector('slot').addEventListener('slotchange', () => { e.shadowRoot.addEventListener('slotchange', hears('late')); }, {once: true});
    b.shadowRoot.removeEventListener('slotchange', hears('root'), true);
    for (const x of [a, e]) x.append('2');
    await turn();
    // A slot in a slot: the outer host's tree hears of the inner one's.
    const outer = make('outer', '<div id=inner><slot name=x></slot></div>'), inner = outer.shadowRoot.getElementById('inner');
    inner.attachShadow({mode: 'open'}).innerHTML = '<slot></slot>'; h.append(outer); await turn(); out.push('|');
    outer.shadowRoot.addEventListener('slotchange', hears('outer')); inner.shadowRoot.addEventListener('slotchange', hears('inner'));
    const i = document.createElement('i'); i.slot = 'x'; outer.append(i); await turn(); i.slot = 'y'; await turn(); inner.append('z'); await turn();
    return out;
  }), ['slot:slot:2', 'root:slot:1', 'hand:slot:3', 1, 'slot:slot:2', 'late:slot:3', '|', 'inner:slot:3', 'outer:slot:3', 'inner:slot:3', 'outer:slot:3', 'inner:slot:3']);
  if (reference) await browser.close();
  console.log('replaced shadow trees: ok');
} finally { host?.kill('SIGKILL'); }
process.exit();
