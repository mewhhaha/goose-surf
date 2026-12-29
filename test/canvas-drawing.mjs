// Circles, blurred shadows and letters on a canvas are drawn by shortcuts. Here
// they are held against the same shapes drawn the long way, and against the clock.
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

// For all checks in the page: numbers that are the same each time, canvases,
// how far two of them differ, and the time of the fastest of a few runs.
const tools = () => {
  let s = 7;
  window.any = (from, to) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return from + s / 0x7fffffff * (to - from); };
  window.pick = list => list[Math.floor(any(0, list.length - 1e-6))];
  window.canvas = (w = 120, h = 90) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d'); };
  window.pixels = (x, l = 0, t = 0, w = x.canvas.width, h = x.canvas.height) => x.getImageData(l, t, w, h).data;
  // Colours count as much as they can be seen.
  window.apart = (a, b) => {
    let most = 0;
    for (let i = 0; i < a.length; i += 4) {
      const p = a[i + 3], q = b[i + 3];
      if (p === q && a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
      most = Math.max(most, Math.abs(p - q));
      for (let k = i; k < i + 3; k++) most = Math.max(most, Math.abs(a[k] * p - b[k] * q) / 255);
    }
    return most;
  };
  window.fastest = work => Math.min(...Array.from({length: 5}, () => { const t = performance.now(); work(); return performance.now() - t; }));
};

