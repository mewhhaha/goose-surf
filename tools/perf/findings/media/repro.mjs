// Shows the findings of this folder in the ordinary build, next to Chromium.
//   node tools/perf/findings/media/repro.mjs                    list the cases
//   node tools/perf/findings/media/repro.mjs svg-files          one case, median of 5 fresh pages
//   node tools/perf/findings/media/repro.mjs svg-files --sizes  three sizes
// BUILD=dir picks another build than out/, CHROMIUM=path another Chromium ('' to leave it out), RUNS=n.
// All pictures and sounds are generated here. PACKAGES=dir is a node_modules folder with
// @fontsource/noto-sans-jp, @fontsource-variable/noto-sans-sc and material-symbols for the font cases.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const build = resolve(process.env.BUILD ?? join(root, 'out')), chrome = process.env.CHROMIUM ?? '/opt/pw-browsers/chromium';
const packages = process.env.PACKAGES && resolve(process.env.PACKAGES), runs = +(process.env.RUNS ?? 5);
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const random = seed => () => { seed = Math.imul(seed, 1103515245) + 12345 | 0; return (seed >>> 16) / 65536; };

// An illustration of `shapes` filled curves, about 100 bytes each.
const drawing = (shapes, seed = 1) => {
  const r = random(seed), n = k => (r() * k).toFixed(1);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400">${many(shapes, () =>
    `<path d="M${n(600)} ${n(400)}c${n(60)} ${n(60)} 20 -40 50 -10s-30 60 -60 20z" fill="#${(r() * 0xffffff | 0).toString(16).padStart(6, '0')}"/>`)}</svg>`;
};
const chunk = (type, data) => {
  const head = Buffer.alloc(8), tail = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]);
  head.writeUInt32BE(data.length); head.write(type, 4, 'latin1'); tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, data, tail]);
};
// Smooth colours with a little noise, as in a photo.
const png = side => {
  const row = side * 3 + 1, raw = Buffer.alloc(row * side), r = random(7), head = Buffer.alloc(13);
  for (let y = 0; y < side; y++) {
    raw[y * row] = 1; let a = 0, b = 0, c = 0;
    for (let x = 0; x < side; x++) {
      const at = y * row + 1 + x * 3, f = v => 128 + 100 * Math.sin(v) + r() * 6 | 0, p = f(x / 90), q = f(y / 70), s = f((x + y) / 120);
      raw[at] = p - a; raw[at + 1] = q - b; raw[at + 2] = s - c; a = p; b = q; c = s;
    }
  }
  head.writeUInt32BE(side); head.writeUInt32BE(side, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};
const wav = seconds => {
  const n = seconds * 44100, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(44100, 24); b.writeUInt32LE(88200, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(9000 * Math.sin(i / 16) | 0, 44 + i * 2);
  return b;
};
const made = {}, once_ = (key, f) => made[key] ??= f();
const chinese = n => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(0x4e00 + i * 7919 % 20000); return s; };
const canvas = '<canvas id=c width=1200 height=700></canvas><script>const x = c.getContext("2d"), done = () => x.getImageData(0, 0, 1, 1);</script>';
const inPage = f => async (page, n) => page.evaluate(`(async n => { ${f.includes('done') ? 'done();' : ''} const t = performance.now(); ${f}; return performance.now() - t; })(${n})`);
const load = wait => async (page, n, go) => { const t = performance.now(); await go(); if (wait) await page.evaluate(wait); return performance.now() - t; };
// A small box changes in a corner; the rest of the page stays as it is.
const shot = async page => {
  const client = await page.context().newCDPSession(page), take = () => client.send('Page.captureScreenshot');
  await take();
  const times = [];
  for (let i = 0; i < 3; i++) {
    await page.evaluate(i => { document.getElementById('m').style.background = i % 2 ? '#123' : '#321'; }, i);
    const t = performance.now(); await take(); times.push(performance.now() - t);
  }
  return times.sort((a, b) => a - b)[1];
};
const pdf = async page => { const t = performance.now(), b = await page.pdf({ printBackground: true }); return [performance.now() - t, `${b.length >> 10} KB`]; };
const face = (file, family = 'F') => `<style>@font-face{font-family:${family};src:url(/packages/${file})}</style>`;

const cases = {
  // Not a time: says whether a static field sees a static method that is written after it.
  'static-order': { sizes: [1], pick: 0, page: () => ' ', run: async page => [0, await page.evaluate('class A { static x = typeof this.f; static f() {} } A.x === "function" ? "right" : "WRONG: the method is missing"')] },
  'svg-files': { sizes: [50, 100, 200, 400], pick: 2, page: n => many(12, i => `<img src="/drawing?${n},${i}" width=280 height=186>`), load: load() },
  'svg-files-shot': { sizes: [100, 200, 400], pick: 1, page: n => `<div id=m style="height:20px;width:20px"></div>` + many(12, i => `<img src="/drawing?${n},${i}" width=280 height=186>`), run: shot },
  'svg-inline-load': { sizes: [100, 200, 400], pick: 1, page: n => many(12, i => drawing(n, i)), load: load() },
  'svg-inline-shot': { sizes: [100, 200, 400], pick: 1, page: n => `<div id=m style="height:20px;width:20px"></div>` + many(12, i => drawing(n, i).replace('width="600" height="400"', 'width=280 height=186')), run: shot },
  'canvas-lines': { sizes: [50, 100, 200], pick: 1, page: () => canvas, run: inPage('for (let i = 0; i < n; i++) { x.beginPath(); x.moveTo(i * 5, 0); x.lineTo(1200 - i * 5, 700); x.stroke(); } done()') },
  'canvas-line-chart': { sizes: [5, 10, 20], pick: 1, page: () => canvas, run: inPage('for (let s = 0; s < n; s++) { x.beginPath(); for (let i = 0; i < 200; i++) x.lineTo(i * 6, 350 + 300 * Math.sin(i / 20 + s)); x.stroke(); } done()') },
  'canvas-shapes': { sizes: [500, 1000, 2000], pick: 1, page: () => canvas, run: inPage('for (let i = 0; i < n; i++) { x.fillStyle = i % 2 ? "#c33" : "#33c"; x.beginPath(); const a = i * 37 % 1100, b = i * 53 % 600; x.moveTo(a, b); x.lineTo(a + 60, b + 10); x.lineTo(a + 50, b + 50); x.lineTo(a - 10, b + 40); x.fill(); } done()') },
  'canvas-turned-image': { sizes: [100, 200, 400], pick: 1, page: () => canvas, run: inPage('const s = document.createElement("canvas"); s.width = 100; s.height = 60; const y = s.getContext("2d"); y.fillStyle = "#c33"; y.fillRect(5, 5, 90, 50); for (let i = 0; i < n; i++) { x.setTransform(Math.cos(.17), Math.sin(.17), -Math.sin(.17), Math.cos(.17), i * 37 % 1100, i * 53 % 600); x.drawImage(s, 0, 0); } done()') },
  'wav-decode': { sizes: [5, 10, 20], pick: 1, page: () => ' ', run: inPage('const b = await (await fetch("/wav?" + n)).arrayBuffer(); await new OfflineAudioContext(1, 1, 44100).decodeAudioData(b)') },
  'dataview': { sizes: [25000, 50000, 100000], pick: 1, page: () => ' ', run: inPage('const v = new DataView(new ArrayBuffer(n * 2)); let s = 0; for (let i = 0; i < n; i++) { v.setInt16(i * 2, i, true); s += v.getInt16(i * 2, true); } if (!s) throw 0') },
  'typed-array': { sizes: [25000, 50000, 100000], pick: 1, page: () => ' ', run: inPage('const v = new Int16Array(n); let s = 0; for (let i = 0; i < n; i++) { v[i] = i; s += v[i]; } if (!s) throw 0') },
  'audio-render': { sizes: [1, 2, 4], pick: 1, page: () => ' ', run: inPage('const a = new OfflineAudioContext(2, 44100 * n, 44100); for (let i = 0; i < 8; i++) { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = 200 + i * 50; g.gain.value = .1; o.connect(g).connect(a.destination); o.start(); } await a.startRendering()') },
  'png-load': { sizes: [500, 1000, 2000], pick: 1, page: n => `<img src="/png?${n}" width=400>`, load: load() },
  'svg-noise': { sizes: [150, 300, 600], pick: 1, page: n => `<div id=m style="height:20px;width:20px"></div><svg width=${n} height=${n}><filter id=f><feTurbulence type=fractalNoise baseFrequency=.8 numOctaves=4 /></filter><rect width=${n} height=${n} filter=url(#f) /></svg>`, run: shot },
  'font-cjk': { sizes: [1], pick: 0, packages: 1, page: () => face('@fontsource/noto-sans-jp/files/noto-sans-jp-japanese-400-normal.woff2') + `<p style="font:16px F">${chinese(1500)}`, load: load('document.body.offsetHeight; document.fonts.ready.then(() => 0)') },
  'font-icons': { sizes: [1], pick: 0, packages: 1, page: () => face('material-symbols/material-symbols-outlined.woff2') + '<p style="font:24px F">home settings', load: load('document.body.offsetHeight; document.fonts.ready.then(() => 0)') },
  'font-subsets': { sizes: [375, 750, 1500], pick: 2, packages: 1, page: n => `<link rel=stylesheet href="/packages/@fontsource-variable/noto-sans-sc/index.css"><p style="font:16px 'Noto Sans SC Variable'">${chinese(n)}`, load: load('document.body.offsetHeight; document.fonts.ready.then(() => 0)') },
  'pdf-cjk': { sizes: [100, 400, 1600], pick: 1, packages: 1, page: n => face('@fontsource/noto-sans-jp/files/noto-sans-jp-japanese-400-normal.woff2') + `<p style="font:16px F">${chinese(n)}`, before: 'document.body.offsetHeight; document.fonts.ready.then(() => 0)', run: pdf },
  'pdf-photos': { sizes: [2, 4, 8], pick: 1, page: n => many(n, i => `<p><img src="/png?${600 + i}" width=600>`), run: pdf },
};

