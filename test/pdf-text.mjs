// Text in PDFs: letters of a page's own fonts are written once and stay
// selectable, and every item is on the sheets it belongs to.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const deps = resolve(process.env.KITESURF_TEST_DEPS ?? join(homedir(), '.cache/kitesurf-goose-deps'));
const { chromium } = createRequire(deps + '/')('playwright-core');
const font = readFileSync('fonts/LiberationSans-Regular.ttf');
// The same font with a license that forbids to embed it.
const closed = Buffer.from(font);
for (let i = 0; i < closed.readUInt16BE(4); i++) {
  const entry = 12 + i * 16;
  if (closed.toString('latin1', entry, entry + 4) === 'OS/2') closed.writeUInt16BE(2, closed.readUInt32BE(entry + 8) + 8);
}
const face = (name, data) => `@font-face{font-family:${name};src:url(data:font/ttf;base64,${data.toString('base64')})}`;
const doc = (css, body) => `<!doctype html><meta charset=utf-8><style>${face('Own', font)}body{margin:0;font:16px/20px Own}${css}</style>${body}`;
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const words = input => execFileSync('pdftotext', ['-layout', '-', '-'], { input, encoding: 'utf8', maxBuffer: 1 << 28 });
const count = (text, part) => text.split(part).length - 1;

const frames = {
  '/one': doc('', '<p>first frame ABC</p>'),
  '/two': doc('', '<p>second frame XYZ</p>'),
  '/': doc('', '<p>outer page KLM</p><iframe src=/one></iframe><iframe src=/two></iframe>'),
};
const server = createServer((q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(frames[q.url] ?? '')).listen(0, '127.0.0.1');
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
  const print = async (html, options = {}) => {
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready.then(() => 0));
    return page.pdf(options);
  };

  // One outline per letter, not per use.
  const code = n => doc('', `<pre style="font:16px Own">${many(n, i => `The quick brown fox jumps over the lazy dog ${i}\n`)}</pre>`);
  const short = await print(code(20)), long = await print(code(1000));
  assert(long.length < 300000, `1000 lines take ${long.length} bytes`);
  assert(long.length - short.length < 200000);
  assert.equal(count(words(long), 'The quick brown fox jumps over the lazy dog'), 1000);

  // Copied text is the text of the page.
  const samples = ['a(b)c\\d', 'office affine', 'e\u0301te\u0301 \u00c5', 'Привет αβγ', 'שלום', 'nai\u0308ve “x” — y'];
  const text = words(await print(doc('', samples.map(s => `<p>${s}</p>`).join('')))).normalize('NFC');
  for (const s of samples) assert(text.includes(s.normalize('NFC')), `Missing ${s} in ${text}`);
  // More letters than one font has codes for.
  const wide = many(900, i => String.fromCodePoint(0x100 + i)).replace(/[^\p{L}]/gu, '');
  const drawn = words(await print(doc('p{word-break:break-all}', `<p>${wide}</p>`))).normalize('NFC');
  for (const c of 'ĀžΑΩЖя') assert(drawn.includes(c), 'Missing ' + c);

  // Words are where layout put them, also after a long line.
  for (const css of ['font-size:13px', 'font-size:13px;letter-spacing:1.3px', 'font-size:29px']) {
    const paper = await print(doc(`@page{size:1800px 600px;margin:0}p{margin:0;white-space:nowrap;${css}}`,
      `<p>${many(9, i => `AVAW${i} Wa, `)}<b>end</b></p>`), { preferCSSPageSize: true });
    const at = await page.evaluate(() => document.querySelector('b').getBoundingClientRect().left);
    const box = execFileSync('pdftotext', ['-bbox', '-', '-'], { input: paper, encoding: 'utf8' });
    const x = Number(/xMin="([\d.]+)"[^>]*>end</.exec(box)?.[1]) / 0.75;
    assert(Math.abs(x - at) < 1, `${css}: last word at ${x}, not ${at}`);
  }

  // A font that must not be embedded is drawn, but is no font of the file.
  const kept = await print(doc(`${face('Closed', closed)}p{font-family:Closed}`, '<p>closed words</p>'));
  assert.equal(words(kept).trim(), '');
  assert(!kept.includes('/Type3'));
  const ink = execFileSync('pdftoppm', ['-singlefile', '-gray', '-r', '96', '-'], { input: kept });
  assert(ink.subarray(20).some(v => v < 100), 'Closed font left no ink');

  // Frames number their fonts apart.
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const nested = words(await page.pdf());
  for (const s of ['outer page KLM', 'first frame ABC', 'second frame XYZ']) assert(nested.includes(s), `Missing ${s} in ${nested}`);

  // Each item is on its own sheet, once, and what repeats is on all.
  const rows = 400;
  const parts = await print(doc(`@page{size:500px 400px;margin:20px}.top{position:fixed;top:0;right:0}
    .far{position:absolute;top:3000px;left:200px}.up{position:relative;top:-30px}.turn{transform:translateX(9px)}`,
    `<div class=top>FIXED</div><div class=far>FAR</div>${many(300, i => `<p class="${['', 'up', 'turn'][i % 3]}">line${i}.</p>`)}
     <table><thead><tr><th>HEAD</thead>${many(rows, i => `<tr><td>row${i}.`)}<tfoot><tr><td>FOOT</tfoot></table>`),
    { preferCSSPageSize: true });
  const sheets = words(parts).split('\f').slice(0, -1);
  for (let i = 0; i < 300; i++) assert.equal(sheets.filter(s => s.includes(`line${i}.`)).length, 1, 'line ' + i);
  for (let i = 0; i < rows; i++) assert.equal(sheets.filter(s => s.includes(`row${i}.`)).length, 1, 'row ' + i);
  assert.equal(count(sheets.join(''), 'FAR'), 1);
  for (const [i, s] of sheets.entries()) {
    assert(s.includes('FIXED'), 'Fixed box is not on sheet ' + i);
    if (/row\d/.test(s)) assert(s.includes('HEAD') && s.includes('FOOT'), 'Repeated rows are not on sheet ' + i);
  }

  // Four times the text is far from sixteen times the work.
  const time = async n => {
    await page.setContent(`<style>body{font:16px Arial}</style>${many(n, i => `<p>line ${i} of a text</p>`)}`);
    let best = Infinity;
    for (let i = 0; i < 4; i++) { const t = performance.now(); await page.pdf(); best = Math.min(best, performance.now() - t); }
    return best;
  };
  const small = await time(4000), large = await time(16000);
  console.log(`PDF of 4000 and 16000 paragraphs: ${small.toFixed()} and ${large.toFixed()} ms`);
  assert(large < small * 8, 'PDF export goes through all items for every sheet');
  console.log('PDF text checks pass');
} finally {
  await browser?.close();
  host.kill();
  server.close();
}
