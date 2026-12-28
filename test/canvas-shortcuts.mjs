// What a canvas skips must not show: work outside a clip, the general path for
// images that need no scaling, and reading the same colour again.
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
  // Two far corners in the clip change nothing between them, but leave
  // nothing to skip.
  clips() {
    for (let round = 0; round < 150; round++) {
      const x = noisy(60, 50), y = copyOf(x), op = pick(operations), rule = pick(['nonzero', 'evenodd']), points = Array.from({length: 8}, () => any(4, 46) + any(0, 3) / 4);
      const second = any(0, 1), shadow = any(0, 2), paint = any(0, 2), at = [any(-20, 40) + pick([0, .5]), any(-20, 40), any(1, 90), any(1, 90)];
      for (const [c, corners] of [[x, false], [y, true]]) {
        const clip = draw => { c.beginPath(); if (corners) { c.rect(0, 0, 1, 1); c.rect(59, 49, 1, 1); } draw(); c.clip(rule); };
        clip(() => { c.moveTo(points[0], points[1]); c.lineTo(points[2], points[3]); c.lineTo(points[4], points[5]); c.bezierCurveTo(points[6], points[7], points[1], points[0], points[3], points[2]); });
        if (second) clip(() => { c.arc(25, 25, 18, 0, 7); c.rect(20, 20, 9, 9); });
        c.globalCompositeOperation = op;
        if (shadow) { c.shadowColor = '#00f8'; c.shadowBlur = shadow === 1 ? 0 : 5; c.shadowOffsetX = 6; c.shadowOffsetY = -3; }
        c.fillStyle = '#c84';
        if (paint === 1) { c.fillStyle = c.createLinearGradient(0, 0, 60, 50); c.fillStyle.addColorStop(0, 'red'); c.fillStyle.addColorStop(1, '#0f08'); }
        if (paint === 2) c.drawImage(c.canvas, ...at); else c.fillRect(...at);
      }
      const found = differs(x, y, 2);
      if (found) return `round ${round}, ${op}, ${rule}: ${found}`;
    }
    const x = noisy(9, 9), y = copyOf(x);
    x.beginPath(); x.clip(); x.fillRect(0, 0, 9, 9); x.globalCompositeOperation = 'copy'; x.fillRect(0, 0, 9, 9);
    return differs(x, y);
  },
  // With a clip around everything the general path draws.
  images() {
    for (let round = 0; round < 300; round++) {
      const x = noisy(any(1, 40), any(1, 40)), y = copyOf(x), image = noisy(any(1, 40), any(1, 40)).canvas;
      const itself = any(0, 3) === 0, w = any(1, 30), h = any(1, 30), args = pick([[any(-45, 45), any(-45, 45)], [any(-9, 30), any(-9, 30), w, h, any(-20, 30), any(-20, 30), w, h]]);
      const op = pick(['source-over', 'source-over', 'copy']), alpha = pick([1, 1, .5, .003, 0]), smooth = any(0, 1) === 1, move = [any(-3, 3), any(-3, 3)];
      y.rect(-9, -9, 99, 99); y.clip();
      for (const c of [x, y]) { c.globalCompositeOperation = op; c.globalAlpha = alpha; c.imageSmoothingEnabled = smooth; c.translate(...move); c.drawImage(itself ? c.canvas : image, ...args); }
      const found = differs(x, y);
      if (found) return `round ${round}, ${op}, alpha ${alpha}, ${args}: ${found}`;
    }
    return null;
  },
  colours() {
    const e = document.createElement('canvas'), x = e.getContext('2d'), out = [];
    const set = v => { x.fillStyle = v; return x.fillStyle; };
    document.body.append(e);
    // twice each: read, then remembered
    for (const v of ['rgba(1,2,3,.5)', 'rgba(1,2,3,.5)', 'hsla(120, 100%, .5%, .25)', 'steelblue', 'steelblue', 'nonsense', 'nonsense', 'rgb(1 2 3 / .5)', 'color(srgb 1 .5 0)', 'color(srgb 1 .5 0)', 'rgb(1,2,.)', '#12']) out.push(set(v));
    for (const color of ['rgb(9, 8, 7)', 'rgb(6, 5, 4)']) {
      e.style.color = color;
      for (const v of ['currentColor', 'rgb(from currentColor r g 0)', 'color-mix(in srgb, currentColor, currentColor)']) { set(v); x.fillRect(0, 0, 1, 1); out.push([...x.getImageData(0, 0, 1, 1).data].join()); }
    }
    for (const size of ['10px', '20px']) { e.style.fontSize = size; set('rgb(calc(1em / 1px), 0, 0)'); out.push(x.fillStyle); x.font = '2em serif'; out.push(x.font); }
    x.shadowColor = 'steelblue'; out.push(x.shadowColor);
    for (let i = 0; i < 1000; i++) set(`hwb(${i % 360} ${i % 7}% ${i % 11}%)`);
    out.push(set('steelblue'), set('rgba(1,2,3,.5)'));
    return out;
  },
  // Each is far more than twice as fast as what it is compared with, and was not.
  clipTime() {
    const x = noisy(600, 400), draw = () => x.fillRect(.5, .5, 590, 390);
    x.save(); x.rect(300, 200, 9, 9); x.clip();
    const quick = fastest(draw);
    x.restore(); x.rect(0, 0, 1, 1); x.rect(599, 399, 1, 1); x.clip();
    return [quick, fastest(draw)];
  },
  imageTime() {
    const x = noisy(600, 400), image = noisy(600, 400).canvas;
    return [fastest(() => x.drawImage(image, 0, 0)), fastest(() => x.drawImage(image, .5, .5))];
  },
  colourTime() {
    const x = noisy(1, 1), colour = i => `color-mix(in oklab, rgb(${i} 0 0), blue)`;
    let n = 0;
    const fresh = fastest(() => { for (let i = 0; i < 100; i++) x.fillStyle = colour(n++); });
    return [fastest(() => { for (let i = 0; i < 100; i++) x.fillStyle = colour(-1); }), fresh];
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
    if (name === 'colours') {
      assert.deepEqual(got, ['rgba(1, 2, 3, 0.5)', 'rgba(1, 2, 3, 0.5)', 'rgba(0, 3, 0, 0.25)', '#4682b4', '#4682b4', '#4682b4', '#4682b4', 'rgba(1, 2, 3, 0.5)', 'color(srgb 1 0.5 0)', 'color(srgb 1 0.5 0)', 'color(srgb 1 0.5 0)', 'color(srgb 1 0.5 0)',
        '9,8,7,255', '9,8,0,255', '9,8,7,255', '6,5,4,255', '6,5,0,255', '6,5,4,255', '#0a0000', '20px serif', '#140000', '40px serif', '#4682b4', '#4682b4', 'rgba(1, 2, 3, 0.5)']);
    } else if (name.endsWith('Time')) assert(got[0] < got[1] / 2, `${got[0]} ms, next to ${got[1]} ms`);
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
