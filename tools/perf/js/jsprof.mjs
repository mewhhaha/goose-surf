#!/usr/bin/env node
// Prints the hottest JavaScript functions of a page or a script.
//   node tools/perf/js/jsprof.mjs PAGE.html|SCRIPT.js|URL [options]   (--help)
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { folded, plain, print } from './report.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const help = `node tools/perf/js/jsprof.mjs PAGE.html|SCRIPT.js|URL [options]
  --repeat N        load it N times in one tab and print the mean (default 1)
  --wait MS         keep measuring for MS after the load event (default 0)
  --screenshot      also measure taking a screenshot
  --eval JS         after the load, also measure this expression (promises are awaited)
  --drive FILE.mjs  after the load, also measure its default export: async ({page, client}) => ...
  --only-after      with --eval or --drive, leave the load itself out
  --top N           rows to print (default 25)
  --grep RE         only functions whose name or place matches
  --no-inline       compile without inlining, so that every call is counted (slower code)
  --lines           also print the time by source line, for the page's own code (slower code)
  --process RE      only processes whose kind, URL or name matches, e.g. worker or '^frame'
  --host            print the JavaScript of ks-serve instead of the page's
  --every US        microseconds between samples (default 20)
  --json FILE       write all functions; --folded FILE writes stacks for speedscope
  --out DIR         a build made by tools/perf/js/build.sh (default out/js-profile/out)`;
const {values: opt, positionals} = parseArgs({allowPositionals: true, options: {
  repeat: {type: 'string', default: '1'}, wait: {type: 'string', default: '0'}, screenshot: {type: 'boolean'},
  eval: {type: 'string'}, drive: {type: 'string'}, 'only-after': {type: 'boolean'}, top: {type: 'string', default: '25'},
  grep: {type: 'string'}, 'no-inline': {type: 'boolean'}, host: {type: 'boolean'}, every: {type: 'string', default: '20'},
  lines: {type: 'boolean'}, process: {type: 'string'}, json: {type: 'string'}, folded: {type: 'string'}, out: {type: 'string'}, help: {type: 'boolean'}}});
if (opt.help || positionals.length !== 1) { console.log(help); process.exit(opt.help ? 0 : 2); }
const out = resolve(opt.out ?? join(root, 'out/js-profile/out'));
if (!existsSync(join(out, 'js-sampler'))) { console.error(`No profiler build in ${out}. Run bash tools/perf/js/build.sh first.`); process.exit(2); }
const repeat = Math.max(1, Number(opt.repeat) || 1);
const what = positionals[0];
const {chromium} = createRequire(join(root, 'examples/package.json'))('playwright-core');

const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.woff2': 'font/woff2', '.wasm': 'application/wasm'};
let url = what, server, origin, folder;
if (!/^[a-z]+:\/\//i.test(what)) {
  const file = resolve(what), dir = folder = dirname(file);
  statSync(file);
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/__script__') return res.setHeader('content-type', 'text/html'), res.end(`<!doctype html><title>script</title><body><script src="/${encodeURIComponent(basename(file))}"></script>`);
    const at = resolve(dir, '.' + path);
    if (!at.startsWith(dir + sep) || !existsSync(at) || !statSync(at).isFile()) return res.writeHead(404), res.end();
    res.setHeader('content-type', (TYPES[extname(at)] ?? 'application/octet-stream') + (/\.(html|m?js|css|svg|json)$/.test(at) ? '; charset=utf-8' : ''));
    res.end(readFileSync(at));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  // The same files are at localhost too, which is another site: for frames in other processes.
  origin = `http://127.0.0.1:${server.address().port}`;
  url = `${origin}/${/\.m?js$/.test(file) ? '__script__' : encodeURIComponent(basename(file))}`;
}
const dir = mkdtempSync(join(existsSync('/dev/shm') ? '/dev/shm' : tmpdir(), 'js-profile-'));
let host, sampler, browser, answer;
try {
  host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], {stdio: ['ignore', 'pipe', 'inherit'],
    env: {...process.env, KS_JS_PROFILE: dir, KS_JS_PROFILE_NOINLINE: opt['no-inline'] ? '1' : '0', KS_JS_PROFILE_LINES: opt.lines ? '1' : '0',
      ...(server ? {KS_FIXTURE_ORIGINS: `${origin},${origin.replace('127.0.0.1', 'localhost')}`} : {})}});
  let said = '';
  const endpoint = await new Promise((yes, no) => {
    host.once('exit', code => no(new Error(`ks-serve stopped (${code})`)));
    host.stdout.on('data', d => { said += d; const m = /(?:ws|http):\/\/[^\s"]+/.exec(said); if (m && said.includes('\n')) yes(m[0]); });
  });
  browser = await chromium.connectOverCDP(endpoint);
  const page = await (browser.contexts()[0] ?? await browser.newContext()).newPage();
  const client = await page.context().newCDPSession(page);
  page.on('pageerror', e => console.error('page error:', e.message));
  const result = join(dir, 'result.json');
  sampler = spawn(join(out, 'js-sampler'), [dir, result, opt.every], {stdio: ['pipe', 'pipe', 'inherit']});
  const start = async () => { sampler.stdin.write('reset\n'); await once(sampler.stdout, 'data'); };
  const after = async () => {
    if (opt.eval) answer = await client.send('Runtime.evaluate', {expression: opt.eval, awaitPromise: true, returnByValue: true})
      .then(r => { if (r.exceptionDetails) throw new Error('--eval: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)); return r.result.value; });
    if (opt.drive) await (await import(pathToFileURL(resolve(opt.drive)))).default({page, client});
    if (opt.screenshot) await page.screenshot();
    if (+opt.wait) await new Promise(r => setTimeout(r, +opt.wait));
  };
  if (!opt['only-after']) await start();
  const began = performance.now();
  if (opt['only-after']) { await page.goto(url, {waitUntil: 'load', timeout: 60000}); await start(); for (let i = 0; i < repeat; i++) await after(); }
  else for (let i = 0; i < repeat; i++) { await page.goto(url, {waitUntil: 'load', timeout: 60000}); await after(); }
  const took = performance.now() - began;
  sampler.stdin.end();
  await once(sampler, 'exit');
  const data = JSON.parse(readFileSync(result, 'utf8'));
  console.log(`${what}: ${(took / repeat).toFixed(1)} ms${repeat > 1 ? ' a run' : ''} as the client saw it`);
  const texts = new Map();
  const source = (from, line) => {
    const at = origin && URL.canParse(from) && new URL(from).port === new URL(origin).port ? join(folder, decodeURIComponent(new URL(from).pathname)) : '';
    if (!texts.has(at)) texts.set(at, at && existsSync(at) ? readFileSync(at, 'utf8').split('\n') : []);
    return texts.get(at)[line - 1]?.trim() ?? '';
  };
  const lists = print(data, {out, origin, source, only: opt.process && new RegExp(opt.process, 'i'), top: +opt.top, repeat, filter: opt.grep && new RegExp(opt.grep, 'i'), host: opt.host});
  if (opt.json) writeFileSync(opt.json, JSON.stringify({what, repeat, took, answer, processes: plain(lists)}, null, 1));
  if (opt.folded) writeFileSync(opt.folded, data.procs.filter(p => opt.host ? !p.forked : p.forked).map(p => folded(p, out)).join(''));
} catch (e) {
  console.error(String(e.message ?? e)); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  sampler?.kill();
  if (host && host.exitCode === null) { host.kill(); await Promise.race([once(host, 'exit'), new Promise(r => setTimeout(r, 2000))]); }
  server?.close(); server?.closeAllConnections();
  rmSync(dir, {recursive: true, force: true});
}
