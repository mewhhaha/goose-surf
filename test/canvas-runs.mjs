// Paths and turned images are filled run by run, without looking at the rest of
// the box around them. That must give the same pixels as the general way, which
// a clip in two halves around everything leaves to be taken.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// For all checks in the page: numbers that are the same each time, canvases
// with something on them, and the time of the fastest of a few runs.
const tools = () => {
  let s = 7;
  window.any = (from, to) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return from + Math.floor(s / 0x7fffffff * (to - from + 1)); };
  window.pick = list => list[any(0, list.length - 1)];
  window.noisy = (w, h) => {
    const e = document.createElement('canvas');
    e.width = w; e.height = h;
    const x = e.getContext('2d'), d = x.createImageData(w, h);
    for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 < 3 ? any(0, 255) : pick([0, 1, 90, 254, 255, 255]);
    x.putImageData(d, 0, 0);
    return x;
  };
  // A flat picture: neighbours are alike, and some are clear.
  window.tiles = (w, h) => {
    const x = document.createElement('canvas').getContext('2d');
    x.canvas.width = w; x.canvas.height = h;
    for (let i = 0; i < w * h / 40; i++) { x.fillStyle = pick(['#c33', '#24a', '#fff']); x.fillRect(any(0, w), any(0, h), any(1, 12), any(1, 12)); }
    return x;
  };
  window.halves = c => { c.beginPath(); c.rect(-9, -9, 30, 999); c.rect(21, -9, 9999, 999); c.clip(); };
  window.copyOf = x => { const e = document.createElement('canvas'), y = e.getContext('2d'); e.width = x.canvas.width; e.height = x.canvas.height; y.putImageData(x.getImageData(0, 0, e.width, e.height), 0, 0); return y; };
  window.operations = ['source-over', 'source-in', 'source-out', 'source-atop', 'destination-over', 'destination-in', 'destination-out', 'destination-atop', 'lighter', 'copy', 'xor', 'multiply', 'luminosity'];
  // The first pixel that differs, leaving out `edge` of them on each side.
  window.differs = (x, y, edge = 0) => {
    const w = x.canvas.width, h = x.canvas.height, a = x.getImageData(0, 0, w, h).data, b = y.getImageData(0, 0, w, h).data;
    for (let i = 0; i < a.length; i++) {
      const l = (i >> 2) % w, t = Math.floor((i >> 2) / w);
      if (a[i] !== b[i] && l >= edge && t >= edge && l < w - edge && t < h - edge) return `${l},${t}: ${a.slice(i & ~3, (i & ~3) + 4)}, not ${b.slice(i & ~3, (i & ~3) + 4)}`;
    }
    return null;
  };
  window.fastest = work => Math.min(...Array.from({length: 5}, () => { const t = performance.now(); work(); return performance.now() - t; }));
};

