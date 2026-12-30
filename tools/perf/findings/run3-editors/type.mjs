// Clicks, then types 30 keys: one after another with the time of each, and all at once. For forms/run.mjs and native/profile.mjs.
//   ED=cm,slate,ck,lexical,quill node tools/perf/findings/forms/run.mjs tools/perf/findings/run3-editors/type.mjs
// WAIT=2000 waits before typing. N=300 paragraphs. IN=1 prints how long the page itself was busy with each key.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const dir = resolve(import.meta.dirname, '../../../../out/perf-editors');
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const server = createServer(async (q, r) => {
  const p = q.url.split('?')[0];
  try { const b = await readFile(dir + p); r.setHeader('content-type', types[p.split('.').pop()] ?? 'application/octet-stream'); r.end(b); }
  catch { r.statusCode = 404; r.end(); }
}).listen(0, '127.0.0.1');
server.unref();
await new Promise(r => server.once('listening', r));
const at = { cm: '.cm-content .cm-line', slate: '#ed [data-slate-node=element]', ck: '.ck-content p', lexical: '#root p', quill: '.ql-editor p' };
const raf = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))));
export default async ({ page, phase }) => {
  for (const ed of (process.env.ED ?? 'cm,slate,ck,lexical,quill').split(',')) {
    await phase(ed + ' load', async () => {
      await page.goto(`http://127.0.0.1:${server.address().port}/${ed}.html?n=${process.env.N ?? 300}`);
      await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
      await raf(page);
    });
    if (process.env.ONLY === 'load') continue;
    await page.locator(at[ed]).nth(1).click();
    await raf(page);
    if (process.env.WAIT) await page.waitForTimeout(+process.env.WAIT);
    const text = 'hello wide world of the typing';
    if (process.env.IN) await page.evaluate(() => { window.busy = []; let t; addEventListener('keydown', () => t = performance.now(), true); addEventListener('keyup', () => busy.push(+(performance.now() - t).toFixed(1)), true); });
    await phase(ed + ' type', async () => { await page.keyboard.type(text); await raf(page); });
    if (process.env.IN) await phase(ed + ' each', () => page.evaluate(() => busy.join(' ')));
  }
};
