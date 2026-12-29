// Downloads files with fetch() until the server dies, and prints its memory (Linux).
//   node tools/perf/findings/graphics/downloads.mjs [--build out] [--kb 4000] [--times 40]
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: opt } = parseArgs({ options: { build: { type: 'string', default: join(root, 'out') }, kb: { type: 'string', default: '4000' }, times: { type: 'string', default: '40' } } });
const noise = Buffer.alloc(opt.kb * 1024);
for (let i = 0, s = 5; i < noise.length; i++) { s = Math.imul(s, 1103515245) + 12345 | 0; noise[i] = s >>> 16; }
const server = createServer((q, r) => {
  if (q.url.startsWith('/bytes')) return r.end(noise);
  r.setHeader('content-type', 'text/html'); r.end('<!doctype html>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');

const dir = resolve(opt.build);
const child = spawn(join(dir, 'ks-serve'), ['--port', '0', '--assets', join(dir, 'assets'), '--engine', join(dir, 'ks-engine')], { cwd: root });
let log = '';
const ended = once(child, 'exit');
const url = await new Promise(done => { for (const s of [child.stdout, child.stderr]) s.on('data', d => { log += d; const m = /ws:\/\/\S+/.exec(log); if (m) done(m[0]); }); });
const memory = () => Math.round(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, 'utf8'))[1] / 1024);
const browser = await chromium.connectOverCDP(url);
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${server.address().port}/`);
let i = 0, last = 0;
try {
  for (; i < +opt.times; i++) {
    await page.evaluate(async i => { await (await fetch('/bytes?' + i)).arrayBuffer(); }, i);
    last = memory();
    if (i % 5 === 0) console.log(`${i + 1} files: ks-serve uses ${last} MB`);
  }
  console.log(`Survived ${i} files of ${opt.kb} KB, ks-serve uses ${last} MB`);
  child.kill();
} catch {
  const [code] = await ended;
  console.log(`ks-serve ended with ${code} after ${i} files of ${opt.kb} KB, at ${last} MB\n${log.trim().split('\n').at(-1)}`);
}
process.exit();
