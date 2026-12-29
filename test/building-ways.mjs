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

  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
