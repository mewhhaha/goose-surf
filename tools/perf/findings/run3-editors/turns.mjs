// Compares builds by turns: a fresh page of each build, one after another, so that a slow minute of the machine hits all alike.
//   ED=cm node tools/perf/findings/run3-editors/turns.mjs [--rounds 7] [--driver type.mjs] [--only TEXT] out OTHER/out...
// Prints median and least ms of each phase, and the median ratio to the first build within a round.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
const root = resolve(import.meta.dirname, '../../../..');
const { values: opt, positionals: builds } = parseArgs({ allowPositionals: true, options: { rounds: { type: 'string', default: '7' }, driver: { type: 'string', default: join(import.meta.dirname, 'type.mjs') }, only: { type: 'string', default: '' } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const driver = (await import(pathToFileURL(resolve(opt.driver)))).default;
const hosts = [], found = {};
for (const b of builds) {
  const out = resolve(b), host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  const url = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
  hosts.push({ host, browser: await chromium.connectOverCDP(url) });
}
for (let r = 0; r < +opt.rounds; r++) for (let k = 0; k < builds.length; k++) {
  const i = (k + r) % builds.length, page = await hosts[i].browser.newPage({ viewport: { width: 1280, height: 720 } });
  await driver({ page, browser: hosts[i].browser, run: r, phase: async (n, f) => { const t = performance.now(), v = await f(); ((found[n] ??= [])[i] ??= [])[r] = performance.now() - t; return v; } });
  await page.close();
}
const med = a => a.toSorted((x, y) => x - y)[a.length >> 1];
for (const [n, by] of Object.entries(found)) if (n.includes(opt.only)) console.log(n.padEnd(24) + by.map(a => `${med(a).toFixed(1).padStart(8)} (${Math.min(...a).toFixed(1)}) x${med(a.map((t, r) => t / by[0][r])).toFixed(3)}`).join('  '));
for (const h of hosts) h.host.kill('SIGKILL');
process.exit(0);
