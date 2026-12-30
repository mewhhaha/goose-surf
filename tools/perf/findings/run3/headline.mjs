// The main cases of the third run in about 15 seconds, as one line of JSON (ms, medians).
//   BUILD=dir node tools/perf/findings/run3/headline.mjs [--chromium] [CASE...]
import { createServer } from 'node:http';
import { open } from '../all-2/lib.mjs';
const bytes = Buffer.alloc(16 << 20, 'abcdefgh');
const server = createServer((q, r) => {
  if (q.url === '/big') { r.end(bytes); return; }
  r.setHeader('content-type', 'text/html');
  r.end(q.url === '/frame' ? '<script>onmessage=e=>parent.postMessage(e.data,"*")</script>' : '<!doctype html><body>');
}).listen(0, '127.0.0.1');
await new Promise(done => server.on('listening', done));
const url = `http://localhost:${server.address().port}/`;
const cases = {
  'messages to a frame and back, 4,000': async () => {
    const f = document.createElement('iframe'); f.src = '/frame'; document.body.append(f); await new Promise(d => f.onload = d);
    const t = performance.now(); let n = 0;
    await new Promise(d => { onmessage = () => { if (++n === 4000) d(); }; for (let i = 0; i < 4000; i++) f.contentWindow.postMessage({ i }, '*'); });
    return performance.now() - t;
  },
  'named images in a form, 2,000': () => {
    const f = document.createElement('form'); document.body.append(f); const t = performance.now();
    for (let i = 0; i < 2000; i++) { const m = document.createElement('img'); m.name = 'n' + i % 7; f.append(m); f[m.name]; }
    return performance.now() - t;
  },
  'a text change beside a container query': () => {
    document.body.innerHTML = '<style>.c{container-type:inline-size}@container (min-width:1px){.c p{color:red}}</style><div class=c><p>a</div>' + '<div>row <b>b</b></div>'.repeat(2000);
    document.body.offsetHeight; const b = document.querySelectorAll('b')[900].firstChild, t = performance.now();
    for (let i = 0; i < 20; i++) { b.data = 'x' + i; document.body.offsetHeight; }
    return (performance.now() - t) / 20;
  },
  'one table cell of 2,000 rows': () => {
    document.body.innerHTML = '<table>' + '<tr><td>a<td>b<td>c'.repeat(2000) + '</table>';
    document.body.offsetHeight; const c = document.querySelectorAll('td')[3000], t = performance.now();
    for (let i = 0; i < 10; i++) { c.textContent = 'x' + i % 3; document.body.offsetHeight; }
    return (performance.now() - t) / 10;
  },
  'theme switch, 1,000 transitions': () => {
    document.body.innerHTML = '<style>p{transition:color .2s,background-color .2s}.d p{color:#fff;background:#111}</style>' + '<p>a</p>'.repeat(1000);
    document.body.offsetHeight; const t = performance.now();
    for (let i = 0; i < 4; i++) { document.body.className = i % 2 ? '' : 'd'; getComputedStyle(document.body.lastChild).color; document.body.offsetHeight; }
    return performance.now() - t;
  },
  'positions of 400 SVG letters': () => {
    document.body.innerHTML = `<svg width=2000><text y=20>${'a'.repeat(400)}</text></svg>`;
    const x = document.querySelector('text'), t = performance.now(); for (let i = 0; i < 400; i++) x.getStartPositionOfChar(i).x;
    return performance.now() - t;
  },
  'canvas, 2,000 thin lines': () => {
    const c = document.createElement('canvas'); c.width = c.height = 600; const x = c.getContext('2d'), t = performance.now();
    for (let i = 0; i < 2000; i++) { x.beginPath(); x.moveTo(i % 600, 0); x.lineTo(600 - i % 600, 600); x.stroke(); }
    x.getImageData(0, 0, 1, 1); return performance.now() - t;
  },
  'fetch 16 MB': async () => { const t = performance.now(); (await (await fetch('/big')).arrayBuffer()).byteLength; return performance.now() - t; },
  'AES-GCM of 4 MB': async () => {
    const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']), t = performance.now();
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, k, new Uint8Array(4 << 20)); return performance.now() - t;
  },
  'SHA-256 of 16 MB': async () => { const t = performance.now(); await crypto.subtle.digest('SHA-256', new Uint8Array(16 << 20)); return performance.now() - t; },
  'JSON of 12 MB, read': () => {
    const s = JSON.stringify(Array.from({ length: 100000 }, (_, i) => ({ id: i, name: 'name ' + i, tags: ['a', 'b'], pos: { x: i / 2, y: null }, text: 'some more text here' })));
    const t = performance.now(); JSON.parse(s); return performance.now() - t;
  },
  'JSON of 12 MB, write': () => {
    const a = Array.from({ length: 100000 }, (_, i) => ({ id: i, name: 'name ' + i, tags: ['a', 'b'], pos: { x: i / 2, y: null }, text: 'some more text here' }));
    const t = performance.now(); JSON.stringify(a); return performance.now() - t;
  },
  'sort 500 names, 20 times': () => {
    const a = Array.from({ length: 500 }, (_, i) => ({ n: 'name ' + i * 48271 % 65537 })), t = performance.now();
    for (let i = 0; i < 20; i++) [...a].sort((x, y) => x.n < y.n ? -1 : x.n > y.n ? 1 : 0); return performance.now() - t;
  },
  'classList.contains, 100,000': () => { const d = document.createElement('div'); d.className = 'a b'; let n = 0; const t = performance.now(); for (let i = 0; i < 1e5; i++) n += d.classList.contains('b'); return performance.now() - t; },
  'Web Audio, 2 s': async () => {
    const c = new OfflineAudioContext(2, 88200, 44100), g = c.createGain(), f = c.createBiquadFilter(); g.connect(f).connect(c.destination);
    for (let i = 0; i < 8; i++) { const o = c.createOscillator(); o.frequency.value = 200 + i * 50; o.connect(g); o.start(); }
    const t = performance.now(); await c.startRendering(); return performance.now() - t;
  },
};
const only = process.argv.slice(2).filter(a => !a.startsWith('--')), { context, close } = await open(), out = {};
for (const [name, f] of Object.entries(cases)) {
  if (only.length && !only.some(o => name.includes(o))) continue;
  const times = [];
  for (let i = 0, start = Date.now(); i < 5 && (i < 1 || Date.now() - start < 1500); i++) {
    const page = await context.newPage(); await page.goto(url);
    try { times.push(await page.evaluate(f)); } catch (e) { times.push(NaN); console.error(name, e.message.split('\n')[0]); }
    await page.close();
  }
  out[name] = +times.sort((a, b) => a - b)[times.length >> 1].toFixed(2);
}
console.log(JSON.stringify(out));
await close(); process.exit();
