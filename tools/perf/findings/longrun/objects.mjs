#!/usr/bin/env node
// Bytes that a page process holds for each kept record of several shapes: growth between 200,000 and 400,000 of them.
//   node tools/perf/findings/longrun/objects.mjs [--chromium] [--engine out/ks-serve] [shape ...]
import { spawn } from 'node:child_process'; import { createServer } from 'node:http'; import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, resolve, dirname } from 'node:path'; import { fileURLToPath } from 'node:url'; import { parseArgs } from 'node:util';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { chromium: { type: 'boolean' }, engine: { type: 'string', default: join(root, 'out/ks-serve') } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const shapes = { empty: '({})', point: '({x: i, y: i})', row3: '({i, k: i % 9, v: i * 2})', row6: '({id: i, a: i, b: i, c: i, open: true, total: i * 1.5})', row12: '({a: i, b: i, c: i, d: i, e: i, f: i, g: i, h: i, i: i, j: i, k: i, l: i})', array2: '[i, i]', closure: '() => i', map: 'new Map([[i, i]])', date: 'new Date(i)', text: '("name " + i)' };
const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html>'); }); await new Promise(r => server.listen(0, r));
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }, tasks = pid => { try { return readdirSync(`/proc/${pid}/task`); } catch { return []; } };
const below = pid => tasks(pid).flatMap(t => read(`/proc/${pid}/task/${t}/children`).trim().split(/\s+/).filter(Boolean).flatMap(p => [p, ...below(p)]));
for (const name of positionals.length ? positionals : Object.keys(shapes)) {
  const profile = opt.chromium && mkdtempSync(join(tmpdir(), 'objects-'));
  const child = opt.chromium ? spawn('/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] }) : spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
  const ws = await new Promise(ok => { let s = ''; (opt.chromium ? child.stderr : child.stdout).on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); });
  const page = await (await chromium.connectOverCDP(ws)).contexts()[0].newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/`); const cdp = await page.context().newCDPSession(page);
  const size = async () => { await cdp.send('HeapProfiler.collectGarbage'); await new Promise(r => setTimeout(r, 200)); return Math.max(...below(child.pid).filter(p => !opt.chromium || /--type=renderer/.test(read(`/proc/${p}/cmdline`))).map(p => +(/^Private_Dirty:\s+(\d+)/m.exec(read(`/proc/${p}/smaps_rollup`))?.[1] ?? 0) * 1024)); };
  await page.evaluate('window.kept = new Array(400000).fill(0); 0'); const add = (a, b) => page.evaluate(`(() => { for (let i = ${a}; i < ${b}; i++) kept[i] = ${shapes[name]}; })()`);
  await add(0, 200000); const a = await size(); await add(200000, 400000); const b = await size(); console.log(`${opt.chromium ? 'chromium' : 'goose'} ${name.padEnd(8)} ${((b - a) / 200000).toFixed(0).padStart(5)} bytes each`);
  child.kill(); await new Promise(r => setTimeout(r, 100)); if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
process.exit();
