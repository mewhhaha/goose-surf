#!/usr/bin/env node
// Pauses of a page that keeps N records (as an app store does) while a small part of it goes on changing.
//   node tools/perf/findings/longrun/heap.mjs [--arg 100000] [--rows 0] [--chromium] [--engine out/ks-serve] [--runs 5] [--html FILE]
// --rows N also shows N table rows. Prints the median, the longest and the number of ticks over 16 ms, of 400 ticks a run.
import { spawn } from 'node:child_process'; import { createServer } from 'node:http'; import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, resolve, dirname } from 'node:path'; import { fileURLToPath } from 'node:url'; import { parseArgs } from 'node:util';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt } = parseArgs({ options: { chromium: { type: 'boolean' }, arg: { type: 'string', default: '100000' }, rows: { type: 'string', default: '0' }, runs: { type: 'string', default: '5' }, html: { type: 'string' }, engine: { type: 'string', default: join(root, 'out/ks-serve') } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const html = `<!doctype html><title>heap</title><div id=live style="height:300px;overflow:hidden;contain:strict"></div><div id=table style="contain:strict;height:400px;overflow:auto"></div><script>
const store = JSON.parse('[' + Array.from({ length: ${opt.arg} }, (_, i) => '{"id":' + i + ',"name":"customer ' + i + '","total":' + i * 1.5 + ',"tags":["a","b"]}').join(',') + ']');
table.innerHTML = '<table>' + Array.from({ length: ${opt.rows} }, (_, i) => '<tr><td>' + i + '<td>row ' + i).join('') + '</table>'; document.body.offsetHeight;
window.perfAction = i => { const view = []; for (let k = 0; k < 1000; k++) { const r = store[(i * 1000 + k) % store.length] ?? {}; view.push({ ...r, key: 'k' + k, at: [i, k] }); } live.innerHTML = view.slice(0, 20).map(v => '<p data-id=' + v.id + '>' + v.name + ' ' + i + '</p>').join(''); };
window.go = async n => { const all = []; for (let i = 0; i < n; i++) { const t = performance.now(); perfAction(i); await new Promise(r => { const c = new MessageChannel; c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); }); all.push(performance.now() - t); } all.sort((a, b) => a - b); return [all[n >> 1], all[n - 1], all.filter(x => x > 16 + all[n >> 1]).length, all.reduce((a, b) => a + b)]; };
</script>`;
if (opt.html) { writeFileSync(opt.html, html); process.exit(); }
const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); }); await new Promise(r => server.listen(0, r));
const profile = opt.chromium && mkdtempSync(join(tmpdir(), 'heap-'));
const child = opt.chromium ? spawn('/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] }) : spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
const ws = await new Promise(ok => { let s = ''; (opt.chromium ? child.stderr : child.stdout).on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); });
const page = await (await chromium.connectOverCDP(ws)).contexts()[0].newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.evaluate('go(50)');
const runs = []; for (let k = 0; k < +opt.runs; k++) runs.push(await page.evaluate('go(400)'));
const mid = i => runs.map(r => r[i]).sort((a, b) => a - b)[runs.length >> 1];
console.log(`${opt.chromium ? 'chromium' : 'goose   '} ${opt.arg} records, ${opt.rows} rows: tick ${mid(0).toFixed(2)} ms, longest ${mid(1).toFixed(0)} ms (median of ${runs.length} runs), pauses over 16 ms: ${mid(2)} of 400, total ${mid(3).toFixed(0)} ms`);
child.kill(); await new Promise(r => setTimeout(r, 200)); if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} process.exit();
