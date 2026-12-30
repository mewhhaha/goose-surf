// Shows the findings of this folder in the ordinary build, next to Chromium.
//   node tools/perf/findings/content/repro.mjs              list the cases
//   node tools/perf/findings/content/repro.mjs scroll       one case, median of 5 fresh pages
//   node tools/perf/findings/content/repro.mjs scroll --sizes    three sizes
// BUILD=dir picks another build than out/, CHROMIUM=path another Chromium ('' to leave it out).
// All text and pictures are generated here.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { existsSync, readlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../../..');
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const build = resolve(process.env.BUILD ?? join(root, 'out')), chrome = process.env.CHROMIUM ?? '/opt/pw-browsers/chromium';
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const doc = (css, body) => `<!doctype html><meta charset=utf-8><style>body{margin:0;font:16px Arial}${css}</style>${body}`;
const paragraphs = n => many(n, i => `<p>${i} text <a href="#${i}">a link here</a> more text and words</p>`);
const photos = n => many(n, i => `<p>Text<p><img src="photo${i}.jpg" width=720 height=480>`);
const table = n => `<table><tr><th>Id<th>Name<th>Kind<th>Sum</tr>${many(n, i => `<tr><td>${i}<td><a href="#">name ${i}</a><td><span>kind</span><td>${i * 7}</tr>`)}</table>`;
let photo; // JPEGs, 1200x800

// Times inside the page, so that waiting for frames does not count.
const scroll = page => page.evaluate(async () => {
  document.body.offsetHeight;
  const times = [];
  for (let i = 0; i < 9; i++) {
    const t = performance.now();
    scrollBy(0, 250);
    document.body.getBoundingClientRect();
    times.push(performance.now() - t);
    await new Promise(r => setTimeout(r, 5));
  }
  return times.sort((a, b) => a - b)[4];
});
const recolor = page => page.evaluate(async () => {
  document.body.offsetHeight;
  const link = document.querySelector('p a'), times = [];
  for (let i = 0; i < 9; i++) {
    const t = performance.now();
    link.style.color = i % 2 ? 'red' : 'blue';
    document.body.getBoundingClientRect();
    times.push(performance.now() - t);
    await new Promise(r => setTimeout(r, 5));
  }
  return times.sort((a, b) => a - b)[4];
});
const timed = f => async page => { const t = performance.now(), note = await f(page); return [performance.now() - t, note]; };
const pdf = timed(async page => `${((await page.pdf()).length / 1e6).toFixed(2)} MB`);
const snapshot = timed(async page => { await page.locator('body').ariaSnapshot(); });
const shotAgain = async page => {
  const client = await page.context().newCDPSession(page), shoot = () => client.send('Page.captureScreenshot');
  await shoot(); await shoot();
  const t = performance.now(), { data } = await shoot();
  return [performance.now() - t, `${data.length * 0.75 / 1024 | 0} KB`];
};
const links = n => `<p><a id=a href="#a">first link</a><p><a id=b href="#b">second link</a>${paragraphs(n)}`;
const hover = async page => {
  const at = [];
  for (const id of ['#a', '#b']) { const b = await page.locator(id).boundingBox(); at.push([b.x + 5, b.y + 5]); }
  const times = [];
  for (let i = 0; i < 11; i++) { const t = performance.now(); await page.mouse.move(...at[i % 2]); times.push(performance.now() - t); }
  return times.slice(1).sort((a, b) => a - b)[5];
};
const full = timed(async page => { await page.screenshot({ fullPage: true }); });

// name: [what, sizes (the first is the default), page, measure or nothing for the load]
const cases = {
  scroll: ['one scroll step, one absolute element, N paragraphs', [3000, 1500, 6000], n => doc('h1{position:relative}h1 a{position:absolute;right:0}', `<h1>Title<a href="#">#</a></h1>${paragraphs(n)}`), scroll],
  'scroll-fixed': ['one scroll step, fixed header, N paragraphs', [3000, 1500, 6000], n => doc('header{position:fixed;top:0;height:50px}', `<header>Site</header>${paragraphs(n)}`), scroll],
  'scroll-plain': ['the same without a positioned element', [3000, 1500, 6000], n => doc('', `<h1>Title</h1>${paragraphs(n)}`), scroll],
  details: ['color of one link, one closed <details>, N paragraphs', [3000, 1500, 6000], n => doc('', `<details><summary>More</summary><p>hidden</p></details>${paragraphs(n)}`), recolor],
  'details-open': ['the same with <details open>', [3000, 1500, 6000], n => doc('', `<details open><summary>More</summary><p>hidden</p></details>${paragraphs(n)}`), recolor],
  'pdf-pages': ['PDF of N paragraphs in Arial', [8000, 4000, 16000], n => doc('', many(n, i => `<p>line ${i} of a text</p>`)), pdf],
  'pdf-letters': ['PDF of N lines of monospace code', [1000, 500, 2000], n => doc('', `<pre style="font-family:monospace">${many(n, i => `The quick brown fox jumps over the lazy dog ${i}\n`)}</pre>`), pdf],
  'pdf-crash': ['PDF of N lines of monospace code', [4000, 1000, 1500], n => doc('', `<pre style="font-family:monospace">${many(n, i => `The quick brown fox jumps over the lazy dog ${i}\n`)}</pre>`), pdf],
  'pdf-photos': ['PDF with N photos of 1200x800', [8, 4, 16], n => doc('', photos(n)), pdf],
  'jpeg-load': ['load N photos of 1200x800', [8, 4, 16], n => doc('', photos(n))],
  'data-same': ['load N <img> with one data URL', [8, 4, 16], n => doc('', many(n, () => `<p>Text<p><img src="data:image/jpeg;base64,${photo[0].toString('base64')}" width=720 height=480>`))],
  'http-same': ['load N <img> with one http URL', [8, 4, 16], n => doc('', many(n, () => '<p>Text<p><img src="photo0.jpg" width=720 height=480>'))],
  'photo-draw': ['full-page screenshot, N photos drawn at 60%', [8, 4, 16], n => doc('', photos(n)), full],
  'shot-again': ['third screenshot of an unchanged page with N photos', [2, 1, 3], n => doc('img{display:inline-block}', many(n, i => `<img src="photo${i}.jpg" width=420 height=280>`) + paragraphs(20)), shotAgain],
  'hover-under': ['hover one of two links, a:hover{text-decoration:underline}, N paragraphs', [3000, 1500, 6000], n => doc('a{text-decoration:none}a:hover{text-decoration:underline}', links(n)), hover],
  'hover-line': ['the same with text-decoration-line, N paragraphs', [3000, 1500, 6000], n => doc('a{text-decoration:none}a:hover{text-decoration-line:underline}', links(n)), hover],
  'hover-background': ['hover one of two links, a:hover{background:#eee}, N paragraphs', [3000, 1500, 6000], n => doc('a:hover{background:#eee}', links(n)), hover],
  'hover-background-color': ['the same with background-color, N paragraphs', [3000, 1500, 6000], n => doc('a:hover{background-color:#eee}', links(n)), hover],
  'img-src': ['read img.src once, data URL of N KB', [175, 50, 700], n => doc('', `<img src="data:image/png;base64,${'A'.repeat(n * 1000)}">`), page => page.evaluate(() => {
    const image = document.querySelector('img'), times = [];
    for (let i = 0; i < 9; i++) { const t = performance.now(); image.src; times.push(performance.now() - t); }
    return times.sort((a, b) => a - b)[4];
  })],
  aria: ['Playwright ariaSnapshot of a table with N rows', [2000, 1000, 4000], n => doc('', table(n)), snapshot],
};

