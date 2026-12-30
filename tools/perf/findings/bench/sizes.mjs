// Times the script tasks of the README at three sizes, inside the page, without
// the client and the page load. From the project root, about 30 s for all:
//   node tools/perf/findings/bench/sizes.mjs [TASK...]
// KS_OUT is the folder with ks-serve, ks-engine and assets (default out).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const { chromium } = createRequire(resolve('examples/package.json'))('playwright-core');
const out = resolve(process.env.KS_OUT ?? 'out');
const html = readFileSync(resolve(import.meta.dirname, 'tasks.html'));
const server = createServer((_, res) => res.setHeader('content-type', 'text/html').end(html)).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const host = spawn(`${out}/ks-serve`, ['--port', '0', '--engine', `${out}/ks-engine`, '--assets', `${out}/assets`], { stdio: ['ignore', 'pipe', 'inherit'] });
const ws = await new Promise(r => { let s = ''; host.stdout.on('data', d => { const m = (s += d).match(/ws:\/\/\S+/); if (m) r(m[0]); }); });
const browsers = { goose: await chromium.connectOverCDP(ws), chromium: await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' }) };
const results = {};
for (const [kind, browser] of Object.entries(browsers)) {
  const context = await browser.newContext();
  const first = await context.newPage();
  await first.goto(url);
  const sizes = await first.evaluate(() => Object.entries(tasks).map(([name, [sizes]]) => [name, sizes]));
  await first.close();
  for (const [name, list] of sizes) {
    if (process.argv.length > 2 && !process.argv.includes(name)) continue;
    for (const k of list) {
      const times = [];
      for (let i = 0; i < 6; i++) {
        const page = await context.newPage();
        await page.goto(url);
        times.push(await page.evaluate(([name, k]) => run(name, k), [name, k]));
        await page.close();
      }
      ((results[name] ??= {})[k] ??= {})[kind] = times.slice(1).sort((a, b) => a - b)[2];
    }
  }
}
console.log('task          size    goose chromium   (ms, median of 5)');
for (const [name, sizes] of Object.entries(results)) for (const [k, r] of Object.entries(sizes))
  console.log(name.padEnd(13), k.padStart(4), r.goose.toFixed(1).padStart(8), r.chromium.toFixed(1).padStart(8));
await browsers.chromium.close(); host.kill('SIGKILL'); process.exit();
