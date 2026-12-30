// Private memory of the page's process after each repeat of a script that keeps nothing, and a forced collection.
//   node tools/perf/findings/engine/kept-memory.mjs garbage|short-tasks|bigint [--out DIR]
// garbage: 8 x 1M small objects with an array, each in one task of over 50 ms. short-tasks: the same in tasks of about 15 ms.
// bigint: 8 x 20,000 products of 255 bit numbers. With CHROMIUM set, also in Chromium. Linux only.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../../..'), [name, flag, dir] = process.argv.slice(2);
const out = flag === '--out' ? resolve(dir) : join(root, 'out');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const work = '<script>const work = n => { let s = 0, k; for (let i = 0; i < n; i++) { k = { a: i, b: [i] }; s += k.b[0]; } return s; }</script>';
const script = {
  garbage: 'work(1000000)',
  'short-tasks': '(async () => { for (let i = 0; i < 10; i++) { work(100000); await new Promise(r => setTimeout(r, 5)); } })()',
  bigint: `(() => { const p = 2n ** 255n - 19n; let h = BigInt(Date.now()); for (let i = 0; i < 20000; i++) h = (h * h + 7n) % p; })()`,
}[name];
if (!script) throw new Error('garbage, short-tasks or bigint');
// The sum over the children of `pid`: the process of the page is one of them.
function memory(pid) {
  let sum = 0;
  for (const p of readdirSync('/proc')) if (/^\d+$/.test(p)) try {
    if (Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/status`, 'utf8'))[1]) !== pid) continue;
    sum += Number(/^Private_Dirty:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'))[1]) / 1024 + memory(Number(p));
  } catch {}
  return sum;
}
for (const kind of ['goose', ...(process.env.CHROMIUM ? ['chromium'] : [])]) {
  let host, browser, server, pid;
  if (kind === 'chromium') {
    server = await chromium.launchServer({ executablePath: process.env.CHROMIUM });
    pid = server.process().pid;
    browser = await chromium.connect(server.wsEndpoint());
  } else {
    host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'inherit'] });
    pid = host.pid;
    let text = '';
    browser = await chromium.connectOverCDP(await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); })));
  }
  const page = await browser.newPage(), client = await page.context().newCDPSession(page), mib = [], ms = [];
  await page.setContent('<!doctype html><body>' + work);
  for (let i = 0; i < 9; i++) {
    if (i) { const start = performance.now(); await page.evaluate(script); ms.push(performance.now() - start); }
    await client.send('HeapProfiler.collectGarbage');
    await new Promise(r => setTimeout(r, 200));
    mib.push(memory(pid));
  }
  console.log(kind.padEnd(9), 'MiB above the start:', mib.slice(1).map(x => (x - mib[0]).toFixed(0)).join(' '), '  ms:', ms.map(x => x.toFixed(0)).join(' '));
  await browser.close(); await server?.close(); host?.kill();
}
