// JPEG photos go into PDFs as the files they are, once each, and look as they
// do when their pixels are drawn, which a mask makes the PDF do.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const deps = resolve(process.env.KITESURF_TEST_DEPS ?? join(homedir(), '.cache/kitesurf-goose-deps'));
const { chromium } = createRequire(deps + '/')('playwright-core');
const files = new Map(JSON.parse(readFileSync(new URL('fixtures/jpeg-images.json', import.meta.url))).map(p => [p.name, Buffer.from(p.file, 'base64')]));
const folder = mkdtempSync(join(tmpdir(), 'pdf-photos-')), sheet = join(folder, 'sheet.pdf');
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const masked = 'mask-image:linear-gradient(#000,#000);';
const photos = pdf => pdf.toString('latin1').split('/Filter/DCTDecode').length - 1;
const sheets = (pdf, dpi = 96) => {
  writeFileSync(sheet, pdf);
  execFileSync('qpdf', ['--check', sheet], { stdio: ['ignore', 'ignore', 'inherit'] });
  const drawn = execFileSync('pdftoppm', ['-r', String(dpi), '-'], { input: pdf, maxBuffer: 1 << 28 }), pages = [];
  for (let at = 0; at < drawn.length;) {
    const [head, w, h] = /^P6\s(\d+)\s(\d+)\s255\s/.exec(drawn.toString('latin1', at, at + 30));
    pages.push({ w: +w, h: +h, data: drawn.subarray(at + head.length, at += head.length + w * h * 3) });
  }
  return pages;
};
// How far two sheets are apart in the worst square: readers put the edges of
// pictures on pixels in their own ways, which counts for little in a square.
const apart = (a, b, side) => {
  assert.deepEqual([a.w, a.h], [b.w, b.h]);
  let worst = 0;
  for (let top = 0; top + side <= a.h; top += side) for (let left = 0; left + side <= a.w; left += side) for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let y = top; y < top + side; y++) for (let x = left; x < left + side; x++) { const at = (y * a.w + x) * 3 + c; sum += a.data[at] - b.data[at]; }
    worst = Math.max(worst, Math.abs(sum) / side ** 2);
  }
  return worst;
};

