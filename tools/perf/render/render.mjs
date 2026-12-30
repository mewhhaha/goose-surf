// Time and work per rendering stage, for the first render and for an update.
// bash tools/perf/render/build.sh   (once)
// node tools/perf/render/render.mjs PAGE [--change FILE | --js CODE] [options]
// See README.md beside this file.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, ftruncateSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, existsSync, writeFileSync, writeSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  change: { type: 'string' }, js: { type: 'string' },
  runs: { type: 'string' }, updates: { type: 'string', default: '6' },
  as: { type: 'string', default: 'png' }, quality: { type: 'string' }, clip: { type: 'string' },
  span: { type: 'string' }, frames: { type: 'boolean', default: false }, shaping: { type: 'boolean', default: false },
  size: { type: 'string', default: '1280x800' }, full: { type: 'boolean', default: false },
  functions: { type: 'boolean', default: false }, json: { type: 'boolean', default: false },
  build: { type: 'string', default: join(root, 'out/perf-render/out') }, png: { type: 'string' },
} });
const target = positionals[0];
if (!target) { console.error('usage: render.mjs PAGE [--change FILE | --js CODE] [--runs N] [--updates N] [--size WxH]\n  [--as png|jpeg|webp|pdf|cast|cast-png] [--quality N] [--full | --clip SELECTOR] [--span MS] [--frames] [--shaping]\n  [--functions] [--json] [--png PREFIX] [--build DIR]'); process.exit(2); }
const change = opt.change ? readFileSync(opt.change, 'utf8') : opt.js;
const span = Number(opt.span ?? 0);
const runs = Number(opt.runs ?? (span ? 3 : 7)), updates = change && !span ? Number(opt.updates) : 0;
const casting = opt.as.startsWith('cast'), pdf = opt.as === 'pdf';
const [width, height] = opt.size.split('x').map(Number);
assert(runs >= 1 && updates >= 0 && width > 0 && height > 0 && span >= 0);
assert(['png', 'jpeg', 'webp', 'pdf', 'cast', 'cast-png'].includes(opt.as), 'Unknown --as ' + opt.as);
assert(!(opt.full && opt.clip) && !((opt.full || opt.clip) && (casting || pdf || span)), '--full and --clip are for one png, jpeg or webp at a time');
assert(!span || casting || opt.as === 'png', '--span takes a screencast by itself: jpeg, or png with --as cast-png');
assert(!(span && change), '--span measures what the page does by itself, so it takes no change');

const spec = JSON.parse(readFileSync(join(here, 'stages.json'), 'utf8'));
const spans = [...spec.span.map(([, name, stage]) => ({ name, stage })), { name: 'trim_memory', stage: 'memory trim' }];
const counterNames = spec.count.map(c => c[2]);
const stageNames = spec.stages.map(s => s[0]);
const groupOf = Object.fromEntries(spec.stages);
for (const s of spans) assert(stageNames.includes(s.stage), 'Unknown stage ' + s.stage);

