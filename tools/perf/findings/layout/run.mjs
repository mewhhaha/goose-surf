// Time the small pages in repros.mjs in the ordinary build and in Chromium.
//   node tools/perf/findings/layout/run.mjs [CASE ...] [--runs 5] [--goose | --chromium] [--last]
// Each case runs in a fresh page at three sizes (--last: only the largest).
// Median in ms. Name one to four cases to stay under a minute.
// KS_OUT=/other/out measures another build.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { cases, lib } from './repros.mjs';

const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '5' }, goose: { type: 'boolean' }, chromium: { type: 'boolean' }, last: { type: 'boolean' } } });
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

async function once(browser, { setup, first, run, frame, resize, times = 1 }, n) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent('<!doctype html><html><head></head><body></body></html>');
  const start = await page.evaluate(`{ ${lib}; Object.assign(window, { P, R, rep, css, flush }); const t = performance.now(); (${setup})(${n}); flush(); performance.now() - t; }`);
  if (first) { await page.close(); return start; }
  await page.screenshot();
  let ms;
  if (resize) {
    const t = performance.now();
    await page.setViewportSize({ width: 600, height: 800 });
    await page.evaluate('flush()');
    ms = performance.now() - t;
  } else if (frame) {
    // Callbacks run at the start of a frame, a timer set there after it.
    ms = await page.evaluate(`(async () => { let sum = 0; for (let i = 0; i < ${times}; i++) {
      (${frame})(i); sum += await new Promise(done => requestAnimationFrame(() => { const t = performance.now(); setTimeout(() => done(performance.now() - t)); }));
    } return sum / ${times}; })()`);
  } else ms = await page.evaluate(`{ const t = performance.now(); for (let i = 0; i < ${times}; i++) (${run})(i); (performance.now() - t) / ${times}; }`);
  await page.close();
  return ms;
}
for (const name of positionals.length ? positionals : Object.keys(cases)) {
  const sizes = opt.last ? cases[name].sizes.slice(-1) : cases[name].sizes;
  for (const [which, browser] of browsers) {
    const row = [];
    for (const n of sizes) {
      const times = [];
      for (let i = 0; i < Number(opt.runs); i++) times.push(await once(browser, cases[name], n));
      row.push(median(times));
    }
    console.log(name.padEnd(20) + which.padEnd(10) + sizes.map((n, i) => `${n}: ${row[i].toFixed(row[i] < 10 ? 2 : 0)}`.padStart(15)).join(''));
  }
}
for (const [, browser] of browsers) await browser.close();
host?.kill();
