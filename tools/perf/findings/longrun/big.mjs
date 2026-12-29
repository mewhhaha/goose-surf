#!/usr/bin/env node
// Very large pages and data, each in a new page: ms of each step, longest first task aside, and MiB of the page process.
//   node tools/perf/findings/longrun/big.mjs CASE [--arg N] [--chromium] [--engine out/ks-serve] [--runs 1] [--gc]
import { spawn } from 'node:child_process'; import { createServer } from 'node:http'; import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, resolve, dirname } from 'node:path'; import { fileURLToPath } from 'node:url'; import { parseArgs } from 'node:util';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { chromium: { type: 'boolean' }, arg: { type: 'string' }, runs: { type: 'string', default: '1' }, gc: { type: 'boolean' }, engine: { type: 'string', default: join(root, 'out/ks-serve') } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const step = `const at = {}; const step = async (n, f) => { const t = performance.now(); const v = await f(); at[n] = Math.round((performance.now() - t) * 10) / 10; return v; };`;
const cases = {
  // N records of about 100 bytes: fetched, parsed, walked, written again
  json: [500000, n => `const r = await step('fetch', () => fetch('/json?n=${n}')); const s = await step('text', () => r.text()); at.MB = s.length / 1e6 | 0; let d = await step('parse', () => JSON.parse(s)); await step('sum', () => d.reduce((a, x) => a + x.total, 0)); await step('filter+sort', () => d.filter(x => x.open).sort((a, b) => b.total - a.total).length); await step('stringify', () => JSON.stringify(d).length); window.keep = d;`],
  // a table of N rows by innerHTML, then small work on it
  rows: [100000, n => `let h; await step('html', () => { h = '<table>'; for (let i = 0; i < ${n}; i++) h += '<tr class=r data-id=' + i + '><td>' + i + '<td>customer ' + i + '<td>' + i * 1.5 + '</tr>'; }); await step('innerHTML', () => { document.body.innerHTML = h; }); await step('layout', () => document.body.offsetHeight); await step('query', () => document.querySelectorAll('tr.r').length); await step('one cell', () => { document.querySelector('td').textContent = 'new'; return document.body.offsetHeight; }); await step('scroll', () => { scrollTo(0, 1e6); return document.elementFromPoint(50, 50).textContent; }); await step('clear', () => { document.body.innerHTML = ''; return document.body.offsetHeight; });`],
  // N elements, each inside the one before
  deep: [20000, n => `await step('parse', () => { document.body.innerHTML = '<div>'.repeat(${n}); }); await step('layout', () => document.body.offsetHeight); await step('clear', () => { document.body.innerHTML = ''; });`],
  // a log of N lines in one <pre>
  pre: [100000, n => `let s = ''; for (let i = 0; i < ${n}; i++) s += '2026-01-01 12:00:00 INFO worker ' + i + ' finished the job in ' + i % 90 + ' ms\\n'; const p = document.createElement('pre'); document.body.append(p); await step('set', () => { p.textContent = s; }); await step('layout', () => document.body.offsetHeight); await step('append', () => { p.append('one more line\\n'); return document.body.offsetHeight; });`],
  // the same as rows, only to be cleared again (with --gc)
  cleared: [100000, n => `let h = ''; for (let i = 0; i < ${n}; i++) h += '<tr><td>' + i + '<td>customer ' + i + '</tr>'; await step('rows', () => { document.body.innerHTML = '<table>' + h + '</table>'; return document.body.offsetHeight; }); h = null; await step('clear', () => { document.body.innerHTML = ''; return document.body.offsetHeight; });`],
  // N small objects in an array, then dropped (with --gc)
  dropped: [1000000, n => `let a = []; await step('make', () => { for (let i = 0; i < ${n}; i++) a.push({ i, k: 'k' + i % 9, v: i * 2 }); }); a = null;`],
  // 20 rounds of 50 frames, opened and removed
  rounds: [20, n => `for (let k = 0; k < ${n}; k++) { const all = await Promise.all(Array.from({ length: 50 }, () => new Promise(r => { const f = document.createElement('iframe'); f.src = '/small'; f.onload = () => r(f); document.body.append(f); }))); all.forEach(f => f.remove()); await new Promise(r => setTimeout(r)); }`],
  // N frames of the same site, open together, then all removed
  frames: [300, n => `const all = await step('open', () => Promise.all(Array.from({ length: ${n} }, () => new Promise(r => { const f = document.createElement('iframe'); f.src = '/small'; f.onload = () => r(f); document.body.append(f); })))); await step('remove', () => all.forEach(f => f.remove()));`],
};
const small = '<!doctype html><title>small</title><p>text<script>window.data = Array.from({ length: 100 }, (_, i) => ({ i }))</script>';
const server = createServer((q, r) => { if (q.url.startsWith('/json')) { r.setHeader('content-type', 'application/json'); const n = +q.url.split('=')[1]; const a = []; for (let i = 0; i < n; i++) a.push(`{"id":${i},"name":"customer ${i}","city":"city ${i % 500}","total":${i * 1.5},"open":${i % 3 == 0},"tags":["a${i % 7}","b"]}`); return r.end('[' + a.join(',') + ']'); } r.setHeader('content-type', 'text/html'); r.end(small); });
await new Promise(r => server.listen(0, r)); const url = `http://127.0.0.1:${server.address().port}/`;
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }, tasks = pid => { try { return readdirSync(`/proc/${pid}/task`); } catch { return []; } };
const below = pid => tasks(pid).flatMap(t => read(`/proc/${pid}/task/${t}/children`).trim().split(/\s+/).filter(Boolean).flatMap(p => [p, ...below(p)]));
const pss = pid => +(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0) / 1024;
const [name] = positionals; if (!cases[name]) { console.log(Object.keys(cases).join('\n')); process.exit(2); }
for (let k = 0; k < +opt.runs; k++) {
  const profile = opt.chromium && mkdtempSync(join(tmpdir(), 'big-'));
  const child = opt.chromium ? spawn('/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] }) : spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
  const ws = await new Promise(ok => { let s = ''; (opt.chromium ? child.stderr : child.stdout).on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); });
  const page = await (await chromium.connectOverCDP(ws)).contexts()[0].newPage(); await page.goto(url);
  const mem = () => Math.round(Math.max(0, ...below(child.pid).filter(p => !opt.chromium || /--type=renderer/.test(read(`/proc/${p}/cmdline`))).map(pss)));
  let peak = 0; const watch = setInterval(() => peak = Math.max(peak, mem()), 100);
  const at = await page.evaluate(`(async () => { ${step} ${cases[name][1](opt.arg ?? cases[name][0])} return at; })()`).catch(e => e.message.split('\n')[0]); clearInterval(watch);
  // --gc also collects, so that what stays is what the browser does not give back
  if (opt.gc) { const cdp = await page.context().newCDPSession(page); for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage').catch(() => {}); }
  await new Promise(r => setTimeout(r, 3000)); console.log(name, opt.arg ?? cases[name][0], opt.chromium ? 'chromium' : 'goose', JSON.stringify(at), `page peak ${peak} MiB, 3 s later ${mem()} MiB, browser ${pss(child.pid).toFixed(0)} MiB`);
  child.kill(); await new Promise(r => setTimeout(r, 200)); if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
process.exit();
