// Memory of the page's process after each case of run.mjs, MiB (proportional share, median of 3 looks).
//   node heap.mjs DIR CASE...
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases, page_html } from './cases.mjs';
const { chromium } = createRequire(fileURLToPath(new URL('../../../../examples/package.json', import.meta.url)))('playwright-core');
const d = resolve(process.argv[2]), host = spawn(join(d, 'ks-serve'), ['--port', '0', '--engine', join(d, 'ks-engine'), '--assets', join(d, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
let said = '';
const at = await new Promise(yes => host.stdout.on('data', x => { const m = /ws:\/\/\S+(?=\s)/.exec(said += x); if (m) yes(m[0]); }));
const browser = await chromium.connectOverCDP(at);
const parent = pid => { try { return +readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[1]; } catch { return 0; } };
const all = () => { const list = readdirSync('/proc').filter(p => /^\d+$/.test(p)), own = new Set([String(host.pid)]); for (let i = 0; i < 3; i++) for (const p of list) if (own.has(String(parent(p)))) own.add(p); let kb = 0; for (const p of own) try { kb += +/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'))[1]; } catch {} return kb / 1024; };
for (const name of process.argv.slice(3)) {
  const [rows, run, before, after] = cases[name], page = await browser.newPage(); let most = 0;
  await page.setContent(page_html(rows));
  const look = setInterval(() => { most = Math.max(most, all()); }, 40);
  for (let i = 0; i < 6; i++) { await before?.(page); await run(page); await after?.(page); }
  clearInterval(look);
  console.log(name.padEnd(14), 'most', most.toFixed(0), 'at the end', all().toFixed(0));
  await page.close();
}
await browser.close(); host.kill(); process.exit();
