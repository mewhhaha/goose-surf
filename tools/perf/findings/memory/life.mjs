#!/usr/bin/env node
// Long use of one browser: time and memory at checkpoints, in the ordinary build or in Chromium.
//   node tools/perf/findings/memory/life.mjs SCENARIO [--chromium] [--n 2000] [--steps 5] [--gc] [--arg x] [--engine PATH]
// "page" is the largest page process, "pages" all of them, "host" the browser process. MiB of
// proportional memory (PSS), so shared code counts once. --gc collects before each measurement.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scenarios, serve } from './scenarios.mjs';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: opt, positionals: [name] } = parseArgs({ allowPositionals: true, options: {
  chromium: { type: 'boolean' }, n: { type: 'string' }, steps: { type: 'string', default: '5' }, gc: { type: 'boolean' },
  arg: { type: 'string' }, engine: { type: 'string', default: join(root, 'out/ks-serve') }, json: { type: 'boolean' } } });
if (!scenarios[name]) { console.log(Object.entries(scenarios).map(([k, s]) => k.padEnd(14) + s.what).join('\n')); process.exit(name ? 2 : 0); }

const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const below = pid => { const o = []; let ts = []; try { ts = readdirSync(`/proc/${pid}/task`); } catch {} for (const t of ts) for (const c of read(`/proc/${pid}/task/${t}/children`).trim().split(/\s+/).filter(Boolean)) o.push(+c, ...below(+c)); return o; };
const pss = pid => (+(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0)) / 1024;
export const memory = pid => {
  const kids = below(pid).filter(p => !opt.chromium || /--type=renderer/.test(read(`/proc/${p}/cmdline`)));
  const all = below(pid), m = kids.map(pss);
  return { page: Math.max(0, ...m), pages: m.reduce((a, b) => a + b, 0), processes: all.length + 1, host: pss(pid), all: pss(pid) + all.map(pss).reduce((a, b) => a + b, 0) };
};

const server = createServer(serve);
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;
const profile = opt.chromium && mkdtempSync(join(tmpdir(), 'life-'));
const child = opt.chromium
  ? spawn(process.env.CHROMIUM ?? '/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--no-first-run', '--disable-gpu', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  : spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
const ws = await new Promise((ok, no) => { let s = ''; (opt.chromium ? child.stderr : child.stdout).on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); child.on('exit', c => no(Error('browser stopped: ' + c + s))); });
const browser = await chromium.connectOverCDP(ws);
const s = scenarios[name], n = +(opt.n ?? s.n), steps = +opt.steps, rows = [];
const context = browser.contexts()[0], out = (...a) => { if (!opt.json) console.log(...a); };
try {
  const page = s.own ? null : await context.newPage();
  page?.setDefaultTimeout(120000);
  const env = { browser, context, page, base, arg: opt.arg, pid: child.pid, memory: () => memory(child.pid), n };
  const cdp = page && await context.newCDPSession(page);
  if (s.start) await s.start(env);
  const show = (done, ms, note = '') => {
    const m = memory(child.pid); rows.push({ done, ms, ...m });
    out(`${String(done).padStart(8)} ${ms.toFixed(0).padStart(8)} ms  page ${m.page.toFixed(1).padStart(7)}  pages ${m.pages.toFixed(1).padStart(7)}  host ${m.host.toFixed(1).padStart(6)}  all ${m.all.toFixed(1).padStart(7)} MiB  ${m.processes} processes ${note}`);
  };
  show(0, 0);
  for (let k = 0; k < steps; k++) {
    const from = Math.round(n * k / steps), to = Math.round(n * (k + 1) / steps), t = performance.now();
    const note = await s.run(env, from, to);
    const ms = performance.now() - t;
    if (opt.gc && cdp) await cdp.send('HeapProfiler.collectGarbage');
    await new Promise(r => setTimeout(r, 200));
    show(to, ms, note ?? '');
  }
  if (s.end) { const note = await s.end(env); await new Promise(r => setTimeout(r, 1000)); show('closed', 0, note ?? ''); }
  if (opt.json) console.log(JSON.stringify(rows));
} catch (e) { console.log('FAILED ' + String(e.message).split('\n')[0]); process.exitCode = 1; }
finally {
  await Promise.race([browser.close().catch(() => {}), new Promise(r => setTimeout(r, 2000))]);
  if (child.exitCode === null && child.signalCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
  server.closeAllConnections(); server.close();
  if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
}
