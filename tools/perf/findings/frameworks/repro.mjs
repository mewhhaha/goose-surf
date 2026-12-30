// Times small cases in the ordinary build and in Chromium.
//   node tools/perf/findings/frameworks/repro.mjs CASE...     (no name: list the cases)
// BUILD=dir picks another build, RUNS=5 the fresh pages per size, ONLY=goose|chromium one browser.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { all, cases } from './cases.mjs';

const names = process.argv.slice(2);
if (!names.length) { for (const [k, c] of Object.entries(cases)) console.log(k.padEnd(24), c.what); process.exit(); }
const root = resolve(import.meta.dirname, '../../../..'), build = resolve(process.env.BUILD ?? join(root, 'out'));
const runs = Number(process.env.RUNS ?? 5);
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const median = a => a.toSorted((x, y) => x - y)[a.length >> 1];
const server = createServer((q, r) => {
  const [, name, size] = q.url.split('/');
  r.setHeader('content-type', 'text/html');
  r.end(cases[name] ? `<!doctype html><script>var R;${all}</script>${cases[name].page(Number(size))}` : '');
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`, result = {};
for (const kind of process.env.ONLY ? [process.env.ONLY] : ['goose', 'chromium']) {
  let host, browser;
  if (kind === 'chromium') browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
  else {
    host = spawn(join(build, 'ks-serve'), ['--port', '0', '--engine', join(build, 'ks-engine'), '--assets', join(build, 'assets')],
      { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, KS_FIXTURE_ORIGINS: origin } });
    let text = '';
    browser = await chromium.connectOverCDP(await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); })));
  }
  for (const name of names) for (const size of cases[name].sizes) {
    const got = [];
    for (let i = 0; i < runs; i++) {
      const context = await browser.newContext(), page = await context.newPage();
      page.on('pageerror', e => console.error(kind, name, e.message));
      await page.goto(`${origin}/${name}/${size}`);
      await page.waitForFunction('window.R !== undefined', null, { timeout: 20000 });
      got.push(await page.evaluate('window.R'));
      await context.close();
    }
    ((result[name] ??= {})[size] ??= {})[kind] = median(got);
  }
  await browser.close();
  host?.kill();
}
for (const name of names) {
  console.log(`${name}: ${cases[name].what}\n  ${cases[name].unit}, median of ${runs}`);
  for (const [size, r] of Object.entries(result[name])) console.log(`  ${size.padStart(7)}   goose ${String(r.goose ?? '-').padStart(8)}   chromium ${String(r.chromium ?? '-').padStart(8)}`);
}
server.close();
server.closeAllConnections();
