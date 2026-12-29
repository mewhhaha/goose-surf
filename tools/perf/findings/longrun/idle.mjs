#!/usr/bin/env node
// What an open browser costs while nothing happens: CPU ms a second and wake-ups of all its processes, and MiB (PSS).
//   node tools/perf/findings/longrun/idle.mjs [--chromium] [--seconds 5] [--engine out/ks-serve] [case ...]
import { spawn } from 'node:child_process'; import { createServer } from 'node:http'; import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url'; import { parseArgs } from 'node:util';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { chromium: { type: 'boolean' }, seconds: { type: 'string', default: '5' }, engine: { type: 'string', default: join(root, 'out/ks-serve') } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const doc = b => '<!doctype html><title>x</title><style>@keyframes s{to{transform:rotate(1turn)}}.s{width:20px;height:20px;background:red;animation:s 1s linear infinite}</style>' + b;
const text = '<p>' + 'some words of a paragraph '.repeat(20) + '</p>';
const cases = {
  none: null, blank: '', article: text.repeat(100), clock: '<b id=c></b><script>setInterval(() => c.textContent = Date.now(), 1000)</script>' + text.repeat(100),
  poll: '<script>setInterval(() => fetch("/data").then(r => r.json()), 1000)</script>' + text.repeat(100),
  spinner: '<div class=s></div>' + text.repeat(100), hiddenSpinner: '<div style="display:none"><div class=s></div></div>' + text.repeat(100),
  raf: '<script>const f = () => requestAnimationFrame(f); f()</script>' + text.repeat(100),
  socket: '<script>new EventSource("/events")</script>' + text.repeat(100), tabs: text.repeat(100),
};
const server = createServer((q, r) => { const name = q.url.slice(1); if (name === 'data') return r.end('{"a":1}'); if (name === 'events') { r.setHeader('content-type', 'text/event-stream'); r.write('data: 1\n\n'); return; } r.setHeader('content-type', 'text/html'); r.end(doc(cases[name] ?? '')); });
await new Promise(r => server.listen(0, r)); const base = `http://127.0.0.1:${server.address().port}/`;
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const tasks = pid => { try { return readdirSync(`/proc/${pid}/task`); } catch { return []; } };
const all = pid => [pid, ...tasks(pid).flatMap(t => read(`/proc/${pid}/task/${t}/children`).trim().split(/\s+/).filter(Boolean).flatMap(all))];
const sample = pid => { let cpu = 0, wake = 0; for (const p of all(pid)) for (const t of tasks(p)) { cpu += +read(`/proc/${p}/task/${t}/schedstat`).split(' ')[0] / 1e6; wake += +(/^voluntary_ctxt_switches:\s+(\d+)/m.exec(read(`/proc/${p}/task/${t}/status`))?.[1] ?? 0); } return { cpu, wake }; };
const pss = pid => all(pid).reduce((a, p) => a + +(/^Pss:\s+(\d+)/m.exec(read(`/proc/${p}/smaps_rollup`))?.[1] ?? 0), 0) / 1024;
for (const name of positionals.length ? positionals : Object.keys(cases)) {
  const profile = opt.chromium && mkdtempSync(join(tmpdir(), 'idle-'));
  const child = opt.chromium ? spawn('/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
    : spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
  const ws = await new Promise(ok => { let s = ''; (opt.chromium ? child.stderr : child.stdout).on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); });
  const browser = await chromium.connectOverCDP(ws), context = browser.contexts()[0];
  if (name !== 'none') for (let i = 0; i < (name === 'tabs' ? 50 : 1); i++) await (await context.newPage()).goto(base + name);
  await new Promise(r => setTimeout(r, 1500));
  const a = sample(child.pid), t = performance.now(); await new Promise(r => setTimeout(r, opt.seconds * 1000)); const b = sample(child.pid), s = (performance.now() - t) / 1000;
  console.log(`${name.padEnd(14)} ${((b.cpu - a.cpu) / s).toFixed(2).padStart(8)} ms CPU/s ${((b.wake - a.wake) / s).toFixed(1).padStart(8)} wake-ups/s ${pss(child.pid).toFixed(1).padStart(8)} MiB  ${all(child.pid).length} processes`);
  child.kill(); await new Promise(r => setTimeout(r, 200)); if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
process.exit();
