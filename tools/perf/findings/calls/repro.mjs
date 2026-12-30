// Run cases at three sizes in Goose Surf and, if CHROMIUM is set, in Chromium.
//   node tools/perf/findings/calls/repro.mjs [CASE...] [--only goose|chromium] [--out DIR]
// Without a case it lists them. Prints the median of seven runs in ms, after one that is not counted.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cases } from './cases.mjs';

const root = resolve(import.meta.dirname, '../../../..');
const { values: opt, positionals: names } = parseArgs({ allowPositionals: true, options: {
  only: { type: 'string' }, out: { type: 'string', default: join(root, 'out') } } });
if (!names.length || names.some(n => !cases[n])) { console.log(Object.keys(cases).join('\n')); process.exit(names.length ? 1 : 0); }
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');

export async function open(kind, out) {
  if (kind === 'chromium') return { browser: await chromium.launch({ executablePath: process.env.CHROMIUM }) };
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  const url = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
  return { host, browser: await chromium.connectOverCDP(url) };
}
for (const kind of ['goose', ...(process.env.CHROMIUM ? ['chromium'] : [])]) {
  if (opt.only && opt.only !== kind) continue;
  const { host, browser } = await open(kind, resolve(opt.out));
  try {
    for (const name of names) {
      const { sizes, setup = '() => 0', run } = cases[name], cells = [];
      for (const n of sizes) {
        const page = await browser.newPage();
        await page.setContent('<!doctype html><body></body>');
        const times = await page.evaluate(`(async () => {
          const setup = ${setup}, run = ${run}, times = [];
          for (let i = 0; i < 8; i++) {
            const state = await setup(${n}), start = performance.now();
            await run(state, ${n});
            times.push(performance.now() - start);
            await new Promise(done => setTimeout(done));
          }
          return times.slice(1);
        })()`);
        cells.push(times.sort((a, b) => a - b)[3]);
        await page.close();
      }
      console.log(kind.padEnd(9), name.padEnd(22), sizes.map((n, i) => `n=${n}: ${cells[i].toFixed(1)}`).join('   '), 'ms');
    }
  } finally { await browser.close(); host?.kill(); }
}
