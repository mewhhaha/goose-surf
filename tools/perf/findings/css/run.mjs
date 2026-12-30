// Time the small cases in repros.mjs in the ordinary build and in Chromium.
//   node tools/perf/findings/css/run.mjs [CASE ...] [--runs 5] [--goose | --chromium]
// Each case runs in a fresh page at three sizes. Median in ms. Name one to four
// cases to stay under a minute; all of them take two to three.
// KS_OUT=/other/out measures another build.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cases } from './repros.mjs';

const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '5' }, goose: { type: 'boolean' }, chromium: { type: 'boolean' } } });
const browsers = [];
let host;
if (!opt.chromium) {
  const out = resolve(process.env.KS_OUT ?? join(root, 'out'));
  host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  browsers.push(['goose', await chromium.connectOverCDP(await new Promise((done, fail) => {
    host.on('exit', () => fail(new Error('ks-serve did not start')));
    host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); });
  }))]);
}
if (!opt.goose) browsers.push(['chromium', await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' })]);
const median = list => list.sort((a, b) => a - b)[list.length >> 1];
for (const name of positionals.length ? positionals : Object.keys(cases)) {
  const { sizes, setup = () => {}, run, resize } = cases[name];
  for (const [which, browser] of browsers) {
    const row = [];
    for (const n of sizes) {
      const times = [];
      for (let i = 0; i < Number(opt.runs); i++) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await page.setContent('<!doctype html><html><head></head><body></body></html>');
        await page.evaluate(`{ window.flush = () => document.body.offsetHeight; (${setup})(${n}); flush(); getComputedStyle(document.body).color; }`);
        await page.screenshot();
        if (resize) {
          const start = performance.now();
          await page.setViewportSize({ width: 800, height: 800 });
          await page.evaluate('flush()');
          times.push(performance.now() - start);
        } else times.push(await page.evaluate(`(async () => { const t = performance.now(); await (${run})(${n}); flush(); return performance.now() - t; })()`));
        await page.close();
      }
      row.push(median(times));
    }
    console.log(name.padEnd(26) + which.padEnd(10) + sizes.map((n, i) => `${n}: ${row[i].toFixed(row[i] < 10 ? 2 : 0)}`.padStart(15)).join(''));
  }
}
for (const [, browser] of browsers) await browser.close();
host?.kill();