const [name, option] = process.argv.slice(2);
if (!cases[name]) {
  for (const [key, [what, sizes]] of Object.entries(cases)) console.log(key.padEnd(24), what.replace(/\bN\b/, sizes[0]));
  process.exit(name ? 2 : 0);
}
const [what, sizes, make, measure] = cases[name];
let html = '';
const server = createServer((req, res) => {
  const picture = /photo(\d+)\.jpg/.exec(req.url);
  if (picture) res.writeHead(200, { 'content-type': 'image/jpeg' }).end(photo[picture[1] % photo.length]);
  else res.writeHead(200, { 'content-type': 'text/html' }).end(html);
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;

const host = spawn(join(build, 'ks-serve'), ['--port', '0', '--engine', join(build, 'ks-engine'), '--assets', join(build, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
let text = '';
const endpoint = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
console.log(readlinkSync(`/proc/${host.pid}/exe`));
const browsers = { goose: await chromium.connectOverCDP(endpoint) };
if (chrome && existsSync(chrome)) browsers.chromium = await chromium.launch({ executablePath: chrome });

try {
  // Something like a photo: a gradient, soft spots and fine noise.
  const page = await browsers.goose.newPage({ viewport: { width: 1200, height: 800 } });
  await page.setContent('<!doctype html><body style="margin:0"><canvas width=1200 height=800></canvas>');
  photo = [];
  for (let k = 0; /photo|jpeg|shot/.test(name) ? k < Math.max(...(option ? sizes : [sizes[0]])) : k < 1; k++) {
    await page.evaluate(k => {
      const c = document.querySelector('canvas'), x = c.getContext('2d');
      let seed = k + 1;
      const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
      x.fillStyle = `hsl(${k * 40} 60% 60%)`; x.fillRect(0, 0, 1200, 800);
      for (let i = 0; i < 150; i++) { x.fillStyle = `hsl(${random() * 360} 50% ${random() * 90}% / .3)`; x.beginPath(); x.arc(random() * 1200, random() * 800, random() * 120, 0, 7); x.fill(); }
      const d = x.getImageData(0, 0, 1200, 800);
      for (let i = 0; i < d.data.length; i += 4) { const n = random() * 16 - 8; d.data[i] += n; d.data[i + 1] += n; d.data[i + 2] += n; }
      x.putImageData(d, 0, 0);
    }, k);
    photo.push(await page.screenshot({ type: 'jpeg', quality: 80 }));
  }
  await page.close();
  for (const n of option === '--sizes' ? sizes.toSorted((a, b) => a - b) : [sizes[0]]) {
    html = make(n);
    const row = [];
    for (const [kind, browser] of Object.entries(browsers)) {
      const times = [];
      let note = '';
      for (let run = 0; run <= 5; run++) {
        if (!browser.isConnected()) { note = 'the whole browser ended'; times.push(NaN); break; }
        const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const t = performance.now();
        await tab.goto(url, { timeout: 60000 });
        let ms = performance.now() - t;
        if (measure) {
          try { const r = await measure(tab); [ms, note = ''] = Array.isArray(r) ? r : [r]; }
          catch (e) { note = String(e).split('\n')[0]; ms = NaN; }
        }
        if (run) times.push(ms); // the first one warms up
        await tab.close().catch(() => {});
      }
      const middle = note === 'the whole browser ended' ? NaN : times.sort((a, b) => a - b)[2];
      row.push(`${kind} ${Number.isNaN(middle) ? 'failed' : `${middle.toFixed(1)} ms`}${note && ` (${note})`}`);
    }
    console.log(`${what.replace(/\bN\b/, n)}: ${row.join(', ')}`);
  }
} finally {
  for (const browser of Object.values(browsers)) await browser.close().catch(() => {});
  host.kill();
  server.close();
}
