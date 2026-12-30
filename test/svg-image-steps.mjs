// A picture whose SVG file moves by itself goes on after it was painted once,
// in a screenshot as on a canvas.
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
  // Red for a while, then blue for good. The rect moves into view as well.
  const file = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red">
    <set attributeName="fill" to="blue" begin="1.5s" fill="freeze"/></rect>
    <circle cx="60" cy="20" r="8" fill="lime"><animateTransform attributeName="transform" type="translate" to="-40 0" begin="1.5s" dur=".01s" fill="freeze"/></circle></svg>`;
  await page.setContent('<!doctype html><style>body{margin:0}img{display:block}</style><img>');
  await page.evaluate(file => {
    const img = document.querySelector('img');
    img.src = 'data:image/svg+xml,' + encodeURIComponent(file);
    return img.decode();
  }, file);
  const clip = {x: 0, y: 0, width: 40, height: 40};
  // Colours at the edge and in the middle, from a canvas and from a screenshot.
  const look = async () => {
    const png = (await page.screenshot({clip})).toString('base64');
    return page.evaluate(async png => {
      const shot = new Image;
      shot.src = 'data:image/png;base64,' + png;
      await shot.decode();
      return [shot, document.querySelector('img')].map(from => {
        const canvas = Object.assign(document.createElement('canvas'), {width: 40, height: 40});
        const pen = canvas.getContext('2d');
        pen.drawImage(from, 0, 0, 40, 40);
        return [[3, 3], [20, 20]].map(at => [...pen.getImageData(...at, 1, 1).data].slice(0, 3).join()).join(' ');
      });
    }, png);
  };
  const before = '255,0,0 255,0,0', after = '0,0,255 0,255,0';
  // A slow machine can be late for the first look. Then it says nothing.
  const first = await look();
  if (first[0] !== after) assert.ok(first.every(v => v === before || v === after) && first[0] === before, 'at first: ' + first.join(' | '));
  let last;
  for (const end = Date.now() + 15000; Date.now() < end;) {
    last = await look();
    if (last.every(v => v === after)) break;
    await delay(100);
  }
  assert.deepEqual(last, [after, after], 'after the step');
  console.log('ok SVG pictures that move');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  await Promise.race([exited, delay(5000, undefined, {ref: false})]);
}
