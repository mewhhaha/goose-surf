#!/usr/bin/env node
// Finds operations that grow too fast, that slow down because of unrelated
// content, or that are far slower than Chromium. See README.md beside this file.
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cpus, loadavg} from 'node:os';
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const top = resolve(here, '../../..');
const {values: opt, positionals: wanted} = parseArgs({allowPositionals: true, options: {
  jobs: {type: 'string', default: String(Math.max(1, Math.min(4, cpus().length - 1)))},
  rounds: {type: 'string', default: '3'},
  confirm: {type: 'string', default: '5'},       // rounds of the serial rerun
  'no-confirm': {type: 'boolean', default: false},
  ratio: {type: 'string', default: '5'},         // flag: times slower than Chromium
  growth: {type: 'string', default: '1.6'},      // flag: n -> 4n, over the expected factor
  around: {type: 'string', default: '1.6'},      // flag: with surroundings / without
  timeout: {type: 'string', default: '8000'},
  host: {type: 'string', default: process.env.KS_HOST ?? join(top, 'out/ks-serve')},
  chromium: {type: 'string', default: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium'},
  json: {type: 'string', default: join(top, 'out/scaling/last.json')},
  md: {type: 'string'},
  all: {type: 'boolean', default: false},        // print unflagged cases too
  verbose: {type: 'boolean', default: false},
  list: {type: 'boolean', default: false},
  help: {type: 'boolean', default: false},
}});
if (opt.help) {
  console.log('node tools/perf/scaling/run.mjs [group | group/part-of-name ...] [--list] [--all] [--jobs N] [--rounds N] [--confirm N | --no-confirm] [--ratio X] [--growth X] [--around X] [--json file] [--md file]');
  process.exit(0);
}
const RATIO = +opt.ratio, GROWTH = +opt.growth, AROUND = +opt.around, TIMEOUT = +opt.timeout;
// Time per sample; both clocks tick at 0.1 ms, so this keeps rounding near 2%.
const BUDGET = 5;
// The biggest size should take at least this long in one of the browsers' runs.
const TARGET = 2;
// Differences smaller than this are never reported.
const FLOOR = 0.3;

// ---- the table

const cases = [];
for (const file of readdirSync(join(here, 'cases')).filter(f => f.endsWith('.mjs')).sort()) {
  const mod = await import(join(here, 'cases', file)), groups = mod.default;
  const prelude = Object.entries(mod.inPage ?? {}).map(([k, f]) => `globalThis.${k} = ${f};`).join('\n');
  for (const [group, {around = [], cases: table}] of Object.entries(groups))
    for (const [name, c] of Object.entries(table)) {
      const known = ['n', 'setup', 'run', 'expect', 'check', 'end', 'around', 'vary', 'grow', 'args', 'max', 'paint'];
      const odd = Object.keys(c).filter(k => !known.includes(k));
      if (odd.length || !c.run || !('expect' in c || 'check' in c))
        throw new Error(`${group}/${name}: ${odd.length ? 'unknown key ' + odd : 'needs run and expect or check'}`);
      cases.push({n: 100, grow: 1, max: Infinity, ...c, group, prelude, id: group + '/' + name,
        variants: [...(c.around ?? around), ...Object.keys(c.vary ?? {})]});
    }
}
const chosen = wanted.length ? cases.filter(c => wanted.some(w => c.group === w || (w.includes('/') && c.id.includes(w)))) : cases;
if (opt.list) {
  for (const c of chosen) console.log(c.id + (c.variants.length ? '  [' + c.variants.join(' ') + ']' : ''));
  console.log(chosen.length + ' cases');
  process.exit(0);
}
if (!chosen.length) { console.error('No case matches. Groups: ' + [...new Set(cases.map(c => c.group))].join(' ')); process.exit(2); }

// A case becomes page source. Its functions cannot close over the case file.
const fn = f => {
  const text = f.toString();
  return /^(async\s+)?(function\b|\(|[\w$]+\s*=>)/.test(text) ? text : text.replace(/^(async\s+)?/, '$1function ');
};
function source(c) {
  const out = [];
  for (const k of ['setup', 'run', 'expect', 'check', 'end'])
    if (k in c) out.push(k + ':' + (typeof c[k] === 'function' ? '(' + fn(c[k]) + ')' : JSON.stringify(c[k])));
  out.push('vary:{' + Object.entries(c.vary ?? {}).map(([k, f]) => JSON.stringify(k) + ':(' + fn(f) + ')').join(',') + '}');
  out.push('args:' + JSON.stringify(c.args ?? null));
  return '({' + out.join(',') + '})';
}

// ---- browsers

const deps = [process.env.KITESURF_TEST_DEPS, join(top, 'examples')].find(d => d && existsSync(join(d, 'node_modules/playwright-core')));
if (!deps) throw new Error('playwright-core is missing: npm ci --prefix examples');
const {chromium} = createRequire(join(deps, 'package.json'))('playwright-core');
const inPage = readFileSync(join(here, 'page.js'), 'utf8');

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/bytes') { res.setHeader('content-type', 'application/octet-stream'); return res.end(Buffer.alloc(+url.searchParams.get('n'), 97)); }
  res.setHeader('content-type', 'text/html');
  res.end((url.pathname === '/quirks' ? '' : '<!doctype html>') + '<html><head></head><body></body></html>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;

const open = new Set();
process.setMaxListeners(0);
async function launch(kind) {
  let browser, host;
  if (kind === 'chromium') browser = await chromium.launch({executablePath: opt.chromium, args: ['--no-proxy-server'], handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false});
  else {
    // Without these, ks-serve would take the engine of the current folder.
    const beside = ['engine', 'assets'].flatMap(name => {
      const path = join(dirname(resolve(opt.host)), name === 'engine' ? 'ks-engine' : name);
      return existsSync(path) ? ['--' + name, path] : [];
    });
    host = spawn(opt.host, ['--port', '0', ...beside], {cwd: top, stdio: ['ignore', 'pipe', 'pipe']});
    process.once('exit', () => host.kill('SIGKILL'));
    const endpoint = await new Promise((ok, no) => {
      let text = '';
      const read = d => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) ok(m[0]); };
      host.stdout.on('data', read);
      host.stderr.on('data', read);
      host.once('error', no);
      host.once('exit', () => no(new Error('ks-serve exited: ' + text)));
      setTimeout(() => no(new Error('no endpoint: ' + text)), 15000).unref();
    });
    browser = await chromium.connectOverCDP(endpoint);
  }
  const context = browser.contexts()[0] ?? await browser.newContext();
  browser.on('disconnected', () => { if (open.has(it) && opt.verbose) console.error(kind + ' disconnected', host?.exitCode, host?.signalCode); });
  const it = {kind, browser, context, async close() {
    open.delete(it);
    await Promise.race([browser.close().catch(() => {}), new Promise(r => setTimeout(r, 3000))]);
    if (host && host.exitCode === null) host.kill('SIGKILL');
  }};
  open.add(it);
  return it;
}

class Hang extends Error {}
const limit = (promise, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Hang(what)), TIMEOUT); })]).finally(() => clearTimeout(timer));
};

