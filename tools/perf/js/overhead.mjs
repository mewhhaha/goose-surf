#!/usr/bin/env node
// Loads the fixtures in several builds, taking turns, and compares how long they take.
//   node tools/perf/js/overhead.mjs [--rounds 12] [--pages app.html,wasm.html] out out/js-profile/out ...
// A profiler build is profiled while its page loads, as jsprof.mjs does it: its sampler reads along. DIR+lines runs a profiler build as --lines does. The first directory is the baseline. Each needs ks-serve, ks-engine and assets.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = fileURLToPath(new URL('.', import.meta.url));
const {chromium} = createRequire(join(here, '../../../examples/package.json'))('playwright-core');
const {values: opt, positionals: dirs} = parseArgs({allowPositionals: true, options: {rounds: {type: 'string', default: '12'}, pages: {type: 'string', default: 'article.html,app.html,compute.html,animation.html,wasm.html,wasm.html?calls,workers.html,frames.html'}}});
if (!dirs.length) dirs.push('out', 'out/js-profile/out');
const pages = opt.pages.split(',');
const server = createServer((req, res) => {
  const name = req.url.slice(1).split('?')[0];
  res.setHeader('content-type', name.endsWith('.js') ? 'text/javascript' : 'text/html');
  if (name === 'compute.html') return res.end('<!doctype html><title>x</title><body><script src=compute.js></script>');
  try { res.end(readFileSync(join(here, 'fixtures', name))); } catch { res.writeHead(404); res.end(); }
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const builds = [];
const median = a => a.sort((x, y) => x - y)[a.length >> 1];
try {
  for (const dir of dirs) {
    const data = mkdtempSync(join(existsSync('/dev/shm') ? '/dev/shm' : tmpdir(), 'js-overhead-'));
    const at = resolve(dir.replace(/\+lines$/, '')), host = spawn(join(at, 'ks-serve'), ['--port', '0', '--engine', join(at, 'ks-engine'), '--assets', join(at, 'assets')],
      {stdio: ['ignore', 'pipe', 'inherit'], env: {...process.env, KS_FIXTURE_ORIGINS: `${origin},${origin.replace('127.0.0.1', 'localhost')}`, KS_JS_PROFILE: data, KS_JS_PROFILE_LINES: dir.endsWith('+lines') ? '1' : '0'}});
    const build = {dir, host, data, times: pages.map(() => [])};
    builds.push(build);
    if (existsSync(join(at, 'js-sampler'))) {
      build.sampler = spawn(join(at, 'js-sampler'), [data, join(data, 'result.json'), '20'], {stdio: ['pipe', 'ignore', 'inherit']});
      build.sampler.kill('SIGSTOP'); // it runs only while its own build does
    }
    let said = '';
    const endpoint = await new Promise((yes, no) => {
      host.once('exit', code => no(new Error(`${dir}: ks-serve stopped (${code})`)));
      host.stdout.on('data', d => { said += d; const m = /(?:ws|http):\/\/[^\s"]+/.exec(said); if (m && said.includes('\n')) yes(m[0]); });
    });
    build.browser = await chromium.connectOverCDP(endpoint);
    build.page = await build.browser.contexts()[0].newPage();
  }
  // Two rounds to warm up are left out. The order turns round every time.
  for (let round = -2; round < +opt.rounds; round++) for (let p = 0; p < pages.length; p++)
    for (const b of round & 1 ? builds : [...builds].reverse()) {
      b.sampler?.kill('SIGCONT');
      const began = performance.now();
      await b.page.goto(`${origin}/${pages[p]}`);
      await b.page.evaluate('window.ready');
      if (round >= 0) b.times[p].push(performance.now() - began);
      b.sampler?.kill('SIGSTOP');
    }
  console.log('median ms from navigation to window.ready'.padEnd(44) + pages.map(p => p.padStart(18)).join(''));
  const base = builds[0].times.map(median);
  for (const b of builds) console.log(b.dir.slice(-43).padEnd(44) + b.times.map((t, i) => { const m = median(t); return `${m.toFixed(1)} (${m >= base[i] ? '+' : ''}${((m / base[i] - 1) * 100).toFixed(1)}%)`.padStart(18); }).join(''));
} finally {
  for (const b of builds) { await b.browser?.close().catch(() => {}); b.host.kill(); b.sampler?.kill('SIGKILL'); rmSync(b.data, {recursive: true, force: true}); }
  server.close(); server.closeAllConnections();
}