const checks = {
  // Against curves that the check works out itself.
  circles() {
    const angles = [0, Math.PI / 2, Math.PI, 2 * Math.PI, -2 * Math.PI, 7, -7, 40, 1e-9];
    for (let round = 0; round < 250; round++) {
      const x = canvas(), y = canvas(), shapes = 1 + round % 3, matrix = pick([[1, 0, 0, 1, 0, 0], [1.2, .3, -.4, .8, 20, 5]]);
      for (const c of [x, y]) { c.setTransform(...matrix); c.beginPath(); }
      let empty = true;
      for (let i = 0; i < shapes; i++) {
        const l = [any(20, 100), any(20, 70), pick([.001, .4, any(1, 40)]), pick([.001, .4, any(1, 40)]), pick([0, any(-4, 4)]), pick([...angles, any(-9, 9)]), pick([...angles, any(-9, 9)]), any(0, 1) > .5];
        const [cx, cy, rx, ry, turn, from, to, back] = l, full = 2 * Math.PI, at = (u, v) => [cx + rx * u * Math.cos(turn) - ry * v * Math.sin(turn), cy + rx * u * Math.sin(turn) + ry * v * Math.cos(turn)];
        x.ellipse(...l);
        let sweep = back ? from - to : to - from;
        sweep = to === from ? 0 : sweep >= full ? full : ((sweep % full + full) % full || full);
        const n = Math.ceil(sweep / (Math.PI / 2) - 1e-9), d = (back ? -sweep : sweep) / n, k = 4 / 3 * Math.tan(d / 4);
        y[empty ? 'moveTo' : 'lineTo'](...at(Math.cos(from), Math.sin(from)));
        empty = false;
        for (let j = 0; j < n; j++) {
          const a = from + d * j, b = a + d;
          y.bezierCurveTo(...at(Math.cos(a) - k * Math.sin(a), Math.sin(a) + k * Math.cos(a)), ...at(Math.cos(b) + k * Math.sin(b), Math.sin(b) - k * Math.cos(b)), ...at(Math.cos(b), Math.sin(b)));
        }
        const then = any(0, 1);
        for (const c of [x, y]) { if (then < .3) { c.closePath(); c.lineTo(5, 5); } else if (then < .6) c.moveTo(60, 60); }
      }
      for (let i = 0; i < 20; i++) { const p = [any(0, 120), any(0, 90), pick(['nonzero', 'evenodd'])]; if (x.isPointInPath(...p) !== y.isPointInPath(...p)) return `round ${round}: a hit at ${p}`; }
      for (const c of [x, y]) { if (round % 2) c.fill('evenodd'); else c.stroke(); }
      const far = apart(pixels(x), pixels(y));
      if (far > 1) return `round ${round}: ${far} levels apart`;
    }
    const x = canvas();
    x.arc(NaN, 1, 2, 0, 7); x.arc(1, 1, 2, 0, Infinity);
    if (x.isPointInPath(1, 1)) return 'a circle that is nowhere';
    try { x.arc(1, 1, -1, 0, 7); return 'a negative radius'; } catch (e) { return e.name === 'IndexSizeError' ? null : e.name; }
  },
  // A circle costs less than writing down the curves it is made of. The two take
  // turns, so that a machine which changes speed changes both.
  circleTime() {
    const x = canvas(), best = [Infinity, Infinity], ways = [() => x.arc(50, 50, 4, 0, 7), () => {
      x.moveTo(54, 50); x.bezierCurveTo(54, 52, 52, 54, 50, 54); x.bezierCurveTo(48, 54, 46, 52, 46, 50);
      x.bezierCurveTo(46, 48, 48, 46, 50, 46); x.bezierCurveTo(52, 46, 54, 48, 54, 50);
    }];
    for (let round = 0; round < 12; round++) ways.forEach((draw, way) => {
      const t = performance.now();
      for (let i = 0; i < 50; i++) { x.beginPath(); for (let j = 0; j < 20; j++) draw(); }
      best[way] = Math.min(best[way], performance.now() - t);
    });
    return [best[0], best[1] * .8];
  },
  // Blurring neither adds nor loses ink, does the same beside the canvas's edge
  // as in the middle, and takes a rectangle's formula for what it stands for.
  shadows() {
    const cast = (x, blur, dx, shape) => { x.shadowColor = '#000'; x.shadowBlur = blur; x.shadowOffsetX = 1000 + dx; x.translate(-1000, 0); x.beginPath(); shape(x); x.fill(); x.setTransform(1, 0, 0, 1, 0, 0); return x; };
    const shapes = {box: x => x.rect(140, 130, 40, 50), wide: x => x.rect(100.5, 120, 120, 80.25), disc: x => x.arc(160, 150, 30, 0, 7), two: x => { x.rect(100, 120, 30, 30); x.arc(200, 160, 20, 0, 7); }, line: x => x.rect(160, 100, 3, 100)};
    for (const [name, shape] of Object.entries(shapes)) for (const blur of [0, 1, 3, 4, 5, 7, 8, 13, 20, 33, 40]) {
      const whole = cast(canvas(320, 300), blur, 0, shape), sum = x => { const d = pixels(x); let n = 0; for (let i = 3; i < d.length; i += 4) n += d[i]; return n; }, ink = sum(cast(canvas(320, 300), 0, 0, shape));
      if (Math.abs(sum(whole) - ink) > ink * .03) return `${name}, blur ${blur}: ${sum(whole)} of ink, not ${ink}`;
      const cut = cast(canvas(320, 300), blur, -150, shape), far = apart(pixels(whole, 150, 0, 150, 300), pixels(cut, 0, 0, 150, 300));
      if (far > 1) return `${name}, blur ${blur}: ${far} levels apart at the edge`;
    }
    for (const blur of [4, 5, 6, 9, 15, 20]) {
      // The fifth corner makes it a shape like any other.
      const box = cast(canvas(320, 300), blur, 0, x => x.rect(90, 80, 130, 120)), path = cast(canvas(320, 300), blur, 0, x => { x.moveTo(90, 80); x.lineTo(150, 80); x.lineTo(220, 80); x.lineTo(220, 200); x.lineTo(90, 200); });
      const far = apart(pixels(box), pixels(path));
      if (far > 10) return `blur ${blur}: a rectangle is ${far} levels from the same as a path`;
    }
    return null;
  },
  // Eight times the blur has more pixels to fill, but none of them cost more.
  shadowTime() {
    const x = canvas(600, 400), draw = blur => fastest(() => { x.shadowColor = '#000'; x.shadowBlur = blur; x.beginPath(); x.ellipse(300, 200, 290, 190, 0, 0, 7); x.fill(); });
    const small = draw(20);
    return [draw(160), small * 3.5];
  },
  // A matrix that leans by next to nothing has letters drawn from their
  // outlines. At whole and quarter pixels the glyph cache has the same ones.
  letters() {
    const operations = ['source-over', 'source-over', 'copy', 'xor', 'source-in', 'destination-over', 'destination-out', 'multiply'];
    for (let round = 0; round < 200; round++) {
      const x = canvas(), y = canvas(), size = pick([9, 14, 20, 33.5]), font = pick(['', 'bold ', 'italic ']) + size + 'px ' + pick(['Arial', 'serif', 'monospace']), scale = pick([1, 1, 2, .5]);
      const letter = pick([...'agW@8é', 'ш', 'ש']), at = [Math.round(any(-3, 90) * 4) / 4 / scale, Math.round(any(5, 95)) / scale], op = pick(operations), clip = any(0, 1) < .3, paint = pick([0, 0, 1, 2]), alpha = pick([1, 1, .4]), shadow = any(0, 1) < .3;
      for (const c of [x, y]) {
        c.fillStyle = '#48c'; c.fillRect(20, 20, 50, 50);
        if (clip) { c.beginPath(); c.arc(50, 45, 30, 0, 7); c.clip(); }
        c.globalCompositeOperation = op; c.globalAlpha = alpha; c.fillStyle = '#a31'; c.font = font;
        if (paint === 1) { c.fillStyle = c.createLinearGradient(0, 0, 120, 0); c.fillStyle.addColorStop(0, '#f00'); c.fillStyle.addColorStop(1, '#00f'); }
        if (paint === 2) c.fillStyle = c.createPattern(c.canvas, 'repeat');
        if (shadow) { c.shadowColor = '#070'; c.shadowBlur = 5; c.shadowOffsetX = 6.25; c.shadowOffsetY = -3; }
        c.setTransform(scale, 0, c === y ? 1e-9 : 0, scale, 0, 0);
        c.fillText(letter, ...at);
      }
      const far = apart(pixels(x), pixels(y));
      if (far > 4) return `round ${round}, ${letter} in ${font} times ${scale} at ${at}, ${op}: ${far} levels apart`;
    }
    // Between the quarters it takes the nearest, and stays on its line.
    const drawn = (text, l, t, set = {}) => { const x = canvas(200, 60); x.font = '20px Arial'; Object.assign(x, set); x.fillText(text, l, t); return x; };
    const same = (a, b, what) => { if (apart(pixels(a), pixels(b))) throw new Error(what); };
    same(drawn('a', 20.1, 40), drawn('a', 20, 40), 'across'); same(drawn('a', 20, 40.4), drawn('a', 20, 40), 'down');
    if (!apart(pixels(drawn('a', 20.25, 40)), pixels(drawn('a', 20, 40)))) return 'no quarters';
    // Each letter goes where the advances say, right to left too.
    const wide = drawn('WAVE', 10, 40, {letterSpacing: '5px', fontKerning: 'none'}), x = canvas(200, 60);
    x.font = '20px Arial';
    let pen = 10;
    for (const c of 'WAVE') { x.fillText(c, pen, 40); pen += x.measureText(c).width + 5; }
    same(wide, x, 'letter spacing');
    same(drawn('שלום', 150, 40, {direction: 'rtl', textAlign: 'start'}), drawn('שלום', 150, 40, {textAlign: 'right'}), 'right to left');
    // Where letters lie on each other they still count once.
    const pile = pixels(drawn('HHH', 10, 40, {letterSpacing: '-13px', globalAlpha: .5}));
    if (pile.some((v, i) => i % 4 === 3 && v > 128)) return 'letters add up';
    return null;
  },
  // The ink of a text is that of its letters, measured again or not.
  ink() {
    const x = canvas(200, 100);
    for (const font of ['20px Arial', 'italic 31px serif', 'bold 12.5px monospace']) for (const text of ['fgj', 'W', ' .', 'שלom', 'e\u0301']) for (let again = 0; again < 2; again++) {
      x.font = font;
      const m = x.measureText(text);
      x.clearRect(0, 0, 200, 100);
      x.fillText(text, 50, 50);
      const d = pixels(x), box = [200, 100, 0, 0];
      for (let i = 3; i < d.length; i += 4) if (d[i]) { const l = (i >> 2) % 200, t = Math.floor(i / 800); box[0] = Math.min(box[0], l); box[1] = Math.min(box[1], t); box[2] = Math.max(box[2], l + 1); box[3] = Math.max(box[3], t + 1); }
      const said = [50 - m.actualBoundingBoxLeft, 50 - m.actualBoundingBoxAscent, 50 + m.actualBoundingBoxRight, 50 + m.actualBoundingBoxDescent];
      if (said.some((v, i) => Math.abs(v - box[i]) > 1.3)) return `${text} in ${font}: ${said}, drawn at ${box}`;
    }
    const m = x.measureText(' ');
    return m.actualBoundingBoxRight + m.actualBoundingBoxAscent === 0 ? null : 'a space has ink';
  },
  letterTime() {
    const x = canvas(400, 60), best = [Infinity, Infinity];
    x.font = '14px Arial';
    for (let round = 0; round < 10; round++) [0, 1e-9].forEach((lean, way) => {
      x.setTransform(1, 0, lean, 1, 0, 0);
      const t = performance.now();
      for (let i = 0; i < 50; i++) x.fillText('A label with some letters in it', 5, 40);
      best[way] = Math.min(best[way], performance.now() - t);
    });
    return [best[0], best[1] * .65];
  },
  // A letter more is only looked up.
  measureTime() {
    const x = canvas(), long = 'Measured '.repeat(12), each = text => fastest(() => { for (let i = 0; i < 300; i++) x.measureText(text); });
    const short = each('M');
    return [each(long), short * 3];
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
    if (name.endsWith('Time')) { console.log(`   ${name}: ${got[0].toFixed(1)} ms, limit ${got[1].toFixed(1)} ms`); assert(got[0] < got[1], `${got[0]} ms, over ${got[1]} ms`); }
    else assert.equal(got, null);
  };
  for (const name of Object.keys(checks)) {
    const at = performance.now();
    try { await run(name); console.log(`ok canvas ${name} (${Math.round(performance.now() - at)} ms)`); } catch (e) { failed++; console.log('not ok canvas', name, e.message); }
  }
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit(failed ? 1 : 0);
