// A box that is transformed is painted in a layer of its own, and of that only
// the part with something in it goes onto the page. Over a page with gradients
// only the places that changed are painted again. Either way the picture has to
// be that of the whole layer, and of a page that is painted for the first time.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {colors} from '../tools/reference-png.mjs';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
const same = (a, b) => a.equals(b) || colors(a, a.readUInt32BE(16), a.readUInt32BE(20)).equals(colors(b, b.readUInt32BE(16), b.readUInt32BE(20)));

const looks = ['box-shadow:0 4px 12px #0008', 'box-shadow:-30px 20px 18px 6px #06c,9px 9px red', 'box-shadow:inset 0 0 9px #000;outline:5px dashed teal;outline-offset:11px',
  'text-shadow:40px -25px 3px #a0f', 'box-shadow:60px 0 40px #0a0;opacity:.5', 'box-shadow:0 0 9px #000;mix-blend-mode:multiply', 'background:none;color:transparent'];
const forms = ['scale(.8)', 'scale(1.3)', 'scale(1.2,.7)', 'rotate(30deg)', 'rotate(-8deg) scale(1.6)', 'scale(-.6,1)', 'skewX(25deg)', 'translate(3.4px,-2.7px)',
  'perspective(300px) rotateY(50deg)', 'perspective(120px) rotateX(-40deg) translateZ(30px)', 'perspective(60px) rotateY(75deg)'];
const canvases = {
  angled: 'background:linear-gradient(135deg,#204060,#a06080)', fixed: 'background:linear-gradient(20deg,#fff,#39c) fixed;height:900px',
  tiles: 'background:radial-gradient(#c33 3px,#0000 4px) 5px 3px/21.5px 17px #eec;height:900px', two: 'background:conic-gradient(red,#0f05,blue),linear-gradient(gold,navy);background-blend-mode:screen',
  picture: `background:linear-gradient(50deg,#fff8,#0008),url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath d='M0 0h9z' stroke='red'/%3E%3C/svg%3E")`,
  moving: 'background:linear-gradient(135deg,#204060,#a06080) 0 0/300px 200px;animation:shift 1s paused both',
};

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  // White dots on a white page, around the box and far from it: they don't show,
  // but far more of the layer has something in it.
  const dots = '<b style="left:-80px;top:-80px"></b><b style="right:-80px;bottom:-80px"></b>';
  for (const scale of [1, 1.5]) {
    const tab = await browser.newPage({viewport: {width: 460, height: 400}, deviceScaleFactor: scale});
    for (const around of scale > 1 ? [''] : ['', 'transform:rotate(9deg)', 'overflow:hidden;border-radius:60px']) for (const look of looks) for (const form of forms) {
      // There the dots could make the outer layer larger.
      if (around.startsWith('transform') && form.startsWith('perspective')) continue;
      const shot = async more => {
        await tab.setContent(`<!doctype html><style>body{margin:0;background:#fff}div{position:absolute}b{position:absolute;width:1px;height:1px;background:#fff;text-shadow:none}
          #out{inset:20px;${around}}#box{left:150px;top:130px;width:120px;height:70px;background:#fd9;font:20px Arial;${look};transform:${form}}</style><div id=out><div id=box>Moving${more}</div></div>`);
        return tab.screenshot();
      };
      assert.ok(same(await shot(''), await shot(dots)), `${look} in ${form} ${around} at ${scale} is cut off`);
    }
    await tab.close();
  }

  const open = async css => {
    const tab = await browser.newPage({viewport: {width: 400, height: 300}});
    await tab.setContent(`<!doctype html><style>@keyframes shift{to{background-position:90px 40px}}html{height:100%}body{margin:0;${css}}
      #box{position:absolute;left:60px;top:50px;width:90px;height:60px;background:#fc3;box-shadow:0 3px 9px #0008}</style><p>Text on the page</p><div id=box></div>`);
    await tab.evaluate(() => {
      window.move = box.animate([{transform: 'translateX(0) rotate(0)', opacity: 1}, {transform: 'translateX(220px) rotate(200deg)', opacity: .4}], {duration: 1000, fill: 'both'});
      move.pause();
    });
    return tab;
  };
  const seek = (tab, [time, y, color]) => tab.evaluate(([time, y, color]) => {
    for (const a of document.getAnimations()) a.currentTime = time;
    scrollTo(0, y);
    document.documentElement.style.color = color;
  }, [time, y, color]);
  const steps = [[0, 0, 'red'], [100, 0, 'red'], [500, 0, 'red'], [900, 0, 'red'], [900, 40, 'red'], [300, 40, 'red'], [350, 40, 'blue'], [700, 40, 'blue']];
  for (const [name, css] of Object.entries(canvases)) {
    const tab = await open(css);
    for (const step of steps) {
      await seek(tab, step);
      const again = await tab.screenshot();
      const fresh = await open(css);
      await seek(fresh, step);
      assert.ok(same(again, await fresh.screenshot()), `${name}: the picture at ${step} depends on the one before`);
      await fresh.close();
    }
    await tab.close();
  }

  // The time of cards with a shadow next to that of the same cards with dots in
  // the corners of their layers, and of a box that moves over a gradient next to
  // that of the whole page again. Both pairs used to take just as long.
  const tab = await browser.newPage({viewport: {width: 1280, height: 800}});
  const time = async (css, n, more, all) => {
    await tab.setContent(`<!doctype html><style>html{height:100%}body{margin:0;${css}}i{position:absolute;width:180px;height:90px;background:#48c;box-shadow:0 4px 12px #0008}
      b{position:absolute;width:1px;height:1px;background:#fff}</style>${Array.from({length: n}, (_, i) =>
      `<i style="left:${i % 6 * 200 + 40}px;top:${(i / 6 | 0) * 120 + 30}px">${more}</i>`).join('')}`);
    await tab.evaluate(() => {
      window.moves = Array.from(document.querySelectorAll('i'), e => e.animate([{transform: 'rotate(-9deg)'}, {transform: 'rotate(7deg)'}], {duration: 1000, fill: 'both'}));
      for (const a of moves) a.pause();
    });
    let least = Infinity;
    for (let i = 0; i < 12; i++) {
      await tab.evaluate(([i, all]) => { for (const a of moves) a.currentTime = i * 80; if (all) document.body.style.color = `rgb(${i},0,0)`; }, [i, all]);
      const start = performance.now();
      await tab.screenshot();
      if (i) least = Math.min(least, performance.now() - start);
    }
    return least;
  };
  const shadows = await time('', 36, '', false), filled = await time('', 36, dots.replaceAll('80px', '140px'), false);
  const part = await time('background:linear-gradient(135deg,#204060,#a06080)', 1, '', false), whole = await time('background:linear-gradient(135deg,#204060,#a06080)', 1, '', true);
  const times = `${shadows.toFixed(1)} and ${filled.toFixed(1)}, ${part.toFixed(1)} and ${whole.toFixed(1)} ms`;
  assert.ok(shadows < filled * .82, `the empty parts of layers take time: ${times}`);
  assert.ok(part < whole * .75, `the whole gradient is painted again: ${times}`);
  console.log(`ok moving layers (${times})`);
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
