// Time each case at sizes n, 2n and 4n in fresh pages. A last factor near 2 is
// linear, one near 4 is quadratic. Some cases are quadratic by nature.
//   node tools/perf/native/scale.mjs [--part 1/2] [CASE ...]
//   CHROMIUM=/path/to/chrome node tools/perf/native/scale.mjs --chromium [CASE ...]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cases } from './cases.mjs';

const root = resolve(import.meta.dirname, '../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { chromium: { type: 'boolean' }, part: { type: 'string', default: '1/1' } } });
const [part, parts] = opt.part.split('/').map(Number);
const names = positionals.length ? positionals : Object.keys(cases).filter((_, i) => i % parts === part - 1);
let host, browser;
if (opt.chromium) browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
else {
  const out = process.env.KS_OUT ?? join(root, 'out');
  host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  browser = await chromium.connectOverCDP(await new Promise((done, fail) => {
    host.on('exit', () => fail(new Error('ks-serve did not start')));
    host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); });
  }));
}
console.log('case'.padEnd(14) + 'n'.padStart(7) + 'n ms'.padStart(10) + '2n ms'.padStart(10) + '4n ms'.padStart(10) + '  growth');
for (const name of names) {
  const [size, fn] = cases[name], row = [];
  for (const n of [size, size * 2, size * 4]) {
    let best = Infinity;
    for (let trial = 0; trial < 2 && best > 0 && !(trial && best > 1000); trial++) {
      const page = await browser.newPage();
      await page.setContent(`${name.startsWith('quirks') ? '' : '<!doctype html>'}<body></body>`);
      const ms = await page.evaluate(`(async () => { const f = ${fn}; const t = performance.now(); await f(${n}); return performance.now() - t; })()`)
        .catch(e => { console.error(name, e.message.split('\n')[0]); return NaN; });
      await page.close();
      best = Math.min(best, ms);
    }
    row.push(best);
    if (!(best < 1500)) break;
  }
  console.log(name.padEnd(14) + String(size).padStart(7) + row.map(x => x.toFixed(1).padStart(10)).join('') + `  x${(row.at(-1) / row.at(-2)).toFixed(1)}`);
}
await browser.close();
host?.kill();
