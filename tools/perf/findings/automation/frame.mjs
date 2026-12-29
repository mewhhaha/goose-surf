// Builds a list of 400 rows with createElement, attributes and listeners, in a page and in a frame of the
// same origin, where Vitest runs every test. ms, median of 9. "ready" first turns the lazy prototypes of the
// frame into ordinary ones, by defining each of their properties again.
//   node frame.mjs [goose|chromium]
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('@playwright/test');
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
const build = () => {
  const t = [];
  for (let r = 0; r < 12; r++) {
    const s = performance.now(), ul = document.createElement('ul');
    for (let i = 0; i < 400; i++) {
      const li = document.createElement('li'), label = document.createElement('label'), input = document.createElement('input');
      li.className = 'row'; li.setAttribute('data-id', i);
      input.type = 'checkbox'; input.addEventListener('change', () => {});
      label.appendChild(input); label.appendChild(document.createTextNode('item ' + i)); li.appendChild(label); ul.appendChild(li);
      if (li.ownerDocument !== document || li.firstChild.nodeName !== 'LABEL' || label.parentNode.tagName !== 'LI') throw 1;
    }
    document.body.appendChild(ul); let n = 0;
    for (let e = ul.firstChild; e; e = e.nextSibling) n += e.getAttribute('data-id').length + e.textContent.length;
    ul.remove(); t.push(performance.now() - s);
  }
  return t.slice(3).sort((a, b) => a - b)[4];
};
const ready = () => { for (const k of Object.getOwnPropertyNames(globalThis)) { const v = Object.getOwnPropertyDescriptor(globalThis, k).value;
  for (let p = typeof v === 'function' && v.prototype; p; p = Object.getPrototypeOf(p)) for (const n of Reflect.ownKeys(p)) try { const d = Object.getOwnPropertyDescriptor(p, n); if (d.configurable) Object.defineProperty(p, n, d); } catch {} } };
for (const kind of process.argv[2] ? [process.argv[2]] : ['goose', 'chromium']) {
  const browser = await chromium.launch({ executablePath: bins[kind] }), page = await browser.newPage(), got = {};
  await page.setContent('<!doctype html><body>');
  got.page = await page.evaluate(build);
  await page.evaluate(() => new Promise(done => { const f = document.createElement('iframe'); f.onload = done; f.srcdoc = '<!doctype html><body>'; document.body.append(f); }));
  got.frame = await page.frames()[1].evaluate(build);
  await page.frames()[1].evaluate(ready);
  got['frame, ready'] = await page.frames()[1].evaluate(build);
  console.log(kind.padEnd(9), Object.entries(got).map(([k, v]) => `${k} ${v.toFixed(1)}`).join('   '));
  await browser.close();
}
