#!/usr/bin/env node
// Memory by kind, collector runs and growth that does not level off. See README.md.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Explained } from './explain.mjs';
import { PARTS, parts as processParts } from './process.mjs';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  action: { type: 'string' }, click: { type: 'string' }, setup: { type: 'string' }, close: { type: 'string' }, why: { type: 'boolean' }, 'no-why': { type: 'boolean' },
  samples: { type: 'string', default: '12' }, iters: { type: 'string', default: '200' },
  seconds: { type: 'string', default: '12' }, reload: { type: 'boolean' }, paint: { type: 'boolean' },
  chromium: { type: 'boolean' }, json: { type: 'string' }, brief: { type: 'boolean' }, gc: { type: 'boolean' },
  engine: { type: 'string', default: join(root, 'out/memprof/out/ks-serve') }, help: { type: 'boolean' } } });
if (opt.help || !positionals.length) {
  console.log(`node tools/perf/memory/mem.mjs PAGE [options]
PAGE          a URL, an HTML file, or case:NAME (see cases.html). case:all lists the names
--action JS   what to repeat; i is its number. Default: the page's window.perfAction(i)
--click CSS   repeat a click on this element instead
--reload      repeat a navigation to PAGE instead
--setup JS    run once before
--why         say what holds the rest and which line made it, for the page and the host.
              Without it only the page is asked, and only if something grew (never with --brief)
--no-why      never
--close JS    what closes the workers or frames that the page opened: shows what stays.
              Default: the page's window.perfClose(), if it has one
--paint       take a screenshot after each batch
--samples N --iters N   N samples (12) with N repeats (200) between them
--seconds S   stop a pass early after S seconds (12)
--chromium    also run it in Chromium (CHROMIUM=path)
--gc          list every run of the collector
--brief       one line for each finding      --json FILE   everything`);
  process.exit(opt.help ? 0 : 2);
}
const samples = +opt.samples, iters = +opt.iters, limit = +opt.seconds * 1000;
if (!(samples >= 6 && iters >= 1)) throw Error('need at least 6 samples and 1 repeat');

// ---- processes
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
function below(pid) {
  const out = [];
  for (const t of (() => { try { return readdirSync(`/proc/${pid}/task`); } catch { return []; } })())
    for (const c of read(`/proc/${pid}/task/${t}/children`).trim().split(/\s+/).filter(Boolean)) out.push(+c, ...below(+c));
  return out;
}
const dirty = pid => 1024 * (/^Private_Dirty:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0);
const total = pids => pids.reduce((a, p) => a + dirty(p), 0);

// ---- kinds
const KINDS = [
  ['strings', /^(units|strs|rooms|recent_text|base_atoms|atom_buckets|iso_.*)$/],
  ['built-in objects', /^(seed_|base_pmap)/],
  ['JS objects', /^(objs|props|accessors|els|envs|env_|pmap_|proto_bits|maptabs|mapents|map_buckets|promises|reactions|jobs|susp|saved_|syms|timers|page_tasks|host_obj|handle|awaits|async_traces|stack$|frames$|handlers$|intrinsic|prop_)/],
  ['JS code', /^(tmpl|scripts|script_|eval_|code|wide_|reductions|cond_plans|leaves|consts|sources|src|mark_p|field_ic|proto_ic|global_ic|mod_|re_|debug_|leaf)/],
  ['buffers', /^(bytes|zero_chunk)$/], ['wasm', /^w_/],
  ['attributes', /^attrs$/],
  ['DOM nodes', /^(nodes|node_|backend|cls_pool|slot_|dom_|id_|parser_|hp_|doc_|part_)/],
  ['images', /^(ipix|imgs|img_|cssi|css_img|media_)/],
  ['layout', /^(boxes|b_|frags|ltext|items|lay_|turn_|line|floats|grid_|gt$|gi$|gn$|gar$|gocc|tinfo|tcells|trows|tcols|tform|form3|tops|cut|col_|lane|flex|fx$|bd_|clips|area_|overflow|ruby|rect_|scroll|snap|anchor|lbreak|breaks)/],
  ['styles', /^(css|decls|rules|rule_|lazy_decls|sheet|sel|styles|style_|cvals|cvars|told|shared|motion|anim|layer|named|hint|inline|act|mlist|mkeys|mroots|mhosts|vt$|conts|scopes|cq_|imp_|regs|reg_|func|fn_|sd_|bl_|try_|ns_|col_names|axis_styles|cst|sh_cache)/],
  ['fonts', /^(fdata|faces|face_|web_fonts|font|gimgs|gcov|gcache|glyph|falls|fall_|emoji|looks|sh_|links|var_|axis_|adv|kern)/],
  ['paint', /^(dl|fb|la$|lay$|raster|scene|png_|frame_|span|band_|tile_|fill_|cmask|tmp_tags|fpx|cvd|scan_|bg_|segs|acc|gl_|cv_|vts|vt_|damage|strip|zl|paint_)/],
  ['protocol', /^(out$|wire_|inq|console|buf$|ubuf$|jout|jstk|jkeys|ibuf)/],
  ['collector scratch', /^gc_/], ['(probe)', /^(mp_|_$)/],
];
const kindOf = Object.create(null);
const kind = n => kindOf[n] ??= KINDS.find(k => k[1].test(n))?.[0] ?? 'other';
const OWNERS = [, 'built in', 'DOM text', 'attributes', 'JS values', 'CSS', 'names', 'collectable', 'no known owner', 'gaps'];
const CLASSES = {0:'plain',1:'array',2:'function',3:'native fn',4:'bound',5:'error',8:'String',10:'Map',11:'Set',12:'RegExp',13:'Date',14:'promise',15:'arguments',16:'generator',17:'iterator',18:'typed array',19:'WeakMap',20:'WeakSet',21:'Proxy',22:'ArrayBuffer',23:'WeakRef',40:'DOM wrapper'};
const WHY = ['after a script collection','first style limit','frames gone','text','text since last move','buffers','images','scripts','nodes','object slots','asked by the tool'];
const why = g => g.kind === 'in script' || g.kind === 'looked only' ? 'script allocated its allowance' : g.kind === 'paused' ? 'script limit in a command' : WHY.filter((_, i) => g.why & 1 << i).join(' + ') || 'host';

