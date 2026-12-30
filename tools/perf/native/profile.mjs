// Sample ks-engine and ks-serve while they run a page, and print the hottest
// functions. See README.md.
//   node tools/perf/native/profile.mjs [options] PAGE.html|URL|DRIVER.mjs
//   node tools/perf/native/profile.mjs [options] --case splice:10000
//   node tools/perf/native/profile.mjs [options] --cmd 'node tools/bench-browser.mjs goose cards'
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cases } from './cases.mjs';
import { reportOptions, report } from './report.mjs';

const here = import.meta.dirname, root = resolve(here, '../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  ...reportOptions,
  runs: { type: 'string', default: '5' },     // fresh pages
  eval: { type: 'string' },                    // expression to run in the loaded page
  'no-shot': { type: 'boolean' },
  viewport: { type: 'string', default: '1280x720' },
  freq: { type: 'string', default: '999' },    // samples a second of CPU time
  stack: { type: 'string', default: '65000' }, // bytes of stack to keep for each sample; 65000 is the most
  out: { type: 'string' },                     // where the results go
  case: { type: 'string' },                    // NAME or NAME:SIZE from cases.mjs instead of a page
  cmd: { type: 'string' },                     // run this command instead of a page
  stock: { type: 'boolean' },                  // time out/ks-serve without a profiler
  plain: { type: 'boolean' },                  // time the profiling build without a profiler
} });
const target = positionals[0];
if ([target, opt.cmd, opt.case].filter(Boolean).length !== 1) {
  console.error('Pass one page (HTML file, URL or driver module), --case or --cmd. See tools/perf/native/README.md.');
  process.exit(2);
}

function findPerf() {
  const found = [process.env.PERF];
  const dir = '/usr/lib/linux-tools';
  if (existsSync(dir)) for (const d of readdirSync(dir)) found.push(join(dir, d, 'perf'));
  found.push('/usr/bin/perf');
  for (const perf of found.filter(Boolean)) {
    try { execFileSync(perf, ['version'], { stdio: 'pipe' }); return perf; } catch {}
  }
  console.error('No working perf. Try: apt-get install linux-tools-generic (Ubuntu) or linux-perf (Debian). PERF=/path also works.');
  process.exit(1);
}

const quiet = opt.stock || opt.plain;
const perf = quiet ? null : findPerf();
if (!opt.stock) execFileSync(join(here, 'build.sh'), { stdio: 'inherit' });
const build = opt.stock ? join(root, 'out') : join(root, 'out/perf-native/tree/out');
const label = opt.cmd ? 'cmd' : (opt.case ?? basename(target)).replace(/\W+/g, '-');
const out = resolve(opt.out ?? join(root, 'out/perf-native/runs', label));
rmSync(join(out, 'perf.data'), { force: true });
mkdirSync(out, { recursive: true });
const log = createWriteStream(join(out, 'stderr.log'));
const now = () => Number(process.hrtime.bigint()); // CLOCK_MONOTONIC, the clock perf uses below
const phases = [];
async function phase(name, fn) {
  const start = now();
  try { return await fn(); }
  finally { phases.push({ name, start, end: now() }); }
}

// Let perf start the program. It then follows every process that is forked.
function start(program, args, env) {
  const perfArgs = ['record', '-q', '-e', 'cpu-clock:u', '-F', opt.freq, '-k', 'CLOCK_MONOTONIC',
    '--call-graph', 'dwarf,' + opt.stack, '-m', '16M', '-o', join(out, 'perf.data'), '--', program, ...args];
  if (opt.kernel) perfArgs[3] = 'cpu-clock';
  const child = quiet ? spawn(program, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(perf, perfArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.pipe(log);
  return child;
}

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json',
  '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
async function serve(dir) {
  const server = createServer((req, res) => {
    try {
      const path = resolve(dir, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!path.startsWith(dir)) throw new Error('outside');
      const body = readFileSync(path);
      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

if (opt.cmd) {
  const env = { ...process.env, KS_HOST: join(build, 'ks-serve'), KS_ENGINE: join(build, 'ks-engine'), KS_ASSETS: join(build, 'assets'),
    KITESURF_TEST_DEPS: process.env.KITESURF_TEST_DEPS ?? join(root, 'examples') };
  const child = start('bash', ['-c', opt.cmd], env);
  child.stdout.pipe(process.stdout);
  await phase('cmd', async () => { const [code] = await once(child, 'close'); if (code) console.error(`The command exited with ${code}`); });
} else {
  const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
  let server, browser, url, driver;
  if (opt.case) {
    const [name, size] = opt.case.split(':'), found = cases[name];
    if (!found) throw new Error(`No case ${name} in cases.mjs`);
    driver = async ({ page, phase }) => {
      await phase('load', () => page.setContent(`${name.startsWith('quirks') ? '' : '<!doctype html>'}<body></body>`));
      await phase('case', () => page.evaluate(`(async () => { await (${found[1]})(${Number(size ?? found[0])}); })()`));
    };
  } else if (/^https?:/.test(target)) url = target;
  else {
    server = await serve(dirname(resolve(target)));
    url = `http://127.0.0.1:${server.address().port}/`;
    if (/\.m?js$/.test(target)) driver = (await import(pathToFileURL(resolve(target)))).default;
    else url += encodeURIComponent(basename(target));
  }
  const host = start(join(build, 'ks-serve'), ['--port', '0', '--engine', join(build, 'ks-engine'), '--assets', join(build, 'assets')], process.env);
  const exited = once(host, 'close');
  try {
    let text = '';
    const endpoint = await new Promise((done, fail) => {
      host.on('exit', () => fail(new Error(`ks-serve did not start. See ${out}/stderr.log`)));
      host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); });
    });
    browser = await chromium.connectOverCDP(endpoint);
    const [width, height] = opt.viewport.split('x').map(Number);
    for (let run = 0; run < Number(opt.runs); run++) {
      const page = await phase('open', () => browser.newPage({ viewport: { width, height } }));
      page.on('pageerror', e => console.error('Page error:', e.message));
      if (driver) await driver({ page, browser, phase, url, run });
      else {
        await phase('load', () => page.goto(url));
        if (opt.eval) await phase('eval', () => page.evaluate(opt.eval));
        if (!opt['no-shot']) await phase('shot', () => page.screenshot());
      }
      await phase('close', () => page.close());
    }
  } finally {
    await browser?.close().catch(() => {});
    server?.close();
    // perf stops its child and writes the file. It ends with the signal.
    host.kill('SIGINT');
    await exited;
  }
}
log.end();
if (!log.writableFinished) await once(log, 'finish');

const wall = {};
for (const p of phases) (wall[p.name] ??= []).push((p.end - p.start) / 1e6);
console.log('Wall time of each phase in ms (median of its runs):');
for (const [name, ms] of Object.entries(wall)) console.log(`  ${name.padEnd(12)} ${ms.toSorted((a, b) => a - b)[ms.length >> 1].toFixed(1).padStart(9)}   x${ms.length}`);
if (!quiet) {
  writeFileSync(join(out, 'meta.json'), JSON.stringify({ target: opt.cmd ?? opt.case ?? target, freq: Number(opt.freq), perf, build, phases }));
  report(out, opt);
}
