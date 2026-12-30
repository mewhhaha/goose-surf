// The same DOM loops in the page's own world and in an isolated one, which is where Playwright
// and Puppeteer run their helpers, and in a frame of the same origin, where Vitest runs every test. ns per operation, median of 7.
//   node world.mjs [goose|chromium]
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('@playwright/test');
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
const code = `(() => {
  const all = [...document.querySelectorAll('i')], out = {};
  const attr = e => e.getAttribute('role'), plain = x => x + 1;
  const time = (name, f) => { const t = []; for (let r = 0; r < 9; r++) { const s = performance.now(); for (let k = 0; k < 20; k++) f(); t.push((performance.now() - s) * 1e6 / 20 / all.length); } out[name] = Math.round(t.slice(2).sort((a, b) => a - b)[3]); };
  let n = 0;
  time('plain function call', () => { for (let i = 0; i < all.length; i++) n += plain(i); });
  time('object property', () => { const o = { a: 1 }; for (let i = 0; i < all.length; i++) n += o.a; });
  time('e.nodeName', () => { for (let i = 0; i < all.length; i++) n += e(i).nodeName.length; });
  time('e.tagName', () => { for (let i = 0; i < all.length; i++) n += e(i).tagName.length; });
  time('e.parentElement', () => { for (let i = 0; i < all.length; i++) n += e(i).parentElement ? 1 : 0; });
  time('e.firstChild', () => { for (let i = 0; i < all.length; i++) n += e(i).firstChild ? 1 : 0; });
  time('e.nodeType', () => { for (let i = 0; i < all.length; i++) n += e(i).nodeType; });
  time('e.getAttribute', () => { for (let i = 0; i < all.length; i++) n += e(i).getAttribute('role') ? 1 : 0; });
  time('getAttribute in a function', () => { for (let i = 0; i < all.length; i++) n += attr(e(i)) ? 1 : 0; });
  time('ownerDocument.defaultView', () => { for (let i = 0; i < all.length; i++) n += e(i).ownerDocument.defaultView ? 1 : 0; });
  time('getComputedStyle().display', () => { for (let i = 0; i < all.length; i++) n += getComputedStyle(e(i)).display.length; });
  time('instanceof Element', () => { for (let i = 0; i < all.length; i++) n += e(i) instanceof Element ? 1 : 0; });
  time('for-of over an array', () => { for (const x of all) n++; });
  time('typeof Date (global)', () => { for (let i = 0; i < all.length; i++) n += typeof Date === 'function' ? 1 : 0; });
  time('text.replace(/\\\\s+/g)', () => { for (let i = 0; i < all.length; i++) n += 'Customer 12'.replace(/\\s+/g, ' ').length; });
  function e(i) { return all[i]; }
  return out;
})()`;
const got = {};
for (const kind of process.argv[2] ? [process.argv[2]] : ['goose', 'chromium']) {
  const browser = await chromium.launch({ executablePath: bins[kind] }), page = await browser.newPage();
  await page.setContent('<!doctype html><main>' + '<i role=x>Customer 1</i>'.repeat(1000) + '</main>');
  const cdp = await page.context().newCDPSession(page), { frameTree } = await cdp.send('Page.getFrameTree');
  const run = async contextId => (await cdp.send('Runtime.evaluate', { expression: code, returnByValue: true, contextId })).result.value;
  got[kind + ' page'] = await run();
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'w' });
  got[kind + ' isolated'] = await run(executionContextId);
  // A frame of the same origin, which is where Vitest runs every test.
  await page.evaluate(() => new Promise(done => { const f = document.createElement('iframe'); f.onload = done; f.srcdoc = '<!doctype html><main>' + '<i role=x>Customer 1</i>'.repeat(1000) + '</main>'; document.body.append(f); }));
  got[kind + ' in a frame'] = await page.frames()[1].evaluate(code);
  await browser.close();
}
const cols = Object.keys(got);
console.log(''.padEnd(30), ...cols.map(c => c.padStart(18)));
for (const k in got[cols[0]]) console.log(k.padEnd(30), ...cols.map(c => String(got[c][k]).padStart(18)));
