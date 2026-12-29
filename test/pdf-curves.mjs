// Letters in PDFs keep the curves of their fonts, both the quadratic ones of
// TrueType and the cubic ones of CFF, and look as on the screen.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const deps = resolve(process.env.KITESURF_TEST_DEPS ?? join(homedir(), '.cache/kitesurf-goose-deps'));
const { chromium } = createRequire(deps + '/')('playwright-core');
const truetype = readFileSync('fonts/LiberationSans-Regular.ttf');
// A CFF font made for this test, with an O of eight curves and a D of one.
const cff = Buffer.from('T1RUTwAJAIAAAwAQQ0ZGILff7m8AAAIcAAAAjk9TLzJFJEULAAABAAAAAGBjbWFwAG0AlQAAAcAAAAA8aGVhZDDo+YYAAACcAAAANmhoZWEF3gK+AAAA1AAAACRobXR4AyAAAAAAAqwAAAAIbWF4cAADUAAAAAD4AAAABm5hbWXiqiOiAAABYAAAAF1wb3N0AAMAAAAAAfwAAAAgAAEAAAABAACyyphOXw889QADA+gAAAAA51la9QAAAADnWVr1ADIAAALuArwAAAADAAIAAAAAAAAAAQAAAyD/OAAAAyAAAABkArwAAQAAAAAAAAAAAAAAAAAAAAEAAFAAAAMAAAADAyABkAAFAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAA/Pz8/AAAARABPAyD/OAAAAyAAyAAAAAAAAAAAAAAAAAAAACAAAAAAAAQANgABAAAAAAABAAYAAAABAAAAAAACAAcABgADAAEECQABAAwADQADAAEECQACAA4AGUN1cnZlc1JlZ3VsYXIAQwB1AHIAdgBlAHMAUgBlAGcAdQBsAGEAcgAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAKAAAAAYABAABAAIARABP//8AAABEAE////++/7IAAQAAAAAAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAEAQABAQEHQ3VydmVzAAEBARC9i/mC+VAFsg+L9yIStxEAAAAAAAAwACUAAwEBBElc+bQO+bT5gvfyFfdV+zH3MftV+1X7Mfsx+1X7Vfcx+zH3VfdV9zH3MfdVHvsqFvsCMTH7AvsCMeX3AvcC5eX3AvcC5TH7Ah4O+bTbFvdwBviIi/lQ/Igb+3AGDgAAAyAAAAAAAAA=', 'base64');
// The first font with a license that forbids to embed it. Its letters are drawn in the page.
const closed = Buffer.from(truetype);
for (let i = 0; i < closed.readUInt16BE(4); i++) {
  const entry = 12 + i * 16;
  if (closed.toString('latin1', entry, entry + 4) === 'OS/2') closed.writeUInt16BE(2, closed.readUInt32BE(entry + 8) + 8);
}
const face = (name, data) => `@font-face{font-family:${name};src:url(data:font/ttf;base64,${data.toString('base64')})}`;
const streams = pdf => {
  const text = pdf.toString('latin1'), found = [];
  for (const m of text.matchAll(/\/FlateDecode\/Length (\d+)>>\nstream\n/g)) {
    const at = m.index + m[0].length;
    found.push(inflateSync(pdf.subarray(at, at + Number(m[1]))).toString('latin1'));
  }
  return found;
};
const count = (text, operator) => text.split('\n').filter(l => l === operator || l.endsWith(' ' + operator)).length;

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
  const page = await browser.newPage({ viewport: { width: 400, height: 200 } });
  const print = async (data, css, text) => {
    await page.setContent(`<!doctype html><meta charset=utf-8><style>${face('Own', data)}@page{size:400px 200px;margin:0}
      body{margin:0;font:100px/120px Own;${css}}</style>${text}`);
    await page.evaluate(() => document.fonts.ready.then(() => 0));
    return page.pdf({ preferCSSPageSize: true });
  };

  for (const [name, data, css, text, curves] of [
    ['TrueType', truetype, '', 'O', [8, 40]],
    ['TrueType, slanted', truetype, 'font-style:italic', 'O', [8, 40]],
    ['TrueType, not embedded', closed, '', 'O', [8, 40]],
    ['CFF', cff, '', 'O', [8, 8]],
    ['CFF, slanted', cff, 'font-style:italic', 'O', [8, 8]],
    ['CFF, lines and a curve', cff, '', 'D', [1, 1]],
  ]) {
    const pdf = await print(data, css, text);
    const [letter] = streams(pdf).filter(s => count(s, 'm') > 0);
    assert(letter, `${name}: no outline`);
    const n = count(letter, 'c');
    assert(n >= curves[0] && n <= curves[1], `${name}: ${n} curves`);
    assert(count(letter, 'l') < 6, `${name}: ${count(letter, 'l')} lines`);
    assert.equal(count(letter, 'h'), count(letter, 'm'), `${name}: open contours`);
    if (data !== closed) assert.equal(execFileSync('pdftotext', ['-', '-'], { input: pdf, encoding: 'utf8' }).trim(), text);
  }

  // The drawn page is the page on the screen but for how edges are smoothed.
  for (const [name, data, css, text] of [
    ['TrueType', truetype, '', '&amp;@Rg8'], ['TrueType, slanted', truetype, 'font-style:italic', '%S&eacute;Q'],
    ['TrueType, not embedded', closed, '', '&amp;@Rg8'], ['CFF', cff, '', 'ODDO'], ['CFF, slanted', cff, 'font-style:italic', 'ODO'],
  ]) {
    const pdf = await print(data, css, text);
    const drawn = execFileSync('pdftoppm', ['-singlefile', '-gray', '-r', '96', '-'], { input: pdf });
    const paper = drawn.subarray(drawn.length - 400 * 200);
    const shot = await page.evaluate(async url => {
      const image = new Image(); image.src = url; await image.decode();
      const x = new OffscreenCanvas(400, 200).getContext('2d'); x.drawImage(image, 0, 0);
      return Array.from(x.getImageData(0, 0, 400, 200).data).filter((_, i) => i % 4 === 0);
    }, 'data:image/png;base64,' + (await page.screenshot()).toString('base64'));
    let ink = 0, off = 0;
    for (let i = 0; i < paper.length; i++) { ink += shot[i] < 128; off += Math.abs(paper[i] - shot[i]) > 128; }
    assert(ink > 2000, `${name}: ${ink} dark pixels on the screen`);
    assert(off < ink / 50, `${name}: ${off} pixels are not as on the screen, which has ${ink} dark ones`);
  }
  console.log('PDF curve checks pass');
} finally {
  await browser?.close();
  host.kill();
}
