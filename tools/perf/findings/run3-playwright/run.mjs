// Times what Playwright does on a page, in Goose Surf and Chromium by turns. ms, median.
//   node run.mjs [--runs 7] [--rows N] [--dirs out,out/other] [--no-chromium] [CASE...]
// --dirs compares builds: directories with ks-serve, ks-engine and assets.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cases, page_html } from './cases.mjs';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'examples/package.json')('playwright-core');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '7' }, rows: { type: 'string' },
  dirs: { type: 'string', default: root + 'out' }, 'no-chromium': { type: 'boolean' } } });
const open = async dir => {
  if (!dir) return { name: 'chromium', browser: await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' }) };
  const d = resolve(dir), host = spawn(join(d, 'ks-serve'), ['--port', '0', '--engine', join(d, 'ks-engine'), '--assets', join(d, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  let said = '';
  const at = await new Promise(yes => host.stdout.on('data', x => { const m = /ws:\/\/\S+(?=\s)/.exec(said += x); if (m) yes(m[0]); }));
  return { name: dir.split('/').slice(-2).join('/'), host, browser: await chromium.connectOverCDP(at) };
};
const all = [];
for (const d of opt.dirs.split(',')) all.push(await open(d));
if (!opt['no-chromium']) all.push(await open());
console.log(''.padEnd(14), ...all.map(b => b.name.padStart(16)));
for (const [name, [rows, run, before, after]] of Object.entries(cases)) {
  if (positionals.length && !positionals.includes(name)) continue;
  const html = page_html(+(opt.rows ?? rows)), got = all.map(() => []), pages = [];
  for (const b of all) { const p = await (await b.browser.newContext()).newPage(); await p.setContent(html); pages.push(p); }
  for (let i = -2; i < +opt.runs; i++) for (let k = 0; k < all.length; k++) {
    await before?.(pages[k]);
    const t = performance.now();
    await run(pages[k]);
    if (i >= 0) got[k].push(performance.now() - t);
    await after?.(pages[k]);
  }
  for (const p of pages) await p.context().close();
  console.log(name.padEnd(14), ...got.map(a => { a.sort((x, y) => x - y); return `${a[a.length >> 1].toFixed(0)} (${a[0].toFixed(0)}-${a.at(-1).toFixed(0)})`.padStart(16); }));
}
for (const b of all) { await b.browser.close().catch(() => {}); b.host?.kill(); }
process.exit();