const args = process.argv.slice(2), names = args.filter(a => !a.startsWith('--'));
if (!names.length) { console.log(Object.keys(cases).join('\n')); process.exit(); }
for (const n of names) if (!cases[n]) { console.error(`No case ${n}`); process.exit(2); }
const server = createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), v = u.search.slice(1).split(',').map(Number), send = (type, body) => { r.setHeader('content-type', type); r.end(body); };
  if (u.pathname === '/drawing') return send('image/svg+xml', once_(u.search, () => drawing(v[0], v[1])));
  if (u.pathname === '/png') return send('image/png', once_('png' + v[0], () => png(v[0])));
  if (u.pathname === '/wav') return send('audio/wav', once_('wav' + v[0], () => wav(v[0])));
  if (u.pathname.startsWith('/packages/') && packages) {
    const f = join(packages, u.pathname.slice(10));
    if (f.startsWith(packages) && existsSync(f)) return send(f.endsWith('.css') ? 'text/css' : 'font/woff2', readFileSync(f));
  }
  const c = cases[u.pathname.slice(1)];
  if (!c) { r.statusCode = 404; return r.end(); }
  send('text/html; charset=utf-8', once_(q.url, () => `<!doctype html><meta charset=utf-8><style>body{margin:0}</style>${c.page(v[0])}`));
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/`, median = l => l.toSorted((a, b) => a - b)[l.length >> 1];
async function goose() {
  const child = spawn(join(build, 'ks-serve'), ['--port', '0', '--assets', join(build, 'assets'), '--engine', join(build, 'ks-engine')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise((done, failed) => {
    let text = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) done(m[0]); });
    child.once('exit', code => failed(Error(`ks-serve ended with ${code}: ${text}`)));
  });
  return { browser: await chromium.connectOverCDP(url), stop: () => child.kill() };
}
async function measure({ browser, stop }, who) {
  const out = {};
  for (const name of names) for (const n of args.includes('--sizes') ? cases[name].sizes : [cases[name].sizes[cases[name].pick]]) {
    const c = cases[name], times = []; let note = '';
    if (c.packages && !packages) { console.error(`${name} needs PACKAGES`); process.exit(2); }
    for (let i = 0; i < runs; i++) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await context.newPage();
      const go = () => page.goto(`${base}${name}?${n}`);
      let t;
      if (c.load) t = await c.load(page, n, go);
      else { await go(); if (c.before) await page.evaluate(c.before); t = await c.run(page, n); }
      if (Array.isArray(t)) [t, note] = t;
      if (process.env.SHOTS && !i) writeFileSync(join(process.env.SHOTS, `${name}-${n}-${who}.png`), await page.screenshot());
      times.push(t); await context.close();
    }
    out[`${name} ${n}`] = `${median(times).toFixed(1)} ms${note && `, ${note}`}`;
  }
  await stop();
  return out;
}
const g = await measure(await goose(), 'goose');
let k = {};
if (chrome) { const b = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] }); k = await measure({ browser: b, stop: () => b.close() }, 'chromium'); }
for (const name in g) console.log(`${name.padEnd(28)} Goose Surf ${g[name].padEnd(24)} Chromium ${k[name] ?? '-'}`);
server.close();
process.exit();
