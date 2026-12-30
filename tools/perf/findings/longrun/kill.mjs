#!/usr/bin/env node
// Ends a page on purpose in several ways, with a second page open, and asks what the browser and the client notice.
//   node tools/perf/findings/longrun/kill.mjs [signal|objects|text|array|canvas|deep|spin] [--engine out/ks-serve]
import { spawn } from 'node:child_process'; import { createServer } from 'node:http'; import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs'; import { join, resolve, dirname } from 'node:path'; import { fileURLToPath } from 'node:url'; import { parseArgs } from 'node:util';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { engine: { type: 'string', default: join(root, 'out/ks-serve') } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const ways = {
  signal: null, objects: 'const a = []; for (;;) a.push({ i: a.length, v: [1] })', text: 'const a = []; for (let i = 0;; i++) a.push(("x" + i).repeat(100000))', array: 'const a = []; for (;;) a.push(1.5)',
  buffers: 'const a = []; for (;;) a.push(new Uint8Array(1e7).fill(1))', nodes: 'for (;;) document.body.append(document.createElement("p"))', canvas: 'const a = []; for (;;) { const c = document.createElement("canvas"); c.width = c.height = 4000; c.getContext("2d").fillRect(0, 0, 4000, 4000); a.push(c) }',
  deep: 'let s = "<div>".repeat(200000); document.body.innerHTML = s; document.body.offsetHeight', recursion: 'const f = n => f(n + 1) + 1; f(0)',
};
const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>ok</title><p>text'); }); await new Promise(r => server.listen(0, r)); const url = `http://127.0.0.1:${server.address().port}/`;
const kids = pid => readdirSync(`/proc/${pid}/task`).flatMap(t => readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').trim().split(/\s+/).filter(Boolean).map(Number));
const below = pid => { let k = []; try { k = kids(pid); } catch {} return k.flatMap(p => [p, ...below(p)]); };
const late = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Error('NO ANSWER in ' + ms / 1000 + ' s')), ms))]);
for (const way of positionals.length ? positionals : Object.keys(ways)) {
  const child = spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'pipe'] }); let log = '', gone = null; child.stderr.on('data', d => log += d); child.on('exit', (c, s) => gone = s ?? c);
  const ws = await new Promise(ok => { let s = ''; child.stdout.on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); });
  const browser = await chromium.connectOverCDP(ws), c = browser.contexts()[0], other = await c.newPage(); await other.goto(url); const page = await c.newPage(); await page.goto(url);
  let crash = 'no crash event'; page.on('crash', () => crash = 'crash event'); page.on('close', () => crash += ', close event');
  const t = performance.now(); let said;
  if (way === 'signal') { const cpu = () => new Map(below(child.pid).map(p => [p, +readFileSync(`/proc/${p}/schedstat`, 'utf8').split(' ')[0]])); const a = cpu(); await page.evaluate('{ const t = performance.now(); while (performance.now() - t < 200); }'); const b = cpu(); process.kill([...b].sort((x, y) => (y[1] - (a.get(y[0]) ?? 0)) - (x[1] - (a.get(x[0]) ?? 0)))[0][0], 'SIGKILL'); said = await late(page.evaluate('1'), 5000).then(v => 'evaluate gave ' + v, e => e.message.split('\n')[0]); }
  else said = await late(page.evaluate(`(() => { ${ways[way]} ; return 'done' })()`), 25000).then(v => 'evaluate gave ' + v, e => e.message.split('\n')[0]);
  const ms = performance.now() - t; await new Promise(r => setTimeout(r, 300));
  const alive = await late((async () => { const title = await other.evaluate('document.title'); const p = await c.newPage(); await p.goto(url); return title + ', new page ' + await p.title(); })(), 5000).catch(e => 'LOST: ' + e.message.split('\n')[0]);
  const again = await late(page.goto(url).then(() => 'loads again'), 5000).catch(e => e.message.split('\n')[0]);
  console.log(`${way.padEnd(10)} ${ms.toFixed(0).padStart(6)} ms  ${said.slice(0, 90)} | ${crash} | other page: ${alive} | same page: ${again.slice(0, 80)} | browser ${gone === null ? 'lives' : 'ENDED ' + gone} ${log.trim().slice(0, 150)}`);
  child.kill('SIGKILL');
}
process.exit();
