// Run one case at three sizes in Goose Surf and, if CHROMIUM is set, in Chromium.
//   node tools/perf/findings/engine/repro.mjs CASE [--only goose|chromium] [--out DIR]
// Without a case it lists them. Prints the median of five runs in ms, after one that is not counted.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cases } from './cases.mjs';

const root = resolve(import.meta.dirname, '../../../..');
const { values: opt, positionals: [name] } = parseArgs({ allowPositionals: true, options: {
  only: { type: 'string' }, out: { type: 'string', default: join(root, 'out') } } });
if (!cases[name]) { console.log(Object.keys(cases).join('\n')); process.exit(name ? 1 : 0); }
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { sizes, setup = () => 0, run } = cases[name];

async function measure(kind) {
  let host, browser;
  if (kind === 'chromium') browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  else {
    const out = resolve(opt.out);
    host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    const url = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
    browser = await chromium.connectOverCDP(url);
  }
  const cells = [];
  try {
    for (const n of sizes) {
      const page = await browser.newPage();
      await page.setContent('<!doctype html><body></body>');
      cells.push(await page.evaluate(`(async () => {
        const setup = ${setup}, run = ${run}, times = [];
        for (let i = 0; i < 6; i++) {
          const state = await setup(${n}), start = performance.now();
          await run(state, ${n});
          times.push(performance.now() - start);
        }
        return times.slice(1).sort((a, b) => a - b)[2];
      })()`));
      await page.close();
    }
  } finally { await browser.close(); host?.kill(); }
  console.log(kind.padEnd(9), sizes.map((n, i) => `n=${n}: ${cells[i].toFixed(1)} ms`).join('   '));
}
for (const kind of ['goose', ...(process.env.CHROMIUM ? ['chromium'] : [])]) if (!opt.only || opt.only === kind) await measure(kind);
