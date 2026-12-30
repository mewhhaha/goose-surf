// Times a case from cases.mjs in the ordinary build, and in Chromium.
//   node tools/perf/findings/graphics/run.mjs [CASE ...] [--runs 5] [--build out] [--no-chromium]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import cases from './cases.mjs';

const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  runs: { type: 'string', default: '5' }, build: { type: 'string', default: join(root, 'out') }, 'no-chromium': { type: 'boolean' } } });
const names = positionals.length ? positionals : Object.keys(cases);
for (const n of names) if (!cases[n]) { console.error(`No case ${n}. There are: ${Object.keys(cases).join(', ')}`); process.exit(2); }
const median = l => l.toSorted((a, b) => a - b)[l.length >> 1];

const noise = Buffer.alloc(4096 * 1024);
for (let i = 0, s = 5; i < noise.length; i++) { s = Math.imul(s, 1103515245) + 12345 | 0; noise[i] = s >>> 16; }
const server = createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/bytes') return r.end(noise.subarray(0, parseInt(u.search.slice(1)) * 1024));
  const c = cases[u.pathname.slice(1)];
  r.setHeader('content-type', 'text/html; charset=utf-8');
  r.end('<!doctype html><style>body{margin:0}</style>' + (c ? c.page(+u.search.slice(1)) : ''));
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/`;

async function goose() {
  const dir = resolve(opt.build);
  const child = spawn(join(dir, 'ks-serve'), ['--port', '0', '--assets', join(dir, 'assets'), '--engine', join(dir, 'ks-engine')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise((done, failed) => {
    let text = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) done(m[0]); });
    child.once('exit', code => failed(Error(`ks-serve ended with ${code}: ${text}`)));
  });
  return { browser: await chromium.connectOverCDP(url), stop: () => child.kill() };
}
async function shot(page) {
  const cdp = await page.context().newCDPSession(page), times = [];
  for (let i = 0; i < 3; i++) {
    await page.evaluate(i => { document.documentElement.style.background = i % 2 ? '#fff' : '#fefefe'; }, i);
    const t = performance.now();
    await cdp.send('Page.captureScreenshot', { format: 'png' });
    times.push(performance.now() - t);
  }
  return median(times);
}
async function measure(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }), out = {};
  const fresh = async url => { const page = await context.newPage(); await page.goto(base + url); return page; };
  const blank = [];
  for (let r = 0; r < +opt.runs; r++) { const page = await fresh('blank'); blank.push(await shot(page)); await page.close(); }
  for (const name of names) for (const n of cases[name].sizes) {
    const c = cases[name], times = [];
    for (let r = 0; r < +opt.runs; r++) {
      const page = await fresh(`${name}?${n}`);
      if (c.before) await page.evaluate(`(${c.before})(${n})`);
      times.push(c.run ? await page.evaluate(`(async () => {
        const settle = () => { if (globalThis.x?.getImageData) x.getImageData(0, 0, 1, 1); };
        settle(); const t = performance.now(); await (${c.run})(${n}); settle(); return performance.now() - t; })()`)
        : await shot(page) - median(blank));
      await page.close();
    }
    (out[name] ??= []).push(median(times));
  }
  return out;
}

const { browser, stop } = await goose();
const results = { 'Goose Surf': await measure(browser) };
stop();
if (!opt['no-chromium']) {
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  results.Chromium = await measure(b);
  await b.close();
}
for (const name of names) {
  console.log(`\n${name}: ${cases[name].sizes.join(' / ')} ${cases[name].unit}, ms`);
  for (const [who, r] of Object.entries(results)) console.log(`  ${who.padEnd(11)}${r[name].map(v => v.toFixed(1)).join(' / ')}`);
}
process.exit(0);
