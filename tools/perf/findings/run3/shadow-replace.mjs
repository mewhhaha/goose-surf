// Replaces 20 custom elements that have a shadow root, and a layout is read. Median ms of 40, beside 0 and 1,000 rows.
//   node tools/perf/findings/run3/shadow-replace.mjs [--chromium]
import { open } from '../all-2/lib.mjs';
const { context, close } = await open();
for (const rows of [0, 1000]) {
  const page = await context.newPage();
  await page.setContent('<!doctype html><div id=h></div>' + '<p>row</p>'.repeat(rows));
  console.log(String(rows).padStart(5), 'rows:', await page.evaluate(() => {
    customElements.define('x-item', class extends HTMLElement {
      connectedCallback() { if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).innerHTML = '<style>:host{display:block}b{color:red}</style><b><slot></slot></b><i>1</i>'; } });
    const h = document.getElementById('h'), t = [];
    for (let k = 0; k < 40; k++) { const s = performance.now(); h.replaceChildren(...Array.from({ length: 20 }, (_, i) => { const e = document.createElement('x-item'); e.textContent = 'n' + i; return e; })); h.offsetHeight; t.push(performance.now() - s); }
    return t.sort((a, b) => a - b)[20].toFixed(2) + ' ms';
  }));
  await page.close();
}
await close();