// ---- the page
const files = positionals[0].startsWith('case:') ? here : dirname(resolve(positionals[0]));
const server = createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/echo') return r.end('reply ' + u.search.padEnd(1000, 'x'));
  const f = join(files, decodeURIComponent(u.pathname));
  if (!f.startsWith(files + '/') || !existsSync(f) || !statSync(f).isFile()) { r.statusCode = 404; return r.end(); }
  r.setHeader('content-type', { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' }[extname(f)] ?? 'application/octet-stream');
  r.end(readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const page0 = positionals[0];
const url = page0.startsWith('case:') ? base + 'cases.html?case=' + page0.slice(5) : /^\w+:\/\//.test(page0) ? page0 : base + encodeURIComponent(basename(page0));
if (page0 === 'case:all') {
  console.log([...read(join(here, 'cases.html')).matchAll(/^  (\w+): (?:async )?i =>/gm)].map(m => m[1]).join(' '));
  process.exit();
}

async function open(which) {
  if (which === 'chromium') {
    const profile = mkdtempSync(join(tmpdir(), 'mem-chromium-'));
    const child = spawn(process.env.CHROMIUM ?? '/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--no-first-run', '--disable-gpu', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    return { child, profile, browser: await chromium.connectOverCDP(await ready(child, child.stderr, /(ws:\/\/\S+)/)) };
  }
  if (!existsSync(opt.engine)) throw Error(`no ${opt.engine}. Run tools/perf/memory/build.sh first`);
  const child = spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
  return { child, browser: await chromium.connectOverCDP(await ready(child, child.stdout, /(ws:\/\/\S+)/)) };
}
const ready = (child, stream, re) => new Promise((ok, fail) => {
  let s = '';
  stream.on('data', d => { s += d; const m = re.exec(s); if (m) ok(m[1]); });
  child.on('exit', c => fail(Error(`browser stopped with status ${c}: ${s}`)));
});

// What isn't the page itself: its process, its workers, frames of other sites and the host.
async function around(s, reply, top, force, hostPid) {
  s.memory = processParts(reply.pid, reply.regions);
  s.parts['process: C heap, in use'] = reply.heap[1];
  s.parts['process: JIT code'] = s.memory?.['JIT code'] ?? 0;
  const { workers } = await top.send('Kitesurf.getMemoryStats', { mpWorkers: true, gc: force });
  s.others = [...workers.map(w => ['workers', w.name || w.url.slice(0, 60), w]), ...(reply.frames ?? []).map(f => ['frames of other sites', f.url ?? '', f])]
    .filter(([, , r]) => r.arrays).map(([what, name, r]) => ({ what, name, pid: r.pid, process: dirty(r.pid), kinds: sum(r.arrays) }));
  s.parts['count: workers'] = workers.length;
  for (const o of s.others) for (const [k, v] of Object.entries(o.kinds)) {
    s.kinds[o.what] = (s.kinds[o.what] ?? 0) + v;
    s.parts[`${o.what}: ${k}`] = (s.parts[`${o.what}: ${k}`] ?? 0) + v;
  }
  // The host answers the second question with what it noted after the first: 4 collects before, 5 doesn't.
  const host = await askHost(top, force ? 4 : 5);
  s.hostKinds = sum(host.arrays);
  s.hostMemory = processParts(hostPid, host.regions);
  s.hostParts = { 'process: C heap, in use': host.heap[1], ...Object.fromEntries(Object.entries(host.arrays).filter(([n]) => kind(n) !== '(probe)').map(([n, [, bytes]]) => [`${kind(n)}: ${n}`, bytes])),
    ...Object.fromEntries(host.objectClasses.map((c, i) => [`count: ${CLASSES[i] ?? 'class ' + i} objects`, c]).slice(0, 47)) };
}
const sum = arrays => { const out = {}; for (const [n, [, bytes]] of Object.entries(arrays)) { const k = kind(n); if (k !== '(probe)') out[k] = (out[k] ?? 0) + bytes; } return out; };
async function askHost(top, what) {
  await top.send('Kitesurf.getMemoryStats', { mpHost: what });
  return top.send('Kitesurf.getMemoryStats', { mpHost: 0 });
}

// Where a function is. The browser's own code has no positions, so look for the only declaration of that name.
let declared;
const place = own => ({ fn, line, url }) => {
  if (line > 0) return `${fn || (fn === '' ? '' : 'top level')} ${url.startsWith(base) ? url.slice(base.length).replace(/\?.*/, '') : url.replace(/^blob:.*/, 'blob')}:${line}`.trim();
  if (!declared) {
    declared = {};
    for (const d of ['host', 'src']) for (const f of readdirSync(join(root, d), { recursive: true })) if (/\.m?js$/.test(f)) read(join(root, d, f)).split('\n').forEach((l, i) => {
      const m = /^\s*(?:export )?(?:static )?(?:async )?(?:function\s*)?(?:(?:const|let) )?\*?([#\w$]+)\s*(?:\(.*\{|= (?:async )?(?:\(|\w+ =>|function))/.exec(l);
      if (m) (declared[d + m[1]] ??= []).push(`${d}/${f}:${i + 1}`);
    });
  }
  const at = declared[own + fn];
  return `${fn} (${at?.length === 1 ? at[0] : own === 'host' ? 'host code' : 'browser code'})`.trim();
};

// One page, one way of repeating. force: collect before each sample. idle: do nothing between them.
async function pass(which, { force = false, idle = false, burst = false, why = false, closing = false } = {}) {
  const { child, browser, profile } = await open(which);
  try {
    const context = browser.contexts()[0] ?? await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    await page.goto(url);
    const cdp = await context.newCDPSession(page);
    const target = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    const top = await browser.newBrowserCDPSession();
    if (which === 'chromium') await cdp.send('Performance.enable');
    if (closing && !opt.close && !await page.evaluate("typeof window.perfClose === 'function'")) return null;
    if (opt.setup && !closing) await page.evaluate(opt.setup);
    if (!opt.click && !opt.reload) {
      const found = await page.evaluate(`(window.__act = ${opt.action ? `async i => { ${opt.action} }` : 'window.perfAction'}, typeof window.__act)`);
      if (found !== 'function') throw Error('nothing to repeat: the page has no window.perfAction, give --action');
    }
    let done = 0;
    // A timer between repeats ends the task. Chromium makes nested timers wait 4 ms, so there it's a message.
    const batch = async n => {
      if (opt.click) for (let k = 0; k < n; k++) await page.click(opt.click);
      else if (opt.reload) for (let k = 0; k < n; k++) await page.goto(url);
      else await page.evaluate(`(async () => { for (let i = ${done}; i < ${done + n}; i++) { await window.__act(i); await new Promise(r => ${which === 'chromium' ? '{ const c = new MessageChannel; c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); }' : 'setTimeout(r)'}); } })()`);
      done += n;
    };
    const log = [];
    const sample = async () => {
      if (opt.paint) await page.screenshot();
      if (force) await cdp.send('HeapProfiler.collectGarbage');
      const pids = below(child.pid);
      const s = { done, kinds: {}, parts: {} };
      if (which === 'chromium') {
        const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
        const r = pids.filter(p => read(`/proc/${p}/cmdline`).includes('--type=renderer'));
        s.process = total(r);
        s.kinds = { 'JS heap': m.JSHeapUsedSize };
        s.parts = { 'count: DOM nodes': m.Nodes };
        return s;
      }
      s.process = total(pids);
      s.pages = pids.length;
      s.host = dirty(child.pid);
      const reply = await top.send('Kitesurf.getMemoryStats', { targetId: target });
      if (reply.error) throw Error(reply.error);
      if (!reply.arrays) {
        // An ordinary build only knows its totals.
        s.plain = true;
        s.kinds = { 'text': reply.textBytes, 'buffers': reply.bufferBytes, 'images': reply.imageBytes, 'JS code': reply.scriptBytes, 'all of the VM': reply.totalSize };
        s.parts = { 'count: DOM nodes': reply.domNodes };
        s.collections = reply.collections;
        return s;
      }
      const add = (o, k, v) => { o[k] = (o[k] ?? 0) + v; };
      if (reply.regions) await around(s, reply, top, force, child.pid);
      for (const r of [reply]) {
        for (const [n, [, bytes]] of Object.entries(r.arrays)) { const k = kind(n); if (k !== '(probe)') add(s.kinds, k, bytes); add(s.parts, `${k}: ${n}`, bytes); }
        OWNERS.forEach((o, i) => { add(s.parts, `text: ${o}`, 2 * r.stringUnits[i]); });
        r.stringCount.forEach((c, i) => { if (OWNERS[i]) add(s.parts, `count: strings, ${i === 9 ? 'free places' : OWNERS[i]}`, c); });
        r.objectClasses.forEach((c, i) => { if (c) add(s.parts, `count: ${i === 47 ? 'free object places' : (CLASSES[i] ?? 'class ' + i) + ' objects'}`, c); });
        ['in a document', 'detached', 'free places'].forEach((o, i) => add(s.parts, `count: nodes ${o}`, r.nodePlaces[i]));
        s.strays = r.strays;
        for (const [k, w, at, ns, phases, was, now] of r.gcLog) log.push({ kind: ['between tasks', 'in script', 'paused', 'looked only'][k], why: w, at, ms: ns / 1e6, phases, was, now, done });
      }
      return s;
    };
    if (why) {
      // Warm up, so that what is made once isn't counted. Then four batches while each thing that
      // is made gets a mark. That runs without compiled code, so see first how much fits in 10 s.
      const ask = async what => { if (why.host) await askHost(top, what); const { workers } = await top.send('Kitesurf.getMemoryStats', { mpWorkers: true, mp: what, gc: what === 3 }); return { workers, page: await top.send('Kitesurf.getMemoryStats', { targetId: target, mp: what }) }; };
      const collect = () => cdp.send('HeapProfiler.collectGarbage');
      await batch(Math.min(iters, 500));
      await collect();
      await ask(1);
      const trial = Math.max(1, Math.min(20, iters)), t = performance.now();
      await batch(trial);
      const size = Math.max(trial, Math.min(iters, 500, Math.floor(2500 / (performance.now() - t) * trial)));
      for (let k = 0; k < 4; k++) { await collect(); await ask(2); await batch(size); }
      await collect();
      const host = why.host ? await askHost(top, 3) : null;
      why.host = false;
      return { size, host, ...await ask(3) };
    }
    if (closing) {
      // Open, use and close three times. What is opened once more shouldn't leave more.
      const close = opt.close ?? 'window.perfClose && window.perfClose()';
      const stages = [], frames = {};
      const documents = async () => new Explained(await top.send('Kitesurf.getMemoryStats', { targetId: target, mp: 3 }), { repeats: 1 }).frames();
      const settle = async name => { await page.evaluate('new Promise(r => setTimeout(r, 300))'); const s = await sample(); s.stage = name; stages.push(s); };
      await settle('before');
      for (let k = 0; k < 3; k++) {
        if (opt.setup) await page.evaluate(opt.setup);
        await batch(Math.min(iters, 20));
        await settle('open');
        frames.open = await documents();
        await page.evaluate(close);
        await settle('closed');
        frames.closed = await documents();
      }
      return { stages, frames };
    }
    const rows = [await sample()];
    log.length = 0;
    const began = Date.now();
    let ran = 0;
    if (burst) {
      const n = burst;
      let peak = 0, on = true;
      const watch = (async () => { while (on) { const p = below(child.pid); peak = Math.max(peak, total(which === 'chromium' ? p.filter(q => read(`/proc/${q}/cmdline`).includes('--type=renderer')) : p)); await new Promise(r => setTimeout(r, 20)); } })();
      await page.evaluate(`(async () => { for (let i = 0; i < ${n}; i++) { const r = window.__act(i); if (r && r.then) await r; } })()`);
      ran = Date.now() - began;
      on = false; await watch; done = n;
      rows.push(await sample());
      return { rows, log, peak, ms: ran };
    }
    for (let k = 0; k < samples && (k < 6 || Date.now() - began < limit); k++) {
      const t = performance.now();
      if (!idle) await batch(iters); else await page.evaluate('new Promise(r => setTimeout(r))');
      ran += performance.now() - t;
      rows.push(await sample());
    }
    return { rows, log, ms: ran };
  } finally {
    const family = [child.pid, ...below(child.pid)];
    await browser.close().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; }
    // Its helpers go on writing to the profile for a moment.
    const running = p => { const s = read(`/proc/${p}/stat`); return s && !/\) Z /.test(s); };
    for (let k = 0; k < 100 && family.some(running); k++) await new Promise(r => setTimeout(r, 20));
    if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { console.error('left ' + profile + ': ' + e.code); }
  }
}

// ---- judging growth
const slope = p => { const n = p.length, mx = p.reduce((a, q) => a + q[0], 0) / n, my = p.reduce((a, q) => a + q[1], 0) / n; let u = 0, d = 0; for (const [x, y] of p) { u += (x - mx) * (y - my); d += (x - mx) ** 2; } return d ? u / d : 0; };
// Bytes a repeat in the second half, without what the samples cost by themselves.
function judge(get, run, control) {
  const p = run.rows.map(s => [s.done, get(s) ?? 0]).slice(1), half = Math.floor(p.length / 2);
  const c = control.rows.map((s, k) => [k * iters, get(s) ?? 0]).slice(1);
  const noise = slope(c), late = slope(p.slice(half)) - noise, early = slope(p.slice(0, half + 1)) - noise;
  const steps = p.slice(half).map((q, i, a) => i ? q[1] - a[i - 1][1] : 1).slice(1);
  const up = steps.filter(d => d > 0).length / steps.length;
  const span = late * (p.at(-1)[0] - p[half][0]);
  return { late, early, noise: noise * iters, span, grows: up >= 0.7 && late >= 0.4 * early && late > 0 };
}
const B = n => { const a = Math.abs(n); return a >= 1e6 ? (n / 1048576).toFixed(1) + ' MiB' : a >= 1e4 ? (n / 1024).toFixed(0) + ' KiB' : n.toFixed(a < 100 && n % 1 ? 1 : 0) + ' B'; };
const pad = (s, n) => String(s).padStart(n);

async function measure(which) {
  const natural = which === 'chromium' ? null : await pass(which);
  const closed = which === 'chromium' ? null : pass(which, { force: true, closing: true });
  const [forced, control] = await Promise.all([pass(which, { force: true }), pass(which, { force: true, idle: true }), closed]);
  const count = forced.rows.at(-1).done;
  const once = !opt.click && !opt.reload ? await pass(which, { burst: count }) : null;
  return { natural, forced, control, once, count, closed: await closed };
}
async function report(name, m) {
  const findings = [], last = m.forced.rows.at(-1), first = m.forced.rows[0];
  const keys = [...new Set(m.forced.rows.flatMap(s => Object.keys(s.kinds)))];
  const grow = [];
  for (const k of keys) { const j = judge(s => s.kinds[k], m.forced, m.control); if (k !== 'collector scratch' && j.grows && j.span > 4096) grow.push([k, j]); }
  const proc = judge(s => s.process, m.forced, m.control);
  const parts = Object.keys(last.parts).filter(k => !/\(probe\)|collector scratch/.test(k)).map(k => [k, judge(s => s.parts[k], m.forced, m.control)])
    .filter(([k, j]) => j.grows && j.span > (k.startsWith('process') ? 131072 : k.startsWith('count') ? 0.2 * (last.done - m.forced.rows[Math.floor(m.forced.rows.length / 2)].done) : 2048)).sort((a, b) => b[1].late - a[1].late);
  if (!opt.brief) {
    const show = m.natural ?? m.forced;
    const pick = [0, .2, .4, .6, .8, 1].map(f => Math.round(f * (show.rows.length - 1)));
    const table = (title, run, ks) => {
      console.log(`\n${title}\n${''.padEnd(20)}${pick.map(i => pad(run.rows[Math.min(i, run.rows.length - 1)].done, 11)).join('')}`);
      for (const k of ks) { const v = pick.map(i => run.rows[Math.min(i, run.rows.length - 1)]).map(s => k === 'process' ? s.process : k === 'host process' ? s.host : k.startsWith('  ') ? s.memory?.[k.slice(2)] ?? 0 : s.kinds[k] ?? 0); if (Math.max(...v) >= 1024) console.log(k.padEnd(20) + v.map(x => pad(B(x), 11)).join('')); }
    };
    const probed = !!last.memory;
    const order = keys.sort((a, b) => last.kinds[b] - last.kinds[a]);
    console.log(`\n=== ${name}: ${positionals[0]}, ${m.count} repeats in ${m.forced.rows.length - 1} batches`);
    if (m.natural) table('As the page runs, bytes by kind after N repeats', m.natural, [...order, 'process', ...(probed ? [] : ['host process'])]);
    table('Still held after a forced collection', m.forced, [...order, 'process', ...(m.natural && !probed ? ['host process'] : [])]);
    if (probed) {
      table("The page's own process, after a forced collection", m.forced, PARTS.map(p => '  ' + p));
      hostTable(m, pick);
    }
  }
  if (m.natural) {
    const g = m.natural.log.filter(x => !(x.why & 1024)), ms = g.map(x => x.ms).sort((a, b) => a - b), sum = ms.reduce((a, b) => a + b, 0);
    if (m.natural.rows[0].plain) console.log(`\n${positionals[0]}  no probes in this engine: ${m.natural.rows.at(-1).collections - m.natural.rows[0].collections} collections in ${(m.natural.ms / 1000).toFixed(2)} s, no pause times`);
    else console.log(`\n${opt.brief ? positionals[0] + '  ' : ''}collector: ${g.length} runs in ${(m.natural.ms / 1000).toFixed(2)} s, ${sum.toFixed(1)} ms paused (${(100 * sum / m.natural.ms).toFixed(1)}%)` + (g.length ? `, median ${ms[ms.length >> 1].toFixed(2)} ms, longest ${ms.at(-1).toFixed(2)} ms` : ''));
    if (!opt.brief) {
      const names = ['trace', 'suspended', 'scripts', 'maps', 'declarations', 'text', 'buffers', 'images', 'scopes', 'sweep', 'dom', 'trim'];
      const by = {};
      for (const x of g) { const k = `${x.kind}: ${why(x)}`; (by[k] ??= []).push(x); }
      for (const [k, l] of Object.entries(by)) console.log(`  ${l.length} x ${k}, freed ${B(l.reduce((a, x) => a + x.was[0] - x.now[0], 0) / l.length)} of ${B(l.reduce((a, x) => a + x.was[0], 0) / l.length)} on average`);
      const ph = names.map((n, i) => [n, g.reduce((a, x) => a + x.phases[i], 0) / 1e6]).filter(x => x[1] > 0.02 * sum && sum).sort((a, b) => b[1] - a[1]);
      if (ph.length) console.log('  time: ' + ph.map(([n, t]) => `${n} ${t.toFixed(1)} ms`).join(', '));
    }
    if (opt.gc) for (const x of m.natural.log) console.log(`  after ${x.done} repeats  ${x.ms.toFixed(2)} ms  ${x.kind}: ${why(x)}  ${B(x.was[0])} -> ${B(x.now[0])}, objects ${x.was[1]} -> ${x.now[1]}, strings ${x.was[4]} -> ${x.now[4]}, nodes ${x.was[6]}`);
  }
  if (opt.brief) console.log(`${m.count} repeats took ${m.forced.ms.toFixed(0)} ms in batches` + (m.once ? `, ${m.once.ms} ms in one task` : ''));
  if (proc.grows && proc.span > 262144) findings.push(`GROWS process memory: ${B(proc.late)} a repeat`);
  for (const [k, j] of grow.sort((a, b) => b[1].late - a[1].late)) findings.push(`GROWS ${k}: ${B(j.late)} a repeat, not levelling off (${B(last.kinds[k])} after ${m.count})`);
  if (last.hostKinds) {
    const all = s => Object.values(s.hostKinds).reduce((a, b) => a + b, 0) - (s.hostKinds['collector scratch'] ?? 0);
    const j = judge(all, m.forced, m.control);
    if (j.grows && j.span > 16384) {
      findings.push(`GROWS host: ${B(j.late)} a repeat held after a forced collection, not levelling off (${B(all(last))} after ${m.count})`);
      const more = Object.keys(last.hostParts).filter(k => !/collector scratch/.test(k)).map(k => [k, judge(s => s.hostParts[k], m.forced, m.control)])
        .filter(([k, i]) => i.grows && i.late > (k.startsWith('count') ? 0.05 : 0.05 * j.late)).sort((a, b) => b[1].late - a[1].late);
      for (const [k, j] of more.slice(0, opt.brief ? 3 : 8)) parts.push([`host ${k}`, j]);
    }
  } else if (m.natural && !opt.brief) {
    // Its own collector can't be asked to run, so its memory goes up and down. Look at the lowest points.
    const h = m.forced.rows.map(x => x.host), half = h.length >> 1;
    console.log(`\nhost process: lowest ${B(Math.min(...h.slice(1, half)))} in the first half, ${B(Math.min(...h.slice(half)))} in the second, highest ${B(Math.max(...h))} (not judged)`);
  }
  if (m.once) {
    // The same work in one task: what is freed only when the script ends shows as a higher peak.
    const start = m.once.rows[0].process, high = m.once.peak - start, after = m.once.rows[1].process - start;
    const inside = m.once.log.filter(x => x.kind === 'in script');
    const usual = Math.max(0, ...(m.natural ?? m.forced).rows.map(s => s.process - (m.natural ?? m.forced).rows[0].process));
    if (!opt.brief) console.log(`\none task with all ${m.count} repeats: ${m.once.ms} ms, process grew by ${B(high)} at its peak and ${B(after)} at the end (${B(usual)} when split up)` + (m.natural ? `, ${inside.length} collections inside it` : ''));
    if (high > 8388608 && high > 3 * usual) findings.push(`HIGH PEAK IN ONE TASK: ${B(high / m.count)} a repeat, ${B(high)} at the peak, against ${B(usual)} when split up`);
  }
  console.log(findings.length ? '\n' + findings.join('\n') : '\nlevels off: nothing grew');
  if (grow.length || (parts.length && !opt.brief)) {
    for (const [k, j] of parts.slice(0, opt.brief ? 4 : 12)) console.log(`    ${k}  +${k.startsWith('count') ? j.late.toFixed(2) : B(j.late)} a repeat`);
    if (last.strays?.length && parts.some(p => p[0].includes('no known owner'))) console.log('    newest text without a known owner: ' + last.strays.slice(0, 4).map(s => JSON.stringify(s[1]) + ` (${s[0]})`).join(', '));
  }
  if (m.closed && !opt.brief) closedTable(m.closed);
  if (!opt['no-why'] && name === 'goose' && last.memory && (opt.why || (!opt.brief && (grow.length || parts.length)))) await explain(m, grow);
  return findings;
}
function hostTable(m, pick) {
  const at = (run, i) => run.rows[Math.min(i, run.rows.length - 1)], line = (name, f) => { const v = pick.map(f); if (Math.max(...v) >= 1024) console.log(name.padEnd(32) + v.map(x => pad(B(x), 11)).join('')); };
  console.log(`\nHost process (ks-serve)${''.padEnd(9)}${pick.map(i => pad(at(m.forced, i).done, 11)).join('')}`);
  const [first, last] = [m.forced.rows[1], m.forced.rows.at(-1)].map(s => s.hostKinds);
  Object.keys(last).filter(k => k !== 'collector scratch').sort((a, b) => last[b] - last[a])
    .forEach((k, n) => { if (n < 3 || last[k] - first[k] > 4096) line('held: ' + k, i => at(m.forced, i).hostKinds[k] ?? 0); });
  const held = s => Object.entries(s.hostKinds).reduce((a, [k, v]) => a + (k === 'collector scratch' ? 0 : v), 0);
  line('held in all, after collecting', i => held(at(m.forced, i)));
  line('the same without collecting', i => held(at(m.natural, i)));
  for (const p of PARTS) line('process: ' + p, i => at(m.natural, i).hostMemory?.[p] ?? 0);
  line('process in all', i => at(m.natural, i).host);
}
function closedTable({ stages, frames }) {
  const cell = f => stages.map(s => pad(f(s), 10)).join('');
  const heap = s => Object.entries(s.kinds).reduce((a, [k, v]) => a + (/^(workers|frames of|collector)/.test(k) ? 0 : v), 0);
  const host = s => Object.entries(s.hostKinds).reduce((a, [k, v]) => a + (k === 'collector scratch' ? 0 : v), 0);
  console.log(`\nWhat stays after closing     ${cell(s => s.stage)}`);
  const rows = { 'page: its arrays': s => B(heap(s)), 'page: nodes': s => (s.parts['count: nodes in a document'] ?? 0) + (s.parts['count: nodes detached'] ?? 0),
    'workers': s => s.parts['count: workers'], 'workers: their arrays': s => B(s.kinds.workers ?? 0), 'workers: their processes': s => B(s.others.filter(o => o.what === 'workers').reduce((a, o) => a + o.process, 0)),
    'frames of other sites': s => s.others.filter(o => o.what !== 'workers').length, '  their arrays': s => B(s.kinds['frames of other sites'] ?? 0),
    'processes besides the host': s => s.pages, 'host: held': s => B(host(s)) };
  for (const [k, f] of Object.entries(rows)) if (stages.some(s => !/^0( B)?$/.test(String(f(s))))) console.log(k.padEnd(29) + cell(f));
  const [a, b] = [stages[2], stages.at(-1)], left = heap(b) - heap(a);
  if (stages.some(s => s.others.length || s.parts['count: workers'])) console.log(b.others.length > stages[0].others.length ? `  still there: ${b.others.map(o => `${o.what === 'workers' ? 'worker' : 'frame'} ${o.name}`).join(', ')}` : '  no worker or frame of another site is left');
  console.log(`  each further round leaves ${B(left / 2)} in the page and ${B((host(b) - host(a)) / 2)} in the host`);
  frameTable('while open', frames.open);
  frameTable('after closing', frames.closed);
  for (const o of stages[1].others) console.log(`  open: ${o.what === 'workers' ? 'worker' : 'frame'} ${o.name}  process ${o.pid}, ${B(o.process)}: ${Object.entries(o.kinds).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `${k} ${B(v)}`).join(', ')}`);
}
function frameTable(when, frames) {
  if (frames.length < 2) { if (when === 'after closing') console.log('  no other document is left in the page'); return; }
  console.log(`\nDocuments in the page's process, ${when}, after a forced collection\n    document     objects   object bytes and text    nodes`);
  // Those that are held in the same way on one line, with the average size.
  const groups = Object.values(Object.groupBy(frames, f => f.state + f.path.replace(/frame \d+/, 'frame')));
  for (const g of groups.slice(0, 12)) {
    const mean = k => Math.round(g.reduce((a, f) => a + f[k], 0) / g.length);
    console.log(`${pad(g.length > 1 ? `${g.length} x ${g[0].state}` : g[0].state, 12)}${pad(mean('objects'), 12)}${pad(B(mean('bytes')), 24)}${pad(mean('nodes'), 9)}${g[0].state === 'removed' ? '    held by ' + g[0].path : ''}`);
  }
}
async function explain(m, grow) {
  const w = m.why = await pass('goose', { why: { host: opt.why } });
  const lost = r => !r?.sites?.length;
  if (!lost(w.page)) {
    const page = new Explained(w.page, { site: place('src'), repeats: w.size });
    page.print('Why and where', console.log);
    const known = (page.groups().reduce((a, g) => a + g.bytes, 0) + page.grown().reduce((a, g) => a + 8 * (g.sizes[2] - g.sizes[0]), 0)) / (4 * w.size);
    const seen = grow.filter(([k]) => /^(JS objects|strings|DOM nodes|attributes)$/.test(k)).reduce((a, [, j]) => a + j.late, 0);
    const rest = grow.filter(([k]) => !/^(JS objects|strings|DOM nodes|attributes)$/.test(k)).map(([k]) => k);
    if (seen && !known) console.log(`  so the ${B(seen)} a repeat in objects, strings and nodes are free places, growing room or noise, unless less than one thing in ${Math.max(1, Math.floor(w.size / Math.max(3, w.size / 50)))} repeats stays`);
    else if (seen) console.log(`  this explains ${B(known)} of the ${B(seen)} a repeat that grew in objects, strings and nodes`);
    if (rest.length) console.log(`  not followed: ${rest.join(', ')}. For these only the arrays above are known`);
    frameTable('at the end', page.frames());
    w.groups = page.groups();
    w.grown = page.grown();
  } else console.log('\nWhy and where: each navigation starts anew, so there is nothing to follow in the page');
  w.workerGroups = [];
  for (const r of w.workers) if (!lost(r)) {
    const worker = new Explained(r, { site: place('src'), repeats: w.size });
    worker.print(`Why and where, in worker ${r.name || r.url.slice(0, 60)}`, console.log);
    w.workerGroups.push(...worker.groups());
  }
  if (w.host) {
    const host = new Explained(w.host, { site: place('host'), repeats: w.size, host: true });
    host.print('Why and where, in the host', console.log);
    w.hostGroups = host.groups();
  }
}

const all = {};
let code = 0;
try {
  for (const which of opt.chromium ? ['goose', 'chromium'] : ['goose']) {
    const m = all[which] = await measure(which);
    if (which === 'chromium') console.log('\n--- Chromium');
    all[which].findings = await report(which, m);
  }
  if (opt.json) writeFileSync(opt.json, JSON.stringify(all));
} catch (e) { console.error(e); code = 1; }
process.exit(code);