// Screenshot time as the page sees it, for cases with paint: true.
async function shot(page) {
  const t = performance.now();
  const png = await page.screenshot();
  if (png.length < 100) throw new Error('empty screenshot');
  return performance.now() - t;
}

// Measure one case in one browser. Without `n` it also picks the size.
async function measure(b, c, rounds, n, gentle = false) {
  const src = source(c);
  const context = b.context;
  const pages = {};
  let at = '';
  const pageFor = async variant => {
    const kind = variant === 'quirks' ? 'quirks' : 'standards';
    if (!pages[kind]) {
      const page = pages[kind] = await limit(context.newPage(), 'new page');
      await limit(page.goto(origin + (kind === 'quirks' ? '/quirks' : '/')), 'load');
      await limit(page.evaluate(inPage + ';0'), 'prepare');
      await limit(page.evaluate(`${c.prelude}\nglobalThis.__case = ${src}; document.compatMode`), 'prepare');
    }
    return pages[kind];
  };
  let blank = 0;
  const take = async (size, variant, budget = BUDGET) => {
    at = `n=${size}${variant ? ' ' + variant : ''}`;
    const page = await pageFor(variant);
    const r = await limit(page.evaluate(`__scaling.sample(__case, ${JSON.stringify({n: size, variant, budget: c.paint || gentle ? 0 : budget, wall: 40})})`), at);
    if (r.bad) throw new Error(at + ': ' + r.bad);
    if (c.paint) r.ms = r.all = Math.max(0.05, await limit(shot(page), at + ' screenshot') - blank);
    return r;
  };
  const cells = {};
  try {
    if (c.paint) {
      const page = await pageFor('');
      const times = [];
      for (let i = 0; i < 5; i++) times.push(await limit(shot(page), 'blank screenshot'));
      blank = median(times.slice(1));
    }
    if (n) await take(n, '');
    else {
      n = c.n;
      // Warm up, then grow small cases until 4n is measurable and shrink
      // enormous ones so that a quadratic case still finishes.
      let r = await take(n, '');
      while (r.slowest > 100 && n >= 8) { n = Math.ceil(n / 4); r = await take(n, ''); }
      for (let i = 0; i < 7; i++) {
        r = await take(4 * n, '');
        if (r.ms >= TARGET || r.all / r.count > 25 || 8 * n > c.max * 4) break;
        n *= 2;
      }
    }
    const plan = [[n, ''], [2 * n, ''], [4 * n, ''], ...c.variants.map(v => [2 * n, v])];
    for (let round = 0; round < rounds; round++)
      // Alternate the order, so drift does not look like growth.
      for (const [size, variant] of round % 2 ? [...plan].reverse() : plan)
        (cells[variant || size / n] ??= []).push((await take(size, variant)).ms);
    return {n, blank, ms: Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, median(v)])),
      spread: Math.max(...Object.values(cells).map(v => (Math.max(...v) - Math.min(...v)) / Math.max(median(v), 0.05)))};
  } catch (e) {
    return {n, error: e.message.split('\n').slice(0, 3).join(' '), hang: e instanceof Hang, dead: e instanceof Hang || !b.browser.isConnected() || !/^n=/.test(e.message)};
  } finally {
    for (const p of Object.values(pages)) await Promise.race([p.close().catch(() => {}), new Promise(r => setTimeout(r, 1000))]);
  }
}
const median = v => { const s = [...v].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

// ---- judging

function judge(c, goose, chrome) {
  const flags = [];
  const r = {id: c.id, n: goose.n, goose: goose.ms, chromium: chrome.ms, spread: goose.spread, flags, score: 0};
  if (goose.error) {
    r.error = goose.error;
    r.status = goose.hang ? 'hang' : 'broken';
    if (goose.hang) { flags.push({kind: 'hang', factor: 1000, text: 'no answer in ' + TIMEOUT / 1000 + ' s at ' + goose.error}); r.score = 1000; }
    if (!goose.ms) return r;
  }
  if (chrome.error) { r.chromeError = chrome.error; }
  const g = goose.ms, h = chrome.ms;
  const flag = (kind, factor, text) => { flags.push({kind, factor, text}); r.score = Math.max(r.score, factor); };
  // Growth: both steps have to be steep, or one odd sample would be enough.
  const factor = m => (m[4] / m[1]) / 4 ** c.grow;
  const grew = factor(g), half = Math.sqrt(GROWTH) * 0.9;
  if (grew >= GROWTH && g[2] / g[1] / 2 ** c.grow >= half && g[4] / g[2] / 2 ** c.grow >= half
      && g[4] - g[1] * 4 ** c.grow > FLOOR && (!h || grew > factor(h) * 1.3))
    flag('growth', grew, `n x4 costs x${(g[4] / g[1]).toFixed(1)}` + (h ? ` (Chromium x${(h[4] / h[1]).toFixed(1)})` : ''));
  for (const v of c.variants) {
    const slow = g[v] / g[2];
    if (slow >= AROUND && g[v] - g[2] > FLOOR && (!h || slow > 1.5 * h[v] / h[2]))
      flag('around', slow, `x${slow.toFixed(1)} with ${v}, ${g[v].toFixed(1)} ms` + (h ? ` (Chromium x${(h[v] / h[2]).toFixed(1)})` : ''));
  }
  if (h) {
    // The worst cell counts, so a cost that only shows with `elements` ranks.
    const [cell, worst] = Object.keys(g).map(k => [k, (g[k] + (goose.blank ?? 0)) / Math.max(h[k] + (chrome.blank ?? 0), 0.02), g[k]]).filter(x => x[2] > FLOOR).sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
    r.ratio = worst;
    if (worst >= RATIO) flag('slow', worst, `x${worst.toFixed(1)} Chromium at ${label(cell, goose.n)}`);
  }
  return r;
}
const label = (cell, n) => /^\d+$/.test(cell) ? `n=${cell * n}` : `n=${2 * n} ${cell}`;

// ---- run

async function pass(list, jobs, rounds, sizes, note) {
  const results = new Map(), queue = [...list];
  let done = 0;
  await Promise.all(Array.from({length: Math.min(jobs, queue.length)}, async () => {
    const b = {};
    const fresh = async kind => { await b[kind]?.close(); b[kind] = await launch(kind); };
    for (let c; (c = queue.shift());) {
      const from = performance.now();
      for (const kind of ['goose', 'chromium']) if (!b[kind]) await fresh(kind);
      const goose = await measure(b.goose, c, rounds, sizes?.get(c.id));
      if (goose.dead) await fresh('goose');
      if (goose.hang) {
        // Hangs can come from the churn of many samples. One run per sample
        // often still yields times, reported next to the hang.
        const calm = await measure(b.goose, c, rounds, goose.n ?? c.n, true);
        if (calm.dead) await fresh('goose');
        if (calm.ms) Object.assign(goose, {ms: calm.ms, spread: calm.spread, n: calm.n});
      }
      // Chromium runs the same sizes, also when Goose Surf failed: a case
      // broken in both is a mistake in the case.
      const chrome = await measure(b.chromium, c, rounds, goose.n ?? c.n);
      if (chrome.dead) await fresh('chromium');
      const r = judge(c, goose, chrome);
      if (goose.error && !goose.hang && chrome.error) r.status = 'bad case';
      results.set(c.id, r);
      done++;
      r.took = Math.round(performance.now() - from);
      if (opt.verbose) console.error(`${note} ${done}/${list.length} ${c.id} ${r.took} ms ${r.status ?? ''}`);
      else if (process.stderr.isTTY) process.stderr.write(`\r\x1b[K${note} ${done}/${list.length} ${c.id}`);
    }
    for (const kind in b) await b[kind].close();
  }));
  if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
  return results;
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(sig, async () => { await Promise.all([...open].map(b => b.close())); process.exit(1); });

const began = performance.now();
let final;
try {
  const first = await pass(chosen, +opt.jobs, +opt.rounds, null, 'measure');
  final = first;
  const suspects = chosen.filter(c => first.get(c.id).flags.length);
  if (!opt['no-confirm'] && suspects.length) {
    // Alone on the machine, in new processes, at the sizes chosen before.
    const sizes = new Map(suspects.filter(c => first.get(c.id).status !== 'hang').map(c => [c.id, first.get(c.id).n]));
    const again = await pass(suspects, 1, +opt.confirm, sizes, 'confirm');
    final = new Map(first);
    for (const c of suspects) {
      const a = first.get(c.id), r = again.get(c.id), key = f => f.kind;
      const kinds = new Set(a.flags.map(key));
      r.first = a.flags;
      r.dropped = a.flags.filter(f => !r.flags.some(x => key(x) === key(f)));
      r.flags = r.flags.filter(f => kinds.has(key(f)));
      r.score = r.status === 'hang' ? r.score : Math.max(0, ...r.flags.map(f => f.factor));
      r.confirmed = r.flags.length > 0;
      final.set(c.id, r);
    }
  }
} finally {
  for (const b of [...open]) await b.close();
  server.close();
}

const rows = [...final.values()].sort((a, b) => b.score - a.score);
const ms = x => x === undefined ? '-' : x >= 100 ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x.toFixed(2);
const worst = (r, kind) => Math.max(...r.flags.filter(f => f.kind === kind).map(f => f.factor ?? 0));
const line = r => [r.id, String(r.n), ['1', '2', '4'].map(k => ms(r.goose?.[k])).join(' / '), ['1', '2', '4'].map(k => ms(r.chromium?.[k])).join(' / '), r.flags.map(f => f.text).join('; ')];
const table = (title, list) => {
  if (!list.length) return;
  const data = [['case', 'n', 'Goose ms at n/2n/4n', 'Chromium ms', 'why'], ...list.map(line)];
  const w = data[0].map((_, i) => Math.max(...data.map(d => d[i].length)));
  console.log('\n' + title);
  for (const d of data) console.log('  ' + d.map((x, i) => i === 4 ? x : x.padEnd(w[i])).join('  '));
};
const good = rows.filter(r => r.flags.length), lost = rows.filter(r => r.confirmed === false && !r.status);
const broken = rows.filter(r => r.status === 'broken'), wrong = rows.filter(r => r.status === 'bad case');
// A case may appear in more than one list. Each list is ranked by its own factor.
const titles = {hang: 'Never finished', growth: 'Grows faster than its input', around: 'Slower because of unrelated content', slow: `At least x${RATIO} Chromium's time`};
for (const [kind, title] of Object.entries(titles)) {
  const f = r => r.flags.find(f => f.kind === kind);
  table(title + (opt['no-confirm'] ? ' (not confirmed)' : ' (confirmed)'), good.filter(f).sort((a, b) => worst(b, kind) - worst(a, kind)).map(r => ({...r, flags: r.flags.filter(f => f.kind === kind)})));
}
if (opt.all) table('Not flagged', rows.filter(r => !r.flags.length && r.goose));
if (lost.length) console.log('\nFlagged once, gone in the rerun:\n' + lost.map(r => `  ${r.id}: ${r.dropped.map(f => f.text).join('; ')}`).join('\n'));
if (broken.length) console.log('\nNo result in Goose Surf (wrong answer or error, so not timed):\n' + broken.map(r => `  ${r.id}: ${r.error}`).join('\n'));
if (wrong.length) console.log('\nWrong in both browsers, so the case is at fault:\n' + wrong.map(r => `  ${r.id}: ${r.error}`).join('\n'));
const odd = rows.filter(r => r.chromeError && !r.status);
if (odd.length) console.log('\nNo result in Chromium:\n' + odd.map(r => `  ${r.id}: ${r.chromeError}`).join('\n'));
console.log(`\n${rows.length} cases, ${good.length} flagged, ${lost.length} dropped, ${broken.length + wrong.length} broken, ${((performance.now() - began) / 1000).toFixed(0)} s, load ${loadavg()[0].toFixed(1)}`);
mkdirSync(dirname(resolve(opt.json)), {recursive: true});
writeFileSync(opt.json, JSON.stringify({args: process.argv.slice(2), rows}, null, 1));
if (opt.md) {
  const cell = x => x.replaceAll('|', '\\|');
  writeFileSync(opt.md, Object.entries(titles).map(([kind, title]) => {
    const list = good.filter(r => r.flags.some(f => f.kind === kind)).sort((a, b) => worst(b, kind) - worst(a, kind));
    return `## ${title} (${list.length})\n\n| Case | n | Goose ms at n / 2n / 4n | Chromium ms | Why |\n| --- | ---: | ---: | ---: | --- |\n`
      + list.map(r => '| ' + line({...r, flags: r.flags.filter(f => f.kind === kind)}).map((x, i) => i ? cell(x) : '`' + cell(x) + '`').join(' | ') + ' |').join('\n') + '\n';
  }).join('\n'));
}
process.exit(0);
