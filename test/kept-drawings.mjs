// The pixels of an SVG file that a page shows are kept for the next strip and
// the next screenshot. A changed page must look like a new one that begins
// that way, what moves must go on moving, and the memory must have a limit.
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

const address = text => 'data:image/svg+xml;base64,' + Buffer.from(text).toString('base64');
const file = (body, head = 'width="120" height="90" viewBox="0 0 120 90"') => address(`<svg xmlns="http://www.w3.org/2000/svg" ${head}>${body}</svg>`);
const blob = file(`<style>
    .icon { display: none } .icon:target { display: inline }
    @media (prefers-color-scheme: dark) { .paper { fill: #223 } }
    @media (prefers-reduced-motion) { .dot { fill: lime } }
    @media (max-width: 100px) { .dot { r: 8px } }
  </style>
  <view id="part" viewBox="20 10 40 30"/>
  <rect class="paper" width="120" height="90" fill="#cde"/><circle class="dot" cx="50.3" cy="40.7" r="31" fill="currentColor"/>
  <path class="icon" id="one" d="M5 5h60l-20 50z" fill="red"/><path class="icon" id="two" d="M90 80v-60l-30 9z" fill="teal"/>
  <text x="8" y="80" font-size="1.4rem">Vg</text>`);
const loose = file('<rect width="50%" height="1em" fill="navy"/><circle cx="40%" cy="5vw" r="3vw" fill="orange"/>', '');
// Two pixels tall frames of 100 ms, the first red and the second blue.
const gif = 'data:image/gif;base64,' + Buffer.from([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 0, 255,
  0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0,
  ...[0, 1].flatMap(colour => [0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, colour ? 0x4c : 0x44, 1, 0]), 0x3b]).toString('base64');

const scenes = {
  picture: {html: s => `<img id="t" src="${s.src ?? blob}${s.part ?? ''}" style="${s.style ?? ''}">`, set: s => {
    if (s.src || s.part) t.src = (s.src ?? t.src.split('#')[0]) + (s.part ?? '');
    if (s.style !== undefined) t.style.cssText = s.style;
  }},
  background: {html: s => `<div id="t" style="height:500px;background-image:url(${s.src ?? blob}${s.part ?? ''});${s.style ?? ''}"></div>`, set: s => {
    if (s.src || s.part) t.style.backgroundImage = `url(${s.src ?? t.style.backgroundImage.slice(5).split(/["#)]/)[0]}${s.part ?? ''})`;
    if (s.style) t.style.cssText += ';' + s.style;
  }},
  mask: {html: s => `<div id="t" style="height:300px;background:green;mask-mode:luminance;mask-image:url(${blob}${s.part ?? ''});${s.style ?? ''}"></div>`, set: s => {
    if (s.part) t.style.maskImage = `url(${t.style.maskImage.slice(5).split(/["#)]/)[0]}${s.part})`;
    if (s.style) t.style.cssText += ';' + s.style;
  }},
  border: {html: s => `<div id="t" style="height:300px;border:20px solid;border-image:url(${blob}) 30 round;${s.style ?? ''}"></div>`, set: s => { t.style.cssText += ';' + s.style; }},
  markers: {html: s => `<ul id="t" style="padding-left:200px;list-style-image:url(${blob});${s.style ?? ''}"><li>a<li>b<li>c</ul>`, set: s => { t.style.cssText += ';' + s.style; }},
};
const changes = [['picture', {part: '#one'}], ['picture', {part: '#two'}], ['picture', {part: '#part'}], ['picture', {part: '#svgView(viewBox(30,0,60,60))'}],
  ['picture', {src: loose}], ['picture', {style: 'width:300px;height:351px'}], ['picture', {style: 'width:300.4px;object-fit:none'}],
  ['picture', {style: 'color-scheme:dark'}], ['picture', {style: 'zoom:1.7'}], ['picture', {style: 'margin:.4px 0 0 .7px'}],
  ['picture', {style: 'border-radius:40px;height:400px'}], ['picture', {style: 'opacity:.4;filter:invert(1);height:400px'}],
  ['picture', {style: 'height:400px;transform:rotate(9deg)'}],
  ['background', {part: '#two'}], ['background', {src: loose}], ['background', {style: 'background-size:33.3px 51px'}], ['background', {style: 'background-size:cover'}],
  ['background', {style: 'background-repeat:round;background-size:70px'}], ['background', {style: 'background-position:3.3px 7.6px'}],
  ['mask', {part: '#part'}], ['mask', {style: 'mask-size:44px 200px'}], ['border', {style: 'border-width:41px'}], ['markers', {style: 'font-size:30px'}]];
