// What an SVG element says of its box, its text and its place doesn't depend on
// which document was laid out last.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}
try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><style>body{margin:0}text{font:20px monospace}</style>
    <svg width=300 height=100><text id=t y=20>hello</text><g id=g><rect id=r x=5 y=6 width=70 height=30 /></g></svg>
    <iframe srcdoc="<!doctype html><style>text{font:40px monospace}</style><svg width=300 height=100><text id=t y=40>hello</text></svg>"></iframe>`);
  const [alone, after, inner] = await page.evaluate(async () => {
    const frame = document.querySelector('iframe'), other = frame.contentDocument;
    if (other.readyState !== 'complete' || !other.getElementById('t')) await new Promise(done => { frame.onload = done; });
    const doc = frame.contentDocument, box = el => { const b = el.getBBox(); return [b.x, b.y, b.width, b.height]; };
    // Looked up before, since that alone could make the right document current.
    const texts = new Map([document, doc].map(d => [d, d.getElementById('t')]));
    const read = d => {
      const text = texts.get(d), size = box(text), m = text.getScreenCTM();
      return JSON.stringify([size, text.getComputedTextLength(), text.getExtentOfChar(1).x, m.a, m.e, m.f,
        d === document ? [box(g), r.isPointInFill(new DOMPoint(10, 10)), r.getTotalLength()] : 0]);
    };
    const alone = read(document);
    doc.body.append('more');
    doc.body.offsetHeight;
    const after = read(document), inner = read(doc);
    document.body.offsetHeight;
    // Changes in one between questions to the other.
    t.textContent = 'hello';
    if (read(doc) !== inner || read(document) !== alone) return ['changed'];
    return [alone, after, inner];
  });
  assert.equal(after, alone, 'the same after the frame was laid out');
  const [[, , width], length] = JSON.parse(alone), [[, , wide]] = JSON.parse(inner);
  assert.ok(width > 40 && length > 40, 'there is a text: ' + alone);
  assert.ok(Math.abs(wide / width - 2) < 0.1, `the frame has its own font size: ${wide} and ${width}`);
  console.log('ok boxes in SVG beside a frame');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  await Promise.race([exited, delay(5000, undefined, {ref: false})]);
}
