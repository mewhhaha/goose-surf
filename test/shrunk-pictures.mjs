// A picture shown smaller than it is keeps its averaged pixels for the next
// repaint. They must always be those of what the picture is now, wherever and
// however much of it shows, and must not take more memory than they may.
// KS_HOST names a native host; without it the Node host runs.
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
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const context = await browser.newContext({viewport: {width: 400, height: 300}});
  const page = await context.newPage(), reader = await context.newPage(), cdp = await context.newCDPSession(page);
  const shot = async clip => (await cdp.send('Page.captureScreenshot', {format: 'png', ...(clip && {clip: {...clip, scale: 1}})})).data;
  await page.setContent('<!doctype html><style>body{margin:0;background:rgb(250,240,230)}#c{position:absolute;left:10.4px;top:7.7px;width:97px;height:61px}</style><canvas id=c></canvas>');
  await page.evaluate(() => {
    let seed = 7;
    globalThis.random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    // Opaque, clear and partly clear blocks, so that boxes hold some of each.
    globalThis.fill = (canvas, w, h) => {
      canvas.width = w; canvas.height = h;
      const x = canvas.getContext('2d'), d = x.createImageData(w, h);
      for (let k = 0; k < w * h; k++) {
        const block = (k % w >> 5) + 3 * (k / w >> 5);
        for (let i = 0; i < 3; i++) d.data[k * 4 + i] = random() * 256;
        d.data[k * 4 + 3] = [255, 0, 255, random() * 256][block % 4];
      }
      x.putImageData(d, 0, 0);
    };
    fill(c, 301, 203);
  });

  // The page as it should be: each pixel averages the source pixels under it.
  const check = async (what, box = {}) => {
    const {x = 10, y = 8, w = 97, h = 61, clip = null, paper = [250, 240, 230]} = box;
    const source = await page.evaluate(() => ({w: c.width, h: c.height, data: [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data]}));
    const wrong = await reader.evaluate(async ({png, source: s, x, y, w, h, clip, paper}) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
      canvas.width = image.width; canvas.height = image.height;
      context.drawImage(image, 0, 0);
      const got = context.getImageData(0, 0, image.width, image.height).data, kx = s.w / w, ky = s.h / h, wrong = [];
      for (let py = 0; py < image.height; py++) for (let px = 0; px < image.width; px++) {
        const i = px + (clip?.x ?? 0) - x, j = py + (clip?.y ?? 0) - y;
        let want = paper;
        if (i >= 0 && j >= 0 && i < w && j < h) {
          const x0 = Math.floor(i * kx), y0 = Math.floor(j * ky);
          const x1 = Math.max(x0 + 1, Math.min(s.w, Math.floor(i * kx + kx))), y1 = Math.max(y0 + 1, Math.min(s.h, Math.floor(j * ky + ky)));
          let sum = [0, 0, 0], a = 0;
          for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
            const at = (v * s.w + u) * 4, alpha = s.data[at + 3];
            for (let k = 0; k < 3; k++) sum[k] += alpha * s.data[at + k];
            a += alpha;
          }
          const cover = a / ((x1 - x0) * (y1 - y0) * 255);
          if (a) want = paper.map((p, k) => Math.floor(p + (Math.floor(sum[k] / a + .5) - p) * cover + .5));
        }
        const at = (py * image.width + px) * 4;
        if (want.some((v, k) => v !== got[at + k])) wrong.push([px, py, [...got.slice(at, at + 3)], want]);
      }
      return {count: wrong.length, first: wrong.slice(0, 3)};
    }, {png: await shot(clip), source, x, y, w, h, clip, paper});
    assert.deepEqual(wrong, {count: 0, first: []}, what);
  };
  const change = async (what, code, box) => { await page.evaluate(code); await check(what, box); };

  await check('a part of it', {clip: {x: 30, y: 20, width: 40, height: 17}});
  await check('all of it');
  await change('after a repaint', "document.body.style.background = 'rgb(9, 200, 90)'", {paper: [9, 200, 90]});
  await change('elsewhere', "document.body.style.background = ''; c.style.left = '33.8px'", {x: 34});
  await change('partly outside', "c.style.left = '-20px'; c.style.top = '270px'", {x: -20, y: 270});
  await change('drawn on', "c.style.left = c.style.top = ''; c.getContext('2d').fillRect(20, 30, 90, 50)");
  await change('drawn on by its pixels', "{const x = c.getContext('2d'), d = x.getImageData(50, 9, 80, 80); d.data.reverse(); x.putImageData(d, 100, 60)}");
  await change('cleared in part', "c.getContext('2d').clearRect(120, 0, 60, 203)");
  await change('of another size', 'fill(c, 211, 160)');
  await change('shown in another size', "c.style.width = '50px'", {w: 50});
  await change('shown wider than it is', "c.style.width = '390px'", {w: 390});
  await change('in its first size again', "c.style.width = ''");
  // Another canvas can get the place of one that is gone.
  for (let k = 0; k < 3; k++) {
    await page.evaluate("c.remove(); document.body.insertAdjacentHTML('beforeend', '<canvas id=c></canvas>')");
    await cdp.send('HeapProfiler.collectGarbage');
    await change('a new canvas in its place', 'fill(c, 301, 203)');
  }

  // An animated picture changes by itself: red and blue in turn.
  await page.evaluate(() => {
    // Two frames of 8 x 8 pixels in one colour each, written without compression.
    const image = color => {
      const codes = [4];
      for (let k = 0; k < 64; k++) { if (k && k % 2 === 0) codes.push(4); codes.push(color); }
      codes.push(5);
      const bytes = [];
      let bits = 0, n = 0;
      for (const code of codes) { bits |= code << n; n += 3; while (n >= 8) { bytes.push(bits & 255); bits >>= 8; n -= 8; } }
      if (n) bytes.push(bits & 255);
      return [0x21, 0xF9, 4, 4, 5, 0, 0, 0, 0x2C, 0, 0, 0, 0, 8, 0, 8, 0, 0, 2, bytes.length, ...bytes, 0];
    };
    const file = [...'GIF89a'].map(c => c.charCodeAt()).concat(8, 0, 8, 0, 0x91, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0,
      0x21, 0xFF, 11, [...'NETSCAPE2.0'].map(c => c.charCodeAt()), 3, 1, 0, 0, 0, image(0), image(1), 0x3B).flat();
    document.body.innerHTML = `<img src="data:image/gif;base64,${btoa(String.fromCharCode(...file))}" style="display:block;width:4px;height:4px">`;
    return document.images[0].decode();
  });
  const seen = new Set(), end = Date.now() + 10000;
  while (seen.size < 2 && Date.now() < end) {
    seen.add(await reader.evaluate(async png => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const x = document.createElement('canvas').getContext('2d');
      x.drawImage(image, 0, 0);
      return [...x.getImageData(2, 2, 1, 1).data].join();
    }, await shot({x: 0, y: 0, width: 20, height: 20})));
  }
  assert.deepEqual([...seen].sort(), ['0,0,255,255', '255,0,0,255'], 'both frames of an animated picture show');

  // More than may be kept, all of it in view.
  await page.setViewportSize({width: 1600, height: 1200});
  await page.evaluate(() => {
    document.body.innerHTML = '<canvas width=1700 height=1300 style="position:absolute;width:1500px;height:1100px"></canvas>'.repeat(6);
    for (const canvas of document.querySelectorAll('canvas')) canvas.getContext('2d').fillRect(0, 0, 1700, 1300);
  });
  await shot(); await shot();
  const {targetInfo: {targetId}} = await cdp.send('Target.getTargetInfo');
  const {rasterCacheBytes: kept} = await cdp.send('Kitesurf.getMemoryStats', {targetId});
  assert.ok(kept > 0 && kept < 20 * 2 ** 20, `${kept} bytes kept`);

  // A repaint costs what is shown, not what the picture holds.
  await page.setViewportSize({width: 400, height: 300});
  const repaint = async (w, h) => {
    await page.evaluate(([w, h]) => {
      document.body.innerHTML = `<canvas id=c width=${w} height=${h} style="display:block;width:380px;height:285px"></canvas>`;
      const x = c.getContext('2d');
      for (let k = 0; k < 99; k++) { x.fillStyle = `hsl(${k * 37} 60% 50%)`; x.fillRect(k * 131 % w, k * 97 % h, w / 5, h / 5); }
    }, [w, h]);
    await shot();
    const times = [];
    for (let k = 0; k < 7; k++) {
      await page.evaluate(k => { document.body.style.background = k % 2 ? '#fff' : '#eee'; }, k);
      const start = performance.now();
      await shot();
      times.push(performance.now() - start);
    }
    return Math.min(...times);
  };
  const small = await repaint(400, 300), large = await repaint(8000, 6000);
  assert.ok(large < small * 3 + 10, `a repaint takes ${small.toFixed(1)} ms with a small picture and ${large.toFixed(1)} ms with a large one`);
  await browser.close();
  console.log(`ok shrunk pictures (${small.toFixed(1)} and ${large.toFixed(1)} ms, ${kept} bytes kept)`);
} finally {
  host.kill();
  await exited;
}