const checks = {
  paths() {
    for (let round = 0; round < 400; round++) {
      const w = any(1, 80), h = any(1, 60), x = pick([noisy, tiles])(w, h), y = copyOf(x), op = pick(operations), alpha = pick([1, 1, 1, .5, .003]);
      const colour = pick(['#c84', '#fff', 'rgb(1 2 3 / .5)', 'rgb(1 2 3 / .998)', 'color(srgb .50196 .3 .70001)', 'transparent']);
      const points = Array.from({length: any(2, 60)}, () => [any(-400, 1600) / 16, any(-400, 1200) / 16]), kind = any(0, 2), width = pick([.3, 1, 1, 5]), rule = pick(['nonzero', 'evenodd']);
      halves(y);
      for (const c of [x, y]) {
        c.globalCompositeOperation = op; c.globalAlpha = alpha; c.fillStyle = c.strokeStyle = colour; c.lineWidth = width;
        c.beginPath();
        if (kind === 2) for (let i = 3; i < points.length; i += 3) c.bezierCurveTo(...points[i - 2], ...points[i - 1], ...points[i]);
        else for (const p of points) c.lineTo(...p);
        if (kind) c.fill(rule); else c.stroke();
      }
      const found = differs(x, y);
      if (found) return `round ${round}, ${op}, alpha ${alpha}, ${colour}, kind ${kind}, ${rule}: ${found}`;
    }
    return null;
  },
  turnedImages() {
    for (let round = 0; round < 400; round++) {
      const x = pick([noisy, tiles])(any(1, 80), any(1, 60)), y = copyOf(x), image = pick([noisy, tiles])(any(1, 40), any(1, 40)).canvas;
      const op = pick(operations), alpha = pick([1, 1, 1, .5]), smooth = any(0, 3) > 0, itself = any(0, 5) === 0, angle = pick([.17, .5, 1, Math.PI / 2, any(0, 600) / 100]), scale = pick([1, 1, 1, .4, 1.7, 5]);
      const part = [any(0, 9), any(0, 9), any(1, 30), any(1, 30), any(-20, 20) / 2, any(-20, 20) / 2, any(1, 60), any(1, 60)], how = any(0, 2), at = [any(-20, 80) / 2, any(-20, 60) / 2], repeat = pick(['repeat', 'repeat-x', 'no-repeat']);
      halves(y);
      for (const c of [x, y]) {
        c.globalCompositeOperation = op; c.globalAlpha = alpha; c.imageSmoothingEnabled = smooth;
        c.translate(...at); c.rotate(angle); c.scale(scale, scale);
        if (how === 0) c.drawImage(itself ? c.canvas : image, 0, 0);
        else if (how === 1) c.drawImage(image, ...part);
        else { c.fillStyle = c.createPattern(image, repeat); c.fillRect(-9, -9, 99, 99); }
      }
      const found = differs(x, y);
      if (found) return `round ${round}, ${op}, alpha ${alpha}, smooth ${smooth}, angle ${angle}, scale ${scale}, way ${how}: ${found}`;
    }
    return null;
  },
  // Clips of whole pixels only make the area smaller.
  wholeClips() {
    for (let round = 0; round < 300; round++) {
      const x = noisy(60, 50), y = copyOf(x), op = pick(operations), rule = pick(['nonzero', 'evenodd']), boxes = Array.from({length: any(1, 3)}, () => [any(-9, 40), any(-9, 40), any(-20, 60), any(1, 60)]);
      const points = Array.from({length: any(3, 9)}, () => [any(-160, 1120) / 16, any(-160, 960) / 16]), shadow = any(0, 3) === 0, paint = any(0, 2);
      for (const c of [x, y]) {
        for (const [l, t, w, h] of boxes) {
          c.beginPath();
          if (c === x) c.rect(l, t, w, h); else { const half = Math.trunc(w / 2); c.rect(l, t, half, h); c.rect(l + half, t, w - half, h); }
          c.clip(rule);
        }
        c.globalCompositeOperation = op;
        if (shadow) { c.shadowColor = '#00f8'; c.shadowBlur = 4; c.shadowOffsetX = 6; }
        c.fillStyle = '#c84';
        if (paint === 1) { c.fillStyle = c.createLinearGradient(0, 0, 60, 50); c.fillStyle.addColorStop(0, 'red'); c.fillStyle.addColorStop(1, '#0f08'); }
        c.beginPath(); for (const p of points) c.lineTo(...p);
        if (paint === 2) c.stroke(); else c.fill();
      }
      const found = differs(x, y);
      if (found) return `round ${round}, ${op}, ${rule}, ${JSON.stringify(boxes)}: ${found}`;
    }
    return null;
  },
  // A path of nothing but far corners, and a second one: nothing may stay behind
  // from the first.
  leftovers() {
    const x = noisy(50, 40), y = copyOf(x);
    for (const c of [x, y]) {
      for (const size of [1e7, 1e-7, 30]) { c.beginPath(); c.moveTo(-size, -size); c.lineTo(size * 2, 3); c.lineTo(5, size * 2); c.fill(); }
      if (c === x) { c.save(); halves(c); c.fillRect(1.5, 1.5, 9, 9); c.restore(); } else c.fillRect(1.5, 1.5, 9, 9);
    }
    return differs(x, y);
  },
  // Many times as fast as the general way, and was not.
  lineTime() {
    const x = noisy(900, 600), draw = () => { for (let i = 0; i < 20; i++) { x.beginPath(); x.moveTo(i * 9, 0); x.lineTo(900 - i * 9, 600); x.stroke(); } x.getImageData(0, 0, 1, 1); };
    const quick = fastest(draw);
    halves(x);
    return [quick, fastest(draw)];
  },
};

let failed = 0;
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  await page.evaluate(tools);
  const run = async name => {
    const got = await Promise.race([page.evaluate(checks[name]), delay(25000, 'the page never answered', {ref: false})]);
    if (name.endsWith('Time')) assert(got[0] < got[1] / 2, `${got[0]} ms, next to ${got[1]} ms`);
    else assert.equal(got, null);
  };
  for (const name of Object.keys(checks)) {
    try { await run(name); console.log('ok canvas', name); } catch (e) { failed++; console.log('not ok canvas', name, e.message); }
  }
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit(failed ? 1 : 0);
