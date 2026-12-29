// React watches a checkbox through a `checked` property of its own on the element. A click must not go through it.
//   node checkbox.mjs [goose|chromium]
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('@playwright/test');
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
for (const kind of process.argv[2] ? [process.argv[2]] : ['goose', 'chromium']) {
  const browser = await chromium.launch({ executablePath: bins[kind] }), page = await browser.newPage();
  await page.setContent('<!doctype html><input type=checkbox>');
  await page.evaluate(() => {
    const el = document.querySelector('input'), own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
    window.writes = 0; let known = el.checked;
    Object.defineProperty(el, 'checked', { configurable: true, get() { return own.get.call(this); }, set(v) { writes++; known = v; own.set.call(this, v); } });
    window.changed = 0; el.onclick = () => { if (el.checked !== known) { changed++; known = el.checked; } }; // what React does before onChange
  });
  await page.locator('input').click();
  const got = await page.evaluate(() => ({ writes, changed }));
  console.log(kind.padEnd(9), `writes through the page's property: ${got.writes} (0 expected), changes seen: ${got.changed} (1 expected)`);
  await browser.close();
}
