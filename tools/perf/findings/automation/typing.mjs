// Typing 30 characters into the search field above a table, and 20 clicks, by number of rows. ms per key or click, median of 5.
//   node typing.mjs [goose|chromium]
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('@playwright/test');
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
const html = readFileSync(new URL('orders.html', import.meta.url));
const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const med = async f => { const t = []; for (let i = 0; i < 6; i++) { const s = performance.now(); await f(); t.push(performance.now() - s); } return t.slice(1).sort((a, b) => a - b)[2]; };
for (const kind of process.argv[2] ? [process.argv[2]] : ['goose', 'chromium']) {
  const browser = await chromium.launch({ executablePath: bins[kind] });
  for (const rows of [100, 200, 400, 800]) {
    const page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
    await page.goto(`http://127.0.0.1:${server.address().port}/?rows=${rows}`);
    await page.locator('[name=q]').focus();
    // Raw key events: nothing of Playwright's own runs in the page.
    const key = await med(async () => { for (const c of 'abcdefghijklmnopqrstuvwxyzabcd') { await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, code: 'Key' + c.toUpperCase() }); await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c, code: 'Key' + c.toUpperCase() }); } }) / 30;
    const mouse = await med(async () => { for (let i = 0; i < 20; i++) for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: 640, y: 300 + i, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }); }) / 20;
    console.log(kind.padEnd(9), String(rows).padStart(5), 'rows  key', key.toFixed(2).padStart(6), ' click', mouse.toFixed(2).padStart(6));
    await page.close();
  }
  await browser.close();
}
server.close();