const page = body => `<!doctype html><style>html{font-size:15px}body{margin:3px}img{display:block}</style>${body}`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const open = async (html, options = {}) => {
    const context = await browser.newContext({viewport: {width: 700, height: 620}, ...options}), tab = await context.newPage();
    await tab.setContent(page(html));
    return tab;
  };
  for (const deviceScaleFactor of [1, 1.5]) {
    const kept = {}, fresh = await open('', {deviceScaleFactor});
    for (const [name, change] of changes) {
      const {html, set} = scenes[name], tab = kept[name] ??= await open('', {deviceScaleFactor});
      await tab.setContent(page(html({})));
      const before = await tab.screenshot();
      assert.ok(before.equals(await tab.screenshot()), `${name}: a second screenshot is another one`);
      await tab.evaluate(set, change);
      await fresh.setContent(page(html(change)));
      const expected = await fresh.screenshot();
      assert.ok(!expected.equals(before), `${name} ${JSON.stringify(change).slice(0, 60)} must be seen`);
      // The picture of a new address can come later than evaluate returns.
      let got = await tab.screenshot();
      for (let i = 0; i < 20 && !got.equals(expected); i++) { await delay(50); got = await tab.screenshot(); }
      assert.ok(got.equals(expected), `${name} at ${deviceScaleFactor} after ${JSON.stringify(change).slice(0, 60)}`);
    }
    for (const tab of [...Object.values(kept), fresh]) await tab.context().close();
  }

  // What the page around it says, and several sizes and parts at once.
  const many = [40, 41, 160, 40].map((w, i) => `<img src="${blob}${['', '#one', '#two', '#part'][i]}" width="${w}">`).join('') + `<img src="${loose}">`;
  for (const [what, before, after] of [['scheme', {colorScheme: 'light'}, {colorScheme: 'dark'}], ['motion', {reducedMotion: 'no-preference'}, {reducedMotion: 'reduce'}],
    ['viewport', {viewport: {width: 700, height: 620}}, {viewport: {width: 500, height: 640}}]]) {
    const tab = await open(many, before), fresh = await open(many, after), was = await tab.screenshot();
    if (after.viewport) await tab.setViewportSize(after.viewport); else await tab.emulateMedia(after);
    const got = await tab.screenshot();
    assert.ok(!got.equals(was), `${what} must be seen`);
    assert.ok(got.equals(await fresh.screenshot()), `another ${what}`);
    if (!after.viewport) { await tab.emulateMedia(before); assert.ok(was.equals(await tab.screenshot()), `the first ${what} again`); }
    if (what === 'scheme') { await tab.pdf(); assert.ok(was.equals(await tab.screenshot()), 'after printing'); }
    await tab.context().close(); await fresh.context().close();
  }

  // A number that a collected picture had may go to the next one.
  {
    const tab = await open('<div id="box"></div>'), cdp = await tab.context().newCDPSession(tab);
    const colours = ['red', 'green', 'blue', 'black', 'orange', 'purple'], seen = new Set();
    for (const fill of colours) {
      await tab.evaluate(async src => { box.innerHTML = `<img src="${src}">`; await box.firstChild.decode(); }, file(`<rect width="120" height="90" fill="${fill}"/>`));
      seen.add((await tab.screenshot()).toString('base64'));
      await tab.evaluate(() => { box.textContent = ''; });
      await tab.screenshot();
      await cdp.send('HeapProfiler.collectGarbage');
    }
    assert.equal(seen.size, colours.length, 'each picture shows itself');
    await tab.context().close();
  }

  // What moves in a file is painted again.
  for (const [what, body] of [['animate', '<polygon points="0,0 9,0 9,90"><animate attributeName="points" from="0,0 9,0 9,90" to="0,0 99,0 9,90" dur="2s" repeatCount="indefinite"/></polygon>'],
    ['a GIF', `<image width="120" height="90" href="${gif}"/>`]]) {
    const tab = await open(`<img src="${file(body)}">`), first = await tab.screenshot();
    let moved = false;
    for (let i = 0; i < 60 && !moved; i++) { await delay(30); moved = !first.equals(await tab.screenshot()); }
    assert.ok(moved, `${what} in a file stands still`);
    await tab.context().close();
  }

  // An unchanged page doesn't draw its pictures again. Four strips of three
  // screenshots took twelve times as long as drawing this one once.
  {
    const shapes = Array.from({length: 4000}, (_, i) => `<path d="M${i * 37 % 600} ${i * 53 % 590}c40 90 60 -70 90 10s-30 60 -60 20z" fill="#${(i * 7919 % 4096).toString(16).padStart(3, '0')}"/>`).join('');
    const tab = await open(`<img src="${file(shapes, 'width="600" height="600"')}">`);
    const time = async () => { const start = performance.now(); await tab.screenshot(); return performance.now() - start; };
    const first = await time(), next = await time() + await time() + await time();
    assert.ok(next < first, `three more screenshots took ${next.toFixed()} ms after one of ${first.toFixed()} ms`);
    await tab.context().close();
  }

  // Drawings of ever new sizes: 60 of about 2 MB each.
  {
    const tab = await open(`<img id="t" src="${file('<circle cx="60" cy="45" r="40"/>')}">`), cdp = await tab.context().newCDPSession(tab);
    const {targetInfo: {targetId}} = await cdp.send('Target.getTargetInfo');
    let most = 0;
    for (let i = 0; i < 60; i++) {
      await tab.evaluate(w => { t.style.width = `${w}px`; t.style.height = '590px'; }, 690 - i);
      await tab.screenshot();
      most = Math.max(most, (await cdp.send('Kitesurf.getMemoryStats', {targetId})).rasterCacheBytes);
    }
    assert.ok(most > 1 << 20, `${most} bytes of drawings are kept`);
    assert.ok(most <= 36 << 20, `${most} bytes of drawings are kept`);
  }
  console.log('ok kept drawings');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
