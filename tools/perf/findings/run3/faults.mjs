// The faults of OPEN.md that a small page can show. Each runs in a page and a browser of its own.
//   node tools/perf/findings/run3/faults.mjs [CASE...] [--chromium]
import { createServer } from 'node:http';
import { open } from '../all-2/lib.mjs';
const only = process.argv.slice(2).filter(a => !a.startsWith('--')), beacons = [];
const server = createServer((q, r) => { if (q.method === 'POST') beacons.push(q.url); r.setHeader('content-type', q.url.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); r.end(q.url.includes('utf16')
  ? Buffer.from('\ufeff<?xml version="1.0" encoding="UTF-16"?><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>', 'utf16le') : '<!doctype html><body>'); }).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/`;
const cases = {
  sparseClone: () => { const a = []; a[5e7] = 1; return structuredClone(a).length; },
  buffer200MB: () => new Uint8Array(200 << 20).length,
  hugeBlur: () => { document.body.innerHTML = '<div style="filter:blur(1e9px);width:50px;height:50px;background:red">x'; return 'shot'; },
  hugeDropShadow: () => { document.body.innerHTML = '<div style="filter:drop-shadow(0 0 1e9px red);width:50px;height:50px;background:red">x'; return 'shot'; },
  hugeTextShadow: () => { document.body.innerHTML = '<p style="text-shadow:0 0 1e15px red">x'; return 'shot'; },
  nestedClips: () => { const c = document.createElement('canvas').getContext('2d'); for (let i = 0; i < 20000; i++) { c.save(); c.beginPath(); c.rect(0, 0, 100, 100); c.clip(); } c.fillRect(0, 0, 9, 9); return 'ok'; },
  customEventAttribute: () => { globalThis.n = 0; document.body.innerHTML = '<div onfoo="n++">'; document.body.firstChild.dispatchEvent(new Event('foo')); return n; },
  windowFind: () => { document.body.innerHTML = '<p>a needle'; return typeof find === 'function' && find('needle') && String(getSelection()); },
  yieldTemplate: () => { const g = (0, eval)('(function*(){ const x = yield `a`; return x })')(); return g.next().value; },
  errorStack: () => { const names = []; for (let i = 0; i < 12; i++) names.push(`function f${i}(){ return ${i ? `f${i - 1}()` : 'new Error("x").stack'} }`); const s = (0, eval)(names.join('\n') + '\nf11()'); return s.split('\n').filter(l => /f\d+/.test(l)).length + ' of 10 or 12 frames'; },
  frozenProto: () => { const p = Object.freeze({ a: 1 }), o = Object.create(p); return [Reflect.set(o, 'a', 2), o.a].join(); },
  finalSigma: () => /σ/i.test('ς'),
  longParseInt: () => parseInt('123456789012345678901234567890'.repeat(3)) === 123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890,
  bboxAfterFrame: () => { document.body.innerHTML = '<svg><text id=t y=20>hello</text></svg><iframe srcdoc="<p>x"></iframe>'; return new Promise(r => setTimeout(() => { t.getBBox(); document.querySelector('iframe').contentDocument.body.offsetHeight; r(t.getBBox().width > 0); }, 200)); },
  hasFocusEmpty: () => { document.body.innerHTML = '<style>.w{color:rgb(1,1,1)}.w:has(:focus:empty){color:rgb(2,2,2)}</style><div class=w><span tabindex=0></span></div>'; const w = document.querySelector('.w'), s = w.firstChild; s.focus(); const a = getComputedStyle(w).color; s.textContent = 'x'; return a + ' ' + getComputedStyle(w).color; },
  svgUtf16: o => new Promise(r => { const i = new Image; i.onload = () => r('loads ' + i.width); i.onerror = () => r('error'); i.src = o + 'utf16.svg'; }),
  imgInForm: () => { const f = document.createElement('form'); document.body.append(f); for (let i = 0; i < 3000; i++) { const m = document.createElement('img'); m.name = 'n' + i % 7; f.append(m); m.src; m.width; m.form; f[m.name]; f.elements.length; m.alt; if (i % 3 == 0) m.remove(); } return 'ok'; },
};
for (const [name, f] of Object.entries(cases)) {
  if (only.length && !only.includes(name)) continue;
  const { context, close } = await open(); let out;
  try {
    const page = await context.newPage(); await page.goto(origin);
    const late = new Promise((_, no) => setTimeout(() => no(new Error('no answer in 12 s')), 12000)); late.catch(() => {});
    out = await Promise.race([late, (async () => { const v = await page.evaluate(f, origin); if (v === 'shot') await page.screenshot({ timeout: 10000 }); await page.evaluate(() => 1); return JSON.stringify(v); })()]);
  } catch (e) { out = 'FAILED ' + e.message.split('\n').slice(0, 1).join().slice(0, 110); }
  console.log(name.padEnd(22), out); await Promise.race([close(), new Promise(r => setTimeout(r, 3000))]);
}
if (!only.length || only.includes('beacon')) {
  const { context, close } = await open(), page = await context.newPage(); await page.goto(origin);
  await page.evaluate(() => { addEventListener('pagehide', () => navigator.sendBeacon('/beacon', 'x')); }); await page.goto(origin + 'two'); await new Promise(r => setTimeout(r, 500));
  console.log('beacon'.padEnd(22), beacons.length ? 'arrives' : 'never arrives'); await close();
}
process.exit();