// ---- the shared file, laid out by stages.goose
const IDS = 128, COUNTERS = 32, SLOTS = 512, REALMS = 64, HEAD = 64, SLOT = (16 + 4 * IDS + COUNTERS) * 8;
const REALM = (8 + IDS + COUNTERS) * 8, REALM_AT = HEAD + SLOTS * SLOT;
const tmp = mkdtempSync(join(tmpdir(), 'ks-render-'));
const mapPath = join(tmp, 'ks-stages.bin');
let mapFd = openSync(mapPath, 'w+');
ftruncateSync(mapFd, REALM_AT + SLOTS * REALMS * REALM);
if (opt.shaping) writeSync(mapFd, Buffer.from([1]), 0, 1, 8);
let scale = 0, longest = 0;
function snapshot() {
  const head = Buffer.alloc(8);
  readSync(mapFd, head, 0, 8, 0);
  const n = Number(head.readBigUInt64LE(0));
  assert(n < SLOTS, 'Too many page processes for one run');
  const bytes = Buffer.alloc(n * SLOT);
  if (n) readSync(mapFd, bytes, 0, bytes.length, HEAD);
  const words = new BigUint64Array(bytes.buffer, bytes.byteOffset, bytes.length / 8);
  const slots = [];
  for (let i = 0; i < n; i++) {
    const w = words.subarray(i * SLOT / 8, (i + 1) * SLOT / 8);
    const at = k => Number(w[k]);
    const arr = (k, len) => Array.from(w.subarray(16 + k, 16 + k + len), Number);
    const ticks = Number(w[7] - w[5]);
    if (ticks > longest) { longest = ticks; scale = Number(w[8] - w[6]) / 1e6 / ticks; }
    slots.push({ pid: at(0), state: at(1), turns: at(2), base: at(3), lost: at(4), realms: at(9),
      self: arr(0, IDS), total: arr(IDS, IDS), calls: arr(2 * IDS, IDS), units: arr(3 * IDS, IDS), counters: arr(4 * IDS, COUNTERS) });
  }
  return slots;
}
// The documents of each process. Only needed once a phase is over.
function documents(slots) {
  slots.forEach((s, i) => {
    const bytes = Buffer.alloc(s.realms * REALM);
    if (s.realms) readSync(mapFd, bytes, 0, bytes.length, REALM_AT + i * REALMS * REALM);
    const w = new BigUint64Array(bytes.buffer, bytes.byteOffset, bytes.length / 8);
    s.docs = Array.from({ length: s.realms }, (_, r) => {
      const at = Array.from(w.subarray(r * REALM / 8, (r + 1) * REALM / 8), Number);
      return { context: at[0], self: at.slice(8, 8 + IDS), counters: at.slice(8 + IDS) };
    });
  });
  return slots;
}
const cpuMs = pid => { try { return Number(readFileSync(`/proc/${pid}/schedstat`, 'utf8').split(' ')[0]) / 1e6; } catch { return null; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const children = pid => { try { return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(' ').filter(Boolean).map(Number); } catch { return []; } };
// The host starts one factory, and the factory forks every page.
const pageCpu = () => new Map(children(host.pid).flatMap(children).map(pid => [pid, cpuMs(pid)]).filter(([, ms]) => ms != null));
// Quiet: in several looks every page waits for a command and used no CPU.
async function quiet() {
  let still = 0, slots, cpu, last = -1;
  for (let i = 0; i < 400 && still < 5; i++) {
    await sleep(2);
    slots = snapshot(); cpu = pageCpu();
    const sum = [...cpu.values()].reduce((a, b) => a + b, 0);
    still = sum !== last || slots.some(s => s.state === 2 && cpu.has(s.pid)) ? 0 : still + 1;
    last = sum;
  }
  return { slots: documents(slots), cpu, host: cpuMs(host.pid), busyAtEnd: still < 5 };
}
// For a page that never goes quiet: a moment between two of its turns. The
// kernel's count is only exact while a process sleeps.
async function pause() {
  for (let i = 0; ; i++) {
    const before = pageCpu(), slots = documents(snapshot()), cpu = pageCpu();
    const still = [...cpu].every(([pid, ms]) => before.get(pid) === ms) && !slots.some(s => s.state === 2 && cpu.has(s.pid));
    if (still || i > 200) return { slots, cpu, host: cpuMs(host.pid), at: performance.now(), busyAtEnd: !still };
    await sleep(1);
  }
}
function between(a, b) {
  const d = { stage: Object.fromEntries(stageNames.map(s => [s, 0])), fn: spans.map(() => ({ self: 0, total: 0, calls: 0, units: 0 })), counters: counterNames.map(() => 0), lost: 0, kernel: 0, gone: 0, docs: [], processes: [] };
  b.slots.forEach((s, i) => {
    const o = a.slots[i];
    const diff = (key, k) => s[key][k] - (o ? o[key][k] : 0);
    d.stage['command loop, other'] += (s.base - (o?.base ?? 0)) * scale;
    d.lost += s.lost - (o?.lost ?? 0);
    spans.forEach((f, k) => {
      const self = diff('self', k) * scale;
      d.stage[f.stage] += self;
      d.fn[k].self += self; d.fn[k].total += diff('total', k) * scale;
      d.fn[k].calls += diff('calls', k); d.fn[k].units += diff('units', k);
    });
    counterNames.forEach((_, k) => { d.counters[k] += diff('counters', k); });
    const work = x => x ? x.base + x.self.reduce((n, v) => n + v, 0) - x.self[0] : 0;
    if (!b.cpu.has(s.pid) && work(s) > work(o)) d.gone++;
    const ms = (work(s) - work(o)) * scale, kernel = b.cpu.has(s.pid) ? b.cpu.get(s.pid) - (a.cpu.get(s.pid) ?? 0) : null;
    if (ms || kernel) d.processes.push({ pid: s.pid, ms, kernel });
    s.docs.forEach((doc, r) => {
      const was = o?.docs[r], part = { pid: s.pid, context: doc.context, ms: 0, stage: {}, counters: doc.counters.map((v, k) => v - (was?.counters[k] ?? 0)) };
      spans.forEach((f, k) => {
        const self = (doc.self[k] - (was?.self[k] ?? 0)) * scale;
        if (self) { part.stage[f.stage] = (part.stage[f.stage] ?? 0) + self; part.ms += self; }
      });
      if (part.ms) d.docs.push(part);
    });
  });
  for (const [pid, ms] of b.cpu) d.kernel += ms - (a.cpu.get(pid) ?? 0);
  d.busy = stageNames.reduce((n, s) => s === 'idle' ? n : n + d.stage[s], 0);
  d.host = b.host - a.host;
  d.busyAtEnd = b.busyAtEnd;
  return d;
}

// ---- page server, so relative images and sheets load as they would
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
let server, url = target;
if (!/^(https?|data):/.test(target)) {
  const file = resolve(target), dir = dirname(file);
  server = createServer((req, res) => {
    const path = join(dir, normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    try { const body = readFileSync(path); res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/${encodeURIComponent(file.slice(dir.length + 1))}`;
}

const program = join(opt.build, 'ks-serve');
assert(existsSync(program), `No ${program}. Run: bash tools/perf/render/build.sh`);
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const ticker = spawn(join(opt.build, 'ks-ticker'), [mapPath], { stdio: 'ignore' });
for (const tick = Buffer.alloc(8); !tick.readBigUInt64LE(0);) { await new Promise(r => setTimeout(r, 2)); readSync(mapFd, tick, 0, 8, 16); }
const host = spawn(program, ['--port', '0', '--assets', join(opt.build, 'assets'), '--engine', join(opt.build, 'ks-engine')], { env: { ...process.env, TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'] });
const stop = () => { host.kill(); ticker.kill(); server?.close(); try { closeSync(mapFd); } catch {} rmSync(tmp, { recursive: true, force: true }); };
process.on('exit', stop);
const endpoint = await new Promise((done, fail) => {
  let text = '';
  const read = d => { text += d; const m = /ws:\/\/\S+(?=\s)/.exec(text); if (m) done(m[0]); };
  host.stdout.on('data', read); host.stderr.on('data', read);
  host.on('exit', () => fail(new Error('Browser exited: ' + text)));
  setTimeout(() => fail(new Error('No endpoint: ' + text)), 15000).unref();
});
const browser = await chromium.connectOverCDP(endpoint);

// What a capture is called in the report: the first, one of the unchanged page, one after a change.
const names = pdf ? ['pdf', 'same pdf', 'change pdf'] : casting ? ['cast start', null, 'cast next'] : ['shot', 'same shot', 'change shot'];
const phases = span ? ['load', 'no capture', 'screencast'] : ['load', names[0], names[1], 'change', names[2]].filter(Boolean);
const samples = Object.fromEntries(phases.map(p => [p, []]));
let info;
async function step(name, keep, act, rest = quiet) {
  const a = await rest();
  const start = performance.now();
  const value = await act();
  const wall = performance.now() - start;
  const b = await rest(), d = between(a, b);
  d.wall = wall;
  if (rest === pause) {
    d.span = b.at - a.at;
    d.shown = Math.max(0, ...d.docs.map(x => x.counters[counterNames.indexOf('frames shown')]));
    d.per = d.shown || 1;
  }
  if (keep) samples[name].push(d);
  return value;
}
// Format, width and height of a capture; for a PDF, its number of pages.
function look(base64) {
  const b = Buffer.from(base64, 'base64'), size = (format, w, h) => ({ format, size: [w, h], bytes: b.length });
  if (b[0] === 0x89) return size('PNG', b.readUInt32BE(16), b.readUInt32BE(20));
  if (b.toString('latin1', 0, 4) === '%PDF') return { format: 'PDF', size: null, bytes: b.length, pages: b.toString('latin1').match(/\/Type\/Page\/Parent/g)?.length ?? 0 };
  if (b.toString('latin1', 0, 4) === 'RIFF') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8L') { const v = b.readUInt32LE(21); return size('WebP, lossless', (v & 16383) + 1, (v >>> 14 & 16383) + 1); }
    if (kind === 'VP8X') return size('WebP', b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
    return size('WebP', b.readUInt16LE(26) & 16383, b.readUInt16LE(28) & 16383);
  }
  for (let i = 2; i < b.length; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] >= 0xC0 && b[i + 1] <= 0xC2) return size('JPEG', b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
  throw new Error('Unknown picture');
}
// A viewer that holds each picture until it is asked for the next one.
function screencast(cdp) {
  const got = []; let wake, held = null;
  cdp.on('Page.screencastFrame', f => { got.push(f); wake?.(); });
  const ack = () => { if (held !== null) cdp.send('Page.screencastFrameAck', { sessionId: held }).catch(() => {}); held = null; };
  return {
    start: () => cdp.send('Page.startScreencast', { format: opt.as === 'cast-png' ? 'png' : 'jpeg', ...quality }),
    async next(limit = 2000) {
      ack();
      if (!got.length) await new Promise(done => { wake = done; setTimeout(done, limit).unref(); });
      wake = null;
      const f = got.shift();
      if (f) held = f.sessionId;
      return f;
    },
  };
}
const quality = opt.quality && { quality: Number(opt.quality) };
const body = change && `(i => { ${change}\n})`;
for (let run = -1; run < runs; run++) {            // run -1 warms the host
  const page = await browser.newPage({ viewport: { width, height } });
  const cdp = await page.context().newCDPSession(page);
  const contexts = new Map();
  cdp.on('Runtime.executionContextCreated', ({ context: c }) => contexts.set(c.id, c.auxData?.frameId));
  await cdp.send('Runtime.enable');
  const keep = run >= 0;
  const evaluate = async expression => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert(!r.exceptionDetails, 'Script threw: ' + (r.exceptionDetails?.exception?.description ?? ''));
    return r.result.value;
  };
  let area = null, first, last;
  const cast = screencast(cdp);
  const shoot = async () => {
    if (casting) return cast.next();
    if (pdf) return cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
    // Asking where the element is belongs to the capture, as clients do it.
    if (opt.clip) area = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(opt.clip)}).getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }; })()`);
    return cdp.send('Page.captureScreenshot', { format: opt.as, ...quality, ...(area && { captureBeyondViewport: true, clip: { x: 0, y: 0, ...area, scale: 1 } }) });
  };
  await step('load', keep, () => page.goto(url, { waitUntil: 'load' }), span ? pause : quiet);
  if (span) {
    await sleep(200);
    await step('no capture', keep, () => sleep(span), pause);
    let sent = 0;
    await cast.start();
    first = await cast.next();
    assert(first, 'The screencast sent no picture');
    await step('screencast', keep, async () => {
      const end = performance.now() + span;
      for (let left; (left = end - performance.now()) > 0;) if (await cast.next(left)) sent++;
    }, pause);
    await cdp.send('Page.stopScreencast');
    if (keep) samples.screencast.at(-1).sent = sent;
  } else {
    first = await step(names[0], keep, async () => {
      // Asking for the size lays the page out, so it belongs to the first shot.
      if (opt.full) { const { width, height } = (await cdp.send('Page.getLayoutMetrics')).cssContentSize; area = { width, height }; }
      if (casting) await cast.start();
      return shoot();
    });
    assert(first, 'The screencast sent no picture');
    if (names[1]) await step(names[1], keep, shoot);
    for (let i = 0; i < updates; i++) {
      await step('change', keep, () => evaluate(`${body}(${i})`));
      last = await step(names[2], keep, shoot);
    }
  }
  if (keep) {
    // Name the documents after the frames that hold them.
    const list = [], walk = t => { list.push(t.frame); t.childFrames?.forEach(walk); };
    walk((await cdp.send('Page.getFrameTree')).frameTree);
    for (const d of phases.map(p => samples[p]).flat()) for (const x of d.docs) if (x.frame === undefined) {
      x.frame = list.findIndex(f => f.id === contexts.get(x.context));
      x.url = list[x.frame]?.url ?? 'a document that is gone';
      x.ownProcess = x.pid !== d.docs.find(y => y.context && contexts.get(y.context) === list[0].id)?.pid;
    }
  }
  if (run === runs - 1) {
    info = { elements: await page.evaluate(() => document.querySelectorAll('*').length), ...look(first.data), changed: updates ? !!last && last.data !== first.data : null };
    if (opt.png) {
      const end = info.format.slice(0, 4).toLowerCase();
      writeFileSync(`${opt.png}-first.${end}`, Buffer.from(first.data, 'base64'));
      if (last) writeFileSync(`${opt.png}-last.${end}`, Buffer.from(last.data, 'base64'));
    }
  }
  await page.close();
}
await browser.close();

// Medians of single stages do not add up. Show the whole sample whose engine
// time is the median, and the range next to it.
const per = d => d.per ?? 1;                        // with --span, the page frames it is divided by
const pick = list => [...list].sort((a, b) => a.busy / per(a) - b.busy / per(b) || a.kernel - b.kernel)[list.length >> 1];
const shown = phases.filter(p => samples[p].length);
const chosen = Object.fromEntries(shown.map(p => [p, pick(samples[p])]));
const instrumented = Object.values(chosen).some(c => c.busy > 0);
const px = info.size ? info.size[0] * info.size[1] : 0;
const work = d => {
  const fn = name => d.fn[spans.findIndex(s => s.name === name)];
  const count = name => d.counters[counterNames.indexOf(name)];
  return {
    'elements restyled': count('elements restyled') + count('restyled by animation shortcut'),
    'style passes (partial)': [fn('style_all').calls, count('partial style passes')],
    'selector steps tried': count('selector steps tried'),
    'layout passes': fn('layout_pass').calls,
    'boxes built': count('boxes built'),
    'boxes laid out (asked)': [fn('lay_new').calls, count('box layouts asked')],
    // Plain text is measured where it is collected, the rest by *_width.
    'text runs measured (chars)': ['calls', 'units'].map(k => ['inl_text', 'text_width', 'mixed_width'].reduce((n, f) => n + fn(f)[k], 0)),
    'display items painted': count('display items painted'),
    'glyph runs painted (chars)': [fn('draw_glyph_run').calls, fn('draw_glyph_run').units],
    // Pages with flat runs are painted while they are encoded, and count in both.
    // The stream encoder has no bands: it writes the whole picture.
    'pixels repainted': count('pixels cleared') + count('pixels in repainted regions') + fn('encode_span_band').units,
    'pixels encoded': fn('jpeg_encode').units + (fn('vp8_write').units || fn('webp_encode').units) + fn('encode_span_band').units + fn('encode_fb_band').units + fn('encode_fb_band_tiled').units ||
      (fn('png_deflate').calls && !fn('png_bands').calls ? px : 0),
    'images decoded': fn('image_decode_frame').calls,
    'glyphs shaped (--shaping)': fn('next_glyph').calls,
    'PDF pages': fn('pdf_document').units,
    'PDF text runs (chars)': [fn('pdf_text').calls, fn('pdf_text').units],
    'chars drawn as outlines': fn('pdf_letters').units,
    'PDF pictures drawn': fn('pdf_image_tile').calls,
  };
};

// Time by document, then by process. The rest is work for no single document:
// reading commands, collecting garbage.
function printFrames(row, ms) {
  const frames = new Map(), processes = new Map(), share = (p, v) => v ? ms(v / per(chosen[p])) : '.';
  for (const p of shown) for (const x of chosen[p].docs) {
    // The chosen samples are of different runs, so processes go by what they hold.
    const f = frames.get(x.frame) ?? { ...x, in: {} };
    f.in[p] = (f.in[p] ?? 0) + x.ms;
    f.stage = Object.fromEntries(stageNames.map(s => [s, { ...f.stage?.[s], ...(x.stage[s] && { [p]: x.stage[s] }) }]));
    frames.set(x.frame, f);
    const key = x.ownProcess ? 'process of frame ' + x.frame : 'process of the page', q = processes.get(key) ?? {};
    if (!q[p]) { q[p] = chosen[p].processes.find(y => y.pid === x.pid); processes.set(key, q); }
  }
  const list = [...frames.values()].sort((a, b) => (a.frame < 0) - (b.frame < 0) || a.frame - b.frame);
  console.log('\nTime by frame, ms');
  row('', shown);
  for (const f of list) {
    row(f.frame < 0 ? 'gone' : `frame ${f.frame}${f.ownProcess ? ', own process' : ''}`, shown.map(p => share(p, f.in[p])));
    if (opt.frames) for (const s of stageNames) if (shown.some(p => (f.stage[s][p] ?? 0) / per(chosen[p]) >= 0.005)) row('    ' + s, shown.map(p => share(p, f.stage[s][p])));
  }
  row('for no single frame', shown.map(p => share(p, chosen[p].busy - chosen[p].docs.reduce((n, x) => n + x.ms, 0))));
  for (const [key, q] of processes) {
    row(key, shown.map(p => share(p, q[p]?.ms)));
    row('  check: its CPU by kernel', shown.map(p => share(p, q[p]?.kernel)));
  }
  for (const f of list) console.log(`  ${f.frame < 0 ? 'gone' : 'frame ' + f.frame}: ${f.url.slice(0, 100)}`);
}

if (opt.json) {
  const strip = d => ({ wallMs: d.wall, ...(d.per && { spanMs: d.span, framesShown: d.shown, picturesSent: d.sent }), engineMs: d.busy, kernelCpuMs: d.kernel, hostCpuMs: d.host, stages: Object.fromEntries(Object.entries(d.stage).filter(([s, v]) => v && s !== 'idle')), work: work(d), processes: d.processes, documents: d.docs.map(({ counters, ...x }) => x), functions: spans.map((s, k) => ({ ...s, ...d.fn[k] })).filter(f => f.calls) });
  console.log(JSON.stringify({ page: target, runs, updates, viewport: [width, height], ...info, phases: Object.fromEntries(shown.map(p => [p, { median: strip(chosen[p]), engineMs: samples[p].map(d => d.busy), kernelCpuMs: samples[p].map(d => d.kernel), wallMs: samples[p].map(d => d.wall) }])) }, null, 1));
} else {
  const ms = v => v >= 99.95 ? v.toFixed(0) : v.toFixed(span ? 3 : 2);
  const small = span ? 0.0005 : 0.005;
  const row = (label, cells, w = 12) => console.log('  ' + label.padEnd(30) + cells.map(c => String(c).padStart(w)).join(''));
  const range = (p, key) => { const v = samples[p].map(d => d[key] / per(d)); return ms(Math.min(...v)) + '-' + ms(Math.max(...v)); };
  console.log(`${target}  ${info.elements} elements, ${opt.clip ? opt.clip + ' as ' : ''}${casting || span ? 'screencast ' : ''}${info.format} ${info.size ? info.size.join('x') : info.pages + ' pages'} (${info.bytes} bytes), ${runs} pages${updates ? `, ${updates} changes each` : ''}`);
  if (info.changed === false) console.log('  NOTE: the last picture equals the first. The change drew nothing new.');
  console.log(span ? `\nTime for each frame that the page showed in ${span} ms, ms (load: all of it)` : '\nTime, ms (the sample with the median engine time)');
  row('', shown);
  const cost = (p, s) => chosen[p].stage[s] / per(chosen[p]);
  if (instrumented) {
    let group;
    for (const s of stageNames) {
      if (s === 'idle' || shown.every(p => cost(p, s) < small)) continue;
      if (groupOf[s] !== group) { group = groupOf[s]; row(group.toUpperCase(), shown.map(p => ms(stageNames.reduce((n, x) => n + (groupOf[x] === group ? cost(p, x) : 0), 0)))); }
      row('  ' + s, shown.map(p => cost(p, s) < small ? '.' : ms(cost(p, s))));
    }
    row('ENGINE, sum of stages', shown.map(p => ms(chosen[p].busy / per(chosen[p]))));
    row('  range over samples', shown.map(p => range(p, 'busy')));
    row('check: engine CPU by kernel', shown.map(p => ms(chosen[p].kernel / per(chosen[p])) + (chosen[p].gone ? '*' : '')));
  } else {
    console.log('  (not an instrumented build: no stages)');
    row('engine CPU by kernel', shown.map(p => ms(chosen[p].kernel / per(chosen[p]))));
  }
  row('host process CPU', shown.map(p => ms(chosen[p].host / per(chosen[p]))));
  if (span) {
    row('frames shown', shown.map(p => chosen[p].shown));
    row('  in one second', shown.map(p => p === 'load' ? '' : (chosen[p].shown / chosen[p].span * 1000).toFixed(1)));
    row('pictures sent', shown.map(p => chosen[p].sent ?? ''));
    row('engine CPU in use', shown.map(p => p === 'load' ? '' : (100 * chosen[p].kernel / chosen[p].span).toFixed(1) + '%'));
    if (instrumented && shown.some(p => p !== 'load' && !chosen[p].shown)) console.log('  NOTE: the page showed no frame, so the times are for the whole span.');
  } else row('client wall time', shown.map(p => { const v = samples[p].map(d => d.wall).sort((a, b) => a - b); return ms(v[v.length >> 1]); }));
  if (Object.values(samples).flat().some(d => d.gone)) console.log('  * a page process ended in this phase, so its last CPU time is missing');
  if (Object.values(samples).flat().some(d => d.busyAtEnd)) console.log('  NOTE: the page never went quiet. Phases include its own timers or animation. ' + (span ? '' : 'Try --span 1000.'));
  if (instrumented && shown.some(p => new Set(chosen[p].docs.map(x => x.frame)).size > 1)) printFrames(row, ms);
  if (instrumented) {
    console.log(span ? '\nWork in the same samples, all frames together' : '\nWork in the same samples');
    row('', shown);
    const w = Object.fromEntries(shown.map(p => [p, work(chosen[p])]));
    const cell = v => Array.isArray(v) ? `${v[0]} (${v[1]})` : v;
    for (const k of Object.keys(w.load)) if (shown.some(p => [w[p][k]].flat().some(Boolean))) row(k, shown.map(p => cell(w[p][k])), 16);
    if (updates && !casting) {
      const sum = (k, ...ps) => ps.reduce((n, p) => n + [w[p][k]].flat()[0], 0);
      const line = (what, k, whole, of) => { const n = sum(k, 'change', names[2]); console.log(`  ${what.padEnd(12)} ${n} of ${whole} ${of} (${whole ? Math.round(100 * n / whole) : 0}%)`); };
      console.log('\nOne change redoes');
      line('style', 'elements restyled', info.elements, 'elements');
      line('box tree', 'boxes built', sum('boxes built', 'load', names[0]), 'boxes built by the first render');
      line('layout', 'boxes laid out (asked)', sum('boxes laid out (asked)', 'load', names[0]), 'box layouts in the first render');
      if (px) line('pixels', 'pixels encoded', px, 'pixels in the picture');
      if (pdf) line('pages', 'PDF pages', info.pages, 'pages written');
    }
  }
  if (opt.functions && instrumented) for (const p of shown) {
    console.log(`\n${p}: function, stage, calls, self ms, total ms`);
    for (const f of spans.map((s, k) => ({ ...s, ...chosen[p].fn[k] })).filter(f => f.self >= 0.01 && f.stage !== 'idle').sort((a, b) => b.self - a.self).slice(0, 15))
      console.log('  ' + f.name.padEnd(26) + f.stage.padEnd(22) + String(f.calls).padStart(8) + ms(f.self).padStart(10) + ms(f.total).padStart(10));
  }
}
process.exit(0);