let html = '';
const server = createServer((q, r) => {
  const name = decodeURIComponent(new URL(q.url, 'http://x').pathname.slice(1));
  if (name.endsWith('.jpg')) r.writeHead(200, { 'content-type': 'image/jpeg' }).end(files.get(name.slice(0, -4)));
  else r.writeHead(200, { 'content-type': 'text/html' }).end(name === 'frame' ? '<!doctype html><img src="photo.jpg" width=300>' : html);
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const native = process.env.KS_HOST;
const host = native ? spawn(native, ['--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
  : spawn(process.execPath, ['host/ks-serve.mjs', '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
try {
  let seen = '';
  const endpoint = await new Promise((done, fail) => {
    host.once('exit', code => fail(Error('Host ended with ' + code)));
    host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(seen += d); if (m) done(m[0]); });
  });
  browser = await chromium.connectOverCDP(endpoint);
  const page = await browser.newPage();
  const open = async (body, size = '600px 400px') => {
    html = `<!doctype html><style>@page{size:${size};margin:0}body{margin:0}img{vertical-align:top}</style>${body}`;
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
  };
  const print = () => page.pdf({ preferCSSPageSize: true, printBackground: true });

  // A photo that is larger than it is shown.
  await page.setViewportSize({ width: 600, height: 400 });
  await page.setContent('<body style="margin:0;background:radial-gradient(at 80% 30%,#fd08,#0000 60%),linear-gradient(120deg,#c22,#282 50%,#22c)">');
  const photo = await page.screenshot({ type: 'jpeg', quality: 40 });
  files.set('photo', photo);

  // Every kind of file.
  const [small, exif] = [files.get('420'), Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010001000000000000', 'hex')];
  for (let turn = 1; turn <= 8; turn++) {
    const head = Buffer.from(exif);
    head[29] = turn;
    files.set('turn ' + turn, Buffer.concat([small.subarray(0, 2), head, small.subarray(2)]));
  }
  const scan = small.indexOf(Buffer.from([0xff, 0xda]));
  const deep = Buffer.from(small);
  deep[deep.indexOf(Buffer.from([0xff, 0xc0])) + 4] = 12;
  files.set('cut off', small.subarray(0, small.length - 200));
  files.set('cut off, with an end', Buffer.concat([small.subarray(0, small.length - 200), Buffer.from([0xff, 0xd9])]));
  files.set('no end', small.subarray(0, -2));
  files.set('wrong depth', deep);
  files.set('bytes between', Buffer.concat([small.subarray(0, scan), Buffer.from('abc'), small.subarray(scan)]));
  files.set('more behind', Buffer.concat([small, Buffer.from('>>endstream endobj')]));
  files.set('comment', Buffer.concat([small.subarray(0, 2), Buffer.from('\xff\xfe\0\x12endstream endobj', 'latin1'), small.subarray(2)]));
  // These aren't worth it, or a reader could show them in another way.
  const drawn = new Set(['1x1', '2x33', '3x2', '16x16', '17x9', 'best', 'cmyk', 'cut off', 'cut off, with an end', 'no end', 'wrong depth', 'bytes between']);
  for (const name of files.keys()) {
    if (name === 'photo') continue;
    const show = async css => { await open(`<img src="${encodeURIComponent(name)}.jpg" style="${css}">`, '45px 45px'); return print(); };
    const file = await show(''), pixels = await show(masked);
    assert.equal(photos(pixels), 0);
    assert.equal(photos(file), drawn.has(name) ? 0 : 1, name);
    const [a] = sheets(file, 480), [b] = sheets(pixels, 480);
    const off = apart(a, b, 45);
    assert(off < (drawn.has(name) ? 0.01 : 10), `${name} is ${off} off`);
  }

  // What CSS does with it, also across two sheets.
  for (const css of ['border-radius:40px', 'border-radius:80px 10px 0 50%/20px 60px 0 30px;border:6px solid green;padding:5px', 'opacity:.4', 'filter:sepia(1)',
    'object-fit:cover;height:120px', 'object-fit:contain;height:90px', 'object-fit:none;object-position:20% 80%', 'transform:rotate(20deg) scale(-1,.8)',
    'margin-top:250px', 'margin:300px 0 0 450px;border-radius:50px', 'corner-shape:bevel;border-radius:40px', 'image-rendering:pixelated', 'position:relative;left:-50px;top:-30px']) {
    const show = async more => { await open(`<img src=photo.jpg width=300 height=200 style="${css};${more}">`); return print(); };
    const file = await show(''), pixels = await show(masked), a = sheets(file), b = sheets(pixels);
    assert.equal(photos(file), /bevel|pixelated/.test(css) ? 0 : 1, css);
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i++) { const off = apart(a[i], b[i], 10); assert(off < 30, `${css}: sheet ${i} is ${off} off`); }
  }

  // The file is there once, however often and wherever it is shown.
  await open(`${many(50, () => '<img src=photo.jpg width=200>')}<img src="photo.jpg?again" width=200><iframe src=frame></iframe>`);
  const often = await print();
  assert([1, 2].includes(photos(often)), `${photos(often)} copies`); // the frame can have one of its own
  assert(often.length < 2 * photo.length + 20000, `${often.length} bytes for a photo of ${photo.length}`);
  // A photo that is much larger than what is seen of it takes no more than that.
  await open('<img src=photo.jpg width=30>');
  const little = await print();
  assert.equal(photos(little), 0);
  assert(little.length < 5000, `${little.length} bytes`);

  // What a script painted over is not what the file says.
  await open('<canvas id=c width=600 height=400></canvas>');
  await page.evaluate(async () => {
    const x = c.getContext('2d');
    x.drawImage(await createImageBitmap(await (await fetch('photo.jpg')).blob()), 0, 0);
    x.fillStyle = '#f0f'; x.fillRect(0, 0, 600, 200);
  });
  const [painted] = sheets(await print()), middle = 3 * (100 * 600 + 300);
  assert.deepEqual([...painted.data.subarray(middle, middle + 3)], [255, 0, 255]);

  // Files stay with their pictures while others go.
  await page.setViewportSize({ width: 200, height: 100 });
  for (let i = 0; i < 24; i++) {
    await page.setContent(`<body style="margin:0;font:70px Arial;background:hsl(${i * 15} 90% 50%)">${i}`);
    files.set('n' + i, await page.screenshot({ type: 'jpeg', quality: 60 + i }));
  }
  await open('');
  for (let i = 0; i < 96; i++) await page.evaluate(i => new Promise((done, fail) => {
    const n = new Image();
    n.onload = done; n.onerror = fail;
    n.src = `n${(i >> 2) % 24}.jpg?${i}`;
    if (i % 12 === 11) document.body.append(n);
  }), i);
  const session = await page.context().newCDPSession(page);
  await session.send('Network.clearBrowserCache');
  await session.send('HeapProfiler.collectGarbage');
  const kept = await print();
  assert.equal(photos(kept), 8);
  await page.evaluate(css => { for (const n of document.images) n.style.cssText = css; }, masked);
  const off = apart(sheets(kept)[0], sheets(await print())[0], 10);
  assert(off < 60, `Pictures are ${off} off after others are gone`);
  console.log('PDF photo checks pass');
} finally {
  await browser?.close();
  host.kill();
  server.close();
  rmSync(folder, { recursive: true });
}
