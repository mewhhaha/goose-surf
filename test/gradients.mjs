// A large gradient takes the colours of whole steps along it where it can. A
// small area works out each pixel, so a gradient painted in small pieces shows
// what the whole one has to be, in CSS and on a canvas.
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

const W = 300, H = 240, PIECE = 30;
const css = [
  'linear-gradient(135deg,#204060,#a06080)', 'linear-gradient(33.3deg,red 20%,blue 20%,#0f08 60%,transparent)',
  // Thin stripes: both ends of a step may have one colour, and its middle another.
  'linear-gradient(77deg,red 50%,blue 50%,blue 50.01%,red 50.01%)', 'linear-gradient(20deg,#fff 40%,#000 40.2%,#fff 40.4%)',
  'linear-gradient(200deg,rgba(9,200,30,.01),rgba(250,0,0,.02) 30%,30%,gold)', 'linear-gradient(1deg,navy -900px,gold 20000px)',
  'repeating-linear-gradient(45deg,#eee 0 7px,#c00 7px 9.5px)', 'repeating-linear-gradient(-70deg,teal,pink .7px)', 'repeating-linear-gradient(10deg,red 5px,blue 5px)',
  'linear-gradient(60deg in oklch longer hue,red,blue)', 'linear-gradient(60deg in hsl decreasing hue,#123,#fa48)', 'linear-gradient(60deg in lab,color(display-p3 0 1 0),black)',
  'radial-gradient(#204060,#a06080)', 'radial-gradient(circle at 10% 120%,red,lime 90px,lime 91px,blue)', 'radial-gradient(0 0 at 50% 50%,red,blue)',
  'radial-gradient(40px 90px at -20px 30px,#0009,#fff0 80%)', 'repeating-radial-gradient(circle at 40% 40%,gold,gold 3px,navy 3px,navy 5px)',
  'conic-gradient(red,yellow,lime,aqua,blue,magenta,red)', 'conic-gradient(from 90deg at 33% 60%,#000 25%,#fff 0 50%,#000 0 75%,#fff 0)', 'conic-gradient(from 1e9deg,red,blue)',
  'conic-gradient(from -400deg at 120% 0,red 10%,#00f8 30%,red 300deg)', 'repeating-conic-gradient(at 20px 20px,#000 0 5deg,#ddd 5deg 9deg)',
  // The diagonal is exactly at the seam, and 360 degrees is not a multiple of 70.
  'repeating-conic-gradient(from 135deg,red 0 5deg,blue 5deg 70deg)',
];
const stops = [
  [[0, '#204060'], [1, '#a06080']], [[0, 'red'], [.5, 'red'], [.5, 'blue'], [.5001, 'blue'], [.5001, 'red'], [1, 'red']],
  [[.3, 'rgba(255,0,0,.5)'], [.6, 'lime'], [.8, 'blue']], [[0, 'white'], [1, 'rgba(0,0,0,0)']], [[.4, 'gold']], [],
  Array.from({length: 40}, (_, i) => [i / 39, i % 3 ? '#0a7' : '#fff']),
];
const shapes = [['createLinearGradient', 20, 10, 250, 200], ['createLinearGradient', 90, 50, 90, 50], ['createLinearGradient', -9000, 3, 12000, 90],
  ['createRadialGradient', 150, 100, 0, 150, 100, 140], ['createRadialGradient', 80, 60, 10, 200, 150, 60], ['createRadialGradient', 90, 90, 50, 90, 90, 20],
  ['createConicGradient', 1, 150, 100], ['createConicGradient', -90, 10.5, 300]];

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const tab = await browser.newPage({viewport: {width: W, height: H}});
  for (const image of css) for (const more of ['', `background-blend-mode:multiply;background-color:#bcd`]) {
    const shot = async (w, h) => {
      let body = '';
      for (let y = 0; y < H; y += h) for (let x = 0; x < W; x += w) {
        body += `<i style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${image} ${-x}px ${-y}px / ${W}px ${H}px;${more}"></i>`;
      }
      await tab.setContent(`<!doctype html><style>body{margin:0;background:#dc9}i{position:absolute}</style>${body}`);
      return tab.screenshot();
    };
    assert.ok((await shot(W, H)).equals(await shot(PIECE, PIECE)), `${image} ${more} differs from its pieces`);
  }

  await tab.setContent('<!doctype html><canvas></canvas><canvas></canvas>');
  const compare = ([W, H, PIECE, [make, ...at], stops]) => {
    const [whole, pieces] = Array.from(document.querySelectorAll('canvas'), c => { c.width = W; c.height = H; return c.getContext('2d'); });
    const wrong = [];
    for (const list of stops) for (const how of ['', 'under', 'half', 'turned']) {
      const read = [whole, pieces].map(x => {
        x.reset();
        if (how === 'under') { x.fillStyle = 'rgba(0,90,200,.6)'; x.fillRect(0, 0, W, H / 2); }
        if (how === 'half') x.globalAlpha = .5;
        const g = x.fillStyle = x[make](...at);
        for (const [p, c] of list) g.addColorStop(p, c);
        const step = x === whole ? [W, H] : [PIECE, PIECE];
        for (let b = 0; b < H; b += step[1]) for (let a = 0; a < W; a += step[0]) {
          x.beginPath();
          x.setTransform(1, 0, 0, 1, 0, 0);
          x.rect(a, b, ...step);
          if (how === 'turned') x.setTransform(.8, .3, -.4, 1.1, 20, -10);
          x.fill();
        }
        // Compare all four bytes of each pixel together.
        return new Uint32Array(x.getImageData(0, 0, W, H).data.buffer);
      });
      if (read[0].some((v, i) => v !== read[1][i])) wrong.push([make, ...at, JSON.stringify(list), how].join(' '));
    }
    return wrong;
  };
  // Give the host a response between shapes, even on a busy runner.
  for (const shape of shapes) {
    const wrong = await tab.evaluate(compare, [W, H, PIECE, shape, stops]);
    assert.deepEqual(wrong, [], 'canvas gradients differ from their pieces');
  }

  // The time of an angled gradient next to that of a vertical one, and of an
  // opaque one on a canvas next to one that fades. With each pixel worked out
  // they took 20 times as long, and just as long. In steps they take 4 times as
  // long, and less than half.
  const wide = await browser.newPage({viewport: {width: 1280, height: 800}});
  const best = async (n, go) => { let least = Infinity; for (let i = 0; i < n; i++) least = Math.min(least, await go(i)); return least; };
  const page = async angle => {
    await wide.setContent(`<!doctype html><style>body{margin:0}div{height:800px;background:linear-gradient(${angle}deg,#204060,#a06080)}</style><div></div>`);
    return best(5, async i => {
      await wide.evaluate(i => { document.body.style.background = i % 2 ? '#fff' : '#eee'; }, i);
      const start = performance.now();
      await wide.screenshot();
      return performance.now() - start;
    });
  };
  const angled = await page(135), straight = await page(180);
  assert.ok(angled < straight * 10, `an angled gradient took ${angled.toFixed(1)} ms, a vertical one ${straight.toFixed(1)}`);
  const fill = last => best(5, () => wide.evaluate(last => {
    const c = document.createElement('canvas'), x = c.getContext('2d');
    c.width = 1200; c.height = 600;
    const g = x.fillStyle = x.createLinearGradient(0, 0, 1200, 600);
    g.addColorStop(0, '#204060'); g.addColorStop(1, last);
    const start = performance.now();
    x.fillRect(0, 0, 1200, 600);
    x.getImageData(0, 0, 1, 1);
    return performance.now() - start;
  }, last));
  const opaque = await fill('#a06080'), fades = await fill('#a0608000');
  assert.ok(opaque < fades * .75, `an opaque canvas gradient took ${opaque.toFixed(1)} ms, one that fades ${fades.toFixed(1)}`);
  console.log(`ok gradients (${angled.toFixed(1)}/${straight.toFixed(1)}, ${opaque.toFixed(1)}/${fades.toFixed(1)} ms)`);
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
