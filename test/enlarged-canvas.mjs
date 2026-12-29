// A canvas on a screen of a higher density is enlarged. Where it is empty or
// of one colour whole runs of pixels are written at once, and at exactly twice
// the size in whole numbers: all must be as if each was mixed from its four
// neighbours. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// Draws the canvas in one of several ways. Each knows its sizes.
function draw([kind, w, h, answer = true]) {
  let seed = 11;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  c.width = w; c.height = h;
  const x = c.getContext('2d'), any = a => `rgba(${random() * 256 | 0}, ${random() * 256 | 0}, ${random() * 256 | 0}, ${a})`;
  if (kind === 'white') { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); }
  if (kind === 'noise' || kind === 'clear noise') {
    const d = x.createImageData(w, h);
    for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 < 3 || kind === 'clear noise' ? random() * 256 : 255;
    x.putImageData(d, 0, 0);
  }
  if (kind === 'blocks' || kind === 'glass') for (let k = 0; k < 25; k++) {
    x.fillStyle = any(kind === 'glass' ? random() : 1);
    x[k % 6 ? 'fillRect' : 'clearRect'](random() * w | 0, random() * h | 0, random() * w / 3 | 0, random() * h / 3 | 0);
  }
  // Pixels that are the same but for the last or first of a row.
  if (kind === 'edges') { x.fillStyle = 'navy'; x.fillRect(0, 0, w, h); x.fillStyle = 'red'; x.fillRect(w - 1, 0, 1, h); x.fillRect(0, 3, 1, 1); x.clearRect(w / 2 | 0, 0, 1, h); }
  return answer && [...x.getImageData(0, 0, w, h).data];
}
// The pixels that differ from the page as it should be.
async function compare({png, source, sw, sh, x, y, w, h, paper}) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + png;
  await image.decode();
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
  canvas.width = image.width; canvas.height = image.height;
  context.drawImage(image, 0, 0);
  const got = context.getImageData(0, 0, image.width, image.height).data, kx = sw / w, ky = sh / h, wrong = [];
  for (let py = 0; py < image.height; py++) for (let px = 0; px < image.width; px++) {
    const i = px - x, j = py - y;
    let want = paper;
    if (i >= 0 && j >= 0 && i < w && j < h) {
      const u = i * kx + kx / 2 - .5, v = j * ky + ky / 2 - .5, fu = Math.floor(u), fv = Math.floor(v), sum = [0, 0, 0];
      let a = 0, n = 0;
      for (const dy of [0, 1]) for (const dx of [0, 1]) {
        const at = (Math.max(0, Math.min(sh - 1, fv + dy)) * sw + Math.max(0, Math.min(sw - 1, fu + dx))) * 4;
        const k = (dx ? u - fu : 1 - (u - fu)) * (dy ? v - fv : 1 - (v - fv)), alpha = k * source[at + 3];
        for (let q = 0; q < 3; q++) sum[q] += alpha * source[at + q];
        a += alpha; n += k;
      }
      const cover = a / (n * 255);
      if (a > 0) want = paper.map((p, q) => Math.floor(p + (Math.floor(sum[q] / a + .5) - p) * cover + .5));
    }
    const at = (py * image.width + px) * 4;
    if (want.some((value, q) => value !== got[at + q])) wrong.push([px, py, [...got.slice(at, at + 3)], want]);
  }
  return {count: wrong.length, first: wrong.slice(0, 3)};
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const reader = await browser.newPage(), paper = [240, 250, 200];
  const open = async (deviceScaleFactor, viewport, style) => {
    const context = await browser.newContext({viewport, deviceScaleFactor}), page = await context.newPage(), cdp = await context.newCDPSession(page);
    await page.setContent(`<!doctype html><style>body{margin:0;background:rgb(${paper})}canvas{display:block;${style}}</style><canvas id=c></canvas>`);
    return {context, page, shot: async () => (await cdp.send('Page.captureScreenshot', {format: 'png'})).data};
  };
  // Its place is in whole pixels of the screen at every scale.
  const kinds = ['empty', 'white', 'blocks', 'glass', 'noise', 'clear noise', 'edges'];
  for (const [scale, style, size] of [[2, '', [60, 44]], [3, '', [60, 44]], [1.5, '', [60, 44]], [2, 'width:62px;height:90px', [60, 44]], [1, 'width:80px;height:52px', [9, 1]], [1, 'width:80px;height:44px', [1, 44]]]) {
    const {context, page, shot} = await open(scale, {width: 100, height: 80}, 'position:absolute;left:8px;top:-6px;' + style);
    for (const kind of kinds) for (const layer of [false, true]) {
      // Partly clear pixels are rounded once more on their way out of a group.
      if (layer && !['empty', 'white', 'noise'].includes(kind)) continue;
      const source = await page.evaluate(draw, [kind, ...size]);
      // A group is painted apart first, and then as it is.
      await page.evaluate(layer => { c.style.isolation = layer ? 'isolate' : ''; }, layer);
      const box = await page.evaluate(() => { const r = c.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
      const [x, y, w, h] = box.map(v => v * scale);
      const wrong = await reader.evaluate(compare, {png: await shot(), source, sw: size[0], sh: size[1], x, y, w, h, paper});
      assert.deepEqual(wrong, {count: 0, first: []}, `${kind} at ${scale}${style && ' with ' + style}${layer ? ' in a group' : ''}`);
    }
    await context.close();
  }

  // Little more work than a page without the canvas, where it took 20 times as long.
  const {page, shot} = await open(2, {width: 1280, height: 800}, '');
  const time = async kind => {
    await page.evaluate(draw, [kind, 1280, 800, false]);
    const times = [];
    for (let k = 0; k < 7; k++) {
      await page.evaluate(k => { document.body.style.background = k % 2 ? '#fff' : '#eee'; }, k);
      const start = performance.now();
      await shot();
      times.push(performance.now() - start);
    }
    return Math.min(...times);
  };
  const empty = await time('empty'), white = await time('white');
  await page.evaluate("c.style.visibility = 'hidden'");
  const none = await time('empty');
  assert.ok(Math.max(empty, white) < none * 3 + 20, `a capture takes ${none.toFixed(1)} ms without a canvas, ${empty.toFixed(1)} ms with an empty one and ${white.toFixed(1)} ms with a white one`);
  await browser.close();
  console.log(`ok enlarged canvas (${none.toFixed(1)}, ${empty.toFixed(1)} and ${white.toFixed(1)} ms)`);
} finally {
  host.kill();
  await exited;
}
