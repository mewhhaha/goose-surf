// Times small cases in the ordinary build and in Chromium at three sizes.
//   node tools/perf/findings/apps/repro.mjs CASE...        (no name: list the cases)
// BUILD=dir picks another build, RUNS=5 the fresh pages per size, ONLY=goose|chromium one browser.
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { cases } from './cases.mjs';

const names = process.argv.slice(2);
if (!names.length) { for (const [k, c] of Object.entries(cases)) console.log(k.padEnd(18), c.what); process.exit(); }
const root = resolve(import.meta.dirname, '../../../..'), build = resolve(process.env.BUILD ?? join(root, 'out'));
const runs = Number(process.env.RUNS ?? 5);
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const median = a => a.toSorted((x, y) => x - y)[a.length >> 1];
let host, peak = 0;

async function open(kind) {
  if (kind === 'chromium') return chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
  // Room for the memory cases. The default limit for a page is 1024 MiB.
  host = spawn(join(build, 'ks-serve'), ['--port', '0', '--engine', join(build, 'ks-engine'), '--assets', join(build, 'assets')],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, KS_PAGE_RSS_MIB: '6000', KS_FACTORY_RSS_MIB: '8000' } });
  let text = '';
  const endpoint = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
  return chromium.connectOverCDP(endpoint);
}
// Highest resident memory of one engine process.
function sample() {
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const s = readFileSync(`/proc/${pid}/status`, 'utf8');
      if (/^Name:\s+ks-engine/.test(s)) peak = Math.max(peak, Number(/VmRSS:\s+(\d+)/.exec(s)[1]) / 1024);
    } catch {}
  }
}

for (const kind of process.env.ONLY ? [process.env.ONLY] : ['goose', 'chromium']) {
  const browser = await open(kind);
  for (const name of names) {
    const c = cases[name];
    if (!c) throw new Error('No case ' + name);
    for (const n of c.sizes) {
      const ms = [], mem = [];
      for (let i = 0; i < runs; i++) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await page.setContent(c.html ? c.html(n) : '<!doctype html><body></body>');
        if (c.setup) await page.evaluate(c.setup, n);
        await page.screenshot();
        peak = 0;
        const timer = c.memory && kind === 'goose' && setInterval(sample, 10);
        if (c.shot) {
          await page.evaluate(c.run, n);
          const t = performance.now();
          await page.screenshot();
          ms.push(performance.now() - t);
        } else ms.push(await page.evaluate(`(async () => { const t = performance.now(); await (${c.run})(${n}); return performance.now() - t; })()`));
        clearInterval(timer);
        if (peak) mem.push(peak);
        await page.close();
      }
      console.log(`${kind.padEnd(9)} ${name.padEnd(18)} n=${String(n).padEnd(6)} ${median(ms).toFixed(1).padStart(9)} ms   (${Math.min(...ms).toFixed(1)}-${Math.max(...ms).toFixed(1)})${mem.length ? `   peak ${median(mem).toFixed(0)} MiB` : ''}`);
    }
  }
  await browser.close();
  host?.kill();
}
