// Times the steps a Playwright or Puppeteer test is made of, in Goose Surf and Chromium by turns.
//   node steps.mjs [--runs 7] [--rows 200] [--only goose|chromium] [--puppeteer] [STEP...]
// Needs `npm ci --prefix test/launchers`. KS_HOST and CHROMIUM pick other browsers.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const require = createRequire(root + 'test/launchers/package.json');
const { chromium, expect } = require('@playwright/test');
const argv = process.argv.slice(2), names = [];
const opt = { runs: 7, rows: 200 };
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--puppeteer') opt.puppeteer = true;
  else if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i];
  else names.push(argv[i]);
}
const runs = +opt.runs, rows = +opt.rows;
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
const which = opt.only ? [opt.only] : ['goose', 'chromium'];

const html = `<!doctype html><title>Orders</title><link rel=stylesheet href=/app.css>
<header><nav aria-label=Main><a href=/>Home</a> <a href=/orders>Orders</a> <a href=/help>Help</a></nav></header>
<main><h1>Orders</h1><form><label>Search <input name=q placeholder="Find an order"></label>
<label>Status <select name=s><option>Any<option>Open<option>Paid</select></label>
<label><input type=checkbox name=late> Late only</label><button type=button id=add>Add order</button></form>
<p role=status>Ready</p><table><thead><tr><th>Number<th>Customer<th>Total<th></thead><tbody></tbody></table>
<div role=dialog aria-label="New order" hidden><button id=close>Close</button></div></main><script src=/app.js></script>`;
const css = `body{font:14px/1.5 sans-serif;margin:0;color:#222}header{background:#235;padding:12px}nav a{color:#fff}
main{max-width:900px;margin:auto}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}
tr:nth-child(even){background:#f6f8fa}button{border:1px solid #888;border-radius:4px;padding:4px 10px}[role=dialog]{position:fixed;inset:100px;background:#fff;box-shadow:0 4px 20px #0006}[hidden]{display:none}`;
const js = `const body=document.querySelector('tbody'),status=document.querySelector('[role=status]');
body.innerHTML=Array.from({length:${rows}},(_,i)=>'<tr data-testid="row-'+i+'"><td>#'+(1000+i)+'</td><td>Customer '+i+'</td><td>'+(i*3.5).toFixed(2)+'</td><td><button aria-label="Open '+i+'">Open</button></td></tr>').join('');
body.onclick=e=>{if(e.target.matches('button'))status.textContent=e.target.getAttribute('aria-label')};
const dialog=document.querySelector('[role=dialog]');add.onclick=()=>{setTimeout(()=>dialog.hidden=false,0)};document.querySelector('#close').onclick=()=>dialog.hidden=true;
document.querySelector('[name=q]').oninput=e=>status.textContent='Searching '+e.target.value;`;
const server = createServer((q, r) => {
  const p = q.url.split('?')[0];
  if (p === '/app.css') r.setHeader('content-type', 'text/css'), r.end(css);
  else if (p === '/app.js') r.setHeader('content-type', 'text/javascript'), r.end(js);
  else if (p.startsWith('/api')) r.setHeader('content-type', 'application/json'), r.end('{"ok":true}');
  else if (p.startsWith('/m/')) r.setHeader('content-type', 'text/javascript'), r.end(`export default ${p.length}`);
  else r.setHeader('content-type', 'text/html'), r.end(html);
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const times = async (n, f) => { for (let i = 0; i < n; i++) await f(i); };
let n = 0;
// Each step gets a page that shows the app, unless `raw`.
const steps = {
  'launch and close': { raw: 1, run: async b => { const x = await b.launch(); await x.close(); } },
  'launch, page, goto, close': { raw: 1, run: async b => { const x = await b.launch(), p = await x.newPage(); await p.goto(base); await x.close(); } },
  'context + page + close': { raw: 1, run: async b => { const c = await b.browser.newContext(), p = await c.newPage(); await c.close(); } },
  'context, goto, close': { raw: 1, run: async b => { const c = await b.browser.newContext(), p = await c.newPage(); await p.goto(base); await c.close(); } },
  'goto': { run: p => p.goto(base) },
  'reload': { run: p => p.reload() },
  'setContent': { run: p => p.setContent(html) },
  '50 evaluate, one by one': { run: p => times(50, i => p.evaluate(x => x + 1, i)) },
  '500 evaluate at once': { run: p => Promise.all(Array.from({ length: 500 }, (_, i) => p.evaluate(x => x + 1, i))) },
  'evaluate returns 5,000 objects': { run: p => p.evaluate(() => Array.from({ length: 5000 }, (_, i) => ({ id: i, name: 'row ' + i, on: true }))) },
  '20 getByRole().click()': { run: p => times(20, i => p.getByRole('button', { name: `Open ${i}`, exact: true }).click()) },
  '20 getByTestId().click()': { run: p => times(20, i => p.getByTestId(`row-${i}`).locator('button').click()) },
  '20 getByText count': { run: p => times(20, i => p.getByText(`Customer ${i}`).count()) },
  '20 fill': { run: p => times(20, i => p.getByLabel('Search').fill('text ' + i + n++)) },
  'type 30 characters': { run: p => p.getByLabel('Search').pressSequentially('abcdefghijklmnopqrstuvwxyzabcd') },
  'open and close a dialog x10': { run: p => times(10, async () => { await p.locator('#add').click(); await expect(p.getByRole('dialog')).toBeVisible(); await p.locator('#close').click(); await expect(p.getByRole('dialog')).toBeHidden(); }) },
  '20 expect toHaveText': { run: p => times(20, () => expect(p.locator('h1')).toHaveText('Orders')) },
  'allTextContents of rows': { run: p => p.locator('tbody tr').allTextContents() },
  'textContent of 50 rows': { run: async p => { for (const r of (await p.locator('tbody tr').all()).slice(0, 50)) await r.textContent(); } },
  'ariaSnapshot': { run: p => p.locator('body').ariaSnapshot() },
  '20 selectOption + check': { run: p => times(20, async i => { await p.getByLabel('Status').selectOption({ index: i % 3 }); await p.getByLabel('Late').setChecked(i % 2 === 0); }) },
  '20 hover': { run: p => times(20, i => p.getByTestId(`row-${i}`).hover()) },
  'click last row (scrolls)': { run: async p => { await p.getByTestId(`row-${rows - 1}`).locator('button').click(); await p.getByTestId('row-0').locator('button').click(); } },
  'route: 50 fetches fulfilled': { before: p => p.route('**/api/**', r => r.fulfill({ json: { ok: 1 } })), run: p => p.evaluate(() => Promise.all(Array.from({ length: 50 }, (_, i) => fetch('/api/' + i).then(r => r.json())))) },
  'route: 50 fetches continued': { before: p => p.route('**/api/**', r => r.continue()), run: p => p.evaluate(() => Promise.all(Array.from({ length: 50 }, (_, i) => fetch('/api/' + i).then(r => r.json())))) },
  'no route: 50 fetches': { run: p => p.evaluate(() => Promise.all(Array.from({ length: 50 }, (_, i) => fetch('/api/' + i).then(r => r.json())))) },
  'goto with route on everything': { before: p => p.route('**/*', r => r.continue()), run: p => p.goto(base) },
  'exposeFunction x50': { before: p => p.exposeFunction('add1', x => x + 1), run: p => p.evaluate(async () => { for (let i = 0; i < 50; i++) await add1(i); }) },
  'screenshot': { run: p => p.screenshot() },
  'screenshot full page': { run: p => p.screenshot({ fullPage: true }) },
  '10 element screenshots': { run: p => times(10, i => p.getByTestId(`row-${i}`).screenshot()) },
  'traced: goto + 10 clicks': { run: async p => { const c = p.context(); await c.tracing.start({ screenshots: true, snapshots: true }); await p.goto(base); await times(10, i => p.getByTestId(`row-${i}`).locator('button').click()); await c.tracing.stop(); } },
  'untraced: goto + 10 clicks': { run: async p => { await p.goto(base); await times(10, i => p.getByTestId(`row-${i}`).locator('button').click()); } },
  '4 contexts at once': { raw: 1, run: b => Promise.all([1, 2, 3, 4].map(async () => { const c = await b.browser.newContext(), p = await c.newPage(); await p.goto(base); await times(5, i => p.getByTestId(`row-${i}`).locator('button').click()); await c.close(); })) },
  'storageState': { run: async p => { await p.evaluate(() => { localStorage.a = 1; }); await p.context().storageState(); } },
  '100 console.log': { before: p => p.on('console', () => {}), run: p => p.evaluate(() => { for (let i = 0; i < 100; i++) console.log('line', i, { a: 1 }); }) },
};
if (opt.puppeteer) for (const k in steps) if (/getBy|expect|dialog|route|expose|trace|storage|aria|fill|type|hover|scroll|select|contexts|rows|console|element/.test(k)) delete steps[k];
const puppeteer = opt.puppeteer && require('puppeteer-core').default;
const profile = mkdtempSync(tmpdir() + '/steps-');
const launch = kind => opt.puppeteer
  ? puppeteer.launch({ executablePath: bins[kind], pipe: true, headless: true, args: ['--no-sandbox'] }).then(b => (b.newContext = () => b.createBrowserContext(), b))
  : chromium.launch({ executablePath: bins[kind] });
const median = a => a.sort((x, y) => x - y)[a.length >> 1];
const out = [];
for (const [name, step] of Object.entries(steps)) {
  if (names.length && !names.some(q => name.includes(q))) continue;
  const got = { goose: [], chromium: [] };
  let failed = '';
  for (const kind of which) {
    const b = { launch: () => launch(kind) };
    if (!name.startsWith('launch')) b.browser = await b.launch();
    try {
      let page = b;
      if (!step.raw) { page = await b.browser.newPage(); await page.goto(base); page.setDefaultTimeout?.(10000); await step.before?.(page); }
      for (let i = -2; i < runs; i++) {
        const t = performance.now();
        await step.run(page);
        if (i >= 0) got[kind].push(performance.now() - t);
      }
    } catch (e) { failed += ` ${kind}: ${e.message.split('\n')[0]}`; }
    await b.browser?.close();
  }
  const [g, c] = ['goose', 'chromium'].map(k => got[k].length ? median(got[k]) : NaN);
  out.push({ name, goose: g, chromium: c });
  console.log(name.padEnd(34), g.toFixed(1).padStart(8), c.toFixed(1).padStart(8), ('x' + (g / c).toFixed(2)).padStart(7), failed);
}
rmSync(profile, { recursive: true });
if (opt.json) (await import('node:fs')).writeFileSync(opt.json, JSON.stringify(out));
server.close();
process.exit();
